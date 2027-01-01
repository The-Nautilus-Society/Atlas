import {useEffect,useMemo,useRef,useState} from 'react'

const button='px-3 py-1.5 rounded border border-border bg-button hover:bg-buttonHover disabled:opacity-40'
const field='block w-full border border-border rounded bg-primary text-text px-2 py-1'
const blank={revision:0,identities:[],aliases:[],canUndo:false}
const creditKey=row=>row.source+':'+row.role+':'+row.subjectKey
const identityName=(people,id)=>people.find(row=>row.id===id)?.display_name||'#'+id
// Reuse collators rather than constructing locale options for each comparison.
const baseCompare=new Intl.Collator(undefined,{sensitivity:'base'}).compare
const exactCompare=new Intl.Collator().compare

// Keep only the visible fixed-height rows mounted; the complete compact
// label index lives in this window, so filtering and sorting need no IPC.
function CreatorOverview({role,revision,people,onReview}){
  const [rows,setRows]=useState([]),[source,setSource]=useState('all'),[filter,setFilter]=useState(''),[sort,setSort]=useState('name')
  const [pending,setPending]=useState(true),[error,setError]=useState(''),[top,setTop]=useState(0)
  const viewport=useRef(null)
  useEffect(()=>{
    let cancelled=false
    setRows([]);setPending(true);setError('')
    window.electronAPI.searchCreatorCredits({mode:'overview',source:'all',role}).then(next=>{
      if(!cancelled)setRows(next)
    }).catch(err=>{if(!cancelled)setError(err.message)}).finally(()=>{if(!cancelled)setPending(false)})
    return()=>{cancelled=true}
  },[role,revision])
  const leaders=useMemo(()=>new Map(people.map(person=>[person.id,person.display_name])),[people])
  const all=useMemo(()=>rows.filter(row=>source==='all'||row.source===source),[rows,source])
  // Sorting a full catalog is independent of a text filter; keep its order
  // while the user types and only scan names on each keystroke.
  const sorted=useMemo(()=>[...all].sort((a,b)=>
    (sort==='count'?b.count-a.count:sort==='source'?exactCompare(a.source,b.source):0)||baseCompare(a.rawName,b.rawName)||exactCompare(a.source,b.source)||exactCompare(a.rawName,b.rawName)),[all,sort])
  const visible=useMemo(()=>{
    const needle=filter.trim().toLowerCase()
    return needle?sorted.filter(row=>row.rawName.toLowerCase().includes(needle)||(leaders.get(row.creatorId)||'').toLowerCase().includes(needle)):sorted
  },[sorted,filter,leaders])
  useEffect(()=>{if(viewport.current)viewport.current.scrollTop=0;setTop(0)},[rows,filter,sort,source])
  const rowHeight=36,height=360,start=Math.max(0,Math.min(visible.length,Math.floor(top/rowHeight)-3)),end=Math.min(visible.length,start+Math.ceil(height/rowHeight)+8)
  const count=n=>n.toLocaleString()
  return <section className="space-y-2 border border-border p-3 rounded" aria-label="Full creator list">
    <h3 className="font-semibold">All observed creators</h3>
    <p className="text-xs text-muted">Browse exact source labels and compare spellings. Counts include only accessible titles from each source; clicking a label opens the credits for review.</p>
    <div className="flex flex-wrap gap-2">
      <label className="flex-1 text-sm">Filter creator list<input className={field} type="search" value={filter} onChange={e=>setFilter(e.target.value)}/></label>
      <label className="text-sm">Filter source<select className={field} value={source} onChange={e=>setSource(e.target.value)}><option value="all">All sources</option>{(role==='publisher'?['steam','gog']:['local','atlas','steam','gog']).map(value=><option key={value}>{value}</option>)}</select></label>
      <label className="text-sm">Sort creator list<select className={field} value={sort} onChange={e=>setSort(e.target.value)}><option value="name">Alphabetical</option><option value="count">Most titles</option><option value="source">Source</option></select></label>
    </div>
    {pending?<p className="text-xs text-muted" role="status">Loading creator list…</p>:error?<p className="text-xs text-danger" role="alert">{error}</p>:<>
      <p className="text-xs text-muted">{visible.length!==all.length?count(visible.length)+' of ':''}{count(all.length)} source labels</p>
      <div ref={viewport} className="overflow-auto border border-border rounded" style={{height}} onScroll={e=>setTop(e.currentTarget.scrollTop)} tabIndex={0} aria-label="Scrollable creator list">
        <div style={{paddingTop:start*rowHeight,paddingBottom:(visible.length-end)*rowHeight}}>
          {visible.slice(start,end).map(row=><button key={JSON.stringify([row.source,row.rawName])} type="button" aria-label={'Review '+row.rawName+' · '+row.source} onClick={()=>onReview(row)} className="flex w-full items-center gap-3 px-2 text-left text-sm border-b border-border hover:bg-buttonHover" style={{height:rowHeight}}>
            <span className="flex-1 truncate" title={row.rawName}>{row.rawName}{row.creatorId&&leaders.has(row.creatorId)?' → '+leaders.get(row.creatorId):''}</span><span className="text-xs text-muted">{row.source}</span><span className="text-xs tabular-nums">{count(row.count)}</span>
          </button>)}
        </div>
      </div>
    </>}
  </section>
}

// Suggestions use locally mapped title evidence, not spelling similarity.
// Opening this optional panel does not apply any mapping or fetch providers.
function CreatorSuggestions({revision,disabled,onReview}){
  const [requested,setRequested]=useState(false),[rows,setRows]=useState([]),[pending,setPending]=useState(false),[error,setError]=useState('')
  useEffect(()=>{
    if(!requested)return
    let cancelled=false
    setRows([]);setPending(true);setError('')
    window.electronAPI.searchCreatorCredits({mode:'suggestions'}).then(next=>{
      if(!cancelled)setRows(next)
    }).catch(err=>{if(!cancelled)setError(err.message)}).finally(()=>{if(!cancelled)setPending(false)})
    return()=>{cancelled=true}
  },[requested,revision])
  return <section className="border border-border rounded p-3 space-y-2" aria-label="Bundled creator suggestions">
    <h3 className="font-semibold">Suggested creator aliases</h3>
    <p className="text-xs text-muted">Bundled spelling suggestions are shown only when exact title mappings support them. Review the original credits to create an identity; existing assignments are never changed automatically.</p>
    {!requested?<button className={button} onClick={()=>setRequested(true)}>Load suggested aliases</button>:pending?<p className="text-xs text-muted" role="status">Checking local title mappings…</p>:error?<p className="text-xs text-danger" role="alert">{error}</p>:<>
      {!rows.length&&<p className="text-xs text-muted">No new suggestions supported by accessible local title mappings.</p>}
      {rows.map(row=><div key={JSON.stringify(row.observations.map(item=>item.subjectKey))} className="flex items-center gap-2 border border-border rounded p-2 text-sm">
        <div className="flex-1 min-w-0"><b>{row.displayName}</b><p className="text-xs text-muted">{row.observations.map(item=>item.source+': '+item.rawName+' · '+item.title).join(' / ')}</p><p className="text-xs text-muted">{row.mappingEvidence}</p></div>
        <button className={button} disabled={disabled} onClick={()=>onReview(row)}>Review pair</button>
      </div>)}
      {disabled&&rows.length>0&&<p className="text-xs text-muted">Choose a new identity and clear pending edits to review a suggested pair.</p>}
    </>}
  </section>
}

export default function CreatorsSettings(){
  const [state,setState]=useState(blank),[selected,setSelected]=useState(''),[role,setRole]=useState('developer')
  const [sources,setSources]=useState('local'),[query,setQuery]=useState(''),[results,setResults]=useState([])
  const [staged,setStaged]=useState([]),[name,setName]=useState(''),[merge,setMerge]=useState('')
  const [busy,setBusy]=useState(false),[searching,setSearching]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('')
  const searchEpoch=useRef(0),reviewPanel=useRef(null)
  const [overviewRefresh,setOverviewRefresh]=useState(0)
  const invalidateSearch=()=>{searchEpoch.current++;setSearching(false);setResults([])}
  const people=useMemo(()=>state.identities.filter(person=>!person.merged_into),[state.identities])
  const person=people.find(row=>String(row.id)===selected)
  const aliases=state.aliases.filter(row=>row.creator_id===person?.id)
  const load=()=>window.electronAPI.getCreatorManager().then(setState).catch(err=>setError(err.message))
  useEffect(()=>{
    load()
    const refreshAccess=()=>{invalidateSearch();setStaged([]);setOverviewRefresh(previous=>previous+1)}
    const offCreators=window.electronAPI.onCreatorIdentitiesChanged?.(load)
    const offMetadata=window.electronAPI.onMetadataChanged?.(refreshAccess)
    const offNsfw=window.electronAPI.onNsfwChanged?.(refreshAccess)
    return()=>{searchEpoch.current++;offCreators?.();offMetadata?.();offNsfw?.()}
  },[])
  const choose=id=>{
    const next=people.find(row=>String(row.id)===id)
    setSelected(id);setName(next?.display_name||'');setStaged([]);setMerge('');invalidateSearch()
    if(next){setRole(next.role);if(next.role==='publisher'&&!['steam','gog'].includes(sources))setSources('steam')}
  }
  const find=async(payload={source:sources,role,query})=>{
    const request=++searchEpoch.current
    setSearching(true);setError('')
    try{const rows=await window.electronAPI.searchCreatorCredits(payload);if(request===searchEpoch.current)setResults(rows)}
    catch(err){if(request===searchEpoch.current){setResults([]);setError(err.message)}}
    finally{if(request===searchEpoch.current)setSearching(false)}
  }
  // Reviewing a label fills the existing editor's exact title-credit results
  // without staging or committing any identity changes.
  const review=row=>{
    setSources(row.source);setQuery(row.rawName)
    find({source:row.source,role:row.role,query:row.rawName,exact:true})
    reviewPanel.current?.scrollIntoView?.({block:'nearest'})
  }
  // Both observed title credits still go through the normal explicit review
  // and revision-checked save; source-wide merging is never automatic.
  const reviewSuggestion=suggestion=>{
    if(busy||person||staged.length||name.trim())return
    setRole('developer');setSources('atlas');setQuery('');invalidateSearch()
    setName(suggestion.displayName)
    setStaged(suggestion.observations.map(row=>({...row,scope:'title',ownerId:row.titleCreatorId||null})))
    reviewPanel.current?.scrollIntoView?.({block:'nearest'})
  }
  const apply=async change=>{
    setBusy(true);setError('');setMessage('')
    try{
      const result=await window.electronAPI.saveCreatorChange({revision:state.revision,change})
      if(!result.success)throw Error(result.error||'Creator edit failed')
      setState(result.state);setStaged([]);setMerge('');setResults([])
      if(change.action==='create'){const added=result.state.identities.at(-1);setSelected(String(added.id));setName(added.display_name)}
      else if(change.action==='undo'){setSelected('');setName('')}
      setMessage('Creator identities saved. Original title credits are unchanged.')
    }catch(err){setError(err.message);await load()}
    finally{setBusy(false)}
  }
  const stage=(row,scope)=>{
    const next={...row,scope,ownerId:scope==='title'?row.titleCreatorId:row.sourceCreatorId}
    setStaged(prev=>[...prev.filter(item=>creditKey(item)!==creditKey(row)&&!(scope==='source'&&item.scope==='source'&&item.source===row.source&&item.role===row.role&&item.rawName===row.rawName)),next])
    if(!person&&!name)setName(row.rawName)
  }
  const conflicting=staged.some(row=>row.ownerId&&row.ownerId!==person?.id)
  return <section className="text-text space-y-3" aria-label="Creator identities">
    <h2 className="text-xl font-semibold">Creators</h2>
    <p className="text-sm text-muted">Confirm which source credits belong to the same creator. Original names and provider records are preserved. Similar spellings are never merged automatically. Publisher credits stay separate from developers.</p>
    <CreatorOverview key={role+':'+overviewRefresh} role={role} revision={state.revision} people={people} onReview={review}/>
    <CreatorSuggestions key={overviewRefresh} revision={state.revision} disabled={busy||!!person||staged.length>0||!!name.trim()} onReview={reviewSuggestion}/>
    <div className="grid gap-3 xl:grid-cols-2">
      <div className="space-y-2 border border-border p-3 rounded">
        <label className="text-sm">Creator identity<select value={selected} onChange={e=>choose(e.target.value)} className={field} disabled={busy}><option value="">New identity</option>{people.map(row=><option key={row.id} value={row.id}>{row.display_name} ({row.role}, #{row.id})</option>)}</select></label>
        <label className="text-sm">Display name<input className={field} value={name} onChange={e=>setName(e.target.value)} maxLength={200}/></label>
        <label className="text-sm">Role<select className={field} value={role} disabled={!!person||staged.length>0} onChange={e=>{setRole(e.target.value);invalidateSearch();if(e.target.value==='publisher')setSources('steam')}}><option value="developer">Developer</option><option value="publisher">Publisher</option></select></label>
        {person&&<button className={button} disabled={busy||!name.trim()||name===person.display_name} onClick={()=>apply({action:'rename',creatorId:person.id,displayName:name})}>Rename display leader</button>}
        {person&&<><h3 className="font-semibold text-sm">Confirmed aliases ({aliases.length})</h3>
        {aliases.map(alias=><div className="flex items-center justify-between gap-2 border border-border rounded p-2 text-xs" key={JSON.stringify(alias)}><span><b>{alias.raw_name}</b><br/>{alias.source} · {alias.subject_key||'all exact source labels'}</span><button className={button} disabled={busy} onClick={()=>apply({action:'unassign',creatorId:person.id,alias})}>Unassign</button></div>)}
        <label className="block text-sm">Merge another identity into this leader<select className={field} value={merge} onChange={e=>setMerge(e.target.value)}><option value="">Choose identity</option>{people.filter(row=>row.id!==person.id&&row.role===person.role).map(row=><option value={row.id} key={row.id}>{row.display_name} (#{row.id})</option>)}</select></label>
        {merge&&<p className="text-xs text-muted">{identityName(people,Number(merge))} will become an alias of {person.display_name}; the selected leader stays.</p>}
        <button className={button} disabled={busy||!merge} onClick={()=>apply({action:'merge',creatorId:person.id,mergeIds:[Number(merge)]})}>Confirm merge</button></>}
      </div>
      <div ref={reviewPanel} className="space-y-2 border border-border p-3 rounded">
        <h3 className="font-semibold">Find observed credits</h3>
        <form className="flex flex-wrap gap-2 items-end" onSubmit={e=>{e.preventDefault();find()}}>
          <label className="text-sm">Source<select className={field} value={sources} onChange={e=>{setSources(e.target.value);invalidateSearch()}}>{(role==='publisher'?['steam','gog']:['local','atlas','steam','gog']).map(source=><option key={source}>{source}</option>)}</select></label>
          <label className="flex-1 text-sm">Creator or title<input className={field} type="search" value={query} onChange={e=>setQuery(e.target.value)} maxLength={200}/></label>
          <button className={button} disabled={searching||!query.trim()}>Search</button>
        </form>
        <p className="text-xs text-muted">Only accessible local catalog credits are shown (up to 100). Assign one title to disambiguate a shared name, or choose all exact labels from this source.</p>
        <div className="max-h-72 overflow-auto space-y-1">{results.map(row=><div key={creditKey(row)} className="border border-border rounded p-2 text-sm">
          <b>{row.rawName}</b><p className="text-xs text-muted">{row.title} · {row.subjectKey}{row.creatorId?' · '+identityName(people,row.creatorId):''}</p>
          <div className="flex flex-wrap gap-1 mt-1"><button className={button} onClick={()=>stage(row,'title')}>This title only</button><button className={button} onClick={()=>stage(row,'source')}>Whole source label</button></div></div>)}</div>
        <h3 className="font-semibold">Review changes ({staged.length})</h3>
        <p className="text-xs text-muted">The selected identity's display name will be used for the listed credit scopes.</p>
        {staged.map(row=><div key={creditKey(row)} className="flex items-center justify-between gap-2 text-xs border border-border p-2 rounded"><span>{row.rawName} · {row.scope==='source'?row.source+': all exact labels':row.subjectKey}</span><button className={button} onClick={()=>setStaged(prev=>prev.filter(item=>creditKey(item)!==creditKey(row)))}>Remove</button></div>)}
        {conflicting&&<p className="text-xs text-muted">One or more credits already belong to another identity. Review the existing alias scope and unassign or merge the identities first.</p>}
        <button className={button} disabled={busy||!staged.length||!name.trim()||conflicting} onClick={()=>apply(person?{action:'assign',creatorId:person.id,observations:staged}:{action:'create',displayName:name,observations:staged})}>{person?'Apply aliases':'Create identity and aliases'}</button>
      </div>
    </div>
    <button className={button} disabled={busy||!state.canUndo} onClick={()=>apply({action:'undo'})}>Undo last creator edit</button>
    {error&&<p role="alert" className="text-danger">{error}</p>}
    {message&&<p role="status" className="text-sm">{message}</p>}
  </section>
}
