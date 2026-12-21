'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const dbModule = require('./index')
const { getRemotePreviewUrls, getAllDownloadableAssetUrlsForRecord } = require('./media')
const { getGogIDbyRecord } = require('./gog')
const { isArchiveArtworkUrl } = require('../imageUtils')

const supported = new Set(['f95', 'steam', 'gog', 'lewdcorner'])

// An absent or empty preference preserves the existing source-priority path.
function archiveArtworkSources(config) {
  const raw = config?.Metadata?.archiveArtworkSources
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',')
  return [...new Set(list.map(value => String(value).trim().toLowerCase()).filter(value => supported.has(value)))]
}

const getRows = (sql, params = []) => new Promise((resolve, reject) =>
  dbModule.db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || [])))

// Archive paths are stable for a URL, not its position in a rotating gallery.
function collectArchiveArtwork(sources, assets, screenshots, alreadyLocal = []) {
  const selected = new Set(sources)
  const claimed = new Set(alreadyLocal.map(value => String(value || '').trim()))
  const entries = [
    ...screenshots.map(item => ({ ...item, assetType: `${item.source}_preview`, targetKind: 'preview' })),
    ...assets,
  ]
  const out = []
  for (const item of entries) {
    const url = String(item.url || '').trim()
    if (!selected.has(item.source) || !isArchiveArtworkUrl(item.source, url) || claimed.has(url)) continue
    claimed.add(url)
    const key = createHash('sha256').update(url).digest('hex')
    out.push({ ...item, url, archive: true, preferredFilename: `${item.source}_archive_${item.assetType}_${key}` })
  }
  return out
}

// Ignore stale database pointers to missing files so cleanup or a moved library
// can be recovered. Nothing already on disk is removed or rewritten here.
async function existingArtworkUrls(recordId, dataDir) {
  const rows = await getRows(
    `SELECT remote_url AS url, path FROM banners WHERE record_id = ?
     UNION ALL SELECT remote_url, path FROM previews WHERE record_id = ? AND is_custom = 0
     UNION ALL SELECT original_url, path FROM media_assets WHERE record_id = ?`,
    [recordId, recordId, recordId],
  )
  const root = path.dirname(dataDir)
  const prefix = `data/images/${recordId}/`
  const result = []
  for (const { url, path: relative } of rows) {
    const normalized = String(relative || '').replace(/\\/g, '/')
    if (!url || !normalized.startsWith(prefix) || normalized.slice(prefix.length).includes('/')) continue
    const stat = await fs.stat(path.join(root, normalized)).catch(() => null)
    if (stat?.isFile() && stat.size > 0) result.push(url)
  }
  return result
}

async function archiveArtworkForDownload({ recordId, dataDir, sources, claimed = [], coveredSources = [], blockedSources }) {
  const selected = (sources || []).filter(source => !blockedSources?.has(source))
  if (!selected.length) return []
  const coverSources = selected.filter(source => source !== 'gog' && !coveredSources.includes(source))
  const [screenshots, assets, existing, gogId] = await Promise.all([
    getRemotePreviewUrls(recordId, { allSourceEntries: true }),
    coverSources.length ? getAllDownloadableAssetUrlsForRecord(recordId, { archiveSources: coverSources }) : [],
    existingArtworkUrls(recordId, dataDir),
    selected.includes('gog') ? getGogIDbyRecord(recordId) : null,
  ])
  if (gogId) {
    const [gog] = await getRows('SELECT header, library_hero, library_capsule, logo FROM gog_data WHERE gog_id = ?', [gogId])
    for (const [type, column] of Object.entries({ header: 'header', hero: 'library_hero', cover: 'library_capsule', logo: 'logo' })) {
      if (gog?.[column]) assets.push({ source: 'gog', assetType: `gog_${type}`, url: gog[column] })
    }
  }
  return collectArchiveArtwork(selected, assets, screenshots, [...claimed, ...existing])
}

module.exports = { archiveArtworkSources, archiveArtworkForDownload, collectArchiveArtwork }
