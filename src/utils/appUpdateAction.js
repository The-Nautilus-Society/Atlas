// These buttons are explicit restart consent. A check or download-only
// action must never use the install IPC.
export function appUpdateInstallLabel(status, isWindows = window.electronAPI?.isWindows?.()) {
  if (status === 'downloaded') return isWindows ? 'Back up & restart' : 'Install and restart'
  return isWindows ? 'Download, back up & restart' : 'Download and restart'
}
