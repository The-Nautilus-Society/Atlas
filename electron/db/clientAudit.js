'use strict'

// ── Full client check ────────────────────────────────────────────────────────
//
// A sectioned health check for the whole client, built for the case where an
// install has been carried forward across many versions and has accumulated
// stale config keys, orphaned database rows, dead file references and a
// fragmented database file.
//
// Design rules, because this touches the user's own data:
//
//   * runClientAudit() is STRICTLY READ-ONLY. It opens no transaction and issues
//     no writes. It is always safe to run, at any time, and reports what it
//     found plus exactly what a repair would change.
//   * Repairs are per-section and explicit. Nothing is applied without the user
//     naming that section, and each section declares `willChange` up front so
//     the confirmation can state the effect in plain terms rather than "fix?".
//   * A repair never deletes a user's own content. Orphan sweeps remove rows
//     whose parent record is already gone; the file checks only ever clear a
//     dangling REFERENCE, never a file on disk. Anything ambiguous is reported
//     and left alone.
//   * Every section is independent. One failing check reports its own error and
//     the rest still run.

const fs = require('fs')
const path = require('path')
const { fileURLToPath } = require('url')
const dbModule = require('./index')
const getDb = () => dbModule.db
const { withWriteLock, withTransaction } = require('./writeLock')

const dbAll = (sql, params = []) =>
  new Promise((resolve, reject) => {
    getDb().all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])))
  })

const dbGet = (sql, params = []) =>
  new Promise((resolve, reject) => {
    getDb().get(sql, params, (err, row) => (err ? reject(err) : resolve(row)))
  })

const dbRun = (sql, params = []) =>
  new Promise((resolve, reject) => {
    getDb().run(sql, params, function (err) {
      if (err) reject(err)
      else resolve(this)
    })
  })

const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve))

// Cancellation is cooperative: never interrupt SQLite or a filesystem call
// in progress, and never return a partially scanned report as complete.
const auditCheckpoint = async (ctx) => {
  ctx?.signal?.throwIfAborted()
  await yieldToLoop()
  ctx?.signal?.throwIfAborted()
}

// Child tables keyed on record_id. A row here whose record_id is not in `games`
// is unreachable: record_id is an INTEGER PRIMARY KEY without AUTOINCREMENT, so
// SQLite reuses ids, and a leftover child can bleed into a later game that
// happens to reuse its id.
const RECORD_CHILD_TABLES = [
  'preview_sort', 'media_source_cache', 'downloads', 'collection_games',
  'versions', 'atlas_mappings', 'tag_mappings', 'game_metadata_overrides',
  'previews', 'banners', 'media_assets', 'f95_zone_mappings',
  'lewdcorner_mappings', 'steam_mappings', 'gog_mappings', 'game_personal_ratings',
]

const section = (id, label, description) => ({
  id, label, description,
  status: 'ok',
  findings: [],
  count: 0,
  repairable: false,
  repairLabel: null,
  willChange: [],
  error: null,
})

const addFinding = (target, label, count, detail = null, samples = null) => {
  if (!count) return
  target.findings.push({ label, count, detail, samples: samples || null })
  target.count += count
  target.status = 'issues'
}

const tableExists = async (name) => {
  const row = await dbGet(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, [name])
  return Boolean(row)
}

// ── 1. configuration ─────────────────────────────────────────────────────────

const auditConfig = async (ctx) => {
  const result = section('config', 'Configuration',
    'Checks config.ini for settings left behind by older versions of Atlas.')
  try {
    const report = ctx?.configSanitizeReport || null
    const { CONFIG_VERSION } = require('../config/configSchema')

    if (!report || !report.ran) {
      result.findings.push({
        label: 'Configuration was not checked this launch', count: 0,
        detail: 'The startup check did not run. Restart Atlas to run it.', samples: null,
      })
      return result
    }

    // The prune already happened at startup (with a .bak). This section reports
    // it rather than offering to redo it, because there is nothing left to do.
    if (report.removedKeys.length > 0) {
      result.findings.push({
        label: 'Stale settings removed at startup',
        count: report.removedKeys.length,
        detail: report.backupPath
          ? `Backed up to ${path.basename(report.backupPath)} before removal.`
          : 'Removed.',
        samples: report.removedKeys.map((k) => `[${k.section}] ${k.key}`),
      })
      result.status = 'issues'
      result.count += report.removedKeys.length
    }
    if (report.removedSections.length > 0) {
      result.findings.push({
        label: 'Obsolete sections removed at startup',
        count: report.removedSections.length,
        detail: 'These sections are no longer used by Atlas.',
        samples: report.removedSections.map((s) => `[${s.section}] (${s.keys} keys)`),
      })
      result.status = 'issues'
      result.count += report.removedSections.length
    }
    // Unrecognised keys: reported, never removed. The deprecation list can only
    // ever cover keys someone has confirmed dead, so this is how anything else
    // becomes visible rather than silently accumulating.
    if (report.unknownKeys?.length > 0) {
      result.findings.push({
        label: 'Settings this version does not recognise',
        count: report.unknownKeys.length,
        detail: 'Left in place, not removed — an unrecognised key may belong to a ' +
                'newer build. Report these if you think they are obsolete and they ' +
                'can be added to the removal list.',
        samples: report.unknownKeys.map(
          (k) => `[${k.section}] ${k.key}${k.bytes > 120 ? ` (${k.bytes} bytes)` : ` = ${k.preview}`}`),
      })
      result.status = 'issues'
      result.count += report.unknownKeys.length
    }
    if (report.unknownSections?.length > 0) {
      result.findings.push({
        label: 'Config sections this version does not recognise',
        count: report.unknownSections.length,
        detail: 'Left in place.',
        samples: report.unknownSections.map((x) => `[${x.section}] (${x.keys} keys)`),
      })
      result.status = 'issues'
      result.count += report.unknownSections.length
    }

    // Banner layout relocation, reported so the size reduction is visible.
    const banner = ctx?.bannerLayoutMigrationReport
    if (banner?.migrated) {
      result.findings.push({
        label: 'Banner layout moved out of config.ini',
        count: 0,
        detail: `${banner.bytesMoved.toLocaleString()} bytes moved to ` +
                'templates/banner-layout-active.json. config.ini now holds only the ' +
                'layout name, the same way themes work.',
        samples: null,
      })
    } else if (banner?.ran && banner?.error) {
      result.findings.push({
        label: 'Banner layout could not be moved out of config.ini',
        count: 1,
        detail: `${banner.error} The layout is untouched and Atlas will retry on the next launch.`,
        samples: null,
      })
      result.status = 'issues'
      result.count += 1
    }

    if (report.error) {
      result.status = 'error'
      result.error = report.error
    }
    if (result.count === 0 && !report.error) {
      result.findings.push({
        label: `Configuration is current (version ${report.configVersionAfter ?? CONFIG_VERSION})`,
        count: 0, detail: null, samples: null,
      })
    }
  } catch (err) {
    result.status = 'error'
    result.error = err.message
  }
  return result
}

// ── 2. browse index ──────────────────────────────────────────────────────────

const auditBrowseIndex = async () => {
  const result = section('browseIndex', 'Browse mode',
    'Verifies the Browse catalog index exists, matches this version of Atlas, and covers the whole catalog.')
  try {
    const { getCatalogIndexStatus } = require('./catalogIndex')
    const status = await getCatalogIndexStatus({ readOnly: true })

    if (!status.ready) {
      addFinding(result, 'Browse index needs rebuilding', 1,
        status.version !== status.expectedVersion
          ? `Index format is version ${status.version}, this build expects ${status.expectedVersion}.`
          : status.staleReason
            ? `Marked out of date: ${status.staleReason}`
            : 'The index has not been built yet.')
    } else {
      // A ready index can still under-cover the catalog if a sync landed rows
      // that the incremental refresh missed.
      const drift = Math.abs((status.sourceCount || 0) - (status.rowCount || 0))
      const tolerance = Math.max(50, Math.round((status.sourceCount || 0) * 0.02))
      if (status.sourceCount > 0 && drift > tolerance) {
        addFinding(result, 'Browse index does not cover the whole catalog', drift,
          `${(status.rowCount || 0).toLocaleString()} entries indexed against ` +
          `${(status.sourceCount || 0).toLocaleString()} in the catalog. ` +
          'Browse may be missing titles or sorting them wrongly.')
      } else {
        result.findings.push({
          label: `${(status.rowCount || 0).toLocaleString()} catalog entries indexed`,
          count: 0, detail: null, samples: null,
        })
      }
    }

    if (await tableExists('atlas_external_steam')) {
      const links = await dbGet(`SELECT COUNT(*) AS c FROM atlas_external_steam`)
      const withIds = await dbGet(
        `SELECT COUNT(*) AS c FROM atlas_data
          WHERE external_ids IS NOT NULL AND external_ids != '' AND external_ids LIKE '%steam%'`)
      if ((withIds?.c || 0) > 0 && (links?.c || 0) === 0) {
        addFinding(result, 'Steam links have not been resolved', withIds.c,
          'Steam titles grouped under a catalog entry may appear twice in Browse ' +
          'until the index is rebuilt.')
      }
    }

    if (result.status === 'issues') {
      result.repairable = true
      result.repairLabel = 'Rebuild browse index'
      result.willChange = [
        'Rebuild the Browse catalog index from your existing catalog data.',
        'Re-resolve Steam links from catalog metadata.',
        'Your library, metadata, images and settings are not modified.',
      ]
    }
  } catch (err) {
    result.status = 'error'
    result.error = err.message
  }
  return result
}

// The index's is_installed bit historically means Library acquisition. Current
// Browse uses live path checks for installed filters (#568); a saved path on
// an unavailable volume is not a stale ownership flag. Compare only the
// projected acquisition/mapping against the authoritative live mapping.
const auditBrowseInstall = async (ctx) => {
  const result = section('browseInstall', 'Browse install indicators',
    'Compares cached Library associations with live Library mappings; no physical install state is changed.')
  try {
    if (!(await tableExists('catalog_index'))) return result
    const { readCatalogLibraryScope } = require('./catalogLibraryScope')
    const scope = await readCatalogLibraryScope(getDb(), { validate: false })
    const rows = await dbAll('SELECT catalog_key, title, local_record_id, is_installed FROM catalog_index')
    let count = 0
    const samples = []
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      const records = scope.recordsByKey.get(row.catalog_key)
      const linked = Boolean(records?.size)
      const validRecord = row.local_record_id == null ? !linked : records?.has(row.local_record_id)
      if (!validRecord || row.is_installed !== Number(linked)) {
        count++
        if (samples.length < 10) samples.push(
          `${row.title || row.catalog_key}: cached record ${row.local_record_id ?? 'none'}, flag ${row.is_installed}; live records ${[...(records || [])].join(', ') || 'none'}`)
      }
      if (i % 200 === 0) await auditCheckpoint(ctx)
    }
    addFinding(result, 'Browse tiles with stale Library associations or flags', count,
      'Diagnostic only. Index flags represent acquisition, not proof that files exist. ' +
      'Offline or intentionally uninstalled Library records are not automatically changed.', samples)
    if (!count) result.findings.push({ label: 'Cached Library associations agree with the live mappings', count: 0 })
  } catch (err) {
    result.status = 'error'
    result.error = err.message
  }
  return result
}

// ── 3. database integrity ────────────────────────────────────────────────────

const auditDatabaseIntegrity = async (ctx) => {
  const result = section('database', 'Database integrity',
    'Looks for rows left behind by deleted games and for links pointing at catalog entries that no longer exist.')
  try {
    const integrity = await dbGet(`PRAGMA quick_check`)
    const verdict = integrity ? Object.values(integrity)[0] : 'ok'
    if (verdict && String(verdict).toLowerCase() !== 'ok') {
      result.status = 'error'
      result.error = `SQLite reports database corruption: ${verdict}. ` +
        'Do not run repairs; restore a backup of data.db instead.'
      return result
    }

    for (const table of RECORD_CHILD_TABLES) {
      if (!(await tableExists(table))) continue
      const row = await dbGet(
        `SELECT COUNT(*) AS c FROM ${table}
          WHERE record_id IS NOT NULL
            AND record_id NOT IN (SELECT record_id FROM games)`)
      if (row?.c) {
        const samples = await dbAll(`SELECT record_id, COUNT(*) AS c FROM ${table}
          WHERE record_id IS NOT NULL AND record_id NOT IN (SELECT record_id FROM games)
          GROUP BY record_id ORDER BY record_id LIMIT 10`)
        addFinding(result, `Orphaned rows in ${table}`, row.c,
          'Possible incomplete deletion: child rows have no corresponding Library record. ' +
          'Report and review these IDs before choosing the existing orphan-row repair.',
          samples.map((sample) => `Record ${sample.record_id} (${sample.c} row(s))`))
      }
      await auditCheckpoint(ctx)
    }

    const badAtlas = await dbGet(
      `SELECT COUNT(*) AS c FROM atlas_mappings am
        LEFT JOIN atlas_data ad ON ad.atlas_id = am.atlas_id
        WHERE ad.atlas_id IS NULL`)
    addFinding(result, 'Games mapped to a missing catalog entry', badAtlas?.c || 0,
      'The catalog entry was pruned by an older sync, so these games silently ' +
      'stopped receiving metadata updates. Remap them from the Database Audit above.')

    const dupVersions = await dbGet(
      `SELECT COUNT(*) AS c FROM (
         SELECT record_id, version, COUNT(*) AS n FROM versions
          WHERE version IS NOT NULL AND version != ''
          GROUP BY record_id, version HAVING n > 1)`)
    addFinding(result, 'Duplicate version rows', dupVersions?.c || 0,
      'The same version recorded more than once for one game. Reported only — ' +
      'which copy to keep depends on its install path, so this is not auto-repaired.')

    if (await tableExists('game_metadata_overrides')) {
      const emptyOverrides = await dbGet(
        `SELECT COUNT(*) AS c FROM game_metadata_overrides gmo
          WHERE NOT EXISTS (SELECT 1 FROM games g WHERE g.record_id = gmo.record_id)`)
      addFinding(result, 'Custom metadata for deleted games', emptyOverrides?.c || 0,
        'Edits kept for games that no longer exist.')
    }

    const orphanCount = result.findings
      .filter((f) => f.label.startsWith('Orphaned rows') || f.label.startsWith('Custom metadata for deleted'))
      .reduce((sum, f) => sum + f.count, 0)
    if (orphanCount > 0) {
      result.repairable = true
      result.repairLabel = 'Remove orphaned rows'
      result.willChange = [
        `Delete ${orphanCount.toLocaleString()} row(s) whose game no longer exists.`,
        'Only rows with no matching game are removed; nothing you can still see in your library is touched.',
        'Games mapped to a missing catalog entry are NOT deleted — use Run Database Audit to remap those.',
        'Duplicate version rows are reported only and left alone.',
      ]
    }
  } catch (err) {
    result.status = 'error'
    result.error = err.message
  }
  return result
}

// ── 4. library files ─────────────────────────────────────────────────────────

// A failed existsSync() cannot distinguish ENOENT from permissions, an
// unavailable disk, or an invalid/foreign path. A missing item is only a
// dangling *candidate* when its immediate parent can be read.
const createPathProbe = (ctx) => {
  const parents = new Map()
  return async (file, kind = 'file') => {
    ctx?.signal?.throwIfAborted()
    if (!file || !path.isAbsolute(file) || file.includes('\0')) return 'unavailable'
    try {
      const stat = await fs.promises.stat(file)
      return (kind === 'directory' ? stat.isDirectory() : stat.isFile()) ? 'present' : 'unavailable'
    } catch (err) {
      if (err.code !== 'ENOENT') return 'unavailable'
      const parent = path.dirname(file)
      if (parent === file) return 'unavailable'
      if (!parents.has(parent)) parents.set(parent,
        fs.promises.stat(parent).then((stat) => stat.isDirectory(), () => false))
      return await parents.get(parent) ? 'missing' : 'unavailable'
    }
  }
}

const auditLibraryFiles = async (ctx) => {
  const result = section('files', 'Library files',
    'Checks saved version and launcher paths without treating unavailable drives as deleted files.')
  try {
    const rows = await dbAll(
      `SELECT v.rowid AS rowid, v.record_id, v.version, v.game_path, v.exec_path, g.title
         FROM versions v LEFT JOIN games g ON g.record_id = v.record_id
        WHERE v.game_path IS NOT NULL AND v.game_path != ''`)
    const probe = createPathProbe(ctx)
    const missingPaths = []
    const missingExes = []
    const unavailable = []
    let checked = 0
    for (const row of rows) {
      const label = `${row.title || `record ${row.record_id}`} - ${row.version || '(no version)'}`
      const state = await probe(row.game_path, 'directory')
      if (state === 'missing') missingPaths.push(label)
      else if (state === 'unavailable') unavailable.push(label)
      else if (row.exec_path) {
        const launcher = await probe(row.exec_path)
        if (launcher === 'missing') missingExes.push(label)
        else if (launcher === 'unavailable') unavailable.push(label)
      }
      if (++checked % 100 === 0) await auditCheckpoint(ctx)
    }

    addFinding(result, 'Installed versions whose folder is missing at a reachable parent', missingPaths.length,
      'The saved folder is absent at a currently reachable parent. Reported only; this is not proof of deletion.',
      missingPaths.slice(0, 10))
    addFinding(result, 'Versions or launchers with unavailable or unverifiable paths', unavailable.length,
      'An offline drive, missing parent, inaccessible or invalid path can look like this. No state is changed.',
      unavailable.slice(0, 10))
    addFinding(result, 'Versions whose launcher is missing', missingExes.length,
      'The folder exists but the recorded executable does not. The existing repair re-scans for a launcher.',
      missingExes.slice(0, 10))

    if (result.count === 0) {
      result.findings.push({
        label: `All ${rows.length.toLocaleString()} installed version path(s) verified`,
        count: 0, detail: null, samples: null,
      })
    }
    // Preserve the existing launcher repair and do not expand it to
    // unavailable paths identified by Stage 1.
    if (missingExes.length > 0 && unavailable.length === 0) {
      result.repairable = true
      result.repairLabel = 'Re-scan for missing launchers'
      result.willChange = [
        `Re-scan ${missingExes.length} version folder(s) for a valid launcher and update the recorded path.`,
        'No files are moved, renamed or deleted.',
        'Versions whose whole folder is missing are left untouched, in case the drive is simply offline.',
      ]
    }
  } catch (err) {
    result.status = 'error'
    result.error = err.message
  }
  return result
}

// ── 5. images and media ──────────────────────────────────────────────────────

const pathKey = (value) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
const imagesRoot = (ctx) => ctx?.imagesDir || (ctx?.dataDir ? path.join(ctx.dataDir, 'images') : null)

// Modern local paths are relative to the asset base (data/images/...). Older
// databases also use paths relative to imagesDir, absolute paths and file URLs.
// Resolve only these understood layouts; do not follow malformed URI schemes
// or reinterpret a foreign drive path as a relative folder.
const mediaReference = (raw, ctx) => {
  if (typeof raw !== 'string' || !raw.trim()) return { kind: 'empty' }
  const value = raw.trim()
  if (/^(https?:|data:|blob:)/i.test(value)) return { kind: 'remote' }
  let file = value
  const root = imagesRoot(ctx)
  try {
    if (/^file:/i.test(file)) file = fileURLToPath(file)
    else if (/^[a-z][a-z0-9+.-]*:/i.test(file) && !/^[a-z]:[\\/]/i.test(file)) return { kind: 'unknown', value }
    if (file.includes('\0') || (path.win32.isAbsolute(file) && !path.isAbsolute(file))) return { kind: 'unknown', value }
    if (path.isAbsolute(file)) return { kind: 'local', file: path.resolve(file) }
    const normalized = file.replace(/\\/g, '/')
    if (!root || normalized.split('/').some((part) => part === '..' || part === '.')) return { kind: 'unknown', value }
    if (/^data\/images\//i.test(normalized)) {
      const base = ctx?.getAssetBasePath?.() || path.dirname(path.dirname(root))
      return { kind: 'local', file: path.resolve(base, normalized) }
    }
    if (normalized.startsWith('images/')) return { kind: 'local', file: path.resolve(path.dirname(root), normalized) }
    return { kind: 'local', file: path.resolve(root, normalized) }
  } catch {
    return { kind: 'unknown', value }
  }
}

const auditMedia = async (ctx) => {
  const result = section('media', 'Images and previews',
    'Verifies local artwork references, distinguishing missing files from unavailable or unverifiable paths.')
  try {
    const root = imagesRoot(ctx)
    const probe = createPathProbe(ctx)
    let legacyRepairSafe = true
    let clearable = 0
    for (const [table, label] of [
      ['banners', 'Banner'], ['previews', 'Preview'], ['media_assets', 'Media asset'], ['f95_wishlist_artwork', 'Wishlist artwork'],
    ]) {
      if (!(await tableExists(table))) continue
      const rows = await dbAll(`SELECT path FROM ${table} WHERE path IS NOT NULL AND path != ''`)
      let missing = 0
      let unavailable = 0
      const missingSamples = []
      const unavailableSamples = []
      // The existing repair can only clear references from these first three
      // tables and uses its original path resolver. Never offer it if the
      // evidence here would disagree or if a path is not safely verifiable.
      const legacyTable = table !== 'f95_wishlist_artwork'
      for (let i = 0; i < rows.length; i++) {
        if (i % 200 === 0) await auditCheckpoint(ctx)
        const raw = rows[i].path
        const ref = mediaReference(raw, ctx)
        if (ref.kind === 'remote' || ref.kind === 'empty') {
          if (legacyTable && ref.kind === 'remote' && !/^http/i.test(raw)) legacyRepairSafe = false
          continue
        }
        const state = ref.kind === 'local' ? await probe(ref.file) : 'unavailable'
        if (state === 'missing') {
          missing++
          if (missingSamples.length < 10) missingSamples.push(raw)
        } else if (state === 'unavailable') {
          unavailable++
          if (unavailableSamples.length < 10) unavailableSamples.push(raw)
        }
        if (legacyTable) {
          const oldPath = path.isAbsolute(raw) || !root ? raw : path.join(root, raw)
          if (state === 'unavailable' || !ref.file || pathKey(oldPath) !== pathKey(ref.file)) legacyRepairSafe = false
        }
      }
      addFinding(result, `${label} references with no file at a reachable parent`, missing,
        'A dangling-reference candidate, not proof that media was deleted.', missingSamples)
      addFinding(result, `${label} references with unavailable or unverifiable paths`, unavailable,
        'An inaccessible volume, missing parent or ambiguous path may be temporary. Left untouched.', unavailableSamples)
      if (legacyTable) clearable += missing
    }

    if (await tableExists('media_assets')) {
      const orphan = await dbGet(`SELECT COUNT(*) AS c FROM media_assets
        WHERE record_id IS NOT NULL AND record_id NOT IN (SELECT record_id FROM games)`)
      addFinding(result, 'Media rows for deleted games', orphan?.c || 0,
        'Image records whose Library parent is absent. These paths still protect files in the cache report.')
    }
    if (!result.count) result.findings.push({ label: 'All inspected local image references resolve', count: 0 })
    if (clearable && legacyRepairSafe) {
      result.repairable = true
      result.repairLabel = 'Clear dead image references'
      result.willChange = [
        `Clear ${clearable.toLocaleString()} database reference(s) to image files that do not exist.`,
        'No image files are deleted — only references to files that are already gone.',
        'Affected games fall back to streaming or re-downloading their art.',
        'Unreferenced files on disk are left alone.',
      ]
    } else if (clearable) {
      result.findings.push({ label: 'Reported only in this check', count: 0,
        detail: 'The existing repair cannot safely distinguish the observed path layouts or unavailable storage. No repair is offered.' })
    }
  } catch (err) {
    result.status = 'error'
    result.error = err.message
  }
  return result
}

// Explicit media-bearing schema fields, including independent Wishlist
// artwork, ordering aliases, custom previews, catalog/provider URLs and
// downloads. Every recorded path protects the file even if its owner row
// itself appears orphaned; a reporting pass does not decide which row to keep.
const CACHE_REFERENCE_FIELDS = {
  banners: ['path', 'remote_url'],
  previews: ['path', 'remote_url'],
  media_assets: ['path', 'original_url'],
  f95_wishlist_artwork: ['path', 'remote_url'],
  media_source_cache: ['original_url'],
  preview_sort: ['identifier'],
  f95_artwork_order: ['groups_json'],
  wishlist_entries: ['banner_url', 'preview_urls'],
  blacklist_entries: ['banner_url'],
  atlas_data: ['banner', 'banner_wide', 'cover', 'logo', 'wallpaper', 'previews'],
  atlas_previews: ['preview_url'],
  f95_zone_data: ['banner_url', 'screens'],
  f95_zone_screens: ['screen_url'],
  lewdcorner_data: ['banner_url', 'screens'],
  steam_data: ['header', 'library_hero', 'library_capsule', 'logo'],
  steam_screens: ['screen_url'],
  steam_movies: ['movie_url', 'thumbnail'],
  gog_data: ['header', 'library_hero', 'library_capsule', 'logo'],
  gog_screens: ['screen_url'],
  gog_movies: ['movie_url', 'thumbnail'],
  downloads: ['file_path'],
}

// These three catalog fields carry comma-separated media URLs; artwork order
// is JSON arrays of aliases. Keep the whole string too so a literal comma in
// a local path cannot accidentally make an existing reference disappear.
const referenceValues = (value, column) => {
  if (!value) return []
  if (column === 'groups_json') {
    try {
      const parsed = JSON.parse(value)
      return Array.isArray(parsed) ? parsed.flat(Infinity).filter((v) => typeof v === 'string') : [value]
    } catch { return [value] }
  }
  if (['preview_urls', 'previews', 'screens'].includes(column)) return [value, ...String(value).split(',')]
  return [value]
}

const collectCacheReferences = async (ctx) => {
  const keys = new Set()
  const ambiguousNames = new Set()
  const seen = new Set()
  let uncertain = false
  for (const [table, requested] of Object.entries(CACHE_REFERENCE_FIELDS)) {
    if (!(await tableExists(table))) continue
    const columns = new Set((await dbAll(`PRAGMA table_info(${table})`)).map((column) => column.name))
    const fields = requested.filter((name) => columns.has(name))
    if (!fields.length) continue
    const rows = await dbAll(`SELECT ${fields.join(', ')} FROM ${table}`)
    for (let i = 0; i < rows.length; i++) {
      for (const field of fields) {
        for (const value of referenceValues(rows[i][field], field)) {
          const raw = typeof value === 'string' ? value.trim() : value
          const ref = mediaReference(raw, ctx)
          if (ref.kind === 'remote' || ref.kind === 'empty' || seen.has(raw)) continue
          seen.add(raw)
          if (ref.kind === 'local') {
            keys.add(pathKey(ref.file))
            // A symlinked/shared reference may have a different spelling from
            // the actual cache candidate. Protect both lexical and real paths.
            try { keys.add(pathKey(await fs.promises.realpath(ref.file))) } catch { /* unavailable spelling is still protected */ }
          } else if (ref.kind === 'unknown') {
            const base = path.win32.basename(String(ref.value).replace(/\//g, '\\'))
            if (/\.(?:webp|avif|jpe?g|png|gif|mp4|webm|m4v)$/i.test(base)) ambiguousNames.add(base.toLowerCase())
            else uncertain = true
          }
        }
      }
      if (i % 200 === 0) await auditCheckpoint(ctx)
    }
  }
  return { keys, ambiguousNames, uncertain }
}

// Inspired by adzzse/Atlas commit 23e3f71 (GPLv3); Stage 1 is report-only.
// Count only the narrow, recognisable derivative names written by
// imageUtils.downloadImages. Custom uploads, generic image names, recovery/
// staging files and unknown folder layouts cannot be inferred to be cache.
const generatedCacheName = (name) =>
  /^(?:banner_(?:f95|lewdcorner|steam|gog|atlas)(?:_mc|_sc|_animated)?|preview_(?:f95|lewdcorner|steam|gog|atlas)_\d{3,}(?:_pr|_animated)?|preview_f95_live_[a-f0-9]{64}_pr|(?:f95|lewdcorner|steam|gog|atlas)_(?:banner(?:_wide)?|header|hero|cover|logo|wallpaper|preview_\d+|screen_\d+))\.(?:webp|avif|jpe?g|png|gif|mp4|webm|m4v)$/i.test(name)

const auditImageCache = async (ctx) => {
  const result = section('imageCache', 'Image cache (report only)',
    'Estimates potentially unreferenced generated media in retired Library artwork folders. No cleanup is performed.')
  try {
    const root = imagesRoot(ctx)
    if (!root) return result
    const realRoot = await fs.promises.realpath(root).catch(() => null)
    // Do not enumerate a relocated/symlinked media root or follow child links.
    if (!realRoot || pathKey(realRoot) !== pathKey(root) || !(await fs.promises.lstat(root)).isDirectory()) {
      addFinding(result, 'Artwork cache location unavailable or ambiguous', 1, 'No cache size estimate was made.')
      return result
    }
    const references = await collectCacheReferences(ctx)
    if (references.uncertain) {
      addFinding(result, 'Unverifiable artwork reference prevents a reliable reclaim estimate', 1,
        'Unknown media path formats must be reviewed first; no files are counted for reclamation.')
      return result
    }
    const ids = new Set((await dbAll('SELECT record_id FROM games')).map((row) => String(row.record_id)))
    let count = 0
    let bytes = 0
    let held = 0
    const samples = []
    const folders = await fs.promises.readdir(realRoot, { withFileTypes: true })
    for (const folder of folders) {
      await auditCheckpoint(ctx)
      // Wishlist IDs have their own wishlist_N directory; do not treat those
      // or unknown, active, or staging directories as retired Library folders.
      if (!folder.isDirectory() || !/^[1-9]\d*$/.test(folder.name) || ids.has(folder.name)) continue
      const dir = path.join(realRoot, folder.name)
      if (!(await fs.promises.lstat(dir).catch(() => null))?.isDirectory() ||
          pathKey(await fs.promises.realpath(dir).catch(() => root)) !== pathKey(dir)) { held++; continue }
      const entries = await fs.promises.readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        await auditCheckpoint(ctx)
        const file = path.join(dir, entry.name)
        if (!entry.isFile() || !generatedCacheName(entry.name) ||
            references.keys.has(pathKey(file)) || references.ambiguousNames.has(entry.name.toLowerCase())) {
          held++
          continue
        }
        // lstat excludes symlinks and ignores a file that vanished since the
        // enumeration. Multiple hard links may have no reclaimable disk space.
        const stat = await fs.promises.lstat(file).catch(() => null)
        if (!stat?.isFile() || stat.nlink !== 1) { held++; continue }
        count++
        bytes += stat.size
        if (samples.length < 10) samples.push(`${folder.name}/${entry.name} (${stat.size.toLocaleString()} bytes)`)
      }
    }
    result.candidateBytes = bytes
    addFinding(result, 'Potentially unreferenced generated cache files', count,
      `Possible reclaim estimate: ${bytes.toLocaleString()} bytes (${(bytes / 1024 / 1024).toFixed(1)} MiB). ` +
      'Diagnostic candidates only, not approved for removal. Existing media may still have an unrecorded owner.', samples)
    if (held) result.findings.push({ label: 'Referenced, custom or ambiguous entries left out', count: 0,
      detail: `${held.toLocaleString()} entries excluded from the estimate.` })
    if (!count) result.findings.push({ label: 'No eligible unreferenced cache candidates found in inspected retired folders', count: 0 })
  } catch (err) {
    // A failed/incomplete scan cannot provide a reliable size estimate.
    result.status = 'error'
    result.error = err.message
  }
  return result
}

// ── 6. database maintenance ──────────────────────────────────────────────────

const auditMaintenance = async () => {
  const result = section('maintenance', 'Database maintenance',
    'Reports wasted space in the database file and whether the query planner has current statistics.')
  try {
    const pageCount = (await dbGet(`PRAGMA page_count`))?.page_count || 0
    const freelist = (await dbGet(`PRAGMA freelist_count`))?.freelist_count || 0
    const pageSize = (await dbGet(`PRAGMA page_size`))?.page_size || 4096
    const totalMb = (pageCount * pageSize) / 1024 / 1024
    const freeMb = (freelist * pageSize) / 1024 / 1024
    const pct = pageCount > 0 ? (freelist / pageCount) * 100 : 0

    if (pct >= 10) {
      addFinding(result, 'Reclaimable space in the database file', freelist,
        `About ${freeMb.toFixed(0)} MB of the ${totalMb.toFixed(0)} MB file ` +
        `(${pct.toFixed(0)}%) is free pages left by past migrations and deletions. ` +
        'Compacting reclaims it.')
    } else {
      result.findings.push({
        label: `Database is ${totalMb.toFixed(0)} MB with ${pct.toFixed(0)}% reclaimable`,
        count: 0, detail: null, samples: null,
      })
    }

    const stats = await dbGet(
      `SELECT COUNT(*) AS c FROM sqlite_master WHERE name = 'sqlite_stat1'`)
    if (!stats?.c) {
      addFinding(result, 'Query planner has no statistics', 1,
        'Without statistics SQLite can choose a poor plan for the catalog queries.')
    }

    if (result.status === 'issues') {
      result.repairable = true
      result.repairLabel = 'Compact and analyse database'
      result.willChange = [
        freelist > 0
          ? `Compact data.db, reclaiming roughly ${freeMb.toFixed(0)} MB.`
          : 'Compact data.db.',
        'Recalculate query planner statistics.',
        'No games, metadata, images or settings are changed — this only rewrites the file more compactly.',
        'Atlas will be busy while this runs. On a large database it can take a minute or two, and it should not be interrupted.',
      ]
    }
  } catch (err) {
    result.status = 'error'
    result.error = err.message
  }
  return result
}

// ── runner ───────────────────────────────────────────────────────────────────

const runClientAudit = async (ctx = {}) => {
  const startedAt = Date.now()
  const sections = []
  const checks = [
    () => auditConfig(ctx),
    () => auditBrowseIndex(),
    () => auditBrowseInstall(ctx),
    () => auditDatabaseIntegrity(ctx),
    () => auditLibraryFiles(ctx),
    () => auditMedia(ctx),
    () => auditImageCache(ctx),
    () => auditMaintenance(),
  ]
  for (const check of checks) {
    ctx?.signal?.throwIfAborted()
    try {
      sections.push(await check())
    } catch (err) {
      const failed = section('unknown', 'Check failed', '')
      failed.status = 'error'
      failed.error = err.message
      sections.push(failed)
    }
    await auditCheckpoint(ctx)
  }
  return {
    sections,
    durationMs: Date.now() - startedAt,
    totalIssues: sections.reduce((sum, s) => sum + (s.count || 0), 0),
    erroredSections: sections.filter((s) => s.status === 'error').length,
  }
}

// ── repairs ──────────────────────────────────────────────────────────────────

const repairDatabaseSection = async () => {
  const changes = []
  await withTransaction('audit.orphanSweep', dbRun, async () => {
    for (const table of RECORD_CHILD_TABLES) {
      if (!(await tableExists(table))) continue
      const res = await dbRun(
        `DELETE FROM ${table}
          WHERE record_id IS NOT NULL
            AND record_id NOT IN (SELECT record_id FROM games)`)
      if (res?.changes) changes.push(`${table}: removed ${res.changes} orphaned row(s)`)
    }
  })
  return { changes }
}

const repairMediaSection = async (ctx) => {
  const imagesDir = ctx?.imagesDir || (ctx?.dataDir ? path.join(ctx.dataDir, 'images') : null)
  const resolve = (p) => (path.isAbsolute(p) || !imagesDir ? p : path.join(imagesDir, p))
  const changes = []

  const deadIn = async (table) => {
    if (!(await tableExists(table))) return []
    const rows = await dbAll(
      `SELECT rowid, path FROM ${table}
        WHERE path IS NOT NULL AND path != '' AND path NOT LIKE 'http%'`)
    return rows.filter((row) => !fs.existsSync(resolve(row.path))).map((row) => row.rowid)
  }

  const deadBanners = await deadIn('banners')
  const deadAssets = await deadIn('media_assets')
  const deadPreviews = await deadIn('previews')

  await withTransaction('audit.mediaRefs', dbRun, async () => {
    const purge = async (table, ids) => {
      if (!ids.length) return
      for (let i = 0; i < ids.length; i += 400) {
        const slice = ids.slice(i, i + 400)
        await dbRun(
          `DELETE FROM ${table} WHERE rowid IN (${slice.map(() => '?').join(', ')})`, slice)
      }
      changes.push(`${table}: cleared ${ids.length} dead reference(s)`)
    }
    await purge('banners', deadBanners)
    await purge('media_assets', deadAssets)
    await purge('previews', deadPreviews)

    if (await tableExists('media_assets')) {
      const res = await dbRun(
        `DELETE FROM media_assets
          WHERE record_id IS NOT NULL
            AND record_id NOT IN (SELECT record_id FROM games)`)
      if (res?.changes) changes.push(`media_assets: removed ${res.changes} row(s) for deleted games`)
    }
  })
  return { changes }
}

const repairFilesSection = async () => {
  // Reuses the existing stale-executable repair rather than a second
  // implementation of launcher discovery.
  const { repairStaleVersionExecutables } = require('./repair')
  const summary = await repairStaleVersionExecutables()
  const fixed = summary?.fixed ?? summary?.repaired ?? 0
  return {
    changes: fixed
      ? [`versions: re-pointed ${fixed} launcher path(s)`]
      : ['No launcher paths needed changing.'],
  }
}

const repairMaintenanceSection = async () => {
  const changes = []
  return withWriteLock('audit.vacuum', async () => {
  const before = (await dbGet(`PRAGMA page_count`))?.page_count || 0
  const pageSize = (await dbGet(`PRAGMA page_size`))?.page_size || 4096
  // VACUUM cannot run inside a transaction and takes an exclusive lock for its
  // duration, which is why it is a deliberate, user-initiated action rather than
  // something on a boot path.
  await dbRun('VACUUM')
  const after = (await dbGet(`PRAGMA page_count`))?.page_count || 0
  const reclaimedMb = ((before - after) * pageSize) / 1024 / 1024
  changes.push(reclaimedMb > 0
    ? `Compacted data.db, reclaimed ${reclaimedMb.toFixed(0)} MB`
    : 'Compacted data.db')
  await dbRun('ANALYZE')
  changes.push('Recalculated query planner statistics')
  return { changes }
  })
}

const repairBrowseIndexSection = async ({ onProgress } = {}) => {
  const { rebuildCatalogIndex } = require('./catalogIndex')
  const summary = await rebuildCatalogIndex({ onProgress })
  return {
    changes: [
      `Rebuilt the browse index: ${(summary.totalRows || 0).toLocaleString()} entries in ` +
      `${((summary.durationMs || 0) / 1000).toFixed(1)}s`,
      `Resolved ${(summary.steamLinks || 0).toLocaleString()} Steam link(s)`,
    ],
  }
}

const repairClientAuditSection = async (sectionId, ctx = {}, options = {}) => {
  switch (sectionId) {
    case 'database': return repairDatabaseSection()
    case 'media': return repairMediaSection(ctx)
    case 'files': return repairFilesSection()
    case 'maintenance': return repairMaintenanceSection()
    case 'browseIndex': return repairBrowseIndexSection(options)
    case 'config':
      return { changes: ['Configuration is cleaned automatically at startup; nothing to do here.'] }
    default:
      throw new Error(`Unknown audit section: ${sectionId}`)
  }
}

module.exports = { runClientAudit, repairClientAuditSection }
