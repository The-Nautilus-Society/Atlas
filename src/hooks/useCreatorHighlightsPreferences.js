import {useEffect,useRef,useState} from 'react'

export const DEFAULT_CREATOR_HIGHLIGHTS_PREFERENCES=Object.freeze({enabled:true,columns:'auto',fit:true})

// INI reloads may return string scalars while the current renderer sees
// booleans/numbers. Keep the layout constrained to supported values.
function normalizePreferences(value={},fallback=DEFAULT_CREATOR_HIGHLIGHTS_PREFERENCES){
  const bool=(value,fallback)=>value===true||value==='true'?true:value===false||value==='false'?false:fallback
  const columns=value.columns==='auto'?'auto':[1,2,3,'1','2','3'].includes(value.columns)?Number(value.columns):fallback.columns
  return {enabled:bool(value.enabled,fallback.enabled),columns,fit:bool(value.fit,fallback.fit)}
}

// A renderer may unmount this page before the save completes. Await pending
// writes before the next creator reads the shared config; no per-title state.
let saveQueue=Promise.resolve()
export default function useCreatorHighlightsPreferences(){
  const [preferences,setPreferences]=useState(DEFAULT_CREATOR_HIGHLIGHTS_PREFERENCES)
  const [ready,setReady]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const current=useRef(DEFAULT_CREATOR_HIGHLIGHTS_PREFERENCES),committed=useRef(DEFAULT_CREATOR_HIGHLIGHTS_PREFERENCES)
  const revision=useRef(0),mounted=useRef(false)
  useEffect(()=>{
    mounted.current=true
    let cancelled=false
    saveQueue.then(()=>window.electronAPI?.getConfig?.()).then(config=>{
      if(cancelled)return
      const appearance=config?.Appearance
      const next=normalizePreferences({enabled:appearance?.creatorHighlightsEnabled,columns:appearance?.creatorHighlightsColumns,fit:appearance?.creatorHighlightsFit})
      current.current=committed.current=next
      setPreferences(next);setReady(true)
    }).catch(err=>{
      if(cancelled)return
      // An unavailable config must not silently activate a disabled panel.
      const next={...DEFAULT_CREATOR_HIGHLIGHTS_PREFERENCES,enabled:false}
      current.current=committed.current=next
      setPreferences(next);setError(err.message||'Could not load highlight preferences');setReady(true)
    })
    return()=>{cancelled=true;mounted.current=false}
  },[])

  // Supply only our own Appearance keys to the main process merge. Serialize
  // rapid edits, and keep the last confirmed value if the newest write fails.
  const savePreferences=patch=>{
    if(!ready)return Promise.resolve(false)
    const next=normalizePreferences(patch||{},current.current)
    const token=++revision.current
    current.current=next
    setPreferences(next);setBusy(true);setError('')
    const request=saveQueue.then(async()=>{
      const api=window.electronAPI
      if(typeof api?.saveSettings!=='function')throw Error('Could not save highlight preferences')
      const result=await api.saveSettings({Appearance:{
        creatorHighlightsEnabled:next.enabled,creatorHighlightsColumns:next.columns,creatorHighlightsFit:next.fit
      }})
      if(result?.success===false)throw Error(result.error||'Could not save highlight preferences')
      committed.current=next
    })
    saveQueue=request.catch(()=>{})
    return request.then(()=>true).catch(err=>{
      if(mounted.current&&token===revision.current){
        current.current=committed.current
        setPreferences(committed.current);setError(err.message||'Could not save highlight preferences')
      }
      return false
    }).finally(()=>{if(mounted.current&&token===revision.current)setBusy(false)})
  }
  return {preferences,ready,savePreferences,error,busy}
}
