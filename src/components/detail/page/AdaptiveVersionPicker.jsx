import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PREVIEW_BACK_EVENT } from '../../../lib/keyboardShortcuts.js'
import { PLAYSTATE_OPTIONS } from '../../../utils/playstates.js'
import { ACTION_BTN, formatPlaytime } from './gameDetailUtils.js'
import { placeSplitMenu } from './SplitButtonMenu.jsx'
import VersionContextMenu, { VersionSteamBadge, versionHasSteam } from './VersionContextMenu.jsx'

export default function AdaptiveVersionPicker({ children, versions = [], selectedVersionId, onSelectVersion,
  items = [], onManageVersions, onOpenSteam, getSteamAppId, onOpenFolder, onVersionProperties, onUninstallSteam,
  onSetPlaystate, titlePlaystate, onSetTitlePlaystate, onOpenChange,
  caretBackground = 'var(--color-detail-accent)', caretColor = 'var(--color-detail-accent-text)', caretBorder = 'none',
  label = 'Choose version or install options' }) {
  const isInstalled = version => version.isInstalled === true && !['pending', 'missing'].includes(version.installState)
  const available = versions.filter(version => isInstalled(version) || (version.installState !== 'pending' && versionHasSteam(version, getSteamAppId)))
  const installedCount = available.filter(isInstalled).length
  const large = available.length > 5
  const [open, setOpen] = useState(false)
  const [context, setContext] = useState(null)
  const [position, setPosition] = useState(null)
  const hostRef = useRef(null), caretRef = useRef(null), panelRef = useRef(null), firstFocus = useRef(null)
  const didFocus = useRef(false), hoverTimer = useRef(null), onOpenChangeRef = useRef(onOpenChange)
  useEffect(() => { onOpenChangeRef.current = onOpenChange }, [onOpenChange])
  const close = useCallback(() => {
    clearTimeout(hoverTimer.current)
    setContext(null)
    setOpen(false)
    caretRef.current?.focus()
  }, [])
  useEffect(() => { onOpenChangeRef.current?.(open) }, [open])
  useEffect(() => () => { clearTimeout(hoverTimer.current); onOpenChangeRef.current?.(false) }, [])
  const place = useCallback(() => {
    if (!panelRef.current || !hostRef.current) return
    setPosition(placeSplitMenu({ anchor: hostRef.current.getBoundingClientRect(),
      panel: panelRef.current.getBoundingClientRect(), viewport: { width: innerWidth, height: innerHeight } }))
  }, [])
  useLayoutEffect(() => {
    if (!open) { setPosition(null); didFocus.current = false; return }
    if (!large) place()
  }, [open, large, place])
  useLayoutEffect(() => {
    if (!open || (!large && !position) || didFocus.current) return
    didFocus.current = true
    ;(firstFocus.current || panelRef.current)?.focus()
  }, [open, large, position])
  useEffect(() => {
    if (!open) return undefined
    const back = event => {
      if (event.defaultPrevented) return
      event.preventDefault()
      if (context) setContext(null)
      else close()
    }
    const key = event => { if (event.key === 'Escape') back(event) }
    const pointer = event => {
      if (panelRef.current?.contains(event.target) || caretRef.current?.contains(event.target)) return
      if (context && event.target.closest?.('[role="menu"]')) return
      close()
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener(PREVIEW_BACK_EVENT, back)
    document.addEventListener('mousedown', pointer)
    if (!large) { window.addEventListener('resize', place); window.addEventListener('scroll', place, true) }
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener(PREVIEW_BACK_EVENT, back)
      document.removeEventListener('mousedown', pointer)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, large, context, close, place])
  const usable = items.filter(item => item && (typeof item.onSelect === 'function' || item.disabled))
  const labelCounts = new Map()
  for (const v of available) { const name = v.version || 'Unknown version'; labelCounts.set(name, (labelCounts.get(name) || 0) + 1) }
  const selectedIndex = available.findIndex(v => selectedVersionId != null && v.version_id === selectedVersionId)
  const run = callback => { close(); callback?.() }
  const stopHover = () => clearTimeout(hoverTimer.current)
  const startHover = () => {
    stopHover()
    if (large || open) return
    hoverTimer.current = setTimeout(() => setOpen(true), 120)
  }
  const leaveHover = () => {
    stopHover()
    if (!large && open && !context) hoverTimer.current = setTimeout(close, 2000)
  }
  const toggle = () => { stopHover(); if (open) close(); else setOpen(true) }
  const menuFor = (event, version, caret = false) => {
    if (event.defaultPrevented) return
    event.preventDefault()
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    stopHover()
    setContext({ version, point: caret ? { x: rect.right, y: rect.bottom } : { x: event.clientX, y: event.clientY } })
  }
  const panel = <section ref={panelRef} role="dialog" aria-modal={large || undefined} aria-label="Choose version" tabIndex={-1}
    className="flex flex-col overflow-hidden rounded border border-border bg-primary text-text shadow-2xl outline-none"
    style={large ? { width: 'min(660px, 95vw)', maxHeight: '85vh' } : { position: 'fixed', zIndex: 3001,
      left: position?.left ?? 0, top: position?.top ?? 0, visibility: position ? 'visible' : 'hidden',
      width: 'min(376px, calc(100vw - 16px))', maxHeight: 'calc(100vh - 16px)' }}
    onMouseEnter={stopHover} onMouseLeave={leaveHover}
    onKeyDown={event => {
      stopHover()
      if (!large || event.key !== 'Tab') return
      const buttons = [...event.currentTarget.querySelectorAll('button:not(:disabled), select:not(:disabled)')]
      if (event.shiftKey && document.activeElement === buttons[0]) { event.preventDefault(); buttons.at(-1)?.focus() }
      else if (!event.shiftKey && document.activeElement === buttons.at(-1)) { event.preventDefault(); buttons[0]?.focus() }
    }}>
    <header className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
      <strong className="text-sm">Choose version</strong><span className="ml-auto text-xs text-muted">{installedCount} installed{available.length > installedCount ? ` · ${available.length-installedCount} not installed` : ''}</span>
      {large && <button type="button" className="px-2 text-muted hover:text-text" onClick={close} aria-label="Close version picker">×</button>}
    </header>
    <div className="min-h-0 overflow-y-auto">
      {available.map((v, index) => {
        const selected = index === selectedIndex
        const name = v.version || 'Unknown version'
        const status = `${selected ? 'Selected · ' : ''}${isInstalled(v) ? (selected ? '' : 'Installed · ') : 'Not installed · '}${formatPlaytime(v.version_playtime)}`
        const steam = versionHasSteam(v, getSteamAppId)
        const source = steam ? 'Steam' : v.source === 'gog' ? 'GOG' : v.source || 'Local'
        const appId = (steam && getSteamAppId?.(v)) || v.source_app_id || v.sourceAppId
        const path = v.exec_path || v.game_path
        const parts = path?.split(/[\\/]/).filter(Boolean) || []
        const shortPath = parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : path
        const id = `#${v.version_id ?? index + 1}`
        const identity = [source, appId, path, id].filter(Boolean).join(' · ')
        const shortIdentity = [source, appId, shortPath || id].filter(Boolean).join(' · ')
        return <div key={v.version_id ?? index} className={`flex items-center gap-2 border-b border-border px-2 py-1.5 ${selected ? 'bg-selected' : 'hover:bg-secondary'}`}
          onContextMenu={event => menuFor(event, v)}>
          <button type="button" className="min-w-0 flex-1 px-1 py-1 text-left" aria-pressed={selected}
            ref={index === Math.max(0, selectedIndex) ? firstFocus : null} title={identity} aria-label={`${name} ${status} · ${identity}`}
            onClick={() => run(() => onSelectVersion?.(v))}>
            <span className="block truncate text-sm font-semibold">{name}</span>
            <span className="block text-[11px] text-muted">{status}</span>
            {labelCounts.get(name) > 1 && <span className="block truncate text-[11px] text-muted">{shortIdentity}</span>}
          </button>
          {steam && <VersionSteamBadge version={v} getSteamAppId={getSteamAppId} onOpenSteam={onOpenSteam} />}
          {selected && <i className="fas fa-check text-accent text-xs" aria-label="Selected version" />}
          <button type="button" className="shrink-0 rounded px-2 py-1 hover:bg-secondary text-muted" title="Version actions"
            aria-label={`Actions for ${name}`} onClick={event => menuFor(event, v, true)}>⋯</button>
        </div>
      })}
      {!available.length && <p className="px-3 py-2 text-xs text-muted">No installed versions</p>}
    </div>
    <footer className="shrink-0 overflow-y-auto max-h-[48vh]">
      {onSetTitlePlaystate && <div className="px-3 py-2 border-t border-border">
        <label className="flex items-center justify-between gap-2 text-xs text-muted">Title playstate
          <select value={titlePlaystate || ''} onChange={e => onSetTitlePlaystate(e.target.value || null)} className="rounded border border-border bg-primary px-2 py-1 text-text">
            <option value="">Set playstate</option>{PLAYSTATE_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
          </select>
        </label></div>}
      {usable.map(item => <button key={item.id || item.label} type="button" disabled={item.disabled}
        className="flex w-full items-start gap-2 border-t border-border px-3 py-2 text-left hover:bg-selected disabled:opacity-50"
        onClick={() => { if (!item.disabled) run(item.onSelect) }}>
        {item.icon && <i className={`${item.icon} mt-0.5 w-4 text-center text-xs`} aria-hidden="true" />}
        <span className="min-w-0"><span className="block text-sm">{item.label}</span>
          {item.description && <span className="block text-[11px] text-muted">{item.description}</span>}</span></button>)}
      {onManageVersions && <button type="button" className="block w-full border-t border-border px-3 py-2 text-left text-sm hover:bg-selected"
        onClick={() => run(onManageVersions)}>Manage Versions</button>}
    </footer>
    {context && <VersionContextMenu version={context.version} point={context.point} onClose={() => setContext(null)}
      getSteamAppId={getSteamAppId} onOpenSteam={onOpenSteam} onOpenFolder={onOpenFolder}
      onVersionProperties={onVersionProperties} onUninstallSteam={onUninstallSteam} onSetPlaystate={onSetPlaystate} onLeavePicker={close} />}
  </section>
  return <span ref={hostRef} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
    {children}
    <button ref={caretRef} type="button" title={label} aria-label={label} aria-haspopup="dialog" aria-expanded={open}
      onMouseEnter={startHover} onMouseLeave={leaveHover} onClick={event => { event.stopPropagation(); toggle() }}
      style={{ ...ACTION_BTN, width: 30, minWidth: 30, padding: 0, borderRadius: 2, background: caretBackground, color: caretColor, border: caretBorder }}>
      <i className="fas fa-caret-down text-xs" aria-hidden="true" /></button>
    {open && createPortal(large ? <div className="fixed inset-0 z-[2800] flex items-center justify-center bg-black/60 p-4"
      onClick={event => { if (event.target === event.currentTarget) close() }}>{panel}</div> : panel, document.body)}
  </span>
}
