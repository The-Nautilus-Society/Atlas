import { expect, test, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { Readable } from 'node:stream'
import sharp from 'sharp'

const dirs = []
// Temporary roots keep the real SQLite and media files out of failure tests.
function temp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-audit-'))
  dirs.push(root)
  return root
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

test('#494 files are revealed, never launched, and shell errors reach the caller', async () => {
  const { openDirectory } = require('../electron/utils/localMedia')
  const shell = { openPath: vi.fn(async () => 'Unavailable'), showItemInFolder: vi.fn() }
  const dir = temp()
  const file = path.join(dir, 'example.exe')
  fs.writeFileSync(file, '')
  for (const input of [null, './relative', path.join(dir, 'missing')]) {
    expect((await openDirectory(shell, input)).success).toBe(false)
  }
  await openDirectory(shell, file)
  expect(shell.openPath).not.toHaveBeenCalled()
  expect(shell.showItemInFolder).toHaveBeenCalledWith(file)
  expect(await openDirectory(shell, dir)).toEqual({ success: false, error: 'Unavailable' })
})

test('#495 only regular images under the active data directory are served', async () => {
  const { localImage } = require('../electron/utils/localMedia')
  const root = temp()
  const images = path.join(root, 'images')
  fs.mkdirSync(images)
  const photo = path.join(images, 'photo.png')
  fs.writeFileSync(photo, 'test')
  expect(await localImage(root, photo)).toBe(fs.realpathSync(photo))
  for (const name of ['config.ini', 'images/db.sqlite', 'images/a.mp4', 'images/a.svg', 'images2/a.jpg', 'images/../outside.jpg']) {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '')
    expect(await localImage(root, file)).toBeNull()
  }
  fs.mkdirSync(path.join(images, 'restricted'))
  fs.writeFileSync(path.join(images, 'restricted', 'asset.jpg'), '')
  fs.symlinkSync(path.join(images, 'restricted'), path.join(images, 'alias'), 'junction')
  expect(await localImage(root, path.join(images, 'alias/asset.jpg'))).toBeNull()
  const outside = temp()
  fs.writeFileSync(path.join(outside, 'other.jpg'), '')
  fs.symlinkSync(outside, path.join(images, 'link'), 'junction')
  expect(await localImage(root, path.join(images, 'link/other.jpg'))).toBeNull()
})

test('#504 URL imports reject invalid ids, protocols, oversized responses and fake images', async () => {
  const { fetchImageBytes, validRecordId } = require('../electron/utils/imageDownload')
  for (const bad of ['../2', '1/2', {}, [1], -2, null]) expect(validRecordId(bad)).toBe(false)
  for (const good of [1, '23']) expect(validRecordId(good)).toBe(true)
  const request = vi.fn()
  const fetch = url => fetchImageBytes(url, request)
  await expect(fetch('file:///image.png')).rejects.toThrow(/http/i)
  expect(request).not.toHaveBeenCalled()
  const url = 'https://example.org/photo.png'
  request.mockResolvedValueOnce({ headers: { 'content-length': '70000000' }, data: Readable.from([]) })
  await expect(fetch(url)).rejects.toThrow(/large/)
  request.mockResolvedValueOnce({ data: Readable.from([Buffer.from('<html>')]) })
  await expect(fetch(url)).rejects.toThrow(/image/i)
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } }).png().toBuffer()
  request.mockResolvedValueOnce({ data: Readable.from([bytes]) })
  expect((await fetch(url)).bytes).toEqual(bytes)
})

test('#493 a failed replacement keeps the original config and leaves no temporary file', () => {
  const { writeConfigAtomic } = require('../electron/config/writeConfigAtomic')
  const dir = temp()
  const file = path.join(dir, 'config.ini')
  fs.writeFileSync(file, 'old')
  vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('disk full') })
  expect(() => writeConfigAtomic(file, { name: 'new' })).toThrow(/disk full/)
  expect(fs.readFileSync(file, 'utf8')).toBe('old')
  expect(fs.readdirSync(dir)).toEqual(['config.ini'])
  writeConfigAtomic(file, { name: 'new' })
  expect(fs.readFileSync(file, 'utf8')).toContain('name=new')
})
