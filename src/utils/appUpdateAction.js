// These buttons are explicit restart consent. A check or download-only
// action must never use the install IPC.
export function appUpdateInstallLabel(status, isWindows) {
  // Keep platform detection inside the function body. The production build's
  // optional-chain lowering in a default parameter emitted an undefined
  // temporary variable, which crashed the entire Settings renderer.
  if (isWindows === undefined) {
    const api = typeof window !== 'undefined' && window.electronAPI
    isWindows = Boolean(api && typeof api.isWindows === 'function' && api.isWindows())
  }
  if (status === 'downloaded') return isWindows ? 'Back up & restart' : 'Install and restart'
  return isWindows ? 'Download, back up & restart' : 'Download and restart'
}
