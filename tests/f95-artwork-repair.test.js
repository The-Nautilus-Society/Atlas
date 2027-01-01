import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import sqlite3 from 'sqlite3'
import {gifFixture} from './fixtures/animated-artwork.js'

const { processF95Artwork, withWishlistArtwork, readLocalMetadata } = require('../electron/db/f95ArtworkRepair')
const cdn = 'https://attachments.f95zone.to/2023/02/'
const files = Object.fromEntries(['banner', 'gone', 'legacy', 'bad', 'latest', 'ready', 'wishlist', 'direct']
  .map(name => [name, `${cdn}${name}.jpg`]))
const draw = (format, width = 240, height = 160) => sharp({
  create: { width, height, channels: 3, background: '#c03050' },
})[format]().toBuffer()

let base, db, webp, avif, jpeg
const query = (sql, params = []) => new Promise((resolve, reject) =>
  db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows)))
const exec = (sql) => new Promise((resolve, reject) => db.exec(sql, err => err ? reject(err) : resolve()))
const put = async (name, bytes, relative = `data/images/1/${name}.webp`) => {
  await fs.mkdir(path.dirname(path.join(base, relative)), { recursive: true })
  await fs.writeFile(path.join(base, relative), bytes)
  return relative
}
const run = (options) => processF95Artwork({ db, base, pace: async () => {}, canDownloadArtwork: async () => true, ...options })

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-art-repair-'))
  db = new sqlite3.Database(':memory:')
  await exec(`
    CREATE TABLE games (record_id INTEGER PRIMARY KEY, is_favorite INTEGER);
    CREATE TABLE f95_zone_mappings (record_id INTEGER, f95_id INTEGER);
    CREATE TABLE f95_zone_data (f95_id INTEGER, atlas_id INTEGER, banner_url TEXT, screens TEXT);
    CREATE TABLE f95_zone_screens (f95_id INTEGER, screen_url TEXT);
    CREATE TABLE atlas_mappings (record_id INTEGER, atlas_id INTEGER);
    CREATE TABLE wishlist_entries (wishlist_id INTEGER PRIMARY KEY, f95_id INTEGER, atlas_id INTEGER);
    CREATE TABLE f95_artwork_order (record_key TEXT PRIMARY KEY, groups_json TEXT NOT NULL);
    CREATE TABLE f95_wishlist_artwork (wishlist_id INTEGER, path TEXT UNIQUE, remote_url TEXT);
    CREATE TABLE banners (record_id INTEGER, path TEXT UNIQUE, remote_url TEXT, type TEXT);
    CREATE TABLE previews (record_id INTEGER, path TEXT UNIQUE, remote_url TEXT, is_custom INTEGER);
    CREATE TABLE media_assets (record_id INTEGER, path TEXT, original_url TEXT, width INTEGER, height INTEGER);
    INSERT INTO games VALUES (1, 1), (2, 0);
    INSERT INTO f95_zone_mappings VALUES (1, 101);
    INSERT INTO atlas_mappings VALUES (2, 20);
    INSERT INTO f95_zone_data (f95_id, atlas_id) VALUES (101, NULL), (102, 20), (103, 30);
    INSERT INTO wishlist_entries VALUES (4, 104, NULL);
  `)
  ;[webp, avif, jpeg] = await Promise.all(['webp', 'avif', 'jpeg'].map(format => draw(format)))
})

afterEach(async () => {
  await new Promise(resolve => db.close(resolve))
  await fs.rm(base, { recursive: true, force: true })
})

it('audits without network, refreshes each mapped library title, and swaps only after verifying bytes', async () => {
  const banner = await put('banner', webp)
  await query('INSERT INTO banners VALUES (1, ?, ?, ?)', [banner, files.banner, 'large'])
  await query('INSERT INTO media_assets VALUES (1, ?, ?, 1, 1)', [banner, files.banner])
  for (const key of ['gone', 'legacy', 'bad']) {
    const relative = await put(key, webp)
    await query('INSERT INTO previews VALUES (1, ?, ?, 0)', [relative, files[key]])
  }
  const good = await put('ready', avif, 'data/images/2/ready.avif')
  await query('INSERT INTO previews VALUES (2, ?, ?, 0)', [good, files.ready])
  const custom = await put('custom', webp)
  await query('INSERT INTO previews VALUES (1, ?, ?, 1)', [custom, files.direct])
  const refresh = vi.fn(async (id) => id === '101'
    ? new Set([files.banner, files.legacy, files.bad, files.latest])
    : id === '104' ? new Set([files.wishlist]) : new Set([files.ready]))
  const download = vi.fn(async (url) => {
    if (url === files.banner) {
      expect(await fs.readFile(path.join(base, banner))).toEqual(webp)
      return avif
    }
    if (url === files.bad) return avif.subarray(0, 50)
    return jpeg
  })
  const onProgress = vi.fn()
  const audit = await run({ repair: false, listArtwork: refresh, download, onProgress })
  expect(onProgress.mock.calls).toEqual([
    [{ phase: 'scan', processed: 0, total: 6 }],
    [{ phase: 'scan', processed: 6, total: 6 }],
  ])
  expect(audit).toMatchObject({ titles: 3, checked: 5, avif: 1, candidates: 4 })
  expect(refresh).not.toHaveBeenCalled()
  expect(download).not.toHaveBeenCalled()

  onProgress.mockClear()
  const report = await run({ repair: true, listArtwork: refresh, download, onProgress })
  expect(onProgress).toHaveBeenCalledWith({ phase: 'refresh', processed: 0, total: 3 })
  expect(onProgress).toHaveBeenCalledWith({ phase: 'refresh', processed: 0, total: 3, image: 1, imagesTotal: 4 })
  expect(onProgress).toHaveBeenLastCalledWith({ phase: 'refresh', processed: 3, total: 3 })
  expect(report).toMatchObject({ refreshed: 3, replaced: 1, kept: 3, added: 2, cleanup: 0 })
  expect(refresh.mock.calls).toEqual([['101'], ['102'], ['104']])
  expect(download.mock.calls.flat()).not.toContain(files.gone)
  expect(download.mock.calls.flat()).not.toContain(files.ready)
  expect(await query('SELECT path, type FROM banners')).toEqual([{ path: 'data/images/1/banner.avif', type: 'large' }])
  expect(await query('SELECT path, width, height FROM media_assets'))
    .toEqual([{ path: 'data/images/1/banner.avif', width: 240, height: 160 }])
  await expect(fs.stat(path.join(base, banner))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await fs.readFile(path.join(base, 'data/images/1/banner.avif'))).toEqual(avif)
  for (const key of ['gone', 'legacy', 'bad', 'custom']) expect(await fs.readFile(path.join(base, `data/images/1/${key}.webp`))).toEqual(webp)
  const [added] = await query('SELECT path FROM previews WHERE remote_url = ?', [files.latest])
  expect(await fs.readFile(path.join(base, added.path))).toEqual(jpeg)
  const [wishlist] = await withWishlistArtwork(db, base, [{ wishlist_id: 4, banner_url: files.wishlist }])
  expect(wishlist.banner_url).toMatch(/^atlas-media:\/\/local\//)
  expect(wishlist.saved_wishlist_artwork).toEqual([{ url: wishlist.banner_url, remoteUrl: files.wishlist }])
  expect(await run({ repair: true, listArtwork: refresh, download })).toMatchObject({ added: 0, replaced: 0 })
})

it('rolls back the staged replacement on a DB failure and stops on a busy source', async () => {
  const original = await put('banner', webp)
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)', [original, files.banner])
  await exec(`CREATE TRIGGER never_rename BEFORE UPDATE ON previews BEGIN SELECT RAISE(ABORT, 'failed'); END`)
  const refresh = vi.fn(async () => new Set([files.banner, files.bad]))
  const download = vi.fn(async url => {
    if (url === files.bad) throw Object.assign(new Error('busy'), { status: 429 })
    return avif
  })
  expect(await run({ repair: true, listArtwork: refresh, download }))
    .toMatchObject({ refreshed: 1, limited: true, kept: 1, replaced: 0 })
  expect(await query('SELECT path FROM previews')).toEqual([{ path: original }])
  expect(await fs.readdir(path.dirname(path.join(base, original)))).toEqual(['banner.webp'])
  expect(await fs.readFile(path.join(base, original))).toEqual(webp)
})

it('reuses persisted format results after a blocked repair, but checks changed files and expires the scan', async () => {
  const first = await put('banner', webp)
  const second = await put('legacy', webp)
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)', [first, files.banner])
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)', [second, files.legacy])
  const started = 1_800_000_000_000
  const cacheFile = path.join(base, 'data', 'f95-format-scan-v1.json')
  const noNetwork = vi.fn(async () => new Set([files.banner]))
  const gated = vi.fn(async () => { throw Object.assign(new Error('verify'), { code: 'VERIFICATION_REQUIRED' }) })
  expect(await run({ repair: false, now: () => started, listArtwork: noNetwork, download: gated }))
    .toMatchObject({ checked: 2, candidates: 2, reused: 0 })
  expect(noNetwork).not.toHaveBeenCalled()
  const saved = JSON.parse(await fs.readFile(cacheFile, 'utf8'))
  expect(saved).toMatchObject({ scannedAt: started, files: { [first]: { format: 'webp' }, [second]: { format: 'webp' } } })
  expect(JSON.stringify(saved)).not.toContain('https://')

  await fs.writeFile(path.join(base, second), jpeg)
  const onProgress = vi.fn()
  expect(await run({ repair: true, now: () => started + 1000, listArtwork: noNetwork, download: gated, onProgress }))
    .toMatchObject({ checked: 2, candidates: 2, reused: 1, replaced: 0, blocked: true })
  expect(onProgress).toHaveBeenCalledWith({ phase: 'scan', processed: 0, total: 2, reusing: true })
  const updated = JSON.parse(await fs.readFile(cacheFile, 'utf8'))
  expect(updated).toMatchObject({ scannedAt: started, files: { [second]: { format: 'jpeg' } } })

  expect(await run({ repair: true, now: () => started + 2000, listArtwork: noNetwork, download: gated }))
    .toMatchObject({ reused: 2, replaced: 0 })
  expect(await run({ repair: true, now: () => started + 24 * 60 * 60 * 1000, listArtwork: noNetwork, download: gated }))
    .toMatchObject({ reused: 0, replaced: 0 })
  expect(await run({ repair: false, now: () => started + 24 * 60 * 60 * 1000 + 1 }))
    .toMatchObject({ reused: 0 })
})

it('does not add tiny thumbnails or replace a larger original with a smaller AVIF', async () => {
  const original = await put('banner', webp)
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)', [original, files.banner])
  const tiny = await draw('avif', 100, 57)
  const smaller = await draw('avif', 200, 120)
  const refresh = async id => new Set(id === '101' ? [files.banner, files.bad, files.latest] : [])
  const download = async url => url === files.banner ? smaller : url === files.bad ? tiny : avif
  expect(await run({ repair: true, listArtwork: refresh, download }))
    .toMatchObject({ added: 1, replaced: 0, kept: 1, skippedLowResolution: 2 })
  expect(await fs.readFile(path.join(base, original))).toEqual(webp)
  expect(await query('SELECT remote_url FROM previews ORDER BY remote_url'))
    .toEqual([{ remote_url: files.banner }, { remote_url: files.latest }])
})

it.each([
  [{ status: 401 }, 'signed-out'],
  [{ code: 'VERIFICATION_REQUIRED' }, 'verification'],
])('stops when an attachment needs sign-in or verification', async (error, stopReason) => {
  const catalog = vi.fn(async id => new Set(id === '102' ? [files.direct] : [files.banner]))
  const download = vi.fn(async url => {
    if (url === files.direct) throw Object.assign(new Error('not displayed to the user'), error)
    return avif
  })
  const onProgress = vi.fn()
  expect(await run({ repair: true, listArtwork: catalog, download, onProgress })).toMatchObject({
    blocked: true, refreshed: 2, stopReason, stoppedAtThread: '102',
  })
  expect(catalog.mock.calls).toEqual([['101'], ['102']])
  expect(onProgress).toHaveBeenLastCalledWith({ phase: 'refresh', processed: 1, total: 3 })
})

it('does not request saved AVIF and GIF aliases; fingerprints unmatched copies and saves source order', async () => {
  const gif = await draw('gif')
  const savedAvif = await put('avif', avif, 'data/images/1/preview_f95_007_pr.avif')
  const savedGif = await put('gif', gif, 'data/images/1/preview_f95_001_pr.gif')
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)', [savedAvif, files.ready])
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)', [savedGif, files.banner])
  const readyAlias = files.ready + '?t=1234'
  const refresh = async id => id !== '101' ? new Map() : new Map([
    [files.latest, new Set([files.latest])],
    [files.direct, new Set([files.direct, files.banner])], // enclosing lightbox links to a stored GIF
    [readyAlias, new Set([readyAlias])],
    [files.bad, new Set([files.bad])], // unrelated URL with the exact same AVIF bytes
  ])
  const download = vi.fn(async url => url === files.bad ? avif : jpeg)
  expect(await run({ repair: true, listArtwork: refresh, download })).toMatchObject({ added: 1, avif: 1, candidates: 0, replaced: 0 })
  expect(download.mock.calls).toEqual([[files.latest], [files.bad]])
  const [order] = await query('SELECT groups_json FROM f95_artwork_order WHERE record_key = ?', ['1'])
  expect(JSON.parse(order.groups_json)).toEqual([[files.latest], [files.direct, files.banner], [readyAlias], [files.bad]])
  expect(await fs.readFile(path.join(base, savedAvif))).toEqual(avif)
  expect(await fs.readFile(path.join(base, savedGif))).toEqual(gif)
})

it('uses synced catalog artwork by default for direct, Atlas-linked and Wishlist titles, without opening threads', async () => {
  await query('UPDATE f95_zone_data SET banner_url = ?, screens = ? WHERE f95_id = 101',
    [files.banner, [files.ready, 'https://other.example/image.jpg', 'https://f95zone.to/threads/35910/', 'https://f95zone.to/attachments/local.jpg', files.latest].join(',')])
  await query('UPDATE f95_zone_data SET screens = ? WHERE f95_id = 102', [files.direct])
  await query('INSERT INTO f95_zone_screens VALUES (104, ?)', [files.wishlist])
  const pace = vi.fn(async () => {})
  const download = vi.fn(async () => null)
  expect(await run({ repair: true, download, pace })).toMatchObject({ titles: 3, refreshed: 3, noCatalogArtwork: 0 })
  expect(download.mock.calls.flat()).toEqual([files.ready, files.latest, files.direct, files.wishlist])
  expect(pace.mock.calls).toHaveLength(4) // only image requests, never forum pages
  const [row] = await query('SELECT groups_json FROM f95_artwork_order WHERE record_key = ?', ['1'])
  expect(JSON.parse(row.groups_json)).toEqual([[files.banner], [files.ready], [files.latest]])
})

it('counts uncataloged titles without fetching HTML or touching their files', async () => {
  const saved = await put('legacy', webp)
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)', [saved, files.legacy])
  const download = vi.fn()
  expect(await run({ repair: true, download })).toMatchObject({ titles: 3, noCatalogArtwork: 3, kept: 1, added: 0 })
  expect(download).not.toHaveBeenCalled()
  expect(await fs.readFile(path.join(base, saved))).toEqual(webp)
})

it('repairs already-mapped F95 artwork but does not add new F95 previews when another source wins', async () => {
  const original = await put('banner', webp)
  await query('INSERT INTO banners VALUES (1, ?, ?, ?)', [original, files.banner, 'large'])
  await query('UPDATE f95_zone_data SET banner_url = ?, screens = ? WHERE f95_id = 101', [files.banner, files.latest])
  const choose = vi.fn(async () => false)
  const download = vi.fn(async () => avif)
  expect(await run({ repair: true, canDownloadArtwork: choose, download })).toMatchObject({ replaced: 1, added: 0 })
  expect(choose).toHaveBeenCalledWith({ recordId: 1, threadId: 101, kind: 'preview' })
  expect(download.mock.calls).toEqual([[files.banner]])
  expect(await query('SELECT path FROM banners')).toEqual([{ path: 'data/images/1/banner.avif' }])
  expect(await query('SELECT * FROM previews')).toEqual([])
})

it('retries a briefly locked old WebP only after the AVIF is committed', async () => {
  const original = await put('banner', webp)
  const absolute = path.join(base, original)
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)', [original, files.banner])
  const unlink = fs.unlink.bind(fs)
  let attempts = 0
  const mock = vi.spyOn(fs, 'unlink').mockImplementation(async file => {
    if (file === absolute) {
      expect(await query('SELECT path FROM previews')).toEqual([{ path: 'data/images/1/banner.avif' }])
      if (++attempts === 1) throw Object.assign(new Error('file locked'), { code: 'EBUSY' })
    }
    return unlink(file)
  })
  try {
    expect(await run({ repair: true, listArtwork: async id => new Set(id === '101' ? [files.banner] : []),
      download: async () => avif })).toMatchObject({ replaced: 1, cleanup: 0 })
    expect(attempts).toBe(2)
    await expect(fs.stat(absolute)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally { mock.mockRestore() }
})

it('restores deleted mapped files only for the preferred provider and keeps their existing naming stems', async () => {
  const oldBanner = await put('banner_f95_mc', webp)
  const oldPreview = await put('preview_f95_003_pr', webp)
  await query('INSERT INTO banners VALUES (1, ?, ?, ?)', [oldBanner, files.banner, 'large'])
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)', [oldPreview, files.ready])
  await query('UPDATE f95_zone_data SET banner_url = ?, screens = ? WHERE f95_id = 101', [files.banner, files.ready])
  await fs.unlink(path.join(base, oldBanner))
  await fs.unlink(path.join(base, oldPreview))
  const download = vi.fn(async url => url === files.banner ? avif : draw('gif'))
  const steamPreferred = async () => false
  expect(await run({ repair: true, canDownloadArtwork: steamPreferred, download })).toMatchObject({ restored: 0 })
  expect(download).not.toHaveBeenCalled()
  expect(await query('SELECT path FROM previews')).toEqual([{ path: oldPreview }])
  const onlyPreview = vi.fn(async ({ kind }) => kind === 'preview')
  expect(await run({ repair: true, canDownloadArtwork: onlyPreview, download })).toMatchObject({ restored: 1, replaced: 0 })
  expect(download.mock.calls).toEqual([[files.ready]])
  expect(await query('SELECT path FROM previews')).toEqual([{ path: 'data/images/1/preview_f95_003_pr.gif' }])
  expect(await query('SELECT path FROM banners')).toEqual([{ path: oldBanner }])
  expect(await run({ repair: true, canDownloadArtwork: async () => true, download })).toMatchObject({ restored: 1, cleanup: 0 })
  expect(download.mock.calls).toEqual([[files.ready], [files.banner]])
  expect(await query('SELECT path FROM banners')).toEqual([{ path: 'data/images/1/banner_f95_mc.avif' }])
})

it('reads Windows metadata from a bounded buffer instead of letting Sharp open the path', async () => {
  const pathOnDisk = path.join(base, await put('old', webp))
  const read = vi.spyOn(fs, 'readFile')
  try {
    await expect(readLocalMetadata(pathOnDisk, webp.length, 'win32')).resolves.toMatchObject({
      format: 'webp', width: 240, height: 160,
    })
    expect(read.mock.calls).toEqual([[pathOnDisk]])
    await expect(readLocalMetadata(pathOnDisk, 33 * 1024 * 1024, 'win32')).resolves.toBeNull()
    expect(read).toHaveBeenCalledTimes(1)
  } finally { read.mockRestore() }
})

it('retains an old WebP on a persistent Windows lock and reports the reason after the AVIF commit', async () => {
  const original = await put('old', webp)
  const absolute = path.join(base, original)
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)', [original, files.banner])
  const unlink = fs.unlink.bind(fs)
  const mock = vi.spyOn(fs, 'unlink').mockImplementation(async file => {
    if (file === absolute) {
      expect(await query('SELECT path FROM previews')).toEqual([{ path: 'data/images/1/old.avif' }])
      throw Object.assign(new Error('test file lock'), { code: 'EPERM' })
    }
    return unlink(file)
  })
  try {
    const report = await run({ repair: true, listArtwork: async id => new Set(id === '101' ? [files.banner] : []),
      download: async () => avif })
    expect(report).toMatchObject({ replaced: 1, cleanup: 1, cleanupReasons: { EPERM: 1 } })
    expect(await fs.readFile(absolute)).toEqual(webp)
    expect(await fs.readFile(path.join(base, 'data/images/1/old.avif'))).toEqual(avif)
  } finally { mock.mockRestore() }
})

it('corrects valid AVIF bytes with misleading suffix offline and does not fetch them again',async()=>{
  const wrong=await put('old-avif',avif,'data/images/1/old-avif.webp')
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)',[wrong,files.banner])
  const download=vi.fn(async()=>{throw Error('No network expected')})
  const listArtwork=async id=>new Set(id==='101'?[files.banner]:[])
  expect(await run({repair:false,download,listArtwork})).toMatchObject({avif:1,candidates:1,replaced:0})
  expect(await fs.readFile(path.join(base,wrong))).toEqual(avif)
  expect(await run({repair:true,download,listArtwork})).toMatchObject({renamedAvif:1,replaced:1})
  expect(await query('SELECT path FROM previews')).toEqual([{path:'data/images/1/old-avif.avif'}])
  expect(await fs.readFile(path.join(base,'data/images/1/old-avif.avif'))).toEqual(avif)
  expect(download).not.toHaveBeenCalled()
  expect(await run({repair:true,download,listArtwork})).toMatchObject({replaced:0,candidates:0})
})

it('stop before or during download retains the old image and reference',async()=>{
  const old=await put('cancel',webp)
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)',[old,files.banner])
  const listArtwork=async id=>new Set(id==='101'?[files.banner]:[])
  const first=new AbortController(), download=vi.fn(async()=>avif)
  expect(await run({repair:true,signal:first.signal,download,listArtwork,onProgress:p=>{if(p.phase==='scan')first.abort()}})).toMatchObject({cancelled:true,replaced:0})
  expect(download).not.toHaveBeenCalled()
  const second=new AbortController()
  expect(await run({repair:true,signal:second.signal,download:async()=>{second.abort();return avif},listArtwork})).toMatchObject({cancelled:true,replaced:0})
  expect(await query('SELECT path FROM previews')).toEqual([{path:old}])
  expect(await fs.readFile(path.join(base,old))).toEqual(webp)
  expect(await fs.readdir(path.dirname(path.join(base,old)))).toEqual([path.basename(old)])
})


it('converts saved animated GIF offline only when smaller and keeps existing native animated WebP byte-exact',async()=>{
  const gif=await gifFixture()
  const good=await require('../electron/utils/animatedArtwork').gifToSmallerWebp(gif)
  const original=await put('gif',gif,'data/images/1/banner_f95_animated.gif')
  const existing=await put('webp',good.bytes,'data/images/1/preview_f95_003_animated.webp')
  await query('INSERT INTO banners VALUES (1, ?, ?, ?)',[original,files.banner,'animated'])
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)',[existing,files.ready])
  const download=vi.fn(async()=>{throw Error('No network expected')})
  const listArtwork=async id=>new Set(id==='101'?[files.banner,files.ready]:[])
  const first=await run({repair:true,listArtwork,download})
  expect(first).toMatchObject({convertedGif:1,animatedWebp:1,replaced:1,bytesSaved:gif.length-good.bytes.length})
  expect(await query('SELECT path,type FROM banners')).toEqual([{path:'data/images/1/banner_f95_animated.webp',type:'animated'}])
  await expect(fs.stat(path.join(base,original))).rejects.toMatchObject({code:'ENOENT'})
  expect(await fs.readFile(path.join(base,'data/images/1/banner_f95_animated.webp'))).toEqual(good.bytes)
  expect(await fs.readFile(path.join(base,existing))).toEqual(good.bytes)
  expect(await run({repair:true,listArtwork,download})).toMatchObject({convertedGif:0,animatedWebp:2,replaced:0})
  expect(download).not.toHaveBeenCalled()
})

it('does not restore a missing animated path with a still AVIF',async()=>{
  await fs.mkdir(path.join(base,'data/images/1'),{recursive:true})
  const original='data/images/1/banner_f95_animated.webp'
  await query('INSERT INTO banners VALUES (1, ?, ?, ?)',[original,files.banner,'animated'])
  expect(await run({repair:true,listArtwork:async id=>new Set(id==='101'?[files.banner]:[]),download:async()=>avif})).toMatchObject({restored:0,replaced:0})
  expect(await query('SELECT path FROM banners')).toEqual([{path:original}])
  expect(await fs.readdir(path.join(base,'data/images/1'))).toEqual([])
})


it('cancellation after a staged reference write rolls back the transaction and retains original',async()=>{
  const old=await put('cancel-transaction',webp)
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)',[old,files.banner])
  const controller=new AbortController()
  const originalRun=db.run
  db.run=function(sql,params,callback){
    if(sql.startsWith('UPDATE previews SET path'))return originalRun.call(this,sql,params,function(err){
      controller.abort()
      callback.call(this,err)
    })
    return originalRun.apply(this,arguments)
  }
  try{
    expect(await run({repair:true,signal:controller.signal,
      listArtwork:async id=>new Set(id==='101'?[files.banner]:[]),download:async()=>avif}))
      .toMatchObject({cancelled:true,replaced:0})
    expect(await query('SELECT path FROM previews')).toEqual([{path:old}])
    expect(await fs.readFile(path.join(base,old))).toEqual(webp)
    expect(await fs.readdir(path.dirname(path.join(base,old)))).toEqual([path.basename(old)])
  }finally{db.run=originalRun}
})
