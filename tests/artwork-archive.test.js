import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'

const axios = require('axios')
const dbIndex = require('../electron/db/index')
const { getRemotePreviewUrls, getPreviews, updatePreviews, updateBanners, upsertMediaAsset } = require('../electron/db/media')
const { archiveArtworkSources, archiveArtworkForDownload, collectArchiveArtwork } = require('../electron/db/artworkArchive')
const { downloadImages } = require('../electron/imageUtils')

const photos = {
  f95: 'https://attachments.f95zone.to/f95.jpg',
  lewdcorner: 'https://lewdcorner.com/attachments/lc-png.11/',
  steam: 'https://shared.fastly.steamstatic.com/steam/apps/42/steam.jpg',
  gog: 'https://images.gog-statics.com/gog.jpg',
}
const cover = 'https://images.gog-statics.com/cover.jpg'
let root, dataDir
const query = (sql, params = []) => new Promise((resolve, reject) =>
  dbIndex.db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows)))

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-artwork-archive-'))
  dataDir = path.join(root, 'data')
  await fs.mkdir(dataDir)
  dbIndex.initializeDatabase(dataDir)
  await query("INSERT INTO games (record_id,title,creator,engine) VALUES (1,'Fixture','Creator','Test')")
  await query("INSERT INTO f95_zone_data (f95_id, screens) VALUES (11,?)", [photos.f95])
  await query("INSERT INTO f95_zone_mappings (record_id,f95_id) VALUES (1,11)")
  await query("INSERT INTO lewdcorner_data (lc_id, screens) VALUES (12,?)", [photos.lewdcorner])
  await query("INSERT INTO lewdcorner_mappings (record_id,lc_id) VALUES (1,12)")
  await query("INSERT INTO steam_data (steam_id) VALUES (42)")
  await query("INSERT INTO steam_mappings (record_id,steam_id) VALUES (1,42)")
  await query("INSERT INTO steam_screens (steam_id,screen_url) VALUES (42,?)", [photos.steam])
  await query("INSERT INTO gog_data (gog_id,header) VALUES (555,?)", [cover])
  await query("INSERT INTO gog_mappings (record_id,gog_id) VALUES (1,555)")
  await query("INSERT INTO gog_screens (gog_id,screen_url) VALUES (555,?)", [photos.gog])
})

afterEach(async () => {
  vi.restoreAllMocks()
  await new Promise(resolve => dbIndex.db.close(resolve))
  await fs.rm(root, { recursive: true, force: true })
})

it('keeps the existing priority default and adds only checked providers', async () => {
  expect(archiveArtworkSources({ Metadata: {} })).toEqual([])
  expect(archiveArtworkSources({ Metadata: { archiveArtworkSources: ' GOG, steam, gog, custom ' } })).toEqual(['gog', 'steam'])
  expect(await getRemotePreviewUrls(1, { sourceOrder: ['steam', 'gog'] })).toEqual([photos.steam])
  const mock = vi.spyOn(axios, 'get').mockResolvedValue({ data: {}, status: 200, headers: {} })
  const args = { recordId: 1, dataDir, sources: ['f95', 'gog'] }
  const assets = await archiveArtworkForDownload(args)
  expect(assets.filter(a => a.targetKind === 'preview').map(a => a.url).sort()).toEqual([photos.f95, photos.gog].sort())
  expect(assets.find(a => a.url === cover)).toMatchObject({ source: 'gog', archive: true })
  expect(mock).not.toHaveBeenCalled()
  expect((await archiveArtworkForDownload({ ...args, blockedSources: new Set(['f95']) })).map(a => a.source))
    .toEqual(['gog', 'gog'])
})

it('writes original bytes, merges selected screenshots into the gallery, and avoids refetching tracked URLs', async () => {
  const blob = await sharp({ create: { width: 12, height: 8, channels: 3, background: '#bbc0c4' } }).jpeg().toBuffer()
  const mock = vi.spyOn(axios, 'get').mockImplementation(async (_url, options) => {
    expect(options.maxContentLength).toBe(32 * 1024 * 1024)
    return { data: blob, status: 200, headers: {} }
  })
  const args = { recordId: 1, dataDir, sources: ['f95', 'gog'], claimed: [cover] }
  const assets = await archiveArtworkForDownload(args)
  const result = await downloadImages(1, 1, () => {}, false, false, 'Unlimited', false, dataDir,
    async () => null, async () => [], updateBanners, updatePreviews, { additionalAssets: assets, upsertMediaAsset })
  expect(result).toMatchObject({ success: true, filesWritten: 2, previewRowsWritten: 2 })
  const rows = await query('SELECT path, remote_url FROM previews ORDER BY remote_url')
  expect(rows.map(r => r.remote_url)).toEqual([photos.f95, photos.gog].sort())
  for (const row of rows) {
    expect(row.path).toMatch(/^data[\\/]images[\\/]1[\\/].+\.jpg$/)
    expect(await fs.readFile(path.join(root, row.path))).toEqual(blob)
  }
  const rendered = await getPreviews(1, root, true, { mode: 'download', sourceOrder: ['steam', 'gog'] }, true)
  expect(rendered.filter(row => row.location === 'local').map(row => row.remoteUrl).sort())
    .toEqual([photos.f95, photos.gog].sort())
  expect(await archiveArtworkForDownload(args)).toEqual([])
  expect(mock).toHaveBeenCalledTimes(2)
  await fs.unlink(path.join(root, rows[0].path))
  expect((await archiveArtworkForDownload(args)).map(a => a.url)).toEqual([rows[0].remote_url])
}, 10000)

it('does not follow arbitrary hosts or save another copy of an identical URL', () => {
  const selected = collectArchiveArtwork(['steam'], [
    { source: 'steam', assetType: 'cover', url: photos.steam },
    { source: 'steam', assetType: 'cover', url: 'http://127.0.0.1/hidden.jpg' },
    { source: 'steam', assetType: 'cover', url: 'https://steamstatic.com.example.org/false.jpg' },
  ], [{ source: 'steam', url: photos.steam }])
  expect(selected).toHaveLength(1)
  expect(selected[0]).toMatchObject({ targetKind: 'preview', url: photos.steam })
})
