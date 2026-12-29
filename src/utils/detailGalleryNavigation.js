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
