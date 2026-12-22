import { useEffect, useState } from 'react'
import LinuxRunnerField from '../detail/LinuxRunnerField.jsx'

const inputClass = 'w-full rounded border border-border bg-primary p-2'

export default function LinuxLaunchDefaults() {
  const [draft, setDraft] = useState(null)
  const [versions, setVersions] = useState({ wine: [], proton: [], errors: [] })
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    window.electronAPI.getLinuxLaunchDefaults().then(result => {
      if (active) { setDraft(result.defaults); setVersions(result.versions) }
    }, error => { if (active) setStatus(error.message) })
    return () => { active = false }
  }, [])
  const set = (key, value) => {
    setDraft(old => ({ ...old, [key]: value }))
    if (key === 'wineRoot' || key === 'protonRoot') setVersions(old => ({ ...old, [key === 'wineRoot' ? 'wine' : 'proton']: [] }))
    setStatus('')
  }
  const refresh = async (save) => {
    setBusy(true)
    try {
      const result = save
        ? await window.electronAPI.saveLinuxLaunchDefaults(draft)
        : await window.electronAPI.getLinuxLaunchDefaults(draft)
      if (save) setDraft(result.defaults)
      setVersions(result.versions)
      setStatus(save ? 'Linux launch defaults saved.' : 'Runner folders refreshed.')
    } catch (error) { setStatus(error.message) }
    finally { setBusy(false) }
  }
  const folder = (key, name, placeholder) => (
    <div className="grid gap-1">
      <label className="grid gap-1">
        {name}
        <input className={inputClass} value={draft[key]} placeholder={placeholder} onChange={event => set(key, event.target.value)} />
      </label>
      <button type="button" className="justify-self-start bg-button hover:bg-buttonHover px-3 py-1 rounded"
        onClick={async () => {
          try { const selected = await window.electronAPI.selectDirectory(); if (selected) set(key, selected) }
          catch (error) { setStatus(error.message) }
        }}>Browse {name.toLowerCase()}</button>
    </div>
  )
  return (
    <section className="border border-border bg-secondary rounded p-4 mb-5 grid gap-3">
      <h2 className="text-lg font-bold">Linux launch defaults</h2>
      <p className="text-sm">Apply a default runner to Windows games without a per-game profile or emulator mapping. Linux-native games and existing mappings are unaffected.</p>
      {!draft ? <p role="status">{status || 'Loading defaults…'}</p> : (
        <form className="grid gap-3" onSubmit={event => { event.preventDefault(); refresh(true) }}>
          <fieldset disabled={busy} className="grid gap-3">
            {folder('prefixRoot', 'Managed prefix folder', 'Blank keeps Atlas’s existing prefix location')}
            <p className="text-sm">Existing managed prefixes stay where they were created. New ones use this folder, separated by title and runner.</p>
            {folder('wineRoot', 'Wine versions folder', 'Folder containing installed Wine builds')}
            {folder('protonRoot', 'Proton versions folder', 'Folder containing installed Proton builds')}
            <button className="justify-self-start bg-button hover:bg-buttonHover px-3 py-2 rounded" type="button" onClick={() => refresh(false)}>Refresh versions</button>
            {versions.errors?.map(error => <p role="alert" className="text-danger" key={error}>{error}</p>)}
            <label className="grid gap-1">
              Default runner
              <select className={inputClass} value={draft.runner} onChange={event => set('runner', event.target.value)}>
                <option value="automatic">Automatic (existing behavior)</option>
                <option value="wine">Wine</option>
                <option value="proton">Proton (umu-launcher)</option>
              </select>
            </label>
            <LinuxRunnerField runner="wine" value={draft.wine} versions={versions.wine} onChange={value => set('wine', value)} />
            <LinuxRunnerField runner="proton" value={draft.proton} versions={versions.proton} onChange={value => set('proton', value)} />
            <button type="submit" className="justify-self-start bg-accent hover:bg-accentHover px-4 py-2 rounded">Save Linux defaults</button>
            <p role="status">{status}</p>
          </fieldset>
        </form>
      )}
    </section>
  )
}
