import { afterEach, expect, test } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
const require = createRequire(import.meta.url)
const homes = []
const home = async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-retention-default-'))
  homes.push(root)
  return root
}
afterEach(async () => { for (const root of homes.splice(0)) await fs.rm(root, { recursive: true, force: true }) })

test('new retention defaults to five and opening settings never removes archives; existing keep-all stays intact', async () => {
  const { readRetention, setRetention, recordVerifiedBackup } = require('../electron/backup/retention')
  const root = await home()
  const folder = path.join(root, 'backups')
  expect((await readRetention(folder)).keep).toBe(5)
  await expect(fs.stat(folder)).rejects.toThrow()
  await fs.mkdir(folder)
  const suffix = '12345678-1234-1234-1234-123456789012.7z'
  const make = async day => {
    const file = path.join(folder, 'Atlas-1.0-2026-12-' + day + 'T08-00-00-000Z-' + suffix)
    await fs.writeFile(file, 'archive bytes')
    return { file, createdAt: '2026-12-' + day + 'T08:00:00.000Z' }
  }
  const outside = await make('10')
  expect((await readRetention(folder)).keep).toBe(5)
  expect(await fs.readdir(folder)).toEqual([path.basename(outside.file)])
  const managed = []
  for (const day of ['11','12','13','14','15','16']) {
    const backup = await make(day)
    managed.push(backup)
    await recordVerifiedBackup(folder, backup.file, backup)
  }
  await expect(fs.stat(managed[0].file)).rejects.toThrow()
  expect((await readRetention(folder)).managed).toHaveLength(5)
  expect(await fs.readFile(outside.file, 'utf8')).toBe('archive bytes')
  await setRetention(folder, 0)
  const next = await make('17')
  await recordVerifiedBackup(folder, next.file, next)
  expect((await readRetention(folder)).keep).toBe(0)
  expect((await readRetention(folder)).managed).toHaveLength(6)
})
