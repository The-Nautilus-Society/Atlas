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

// Choose only useful enlargements over natural flow: independent neighboring
// height is a budget, not a target that may be expanded by the previews.
export function adaptivePreviewColumns({ width, height, count, cap, gap = 12 }) {
  if (!(width > 0 && height > 0 && count > 1)) return null
  const natural = Math.max(1, Math.min(count, cap ? Math.floor((width + gap) / (Math.round(cap * 0.75) + gap)) : 4))
  const geometry = columns => {
    const tileWidth = Math.min(cap || Infinity, (width - gap * (columns - 1)) / columns)
    const rows = Math.ceil(count / columns)
    return { tileWidth, height: rows * tileWidth * 9 / 16 + (rows - 1) * gap }
  }
  const baseline = geometry(natural)
  // Don't shrink a naturally taller gallery or add a scrollbar just to fill
  // a little spare height. Favor complete rows for comparably good fits.
  let best = null
  for (let columns = natural - 1; columns >= 1; columns--) {
    const candidate = geometry(columns)
    if (candidate.height > height - 1 || candidate.height <= baseline.height + gap || candidate.tileWidth <= geometry(columns + 1).tileWidth + 1) continue
    const score = candidate.height - (count % columns ? Math.min(24, candidate.tileWidth * 0.05) : 0)
    if (!best || score > best.score) best = { columns, score }
  }
  return best?.columns ?? null
}
