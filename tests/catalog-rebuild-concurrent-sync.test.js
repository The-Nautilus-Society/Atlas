// #500: the full catalog rebuild pages atlas_data in chunks and releases the
// write lock between them on purpose, so a sync can land mid-rebuild. Two
// things went wrong when one did:
//   - OFFSET paging: a row deleted below the cursor shifted every later row by
//     one, and the row at the chunk boundary was never indexed.
//   - The rebuild cleared `stale` unconditionally at the end, wiping a stale
//     flag the sync had set while it ran, so Browse reported ready while
//     missing titles.

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'os'
import { createRequire } from 'node:module'
const require_ = createRequire(import.meta.url)
const dbIndex = require_('../electron/db/index.js')
const { rebuildCatalogIndex, markCatalogIndexStale } = require_('../electron/db/catalogIndex.js')

let dataDir
let restoreAll = null
beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-rebuild-sync-'))
  dbIndex.initializeDatabase(dataDir)
})
afterEach(() => { if (restoreAll) restoreAll(); restoreAll = null })
afterAll(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }) } catch {} })

const run = (sql, params = []) => new Promise((res, rej) =>
  dbIndex.db.run(sql, params, (e) => (e ? rej(e) : res())))
const all = (sql, params = []) => new Promise((res, rej) =>
  dbIndex.db.all(sql, params, (e, r) => (e ? rej(e) : res(r))))

const seedAtlas = async (ids) => {
  await run('DELETE FROM atlas_data')
  for (const id of ids) {
    await run('INSERT INTO atlas_data (atlas_id, title, creator) VALUES (?, ?, ?)', [id, `Title ${id}`, 'Dev'])
  }
}

// Runs `between` once, right before the second atlas page query -- the point
// where the rebuild has committed one chunk and released the lock.
const hookSecondAtlasPage = (between) => {
  const db = dbIndex.db
  const originalAll = db.all
  let atlasPages = 0
  db.all = function (sql, params, cb) {
    if (/FROM atlas_data a[\s\S]*GROUP BY a\.atlas_id ORDER BY a\.atlas_id/.test(sql) && ++atlasPages === 2) {
      between().then(() => originalAll.call(db, sql, params, cb), cb)
      return db
    }
    return originalAll.call(db, sql, params, cb)
  }
  restoreAll = () => { db.all = originalAll }
}

describe('catalog rebuild overlapping a sync (#500)', () => {
  it('indexes every remaining row when a sync deletes one below the cursor', async () => {
    await seedAtlas([1, 2, 3, 4, 5])
    hookSecondAtlasPage(() => run('DELETE FROM atlas_data WHERE atlas_id = 1'))

    await rebuildCatalogIndex({ chunkSize: 2 })

    const keys = (await all(`SELECT catalog_key FROM catalog_index WHERE source <> 'steam' AND catalog_key LIKE 'atlas:%' ORDER BY atlas_id`))
      .map((r) => r.catalog_key)
    expect(keys).toEqual(expect.arrayContaining(['atlas:2', 'atlas:3', 'atlas:4', 'atlas:5']))
  })

  it('keeps a stale flag a sync set while the rebuild ran', async () => {
    await seedAtlas([1, 2, 3, 4, 5])
    hookSecondAtlasPage(() => markCatalogIndexStale('full snapshot applied'))

    await rebuildCatalogIndex({ chunkSize: 2 })

    const [stale] = await all(`SELECT value FROM catalog_index_meta WHERE key = 'stale'`)
    expect(stale.value).toBe('1')
  })

  it('pages every orphan provider row across several chunks', async () => {
    await seedAtlas([1])
    await run('DELETE FROM lewdcorner_data')
    for (const id of [10, 11, 12, 13, 14]) {
      await run('INSERT INTO lewdcorner_data (lc_id) VALUES (?)', [id])
    }
    await rebuildCatalogIndex({ chunkSize: 2 })
    const keys = (await all(`SELECT catalog_key FROM catalog_index WHERE source = 'lewdcorner' ORDER BY lc_id`))
      .map((r) => r.catalog_key)
    expect(keys).toEqual(['lewdcorner:10', 'lewdcorner:11', 'lewdcorner:12', 'lewdcorner:13', 'lewdcorner:14'])
    await run('DELETE FROM lewdcorner_data')
  })

  it('clears the stale flag after an undisturbed rebuild', async () => {
    await seedAtlas([1, 2, 3])
    await rebuildCatalogIndex({ chunkSize: 2 })
    const [stale] = await all(`SELECT value FROM catalog_index_meta WHERE key = 'stale'`)
    expect(stale.value).toBe('0')
  })
})
