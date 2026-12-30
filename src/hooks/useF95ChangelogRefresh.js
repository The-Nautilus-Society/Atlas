import { useCallback, useRef, useState } from 'react'

const REQUEST_GAP_MS = 3000
const MAX_REPORTED_TITLES = 6

// Several library records can share the same F95 thread.
function libraryThreads(games) {
  const threads = new Map()
  for (const game of games) {
    const id = String(game.f95_id || game.f95Id || '')
    if (/^[1-9]\d*$/.test(id) && !threads.has(id)) threads.set(id, game.title || 'F95 thread ' + id)
  }
  return threads
}

// The app owns this state so closing Updates or changing views leaves the job running.
export default function useF95ChangelogRefresh(toast) {
  const [progress, setProgress] = useState(null)
  const activeRun = useRef(null)

  // Finish the current fetch so a completed snapshot is still saved.
  const stop = useCallback(() => {
    if (!activeRun.current) return
    activeRun.current.stop = true
    setProgress(previous => previous && {
      ...previous, text: 'Stopping F95 changelog refresh…', canCancel: false,
    })
  }, [])

  // Use a fixed list of threads and the same authenticated fetch as About.
  const refresh = useCallback(async () => {
    if (activeRun.current) return
    const run = { stop: false }
    activeRun.current = run
    setProgress({ text: 'Reading library for F95 changelogs…', progress: 0, total: 0, canCancel: true })

    let threads
    try {
      const games = await window.electronAPI.getGames({ includeUninstalled: true, options: { skipPathValidation: true } })
      threads = libraryThreads(games)
    } catch {
      activeRun.current = null
      setProgress(null)
      toast.warning('F95 changelog refresh', { message: 'Could not read the library.', duration: 8000, history: true })
      return
    }

    const total = threads.size
    let checked = 0
    let saved = 0
    let reuseSession = false
    let message = total ? '' : 'No F95-linked games in your library.'
    const empty = []
    const failures = []
    const text = 'Refreshing F95 changelogs…'
    if (total && !run.stop) setProgress({ text, progress: 0, total, canCancel: true })

    for (const [threadId, title] of threads) {
      if (run.stop) break
      let result
      try {
        result = await window.electronAPI.updateLinksGet({ threadId, force: true, reuseSession })
      } catch (error) {
        result = { ok: false, error: error?.message }
      }
      checked += 1
      if (result?.ok) reuseSession = true
      if (result?.ok && result.changelogSaved) {
        if (result.changelog) saved += 1
        else empty.push(title)
        window.dispatchEvent(new CustomEvent("f95-changelog-saved", { detail: threadId }))
      } else {
        const reason = result?.error || (result?.ok ? 'Could not save to the local cache.' : 'Could not fetch the thread.')
        failures.push(title + ' — ' + reason)
      }

      if (['NO_SESSION', 'NOT_LOGGED_IN'].includes(result?.code)) {
        message = 'Sign in to F95zone in Settings to continue.'
      } else if (result?.code === 'RATE_LIMITED') {
        message = 'F95zone is limiting requests. Try again later.'
      }
      if (message || run.stop) break

      setProgress({ text, progress: checked, total, canCancel: true })
      if (checked < total) await new Promise(resolve => setTimeout(resolve, REQUEST_GAP_MS))
    }

    activeRun.current = null
    setProgress(null)
    if (run.stop && checked < total) message = 'Stopped.'
    const summary = total ? checked + '/' + total + ' checked · ' + saved + ' saved · ' + empty.length + ' without changelog · ' + failures.length + ' failed' : ''
    const details = [summary, message]
    if (empty.length) details.push('Without changelog: ' + empty.slice(0, MAX_REPORTED_TITLES).join(', '))
    if (failures.length) details.push(...failures.slice(0, MAX_REPORTED_TITLES))
    const notify = failures.length ? toast.warning : toast.info
    notify('F95 changelog refresh', { message: details.filter(Boolean).join('\n'), duration: 8000, history: true })
  }, [toast])

  return { progress, refresh, stop }
}
