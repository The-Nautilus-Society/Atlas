import { afterEach, describe, expect, test } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const require = createRequire(import.meta.url)
const sqlite3 = require('sqlite3')
const { createLibraryBackup, prepareLibraryRestore } = require('../electron/backup/libraryBackup')
const exec = promisify(execFile)
const homes = []
const open = (file, flags = sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE) => new Promise((resolve, reject) => {
  const db = new sqlite3.Database(file, flags, err => err ? reject(err) : resolve(db))
})
const all = (db, sql) => new Promise((resolve, reject) => db.all(sql, (err, rows) => err ? reject(err) : resolve(rows)))
const close = db => new Promise((resolve, reject) => db.close(err => err ? reject(err) : resolve()))
const fixture = async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-library-backup-test-'))
  homes.push(root)
  const db = await open(path.join(root, 'data.db'))
  await all(db, 'PRAGMA journal_mode=WAL')
  await all(db, 'CREATE TABLE fixture (title TEXT)')
  await all(db, "INSERT INTO fixture VALUES ('original')")
  await close(db)
  await fs.writeFile(path.join(root, 'config.ini'), '[Library]\nlocation=test\n')
  await fs.mkdir(path.join(root, 'games'))
  await fs.writeFile(path.join(root, 'games', 'sentinel'), 'do not archive')
  return root
}
const create = (root, extra = {}) => createLibraryBackup({ dataDir: root, version: '0.9.18-nightly.580', assertExclusive: () => true, ...extra })
const get7za = async root => {
  const target = path.join(root, process.platform === 'win32' ? 'fixture-7za.exe' : 'fixture-7za')
  await fs.copyFile(require('7zip-bin').path7za, target)
  if (process.platform !== 'win32') await fs.chmod(target, 0o700)
  return target
}
afterEach(async () => { for (const root of homes.splice(0)) await fs.rm(root, { recursive: true, force: true }) })

describe('offline Atlas rollback backup', () => {
  test('committed WAL after abrupt close is checkpointed; restore matches bytes, old backup remains', async () => {
    const root = await fixture()
    // A process exit without db.close deliberately leaves SQLite recovery files.
    const child = `const s=require(${JSON.stringify(require.resolve('sqlite3'))});const d=new s.Database(process.argv[1]);d.serialize(()=>{d.run('PRAGMA journal_mode=WAL');d.run('PRAGMA wal_autocheckpoint=0');d.run("INSERT INTO fixture VALUES ('from WAL')",e=>process.exit(e?1:0))})`
    await exec(process.execPath, ['-e', child, path.join(root, 'data.db')])
    expect((await fs.stat(path.join(root, 'data.db-wal'))).size).toBeGreaterThan(0)
    const progress = []
    const backup = await create(root, { onProgress: item => progress.push(item.phase) })
    expect(backup.manifest.files.map(file => file.name)).toEqual(['data.db', 'config.ini'])
    expect(progress).toContain('checkpointing')
    expect(progress.at(-1)).toBe('complete')
    expect((await fs.readdir(root)).filter(name => /-(wal|shm|journal)$/.test(name))).toEqual([])
    const stage = path.join(root, 'restore-stage')
    const restored = await prepareLibraryRestore({ archivePath: backup.archivePath, destinationDir: stage })
    expect(restored.manifest).toEqual(backup.manifest)
    expect(await fs.readFile(path.join(stage, 'data.db'))).toEqual(await fs.readFile(path.join(root, 'data.db')))
    expect(await fs.readFile(path.join(stage, 'config.ini'))).toEqual(await fs.readFile(path.join(root, 'config.ini')))
    expect((await fs.readdir(stage)).sort()).toEqual(['atlas-backup.json', 'config.ini', 'data.db'])
    const db = await open(path.join(stage, 'data.db'), sqlite3.OPEN_READONLY)
    try { expect(await all(db, 'SELECT title FROM fixture ORDER BY rowid')).toEqual([{ title: 'original' }, { title: 'from WAL' }]) } finally { await close(db) }
    const second = await create(root)
    expect(second.archivePath).not.toBe(backup.archivePath)
    expect(await fs.stat(backup.archivePath)).toBeTruthy()
  }, 15000)

  test('rejects active writer and an absent exclusive permit before promoting any archive', async () => {
    const root = await fixture()
    await expect(create(root, { assertExclusive: () => false })).rejects.toThrow(/exclusive/)
    const db = await open(path.join(root, 'data.db'))
    try {
      await all(db, 'BEGIN IMMEDIATE')
      await all(db, "INSERT INTO fixture VALUES ('uncommitted')")
      await expect(create(root)).rejects.toThrow(/checkpoint|SQLITE_BUSY|sidecar/)
      await all(db, 'ROLLBACK')
    } finally { await close(db) }
    await expect(fs.stat(path.join(root, 'backups'))).rejects.toThrow()
  })

  test('refuses symlink database and an existing restore destination; leaves source unchanged', async () => {
    const root = await fixture()
    const backup = await create(root)
    await expect(prepareLibraryRestore({ archivePath: backup.archivePath, destinationDir: root })).rejects.toThrow()
    if (process.platform !== 'win32') {
      await fs.rename(path.join(root, 'data.db'), path.join(root, 'other.db'))
      await fs.symlink('other.db', path.join(root, 'data.db'))
      await expect(create(root)).rejects.toThrow(/regular file/)
    }
    expect(await fs.stat(backup.archivePath)).toBeTruthy()
  })

  test('failed compression and cancellation retain prior backup; do not publish partial archive', async () => {
    const root = await fixture()
    const previous = await create(root)
    await expect(create(root, { executable: path.join(root, 'missing-7za') })).rejects.toThrow()
    const controller = new AbortController()
    await expect(create(root, { signal: controller.signal, onProgress: item => {
      if (item.phase === 'compressing') controller.abort()
    } })).rejects.toThrow()
    expect(await fs.readdir(path.join(root, 'backups'))).toEqual(['.atlas-backups.json', path.basename(previous.archivePath)])
  })

  test('rejects extra members and changed member contents; does not extract to live paths', async () => {
    const root = await fixture()
    const backup = await create(root)
    const exe = await get7za(root)
    const tampered = path.join(root, 'tampered.7z')
    await fs.copyFile(backup.archivePath, tampered)
    const stage = path.join(root, 'failed-restore')
    await fs.writeFile(path.join(root, 'extra.txt'), 'not allowed')
    await exec(exe, ['a', tampered, 'extra.txt'], { cwd: root })
    await expect(prepareLibraryRestore({ archivePath: tampered, destinationDir: stage })).rejects.toThrow(/entry/)
    await expect(fs.stat(stage)).rejects.toThrow()
    await fs.copyFile(backup.archivePath, tampered)
    const config = path.join(root, 'config.ini')
    await fs.writeFile(config, '[Library]\nlocation=bad!\n')
    const future = new Date(Date.now() + 60_000)
    await fs.utimes(config, future, future)
    await exec(exe, ['a', tampered, 'config.ini'], { cwd: root })
    await expect(prepareLibraryRestore({ archivePath: tampered, destinationDir: stage })).rejects.toThrow(/checksum|manifest/)
    await expect(fs.stat(stage)).rejects.toThrow()
    expect(await fs.readFile(path.join(root, 'games', 'sentinel'), 'utf8')).toBe('do not archive')
  })
})

test('source mutation during compression prevents publishing a backup; config is optional', async () => {
  const root = await fixture()
  const previous = await create(root)
  const { writeFileSync } = require('node:fs')
  await expect(create(root, { onProgress: item => {
    if (item.phase === 'compressing') writeFileSync(path.join(root, 'config.ini'), 'changed during backup')
  } })).rejects.toThrow(/changed|checksum|manifest/)
  expect(await fs.readdir(path.join(root, 'backups'))).toEqual(['.atlas-backups.json', path.basename(previous.archivePath)])
  await fs.unlink(path.join(root, 'config.ini'))
  const second = await create(root)
  expect(second.manifest.files.map(item => item.name)).toEqual(['data.db'])
})

test('fixed-flag cold backup entry point reports result before explicitly relaunching', async () => {
  const { BACKUP_FLAG, isLibraryBackupBoot, normalLaunchArgs, runColdLibraryBackup } = require('../electron/backup/coldBackup')
  const root = await fixture()
  const calls = []
  const argv = ['Atlas.exe', BACKUP_FLAG, '--other-flag']
  const app = { isPackaged: true, hasSingleInstanceLock: () => true, getVersion: () => 'test',
    relaunch: opts => calls.push(['relaunch', opts]), exit: code => calls.push(['exit', code]) }
  const dialog = { showMessageBox: async opts => { calls.push(['verified', opts.message]); return { response: 0 } },
    showErrorBox: (...args) => calls.push(['failed', ...args]) }
  expect(isLibraryBackupBoot(argv)).toBe(true)
  expect(normalLaunchArgs(argv)).toEqual(['--other-flag'])
  const result = await runColdLibraryBackup({ app, dialog, dataDir: root, hasSingleInstanceLock: true, argv,
    withBootProgress: async (heading, task) => task(() => {}) })
  expect(result.success).toBe(true)
  expect(await fs.stat(result.archivePath)).toBeTruthy()
  expect(calls).toEqual([['verified', 'Verified private rollback backup saved.'], ['relaunch', { args: ['--other-flag'] }], ['exit', 0]])
  calls.length = 0
  app.hasSingleInstanceLock = () => false
  const denied = await runColdLibraryBackup({ app, dialog, dataDir: root, hasSingleInstanceLock: true, argv,
    withBootProgress: async () => { throw Error('should not begin') } })
  expect(denied.success).toBe(false)
  expect(calls.map(item => item[0])).toEqual(['failed', 'exit'])
  expect(calls.at(-1)).toEqual(['exit', 1])
  expect(await fs.readdir(path.join(root, 'backups'))).toEqual(['.atlas-backups.json', path.basename(result.archivePath)])
})

test('configured retention is applied only after successful offline archive verification', async () => {
  const { setRetention } = require('../electron/backup/retention')
  const root = await fixture()
  const first = await create(root)
  await setRetention(path.join(root, 'backups'), 1)
  await expect(create(root, { executable: path.join(root, 'nonexistent-7za') })).rejects.toThrow()
  expect(await fs.stat(first.archivePath)).toBeTruthy()
  const next = await create(root)
  expect(next.retentionWarning).toBeNull()
  expect(await fs.stat(next.archivePath)).toBeTruthy()
  await expect(fs.stat(first.archivePath)).rejects.toThrow()
})

test('pending cold startup consumes marker before work; no retry after failed attempt', async () => {
  const { runColdLibraryBackup } = require('../electron/backup/coldBackup')
  const { hasPendingBackup, schedulePendingBackup } = require('../electron/backup/pendingBackup')
  const root = await fixture()
  const app = { isPackaged: true, hasSingleInstanceLock: () => true, getVersion: () => 'test', exit: () => {} }
  const dialog = { showMessageBox: async () => ({ response: 1 }), showErrorBox: () => {} }
  schedulePendingBackup(root)
  const args = { app, dialog, dataDir: root, hasSingleInstanceLock: true, consumePending: true }
  const result = await runColdLibraryBackup({ ...args, withBootProgress: async (_heading, task) => {
    expect(hasPendingBackup(root)).toBe(false)
    return task(() => {})
  } })
  expect(result.success).toBe(true)
  expect(hasPendingBackup(root)).toBe(false)
  schedulePendingBackup(root)
  const failed = await runColdLibraryBackup({ ...args, withBootProgress: async () => {
    expect(hasPendingBackup(root)).toBe(false)
    throw Error('simulated interruption')
  } })
  expect(failed.success).toBe(false)
  expect(hasPendingBackup(root)).toBe(false)
})
