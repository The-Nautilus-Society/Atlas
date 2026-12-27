'use strict'
const { app, ipcMain, dialog, BrowserWindow, clipboard, shell } = require('electron')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { listLibraryBackups, coldBackupCommand } = require('../backup/backupSettings')
const { setRetention } = require('../backup/retention')
const { hasPendingBackup, schedulePendingBackup, cancelPendingBackup } = require('../backup/pendingBackup')
const { getRequest, getJournal, stageLibraryRestore, scheduleLibraryRestore, cancelLibraryRestore, discardStagedLibraryRestore } = require('../backup/libraryRestore')

module.exports = function registerBackupHandlers(ctx) {
  const { dataDir } = ctx
  let restoring = false
  const requireSettings = event => {
    if (!ctx.settingsWindow || BrowserWindow.fromWebContents(event.sender) !== ctx.settingsWindow) throw Error('Use Atlas Settings to manage backups')
  }
  const handle = (name, callback) => ipcMain.handle(name, async (event, ...args) => {
    try { requireSettings(event); return await callback(event, ...args) } catch (error) { return { success: false, error: error.message } }
  })
  const command = () => coldBackupCommand({ isPackaged: app.isPackaged })
  handle('library-backup-list', async () => {
    let pending = false, pendingError = null
    try { pending = hasPendingBackup(dataDir) } catch (error) { pendingError = error.message }
    return { success: true, ...(await listLibraryBackups(dataDir)), command: command(), pending, pendingError, restorePending: !!getRequest(dataDir) }
  })
  handle('library-backup-request', () => {
    if (!app.isPackaged) throw Error('Backup mode requires the packaged Atlas executable')
    if (restoring || getRequest(dataDir) || getJournal(dataDir)) throw Error('Finish or cancel the restore before requesting a backup')
    return { success: true, pending: schedulePendingBackup(dataDir) }
  })
  handle('library-backup-cancel-request', () => {
    cancelPendingBackup(dataDir)
    return { success: true, pending: false }
  })
  handle('library-backup-set-retention', async (_event, keep) => ({ success: true, keep: await setRetention(path.join(dataDir, 'backups'), keep) }))
  handle('library-backup-copy-command', () => {
    const value = command()
    if (!value) throw Error('Backup mode requires the packaged Atlas executable')
    clipboard.writeText(value)
    return { success: true }
  })
  handle('library-backup-open-folder', async () => {
    const folder = path.join(dataDir, 'backups')
    await fsp.mkdir(folder, { recursive: true, mode: 0o700 })
    const error = await shell.openPath(folder)
    if (error) throw Error(error)
    return { success: true }
  })
  handle('library-restore-cancel-request', async () => {
    const result = await cancelLibraryRestore(dataDir)
    return { success: true, restorePending: false, ...result }
  })
  handle('library-backup-prepare-restore', async event => {
    if (!app.isPackaged) throw Error('Restore mode requires the packaged Atlas executable')
    if (restoring || hasPendingBackup(dataDir) || getRequest(dataDir) || getJournal(dataDir)) throw Error('Finish or cancel pending maintenance before starting another restore')
    restoring = true
    try {
      const window = BrowserWindow.fromWebContents(event.sender)
      const source = await dialog.showOpenDialog(window, { title: 'Choose an Atlas library backup', defaultPath: path.join(dataDir, 'backups'), filters: [{ name: 'Atlas backup', extensions: ['7z'] }], properties: ['openFile'] })
      if (source.canceled) return { success: true, canceled: true }
      const staged = await stageLibraryRestore({ dataDir, archivePath: source.filePaths[0] })
      const confirmed = await dialog.showMessageBox(window, {
        type: 'warning', message: 'Replace the Atlas database on next startup?',
        detail: `Verified source: Atlas ${staged.manifest.version} · ${staged.manifest.createdAt}\n\nYour current database will first be backed up and verified in offline maintenance mode. Only the database will be replaced; current configuration is preserved. Imported unfinished downloads will be paused and imported download file paths cleared, since the archive does not contain the downloaded files. Imported game paths may need remapping; existing artwork may not match the imported IDs. Finish any active jobs, close Atlas normally and reopen it to start the restore.`,
        buttons: ['Schedule database restore', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
      })
      if (confirmed.response !== 0) return { success: true, canceled: true, ...(await discardStagedLibraryRestore(dataDir, staged)) }
      await scheduleLibraryRestore(dataDir, staged)
      return { success: true, restorePending: true, manifest: staged.manifest }
    } finally { restoring = false }
  })
}
