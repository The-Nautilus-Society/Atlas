import { useEffect, useState } from 'react'

const stopMessages = {
  'signed-out': 'F95Zone returned a signed-out page.',
  verification: 'F95Zone asked for verification while downloading an image. Verify through the normal site sign-in before retrying.',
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

  const stop=async()=>{try{await window.electronAPI.cancelF95Artwork()}catch(err){setRequestError(err.message||'Could not stop asset processing.')}}
  const { progress, result } = job
  const running = job.running || starting
  const error = job.error || requestError

  const refreshing = progress?.phase === 'refresh'
  const counted = progress?.total > 0
  const progressLabel = refreshing ? 'Titles processed' : 'Image records scanned'
  const status = counted
    ? refreshing
      ? `${progress.localRepair?'Repairing saved artwork':'Checking catalog artwork'}: ${progress.processed.toLocaleString()} of ${progress.total.toLocaleString()} finished${progress.imagesTotal > 0 ? ` · Image ${progress.image.toLocaleString()} of ${progress.imagesTotal.toLocaleString()} for the current title` : ''}`
      : progress.reusing
        ? `Reusing recent scan for unchanged files: ${progress.processed.toLocaleString()} of ${progress.total.toLocaleString()} records checked`
        : `Scanning image records: ${progress.processed.toLocaleString()} of ${progress.total.toLocaleString()}`
    : refreshing ? 'Preparing to check AtlasDB artwork…' : 'Finding saved F95Zone artwork…'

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
          <p id="f95-image-repair-help" className="text-xs text-muted">Uses your synced AtlasDB artwork list. New screenshots follow your source priority; Existing F95 artwork is replaced only after saving a verified AVIF or a smaller, lossless animated WebP. Native AVIF bytes with legacy extensions are corrected locally.</p>
        </div>
      </div>
      <div className="text-sm" aria-live="polite">
        {running && <p>{job.stopping?'Stopping safely…':status}</p>}
        {running&&<button type="button" disabled={job.stopping||!job.running} onClick={stop} className="px-3 py-1 bg-button rounded disabled:opacity-50">Stop asset processing</button>}
        {error && <p className="text-danger">{error}</p>}
        {!running && result && (
          <>
            {!result.repair && <p>{result.cancelled?'Scan stopped. No artwork files changed.':'Scan complete. No artwork files changed.'}</p>}
            {result.cancelled&&result.repair&&<p>Stopped safely. Finished replacements are kept; unfinished artwork was not changed.</p>}
            <p>{result.checked.toLocaleString()} images checked · {result.avif.toLocaleString()} already AVIF · {result.candidates.toLocaleString()} repair candidates
              {result.animatedWebp>0&&` · ${result.animatedWebp.toLocaleString()} animated WebP kept`}
              {result.gifCandidates>0&&` · ${result.gifCandidates.toLocaleString()} animated GIF candidates`}</p>
            {result.repair && <p>
              {result.refreshed.toLocaleString()} of {result.titles.toLocaleString()} titles with catalog artwork · {result.replaced.toLocaleString()} replaced · {result.kept.toLocaleString()} kept · {result.added.toLocaleString()} new images added
              {result.renamedAvif>0 && ` · ${result.renamedAvif.toLocaleString()} AVIF extensions corrected locally`}
              {result.convertedGif>0 && ` · ${result.convertedGif.toLocaleString()} animated GIFs converted`}
              {result.bytesSaved>0 && ` · ${result.bytesSaved.toLocaleString()} bytes saved by local conversion`}
              {result.restored > 0 && ` · ${result.restored.toLocaleString()} missing files restored`}
              {result.noCatalogArtwork > 0 && ` · ${result.noCatalogArtwork.toLocaleString()} titles had no F95 artwork listed`}
              {result.reused > 0 && ` · Reused formats for ${result.reused.toLocaleString()} unchanged images`}
              {result.cleanup > 0 && ` · ${result.cleanup.toLocaleString()} old copies left on disk`}
              {result.cleanup > 0 && Object.keys(result.cleanupReasons || {}).length > 0 &&
                ` (${Object.entries(result.cleanupReasons).map(([reason, count]) => {
                  const label = { referenced: 'still referenced', changed: 'changed on disk', unknown: 'unknown error' }[reason] || reason
                  return `${count.toLocaleString()} ${label}`
                }).join(', ')})`}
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
