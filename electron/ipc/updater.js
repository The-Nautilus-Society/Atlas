'use strict'

const path = require('path')
const { BrowserWindow, ipcMain } = require('electron')
const { normalizeUpdateError, windowsUpdateBridgeError } = require('../utils/updateErrors')

const UPDATE_NOT_DOWNLOADED_MESSAGE =
  'The update package has not been downloaded yet. Please check for updates and download the update first.'

function broadcastUpdateStatus(ctx, status, source) {
  ctx.lastUpdateStatus = status
  console.log(`update-state: ${status.status} via ${source}`)
  BrowserWindow.getAllWindows().forEach((window) => {
    if (!window.isDestroyed()) window.webContents.send('update-status', status)
  })
}

module.exports = function registerUpdaterHandlers(ctx) {
  const { autoUpdater, checkDbUpdates, dataDir, mainWindow } = ctx

  function stopLegacyWindowsUpdate() {
    const blocked = windowsUpdateBridgeError()
    if (!blocked) return null
    ctx.installAfterDownload = false
    ctx.updateDownloaded = false
    broadcastUpdateStatus(ctx, {
      status: 'error', error: blocked.error, code: blocked.code, retryable: false,
    }, 'windows-update-bridge-required')
    return blocked
  }

  ipcMain.handle('check-updates', async () => {
    return await checkDbUpdates(path.join(dataDir, 'updates'), mainWindow)
  })

  ipcMain.handle('check-app-update', async () => {
    // Do not overwrite exact-version progress with a competing latest check.
    if(ctx.selectedReleaseContext?.().busy)return {success:true}
    try {
      await autoUpdater.checkForUpdates()
      return { success: true }
    } catch (err) {
      ctx.installAfterDownload = false
      const normalizedError = normalizeUpdateError(err)
      console.error('check-app-update error:', err)
      console.error('check-app-update normalized:', normalizedError)
      ctx.lastUpdateStatus = {
        status: 'error',
        error: normalizedError.userMessage,
        code: normalizedError.code,
        retryable: normalizedError.retryable,
      }
      return { success: false, error: normalizedError.userMessage, code: normalizedError.code, retryable: normalizedError.retryable }
    }
  })

  ipcMain.handle('get-app-update-state', async () => {
    return {
      ...ctx.lastUpdateStatus,
      branch: ctx.getConfiguredAppUpdateBranch?.(),
      selectedRelease:ctx.selectedReleaseContext?.(),
    }
  })

  ipcMain.handle('download-app-update', async () => {
    if (process.platform === 'win32' && ctx.windowsStagedDownload) return ctx.windowsStagedDownload()
    const blocked = stopLegacyWindowsUpdate()
    if (blocked) return blocked
    try {
      ctx.installAfterDownload = false
      await autoUpdater.downloadUpdate()
      return { success: true }
    } catch (err) {
      ctx.installAfterDownload = false
      const normalizedError = normalizeUpdateError(err)
      console.error('download-app-update error:', err)
      console.error('download-app-update normalized:', normalizedError)
      return { success: false, error: normalizedError.userMessage, code: normalizedError.code, retryable: normalizedError.retryable }
    }
  })

  ipcMain.handle('download-and-install-app-update', async () => {
    if (process.platform === 'win32' && ctx.windowsStagedDownload && ctx.windowsStagedInstall) {
      const staged = await ctx.windowsStagedDownload()
      return staged.success ? ctx.windowsStagedInstall(ctx) : staged
    }
    const blocked = stopLegacyWindowsUpdate()
    if (blocked) return blocked
    try {
      if (ctx.updateDownloaded) {
        broadcastUpdateStatus(ctx, {
          ...ctx.lastUpdateStatus,
          status: 'installing',
        }, 'download-and-install-app-update')
        // Legacy package activation remains available only on non-Windows.
        autoUpdater.quitAndInstall(false, true)
      } else {
        ctx.installAfterDownload = true
        await autoUpdater.downloadUpdate()
      }
      return { success: true }
    } catch (err) {
      ctx.installAfterDownload = false
      const normalizedError = normalizeUpdateError(err)
      console.error('download-and-install-app-update error:', err)
      console.error('download-and-install-app-update normalized:', normalizedError)
      return { success: false, error: normalizedError.userMessage, code: normalizedError.code, retryable: normalizedError.retryable }
    }
  })

  ipcMain.handle('install-app-update', async () => {
    if (process.platform === 'win32' && ctx.windowsStagedInstall) return ctx.windowsStagedInstall(ctx)
    const blocked = stopLegacyWindowsUpdate()
    if (blocked) return blocked
    try {
      if (!ctx.updateDownloaded) {
        console.warn('install-app-update ignored: update has not been downloaded')
        return { success: false, error: UPDATE_NOT_DOWNLOADED_MESSAGE, code: 'UPDATE_NOT_DOWNLOADED', retryable: true }
      }
      if (!['downloaded', 'installing'].includes(ctx.lastUpdateStatus?.status)) {
        console.warn(`install-app-update ignored: invalid update state ${ctx.lastUpdateStatus?.status || 'unknown'}`)
        return { success: false, error: UPDATE_NOT_DOWNLOADED_MESSAGE, code: 'UPDATE_NOT_DOWNLOADED', retryable: true }
      }
      broadcastUpdateStatus(ctx, {
        ...ctx.lastUpdateStatus,
        status: 'installing',
      }, 'install-app-update')
      // Non-Windows only. Windows never invokes the registered NSIS uninstaller.
      autoUpdater.quitAndInstall(false, true)
      return { success: true }
    } catch (err) {
      const normalizedError = normalizeUpdateError(err)
      console.error('install-app-update error:', err)
      console.error('install-app-update normalized:', normalizedError)
      return { success: false, error: normalizedError.userMessage, code: normalizedError.code, retryable: normalizedError.retryable }
    }
  })

  // Explicit exact-version installation (the card is the confirmation) only
  // invokes the signed Windows staging path; never the legacy NSIS handler.
  ipcMain.handle('install-selected-app-release', async (_,version) => {
    return ctx.installSelectedWindowsRelease ? ctx.installSelectedWindowsRelease(ctx,version) :
      {success:false,error:'Exact-version installation is unavailable.'}
  })

  ipcMain.handle('check-db-updates', async () => {
    return await checkDbUpdates(path.join(dataDir, 'updates'), mainWindow)
  })
}
