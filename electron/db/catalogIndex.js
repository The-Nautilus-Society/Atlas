'use strict'

// ── Browse-mode catalog index ────────────────────────────────────────────────
//
// Browse mode used to build its result set from a four-branch UNION ALL of
// atlas/steam/gog/lewdcorner data, then apply WHERE / ORDER BY / LIMIT to the
// whole thing. Two problems made that unusable on a real catalog:
//
//   1. `steam_branch_base` excluded appids already linked to an atlas entry via
//      atlas_data.external_ids using five CORRELATED `LIKE` patterns against
//      atlas_data. That is O(steam_data x atlas_data x 5) — measured at 94s for
//      3,000 x 32,000 rows, and it grows every time a user lazily fetches Steam
//      metadata. It also silently MISSED the `{"steam_id": "123"}` shape
//      (only the no-space variant was listed for that key while steam_appid had
//      both), so those appids leaked into Browse as duplicate standalone tiles.
//
//   2. Any ORDER BY forced SQLite to materialise all ~32k wide union rows and
//      sort them before taking 250. With no ORDER BY the same query streamed in
//      8ms; with the date sort it took 553ms. Browse always defaults to
//      newest-first, so that cost was paid on every entry.
//
// Both are fixed by projecting one narrow row per browse tile into
// `catalog_index` — only the columns needed to FILTER and SORT — and hydrating
// the surviving page from the source tables afterwards. Measured on a
// 32,000-entry catalog: newest-first with no filters 0.2ms, COUNT 0.0ms,
// hydrate of 250 rows 2.7ms. Table plus all indexes is ~15MB.
//
// Dates are stored pre-parsed as (tier, ms) integer pairs rather than the
// per-row CASE expression the queries used to evaluate three times per row.
// `tier` encodes the ordering rule the old ORDER BY expressed inline — real
// dates first, implausible future dates next, missing dates last — so
// `ORDER BY <x>_tier ASC, <x>_ms DESC` is satisfiable straight from an index
// with early termination instead of a temp b-tree.
//
// Freshness: rebuilt incrementally as catalog updates land (see
// electron/db/updates.js) and when a title's local install state changes.
// A full rebuild is available from Settings -> Database. `catalog_index_meta`
// carries the schema version so a shipped change to the projection forces one
// rebuild rather than silently serving a stale shape.

const dbModule = require('./index')
const { syntheticTitle, FALLBACK_CREATOR } = require('../library/catalogIdentity')
const { buildRatingAverageSql } = require('./ratingCategories')
const {
  SEARCH_PREFIX_FIELDS, LEGACY_SEARCH_TYPE_FIELDS,
  indexColumnsForSearchFieldIds, normalizeSearchFieldIds,
} = require('./searchFields')
const { extractUrlId } = require('./urlIdExtractor')
const { hasGamesPlusAccess } = require('../accounts/accountStore')
const { buildTagsFilterValue, normalizeTagText, normalizeTagList } = require('./tagTokens')
const { readCanonicalTagSnapshot } = require('./canonicalTags')
const {readCreatorSnapshot}=require('./creatorIdentity')
const {catalogCreatorProjection,creatorSearchPredicate}=require('./creatorProjection')
const { escapeLike } = require('./tagFilterSql')
const { buildBlacklistExclusionSql } = require('./blacklistSql')
const { catalogScopePredicate, needsCatalogScope, hasCatalogBlacklist, readCatalogLibraryScope } = require('./catalogLibraryScope')

// A search payload may carry `fields` (current) or `type` (legacy). Neither
// present means the caller wants the default set.
const resolveSearchFields = (search = {}) => {
  if (Array.isArray(search.fields) && search.fields.length > 0) {
    return normalizeSearchFieldIds(search.fields)
  }
  const legacy = LEGACY_SEARCH_TYPE_FIELDS[String(search.type || 'all').trim()]
  return normalizeSearchFieldIds(legacy)
}
const getDb = () => dbModule.db
const { withTransaction, isWriteLockBusy } = require('./writeLock')

// Bump when the projection (columns, tier semantics, source precedence)
// changes. A mismatch marks the index stale and triggers one rebuild.
// 5: atlas_external_steam gained is_dlc/parent_appid. The table is rebuilt
// from external_ids, so a bump is what makes an existing install pick the
// new columns up instead of keeping a schema-4 table with every appid
// typed as a game.

// 6: catalog_index gained tags_filter (comma-joined normalized tokens) + catalog_index_tags
// indexed tag map for fast exact-token filtering (LIKE with leading wildcard
// cannot use an index) so the tag include/exclude filter is exact-token rather
// than substring over tags_text. Reuses the ADD-COLUMN path so existing installs
// migrate without a full DROP/CREATE.
const CATALOG_INDEX_VERSION = 7

const CHUNK_SIZE = 2000

const dbRun = (sql, params = []) =>
  new Promise((resolve, reject) => {
    getDb().run(sql, params, function (err) {
      if (err) reject(err)
      else resolve(this)
    })
  })

const dbAll = (sql, params = []) =>
  new Promise((resolve, reject) => {
    getDb().all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])))
  })

const dbGet = (sql, params = []) =>
  new Promise((resolve, reject) => {
    getDb().get(sql, params, (err, row) => (err ? reject(err) : resolve(row)))
  })

const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve))

// ── date parsing ─────────────────────────────────────────────────────────────

// Faithful JS mirror of the `dateMsExpression` CASE this replaces, so a rebuilt
// index sorts identically to the old inline expression. The catalog carries all
// three shapes in the same column, which is exactly why it could never be
// indexed in SQL:
//   - 'YYYYMMDD'            (8 digits, no separators)
//   - epoch seconds or ms   (all digits; >1e11 is treated as already-ms)
//   - anything strftime()   accepts, e.g. 'YYYY-MM-DD'
// Returns null for empty/unparseable values, matching the SQL's NULL.
const parseDateToMs = (value) => {
  if (value === null || value === undefined) return null
  const raw = String(value).trim()
  if (raw === '') return null

  const allDigits = /^[0-9]+$/.test(raw)

  if (allDigits && raw.length === 8) {
    const year = Number(raw.slice(0, 4))
    const month = Number(raw.slice(4, 6))
    const day = Number(raw.slice(6, 8))
    // Matches strftime()'s exact behaviour, verified against SQLite 3.45:
    // month outside 1-12 or day outside 1-31 yields NULL, but a day that is
    // merely too long for its month ROLLS OVER ('20260230' -> 2026-03-02)
    // rather than failing. Date.UTC() normalizes the same way, so the range
    // guards below are the whole of the difference — do not add a round-trip
    // check here, or those rows would fall to the "no date" tier and sort to
    // the end of newest-first instead of keeping their old position.
    if (month < 1 || month > 12 || day < 1 || day > 31) return null
    const ms = Date.UTC(year, month - 1, day)
    return Number.isFinite(ms) ? ms : null
  }

  if (allDigits) {
    const n = Number(raw)
    if (!Number.isFinite(n)) return null
    return n > 100000000000 ? n : n * 1000
  }

  const iso = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00Z` : raw
  const parsed = Date.parse(iso)
  return Number.isFinite(parsed) ? parsed : null
}

// Ordering tier, matching the old ORDER BY's inline CASE: 0 = a real date,
// 1 = a future date (mis-scraped thread_updated values that would otherwise
// pin themselves to the top of newest-first), 2 = no date at all.
//
// Future-ness is evaluated at index-write time, not read time, because a
// read-time comparison against now() is not indexable. A date can therefore sit
// in tier 1 until the next refresh moves it to tier 0; refreshes ride along with
// catalog updates (hourly in practice), and a future timestamp is bad data
// regardless, so the bounded staleness is not worth losing the index over.
const dateTier = (ms, nowMs) => {
  if (ms === null) return 2
  return ms > nowMs ? 1 : 0
}

const toNumberOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

const bestOf = (a, b) => {
  const x = toNumberOrNull(a) || 0
  const y = toNumberOrNull(b) || 0
  const best = Math.max(x, y)
  return best > 0 ? best : null
}

const joinText = (...parts) => {
  const seen = new Set()
  for (const part of parts) {
    if (part === null || part === undefined) continue
    const text = String(part).trim().toLowerCase()
    if (text) seen.add(text)
  }
  return seen.size ? Array.from(seen).join(' ') : null
}
// Rule metadata is identical to the hydrated title, including the escaped
// engine display value; storefront inferred censorship never gains provenance.
const ruleMetadata = row => ({
  language:row.language, censored:row.censored, censoredSource:row.censoredSource,
  engine:row.engine==null?null:String(row.engine).replace(/''/g,"'"), category:row.category, status:row.status,
})
const projectedTags = (resolver,row,rawText,...sources) => {
  const raw = sources.map(([,value])=>value)
  if (!resolver?.active) return [rawText, buildTagsFilterValue(...raw)]
  const entries=resolver.projectTags(ruleMetadata(row),...sources)
  return [rawText,entries.map(entry=>entry.tag).join(',')]
}


// ── external_ids -> steam appid extraction ───────────────────────────────────

// Replaces the five correlated LIKE patterns. Parsing the JSON is immune to the
// whitespace and key-order variation that made the LIKE list miss
// `{"steam_id": "123"}`, and it covers the array form in one place.
//
// Returns typed entries rather than bare ids. The server exports a game's DLC
// appids under their own keys (steam_dlc_appids / steam_dlc_parents) while
// steam_appids keeps its old meaning -- EVERY appid for the game -- so an id
// appearing in both is a DLC, and an id in steam_appids alone is the game. A
// package predating those keys yields all-game entries, which is exactly how
// this behaved before.
const toAppId = (value) => {
  const n = Number.parseInt(String(value ?? '').trim(), 10)
  return Number.isInteger(n) && n > 0 ? n : null
}

const parseExternalIdsBlob = (rawExternalIds) => {
  if (!rawExternalIds) return null
  let parsed
  try {
    parsed = typeof rawExternalIds === 'object' ? rawExternalIds : JSON.parse(rawExternalIds)
  } catch {
    return null
  }
  return parsed && typeof parsed === 'object' ? parsed : null
}

// steam_dlc_parents is keyed by the PARENT's kind, then the parent's id:
//   {"steam": {"1000": ["2001", "2002"]}}
// Only a steam parent yields a parent_appid; a DLC parented to a GOG or itch
// entry (which manualLinks.js permits) is still a DLC, just with no steam
// parent to point at.
const steamDlcParentsByAppId = (parsed) => {
  const out = new Map()
  const groups = parsed?.steam_dlc_parents
  if (!groups || typeof groups !== 'object') return out
  const steamGroup = groups.steam
  if (!steamGroup || typeof steamGroup !== 'object') return out
  for (const [parentRaw, children] of Object.entries(steamGroup)) {
    const parent = toAppId(parentRaw)
    if (!parent || !Array.isArray(children)) continue
    for (const child of children) {
      const appid = toAppId(child)
      if (appid) out.set(appid, parent)
    }
  }
  return out
}

// `{ appid, isDlc, parentAppId }`, one per distinct appid.
const extractSteamAppIds = (rawExternalIds) => {
  const parsed = parseExternalIdsBlob(rawExternalIds)
  if (!parsed) return []

  const candidates = []
  for (const key of ['steam_appid', 'steam_id', 'steamAppId', 'steamId']) {
    const value = parsed[key]
    if (value !== null && value !== undefined && value !== '') candidates.push(value)
  }
  for (const key of ['steam_appids', 'steamAppIds']) {
    const list = parsed[key]
    if (Array.isArray(list)) {
      for (const value of list) {
        if (value !== null && value !== undefined && value !== '') candidates.push(value)
      }
    }
  }

  const dlcIds = new Set()
  for (const key of ['steam_dlc_appids', 'steamDlcAppIds']) {
    const list = parsed[key]
    if (!Array.isArray(list)) continue
    for (const value of list) {
      const appid = toAppId(value)
      // A DLC id may be absent from steam_appids on a hand-edited blob, so it
      // is added as a candidate too rather than being silently skipped.
      if (appid) { dlcIds.add(appid); candidates.push(appid) }
    }
  }

  const parents = steamDlcParentsByAppId(parsed)
  const seen = new Set()
  const out = []
  for (const candidate of candidates) {
    const appid = toAppId(candidate)
    if (!appid || seen.has(appid)) continue
    seen.add(appid)
    const isDlc = dlcIds.has(appid)
    out.push({
      appid,
      isDlc,
      // A parent only means anything for a DLC, and only when the parent is
      // itself a steam appid.
      parentAppId: isDlc ? (parents.get(appid) ?? null) : null,
    })
  }
  return out
}

// ── schema ───────────────────────────────────────────────────────────────────

const CATALOG_INDEX_DDL = [
  require('./catalogRecommendationCache').RECOMMENDATION_CACHE_DDL,
  `CREATE TABLE IF NOT EXISTS catalog_index (
     catalog_key      TEXT PRIMARY KEY,
     record_id        TEXT NOT NULL,
     source           TEXT NOT NULL,
     atlas_id         INTEGER,
     steam_id         INTEGER,
     gog_id           INTEGER,
     lc_id            INTEGER,
     f95_id           INTEGER,
     local_record_id  INTEGER,
     is_installed     INTEGER NOT NULL DEFAULT 0,
     title            TEXT,
     short_name       TEXT,
     creator          TEXT,
     engine           TEXT,
     category         TEXT,
     status           TEXT,
     censored         TEXT,
     language         TEXT,
     tags_text        TEXT,
     tags_filter      TEXT,
     search_text      TEXT,
     site_url         TEXT,
     rating_best      REAL,
     likes_best       REAL,
     thread_updated_tier INTEGER NOT NULL DEFAULT 2,
     thread_updated_ms   INTEGER,
     thread_publish_tier INTEGER NOT NULL DEFAULT 2,
     thread_publish_ms   INTEGER,
     release_date_tier   INTEGER NOT NULL DEFAULT 2,
     release_date_ms     INTEGER,
     f95_latest_order REAL,
     has_steam_link   INTEGER NOT NULL DEFAULT 0,
     original_name    TEXT
   );`,

  // (steam_appid -> atlas_id) resolved from atlas_data.external_ids. Replaces
  // the correlated-LIKE NOT EXISTS with a primary-key probe.
  //
  // is_dlc says whether this appid is an add-on rather than the game itself,
  // and parent_appid which game it belongs to. Both come from the server's
  // atlas_manual_links, where an admin types every store link -- but the export
  // used to flatten a base game and its DLC into one steam_appids array, so
  // this table could not represent the difference and every appid looked like a
  // game. Defaults keep an older package (no *_dlc_* keys) behaving as before.
  `CREATE TABLE IF NOT EXISTS atlas_external_steam (
     steam_appid  INTEGER NOT NULL,
     atlas_id     INTEGER NOT NULL,
     is_dlc       INTEGER NOT NULL DEFAULT 0,
     parent_appid INTEGER,
     PRIMARY KEY (steam_appid, atlas_id)
   );`,

  `CREATE TABLE IF NOT EXISTS catalog_index_tags (
     catalog_key TEXT NOT NULL,
     tag         TEXT NOT NULL,
     PRIMARY KEY (catalog_key, tag)
   );`,

  `CREATE TABLE IF NOT EXISTS catalog_index_meta (
     key   TEXT PRIMARY KEY,
     value TEXT
   );`,
]

// Composite (tier, ms DESC) indexes are what let the default newest-first sort
// be answered straight from an index with early termination. The trailing
// title/catalog_key columns match the ORDER BY tiebreakers so the index covers
// the whole ordering rather than only its leading terms.
const CATALOG_INDEX_INDEXES = [
  // The trailing title term MUST carry COLLATE NOCASE to match the ORDER BY.
  // Without it the index satisfies only (tier, ms DESC) and SQLite falls back to
  // "USE TEMP B-TREE FOR RIGHT PART OF ORDER BY" to resolve the title
  // tiebreaker — a collation mismatch silently costs the sort.
  //
  // Renamed with a _v2 suffix because CREATE INDEX IF NOT EXISTS will not
  // replace an existing index of the same name, so installs that already built
  // the BINARY-collated version would keep it forever. The old names are dropped
  // just below; both are cheap no-ops after the first launch.
  `DROP INDEX IF EXISTS idx_catalog_index_thread_updated;`,
  `DROP INDEX IF EXISTS idx_catalog_index_thread_publish;`,
  `DROP INDEX IF EXISTS idx_catalog_index_release_date;`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_thread_updated_v2
     ON catalog_index(thread_updated_tier, thread_updated_ms DESC, title COLLATE NOCASE, catalog_key);`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_thread_publish_v2
     ON catalog_index(thread_publish_tier, thread_publish_ms DESC, title COLLATE NOCASE, catalog_key);`,
  // Kept for future use; no sort or filter reads release_date today.
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_release_date_v2
     ON catalog_index(release_date_tier, release_date_ms DESC, title COLLATE NOCASE, catalog_key);`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_atlas_id
     ON catalog_index(atlas_id DESC, title COLLATE NOCASE, catalog_key);`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_title
     ON catalog_index(title COLLATE NOCASE, catalog_key);`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_creator
     ON catalog_index(creator COLLATE NOCASE, catalog_key);`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_rating
     ON catalog_index(rating_best DESC, title);`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_likes
     ON catalog_index(likes_best DESC, title);`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_f95_order
     ON catalog_index(f95_latest_order DESC, title);`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_source ON catalog_index(source);`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_installed ON catalog_index(is_installed);`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_category ON catalog_index(category COLLATE NOCASE);`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_engine ON catalog_index(engine COLLATE NOCASE);`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_status ON catalog_index(status COLLATE NOCASE);`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_local_record ON catalog_index(local_record_id);`,
  `CREATE INDEX IF NOT EXISTS idx_atlas_external_steam_atlas
     ON atlas_external_steam(atlas_id);`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_index_tags_tag
     ON catalog_index_tags(tag);`,
]

// Columns added to a table that already exists on installs in the wild.
//
// CREATE TABLE IF NOT EXISTS is a no-op against an existing table, so widening
// the DDL alone reaches new installs only -- an upgrade kept its old table and
// the first rebuild died on
//   SQLITE_ERROR: table atlas_external_steam has no column named is_dlc
// which failed the whole background build, leaving Browse on the slow union
// path indefinitely.
//
// Every column here must be nullable or defaulted, since ADD COLUMN applies it
// to existing rows. Values are filled by the rebuild that the
// CATALOG_INDEX_VERSION bump forces, so a migrated row is briefly untyped
// (is_dlc 0) rather than wrong -- which is also what a package predating the
// server's DLC keys yields.
const CATALOG_INDEX_ADDED_COLUMNS = [
  ['atlas_external_steam', 'is_dlc', 'INTEGER NOT NULL DEFAULT 0'],
  ['atlas_external_steam', 'parent_appid', 'INTEGER'],
  ['catalog_index', 'tags_filter', 'TEXT'],
  ['catalog_index', 'original_name', 'TEXT'],
]

// The ALTER statements a database with these columns still needs. Pure, so the
// upgrade path is tested by calling THIS rather than by a test reimplementing
// the same loop -- a copy passes whatever the real one does.
//
// `existingByTable` maps a table name to the column names it currently has.
const catalogIndexAddColumnStatements = (existingByTable = {}) => {
  const statements = []
  const seen = new Map()
  for (const [table, column, type] of CATALOG_INDEX_ADDED_COLUMNS) {
    if (!seen.has(table)) {
      seen.set(table, new Set((existingByTable[table] || []).map((c) => String(c))))
    }
    if (seen.get(table).has(column)) continue
    statements.push(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
    seen.get(table).add(column)
  }
  return statements
}

const ensureAddedColumns = async () => {
  const existingByTable = {}
  for (const [table] of CATALOG_INDEX_ADDED_COLUMNS) {
    if (existingByTable[table]) continue
    // PRAGMA rather than catching the duplicate-column error, so a genuine
    // failure (locked db, missing table) is not swallowed along with it.
    const info = await dbAll(`PRAGMA table_info(${table})`)
    existingByTable[table] = info.map((c) => String(c.name))
  }
  for (const sql of catalogIndexAddColumnStatements(existingByTable)) await dbRun(sql)
}

const ensureCatalogIndexSchema = async () => {
  for (const ddl of CATALOG_INDEX_DDL) await dbRun(ddl)
  // After CREATE (so the table exists on a fresh install) and before the
  // indexes, which may reference a migrated column.
  await ensureAddedColumns()
  for (const ddl of CATALOG_INDEX_INDEXES) await dbRun(ddl)
}

// ── meta ─────────────────────────────────────────────────────────────────────

const getMeta = async (key) => {
  try {
    const row = await dbGet(`SELECT value FROM catalog_index_meta WHERE key = ?`, [key])
    return row ? row.value : null
  } catch {
    return null
  }
}

const setMeta = (key, value) =>
  dbRun(`INSERT INTO catalog_index_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value === null || value === undefined ? null : String(value)])

const LAST_SEEN_ATLAS_ID_KEY = 'last_seen_atlas_id'
const LAST_TRACKED_ATLAS_ID_KEY = 'last_tracked_atlas_id'

// Only whole numbers count as a floor; an empty value reads as absent. No
// schema build here: a missing table leaves the list unfiltered.
const readWatermark = async (key) => {
  const stored = await getMeta(key)
  if (stored === null || stored === '') return null
  const value = Number(stored)
  return Number.isInteger(value) ? value : null
}

// Maps a Last Seen mode to the watermark floor to filter on. An unrecognised
// mode is deliberately treated as no filter, hence null without reading.
const readLastSeenFloor = async (mode) => {
  if (mode === 'startup') return readWatermark(LAST_SEEN_ATLAS_ID_KEY)
  if (mode === 'tracked') return readWatermark(LAST_TRACKED_ATLAS_ID_KEY)
  return null
}

// One transaction, so a shrinking catalog or a second advance cannot land
// between read and write. An empty catalog leaves the key untouched, not 0.
const advanceWatermark = async (key) => {
  await ensureCatalogIndexSchema()
  return withTransaction('catalogIndex.watermark', dbRun, async () => {
    const stored = await readWatermark(key)
    const row = await dbGet(`SELECT MAX(atlas_id) AS m FROM atlas_data`)
    const max = row && Number.isInteger(row.m) ? row.m : null
    if (max === null) return stored
    const next = stored === null ? max : Math.max(stored, max)
    await setMeta(key, String(next))
    return next
  })
}

// last_seen climbs on every launch. last_tracked is written only while absent,
// so a launch never slides an existing floor forward.
const bootstrapLastSeenWatermarks = async () => {
  const seen = await advanceWatermark(LAST_SEEN_ATLAS_ID_KEY)
  const existingTracked = await readWatermark(LAST_TRACKED_ATLAS_ID_KEY)
  const tracked = existingTracked === null ? await advanceWatermark(LAST_TRACKED_ATLAS_ID_KEY) : existingTracked
  return { seen, tracked }
}

// Bumped by every markCatalogIndexStale(). A full rebuild notes it at the start
// and clears `stale` only if nothing re-marked the index while it ran: a sync
// that lands between chunks may have changed rows already indexed (#500).
let _staleGeneration = 0

const markCatalogIndexStale = async (reason = 'unspecified') => {
  _staleGeneration += 1
  try {
    await setMeta('stale', '1')
    await setMeta('stale_reason', reason)
  } catch (err) {
    console.warn('Could not mark catalog index stale:', err.message)
  }
}

// `ready` is what Browse gates on. It is deliberately conservative: a version
// mismatch, an explicit stale flag, or an empty table on a non-empty catalog all
// report not-ready so the UI shows build progress rather than an empty grid that
// reads as "no results".
const getCatalogIndexStatus = async ({ readOnly = false } = {}) => {
  try {
    // Full client check must report a missing/stale schema without creating it.
    if (!readOnly) await ensureCatalogIndexSchema()
    const [versionRaw, builtAt, staleRaw, staleReason, tagRevision, tagSnapshot] = await Promise.all([
      getMeta('version'), getMeta('built_at'), getMeta('stale'), getMeta('stale_reason'), getMeta('tag_generation'), readCanonicalTagSnapshot(getDb()),
    ])
    const countRow = await dbGet(`SELECT COUNT(*) AS c FROM catalog_index`)
    const sourceRow = await dbGet(`SELECT COUNT(*) AS c FROM atlas_data`)
    const rowCount = countRow?.c || 0
    const sourceCount = sourceRow?.c || 0
    const version = Number(versionRaw) || 0
    const stale = staleRaw === '1' || tagRevision !== tagSnapshot.generation
    const versionMatches = version === CATALOG_INDEX_VERSION
    return {
      ready: versionMatches && !stale && (rowCount > 0 || sourceCount === 0),
      version,
      expectedVersion: CATALOG_INDEX_VERSION,
      rowCount,
      sourceCount,
      builtAt: builtAt ? Number(builtAt) : null,
      stale,
      staleReason: stale ? staleReason : null,
    }
  } catch (err) {
    return {
      ready: false, version: 0, expectedVersion: CATALOG_INDEX_VERSION,
      rowCount: 0, sourceCount: 0, builtAt: null, stale: true,
      staleReason: err.message,
    }
  }
}

// ── steam link resolution ────────────────────────────────────────────────────

const rebuildAtlasExternalSteam = async ({ onProgress } = {}) => {
  await ensureCatalogIndexSchema()
  const rows = await dbAll(
    `SELECT atlas_id, external_ids FROM atlas_data
      WHERE external_ids IS NOT NULL AND external_ids != ''`)

  const pairs = []
  for (const row of rows) {
    for (const entry of extractSteamAppIds(row.external_ids)) {
      pairs.push([entry.appid, row.atlas_id, entry.isDlc ? 1 : 0, entry.parentAppId])
    }
  }

  await withTransaction('catalogIndex.steamLinks', dbRun, async () => {
    await dbRun('DELETE FROM atlas_external_steam')
    for (let i = 0; i < pairs.length; i += CHUNK_SIZE) {
      const slice = pairs.slice(i, i + CHUNK_SIZE)
      const values = slice.map(() => '(?, ?, ?, ?)').join(', ')
      await dbRun(
        `INSERT OR IGNORE INTO atlas_external_steam
           (steam_appid, atlas_id, is_dlc, parent_appid) VALUES ${values}`,
        slice.flat())
      if (typeof onProgress === 'function') {
        try { onProgress({ phase: 'steam-links', processed: Math.min(i + CHUNK_SIZE, pairs.length), total: pairs.length }) }
        catch { /* a throwing reporter must never break the rebuild */ }
      }
    }
  })
  return { pairs: pairs.length, scanned: rows.length }
}

// ── projection ───────────────────────────────────────────────────────────────

const CATALOG_INDEX_COLUMNS = [
  'catalog_key', 'record_id', 'source', 'atlas_id', 'steam_id', 'gog_id', 'lc_id',
  'f95_id', 'local_record_id', 'is_installed', 'title', 'short_name', 'creator',
  'engine', 'category', 'status', 'censored', 'language', 'tags_text', 'tags_filter', 'search_text',
  'site_url', 'rating_best', 'likes_best',
  'thread_updated_tier', 'thread_updated_ms',
  'thread_publish_tier', 'thread_publish_ms',
  'release_date_tier', 'release_date_ms',
  'f95_latest_order', 'has_steam_link', 'original_name',
]

// Mirrors atlas_branch_base's source precedence and COALESCE chains. Kept in one
// place so the projection and the hydrate query cannot drift apart.
const ATLAS_SOURCE_QUERY = `
  SELECT
    a.atlas_id, a.title, a.short_name, a.original_name,
    COALESCE(NULLIF(a.creator, ''), a.developer)               AS creator,
    a.engine, a.status, a.release_date, a.tags AS atlas_tags,
    COALESCE(NULLIF(a.category, ''), MIN(s.category))          AS category,
    COALESCE(NULLIF(a.censored, ''), MIN(s.censored))          AS censored,
    CASE WHEN NULLIF(a.censored,'') IS NOT NULL THEN 'atlas' END AS censoredSource,
    COALESCE(NULLIF(a.language, ''), MIN(s.language))          AS language,
    f.f95_id, f.tags AS f95_tags, f.rating AS f95_rating, f.likes AS f95_likes,
    f.thread_updated, f.thread_publish_date, f.f95_latest_order,
    f.site_url AS f95_site_url,
    l.lc_id, COALESCE(l.tier,'')<>'Free' AS lc_restricted, l.tags AS lc_tags, l.prefixes AS lc_prefixes,
    l.rating AS lc_rating, l.likes AS lc_likes,
    l.thread_updated AS lc_thread_updated, l.register_date AS lc_register_date,
    l.site_url AS lc_site_url,
    MIN(s.steam_id) AS steam_id,
    MIN(g.gog_id)   AS gog_id,
    MIN(s.release_date) AS steam_release_date,
    COALESCE(
      (SELECT MIN(am.record_id) FROM atlas_mappings am WHERE am.atlas_id = a.atlas_id),
      (SELECT MIN(fm.record_id) FROM f95_zone_mappings fm WHERE f.f95_id IS NOT NULL AND fm.f95_id = f.f95_id),
      (SELECT MIN(lm.record_id) FROM lewdcorner_mappings lm WHERE l.lc_id IS NOT NULL AND lm.lc_id = l.lc_id),
      (SELECT MIN(sm.record_id) FROM steam_mappings sm
         JOIN steam_data ms ON sm.steam_id = ms.steam_id
        WHERE ms.atlas_id = a.atlas_id)
    ) AS local_record_id
  FROM atlas_data a
  LEFT JOIN f95_zone_data   f ON f.atlas_id = a.atlas_id
  LEFT JOIN lewdcorner_data l ON l.atlas_id = a.atlas_id
  LEFT JOIN steam_data      s ON s.atlas_id = a.atlas_id
  LEFT JOIN gog_data        g ON g.atlas_id = a.atlas_id
`

const STEAM_WHERE = `
    FROM steam_data sd
    LEFT JOIN atlas_data a ON sd.atlas_id = a.atlas_id
    WHERE (sd.atlas_id IS NULL OR a.atlas_id IS NULL)
      AND NOT EXISTS (
        SELECT 1 FROM atlas_external_steam aes WHERE aes.steam_appid = sd.steam_id
      )`

const GOG_WHERE = `
    FROM gog_data gd
    LEFT JOIN atlas_data a ON gd.atlas_id = a.atlas_id
    WHERE (gd.atlas_id IS NULL OR a.atlas_id IS NULL)`

const LC_WHERE = `
    FROM lewdcorner_data ld
    LEFT JOIN atlas_data a ON ld.atlas_id = a.atlas_id
    WHERE (ld.atlas_id IS NULL OR a.atlas_id IS NULL)`


// The preview and live fallback use the same source precedence and orphan
// identities as the index, but never hydrate artwork, paths or provider content
// from an inaccessible LC thread. Keyset batches bound the transient scan.
async function* readRuleCatalogProjectionRows({signal,keys,chunkSize=CHUNK_SIZE}={}) {
  const restricted=Array.isArray(keys)
  const buckets={atlas:[],steam:[],gog:[],lewdcorner:[]}
  if(restricted)for(const key of keys){
    const match=/^(atlas|steam|gog|lewdcorner):([0-9]+)$/.exec(String(key))
    if(match&&Number.isSafeInteger(Number(match[2])))buckets[match[1]].push(Number(match[2]))
  }
  const branches=[
    ['atlas','atlas_id','a.atlas_id',ATLAS_SOURCE_QUERY,'WHERE',' GROUP BY a.atlas_id'],
    ['steam','steam_id','sd.steam_id',`SELECT sd.steam_id,sd.title,sd.engine,sd.release_state AS status,sd.category,sd.censored,sd.language,sd.tags ${STEAM_WHERE}`,'AND',''],
    ['gog','gog_id','gd.gog_id',`SELECT gd.gog_id,gd.title,gd.engine,gd.release_state AS status,gd.category,gd.censored,gd.language,gd.tags ${GOG_WHERE}`,'AND',''],
    ['lewdcorner','lc_id','ld.lc_id',`SELECT ld.lc_id,COALESCE(ld.tier,'')<>'Free' AS lc_restricted,ld.tags,ld.prefixes ${LC_WHERE}`,'AND',''],
  ]
  for(const [source,idField,column,query,keyword,group] of branches){
    if(restricted&&!buckets[source].length)continue
    let after=null
    for(;;){
      if(signal?.aborted)return
      const clauses=[],params=[]
      if(restricted){clauses.push(`${column} IN (SELECT value FROM json_each(?))`);params.push(JSON.stringify(buckets[source]))}
      if(after!==null){clauses.push(`${column}>?`);params.push(after)}
      const condition=clauses.length?` ${keyword} ${clauses.join(' AND ')}`:''
      const rows=await dbAll(`${query}${condition}${group} ORDER BY ${column} LIMIT ?`,[...params,chunkSize])
      if(!rows.length)break
      after=rows.at(-1)[idField]
      const batch=[]
      const access=hasGamesPlusAccess()
      for(const row of rows){
        const isRestrictedLc=row.lc_id!=null&&!access&&row.lc_restricted
        if(isRestrictedLc&&(source==='lewdcorner'||(!row.f95_id&&!row.steam_id&&!row.gog_id)))continue
        const sources=source==='atlas'?[['atlas',row.atlas_tags],['f95',row.f95_tags],...(!isRestrictedLc?[['lewdcorner',row.lc_tags],['lewdcorner',row.lc_prefixes]]:[])]:source==='lewdcorner'?[['lewdcorner',row.tags],['lewdcorner',row.prefixes]]:[[source,row.tags]]
        batch.push({key:`${source}:${row[idField]}`,title:source==='lewdcorner'?syntheticTitle(source,row[idField]):row.title,metadata:ruleMetadata(row),sources})
      }
      if(signal?.aborted)return
      if(batch.length)yield batch
      await yieldToLoop()
      if(rows.length<chunkSize)break
    }
  }
}

// During an index rebuild, use the same rule evaluator and a bound set of
// catalog keys rather than reimplementing Unicode matching in SQL. Index-ready
// page hydration supplies only its own keys; a full fallback scan is shared
// across concurrent count/page calls and expires on any DB mutation or access
// change. ponytail: short lease for rebuild windows, not a second index.
const fallbackRuleCache=new WeakMap()
async function readRuleCatalogMatches(resolver,wanted,keys){
  const targets=[...new Set(wanted)].sort()
  if(!resolver.rulesActive||!targets.length)return new Map()
  const pageKeys=Array.isArray(keys)&&keys.length?keys:undefined
  const scan=async()=>{
    const result=new Map(targets.map(tag=>[tag,[]]))
    for await(const batch of readRuleCatalogProjectionRows({keys:pageKeys}))for(const row of batch){
      for(const entry of resolver.derivedTags(row.metadata))if(result.has(entry.tag))result.get(entry.tag).push(row.key)
    }
    return result
  }
  if(pageKeys)return scan()
  const db=getDb(),stamp=await dbGet('SELECT total_changes() AS changes,(SELECT data_version FROM pragma_data_version) AS version')
  const signature=JSON.stringify([targets,stamp,hasGamesPlusAccess()])
  const existing=fallbackRuleCache.get(db)
  if(existing?.resolver===resolver&&existing.signature===signature&&Date.now()-existing.at<5000)return existing.pending
  const pending=scan()
  const entry={resolver,signature,at:Date.now(),pending}
  fallbackRuleCache.set(db,entry)
  pending.catch(()=>{if(fallbackRuleCache.get(db)===entry)fallbackRuleCache.delete(db)})
  return pending
}

const projectAtlasRow = (row, nowMs, resolver) => {
  const threadUpdatedMs = parseDateToMs(row.thread_updated || row.lc_thread_updated)
  const threadPublishMs = parseDateToMs(row.thread_publish_date || row.lc_register_date)
  const releaseDateMs = parseDateToMs(row.release_date || row.steam_release_date)
  const source = row.f95_id != null
    ? 'f95'
    : row.lc_id != null
      ? 'lewdcorner'
      : row.steam_id != null ? 'steam' : 'atlas'
  const title = row.title == null ? null : String(row.title)
  return [
    `atlas:${row.atlas_id}`,
    `catalog:${row.atlas_id}`,
    source,
    row.atlas_id,
    row.steam_id ?? null,
    row.gog_id ?? null,
    row.lc_id ?? null,
    row.f95_id ?? null,
    row.local_record_id ?? null,
    row.local_record_id != null ? 1 : 0,
    title,
    row.short_name ?? null,
    row.creator ?? null,
    row.engine ?? null,
    row.category ?? null,
    row.status ?? null,
    row.censored ?? null,
    row.language ?? null,
    ...projectedTags(resolver,row,joinText(row.atlas_tags,row.f95_tags,row.lc_tags,row.lc_prefixes),['atlas',row.atlas_tags],['f95',row.f95_tags],['lewdcorner',row.lc_tags],['lewdcorner',row.lc_prefixes]),
    joinText(title, row.short_name, row.creator, row.engine, row.status, row.category),
    row.f95_site_url || row.lc_site_url || null,
    bestOf(row.f95_rating, row.lc_rating),
    bestOf(row.f95_likes, row.lc_likes),
    dateTier(threadUpdatedMs, nowMs), threadUpdatedMs,
    dateTier(threadPublishMs, nowMs), threadPublishMs,
    dateTier(releaseDateMs, nowMs), releaseDateMs,
    toNumberOrNull(row.f95_latest_order),
    row.steam_id != null ? 1 : 0,
    row.original_name ?? null,
  ]
}

const insertProjectedRows = async (rows) => {
  if (rows.length === 0) return
  const cols = CATALOG_INDEX_COLUMNS.join(', ')
  const one = `(${CATALOG_INDEX_COLUMNS.map(() => '?').join(', ')})`
  for (let i = 0; i < rows.length; i += 500) {
    const slice = rows.slice(i, i + 500)
    await dbRun(
      `INSERT OR REPLACE INTO catalog_index (${cols}) VALUES ${slice.map(() => one).join(', ')}`,
      slice.flat())
  }
}

// Why a separate tag table: `tags_filter LIKE '%,token,%'` has a leading
// wildcard so no B-tree index on `tags_filter` can be used — it scans the
// whole table and concatenates per row. An indexed `catalog_index_tags(tag)`
// lets `EXISTS (SELECT 1 ... WHERE tag=?)` hit the index instead.
const insertCatalogIndexTags = async (rows) => {
  const tagRows = []
  for (const r of rows) {
    const key = r[0]
    const filter = r[19]
    if (!filter) continue
    const tags = String(filter).split(',').map((t) => t.trim()).filter(Boolean)
    for (const tag of tags) tagRows.push([key, tag])
  }
  if (tagRows.length === 0) return
  for (let i = 0; i < tagRows.length; i += 500) {
    const slice = tagRows.slice(i, i + 500)
    await dbRun(
      `INSERT OR IGNORE INTO catalog_index_tags (catalog_key, tag) VALUES ${slice.map(() => '(?, ?)').join(', ')}`,
      slice.flat())
  }
}

// ── full rebuild ─────────────────────────────────────────────────────────────

let _rebuildInFlight = null

// Chunked on purpose. node-sqlite3 runs statements on a threadpool so the event
// loop stays responsive, but every query shares one connection — a single
// long-running transaction would queue the library's own reads behind it and
// read as a freeze. Committing per chunk and yielding between chunks lets those
// reads interleave, so the app is usable while this runs in the background.
const _doRebuildCatalogIndex = async ({ onProgress, chunkSize = CHUNK_SIZE } = {}) => {
  const startedAt = Date.now()
  await ensureCatalogIndexSchema()

  const report = (payload) => {
    if (typeof onProgress !== 'function') return
    try { onProgress(payload) } catch { /* never let the reporter break the build */ }
  }

  report({ phase: 'start', processed: 0, total: 0, message: 'Preparing catalog index…' })

  const steam = await rebuildAtlasExternalSteam({ onProgress: report })

  const totalRow = await dbGet(`SELECT COUNT(*) AS c FROM atlas_data`)
  const total = totalRow?.c || 0

  await dbRun('DELETE FROM catalog_index')
  await dbRun('DELETE FROM catalog_index_tags')
  await setMeta('stale', '1')
  await setMeta('stale_reason', 'rebuild in progress')
  const staleGenerationAtStart = _staleGeneration
  const tagSnapshot = await readCanonicalTagSnapshot(getDb())

  const nowMs = Date.now()
  let processed = 0

  // Paged by key, not OFFSET: the lock is released between chunks, and a row
  // deleted below an OFFSET cursor shifts every later row back by one, so the
  // row at the boundary was never indexed (#500).
  let afterId = null
  for (;;) {
    const rows = await dbAll(
      afterId === null
        ? `${ATLAS_SOURCE_QUERY} GROUP BY a.atlas_id ORDER BY a.atlas_id LIMIT ?`
        : `${ATLAS_SOURCE_QUERY} WHERE a.atlas_id > ? GROUP BY a.atlas_id ORDER BY a.atlas_id LIMIT ?`,
      afterId === null ? [chunkSize] : [afterId, chunkSize])
    if (rows.length === 0) break
    afterId = rows[rows.length - 1].atlas_id

    const projected = rows.map((row) => projectAtlasRow(row, nowMs, tagSnapshot.resolver))
    // One transaction PER CHUNK, taken under the shared write lock. The lock is
    // released between chunks, so a concurrent catalog sync interleaves at a
    // transaction boundary instead of committing this one out from under us.
    await withTransaction('catalogIndex.chunk', dbRun, async () => {
      await insertProjectedRows(projected)
      await insertCatalogIndexTags(projected)
    })

    processed += rows.length
    report({
      phase: 'catalog', processed, total,
      message: `Indexing catalog (${processed.toLocaleString()} of ${total.toLocaleString()})…`,
    })
    await yieldToLoop()
    if (rows.length < chunkSize) break
  }

  const orphans = await rebuildOrphanBranches({ onProgress: report, chunkSize, nowMs, resolver:tagSnapshot.resolver })

  await setMeta('tag_generation',tagSnapshot.generation)
  await setMeta('version', CATALOG_INDEX_VERSION)
  await setMeta('built_at', Date.now())
  // A stale mark set while this ran keeps its flag and reason; the caller that
  // set it queues the rebuild that will clear it.
  if (_staleGeneration === staleGenerationAtStart) {
    await setMeta('stale', '0')
    await setMeta('stale_reason', null)
  }

  // The planner has no stats for a table that did not exist a moment ago, and
  // browse mixes an indexed ORDER BY with optional LIKE predicates — exactly
  // where a stats-free plan goes wrong.
  try { await dbRun('ANALYZE catalog_index') }
  catch (err) { console.warn('ANALYZE catalog_index failed:', err.message) }

  const durationMs = Date.now() - startedAt
  const summary = {
    durationMs,
    atlasRows: processed,
    steamLinks: steam.pairs,
    ...orphans,
    totalRows: processed + orphans.steamRows + orphans.gogRows + orphans.lewdcornerRows,
  }
  console.log(
    `catalog_index rebuilt in ${durationMs}ms: ${summary.totalRows} rows ` +
    `(atlas ${processed}, steam ${orphans.steamRows}, gog ${orphans.gogRows}, ` +
    `lewdcorner ${orphans.lewdcornerRows}), ${steam.pairs} external steam links`)
  report({ phase: 'done', processed: summary.totalRows, total: summary.totalRows, message: 'Catalog index ready' })
  return summary
}

// A rebuild deletes and refills catalog_index, so overlapping builds would wipe
// it out from under each other; queue waits for the running one instead of dropping.
const rebuildCatalogIndex = async ({ onProgress, chunkSize = CHUNK_SIZE, queue = false } = {}) => {
  if (_rebuildInFlight) {
    if (queue) {
      return _rebuildInFlight.then(() => rebuildCatalogIndex({ onProgress, chunkSize }))
    }
    return _rebuildInFlight
  }
  _rebuildInFlight = _doRebuildCatalogIndex({ onProgress, chunkSize }).finally(() => { _rebuildInFlight = null })
  return _rebuildInFlight
}

const isRebuildInFlight = () => !!_rebuildInFlight

// Tiles for provider rows that do NOT roll up under an atlas entry. The steam
// branch's exclusion is now a primary-key probe against atlas_external_steam
// instead of five correlated LIKE patterns over atlas_data.
const rebuildOrphanBranches = async ({ onProgress, chunkSize, nowMs, resolver }) => {
  const report = (payload) => {
    if (typeof onProgress !== 'function') return
    try { onProgress(payload) } catch { /* ignore */ }
  }

  const counts = { steamRows: 0, gogRows: 0, lewdcornerRows: 0 }

  // Keyset-paged for the same reason as the atlas loop (#500). pageSql(true)
  // adds the `key > ?` bound; keyColumn names the row field holding that key.
  const runBranch = async (label, countSql, pageSql, keyColumn, project, key) => {
    const totalRow = await dbGet(countSql)
    const total = totalRow?.c || 0
    let done = 0
    let after = null
    for (;;) {
      const rows = after === null
        ? await dbAll(pageSql(false), [chunkSize])
        : await dbAll(pageSql(true), [after, chunkSize])
      if (rows.length === 0) break
      after = rows[rows.length - 1][keyColumn]
      const projected = rows.map((row) => project(row, nowMs))
      await withTransaction(`catalogIndex.${label}`, dbRun, async () => {
        await insertProjectedRows(projected)
        await insertCatalogIndexTags(projected)
      })
      done += rows.length
      report({ phase: label, processed: done, total, message: `Indexing ${label} entries…` })
      await yieldToLoop()
      if (rows.length < chunkSize) break
    }
    counts[key] = done
  }


  await runBranch('steam',
    `SELECT COUNT(*) AS c ${STEAM_WHERE}`,
    // steam_data has no `status` or `rating` column: the thread/release status is
    // `release_state` (matching `steam_data.release_state as status` in the union
    // query this mirrors), and there is no rating at all.
    (after) => `SELECT sd.steam_id, sd.title, sd.developer, sd.publisher, sd.engine,
            sd.release_state AS status,
            sd.category, sd.censored, sd.language, sd.tags, sd.release_date,
            (SELECT MIN(sm.record_id) FROM steam_mappings sm WHERE sm.steam_id = sd.steam_id) AS local_record_id
     ${STEAM_WHERE} ${after ? 'AND sd.steam_id > ?' : ''} ORDER BY sd.steam_id LIMIT ?`,
    'steam_id',
    (row, now) => {
      const releaseMs = parseDateToMs(row.release_date)
      const title = row.title == null ? null : String(row.title)
      const creator = row.developer || row.publisher || null
      return [
        `steam:${row.steam_id}`, `catalog:steam:${row.steam_id}`, 'steam',
        null, row.steam_id, null, null, null,
        row.local_record_id ?? null, row.local_record_id != null ? 1 : 0,
        title, title, creator, row.engine ?? null, row.category ?? null,
        row.status ?? null, row.censored ?? null, row.language ?? null,
        ...projectedTags(resolver,row,joinText(row.tags),['steam',row.tags]), joinText(title, creator, row.engine, row.status, row.category),
        null, null, null,
        2, null, 2, null, dateTier(releaseMs, now), releaseMs, null, 1, null,
      ]
    }, 'steamRows')


  await runBranch('gog',
    `SELECT COUNT(*) AS c ${GOG_WHERE}`,
    // Same as steam: release_state, and no rating column.
    (after) => `SELECT gd.gog_id, gd.title, gd.developer, gd.publisher, gd.engine, gd.category,
            gd.release_state AS status,
            gd.censored, gd.language, gd.tags, gd.release_date, gd.store_url,
            (SELECT MIN(gm.record_id) FROM gog_mappings gm WHERE gm.gog_id = gd.gog_id) AS local_record_id
     ${GOG_WHERE} ${after ? 'AND gd.gog_id > ?' : ''} ORDER BY gd.gog_id LIMIT ?`,
    'gog_id',
    (row, now) => {
      const releaseMs = parseDateToMs(row.release_date)
      const title = row.title == null ? null : String(row.title)
      const creator = row.developer || row.publisher || null
      return [
        `gog:${row.gog_id}`, `catalog:gog:${row.gog_id}`, 'gog',
        null, null, row.gog_id, null, null,
        row.local_record_id ?? null, row.local_record_id != null ? 1 : 0,
        title, title, creator, row.engine ?? null, row.category ?? null,
        row.status ?? null, row.censored ?? null, row.language ?? null,
        ...projectedTags(resolver,row,joinText(row.tags),['gog',row.tags]), joinText(title, creator, row.engine, row.status, row.category),
        row.store_url ?? null, null, null,
        2, null, 2, null, dateTier(releaseMs, now), releaseMs, null, 0, null,
      ]
    }, 'gogRows')


  await runBranch('lewdcorner',
    `SELECT COUNT(*) AS c ${LC_WHERE}`,
    (after) => `SELECT ld.lc_id, ld.tags, ld.prefixes, ld.rating, ld.likes, ld.site_url,
            ld.thread_updated, ld.register_date,
            (SELECT MIN(lm.record_id) FROM lewdcorner_mappings lm WHERE lm.lc_id = ld.lc_id) AS local_record_id
     ${LC_WHERE} ${after ? 'AND ld.lc_id > ?' : ''} ORDER BY ld.lc_id LIMIT ?`,
    'lc_id',
    (row, now) => {
      // MUST equal what lewdcorner_branch_base renders: this index is what gets
      // searched and that query is what gets shown, so a drift between them
      // makes a row unfindable by the exact name on its own tile. Both now come
      // from library/catalogIdentity.js, which also explains why these rows have
      // no name of their own and why that is not a bug to be fixed here.
      const title = syntheticTitle('lewdcorner', row.lc_id)
      const tuMs = parseDateToMs(row.thread_updated)
      const tpMs = parseDateToMs(row.register_date)
      return [
        `lewdcorner:${row.lc_id}`, `catalog:lewdcorner:${row.lc_id}`, 'lewdcorner',
        null, null, null, row.lc_id, null,
        row.local_record_id ?? null, row.local_record_id != null ? 1 : 0,
        title, title, FALLBACK_CREATOR, null, null, null, null, null,
        ...projectedTags(resolver,row,joinText(row.tags,row.prefixes),['lewdcorner',row.tags],['lewdcorner',row.prefixes]), joinText(title, FALLBACK_CREATOR),
        row.site_url ?? null, toNumberOrNull(row.rating), toNumberOrNull(row.likes),
        dateTier(tuMs, now), tuMs, dateTier(tpMs, now), tpMs, 2, null, null, 0, null,
      ]
    }, 'lewdcornerRows')

  return counts
}

// ── incremental refresh ──────────────────────────────────────────────────────

// Re-project specific atlas entries. Called as catalog updates land so a sync
// does not require a full rebuild.
const refreshCatalogIndexForAtlasIds = async (atlasIds = []) => {
  const ids = Array.from(new Set(
    (Array.isArray(atlasIds) ? atlasIds : [atlasIds])
      .map((id) => Number.parseInt(id, 10))
      .filter((id) => Number.isInteger(id))))
  if (ids.length === 0) return { refreshed: 0, needsRebuild: false }

  await ensureCatalogIndexSchema()
  const nowMs = Date.now()
  let refreshed = 0
  // A deleted title or an unlinked appid frees provider rows that need their
  // own tiles back. Only the full rebuild projects those, so the caller is
  // told to run one rather than this duplicating the orphan branches (#499).
  let needsRebuild = false

  for (let i = 0; i < ids.length; i += 400) {
    const slice = ids.slice(i, i + 400)
    const placeholders = slice.map(() => '?').join(', ')
    const rows = await dbAll(
      `${ATLAS_SOURCE_QUERY} WHERE a.atlas_id IN (${placeholders}) GROUP BY a.atlas_id`,
      slice)
    const found = new Set(rows.map((row) => row.atlas_id))
    const missing = slice.filter((id) => !found.has(id))
    if (missing.length > 0) needsRebuild = true

    // atlas_external_steam backs appid/DLC search and the Steam orphan
    // exclusion. The full rebuild was its only writer, so a synced title's
    // links were missing until the next one (#499).
    const externalRows = await dbAll(
      `SELECT atlas_id, external_ids FROM atlas_data WHERE atlas_id IN (${placeholders})`, slice)
    const steamPairs = []
    for (const row of externalRows) {
      for (const entry of extractSteamAppIds(row.external_ids)) {
        steamPairs.push([entry.appid, row.atlas_id, entry.isDlc ? 1 : 0, entry.parentAppId])
      }
    }
    const newAppIds = new Set(steamPairs.map((pair) => pair[0]))
    const oldLinks = await dbAll(
      `SELECT steam_appid FROM atlas_external_steam WHERE atlas_id IN (${placeholders})`, slice)
    if (oldLinks.some((row) => !newAppIds.has(row.steam_appid))) needsRebuild = true

    await withTransaction('catalogIndex.refresh', dbRun, async () => {
      await dbRun(`DELETE FROM atlas_external_steam WHERE atlas_id IN (${placeholders})`, slice)
      for (let j = 0; j < steamPairs.length; j += 200) {
        const pairs = steamPairs.slice(j, j + 200)
        await dbRun(
          `INSERT OR IGNORE INTO atlas_external_steam
             (steam_appid, atlas_id, is_dlc, parent_appid) VALUES ${pairs.map(() => '(?, ?, ?, ?)').join(', ')}`,
          pairs.flat())
      }
      // A Steam row now rolled up under a title must not keep its own tile.
      if (newAppIds.size > 0) {
        const steamKeys = [...newAppIds].map((appid) => `steam:${appid}`)
        const keyPlaceholders = steamKeys.map(() => '?').join(', ')
        await dbRun(`DELETE FROM catalog_index WHERE catalog_key IN (${keyPlaceholders})`, steamKeys)
        await dbRun(`DELETE FROM catalog_index_tags WHERE catalog_key IN (${keyPlaceholders})`, steamKeys)
      }
      if (missing.length > 0) {
        const missingKeys = missing.map((id) => `atlas:${id}`)
        await dbRun(
          `DELETE FROM catalog_index WHERE catalog_key IN (${missing.map(() => '?').join(', ')})`,
          missingKeys)
        await dbRun(
          `DELETE FROM catalog_index_tags WHERE catalog_key IN (${missing.map(() => '?').join(', ')})`,
          missingKeys)
      }
      const {resolver}=await readCanonicalTagSnapshot(getDb())
      const projected = rows.map((row) => projectAtlasRow(row, nowMs, resolver))
      if (projected.length > 0) {
        const keys = projected.map((r) => r[0])
        await dbRun(
          `DELETE FROM catalog_index_tags WHERE catalog_key IN (${keys.map(() => '?').join(', ')})`,
          keys)
      }
      await insertProjectedRows(projected)
      await insertCatalogIndexTags(projected)
    })
    refreshed += rows.length
    await yieldToLoop()
  }
  return { refreshed, needsRebuild }
}

// A local import/delete changes is_installed and local_record_id for whichever
// tile the record maps to. Cheap targeted update rather than a reprojection.
const refreshCatalogIndexInstallState = async (recordId) => {
  const id = Number.parseInt(recordId, 10)
  if (!Number.isInteger(id)) return { updated: 0 }
  try {
    await ensureCatalogIndexSchema()
    const exists = await dbGet(`SELECT record_id FROM games WHERE record_id = ?`, [id])
    if (!exists) {
      const res = await dbRun(
        `UPDATE catalog_index SET local_record_id = NULL, is_installed = 0
          WHERE local_record_id = ?`, [id])
      return { updated: res?.changes || 0 }
    }
    const rows = await dbAll(
      `SELECT atlas_id FROM atlas_mappings WHERE record_id = ?
        UNION SELECT ad.atlas_id FROM steam_mappings sm
          JOIN steam_data ad ON ad.steam_id = sm.steam_id
         WHERE sm.record_id = ? AND ad.atlas_id IS NOT NULL`, [id, id])
    const atlasIds = rows.map((r) => r.atlas_id).filter((v) => v != null)
    if (atlasIds.length > 0) await refreshCatalogIndexForAtlasIds(atlasIds)
    const res = await dbRun(
      `UPDATE catalog_index SET is_installed = 1
        WHERE local_record_id = ? AND is_installed = 0`, [id])
    return { updated: (res?.changes || 0) + atlasIds.length }
  } catch (err) {
    console.warn(`catalog_index install-state refresh failed for ${recordId}:`, err.message)
    await markCatalogIndexStale('install-state refresh failed')
    return { updated: 0 }
  }
}

module.exports = {
  CATALOG_INDEX_VERSION,
  // Consumed by initializeDatabase() so the tables exist before any Browse
  // query runs — getCatalogGames' steam branch probes atlas_external_steam, and
  // a missing table would error the whole query rather than merely be slow.
  CATALOG_INDEX_DDL,
  CATALOG_INDEX_INDEXES,
  ensureCatalogIndexSchema,
  // exported so the upgrade path can be tested against a pre-migration table
  CATALOG_INDEX_ADDED_COLUMNS,
  catalogIndexAddColumnStatements,
  getCatalogIndexStatus,
  markCatalogIndexStale,
  rebuildCatalogIndex,
  isRebuildInFlight,
  rebuildAtlasExternalSteam,
  refreshCatalogIndexForAtlasIds,
  refreshCatalogIndexInstallState,
  readRuleCatalogProjectionRows,
  readRuleCatalogMatches,
  LAST_SEEN_ATLAS_ID_KEY,
  LAST_TRACKED_ATLAS_ID_KEY,
  readWatermark,
  readLastSeenFloor,
  advanceWatermark,
  bootstrapLastSeenWatermarks,
  // exported for tests
  parseDateToMs,
  dateTier,
  extractSteamAppIds,
}

// ── query path ───────────────────────────────────────────────────────────────
//
// Resolves a page of browse results to an ordered list of catalog keys plus an
// optional total, filtering and sorting entirely against catalog_index. The
// caller then hydrates just those keys from the source tables.
//
// Local-only concepts (favourite, playstate, personal rating, wishlist) are not
// projected into the index because they change on user action rather than on
// catalog sync; they join in from games / game_personal_ratings /
// wishlist_entries on local_record_id, which is indexed.
const buildIndexWhere = (search = {}, filters = {}, scope = null, strictBlacklist = false, resolver, creatorProjection) => {
  const parts = []

  // ── LewdCorner free-tier gate ─────────────────────────────────────────────
  // Catalog-listing visibility by USER tier (detected account tier). The stored
  // user-tier value is 'Free'/'VIP' — the same vocabulary as the content-tier
  // column — while the Accounts page maps Free→Standard, VIP→Plus for display:
  //   - 'VIP'         → sees all LC content (gate skipped)
  //   - 'Free' / null → Standard-content rows only
  // This gate governs the catalog listing only; the attachment image stream is
  // gated by the LC server on its request cookies, not by this code.
  //
  // Rows carrying a NULL content tier fail `lct.tier = 'Free'` under SQL's
  // three-valued logic and are hidden the same as 'VIP': the column arrived via
  // ALTER TABLE (see db/index.js), so LC rows scraped before that migration
  // have no tier until a rescrape fills it in.
  //
  // Read live from lewdcorner_data through the join rather than copied into
  // catalog_index: no reindex is needed to adopt this, and a rescrape that
  // changes a tier takes effect immediately instead of waiting for the row to be
  // re-projected. It is a plain primary-key probe (lewdcorner_data.lc_id is the
  // PK), and it sits in the shared WHERE so the count query and the page query
  // agree — filtering only the page would size the grid's scrollbar for rows it
  // never shows.
  //
  // Not-logged-in (getLcUserTier returns null) is intentionally treated the same
  // as Standard: an unauthenticated user must not see members-only content. It
  // flips to full visibility only once tier detection reports 'VIP', and only
  // while Settings > Accounts "Show Games+ content" is on.
  //
  // A title also listed on F95, Steam or GOG is not Games+ content, so it is
  // listed regardless. The games IPC strips its LC link, details and art
  // (gamesPlusGate withholdLcDetails / withholdLcMediaCandidates).
  if (!hasGamesPlusAccess()) {
    parts.push(`(ci.lc_id IS NULL OR lct.tier = 'Free' OR ci.f95_id IS NOT NULL OR ci.steam_id IS NOT NULL OR ci.gog_id IS NOT NULL)`)
  }
  const params = []

  const like = (value) => `%${escapeLike(value).toLowerCase()}%`
  const toArray = (value) => {
    if (Array.isArray(value)) {
      return value.filter((v) => v !== undefined && v !== null && String(v).trim() !== '').map(String)
    }
    if (value === undefined || value === null || value === '') return []
    return [String(value)]
  }

  // ── text search ───────────────────────────────────────────────────────────
  let text = String(search.text || '').trim()
  // Which columns to search now comes from the shared registry rather than a
  // per-file table, so Browse cannot search different fields from Library.
  // `search.fields` is the current shape; `search.type` is the legacy single-mode
  // value still written into saved_filters.json by older builds.
  let fields = resolveSearchFields(search)
  const prefixed = text.match(/^([a-z][a-z0-9]*):\s*(.+)$/i)
  if (prefixed) {
    const prefix = prefixed[1].toLowerCase()
    const prefixFields = SEARCH_PREFIX_FIELDS[prefix]
    // `url:` filters to a source and is handled by the browseSource clause
    // below, so it is not a field override.
    if (prefixFields) {
      text = prefixed[2].trim()
      fields = prefixFields
    } else if (prefix === 'url') {
      text = prefixed[2].trim()
      fields = ['url']
    }
  }
  // A pasted thread or store URL routes to its ID column instead of matching
  // ci.site_url, which is incomplete -- see electron/db/urlIdExtractor.js.
  // Runs only when no explicit prefix claimed the text, so `title:` and
  // `url:` still mean what they say. Browse must resolve this identically to
  // the renderer or the same query returns different rows in the two views.
  const urlId = prefixed && SEARCH_PREFIX_FIELDS[prefixed[1].toLowerCase()]
    ? null
    : extractUrlId(text)
  if (urlId) {
    fields = [urlId.field]
    text = urlId.query
  }
  // Underscores and dashes inside a term split it, as in the renderer's
  // parseTextTerms (#192, #226). Leading-dash exclusions are dropped here.
  const terms = text.split(/\s+/).map((t) => t.trim()).filter((t) => t && !t.startsWith('-'))
    .flatMap((t) => t.split(/[_-]+/).filter(Boolean))
  if (terms.length > 0) {
    // search_text is a precomputed concatenation of title, short_name, creator,
    // engine, status and category. It stays a fast path, but ONLY when the
    // selected fields are exactly what it bakes in — otherwise it would quietly
    // widen the search to fields the user deselected.
    const columns = indexColumnsForSearchFieldIds(fields)
    // ci.steam_id holds ONE appid per tile (MIN of the linked steam_data rows),
    // so a game's other appids -- its DLC especially -- were unfindable: pasting
    // a DLC store URL matched nothing even though the game was right there.
    // atlas_external_steam has every appid for the row, so searching a steamId
    // reaches through it to the game the appid belongs to.
    //
    // Deliberately EXISTS rather than a LEFT JOIN: a join against a table with
    // several appids per atlas_id multiplies the rows and the grid shows the
    // same game once per appid, which then has to be undone with DISTINCT --
    // and DISTINCT on the count query too, or the scrollbar sizes for rows that
    // are never rendered. EXISTS cannot fan out, so neither is needed.
    const searchesSteamId = fields.includes('steamId')
    for (const term of terms) {
      const clauses = columns.map(
        (f) => `LOWER(COALESCE(CAST(ci.${f} AS TEXT), '')) LIKE ? ESCAPE '\\'`)
      const values = columns.map(() => like(term))
      if(creatorProjection&&fields.includes('creator')){
        clauses.push(creatorSearchPredicate(creatorProjection))
        values.push(like(term),like(term))
      }
      if(resolver?.active&&fields.includes('tags')){
        const keys=resolver.searchKeys(term)
        if(keys.length){
          clauses.push("EXISTS (SELECT 1 FROM catalog_index_tags cit WHERE cit.catalog_key=ci.catalog_key AND cit.tag IN (SELECT value FROM json_each(?)))")
          values.push(JSON.stringify(keys))
        }
      }
      if (searchesSteamId) {
        clauses.push(`EXISTS (
          SELECT 1 FROM atlas_external_steam aes
           WHERE aes.atlas_id = ci.atlas_id
             AND LOWER(CAST(aes.steam_appid AS TEXT)) LIKE ? ESCAPE '\\')`)
        values.push(like(term))
      }
      parts.push(`(${clauses.join(' OR ')})`)
      params.push(...values)
    }
  }

  // ── source ────────────────────────────────────────────────────────────────
  const browseSource = String(filters.browseSource || filters.source || 'all').toLowerCase()
  if (browseSource === 'steam') {
    // "Steam" means any tile that HAS a Steam link, not only tiles whose
    // computed source is steam — has_steam_link captures both.
    parts.push(`(ci.source = 'steam' OR ci.has_steam_link = 1 OR ci.steam_id IS NOT NULL)`)
  } else if (browseSource === 'f95') {
    parts.push('ci.f95_id IS NOT NULL')
  } else if (browseSource === 'lewdcorner') {
    // Real LC listing, even when another source supplies the tile. Only show
    // its membership here if the user can access that thread.
    parts.push('ci.lc_id IS NOT NULL')
    if (!hasGamesPlusAccess()) parts.push("lct.tier = 'Free'")
  } else if (browseSource === 'atlas') {
    parts.push('ci.atlas_id IS NOT NULL')
  } else if (browseSource === 'gog') {
    parts.push('ci.source = ?')
    params.push(browseSource)
  }

  const addIn = (column, values) => {
    const safe = toArray(values)
    if (safe.length === 0) return
    parts.push(`ci.${column} COLLATE NOCASE IN (${safe.map(() => '?').join(', ')})`)
    params.push(...safe)
  }
  const addNotIn = (column, values) => {
    const safe = toArray(values)
    if (safe.length === 0) return
    parts.push(`(ci.${column} IS NULL OR ci.${column} COLLATE NOCASE NOT IN (${safe.map(() => '?').join(', ')}))`)
    params.push(...safe)
  }

  addIn('category', filters.category)
  addNotIn('category', filters.excludedCategories)
  addIn('engine', filters.engine)
  addNotIn('engine', filters.excludedEngines)
  addIn('status', filters.status)
  addNotIn('status', filters.excludedStatuses)
  addIn('censored', filters.censored)

  const languages = toArray(filters.language)
  if (languages.length > 0) {
    parts.push(`(${languages.map(() => `LOWER(COALESCE(ci.language, '')) LIKE ? ESCAPE '\\'`).join(' OR ')})`)
    params.push(...languages.map(like))
  }

  // Exact-token tag filter via indexed catalog_index_tags (tag = ? hits idx_catalog_index_tags_tag)
  // instead of LIKE with leading wildcard on tags_filter (full scan).
  const addTags = (values, { exclude = false, logic = 'AND' } = {}) => {
    const safe = toArray(values)
    if (safe.length === 0) return
    const perFilterClauses = []
    for (const value of safe) {
      const token = normalizeTagText(value).trim()
      if (!token) continue
      const keys = resolver?.active ? resolver.queryKeys(token) : [token]
      const existsSql = `EXISTS (SELECT 1 FROM catalog_index_tags cit WHERE cit.catalog_key = ci.catalog_key AND cit.tag IN (${keys.map(()=>'?').join(',')}))`
      params.push(...keys)
      perFilterClauses.push(exclude ? `NOT ${existsSql}` : existsSql)
    }
    if (perFilterClauses.length === 0) return
    parts.push(`(${perFilterClauses.join(exclude || logic === 'AND' ? ' AND ' : ' OR ')})`)
  }
  const normalizedIncludes = normalizeTagList(filters.tags)
  const normalizedExcludes = normalizeTagList(filters.excludedTags)
  addTags(normalizedIncludes, { logic: filters.tagLogic === 'OR' ? 'OR' : 'AND' })
  addTags(normalizedExcludes, { exclude: true })

  const scopeFilter = catalogScopePredicate('ci.catalog_key', filters, scope)
  if (scopeFilter) {
    parts.push(scopeFilter.sql)
    params.push(...scopeFilter.params)
  }
  if (filters.favoritesOnly === true) parts.push('COALESCE(lg.is_favorite, 0) = 1')

  // Effective playstate: an explicit per-title override wins, otherwise it is
  // derived from the versions but only when every version agrees.
  const playstateExpr = `COALESCE(
    lg.playstate,
    (SELECT CASE
              WHEN COUNT(*) > 0
               AND SUM(CASE WHEN v.playstate IS NULL OR v.playstate = '' THEN 1 ELSE 0 END) = 0
               AND COUNT(DISTINCT v.playstate) = 1
              THEN MAX(v.playstate) ELSE NULL END
     FROM versions v WHERE v.record_id = ci.local_record_id)
  )`
  const includePlaystates = toArray(filters.playstates)
  if (includePlaystates.length > 0) {
    parts.push(`(${playstateExpr}) COLLATE NOCASE IN (${includePlaystates.map(() => '?').join(', ')})`)
    params.push(...includePlaystates)
  }
  const excludePlaystates = toArray(filters.excludedPlaystates)
  if (excludePlaystates.length > 0) {
    parts.push(`((${playstateExpr}) IS NULL OR (${playstateExpr}) COLLATE NOCASE NOT IN (${excludePlaystates.map(() => '?').join(', ')}))`)
    params.push(...excludePlaystates, ...excludePlaystates)
  }

  if (filters.wishlistOnly === true) {
    // Use separate EXISTS clauses instead of OR conditions in a single subquery.
    // This allows SQLite to use indexes on each ID column and stop searching
    // as soon as it finds a match. Mirrors wishlistOnly in versions.js.
    parts.push(`(
      EXISTS (SELECT 1 FROM wishlist_entries w WHERE w.atlas_id IS NOT NULL AND w.atlas_id = ci.atlas_id)
      OR EXISTS (SELECT 1 FROM wishlist_entries w WHERE w.f95_id  IS NOT NULL AND w.f95_id  = ci.f95_id)
      OR EXISTS (SELECT 1 FROM wishlist_entries w WHERE w.lc_id   IS NOT NULL AND w.lc_id   = ci.lc_id)
      OR EXISTS (SELECT 1 FROM wishlist_entries w WHERE w.steam_id IS NOT NULL AND w.steam_id = ci.steam_id))`)
  }

  // Unconditional, not a filter flag: a blacklisted title stays hidden no matter
  // which filters or saved filter is active. Mirrored in versions.js from the
  // same builder.
  // Blacklist exemption is about acquisition, not whether a path exists.
  // Related suggestions and Discovery should never suggest explicitly hidden
  // titles/creators, even if the title was later added to the local library.
  if(Number.isSafeInteger(filters.creatorIdentityId)&&filters.creatorIdentityId>0){
    parts.push(creatorProjection?`${creatorProjection.creatorId} = ?`:'0=1')
    if(creatorProjection)params.push(filters.creatorIdentityId)
  }
  if(typeof filters.creatorIdentityKey==='string'&&filters.creatorIdentityKey.length<=1200){
    parts.push(creatorProjection?`${creatorProjection.identity} = ?`:'0=1')
    if(creatorProjection)params.push(filters.creatorIdentityKey)
  }
  const hideAllBlacklisted = strictBlacklist || filters.installState === 'discovery'
  parts.push(buildBlacklistExclusionSql('ci', hideAllBlacklisted ? '0' : scope
    ? 'ci.catalog_key IN (SELECT value FROM json_each(?))'
    : 'ci.is_installed = 1',creatorProjection?.identity))
  if (scope && !hideAllBlacklisted) params.push(JSON.stringify([...scope.recordsByKey.keys()]))

  // Generated from ratingCategories.js. This was a second hand-written copy of
  // the same average, and it drifted from the one in versions.js: both still
  // counted fappability, and both treated an explicit 0 as a real score.
  const ratingExpr = `(${buildRatingAverageSql('lr')})`
  const ratingMin = Number(filters.personalRatingMin)
  const ratingStatus = ['rated', 'unrated'].includes(filters.personalRatingStatus)
    ? filters.personalRatingStatus
    : filters.personalRatingRatedOnly === true ? 'rated' : 'any'
  if (ratingStatus === 'unrated') {
    parts.push(`${ratingExpr} IS NULL`)
  } else if (ratingStatus === 'rated' || (Number.isFinite(ratingMin) && ratingMin > 0)) {
    parts.push(`${ratingExpr} IS NOT NULL`)
    if (Number.isFinite(ratingMin) && ratingMin > 0) {
      parts.push(`${ratingExpr} >= ?`)
      params.push(ratingMin)
    }
  }

  const communityMin = Number(filters.communityRatingMin)
  if (Number.isFinite(communityMin) && communityMin > 0) {
    parts.push('COALESCE(ci.rating_best, 0) >= ?')
    params.push(communityMin)
  }

  // Date ranges hit the stored *_ms integers, so these are index-usable rather
  // than a CASE evaluated per row.
  const addDateRange = (column, range) => {
    const now = Date.now()
    let min = null
    let max = now
    if (range === '7d') min = now - 7 * 86400000
    else if (range === '30d') min = now - 30 * 86400000
    else if (range === '90d') min = now - 90 * 86400000
    else if (range === 'year') {
      const year = new Date(now).getFullYear()
      min = new Date(year, 0, 1).getTime()
      max = new Date(year + 1, 0, 1).getTime() - 1
    } else if (range === 'custom') {
      const fromMs = filters.dateFrom ? Date.parse(`${filters.dateFrom}T00:00:00`) : Number.NaN
      const toMs = filters.dateTo ? Date.parse(`${filters.dateTo}T23:59:59.999`) : Number.NaN
      min = Number.isFinite(fromMs) ? fromMs : null
      max = Number.isFinite(toMs) ? toMs : null
      if (min === null && max === null) return
    } else return
    // Separate >= / <= instead of BETWEEN: BETWEEN min AND NULL is always
    // false in SQLite, and the slider leaves dateTo empty.
    if (min !== null) {
      parts.push(`ci.${column} >= ?`)
      params.push(min)
    }
    if (max !== null) {
      parts.push(`ci.${column} <= ?`)
      params.push(max)
    }
  }
  const range = filters.dateRange
  if (filters.dateField === 'latestUpdate' && range && range !== 'any') addDateRange('thread_updated_ms', range)
  else if (filters.dateField === 'threadPublished' && range && range !== 'any') addDateRange('thread_publish_ms', range)
  else if (filters.dateField === 'none' && filters.browseDateRange && filters.browseDateRange !== 'any') {
    addDateRange(
      filters.browseDateBasis === 'thread_publish_date' ? 'thread_publish_ms' : 'thread_updated_ms',
      filters.browseDateRange)
  }

  // A missing or null floor means no watermark exists yet, so leave the page
  // unfiltered; a `> NULL` would match nothing and show an empty catalog.
  if (Number.isFinite(filters.lastSeenFloor)) {
    parts.push('ci.atlas_id > ?')
    params.push(filters.lastSeenFloor)
  }

  return { where: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params }
}

// (tier ASC, ms DESC, title, catalog_key) matches the composite indexes exactly,
// which is what lets the default newest-first page terminate early instead of
// sorting the whole catalog.
const buildIndexOrderBy = (filters = {},creatorProjection) => {
  const aliases = {
    name: 'titleAsc', nameAsc: 'titleAsc', nameDesc: 'titleDesc',
    newest: 'threadUpdatedDesc', oldest: 'threadUpdatedAsc', recommended: 'threadUpdatedDesc',
    releaseDateDesc: 'newReleaseDesc',
    releaseDateAsc: 'newReleaseAsc',
  }
  const raw = String(filters.browseSort || 'threadUpdatedDesc')
  const sort = aliases[raw] || raw
  const dated = (prefix, dir) =>
    `ORDER BY ci.${prefix}_tier ASC, ci.${prefix}_ms ${dir}, ci.title COLLATE NOCASE ASC, ci.catalog_key ASC`
  const nullsLast = (column, dir) =>
    `ORDER BY CASE WHEN ci.${column} IS NULL THEN 1 ELSE 0 END ASC, ci.${column} ${dir}, ci.title COLLATE NOCASE ASC, ci.catalog_key ASC`
  const creatorOrder=direction=>creatorProjection?`ORDER BY CASE WHEN ${creatorProjection.display} IS NULL THEN 1 ELSE 0 END ASC, ${creatorProjection.display} COLLATE NOCASE ${direction}, ci.title COLLATE NOCASE ASC, ci.catalog_key ASC`:nullsLast('creator',direction)
  switch (sort) {
    case 'titleDesc': return 'ORDER BY ci.title COLLATE NOCASE DESC, ci.catalog_key DESC'
    case 'titleAsc': return 'ORDER BY ci.title COLLATE NOCASE ASC, ci.catalog_key ASC'
    case 'creatorAsc': return creatorOrder('ASC')
    case 'creatorDesc': return creatorOrder('DESC')
    case 'likesDesc': return nullsLast('likes_best', 'DESC')
    case 'likesAsc': return nullsLast('likes_best', 'ASC')
    case 'ratingDesc': return nullsLast('rating_best', 'DESC')
    case 'ratingAsc': return nullsLast('rating_best', 'ASC')
    case 'threadUpdatedAsc': return dated('thread_updated', 'ASC')
    case 'threadPublishedDesc': return dated('thread_publish', 'DESC')
    case 'threadPublishedAsc': return dated('thread_publish', 'ASC')
    case 'newReleaseDesc': return `ORDER BY ci.atlas_id DESC, ci.title COLLATE NOCASE ASC, ci.catalog_key ASC`
    case 'newReleaseAsc': return nullsLast('atlas_id', 'ASC')
    case 'f95LatestOrderDesc': return nullsLast('f95_latest_order', 'DESC')
    case 'f95LatestOrderAsc': return nullsLast('f95_latest_order', 'ASC')
    default: return dated('thread_updated', 'DESC')
  }
}

const CATALOG_INDEX_JOINS = `
  LEFT JOIN games AS lg ON lg.record_id = ci.local_record_id
  LEFT JOIN game_personal_ratings AS lr ON lr.record_id = ci.local_record_id
  LEFT JOIN lewdcorner_data AS lct ON lct.lc_id = ci.lc_id
`

const queryCatalogIndex = async ({
  search = {}, filters = {}, offset = 0, limit = 250,
  includeTotal = false, countOnly = false, scope = undefined, ranking = null, candidateKeys = null,
} = {}) => {
  if (scope === undefined) {
    if (needsCatalogScope(filters)) {
      scope = await readCatalogLibraryScope(getDb(), {
        validate: filters.installState !== 'discovery' && filters.creatorRemoteOnly!==true,
        excludeWishlist: filters.installState === 'discovery',
      })
    } else if (await hasCatalogBlacklist(getDb())) {
      scope = await readCatalogLibraryScope(getDb(), { validate: false, indexedAliases: true })
    }
  }
  const {resolver}=await readCanonicalTagSnapshot(getDb())
  const creators=await readCreatorSnapshot(getDb())
  const creatorProjection=creators.active||filters.creatorIdentityKey?catalogCreatorProjection('ci.catalog_key','ci.creator'):null
  const joins=CATALOG_INDEX_JOINS+(creatorProjection?' '+creatorProjection.joins:'')
  const built = buildIndexWhere(search, filters, scope, ['creator', 'similar'].includes(ranking?.mode),resolver,creatorProjection)
  // Home ranks a fixed recent pool BEFORE LIMIT, without altering saved filters.
  const where = candidateKeys === null ? built.where : built.where + (built.where ? ' AND ' : 'WHERE ') + 'ci.catalog_key IN (SELECT value FROM json_each(?))'
  const params = candidateKeys === null ? built.params : [...built.params,JSON.stringify(candidateKeys)]
  let total = null
  if (includeTotal || countOnly) {
    const row = await dbGet(
      `SELECT COUNT(*) AS total FROM catalog_index ci ${joins} ${where}`, params)
    total = Number(row?.total || 0)
  }
  if (countOnly) return { keys: [], total }
  const rank = require('./catalogRecommendations').rankingSql(ranking,creatorProjection)
  const order = buildIndexOrderBy(filters,creatorProjection).replace('ORDER BY ', 'ORDER BY ' + rank.order)
  const rows = await dbAll(
    `${rank.withSql} SELECT ci.catalog_key FROM catalog_index ci ${joins} ${rank.joins}
     ${where} ${rank.condition} ${order} LIMIT ? OFFSET ?`,
    [...rank.params, ...params, ...rank.whereParams, limit, offset])
  return { keys: rows.map((r) => r.catalog_key), total }
}

module.exports.queryCatalogIndex = queryCatalogIndex
module.exports.buildIndexWhere = buildIndexWhere
module.exports.buildIndexOrderBy = buildIndexOrderBy

module.exports.isWriteLockBusy = isWriteLockBusy
