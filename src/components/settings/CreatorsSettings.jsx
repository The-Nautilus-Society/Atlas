import {useEffect,useRef,useState} from 'react'

const button='px-3 py-1.5 rounded border border-border bg-button hover:bg-buttonHover disabled:opacity-40'
const field='block w-full border border-border rounded bg-primary text-text px-2 py-1'
const blank={revision:0,identities:[],aliases:[],canUndo:false}
const creditKey=row=>row.source+':'+row.role+':'+row.subjectKey
const identityName=(people,id)=>people.find(row=>row.id===id)?.display_name||'#'+id

export default function CreatorsSettings(){
  const [state,setState]=useState(blank),[selected,setSelected]=useState(''),[role,setRole]=useState('developer')
  const [sources,setSources]=useState('local'),[query,setQuery]=useState(''),[results,setResults]=useState([])
  const [staged,setStaged]=useState([]),[name,setName]=useState(''),[merge,setMerge]=useState('')
  const [busy,setBusy]=useState(false),[searching,setSearching]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('')
  const searchEpoch=useRef(0)
  const invalidateSearch=()=>{searchEpoch.current++;setSearching(false);setResults([])}
  const people=state.identities.filter(person=>!person.merged_into)
  const person=people.find(row=>String(row.id)===selected)
  const aliases=state.aliases.filter(row=>row.creator_id===person?.id)
  const load=()=>window.electronAPI.getCreatorManager().then(setState).catch(err=>setError(err.message))
  useEffect(()=>{
    load()
    const refreshAccess=()=>{invalidateSearch();setStaged([])}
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
  const find=async()=>{
    const request=++searchEpoch.current
    setSearching(true);setError('')
    try{const rows=await window.electronAPI.searchCreatorCredits({source:sources,role,query});if(request===searchEpoch.current)setResults(rows)}
    catch(err){if(request===searchEpoch.current){setResults([]);setError(err.message)}}
    finally{if(request===searchEpoch.current)setSearching(false)}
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
      <div className="space-y-2 border border-border p-3 rounded">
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
