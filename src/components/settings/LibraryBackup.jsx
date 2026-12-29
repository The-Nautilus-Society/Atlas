import { useCallback, useEffect, useState } from 'react'

const actionClass = 'px-3 py-2 bg-secondary hover:bg-accent text-text rounded-buttonTheme disabled:opacity-50'
const bytes = n => n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(2) + ' GiB' : (n / 1024 ** 2).toFixed(2) + ' MiB'
const date = value => new Date(value).toLocaleString()

export default function LibraryBackup() {
  const [state, setState] = useState(null)
  const [keep, setKeep] = useState('5')
  const [instructions, setInstructions] = useState(false)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const refresh = useCallback(async () => {
    try {
      const result = await window.electronAPI?.getLibraryBackups?.()
      if (!result) return
      if (!result.success) throw Error(result.error || 'Could not list backups')
      setState(result)
      setKeep(String(result.keep ?? 5))
    } catch (err) { setError(err.message) }
  }, [])
  useEffect(() => { refresh() }, [refresh])
  const run = async (name, action, onSuccess) => {
    setBusy(name)
    setError('')
    setMessage('')
    try {
      const result = await action()
      if (!result?.success) throw Error(result?.error || 'Operation failed')
      onSuccess?.(result)
    } catch (err) { setError(err.message) }
    finally { setBusy('') }
  }
  return (
    <section className="border border-border rounded p-4 space-y-3">
      <h2 className="text-base font-semibold">Library database backup</h2>
      <p className="text-sm text-muted max-w-2xl">Private 7z backup of the database and configuration. Games, saves, artwork, separate account credentials and theme templates are not included. By default, the five latest managed backups are retained.</p>
      <div className="text-sm space-y-1">
        <div>Backup folder: <span className="text-muted break-all">{state?.folder || 'Loading…'}</span></div>
        <div>Latest completed backup file: <span className="text-muted">{state?.archives?.length ? date(state.archives[0].createdAt) : 'None found'}</span></div>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className="px-3 py-2 bg-accent hover:bg-accentHover text-white rounded-buttonTheme disabled:opacity-50" disabled={!state?.command || !!busy || state.pending || state.restorePending || !!state.pendingError} onClick={() => setInstructions(v => !v)}>Backup now (restart required)</button>
        <button className={actionClass} disabled={!state || !!busy} onClick={() => run('folder', () => window.electronAPI.openLibraryBackupFolder())}>Open backup folder</button>
        <button className={actionClass} disabled={!state?.command || !window.electronAPI?.prepareLibraryRestore || !!busy || state.pending || state.restorePending} onClick={() => run('restore', () => window.electronAPI.prepareLibraryRestore(), result => {
          if (result.cleanupWarning) setMessage(result.cleanupWarning)
          if (!result.canceled) { setState(previous => ({ ...previous, restorePending: true })); setMessage('Restore scheduled from Atlas ' + result.manifest.version + ' (' + date(result.manifest.createdAt) + '). Your current database has not been replaced yet.') }
        })}>{busy === 'restore' ? 'Verifying restore…' : 'Restore database from archive…'}</button>
        <button className={actionClass} disabled={!!busy} onClick={() => { setError(''); refresh() }}>Refresh history</button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor="backup-keep">Database backups to retain</label>
        <input id="backup-keep" type="number" min="0" max="1000" step="1" value={keep} disabled={!state || !!busy} onChange={event => setKeep(event.target.value)} className="bg-secondary border border-border rounded p-2 w-24" />
        <button className={actionClass} disabled={!state || !!busy || keep === '' || !Number.isInteger(Number(keep)) || Number(keep) < 0 || Number(keep) > 1000} onClick={() => run('retention', () => window.electronAPI.setLibraryBackupRetention(Number(keep)), () => setMessage('Retention saved. Applies after the next verified backup.'))}>Save retention</button>
        <span className="text-muted">0 = keep all. Only Atlas-managed verified archives are removed after a successful new backup.</span>
      </div>
      {state?.pending && <div className="border border-border bg-secondary rounded p-3 text-sm space-y-2"><p>Backup pending for the next startup. Finish active jobs, save changes, close Atlas normally, then open it again. No backup will run in this session.</p><button className={actionClass} disabled={!!busy} onClick={() => run('cancel', () => window.electronAPI.cancelLibraryBackupRequest(), () => { setState(previous => ({ ...previous, pending: false })); setMessage('Pending backup canceled.') })}>Cancel pending backup</button></div>}
      {state?.restorePending && <div className="border border-border bg-secondary rounded p-3 text-sm space-y-2"><p>Restore pending for the next startup. Finish active jobs, close Atlas normally, then open it. Atlas will first back up your current database and verify the rollback archive. Current configuration will be preserved.</p><button className={actionClass} disabled={!!busy} onClick={() => run('cancel-restore', () => window.electronAPI.cancelLibraryRestoreRequest(), result => { setState(previous => ({ ...previous, restorePending: false })); setMessage(result.cleanupWarning || 'Pending restore canceled.') })}>Cancel pending restore</button></div>}
      {state?.pendingError && <p role="alert" className="text-sm text-danger">{state.pendingError}</p>}
      {instructions && !state?.pending && (
        <div className="border border-border bg-secondary rounded p-3 text-sm space-y-2">
          <h3 className="font-semibold">Restart in offline backup mode</h3>
          <p>Finish any imports, scans, downloads, extraction and installation jobs. Save your changes, close Atlas normally, then open it again. This schedules exactly one offline backup for the next startup; Atlas will not quit or restart itself.</p>
          <button className={actionClass} disabled={!!busy} onClick={() => run('request', () => window.electronAPI.requestLibraryBackup(), () => { setState(previous => ({ ...previous, pending: true })); setInstructions(false); setMessage('Backup scheduled for the next startup.') })}>Schedule backup on next start</button>
          <p>Alternatively, close Atlas and run the command below in PowerShell on Windows or a terminal on Linux/macOS. A separate maintenance window will show compression and verification progress. Start Atlas again when it finishes.</p>
          <code className="block break-all text-muted select-all">{state?.command}</code>
          <button className={actionClass} disabled={!!busy} onClick={() => run('copy', () => window.electronAPI.copyLibraryBackupCommand(), () => setMessage('Backup command copied. Close Atlas before running it.'))}>Copy backup command</button>
        </div>
      )}
      {state?.archives?.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer">Backup history ({state.archives.length})</summary>
          <p className="text-xs text-muted mt-2">Dates are taken from completed archive filenames. Restore preparation verifies archive contents again before use.</p>
          <ul className="mt-2 max-h-64 overflow-auto divide-y divide-border">
            {state.archives.map(archive => <li key={archive.name} className="py-2 break-all"><div>{date(archive.createdAt)} · {archive.version} · {bytes(archive.bytes)}</div><div className="text-xs text-muted">{archive.name}</div></li>)}
          </ul>
        </details>
      )}
      {message && <p role="status" className="text-sm break-all">{message}</p>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <p className="text-xs text-muted">Restore verifies an external archive first, then asks you to confirm the offline database replacement for next startup. Current configuration is not replaced. Imported downloads are paused and their old local download paths cleared. If the archive comes from another installation, game paths may need remapping and existing artwork may not match the imported IDs.</p>
    </section>
  )
}
