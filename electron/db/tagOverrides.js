'use strict'

// ── User tag overrides ───────────────────────────────────────────────────────
//
// Tags shown for a game come from the catalog: delimited text on
// atlas_data.tags / f95_zone_data.tags / lewdcorner_data.tags. A user can add
// tags to that list and remove tags from it. Their edited list is stored as a
// SNAPSHOT in game_metadata_overrides.tags and wins until they reset the field,
// at which point the catalog list returns.
//
// The catalog tables are never written to. Resetting reads them back exactly as
// the scraper left them.
//
// tag_mappings stays the effective list — it is what the library query
// GROUP_CONCATs and what the filter sidebar matches on — so every write here
// also rebuilds it. Storing the override separately is what makes "reset"
// possible and what tells a later catalog refresh to leave a user's list alone.
//
// NULL and empty string mean different things:
//   NULL  -> not overridden, inherit the catalog list
//   ''    -> overridden to no tags at all
// Collapsing those two is why tags could not previously be cleared: an empty
// list fell straight back to the catalog and the edit looked ignored.

const dbModule = require('./index')
const {readCanonicalTagSnapshot}=require('./canonicalTags')

const getDb = () => dbModule.db

// Every catalog tag source for a record, returned separately so they can be
// UNIONED rather than ranked.
//
// This used to COALESCE them — first non-empty source wins — which meant a game
// matched on both F95 and LewdCorner showed only the F95 list and silently
// dropped LewdCorner-only tags. It also disagreed with the read-only display in
// GameDetailPage (getDetailTags), which was already merging all three, so the
// same game showed different tags depending on whether it was being viewed or
// edited.
//
// atlas_data is included even though the request was about lc and f95: dropping
// it would lose every tag on atlas-only records.
const CATALOG_TAGS_SQL = `
  SELECT
    atlas_data.tags AS atlas_tags,
    f95_zone_data.tags AS f95_tags,
    direct_lewdcorner_data.tags AS direct_lc_tags,
    lewdcorner_data.tags AS lc_tags,
    COALESCE(direct_lewdcorner_data.prefixes,lewdcorner_data.prefixes) AS lc_prefixes,
    (SELECT GROUP_CONCAT(s.tags) FROM steam_mappings sm JOIN steam_data s ON s.steam_id=sm.steam_id WHERE sm.record_id=games.record_id) AS steam_tags,
    (SELECT GROUP_CONCAT(g.tags) FROM gog_mappings gm JOIN gog_data g ON g.gog_id=gm.gog_id WHERE gm.record_id=games.record_id) AS gog_tags,
    (SELECT GROUP_CONCAT(t.tag) FROM tag_mappings tm JOIN tags t ON t.tag_id=tm.tag_id WHERE tm.record_id=games.record_id) AS local_tags
    FROM games
    LEFT JOIN atlas_mappings ON games.record_id = atlas_mappings.record_id
    LEFT JOIN atlas_data ON atlas_mappings.atlas_id = atlas_data.atlas_id
    LEFT JOIN f95_zone_data ON atlas_mappings.atlas_id = f95_zone_data.atlas_id
    LEFT JOIN lewdcorner_mappings ON games.record_id = lewdcorner_mappings.record_id
    LEFT JOIN lewdcorner_data direct_lewdcorner_data
      ON lewdcorner_mappings.lc_id = direct_lewdcorner_data.lc_id
    LEFT JOIN lewdcorner_data
      ON direct_lewdcorner_data.lc_id IS NULL
     AND atlas_mappings.atlas_id = lewdcorner_data.atlas_id
   WHERE games.record_id = ?
`

const get = (sql, params = []) =>
  new Promise((resolve, reject) => {
    getDb().get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)))
  })

const run = (sql, params = []) =>
  new Promise((resolve, reject) => {
    getDb().run(sql, params, function onRun(err) {
      if (err) reject(err)
      else resolve({ changes: this.changes })
    })
  })

/** Split a delimited tag list, trimming and de-duplicating case-insensitively. */
function parseTags(value) {
  if (Array.isArray(value)) return dedupe(value.map((t) => String(t).trim()).filter(Boolean))
  const text = String(value ?? '')
  if (!text.trim()) return []
  return dedupe(
    text
      .split(/[,;|]/)
      .map((tag) => tag.trim())
      .filter(Boolean),
  )
}

function dedupe(tags) {
  const seen = new Set()
  const out = []
  for (const tag of tags) {
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(tag)
  }
  return out
}

const serializeTags = (tags) => parseTags(tags).join(', ')

/**
 * The catalog list for a record, untouched by any override: the union of every
 * source, de-duplicated case-insensitively.
 *
 * Source order is kept stable (atlas, then f95, then lewdcorner) rather than
 * sorted, so the chip order does not shuffle between reads and the added/removed
 * diff in getTagState stays comparable.
 */
async function getCatalogTags(recordId) {
  const row = await get(CATALOG_TAGS_SQL, [recordId])
  if (!row) return []
  return dedupe([
    ...parseTags(row.atlas_tags),
    ...parseTags(row.f95_tags),
    // Only one of these two is ever populated — direct_lewdcorner_data is the
    // record's own LC mapping, lewdcorner_data the one reached via atlas_id.
    ...parseTags(row.direct_lc_tags),
    ...parseTags(row.lc_tags),
    ...parseTags(row.lc_prefixes),
    ...parseTags(row.steam_tags),
    ...parseTags(row.gog_tags),
    ...parseTags(row.atlas_tags||row.f95_tags||row.direct_lc_tags||row.lc_tags||row.steam_tags||row.gog_tags?'':row.local_tags),
  ])
}

/** The stored override, or null when the field is not overridden. */
async function getTagOverride(recordId) {
  const row = await get(
    `SELECT tags FROM game_metadata_overrides WHERE record_id = ?`,
    [recordId],
  )
  if (!row || row.tags === null || row.tags === undefined) return null
  return parseTags(row.tags)
}

/**
 * Everything the UI needs to render the field: the effective list, the catalog
 * list to reset back to, and whether an override is in force.
 */
async function getTagState(recordId) {
  const [catalog, override] = await Promise.all([
    getCatalogTags(recordId),
    getTagOverride(recordId),
  ])
  const overridden = override !== null
  return {
    recordId: Number(recordId),
    tags: overridden ? override : catalog,
    catalogTags: catalog,
    overridden,
    added: overridden
      ? override.filter((t) => !catalog.some((c) => c.toLowerCase() === t.toLowerCase()))
      : [],
    removed: overridden
      ? catalog.filter((c) => !override.some((t) => t.toLowerCase() === c.toLowerCase()))
      : [],
  }
}

// UI display differs from stored raw terms. Keep the original override rows
// if their canonical identity is still selected; a newly added label stores
// its canonical key rather than the current personal display spelling.
async function getCanonicalTagEditorState(recordId,{withholdLc=false}={}) {
  const [raw,row,{resolver}]=await Promise.all([getTagState(recordId),get(CATALOG_TAGS_SQL,[recordId]),readCanonicalTagSnapshot(getDb())])
  const catalog=resolver.canonicalize(['atlas',row?.atlas_tags],['f95',row?.f95_tags],
    ['lewdcorner',withholdLc?'':row?.direct_lc_tags],['lewdcorner',withholdLc?'':row?.lc_tags],
    ['lewdcorner',withholdLc?'':row?.lc_prefixes],['steam',row?.steam_tags],['gog',row?.gog_tags],
    ['local',row?.atlas_tags||row?.f95_tags||row?.direct_lc_tags||row?.lc_tags||row?.steam_tags||row?.gog_tags?'':row?.local_tags])
  const entries=raw.overridden?resolver.canonicalize(['local',raw.tags.join(',')]):catalog
  return {...raw,tags:entries.map(entry=>entry.display),catalogTags:catalog.map(entry=>entry.display),entries,catalogEntries:catalog}
}
async function canonicalEditorInput(recordId,labels) {
  const [raw,{resolver}]=await Promise.all([getTagOverride(recordId),readCanonicalTagSnapshot(getDb())])
  const current=new Map()
  for(const term of raw||[]){
    const tag=resolver.resolve('local',term)
    if(!current.has(tag))current.set(tag,[])
    current.get(tag).push(term)
  }
  const result=[],seen=new Set()
  for(const label of parseTags(labels)){
    const tag=resolver.resolve('local',resolver.preferenceKey(label))
    if(!tag||seen.has(tag))continue
    seen.add(tag)
    result.push(...current.get(tag)||[tag])
  }
  return result
}
/**
 * Store a user's tag list. Written even when it matches the catalog exactly:
 * the row records intent, so a later catalog refresh knows not to overwrite it.
 */
async function setTagOverride(recordId, tags) {
  const list = parseTags(tags)
  await run(
    `INSERT INTO game_metadata_overrides (record_id, tags, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(record_id) DO UPDATE SET tags = excluded.tags, updated_at = excluded.updated_at`,
    [recordId, serializeTags(list), Math.floor(Date.now() / 1000)],
  )
  invalidateKnownTags()
  return list
}

/** Drop the override so the catalog list applies again. */
async function clearTagOverride(recordId) {
  await run(
    `UPDATE game_metadata_overrides SET tags = NULL, updated_at = ? WHERE record_id = ?`,
    [Math.floor(Date.now() / 1000), recordId],
  )
  invalidateKnownTags()
  return getCatalogTags(recordId)
}

/**
 * Every tag known to the library, for autocomplete. Drawn from the same four
 * sources as the filter sidebar so the two agree: catalog tables, the user tags
 * table, and any override snapshot.
 *
 * Returned in descending use order, so the tags a user actually applies surface
 * before one-off catalog noise.
 */
const knownTagCache=new WeakMap()
function invalidateKnownTags(){knownTagCache.delete(getDb())}
async function getKnownTagEntries(){
  const db=getDb(),snapshot=await readCanonicalTagSnapshot(db)
  const gamesPlus=require('../accounts/accountStore').hasGamesPlusAccess()
  let entry=knownTagCache.get(db)
  if(!entry||entry.revision!==snapshot.revision||entry.gamesPlus!==gamesPlus||entry.expires<Date.now()){
    entry={revision:snapshot.revision,gamesPlus,expires:Infinity,promise:loadKnownTagEntries(snapshot.resolver,gamesPlus)}
    knownTagCache.set(db,entry)
    entry.promise.then(()=>{entry.expires=Date.now()+300_000},()=>{if(knownTagCache.get(db)===entry)knownTagCache.delete(db)})
  }
  const result=await entry.promise
  if(knownTagCache.get(db)===entry&&gamesPlus===require('../accounts/accountStore').hasGamesPlusAccess())return result
  return getKnownTagEntries()
}
async function loadKnownTagEntries(resolver,gamesPlus) {
  const rows = await new Promise((resolve, reject) => {
    getDb().all(
      `SELECT source,tags,COUNT(*) AS occurrences FROM (SELECT 'f95' AS source,tags FROM f95_zone_data WHERE tags IS NOT NULL
       UNION ALL SELECT 'atlas',tags FROM atlas_data WHERE tags IS NOT NULL
       UNION ALL SELECT 'lewdcorner',tags FROM lewdcorner_data WHERE tags IS NOT NULL AND (? OR tier='Free')
       UNION ALL SELECT 'lewdcorner',prefixes FROM lewdcorner_data WHERE prefixes IS NOT NULL AND (? OR tier='Free')
       UNION ALL SELECT 'steam',tags FROM steam_data WHERE tags IS NOT NULL
       UNION ALL SELECT 'gog',tags FROM gog_data WHERE tags IS NOT NULL
       UNION ALL SELECT 'local',tags FROM game_metadata_overrides WHERE tags IS NOT NULL
       UNION ALL SELECT 'local',t.tag FROM tags t JOIN tag_mappings tm ON tm.tag_id=t.tag_id WHERE t.tag IS NOT NULL AND (
         ? OR (
           NOT EXISTS(SELECT 1 FROM lewdcorner_mappings lm JOIN lewdcorner_data l ON l.lc_id=lm.lc_id WHERE lm.record_id=tm.record_id AND COALESCE(l.tier,'')<>'Free')
           AND NOT EXISTS(SELECT 1 FROM atlas_mappings am JOIN lewdcorner_data l ON l.atlas_id=am.atlas_id WHERE am.record_id=tm.record_id AND COALESCE(l.tier,'')<>'Free')
         )
       )) GROUP BY source,tags`,
      [gamesPlus?1:0,gamesPlus?1:0,gamesPlus?1:0],
      (err, result) => (err ? reject(err) : resolve(result || [])),
    )
  })
  // Count occurrences so the ordering means something. Keyed case-insensitively
  // but the first spelling seen is kept, so "3DCG" does not become "3dcg".
  const counts = new Map()
  for (let i=0;i<rows.length;i++) {
    const row=rows[i]
    if(i%500===0)await new Promise(resolve=>setImmediate(resolve))
    for (const {tag,display} of resolver.canonicalize([row.source,row.tags])) {
      const existing = counts.get(tag)
      if (existing) existing.count += row.occurrences
      else counts.set(tag, { tag,display,count:row.occurrences,spellings:[] })
    }
    for(const raw of String(row.tags||'').split(',')){
      const spelling=raw.trim()
      const entry=counts.get(resolver.resolve(row.source,spelling))
      if(entry&&entry.spellings.length<24&&!entry.spellings.some(x=>x.source===row.source&&x.value===spelling))entry.spellings.push({source:row.source,value:spelling})
    }
  }
  for(const tag of resolver.ruleTargets||[])if(!counts.has(tag))counts.set(tag,{tag,display:resolver.display(tag),count:0,spellings:[]})
  return [...counts.values()].sort((a,b)=>b.count-a.count||a.tag.localeCompare(b.tag)).map(entry=>({...entry,searchLabels:resolver.queryLabels([entry])}))
}
async function getKnownTags() {
  return (await getKnownTagEntries()).map(entry=>entry.display)
}

/**
 * Apply tag changes to many records at once. `add` and `remove` are applied on
 * top of each record's CURRENT resolved list, not as a shared snapshot — bulk
 * tagging a collection must not flatten every game onto one tag list.
 */
async function bulkEditTags(recordIds = [], { add = [], remove = [] } = {}) {
  const {resolver}=await readCanonicalTagSnapshot(getDb())
  const keyFor=raw=>resolver.resolve('local',resolver.preferenceKey(raw))
  const toAdd = parseTags(add).map(keyFor)
  const toRemove = parseTags(remove).map(keyFor)
  if (toAdd.length === 0 && toRemove.length === 0) {
    return { success: false, error: 'No tag changes supplied' }
  }
  const results = []
  for (const recordId of recordIds) {
    try {
      const state = await getCanonicalTagEditorState(recordId)
      const existing=state.entries.map(entry=>entry.tag)
      let next=existing.filter(tag=>!toRemove.includes(tag))
      for(const tag of toAdd)if(!next.includes(tag))next.push(tag)
      // Skip the write when nothing actually changed, so bulk tagging does not
      // create overrides on records it did not affect — an override suppresses
      // future catalog refreshes, so creating one needlessly has a real cost.
      const unchanged =
        next.length === existing.length && next.every((tag,i)=>tag===existing[i])
      if (unchanged && state.overridden) {
        results.push({ recordId, changed: false })
        continue
      }
      if (unchanged && !state.overridden) {
        results.push({ recordId, changed: false })
        continue
      }
      const stored=await canonicalEditorInput(recordId,next)
      await setTagOverride(recordId, stored)
      results.push({ recordId, changed: true, tags: stored })
    } catch (err) {
      results.push({ recordId, changed: false, error: err.message })
    }
  }
  return {
    success: true,
    changed: results.filter((r) => r.changed).length,
    skipped: results.filter((r) => !r.changed && !r.error).length,
    failed: results.filter((r) => r.error),
    results,
  }
}

module.exports = {
  getKnownTags,
  getKnownTagEntries,
  invalidateKnownTags,
  bulkEditTags,
  CATALOG_TAGS_SQL,
  parseTags,
  serializeTags,
  getCatalogTags,
  getTagOverride,
  getTagState,
  getCanonicalTagEditorState,
  canonicalEditorInput,
  setTagOverride,
  clearTagOverride,
}
