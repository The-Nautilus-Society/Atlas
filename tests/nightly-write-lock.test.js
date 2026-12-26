import { test, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import Module from 'node:module'

const index = require('../electron/db/index')
const { withWriteLock } = require('../electron/db/writeLock')
const steam = require('../electron/scanners/steamscanner')
const gog = require('../electron/scanners/gogscanner')
const games = require('../electron/db/games')
const repair = require('../electron/db/repair')
const { applySeasonMerge } = require('../electron/db/seasonMerge')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-write-'))
const handlers = new Map()
const messages = []
let media
let db

// Use the application schema so these tests exercise the same connection as the IPC handlers.
const run = sql => new Promise((resolve, reject) => db.run(sql, err => err ? reject(err) : resolve()))

beforeAll(async () => {
  index.initializeDatabase(root)
  db = index.db
  const load = Module._load
  Module._load = function (request, ...args) {
    if (request === 'electron') return {
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
      BrowserWindow: { getAllWindows: () => [{
        isDestroyed: () => false, webContents: { send: (...args) => messages.push(args) },
      }] },
    }
    return load.call(this, request, ...args)
  }
  try {
    require('../electron/ipc/games').registerGamesHandlers({})
    media = require('../electron/ipc/media')
    media({ dataDir: root, getAssetBasePath: () => root, appConfig: {} })
  } finally { Module._load = load }
  fs.mkdirSync(path.join(root, 'data/images'), { recursive: true })
  for (const name of ['a', 'b', 'banner']) fs.writeFileSync(path.join(root, 'data/images', name), 'same')
  fs.writeFileSync(path.join(root, 'Game.exe'), 'dummy')
  await run("INSERT INTO games(record_id,title,creator,engine) VALUES (1,'A','x','y'),(2,'B','x','y'),(3,'C','x','y'),(4,'D','x','y')")
  await run("INSERT INTO previews(record_id,path) VALUES (1,'data/images/a'),(1,'data/images/b')")
  await run('INSERT INTO atlas_mappings(record_id, atlas_id) VALUES (2,7),(3,7)')
  await run("INSERT INTO game_metadata_overrides(record_id,os) VALUES (1,'')")
  await run("INSERT INTO steam_screens(steam_id,screen_url) VALUES (1,'https://a/a.jpg?t=1'),(1,'https://a/a.jpg?t=2')")
  await run("INSERT INTO banners(record_id,path) VALUES (4,'data/images/banner')")
  await run("INSERT INTO versions(record_id,version,game_path) VALUES (1,'1','" + root.replaceAll("'", "''") + "')")
})

afterAll(async () => {
  await new Promise(resolve => db.close(resolve))
  fs.rmSync(root, { recursive: true, force: true })
})

test.each([
  ['tags', () => games.replaceGameTags(1, ['tag'])],
  ['Steam screens', () => steam.insertSteamScreens(db, 5, ['x'])],
  ['Steam movies', () => steam.insertSteamMovies(db, 5, [{ url: 'x' }])],
  ['Steam dedupe', () => steam.dedupeSteamScreens(db, 1)],
  ['GOG screens', () => gog.insertGogScreens(db, 5, ['x'])],
  ['GOG movies', () => gog.insertGogMovies(db, 5, [{ url: 'x' }])],
  ['season merge', () => applySeasonMerge(7, 2)],
  ['executable repair', () => repair.repairStaleVersionExecutables(['exe', '.exe'])],
  ['override repair', () => repair.validateGameMetadataOverrides()],
  ['preview dedupe', () => media.dedupeLocalPreviews(1, root)],
  ['preview order', () => handlers.get('reorder-previews')(null, { recordId: 1, orderedPaths: ['https://example.com'] })],
  ['clear order', () => handlers.get('clear-preview-sort')(null, 1)],
  ['delete game', () => games.deleteGameCompletely(2, root, false)],
])('#487 %s waits for the catalog writer', async (_, write) => {
  const original = db.run
  const begins = []
  let busy = true
  // Open a real catalog transaction from a separate async context before invoking the writer.
  let ready
  const started = new Promise(resolve => { ready = resolve })
  const holder = withWriteLock('catalog', async () => {
    await run('BEGIN')
    ready()
    await new Promise(resolve => setTimeout(resolve, 60))
    await run('COMMIT')
    busy = false
  })
  await started
  db.run = function (sql, ...args) {
    if (/^BEGIN/.test(sql)) begins.push(busy)
    return original.call(this, sql, ...args)
  }
  try {
    await Promise.all([holder, write()])
    expect(begins).toEqual([false])
  } finally { db.run = original }
})

test.each([
  ['apply-season-merge', 100],
  ['apply-all-season-merges', 200],
])('%s keeps distinct and shared collections on the surviving title', async (channel, id) => {
  const other = id + 1
  const collections = require('../electron/db/collections')
  await run(`INSERT INTO games (record_id,title,creator) VALUES (${id},'First','QA'),(${other},'Second','QA')`)
  await run(`INSERT INTO atlas_mappings (record_id,atlas_id) VALUES (${id},${id}),(${other},${id})`)
  await run(`INSERT INTO collections (id,name) VALUES (${id},'Shared ${id}'),(${other},'Only ${other}')`)
  await run(`INSERT INTO collection_games (collection_id,record_id,added_at)
             VALUES (${id},${id},1),(${id},${other},2),(${other},${other},3)`)
  messages.length = 0
  const result = await handlers.get(channel)(null, { atlasId: id, survivorRecordId: id })
  expect(result.success).toBe(true)
  expect((await collections.getCollectionsForGame(id)).sort()).toEqual([id, other])
  expect(await collections.getCollectionsForGame(other)).toEqual([])
  expect((await collections.getCollections()).filter(c => c.id >= id).map(c => c.gameCount)).toEqual([1, 1])
  expect(messages).toContainEqual(['collections-changed'])
  expect(messages).toContainEqual(['game-deleted', other])
  expect(messages).toContainEqual(['game-updated', id])
})

test('#487 failed delete preserves the file and a committed delete removes it', async () => {
  const file = path.join(root, 'data/images/banner')
  await run("CREATE TRIGGER deny BEFORE DELETE ON games BEGIN SELECT RAISE(ABORT, 'blocked'); END")
  expect((await games.deleteGameCompletely(4, root, false)).success).toBe(false)
  expect(fs.existsSync(file)).toBe(true)
  await run('DROP TRIGGER deny')
  expect((await games.deleteGameCompletely(4, root, false)).success).toBe(true)
  expect(fs.existsSync(file)).toBe(false)
})

test('#487 ordinary edits survive an unrelated rollback', async () => {
  const { updateGame, setGameFavorite } = require('../electron/db/games')
  await run("INSERT INTO games(record_id,title,creator,engine) VALUES (909,'Original','x','e')")
  let release
  const gate = new Promise(resolve => { release = resolve })
  let ready
  const started = new Promise(resolve => { ready = resolve })
  const holder = withWriteLock('test.rollback', async () => {
    await run('BEGIN')
    ready()
    await gate
    await run('ROLLBACK')
  })
  await started
  const edits = Promise.all([
    updateGame({ record_id: 909, title: 'Edited', engine: 'changed', creator: 'x' }),
    setGameFavorite(909, true),
  ])
  await run('SELECT 1')
  release()
  await Promise.all([holder, edits])
  const row = await new Promise((resolve, reject) => db.get('SELECT * FROM games WHERE record_id=909',
    (err, value) => err ? reject(err) : resolve(value)))
  expect(row).toMatchObject({ title: 'Edited', engine: 'changed', is_favorite: 1 })
})
