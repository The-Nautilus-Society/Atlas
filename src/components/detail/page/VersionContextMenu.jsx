import ContextMenu from '../../ui/ContextMenu.jsx'
import { PLAYSTATE_OPTIONS } from '../../../utils/playstates.js'

export function versionHasSteam(version, getSteamAppId) {
  return Boolean(getSteamAppId ? getSteamAppId(version) : version.source === 'steam' && (version.source_app_id || version.sourceAppId))
}

export function VersionSteamBadge({ version, getSteamAppId, onOpenSteam }) {
  if (!versionHasSteam(version, getSteamAppId)) return null
  const label = `Open ${version.version || 'this version'} in Steam`
  return <button type="button" disabled={!onOpenSteam} title={label} aria-label={label}
    className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted hover:bg-secondary"
    onClick={event => { event.stopPropagation(); onOpenSteam?.(version) }}>
    <i className="fab fa-steam" aria-hidden="true" /> Steam
  </button>
}

export default function VersionContextMenu({ version, point, onClose, getSteamAppId, onOpenSteam,
  onOpenFolder, onVersionProperties, onUninstallSteam, onSetPlaystate, onLeavePicker }) {
  const steam = versionHasSteam(version, getSteamAppId)
  const installed = version.isInstalled !== false
  const items = []
  if (steam && onOpenSteam) items.push({ label: 'Open Steam library page', icon: 'fab fa-steam', onSelect: () => onOpenSteam(version) })
  if (version.game_path && onOpenFolder) items.push({ label: 'Open Folder', icon: 'fa-folder-open', disabled: !installed, onSelect: () => onOpenFolder(version) })
  if (onSetPlaystate && version.version_id) items.push({ label: 'Set playstate', icon: 'fa-flag', submenu: [
    ...PLAYSTATE_OPTIONS.map(opt => ({ label: opt.label, icon: opt.icon, onSelect: () => onSetPlaystate(version, opt.value) })),
    { label: 'Clear playstate', onSelect: () => onSetPlaystate(version, null) },
  ] })
  if (onVersionProperties) items.push({ label: 'Version properties', icon: 'fa-sliders', onSelect: () => { onLeavePicker?.(); onVersionProperties(version) } })
  if (steam && onUninstallSteam) items.push({ label: 'Uninstall from Steam…', icon: 'fa-trash', danger: true, disabled: !installed,
    onSelect: () => { onLeavePicker?.(); onUninstallSteam(version) } })
  return <ContextMenu open x={point.x} y={point.y} items={items} onClose={onClose} />
}
