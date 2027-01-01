import {useEffect,useRef,useState} from 'react'
import SafeImage from '../ui/SafeImage.jsx'
import {dedupePreviewsForDisplay,filterOutBanner,isVideoUrl} from './page/gameDetailUtils.js'
import {youtubeTrailerId} from './page/previewMedia.js'

const button='border border-border bg-button hover:bg-buttonHover rounded px-3 py-1.5 disabled:opacity-40'
const targetOf=game=>{
  const id=Number(game?.record_id)
  if(Number.isSafeInteger(id)&&id>0&&!game.isCatalogEntry&&!game.isMetadataOnly)return {recordId:id}
  const catalogKey=game?.catalogKey||(game?.atlas_id?'atlas:'+game.atlas_id:game?.steam_id?'steam:'+game.steam_id:game?.gog_id?'gog:'+game.gog_id:'')
  return {catalogKey}
}
const keyOf=game=>game.catalogKey||String(game.record_id)
// Let the browser load visible cards first. Pre-probing every banner in a
// creator's library would defeat lazy loading even for off-screen cards.
function CreatorCard({game,onOpen,owned}){
  const candidates=(game.banner_candidates||(game.banner_url?[game.banner_url]:[])).filter(Boolean)
  const candidateKey=candidates.join('|')
  const [candidate,setCandidate]=useState(0)
  useEffect(()=>setCandidate(0),[candidateKey])
  return <button className="rounded border border-border hover:border-accent bg-secondary text-left overflow-hidden min-w-0 w-full max-w-[480px]" onClick={()=>onOpen(game)} aria-label={'Open '+game.title}>
    <SafeImage src={candidates[candidate]} alt="" loading="lazy" decoding="async" className="w-full aspect-video object-cover" fallbackLabel="No artwork" onError={()=>setCandidate(index=>index+1)}/>
    <span className="block px-2 py-1 truncate font-medium" title={game.title}>{game.title}</span>
    {owned&&<span className="block px-2 pb-1 text-xs text-muted">In library · not installed</span>}
  </button>
}
// Keep the same card width across installed and uninstalled groups, including
// a sparse final row; shrink safely when the window is narrower than 300px.
const group=children=><div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))]">{children}</div>
const highlightTitleLimit=6,highlightImageLimit=12

// Use existing cached media reads, never provider metadata refreshes. Sample
// across acquisition groups instead of letting one large group dominate.
async function creatorHighlights(page){
  const groups=[page.installed,page.owned,page.catalog],games=[],seen=new Set()
  for(let index=0;index<highlightTitleLimit;index++){
    for(const rows of groups){
      const game=rows[index]
      if(!game||seen.has(keyOf(game))||games.length===highlightTitleLimit)continue
      seen.add(keyOf(game));games.push(game)
    }
  }
  if(!games.length)return []
  const perTitle=Math.min(4,Math.ceil(highlightImageLimit/games.length))
  const results=await Promise.all(games.map(async game=>{
    try{
      const target=targetOf(game)
      let urls
      if(target.recordId){
        const media=await window.electronAPI.getPreviewsMeta?.(target.recordId)
        urls=(media||[]).filter(row=>row.type==='image'&&row.source!=='custom'&&row.location!=='custom').map(row=>row.url)
      }else{
        urls=await window.electronAPI.getBrowsePreviewUrls?.({atlas_id:game.atlas_id,f95_id:game.f95_id,lc_id:game.lc_id||game.lcId,
          steam_id:game.steam_id||game.steam_appid,gog_id:game.gog_id||game.gog_appid})
      }
      const images=filterOutBanner(Array.isArray(urls)?urls:[],game.banner_url).filter(url=>typeof url==='string'&&url.trim()&&!isVideoUrl(url)&&!youtubeTrailerId(url))
      return dedupePreviewsForDisplay(images).slice(0,perTitle).map(({url})=>({game,url}))
    }catch{return []}
  }))
  const ordered=[]
  for(let index=0;index<perTitle;index++)for(const rows of results)if(rows[index])ordered.push(rows[index])
  return dedupePreviewsForDisplay(ordered.map(row=>row.url)).slice(0,highlightImageLimit).map(({index})=>ordered[index])
}

export default function CreatorPage({game,browseAvailable,onBack,onOpenGame}){
  const [page,setPage]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const [highlights,setHighlights]=useState([]),[highlightsLoading,setHighlightsLoading]=useState(false)
  const target=targetOf(game),identity=JSON.stringify(target)
  const epoch=useRef(0)
  const load=async(offset=0)=>{
    const request=++epoch.current
    setBusy(true);setError('')
    if(offset===0){setPage(null);setHighlights([]);setHighlightsLoading(false)}
    try{
      const next=await window.electronAPI.getCreatorPage({...target,offset})
      if(epoch.current!==request)return
      setPage(previous=>offset&&previous&&previous.identity===next.identity?{...next,
        installed:[...previous.installed,...next.installed],owned:[...previous.owned,...next.owned],catalog:[...previous.catalog,...next.catalog]
      }:next)
    }catch(err){if(epoch.current===request)setError(err.message||'Could not load creator')}
    finally{if(epoch.current===request)setBusy(false)}
  }
  useEffect(()=>{
    load()
    const unsubscribe=window.electronAPI.onCreatorIdentitiesChanged?.(()=>load())
    const offMetadata=window.electronAPI.onMetadataChanged?.(()=>load())
    const offNsfw=window.electronAPI.onNsfwChanged?.(()=>load())
    return()=>{epoch.current++;unsubscribe?.();offMetadata?.();offNsfw?.()}
  },[identity,browseAvailable])
  // Titles render first: highlights are optional and must never hold up the
  // page. The same epoch also rejects old media after access/identity refreshes.
  useEffect(()=>{
    if(!page)return undefined
    const request=epoch.current
    let cancelled=false
    setHighlightsLoading(true)
    creatorHighlights(page).then(rows=>{
      if(cancelled||epoch.current!==request)return
      setHighlights(rows);setHighlightsLoading(false)
    })
    return()=>{cancelled=true}
  },[page])
  const reviewLink=async(action,row)=>{
    setBusy(true);setError('')
    try{const result=await window.electronAPI.changeCreatorLink({action,creatorId:page.creatorId,revision:page.revision,observationId:row.observation_id,linkId:row.link_id});if(!result.success)throw Error(result.error);await load()}
    catch(err){setError(err.message);setBusy(false)}
  }
  const more=page&&['installed','owned','catalog'].some(key=>page[key].length<page.totals[key])
  return <section className="p-4 text-text space-y-4" aria-label="Creator page">
    <button className={button} onClick={onBack}>← Back to title</button>
    {error&&<p role="alert" className="text-danger">{error} <button className={button} onClick={()=>load()}>Retry</button></p>}
    {busy&&!page&&<p role="status">Loading creator…</p>}
    {page&&<>
      <header className="flex flex-wrap items-center gap-3 border-b border-border pb-3"><div className="rounded bg-secondary border border-border w-14 h-14 flex items-center justify-center text-2xl" aria-hidden="true"><i className="fas fa-user"/></div>
        <div className="flex-1"><h1 className="text-2xl font-bold">{page.name}</h1><p className="text-xs text-muted">{page.creatorId?'Confirmed creator identity':'Exact source credit · not manually merged'}</p></div>
        <button className={button} onClick={()=>window.electronAPI.openSettings?.({tab:'Creators'})}>Manage creator identities</button>
      </header>
      <section aria-label="Creator links" className="border border-border rounded p-3 space-y-2">
        <h2 className="text-lg font-semibold">Creator links</h2>
        <p className="text-xs text-muted">Account links are collected only from labeled developer fields in existing authenticated thread refreshes. Verify candidate ownership before adding it to the creator. No extra provider requests are made.</p>
        {!page.links?.approved?.length&&<p className="text-sm text-muted">No user-confirmed creator account links.</p>}
        {page.links?.approved?.map(row=><div key={row.link_id} className="flex items-center gap-2 flex-wrap text-sm">
          <button className={button} onClick={()=>window.electronAPI.openExternalUrl(row.url)} title={row.url}>{row.service}</button>
          <span className="text-xs text-muted break-all">{row.url} · {row.site} thread #{row.thread_id} · observed {new Date(row.observed_at).toLocaleDateString()}</span>
          <button className={button} disabled={busy} onClick={()=>reviewLink('remove',row)}>Remove</button></div>)}
        {page.links?.candidates?.length>0&&<details><summary className="cursor-pointer font-semibold text-sm">Review source candidates ({page.links.candidates.length})</summary>
          {!page.creatorId&&<p className="text-xs text-muted">Confirm a creator identity in Settings before approving links.</p>}
          {page.links.candidates.map(row=><div key={row.observation_id} className="flex items-center gap-2 border-t border-border py-2 text-sm">
            <span className="flex-1 break-all"><b>{row.service}</b> · {row.url}<br/><span className="text-xs text-muted">{row.site} thread #{row.thread_id} · observed {new Date(row.observed_at).toLocaleDateString()}</span></span>
            <button className={button} disabled={busy||!page.creatorId} onClick={()=>reviewLink('approve',row)}>Confirm account link</button>
          </div>)}
        </details>}
      </section>
      <div className={highlights.length||highlightsLoading?'grid gap-4 items-start xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]':'grid gap-4'}>
      <div className="min-w-0 space-y-4">
      <section aria-label="Installed titles"><h2 className="text-lg font-semibold mb-2">Installed titles ({page.totals.installed})</h2>
        {page.installed.length?group(page.installed.map(row=><CreatorCard key={keyOf(row)} game={row} onOpen={onOpenGame}/>)):<p className="text-sm text-muted">No installed titles.</p>}
      </section>
      <section aria-label="Not installed titles" className="border-t border-border pt-3"><h2 className="text-lg font-semibold mb-2">Not installed ({page.totals.owned+page.totals.catalog})</h2>
        {page.owned.length||page.catalog.length?group([...page.owned.map(row=><CreatorCard key={keyOf(row)} game={row} onOpen={onOpenGame} owned/>),...page.catalog.map(row=><CreatorCard key={keyOf(row)} game={row} onOpen={onOpenGame}/>)]) : <p className="text-sm text-muted">No matching uninstalled titles.</p>}
        {!page.browseAvailable&&<p className="text-xs text-muted mt-2">Browse is unavailable. Only your local library is shown.</p>}
      </section>
      {more&&<button className={button} disabled={busy} onClick={()=>load(page.offset+page.limit)}>{busy?'Loading…':'Load more'}</button>}
      </div>
      {(highlightsLoading||highlights.length>0)&&<section aria-label="Creator highlights" className="min-w-0 border border-border rounded p-3">
        <h2 className="text-lg font-semibold">Creator highlights</h2>
        <p className="text-xs text-muted mb-3">Previews from across this creator’s titles.</p>
        {highlightsLoading&&!highlights.length&&<p className="text-sm text-muted">Loading previews…</p>}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,160px),1fr))] xl:grid-cols-2 2xl:grid-cols-3 gap-2">
          {highlights.map(({game,url})=><button key={url} className="rounded border border-border bg-secondary hover:border-accent text-left overflow-hidden min-w-0" onClick={()=>onOpenGame(game)} aria-label={'Open preview from '+game.title}>
            <SafeImage src={url} alt="" loading="lazy" decoding="async" className="w-full aspect-video object-cover" fallbackLabel="Preview unavailable"/>
            <span className="block px-2 py-1 text-xs truncate" title={game.title}>{game.title}</span>
          </button>)}
        </div>
      </section>}
      </div>
    </>}
  </section>
}
