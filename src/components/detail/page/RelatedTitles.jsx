import { useEffect, useState } from 'react'
import GameBanner from '../../library/GameBanner.jsx'
import { normalizeGameForRenderer } from '../../../utils/gameDisplay.js'

const BANNER_SCALE = {normal:1, compact:0.75, small:0.6}
export const normalizeRelatedBannerSize = value => Object.hasOwn(BANNER_SCALE, value) ? value : 'normal'
export const normalizeRelatedDisplay = value => value === 'grid' ? 'grid' : 'row'

// Prefetch each bounded row once, independently. The default creator row can
// appear before similarity scoring completes; toggling or splitting never refetches.
export function useRelatedTitles(game, enabled = true) {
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
  return {identity, groups}
}

export default function RelatedTitles({groups, split = false, editing = false, bannerSize = 'normal', display = 'row', hideHeading = false, onSelect}) {
  const [selected, setSelected] = useState('creator')
  const pending = groups.creator === null || groups.similar === null
  const names = {creator:'Same creator', similar:'Similar titles'}
  const active = groups[selected]?.length ? selected : groups.creator?.length ? 'creator' : 'similar'
  const modes = split ? ['creator','similar'].filter(mode => groups[mode]?.length)
    : groups[active]?.length && groups.creator !== null ? [active] : []
  if (!modes.length) return pending
    ? <div className="text-sm text-muted" role="status">Loading related titles…</div>
    : editing ? <section className="border border-border bg-secondary p-3"><h2 className="font-semibold">Related titles</h2><p className="text-sm text-muted">No matching titles for this game.</p></section> : null
  return <div className="space-y-3 min-w-0" data-testid="related-titles">
    {modes.map(mode => <section key={mode} aria-label={names[mode]} className="border border-border bg-secondary p-2 min-w-0">
      <div className="flex items-center gap-2 mb-2 flex-wrap">
        {split ? !hideHeading && <h2 className="text-lg font-semibold">{names[mode]}</h2>
          : Object.entries(names).map(([key,label]) => <button key={key} type="button"
            aria-pressed={mode === key} disabled={!groups[key]?.length}
            className={'rounded border border-border px-3 py-1 text-sm disabled:opacity-40 '+(mode === key ? 'bg-selected' : 'bg-primary hover:bg-selected')}
            onClick={()=>setSelected(key)}>{label}{groups[key] === null ? '…' : ''}</button>)}
      </div>
      <div className={'flex gap-3 overflow-x-auto overflow-y-hidden py-2'+(display === 'grid' ? ' flex-wrap' : '')} data-testid="related-banner-row">
        {groups[mode].map(item=><div key={item.catalogKey} className="shrink-0" style={{zoom:BANNER_SCALE[normalizeRelatedBannerSize(bannerSize)]}} role="button" tabIndex={0}
          aria-label={'Open '+item.title} onKeyDown={event=>{
            if(event.key==='Enter'||event.key===' '){event.preventDefault();onSelect(item)}
          }}>
          <GameBanner game={item} templateScope="browse" onSelect={()=>onSelect(item)}/>
        </div>)}
      </div>
    </section>)}
  </div>
}
