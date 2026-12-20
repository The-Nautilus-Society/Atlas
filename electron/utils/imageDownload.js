'use strict'

const MAX_BYTES = 64 * 1024 * 1024

// IDs become a single directory component. Avoid coercing arrays or objects into paths.
const validRecordId = value =>
  (typeof value === 'string' || typeof value === 'number') && /^\d+$/.test(String(value))

// Check both declared and streamed size, since compressed or chunked responses
// can exceed their Content-Length. No bytes reach disk before image validation.
async function fetchImageBytes(url, request, progress) {
  if (typeof url !== 'string' || !['http:', 'https:'].includes(new URL(url).protocol)) {
    throw new Error('Only http and https URLs are supported')
  }
  const { data, headers } = await request(url, {
    responseType: 'stream', maxRedirects: 5, maxContentLength: MAX_BYTES, timeout: 30000,
  })
  const total = Number(headers?.['content-length']) || 0
  if (total > MAX_BYTES) {
    data.destroy()
    throw new Error('That image is too large (limit 64 MB)')
  }
  const chunks = []
  let length = 0
  for await (const chunk of data) {
    length += chunk.length
    if (length > MAX_BYTES) throw new Error('That image is too large (limit 64 MB)')
    chunks.push(chunk)
    progress?.(length, total)
  }
  const bytes = Buffer.concat(chunks, length)
  const meta = await require('sharp')(bytes).metadata().catch(() => null)
  const ext = { jpeg: '.jpg', png: '.png', gif: '.gif', webp: '.webp', heif: '.avif' }[meta?.format]
  if (!ext || !meta.width || !meta.height) throw new Error('Response is not a supported image')
  return { bytes, ext, total }
}

module.exports = { fetchImageBytes, validRecordId }
