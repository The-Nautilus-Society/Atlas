import { toMediaSrc } from '../../../utils/mediaSrc.js'
import { dedupePreviewsForDisplay, isVideoUrl } from './gameDetailUtils.js'

// Store trailers may be YouTube embeds rather than direct video files.
export function youtubeTrailerId(value) {
  try {
    const url = new URL(value)
    if (!['https:', 'http:'].includes(url.protocol)) return ''
    const id = url.hostname === 'youtu.be'
      ? url.pathname.split('/')[1]
      : ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com'].includes(url.hostname)
        ? (url.pathname.startsWith('/embed/') ? url.pathname.split('/')[2] : url.searchParams.get('v'))
        : null
    return /^[A-Za-z0-9_-]{6,}$/.test(id || '') ? id : ''
  } catch { return '' }
}

// One ordered, deduplicated set of media drives both tiles and the lightbox.
// Preserve video identities (Steam trailers may share a hash) and put a
// visible portrait cover last even if its exact URL was also in the previews.
export function buildPreviewMedia(previews, failedPreviews, coverSrc) {
  const videos = new Map()
  const images = []
  const coverUrl = coverSrc && toMediaSrc(coverSrc)
  for (const url of previews) {
    if (typeof url !== 'string' || !url.trim()) continue
    const youtubeId = youtubeTrailerId(url)
    if (youtubeId || isVideoUrl(url)) {
      const key = youtubeId ? 'youtube:' + youtubeId : url
      if (!videos.has(key)) videos.set(key, { url, type: 'video', youtubeId })
    } else if (toMediaSrc(url) !== coverUrl && !failedPreviews.has(url)) images.push(url)
  }
  return [
    ...videos.values(),
    ...dedupePreviewsForDisplay(images).map(({ url }) => ({ url, type: 'image' })),
    ...(coverUrl ? [{ url: coverUrl, type: 'cover' }] : []),
  ].map((entry, index) => ({ ...entry, index }))
}
