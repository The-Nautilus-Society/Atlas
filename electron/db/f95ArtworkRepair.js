'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')
const { setTimeout: wait } = require('node:timers/promises')
const sharp = require('sharp')
const {gifToSmallerWebp}=require('../utils/animatedArtwork')
const { withDbTransaction, withWriteLock } = require('./writeLock')
const { f95ArtworkKeys, orderF95Artwork } = require('./mediaSources')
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

function f95CdnUrl(value) {
  const url = f95Url(value)
  return url && new URL(url).hostname === 'attachments.f95zone.to' ? url : null
}

const restrictedRequest = {
  timeout: 25000,
  maxContentLength: 32 * 1024 * 1024,
  maxRedirects: 3,
  beforeRedirect: (opts) => {
    if (!f95CdnUrl(opts.href)) throw new Error('Unexpected F95Zone artwork CDN redirect')
    // Do not forward credentials across hosts. The library already strips them
    // on untrusted redirects; strip explicitly even between F95 subdomains.
    for (const key of Object.keys(opts.headers)) {
      if (key.toLowerCase() === 'cookie') delete opts.headers[key]
    }
  },
}

// Use the same synced AtlasDB screenshots and banner links as the ordinary
// artwork refresh. The comma-separated screens column carries the catalog order.
async function catalogArtwork(db, threadId) {
  const [row] = await all(db, 'SELECT banner_url, screens FROM f95_zone_data WHERE f95_id = ?', [threadId])
  const screens = await all(db, 'SELECT screen_url FROM f95_zone_screens WHERE f95_id = ? ORDER BY rowid', [threadId])
  const bannerUrl = f95CdnUrl(row?.banner_url)
  const previewUrls = new Set([...String(row?.screens || '').split(','), ...screens.map(r => r.screen_url)]
    .map(value => f95CdnUrl(String(value || '').trim()))
    .filter(url => url && !/\.(mp4|webm|m4v|mpd)$/i.test(new URL(url).pathname)))
  const groups = new Map([...new Set([bannerUrl, ...previewUrls])].filter(Boolean).map(url => [url, [url]]))
  return groups.size ? { groups, bannerUrl, bannerOnly: previewUrls.has(bannerUrl) ? null : bannerUrl } : null
}

// The AVIF request is unconditional: a 304 against a prior WebP negotiation
// says nothing about whether the origin can now serve AVIF.
async function fetchArtwork(url, {signal}={}) {
  const result = await conditionalFetchImage(url, {
    extraHeaders: withMediaAuthHeaders(url, {}),
    requestOptions: {...restrictedRequest,signal},
  })
  if (result.rateLimited) throw Object.assign(new Error('F95Zone is busy'), { status: result.status })
  if (result.verificationRequired) {
    throw Object.assign(new Error('F95Zone requires verification for this image'), { code: 'VERIFICATION_REQUIRED' })
  }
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

// libvips may keep path-backed inputs open on Windows, even after metadata()
// resolves. Feed it bytes there so this job cannot hold its own old file open.
const maxBufferedArtworkBytes = 32 * 1024 * 1024
async function readLocalMetadata(file, size, platform = process.platform) {
  if (platform !== 'win32') return sharp(file).metadata()
  if (size > maxBufferedArtworkBytes) return null
  return sharp(await fs.readFile(file)).metadata()
}

// Ignore arbitrary paths and symlinked artwork. Only reuse a cached format if
// the same managed file is still present; new/modified files need a real probe.
async function localArtwork(base, row, prior) {
  const folder = imageFolder(row.record_id)
  if (!folder || path.posix.dirname(row.file) !== folder ||
      !/^[\w-]+\.(?:jpe?g|png|webp|avif|gif)$/i.test(path.posix.basename(row.file))) return null
  const file = path.join(base, row.file)
  try {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || path.normalize(await fs.realpath(file)) !== file) return null
    const fingerprint = scanFingerprint(stat)
    const cached = prior?.files[row.file]
    if (cached?.fingerprint === fingerprint && Number.isInteger(cached.pages) && (typeof cached.format === 'string' || cached.format === null)) {
      return { file, stat, fingerprint, format: cached.format,
        width: cached.width, height: cached.height, pages:cached.pages, reused: true }
    }
    const meta = await readLocalMetadata(file, stat.size).catch(() => null)
    // Unsupported/corrupt files are not treated as known re-encode candidates.
    const detected = compressedFormatOf(meta)
    const pages=Number(meta?.pages||1)
    const format = ['gif','webp'].includes(detected) || pages===1 ? detected || null : null
    return { file, stat, fingerprint, format, pages, width: meta?.width, height: meta?.pageHeight||meta?.height }
  } catch (err) {
    if (err.code === 'ENOENT' && await fs.realpath(path.dirname(file)).catch(() => null) === path.dirname(file)) {
      return { file, missing: true, pages:prior?.files[row.file]?.pages }
    }
    return null
  }
}

const unchanged = async ({ file, stat, missing }) => {
  try {
    const current = await fs.lstat(file)
    return !missing && current.isFile() && scanFingerprint(current) === scanFingerprint(stat)
  } catch (err) {
    return missing && err.code === 'ENOENT' && await fs.realpath(path.dirname(file)).catch(() => null) === path.dirname(file)
  }
}

// Stage on the same volume and install without overwriting any existing file.
// Keep the original through validation and a successful DB commit.
async function replaceArtwork(db, base, asset, bytes, meta, ext, signal) {
  const { row, local, url } = asset
  const suffix = !local.missing && path.extname(row.file).toLowerCase()===`.${ext}` ? `_repair_${randomUUID()}.${ext}` : `.${ext}`
  const relative = row.file.replace(/\.[^.]+$/, suffix)
  const destination = path.join(base, relative)
  const staged = `${destination}.${randomUUID()}.tmp`
  let installed = false
  try {
    signal?.throwIfAborted()
    await fs.writeFile(staged, bytes, { flag: 'wx' })
    await withDbTransaction('f95ArtworkRepair', db, async (run) => {
      const references = await all(db, `SELECT * FROM (${assetRows}) WHERE file = ? COLLATE NOCASE`, [row.file])
      if (!references.length || !await unchanged(local) ||
          references.some(ref => !ref.owned || ref.record_id !== row.record_id || f95Url(ref.url) !== url)) {
        throw new Error('Artwork changed during repair')
      }
      signal?.throwIfAborted()
      await fs.link(staged, destination)
      installed = true
      for (const ref of references) {
        if (ref.kind === 'media_assets') {
          await run('UPDATE media_assets SET path = ?, width = ?, height = ? WHERE rowid = ?',
            [relative, meta.width, meta.pageHeight||meta.height, ref.id])
        } else {
          await run(`UPDATE ${ref.kind} SET path = ? WHERE rowid = ?`, [relative, ref.id])
        }
      }
      signal?.throwIfAborted()
    })
  } catch (err) {
    if (installed) await fs.unlink(destination).catch(() => {})
    throw err
  } finally {
    await fs.unlink(staged).catch(() => {})
  }
  if (local.missing) return null
  if (signal?.aborted) return 'cancelled'
  // A racing writer or locked file can leave an extra copy, never a lost one.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await withWriteLock('f95ArtworkCleanup', async () => {
        const refs = await all(db, `SELECT 1 FROM (${assetRows}) WHERE file = ? COLLATE NOCASE LIMIT 1`, [row.file])
        if (refs.length) return 'referenced'
        if (!await unchanged(local)) return 'changed'
        if(signal?.aborted)return 'cancelled'
        await fs.unlink(local.file)
        return null
      })
    } catch (err) {
      if (err.code === 'ENOENT') return null
      if (attempt === 0 && ['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) await wait(150)
      else return /^[A-Z][A-Z0-9_]{1,30}$/.test(err.code || '') ? err.code : 'unknown'
    }
  }
}

const longEdge = ({ width, height, pageHeight }) => Math.max(width, pageHeight||height)
const shortEdge = ({ width, height, pageHeight }) => Math.min(width, pageHeight||height)

const originalExtensions = { avif: 'avif', jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif' }

// Append newly discovered art without taking over numbered previews or replacing
// covers. Its URL is the same stable key used by normal preview sort/dedupe.
async function appendArtwork(db, base, recordId, url, bytes, ext, signal) {
  const key = createHash('sha256').update(url).digest('hex')
  const relative = `${imageFolder(recordId)}/preview_f95_live_${key}_pr.${ext}`
  const file = path.join(base, relative)
  const dir = path.dirname(file)
  const staged = `${file}.${randomUUID()}.tmp`
  let installed = false
  try {
    await fs.mkdir(dir, { recursive: true })
    if (await fs.realpath(dir) !== dir) return false
    signal?.throwIfAborted()
    await fs.writeFile(staged, bytes, { flag: 'wx' })
    return await withDbTransaction('f95ArtworkAppend', db, async (run) => {
      const current = await all(db, `SELECT 1 FROM (${assetRows}) WHERE record_id = ? AND url = ? LIMIT 1`,
        [recordId, url])
      if (current.length) return false
      signal?.throwIfAborted()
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
      signal?.throwIfAborted()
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
  listArtwork = threadId => catalogArtwork(db, threadId), canDownloadArtwork = async () => false, download = fetchArtwork, signal, pace = () => wait(1500, undefined, {signal}), now = Date.now }) {
  const root = await fs.realpath(base)
  const cachePath = path.join(root, 'data', 'f95-format-scan-v1.json')
  const started = now()
  const prior = repair ? await readFormatScan(cachePath, started) : null
  const files = Object.create(null)
  const titles = await all(db, `SELECT g.record_id,
      COALESCE((SELECT f95_id FROM f95_zone_mappings JOIN f95_zone_data USING (f95_id) WHERE record_id = g.record_id),
        (SELECT f95_id FROM f95_zone_data JOIN atlas_mappings USING (atlas_id)
          WHERE record_id = g.record_id ORDER BY f95_id LIMIT 1)) AS thread_id
    FROM games g WHERE thread_id IS NOT NULL
    UNION ALL SELECT 'wishlist:' || wishlist_id,
      COALESCE(w.f95_id, (SELECT f95_id FROM f95_zone_data WHERE atlas_id = w.atlas_id ORDER BY f95_id LIMIT 1))
    FROM wishlist_entries w WHERE w.f95_id IS NOT NULL OR EXISTS
      (SELECT 1 FROM f95_zone_data WHERE atlas_id = w.atlas_id)
    ORDER BY 1`)
  const byTitle = new Map(titles.map(row => [row.record_id, { threadId: row.thread_id, assets: [], known: new Set(), originals: new Set(), savedFiles: [], localRepairs: [] }]))
  const rows = await all(db, `SELECT * FROM (${assetRows})
    WHERE owned AND lower(url) LIKE 'https://%f95zone.to/%'
    ORDER BY record_id, file`)
  const report = { checked: 0, avif: 0, candidates: 0, titles: titles.length, refreshed: 0,
    replaced: 0, restored: 0, kept: 0, added: 0, cleanup: 0, cleanupReasons: {}, reused: 0, noCatalogArtwork: 0, skippedLowResolution: 0, limited: false, blocked: false, stopReason: null, cancelled:false, renamedAvif:0, animatedWebp:0, gifCandidates:0, convertedGif:0, bytesSaved:0 }
  const stopped=()=>{if(signal?.aborted)report.cancelled=true;return report.cancelled}
  const seen = new Set()
  const scanProgress = (processed) => onProgress({
    phase: 'scan', processed, total: rows.length,
    ...(prior ? { reusing: true } : {}),
  })
  scanProgress(0)
  for (const [i, row] of rows.entries()) {
    if(stopped()){scanProgress(i);report.kept=report.candidates;return report}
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
    if (local.missing) {
      if (repair) title.assets.push({ row, local, url })
      continue
    }
    files[row.file] = { fingerprint: local.fingerprint, format: local.format,
      width: local.width, height: local.height, pages:local.pages }
    if (!local.format) continue
    report.checked++
    if (local.reused) report.reused++
    title.savedFiles.push(local)
    if(/_animated\./i.test(row.file)&&local.pages===1)continue
    if(local.format==='avif'||local.pages>1||local.format==='gif'){
      if(local.format==='avif'){
        report.avif++
        if(!/\.avif$/i.test(row.file)){title.localRepairs.push({row,local,url});report.candidates++}
      }else if(local.format==='gif'&&local.pages>1){
        title.localRepairs.push({row,local,url});report.candidates++;report.gifCandidates++
      }else if(local.format==='webp'&&local.pages>1)report.animatedWebp++
      for(const key of f95ArtworkKeys(url))title.originals.add(key)
      continue
    }
    // _animated files must never be flattened by the still AVIF upgrade.
    if(/_animated\./i.test(row.file))continue
    title.assets.push({ row, local, url })
    report.candidates++
  }
  if(stopped()){report.kept=report.candidates;return report}
  scanProgress(rows.length)
  // Preserve the previous scan time when reusing any snapshot so retries
  // cannot keep old detections fresh indefinitely. Save before network access.
  if(stopped()){report.kept=report.candidates;return report}
  await saveFormatScan(cachePath, prior?.scannedAt ?? started, files)
  if (!repair || stopped()) return report

  let processed = 0
  const refreshedThreads = new Map()
  for (const [recordId, { threadId, assets, known, originals, savedFiles, localRepairs }] of byTitle) {
    if (report.limited || report.blocked || stopped()) break
    onProgress({ phase: 'refresh', processed, total: report.titles })
    let changed = false
    const localHashes=new Set()
    // Correct mislabeled native AVIF bytes and convert eligible GIFs locally.
    // Never refetch these original assets, even when conversion is not useful.
    for(const [i,asset] of localRepairs.entries()){
      if(stopped())break
      onProgress({phase:'refresh',processed,total:report.titles,image:i+1,imagesTotal:localRepairs.length,localRepair:true})
      try{
        if(asset.local.stat.size>maxBufferedArtworkBytes||!await unchanged(asset.local))continue
        const bytes=await fs.readFile(asset.local.file)
        let output,meta,ext
        if(asset.local.format==='avif'){
          const image=sharp(bytes,{limitInputPixels:32*1024*1024,failOn:'warning'})
          meta=await image.metadata()
          if(compressedFormatOf(meta)!=='avif'||meta.pages>1)continue
          await image.stats()
          output=bytes;ext='avif'
        }else{
          const result=await gifToSmallerWebp(bytes,signal)
          if(!result)continue
          output=result.bytes;meta=result.meta;ext='webp'
        }
        if(stopped())break
        const leftover=await replaceArtwork(db,root,asset,output,meta,ext,signal)
        report.replaced++;changed=true
        localHashes.add(createHash('sha256').update(bytes).digest('hex'))
        localHashes.add(createHash('sha256').update(output).digest('hex'))
        if(ext==='avif')report.renamedAvif++
        else report.convertedGif++
        if(leftover){report.cleanup++;report.cleanupReasons[leftover]=(report.cleanupReasons[leftover]||0)+1}
        else report.bytesSaved+=Math.max(0,bytes.length-output.length)
      }catch{/* Original remains on any failed validation or transaction. */}
    }
    if(stopped()){if(changed)onChanged(recordId);break}
    let urls
    if (/^\d+$/.test(String(threadId))) {
      const key = String(threadId)
      if (!refreshedThreads.has(key)) refreshedThreads.set(key, await listArtwork(key))
      urls = refreshedThreads.get(key)
    }
    if ((urls?.groups || urls)?.size) report.refreshed++
    else report.noCatalogArtwork++
    const byKey = new Map()
    for (const asset of assets) {
      for (const key of new Set(f95ArtworkKeys(asset.url))) {
        if (!byKey.has(key)) byKey.set(key, [])
        byKey.get(key).push(asset)
      }
    }
    const source = urls?.groups || urls
    const groups = source instanceof Map ? [...source] : [...(source || [])].map(url => [url, [url]])
    const permitted = new Map()
    const permits = async (kind) => {
      if (!permitted.has(kind)) permitted.set(kind, await canDownloadArtwork({ recordId, threadId, kind }).catch(() => false))
      return permitted.get(kind)
    }
    const queued = new Set()
    const pending = []
    for (const [url, aliases] of groups) {
      if(stopped())break
      if (!f95CdnUrl(url)) continue
      const keys = [...new Set([...aliases].flatMap(f95ArtworkKeys))]
      if (keys.some(key => queued.has(key))) continue
      const alreadySaved = keys.some(key => originals.has(key))
      const candidates = [...new Set(keys.flatMap(key => byKey.get(key) || []))]
        .filter(asset => !alreadySaved || asset.local.missing)
      if (alreadySaved && !candidates.length) continue
      const matches = []
      for (const candidate of candidates) {
        const kind = candidate.row.kind === 'banners' || url === urls?.bannerUrl ? 'banner' : 'preview'
        if (!candidate.local.missing || await permits(kind)) matches.push(candidate)
      }
      if (!matches.length) {
        if (candidates.length) continue
        if (keys.some(key => known.has(key))) continue
        // A new cover is not a gallery preview. Repair its mapped files above,
        // but leave creating a new cover to Atlas's ordinary media refresh.
        if (url === urls?.bannerOnly) continue
        if (!await permits('preview')) continue
      }
      for (const key of keys) queued.add(key)
      pending.push({ url, matches })
    }
    let savedHashes
    for (const [i, { url, matches }] of pending.entries()) {
      if (report.limited || report.blocked || stopped()) break
      onProgress({ phase: 'refresh', processed, total: report.titles, image: i + 1, imagesTotal: pending.length })
      let bytes, meta, ext
      try {
        if(stopped())break
        await pace()
        if(stopped())break
        bytes = await (signal?download(url,{signal}):download(url))
        if(stopped())break
        if (!bytes) continue
        const image = sharp(bytes, { animated:true, limitInputPixels: 32 * 1024 * 1024, failOn: 'warning' })
        meta = await image.metadata()
        ext = originalExtensions[compressedFormatOf(meta)]
        if (!ext || (ext==='avif'&&meta.pages>1) || (matches.length && !matches.some(asset => asset.local.missing) &&
          (ext !== 'avif' || meta.pages > 1))) continue
        if (longEdge(meta) < 160 || shortEdge(meta) < 90) {
          report.skippedLowResolution++
          continue
        }
        if(meta.pages>1)await image.clone().raw().toBuffer()
        else await image.stats() // Decode pixels, not just an otherwise valid header.
        if(ext==='gif'&&meta.pages>1){
          const converted=await gifToSmallerWebp(bytes,signal)
          if(converted){bytes=converted.bytes;meta=converted.meta;ext='webp'}
        }
        if(stopped())break
      } catch (err) {
        if(stopped())break
        const status = err.status ?? err.response?.status
        report.limited = [429, 503].includes(status)
        if (status === 401 || err.code === 'VERIFICATION_REQUIRED' ||
            err.response?.headers?.['cf-mitigated'] === 'challenge') {
          report.blocked = true
          report.stopReason = status === 401 ? 'signed-out' : 'verification'
          report.stoppedAtThread = String(threadId)
        }
        continue
      }
      if (!matches.length) {
        try {
          // Different URLs can still serve exactly the saved original. Read
          // files once per title, and only for an attachment with no URL match.
          if (!savedHashes) {
            savedHashes = new Set(localHashes)
            for (const local of savedFiles) {
              if (local.stat.size > 32 * 1024 * 1024 || !await unchanged(local)) continue
              const saved = await fs.readFile(local.file).catch(() => null)
              if (saved) savedHashes.add(createHash('sha256').update(saved).digest('hex'))
            }
          }
          const hash = createHash('sha256').update(bytes).digest('hex')
          if (savedHashes.has(hash)) continue
          if (await appendArtwork(db, root, recordId, url, bytes, ext, signal)) {
            savedHashes.add(hash)
            report.added++
            changed = true
          }
        } catch { /* No existing file was touched. */ }
      }
      for (const asset of matches) {
        if(stopped())break
        try {
          if((/_animated\./i.test(asset.row.file)||asset.local.pages>1)&&(!(meta.pages>1)||!['gif','webp'].includes(ext)))continue
          if (!asset.local.missing) {
            if (ext !== 'avif' || meta.pages > 1) continue
            const local = asset.local
            const current = local.width > 0 && local.height > 0
              ? local : await readLocalMetadata(local.file, local.stat.size)
            if (!current?.width || !current?.height) continue
            if (longEdge(meta) < longEdge(current) || shortEdge(meta) < shortEdge(current)) {
              report.skippedLowResolution++
              continue
            }
          }
          const leftover = await replaceArtwork(db, root, asset, bytes, meta, ext, signal)
          if (asset.local.missing) report.restored++
          else report.replaced++
          if (leftover) {
            report.cleanup++
            report.cleanupReasons[leftover] = (report.cleanupReasons[leftover] || 0) + 1
          }
          changed = true
        } catch { /* A bad path, collision or failed write leaves the original alone. */ }
      }
    }
    if (groups.length && !report.limited && !report.blocked && !stopped()) {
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
    if (report.limited || report.blocked || stopped()) break
    processed++
  }
  onProgress({ phase: 'refresh', processed, total: report.titles })
  stopped()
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

module.exports = { processF95Artwork, withWishlistArtwork, readLocalMetadata }
