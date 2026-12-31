import { appUpdateInstallLabel } from '../../utils/appUpdateAction.js'
import { releaseUrlFor } from '../../utils/releaseUrl.js'

const labels = {
  available: 'Download and restart',
  manual_required: 'Release page',
  downloaded: 'Install and restart',
  downloading: 'Downloading…',
  installing: 'Installing…',
  checking: 'Checking…',
  error: 'Retry',
  package_not_ready: 'Retry',
}

export default function AppUpdateControls({ version, notice, busy, onChangelog, onWhatsNew, onCheck, onUpdate }) {
  const { visible, status, version: updateVersion, text, percent } = notice
  const manual = status === 'manual_required'
  const offered = ['available', 'downloaded', 'downloading', 'installing', 'manual_required'].includes(status)
  const pending = ['checking', 'downloading', 'installing'].includes(status)
  const message = manual ? `Atlas ${updateVersion} · manual update`
    : status === 'available' ? `Atlas ${updateVersion} available`
    : status === 'downloaded' ? `Atlas ${updateVersion} ready`
      : status === 'downloading' && Number.isFinite(percent) ? `Downloading ${Math.round(percent)}%`
        : status === 'error' ? 'Update check failed'
          : status === 'package_not_ready' ? 'Update not ready'
            : text
  const label = ['available', 'downloaded'].includes(status) ? appUpdateInstallLabel(status) : labels[status]
  const tooltip = 'Left click: changelog / about · Right click: check for updates · Middle click: installed release'
  return (
    <div className="flex min-w-0 items-center gap-2 -webkit-app-region-no-drag">
      {visible && status && (
        <div className="flex min-w-0 items-center gap-1.5 rounded border border-accent bg-secondary px-2 py-1 text-xs text-text">
          <span role="status" className="min-w-0 truncate" title={text}>{message}</span>
          {offered && updateVersion && <button type="button" className="shrink-0 hover:underline" onClick={() => onWhatsNew(updateVersion)}>What’s New</button>}
          {label && !pending && (
            <button type="button" className="shrink-0 rounded bg-accent px-2 py-0.5 text-white disabled:opacity-50"
              disabled={busy || (manual && !updateVersion)} onClick={manual ? () => window.electronAPI?.openExternalUrl?.(releaseUrlFor(updateVersion)) : offered ? () => onUpdate(updateVersion) : onCheck}>{label}</button>
          )}
        </div>
      )}
      <button type="button" aria-label={`Atlas ${version}: open changelog`} title={tooltip} data-tour="Changelog"
        className="shrink-0 whitespace-nowrap text-xs text-text hover:text-accent hover:underline"
        onClick={onChangelog}
        onContextMenu={(event) => { event.preventDefault(); onCheck() }}
        onAuxClick={(event) => {
          if (event.button !== 1 || !version) return
          event.preventDefault()
          window.electronAPI?.openExternalUrl?.(releaseUrlFor(version))
        }}>
        Version: {version} <span className="text-amber-500">β</span>
      </button>
    </div>
  )
}
