'use strict'

const fs = require('fs')
const { compareVersionStrings, getIsUpdateAvailable } = require('../utils/versionCompare')

// Read only local F95-linked version rows, not the entire catalog, artwork,
// tags, or changelog bodies. Run before and after a successful package sync.
function readLocalF95Versions(db) {
  return new Promise((resolve, reject) => db.all(`
    SELECT games.record_id AS recordId, games.title, f.f95_id AS threadId,
      COALESCE(o.latest_version, a.version) AS latestVersion, c.version AS cachedVersion,
      v.version, v.game_path AS gamePath, v.exec_path AS execPath
    FROM games
    JOIN atlas_mappings m ON m.record_id = games.record_id
    JOIN atlas_data a ON a.atlas_id = m.atlas_id
    JOIN f95_zone_data f ON f.atlas_id = a.atlas_id
    JOIN versions v ON v.record_id = games.record_id AND v.game_path IS NOT NULL AND v.game_path <> ''
    LEFT JOIN game_metadata_overrides o ON o.record_id = games.record_id
    LEFT JOIN f95_changelog_cache c ON c.f95_id = CAST(f.f95_id AS TEXT)
    WHERE COALESCE(a.removed_from_server, 0) = 0
  `, [], (err, rows) => err ? reject(err) : resolve(rows)))
}

const key = row => `${row.recordId}:${row.threadId}`

// An update means the catalog advanced, not just that an old update is still
// pending, a thread got a comment, or a newly imported title lacks a cache.
function newlyAvailableF95Changelogs(before, after, exists = fs.existsSync) {
  const previous = new Map(before.map(row => [key(row), row.latestVersion]))
  const changed = new Map()
  for (const row of after) {
    const id = String(row.threadId)
    const oldVersion = previous.get(key(row))
    if (!/^[1-9]\d*$/.test(id) || !oldVersion || oldVersion === row.latestVersion ||
        compareVersionStrings(row.latestVersion, oldVersion) !== 1) continue
    const cacheComparison = row.cachedVersion && compareVersionStrings(row.cachedVersion, row.latestVersion)
    if (cacheComparison === 0 || cacheComparison === 1 ||
        (row.cachedVersion && String(row.cachedVersion).trim() === String(row.latestVersion).trim())) continue
    if (!changed.has(key(row))) changed.set(key(row), { row, versions: [] })
    // Only probe paths for actual version advances, never every install at boot.
    try {
      if (exists(row.gamePath) && (!row.execPath || exists(row.execPath))) changed.get(key(row)).versions.push({ version: row.version })
    } catch { /* Missing/offline path is not an installed version. */ }
  }
  const candidates = new Map()
  for (const { row, versions } of changed.values()) {
    if (!getIsUpdateAvailable(row.latestVersion, versions)) continue
    const threadId = String(row.threadId)
    const existing = candidates.get(threadId)
    if (!existing || compareVersionStrings(row.latestVersion, existing.version) === 1) {
      candidates.set(threadId, { threadId, title: row.title, version: row.latestVersion })
    }
  }
  return [...candidates.values()]
}

module.exports = { readLocalF95Versions, newlyAvailableF95Changelogs }
