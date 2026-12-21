import { useEffect, useState } from 'react'

// Keep this separate from automatic maintenance: checking is local and read-only,
// while refreshing reaches the source once per title and may replace artwork.
export default function AssetProcessing() {
  const [running, setRunning] = useState(null)
  const [result, setResult] = useState(null)
  const [progress, setProgress] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => window.electronAPI.onF95ArtworkProgress?.(setProgress), [])

  const run = async (repair) => {
    setRunning(repair ? 'repair' : 'check')
    setProgress(null)
    setResult(null)
    setError('')
    try {
      const response = await window.electronAPI.processF95Artwork(repair)
      if (!response.success) throw new Error(response.error)
      setResult({ ...response, repair })
    } catch (err) {
      setError(err.message || 'Asset processing failed.')
    } finally {
      setRunning(null)
    }
  }

  const refreshing = progress?.phase === 'refresh'
  const counted = progress?.total > 0
  const progressLabel = refreshing ? 'Titles processed' : 'Image records scanned'
  const status = counted
    ? refreshing
      ? `Refreshing titles: ${progress.processed.toLocaleString()} of ${progress.total.toLocaleString()} finished${progress.imagesTotal > 0 ? ` · Image ${progress.image.toLocaleString()} of ${progress.imagesTotal.toLocaleString()} for the current title` : ''}`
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
          <p id="f95-image-scan-help" className="text-xs text-muted">Counts saved formats and possible AVIF upgrades. No downloads or file changes.</p>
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
        {running && <p>{status}</p>}
        {error && <p className="text-danger">{error}</p>}
        {result && (
          <>
            {!result.repair && <p>Scan complete. No files changed.</p>}
            <p>{result.checked.toLocaleString()} images checked · {result.avif.toLocaleString()} already AVIF · {result.candidates.toLocaleString()} repair candidates</p>
            {result.repair && <p>
              {result.refreshed.toLocaleString()} of {result.titles.toLocaleString()} titles refreshed · {result.replaced.toLocaleString()} replaced · {result.kept.toLocaleString()} kept · {result.added.toLocaleString()} new images added
              {result.cleanup > 0 && ` · ${result.cleanup.toLocaleString()} old copies left on disk`}
              {result.limited && '. F95Zone asked Atlas to slow down, so the run stopped early.'}
              {result.blocked && '. F95Zone required sign-in or browser verification, so the run stopped early.'}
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
