import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import Module from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import {gifFixture} from './fixtures/animated-artwork.js'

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
const { __testables, downloadImages } = require('../electron/imageUtils.js')
const axios = require('axios')
Module._load = originalLoad

let dir
beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-avif-')) })
afterAll(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })

const image = (format, width = 400) =>
  sharp({ create: { width, height: 200, channels: 3, background: { r: 200, g: 40, b: 90 } } })[format]().toBuffer()

describe('AVIF sources are stored verbatim with a matching suffix (#244)', () => {
  it('saves the large AVIF derivative unchanged and the resized small one as WebP', async () => {
    const bytes = await image('avif', 900)
    const [small, large] = await __testables.writeStillImages(bytes, [
      { basePath: path.join(dir, 'b_sc'), targetWidth: 600 },
      { basePath: path.join(dir, 'b_mc'), targetWidth: 1260 },
    ])
    expect(path.basename(small)).toBe('b_sc.webp')
    expect(path.basename(large)).toBe('b_mc.avif')
    expect(fs.readFileSync(large).equals(bytes)).toBe(true)
    expect(await sharp(small).metadata()).toMatchObject({ width: 600, format: 'webp' })
  })

  it('still re-encodes PNG', async () => {
    const [dest] = await __testables.writeStillImages(await image('png'), [
      { basePath: path.join(dir, 'png_sc'), targetWidth: 600 },
    ])
    expect(path.extname(dest)).toBe('.webp')
    expect((await sharp(dest).metadata()).format).toBe('webp')
  })

  it('records the actual paths of downloaded banners, previews and additional assets', async () => {
    const bytes = await image('avif', 1800)
    const jpeg = await image('jpeg', 1800)
    const webp = await image('webp', 1800)
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => ({
      status: 200,
      data: url.endsWith('/preview.png') ? jpeg : url.endsWith('/asset.jpeg') ? webp : bytes,
      headers: {},
    }))
    const banner = vi.fn()
    const preview = vi.fn()
    const asset = vi.fn()
    const download = () => downloadImages(
      1, 1, () => {}, true, true, 'Unlimited', false, dir,
      async () => 'https://attachments.f95zone.to/banner.jpg',
      async () => ['https://attachments.f95zone.to/preview.png'],
      banner, preview, {
        source: 'f95',
        additionalAssets: [{ source: 'f95', assetType: 'media_asset', url: 'https://attachments.f95zone.to/asset.jpeg' }],
        upsertMediaAsset: asset,
      },
    )
    try {
      const result = await download()
      expect(result.success).toBe(true)
      expect(banner.mock.calls.map(([, relative]) => path.extname(relative))).toEqual(['.avif', '.avif'])
      expect(path.extname(preview.mock.calls[0][1])).toBe('.jpg')
      expect(path.extname(asset.mock.calls[0][0].path)).toBe('.webp')
      const stored = (relative) => fs.readFileSync(path.join(dir, 'images', '1', path.basename(relative)))
      for (const [, relative] of banner.mock.calls) expect(stored(relative).equals(bytes)).toBe(true)
      expect(stored(result.localPreviewPaths[0]).equals(jpeg)).toBe(true)
      expect(stored(result.localMediaAssetPaths[0]).equals(webp)).toBe(true)
      expect(get).toHaveBeenCalledTimes(3)

      // Existing derivatives should not be downloaded again. Also exercise a
      // legacy .webp-named file, which must remain readable without migration.
      const originalPreview = path.join(dir, 'images', '1', path.basename(result.localPreviewPaths[0]))
      fs.renameSync(originalPreview, originalPreview.replace(/\.jpg$/, '.webp'))
      get.mockClear()
      const cached = await download()
      expect(cached.filesExisting).toBe(4)
      expect(cached.localPreviewPaths[0]).toMatch(/\.webp$/)
      expect(cached.localBannerPath).toBe(result.localBannerPath)
      expect(get).not.toHaveBeenCalled()
    } finally {
      get.mockRestore()
    }
  })
})

// A GIF already plays in Chromium. Keeping its original frames avoids a full
// animated WebP encode before a downloaded banner or preview can be displayed.
it('stores animated GIFs verbatim and reuses both downloaded animations (#229)', async () => {
  const frame = '21f904000a0000002c0000000001000100000202440100'
  const bytes = Buffer.from('47494638396101000100800000000000ffffff' + frame.repeat(2) + '3b', 'hex')
  const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: bytes, headers: {} })
  const banner = vi.fn()
  const preview = vi.fn()
  const url = 'https://example.org/animation.gif'
  const download = () => downloadImages(229, 229, () => {}, true, true, 'Unlimited',
    false, dir, async () => url, async () => [url], banner, preview)
  try {
    for (let run = 0; run < 2; run++) {
      const result = await download()
      expect(result.errors).toEqual([])
      const animated = banner.mock.calls.find(([, , type]) => type === 'animated')
      for (const relative of [animated?.[1], preview.mock.lastCall?.[1]]) {
        expect(relative).toMatch(/_animated\.gif$/)
        expect(fs.readFileSync(path.join(dir, 'images', '229', path.basename(relative)))).toEqual(bytes)
      }
      banner.mockClear()
    }
    expect(get).toHaveBeenCalledTimes(2)
  } finally {
    get.mockRestore()
  }
})


it('F95 GIF download preserves full animation via smaller WebP and never re-encodes native WebP',async()=>{
  const gif=await gifFixture(), converted=await require('../electron/utils/animatedArtwork').gifToSmallerWebp(gif)
  const [one,two]=await __testables.writeStillImages(gif,[
    {basePath:path.join(dir,'gif_sc'),targetWidth:100},
    {basePath:path.join(dir,'gif_mc'),targetWidth:240}
  ],true)
  expect(path.extname(one)).toBe('.webp')
  expect(fs.readFileSync(one)).toEqual(converted.bytes)
  expect(fs.readFileSync(two)).toEqual(converted.bytes)
  const [native]=await __testables.writeStillImages(converted.bytes,[{basePath:path.join(dir,'native_animated'),targetWidth:100}],true)
  expect(fs.readFileSync(native)).toEqual(converted.bytes)
})


it('sniffs a newly fetched animated WebP behind a JPG URL, saves source animation verbatim without a second fetch',async()=>{
  const bytes=(await require('../electron/utils/animatedArtwork').gifToSmallerWebp(await gifFixture())).bytes
  const get=vi.spyOn(axios,'get').mockResolvedValue({status:200,data:bytes,headers:{}})
  const preview=vi.fn()
  try{
    const result=await downloadImages(230,230,()=>{},false,true,'Unlimited',false,dir,async()=>null,
      async()=>['https://example.invalid/animation.jpg'],vi.fn(),preview)
    expect(result.errors).toEqual([])
    const relative=preview.mock.calls[0][1]
    expect(relative).toMatch(/_animated\.webp$/)
    expect(fs.readFileSync(path.join(dir,'images','230',path.basename(relative)))).toEqual(bytes)
    expect(get).toHaveBeenCalledTimes(1)
  }finally{get.mockRestore()}
})
