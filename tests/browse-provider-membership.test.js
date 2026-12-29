import { afterAll, beforeAll, expect, test, vi } from 'vitest'
const fs = require('fs')
const path = require('path')
const os = require('os')

// Set only the already-verified entitlement result; no account, cookies,
// network login, or personal catalog is involved.
const accountStore = require('../electron/accounts/accountStore')
const access = vi.spyOn(accountStore, 'hasGamesPlusAccess').mockReturnValue(false)
const { getCatalogGames } = require('../electron/db/versions')
const { getCatalogIndexStatus, rebuildCatalogIndex, queryCatalogIndex } = require('../electron/db/catalogIndex')
const dbIndex = require('../electron/db/index')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-provider-membership-'))
const run = (sql, args = []) => new Promise((resolve, reject) =>
  dbIndex.db.run(sql, args, (err) => err ? reject(err) : resolve()))
const rows = (sql) => new Promise((resolve, reject) =>
  dbIndex.db.all(sql, (err, result) => err ? reject(err) : resolve(result)))

beforeAll(async () => {
  dbIndex.initializeDatabase(dir)
  for (let i = 0; i < 200; i++) {
    if (dbIndex.db && (await rows("SELECT name FROM sqlite_master WHERE name='blacklist_entries'").catch(() => [])).length) break
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  // 60 titles shared between F95 and free LC, whose primary source is F95.
  for (let id = 1; id <= 65; id++) {
    await run('INSERT INTO atlas_data (atlas_id, title, creator) VALUES (?, ?, ?)', [id, 'Title ' + String(id).padStart(3, '0'), 'Author'])
    if (id <= 62) await run('INSERT INTO f95_zone_data (f95_id, atlas_id) VALUES (?, ?)', [1000 + id, id])
    if (id <= 64 && id !== 62) await run('INSERT INTO lewdcorner_data (lc_id, atlas_id, tier) VALUES (?, ?, ?)', [2000 + id, id, id <= 60 ? 'Free' : id === 64 ? null : 'VIP'])
  }
  // Standalone free LC and Steam catalog entries are not AtlasDB rows.
  await run("INSERT INTO lewdcorner_data (lc_id, tier) VALUES (9001, 'Free')")
  await run("INSERT INTO steam_data (steam_id, title, developer) VALUES (9002, 'Steam standalone', 'Other')")
})

afterAll(async () => {
  access.mockRestore()
  if (dbIndex.db) await new Promise((resolve) => dbIndex.db.close(resolve))
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
})

const browse = (browseSource, offset = 0, countOnly = false) =>
  getCatalogGames(dir, false, { offset, limit: 50, includeTotal: true, countOnly, search: {}, filters: { browseSource, browseSort: 'titleAsc' } })
const getKeys = (result) => result.games.map((row) => row.catalogKey)
async function verifySources(indexReady) {
  expect((await getCatalogIndexStatus()).ready).toBe(indexReady)
  const first = await browse('lewdcorner')
  const second = await browse('lewdcorner', 50)
  expect(first.total).toBe(61)
  expect(second.total).toBe(61)
  expect(first.games).toHaveLength(50)
  expect(second.games).toHaveLength(11)
  const expected = [...Array.from({ length: 60 }, (_, i) => 'atlas:' + (i + 1)), 'lewdcorner:9001']
  expect(new Set([...getKeys(first), ...getKeys(second)])).toEqual(new Set(expected))
  expect((await browse('lewdcorner', 0, true)).total).toBe(61)
  expect((await browse('f95', 0, true)).total).toBe(62) // paid LC/F95 remains in F95
  expect((await browse('atlas', 0, true)).total).toBe(63) // paid/unknown exclusive LC hidden
  expect(getKeys(await browse('steam'))).toEqual(['steam:9002'])
  if (indexReady) expect((await queryCatalogIndex({ filters: { browseSource: 'lewdcorner' }, includeTotal: true, countOnly: true })).total).toBe(61)

  // A verified opted-in Plus account sees the LC listings it can access, not
  // standalone titles with no LC identity. Test BOTH query paths this way.
  access.mockReturnValue(true)
  try {
    expect((await browse('lewdcorner', 0, true)).total).toBe(64)
    expect((await browse('atlas', 0, true)).total).toBe(65)
    if (indexReady) expect((await queryCatalogIndex({ filters: { browseSource: 'lewdcorner' }, includeTotal: true, countOnly: true })).total).toBe(64)
  } finally {
    access.mockReturnValue(false)
  }
}

test('fallback Browse checks provider membership before page and count, gated by entitlement', async () => {
  await verifySources(false)
})

test('indexed Browse agrees with fallback for each provider and access level', async () => {
  await rebuildCatalogIndex()
  await verifySources(true)
})

test('named LC Browse filter round-trips through settings IPC', async () => {
  const Module = require('module')
  const handlers = new Map()
  const original = Module._load
  try {
    Module._load = function (request, ...args) {
      if (request === 'electron') return { ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) } }
      return original.call(this, request, ...args)
    }
    require('../electron/ipc/settings')({ dataDir: dir })
  } finally {
    Module._load = original
  }

  const filter = { name: 'LC catalog', filters: { browseSource: 'lewdcorner' } }
  const saved = await handlers.get('save-saved-filter')(null, filter)
  expect(saved.success).toBe(true)
  expect(saved.filter.filters.browseSource).toBe('lewdcorner')
  const loaded = await handlers.get('get-saved-filters')()
  expect(loaded[0].filters.browseSource).toBe('lewdcorner')
  const { normalizeFilterState } = await import('../src/hooks/useFilters.js')
  expect(normalizeFilterState(loaded[0].filters).browseSource).toBe('lewdcorner')
})
