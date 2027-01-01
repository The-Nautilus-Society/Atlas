import {useEffect,useState} from 'react'
import ModMetadataFields,{EMPTY_MOD_FIELDS} from '../detail/page/ModMetadataFields.jsx'

const button='px-3 py-1.5 rounded border border-border bg-button hover:bg-buttonHover disabled:opacity-40'
const field='block w-full border border-border rounded bg-primary text-text px-2 py-1'

// Global catalog only. Per-title links and exact-version tracking remain in
// the title's Mods panel or Properties. No delete/action on game files here.
export default function Mods(){
  const [catalog,setCatalog]=useState([])
  const [search,setSearch]=useState('')
  const [draft,setDraft]=useState(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [message,setMessage]=useState('')
  useEffect(()=>{
    let active=true
    const load=()=>window.electronAPI.listModsCatalog().then(rows=>{if(active)setCatalog(rows)}).catch(err=>{if(active)setError(err.message)})
    load()
    const unsubscribe=window.electronAPI.onTitleModsChanged?.(load)
    return()=>{active=false;unsubscribe?.()}
  },[])
  const update=(key,value)=>setDraft(prev=>({...prev,[key]:value}))
  const save=async()=>{
    setBusy(true);setError('');setMessage('')
    try{
      const result=await window.electronAPI.saveCatalogMod({operation:draft.id?'edit':'create',modId:draft.id,name:draft.name,type:draft.type,url:draft.url.trim()})
      if(!result?.success)throw Error(result?.error||'Could not save mod')
      const rows=await window.electronAPI.listModsCatalog()
      setCatalog(rows);setDraft(null);setMessage('Reusable mod saved.')
    }catch(err){setError(err.message||'Could not save mod')}
    finally{setBusy(false)}
  }
  const matches=catalog.filter(mod=>(mod.name+' '+mod.type).toLowerCase().includes(search.trim().toLowerCase()))
  return <section aria-label="Reusable mod catalog" className="space-y-3 text-text">
    <h2 className="text-xl font-semibold">Mods</h2>
    <p className="text-sm text-muted">Create and edit reusable mods. Changes to name, type and global URL apply anywhere this mod is linked. Individual title links and installed versions stay separate.</p>
    <div className="flex gap-2 items-end"><label className="flex-1 text-sm">Search reusable mods<input className={field} type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Name or type"/></label><button className={button} disabled={busy} onClick={()=>{setDraft({...EMPTY_MOD_FIELDS});setMessage('')}}>New mod</button></div>
    {draft&&<div className="rounded border border-border bg-secondary p-3 space-y-2">
      <h3 className="font-semibold">{draft.id?'Edit reusable mod #'+draft.id:'New reusable mod'}</h3>
      <ModMetadataFields draft={draft} onChange={update} catalog={catalog}/>
      <div className="flex gap-2"><button className={button} disabled={busy||!draft.name.trim()} onClick={save}>Save reusable mod</button><button className={button} disabled={busy} onClick={()=>setDraft(null)}>Cancel</button></div>
    </div>}
    {error&&<p role="alert" className="text-danger text-sm">{error}</p>}
    {message&&<p role="status" className="text-sm">{message}</p>}
    <h3 className="font-semibold">Reusable mods ({matches.length} of {catalog.length})</h3>
    {matches.length>100&&<p className="text-xs text-muted">Showing first 100 matches. Narrow your search.</p>}
    {!matches.length&&<p className="text-sm text-muted">No matching reusable mods.</p>}
    <div className="space-y-1">{matches.slice(0,100).map(mod=><button className={button+' w-full text-left flex justify-between gap-2'} disabled={busy} key={mod.id} onClick={()=>{setDraft({...mod,url:mod.url||''});setMessage('')}} aria-label={'Edit '+mod.name}>
      <span><strong>{mod.name}</strong> <span className="text-xs text-muted">{mod.type}</span>{mod.url&&<span className="block text-xs text-muted break-all">{mod.url}</span>}</span><span className="text-xs text-muted">#{mod.id}</span>
    </button>)}</div>
  </section>
}
