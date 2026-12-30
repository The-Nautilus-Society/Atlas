'use strict'

const { getAffinityProfile, rankingSql } = require('./catalogRecommendations')
const { buildRatingAverageSql } = require('./ratingCategories')
const { withWriteLock } = require('./writeLock')
const sqlite3 = require('sqlite3')

const DAY = 24 * 60 * 60 * 1000
const CHECK_INTERVAL = 30_000
// While a user is actively reviewing titles, coalesce bursts of changes rather
// than rebuilding one big score window after every few decisions.
const MIN_REFRESH_INTERVAL = 2 * 60_000
const CHUNK = 500
const META_KEY = 'recommendation_cache_v1'
const states = new WeakMap()

// Derived, local-only scores, never title metadata. Retain the immediately
// previous generation until the next publish so in-flight page reads are safe.
const RECOMMENDATION_CACHE_DDL = `CREATE TABLE IF NOT EXISTS catalog_recommendation_scores (
  generation INTEGER NOT NULL,
  catalog_key TEXT NOT NULL,
  score REAL NOT NULL,
  PRIMARY KEY (generation, catalog_key)
) WITHOUT ROWID;`

const all = (db, sql, params = []) => new Promise((resolve, reject) =>
  db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows || [])))
const run = (db, sql, params = []) => new Promise((resolve, reject) =>
  db.run(sql, params, function(error) { if (error) reject(error); else resolve(this.changes) }))
const yieldTurn = () => new Promise(resolve => setImmediate(resolve))

// A small local-membership fingerprint, probed once per short lease rather
// than per page. A full catalog/profile rebuild remains daily at most unless
// the user's explicit preferences or catalog contents actually change.
const fingerprint = async db => {
  const [row] = await all(db, `SELECT
    (SELECT COUNT(*) || ':' || COALESCE(SUM(CASE WHEN is_favorite=1 THEN record_id ELSE 0 END),0) FROM games) AS games,
    (SELECT COUNT(*) || ':' || COALESCE(MAX(date_added),0) FROM versions) AS versions,
    (SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at),0) || ':' ||
      COALESCE(SUM(record_id * ROUND(COALESCE(${buildRatingAverageSql('r')},0)*1000)),0)
      FROM game_personal_ratings r) AS ratings,
    (SELECT COUNT(*) || ':' || COALESCE(SUM(wishlist_id),0) FROM wishlist_entries) AS wishlist,
    (SELECT COUNT(*) || ':' || COALESCE(SUM(blacklist_id),0) FROM blacklist_entries) AS blacklist,
    (SELECT value FROM catalog_index_meta WHERE key='built_at') AS built,
    (SELECT COUNT(*) FROM catalog_index) AS catalogCount`)
  return JSON.stringify(row)
}

const loadMetadata = async db => {
  const [row] = await all(db, 'SELECT value FROM catalog_index_meta WHERE key=?', [META_KEY])
  try {
    const value = JSON.parse(row?.value)
    return Number.isSafeInteger(value?.generation) && Number.isFinite(value?.builtAt) ? value : null
  } catch { return null }
}

const writeChunk = (db, generation, rows) => withWriteLock('recommendations.scoreChunk', () =>
  run(db, `INSERT INTO catalog_recommendation_scores(generation,catalog_key,score)
    SELECT ?, json_extract(value,'$[0]'), json_extract(value,'$[1]') FROM json_each(?)`,
  [generation, JSON.stringify(rows.map(row => [row.catalog_key, row.score]))]))

// Score all eligible catalog identities once; filtering, acquisition, hidden
// creators/title exclusions and metadata stay on the regular live query path.
const computeScores = async (db, profile) => {
  const rank = rankingSql(profile)
  const sql = `${rank.withSql},
    scored AS (SELECT ci.catalog_key, ${rank.scoreSql} AS score FROM catalog_index ci ${rank.joins})
    SELECT scored.catalog_key, scored.score FROM scored WHERE scored.score <> 0`
  // The score pass is a read-only WAL snapshot on a separate worker/connection,
  // so a Browse page doesn't queue behind a long scoring SELECT. No duplicate
  // database and no long write transaction. In-memory fixtures use the caller.
  if (!db.filename || db.filename === ':memory:') return all(db, sql, rank.params)
  let reader
  try {
    await new Promise((resolve, reject) => {
      reader = new sqlite3.Database(db.filename, sqlite3.OPEN_READONLY, err => err ? reject(err) : resolve())
    })
    reader.configure('busyTimeout', 5000)
    return await all(reader, sql, rank.params)
  } finally {
    if (reader) await new Promise(resolve => reader.close(() => resolve()))
  }
}

const cleanup = async (db, generation, previous) => {
  // Also discards any interrupted staging generations from a prior launch.
  // Limit each deletion so the ordinary write queue can continue.
  while (await withWriteLock('recommendations.cleanup', () => run(db, `
    DELETE FROM catalog_recommendation_scores WHERE (generation,catalog_key) IN (
      SELECT generation,catalog_key FROM catalog_recommendation_scores
      WHERE generation NOT IN (?,?) LIMIT ${CHUNK})`, [generation, previous || generation]))) {
    await yieldTurn()
  }
}

const getState = db => {
  let state = states.get(db)
  if (!state) {
    state = {metadata:null, nextCheck:0, job:null, profile:null, onReady:null, cleaned:false}
    state.loaded = loadMetadata(db).then(meta => { state.metadata = meta })
    states.set(db, state)
  }
  return state
}

const check = async (db, state) => {
  const signature = await fingerprint(db)
  const prior = state.metadata
  const age = prior ? Date.now() - prior.builtAt : Infinity
  if (prior && age < DAY && (prior.signature === signature || age < MIN_REFRESH_INTERVAL)) {
    if (!state.cleaned) {
      await cleanup(db, prior.generation, prior.previous)
      state.cleaned = true
    }
    return null
  }
  // A single coalesced profile rebuild also serves a cold Discovery queue.
  return {signature, profile: await getAffinityProfile(db, true)}
}

// Stage in small writes with no lock held while computing scores. A failed
// refresh never publishes a partial generation; the existing order remains.
const refresh = async (db, state, build) => {
  if (!build) return
  const previous = state.metadata?.generation || null
  const generation = Math.max(Date.now(), (previous || 0) + 1)
  const rows = await computeScores(db, build.profile)
  for (let i = 0; i < rows.length; i += CHUNK) {
    await writeChunk(db, generation, rows.slice(i, i + CHUNK))
    await yieldTurn()
  }
  // Do not publish scores over an index that started a rebuild during the
  // read snapshot. The next coalesced request can retry against the new index.
  const stamp = await all(db, "SELECT key,value FROM catalog_index_meta WHERE key IN ('built_at','stale')")
  const status = Object.fromEntries(stamp.map(row => [row.key,row.value]))
  if (status.stale === '1' || (status.built_at ?? null) !== JSON.parse(build.signature).built) {
    await cleanup(db, previous || 0, state.metadata?.previous)
    return
  }
  const metadata = {generation, previous, signature:build.signature, builtAt:Date.now()}
  await withWriteLock('recommendations.publish', () => run(db, `INSERT INTO catalog_index_meta(key,value)
    VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, [META_KEY, JSON.stringify(metadata)]))
  state.metadata = metadata
  try { state.onReady?.({generation}) } catch { /* window may have closed */ }
  await cleanup(db, generation, previous)
  state.cleaned = true
}

// Called only for Recommended Browse/Discovery. Warm page loads read the small
// in-memory generation; first use reads one metadata row and returns promptly
// while one background refresh checks freshness and builds as needed.
async function requestRecommendationCache(db, onReady) {
  const state = getState(db)
  await state.loaded
  if (typeof onReady === 'function') state.onReady = onReady
  if (!state.job && Date.now() >= state.nextCheck) {
    state.nextCheck = Date.now() + CHECK_INTERVAL
    const build = yieldTurn().then(() => check(db, state))
    state.profile = build.then(value => value?.profile || null)
    // The gallery doesn't await this promise: ensure an error is handled there
    // as well as in the background job, while cold Discovery can still retry.
    state.profile.catch(() => {})
    state.job = build.then(value => refresh(db, state, value))
      .catch(err => console.warn('Recommendation cache refresh failed:', err.message))
      .finally(() => { state.job = null; state.profile = null })
  }
  return {generation:state.metadata?.generation || 0, profile:state.profile, refreshing:state.job}
}

// The live-source fallback (e.g. while a catalog index rebuilds) may
// still use the last complete score generation without starting a refresh.
async function readRecommendationGeneration(db) {
  const state = getState(db)
  await state.loaded
  return state.metadata?.generation || 0
}

module.exports = {RECOMMENDATION_CACHE_DDL, requestRecommendationCache, readRecommendationGeneration}
