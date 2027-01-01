import { useCallback, useEffect, useRef, useState } from 'react'
import ConfirmModal from '../../ui/ConfirmModal.jsx'
import ModMetadataFields,{EMPTY_MOD_FIELDS} from './ModMetadataFields.jsx'

const button='px-2 py-1 rounded border border-border bg-primary hover:bg-selected disabled:opacity-40'
const field='w-full min-w-0 border border-border bg-primary text-text rounded px-2 py-1'
const empty={...EMPTY_MOD_FIELDS,titleUrl:''}

// This panel is a local tracking tool, not an installer. One selected game
// version drives the opaque installation token for every marked mod below.
export default function ModsPanel({ recordId, version, hideHeading=false, chooseInstalledVersion=false }) {
  const [data,setData]=useState(null)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [editor,setEditor]=useState(null)
  const [existing,setExisting]=useState('')
  const [catalogSearch,setCatalogSearch]=useState('')
  const [confirm,setConfirm]=useState(null)
  const versionId=version?.version_id??null
  const input={recordId,versionId}
  const revision=useRef(0)
  const installation=useRef(null)
  const load=useCallback(async()=>{
    const request=++revision.current
    try {
      const value=await window.electronAPI.getTitleMods({recordId,versionId})
      if(request!==revision.current)return
      // Same-rowid replacement may keep every visible label/path unchanged.
      // Never let an editor or confirmation retain a previous install token.
      if(installation.current&&installation.current!==value.installation?.key){setEditor(null);setConfirm(null)}
      installation.current=value.installation?.key||null
      setData(value)
    } catch(err) {if(request===revision.current){setData(null);setError(err.message||'Could not load mods')}}
  },[recordId,versionId])
  useEffect(()=>{
    installation.current=null
    setData(null);setError('');setEditor(null);setExisting('');setCatalogSearch('');setConfirm(null)
    load()
    const unsubscribe=window.electronAPI.onTitleModsChanged?.(load)
    const unsubscribeGame=window.electronAPI.onGameUpdated?.((_event,payload)=>{
      if(Number(typeof payload==='object'?payload?.record_id:payload)===Number(recordId))load()
    })
    return ()=>{revision.current++;unsubscribe?.();unsubscribeGame?.()}
    // The exact selected version, including a refreshed registration/path,
    // opens fresh tracking state rather than reusing another version's marks.
  },[load,recordId,version?.version,version?.game_path,version?.isInstalled])
  const perform=async (method, payload)=>{
    setBusy(true);setError('')
    try {
      const result=await window.electronAPI[method]({...input,...payload})
      if(!result?.success)throw Error(result?.error||'Could not change mod tracking')
      await load();setEditor(null);setExisting('');setCatalogSearch('');setConfirm(null)
    } catch(err) {setError(err.message||'Could not change mod tracking');setConfirm(null)}
    finally {setBusy(false)}
  }
  const save=(payload)=>perform('saveTitleMod',payload)
  const reload=async()=>{setBusy(true);setError('');try{await load()}finally{setBusy(false)}}
  const mark=(modId,installed,modVersion='',notes='',target=null)=>perform('markVersionMod',{versionId:target?.versionId??versionId,installationKey:target?.key??data?.installation?.key,modId,installed,modVersion,notes})
  const installedVersions=data?.installedVersions||[]
  const target=editor?.kind==='mark'&&chooseInstalledVersion?installedVersions.find(v=>v.key===editor.key):null
  const markDraft=(modId,choice,mark)=>({kind:'mark',modId,key:choice?.key,modVersion:mark?.modVersion||'',notes:mark?.notes||''})
  const openMark=(modId,installed)=>{
    if(!chooseInstalledVersion){setEditor(markDraft(modId,null,installed));return}
    const choice=(installed&&installedVersions.find(v=>v.versionId===versionId))||installedVersions[0]
    if(choice)setEditor(markDraft(modId,choice,choice.marks.find(m=>m.modId===modId)))
  }
  const update=(key,value)=>setEditor(prev=>({...prev,[key]:value}))
  const marks=new Map((data?.marks||[]).map(mark=>[mark.modId,mark]))
  const available=(data?.catalog||[]).filter(mod=>!data.mods.some(link=>link.id===mod.id))
  const search=catalogSearch.trim().toLowerCase()
  const matching=available.filter(mod=>(mod.name+' '+mod.type).toLowerCase().includes(search))
  const openLink=url=>{
    try { const parsed=new URL(url);if(['http:','https:'].includes(parsed.protocol)&&!parsed.username&&!parsed.password)window.electronAPI.openExternalUrl(parsed.href)?.catch(err=>setError(err.message)) }
    catch { /* Invalid stored URL must not launch anything. */ }
  }
  return <section aria-label="Mods" className="bg-secondary border border-border p-2 text-sm space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      {!hideHeading&&<h2 className="font-semibold text-lg">Mods <span className="text-xs font-normal text-muted">{data?.mods?.length??0}</span></h2>}
      <button className={button+' ml-auto'} disabled={busy} title="Reload local cached listings without fetching the thread" onClick={reload}>Reload</button>
      <button className={button} disabled={busy||!data} onClick={()=>{setCatalogSearch('');setExisting('');setEditor(editor?.kind==='add'?null:{kind:'add',...empty})}}>Add mod</button>
    </div>
    <p className="text-xs text-muted">Selected game version: <strong className="text-text">{version?.version||'None'}</strong>{data?.canMark?' · Installed':' · Not installed or unavailable'}. Tracking only, no mod files are changed.</p>
    {error&&<p role="alert" className="text-xs text-danger">{error}</p>}
    {!data&&!error?<p className="text-xs text-muted">Loading mods…</p>:null}
    {data&&!data.mods.length&&<p className="text-xs text-muted">No mods linked yet. Add one manually or choose one from the catalog.</p>}
    {data?.source&&!data.mods.some(mod=>mod.fetchedAt!=null)&&<p className="text-xs text-muted">{!data.source.linked?'No supported F95 thread is linked; manual tracking is available.':data.source.cachedAt?'No recognized named mod listings have been cached from this thread.':'No cached F95 thread snapshot yet. Use the existing changelog or download-links refresh to check for listings.'}</p>}
    {data?.mods.map(mod=>{
      const installed=marks.get(mod.id)
      return <div key={mod.id} className="rounded border border-border bg-primary/50 p-2 space-y-1" aria-label={`Mod ${mod.name}`}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0"><strong className="break-words">{mod.name}</strong><span className="ml-2 text-xs text-muted">{mod.type}</span>
            {mod.url&&<button title="Open reusable mod link" aria-label={`Open ${mod.name} global link`} className="ml-2 text-xs text-accent underline" onClick={()=>openLink(mod.url)}>Global link ↗</button>}
            {mod.titleUrl&&<button title="Open title-specific instructions" aria-label={`Open ${mod.name} title link`} className="ml-2 text-xs text-accent underline" onClick={()=>openLink(mod.titleUrl)}>Title link ↗</button>}
            {(mod.discoveredUrls||[mod.discoveredUrl]).filter(url=>url&&url!==mod.titleUrl&&url!==mod.url).map((url,index,links)=><button key={url} title={url} className="ml-2 text-xs text-accent underline" onClick={()=>openLink(url)}>Source listing{links.length>1?' '+(index+1):''} ↗</button>)}
          </div>
          <button aria-label={`Edit ${mod.name}`} title="Edit shared mod and title-specific link" className={button+' text-xs'} disabled={busy} onClick={()=>setEditor({kind:'edit',modId:mod.id,name:mod.name,type:mod.type,url:mod.url||'',titleUrl:mod.titleUrl||''})}>Edit</button>
        </div>
        {mod.fetchedAt!=null&&<p className="text-xs text-muted">Discovered in cached thread{mod.advertisedVersion?` · Listed ${mod.advertisedVersion}`:''} · Last seen {new Date(mod.fetchedAt).toLocaleDateString()}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className={installed&&data.canMark?'text-accent':'text-muted'}>{installed?`${data.canMark?'Marked installed':'Saved tracking (game unavailable)'}${installed.modVersion?' · '+installed.modVersion:''}`:'Not marked installed'}</span>
          <div className="flex flex-wrap gap-1">
            {!mod.manual&&<button className={button} disabled={busy} onClick={()=>save({operation:'attach',modId:mod.id})}>Link to title</button>}
            {installed&&<button className={button} disabled={busy} onClick={()=>setConfirm({kind:'unmark',mod})}>Unmark</button>}
            {(chooseInstalledVersion?installedVersions.length>0:data.canMark)&&<button className={button} disabled={busy} onClick={()=>openMark(mod.id,installed)}>{installed?'Edit tracking':'Mark installed'}</button>}
            {mod.manual&&<button className={button} disabled={busy} onClick={()=>setConfirm({kind:'unlink',mod})}>Unlink</button>}
          </div>
        </div>
        {chooseInstalledVersion&&installedVersions.some(v=>v.versionId!==versionId&&v.marks.some(m=>m.modId===mod.id))&&<p className="text-xs text-muted">Also tracked on: {installedVersions.filter(v=>v.versionId!==versionId&&v.marks.some(m=>m.modId===mod.id)).map(v=>v.version).join(', ')}</p>}
        {installed?.notes&&<p className="whitespace-pre-wrap break-words text-xs text-muted">{installed.notes}</p>}
      </div>
    })}
    {editor&&<div className="rounded border border-border bg-primary p-2 space-y-2" aria-label="Mod editor">
      {editor.kind!=='mark'&&<label className="block text-xs">Title-specific URL (optional)<input className={field} maxLength={2048} value={editor.titleUrl} onChange={e=>update('titleUrl',e.target.value)} placeholder="https://… (for this game only)"/></label>}
      {editor.kind==='add'&&available.length>0&&<div className="space-y-1">
        <label className="block text-xs">Search reusable mods<input className={field} type="search" value={catalogSearch} onChange={e=>{setCatalogSearch(e.target.value);setExisting('')}} placeholder="Name or type"/></label>
        {matching.length>50&&<p className="text-xs text-muted">Showing 50 of {matching.length} matches. Narrow your search.</p>}
        {!matching.length&&<p className="text-xs text-muted">No matching reusable mods.</p>}
        <div className="flex gap-2 items-end"><label className="flex-1 text-xs">Existing catalog mod<select aria-label="Existing catalog mod" value={existing} onChange={e=>setExisting(e.target.value)} className={field}><option value="">Choose existing mod…</option>{matching.slice(0,50).map(mod=><option key={mod.id} value={mod.id}>{mod.name} ({mod.type})</option>)}</select></label><button className={button} disabled={busy||!existing} onClick={()=>save({operation:'attach',modId:Number(existing),titleUrl:editor.titleUrl.trim()})}>Attach</button></div></div>}
      {editor.kind==='mark'?<>
        {chooseInstalledVersion?<label className="block text-xs">Installed game version<select className={field} value={editor.key||''} onChange={e=>{
          const choice=installedVersions.find(v=>v.key===e.target.value)
          if(choice)setEditor(markDraft(editor.modId,choice,choice.marks.find(m=>m.modId===editor.modId)))
        }}><option value="" disabled>Choose installed version</option>{installedVersions.map(v=><option key={v.key} value={v.key}>{v.version}</option>)}</select></label>:<p className="text-xs text-muted">Mark for game version {version?.version}.</p>}
        <p className="text-xs text-muted">Enter the mod version you actually installed.</p>
        <label className="block text-xs">Installed mod version<input className={field} value={editor.modVersion} maxLength={120} onChange={e=>update('modVersion',e.target.value)} placeholder="Unknown / optional"/></label>
        <label className="block text-xs">Mod notes<textarea className={field} rows={2} maxLength={4000} value={editor.notes} onChange={e=>update('notes',e.target.value)}/></label>
        <button className={button} disabled={busy||(chooseInstalledVersion?!target:!data?.canMark)} onClick={()=>mark(editor.modId,true,editor.modVersion,editor.notes,target)}>Save installed tracking</button>
      </>:(editor.kind!=='add'||!existing)&&<>
        <p className="text-xs text-muted">{editor.kind==='edit'?'Name, type and global URL apply everywhere. Title-specific URL applies only here.':'Use the title-specific URL below for either an existing mod or a new reusable mod.'}</p>
        <ModMetadataFields draft={editor} onChange={update} catalog={data?.catalog||[]} fieldClassName={field}/>
        <button className={button} disabled={busy||!editor.name.trim()} onClick={()=>save({operation:editor.kind==='add'?'create':'edit',modId:editor.modId,name:editor.name,type:editor.type,url:editor.url.trim(),titleUrl:editor.titleUrl.trim()})}>{editor.kind==='add'?'Create & link':'Save mod'}</button>
      </>}
      <button className={button+' ml-2'} disabled={busy} onClick={()=>setEditor(null)}>Cancel</button>
    </div>}
    <ConfirmModal open={Boolean(confirm)} title={confirm?.kind==='unlink'?'Unlink mod from title':'Unmark installed mod'} body={confirm?.kind==='unlink'?`Clear ${confirm.mod.name} tracking for all versions of this title? Discovered listings may remain. No files or reusable catalog mod are deleted.`:`Clear ${confirm?.mod?.name||''} installed tracking (including notes) for this selected game version? No files are deleted.`} confirmLabel={confirm?.kind==='unlink'?'Unlink tracking':'Unmark tracking'} busy={busy} onCancel={()=>setConfirm(null)} onConfirm={()=>confirm.kind==='unlink'?save({operation:'detach',modId:confirm.mod.id}):mark(confirm.mod.id,false)}/>
  </section>
}
