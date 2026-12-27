import { afterEach, expect, test } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
const require = createRequire(import.meta.url)
const sqlite3 = require('sqlite3')
const { createLibraryBackup, prepareLibraryRestore, digestFile } = require('../electron/backup/libraryBackup')
const { getRequest, getJournal, stageLibraryRestore, scheduleLibraryRestore, activateLibraryRestore, recoverLibraryRestore, cancelLibraryRestore, discardStagedLibraryRestore } = require('../electron/backup/libraryRestore')
const { schedulePendingBackup, cancelPendingBackup } = require('../electron/backup/pendingBackup')
const dirs = []
const permit = () => true
const open = (file, flags = sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE) => new Promise((resolve, reject) => {
  const db = new sqlite3.Database(file, flags, err => err ? reject(err) : resolve(db))
})
const all = (db, sql, args = []) => new Promise((resolve, reject) => db.all(sql, args, (err, rows) => err ? reject(err) : resolve(rows)))
const close = db => new Promise((resolve, reject) => db.close(err => err ? reject(err) : resolve()))
async function fixture(title) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-library-restore-'))
  dirs.push(root)
  const db = await open(path.join(root, 'data.db'))
  try {
    await all(db, 'PRAGMA journal_mode=WAL')
    await all(db, 'CREATE TABLE games (record_id INTEGER PRIMARY KEY, title TEXT, creator TEXT)')
    await all(db, 'CREATE TABLE versions (record_id INTEGER, version TEXT, game_path TEXT, exec_path TEXT)')
    await all(db, 'INSERT INTO games VALUES (1, ?, ?)', [title, 'fixture'])
  } finally { await close(db) }
  await fs.writeFile(path.join(root, 'config.ini'), '[Install]\nname=' + title)
  return root
}
async function titleAt(root) {
  const db = await open(path.join(root, 'data.db'), sqlite3.OPEN_READWRITE)
  try { return (await all(db, 'SELECT title FROM games'))[0].title } finally { await close(db) }
}
const backup = root => createLibraryBackup({ dataDir: root, version: '0.9.18-nightly.580', assertExclusive: permit })
async function setup() {
  const source = await fixture('imported')
  const target = await fixture('original')
  const archive = await backup(source)
  const staged = await stageLibraryRestore({ dataDir: target, archivePath: archive.archivePath })
  return { source, target, archive, staged }
}
const activate = (target, extra = {}) => activateLibraryRestore({ dataDir: target, version: '0.9.18-nightly.580', assertExclusive: permit, ...extra })
afterEach(async () => { for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true }) })

test('external restore activates only DB after verified original backup, keeps original config and archive', async () => {
  const { source, target, archive, staged } = await setup()
  const originalConfig = await fs.readFile(path.join(target, 'config.ini'))
  await scheduleLibraryRestore(target, staged)
  const result = await activate(target)
  expect(getRequest(target)).toBeNull()
  expect(getJournal(target)).toBeNull()
  expect(await titleAt(target)).toBe('imported')
  expect(await titleAt(source)).toBe('imported')
  expect(await fs.readFile(path.join(target, 'config.ini'))).toEqual(originalConfig)
  expect(await fs.stat(archive.archivePath)).toBeTruthy()
  expect(await fs.stat(result.previousPath)).toBeTruthy()
  const recoveredDir = path.join(target, 'verify-original')
  await prepareLibraryRestore({ archivePath: result.backupPath, destinationDir: recoveredDir })
  expect(await titleAt(recoveredDir)).toBe('original')
  expect(await fs.readFile(path.join(recoveredDir, 'config.ini'))).toEqual(originalConfig)
})

test('exclusive marker, changed stage, cancel and missing stage cannot overwrite original', async () => {
  const { target, staged, archive } = await setup()
  schedulePendingBackup(target)
  await expect(scheduleLibraryRestore(target, staged)).rejects.toThrow(/maintenance/)
  cancelPendingBackup(target)
  await scheduleLibraryRestore(target, staged)
  await expect(scheduleLibraryRestore(target, staged)).rejects.toThrow(/maintenance/)
  expect(() => schedulePendingBackup(target)).toThrow(/restore/)
  await expect(activate(target, { assertExclusive: () => false })).rejects.toThrow(/exclusive/)
  expect(getRequest(target)).toBeTruthy()
  expect(await cancelLibraryRestore(target)).toEqual({ canceled: true, cleanupWarning: null })
  await expect(fs.stat(staged.stagingDir)).rejects.toThrow()
  const retry = await stageLibraryRestore({ dataDir: target, archivePath: archive.archivePath })
  await scheduleLibraryRestore(target, retry)
  await fs.appendFile(path.join(retry.stagingDir, 'data.db'), 'modified')
  await expect(activate(target)).rejects.toThrow(/changed|manifest/)
  expect(getRequest(target)).toBeNull()
  expect(await titleAt(target)).toBe('original')
})

test('failure after either rename rolls back original and retains verified safety backup', async () => {
  for (const phase of ['original-moved', 'new-moved']) {
    const { target, staged } = await setup()
    await scheduleLibraryRestore(target, staged)
    await expect(activate(target, { onStep: step => { if (step === phase) throw Error('simulated fault') } })).rejects.toThrow(/simulated fault/)
    expect(getRequest(target)).toBeNull()
    expect(getJournal(target)).toBeNull()
    expect(await titleAt(target)).toBe('original')
    expect(await fs.stat(path.join(staged.stagingDir, 'data.db'))).toBeTruthy()
    expect((await fs.readdir(path.join(target, 'backups'))).some(file => file.endsWith('.7z'))).toBe(true)
  }
})

test('interrupted activation journal recovers original before any normal DB open', async () => {
  const { target, staged } = await setup()
  const live = path.join(target, 'data.db')
  const incoming = path.join(staged.stagingDir, 'data.db')
  const previous = path.join(staged.stagingDir, 'previous.db')
  const oldHash = (await digestFile(live)).sha256
  const newHash = (await digestFile(incoming)).sha256
  await fs.writeFile(path.join(target, '.atlas-library-restore-journal'), JSON.stringify({ schema: 1, id: staged.id, oldHash, newHash }))
  await fs.rename(live, previous)
  await fs.rename(incoming, live)
  await expect(recoverLibraryRestore({ dataDir: target, assertExclusive: () => false })).rejects.toThrow(/exclusive/)
  expect(await recoverLibraryRestore({ dataDir: target, assertExclusive: permit })).toBe(true)
  expect(await titleAt(target)).toBe('original')
  expect(await recoverLibraryRestore({ dataDir: target, assertExclusive: permit })).toBe(false)
})

test('unexpected sidecars or modified interruption journal state fail closed without overwrite', async () => {
  const { target, staged } = await setup()
  const live = path.join(target, 'data.db')
  const incoming = path.join(staged.stagingDir, 'data.db')
  const oldHash = (await digestFile(live)).sha256
  const newHash = (await digestFile(incoming)).sha256
  await scheduleLibraryRestore(target, staged)
  await fs.writeFile(incoming + '-wal', 'unexpected')
  await expect(activate(target)).rejects.toThrow(/Unexpected staged|sidecar/)
  expect(await titleAt(target)).toBe('original')
  await fs.unlink(incoming + '-wal')
  await fs.writeFile(path.join(target, '.atlas-library-restore-journal'), JSON.stringify({ schema: 1, id: staged.id, oldHash, newHash }))
  await fs.appendFile(incoming, 'tampered')
  await expect(recoverLibraryRestore({ dataDir: target, assertExclusive: permit })).rejects.toThrow(/unexpected/)
  expect((await digestFile(live)).sha256).toBe(oldHash)
  expect(getJournal(target)).toBeTruthy()
})

test('imported downloads cannot auto-run, watch or delete foreign paths; terminal history remains', async () => {
  const source = await fixture('imported')
  const target = await fixture('original')
  const db = await open(path.join(source, 'data.db'))
  const states = ['queued', 'downloading', 'verifying', 'ready', 'awaiting_file', 'extracting', 'importing', 'failed', 'paused', 'done', 'canceled']
  try {
    await all(db, 'CREATE TABLE downloads (id INTEGER PRIMARY KEY, state TEXT, file_path TEXT, received_bytes INTEGER, error TEXT, url TEXT)')
    for (const [id, state] of states.entries()) await all(db, 'INSERT INTO downloads VALUES (?, ?, ?, ?, ?, ?)', [id, state, 'C:/foreign/download.zip', 25, 'original', 'https://example.invalid/file'])
  } finally { await close(db) }
  const archive = await backup(source)
  const staged = await stageLibraryRestore({ dataDir: target, archivePath: archive.archivePath })
  await scheduleLibraryRestore(target, staged)
  const result = await activate(target)
  expect(result.pausedDownloads).toBe(9)
  expect(result.clearedDownloadPaths).toBe(11)
  const read = async root => {
    const handle = await open(path.join(root, 'data.db'), sqlite3.OPEN_READWRITE)
    try { return await all(handle, 'SELECT * FROM downloads ORDER BY id') } finally { await close(handle) }
  }
  const rows = await read(target)
  expect(rows.map(row => row.state)).toEqual([...Array(9).fill('paused'), 'done', 'canceled'])
  expect(rows.every(row => row.file_path === '')).toBe(true)
  expect(rows.slice(0, 9).every(row => row.received_bytes === 0 && row.url === 'https://example.invalid/file')).toBe(true)
  expect(rows.slice(9).every(row => row.received_bytes === 25)).toBe(true)
  expect((await read(source)).map(row => row.state)).toEqual(states)
  expect(getJournal(target)).toBeNull()
})

test('discard only verified generated stage; foreign archive and unrelated stage remain untouched', async () => {
  const { target, staged, archive } = await setup()
  const other = await stageLibraryRestore({ dataDir: target, archivePath: archive.archivePath })
  expect(await discardStagedLibraryRestore(target, staged)).toEqual({ cleanupWarning: null })
  await expect(fs.stat(staged.stagingDir)).rejects.toThrow()
  expect(await fs.stat(other.stagingDir)).toBeTruthy()
  expect(await fs.stat(archive.archivePath)).toBeTruthy()
  await fs.writeFile(path.join(other.stagingDir, 'unexpected.txt'), 'must keep')
  const warning = await discardStagedLibraryRestore(target, other)
  expect(warning.cleanupWarning).toContain(other.stagingDir)
  expect(await fs.readFile(path.join(other.stagingDir, 'unexpected.txt'), 'utf8')).toBe('must keep')
})
