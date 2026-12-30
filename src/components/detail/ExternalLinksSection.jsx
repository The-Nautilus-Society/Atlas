import { useState, useEffect, useRef, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { PREVIEW_BACK_EVENT } from '../../lib/keyboardShortcuts.js'
import ProviderIcon from './ProviderIcon.jsx'
import { providerIcon } from './providerIcons.js'

// External links for the details page, with DLC folded under the game they
// belong to and COLLAPSED by default.
//
// The server lets an admin mark a store link as a game or a DLC and tie a DLC
// to its base game (atlas_manual_links.entry_type / parent_*). Before that
// reached the client, a game with several Steam appids listed them as a flat
// run of identical-looking "Steam" rows with no indication that most were
// add-ons -- one title with a dozen season passes buried its own store page.
//
// A DLC whose parent is not in this list -- parented to an F95/LewdCorner
// mapping, to a link since removed, or never parented -- stays a top-level row.
// Hiding it would lose a real store page, and an admin who typed it as DLC
// still told us something worth showing, so it keeps its badge.

const iconFor = (link) => <ProviderIcon link={link} />

// key/value collide across rows -- several Steam appids all carry the key
// "steam_appid" -- so the value is part of the React key. With only one appid
// per game this never showed; it does now that DLC are listed.
const rowKey = (link) => `${link.key}:${link.value}`

const openUrl = (url) => (event) => {
  event.preventDefault()
  window.electronAPI?.openExternalUrl?.(url)
}

const LinkRow = ({ link, indented = false }) => (
  <div
    data-testid={indented ? 'dlc-link-row' : 'link-row'}
    style={{
      display: 'flex', alignItems: 'center', gap: 10, fontSize: 13,
      paddingLeft: indented ? 28 : 0,
    }}
  >
    {iconFor(link)}
    <span style={{ color: 'var(--color-muted)', minWidth: 92 }}>{link.label}</span>
    {link.url ? (
      <a
        href={link.url}
        title={String(link.value)}
        onClick={openUrl(link.url)}
        className="text-accent hover:underline"
        style={{ cursor: 'pointer', wordBreak: 'break-all' }}
      >
        {link.title || link.value}
      </a>
    ) : (
      <span style={{ wordBreak: 'break-all' }}>{link.value}</span>
    )}
    {/* Only shown for a DLC that could not be nested; a nested one is already
        under its parent and the indent says so. */}
    {link.isDlc && !indented ? (
      <span
        style={{
          fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.04em',
          color: 'var(--color-muted)', border: '1px solid var(--color-border)',
          borderRadius: 3, padding: '0 4px',
        }}
      >
        DLC
      </span>
    ) : null}
  </div>
)

const LinkGroup = ({ group }) => {
  // Collapsed on every mount, deliberately: the base game is the thing being
  // looked at, and a game with a dozen add-ons would otherwise push its own
  // metadata off the screen. Local state, so expanding one group does not
  // expand the others and nothing persists between visits.
  const [expanded, setExpanded] = useState(false)
  const count = group.dlc.length
  if (count === 0) return <LinkRow link={group} />
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <LinkRow link={group} />
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          className="hover:underline"
          style={{
            background: 'none', border: 'none', padding: 0, cursor: 'pointer',
            fontSize: 12, color: 'var(--color-muted)',
          }}
        >
          <i
            className={expanded ? 'fas fa-chevron-down' : 'fas fa-chevron-right'}
            style={{ marginRight: 5 }}
            aria-hidden="true"
          ></i>
          {count} DLC
        </button>
      </div>
      {expanded ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {group.dlc.map((child) => <LinkRow key={rowKey(child)} link={child} indented />)}
        </div>
      ) : null}
    </div>
  )
}

const ExternalLinksSection = ({ groups = [], onEditLinks }) => {
  if (groups.length === 0 && !onEditLinks) return null
  return (
    <section className="bg-secondary border border-border p-2">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-lg font-semibold">External Links</h2>
        {onEditLinks ? (
          <button
            type="button"
            aria-label="Edit external links"
            title="Edit external links"
            onClick={onEditLinks}
            className="px-2 py-1 hover:bg-buttonHover rounded"
          >
            <i className="fas fa-pen" aria-hidden="true"></i>
          </button>
        ) : null}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {groups.map((group) => <LinkGroup key={rowKey(group)} group={group} />)}
      </div>
    </section>
  )
}

export default ExternalLinksSection

// The compact banner uses only bundled icons. The overflow keeps every URL
// and DLC child accessible even if there are more links than fit in the row.
export function ExternalLinksBar({ groups = [], onEditLinks, onOpenChange }) {
  const [expanded, setExpanded] = useState(null)
  const host = useRef(null), overflow = useRef(null), anchor = useRef(null), hoverTimer = useRef(null)
  const [position, setPosition] = useState(null)
  const stopHover = () => clearTimeout(hoverTimer.current)
  const dismiss = () => { stopHover(); setExpanded(null) }
  const open = (id,event) => { stopHover(); anchor.current=event.currentTarget; setExpanded(id) }
  const leave = id => {
    stopHover()
    hoverTimer.current=setTimeout(()=>setExpanded(current=>current===id ? null : current),220)
  }
  useEffect(()=>()=>clearTimeout(hoverTimer.current),[])
  useLayoutEffect(() => {
    if (!expanded) return
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect()
      if (!rect) return
      const top = rect.bottom + 4
      if (rect.bottom < 0 || top > window.innerHeight - 80) { setExpanded(null); return }
      const width = Math.min(expanded==='all' ? 440 : 360,window.innerWidth-24)
      setPosition({top,left:Math.max(8,Math.min(rect.right-width,window.innerWidth-width-8)),width,maxHeight:window.innerHeight-top-12})
    }
    place()
    window.addEventListener('resize',place)
    window.addEventListener('scroll',place,true)
    return () => {
      window.removeEventListener('resize',place)
      window.removeEventListener('scroll',place,true)
      setPosition(null)
    }
  }, [expanded])
  useEffect(() => {
    if (!expanded) return
    onOpenChange?.(true)
    const back = event => { if (!event.defaultPrevented) { event.preventDefault(); dismiss() } }
    const key = event => { if (event.key === 'Escape') back(event) }
    const pointer = event => { if (!host.current?.contains(event.target) && !overflow.current?.contains(event.target)) dismiss() }
    window.addEventListener(PREVIEW_BACK_EVENT, back)
    window.addEventListener('keydown', key)
    window.addEventListener('pointerdown', pointer)
    return () => {
      window.removeEventListener(PREVIEW_BACK_EVENT, back)
      window.removeEventListener('keydown', key)
      window.removeEventListener('pointerdown', pointer)
      onOpenChange?.(false)
    }
  }, [expanded, onOpenChange])
  // Group actual provider identities, not generic custom-link labels. Include
  // every DLC under its own provider while preserving the original parent label.
  const providers = new Map()
  const add = (link,parent=null) => {
    if (!link.url) return
    const id = providerIcon(link).provider
    if (!providers.has(id)) providers.set(id,{id,link,entries:[]})
    providers.get(id).entries.push({link,parent})
  }
  for (const group of groups) {
    add(group)
    for (const child of group.dlc || []) add(child,group)
  }
  const featured = [...providers.values()].slice(0,7)
  const showMore = featured.length < providers.size || groups.some(g=>!g.url || g.dlc?.length)
  const buttonClass = 'grid h-8 min-w-8 place-items-center rounded border border-white/20 bg-black/80 px-1 text-white shadow-md shadow-black/60 hover:bg-black'
  if (!groups.length && !onEditLinks) return null
  const activeProvider=providers.get(expanded)
  const entryLabel=link=>link.title || `${link.label} ${link.value}`
  return <div ref={host} className="relative flex flex-wrap justify-end gap-1" aria-label="External links">
    {featured.map(({id,link,entries}) => {
      const many=entries.length>1
      return <button key={id} type="button" title={many ? `${link.label} (${entries.length} links)` : link.label}
        aria-label={many ? `${link.label} links` : `Open ${link.label} ${link.value}`}
        aria-expanded={many ? expanded===id : undefined} className={buttonClass}
        onMouseEnter={many ? event=>open(id,event) : undefined}
        onMouseLeave={many ? ()=>leave(id) : undefined}
        onClick={many ? event=>open(id,event) : ()=>{dismiss();window.electronAPI?.openExternalUrl?.(link.url)}}>{iconFor(link)}</button>
    })}
    {showMore && <button type="button" title="More external links" aria-label="More external links" aria-expanded={expanded==='all'}
      className={buttonClass} onClick={event=>expanded==='all' ? dismiss() : open('all',event)}>⋯</button>}
    {onEditLinks && <button type="button" title="Edit external links" aria-label="Edit external links" className={buttonClass} onClick={()=>{dismiss();onEditLinks()}}><i className="fas fa-pen" aria-hidden="true"/></button>}
    {expanded && position && createPortal(<div ref={overflow} role="region"
      aria-label={expanded==='all' ? 'All external links' : `${activeProvider?.link.label} links`}
      className="fixed z-[1700] overflow-auto rounded border border-border bg-secondary p-2 shadow-lg"
      onMouseEnter={stopHover} onMouseLeave={expanded==='all' ? undefined : ()=>leave(expanded)}
      style={position}>
      {expanded==='all' ? <ExternalLinksSection groups={groups}/> : activeProvider && <>
        <h2 className="px-2 py-1 font-semibold">{activeProvider.link.label}</h2>
        {activeProvider.entries.map(({link,parent})=><a key={rowKey(link)} href={link.url} title={String(link.value)}
          className={`block rounded px-2 py-1.5 hover:bg-selected ${parent?'ml-4':''}`}
          onClick={event=>{openUrl(link.url)(event);dismiss()}}>
          <span className="block break-words text-sm">{entryLabel(link)}{link.isDlc && ' · DLC'}</span>
          {parent && <span className="block text-xs text-muted">Part of {entryLabel(parent)}</span>}
          {link.title && <span className="block text-xs text-muted">{link.value}</span>}
        </a>)}
      </>}
    </div>,document.body)}
  </div>
}
