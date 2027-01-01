import { normalizeGameForRenderer } from './gameDisplay.js'

// Identity is tied to the originating row, even if Browse opens its mapped
// local record in the detail page. Do not use the hydrated record's ID later.
export const detailGalleryKey = game => game?.catalogKey || (game?.record_id == null ? null : String(game.record_id))

// Keep the originating sparse array and query, not whichever gallery happens
// to be current after a title is changed or the main process refreshes it.
export function createDetailGallery(rows, game, query = null) {
  const key = detailGalleryKey(game)
  const index = key == null ? -1 : rows.findIndex(row => detailGalleryKey(row) === key)
  return index < 0 ? null : { rows, index, game, query, total: rows.length }
}

// Read an unloaded neighbor with a known anchor in the same query. If the
// source changed underneath the detail view, don't guess which row came next.
export async function loadDetailNeighbor(session, direction, fetchPage) {
  const index = session.index + direction
  if (![1, -1].includes(direction) || index < 0 || index >= session.total) return null
  if (session.rows[index]) return { ...session, index, game: session.rows[index] }
  if (!session.query || !fetchPage) return null
  const offset = direction > 0 ? session.index : Math.max(0, session.index - 49)
  const result = await fetchPage({ ...session.query, offset, limit: 50, includeTotal: false })
  const rows = (Array.isArray(result) ? result : result?.games || []).map(normalizeGameForRenderer)
  if (detailGalleryKey(rows[session.index - offset]) !== detailGalleryKey(session.game)) return null
  const next = session.rows.slice()
  rows.forEach((row, i) => {
    const at = offset + i
    if (row && at < next.length && !next[at]) next[at] = { ...row, isCatalogEntry: true, isMetadataOnly: true }
  })
  if (!next[index]) return null
  return { ...session, rows: next, index, game: next[index] }
}

// Arrow keys still belong to forms, media, focusable editing widgets, and
// overlays (including the screenshot lightbox). Ignore modified shortcuts.
export function detailKeyDirection(event, { blocked = false } = {}) {
  if (blocked || event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      event.target?.isContentEditable || event.target?.closest?.('input, textarea, select, [contenteditable], video, audio, [role="slider"], [role="combobox"], [role="menu"], [role="listbox"], [role="dialog"]')) return 0
  return event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
}

// Rank a small window of catalog keys at a time. The active card is hydrated
// from live data; queued keys are not cached metadata, and no action uses a
// changing absolute offset when a wishlist/blacklist shrinks the result set.
export function createDiscoverySession(query, recommendedOrder = false, recommendationPreset = null, mode = 'discovery', standalone = false) {
  return { mode, standalone, eventSession: crypto.randomUUID(), recommendedOrder, recommendationPreset, kind: 'discovery', query, seen: new Set(), unavailable: new Set(),
    queue: [], ranked: false, game: null, index: 0, total: 0, ...(mode==='cleanup'?{cleanupDeleteArtwork:false}:{}) }
}

// Local records keep their own identity, never a fake catalog card.
const queueKey = (session, row) => session.mode === 'play' || session.mode === 'cleanup'
  ? (row?.record_id == null ? null : String(row.record_id)) : row?.catalogKey

export const queueEventContext = session => session?.game ? {
  sessionId:session.eventSession,mode:session.mode || 'discovery',
  preset:session.recommendationPreset || 'browse',
  titleKey:session.mode === 'play' || session.mode === 'cleanup' ? 'local:'+queueKey(session,session.game) : queueKey(session,session.game),
} : null

export async function loadDiscoveryStep(session, fetchPage) {
  let queue = session.queue.filter(key => !session.seen.has(key))
  const unavailable = new Set(session.unavailable)
  let ranked = session.ranked
  let total = session.total
  const complete = row => ({ ...session, queue, unavailable, ranked, busy: false, advancePending: false,
    game: row ? { ...normalizeGameForRenderer(row), ...(session.mode === 'play' || session.mode === 'cleanup' ? {} : {isCatalogEntry: true, isMetadataOnly: true}) } : null,
    index: session.seen.size, total })
  const rowsOf = result => Array.isArray(result) ? result : result?.games || []

  while (true) {
    if (!queue.length) {
      const result = await fetchPage({ ...session.query, offset: 0, limit: 50, includeTotal: true,
        options: { discoveryQueue: true, discoveryExcludedKeys: [...session.seen, ...unavailable],
          recommendedOrder: session.recommendedOrder, ...(session.recommendationPreset ? {recommendationPreset:session.recommendationPreset} : {}), refreshAffinity: !ranked } })
      ranked = true
      const rows = rowsOf(result)
      // A cold catalog index still uses the original Browse-order fallback.
      const candidates = Array.isArray(result?.candidateKeys) ? result.candidateKeys : rows.map(game => queueKey(session,game))
      queue = [...new Set(candidates)].filter(key => key && !session.seen.has(key) && !unavailable.has(key))
      total = session.seen.size + (Number(result?.total) || queue.length)
      if (!queue.length) return complete(null)
      // The index path already hydrated the first candidate against live data
      // in this request. Never re-use the other cards from a fallback page.
      const first = rows.find(game => queueKey(session,game) === queue[0])
      if (first) {
        queue.shift()
        return complete(first)
      }
    }

    // A title may have been acquired, wishlisted, blacklisted, removed or
    // filtered out while a previous card was open. Recheck only this key.
    const key = queue.shift()
    const result = await fetchPage({ ...session.query, offset: 0, limit: 50, includeTotal: false,
      options: { hydrateKeys: [key] } })
    const row = rowsOf(result).find(game => queueKey(session,game) === key)
    if (row) return complete(row)
    unavailable.add(key)
    total = Math.max(session.seen.size, total - 1)
  }
}

// Re-evaluate the actual current title with all of the original filters,
// including provider access and acquisition, before a persistent decision.
export async function discoveryCandidateEligible(session, fetchPage) {
  const key = queueKey(session,session.game)
  if (!key) return false
  const result = await fetchPage({ ...session.query, offset: 0, limit: 50, includeTotal: false,
    options: { hydrateKeys: [key] } })
  return (Array.isArray(result) ? result : result?.games || []).some(game => queueKey(session,game) === key)
}
