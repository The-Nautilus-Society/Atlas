import { useEffect, useState } from "react"
import useImageFallback from '../../../hooks/useImageFallback.js'
import SafeImage from '../../ui/SafeImage.jsx'
import { getSteamAppId, selectedSteamAppId, isGogGame, htmlToText } from './gameDetailUtils.js'

// About / description panel shown directly beneath the action bar. Hidden by
// default; toggled by the info button in the action bar. Steam-style: the
// description is clamped to a few lines with an inline "Read More" that expands
// it in place. For Steam/GOG games it also shows the portrait box art on the left.
export default function InfoPanel({ game, selectedVersion, latestVersion, isUpdateAvailable }) {
  const primaryAppId = getSteamAppId(game)
  const seasonAppId = selectedSteamAppId(selectedVersion)
  const appid = seasonAppId || primaryAppId
  const useRecordArt = !seasonAppId || String(seasonAppId) === String(primaryAppId)
  const gog = isGogGame(game)

  const capsuleChain = [
    useRecordArt && game.steam_library_capsule,
    seasonAppId && selectedVersion.steam_library_capsule,
    appid && `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/library_600x900.jpg`,
    // GOG box art (portrait) lives in gog_library_capsule.
    useRecordArt && game.gog_library_capsule,
  ].filter(Boolean)
  const { src: capsuleUrl, failed: capsuleFailed } = useImageFallback(capsuleChain)
  const showCapsule = (appid || gog) && capsuleUrl && !capsuleFailed

  const description = htmlToText(game.overview)
  const threadId = String(game.f95_id || game.f95Id || '')
  const hasThread = /^[1-9]\d*$/.test(threadId)
  const [result, setResult] = useState(null)
  const current = result?.threadId === threadId ? result : null
  const changelog = current?.changelog || htmlToText(game.changelog)
  // Cache reads are local; navigating through Browse never starts a network batch.
  useEffect(() => {
    if (!hasThread) return
    let stale = false
    const load = async () => {
      const cached = await window.electronAPI?.getCachedF95Changelog?.({ threadId }).catch(() => null)
      if (!stale && cached) setResult({ threadId, ...cached })
    }
    const onSaved = event => { if (event.detail === threadId) load() }
    load()
    window.addEventListener('f95-changelog-saved', onSaved)
    return () => {
      stale = true
      window.removeEventListener('f95-changelog-saved', onSaved)
    }
  }, [hasThread, threadId])

  // An explicit refresh uses the normal authenticated thread fetch, retaining any
  // saved history if the server fails or the author has temporarily hidden it.
  const refresh = async () => {
    setResult({ ...current, threadId, busy: true, status: '' })
    try {
      const response = await window.electronAPI.updateLinksGet({ threadId, force: true })
      if (!response?.ok) throw new Error(response?.error || 'Could not fetch changelog')
      const saved = await window.electronAPI.getCachedF95Changelog({ threadId })
      setResult(previous => previous?.threadId === threadId ? {
        threadId, ...saved, status: response.changelogSaved ? (response.changelog ? '' : 'No changelog found in this thread.') : 'Could not save changelog.',
      } : previous)
    } catch (error) {
      setResult(previous => previous?.threadId === threadId ? {
        ...previous, busy: false, status: error.message || 'Could not refresh changelog.',
      } : previous)
    }
  }

  // Nothing to show -> render nothing (keeps the page tight for sparse records).
  if (!showCapsule && !description && !changelog && !hasThread && !isUpdateAvailable) return null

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
            <SafeImage
              src={capsuleUrl}
              alt={`${game.title || 'Game'} box art`}
              fallbackLabel="Box art unavailable"
              style={{ width: '100%', height: 'auto', maxHeight: 300, objectFit: 'contain', objectPosition: 'top', display: 'block', borderRadius: 4 }}
            />
          </div>
        )}

        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--color-muted)', textTransform: 'uppercase', marginBottom: 8 }}>
            About
          </div>
          {description ? (
            <div
              style={{
                fontSize: 13,
                lineHeight: 1.55,
                color: 'var(--color-text)',
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
              }}
            >
              {description}
            </div>
          ) : (
            <div style={{ color: 'var(--color-muted)', fontSize: 13 }}>No description available</div>
          )}

          {(changelog || hasThread) && (
            <div style={{ marginTop: 18 }}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--color-muted)', textTransform: 'uppercase', marginBottom: 8 }}>
                Changelog
                {hasThread && (
                  <button type="button" disabled={current?.busy} onClick={refresh} className="ml-3 px-2 py-1 border border-border rounded hover:bg-primary disabled:opacity-50">
                    {current?.busy ? 'Refreshing…' : 'Refresh from F95zone'}
                  </button>
                )}
              </div>
              {changelog ? (
                <details key={threadId} open>
                  <summary style={{ color: 'var(--color-muted)', cursor: 'pointer', fontSize: 12 }}>Version history{current?.version ? ` · ${current.version}` : ''}</summary>
                  <div style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--color-text)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 420, overflowY: 'auto' }}>
                    {changelog}
                  </div>
                </details>
              ) : <div style={{ color: 'var(--color-muted)', fontSize: 12 }}>No saved changelog.</div>}
              {current?.fetchedAt && <div style={{ color: 'var(--color-muted)', fontSize: 11 }}>F95zone · Saved {new Date(current.fetchedAt).toLocaleString()}</div>}
              {current?.status && <div role="status" style={{ color: 'var(--color-muted)', fontSize: 12 }}>{current.status}</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
