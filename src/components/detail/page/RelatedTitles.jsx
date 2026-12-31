import { useCallback, useEffect, useRef, useState } from 'react'
import GameBanner from '../../library/GameBanner.jsx'
import { useBannerTemplate } from '../../../theme/BannerTemplateProvider.jsx'
import { getBannerTotalSize } from '../../library/bannerLayout/bannerLayoutSchema.js'
import { normalizeThumbnailWidth, thumbnailGridColumns } from './thumbnailSizing.js'
import { normalizeGameForRenderer } from '../../../utils/gameDisplay.js'

export const normalizeRelatedBannerSize = value => normalizeThumbnailWidth(value, ({normal:480, compact:360, small:280})[value] ?? 480)
export const normalizeRelatedDisplay = value => ['grid', 'vertical'].includes(value) ? value : 'row'

// Prefetch each bounded row once, independently. The default creator row can
// appear before similarity scoring completes; toggling or splitting never refetches.
const RELATED_BASE = 12

function useRelatedGroups(game, enabled, unseenOnly = false, limit = RELATED_BASE) {
  const [result, setResult] = useState(null)
  const recordId = Number(game?.record_id)
  const localId = Number.isSafeInteger(recordId) && recordId > 0 ? recordId : null
  const catalogKey = game?.catalogKey || (game?.atlas_id ? 'atlas:'+game.atlas_id
    : game?.steam_id ? 'steam:'+game.steam_id : game?.gog_id ? 'gog:'+game.gog_id
      : game?.lc_id ? 'lewdcorner:'+game.lc_id : null)
  const identity = JSON.stringify([catalogKey, localId])
  const groups = !enabled || (!catalogKey && !localId) ? {creator:[], similar:[]}
    : result?.identity === identity ? result.groups : {creator:null, similar:null}
  useEffect(() => {
    let canceled = false
    if (!enabled || (!catalogKey && !localId)) {
      setResult(null)
      return
    }
    setResult(current => current?.identity === identity ? current : {identity, groups:{creator:null, similar:null}})
    const fetchMode = async mode => {
      const result = await window.electronAPI.getCatalogGames({
        options: {relatedMode:mode, ...(limit > RELATED_BASE ? {relatedLimit:limit} : {}), ...(unseenOnly ? {relatedUnseenOnly:true} : {}), relatedTo:{catalogKey, recordId:localId}},
      })
      return (result?.games || []).map(normalizeGameForRenderer).filter(Boolean)
    }
    for (const mode of ['creator', 'similar']) {
      fetchMode(mode).catch(error => {
        if (!canceled) console.warn('Related titles unavailable:', error.message)
        return []
      }).then(games => {
        if (!canceled) setResult(current => current?.identity === identity
          ? {identity, groups:{...current.groups, [mode]:games}} : current)
      })
    }
    return () => { canceled = true }
  },[catalogKey,localId,identity,enabled,unseenOnly,limit])
  return {identity, groups}
}

// Keep the original row available when disabling the global filter. Both
// filtered groups are queried before their own LIMIT, never trimmed locally.
export function useRelatedTitles(game, enabled = true, unseenOnly = false) {
  const [limit, setLimit] = useState(RELATED_BASE)
  // Only grow the requested reserve while a detail page is open; retain the
  // ranked prefix across resizing, tab switching and changing display modes.
  const requestLimit = useCallback(value => setLimit(previous => Math.max(previous, value)), [])
  const normal = useRelatedGroups(game, enabled, false, limit)
  const unseen = useRelatedGroups(game, enabled && unseenOnly, true, limit)
  return {...normal, unseenGroups:unseen.groups, requestLimit}
}

export default function RelatedTitles({groups, mode = null, editing = false, bannerSize = 480, display = 'row', hideHeading = false, unseenOnly = false, unseenGroups = {creator:null, similar:null}, onToggleUnseen, onRequestLimit, onSelect}) {
  const [selected, setSelected] = useState('creator')
  const template = useBannerTemplate('browse')
  const nativeWidth = template.type === 'layout' ? getBannerTotalSize(template.value).width : template.value.bannerWidth || 537
  const names = {creator:'Same creator', similar:'Similar titles'}
  const combined = mode === 'combined'
  const active = mode || (groups[selected]?.length ? selected : groups.creator?.length ? 'creator' : 'similar')
  const shared = combined || !mode
  const pending = shared ? groups.creator === null || groups.similar === null : groups[mode] === null
  const canFilter = Boolean(onToggleUnseen)
  const filtering = canFilter && unseenOnly
  const visible = filtering ? unseenGroups : groups
  const cap = normalizeRelatedBannerSize(bannerSize)
  const grid = display === 'grid'
  const vertical = display === 'vertical'
  const gridRef = useRef(null)
  const [columns, setColumns] = useState(1)
  // Keep the original bounded count in row/vertical modes, and use real
  // ranked candidates to complete the last wrapping row without duplicates.
  const distinct = list => {
    const seen = new Set()
    return list.filter(item => !seen.has(item.catalogKey) && seen.add(item.catalogKey))
  }
  const creator = visible.creator || []
  const similar = visible.similar || []
  const creatorKeys = combined ? new Set(creator.map(item=>item.catalogKey)) : null
  const base = combined ? distinct([...creator.slice(0,RELATED_BASE),...similar.slice(0,RELATED_BASE)]) : (visible[active] || []).slice(0,RELATED_BASE)
  const extra = grid && base.length ? (columns - base.length % columns) % columns : 0
  const complete = combined ? visible.creator !== null && visible.similar !== null : visible[active] !== null
  const canExtend = combined ? creator.length >= RELATED_BASE || similar.length >= RELATED_BASE : base.length >= RELATED_BASE
  useEffect(() => {
    if (complete && extra && canExtend) onRequestLimit?.(RELATED_BASE + extra)
  },[complete,extra,canExtend,onRequestLimit])
  const baseKeys = new Set(base.map(item=>item.catalogKey))
  const reserve = combined
    ? distinct([...similar.slice(RELATED_BASE),...creator.slice(RELATED_BASE)]).filter(item=>!baseKeys.has(item.catalogKey)).slice(0,extra)
    : (visible[active] || []).slice(RELATED_BASE,RELATED_BASE+extra)
  const shown = new Set([...base,...reserve].map(item=>item.catalogKey))
  const items = combined
    ? distinct([...creator,...similar]).filter(item=>shown.has(item.catalogKey))
    : visible[active] === null ? null : [...base,...reserve]
  const available = combined ? Boolean(groups.creator?.length || groups.similar?.length) : Boolean(groups[active]?.length)
  const hasGrid = grid && available && !(shared && groups.creator === null)
    && !(combined && visible.creator === null) && Boolean(items?.length)
  // Match thumbnailGridColumns' min track and actual gap. The scrollbar,
  // fixed columns and window resizing are reflected in the measured width.
  useEffect(() => {
    const node = gridRef.current
    if (!hasGrid || !node) return
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(node).columnGap) || 12
      const count = cap ? Math.floor((node.clientWidth + gap) / (Math.round(cap * 0.75) + gap)) : 4
      setColumns(Math.max(1, Math.min(89, count)))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  },[hasGrid,cap])
  const heading = combined ? 'Related titles' : names[active]
  if (!available || (shared && groups.creator === null)) return pending
    ? <div className="text-sm text-muted" role="status">Loading {shared ? 'related titles' : names[mode].toLowerCase()}…</div>
    : editing ? <section className="border border-border bg-secondary p-3"><h2 className="font-semibold">{shared ? 'Related titles' : names[mode]}</h2><p className="text-sm text-muted">No matching titles for this game.</p></section> : null
  return <div className="min-w-0" data-testid="related-titles">
    <section aria-label={heading} className="border border-border bg-secondary p-2 min-w-0">
      {(!mode || !hideHeading || canFilter) && <div className="flex items-center gap-2 mb-2 flex-wrap">
        {mode ? !hideHeading && <h2 className="text-lg font-semibold">{heading}</h2>
          : Object.entries(names).map(([key,label]) => <button key={key} type="button"
            aria-pressed={active === key} disabled={!groups[key]?.length}
            className={'rounded border border-border px-3 py-1 text-sm disabled:opacity-40 '+(active === key ? 'bg-selected' : 'bg-primary hover:bg-selected')}
            onClick={()=>setSelected(key)}>{label}{groups[key] === null ? '…' : ''}</button>)}
        {canFilter && <button type="button" role="switch" aria-checked={unseenOnly} aria-label="New to me"
          title="Hide library titles (including owned games not installed) and wishlisted titles" className="ml-auto inline-flex items-center gap-2 rounded-full border border-border px-2 py-1 text-xs hover:bg-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          onClick={()=>onToggleUnseen(!unseenOnly)}>
          New to me <span aria-hidden="true" className={'relative inline-block w-9 h-5 rounded-full border border-border '+(unseenOnly?'bg-accent':'bg-tertiary')}><span className={'absolute top-0.5 left-0.5 w-3.5 h-3.5 rounded-full bg-white shadow transition-transform '+(unseenOnly?'translate-x-4':'')}/></span>
          <span aria-hidden="true">{unseenOnly?'On':'Off'}</span>
        </button>}
      </div>}
      {combined && visible.creator === null ? <p role="status" className="p-2 text-sm text-muted">Finding new related titles…</p>
        : items === null ? <p role="status" className="p-2 text-sm text-muted">Finding new related titles…</p>
        : filtering && items.length === 0 && (!combined || visible.similar !== null) ? <p className="p-2 text-sm text-muted">No new matches.</p>
        : items.length > 0 && <div ref={gridRef} className={grid ? 'grid gap-3 py-2' : vertical ? 'flex flex-col gap-3 overflow-y-auto overflow-x-hidden py-2' : 'flex gap-3 overflow-x-auto overflow-y-hidden py-2'}
        style={grid ? {gridTemplateColumns:thumbnailGridColumns(cap,items.length)} : vertical ? {maxHeight:'min(60vh, 480px)'} : undefined}
        data-testid="related-banner-row" data-display={display}>
        {items.map(item=><div key={item.catalogKey} className="shrink-0 min-w-0" style={{width:grid ? '100%' : cap ? `min(100%, ${cap}px)` : '100%',maxWidth:cap || undefined,containerType:'inline-size'}} role="button" tabIndex={0}
          aria-label={'Open '+item.title} onKeyDown={event=>{
            if(event.key==='Enter'||event.key===' '){event.preventDefault();onSelect(item)}
          }}>
          <div style={{zoom:`calc(100cqw / ${nativeWidth}px)`}}>
            <GameBanner game={item} templateScope="browse" sameCreator={creatorKeys?.has(item.catalogKey)} onSelect={()=>onSelect(item)}/>
          </div>
        </div>)}
      </div>}
      {combined && visible.creator !== null && visible.similar === null && <p role="status" className="p-2 text-sm text-muted">{filtering ? 'Finding new similar titles…' : 'Loading similar titles…'}</p>}
    </section>
  </div>
}
