import { useLayoutEffect, useRef, useState } from 'react'
import useImageFallback from '../../../hooks/useImageFallback.js'
import SafeImage from '../../ui/SafeImage.jsx'
import { toMediaSrc } from '../../../utils/mediaSrc.js'
import { getSteamAppId, selectedSteamAppId, isGogGame, htmlToText } from './gameDetailUtils.js'

// A selected Steam season must not inherit another season's capsule. Only
// known provider IDs and stored artwork are eligible for a probe.
function coverCandidates(game = {}, selectedVersion) {
  const primaryAppId = getSteamAppId(game)
  const selectedAppId = String(selectedSteamAppId(selectedVersion) || '').trim()
  const seasonAppId = /^\d+$/.test(selectedAppId) ? selectedAppId : null
  const appid = seasonAppId || primaryAppId
  const useRecordArt = !seasonAppId || seasonAppId === String(primaryAppId)
  const gog = isGogGame(game)
  return [
    appid && useRecordArt && game.steam_library_capsule,
    seasonAppId && selectedVersion.steam_library_capsule,
    // Known record artwork precedes derived CDN URLs, but never crosses seasons.
    gog && useRecordArt && game.gog_library_capsule,
    useRecordArt && game.atlas_cover,
    appid && `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/library_600x900.jpg`,
  ].filter(Boolean)
}

// Candidate availability is useful for editor controls, but is not proof that
// any of these URLs actually serves an image.
export const hasCoverArt = (game, selectedVersion) => coverCandidates(game, selectedVersion).length > 0

// Resolve once for both the standalone panel and the combined preview gallery.
// While probing, never reserve a tall placeholder for a nonexistent cover.
export function useResolvedCoverArt(game, selectedVersion, enabled = true) {
  const candidates = enabled ? coverCandidates(game, selectedVersion) : []
  const { src, loading, failed } = useImageFallback(candidates)
  return !loading && !failed && src && candidates.some(candidate => toMediaSrc(candidate) === src) ? src : null
}

// Cap portrait sizes regardless of column width so text can breathe.
function CoverArtwork({ game, src, hideOnError = false, onError }) {
  return (
    <SafeImage
      src={src}
      alt={`${game.title || 'Game'} box art`}
      fallbackLabel="Box art unavailable"
      fallbackMode={hideOnError ? "hidden" : undefined}
      onError={onError}
      placeholderStyle={{ minHeight: 80 }}
      style={{ width: '100%', maxWidth: 200, maxHeight: 300, aspectRatio: '2 / 3', objectFit: 'contain', objectPosition: 'top', display: 'block', margin: '0 auto', borderRadius: 4 }}
    />
  )
}

// A standalone cover can live in any detail grid column.
export function ResolvedCoverPanel({ game = {}, src, hideHeading = false }) {
  const [failedSrc, setFailedSrc] = useState(null)
  if (!src || failedSrc === src) return null
  return (
    <section aria-label="Cover" className="bg-secondary border border-border p-2">
      {!hideHeading && <h2 className="mb-2 text-lg font-semibold">Cover</h2>}
      <CoverArtwork game={game} src={src} hideOnError onError={() => setFailedSrc(src)} />
    </section>
  )
}

export function CoverPanel({ game = {}, selectedVersion, hideHeading = false }) {
  const src = useResolvedCoverArt(game, selectedVersion)
  return <ResolvedCoverPanel game={game} src={src} hideHeading={hideHeading} />
}

// Actual wrapped height, not character count, decides whether a disclosure
// is needed in the current column.
function DescriptionText({ description, showFull = false }) {
  const text = useRef(null)
  const [expanded, setExpanded] = useState(false)
  const [canExpand, setCanExpand] = useState(false)
  useLayoutEffect(() => {
    const body = text.current
    if (!body || expanded || showFull) return
    const measure = () => setCanExpand(body.scrollHeight > body.clientHeight + 1)
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    observer?.observe(body)
    return () => observer?.disconnect()
  }, [description, expanded, showFull])
  if (!description) return <div className="text-xs text-muted">No description available</div>
  return (
    <>
      <div
        ref={text}
        style={{
          fontSize: 13,
          lineHeight: 1.55,
          color: 'var(--color-text)',
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
          ...(expanded || showFull ? {} : { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 5, overflow: 'hidden' }),
        }}
      >
        {description}
      </div>
      {!showFull && (canExpand || expanded) && (
        <button
          type="button"
          onClick={() => setExpanded(value => !value)}
          aria-expanded={expanded}
          className="mt-2 text-xs text-accent underline underline-offset-2 hover:text-text"
        >
          {expanded ? 'Show less' : 'Read more'}
        </button>
      )}
    </>
  )
}

// Standalone description preserves access to the complete overview.
export const hasDescription = (game = {}) => Boolean(htmlToText(game.overview))

export function DescriptionPanel({ game = {}, hideHeading = false, showFull = false }) {
  const description = htmlToText(game.overview)
  if (!description) return null
  return (
    <section aria-label="Description" className="bg-secondary border border-border p-2">
      {!hideHeading && <h2 className="mb-2 text-lg font-semibold">Description</h2>}
      <DescriptionText description={description} showFull={showFull} />
    </section>
  )
}

// Keep the legacy About composition compatible while the separate panels can
// be placed independently.
export default function InfoPanel({ game, selectedVersion, latestVersion, isUpdateAvailable }) {
  const { src: capsuleUrl, failed: capsuleFailed } = useImageFallback(coverCandidates(game, selectedVersion))
  const showCapsule = capsuleUrl && !capsuleFailed

  const description = htmlToText(game.overview)
  const threadId = String(game.f95_id || game.f95Id || '')
  const hasThread = /^[1-9]\d*$/.test(threadId)
  // Nothing to show -> render nothing (keeps the page tight for sparse records).
  if (!showCapsule && !description && !hasThread && !isUpdateAvailable) return null

  return (
    <div className="mx-6 mt-4 bg-secondary border border-border" style={{ padding: '20px 24px' }}>
      {isUpdateAvailable && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, marginBottom: 16, padding: '8px 12px', background: 'color-mix(in srgb, var(--color-detail-accent) 15%, transparent)', border: '1px solid color-mix(in srgb, var(--color-detail-accent) 30%, transparent)', borderRadius: 2 }}>
          <i className="fas fa-arrow-circle-up" style={{ color: 'var(--color-detail-accent)' }}></i>
          <span style={{ color: 'var(--color-detail-accent-text)' }}>Update available &mdash; {latestVersion}</span>
        </div>
      )}

      <div style={{ display: 'flex', gap: 24, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        {showCapsule && (
          <div style={{ flexShrink: 0, width: 200, maxWidth: '100%' }}>
            <CoverArtwork game={game} src={capsuleUrl} />
          </div>
        )}

        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--color-muted)', textTransform: 'uppercase', marginBottom: 8 }}>
            About
          </div>
          <DescriptionText description={description} />
        </div>
      </div>
    </div>
  )
}
