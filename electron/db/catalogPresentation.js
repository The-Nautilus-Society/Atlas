'use strict'

// Catalog identity and actual install state belong to the catalog query. Only
// copy display fields from the exact linked local record; never version paths.
const linkedRecordId = row => Number(row?.localRecordId ?? row?.local_record_id ?? row?.installedRecordId) || null
const linkedBrowseRecordIds = rows => [...new Set(rows.map(linkedRecordId).filter(id => Number.isSafeInteger(id) && id > 0))]
const mergeBrowsePresentation = (rows, localRows) => {
  const byRecord = new Map(localRows.map(row => [Number(row.record_id), row]))
  return rows.map(row => {
    const local = byRecord.get(linkedRecordId(row))
    if (!local) return row
    const presentation = {
      ...row,
      hasLocalBannerData: true,
      isFavorite: local.isFavorite === true || local.is_favorite === 1,
      personalRatingOverall: local.personalRatingOverall,
      personalRatingUpdatedAt: local.personalRatingUpdatedAt,
      totalPlaytime: local.totalPlaytime ?? local.total_playtime,
      lastPlayed: local.lastPlayed ?? local.last_played_r,
      playstate: local.playstate,
      effectivePlaystate: local.effectivePlaystate,
    }
    // Only explicitly verified local artwork takes priority over catalog
    // candidates. The atlas-media protocol still checks entitlement on reads.
    if (local.localBannerVerified && local.banner_url) {
      presentation.banner_url = local.banner_url
      presentation.banner_source = local.banner_source
      presentation.banner_candidates = [...new Set([local.banner_url, ...(row.banner_candidates || []), row.banner_url].filter(Boolean))]
    }
    return presentation
  })
}
module.exports = { linkedBrowseRecordIds, mergeBrowsePresentation }
