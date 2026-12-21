import { useEffect, useState } from 'react'
import stableLog from '../../../CHANGELOG.md?raw'
import nightlyLog from '../../../NIGHTLY.CHANGELOG.md?raw'
import { useEscapeKey } from '../../hooks/useEscapeKey.js'
import { changelogChannel, fetchReleaseChangelog, newerChangelogEntries, parseAppChangelog } from '../../utils/appChangelog.js'
import { releaseUrlFor } from '../../utils/releaseUrl.js'

const bundled = { stable: stableLog, nightly: nightlyLog }

// Render the repository's headings, lists and emphasis as React text, never raw HTML.
function entryText(entry) {
  return entry.replace(/^[*-] /, '').split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g).map((part, i) => {
    if (part.startsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>
    if (part.startsWith('`')) return <code key={i}>{part.slice(1, -1)}</code>
    if (part.startsWith('[') && part.includes('](')) return part.slice(1, part.indexOf(']('))
    return part
  })
}

export default function AppChangelog({ view, installed, onClose, onCheck }) {
  const [channel, setChannel] = useState(() => changelogChannel(installed))
  const [update, setUpdate] = useState(null)
  const target = view.target
  useEscapeKey(onClose, true)

  useEffect(() => {
    if (!target) return undefined
    const controller = new AbortController()
    let active = true
    const timeout = window.setTimeout(() => controller.abort(), 12000)
    // The current build already carries the exact baseline; fetch only the offered tag.
    fetchReleaseChangelog(target, controller.signal)
      .then((after) => {
        const before = bundled[changelogChannel(installed)]
        if (active) setUpdate({ target, sections: newerChangelogEntries(before, after, installed, target) })
      })
      .catch(() => { if (active) setUpdate({ target, error: true }) })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      active = false
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [installed, target])

  const result = update?.target === target ? update : null
  const sections = target ? result?.sections ?? [] : parseAppChangelog(bundled[channel])
  return (
    <div className="fixed inset-0 z-[2810] flex items-center justify-center bg-black/60 p-4" onClick={onClose} role="presentation">
      <section role="dialog" aria-modal="true" aria-labelledby="app-changelog-title" onClick={(event) => event.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-cardTheme border border-border bg-secondary text-text shadow-2xl">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div>
            <h2 id="app-changelog-title" className="text-lg font-semibold">{target ? 'What’s New' : 'Atlas Changelog'}</h2>
            {target && <p className="text-xs text-muted">{installed} → {target}</p>}
          </div>
          {!target && (
            <div className="flex gap-1">
              {['stable', 'nightly'].map((name) => (
                <button type="button" key={name} aria-pressed={channel === name}
                  className={`rounded px-2 py-1 text-xs capitalize ${channel === name ? 'bg-accent text-white' : 'bg-tertiary'}`}
                  onClick={() => setChannel(name)}>{name}</button>
              ))}
            </div>
          )}
        </header>
        <div className="min-h-0 overflow-y-auto px-4 py-3 text-sm">
          {target && !result && <p role="status">Loading changes between these builds…</p>}
          {result?.error && <p role="status">Couldn’t load notes for this update. You can still open its release page.</p>}
          {target && result?.sections?.length === 0 && <p>No changelog entries were recorded between these builds.</p>}
          {sections.map(({ title, entries }, i) => (
            <section key={i} className="mb-4">
              <h3 className="mb-2 font-semibold">{title === 'Unreleased' ? 'Current development cycle' : title}</h3>
              <ul className="space-y-2 pl-5 list-disc">
                {entries.map((entry, j) => <li key={j} className="whitespace-pre-line leading-relaxed">{entryText(entry)}</li>)}
              </ul>
            </section>
          ))}
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3 text-sm">
          {target ? <button type="button" className="rounded bg-tertiary px-3 py-1"
            onClick={() => window.electronAPI?.openExternalUrl?.(releaseUrlFor(target))}>Open release page</button>
            : <button type="button" className="rounded bg-tertiary px-3 py-1" onClick={onCheck}>Check for updates</button>}
          <button type="button" autoFocus className="rounded bg-accent px-3 py-1 text-white" onClick={onClose}>Close</button>
        </footer>
      </section>
    </div>
  )
}
