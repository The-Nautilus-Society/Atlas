import { useEffect, useState } from 'react'

const stopMessages = {
  'signed-out': 'F95Zone returned a signed-out page.',
  canceled: 'Browser verification was closed before it finished.',
  timeout: 'The F95Zone request or verification window timed out.',
  verification: 'F95Zone asked for browser verification that could not be completed.',
}

// Keep this separate from automatic maintenance: checking is local and read-only,
// while refreshing reaches the source once per title and may replace artwork.
export default function AssetProcessing() {
  const [job, setJob] = useState({ revision: -1 })
  const [starting, setStarting] = useState(false)
  const [requestError, setRequestError] = useState('')
  useEffect(() => {
    let active = true
    const consume = (snapshot) => {
      // Subscribe first and ignore a slower initial reply once a fresher
      // progress event has arrived.
      if (active && snapshot) {
        setJob(current => snapshot.revision > current.revision ? snapshot : current)
      }
    }
    const remove = window.electronAPI.onF95ArtworkProgress?.(consume)
    window.electronAPI.getF95ArtworkState?.().then(consume).catch(() => {})
    return () => {
      active = false
      remove?.()
    }
  }, [])

  const run = async (repair) => {
    setStarting(true)
    setRequestError('')
    try {
      const response = await window.electronAPI.processF95Artwork(repair)
      if (!response.success) throw new Error(response.error)
    } catch (err) {
      setRequestError(err.message || 'Asset processing failed.')
    } finally {
      setStarting(false)
    }
  }

  const { progress, result } = job
  const running = job.running || starting
  const error = job.error || requestError

  const refreshing = progress?.phase === 'refresh'
  const counted = progress?.total > 0
  const progressLabel = refreshing ? 'Titles processed' : 'Image records scanned'
  const status = counted
    ? refreshing
      ? `Refreshing titles: ${progress.processed.toLocaleString()} of ${progress.total.toLocaleString()} finished${progress.imagesTotal > 0 ? ` · Image ${progress.image.toLocaleString()} of ${progress.imagesTotal.toLocaleString()} for the current title` : ''}`
      : progress.reusing
        ? `Reusing recent scan for unchanged files: ${progress.processed.toLocaleString()} of ${progress.total.toLocaleString()} records checked`
        : `Scanning image records: ${progress.processed.toLocaleString()} of ${progress.total.toLocaleString()}`
    : refreshing ? 'Preparing to refresh F95Zone links…' : 'Finding saved F95Zone artwork…'

  return (
    <section className="border border-border rounded p-4 space-y-3">
      <h2 className="text-base font-semibold">Asset Processing</h2>
      <p className="text-sm text-muted max-w-2xl">
        Covers F95Zone artwork for Library, Favorites, and Wishlist, including uninstalled titles. Browse-only entries are skipped.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <button type="button" className="px-3 py-1.5 bg-button hover:bg-buttonHover rounded disabled:opacity-50"
            aria-describedby="f95-image-scan-help" disabled={!!running} onClick={() => run(false)}>
            Scan formats only
          </button>
          <p id="f95-image-scan-help" className="text-xs text-muted">Counts saved formats and possible AVIF upgrades. No downloads or changes to your artwork.</p>
        </div>
        <div className="space-y-1">
          <button type="button" className="px-3 py-1.5 bg-button hover:bg-buttonHover rounded disabled:opacity-50"
            aria-describedby="f95-image-repair-help" disabled={!!running} onClick={() => run(true)}>
            Refresh links and repair images
          </button>
          <p id="f95-image-repair-help" className="text-xs text-muted">Downloads newly listed artwork. Replaces an old image only after saving a verified AVIF.</p>
        </div>
      </div>
      <div className="text-sm" aria-live="polite">
        {running && <p>{progress?.waitingForVerification
          ? 'Waiting for you to complete F95Zone verification in the sign-in window.'
          : status}</p>}
        {error && <p className="text-danger">{error}</p>}
        {!running && result && (
          <>
            {!result.repair && <p>Scan complete. No artwork files changed.</p>}
            <p>{result.checked.toLocaleString()} images checked · {result.avif.toLocaleString()} already AVIF · {result.candidates.toLocaleString()} repair candidates</p>
            {result.repair && <p>
              {result.refreshed.toLocaleString()} of {result.titles.toLocaleString()} titles refreshed · {result.replaced.toLocaleString()} replaced · {result.kept.toLocaleString()} kept · {result.added.toLocaleString()} new images added
              {result.reused > 0 && ` · Reused formats for ${result.reused.toLocaleString()} unchanged images`}
              {result.cleanup > 0 && ` · ${result.cleanup.toLocaleString()} old copies left on disk`}
              {result.limited && '. F95Zone asked Atlas to slow down, so the run stopped early.'}
              {result.skippedLowResolution > 0 && ` · ${result.skippedLowResolution.toLocaleString()} low-resolution copies skipped`}
              {result.blocked && `. Stopped early${result.stoppedAtThread ? ` at F95Zone thread ${result.stoppedAtThread}` : ''}. ${stopMessages[result.stopReason] || 'Sign-in or browser verification was required.'}`}
            </p>}
          </>
        )}
      </div>
      {running && (
        <progress aria-label={progressLabel} className="block h-2 w-full accent-accent"
          value={counted ? progress.processed : undefined} max={counted ? progress.total : undefined} />
      )}
    </section>
  )
}
