// #192 / #226: titles are often typed or pasted the way they appear in file and
// folder names -- `Temptations_of_Love`, `Temptations-of-Love` -- and found
// nothing, because search terms were split on whitespace only. Underscores and
// dashes inside a term now split it too, in all three search paths (Library in
// the renderer, Browse over catalog_index, and the union fallback Browse uses
// while the index builds). A leading dash still means "exclude".

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const dbIndex = require('../electron/db/index')
const { getCatalogGames } = require('../electron/db/versions')
const { rebuildCatalogIndex, queryCatalogIndex } = require('../electron/db/catalogIndex')
const { filterGamesWithState } = require('../src/hooks/useFilters.js')

let tmpDir
const settle = () => new Promise((r) => setTimeout(r, 300))
const run = (sql, params = []) =>
  new Promise((resolve, reject) => dbIndex.db.run(sql, params, (err) => (err ? reject(err) : resolve())))

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-search-sep-'))
  dbIndex.initializeDatabase(tmpDir)
  await settle()
  await run('INSERT INTO atlas_data (atlas_id, title, creator) VALUES (?, ?, ?)', [91001, 'Temptations of Love', 'SepDev'])
  await run('INSERT INTO atlas_data (atlas_id, title, creator) VALUES (?, ?, ?)', [91002, 'Love Bites', 'OtherDev'])
})

afterAll(() => {
  try { dbIndex.db && dbIndex.db.close() } catch { /* ignore */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
})

const library = [
  { record_id: 1, title: 'Temptations of Love', creator: 'SepDev', isInstalled: true },
  { record_id: 2, title: 'Love Bites', creator: 'OtherDev', isInstalled: true },
]
const libraryHits = (text) =>
  filterGamesWithState(library, { text, includeUninstalled: true, installState: 'all' }).map((g) => g.record_id)

describe('underscores and dashes split search terms (#192, #226)', () => {
  it('Library finds a title typed with underscores or dashes', () => {
    expect(libraryHits('Temptations_of_Love')).toEqual([1])
    expect(libraryHits('temptations-of-love')).toEqual([1])
  })

  it('Library still treats a leading dash as an exclusion', () => {
    expect(libraryHits('love -temptations')).toEqual([2])
  })

  it('the Browse union fallback finds it', async () => {
    const { games } = await getCatalogGames('/tmp', true, { search: { text: 'Temptations_of_Love' }, limit: 50 })
    expect((games || []).map((g) => g.atlas_id)).toContain(91001)
  })

  it('the Browse catalog index finds it', async () => {
    await rebuildCatalogIndex()
    const { keys } = await queryCatalogIndex({ search: { text: 'Temptations_of_Love' } })
    expect(keys).toEqual(['atlas:91001'])
    expect((await queryCatalogIndex({ search: { text: 'temptations-of-love' } })).keys).toEqual(['atlas:91001'])
  })
})
