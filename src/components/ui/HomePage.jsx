import {useEffect,useRef,useState} from 'react'
import HomeDownloads from './HomeDownloads.jsx'
import SafeImage from './SafeImage.jsx'
import useImageFallback from '../../hooks/useImageFallback.js'
import {normalizeGameForRenderer} from '../../utils/gameDisplay.js'
import {presetsForMode,availableRecommendationPreset} from '../../utils/recommendationPresets.js'

const periods=[['session','Session'],['day','Today'],['week','This week'],['month','This month'],['year','This year']]
const button='border border-border rounded px-2.5 py-1 bg-button hover:bg-buttonHover text-text text-xs'
const num=value=>value==null?'—':Number(value).toLocaleString()
const instant=(value,milliseconds=false)=>value?new Date(Number(value)*(milliseconds?1:1000)).toLocaleString():'Not recorded'
const duration=minutes=>minutes==null?'—':Math.floor(minutes/60)+'h '+Math.round(minutes%60)+'m'
const bytes=value=>{
  if(value==null)return 'Unknown'
  const units=['B','KiB','MiB','GiB','TiB','PiB']
  const n=Number(value)
  const i=n>0?Math.min(units.length-1,Math.floor(Math.log(n)/Math.log(1024))):0
  return (n/1024**i).toLocaleString(undefined,{maximumFractionDigits:i?1:0})+' '+units[i]
}
const shell='border border-border rounded bg-primary p-3 min-w-0'
const INCOMING_BASE = 12
const INCOMING_CAP = 24
const INCOMING_MIN_WIDTH = 200
const INCOMING_GAP = 8

// Use the actual available track width rather than the window width: the
// sidebar, zoom and scrollbar all change the usable dashboard space.
export function incomingColumns(width) {
  return Math.max(1, Math.min(INCOMING_CAP,Math.floor((width+INCOMING_GAP)/(INCOMING_MIN_WIDTH+INCOMING_GAP))))
}
export function incomingVisibleCount(columns) {
  return Math.min(INCOMING_CAP,Math.ceil(INCOMING_BASE/columns)*columns)
}
const queueColumns=[['view','Shown'],['skip','Skipped'],['keep','Kept / next'],['wishlist','Wishlisted'],['favorite','Favorited'],['favorite_after_install','Favorited after install'],['download_requested','Requested'],['download_completed','Transferred'],['installed','Installed'],['blacklist','Blacklisted'],['play','Launched'],['deleted','Deleted']]

function Metric({label,value,detail}) {
  return <div className="min-w-0"><p className="text-xs text-muted">{label}</p><p className="text-lg font-semibold tabular-nums text-text truncate" title={String(value)}>{value}</p>{detail&&<p className="text-xs text-muted">{detail}</p>}</div>
}
function Metrics({children,wide=false,dense=false}) {
  return <div className={'grid grid-cols-2 gap-x-3 gap-y-2'+(wide?' sm:grid-cols-3 lg:grid-cols-4':dense?' lg:grid-cols-3':'')}>{children}</div>
}
function IncomingCard({game,arrived,onOpen}) {
  // Reuse the normal catalog media fallback rather than fetching provider sites.
  const {src}=useImageFallback(game.banner_candidates||(game.banner_url?[game.banner_url]:[]))
  return <button type="button" aria-label={'Open '+game.title} onClick={()=>onOpen(game)} className="border border-border bg-secondary hover:bg-tertiary hover:border-accent rounded text-left overflow-hidden relative min-w-0">
    <SafeImage src={src} alt="" className="w-full aspect-video object-cover" fallbackLabel="No artwork" />
    <span className="absolute bottom-0 inset-x-0 p-2 min-w-0 bg-black/80 text-white">
      <span className="block font-medium text-sm truncate" title={game.title}>{game.title}</span>
      <span className="block truncate text-xs text-white/80">{game.creatorDisplay || game.creator}</span>
      {arrived&&<span className="block text-xs text-white/80">Arrived {new Date(arrived*1000).toLocaleDateString()}</span>}
    </span>
  </button>
}

// Overview, period history and recommendations load independently. Changing
// the period never rescans game paths or hydrates the catalog again.
export default function HomePage({browseAvailable,presets,onOpenGame,onLibrary,onBrowse,onWishlist,onDownloads,onStartQueue}) {
  const [period,setPeriod]=useState('session')
  const [preset,setPreset]=useState(null)
  const [columns,setColumns]=useState(4)
  const incomingGridRef=useRef(null)
  const [revision,setRevision]=useState(0)
  const [overview,setOverview]=useState(null)
  const [activity,setActivity]=useState(null)
  const [incoming,setIncoming]=useState(null)
  const [errors,setErrors]=useState({})
  const selectedPreset=availableRecommendationPreset(presets,preset || 'favorites-first')
  useEffect(()=>{
    let active=true
    // Restore the independent Home preference before ranking the first batch.
    Promise.resolve(window.electronAPI.getConfig?.()).then(config=>{
      if(active)setPreset(config?.Recommendations?.homeIncomingPreset || 'favorites-first')
    }).catch(()=>{if(active)setPreset('favorites-first')})
    return()=>{active=false}
  },[])
  const choosePreset=value=>{
    setPreset(value)
    window.electronAPI.saveHomeIncomingPreset?.(value).then(result=>{
      if(!result?.success)setErrors(previous=>({...previous,preset:result?.error || 'Could not save recommendation preset'}))
      else setErrors(previous=>({...previous,preset:null}))
    }).catch(error=>setErrors(previous=>({...previous,preset:error.message})))
  }
  useEffect(()=>{
    const node=incomingGridRef.current
    if(!node)return
    const measure=()=>{if(node.clientWidth>0)setColumns(incomingColumns(node.clientWidth))}
    measure()
    if(typeof ResizeObserver==='undefined')return
    const observer=new ResizeObserver(measure)
    observer.observe(node)
    return()=>observer.disconnect()
  },[browseAvailable])

  useEffect(()=>{
    let active=true
    setErrors(previous=>({...previous,overview:null}))
    window.electronAPI.getHomeOverview().then(value=>{if(active)setOverview(value)}).catch(error=>{if(active)setErrors(previous=>({...previous,overview:error.message}))})
    return()=>{active=false}
  },[revision,browseAvailable])
  useEffect(()=>{
    let active=true
    const fetch=()=>window.electronAPI.getHomeActivity(period).then(value=>{if(active){setActivity(value);setErrors(previous=>({...previous,activity:null}))}})
      .catch(error=>{if(active)setErrors(previous=>({...previous,activity:error.message}))})
    setActivity(null)
    fetch()
    // Only grouped local ledger history is refreshed while Home is visible.
    const timer=setInterval(fetch,15000)
    return()=>{active=false;clearInterval(timer)}
  },[period,revision])
  useEffect(()=>{
    let active=true
    setIncoming(null)
    setErrors(previous=>({...previous,incoming:null}))
    if(browseAvailable && preset!==null)window.electronAPI.getHomeIncoming(selectedPreset,INCOMING_CAP).then(value=>{if(active)setIncoming(value)}).catch(error=>{if(active)setErrors(previous=>({...previous,incoming:error.message}))})
    return()=>{active=false}
  },[browseAvailable,selectedPreset,revision,presets,preset])
  const library=overview?.library
  const catalog=overview?.catalog
  const storage=overview?.storage
  const counter=action=>activity?.activity?.[action]?.count||0
  const timeline=activity?.timeline||[]
  const timelineMax=Math.max(1,...timeline.map(row=>Math.max(row.activity,row.reviewed)))
  return <main className="h-full overflow-y-auto library-scroll-pane p-3 text-text" aria-label="Home dashboard">
    <div className="mx-auto max-w-[1800px] space-y-3">
    <header className="flex flex-wrap justify-between items-center gap-2">
      <h1 className="text-xl font-semibold">Home</h1>
      <button className={button} onClick={()=>setRevision(value=>value+1)}><i className="fas fa-sync-alt mr-1" aria-hidden="true"/> Refresh overview</button>
    </header>
    {errors.overview&&<p role="alert" className="text-danger text-sm">Overview unavailable: {errors.overview}</p>}
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 items-start">
      <HomeDownloads onDownloads={onDownloads}/>
      <section className={shell} aria-label="Library overview">
        <div className="flex items-center justify-between mb-2"><h2 className="font-semibold">Your library</h2><button className={button} onClick={onLibrary}>Library</button></div>
        {library?<><Metrics dense>
          <Metric label="Installed titles" value={num(library.installed)} detail="Available install paths"/>
          <Metric label="Tracked titles" value={num(library.owned)}/>
          <Metric label="Unplayed installed" value={num(library.unplayed)}/>
          <Metric label="Unfinished installed" value={num(library.unfinished)}/>
          <Metric label="Finished titles" value={num(library.finished)}/>
          <Metric label="Favorites" value={num(library.favorites)}/>
          <Metric label="Wishlist entries" value={num(library.wishlist)}/>
          <Metric label="Blacklisted titles" value={num(library.blacklisted)} detail={num(library.hiddenCreators)+' hidden creators'}/>
          <Metric label="Lifetime playtime" value={duration(library.playtime)}/>
        </Metrics><div className="mt-2 flex gap-2"><button className={button} onClick={onWishlist}>Wishlist</button><span className="text-muted text-xs self-center">{num(library.versions)} tracked versions</span></div></>:<p className="text-sm text-muted">Loading library…</p>}
      </section>
      <section className={shell} aria-label="Catalog overview">
        <div className="flex items-center justify-between mb-2"><h2 className="font-semibold">Catalog overview</h2>{browseAvailable&&<button className={button} onClick={onBrowse}>Browse</button>}</div>
        {!browseAvailable?<p className="text-muted text-sm">Enable Browse to see your locally synced catalog and discover new titles.</p>:catalog?.error?<p className="text-muted" role="alert">Catalog statistics unavailable.</p>:catalog?<><Metrics>
          <Metric label="Indexed catalog titles" value={num(catalog.canonical)} detail={catalog.indexReady?'Locally synced index':'Index not ready'}/>
          <Metric label="AtlasDB titles in your library" value={num(catalog.mappedAtlasTitles)}/>
        </Metrics><p className="text-xs text-muted mt-2">Last package processed: {instant(catalog.lastSync)}. These are local cache counts, not live website totals.</p>
        <details className="mt-2 border-t border-border pt-2">
          <summary className="cursor-pointer text-sm font-medium">Catalog Statistics</summary>
          <div className="overflow-x-auto"><table className="w-full text-xs mt-2 text-left"><thead className="text-muted"><tr><th>Source</th><th>Cached rows</th><th>Mapped rows</th><th>Linked Atlas titles</th></tr></thead><tbody>{catalog.sources.map(source=><tr key={source.label} className="border-t border-border/50">
            <th scope="row" className="py-1.5 font-normal">{source.label}</th><td>{num(source.entries)}</td><td>{num(source.mappings)}</td><td>{num(source.linkedTitles)}</td>
          </tr>)}</tbody></table></div>
          {catalog.sources[0]?.retainedRemoved>0&&<p className="text-xs text-muted mt-1">{num(catalog.sources[0].retainedRemoved)} AtlasDB rows retained locally after removal from server.</p>}
          <p className="text-xs text-muted mt-1">Sources overlap; multiple links can describe the same title. Catalog index is the canonical comparison, not their sum.</p>
          <p className="text-xs text-muted">Index built: {instant(catalog.indexBuiltAt,true)}.</p>
        </details></>:<p className="text-muted text-sm">Loading catalog…</p>}
      </section>
    <section className={shell} aria-label="Storage overview">
      <h2 className="font-semibold mb-2">Installed storage</h2>
      {storage?<><Metrics>
        <Metric label="Known installed size" value={bytes(storage.knownBytes)} detail="Cached folder sizes · deduplicated paths"/>
        <Metric label="Folders with unknown size" value={num(storage.unknownPaths)}/>
        <Metric label="Missing / unavailable paths" value={num(storage.missingPaths)}/>
        <Metric label="Volumes" value={num(storage.drives.length)}/>
      </Metrics>
      {storage.drives.length>0&&<details className="mt-2 border-t border-border pt-2"><summary className="cursor-pointer text-sm font-medium">Storage by volume</summary>
        <div className="overflow-x-auto"><table className="text-xs text-left w-full mt-2"><thead className="text-muted"><tr><th>Volume</th><th>Known size</th><th>Free / total capacity</th><th>Unknown / missing paths</th></tr></thead>
          <tbody>{storage.drives.map(drive=><tr className="border-t border-border/50" key={drive.root}><th scope="row" className="py-1.5 font-normal">{drive.root}</th><td>{bytes(drive.knownBytes)}</td><td>{bytes(drive.freeBytes)} / {bytes(drive.totalBytes)}</td><td>{num(drive.unknownPaths)} / {num(drive.missingPaths)}</td></tr>)}</tbody></table></div>
      </details>}</>:<p className="text-sm text-muted">Checking saved install locations…</p>}
    </section>
    <section className={shell+' md:col-span-2'} aria-label="Recorded activity">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h2 className="font-semibold">Recorded activity</h2>
        <label className="text-xs flex items-center gap-2">Period <select aria-label="Activity period" value={period} onChange={event=>setPeriod(event.target.value)} className="text-sm bg-secondary border border-border rounded px-2 py-1 text-text">{periods.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      </div>
      {errors.activity?<p role="alert" className="text-danger">Activity unavailable: {errors.activity}</p>:activity?<><Metrics wide>
        <Metric label="Library titles added / removed" value={num(counter('library_added'))+' / '+num(counter('library_removed'))}/>
        <Metric label="Favorites added / removed" value={num(counter('favorite_added'))+' / '+num(counter('favorite_removed'))}/>
        <Metric label="Launches" value={num(counter('launch'))}/>
        <Metric label="Playtime recorded" value={duration(activity.activity?.playtime?.value||0)}/>
        <Metric label="Download requests" value={num(counter('download_requested'))}/>
        <Metric label="Verified transfers" value={num(counter('download_completed'))} detail={bytes(activity.activity?.download_completed?.value||0)}/>
        <Metric label="Confirmed installations" value={num(counter('installed'))}/>
      </Metrics><p className="text-xs text-muted mt-2">Activity recording began {instant(activity.activityStarted)}. Periods before recording started are incomplete. Playtime is recorded when tracked sessions close.</p>
      {timeline.length>0&&<details className="mt-2 border-t border-border pt-2"><summary className="cursor-pointer text-sm font-medium">Activity over time</summary>
        <div className="text-xs text-muted mt-1">Recorded actions / queue titles shown in the latest 12 active intervals</div>
        {timeline.slice(-12).map(row=><div key={row.bucket} className="grid grid-cols-[minmax(6rem,9rem)_1fr_auto] items-center gap-2 mt-1 text-xs">
          <span>{row.bucket}</span><span className="flex flex-col gap-0.5"><span className="bg-accent h-1.5" style={{width:row.activity/timelineMax*100+'%'}}/><span className="bg-textMuted h-1.5" style={{width:row.reviewed/timelineMax*100+'%'}}/></span><span>{num(row.activity)} / {num(row.reviewed)}</span>
        </div>)}</details>}</>:<p className="text-muted text-sm">Loading recorded activity…</p>}
    </section>
    </div>
    <section className={shell} aria-label="Queue outcomes">
      <div className="flex flex-wrap gap-2 items-center justify-between mb-2"><h2 className="font-semibold">Queue outcomes <span className="text-xs font-normal text-muted">· {periods.find(([value])=>value===period)?.[1]}</span></h2><div className="flex flex-wrap gap-2">{browseAvailable&&<button className={button} onClick={()=>onStartQueue('discovery',selectedPreset)}>Discovery</button>}<button className={button} onClick={()=>onStartQueue('play','play-backlog')}>Play Queue</button><button className={button} onClick={()=>onStartQueue('cleanup','cleanup-balanced')}>Cleanup Review</button></div></div>
      {activity?<><div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {[['discovery','Discovery'],['play','Play'],['cleanup','Cleanup']].map(([mode,label])=><div key={mode} className="border border-border/50 bg-secondary rounded p-2">
          <h3 className="font-medium mb-1 text-accent">{label}</h3>
          <dl className="grid grid-cols-1 lg:grid-cols-2 gap-x-3 gap-y-0.5 text-xs tabular-nums">
            {queueColumns.filter(([key])=>key!=='deleted'||mode==='cleanup').map(([key,name])=><div key={key} className="flex items-center justify-between gap-2"><dt className="text-muted">{name}</dt><dd>{num(activity.queues[mode]?.[key]||0)}</dd></div>)}
          </dl>
        </div>)}
      </div>
        <p className="text-xs text-muted mt-2">Queue history {activity.queueFirstEvent?'first recorded '+instant(activity.queueFirstEvent):'starts with the first recorded action'}. Each action is counted once per title per queue session. Later confirmed transfers or installs may occur in a different period. Global activity above includes queue actions; do not add the two totals.</p>
      </>:<p className="text-sm text-muted">Loading queue history…</p>}
    </section>
    {browseAvailable&&<section className={shell} aria-label="Incoming titles">
      <div className="flex flex-wrap justify-between items-center gap-2 mb-2"><h2 className="font-semibold">Incoming titles</h2>
        <label className="flex items-center text-xs gap-2">Recommendation preset <select aria-label="Incoming recommendation preset" className="bg-secondary border border-border rounded px-2 py-1 text-text text-sm" value={selectedPreset} disabled={preset===null} onChange={event=>choosePreset(event.target.value)}>{presetsForMode(presets).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      </div>
      {errors.preset&&<p role="alert" className="text-danger text-xs">{errors.preset}</p>}
      <div ref={incomingGridRef} className="min-w-0">
      {errors.incoming?<p role="alert" className="text-danger">Incoming titles unavailable: {errors.incoming}</p>:!incoming?<p className="text-muted text-sm">Preparing recent recommendations…</p>:incoming.reason==='index-not-ready'?<p className="text-muted text-sm">The catalog index is not ready. Refresh after sync finishes.</p>:<>
        <p className="text-xs text-muted mb-2">{incoming.reason==='recorded-arrivals'?'Newly synced AtlasDB entries in the last 30 days.':'Newest indexed AtlasDB IDs; no recorded recent arrival dates available.'} Ranked within {num(incoming.poolSize)} entries, excluding acquired, wishlisted and hidden titles.</p>
        {incoming.games.length?<div data-testid="home-incoming-grid" className="grid gap-2" style={{gridTemplateColumns:`repeat(${columns}, minmax(0,1fr))`}}>{incoming.games.slice(0,incomingVisibleCount(columns)).map(raw=>{
          const game={...normalizeGameForRenderer(raw),isCatalogEntry:true,isMetadataOnly:true}
          return <IncomingCard key={game.catalogKey} game={game} arrived={incoming.arrivals?.[game.catalogKey]} onOpen={onOpenGame}/>
        })}</div>:<p className="text-muted text-sm">No unseen eligible titles in this recent pool.</p>}
      </>}
      </div>
    </section>}
    </div>
  </main>
}
