import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, beforeAll, afterAll } from 'vitest'
import { waitForSchema, closeFixture } from './sqlite-fixture.js'
import { filterHiddenCollectionGames } from '../src/hooks/useCollections.js'

const sqlite3 = require('sqlite3').verbose()
const dbIndex = require('../electron/db/index')
const {
  createCollection, getCollections, getCollectionMemberships, addGameToCollection,
  removeGameFromCollection, deleteCollection, setCollectionHiddenFromLibrary,
} = require('../electron/db/collections')

const run = (db, sql) => new Promise((resolve, reject) => db.run(sql, err => err ? reject(err) : resolve()))
const close = db => new Promise((resolve, reject) => db.close(err => err ? reject(err) : resolve()))
let dir

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-collection-visibility-'))
  // Simulate a pre-feature database: migration must preserve existing collections.
  const legacy = new sqlite3.Database(path.join(dir, 'data.db'))
  await run(legacy, 'CREATE TABLE collections (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, color TEXT, sort_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER, updated_at INTEGER)')
  await run(legacy, "INSERT INTO collections (id, name) VALUES (1, 'Legacy')")
  await close(legacy)
  dbIndex.initializeDatabase(dir)
  await waitForSchema(dbIndex.db, 'SELECT hide_from_library FROM collections LIMIT 0')
})

afterAll(async () => {
  await closeFixture(dbIndex.db, dir)
})

test('existing and newly created collections default visible; hidden state survives a reopen and membership changes', async () => {
  expect(await getCollections()).toMatchObject([{ id: 1, name: 'Legacy', hideFromLibrary: false }])
  const visible = await createCollection({ name: 'Visible' })
  const hidden2 = await createCollection({ name: 'Hidden too' })
  expect(visible.success && hidden2.success).toBe(true)
  expect((await getCollections()).every(c => !c.hideFromLibrary)).toBe(true)
  await run(dbIndex.db, "INSERT INTO games (record_id, title, creator) VALUES (1, 'Shared', 'QA'), (2, 'Normal', 'QA')")
  expect(await addGameToCollection(1, 1)).toMatchObject({ success: true })
  expect(await addGameToCollection(visible.id, 1)).toMatchObject({ success: true })
  expect(await addGameToCollection(visible.id, 2)).toMatchObject({ success: true })
  expect(await addGameToCollection(hidden2.id, 1)).toMatchObject({ success: true })
  expect(await setCollectionHiddenFromLibrary(1, true)).toMatchObject({ success: true })
  expect(await setCollectionHiddenFromLibrary(hidden2.id, true)).toMatchObject({ success: true })
  expect(await setCollectionHiddenFromLibrary(999, true)).toMatchObject({ success: false })
  expect(await setCollectionHiddenFromLibrary(1, 'false')).toMatchObject({ success: false })

  const allGames = [{ record_id: 1 }, { record_id: 2 }]
  const mainLibrary = async () => {
    const hidden = new Set((await getCollections()).filter(c => c.hideFromLibrary).map(c => c.id))
    const memberships = new Map()
    for (const member of await getCollectionMemberships()) {
      memberships.set(member.recordId, [...(memberships.get(member.recordId) || []), member.collectionId])
    }
    return filterHiddenCollectionGames(allGames, memberships, hidden)
  }
  expect(await mainLibrary()).toEqual([allGames[1]])
  await close(dbIndex.db)
  dbIndex.initializeDatabase(dir)
  await waitForSchema(dbIndex.db, 'SELECT hide_from_library FROM collections LIMIT 0')
  expect(await mainLibrary()).toEqual([allGames[1]])

  // One hidden collection is enough; deleting another grouping never deletes a game.
  await setCollectionHiddenFromLibrary(1, false)
  expect(await mainLibrary()).toEqual([allGames[1]])
  await removeGameFromCollection(hidden2.id, 1)
  expect(await mainLibrary()).toEqual(allGames)
  await setCollectionHiddenFromLibrary(1, true)
  expect(await mainLibrary()).toEqual([allGames[1]])
  await deleteCollection(1)
  expect(await mainLibrary()).toEqual(allGames)
  const games = await new Promise((resolve, reject) =>
    dbIndex.db.all('SELECT record_id FROM games ORDER BY record_id', (err, rows) => err ? reject(err) : resolve(rows)))
  expect(games).toEqual(allGames)
  expect(await getCollectionMemberships()).toEqual(expect.arrayContaining([
    { collectionId: visible.id, recordId: 1 }, { collectionId: visible.id, recordId: 2 },
  ]))
})
