import { useEffect, useState } from 'react'
import { useEscapeKey } from '../../hooks/useEscapeKey.js'
import LinuxRunnerField from './LinuxRunnerField.jsx'

const inputClass = 'w-full rounded border border-border bg-primary p-2'
const options = [
  ['default', 'Use global default'],
  ['automatic', 'Automatic (existing behavior)'],
  ['native', 'Native Linux'],
  ['wine', 'Wine'],
  ['proton', 'Proton (umu-launcher)'],
]

export default function LinuxLaunchOptions({ recordId, onClose }) {
  const [draft, setDraft] = useState(null)
  const [global, setGlobal] = useState(null)
  const [status, setStatus] = useState('')
  const [saving, setSaving] = useState(false)
  const set = (key, value) => {
    setDraft(current => ({ ...current, [key]: value }))
    setStatus('')
  }
  useEscapeKey(() => { if (!saving) onClose() })
  useEffect(() => {
    let cancelled = false
    window.electronAPI.getLinuxLaunchDefaults?.().then(result => { if (!cancelled) setGlobal(result) }, err => { if (!cancelled) setStatus(err.message) })
    window.electronAPI.getLinuxLaunchProfile(recordId).then(profile => {
      if (!cancelled) setDraft(profile)
    }, err => {
      if (!cancelled) setStatus(err.message)
    })
    return () => { cancelled = true }
  }, [recordId])
  const save = async (event) => {
    event.preventDefault()
    setSaving(true)
    try {
      setDraft(await window.electronAPI.saveLinuxLaunchProfile(recordId, draft))
      setStatus('Launch options saved.')
    } catch (err) {
      setStatus(err.message)
    } finally {
      setSaving(false)
    }
  }
  const field = (key, label, placeholder) => (
    <label className="grid gap-1">
      {label}
      <input className={inputClass} value={draft[key]} placeholder={placeholder} onChange={event => set(key, event.target.value)} />
    </label>
  )
  return (
    <div className="fixed inset-0 z-[1600] bg-black/60 flex items-center justify-center p-4"
      onClick={event => { if (!saving && event.target === event.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-label="Linux launch options"
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-lg border border-border bg-secondary p-4 shadow-2xl">
        <div className="flex items-center justify-between gap-4 border-b border-border pb-3 mb-3">
          <h2 className="font-semibold">Linux launch options</h2>
          <button type="button" className="px-3 py-1 rounded bg-button hover:bg-buttonHover" onClick={onClose} disabled={saving} autoFocus>Close</button>
        </div>
        {!draft ? <p role="status">{status || 'Loading launch options…'}</p> : (
          <form className="mt-3 grid max-w-xl gap-3" onSubmit={save}>
            <label className="grid gap-1">
              Runner
              <select className={inputClass} value={draft.runner} onChange={event => set('runner', event.target.value)}>
                {options.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
              </select>
            </label>
            {draft.runner === 'default' && <p className="text-sm">Uses the Windows-game default from Settings → Emulators{global?.defaults ? ' (' + global.defaults.runner + ')' : ''}. Existing emulator mappings and native launches remain unchanged.</p>}
            {['wine', 'proton'].includes(draft.runner) && <LinuxRunnerField runner={draft.runner} value={draft[draft.runner]} versions={global?.versions?.[draft.runner]} inherited onChange={value => set(draft.runner, value)} />}
            {['wine', 'proton'].includes(draft.runner) && field('prefix', 'Wine prefix folder', 'Blank uses the persistent managed prefix in Settings → Emulators')}
            {!['automatic', 'default'].includes(draft.runner) && <>
              {field('args', 'Game arguments', 'Quote arguments containing spaces')}
              {field('cwd', 'Working directory', 'Blank uses the executable’s folder')}
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={draft.gamescope} onChange={event => set('gamescope', event.target.checked)} />
                Use Gamescope when installed
              </label>
            </>}
            <div className="flex items-center gap-3">
              <button className="rounded border border-border bg-primary px-3 py-2 hover:bg-selected" type="submit" disabled={saving}>
                Save launch options
              </button>
              <span role="status">{status}</span>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
