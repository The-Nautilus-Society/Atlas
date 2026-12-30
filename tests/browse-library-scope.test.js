import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const dbIndex = require_('../electron/db/index')
const { getCatalogGames, getGames, updateVersion } = require_('../electron/db/versions')
const { rebuildCatalogIndex, getCatalogIndexStatus, markCatalogIndexStale } = require_('../electron/db/catalogIndex')
const { addBlacklistEntry } = require_('../electron/db/blacklist')
const { addWishlistEntry, removeWishlistEntry, getWishlistEntries } = require_('../electron/db/wishlist')

let dir, installedPath, exePath
const all = (sql, params = []) => new Promise((resolve, reject) =>
  dbIndex.db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || [])))
const browse = (filters, options = {}) => getCatalogGames(dir, false, {
  offset: 0, limit: 50, includeTotal: true,
  filters: { browseSort: 'titleAsc', ...filters }, ...options,
})
const keys = (result) => result.games.map((game) => game.catalogKey)
const local = async (recordId, atlasId = null) => {
  await all('INSERT INTO games (record_id, title, creator) VALUES (?, ?, ?)', [recordId, 'Local ' + recordId, 'Fixture'])
  if (atlasId) await all('INSERT INTO atlas_mappings (record_id, atlas_id) VALUES (?, ?)', [recordId, atlasId])
}
const version = (id, name, gamePath, execPath = '', source = 'local', sourceId = null) => all(
  'INSERT INTO versions (record_id, version, game_path, exec_path, source, source_app_id) VALUES (?, ?, ?, ?, ?, ?)',
  [id, name, gamePath, execPath, source, sourceId])
const atlas = (id, title, external = null) => all(
  'INSERT INTO atlas_data (atlas_id, title, creator, version, external_ids) VALUES (?, ?, ?, ?, ?)',
  [id, title, 'Fixture', '2.0', external ? JSON.stringify(external) : null])

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-browse-scope-'))
  installedPath = path.join(dir, 'actual-game')
  fs.mkdirSync(installedPath)
  exePath = path.join(installedPath, 'game.exe')
  fs.writeFileSync(exePath, 'fixture')
  dbIndex.initializeDatabase(dir)
  // Queue real schema initialization before these inserts.
  for (let i = 0; i < 100; i++) {
    if (dbIndex.db && (await all("SELECT name FROM sqlite_master WHERE name = 'catalog_index'").catch(() => [])).length) break
    await new Promise((resolve) => setTimeout(resolve, 25))
  }

  await atlas(1, 'A Installed update')
  await atlas(2, 'B Owned missing')
  await atlas(3, 'C Installed current')
  await atlas(4, 'D Missing executable')
  await atlas(5, 'E Public Steam URL', { steam_appid: 123 })
  await atlas(6, 'F Owned external Steam alias', { steam_appids: [12, 34] })
  await atlas(7, 'G Owned external GOG alias', { gog_id: 90 })
  await atlas(8, 'H Blacklisted discovery')
  await atlas(9, 'I Acquired no versions')
  await atlas(10, 'J DLC only', { steam_appids: [12], steam_dlc_appids: [12] })
  await atlas(11, 'K Installed only alias F95')
  // Duplicate local mappings: lower record has stale path; higher is installed.
  await local(101, 1)
  await version(101, '9.0', path.join(dir, 'nonexistent'))
  await local(102, 1)
  await version(102, '1.0', installedPath, exePath)
  await local(103, 2)
  await version(103, '1.0', path.join(dir, 'missing'), exePath)
  await local(104, 3)
  await version(104, '2.0', installedPath)
  await local(105, 4)
  await version(105, '1.0', installedPath, path.join(dir, 'missing.exe'))
  await local(106)
  // No provider metadata import needed: version source itself is acquisition.
  await version(106, 'Steam owned', '', '', 'steam', '12')
  await local(107)
  await version(107, 'GOG owned', '', '', 'gog', '90')
  await local(108, 9)
  await local(109)
  await all('INSERT INTO f95_zone_data (f95_id, atlas_id) VALUES (115, 11)')
  await all('INSERT INTO f95_zone_mappings (record_id, f95_id) VALUES (109, 115)')
  await version(109, '1.0', installedPath, exePath)
  await addBlacklistEntry({ atlas_id: 8, title: 'Hidden' })
  await addBlacklistEntry({ atlas_id: 2, title: 'Owned stays visible' })
  await addBlacklistEntry({ atlas_id: 6, title: 'External-only acquired alias stays visible' })

  // More than one page tests count/offset before paging (rather than JS
  // filtering an already paged result). No media or external requests.
  for (let n = 20; n < 80; n++) await atlas(n, 'Z Discovery ' + n,
    n === 22 ? { steam_appids: [880, 881] } : n === 24 ? { steam_appid: 8811 } : null)
})

afterAll(async () => {
  await new Promise((resolve) => dbIndex.db?.close(() => resolve()))
  fs.rmSync(dir, { recursive: true, force: true })
})

describe.each(['fallback', 'index'])('Browse local scope: %s', (kind) => {
  beforeAll(async () => {
    if (kind === 'index') await rebuildCatalogIndex()
    else await markCatalogIndexStale('fixture forces fallback')
    expect((await getCatalogIndexStatus()).ready).toBe(kind === 'index')
  })

  it('counts true installed paths, not linked records or a stale Steam path', async () => {
    const result = await browse({ installState: 'installed' })
    expect(keys(result)).toEqual(['atlas:1', 'atlas:3', 'atlas:11'])
    expect(result.total).toBe(3)
    expect(await browse({ installState: 'installed' }, { countOnly: true })).toMatchObject({ countOnly: true, total: 3 })
    expect(result.games[0]).toMatchObject({ localRecordId: 102, hasInstalledVersion: true, installedVersionCount: 1, isUpdateAvailable: true, bannerInstalledVersion: '1.0' })
  })

  it('All retains genuine acquired aliases despite blacklist and stale projected linkage', async () => {
    const result = await browse({ installState: 'all' })
    expect(result.total).toBe(70)
    expect(result.games.find((game) => game.catalogKey === 'atlas:6')).toMatchObject({
      localRecordId: 106, hasInstalledVersion: false,
    })
    expect(keys(result)).not.toContain('atlas:8')
  })

  it('lists owned-uninstalled separately from discovery, keeping public links discoverable', async () => {
    const uninstalled = await browse({ installState: 'uninstalled' })
    expect(keys(uninstalled).slice(0, 7)).toEqual(['atlas:2', 'atlas:4', 'atlas:5', 'atlas:6', 'atlas:7', 'atlas:9', 'atlas:10'])
    expect(uninstalled.games[0]).toMatchObject({ localRecordId: 103, hasInstalledVersion: false })
    const discovery = await browse({ installState: 'discovery' })
    expect(keys(discovery).slice(0, 2)).toEqual(['atlas:5', 'atlas:10'])
    expect(discovery.total).toBe(62)
    expect(discovery.hasMore).toBe(true)
    const tail = await browse({ installState: 'discovery' }, { offset: 50 })
    expect(tail.games).toHaveLength(12)
    expect(tail.hasMore).toBe(false)
    expect(new Set([...keys(discovery), ...keys(tail)]).size).toBe(62)
    expect((await browse({ installState: 'discovery' }, { countOnly: true })).total).toBe(62)
  })

  it('compares only actual installed versions, honors missing versions and count/paging', async () => {
    const filters = { installState: 'installed', updateAvailable: true }
    const result = await browse(filters)
    expect(keys(result)).toEqual(['atlas:1', 'atlas:11'])
    expect(result.games.every((game) => game.isUpdateAvailable)).toBe(true)
    expect(result.total).toBe(2)
    expect((await browse(filters, { countOnly: true })).total).toBe(2)
    expect(keys(await browse(filters, { offset: 1 }))).toEqual(['atlas:11'])
  })

  it('Discovery queue exclusions use exact keys before count and pagination without changing ordinary modes', async () => {
    const options = { discoveryExcludedKeys: ['atlas:20', 'atlas:22', 'atlas:2200', "atlas:21' OR 1=1"] }
    const filters = { installState: 'discovery' }
    const first = await browse(filters, options)
    const second = await browse(filters, { ...options, offset: 50 })
    const allKeys = [...keys(first), ...keys(second)]
    expect(first.total).toBe(60)
    expect((await browse(filters, { ...options, countOnly: true })).total).toBe(60)
    expect(allKeys).not.toContain('atlas:20')
    expect(allKeys).not.toContain('atlas:22')
    expect(allKeys).toContain('atlas:21')
    expect(new Set(allKeys).size).toBe(60)
    expect((await browse({ installState: 'all' }, options)).total).toBe(70)
    const exact = await browse(filters, { hydrateKeys: ['atlas:20'] })
    expect(keys(exact)).toEqual(['atlas:20'])
  })

  it('Discovery excludes live wishlist identities before pagination without redefining ownership', async () => {
    const wishlist = [
      { atlas_id: 20, title: 'Direct wishlist' },
      { f95_id: 991, title: 'F95 wishlist' },
      { lc_id: 992, title: 'LC wishlist' },
      { steam_id: 881, title: 'Secondary Steam wishlist' },
      { atlas_id: 8, title: 'Blacklisted wishlist' },
    ]
    const added = []
    try {
      for (const entry of wishlist) {
        const result = await addWishlistEntry(entry)
        expect(result.success).toBe(true)
        added.push(result.identityKey)
      }
      // Written before provider sync; must still hide the exact current tile
      // even when the wishlisted entry didn't originally carry an atlas_id.
      await all('INSERT INTO f95_zone_data (f95_id, atlas_id) VALUES (991, 21)')
      await all('INSERT INTO lewdcorner_data (lc_id, atlas_id, tier) VALUES (992, 23, ?)', ['Free'])
      const filters = { installState: 'discovery' }
      const first = await browse(filters)
      const second = await browse(filters, { offset: 50 })
      const allKeys = [...keys(first), ...keys(second)]
      expect(first.total).toBe(58)
      expect((await browse(filters, { countOnly: true })).total).toBe(58)
      expect(new Set(allKeys).size).toBe(58)
      for (const id of [20, 21, 22, 23]) expect(allKeys).not.toContain('atlas:' + id)
      expect(allKeys).toContain('atlas:24') // 881 is not 8811
      expect((await browse({ installState: 'all' })).total).toBe(70)
      expect((await browse({ installState: 'uninstalled' })).total).toBe(67)
      expect((await browse({ installState: 'installed' })).total).toBe(3)
      expect(keys(await browse({ installState: 'all', wishlistOnly: true }))).toContain('atlas:20')
      expect((await getWishlistEntries()).length).toBe(5)
    } finally {
      for (const identity of added) await removeWishlistEntry(identity)
      await all('DELETE FROM f95_zone_data WHERE f95_id = 991')
      await all('DELETE FROM lewdcorner_data WHERE lc_id = 992')
    }
    expect((await browse({ installState: 'discovery' })).total).toBe(62)
  })

  it('responds to local acquisition, version updates and deletion without rebuilding metadata', async () => {
    await local(120, 20)
    await version(120, '1.0', installedPath, exePath)
    expect((await browse({ installState: 'discovery' })).total).toBe(61)
    expect(keys(await browse({ installState: 'installed', updateAvailable: true }))).toContain('atlas:20')
    await all("UPDATE versions SET version='2.0' WHERE record_id=120")
    expect(keys(await browse({ installState: 'installed', updateAvailable: true }))).not.toContain('atlas:20')
    await all("UPDATE versions SET game_path='' WHERE record_id=120")
    expect(keys(await browse({ installState: 'installed' }))).not.toContain('atlas:20')
    expect((await browse({ installState: 'discovery' })).total).toBe(61)
    await all('DELETE FROM versions WHERE record_id=120')
    await all('DELETE FROM atlas_mappings WHERE record_id=120')
    await all('DELETE FROM games WHERE record_id=120')
    expect((await browse({ installState: 'discovery' })).total).toBe(62)
  })
})

// Large synthetic metadata-only fixture: verify the indexed path does not
// copy the catalog, and the count/page criteria agree with the union fallback.
it('discovers the same page and exact total in a 10,000-title catalog', async () => {
  await all(`WITH RECURSIVE ids(n) AS (SELECT 10001 UNION ALL SELECT n+1 FROM ids WHERE n<20000)
    INSERT INTO atlas_data (atlas_id,title,creator,version) SELECT n,printf('M Scale %05d',n),'Scale','2.0' FROM ids`)
  await all(`WITH RECURSIVE ids(n) AS (SELECT 10001 UNION ALL SELECT n+1 FROM ids WHERE n<10500)
    INSERT INTO games (record_id,title,creator) SELECT n,printf('Local %05d',n),'Scale' FROM ids`)
  await all(`INSERT INTO atlas_mappings(record_id,atlas_id) SELECT record_id,record_id FROM games WHERE record_id BETWEEN 10001 AND 10500`)
  await all(`INSERT INTO versions(record_id,version,game_path,exec_path,source) SELECT record_id,'1.0',?,?,'local' FROM games WHERE record_id BETWEEN 10001 AND 10500`, [installedPath, exePath])
  await rebuildCatalogIndex()
  const filters = { installState: 'discovery' }
  const start = performance.now()
  const indexed = await browse(filters)
  const indexedMs = performance.now() - start
  expect(indexed.total).toBe(9562)
  expect(indexed.games).toHaveLength(50)
  expect(keys(indexed).some(key => /^atlas:10[0-4]\d\d$/.test(key))).toBe(false)
  await markCatalogIndexStale('large fixture fallback parity')
  const fallbackStart = performance.now()
  const fallback = await browse(filters)
  const fallbackMs = performance.now() - fallbackStart
  expect(fallback.total).toBe(indexed.total)
  expect(keys(fallback)).toEqual(keys(indexed))
  console.log(`10k catalog discovery first page: index ${Math.round(indexedMs)}ms, fallback ${Math.round(fallbackMs)}ms`)
}, 60_000)

// Real query entry point at the user's approximate size: 5k acquired titles
// and two versions each. Simulate unique slow metadata probes without making
// CI depend on local disk speed; assert work done rather than timing budgets.
it('reuses fresh install validation across installed pages and counts (#354)', async () => {
  await all(`WITH RECURSIVE ids(n) AS (SELECT 10501 UNION ALL SELECT n+1 FROM ids WHERE n<15000)
    INSERT INTO games (record_id,title,creator) SELECT n,printf('Local %05d',n),'Scale' FROM ids`)
  await all(`INSERT INTO atlas_mappings(record_id,atlas_id) SELECT record_id,record_id FROM games WHERE record_id BETWEEN 10501 AND 15000`)
  const fixtureRoot = path.join(dir, 'synthetic') + path.sep
  await all(`INSERT INTO versions(record_id,version,game_path,exec_path,source)
    SELECT record_id,'1.0',?||'game-'||record_id,?||'game-'||record_id||?||'game.exe','local'
    FROM games WHERE record_id BETWEEN 10501 AND 15000`, [fixtureRoot, fixtureRoot, path.sep])
  await all(`INSERT INTO versions(record_id,version,game_path,exec_path,source)
    SELECT record_id,'0.9',?||'old-'||record_id,'','local'
    FROM games WHERE record_id BETWEEN 10501 AND 15000`, [fixtureRoot])
  await all(`WITH RECURSIVE ids(n) AS (SELECT 20001 UNION ALL SELECT n+1 FROM ids WHERE n<85000)
    INSERT INTO atlas_data(atlas_id,title,creator,version) SELECT n,printf('Large %06d',n),'Synthetic','2.0' FROM ids`)
  await rebuildCatalogIndex()
  const actualAccess = fs.promises.access
  const access = vi.spyOn(fs.promises, 'access').mockImplementation(async (value, ...args) => {
    if (!String(value).startsWith(fixtureRoot)) return actualAccess(value, ...args)
    await new Promise(resolve => setTimeout(resolve, 1))
    if (String(value).includes(path.sep + 'old-')) throw new Error('missing')
  })
  const now = vi.spyOn(Date, 'now')
  try {
    const filters = { installState: 'installed' }
    const start = performance.now()
    const first = await browse(filters)
    const cold = performance.now() - start
    expect(first.total).toBe(5003)
    expect(first.games).toHaveLength(50)
    const probes = access.mock.calls.length
    expect(probes).toBeGreaterThanOrEqual(9000)
    // A nested executable proves its directory exists; never probe both.
    expect(probes).toBeLessThan(9500)
    const warmStart = performance.now()
    const [next, count] = await Promise.all([
      browse(filters, { offset: 50 }), browse(filters, { countOnly: true }),
    ])
    const warm = performance.now() - warmStart
    console.log(`5k installed cold ${Math.round(cold)}ms (${probes} probes), page + count ${Math.round(warm)}ms (${access.mock.calls.length - probes} additional probes)`)
    expect(next.games).toHaveLength(50)
    expect(count.total).toBe(first.total)
    expect(access.mock.calls.length).toBe(probes)
    const hydrationStart = performance.now()
    const hydrated = await getGames(dir, false, 0, null, {
      includeUninstalled: true, skipPathValidation: true,
    }, next.games.map(game => game.localRecordId))
    console.log(`50 linked cards' local presentation SQL: ${Math.round(performance.now() - hydrationStart)}ms`)
    expect(hydrated).toHaveLength(50)
    // External deletion is noticed after the bounded validation TTL.
    const expiredAt = Date.now() + 60_001
    now.mockReturnValue(expiredAt)
    access.mockImplementation(async (value, ...args) => {
      if (!String(value).startsWith(fixtureRoot)) return actualAccess(value, ...args)
      if (String(value).includes(path.sep + 'old-') || String(value).includes(path.sep + 'game-10501')) throw new Error('missing')
    })
    expect((await browse(filters, { countOnly: true })).total).toBe(5002)
    // Coalesce overlapping cold refreshes, and invalidate a same-path write
    // immediately rather than leaving an Atlas-driven re-install hidden.
    now.mockReturnValue(expiredAt + 60_001)
    const beforeConcurrent = access.mock.calls.length
    const refreshed = await Promise.all([
      browse(filters), browse(filters, { countOnly: true }),
    ])
    expect(refreshed.map(result => result.total)).toEqual([5002, 5002])
    expect(access.mock.calls.length - beforeConcurrent).toBeLessThan(9500)
    access.mockImplementation(async (value, ...args) => {
      if (!String(value).startsWith(fixtureRoot)) return actualAccess(value, ...args)
      if (String(value).includes(path.sep + 'old-')) throw new Error('missing')
    })
    const gamePath = fixtureRoot + 'game-10501'
    await updateVersion({ version: '1.0', game_path: gamePath, exec_path: path.join(gamePath, 'game.exe') }, 10501)
    expect((await browse(filters, { countOnly: true })).total).toBe(5003)
  } finally {
    now.mockRestore()
    access.mockRestore()
  }
}, 120_000)
