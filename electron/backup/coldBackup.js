'use strict'

const { createLibraryBackup } = require('./libraryBackup')
const { consumePendingBackup } = require('./pendingBackup')
const BACKUP_FLAG = '--atlas-library-backup'
const isLibraryBackupBoot = argv => argv.includes(BACKUP_FLAG)
const normalLaunchArgs = argv => argv.slice(1).filter(arg => arg !== BACKUP_FLAG)

// A fixed flag, no user-supplied source/target paths. The data root has already
// been resolved and Chromium's instance lock acquired by main.js. This boot
// never initializes the real DB singleton or registers ordinary IPC/services.
async function runColdLibraryBackup({ app, dialog, dataDir, hasSingleInstanceLock, withBootProgress, argv = process.argv, consumePending = false }) {
  let result
  try {
    if (!app.isPackaged || !hasSingleInstanceLock || !app.hasSingleInstanceLock()) {
      throw Error('Close Atlas completely and start its packaged executable in backup mode')
    }
    if (consumePending && !consumePendingBackup(dataDir, () => hasSingleInstanceLock && app.hasSingleInstanceLock())) {
      throw Error('Pending backup request no longer exists')
    }
    result = await withBootProgress('Backing up Atlas library', report => {
      let last = '', lastTime = 0
      return createLibraryBackup({ dataDir, version: app.getVersion(),
        assertExclusive: () => hasSingleInstanceLock && app.hasSingleInstanceLock(),
        onProgress: ({ phase, bytes, total }) => {
          // Hashing/verification stream thousands of chunks; avoid saturating
          // the boot progress window's JavaScript queue on a large database.
          const now = Date.now()
          if (phase === last && now - lastTime < 250) return
          last = phase; lastTime = now
          const label = {
            checkpointing: 'Checkpointing and closing SQLite…',
            hashing: 'Reading database and settings…',
            compressing: 'Compressing private rollback archive…',
            verifying: 'Verifying archive contents…',
            complete: 'Verified backup saved.',
          }[phase]
          report(label, total > 0 && bytes != null ? bytes / total : null)
        },
      })
    })
  } catch (error) {
    // No normal client startup or automatic retry by this maintenance boot.
    // The next explicit ordinary launch remains available to the user.
    dialog.showErrorBox('Atlas — library backup failed', `${error.message}\n\nNo update was installed. Existing backups were kept. Close this window, then launch Atlas normally or retry backup mode.`)
    app.exit(1)
    return { success: false, error: error.message }
  }

  try {
    const { response } = await dialog.showMessageBox({
      type: 'info', title: 'Atlas — verified library backup',
      message: 'Verified private rollback backup saved.',
      detail: `${result.archivePath}\n\nIncludes the raw database and configuration (if present). This may contain private data. Game files, game saves, credentials stored outside the database/configuration, artwork, and theme/template files are not included. Keep the backup private.

${result.retentionWarning || ''}`,
      buttons: ['Start Atlas', 'Exit'], defaultId: 0, cancelId: 1, noLink: true,
    })
    if (response === 0) app.relaunch({ args: normalLaunchArgs(argv) })
  } finally { app.exit(0) }
  return { success: true, ...result }
}

module.exports = { BACKUP_FLAG, isLibraryBackupBoot, normalLaunchArgs, runColdLibraryBackup }
