import {useEffect,useRef,useState} from 'react'
import {normalizeTagText} from '../../utils/tagTokens.js'

const button='px-2 py-1 rounded border border-border bg-button hover:bg-buttonHover disabled:opacity-40'
const input='rounded border border-border bg-tertiary text-text px-2 py-1 min-w-0'
const fields=[['language','Language'],['censored','Censored'],['engine','Engine'],['category','Category'],['status','Status']]
const unknown=new Set(['','-','unknown','n/a','na','not available','unspecified','none','null'])
const validValue=value=>!unknown.has(value.trim().toLowerCase().replace(/\s+/g,' '))&&!/[,\0]/.test(value)&&value.length<=200
const validRules=rules=>rules.every(rule=>validValue(normalizeTagText(rule.tag))&&rule.conditions.every(c=>validValue(c.value)&&(c.field!=='censored'||['yes','no'].includes(c.value))))
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)

// Draft-only editing; the reviewed server-normalized rules, rather than the
// current form contents, are saved after the user explicitly applies them.
export default function MetadataTagRules({entries=[],active=true}){
  const [saved,setSaved]=useState(null),[draft,setDraft]=useState([])
  const [preview,setPreview]=useState(null),[pending,setPending]=useState(false)
  const [saving,setSaving]=useState(false),[stale,setStale]=useState(false),[message,setMessage]=useState('')
  const revisionRef=useRef(0),latest=useRef(null),request=useRef(0),refresh=useRef(0)
  const savingRef=useRef(false)
  const dirty=!!saved&&!same(saved.rules,draft)
  const valid=validRules(draft)
  latest.current={saved,dirty,stale}

  // A canonical mapping change can invalidate a rule preview without changing
  // any field in this editor. Never overwrite an unsaved draft on that event.
  useEffect(()=>{
    let mounted=true
    const load=async(changed=false)=>{
      if(savingRef.current)return
      const sequence=++refresh.current
      if(changed&&latest.current?.dirty){
        ++request.current;setPreview(null);setPending(false);setStale(true)
      }
      try{
        const result=await window.electronAPI.getMetadataTagRules()
        if(!mounted||sequence!==refresh.current||savingRef.current)return
        if(latest.current?.dirty&&result.revision!==revisionRef.current){
          ++request.current;setPreview(null);setPending(false);setStale(true)
          setMessage('Tag settings changed elsewhere. Discard and reload before previewing again.')
        }else if(latest.current?.dirty){
          // Rebuild completion can emit the same revision again. Re-review
          // the retained draft rather than making the user discard it.
          setSaved(result);setStale(false);setMessage('')
        }else{
          // Index rebuild completion can arrive after Save with the same
          // revision. Keep the confirmation visible until a real change.
          const sameRevision=result.revision===revisionRef.current
          revisionRef.current=result.revision;setSaved(result);setDraft(result.rules)
          setStale(false)
          if(!changed||!sameRevision)setMessage('')
        }
      }catch(error){if(mounted&&sequence===refresh.current)setMessage(error.message)}
    }
    load()
    const off=window.electronAPI.onCanonicalTagsChanged?.(()=>load(true))
    return()=>{mounted=false;off?.()}
  },[])

  // Large catalogs should only get one query after the user pauses editing.
  // A request epoch also protects against out-of-order IPC responses.
  useEffect(()=>{
    if(!active||!saved||!dirty||!valid||stale||saving)return
    let activeRequest=true
    const epoch=++request.current
    const revision=saved.revision
    setPending(true);setPreview(null)
    const timer=setTimeout(async()=>{
      try{
        const result=await window.electronAPI.previewMetadataTagRules({revision,rules:draft})
        if(!activeRequest||epoch!==request.current)return
        if(!result?.success||result.revision!==revision)throw Error(result?.error||'Could not preview rules. Reload and try again.')
        setPreview(result)
      }catch(error){if(activeRequest&&epoch===request.current)setMessage(error.message)}
      finally{if(activeRequest&&epoch===request.current)setPending(false)}
    },250)
    return()=>{activeRequest=false;clearTimeout(timer)}
  },[active,saved,draft,dirty,valid,stale,saving])

  // Clear the review synchronously before changing a condition, so there is
  // never an enabled Save button for a different (unreviewed) draft.
  const update=next=>{++request.current;setDraft(next);setPreview(null);setPending(false);setMessage('')}
  const editRule=(id,value)=>update(draft.map(rule=>rule.id===id?{...rule,...value}:rule))
  const editCondition=(rule,index,value)=>editRule(rule.id,{conditions:rule.conditions.map((c,i)=>i===index?{...c,...value}:c)})
  const addRule=()=>update([...draft,{id:'rule-'+crypto.randomUUID(),tag:'',enabled:false,match:'all',conditions:[{field:'language',value:''}]}])

  // Discard is an explicit choice, and also recovers a stale revision rather
  // than retrying against the old compare-and-swap token.
  const discard=async()=>{
    ++request.current;++refresh.current;setPreview(null);setPending(false);setSaving(true);savingRef.current=true
    try{
      const next=await window.electronAPI.getMetadataTagRules()
      revisionRef.current=next.revision;setSaved(next);setDraft(next.rules);setStale(false);setMessage('')
    }catch(error){setMessage(error.message)}
    finally{setSaving(false);savingRef.current=false}
  }
  const save=async()=>{
    if(!preview||preview.revision!==saved.revision||pending||stale||saving)return
    ++request.current;++refresh.current;savingRef.current=true;setSaving(true);setMessage('')
    try{
      const result=await window.electronAPI.saveMetadataTagRules({revision:saved.revision,rules:preview.rules})
      if(!result?.success)throw Error(result?.error||'Could not save rules')
      revisionRef.current=result.revision;setSaved({revision:result.revision,rules:result.rules});setDraft(result.rules)
      setPreview(null);setMessage('Metadata tag rules saved.');setStale(false)
    }catch(error){setPreview(null);setStale(true);setMessage(error.message+' Discard and reload before trying again.')}
    finally{savingRef.current=false;setSaving(false)}
  }

  if(!saved)return <p role="status">{message||'Loading metadata tag rules…'}</p>
  return <section aria-label="Metadata tag rules" className="space-y-3">
    <div className="space-y-1 text-sm">
      <p>Optional rules add derived tags based on exact or contained metadata values. They do not edit source tags or your manual tags. Disabling or removing a rule removes only its derived contributions.</p>
      <p className="text-muted">A rule is a personal heuristic, not a claim about nationality. Censored uses explicit Atlas or local metadata only, not storefront content ratings; unknown values never match.</p>
    </div>
    {!draft.length&&<p className="text-sm text-muted">No metadata tag rules. Add one to get started.</p>}
    <fieldset disabled={saving||stale} className="space-y-3 disabled:opacity-60">
      {draft.map((rule,index)=>{
        const n=index+1
        const key=normalizeTagText(rule.tag)
        const suggestions=entries.filter(entry=>!key||[entry.tag,entry.display].some(value=>normalizeTagText(value).includes(key))).slice(0,100)
        return <div key={rule.id} className="border border-border rounded p-3 space-y-2" role="group" aria-label={'Rule '+n}>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1"><input type="checkbox" aria-label={'Enable rule '+n} checked={rule.enabled} onChange={e=>editRule(rule.id,{enabled:e.target.checked})}/>Enabled</label>
            <label className="flex items-center gap-1 flex-1">Target tag
              <input className={input+' flex-1'} aria-label={'Target tag '+n} placeholder="Choose or enter a tag" maxLength={200} list={'rule-tags-'+rule.id} value={rule.tag}
                onChange={e=>editRule(rule.id,{tag:e.target.value})}/>
              <datalist id={'rule-tags-'+rule.id}>{suggestions.map(entry=><option key={entry.tag} value={entry.tag}>{entry.display}</option>)}</datalist>
            </label>
            <button type="button" aria-label={'Remove rule '+n} className={button} onClick={()=>update(draft.filter(row=>row.id!==rule.id))}>Remove</button>
          </div>
          <label className="flex items-center gap-2">Match
            <select className={input} aria-label={'Match conditions '+n} value={rule.match} onChange={e=>editRule(rule.id,{match:e.target.value})}>
              <option value="all">All conditions (AND)</option><option value="any">Any condition (OR)</option>
            </select>
          </label>
          {rule.conditions.map((condition,i)=><div key={i} className="flex items-center flex-wrap gap-2">
            <select className={input} aria-label={'Rule '+n+' condition '+(i+1)+' field'} value={condition.field}
              onChange={e=>editCondition(rule,i,{field:e.target.value,value:'',operator:undefined})}>
              {fields.map(([field,label])=><option key={field} value={field}>{label}</option>)}
            </select>
            <select className={input} aria-label={'Rule '+n+' condition '+(i+1)+' operator'} value={condition.operator||'equals'}
              disabled={condition.field==='censored'} onChange={e=>editCondition(rule,i,{operator:e.target.value==='contains'?'contains':undefined})}>
              <option value="equals">Equals</option><option value="contains">Contains</option>
            </select>
            {condition.field==='censored'?<select className={input} aria-label={'Rule '+n+' condition '+(i+1)+' value'} value={condition.value}
              onChange={e=>editCondition(rule,i,{value:e.target.value})}><option value="">Select value</option><option value="yes">Yes</option><option value="no">No</option></select>:<input className={input+' flex-1'} aria-label={'Rule '+n+' condition '+(i+1)+' value'} placeholder={condition.operator==='contains'?'Text to match':'Exact value'} maxLength={200} value={condition.value}
              onChange={e=>editCondition(rule,i,{value:e.target.value})}/>}
            <button type="button" className={button} disabled={rule.conditions.length===1} aria-label={'Remove rule '+n+' condition '+(i+1)} onClick={()=>editRule(rule.id,{conditions:rule.conditions.filter((_,j)=>i!==j)})}>×</button>
          </div>)}
          <button type="button" className={button} disabled={rule.conditions.length>=12} onClick={()=>editRule(rule.id,{conditions:[...rule.conditions,{field:'language',value:''}]})}>Add condition</button>
        </div>
      })}
      <button type="button" className={button} disabled={draft.length>=100} onClick={addRule}>Add rule</button>
    </fieldset>
    {dirty&&!valid&&<p role="status" className="text-sm text-muted">Complete each rule with one valid tag and a known value for each condition.</p>}
    {pending&&<p className="text-sm text-muted" role="status">Previewing metadata tag rules…</p>}
    {preview&&dirty&&<div className="border border-accent rounded p-2 space-y-1" aria-label="Rule preview" role="status">
      <p>Unique titles affected by this draft</p>
      <p>Library: {preview.counts.local.matched} matching · {preview.counts.local.added} additions · {preview.counts.local.removed} removals</p>
      {preview.counts.catalog.available===false?<p>Browse disabled.</p>:<p>Browse: {preview.counts.catalog.matched} matching · {preview.counts.catalog.added} additions · {preview.counts.catalog.removed} removals</p>}
      {!!preview.sample?.length&&<ul aria-label="Sample affected titles" className="list-none space-y-1 text-xs text-muted">
        {preview.sample.slice(0,8).map((row,index)=><li key={index}>
          {row.title} ({row.scope==='local'?'Library':'Browse'}){row.added?.length?' · Add: '+row.added.join(', '):''}{row.removed?.length?' · Remove: '+row.removed.join(', '):''}
        </li>)}
      </ul>}
      <p className="text-xs text-muted">Each count is unique titles, not tag assignments. Existing source and manual tags are preserved. These are local rules only.</p>
    </div>}
    <div className="flex gap-2 flex-wrap">
      <button type="button" className={button} disabled={!dirty||!valid||!preview||pending||saving||stale} onClick={save}>Save reviewed rules</button>
      <button type="button" className={button} disabled={saving||(!dirty&&!stale)} onClick={discard}>Discard and reload rules</button>
    </div>
    {message&&<p role="status" className="text-sm">{message}</p>}
  </section>
}
