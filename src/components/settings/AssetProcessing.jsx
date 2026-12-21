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

  return (
    <section className="border border-border rounded p-4 space-y-3">
      <h2 className="text-base font-semibold">Asset Processing</h2>
      <p className="text-sm text-muted max-w-2xl">
        Check saved F95Zone artwork, or refresh links and download newly listed images for Library, Favorites,
        and Wishlist, including uninstalled titles. Browse-only entries are not downloaded.
        An existing image is only replaced after Atlas verifies a usable AVIF from its original link.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="px-3 py-1.5 bg-button hover:bg-buttonHover rounded disabled:opacity-50"
          disabled={!!running} onClick={() => run(false)}>
          Check image formats
        </button>
        <button type="button" className="px-3 py-1.5 bg-button hover:bg-buttonHover rounded disabled:opacity-50"
          disabled={!!running} onClick={() => run(true)}>
          Refresh and repair F95Zone artwork
        </button>
      </div>
      <div className="text-sm" aria-live="polite">
        {running === 'check' && 'Checking saved image formats…'}
        {running === 'repair' && (progress
          ? `Processed ${progress.processed.toLocaleString()} of ${progress.total.toLocaleString()} titles…`
          : 'Checking saved images before refreshing links…')}
        {error && <p className="text-danger">{error}</p>}
        {result && (
          <>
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
      {running === 'repair' && progress?.total > 0 && (
        <progress aria-label="Titles processed" className="w-full" value={progress.processed} max={progress.total} />
      )}
    </section>
  )
}
