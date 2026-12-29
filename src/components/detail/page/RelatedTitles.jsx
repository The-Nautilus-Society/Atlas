import { useEffect, useState } from 'react'
import GameBanner from '../../library/GameBanner.jsx'
import { normalizeGameForRenderer } from '../../../utils/gameDisplay.js'

// Both bounded sets are loaded once per title, so toggling or splitting never
// refetches and a stale response from a previous detail cannot replace it.
export default function RelatedTitles({game, split = false, onSelect}) {
  const [groups, setGroups] = useState(null)
  const [selected, setSelected] = useState('creator')
  const recordId = Number(game?.record_id)
  const localId = Number.isSafeInteger(recordId) && recordId > 0 ? recordId : null
  const catalogKey = game?.catalogKey || (game?.atlas_id ? 'atlas:'+game.atlas_id
    : game?.steam_id ? 'steam:'+game.steam_id : game?.gog_id ? 'gog:'+game.gog_id
      : game?.lc_id ? 'lewdcorner:'+game.lc_id : null)
  useEffect(() => {
    let canceled = false
    setGroups(null)
    setSelected('creator')
    if (!catalogKey && !localId) return
    const fetchMode = async mode => {
      const result = await window.electronAPI.getCatalogGames({
        options: {relatedMode:mode, relatedTo:{catalogKey, recordId:localId}},
      })
      return (result?.games || []).map(normalizeGameForRenderer).filter(Boolean)
    }
    Promise.all([fetchMode('creator'), fetchMode('similar')]).then(([creator, similar]) => {
      if (canceled) return
      setGroups({creator, similar})
      setSelected(creator.length ? 'creator' : 'similar')
    }).catch(error => {
      if (!canceled) console.warn('Related titles unavailable:', error.message)
    })
    return () => { canceled = true }
  },[catalogKey,localId])
  if (!groups || (!groups.creator.length && !groups.similar.length)) return null
  const names = {creator:'Same creator', similar:'Similar titles'}
  const active = groups[selected]?.length ? selected : groups.creator.length ? 'creator' : 'similar'
  const modes = split ? ['creator','similar'].filter(mode => groups[mode].length) : [active]
  return <div className="mt-3 space-y-3" data-testid="related-titles">
    {modes.map(mode => <section key={mode} aria-label={names[mode]} className="border border-border bg-secondary p-2 min-w-0">
      <div className="flex items-center gap-2 mb-2 flex-wrap">
        {split ? <h2 className="text-lg font-semibold">{names[mode]}</h2>
          : Object.entries(names).map(([key,label]) => <button key={key} type="button"
            aria-pressed={mode === key} disabled={!groups[key].length}
            className={'rounded border border-border px-3 py-1 text-sm disabled:opacity-40 '+(mode === key ? 'bg-selected' : 'bg-primary hover:bg-selected')}
            onClick={()=>setSelected(key)}>{label}</button>)}
      </div>
      <div className="flex gap-3 overflow-x-auto overflow-y-hidden py-2" data-testid="related-banner-row">
        {groups[mode].map(item=><div key={item.catalogKey} className="shrink-0" role="button" tabIndex={0}
          aria-label={'Open '+item.title} onKeyDown={event=>{
            if(event.key==='Enter'||event.key===' '){event.preventDefault();onSelect(item)}
          }}>
          <GameBanner game={item} templateScope="browse" onSelect={()=>onSelect(item)}/>
        </div>)}
      </div>
    </section>)}
  </div>
}
