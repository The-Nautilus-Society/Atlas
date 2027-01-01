import {useEffect,useState} from 'react'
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
const queueColumns=[['view','Shown'],['skip','Skipped'],['keep','Kept / next'],['wishlist','Wishlisted'],['favorite','Favorited'],['favorite_after_install','Favorited after install'],['download_requested','Requested'],['download_completed','Transferred'],['installed','Installed'],['blacklist','Blacklisted'],['play','Launched'],['deleted','Deleted']]

function Metric({label,value,detail}) {
  return <div className="min-w-0"><p className="text-xs text-muted">{label}</p><p className="text-xl font-semibold tabular-nums text-text truncate" title={String(value)}>{value}</p>{detail&&<p className="text-xs text-muted">{detail}</p>}</div>
}
function Metrics({children}) {
  return <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-2">{children}</div>
}
function IncomingCard({game,arrived,onOpen}) {
  // Reuse the normal catalog media fallback rather than fetching provider sites.
  const {src}=useImageFallback(game.banner_candidates||(game.banner_url?[game.banner_url]:[]))
  return <button type="button" aria-label={'Open '+game.title} onClick={()=>onOpen(game)} className="border border-border bg-secondary hover:bg-tertiary hover:border-accent rounded text-left overflow-hidden flex flex-col">
    <SafeImage src={src} alt="" className="w-full aspect-video object-cover" fallbackLabel="No artwork" />
    <span className="p-2 w-full min-w-0">
      <span className="block font-medium text-sm truncate" title={game.title}>{game.title}</span>
      <span className="block truncate text-xs text-muted">{game.creator}</span>
      {arrived&&<span className="block text-xs text-muted">Arrived {new Date(arrived*1000).toLocaleDateString()}</span>}
    </span>
  </button>
}

// Overview, period history and recommendations load independently. Changing
// the period never rescans game paths or hydrates the catalog again.
export default function HomePage({browseAvailable,presets,onOpenGame,onLibrary,onBrowse,onWishlist,onDownloads,onStartQueue}) {
  const [period,setPeriod]=useState('session')
  const [preset,setPreset]=useState('favorites-first')
  const [revision,setRevision]=useState(0)
  const [overview,setOverview]=useState(null)
  const [activity,setActivity]=useState(null)
  const [incoming,setIncoming]=useState(null)
  const [errors,setErrors]=useState({})
  const selectedPreset=availableRecommendationPreset(presets,preset)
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
    if(browseAvailable)window.electronAPI.getHomeIncoming(selectedPreset).then(value=>{if(active)setIncoming(value)}).catch(error=>{if(active)setErrors(previous=>({...previous,incoming:error.message}))})
    return()=>{active=false}
  },[browseAvailable,selectedPreset,revision,presets])
  const library=overview?.library
  const catalog=overview?.catalog
  const storage=overview?.storage
  const counter=action=>activity?.activity?.[action]?.count||0
  const timeline=activity?.timeline||[]
  const timelineMax=Math.max(1,...timeline.map(row=>Math.max(row.activity,row.reviewed)))
  return <main className="h-full overflow-y-auto library-scroll-pane p-3 space-y-3 text-text" aria-label="Home dashboard">
    <header className="flex flex-wrap justify-between items-center gap-2">
      <h1 className="text-xl font-semibold">Home</h1>
      <button className={button} onClick={()=>setRevision(value=>value+1)}><i className="fas fa-sync-alt mr-1" aria-hidden="true"/> Refresh overview</button>
    </header>
    {errors.overview&&<p role="alert" className="text-danger text-sm">Overview unavailable: {errors.overview}</p>}
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
      <section className={shell} aria-label="Library overview">
        <div className="flex items-center justify-between mb-2"><h2 className="font-semibold">Your library</h2><button className={button} onClick={onLibrary}>Library</button></div>
        {library?<><Metrics>
          <Metric label="Installed titles" value={num(library.installed)} detail={num(library.owned)+' tracked titles'}/>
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
    </div>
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
    <section className={shell} aria-label="Recorded activity">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h2 className="font-semibold">Recorded activity</h2>
        <label className="text-xs flex items-center gap-2">Period <select aria-label="Activity period" value={period} onChange={event=>setPeriod(event.target.value)} className="text-sm bg-secondary border border-border rounded px-2 py-1 text-text">{periods.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      </div>
      {errors.activity?<p role="alert" className="text-danger">Activity unavailable: {errors.activity}</p>:activity?<><Metrics>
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
    <section className={shell} aria-label="Queue outcomes">
      <div className="flex flex-wrap gap-2 items-center justify-between mb-2"><h2 className="font-semibold">Queue outcomes</h2><div className="flex flex-wrap gap-2">{browseAvailable&&<button className={button} onClick={()=>onStartQueue('discovery',selectedPreset)}>Discovery</button>}<button className={button} onClick={()=>onStartQueue('play','play-backlog')}>Play Queue</button><button className={button} onClick={()=>onStartQueue('cleanup','cleanup-balanced')}>Cleanup Review</button></div></div>
      {activity?<><div className="overflow-x-auto"><table className="w-full text-xs text-left tabular-nums"><thead className="text-muted"><tr><th scope="col">Queue</th>{queueColumns.map(([key,label])=><th scope="col" className="px-1 py-1.5" key={key}>{label}</th>)}</tr></thead><tbody>{[['discovery','Discovery'],['play','Play'],['cleanup','Cleanup']].map(([mode,label])=><tr key={mode} className="border-t border-border/50"><th scope="row" className="font-normal py-1.5">{label}</th>{queueColumns.map(([key])=><td key={key} className="px-1">{num(activity.queues[mode]?.[key]||0)}</td>)}</tr>)}</tbody></table></div>
        <p className="text-xs text-muted mt-2">Queue history {activity.queueFirstEvent?'first recorded '+instant(activity.queueFirstEvent):'starts with the first recorded action'}. Each action is counted once per title per queue session. Later confirmed transfers or installs may occur in a different period. Global activity above includes queue actions; do not add the two totals.</p>
      </>:<p className="text-sm text-muted">Loading queue history…</p>}
      <button className={button+' mt-2'} onClick={onDownloads}>Downloads</button>
    </section>
    {browseAvailable&&<section className={shell} aria-label="Incoming titles">
      <div className="flex flex-wrap justify-between items-center gap-2 mb-2"><h2 className="font-semibold">Incoming titles</h2>
        <label className="flex items-center text-xs gap-2">Recommendation preset <select aria-label="Incoming recommendation preset" className="bg-secondary border border-border rounded px-2 py-1 text-text text-sm" value={selectedPreset} onChange={event=>setPreset(event.target.value)}>{presetsForMode(presets).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      </div>
      {errors.incoming?<p role="alert" className="text-danger">Incoming titles unavailable: {errors.incoming}</p>:!incoming?<p className="text-muted text-sm">Preparing recent recommendations…</p>:incoming.reason==='index-not-ready'?<p className="text-muted text-sm">The catalog index is not ready. Refresh after sync finishes.</p>:<>
        <p className="text-xs text-muted mb-2">{incoming.reason==='recorded-arrivals'?'Newly synced AtlasDB entries in the last 30 days.':'Newest indexed AtlasDB IDs; no recorded recent arrival dates available.'} Ranked within {num(incoming.poolSize)} entries, excluding acquired, wishlisted and hidden titles.</p>
        {incoming.games.length?<div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(180px,1fr))]">{incoming.games.map(raw=>{
          const game={...normalizeGameForRenderer(raw),isCatalogEntry:true,isMetadataOnly:true}
          return <IncomingCard key={game.catalogKey} game={game} arrived={incoming.arrivals?.[game.catalogKey]} onOpen={onOpenGame}/>
        })}</div>:<p className="text-muted text-sm">No unseen eligible titles in this recent pool.</p>}
      </>}
    </section>}
  </main>
}
