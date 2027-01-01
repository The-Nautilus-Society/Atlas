'use strict'

const { readCatalogLibraryScope } = require('./catalogLibraryScope')
const { splitTagSources } = require('./tagTokens')
const {readCanonicalTagSnapshot,canonicalGameTags}=require('./canonicalTags')
const {readLocalRuleRows}=require('./metadataTagRulePreview')
const {readCreatorSnapshot}=require('./creatorIdentity')
const {catalogCreatorProjection}=require('./creatorProjection')
const { PERSONAL_RATING_COLUMNS } = require('./ratingCategories')
const { normalizeWeights } = require('../config/recommendationPresets')
const defaults = normalizeWeights()
const { BLACKLIST_ID_COLUMNS } = require('./blacklistSql')
const { readTagPreferenceSnapshot, explicitTagSignal } = require('./tagPreferences')

const all = (db, sql, params = []) => new Promise((resolve, reject) =>
  db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || [])))

// Match the existing creator-blacklist identity: trim JS whitespace and fold
// ASCII only, so visually similar but distinct developer names never merge.
const normalizeCreator = value => {
  const key = String(value ?? '').trim().replace(/[A-Z]/g, char => char.toLowerCase())
  return !key || ['unknown', 'n/a', 'none', '-'].includes(key) ? '' : key
}
const creatorExpr = 'LOWER(TRIM(ci.creator, CHAR(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)))'
const isCatalogKey = value => typeof value === 'string' && /^(atlas|steam|gog|lewdcorner):[0-9]+$/.test(value)

// Zero means unrated in Atlas. Explicit low ratings still contribute less
// than an unrated acquisition; a favorite or a high rating can matter more
// than owning several ordinary titles.
const affinityWeight = (favorite, rating, weights = defaults, installed = true) => {
  const value = Number(rating)
  const base = value > 0 && weights.ratingWeight > 0
    ? weights.ratingWeight * (value < 5 ? 0.2 : value >= 8 ? 1 + (value - 7) * 1.5 : 1)
    : installed || favorite && weights.favoriteWeight > 0 ? weights.installedWeight : 0
  return base + (favorite ? 8 * weights.favoriteWeight : 0)
}

const localFeatures = (db, ids = null, active = false) => {
  const creator=active?catalogCreatorProjection("'local:'||g.record_id",'g.creator'):null
  return all(db, `SELECT g.record_id, g.creator, g.engine, g.is_favorite,
  ${creator?`${creator.identity} AS creatorIdentity,${creator.creatorId} AS creatorId,`:''}
  ${PERSONAL_RATING_COLUMNS.map(column => 'r.'+column).join(',')}, o.tags AS override_tags,
  (SELECT GROUP_CONCAT(t.tag) FROM tag_mappings m JOIN tags t ON t.tag_id=m.tag_id
    WHERE m.record_id=g.record_id) AS local_tags
  FROM games g LEFT JOIN game_personal_ratings r ON r.record_id=g.record_id
  LEFT JOIN game_metadata_overrides o ON o.record_id=g.record_id
  ${creator?.joins||''}
  ${ids ? 'WHERE g.record_id IN (SELECT value FROM json_each(?))' : ''}`, ids ? [JSON.stringify([...ids])] : [])
}

const projectedFeatures = (db, keys, active = false) => {
  const creator=active?catalogCreatorProjection('ci.catalog_key','ci.creator'):null
  return all(db, `SELECT ci.catalog_key,ci.creator,ci.engine,ci.tags_filter,ci.tags_text
    ${creator?`,${creator.identity} AS creatorIdentity`:''}
    FROM catalog_index ci ${creator?.joins||''}
    WHERE ci.catalog_key IN (SELECT value FROM json_each(?))
    ORDER BY CASE WHEN ci.catalog_key LIKE 'atlas:%' THEN 0 ELSE 1 END, ci.catalog_key`,
    [JSON.stringify([...keys])])
}

const candidateFeatures=(db,active)=>{
  const creator=active?catalogCreatorProjection('ci.catalog_key','ci.creator'):null
  return all(db,`SELECT ci.catalog_key,ci.tags_filter,ci.creator,ci.engine,ci.likes_best,
    ci.release_date_ms,ci.thread_publish_ms ${creator?`,${creator.identity} AS creatorIdentity`:''}
    FROM catalog_index ci ${creator?.joins||''}`)
}

const featureTags=(row,local,resolver)=>{
  if(!resolver?.active)return splitTagSources(row?.tags_filter,local?.local_tags,local?.override_tags)
  if(resolver.rulesActive&&local?.ruleRow)return canonicalGameTags(resolver,local.ruleRow).map(entry=>entry.tag)
  if(local?.override_tags!=null)return resolver.canonicalize(['local',local.override_tags]).map(entry=>entry.tag)
  const provider=new Set(splitTagSources(row?.tags_text))
  const localOnly=splitTagSources(local?.local_tags).filter(tag=>!provider.has(tag)).join(',')
  return [...new Set([...splitTagSources(row?.tags_filter),...resolver.canonicalize(['local',localOnly]).map(entry=>entry.tag)])]
}
const features = (row, local, resolver) => ({
  creator: row?.creatorIdentity !== undefined || local?.creatorIdentity !== undefined
    ? (local?.creatorId ? local.creatorIdentity : row?.creatorIdentity || local?.creatorIdentity)
    : normalizeCreator(row?.creator) || normalizeCreator(local?.creator),
  engine: normalizeCreator(row?.engine) || normalizeCreator(local?.engine),
  tags:featureTags(row,local,resolver),
})

// Resolve explicitly blacklisted titles to one current catalog tile per
// identity (prefer Atlas; collapse aliases across entries). Creator hides are
// hard filters, not votes against every title/tag made by that creator.
const readBlacklistedFeatures = async db => {
  const exists = await all(db, "SELECT EXISTS(SELECT 1 FROM blacklist_entries WHERE source <> 'creator') AS present")
  if (!exists[0]?.present) return []
  const matches = BLACKLIST_ID_COLUMNS.map(column => `
    SELECT b.identity_key, ci.catalog_key FROM blacklist_entries b
      JOIN catalog_index ci ON ci.${column}=b.${column}
      WHERE b.source <> 'creator'`)
  // Older provider-only entries may now resolve through a linked Steam season.
  matches.push(`SELECT b.identity_key, ci.catalog_key FROM blacklist_entries b
    JOIN atlas_external_steam a ON a.steam_appid=b.steam_id AND a.is_dlc=0
    JOIN catalog_index ci ON ci.catalog_key='atlas:' || a.atlas_id
    WHERE b.source <> 'creator'`)
  return all(db, `WITH matches AS (${matches.join(' UNION ')}),
    chosen AS (SELECT catalog_key, ROW_NUMBER() OVER (PARTITION BY identity_key
      ORDER BY CASE WHEN catalog_key LIKE 'atlas:%' THEN 0 ELSE 1 END, catalog_key) AS preference
      FROM matches)
    SELECT DISTINCT ci.catalog_key, ci.tags_filter FROM chosen
      JOIN catalog_index ci ON ci.catalog_key=chosen.catalog_key WHERE chosen.preference=1`)
}

// A local title votes once, even when it is installed through multiple stores
// or also in the wishlist. Prefer the canonical Atlas tile when linked aliases
// exist; imported local titles may supply their own tags and creator.
// Snapshot raw inputs separately so draft changes do not repeatedly query
// the full catalog or replace the saved profile.
const readAffinityInputs=async(db,creatorSnapshot)=>{
  const {active}=creatorSnapshot||await readCreatorSnapshot(db)
  const scope=await readCatalogLibraryScope(db,{validate:true,indexedAliases:true,excludeWishlist:true,includeUnmapped:true})
  const {resolver}=await readCanonicalTagSnapshot(db)
  const [localRows,rows,blacklisted,ruleRows]=await Promise.all([localFeatures(db,null,active),projectedFeatures(db,new Set([...scope.recordsByKey.keys(),...scope.wishlistKeys]),active),readBlacklistedFeatures(db),resolver.rulesActive?readLocalRuleRows(db):[]])
  const byRecord=new Map(ruleRows.map(row=>[row.record_id,row]))
  return {scope,localRows:localRows.map(row=>({...row,ruleRow:byRecord.get(row.record_id)})),rows,blacklisted,creatorActive:active}
}
const readAffinity=async(db,preferences,explicitTags,inputs,signal)=>{
  const affinityInputs=inputs||await readAffinityInputs(db)
  const {scope,localRows,rows,blacklisted}=affinityInputs
  const {resolver}=await readCanonicalTagSnapshot(db)
  // Emphasize specified categories only when actually rated, preserving the
  // original average when both multipliers are 1 and never treating 0 as a vote.
  const local = new Map(localRows.map(row => {
    let sum = 0, total = 0
    for (const column of PERSONAL_RATING_COLUMNS) {
      const value = Number(row[column])
      if (!(value > 0)) continue
      const weight = column === 'graphics' ? preferences.graphicsWeight : column === 'polish' ? preferences.polishWeight : 1
      sum += value * weight
      total += weight
    }
    return [row.record_id, {...row, personal_rating: total ? sum / total : null}]
  }))
  const seen = new Set()
  const weights = { tags: new Map(), creators: new Map(), engines: new Map(), negativeTags: new Map(), examples: [] }
  const add = (item, weight, local) => {
    const rating = Number(local?.personal_rating)
    const favorite = local?.is_favorite && preferences.favoriteWeight > 0
    const rated = rating >= 8 && preferences.ratingWeight > 0
    if (favorite || rated) {
      // A favorite is an explicit positive example even without a rating.
      // In a ratings-heavy preset a highly rated favorite should still
      // qualify as a rated example, rather than being penalized for its star.
      const strength = Math.max(
        favorite ? preferences.favoriteWeight * (rated ? 1.1 : rating > 0 && rating < 5 ? 0.8 : 1) : 0,
        rated ? 0.65 * preferences.ratingWeight : 0)
      weights.examples.push({tags: item.tags, strength})
    }
    if (item.creator) weights.creators.set(item.creator, (weights.creators.get(item.creator) || 0) + weight)
    if (item.engine && preferences.engineAffinity > 0) weights.engines.set(item.engine, (weights.engines.get(item.engine) || 0) + weight)
    for (const tag of item.tags) weights.tags.set(tag, (weights.tags.get(tag) || 0) + weight)
  }
  const explicit = row => row?.is_favorite || Number(row?.personal_rating) > 0
  for (const row of rows) {
    const records = [...(scope.recordsByKey.get(row.catalog_key) || [])]
    const installed = new Set((scope.installedByKey.get(row.catalog_key) || []).map(v => v.record_id))
    const eligible = records.filter(id => installed.has(id) || explicit(local.get(id)))
    if (eligible.some(id => seen.has(id))) {
      eligible.forEach(id => seen.add(id))
      continue
    }
    if (!eligible.length && !scope.wishlistKeys.has(row.catalog_key)) continue
    const vote = row => affinityWeight(row.is_favorite, row.personal_rating, preferences, installed.has(row.record_id))
    const strongest = eligible.map(id => local.get(id)).filter(Boolean).sort((a, b) => vote(b) - vote(a))[0]
    eligible.forEach(id => seen.add(id))
    const item = features(row, strongest,resolver)
    for (const id of eligible) {
      item.tags = [...new Set([...item.tags, ...features(resolver.active ? row : null, local.get(id),resolver).tags])]
    }
    add(item, strongest ? vote(strongest) : preferences.wishlistWeight, strongest)
  }
  for (const [id, row] of local) {
    if (!seen.has(id) && (scope.installedRecordIds.has(id) || explicit(row))) {
      add(features(null, row,resolver), affinityWeight(row.is_favorite, row.personal_rating, preferences, scope.installedRecordIds.has(id)), row)
    }
  }
  for (const row of blacklisted) {
    const tags = splitTagSources(row.tags_filter)
    // A gentle tap per title, divided among its tags. Repeated dislikes
    // accumulate, but a large tag list never counts as many separate votes.
    for (const tag of tags) {
      weights.negativeTags.set(tag, (weights.negativeTags.get(tag) || 0) + 0.15 / tags.length)
    }
  }
  return weightProfile(db, weights, preferences,explicitTags,affinityInputs,signal)
}

// Intersect normalized catalog tags with sparse example postings in memory.
// A SQL join grouped by (candidate,example) took many seconds on dense
// catalogs. Compute one bounded score per key in the shared profile instead.
const readRecommendationScores = async (db, patterns, rarity, tagWeights, creatorWeights, engines, preferences,explicitTags,inputs,signal) => {
  const postings = new Map()
  patterns.forEach(({tags, strength, sum}, i) => {
    for (const tag of tags) {
      if (!postings.has(tag)) postings.set(tag, [])
      postings.get(tag).push([i, strength * rarity.get(tag) / sum])
    }
  })
  const candidates = inputs?.candidates||await candidateFeatures(db,inputs?.creatorActive)
  const scores = Object.create(null)
  const overlap = new Float64Array(patterns.length)
  const tags = new Map(Object.entries(tagWeights))
  const creators = new Map(Object.entries(creatorWeights))
  const tagScale = [...tags.values()].reduce((max, weight) => Math.max(max, weight), 1)
  const creatorScale = [...creators.values()].reduce((max, weight) => Math.max(max, weight), 1)
  const engineScale = [...engines.values()].reduce((max, weight) => Math.max(max, weight), 1)
  const now = Date.now()
  const validDate = value => value > 0 && value <= now
  for (let i = 0; i < candidates.length; i++) {
    const row = candidates[i]
    overlap.fill(0)
    let best = 0
    let aggregate = 0
    // tags_filter is already normalized and deduplicated by catalog_index.
    const tokens = (row.tags_filter || '').split(',')
    for (const tag of tokens) {
      aggregate += tags.get(tag) || 0
      for (const [seed, weight] of postings.get(tag) || []) {
        const score = overlap[seed] += weight
        if (score > best) best = score
      }
    }
    const extraTags = tokens.length - 1
    // Keep explicit personal matches stronger than popularity or generic
    // ownership; normalize the aggregate so huge libraries cannot swamp them.
    const example = preferences.exampleWeight * best / (1 + preferences.extraTagPenalty * extraTags)
    const affinity = preferences.tagAffinity * Math.max(-1, Math.min(1, aggregate / ((1 + 0.12 * extraTags) * tagScale)))
      + preferences.creatorAffinity * (creators.get(row.creatorIdentity!==undefined?row.creatorIdentity:normalizeCreator(row.creator)) || 0) / creatorScale
      + preferences.engineAffinity * (engines.get(normalizeCreator(row.engine)) || 0) / engineScale
    // Online ratings have no reliable review counts in the synced catalog;
    // a perfect score from one or two reviews must not boost recommendations.
    // Likes remain a small, separate popularity signal, not rating confidence.
    const sourceLikes = Number(row.likes_best)
    const likes = Number.isSafeInteger(sourceLikes) && sourceLikes > 2 ? sourceLikes - 2 : 0
    const release = row.release_date_ms > now ? null : validDate(row.release_date_ms)
      ? row.release_date_ms : validDate(row.thread_publish_ms) ? row.thread_publish_ms : null
    const recency = release ? Math.max(0, 1 - (now - release) / (180 * 86400000)) : 0
    const score = example + affinity + preferences.likesWeight * likes / (likes + 100) + preferences.recencyWeight * recency
      + preferences.explicitTagWeight * explicitTagSignal(tokens,explicitTags)
    if (score !== 0) scores[row.catalog_key] = score
    // Keep the main process responsive on large catalogs during a cold start.
    if (i % 512 === 511) {
      if(signal?.aborted)throw new Error('Preview superseded')
      await new Promise(resolve => setImmediate(resolve))
    }
  }
  return scores
}

// Rarity is derived from the existing inverted index. The logarithm dampens
// generic tags and prolific creators without a learned model.
const weightProfile = async (db, {tags, creators, engines = new Map(), negativeTags = new Map(), examples = null}, preferences = defaults,explicitTags=new Map(),inputs,signal) => {
  const total=inputs?.total??(await all(db,'SELECT COUNT(*) AS total FROM catalog_index'))[0].total
  const relevantTags=new Set([...tags.keys(),...negativeTags.keys()])
  const counts = inputs?.counts?inputs.counts.filter(row=>relevantTags.has(row.tag)):await all(db, `SELECT cit.tag, COUNT(*) AS frequency FROM json_each(?) w
    JOIN catalog_index_tags cit ON cit.tag=w.value GROUP BY cit.tag`, [JSON.stringify([...new Set([...tags.keys(), ...negativeTags.keys()])])])
  const tagWeights = Object.fromEntries(counts.map(({tag, frequency}) => [
    // Less than the positive vote of even one ordinary acquisition.
    // A blacklist can down-rank other titles, never make a tag ineligible.
    tag, (Math.log1p(tags.get(tag) || 0) - preferences.blacklistWeight * Math.min(0.5, Math.log1p(negativeTags.get(tag) || 0)))
      * Math.log1p(total / (1 + frequency)),
  ]))
  const creatorWeights = Object.fromEntries([...creators].map(([creator, weight]) => [
    creator, 3 * Math.log1p(weight),
  ]))
  if (examples === null) return {tagWeights, creatorWeights}
  // The averaged library is secondary to coherent, individual examples.
  // Very common tags add little matching information but dominate posting
  // list work. Keep the most informative distinct examples in the expensive
  // max-match pass; every title still contributes to the aggregate profile.
  const rarity = new Map(counts.filter(({frequency}) => preferences.commonTagWeight > 0 || total < 1000 || frequency <= total / 4)
    .map(({tag, frequency}) => [tag, Math.log1p(total / (1 + frequency)) * (total < 1000 || frequency <= total / 4 ? 1 : preferences.commonTagWeight)]))
  const distinct = new Map()
  for (const example of examples) {
    const informative = example.tags.filter(tag => rarity.has(tag)).sort()
    if (!informative.length) continue
    const key = JSON.stringify(informative)
    const sum = informative.reduce((n, tag) => n + rarity.get(tag), 0)
    if ((distinct.get(key)?.strength || 0) < example.strength) {
      distinct.set(key, {tags: informative, strength: example.strength, sum})
    }
  }
  // ponytail: at most 512 distinct examples bound cold work in unusually
  // large favorites collections; the full aggregate still includes all.
  const patterns = [...distinct.values()]
    .sort((a, b) => b.strength - a.strength || b.sum / b.tags.length - a.sum / a.tags.length)
    .slice(0, 512)
  const scores = await readRecommendationScores(db, patterns, rarity, tagWeights, creatorWeights, engines, preferences,explicitTags,inputs,signal)
  return {tagWeights, creatorWeights, scores}
}

// Keep the transient compact profile and derived scores for a short lease.
// The persistent generation is shared by Recommended Browse and Discovery.
const profiles = new WeakMap()
const previewInputs=new WeakMap()
// Cache raw eligible catalog rows and the real tie-break order for a short
// lease. Recompute scores from actual draft weights without persistent writes.
async function getDraftRecommendationKeys(db,filters,inputWeights,signal){
  const creatorSnapshot=await readCreatorSnapshot(db)
  const key=JSON.stringify([filters,creatorSnapshot.revision])
  let entry=previewInputs.get(db)
  if(!entry||entry.key!==key||Date.now()>=entry.expires){
    entry={key,expires:Infinity,promise:(async()=>{
      const inputs=await readAffinityInputs(db,creatorSnapshot)
      const {queryCatalogIndex}=require('./catalogIndex')
      const {keys}=await queryCatalogIndex({filters,scope:inputs.scope,limit:2147483647})
      const eligible=new Set(keys)
      const [rows,counts,[{total}]]=await Promise.all([
        candidateFeatures(db,creatorSnapshot.active),
        all(db,'SELECT tag,COUNT(*) AS frequency FROM catalog_index_tags GROUP BY tag'),
        all(db,'SELECT COUNT(*) AS total FROM catalog_index'),
      ])
      return {...inputs,keys,counts,total,candidates:rows.filter(row=>eligible.has(row.catalog_key))}
    })()}
    previewInputs.set(db,entry)
    entry.promise.then(()=>{entry.expires=Date.now()+30_000},()=>{if(previewInputs.get(db)===entry)previewInputs.delete(db)})
  }
  const inputs=await entry.promise
  if(signal?.aborted)throw new Error('Preview superseded')
  const snapshot=await readTagPreferenceSnapshot(db)
  const profile=await readAffinity(db,normalizeWeights(inputWeights),snapshot.scores,inputs,signal)
  if(signal?.aborted)throw new Error('Preview superseded')
  // Stable sort retains the exact SQL order on equal scores.
  return [...inputs.keys].sort((a,b)=>(profile.scores[b]||0)-(profile.scores[a]||0)).slice(0,12)
}
// A newly blacklisted/unblacklisted title should influence the next ranked
// window even if the ordinary affinity lease has not expired.
const invalidateAffinityProfile = db => {profiles.delete(db);previewInputs.delete(db)}
const getAffinityProfile = async (db, refresh = false, inputWeights = defaults, tagSnapshot=null,creatorSnapshot=null) => {
  const weights = normalizeWeights(inputWeights)
  const snapshot = tagSnapshot || await readTagPreferenceSnapshot(db)
  const creator=creatorSnapshot||await readCreatorSnapshot(db)
  const key = JSON.stringify([weights,snapshot.key,creator.revision])
  let byWeight = profiles.get(db)
  if (!byWeight) profiles.set(db, byWeight = new Map())
  const old = byWeight.get(key)
  if (!refresh && old && old.expires > Date.now()) return old.promise
  const entry = {expires: Infinity, promise: readAffinityInputs(db,creator).then(inputs=>readAffinity(db,weights,snapshot.scores,inputs)).then(async profile=>{
    if((await readCreatorSnapshot(db)).revision!==creator.revision)throw Error('Creator mappings changed during ranking')
    return profile
  })}
  byWeight.delete(key)
  byWeight.set(key, entry)
  // Bound the transient profiles; the active Browse cache is persisted
  // separately and independent Discovery orders need only a short lease.
  while (byWeight.size > 3) byWeight.delete(byWeight.keys().next().value)
  try {
    return await entry.promise
  } catch (err) {
    if (byWeight.get(key) === entry) byWeight.delete(key)
    throw err
  } finally {
    entry.expires = Date.now() + 30_000
  }
}

// Accept only an exact catalog key or a real local record id from the UI;
// never trust renderer-provided creator, scores, tags or SQL.
const readRelatedProfile = async (db, scope, identity, mode) => {
  const requestedKey = isCatalogKey(identity?.catalogKey) ? identity.catalogKey : null
  const recordId = Number(identity?.recordId)
  const keys = new Set(requestedKey ? [requestedKey] : [])
  const linkedRecords = new Set(scope.recordsByKey.get(requestedKey) || [])
  if (Number.isSafeInteger(recordId) && recordId > 0) linkedRecords.add(recordId)
  for (const [key, ids] of scope.recordsByKey) {
    if ([...ids].some(id => linkedRecords.has(id))) keys.add(key)
  }
  const {active}=await readCreatorSnapshot(db)
  const rows = await projectedFeatures(db, keys,active)
  const local = linkedRecords.size ? (await localFeatures(db, linkedRecords,active))[0] : null
  const source = rows[0]
  if (!source && !local) return null
  const {resolver}=await readCanonicalTagSnapshot(db)
  if(local&&resolver.rulesActive)local.ruleRow=(await readLocalRuleRows(db,new Set([local.record_id])))[0]
  const item = features(source, local,resolver)
  // The exact shared creator is excluded from similarity, including in
  // split-row mode. Unknown is absence, not a shared creator identity.
  // Creator matching has no similarity score: skip the tag-frequency/count scan.
  if (mode === 'creator') return item.creator ? {mode, creator: item.creator, excludeKeys: [...keys]} : null
  if (mode === 'similar' && !item.tags.length) return null
  const profile = await weightProfile(db, {tags: new Map(item.tags.map(tag => [tag, 1])), creators: new Map()})
  return {...profile, mode, creator: item.creator, excludeKeys: [...keys]}
}

// Use the existing indexed catalog and sparse tag postings to score before
// LIMIT, not a sorting pass over an arbitrary first page. Counts and eligibility
// remain on the original catalog WHERE path. The temporary CTE is query-local.
const rankingSql = (ranking,creatorProjection) => {
  if (!ranking) return {withSql: '', joins: '', condition: '', params: [], whereParams: [], order: ''}
  if (ranking.mode === 'cached') return {
    withSql: '', joins: ' LEFT JOIN catalog_recommendation_scores rs ON rs.generation=? AND rs.catalog_key=ci.catalog_key',
    condition: '', params: [ranking.generation], whereParams: [], order: 'COALESCE(rs.score,0) DESC, ',
  }
  if (!ranking.mode) return {
    withSql: 'WITH personal AS MATERIALIZED (SELECT key AS catalog_key,CAST(value AS REAL) AS score FROM json_each(?))',
    joins: ' LEFT JOIN personal ON personal.catalog_key=ci.catalog_key',
    condition: '', params: [JSON.stringify(ranking.scores || {})], whereParams: [], order: 'COALESCE(personal.score,0) DESC, ',
  }
  const {mode, creator, excludeKeys, tagWeights = {}} = ranking
  const creatorMatch=creatorProjection?.identity||creatorExpr
  const conditions = []
  const whereParams = []
  if (mode === 'creator' || mode === 'similar') {
    conditions.push('ci.catalog_key NOT IN (SELECT value FROM json_each(?))')
    whereParams.push(JSON.stringify(excludeKeys))
    if (creator) {
      conditions.push(mode === 'creator' ? `${creatorMatch} = ?` : `COALESCE(${creatorMatch}, '') <> ?`)
      whereParams.push(creator)
    }
  }
  if (mode === 'creator') {
    return {withSql: '', joins: '', condition: conditions.map(c => ' AND '+c).join(''), params: [], whereParams, order: ''}
  }
  const tagScore = "COALESCE(ts.score,0) / (1.0 + 0.12 * (LENGTH(COALESCE(ci.tags_filter,'')) - LENGTH(REPLACE(COALESCE(ci.tags_filter,''), ',', ''))))"
  const tagCtes = `tw AS MATERIALIZED (SELECT key AS tag, CAST(value AS REAL) AS weight FROM json_each(?)),
    ts AS MATERIALIZED (SELECT cit.catalog_key, SUM(tw.weight) AS score
      FROM tw JOIN catalog_index_tags cit ON cit.tag=tw.tag GROUP BY cit.catalog_key)`
  if (mode === 'similar') {
    // Similarity has no creator bonus and requires a positive matching tag
    // score, so only indexed posting-list candidates can survive. Do not
    // left-join an empty creator table or scan unmatched catalog rows.
    conditions.push('ts.score > 0')
    return {
      withSql: `WITH ${tagCtes}`,
      joins: ' JOIN ts ON ts.catalog_key=ci.catalog_key',
      condition: conditions.map(c => ' AND '+c).join(''),
      params: [JSON.stringify(tagWeights)], whereParams, order: tagScore + ' DESC, ',
    }
  }
}

module.exports = {getDraftRecommendationKeys,normalizeCreator, affinityWeight, getAffinityProfile, invalidateAffinityProfile, readRelatedProfile, rankingSql}
