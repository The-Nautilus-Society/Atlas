import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import sqlite3 from 'sqlite3'

const { processF95Artwork, threadArtwork, withWishlistArtwork, createArtworkThreadRefresh } = require('../electron/db/f95ArtworkRepair')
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
const run = (options) => processF95Artwork({ db, base, pace: async () => {}, ...options })

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-art-repair-'))
  db = new sqlite3.Database(':memory:')
  await exec(`
    CREATE TABLE games (record_id INTEGER PRIMARY KEY, is_favorite INTEGER);
    CREATE TABLE f95_zone_mappings (record_id INTEGER, f95_id INTEGER);
    CREATE TABLE f95_zone_data (f95_id INTEGER, atlas_id INTEGER);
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
    INSERT INTO f95_zone_data VALUES (102, 20), (103, 30);
    INSERT INTO wishlist_entries VALUES (4, 104, NULL);
  `)
  ;[webp, avif, jpeg] = await Promise.all(['webp', 'avif', 'jpeg'].map(format => draw(format)))
})

afterEach(async () => {
  await new Promise(resolve => db.close(resolve))
  await fs.rm(base, { recursive: true, force: true })
})

it('reads only actual attachments listed in the correct thread’s first post', () => {
  const html = `<html data-content-key="thread-101"><div class="bbWrapper">
    <div><img src="/styles/logo.png" /><img src="/styles/placeholder.svg" data-src="${files.banner}?x=1&amp;y=2"></div>
    <a href="${files.bad}">not embedded artwork</a>
    <a class="js-lbImage" href="${files.direct}"><img src="${files.bad}"></a><img src="${files.ready}">
  </div><div class="bbWrapper"><img src="${files.gone}"></div></html>`
  expect([...threadArtwork(html, '101').keys()]).toEqual([`${files.banner}?x=1&y=2`, files.direct, files.ready])
  expect(threadArtwork(html, '102')).toBeNull()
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
  const audit = await run({ repair: false, refresh, download, onProgress })
  expect(onProgress.mock.calls).toEqual([
    [{ phase: 'scan', processed: 0, total: 6 }],
    [{ phase: 'scan', processed: 6, total: 6 }],
  ])
  expect(audit).toMatchObject({ titles: 3, checked: 5, avif: 1, candidates: 4 })
  expect(refresh).not.toHaveBeenCalled()
  expect(download).not.toHaveBeenCalled()

  onProgress.mockClear()
  const report = await run({ repair: true, refresh, download, onProgress })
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
  expect(await run({ repair: true, refresh, download })).toMatchObject({ added: 0, replaced: 0 })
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
  expect(await run({ repair: true, refresh, download }))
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
  const noNetwork = vi.fn(async () => {
    throw Object.assign(new Error('verify'), { blocked: true, status: 403 })
  })
  expect(await run({ repair: false, now: () => started, refresh: noNetwork }))
    .toMatchObject({ checked: 2, candidates: 2, reused: 0 })
  expect(noNetwork).not.toHaveBeenCalled()
  const saved = JSON.parse(await fs.readFile(cacheFile, 'utf8'))
  expect(saved).toMatchObject({ scannedAt: started, files: { [first]: { format: 'webp' }, [second]: { format: 'webp' } } })
  expect(JSON.stringify(saved)).not.toContain('https://')

  await fs.writeFile(path.join(base, second), jpeg)
  const onProgress = vi.fn()
  expect(await run({ repair: true, now: () => started + 1000, refresh: noNetwork, onProgress }))
    .toMatchObject({ checked: 2, candidates: 2, reused: 1, replaced: 0, blocked: true })
  expect(onProgress).toHaveBeenCalledWith({ phase: 'scan', processed: 0, total: 2, reusing: true })
  const updated = JSON.parse(await fs.readFile(cacheFile, 'utf8'))
  expect(updated).toMatchObject({ scannedAt: started, files: { [second]: { format: 'jpeg' } } })

  expect(await run({ repair: true, now: () => started + 2000, refresh: noNetwork }))
    .toMatchObject({ reused: 2, replaced: 0 })
  expect(await run({ repair: true, now: () => started + 24 * 60 * 60 * 1000, refresh: noNetwork }))
    .toMatchObject({ reused: 0, replaced: 0 })
  expect(await run({ repair: false, now: () => started + 24 * 60 * 60 * 1000 + 1 }))
    .toMatchObject({ reused: 0 })
})

it('uses the normal signed-in thread reader and allows one user verification window per run', async () => {
  const onVerification = vi.fn()
  const thread = vi.fn(async (id, options) => {
    if (id === '101' && options.allowVerificationWindow) options.onVerification()
    return { html: `<html data-content-key="thread-${id}" data-logged-in="true"><div class="bbWrapper"><img src="${files.banner}"></div></html>` }
  })
  const refresh = createArtworkThreadRefresh(onVerification, thread)
  expect(await refresh('101')).toEqual(new Map([[files.banner, new Set([files.banner])]]))
  expect(await refresh('102')).toEqual(new Map([[files.banner, new Set([files.banner])]]))
  expect(onVerification).toHaveBeenCalledTimes(1)
  expect(thread.mock.calls[0][1]).toMatchObject({
    allowVerificationWindow: true, challengeOnly: true, seedSession: true, refreshCookies: false,
  })
  expect(thread.mock.calls[1][1]).toMatchObject({ allowVerificationWindow: false, seedSession: false })
})

it('treats a rendered guest thread as signed out instead of accepting its attachments', async () => {
  const refresh = createArtworkThreadRefresh(() => {}, async () => ({
    html: `<html data-content-key="thread-101" data-logged-in="false"><div class="bbWrapper"><img src="${files.banner}"></div></html>`,
  }))
  await expect(refresh('101')).rejects.toMatchObject({ code: 'NO_SESSION' })
  expect(await run({ repair: true, refresh })).toMatchObject({ blocked: true, refreshed: 0, replaced: 0 })
})

it('does not add tiny thumbnails or replace a larger original with a smaller AVIF', async () => {
  const original = await put('banner', webp)
  await query('INSERT INTO previews VALUES (1, ?, ?, 0)', [original, files.banner])
  const tiny = await draw('avif', 100, 57)
  const smaller = await draw('avif', 200, 120)
  const refresh = async id => new Set(id === '101' ? [files.banner, files.bad, files.latest] : [])
  const download = async url => url === files.banner ? smaller : url === files.bad ? tiny : avif
  expect(await run({ repair: true, refresh, download }))
    .toMatchObject({ added: 1, replaced: 0, kept: 1, skippedLowResolution: 2 })
  expect(await fs.readFile(path.join(base, original))).toEqual(webp)
  expect(await query('SELECT remote_url FROM previews ORDER BY remote_url'))
    .toEqual([{ remote_url: files.banner }, { remote_url: files.latest }])
})

it.each([
  [{ code: 'NO_SESSION' }, 'signed-out'],
  [{ code: 'CANCELED' }, 'canceled'],
  [{ name: 'TimeoutError' }, 'timeout'],
  [{ code: 'VERIFICATION_REQUIRED' }, 'verification'],
])('reports a specific stop reason without counting the blocked title as finished', async (error, stopReason) => {
  const refresh = vi.fn(async id => {
    if (id === '102') throw Object.assign(new Error('not displayed to the user'), error)
    return new Set()
  })
  const onProgress = vi.fn()
  expect(await run({ repair: true, refresh, onProgress })).toMatchObject({
    blocked: true, refreshed: 1, stopReason, stoppedAtThread: '102',
  })
  expect(refresh.mock.calls).toEqual([['101'], ['102']])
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
  expect(await run({ repair: true, refresh, download })).toMatchObject({ added: 1, avif: 1, candidates: 0, replaced: 0 })
  expect(download.mock.calls).toEqual([[files.latest], [files.bad]])
  const [order] = await query('SELECT groups_json FROM f95_artwork_order WHERE record_key = ?', ['1'])
  expect(JSON.parse(order.groups_json)).toEqual([[files.latest], [files.direct, files.banner], [readyAlias], [files.bad]])
  expect(await fs.readFile(path.join(base, savedAvif))).toEqual(avif)
  expect(await fs.readFile(path.join(base, savedGif))).toEqual(gif)
})
