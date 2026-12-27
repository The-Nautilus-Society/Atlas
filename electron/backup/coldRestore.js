'use strict'

const { getJournal, activateLibraryRestore, recoverLibraryRestore } = require('./libraryRestore')
const { normalLaunchArgs } = require('./coldBackup')

async function runColdLibraryRestore({ app, dialog, dataDir, hasSingleInstanceLock, withBootProgress, argv = process.argv }) {
  const assertExclusive = () => hasSingleInstanceLock && app.hasSingleInstanceLock()
  let result, recovered = false
  try {
    if (!app.isPackaged || !assertExclusive()) throw Error('Restore requires exclusive offline Atlas startup')
    if (getJournal(dataDir)) {
      recovered = await withBootProgress('Recovering interrupted restore', async report => {
        report('Rolling back to the original database…', null)
        return recoverLibraryRestore({ dataDir, assertExclusive })
      })
    } else {
      result = await withBootProgress('Restoring Atlas database', report => {
        let last = '', lastTime = 0
        return activateLibraryRestore({ dataDir, version: app.getVersion(), assertExclusive, onProgress: ({ phase, bytes, total }) => {
          const now = Date.now()
          if (phase === last && now - lastTime < 250) return
          last = phase; lastTime = now
          const text = {
            'validating-restore': 'Rechecking incoming database integrity…',
            'backing-up-current': 'Creating required rollback backup…',
            checkpointing: 'Checkpointing original database…',
            hashing: 'Reading original database and configuration…',
            compressing: 'Compressing original library…',
            verifying: 'Verifying rollback archive…',
            complete: 'Original library backup verified.',
            'pausing-restored-downloads': 'Pausing imported downloads and clearing old local paths…',
            'restore-complete': 'Database restore complete.',
          }[phase]
          report(text, total > 0 && bytes != null ? bytes / total : null)
        } })
      })
    }
  } catch (error) {
    dialog.showErrorBox('Atlas — database restore stopped', error.message + '\n\nNo normal library services were started. The original database or its rollback files have been retained. If an interrupted restore remains, Atlas will attempt only safe recovery on the next launch.')
    app.exit(1)
    return { success: false, error: error.message }
  }
  try {
    const { response } = await dialog.showMessageBox({
      type: 'info', title: 'Atlas — database restore',
      message: recovered ? 'Interrupted restore rolled back to the original database.' : 'Database restored and verified.',
      detail: recovered ? 'Original database is available. No pending restore was retried.' :
        `Source Atlas ${result.manifest.version} · ${result.manifest.createdAt}\nPrevious library backup: ${result.backupPath || 'No previous database existed'}\nCurrent settings were preserved. Imported downloads paused: ${result.pausedDownloads}. Old download paths cleared: ${result.clearedDownloadPaths}. Game paths from another installation may need remapping.`,
      buttons: ['Start Atlas', 'Exit'], defaultId: 0, cancelId: 1, noLink: true,
    })
    if (response === 0) app.relaunch({ args: normalLaunchArgs(argv) })
  } finally { app.exit(0) }
  return { success: true, recovered, ...result }
}

module.exports = { runColdLibraryRestore }
