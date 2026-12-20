import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import Module from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'

// #244: F95zone serves AVIF bytes even behind .png/.jpg URLs. AVIF is meant to
// be on the "already compressed, store verbatim" path, but sharp reports AVIF
// as format 'heif' (compression 'av1'), never 'avif', so the check never
// matched and every F95 image was decoded and re-encoded to webp.

const electronStub = {
  ipcMain: { handle: () => {} },
  app: { getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [] },
  safeStorage: { isEncryptionAvailable: () => false },
}
const originalLoad = Module._load
Module._load = function (request, ...rest) {
  if (request === 'electron') return electronStub
  return originalLoad.call(this, request, ...rest)
}
const { __testables } = require('../electron/imageUtils.js')
Module._load = originalLoad

let dir
beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-avif-')) })
afterAll(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })

const image = (format, width = 400) =>
  sharp({ create: { width, height: 200, channels: 3, background: { r: 200, g: 40, b: 90 } } })[format]().toBuffer()

describe('AVIF sources are stored verbatim (#244)', () => {
  it('writes an AVIF within the target width byte-for-byte', async () => {
    const bytes = await image('avif')
    const dest = path.join(dir, 'banner_sc.webp')
    const result = await __testables.encodeToWebp(bytes, dest, 600)
    expect(result.reencoded).toBe(false)
    expect(fs.readFileSync(dest).equals(bytes)).toBe(true)
  })

  it('keeps AVIF verbatim per size when encoding several sizes', async () => {
    const bytes = await image('avif')
    const small = path.join(dir, 'b_sc.webp')
    const large = path.join(dir, 'b_mc.webp')
    await __testables.encodeToWebpSizes(bytes, [
      { destPath: small, targetWidth: 600 },
      { destPath: large, targetWidth: 1260 },
    ])
    expect(fs.readFileSync(small).equals(bytes)).toBe(true)
    expect(fs.readFileSync(large).equals(bytes)).toBe(true)
  })

  it('still resizes an AVIF wider than the target', async () => {
    const bytes = await image('avif', 900)
    const dest = path.join(dir, 'wide_sc.webp')
    const result = await __testables.encodeToWebp(bytes, dest, 600)
    expect(result.reencoded).toBe(true)
    expect((await sharp(dest).metadata()).width).toBe(600)
  })

  it('still re-encodes PNG', async () => {
    const dest = path.join(dir, 'png_sc.webp')
    const result = await __testables.encodeToWebp(await image('png'), dest, 600)
    expect(result.reencoded).toBe(true)
    expect((await sharp(dest).metadata()).format).toBe('webp')
  })
})
