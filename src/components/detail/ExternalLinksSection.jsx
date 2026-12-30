import { useState, useEffect, useRef } from 'react'
import { PREVIEW_BACK_EVENT } from '../../lib/keyboardShortcuts.js'
import ProviderIcon from './ProviderIcon.jsx'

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
        onClick={openUrl(link.url)}
        className="text-accent hover:underline"
        style={{ cursor: 'pointer', wordBreak: 'break-all' }}
      >
        {link.value}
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
  const [expanded, setExpanded] = useState(false)
  const host = useRef(null)
  useEffect(() => {
    if (!expanded) return
    onOpenChange?.(true)
    const dismiss = () => setExpanded(false)
    const back = event => { if (!event.defaultPrevented) { event.preventDefault(); dismiss() } }
    const key = event => { if (event.key === 'Escape') back(event) }
    const pointer = event => { if (!host.current?.contains(event.target)) dismiss() }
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
  const featured = groups.filter(group => group.url).slice(0, 7)
  const showMore = featured.length !== groups.length || groups.some(group => group.dlc?.length)
  if (!groups.length && !onEditLinks) return null
  return <div ref={host} className="relative flex flex-wrap justify-end gap-1" aria-label="External links">
    {featured.map(link => <button key={rowKey(link)} type="button" title={link.label} aria-label={`Open ${link.label} ${link.value}`}
      className="grid h-8 min-w-8 place-items-center rounded border border-border bg-primary/90 px-1 hover:bg-selected"
      onClick={() => window.electronAPI?.openExternalUrl?.(link.url)}>{iconFor(link)}</button>)}
    {showMore && <button type="button" title="More external links" aria-label="More external links" aria-expanded={expanded}
      className="grid h-8 min-w-8 place-items-center rounded border border-border bg-primary/90 px-1 hover:bg-selected" onClick={() => setExpanded(!expanded)}>⋯</button>}
    {onEditLinks && <button type="button" title="Edit external links" aria-label="Edit external links" className="grid h-8 min-w-8 place-items-center rounded border border-border bg-primary/90 px-1 hover:bg-selected" onClick={onEditLinks}><i className="fas fa-pen" aria-hidden="true"/></button>}
    {expanded && <div className="absolute top-full right-0 mt-1 z-40 max-h-60 max-w-sm overflow-auto rounded border border-border bg-secondary p-2 shadow-lg"><ExternalLinksSection groups={groups}/></div>}
  </div>
}
