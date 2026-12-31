import { useEffect, useState } from 'react'
import GameBanner from '../../library/GameBanner.jsx'
import { useBannerTemplate } from '../../../theme/BannerTemplateProvider.jsx'
import { getBannerTotalSize } from '../../library/bannerLayout/bannerLayoutSchema.js'
import { normalizeThumbnailWidth, thumbnailGridColumns } from './thumbnailSizing.js'
import { normalizeGameForRenderer } from '../../../utils/gameDisplay.js'

export const normalizeRelatedBannerSize = value => normalizeThumbnailWidth(value, ({normal:480, compact:360, small:280})[value] ?? 480)
export const normalizeRelatedDisplay = value => ['grid', 'vertical'].includes(value) ? value : 'row'

// Prefetch each bounded row once, independently. The default creator row can
// appear before similarity scoring completes; toggling or splitting never refetches.
export function useRelatedTitles(game, enabled = true, unseenOnly = false) {
  const [result, setResult] = useState(null)
  const [unseen, setUnseen] = useState(null)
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
    setResult({identity, groups:{creator:null, similar:null}})
    const fetchMode = async mode => {
      const result = await window.electronAPI.getCatalogGames({
        options: {relatedMode:mode, relatedTo:{catalogKey, recordId:localId}},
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
  },[catalogKey,localId,identity,enabled])
  useEffect(() => {
    let canceled = false
    if (!enabled || !unseenOnly || (!catalogKey && !localId)) {
      setUnseen(null)
      return
    }
    setUnseen(null)
    window.electronAPI.getCatalogGames({
      options:{relatedMode:'similar',relatedUnseenOnly:true,relatedTo:{catalogKey,recordId:localId}},
    }).then(result=>{
      if (!canceled) setUnseen({identity,games:(result?.games || []).map(normalizeGameForRenderer).filter(Boolean)})
    }).catch(error=>{
      if (!canceled) {
        console.warn('Unseen similar titles unavailable:',error.message)
        setUnseen({identity,games:[]})
      }
    })
    return ()=>{canceled=true}
  },[catalogKey,localId,identity,enabled,unseenOnly])
  return {identity, groups, unseenSimilar:unseen?.identity===identity ? unseen.games : null}
}

export default function RelatedTitles({groups, mode = null, editing = false, bannerSize = 480, display = 'row', hideHeading = false, unseenOnly = false, unseenSimilar = null, onToggleUnseen, onSelect}) {
  const [selected, setSelected] = useState('creator')
  const template = useBannerTemplate('browse')
  const nativeWidth = template.type === 'layout' ? getBannerTotalSize(template.value).width : template.value.bannerWidth || 537
  const names = {creator:'Same creator', similar:'Similar titles'}
  const combined = mode === 'combined'
  const active = mode || (groups[selected]?.length ? selected : groups.creator?.length ? 'creator' : 'similar')
  const shared = combined || !mode
  const pending = shared ? groups.creator === null || groups.similar === null : groups[mode] === null
  const canFilter = (combined || active === 'similar') && Boolean(onToggleUnseen)
  const filtering = canFilter && unseenOnly
  const similarItems = filtering ? unseenSimilar : groups.similar
  // The similar query normally excludes the same creator. Keep the first
  // occurrence anyway so a title mapped to both lists cannot get two cards.
  const seen = new Set()
  const items = combined
    ? [...(groups.creator || []), ...(similarItems || [])].filter(item => {
      if (seen.has(item.catalogKey)) return false
      seen.add(item.catalogKey)
      return true
    })
    : filtering ? unseenSimilar : groups[active]
  const available = combined ? Boolean(groups.creator?.length || groups.similar?.length) : Boolean(groups[active]?.length)
  const heading = combined ? 'Related titles' : names[active]
  if (!available || (shared && groups.creator === null)) return pending
    ? <div className="text-sm text-muted" role="status">Loading {shared ? 'related titles' : names[mode].toLowerCase()}…</div>
    : editing ? <section className="border border-border bg-secondary p-3"><h2 className="font-semibold">{shared ? 'Related titles' : names[mode]}</h2><p className="text-sm text-muted">No matching titles for this game.</p></section> : null
  const cap = normalizeRelatedBannerSize(bannerSize)
  const grid = display === 'grid'
  const vertical = display === 'vertical'
  return <div className="min-w-0" data-testid="related-titles">
    <section aria-label={heading} className="border border-border bg-secondary p-2 min-w-0">
      {(!mode || !hideHeading || canFilter) && <div className="flex items-center gap-2 mb-2 flex-wrap">
        {mode ? !hideHeading && <h2 className="text-lg font-semibold">{heading}</h2>
          : Object.entries(names).map(([key,label]) => <button key={key} type="button"
            aria-pressed={active === key} disabled={!groups[key]?.length}
            className={'rounded border border-border px-3 py-1 text-sm disabled:opacity-40 '+(active === key ? 'bg-selected' : 'bg-primary hover:bg-selected')}
            onClick={()=>setSelected(key)}>{label}{groups[key] === null ? '…' : ''}</button>)}
        {canFilter && <button type="button" aria-pressed={unseenOnly}
          title={combined ? "Hide installed and wishlisted similar titles; same creator is unchanged" : "Hide installed and wishlisted titles"} className={'ml-auto rounded border border-border px-2 py-1 text-xs '+(unseenOnly?'bg-selected':'bg-primary hover:bg-selected')}
          onClick={()=>onToggleUnseen(!unseenOnly)}>New to me</button>}
      </div>}
      {combined && similarItems === null && <p role="status" className="p-2 text-sm text-muted">{filtering ? 'Finding new similar titles…' : 'Loading similar titles…'}</p>}
      {combined && filtering && similarItems?.length === 0 && <p className="p-2 text-sm text-muted">No uninstalled, non-wishlisted similar titles.</p>}
      {!combined && filtering && items === null ? <p role="status" className="p-2 text-sm text-muted">Finding new similar titles…</p>
        : !combined && filtering && !items.length ? <p className="p-2 text-sm text-muted">No uninstalled, non-wishlisted matches.</p>
        : items.length > 0 && <div className={grid ? 'grid gap-3 py-2' : vertical ? 'flex flex-col gap-3 overflow-y-auto overflow-x-hidden py-2' : 'flex gap-3 overflow-x-auto overflow-y-hidden py-2'}
        style={grid ? {gridTemplateColumns:thumbnailGridColumns(cap,items.length)} : vertical ? {maxHeight:'min(60vh, 480px)'} : undefined}
        data-testid="related-banner-row" data-display={display}>
        {items.map(item=><div key={item.catalogKey} className="shrink-0 min-w-0" style={{width:grid ? '100%' : cap ? `min(100%, ${cap}px)` : '100%',maxWidth:cap || undefined,containerType:'inline-size'}} role="button" tabIndex={0}
          aria-label={'Open '+item.title} onKeyDown={event=>{
            if(event.key==='Enter'||event.key===' '){event.preventDefault();onSelect(item)}
          }}>
          <div style={{zoom:`calc(100cqw / ${nativeWidth}px)`}}>
            <GameBanner game={item} templateScope="browse" onSelect={()=>onSelect(item)}/>
          </div>
        </div>)}
      </div>}
    </section>
  </div>
}
