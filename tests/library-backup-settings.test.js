import { afterEach, expect, test } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
const require = createRequire(import.meta.url)
const { listLibraryBackups, coldBackupCommand, restoreIntoNewFolder } = require('../electron/backup/backupSettings')
const homes = []
const home = async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-backup-settings-test-'))
  homes.push(root)
  return root
}
afterEach(async () => { for (const root of homes.splice(0)) await fs.rm(root, { recursive: true, force: true }) })
test('only lists regular completed backup files newest first, without trusting a manifest', async () => {
  const root = await home()
  const { folder } = await listLibraryBackups(root)
  await fs.mkdir(folder)
  const suffix = '12345678-1234-1234-1234-123456789012.7z'
  const oldest = 'Atlas-1.0-2026-12-26T08-00-00-000Z-' + suffix
  const newest = 'Atlas-2.0-2026-12-27T08-00-00-000Z-' + suffix
  await fs.writeFile(path.join(folder, oldest), '123')
  await fs.writeFile(path.join(folder, newest), '1234')
  await fs.writeFile(path.join(folder, 'partial.7z'), 'x')
  await fs.mkdir(path.join(folder, 'Atlas-3.0-2026-12-28T08-00-00-000Z-' + suffix))
  expect((await listLibraryBackups(root)).archives).toEqual([
    { name: newest, version: '2.0', createdAt: '2026-12-27T08:00:00.000Z', bytes: 4 },
    { name: oldest, version: '1.0', createdAt: '2026-12-26T08:00:00.000Z', bytes: 3 },
  ])
})
test('cold command is quoted for the relevant terminal and never made for development', () => {
  expect(coldBackupCommand({ isPackaged: false })).toBeNull()
  expect(coldBackupCommand({ isPackaged: true, platform: 'win32', execPath: 'C:\\My App\\Atlas.exe', env: {} })).toBe("& 'C:\\My App\\Atlas.exe' --atlas-library-backup")
  expect(coldBackupCommand({ isPackaged: true, platform: 'linux', execPath: '/tmp/mounted/atlas', env: { APPIMAGE: "/home/user's/Atlas.AppImage" } })).toBe("'/home/user'\\''s/Atlas.AppImage' --atlas-library-backup")
})
test('restore never targets the live data directory or descendants; generates a fresh child outside it', async () => {
  const root = await home()
  const dataDir = path.join(root, 'data')
  const child = path.join(dataDir, 'child')
  await fs.mkdir(child, { recursive: true })
  let calls = 0
  const prepare = input => { calls++; return input }
  const args = { dataDir, archivePath: 'picked.7z', prepare }
  await expect(restoreIntoNewFolder({ ...args, parentDir: dataDir })).rejects.toThrow(/outside/)
  await expect(restoreIntoNewFolder({ ...args, parentDir: child })).rejects.toThrow(/outside/)
  const result = await restoreIntoNewFolder({ ...args, parentDir: root })
  expect(path.dirname(result.destinationDir)).toBe(await fs.realpath(root))
  expect(path.basename(result.destinationDir)).toMatch(/^Atlas-restore-/)
  expect(result.archivePath).toBe('picked.7z')
  expect(calls).toBe(1)
})

test('retention only prunes unmodified registered archives after a new successful record', async () => {
  const { setRetention, recordVerifiedBackup } = require('../electron/backup/retention')
  const root = await home()
  const folder = path.join(root, 'backups')
  await setRetention(folder, 1)
  const suffix = '12345678-1234-1234-1234-123456789012.7z'
  const make = async day => {
    const file = path.join(folder, 'Atlas-1.0-2026-12-' + day + 'T08-00-00-000Z-' + suffix)
    await fs.writeFile(file, 'archive bytes')
    return { file, createdAt: '2026-12-' + day + 'T08:00:00.000Z' }
  }
  const external = await make('20')
  const replaced = await make('21')
  await recordVerifiedBackup(folder, replaced.file, replaced)
  await fs.writeFile(replaced.file, 'externally replaced')
  const first = await make('22')
  await recordVerifiedBackup(folder, first.file, first)
  const second = await make('23')
  await recordVerifiedBackup(folder, second.file, second)
  await expect(fs.stat(first.file)).rejects.toThrow()
  expect(await fs.readFile(external.file, 'utf8')).toBe('archive bytes')
  expect(await fs.readFile(replaced.file, 'utf8')).toBe('externally replaced')
  expect(await fs.readFile(second.file, 'utf8')).toBe('archive bytes')
  await setRetention(folder, 0)
  const third = await make('24')
  await recordVerifiedBackup(folder, third.file, third)
  expect(await fs.stat(second.file)).toBeTruthy()
  await setRetention(folder, 1)
  expect(await fs.stat(second.file)).toBeTruthy() // a setting change alone never deletes
  await fs.writeFile(path.join(folder, '.atlas-backups.json'), '{invalid')
  const fourth = await make('25')
  await expect(recordVerifiedBackup(folder, fourth.file, fourth)).rejects.toThrow()
  expect(await fs.stat(third.file)).toBeTruthy()
  expect(await fs.stat(fourth.file)).toBeTruthy()
})

test('pending backup marker is fixed, cancellable and consumed once only with exclusive lock', async () => {
  const { hasPendingBackup, schedulePendingBackup, cancelPendingBackup, consumePendingBackup } = require('../electron/backup/pendingBackup')
  const root = await home()
  expect(hasPendingBackup(root)).toBe(false)
  expect(schedulePendingBackup(root)).toBe(true)
  expect(schedulePendingBackup(root)).toBe(true)
  expect(hasPendingBackup(root)).toBe(true)
  expect(() => consumePendingBackup(root, () => false)).toThrow(/exclusive/)
  expect(hasPendingBackup(root)).toBe(true)
  expect(consumePendingBackup(root, () => true)).toBe(true)
  expect(consumePendingBackup(root, () => true)).toBe(false)
  schedulePendingBackup(root)
  expect(cancelPendingBackup(root)).toBe(true)
  expect(hasPendingBackup(root)).toBe(false)
  const marker = path.join(root, '.atlas-library-backup-request')
  await fs.writeFile(marker, '/arbitrary/command')
  expect(() => hasPendingBackup(root)).toThrow(/Invalid/)
  expect(() => schedulePendingBackup(root)).toThrow(/Invalid/)
  expect(await fs.readFile(marker, 'utf8')).toBe('/arbitrary/command')
})
