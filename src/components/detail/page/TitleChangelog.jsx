import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useEscapeKey } from '../../../hooks/useEscapeKey.js'
import { PREVIEW_BACK_EVENT } from '../../../lib/keyboardShortcuts.js'
import { htmlToText, compareVersions, sortVersionsDesc } from './gameDetailUtils.js'

// Recognise a whole season/chapter/episode heading, with an optional title prefix.
function episodicVersion(value) {
  const match = /^(?:[^()\n]{1,80}\s*\()?s(?:eason)?\s*(\d+)\s*[- ]?\s*c(?:h(?:apter)?\.?)?\s*(\d+)\s*[- ]?\s*e(?:p(?:isode)?\.?)?\s*(\d+(?:\.\d+)*)(?:\s*[- ]?\s*(f(?:inal)?|b(?:eta)?\s*\d+))?\)?\s*:?$/i.exec(String(value || '').trim())
  if (!match) return null
  const suffix = (match[4] || '').toLowerCase()
  return { core: [match[1], match[2], match[3]].join('.'), revision: /^b/.test(suffix) ? Number(suffix.replace(/\D/g, '')) : /^f/.test(suffix) ? Infinity : null }
}

// Some games label releases by a named milestone, cumulative episode range,
// date, or holiday rather than a semantic version. Match only whole lines.
function episodeRange(value) {
  return /^episode\s+(\d+(?:\.\d+)*)(?:\s*[-–]\s*(\d+(?:\.\d+)*))?(?:\s+(remaster))?\s*:?$/i.exec(String(value || '').trim())
}

// Release channels, milestones and named side stories may share an episode
// number without being the same build. Recognise short title-like suffixes,
// not arbitrary sentences. Group these at paragraph boundaries only, and
// leave them incomparable so a plain numeric filter never discards them.
function namedEpisodeHeading(value) {
  const match = /^episode\s+\d+(?:\.\d+)*(?:(\s*[-–—]\s*)|\s+)([^:\n]{1,80})\s*:?$/i.exec(String(value || '').trim())
  if (!match) return false
  const name = match[2].trim()
  if (/^(?:steam|full|early access|season final(?: part \d+)?)$/i.test(name)) return true
  const words = name.replace(/!$/, '').split(/\s+/)
  // Without a dash, allow a single named title, not prose after the number.
  if ((!match[1] && words.length !== 1) || words.length > 8) return false
  return /^\p{Lu}/u.test(words[0]) && words.every((word, index) =>
    /^\p{Lu}[\p{L}\p{N}'’\-]*$/u.test(word) ||
    (index > 0 && /^(?:\d+|a|an|and|of|the|to|in|for|on|with)$/i.test(word)))
}

function namedReleaseHeading(value) {
  return episodeRange(value) || namedEpisodeHeading(value) ||
    /^(?:final|epilogue|prologue|\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])|v?\d{4}\s+(?:christmas|xmas)\s+special|(?:christmas|xmas)\s+special\s*:?\s*\d{4})\s*:?$/i.test(value)
}

// Group the already-sanitized text at display time so old cache rows need no
// migration or network refresh. Only standalone versions count as headings;
// ordinary notes (including version numbers mid-sentence) remain untouched.
function changelogSections(text, version) {
  const sections = []
  let section = { title: 'Version history', lines: [] }
  let atParagraphStart = true
  for (const line of text.split(/\r?\n/)) {
    const heading = line.trim()
    if (/^(?:(?:changelog\s+)?v(?:ersion)?\s*\d+(?:\.\d+)*|\d+(?:\.\d+)+)(?:[a-z]\d*)?(?:[-+][\w.-]+)?\s*:?$/i.test(heading) || episodicVersion(heading) || (atParagraphStart && namedReleaseHeading(heading))) {
      if (section.lines.some(line => line.trim()) || section.title !== 'Version history') sections.push(section)
      section = { title: heading, lines: [] }
    } else {
      section.lines.push(line)
    }
    // A standalone named release in the middle of prose can be a note,
    // e.g. an Added line followed by a holiday title. Keep that note intact.
    atParagraphStart = !heading
  }
  sections.push(section)
  if (sections.length === 1 && section.title === 'Version history' && version) section.title += ` · ${version}`
  return sections
}

// Only compare recognised numeric version cores; incomparable labels and
// different suffixes on the same core stay visible rather than hiding notes.
function changelogVersionOrder(title, baseline) {
  const episode = episodicVersion(title), episodeBaseline = episodicVersion(baseline)
  if (episode || episodeBaseline) {
    if (!episode || !episodeBaseline) return null
    const order = compareVersions(episode.core, episodeBaseline.core)
    if (order) return order
    if (episode.revision === episodeBaseline.revision) return 0
    if (episode.revision === null || episodeBaseline.revision === null) return null
    return episode.revision > episodeBaseline.revision ? 1 : -1
  }
  const range = episodeRange(title), rangeBaseline = episodeRange(baseline)
  if (range || rangeBaseline) {
    if (!range || !rangeBaseline) return null
    if (Boolean(range[2]) !== Boolean(rangeBaseline[2]) ||
        (range[2] && range[1] !== rangeBaseline[1]) ||
        (range[3] || '').toLowerCase() !== (rangeBaseline[3] || '').toLowerCase()) return null
    return compareVersions(range[2] || range[1], rangeBaseline[2] || rangeBaseline[1])
  }
  // Dates and named releases are not numeric builds; preserve them when the
  // selected/played version uses a different format.
  if (namedReleaseHeading(title) || namedReleaseHeading(baseline)) return null
  const parse = value => /^(?:changelog\s+)?(?:v(?:ersion)?\s*)?(\d+(?:\.\d+)*)([a-z]\d*|[-+][\w.-]+)?\s*:?$/i.exec(String(value || '').trim())
  const left = parse(title), right = parse(baseline)
  if (!left || !right) return null
  const order = compareVersions(left[1], right[1])
  return order || ((left[2] || '').toLowerCase() === (right[2] || '').toLowerCase() ? 0 : null)
}

// Use the same modal geometry and release-card style as Atlas's own changelog.
export default function TitleChangelog({ game, selectedVersion, onClose }) {
  const closeButton = useRef(null)
  const scrollBody = useRef(null)
  useEscapeKey(onClose)
  // Spend a Back shortcut on the overlay before it can navigate the title.
  useEffect(() => {
    const back = event => {
      if (event.defaultPrevented) return
      event.preventDefault()
      onClose?.()
    }
    window.addEventListener(PREVIEW_BACK_EVENT, back)
    return () => window.removeEventListener(PREVIEW_BACK_EVENT, back)
  }, [onClose])
  useLayoutEffect(() => {
    const previous = document.activeElement
    closeButton.current?.focus()
    return () => previous?.focus()
  }, [])
  const threadId = String(game.f95_id || game.f95Id || '')
  const hasThread = /^[1-9]\d*$/.test(threadId)
  const [result, setResult] = useState(null)
  const [mode, setMode] = useState('all')
  const installed = sortVersionsDesc((game.versions || []).filter(v => v.isInstalled === true && v.installState !== 'pending'))
  const activeInstall = installed.find(v => v.version_id != null && v.version_id === selectedVersion?.version_id) || installed[0]
  const installedVersion = activeInstall?.version
  const playedVersion = game.last_played_version
  const baseline = mode === 'installed' ? installedVersion : mode === 'played' ? playedVersion : null
  const effectiveMode = baseline ? mode : 'all'
  const current = result?.threadId === threadId ? result : null
  const changelog = current?.changelog || htmlToText(game.changelog)
  const sections = changelog ? changelogSections(changelog, current?.version) : []
  const visibleSections = baseline ? sections.filter(section => {
    const order = changelogVersionOrder(section.title, baseline)
    return order === null || order > 0
  }) : sections
  useLayoutEffect(() => {
    const body = scrollBody.current
    if (!body) return
    const cards = [...body.querySelectorAll('details')]
    cards.forEach((card, index) => { card.open = index === 0 })
    body.scrollTop = 0
    if (!body.clientHeight) return
    const padding = parseFloat(getComputedStyle(body).paddingBottom) || 0
    for (const card of cards.slice(1, 5)) {
      card.open = true
      if (card.getBoundingClientRect().bottom > body.getBoundingClientRect().top + body.clientHeight - padding) {
        card.open = false
        break
      }
    }
  }, [threadId, effectiveMode, changelog])
  // Cache reads are local; navigating through Browse never starts a network batch.
  useEffect(() => {
    if (!hasThread) return
    let stale = false
    const load = async () => {
      const cached = await window.electronAPI?.getCachedF95Changelog?.({ threadId }).catch(() => null)
      if (!stale && cached) setResult(previous => ({ ...previous, threadId, ...cached }))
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


  return (
    <div className="fixed inset-0 z-[2810] flex items-center justify-center bg-black/60 p-3 sm:p-4" onClick={onClose} role="presentation">
      <section role="dialog" aria-modal="true" aria-labelledby="title-changelog-heading" onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key !== 'Tab') return
          const controls = event.currentTarget.querySelectorAll('button:not(:disabled), select:not(:disabled), summary')
          const first = controls[0], last = controls[controls.length - 1]
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
        }}
        className="flex max-h-[90vh] w-full max-w-[52rem] flex-col rounded-cardTheme border border-border bg-secondary text-text shadow-2xl">
        <header className="border-b border-border px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <h2 id="title-changelog-heading" className="text-lg font-semibold">{game.title || 'Title'} · Changelog</h2>
            <button ref={closeButton} type="button" className="rounded px-2 py-1 text-xl leading-none text-muted hover:bg-tertiary hover:text-text"
              aria-label="Close changelog" onClick={onClose}>×</button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
            <label htmlFor="title-changelog-filter">Changelog filter</label>
            <select id="title-changelog-filter" className="bg-primary border border-border rounded px-2 py-1 text-text"
              value={effectiveMode} onChange={event => setMode(event.target.value)}>
              <option value="all">All versions</option>
              {installedVersion && <option value="installed">Since installed ({installedVersion})</option>}
              {playedVersion && <option value="played">Since last played ({playedVersion})</option>}
            </select>
            {baseline && visibleSections.some(section => changelogVersionOrder(section.title, baseline) === null) &&
              <span>Unclear version entries are kept.</span>}
            {hasThread && (
              <button type="button" disabled={current?.busy} onClick={refresh}
                className="ml-auto rounded bg-tertiary px-3 py-1 disabled:opacity-50">
                {current?.busy ? 'Refreshing…' : 'Refresh from F95zone'}
              </button>
            )}
          </div>
          {current?.status && <p role="status" className="mt-2 text-xs text-muted">{current.status}</p>}
        </header>
        <div ref={scrollBody} className="min-h-0 space-y-2 overflow-y-auto px-4 py-3 text-sm">
          {visibleSections.map((section, index) => (
            <details key={`${effectiveMode}:${index}:${section.title}`} open={index === 0}
              onClick={event => {
                if (event.defaultPrevented || event.target.closest?.('summary, a, button, input, select, textarea, label, [role="button"], [role="link"], [contenteditable="true"]')) return
                const selection = window.getSelection()
                if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return
                event.currentTarget.open = !event.currentTarget.open
              }}
              className="rounded-cardTheme border border-border bg-canvas px-4 py-3 cursor-pointer">
              <summary className="cursor-pointer font-semibold">{section.title}</summary>
              <div className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-muted">
                {section.lines.join('\n').trim()}
              </div>
            </details>
          ))}
          {!changelog && <p className="text-muted">No saved changelog.</p>}
          {changelog && !visibleSections.length && <p className="text-muted">No newer version notes in the saved changelog.</p>}
        </div>
        <footer className="border-t border-border px-4 py-3 text-xs text-muted">
          {current?.fetchedAt ? `F95zone · Saved ${new Date(current.fetchedAt).toLocaleString()}` : 'Saved title changelog'}
        </footer>
      </section>
    </div>
  )
}
