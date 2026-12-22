import { useState } from 'react'

const inputClass = 'w-full rounded border border-border bg-primary p-2'
const options = [
  ['automatic', 'Automatic (existing behavior)'],
  ['native', 'Native Linux'],
  ['wine', 'Wine'],
  ['proton', 'Proton (umu-launcher)'],
]

export default function LinuxLaunchOptions({ recordId }) {
  const [draft, setDraft] = useState(null)
  const [status, setStatus] = useState('')
  const [saving, setSaving] = useState(false)
  const set = (key, value) => {
    setDraft(current => ({ ...current, [key]: value }))
    setStatus('')
  }
  const open = async (event) => {
    if (!event.currentTarget.open || draft) return
    try {
      setDraft(await window.electronAPI.getLinuxLaunchProfile(recordId))
      setStatus('')
    } catch (err) {
      setStatus(err.message)
    }
  }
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
    <details className="mx-6 mt-3 rounded border border-border bg-secondary px-4 py-3" onToggle={open}>
      <summary className="cursor-pointer font-semibold">Linux launch options</summary>
      {!draft ? <p role="status">{status || 'Loading launch options…'}</p> : (
        <form className="mt-3 grid max-w-xl gap-3" onSubmit={save}>
          <label className="grid gap-1">
            Runner
            <select className={inputClass} value={draft.runner} onChange={event => set('runner', event.target.value)}>
              {options.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </select>
          </label>
          {draft.runner === 'wine' && field('wine', 'Wine executable', 'Blank uses system Wine')}
          {draft.runner === 'proton' && field('proton', 'Installed Proton folder', '/home/you/.steam/root/compatibilitytools.d/GE-Proton…')}
          {['wine', 'proton'].includes(draft.runner) && field('prefix', 'Wine prefix folder', 'Blank uses a persistent Atlas folder for this title and runner')}
          {draft.runner !== 'automatic' && <>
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
    </details>
  )
}
