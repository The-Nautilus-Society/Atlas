import { expect, test, vi } from 'vitest'
import sqlite3 from 'sqlite3'
import detector from '../electron/db/f95ChangelogUpdates.js'

const { newlyAvailableF95Changelogs, readLocalF95Versions } = detector
const makeRow = (recordId, overrides = {}) => ({
  recordId, threadId: recordId, title: 'Title ' + recordId, latestVersion: 'v1.2',
  cachedVersion: null, version: 'v1.0', gamePath: '/installed', execPath: '', ...overrides,
})

test('only genuine advances with an applicable local install and stale cache qualify', () => {
  const before = Array.from({ length: 8 }, (_, i) => makeRow(i + 1, { latestVersion: 'v1.1' }))
  const after = [
    makeRow(1), // update
    makeRow(2, { latestVersion: 'v1.1' }), // old pending update
    makeRow(3, { cachedVersion: '1.2' }), // cache current
    makeRow(4, { cachedVersion: 'v1.3' }), // cache ahead
    makeRow(5, { version: 'v1.2' }), // already installed
    makeRow(6, { gamePath: '/missing' }), // offline folder
    makeRow(7, { latestVersion: 'v1.0' }), // catalog rollback
    makeRow(8, { version: 'v1.3' }), // installed newer
    makeRow(9), // not present before sync
  ]
  const exists = vi.fn(path => path === '/installed')
  expect(newlyAvailableF95Changelogs(before, after, exists)).toEqual([
    { threadId: '1', title: 'Title 1', version: 'v1.2' },
  ])
  expect(exists).toHaveBeenCalledTimes(4)
  expect(newlyAvailableF95Changelogs(after, after, exists)).toEqual([])
  expect(exists).toHaveBeenCalledTimes(4)
})

test('duplicate records share one thread, and a newer installed version suppresses older ones', () => {
  const before = [makeRow(1, { threadId: 22, latestVersion: 'v1.1' }), makeRow(2, { threadId: 22, latestVersion: 'v1.1' }),
    makeRow(3, { latestVersion: 'v1.1' })]
  const after = [makeRow(1, { threadId: 22 }), makeRow(2, { threadId: 22 }),
    makeRow(3), makeRow(3, { version: 'v1.2' })]
  expect(newlyAvailableF95Changelogs(before, after, () => true).map(row => row.threadId)).toEqual(['22'])
})

test('database snapshot reads tiny rows and omits changelog body; failures reject for safe optional detection', async () => {
  const rows = [makeRow(1)]
  const db = { all: vi.fn((_sql, _params, callback) => callback(null, rows)) }
  await expect(readLocalF95Versions(db)).resolves.toEqual(rows)
  const sql = db.all.mock.calls[0][0]
  expect(sql).toContain('JOIN versions')
  expect(sql).toContain('c.version AS cachedVersion')
  expect(sql).not.toContain('c.changelog')
  db.all.mockImplementation((_sql, _params, callback) => callback(new Error('offline')))
  await expect(readLocalF95Versions(db)).rejects.toThrow('offline')
})

test('real in-memory SQLite snapshot finds only local F95 version rows, honors cache and overrides', async () => {
  const db = new sqlite3.Database(':memory:')
  const exec = sql => new Promise((resolve, reject) => db.exec(sql, error => error ? reject(error) : resolve()))
  try {
    await exec(`
      CREATE TABLE games(record_id INTEGER PRIMARY KEY, title TEXT);
      CREATE TABLE atlas_mappings(record_id INTEGER PRIMARY KEY, atlas_id INTEGER);
      CREATE TABLE atlas_data(atlas_id INTEGER PRIMARY KEY, version TEXT, removed_from_server INTEGER);
      CREATE TABLE f95_zone_data(f95_id INTEGER PRIMARY KEY, atlas_id INTEGER);
      CREATE TABLE versions(record_id INTEGER, version TEXT, game_path TEXT, exec_path TEXT);
      CREATE TABLE game_metadata_overrides(record_id INTEGER PRIMARY KEY, latest_version TEXT);
      CREATE TABLE f95_changelog_cache(f95_id TEXT PRIMARY KEY, version TEXT, changelog TEXT);
      INSERT INTO games VALUES (1,'Local'), (2,'Override'), (3,'No files');
      INSERT INTO atlas_mappings VALUES (1,101), (2,102), (3,103);
      INSERT INTO atlas_data VALUES (101,'v1.1',0), (102,'v1.1',0), (103,'v1.1',0), (104,'v1.1',0);
      INSERT INTO f95_zone_data VALUES (10,101), (20,102), (30,103), (40,104);
      INSERT INTO versions VALUES (1,'v1.0','/installed',''), (2,'v1.0','/installed',''), (3,'v1.0','','');
      INSERT INTO game_metadata_overrides VALUES (2,'v1.1');
      INSERT INTO f95_changelog_cache VALUES ('10','v1.1','old');
    `)
    const before = await readLocalF95Versions(db)
    expect(before.map(row => row.threadId).sort()).toEqual([10, 20])
    await exec("UPDATE atlas_data SET version='v1.2'")
    expect(newlyAvailableF95Changelogs(before, await readLocalF95Versions(db), () => true)).toEqual([
      { threadId: '10', title: 'Local', version: 'v1.2' },
    ])
    await exec("UPDATE f95_changelog_cache SET version='v1.2'")
    expect(newlyAvailableF95Changelogs(before, await readLocalF95Versions(db), () => true)).toEqual([])
  } finally {
    await new Promise(resolve => db.close(resolve))
  }
})
