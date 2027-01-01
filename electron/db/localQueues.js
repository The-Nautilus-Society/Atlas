'use strict'

const { readLocalVersionScope } = require('./catalogLibraryScope')
const { summarizeStorage } = require('./homeOverview')
const { effectiveTitlePlaystate } = require('./playstates')
const { buildRatingAverageSql } = require('./ratingCategories')
const {getIsUpdateAvailable}=require('../utils/versionCompare')
const {rankUpdateQueue}=require('../utils/updateRanking.mjs')
const {readTagPreferenceSnapshot,explicitTagSignal}=require('./tagPreferences')
const {splitTagSources}=require('./tagTokens')
const {readCanonicalTagSnapshot,canonicalGameTags}=require('./canonicalTags')
const {readLocalRuleRows}=require('./metadataTagRulePreview')

const all = (db, sql, params = []) => new Promise((resolve, reject) =>
  db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || [])))
const clamp = n => Math.max(0, Math.min(1, n))
const number = n => Number.isFinite(Number(n)) ? Number(n) : 0

// Both the real Update Queue and its draft preview compare the known latest
// version against the same physically validated installation snapshot.
const hasPhysicalUpdate=(row,installedVersionsByRecord)=>
  getIsUpdateAvailable(row.latestVersion,installedVersionsByRecord.get(row.record_id)||[])

// Use actual held versions, not ownership rows or path strings. Explicitly
// finished/dropped titles do not belong in Play; Cleanup includes them for review.
function localQueueCandidate(row, versions, installed, mode, w, now = Date.now()) {
  if (!installed.length) return null
  const state = effectiveTitlePlaystate(row.playstate, versions)
  const played = number(row.total_playtime) > 0 || number(row.last_played_r) > 0 ||
    versions.some(v => number(v.version_playtime) > 0 || number(v.last_played) > 0) ||
    ['played', 'finished', 'dropped', 'on_hold'].includes(state)
  const rating = number(row.personal_rating)
  const favorite = Boolean(row.is_favorite)
  const status = String(row.status || '').trim().toLowerCase().replace(/[_-]/g,' ')
  // Local ratings are on 0–10; missing or explicit zero means not rated.
  const ratingSignal = rating > 0 ? (rating - 5.5) / 4.5 : 0
  if (mode === 'play') {
    if (state === 'finished' || state === 'dropped') return null
    return w.playFavorite * Number(favorite) + w.playRating * ratingSignal +
      w.playUnplayed * Number(!played) + w.playResume * Number(played) +
      w.playPlanned * Number(state === 'planned') + w.playCompleted * Number(status === 'completed')
  }
  // Old releases only: sparse popularity data is not evidence about newer titles.
  const date = Date.parse(row.release_date)
  const established = Number.isFinite(date) && now - date >= 180 * 86400000
  const weakLow = (value, scale) => established && value !== null && value !== '' &&
    Number.isFinite(Number(value)) && Number(value) >= 0 ? 1 - clamp(Math.log1p(Number(value)) / Math.log1p(scale)) : 0
  const folders = new Map()
  for (const version of installed) {
    const key = version.game_path || version.version_id
    folders.set(key, Math.max(folders.get(key) || 0, number(version.folder_size)))
  }
  const bytes = [...folders.values()].reduce((sum,size)=>sum+size,0)
  // Log scale gives large libraries a meaningful spread without one huge title
  // drowning out every other criterion. No recursive disk scans in the queue.
  const size = clamp(Math.log1p(bytes / (1024 ** 3)) / Math.log1p(100))
  const onlineRating = number(row.online_rating ?? row.lc_rating)
  const onlineLow = established && onlineRating > 0 && onlineRating <= 5 ? clamp((3 - onlineRating) / 2) : 0
  return w.cleanupStorage * size + w.cleanupAbandoned * Number(status === 'abandoned') +
    (w.cleanupOnHold||0)*Number(status==='on hold') +
    w.cleanupUnplayed * Number(!played) + w.cleanupDropped * Number(state === 'dropped') -
    w.cleanupRating * ratingSignal - w.cleanupFavorite * Number(favorite) +
    w.cleanupLowLikes * (row.likes == null ? weakLow(row.lc_likes,20) : weakLow(row.likes,100)) +
    w.cleanupLowViews * (row.views == null ? weakLow(row.lc_views,5000) : weakLow(row.views,50000)) +
    w.cleanupOnlineRating * onlineLow
}

// Initial rank reads only local metadata, then hydrates one chosen record at a
// time. On each next card, recheck installation and eligibility before showing it.
async function getLocalQueue(db, {mode, weights, hydrateKeys, excludedKeys = [], updateSnapshot = false}) {
  if (!['play','cleanup','update'].includes(mode)) return {candidateKeys: [], total: 0}
  const exact = Array.isArray(hydrateKeys)
  const valid = keys => (Array.isArray(keys) ? keys : []).filter(key => /^\d+$/.test(String(key))).map(Number)
  const ids = exact ? valid(hydrateKeys).slice(0,1) : null
  if (exact && !ids.length) return {candidateKeys: [], total: 0}
  const excluded = new Set(valid(excludedKeys))
  const rows = await all(db, `SELECT g.record_id,g.title,g.playstate,g.is_favorite,g.total_playtime,g.last_played_r,
      COALESCE(o.latest_version,a.version) AS latestVersion,o.tags AS tag_override,a.tags AS atlas_tags,
      (SELECT GROUP_CONCAT(t.tag) FROM tag_mappings tm JOIN tags t ON t.tag_id=tm.tag_id WHERE tm.record_id=g.record_id) AS local_tags,
      GROUP_CONCAT(DISTINCT f.tags) AS f95_tags,GROUP_CONCAT(DISTINCT lc.tags) AS lc_tags,MIN(f.f95_id) AS f95_id,
      COALESCE(o.status,a.status) AS status,COALESCE(o.release_date,a.release_date) AS release_date,
      (${buildRatingAverageSql('r')}) AS personal_rating,
      MAX(f.likes) AS likes,MAX(f.views) AS views,MAX(f.rating) AS online_rating,
      MAX(lc.likes) AS lc_likes,MAX(lc.views) AS lc_views,MAX(lc.rating) AS lc_rating
    FROM games g LEFT JOIN atlas_mappings m ON g.record_id=m.record_id
    LEFT JOIN atlas_data a ON m.atlas_id=a.atlas_id
    LEFT JOIN f95_zone_mappings fm ON fm.record_id=g.record_id
    LEFT JOIN f95_zone_data f ON f.atlas_id=m.atlas_id OR f.f95_id=fm.f95_id
    LEFT JOIN lewdcorner_mappings lm ON lm.record_id=g.record_id
    LEFT JOIN lewdcorner_data lc ON lc.atlas_id=m.atlas_id OR lc.lc_id=lm.lc_id
    LEFT JOIN game_metadata_overrides o ON o.record_id=g.record_id
    LEFT JOIN game_personal_ratings r ON r.record_id=g.record_id
    ${exact ? 'WHERE g.record_id=?' : ''} GROUP BY g.record_id`, ids || [])
  const candidates = rows.filter(row => !excluded.has(row.record_id))
  const {versionsByRecord, installedVersionsByRecord} = await readLocalVersionScope(db,candidates.map(row=>row.record_id),!exact && !excluded.size)
  // The live preview uses the same installed comparator and ordinal rank as Update Queue.
  if(mode==='update'){
    const {scores}=weights.updateTags>0?await readTagPreferenceSnapshot(db):{scores:new Map()}
    const {resolver}=await readCanonicalTagSnapshot(db)
    const ruleRows=resolver.rulesActive&&weights.updateTags>0?new Map((await readLocalRuleRows(db)).map(row=>[row.record_id,row])):null
    const eligible=candidates.flatMap(row=>{
      const versions=versionsByRecord.get(row.record_id)||[]
      if(!hasPhysicalUpdate(row,installedVersionsByRecord))return []
      return [{...row,effectivePlaystate:effectiveTitlePlaystate(row.playstate,versions),
        totalPlaytime:Math.max(number(row.total_playtime),versions.reduce((n,v)=>n+number(v.version_playtime),0)),
        personalRatingOverall:row.personal_rating,updateTagScore:explicitTagSignal(resolver.active?canonicalGameTags(resolver,ruleRows?.get(row.record_id)||row).map(entry=>entry.tag):row.tag_override!=null?splitTagSources(row.tag_override):splitTagSources(row.local_tags,row.atlas_tags,row.f95_tags,row.lc_tags),scores),lewdcornerLikes:row.lc_likes,lewdcornerViews:row.lc_views}]
    })
    const ranked=rankUpdateQueue(eligible,weights)
    // The walkthrough snapshots every candidate, not just the preview's first
    // page. Only these compact identities cross IPC; hydrate one card at a time.
    if(updateSnapshot)return {entries:ranked.map(({record_id,title,f95_id})=>({record_id,title,f95_id})),total:ranked.length}
    return {candidateKeys:ranked.slice(0,50).map(row=>String(row.record_id)),total:ranked.length}
  }
  const ranked = candidates.map(row => ({id:row.record_id,score:localQueueCandidate(row,
    versionsByRecord.get(row.record_id) || [], installedVersionsByRecord.get(row.record_id) || [],mode,weights)}))
    .filter(row=>row.score !== null).sort((a,b)=>b.score-a.score || a.id-b.id)
  const result={candidateKeys:ranked.map(row=>String(row.id)).slice(0,50),total:ranked.length}
  if(mode==='cleanup'&&ranked.length){
    // Only the displayed card needs this summary. Reuse the already validated
    // installation snapshot and Home's deduplication, never scan game folders.
    const id=ranked[0].id
    const {knownBytes,unknownPaths,missingPaths}=summarizeStorage(
      new Map([[id,versionsByRecord.get(id)||[]]]),new Map([[id,installedVersionsByRecord.get(id)||[]]]))
    result.cleanupStorage={knownBytes,unknownPaths,missingPaths}
  }
  return result
}

// Startup deliberately projects unvalidated paths optimistically. Update
// review must use actual installed versions, including an older installation
// when a saved newer path has disappeared. Reuse the async path scope/cache.
async function getUpdateQueueCandidateIds(db,recordIds) {
  const ids=[...new Set((Array.isArray(recordIds)?recordIds:[]).map(Number).filter(id=>Number.isSafeInteger(id)&&id>0))]
  const global=recordIds===undefined
  if(!global&&!ids.length)return []
  const rows=await all(db,`SELECT g.record_id,COALESCE(o.latest_version,a.version) AS latestVersion
    FROM games g LEFT JOIN atlas_mappings m ON m.record_id=g.record_id
    LEFT JOIN atlas_data a ON a.atlas_id=m.atlas_id
    LEFT JOIN game_metadata_overrides o ON o.record_id=g.record_id
    WHERE ${global?'1=1':'g.record_id IN (SELECT value FROM json_each(?))'}
      AND COALESCE(o.latest_version,a.version) IS NOT NULL
      AND COALESCE(o.latest_version,a.version) <> ''
    GROUP BY g.record_id ORDER BY g.record_id`,global?[]:[JSON.stringify(ids)])
  const {installedVersionsByRecord}=await readLocalVersionScope(db,rows.map(row=>row.record_id))
  return rows.filter(row=>hasPhysicalUpdate(row,installedVersionsByRecord)).map(row=>row.record_id)
}

module.exports = {getLocalQueue,localQueueCandidate,getUpdateQueueCandidateIds}
