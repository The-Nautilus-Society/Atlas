import { useEffect, useState } from 'react'
import TagPreferences from './TagPreferences.jsx'
import { builtInRecommendationPresets, recommendationFields, readRecommendationPresets, presetMode, presetsForMode } from '../../utils/recommendationPresets.js'

const groups = [['seed','Learn from your library'],['match','Similarity'],['signal','Other signals'],['play','Play queue priorities'],['cleanup','Cleanup review priorities'],['update','Update queue priority (higher sorts first; zero disables)']]
const button = 'px-3 py-1.5 rounded border border-border bg-button hover:bg-buttonHover disabled:opacity-40'
const input = 'rounded border border-border bg-tertiary text-text px-2 py-1.5'

export default function Recommendations() {
  const [showTags,setShowTags]=useState(false)
  const [presets,setPresets] = useState(builtInRecommendationPresets)
  const [selected,setSelected] = useState('balanced')
  const [draft,setDraft] = useState(builtInRecommendationPresets[0].weights)
  const [name,setName] = useState('')
  const [busy,setBusy] = useState(false)
  const [message,setMessage] = useState('')
  const current = presets.find(preset => preset.id === selected) || presets[0]
  const factory = builtInRecommendationPresets.find(preset => preset.id === selected)
  const dirty = JSON.stringify(draft) !== JSON.stringify(current.weights)

  useEffect(() => {
    let active = true
    window.electronAPI.getConfig().then(config => {
      if (!active) return
      const loaded = readRecommendationPresets(config?.Recommendations?.presets)
      setPresets(loaded)
      setDraft(loaded[0].weights)
    }).catch(error => { if (active) setMessage(error.message) })
    return () => { active = false }
  }, [])

  // Only explicit saves publish preferences and invalidate the score cache,
  // not each slider/number edit while the user is experimenting.
  const save = async (next,id) => {
    setBusy(true)
    setMessage('')
    try {
      const result = await window.electronAPI.saveRecommendationPresets(next)
      if (!result?.success) throw new Error(result?.error || 'Could not save presets')
      const saved = readRecommendationPresets(result.presets)
      setPresets(saved)
      const picked = saved.find(preset => preset.id === id) || saved[0]
      setSelected(picked.id)
      setDraft(picked.weights)
      setName('')
      setMessage('Saved. The next Recommended sort uses these weights.')
    } catch (error) {
      setMessage(error.message)
    } finally { setBusy(false) }
  }

  return <div className="space-y-4 text-text">
    <p className="text-muted">Tune Recommended Browse, Discovery, Play, Cleanup and Update queues. Discovery still excludes acquired and wishlisted titles. Play focuses on unfinished installed titles; Cleanup only ranks candidates for manual review. Related Titles keeps its own similarity ranking.</p>
    <div className="flex gap-2">
      <button className={button+(!showTags?" border-accent bg-selected":"")} aria-pressed={!showTags} onClick={()=>setShowTags(false)}>Weight presets</button>
      <button className={button+(showTags?" border-accent bg-selected":"")} aria-pressed={showTags} onClick={()=>setShowTags(true)}>Tag preferences</button>
    </div>
    {showTags ? <TagPreferences/> : <>
    <label className="flex items-center gap-3">Weight preset
      <select aria-label="Weight preset" className={input+' flex-1'} value={selected} disabled={busy} onChange={event=>{
        const next=presets.find(preset=>preset.id===event.target.value)
        setSelected(next.id); setDraft(next.weights); setMessage('')
      }}>
        {[['discovery','Discovery / Browse'],['play','Play Queue'],['cleanup','Cleanup Review'],['update','Update Queue']].map(([mode,label])=><optgroup key={mode} label={label}>{presetsForMode(presets,mode).map(preset=><option key={preset.id} value={preset.id}>{preset.name}</option>)}</optgroup>)}
      </select>
    </label>
    {current.description && <p className="text-muted">{current.description}</p>}
    {groups.filter(([id])=>recommendationFields.some(field=>field.group===id && (field.mode || 'discovery')===presetMode(current))).map(([id,label])=><section key={id} className="border border-border rounded p-3 space-y-2">
      <h3 className="font-semibold">{label}</h3>
      {recommendationFields.filter(field=>field.group===id).map(field=><label key={field.key} className="grid grid-cols-[minmax(0,1fr)_5rem] items-center gap-3">
        <span><span className="font-medium">{field.label}</span><span className="block text-xs text-muted">{field.description}</span></span>
        <input type="number" aria-label={field.label} className={input+' w-full'} min={0} max={field.max} step={field.step}
          value={draft[field.key]} disabled={busy} onChange={event=>{
            const value=Number(event.target.value)
            if (Number.isFinite(value)) setDraft(old=>({...old,[field.key]:Math.max(0,Math.min(field.max,value))}))
          }}/>
      </label>)}
    </section>)}
    <div className="flex gap-2 flex-wrap">
      <button className={button} disabled={busy||!dirty} onClick={()=>save(presets.map(preset=>preset.id===selected ? {...preset,weights:draft}:preset),selected)}>Save changes</button>
      <button className={button} disabled={busy} onClick={()=>setDraft((factory || presetsForMode(builtInRecommendationPresets,presetMode(current))[0]).weights)}>Reset to default</button>
      {!factory && <button className={button} disabled={busy} onClick={()=>save(presets.filter(preset=>preset.id!==selected),presetsForMode(builtInRecommendationPresets,presetMode(current))[0].id)}>Delete preset</button>}
    </div>
    <div className="flex gap-2 items-center">
      <input aria-label="New preset name" placeholder="Name your preset" maxLength={40} className={input+' flex-1 min-w-0'} value={name} onChange={event=>setName(event.target.value)}/>
      <button className={button} disabled={busy||!name.trim()||presets.length>=builtInRecommendationPresets.length+12||presets.some(preset=>preset.name.toLowerCase()===name.trim().toLowerCase())}
        onClick={()=>{
          const id='custom-'+Date.now()+'-'+presets.length
          save([...presets,{id,name:name.trim(),mode:presetMode(current),weights:draft}],id)
        }}>Save as preset</button>
    </div>
    {message && <p role="status" className="text-sm">{message}</p>}
    </>}
  </div>
}
