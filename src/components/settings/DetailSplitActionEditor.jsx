import { useState } from 'react'
import DetailSplitAction from '../detail/page/DetailSplitAction.jsx'
import { SPLIT_ACTION_PRESETS, SPLIT_ACTION_LABELS, SPLIT_ACTION_NUMBERS, SPLIT_ACTION_COLORS, SPLIT_ACTION_FLAGS, normalizeSplitAction, splitDropdownStyle } from '../../theme/detailSplitAction.js'

const buttonClass = 'rounded border border-border bg-button px-2 py-1.5 text-xs hover:bg-buttonHover'
const sameSettings = (a, b) => Object.keys(a).every(key => a[key] === b[key])

export default function DetailSplitActionEditor({ settings, savedPresets, onChange, onPresetsChange }) {
  const [previewStatus, setPreviewStatus] = useState('idle')
  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const [jsonDraft, setJsonDraft] = useState(null)
  const json = JSON.stringify({ detailSplitAction: settings }, null, 2)
  const update = (key, value) => { setJsonDraft(null); onChange({ ...settings, [key]: value }) }
  const choose = value => { setJsonDraft(null); onChange({ ...value }); setMessage('') }
  const presetName = name.trim()
  const existing = savedPresets.some(preset => preset.name === presetName)
  const save = () => {
    if (!presetName) return
    onPresetsChange([...savedPresets.filter(preset => preset.name !== presetName), { name: presetName, settings: { ...settings } }])
    setMessage('Preset added to the theme draft. Save the theme to keep it.')
  }
  return <section className="space-y-4">
    <div className="sticky top-0 z-10 space-y-2 border border-border bg-primary p-3">
      <h2 className="font-semibold text-sm">Play / Update preview</h2>
      <div className="flex flex-wrap items-center gap-1">
        <DetailSplitAction settings={settings} playStatus={previewStatus} onPlay={() => setMessage('Play selected (preview only).')} onUpdate={() => setMessage('Update selected (preview only).')} />
        <button type="button" aria-label="Preview version dropdown" className="h-9 w-[30px] rounded-buttonTheme"
          style={splitDropdownStyle(settings)}
          onClick={() => setMessage('Version picker selected (preview only).')}><i className="fas fa-caret-down" aria-hidden="true" /></button>
      </div>
      <div className="flex gap-1.5">
        {[['idle','Play + Update'], ['running','Running + Update'], ['launching','Launching + Update']].map(([state, label]) => <button key={state} type="button" aria-pressed={previewStatus === state} className={buttonClass} onClick={() => setPreviewStatus(state)}>{label}</button>)}
      </div>
      <p className="text-xs text-muted">Move across the control and off it to test the animation. No title will launch.</p>
      <span className="block text-xs text-muted" role="status">{message}</span>
    </div>
    <div>
      <h3 className="text-sm font-semibold mb-2">Built-in presets</h3>
      <div className="flex flex-wrap gap-1.5">
        {Object.entries(SPLIT_ACTION_LABELS).map(([key, label]) => <button type="button" key={key}
          className={buttonClass + (sameSettings(SPLIT_ACTION_PRESETS[key], settings) ? ' !bg-selected !border-accent' : '')}
          aria-pressed={sameSettings(SPLIT_ACTION_PRESETS[key], settings)}
          onClick={() => choose(SPLIT_ACTION_PRESETS[key])}>{label}{key === 'verticalSpring' ? ' (default)' : ''}</button>)}
      </div>
    </div>
    <div>
      <h3 className="text-sm font-semibold mb-2">Your presets</h3>
      <p className="text-xs text-muted mb-2">Name and save as many designs as you like inside this theme. The normal theme save includes these presets and the active design.</p>
      <div className="flex gap-2 mb-2">
        <input type="text" value={name} maxLength={80} onChange={event => setName(event.target.value)}
          aria-label="Preset name" placeholder="Preset name" className="min-w-0 flex-1 bg-secondary border border-border rounded px-2 py-1 text-sm" />
        <button type="button" disabled={!presetName} onClick={save} className={buttonClass + ' disabled:opacity-50'}>{existing ? 'Update preset' : 'Save preset'}</button>
      </div>
      <div className="flex flex-wrap gap-2">
        {savedPresets.map(preset => <span key={preset.name} className="inline-flex items-center rounded border border-border bg-secondary">
          <button className="px-2 py-1.5 text-xs hover:text-accent" type="button" aria-pressed={sameSettings(preset.settings, settings)}
            onClick={() => { choose(preset.settings); setName(preset.name) }}>{preset.name}</button>
          <button className="px-2 py-1.5 text-xs text-muted hover:text-danger" type="button" aria-label={'Remove preset ' + preset.name}
            onClick={() => onPresetsChange(savedPresets.filter(item => item.name !== preset.name))}>×</button>
        </span>)}
      </div>
    </div>
    <div className="border-t border-border pt-3">
      <h3 className="font-semibold text-sm mb-2">Colors</h3>
      <label className="flex gap-2 items-center text-xs mb-2">
        <input type="checkbox" checked={settings.dropdownUseThemeAccent} onChange={event => update('dropdownUseThemeAccent', event.target.checked)} />Use theme accent for version dropdown
      </label>
      <label className="flex gap-2 items-center text-xs mb-2">
        <input type="checkbox" checked={settings.seamUseThemeBackground} onChange={event => update('seamUseThemeBackground', event.target.checked)} />Match divider to theme background
      </label>
      <div className="flex flex-wrap gap-3">
        {SPLIT_ACTION_COLORS.map(([key, label]) => <label key={key} className="flex items-center gap-2 text-xs">
          <input type="color" aria-label={label} value={settings[key]} disabled={(settings.dropdownUseThemeAccent && (key === 'dropdownColor' || key === 'dropdownTextColor')) || (settings.seamUseThemeBackground && key === 'seamColor')} onChange={event => update(key, event.target.value)} />{label}
        </label>)}
      </div>
    </div>
    <div className="border-t border-border pt-3 grid grid-cols-1 lg:grid-cols-2 gap-x-4 gap-y-3">
      {SPLIT_ACTION_NUMBERS.map(([key, label, description, min, max, step, unit]) => <label key={key} className="space-y-1 text-xs">
        <span className="flex justify-between gap-2"><span>{label}</span><output className="text-accent tabular-nums">{settings[key]}{unit}</output></span>
        <span className="block text-[10px] text-muted">{description}</span>
        <input type="range" aria-label={label} className="w-full accent-accent" value={settings[key]} min={min} max={max} step={step}
          onChange={event => update(key, Number(event.target.value))} />
      </label>)}
    </div>
    <div className="space-y-2">
      {SPLIT_ACTION_FLAGS.filter(([key]) => !['dropdownUseThemeAccent', 'seamUseThemeBackground'].includes(key)).map(([key, label]) => <label key={key} className="flex gap-2 items-center text-xs">
        <input type="checkbox" checked={settings[key]} onChange={event => update(key, event.target.checked)} />{label}
      </label>)}
    </div>
    <details className="border-t border-border pt-3">
      <summary className="cursor-pointer text-sm">Copy or import split-button configuration</summary>
      <textarea value={jsonDraft ?? json} onChange={event => setJsonDraft(event.target.value)} aria-label="Split-button JSON"
        className="mt-2 min-h-48 w-full bg-secondary border border-border rounded p-2 font-mono text-xs" spellCheck={false} />
      <div className="flex gap-2">
        <button className={buttonClass} type="button" onClick={async () => {
          try { await navigator.clipboard.writeText(json); setMessage('Copied current settings.') }
          catch { setMessage('Clipboard unavailable. Select and copy the JSON manually.') }
        }}>Copy current settings</button>
        <button className={buttonClass} type="button" onClick={() => {
          try {
            const parsed = JSON.parse(jsonDraft ?? json), value = parsed?.detailSplitAction ?? parsed
            if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).some(key => Object.hasOwn(settings, key))) throw new Error('No split-button settings found.')
            choose(normalizeSplitAction(value)); setMessage('Imported split-button settings.')
          } catch (error) { setMessage('Could not import: ' + error.message) }
        }}>Apply pasted settings</button>
      </div>
    </details>
  </section>
}
