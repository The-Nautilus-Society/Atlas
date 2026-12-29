import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const dbIndex = require_('../electron/db/index')
const { getCatalogGames } = require_('../electron/db/versions')
const { rebuildCatalogIndex, getCatalogIndexStatus, markCatalogIndexStale } = require_('../electron/db/catalogIndex')
const { addBlacklistEntry } = require_('../electron/db/blacklist')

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
  await version(103, '1.0', path.join(dir, 'missing'))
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
  for (let n = 20; n < 80; n++) await atlas(n, 'Z Discovery ' + n)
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
