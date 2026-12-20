import { test, expect } from 'vitest'
const sqlite3 = require('sqlite3').verbose()
const { withWriteLock } = require('../electron/db/writeLock.js')

const open = () => new sqlite3.Database(':memory:')
const runner = (db) => (sql) =>
  new Promise((resolve, reject) => db.run(sql, (e) => (e ? reject(e) : resolve())))

// A writer that holds an open transaction for a beat, the way the catalog index
// build and the normalized-title recompute do at startup.
const holdTransaction = (run, label) =>
  withWriteLock(label, async () => {
    await run('BEGIN TRANSACTION')
    await new Promise((r) => setTimeout(r, 80))
    await run('INSERT INTO t VALUES (1)')
    await run('COMMIT')
  })

test('an unlocked BEGIN collides with a lock-holder (the original bug)', async () => {
  const db = open()
  const run = runner(db)
  await run('CREATE TABLE t (x)')

  const holder = holdTransaction(run, 'holder')
  await new Promise((r) => setTimeout(r, 20))

  let error = null
  try {
    await run('BEGIN TRANSACTION')
    await run('COMMIT')
  } catch (err) {
    error = err
  }
  await holder

  // This is what the startup migrations in db/index.js used to do: issue BEGIN
  // on the shared connection without taking the write lock.
  expect(error).not.toBeNull()
  expect(error.message).toMatch(/cannot start a transaction within a transaction/i)
})

test('taking the write lock serialises the transaction instead', async () => {
  const db = open()
  const run = runner(db)
  await run('CREATE TABLE t (x)')

  const holder = holdTransaction(run, 'holder')
  await new Promise((r) => setTimeout(r, 20))

  let error = null
  try {
    await withWriteLock('migration', async () => {
      await run('BEGIN TRANSACTION')
      await run('INSERT INTO t VALUES (2)')
      await run('COMMIT')
    })
  } catch (err) {
    error = err
  }
  await holder
  expect(error).toBeNull()
})

test('startup rebuilds all use the locked transaction helper', () => {
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'electron', 'db', 'index.js'),
    'utf8',
  )
  expect(source).not.toMatch(/BEGIN TRANSACTION/)
  expect(source.match(/rebuildTable\(db, 'migrate\./g)).toHaveLength(3)
})

test('#492 a failed migration copy preserves the original rows', async () => {
  const db = open()
  const run = runner(db)
  const { rebuildTable } = require('../electron/db/writeLock')
  await run('CREATE TABLE original (n INTEGER)')
  await run('INSERT INTO original VALUES (NULL)')
  await expect(rebuildTable(db, 'test.rebuild', [
    'CREATE TABLE staging (n INTEGER NOT NULL)',
    'INSERT INTO staging SELECT * FROM original',
    'DROP TABLE original',
    'ALTER TABLE staging RENAME TO original',
  ])).rejects.toThrow(/NOT NULL/)
  await run('CREATE TABLE staging (n INTEGER)')
  await run('INSERT INTO staging SELECT * FROM original')
  expect(await new Promise((resolve, reject) => db.get('SELECT * FROM staging', (err, row) =>
    err ? reject(err) : resolve(row)))).toEqual({ n: null })
})
