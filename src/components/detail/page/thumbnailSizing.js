// Shared width caps for media previews and related-title banners.
export const THUMBNAIL_WIDTHS = [120, 160, 208, 280, 360, 480, 0]
export function normalizeThumbnailWidth(value, fallback = 208) {
  return value != null && THUMBNAIL_WIDTHS.includes(Number(value)) ? Number(value) : fallback
}
export function thumbnailGridColumns(cap, count) {
  return cap
    ? `repeat(auto-fit, minmax(min(100%, ${Math.round(cap * 0.75)}px), 1fr))`
    : `repeat(${Math.min(4, Math.max(1, count))}, minmax(0, 1fr))`
}
