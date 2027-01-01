import { useEffect, useState } from 'react'
import stableLog from '../../../CHANGELOG.md?raw'
import nightlyLog from '../../../NIGHTLY.CHANGELOG.md?raw'
import AboutContent from './AboutModal.jsx'
import { useEscapeKey } from '../../hooks/useEscapeKey.js'
import {
  changelogChannel, fetchAppReleaseCards, fetchReleaseChangelog,
  filterReleaseCards, newerChangelogEntries, parseAppChangelog, releaseInstallReason,
} from '../../utils/appChangelog.js'
import { releaseUrlFor } from '../../utils/releaseUrl.js'

const bundled = { stable: stableLog, nightly: nightlyLog }
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const versionText = (value) => String(value ?? '').trim().replace(/^v/i, '')

// Render release text as React elements. Remote HTML and link targets are never used.
function entryText(entry) {
  return entry.replace(/^[*-] /, '').split(/(\*\*[^*]+\*\*|\x60[^\x60]+\x60|\[[^\]]+\]\([^)]+\))/g).map((part, i) => {
    if (part.startsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>
    if (part.charCodeAt(0) === 96) return <code key={i}>{part.slice(1, -1)}</code>
    if (part.startsWith('[') && part.includes('](')) return part.slice(1, part.indexOf(']('))
    return part
  })
}

// Build the trusted release URL from the validated version, not the release body.
function ReleaseLink({ version, children = 'GitHub ↗' }) {
  return (
    <button type="button" aria-label={'Open v' + versionText(version) + ' on GitHub'}
      className="rounded text-xs text-text underline decoration-accent underline-offset-2 hover:decoration-2"
      onClick={() => window.electronAPI?.openExternalUrl?.(releaseUrlFor(version))}>{children}</button>
  )
}

// Keep long release bodies available without letting one fill the entire dialog.
function ReleaseCard({ release, installed, selection, onInstall, busy }) {
  const [expanded, setExpanded] = useState(false)
  const { version, channel, title, dated, entries } = release
  const current = version === versionText(installed)
  const installReason=releaseInstallReason(release,selection)
  const lead = !title && entries[0] && !/^#{1,6} /.test(entries[0]) ? entries[0] : ''
  const details = lead ? entries.slice(1) : entries
  const preview = details.slice(0, expanded ? details.length : 6)
  return (
    <article className={'rounded-cardTheme border bg-canvas px-4 py-3 ' + (current ? 'border-accent' : 'border-border')}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="font-semibold">v{version}</h3>
        <span className={'rounded-full px-2 py-0.5 text-xs capitalize ' +
          (channel === 'nightly' ? 'bg-amber-900/60 text-amber-200' : 'bg-emerald-900/60 text-emerald-200')}>{channel}</span>
        {current && <span className="rounded-full border border-accent px-2 py-0.5 text-xs">Installed</span>}
        <time dateTime={dated.toISOString()} className="text-xs text-muted">{dateFormat.format(dated)}</time>
        <span className="ml-auto"><ReleaseLink version={version} /></span>
        {!current&&<button type="button" aria-label={'Install v'+version} title={installReason||'Install this exact release, back up and restart'}
          className="rounded bg-accent px-2 py-1 text-xs text-white disabled:bg-tertiary disabled:text-muted disabled:opacity-60"
          disabled={!!installReason||!!busy} onClick={()=>onInstall(version)}>{busy===version?'Verifying…':'Install & restart'}</button>}
      </div>
      {!current&&selection?.supported&&installReason&&<p className="text-xs text-muted mt-1">{installReason}</p>}
      {(title || lead) && <p className="mt-1 break-words font-semibold">{title || entryText(lead)}</p>}
      <div className="mt-2 space-y-1 break-words text-sm leading-relaxed text-muted">
        {preview.map((line, i) => /^#{1,6} /.test(line)
          ? <p key={i} className="pt-1 font-semibold text-text">{entryText(line.replace(/^#{1,6} /, ''))}</p>
          : <p key={i} className={/^[-*] /.test(line) ? 'pl-3' : ''}>
            {/^[-*] /.test(line) && <span aria-hidden="true" className="-ml-3 mr-1">•</span>}{entryText(line)}
          </p>)}
        {!entries.length && <p>No release notes were posted for this build.</p>}
      </div>
      {details.length > 6 && <button type="button" aria-expanded={expanded}
        className="mt-2 text-xs underline underline-offset-2" onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Show fewer notes' : 'Show all notes'}
      </button>}
    </article>
  )
}

function BundledCard({ title, entries }) {
  return (
    <article className="rounded-cardTheme border border-border bg-canvas px-4 py-3">
      <h3 className="mb-2 font-semibold">{title === 'Unreleased' ? 'Current development cycle' : title}</h3>
      <ul className="list-disc space-y-1 break-words pl-5 text-sm leading-relaxed text-muted">
        {entries.map((entry, i) => <li key={i} className="whitespace-pre-line">{entryText(entry)}</li>)}
      </ul>
    </article>
  )
}

export default function AppChangelog({ view, installed, onClose, onCheck, onReplayTour, onShowReleaseNotes, updateBusy=false, updateVersion }) {
  const [tab, setTab] = useState('changelog')
  const [channel, setChannel] = useState('all')
  const [fromInstalled, setFromInstalled] = useState(false)
  const [history, setHistory] = useState(null)
  const [fallback, setFallback] = useState(null)
  const [selection,setSelection]=useState(null)
  const [installing,setInstalling]=useState(null)
  const [installMessage,setInstallMessage]=useState('')
  const target = view.target
  const busy=installing||(updateBusy?(updateVersion||true):null)
  useEscapeKey(onClose, true)

  useEffect(()=>{
    let active=true
    window.electronAPI?.getAppUpdateState?.().then(state=>{if(active)setSelection(state?.selectedRelease)}).catch(()=>{})
    return ()=>{active=false}
  },[])

  // The main-process update continues independently of this dismissible
  // overlay, and its progress is also shown in the main update controls.
  const installVersion=async version=>{
    if(busy)return
    setInstalling(version);setInstallMessage('')
    try{
      const result=await window.electronAPI.installSelectedAppRelease(version)
      if(!result?.success&&!result?.cancelled)setInstallMessage(result?.error||'Could not install this release.')
      if(result?.success)setInstallMessage('Verified. Atlas will back up your library and restart.')
    }catch(error){setInstallMessage(error.message)}
    finally{setInstalling(null)}
  }

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const timeout = window.setTimeout(() => controller.abort(), 8000)
    fetchAppReleaseCards(controller.signal)
      .then(cards => { if (active) setHistory(cards) })
      .catch(() => { if (active) setHistory([]) })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      active = false
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [])

  const hasTarget = Boolean(target && history?.some(card => card.version === versionText(target)))
  useEffect(() => {
    if (!target || history === null || hasTarget) return undefined
    const controller = new AbortController()
    let active = true
    const timeout = window.setTimeout(() => controller.abort(), 8000)
    // Keep the exact bundled-to-offered comparison when the public list is
    // unavailable or doesn't list the target yet.
    fetchReleaseChangelog(target, controller.signal)
      .then(after => {
        const before = bundled[changelogChannel(installed)]
        if (active) setFallback({ target, sections: newerChangelogEntries(before, after, installed, target) })
      })
      .catch(() => { if (active) setFallback({ target, error: true }) })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      active = false
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [history, hasTarget, installed, target])

  const usableHistory = target ? hasTarget : Boolean(history?.length)
  const releases = usableHistory ? filterReleaseCards(history, { channel, installed, target, fromInstalled }) : []
  const localChannel = channel === 'all' ? changelogChannel(installed) : channel
  const result = fallback?.target === target ? fallback : null
  const sections = target ? result?.sections ?? [] : parseAppChangelog(bundled[localChannel])
  const loading = history === null || Boolean(target && !hasTarget && !result)
  const installedLabel = installed ? 'v' + versionText(installed) : null

  return (
    <div className="fixed inset-0 z-[2810] flex items-center justify-center bg-black/60 p-3 sm:p-4" onClick={onClose} role="presentation">
      <section role="dialog" aria-modal="true" aria-labelledby="app-changelog-title" onClick={(event) => event.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-[52rem] flex-col rounded-cardTheme border border-border bg-secondary text-text shadow-2xl">
        <header className="border-b border-border px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <h2 id="app-changelog-title" className="text-lg font-semibold">{target ? 'What’s New' : 'Atlas Changelog'}</h2>
            <button type="button" autoFocus className="rounded px-2 py-1 text-xl leading-none text-muted hover:bg-tertiary hover:text-text"
              aria-label="Close changelog" onClick={onClose}>×</button>
          </div>
          <div className="mt-2 flex gap-1" role="tablist" aria-label="Atlas information">
            {['changelog','about'].map(name=><button type="button" role="tab" key={name} id={`atlas-${name}-tab`}
              aria-controls={`atlas-${name}-panel`} aria-selected={tab===name}
              tabIndex={tab===name ? 0 : -1}
              className={'rounded px-3 py-1.5 text-sm capitalize '+(tab===name?'bg-accent text-white':'bg-tertiary hover:bg-primary')}
              onClick={()=>setTab(name)}
              onKeyDown={event=>{
                if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return
                event.preventDefault()
                const next=event.key==='Home'?'changelog':event.key==='End'?'about':name==='changelog'?'about':'changelog'
                setTab(next)
                document.getElementById(`atlas-${next}-tab`)?.focus()
              }}>{name}</button>)}
          </div>
          {tab==='changelog' && <><div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <p className="text-muted">{installedLabel && <><strong className="text-text">Installed: {installedLabel}</strong>{target && ' · '}</>}
              {target && 'Update: v' + versionText(target)}</p>
            {!target && usableHistory && (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={fromInstalled} disabled={!installedLabel} onChange={event => setFromInstalled(event.target.checked)} />
                From the installed version on
              </label>
            )}
          </div>
          {!target && (
            <div className="mt-3 flex gap-1" role="group" aria-label="Release channel">
              {['all', 'stable', 'nightly'].map(name => (
                <button type="button" key={name} aria-pressed={channel === name}
                  className={'rounded px-3 py-1 text-xs capitalize ' + (channel === name ? 'bg-accent text-white' : 'bg-tertiary')}
                  onClick={() => setChannel(name)}>{name}</button>
              ))}
            </div>
          )}</>}
        </header>
        {tab==='about' ? <div role="tabpanel" id="atlas-about-panel" aria-labelledby="atlas-about-tab" className="min-h-0 overflow-y-auto">
          <AboutContent version={installed} onClose={onClose} onReplayTour={onReplayTour} onShowReleaseNotes={onShowReleaseNotes}/>
        </div> : <>
        <div role="tabpanel" id="atlas-changelog-panel" aria-labelledby="atlas-changelog-tab" className="min-h-0 space-y-2 overflow-y-auto px-4 py-3 text-sm">
          {selection?.supported===false&&<p className="text-xs text-muted">{selection.reason}</p>}
          {loading && <p role="status" className="text-muted">Loading release notes…</p>}
          {!loading && !usableHistory && !target && <p role="status" className="text-muted">Couldn’t load release history. Showing bundled notes.</p>}
          {result?.error && <p role="status" className="text-muted">Couldn’t load notes for this update. You can still open its release page.</p>}
          {!loading && (usableHistory ? releases.map(release => <ReleaseCard key={release.version} release={release} installed={installed} selection={selection} onInstall={installVersion} busy={busy} />)
            : sections.map((section, i) => <BundledCard key={i} {...section} />))}
          {!loading && usableHistory && !releases.length && <p>No releases match these filters.</p>}
          {!loading && target && !usableHistory && result?.sections?.length === 0 && <p>No changelog entries were recorded between these builds.</p>}
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-3 border-t border-border px-4 py-3 text-sm">
          {(busy||installMessage)&&<p role="status" className="mr-auto break-words text-muted">{busy?typeof busy==='string'?'Installing v'+busy+': download, verify, back up and restart…':'Update in progress…':installMessage}</p>}
          {target ? <ReleaseLink version={target}>Open release page</ReleaseLink>
            : <button type="button" className="rounded bg-tertiary px-3 py-1" disabled={!!busy} onClick={onCheck}>Check for updates</button>}
        </footer></>}
      </section>
    </div>
  )
}
