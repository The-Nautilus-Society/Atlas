// #499: after a sync, only the touched atlas ids are re-projected. That path
// rewrote catalog_index and its tags but never atlas_external_steam, which only
// the full rebuild filled -- so a newly synced title's Steam appid or DLC was
// unsearchable in Browse, and its old standalone Steam tile stayed listed next
// to it, until the next full rebuild. A sync that deletes an atlas row (or
// unlinks an appid) has to hand provider rows their own tiles back, which only
// the full rebuild can project, so the refresh reports that instead.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'os'
import { createRequire } from 'node:module'
const require_ = createRequire(import.meta.url)
const dbIndex = require_('../electron/db/index.js')
const { rebuildCatalogIndex, refreshCatalogIndexForAtlasIds } = require_('../electron/db/catalogIndex.js')

let dataDir
beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-incr-steam-'))
  dbIndex.initializeDatabase(dataDir)
})
afterAll(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }) } catch {} })

const run = (sql, params = []) => new Promise((res, rej) =>
  dbIndex.db.run(sql, params, (e) => (e ? rej(e) : res())))
const all = (sql, params = []) => new Promise((res, rej) =>
  dbIndex.db.all(sql, params, (e, r) => (e ? rej(e) : res(r))))

beforeEach(async () => {
  await run('DELETE FROM atlas_data')
  await run('DELETE FROM steam_data')
  await run('DELETE FROM atlas_external_steam')
})

describe('incremental catalog refresh keeps Steam links current (#499)', () => {
  it('records the Steam appid and DLC of a newly synced title and drops its orphan tile', async () => {
    await run('INSERT INTO steam_data (steam_id, title) VALUES (?, ?)', [555, 'Store Name'])
    await rebuildCatalogIndex()
    expect((await all(`SELECT 1 FROM catalog_index WHERE catalog_key = 'steam:555'`))).toHaveLength(1)

    await run('INSERT INTO atlas_data (atlas_id, title, creator, external_ids) VALUES (?, ?, ?, ?)',
      [7, 'Synced Title', 'Dev', JSON.stringify({ steam_appids: [555], steam_dlc_appids: [556] })])
    const result = await refreshCatalogIndexForAtlasIds([7])

    const links = await all('SELECT steam_appid, atlas_id, is_dlc FROM atlas_external_steam ORDER BY steam_appid')
    expect(links).toEqual([
      { steam_appid: 555, atlas_id: 7, is_dlc: 0 },
      { steam_appid: 556, atlas_id: 7, is_dlc: 1 },
    ])
    expect(await all(`SELECT 1 FROM catalog_index WHERE catalog_key = 'steam:555'`)).toHaveLength(0)
    expect(result.needsRebuild).toBe(false)
  })

  it('replaces the links of a title whose appids changed', async () => {
    await run('INSERT INTO atlas_data (atlas_id, title, creator, external_ids) VALUES (?, ?, ?, ?)',
      [8, 'T', 'Dev', JSON.stringify({ steam_appid: 600 })])
    await rebuildCatalogIndex()
    await run('UPDATE atlas_data SET external_ids = ? WHERE atlas_id = 8', [JSON.stringify({ steam_appid: 601 })])

    const result = await refreshCatalogIndexForAtlasIds([8])

    expect(await all('SELECT steam_appid FROM atlas_external_steam WHERE atlas_id = 8')).toEqual([{ steam_appid: 601 }])
    // 600 lost its parent title; only a full rebuild can give it a tile.
    expect(result.needsRebuild).toBe(true)
  })

  it('asks for a rebuild when a synced title was deleted', async () => {
    await run('INSERT INTO atlas_data (atlas_id, title, creator, external_ids) VALUES (?, ?, ?, ?)',
      [9, 'Gone', 'Dev', JSON.stringify({ steam_appid: 700 })])
    await rebuildCatalogIndex()
    await run('DELETE FROM atlas_data WHERE atlas_id = 9')

    const result = await refreshCatalogIndexForAtlasIds([9])

    expect(await all('SELECT 1 FROM atlas_external_steam WHERE atlas_id = 9')).toHaveLength(0)
    expect(result.needsRebuild).toBe(true)
  })
})
