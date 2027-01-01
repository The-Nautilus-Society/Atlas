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
  const pendingUpdates = useRef(new Map())
  const seenUpdates = useRef(new Map())
  const lastFetchEndedAt = useRef(0)

  // Finish the current fetch so a completed snapshot is still saved.
  const stop = useCallback(() => {
    if (!activeRun.current) return
    activeRun.current.stop = true
    pendingUpdates.current.clear()
    setProgress(previous => previous && {
      ...previous, text: 'Stopping F95 changelog refresh…', canCancel: false,
    })
  }, [])

  // Use a fixed list of threads and the same authenticated fetch as About.
  const refresh = useCallback(async function refresh(candidates = null) {
    const automatic = Array.isArray(candidates)
    if (automatic) {
      for (const entry of candidates) {
        const threadId = String(entry?.threadId || '')
        const version = String(entry?.version || '')
        if (!/^[1-9]\d*$/.test(threadId) || !version || seenUpdates.current.get(threadId) === version) continue
        seenUpdates.current.set(threadId, version)
        pendingUpdates.current.set(threadId, { title: entry.title || 'F95 thread ' + threadId, version, detectedAt: Date.now() })
      }
      if (!pendingUpdates.current.size) return
    }
    if (activeRun.current) return
    const run = { stop: false }
    activeRun.current = run
    let threads
    let cachedSkipped = 0
    try {
      if (automatic) {
        const accounts = await window.electronAPI.listAccounts()
        if (!accounts?.some(account => account.site === 'f95' && account.connected)) {
          pendingUpdates.current.clear()
          activeRun.current = null
          return
        }
        threads = new Map(pendingUpdates.current)
        pendingUpdates.current.clear()
      } else {
        setProgress({ text: 'Reading library for F95 changelogs…', progress: 0, total: 0, canCancel: true })
        const games = await window.electronAPI.getGames({ includeUninstalled: true, options: { skipPathValidation: true } })
        threads = libraryThreads(games)
        if (!run.stop && threads.size && candidates?.includeCached !== true) {
          const ids = await window.electronAPI.listCachedF95ChangelogIds()
          if (!Array.isArray(ids)) throw new Error("Local cache unavailable")
          const cached = new Set(ids)
          for (const id of threads.keys()) {
            if (cached.has(id)) { threads.delete(id); cachedSkipped += 1 }
          }
        }
      }
    } catch {
      activeRun.current = null
      setProgress(null)
      if (automatic) pendingUpdates.current.clear()
      toast.warning('F95 changelog refresh', { message: automatic ? 'Could not check F95 sign-in status.' : 'Could not read the library or local changelog cache. No threads were fetched.', duration: 8000, history: true })
      return
    }

    const total = threads.size + cachedSkipped
    let checked = cachedSkipped
    let saved = 0
    let reuseSession = false
    let message = total ? '' : 'No F95-linked games in your library.'
    const empty = []
    const failures = []
    const text = automatic ? 'Refreshing changelogs for updated titles…'
      : candidates?.includeCached === true ? 'Refreshing all F95 changelogs…' : 'Fetching missing F95 changelogs…'
    const report = () => setProgress({ text: text + (cachedSkipped ? ' · ' + cachedSkipped + ' cached skipped' : ''), progress: checked, total, canCancel: true })
    if (threads.size && !run.stop) report()

    for (const [threadId, entry] of threads) {
      if (run.stop) break
      const title = automatic ? entry.title : entry
      if (automatic) {
        // A manual batch or opening the title may already have saved it.
        const cached = await window.electronAPI.getCachedF95Changelog?.({ threadId }).catch(() => null)
        if (run.stop) break
        if (cached && (cached.version === entry.version || cached.fetchedAt >= entry.detectedAt)) {
          checked += 1
          cachedSkipped += 1
          report()
          continue
        }
      }
      const gap = REQUEST_GAP_MS - (Date.now() - lastFetchEndedAt.current)
      if (gap > 0) await new Promise(resolve => setTimeout(resolve, gap))
      if (run.stop) break
      let result
      try {
        result = await window.electronAPI.updateLinksGet({ threadId, force: true, reuseSession, ...(automatic ? { background: true } : {}) })
      } catch (error) {
        result = { ok: false, error: error?.message }
      }
      lastFetchEndedAt.current = Date.now()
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
      } else if (result?.code === 'CHALLENGE_REQUIRED') {
        message = 'F95zone requires verification. Refresh manually to continue.'
      } else if (result?.code === 'RATE_LIMITED') {
        message = 'F95zone is limiting requests. Try again later.'
      }
      if (message || run.stop) break

      report()
    }

    activeRun.current = null
    setProgress(null)
    if (run.stop && checked < total) message = 'Stopped.'
    if (run.stop || message) pendingUpdates.current.clear()
    const summary = total ? checked + '/' + total + ' checked · ' + cachedSkipped + ' cached skipped · ' + saved + ' saved · ' + empty.length + ' without changelog · ' + failures.length + ' failed' : ''
    const details = [summary, message]
    if (empty.length) details.push('Without changelog: ' + empty.slice(0, MAX_REPORTED_TITLES).join(', '))
    if (failures.length) details.push(...failures.slice(0, MAX_REPORTED_TITLES))
    const notify = failures.length ? toast.warning : toast.info
    if (!automatic || saved || empty.length || failures.length || message) {
      notify('F95 changelog refresh', { message: details.filter(Boolean).join('\n'), duration: 8000, history: true })
    }
    if (pendingUpdates.current.size) await refresh([])
  }, [toast])

  const refreshDetected = useCallback(candidates => Array.isArray(candidates) && candidates.length ? refresh(candidates) : undefined, [refresh])
  return { progress, refresh, refreshDetected, stop }
}
