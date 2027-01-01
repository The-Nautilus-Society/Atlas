import {useEffect,useMemo,useRef,useState} from 'react'
import TagPreferences from './TagPreferences.jsx'
import MetadataTagRules from './MetadataTagRules.jsx'
import {normalizeTagText} from '../../utils/tagTokens.js'
import {defaultTagDisplay} from '../../../electron/utils/tagDisplay.mjs'

const button='px-2 py-1 rounded border border-border bg-button hover:bg-buttonHover disabled:opacity-40'
const input='rounded border border-border bg-tertiary text-text px-2 py-1'
const SOURCES=[['','All sources'],['atlas','AtlasDB'],['f95','F95Zone'],['lewdcorner','LewdCorner'],['steam','Steam'],['gog','GOG'],['local','Local']]
const sourceLabel=source=>SOURCES.find(row=>row[0]===source)?.[1]||source
const relationship=(a,b)=>a.source===b.source&&a.alias===b.alias
const editState=state=>({names:state.names||[],aliases:state.aliases||[],choices:state.choices||{},disabled:state.disabled||[]})

export default function TagsSettings(){
  const [tab,setTab]=useState('aliases'),[rulesVisited,setRulesVisited]=useState(false)
  const [data,setData]=useState(null),[selected,setSelected]=useState(''),[search,setSearch]=useState(''),[filter,setFilter]=useState('all'),[sort,setSort]=useState('name-asc')
  const [draft,setDraft]=useState(null),[preview,setPreview]=useState(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('')
  const [stale,setStale]=useState(false)
  const current=useRef(null)
  current.current={data,draft,busy}
  const [alias,setAlias]=useState(''),[source,setSource]=useState(''),[customLeader,setCustomLeader]=useState('')
  const load=async()=>{
    const next=await window.electronAPI.getTagManager()
    setData(next)
    setDraft(old=>old||editState(next.state))
    setSelected(old=>old||next.entries[0]?.tag||'')
    return next
  }
  useEffect(()=>{
    let active=true
    window.electronAPI.getTagManager().then(next=>{
      if(active){setData(next);setDraft(editState(next.state));setSelected(next.entries[0]?.tag||'')}
    }).catch(error=>{if(active)setMessage(error.message)})
    const off=window.electronAPI.onTagPreferencesChanged?.(rows=>{
      if(active)setData(old=>old&&({...old,entries:old.entries.map(entry=>{
        const row=rows.find(value=>value.tag===entry.tag)
        return {...entry,favorite:!!row?.favorite,rating:row?.rating||0}
      })}))
    })
    const offMappings=window.electronAPI.onCanonicalTagsChanged?.(()=>{
      window.electronAPI.getTagManager().then(next=>{
        if(!active)return
        const {data:old,draft:oldDraft,busy:wasBusy}=current.current
        if(wasBusy)return
        if(!old||old.state.revision===next.state.revision)setData(next)
        else if(JSON.stringify(oldDraft)===JSON.stringify(editState(old.state))){
          setData(next);setDraft(editState(next.state));setPreview(null);setStale(false)
        }else{
          setPreview(null);setStale(true);setMessage('Tag settings changed elsewhere. Discard and reload before applying aliases.')
        }
      }).catch(()=>{})
    })
    return()=>{active=false;off?.();offMappings?.()}
  },[])
  const selectedEntry=data?.entries.find(row=>row.tag===selected)
  const effective=useMemo(()=>{
    if(!data||!draft)return []
    const rows=[...draft.aliases]
    for(const entry of data.defaults||[]){
      if(!rows.some(row=>relationship(row,entry))&&!draft.disabled.some(row=>relationship(row,entry))&&
        !(data.pendingDefaults||[]).some(row=>relationship(row,entry)))rows.push(entry)
    }
    return rows
  },[draft,data])
  const byCanonical=useMemo(()=>{
    const map=new Map()
    for(const entry of effective){if(!map.has(entry.canonical))map.set(entry.canonical,[]);map.get(entry.canonical).push(entry)}
    return map
  },[effective])
  const related=useMemo(()=>byCanonical.get(selected)||[],[byCanonical,selected])
  const leader=draft?.names.find(row=>row.tag===selected)?.display||defaultTagDisplay(selected)
  const spellingRows=useMemo(()=>{
    const rows=new Map()
    const add=(value,source,link)=>{
      if(!value)return
      if(!rows.has(value))rows.set(value,{value,sources:new Set(),links:[]})
      const item=rows.get(value)
      if(source!==undefined)item.sources.add(sourceLabel(source))
      if(link&&!item.links.some(row=>relationship(row,link)))item.links.push(link)
    }
    add(leader)
    add(defaultTagDisplay(selected))
    for(const row of selectedEntry?.spellings||[])add(row.value,row.source)
    for(const row of related)add(row.alias,row.source,row)
    return [...rows.values()].sort((a,b)=>a.value===leader?-1:b.value===leader?1:a.value.localeCompare(b.value))
  },[leader,selected,selectedEntry,related])
  const shown=useMemo(()=>{
    const needle=normalizeTagText(search)
    return (data?.entries||[]).filter(row=>
      (filter==='all'||filter==='favorite'&&row.favorite||filter==='rated'&&row.rating!==0||
      filter==='aliases'&&byCanonical.has(row.tag))&&
      (!needle||[row.tag,row.display,...row.searchLabels||[],...(byCanonical.get(row.tag)||[]).map(entry=>entry.alias)]
        .some(value=>normalizeTagText(value).includes(needle)))).sort((a,b)=>{
        const direction=sort.endsWith('-desc')?-1:1
        const name=a.display.localeCompare(b.display)
        // Unknown counts describe an unavailable index, not zero instances.
        if(sort.startsWith('count')){
          if(a.catalogCount==null||b.catalogCount==null)return Number(a.catalogCount==null)-Number(b.catalogCount==null)||name
          return direction*(a.catalogCount-b.catalogCount)||name
        }
        if(sort.startsWith('rating'))return direction*((a.rating||0)-(b.rating||0))||name
        return direction*name
      })
  },[data,filter,search,byCanonical,sort])
  const update=next=>{setDraft(next);setPreview(null);setMessage('')}
  const chooseLeader=value=>{
    const display=value.trim()
    if(!display)return
    const names=draft.names.filter(row=>row.tag!==selected)
    if(display!==defaultTagDisplay(selected))names.push({tag:selected,display})
    update({...draft,names})
    setCustomLeader('')
  }
  const addAlias=()=>{
    const key=normalizeTagText(alias)
    if(!key||key===selected||key.includes(',')){setMessage('Choose a different single tag spelling.');return}
    const entry={source,alias:key,canonical:selected}
    const aliases=draft.aliases.filter(row=>!relationship(row,entry))
    // An explicit all-source merge also moves the old group's incoming links.
    // The preview validates cycles and preference conflicts before commit.
    if(!source){
      for(const row of effective.filter(row=>row.canonical===key&&row.alias!==selected)){
        const index=aliases.findIndex(item=>relationship(item,row))
        if(index>=0)aliases.splice(index,1)
        aliases.push({...row,canonical:selected})
      }
    }
    aliases.push(entry)
    update({...draft,aliases,disabled:draft.disabled.filter(row=>!relationship(row,entry))})
    setAlias('')
  }
  const removeAlias=entry=>{
    const disabled=draft.disabled.filter(row=>!relationship(row,entry))
    if(data.defaults.some(row=>relationship(row,entry)))disabled.push({source:entry.source,alias:entry.alias})
    update({...draft,disabled,aliases:draft.aliases.filter(row=>!relationship(row,entry))})
  }
  const review=async next=>{
    setBusy(true);setMessage('')
    try{
      const result=await window.electronAPI.previewTagMappings({revision:data.state.revision,state:next})
      if(!result?.success)throw Error(result?.error||'Preview failed')
      setDraft(next);setPreview(result)
    }catch(error){setMessage(error.message);setPreview(null)}
    finally{setBusy(false)}
  }
  const save=async()=>{
    setBusy(true);setMessage('')
    try{
      const result=await window.electronAPI.saveTagMappings({revision:data.state.revision,state:preview.state})
      if(!result?.success)throw Error(result?.error||'Could not save tag mappings')
      const next=await load()
      setDraft(editState(next.state));setPreview(null);setStale(false);setMessage('Tag mappings saved.')
    }catch(error){setMessage(error.message)}
    finally{setBusy(false)}
  }
  if(!data||!draft)return <p role="status">{message||'Loading tags…'}</p>
  const dirty=JSON.stringify(draft)!==JSON.stringify(editState(data.state))
  return <div className="space-y-3">
    <div role="tablist" aria-label="Tag settings" className="flex gap-2 border-b border-border pb-2" onKeyDown={event=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return
      const next=event.key==='Home'?'aliases':event.key==='End'?'rules':tab==='aliases'?'rules':'aliases'
      event.preventDefault();setTab(next);if(next==='rules')setRulesVisited(true)
      event.currentTarget.querySelector('#tag-'+next+'-tab')?.focus()
    }}>
      <button role="tab" tabIndex={tab==='aliases'?0:-1} aria-selected={tab==='aliases'} aria-controls="tag-aliases-panel" id="tag-aliases-tab" className={button+(tab==='aliases'?' border-accent':'')} onClick={()=>setTab('aliases')}>Aliases</button>
      <button role="tab" tabIndex={tab==='rules'?0:-1} aria-selected={tab==='rules'} aria-controls="tag-rules-panel" id="tag-rules-tab" className={button+(tab==='rules'?' border-accent':'')} onClick={()=>{setRulesVisited(true);setTab('rules')}}>Rules</button>
    </div>
    <div role="tabpanel" aria-labelledby="tag-aliases-tab" id="tag-aliases-panel" hidden={tab!=='aliases'} className="space-y-3">
    <p className="text-sm text-muted">Manage equivalent tag spellings and your preferred leader. Source tags are preserved. The crown marks the displayed leader; stars are favorites. Preview changes before applying them.</p>
    <div className="grid gap-3 md:grid-cols-[minmax(180px,0.8fr)_minmax(0,1.7fr)]">
      <section className="border border-border rounded p-2 space-y-2" aria-label="Tag list">
        <input className={input+' w-full'} placeholder="Search tags or aliases" aria-label="Search tags or aliases" value={search} onChange={e=>{setSearch(e.target.value)}}/>
        <select className={input+' w-full'} aria-label="Filter tags" value={filter} onChange={e=>{setFilter(e.target.value)}}>
          <option value="all">All tags</option><option value="favorite">Favorites</option><option value="rated">Rated</option><option value="aliases">With aliases</option>
        </select>
        <select className={input+' w-full'} aria-label="Sort tags" value={sort} onChange={e=>setSort(e.target.value)}>
          <option value="name-asc">Alphabetical (A–Z)</option><option value="name-desc">Alphabetical (Z–A)</option>
          <option value="count-desc">Most used</option><option value="count-asc">Least used</option>
          <option value="rating-desc">Highest personal rating</option><option value="rating-asc">Lowest personal rating</option>
        </select>
        {search.trim()&&!shown.length&&<button className={button+' w-full'} onClick={()=>{
          const tag=normalizeTagText(search)
          if(!tag||tag.includes(','))return
          setData(old=>({...old,entries:[...old.entries,{tag,display:defaultTagDisplay(tag),catalogCount:0,spellings:[]}]}))
          setSelected(tag);setFilter('all')
        }}>Create tag preference</button>}
        <div className="text-xs text-muted">{shown.length} tags · counts exclude inaccessible source records</div>
        <div className="max-h-[60vh] overflow-y-auto space-y-0.5">
          {shown.map(row=><button key={row.tag} type="button"
            className={button+' w-full text-left flex justify-between gap-2 '+(selected===row.tag?'bg-selected border-accent':'')}
            aria-pressed={selected===row.tag} onClick={()=>{setSelected(row.tag);setAlias('');setCustomLeader('')}}>
            <span className="truncate">{row.favorite?'★ ':''}{row.display}</span><span className="text-xs text-muted shrink-0">{row.catalogCount??'—'}</span>
          </button>)}
        </div>
      </section>
      {selected&&<section className="border border-border rounded p-3 space-y-2 min-w-0" aria-label="Tag editor">
        <h2 className="text-lg font-semibold"><i className="fas fa-crown text-accent mr-2" aria-hidden="true"/>{leader}</h2>
        <p className="text-xs text-muted">Canonical identity: {selected} · {selectedEntry?.catalogCount??'—'} catalog titles</p>
        <div className="max-h-64 overflow-y-auto space-y-1">
          {spellingRows.map(row=><div key={row.value} className={'flex items-center gap-2 border rounded p-1 '+(row.value===leader?'border-accent bg-selected':'border-border')}>
            <button className={button+(row.value===leader?' text-accent':'')} aria-label={'Set '+row.value+' as leader'} aria-pressed={row.value===leader}
              disabled={busy} onClick={()=>chooseLeader(row.value)}><i className="fas fa-crown" aria-hidden="true"/></button>
            <span className="flex-1 min-w-0 break-words">{row.value}<small className="text-muted ml-2">{[...row.sources].join(', ')}</small></span>
            {row.links.map(link=><button className={button} key={link.source} aria-label={'Remove '+sourceLabel(link.source)+' alias '+link.alias} onClick={()=>removeAlias(link)} disabled={busy}>×</button>)}
          </div>)}
        </div>
        <div className="flex gap-2"><input className={input+' min-w-0 flex-1'} placeholder="Personal leader spelling" aria-label="Personal leader spelling" value={customLeader} onChange={e=>setCustomLeader(e.target.value)}/><button className={button} onClick={()=>chooseLeader(customLeader)} disabled={busy||!customLeader.trim()}>Set leader</button></div>
        <div className="flex gap-2 flex-wrap"><input className={input+' min-w-0 flex-1'} placeholder="Add equivalent tag spelling" aria-label="Alias spelling" value={alias} onChange={e=>setAlias(e.target.value)}/><select className={input} aria-label="Alias source" value={source} onChange={e=>setSource(e.target.value)}>{SOURCES.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select><button className={button} onClick={addAlias} disabled={busy||!alias.trim()}>Add alias</button></div>
        {(data.pendingDefaults||[]).filter(row=>row.canonical===selected).map(row=><div key={row.source+row.alias} className="text-xs border border-border p-2">
          Default alias awaiting review: {row.alias} ({sourceLabel(row.source)}). <button className={button} onClick={()=>update({...draft,aliases:[...draft.aliases.filter(entry=>!relationship(entry,row)),{source:row.source,alias:row.alias,canonical:row.canonical}]})}>Review this alias</button>
        </div>)}
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={busy||!dirty||stale} onClick={()=>review(draft)}>Preview changes</button>
          <button className={button} disabled={busy||(!dirty&&!stale)} onClick={async()=>{
            if(!stale){update(editState(data.state));return}
            try{const next=await load();update(editState(next.state));setStale(false)}catch(error){setMessage(error.message)}
          }}>Discard draft</button>
          <button className={button} disabled={busy||stale||!data.state.previous} onClick={()=>review(editState(data.state.previous))}>Review undo</button>
        </div>
        {preview&&<div className="border border-accent rounded p-2 space-y-2" role="status">
          <p>{preview.catalogTitles} catalog source titles and {preview.localOverrides} local tag records affected.</p>
          {preview.conflicts.map(conflict=><fieldset key={conflict.tag} className="space-y-1 border border-border p-2">
            <legend>Choose preference for {conflict.tag}</legend>
            {conflict.candidates.map(candidate=><label key={candidate.tag} className="block text-sm"><input type="radio" name={'conflict-'+conflict.tag} checked={draft.choices[conflict.tag]===candidate.tag} onChange={()=>setDraft(old=>({...old,choices:{...old.choices,[conflict.tag]:candidate.tag}}))}/> {candidate.tag} · {candidate.favorite?'★ ':''}{candidate.rating} · {candidate.description||'No note'}</label>)}
          </fieldset>)}
          {preview.conflicts.length?<p className="text-muted text-xs">Review again after selecting the preference. Original notes and ratings stay stored.</p>:<button className={button} disabled={busy||stale} onClick={save}>Apply reviewed changes</button>}
        </div>}
        {message&&<p role="status" className="text-sm">{message}</p>}
        <hr className="border-border"/>
        <TagPreferences key={selected} initialTag={selected}/>
      </section>}
    </div>
    </div>
    {rulesVisited&&<div role="tabpanel" aria-labelledby="tag-rules-tab" id="tag-rules-panel" hidden={tab!=='rules'}>
      <MetadataTagRules entries={data.entries} active={tab==='rules'}/>
    </div>}
  </div>
}
