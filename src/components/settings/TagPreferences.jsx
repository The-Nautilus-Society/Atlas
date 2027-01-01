import { useEffect, useMemo, useState } from 'react'
import { normalizeTagText } from '../../utils/tagTokens.js'

const input='rounded border border-border bg-tertiary text-text px-2 py-1.5'
const button='px-3 py-1.5 rounded border border-border bg-button hover:bg-buttonHover disabled:opacity-40'
const empty={favorite:0,rating:0,description:''}
const keyFor=tag=>normalizeTagText(tag).trim()

// A single compact editor avoids thousands of editable controls in a tag
// table. Saved preferences remain visible and known tags are suggestions,
// not a requirement (a catalog tag can disappear temporarily).
export default function TagPreferences({initialTag = null}) {
  const [rows,setRows]=useState([])
  const [known,setKnown]=useState([])
  const [tag,setTag]=useState(initialTag||'')
  const [draft,setDraft]=useState(empty)
  const [busy,setBusy]=useState(false)
  const [loading,setLoading]=useState(true)
  const [message,setMessage]=useState('')
  const key=keyFor(tag)
  const saved=rows.find(row=>row.tag===key)
  const dirty=draft.favorite!==(saved?.favorite||0) || draft.rating!==(saved?.rating||0) || draft.description!==(saved?.description||'')
  const suggestions=useMemo(()=>[...new Set([...rows.map(row=>row.tag),...known.map(keyFor)])]
    .filter(value=>value && value.includes(key)).slice(0,100),[rows,known,key])

  useEffect(()=>{
    let active=true
    window.electronAPI.getTagPreferences().then(result=>{
      if(active){setRows(result);if(initialTag)setDraft(result.find(row=>row.tag===keyFor(initialTag))||empty)}
    })
      .catch(error=>{if(active)setMessage(error.message)})
      .finally(()=>{if(active)setLoading(false)})
    if(!initialTag) window.electronAPI.getKnownTags().then(result=>{if(active)setKnown(result)}).catch(()=>{})
    return ()=>{active=false}
  },[initialTag])

  // Selecting another tag loads that tag's saved values, not a previous
  // tag's draft. Normalized spelling variants share the same row.
  const choose=value=>{
    setTag(value)
    if(keyFor(value)!==key) setDraft(rows.find(row=>row.tag===keyFor(value))||empty)
    setMessage('')
  }

  // Publish only deliberate edits, rather than rescore during slider changes.
  const save=async clear=>{
    setBusy(true)
    try {
      const result=await window.electronAPI.saveTagPreference({tag:key,...(clear?empty:draft)})
      if(!result?.success)throw Error(result?.error||'Could not save tag preference')
      setRows(result.rows);setTag(key);setDraft(result.rows.find(row=>row.tag===key)||empty)
      setMessage(clear?'Preference cleared.':'Tag preference saved.')
    } catch(error){setMessage(error.message)}
    finally{setBusy(false)}
  }

  return <section aria-label="Personal tag preferences" className="space-y-3 text-text">
    <p className="text-muted text-sm">Favorite and rate tags globally. Positive ratings boost recommendations, negative ratings lower them, and zero is neutral. A favorite adds a bonus unless you explicitly rate the tag negatively. These preferences never hide a title and do not affect Related Titles.</p>
    {!initialTag&&<label className="block">Tag
      <input aria-label="Tag" list="known-preference-tags" value={tag} disabled={busy||loading} maxLength={200}
        placeholder="Search or enter a tag" className={input+' block w-full'} onChange={event=>choose(event.target.value)}/>
      <datalist id="known-preference-tags">{suggestions.map(value=><option key={value} value={value}/>)}</datalist>
    </label>}
    <fieldset disabled={!key||key.includes(',')||busy||loading} className="space-y-3 disabled:opacity-50">
      <label className="flex items-center gap-2"><input type="checkbox" checked={!!draft.favorite} onChange={event=>setDraft(old=>({...old,favorite:Number(event.target.checked)}))}/>Favorite tag</label>
      <label className="flex items-center gap-2">Personal tag rating
        <select aria-label="Personal tag rating" className={input} value={draft.rating} onChange={event=>setDraft(old=>({...old,rating:Number(event.target.value)}))}>
          {Array.from({length:11},(_,i)=>i-5).map(value=><option key={value} value={value}>{value===0?'0 – Neutral':value>0?'+'+value:value}</option>)}
        </select>
      </label>
      <label className="block">Description / note (optional)
        <textarea aria-label="Tag description" maxLength={1000} rows={3} value={draft.description} className={input+' block w-full resize-y'} onChange={event=>setDraft(old=>({...old,description:event.target.value}))}/>
      </label>
      <div className="flex gap-2">
        <button className={button} disabled={!dirty} onClick={()=>save(false)}>Save tag preference</button>
        <button className={button} disabled={!saved} onClick={()=>save(true)}>Clear tag preference</button>
      </div>
    </fieldset>
    {message&&<p role="status" className="text-sm">{message}</p>}
    {!initialTag&&<>
    <h3 className="font-semibold">Saved tag preferences ({rows.length})</h3>
    {!rows.length&&<p className="text-muted text-sm">No preferences saved yet.</p>}
    <div className="max-h-60 overflow-y-auto space-y-1">
      {rows.map(row=><button key={row.tag} type="button" disabled={busy} title={row.description||undefined}
        aria-label={'Edit '+row.tag} aria-pressed={row.tag===key} className={button+' w-full flex justify-between gap-3 text-left'} onClick={()=>choose(row.tag)}>
        <span className="truncate">{row.favorite?'★ ':''}{row.tag}</span>
        <span className="shrink-0 text-muted">{row.rating>0?'+'+row.rating:row.rating===0?'Neutral':row.rating}{row.description?' · note':''}</span>
      </button>)}
    </div>
    </>}
  </section>
}
