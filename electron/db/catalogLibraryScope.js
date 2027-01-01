'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { getIsUpdateAvailable, compareVersionStrings } = require('../utils/versionCompare')

const all = (db, sql, params = []) => new Promise((resolve, reject) =>
  db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || [])))

// A local record is acquisition evidence; catalog metadata, including public
// store links, is not. Collect all mappings rather than trusting the projected
// MIN(record_id), which can point at an uninstalled duplicate or stale record.
const LOCAL_CATALOG_KEYS = `
  WITH providers AS (
    SELECT record_id, 'steam' AS kind, steam_id AS id FROM steam_mappings
    UNION SELECT record_id, 'gog', gog_id FROM gog_mappings
    UNION SELECT record_id, source, CAST(source_app_id AS INTEGER)
      FROM versions WHERE source IN ('steam', 'gog')
        AND source_app_id IS NOT NULL AND source_app_id <> ''
        AND source_app_id NOT GLOB '*[^0-9]*'
  ), links AS (
    SELECT record_id, 'atlas:' || atlas_id AS catalog_key FROM atlas_mappings
    UNION SELECT fm.record_id, 'atlas:' || fd.atlas_id
      FROM f95_zone_mappings fm JOIN f95_zone_data fd ON fd.f95_id = fm.f95_id
    UNION SELECT lm.record_id, 'atlas:' || ld.atlas_id
      FROM lewdcorner_mappings lm JOIN lewdcorner_data ld ON ld.lc_id = lm.lc_id
    UNION SELECT record_id, 'lewdcorner:' || lc_id FROM lewdcorner_mappings
    UNION SELECT record_id, kind || ':' || id FROM providers
    UNION SELECT p.record_id, 'atlas:' || sd.atlas_id FROM providers p
      JOIN steam_data sd ON p.kind = 'steam' AND p.id = sd.steam_id
    UNION SELECT p.record_id, 'atlas:' || gd.atlas_id FROM providers p
      JOIN gog_data gd ON p.kind = 'gog' AND p.id = gd.gog_id
  )
  SELECT l.catalog_key, l.record_id FROM links l
    JOIN games g ON g.record_id = l.record_id WHERE l.catalog_key IS NOT NULL
`

const needsCatalogScope = (filters = {}) =>
  ['installed', 'uninstalled', 'discovery'].includes(filters.installState) ||
  filters.updateAvailable === true || filters.creatorRemoteOnly === true

// The normal All path needs no full acquisition snapshot unless there is
// something to exempt. A one-row probe is cheap even on a large library.
const hasCatalogBlacklist = async (db) =>
  Boolean((await all(db, 'SELECT EXISTS(SELECT 1 FROM blacklist_entries) AS active'))[0]?.active)

const exists = async (value) => {
  if (!value) return false
  try { await fs.access(value); return true } catch { return false }
}

// Keep only actual path-validation results in memory, not catalog rows. A
// fresh local SQL snapshot on every request catches mapping/version edits;
// a short lease bounds staleness for moves or deletions outside Atlas.
const PATH_VALIDATION_TTL_MS = 30_000
const pathValidationByDb = new WeakMap()
const invalidateCatalogPathValidation = (db, recordId) =>
  pathValidationByDb.get(db)?.delete(Number(recordId))

// Reuse checks across page/count/filter requests and overlapping scans. An
// app-driven edit invalidates its record; in-flight older results never
// repopulate an invalidated record. Deduplicate shared paths within a scan.
const validateCatalogVersion = (versions, row, paths) => {
  if (!row.game_path) return Promise.resolve(null)
  const previous = versions.get(row.version_id)
  if (previous && previous.gamePath === row.game_path &&
      previous.execPath === row.exec_path && previous.expires > Date.now()) {
    return previous.result.then(installed => installed ? row : null)
  }
  const access = value => {
    if (!paths.has(value)) paths.set(value, exists(value))
    return paths.get(value)
  }
  // A literal executable descendant cannot exist without its parent
  // directory. Do not assume this for external launchers or paths containing
  // dot segments (which Windows can normalize away before looking them up).
  const prefix = typeof row.game_path === 'string'
    ? row.game_path.endsWith(path.sep) ? row.game_path : row.game_path + path.sep
    : ''
  const descendant = prefix && typeof row.exec_path === 'string' &&
    path.isAbsolute(row.game_path) &&
    row.exec_path.startsWith(prefix) && row.exec_path.length > prefix.length &&
    !row.exec_path.split(/[\\/]/).some(part => part === '.' || part === '..')
  const entry = {
    gamePath: row.game_path, execPath: row.exec_path, expires: Infinity,
    result: descendant ? access(row.exec_path) : (async () => await access(row.game_path) &&
      (!row.exec_path || await access(row.exec_path)))(),
  }
  versions.set(row.version_id, entry)
  return entry.result.then(installed => {
    entry.expires = Date.now() + PATH_VALIDATION_TTL_MS
    return installed ? row : null
  })
}

// Local queues need exact installed paths but not provider aliases or catalog rows.
const readLocalVersionScope = async (db, recordIds, complete = false) => {
  const versionsByRecord = new Map()
  const installedVersionsByRecord = new Map()
  if (recordIds.length) {
    const rows = await all(db, `SELECT v.record_id, v.rowid AS version_id, v.version,
      v.game_path, v.exec_path, v.source, v.source_app_id, v.playstate, v.folder_size, v.version_playtime, v.last_played, g.selected_version_id
      FROM versions v JOIN games g ON g.record_id = v.record_id
      WHERE v.record_id IN (SELECT value FROM json_each(?))
      ORDER BY v.date_added DESC, v.rowid DESC`, [JSON.stringify(recordIds)])
    for (const row of rows) {
      if (!versionsByRecord.has(row.record_id)) versionsByRecord.set(row.record_id, [])
      versionsByRecord.get(row.record_id).push(row)
    }
    let cache = pathValidationByDb.get(db)
    if (!cache) pathValidationByDb.set(db, cache = new Map())
    // Prune deleted versions on a complete snapshot; narrow page
    // hydration must not evict unrelated records.
    if (complete) {
      for (const [recordId, versions] of cache) {
        const liveIds = new Set((versionsByRecord.get(recordId) || []).map(row => row.version_id))
        for (const versionId of versions.keys()) {
          if (!liveIds.has(versionId)) versions.delete(versionId)
        }
        if (!versions.size) cache.delete(recordId)
      }
    }
    // Capture each record's map before yielding. Invalidating it during a
    // scan leaves the old map detached rather than resurrecting stale results.
    const scanCaches = new Map()
    for (const recordId of versionsByRecord.keys()) {
      if (!cache.has(recordId)) cache.set(recordId, new Map())
      scanCaches.set(recordId, cache.get(recordId))
    }
    const paths = new Map()
    // Bound concurrent filesystem probes; repeated requests never hold the
    // main process in thousands of synchronous network-drive stat calls.
    for (let i = 0; i < rows.length; i += 32) {
      const checked = await Promise.all(rows.slice(i, i + 32).map(row =>
        validateCatalogVersion(scanCaches.get(row.record_id), row, paths)))
      for (const row of checked.filter(Boolean)) {
        if (!installedVersionsByRecord.has(row.record_id)) installedVersionsByRecord.set(row.record_id, [])
        installedVersionsByRecord.get(row.record_id).push(row)
      }
    }
  }

  return {versionsByRecord, installedVersionsByRecord}
}

// Read only the local records and referenced paths; never copy catalog data or
// persist path state. Check actual paths (including the executable, if set)
// rather than the presence of a saved path or a Steam/GOG ownership row.
const readCatalogLibraryScope = async (db, { validate = true, keys = null, indexedAliases = false, excludeWishlist = false, includeUnmapped = false } = {}) => {
  const recordsByKey = new Map()
  const wanted = keys ? new Set(keys) : null
  const add = (key, recordId) => {
    if (wanted && !wanted.has(key)) return
    if (!recordsByKey.has(key)) recordsByKey.set(key, new Set())
    recordsByKey.get(key).add(recordId)
  }
  const links = await all(db, LOCAL_CATALOG_KEYS)
  for (const row of links) add(row.catalog_key, row.record_id)

  // Discovery treats a wishlisted title as seen, not acquired. Resolve the
  // saved provider IDs through live mappings so an older wishlist entry still
  // excludes its current catalog tile after provider sync. Keep this separate
  // from local records so wishlist never affects ownership/blacklist exemption.
  const wishlistKeys = new Set()
  if (excludeWishlist) {
    const rows = await all(db, `SELECT 'atlas:' || atlas_id AS catalog_key FROM wishlist_entries
      UNION SELECT 'atlas:' || fd.atlas_id FROM wishlist_entries w JOIN f95_zone_data fd ON fd.f95_id = w.f95_id
      UNION SELECT 'atlas:' || ld.atlas_id FROM wishlist_entries w JOIN lewdcorner_data ld ON ld.lc_id = w.lc_id
      UNION SELECT 'atlas:' || sd.atlas_id FROM wishlist_entries w JOIN steam_data sd ON sd.steam_id = w.steam_id
      UNION SELECT 'lewdcorner:' || lc_id FROM wishlist_entries
      UNION SELECT 'steam:' || steam_id FROM wishlist_entries`)
    for (const row of rows) if (row.catalog_key) wishlistKeys.add(row.catalog_key)
  }

  // External-only links can precede catalog-index rebuilding or provider data
  // imports. Use exact IDs from live metadata, not substring matching ("12"
  // must not match "123"). Only linked or explicitly wishlisted IDs count.
  const providerRecords = new Map()
  for (const row of links) {
    if (!/^(steam|gog):/.test(row.catalog_key)) continue
    if (!providerRecords.has(row.catalog_key)) providerRecords.set(row.catalog_key, new Set())
    providerRecords.get(row.catalog_key).add(row.record_id)
  }
  const atlasIds = wanted ? [...wanted].filter((key) => key.startsWith('atlas:')).map((key) => Number(key.slice(6))) : null
  const steamIds = [...new Set([...providerRecords.keys(), ...wishlistKeys]
    .filter((key) => key.startsWith('steam:')).map((key) => Number(key.slice(6))))]
  const addProviderAlias = (key, atlasId) => {
    const atlasKey = 'atlas:' + atlasId
    for (const recordId of providerRecords.get(key) || []) add(atlasKey, recordId)
    if (wishlistKeys.has(key)) wishlistKeys.add(atlasKey)
  }
  const hasGogIds = [...providerRecords.keys()].some((key) => key.startsWith('gog:'))
  // For an already-ready catalog index, the exact Steam link projection is
  // available without scanning catalog metadata. Acquisition is still read
  // live from local versions/mappings; stale-index fallback parses the blob.
  if (indexedAliases && steamIds.length) {
    const matches = await all(db, `SELECT atlas_id, steam_appid FROM atlas_external_steam
      WHERE is_dlc = 0 AND steam_appid IN (SELECT value FROM json_each(?))`, [JSON.stringify(steamIds)])
    for (const row of matches) {
      addProviderAlias('steam:' + row.steam_appid, row.atlas_id)
    }
  }
  if ((hasGogIds || (!indexedAliases && steamIds.length)) && (!atlasIds || atlasIds.length)) {
    // ponytail: filtered queries scan only external-id metadata when owned
    // provider links exist. A dedicated live GOG/Steam alias index is a future
    // optimization if this small metadata scan becomes measurable at scale.
    const { extractSteamAppIds } = require('./catalogIndex')
    const linked = await all(db, `SELECT atlas_id, external_ids FROM atlas_data
      WHERE external_ids IS NOT NULL
        ${indexedAliases ? `AND (external_ids LIKE '%"gog_id"%' OR external_ids LIKE '%"gog_appid"%')` : ''}
        ${atlasIds ? "AND atlas_id IN (SELECT value FROM json_each(?))" : ''}`,
      atlasIds ? [JSON.stringify(atlasIds)] : [])
    for (const row of linked) {
      let ids
      try { ids = JSON.parse(row.external_ids) } catch { continue }
      if (!ids || typeof ids !== 'object') continue
      const providerKeys = [
        ...(indexedAliases ? [] : extractSteamAppIds(ids).filter((entry) => !entry.isDlc).map((entry) => 'steam:' + entry.appid)),
        ...[ids.gog_id, ids.gog_appid].filter((id) => /^\d+$/.test(String(id))).map((id) => 'gog:' + id),
      ]
      for (const key of providerKeys) {
        addProviderAlias(key, row.atlas_id)
      }
    }
  }

  const recordIds = includeUnmapped
    ? (await all(db, 'SELECT record_id FROM games')).map(row => row.record_id)
    : [...new Set([...recordsByKey.values()].flatMap((ids) => [...ids]))]
  const {versionsByRecord, installedVersionsByRecord} = await readLocalVersionScope(db, validate ? recordIds : [], validate && !wanted)

  const installedByKey = new Map()
  const totalVersionsByKey = new Map()
  for (const [key, records] of recordsByKey) {
    const provider = /^(steam|gog):(.+)$/.exec(key)
    // A grouped Atlas title may share versions, but two distinct Steam or
    // GOG seasons must not make each other's standalone tiles installed.
    const relevant = (rows) => [...records].flatMap((id) => rows.get(id) || [])
      .filter((row) => !provider || row.source !== provider[1] || !row.source_app_id ||
        String(row.source_app_id) === provider[2])
    const installed = relevant(installedVersionsByRecord)
    const total = relevant(versionsByRecord).length
    if (installed.length) installedByKey.set(key, installed)
    totalVersionsByKey.set(key, total)
  }
  return { recordsByKey, installedByKey, totalVersionsByKey, wishlistKeys, installedRecordIds: new Set(installedVersionsByRecord.keys()), validated: validate }
}

// Both the index and fallback apply the same bound list BEFORE COUNT/LIMIT.
// SQLite json_each avoids hitting the variable limit for a large library.
const catalogScopePredicate = (keyExpression, filters, scope) => {
  if (!scope || !needsCatalogScope(filters)) return null
  let keys = scope.installedByKey.keys()
  let negate = false
  if (filters.creatorRemoteOnly === true) {
    keys=scope.recordsByKey.keys()
    negate=true
  } else if (filters.installState === 'discovery') {
    keys = new Set([...scope.recordsByKey.keys(), ...(scope.wishlistKeys || []), ...(scope.discoveryExcludedKeys || [])])
    negate = true
  } else if (filters.installState === 'uninstalled') {
    negate = true
  }
  if (filters.updateAvailable && negate) return { sql: '0', params: [] }
  return {
    sql: `${keyExpression} ${negate ? 'NOT ' : ''}IN (SELECT value FROM json_each(?))`,
    params: [JSON.stringify([...keys])],
  }
}

const applyCatalogLibraryScope = (game, scope) => {
  const versions = scope.installedByKey.get(game.catalogKey) || []
  const records = scope.recordsByKey.get(game.catalogKey)
  const current = Number(game.local_record_id)
  const linked = versions[0]?.record_id ?? (records?.has(current) ? current : records?.values().next().value) ?? null
  const selected = versions.find((row) => row.record_id === linked &&
    row.version_id === row.selected_version_id)
  const newest = versions.reduce((best, row) =>
    !best || compareVersionStrings(row.version, best.version) > 0 ? row : best, null)
  return {
    ...game,
    local_record_id: linked,
    // Label only; no actionable local version rows or paths in catalog cards.
    bannerInstalledVersion: (selected || newest)?.version || null,
    localRecordId: linked,
    installedRecordId: linked,
    is_installed: versions.length ? 1 : 0,
    hasInstalledVersion: versions.length > 0,
    installedVersionCount: versions.length,
    versionCount: versions.length,
    totalVersionCount: scope.totalVersionsByKey.get(game.catalogKey) || 0,
    isUpdateAvailable: getIsUpdateAvailable(game.latestVersion, versions),
  }
}

module.exports = { readLocalVersionScope, needsCatalogScope, hasCatalogBlacklist, readCatalogLibraryScope, catalogScopePredicate, applyCatalogLibraryScope, invalidateCatalogPathValidation }
