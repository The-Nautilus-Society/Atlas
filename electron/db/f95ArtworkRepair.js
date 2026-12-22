'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')
const { setTimeout: wait } = require('node:timers/promises')
const sharp = require('sharp')
const { withDbTransaction } = require('./writeLock')
const { f95ArtworkKeys, orderF95Artwork } = require('./mediaSources')
const { SITES, firstPostBody, parseAttributes } = require('../downloads/xenforoThreadParser')
const { compressedFormatOf, conditionalFetchImage, withMediaAuthHeaders } = require('../imageUtils')

const origin = 'https://f95zone.to'
const sources = [
  ['banners', 'remote_url', '1'],
  ['previews', 'remote_url', 'is_custom = 0'],
  ['media_assets', 'original_url', '1'],
]
const sqlPath = "replace(path, char(92), '/')"
const all = (db, sql, params = []) => new Promise((resolve, reject) =>
  db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows)))

const assetRows = sources.map(([table, url, owned]) =>
  `SELECT '${table}' AS kind, rowid AS id, record_id, ${sqlPath} AS file, ${url} AS url, ${owned} AS owned
   FROM ${table}`).join(' UNION ALL ') + `
   UNION ALL SELECT 'f95_wishlist_artwork', rowid, 'wishlist:' || wishlist_id,
     ${sqlPath}, remote_url, 1 FROM f95_wishlist_artwork`

// Restrict this bulk job to HTTPS on the forum's own hosts, even on redirects.
function f95Url(value) {
  if (!value) return null
  try {
    const url = new URL(value, origin)
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        (url.hostname !== 'f95zone.to' && !url.hostname.endsWith('.f95zone.to'))) return null
    url.hash = ''
    return url.href
  } catch { return null }
}

const restrictedRequest = {
  timeout: 25000,
  maxContentLength: 32 * 1024 * 1024,
  maxRedirects: 3,
  beforeRedirect: (opts) => {
    if (!f95Url(opts.href)) throw new Error('Unexpected F95Zone redirect')
    // Do not forward credentials across hosts. The library already strips them
    // on untrusted redirects; strip explicitly even between F95 subdomains.
    for (const key of Object.keys(opts.headers)) {
      if (key.toLowerCase() === 'cookie') delete opts.headers[key]
    }
  },
}

// Only trust media in the refreshed title's first post, never a reply,
// an order/index guess, or a similarly named attachment from another title.
function threadArtwork(html, threadId) {
  const htmlTag = html.match(/<html\b([^>]*)>/i)
  const key = htmlTag && parseAttributes(htmlTag[1])['data-content-key']
  if (key !== `thread-${threadId}`) return null
  const body = firstPostBody(html, SITES.f95)
  if (body === null) return null
  const urls = new Map()
  let fullSizeLinkEnd = 0
  let parentAliases = null
  for (const { 1: tag, 2: attrText, index } of body.matchAll(/<(img|a)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const link = tag.toLowerCase() === 'a'
    const attrs = parseAttributes(attrText)
    if (link && !/\bjs-lbImage\b/.test(attrs.class || '')) continue
    const values = link ? [attrs.href] : [attrs['data-url'], attrs['data-src'], attrs.src]
    // Choose the actual artwork once, not both the lazy placeholder and image.
    const candidates = values.map(value => f95Url(value?.replace(/&amp;/gi, '&'))).filter(value => {
      if (!value) return false
      const parsed = new URL(value)
      return parsed.hostname === 'attachments.f95zone.to' || /^\/attachments\//i.test(parsed.pathname)
    })
    const [url] = candidates
    if (!url) continue
    if (!link && parentAliases && index < fullSizeLinkEnd) {
      parentAliases.add(url)
      continue
    }
    if (!urls.has(url)) urls.set(url, new Set())
    urls.get(url).add(url)
    // A lightbox link wraps a thumbnail of the same artwork. Don't import both.
    if (link) {
      const close = /<\/a\s*>/gi
      close.lastIndex = index
      fullSizeLinkEnd = close.exec(body)?.index ?? 0
      parentAliases = urls.get(url)
    }
  }
  return urls
}

// Reuse the normal browser session for a manually requested repair. A bulk
// run may present one provider verification window; user cancellation or a
// second challenge stops the run rather than prompting for each title.
function createArtworkThreadRefresh(onVerification, fetchThread = (...args) =>
  require('../ipc/updateLinks').fetchThreadHtml(...args)) {
  let prepared = false
  let verificationUsed = false
  return async (threadId) => {
    const seedSession = !prepared
    prepared = true
    const { html } = await fetchThread(threadId, {
      refreshCookies: false,
      seedSession,
      requestTimeoutMs: 25000,
      challengeOnly: true,
      allowVerificationWindow: !verificationUsed,
      onVerification: () => {
        verificationUsed = true
        onVerification()
      },
    })
    const attrs = html.match(/<html\b([^>]*)>/i)?.[1]
    if (attrs && parseAttributes(attrs)['data-logged-in'] === 'false') {
      throw Object.assign(new Error('F95Zone returned a signed-out page'), { code: 'NO_SESSION' })
    }
    return threadArtwork(html, threadId)
  }
}

// The AVIF request is unconditional: a 304 against a prior WebP negotiation
// says nothing about whether the origin can now serve AVIF.
async function fetchArtwork(url) {
  const result = await conditionalFetchImage(url, {
    extraHeaders: withMediaAuthHeaders(url, {}),
    requestOptions: restrictedRequest,
  })
  if (result.rateLimited) throw Object.assign(new Error('F95Zone is busy'), { status: result.status })
  return result.bytes
}

// Wishlist has its own identities; do not fabricate a Library game to store art.
function imageFolder(recordId) {
  if (/^\d+$/.test(String(recordId))) return `data/images/${recordId}`
  const id = /^wishlist:(\d+)$/.exec(String(recordId))?.[1]
  return id ? `data/images/wishlist_${id}` : null
}

const scanMaxAgeMs = 24 * 60 * 60 * 1000
const scanFingerprint = stat => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')

// The snapshot contains only relative paths, file fingerprints and format results.
// Missing, old or malformed state is a normal cache miss; repair is independent.
async function readFormatScan(file, started) {
  try {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) return null
    const snapshot = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!Number.isFinite(snapshot.scannedAt) || snapshot.scannedAt > started ||
        started - snapshot.scannedAt >= scanMaxAgeMs ||
        !snapshot.files || typeof snapshot.files !== 'object' || Array.isArray(snapshot.files)) return null
    return snapshot
  } catch { return null }
}

// A failed write must not lose the last usable snapshot or prevent a repair.
async function saveFormatScan(file, scannedAt, files) {
  const staged = `${file}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(staged, JSON.stringify({ scannedAt, files }), { flag: 'wx', mode: 0o600 })
    await fs.rename(staged, file)
  } catch { /* best-effort cache */ }
  finally { await fs.unlink(staged).catch(() => {}) }
}

// Ignore arbitrary paths and symlinked artwork. Only reuse a cached format if
// the same managed file is still present; new/modified files need a real probe.
async function localArtwork(base, row, prior) {
  const folder = imageFolder(row.record_id)
  if (!folder || path.posix.dirname(row.file) !== folder ||
      !/^[\w-]+\.(?:jpe?g|png|webp|avif|gif)$/i.test(path.posix.basename(row.file)) ||
      /_animated\./i.test(row.file)) return null
  const file = path.join(base, row.file)
  try {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || path.normalize(await fs.realpath(file)) !== file) return null
    const fingerprint = scanFingerprint(stat)
    const cached = prior?.files[row.file]
    if (cached?.fingerprint === fingerprint && (typeof cached.format === 'string' || cached.format === null)) {
      return { file, stat, fingerprint, format: cached.format, reused: true }
    }
    const meta = await sharp(file).metadata().catch(() => null)
    // Unsupported/corrupt files are not treated as known re-encode candidates.
    const detected = compressedFormatOf(meta)
    const format = detected === 'gif' || !(meta?.pages > 1) ? detected || null : null
    return { file, stat, fingerprint, format }
  } catch { return null }
}

const unchanged = async ({ file, stat }) => {
  const current = await fs.lstat(file).catch(() => null)
  return current?.isFile() && scanFingerprint(current) === scanFingerprint(stat)
}

// Stage on the same volume and install without overwriting any existing file.
// Keep the original through validation and a successful DB commit.
async function replaceArtwork(db, base, asset, bytes, meta) {
  const { row, local, url } = asset
  const suffix = /\.avif$/i.test(row.file) ? `_repair_${randomUUID()}.avif` : '.avif'
  const relative = row.file.replace(/\.[^.]+$/, suffix)
  const destination = path.join(base, relative)
  const staged = `${destination}.${randomUUID()}.tmp`
  let installed = false
  try {
    await fs.writeFile(staged, bytes, { flag: 'wx' })
    await withDbTransaction('f95ArtworkRepair', db, async (run) => {
      const references = await all(db, `SELECT * FROM (${assetRows}) WHERE file = ? COLLATE NOCASE`, [row.file])
      if (!references.length || !await unchanged(local) ||
          references.some(ref => !ref.owned || ref.record_id !== row.record_id || f95Url(ref.url) !== url)) {
        throw new Error('Artwork changed during repair')
      }
      await fs.link(staged, destination)
      installed = true
      for (const ref of references) {
        if (ref.kind === 'media_assets') {
          await run('UPDATE media_assets SET path = ?, width = ?, height = ? WHERE rowid = ?',
            [relative, meta.width, meta.height, ref.id])
        } else {
          await run(`UPDATE ${ref.kind} SET path = ? WHERE rowid = ?`, [relative, ref.id])
        }
      }
    })
  } catch (err) {
    if (installed) await fs.unlink(destination).catch(() => {})
    throw err
  } finally {
    await fs.unlink(staged).catch(() => {})
  }
  // A racing writer or locked file can leave an extra copy, never a lost one.
  try {
    const refs = await all(db, `SELECT 1 FROM (${assetRows}) WHERE file = ? COLLATE NOCASE LIMIT 1`, [row.file])
    if (!refs.length && await unchanged(local)) await fs.unlink(local.file)
    else return false
    return true
  } catch { return false }
}

const longEdge = ({ width, height }) => Math.max(width, height)
const shortEdge = ({ width, height }) => Math.min(width, height)

const originalExtensions = { avif: 'avif', jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif' }

// Append newly discovered art without taking over numbered previews or replacing
// covers. Its URL is the same stable key used by normal preview sort/dedupe.
async function appendArtwork(db, base, recordId, url, bytes, ext) {
  const key = createHash('sha256').update(url).digest('hex')
  const relative = `${imageFolder(recordId)}/preview_f95_live_${key}_pr.${ext}`
  const file = path.join(base, relative)
  const dir = path.dirname(file)
  const staged = `${file}.${randomUUID()}.tmp`
  let installed = false
  try {
    await fs.mkdir(dir, { recursive: true })
    if (await fs.realpath(dir) !== dir) return false
    await fs.writeFile(staged, bytes, { flag: 'wx' })
    return await withDbTransaction('f95ArtworkAppend', db, async (run) => {
      const current = await all(db, `SELECT 1 FROM (${assetRows}) WHERE record_id = ? AND url = ? LIMIT 1`,
        [recordId, url])
      if (current.length) return false
      await fs.link(staged, file)
      installed = true
      const wishlistId = /^wishlist:(\d+)$/.exec(String(recordId))?.[1]
      const alive = wishlistId
        ? await all(db, 'SELECT 1 FROM wishlist_entries WHERE wishlist_id = ?', [Number(wishlistId)])
        : await all(db, 'SELECT 1 FROM games WHERE record_id = ?', [recordId])
      if (!alive.length) throw new Error('Title removed during repair')
      if (wishlistId) {
        await run('INSERT INTO f95_wishlist_artwork (wishlist_id, path, remote_url) VALUES (?, ?, ?)',
          [Number(wishlistId), relative, url])
      } else {
        await run('INSERT INTO previews (record_id, path, remote_url, is_custom) VALUES (?, ?, ?, 0)',
          [recordId, relative, url])
      }
      return true
    })
  } catch (err) {
    if (installed) await fs.unlink(file).catch(() => {})
    throw err
  } finally {
    await fs.unlink(staged).catch(() => {})
  }
}

// Start from Library and Wishlist records, never the Browse catalog.
// Installed versions and Favorite state do not affect eligibility.
async function processF95Artwork({ db, base, repair, onProgress = () => {}, onChanged = () => {},
  refresh, download = fetchArtwork, pace = () => wait(1500), now = Date.now }) {
  const root = await fs.realpath(base)
  const cachePath = path.join(root, 'data', 'f95-format-scan-v1.json')
  const started = now()
  const prior = repair ? await readFormatScan(cachePath, started) : null
  const files = Object.create(null)
  const titles = await all(db, `SELECT g.record_id,
      COALESCE((SELECT f95_id FROM f95_zone_mappings WHERE record_id = g.record_id),
        (SELECT f95_id FROM f95_zone_data JOIN atlas_mappings USING (atlas_id)
          WHERE record_id = g.record_id ORDER BY f95_id LIMIT 1)) AS thread_id
    FROM games g WHERE thread_id IS NOT NULL
    UNION ALL SELECT 'wishlist:' || wishlist_id,
      COALESCE(w.f95_id, (SELECT f95_id FROM f95_zone_data WHERE atlas_id = w.atlas_id ORDER BY f95_id LIMIT 1))
    FROM wishlist_entries w WHERE w.f95_id IS NOT NULL OR EXISTS
      (SELECT 1 FROM f95_zone_data WHERE atlas_id = w.atlas_id)
    ORDER BY 1`)
  const byTitle = new Map(titles.map(row => [row.record_id, { threadId: row.thread_id, assets: [], known: new Set(), originals: new Set(), savedFiles: [] }]))
  const rows = await all(db, `SELECT * FROM (${assetRows})
    WHERE owned AND lower(url) LIKE 'https://%f95zone.to/%'
    ORDER BY record_id, file`)
  const report = { checked: 0, avif: 0, candidates: 0, titles: titles.length, refreshed: 0,
    replaced: 0, kept: 0, added: 0, cleanup: 0, reused: 0, skippedLowResolution: 0, limited: false, blocked: false, stopReason: null }
  const seen = new Set()
  const scanProgress = (processed) => onProgress({
    phase: 'scan', processed, total: rows.length,
    ...(prior ? { reusing: true } : {}),
  })
  scanProgress(0)
  for (const [i, row] of rows.entries()) {
    // Count examined rows (including skipped duplicates) and batch IPC updates.
    if (i && i % 25 === 0) scanProgress(i)
    const url = f95Url(row.url)
    const title = byTitle.get(row.record_id)
    if (!url || !title) continue
    for (const key of f95ArtworkKeys(url)) title.known.add(key)
    if (seen.has(row.file)) continue
    seen.add(row.file)
    const local = await localArtwork(root, row, prior)
    if (!local) continue
    files[row.file] = { fingerprint: local.fingerprint, format: local.format }
    if (!local.format) continue
    report.checked++
    if (local.reused) report.reused++
    title.savedFiles.push(local)
    if ((local.format === 'avif' && /\.avif$/i.test(row.file)) || (local.format === 'gif' && /\.gif$/i.test(row.file))) {
      if (local.format === 'avif') report.avif++
      for (const key of f95ArtworkKeys(url)) title.originals.add(key)
      continue
    }
    title.assets.push({ row, local, url })
    report.candidates++
  }
  scanProgress(rows.length)
  // Preserve the previous scan time when reusing any snapshot so retries
  // cannot keep old detections fresh indefinitely. Save before network access.
  await saveFormatScan(cachePath, prior?.scannedAt ?? started, files)
  if (!repair) return report

  let processed = 0
  const refreshedThreads = new Map()
  const refreshThread = refresh || createArtworkThreadRefresh(() => {
    onProgress({ phase: 'refresh', processed, total: report.titles, waitingForVerification: true })
  })
  for (const [recordId, { threadId, assets, known, originals, savedFiles }] of byTitle) {
    if (report.limited || report.blocked) break
    onProgress({ phase: 'refresh', processed, total: report.titles })
    let urls
    try {
      if (/^\d+$/.test(String(threadId))) {
        const key = String(threadId)
        if (!refreshedThreads.has(key)) {
          await pace()
          refreshedThreads.set(key, null)
          refreshedThreads.set(key, await refreshThread(key))
        }
        urls = refreshedThreads.get(key)
        if (urls) report.refreshed++
      }
    } catch (err) {
      const status = err.status ?? err.response?.status
      report.limited = [429, 503].includes(status)
      if (err.code === 'NO_SESSION' || status === 401) report.stopReason = 'signed-out'
      else if (err.code === 'CANCELED') report.stopReason = 'canceled'
      else if (err.code === 'TIMEOUT' || err.name === 'TimeoutError' || err.code === 'ABORT_ERR') report.stopReason = 'timeout'
      else if (err.blocked === true || err.code === 'VERIFICATION_REQUIRED') report.stopReason = 'verification'
      report.blocked = report.stopReason !== null
      if (report.blocked) report.stoppedAtThread = String(threadId)
    }
    let changed = false
    const byKey = new Map()
    for (const asset of assets) {
      for (const key of new Set(f95ArtworkKeys(asset.url))) {
        if (!byKey.has(key)) byKey.set(key, [])
        byKey.get(key).push(asset)
      }
    }
    const groups = urls instanceof Map ? [...urls] : [...(urls || [])].map(url => [url, [url]])
    const queued = new Set()
    const pending = []
    for (const [url, aliases] of groups) {
      if (!f95Url(url)) continue
      const keys = [...new Set([...aliases].flatMap(f95ArtworkKeys))]
      if (keys.some(key => originals.has(key) || queued.has(key))) continue
      const matches = [...new Set(keys.flatMap(key => byKey.get(key) || []))]
      if (!matches.length && keys.some(key => known.has(key))) continue
      for (const key of keys) queued.add(key)
      pending.push({ url, matches })
    }
    let savedHashes
    for (const [i, { url, matches }] of pending.entries()) {
      if (report.limited) break
      onProgress({ phase: 'refresh', processed, total: report.titles, image: i + 1, imagesTotal: pending.length })
      let bytes, meta, ext
      try {
        await pace()
        bytes = await download(url)
        if (!bytes) continue
        const image = sharp(bytes, { limitInputPixels: 32 * 1024 * 1024, failOn: 'warning' })
        meta = await image.metadata()
        ext = originalExtensions[compressedFormatOf(meta)]
        if (!ext || (matches.length && (ext !== 'avif' || meta.pages > 1))) continue
        if (longEdge(meta) < 160 || shortEdge(meta) < 90) {
          report.skippedLowResolution++
          continue
        }
        await image.stats() // Decode pixels, not just an otherwise valid header.
      } catch (err) {
        report.limited = [429, 503].includes(err.status ?? err.response?.status)
        continue
      }
      if (!matches.length) {
        try {
          // Different URLs can still serve exactly the saved original. Read
          // files once per title, and only for an attachment with no URL match.
          if (!savedHashes) {
            savedHashes = new Set()
            for (const local of savedFiles) {
              if (local.stat.size > 32 * 1024 * 1024 || !await unchanged(local)) continue
              const saved = await fs.readFile(local.file).catch(() => null)
              if (saved) savedHashes.add(createHash('sha256').update(saved).digest('hex'))
            }
          }
          const hash = createHash('sha256').update(bytes).digest('hex')
          if (savedHashes.has(hash)) continue
          if (await appendArtwork(db, root, recordId, url, bytes, ext)) {
            savedHashes.add(hash)
            report.added++
            changed = true
          }
        } catch { /* No existing file was touched. */ }
      }
      for (const asset of matches) {
        try {
          const current = await sharp(asset.local.file).metadata()
          if (longEdge(meta) < longEdge(current) || shortEdge(meta) < shortEdge(current)) {
            report.skippedLowResolution++
            continue
          }
          const removed = await replaceArtwork(db, root, asset, bytes, meta)
          report.replaced++
          if (!removed) report.cleanup++
          changed = true
        } catch { /* A bad path, collision or failed write leaves the original alone. */ }
      }
    }
    if (groups.length && !report.limited && !report.blocked) {
      const json = JSON.stringify(groups.map(([, aliases]) => [...aliases]))
      const orderChanged = await withDbTransaction('f95ArtworkOrder', db, async run => {
        const key = String(recordId)
        const [previous] = await all(db, 'SELECT groups_json FROM f95_artwork_order WHERE record_key = ?', [key])
        if (previous?.groups_json === json) return false
        await run('INSERT OR REPLACE INTO f95_artwork_order (record_key, groups_json) VALUES (?, ?)', [key, json])
        return true
      })
      changed ||= orderChanged
    }
    if (changed) onChanged(recordId)
    if (report.limited || report.blocked) break
    processed++
  }
  onProgress({ phase: 'refresh', processed, total: report.titles })
  report.kept = report.candidates - report.replaced
  return report
}

// Resolve cached Wishlist assets only for records actually returned by Wishlist.
async function withWishlistArtwork(db, base, entries) {
  const files = await all(db, `SELECT a.*, o.groups_json FROM f95_wishlist_artwork a
    JOIN wishlist_entries w USING (wishlist_id)
    LEFT JOIN f95_artwork_order o ON o.record_key = 'wishlist:' || a.wishlist_id ORDER BY a.rowid`)
  const byId = new Map(entries.map(entry => [entry.wishlist_id, []]))
  const orders = new Map()
  for (const file of files) {
    const list = byId.get(file.wishlist_id)
    const folder = imageFolder(`wishlist:${file.wishlist_id}`)
    if (!list || path.posix.dirname(file.path) !== folder) continue
    const absolute = path.join(base, file.path)
    if (!(await fs.lstat(absolute).catch(() => null))?.isFile()) continue
    if (file.groups_json) orders.set(file.wishlist_id, file.groups_json)
    list.push({ remoteUrl: file.remote_url, url: `atlas-media://local/${encodeURIComponent(absolute)}` })
  }
  return entries.map(entry => {
    const saved = byId.get(entry.wishlist_id)
    if (!saved?.length) return entry
    const banner = saved.find(asset => asset.remoteUrl === f95Url(entry.banner_url))
    return {
      ...entry,
      ...(banner ? { banner_url: banner.url, banner_source: 'local' } : {}),
      saved_wishlist_artwork: orderF95Artwork(saved, orders.get(entry.wishlist_id)),
    }
  })
}

module.exports = { processF95Artwork, threadArtwork, withWishlistArtwork, createArtworkThreadRefresh }
