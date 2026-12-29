'use strict'

// Cold startup runs under the existing per-data-root single-instance lock,
// before normal SQLite initialization or any renderer/background job admission.
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createLibraryBackup } = require('../backup/libraryBackup')
const { NAME, readRequest, clearRequest, readControl, acknowledgeHealthy } = require('./windowsUpdateRequest')
const { prepareHelper, prepareRecovery } = require('./windowsUpdateHelper')
const loadPin = () => fs.readFileSync(path.join(__dirname, '..', '..', 'build', 'atlas-windows-update-public.pem'))
const pending = install => { try { fs.lstatSync(path.join(install, NAME)); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error } }
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

// A copied runtime keeps the installed EXE unlocked. Handshake proves the
// helper can start before the old process relinquishes its instance lock.
async function spawnHelper(helper, workspace) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  delete env.NODE_OPTIONS; delete env.NODE_PATH
  const child = spawn(path.join(helper, 'Atlas.exe'), [path.join(helper, 'windowsUpdateHelper.js')], {
    cwd: helper, detached: true, stdio: 'ignore', windowsHide: true, env,
  })
  let stopped = false, failure
  const closed = new Promise(resolve => {
    child.once('error', error => { failure = error; stopped = true; resolve() })
    child.once('close', code => { stopped = true; failure ||= Error('Update helper exited before activation (' + code + ')'); resolve() })
  })
  try {
    for (let i = 0; i < 120; i++) {
      if (stopped) throw failure
      try {
        if (readControl(path.join(workspace, 'helper.ready'), 64).toString() === String(child.pid)) {
          child.unref(); return
        }
      } catch (error) { if (error.code !== 'ENOENT') throw error }
      await pause(250)
    }
    throw Error('Update helper did not start; original Atlas was not replaced')
  } catch (error) {
    if (!stopped) child.kill()
    await closed
    throw error
  }
}

async function runColdWindowsUpdate({ app, dialog, dataDir, hasSingleInstanceLock, withBootProgress, backupPending, restorePending }) {
  const install = path.dirname(process.execPath)
  let resolved
  try {
    if (!app.isPackaged || !hasSingleInstanceLock || !app.hasSingleInstanceLock()) throw Error('Update requires exclusive packaged Atlas startup')
    resolved = readRequest(install, loadPin())
    if (!resolved) throw Error('No verified pending Atlas update')
    if (resolved.state.phase !== 'staged') {
      // If the previous helper is alive, this refuses without any mutation.
      // If it died before commit, the copied helper rolls back only signed files.
      const helper = prepareRecovery(resolved)
      await withBootProgress('Recovering interrupted Atlas update', report => { report('Rechecking signed rollback files…'); return spawnHelper(helper, resolved.workspace) })
      app.exit(0)
      return
    }
    if (backupPending || restorePending) throw Error('Finish existing database maintenance before applying an update')
    if (app.getVersion() !== resolved.state.currentVersion || path.resolve(dataDir) !== path.join(install, 'data')) throw Error('Atlas installation changed before update')
    const assertExclusive = () => hasSingleInstanceLock && app.hasSingleInstanceLock()
    await withBootProgress('Preparing verified Atlas update', async report => {
      report('Backing up your library…', null)
      const backup = await createLibraryBackup({ dataDir, version: app.getVersion(), assertExclusive,
        onProgress: ({ phase, bytes, total }) => report(`Library backup: ${phase}`, total > 0 && bytes != null ? bytes / total : null) })
      report('Preparing the independent restart helper…', null)
      const helper = prepareHelper(resolved, loadPin(), backup)
      await spawnHelper(helper, resolved.workspace)
    })
    // Only here can the helper start activation, after this process releases
    // the executable and all its Chromium/SQLite handles.
    app.exit(0)
  } catch (error) {
    // Never clear a marker for an unknown or started transaction. If the cold
    // backup or confirmed-stopped helper failed before any rename, the old
    // program remains untouched and the user can restart it normally.
    if (resolved && !fs.existsSync(path.join(resolved.workspace, 'activation.started')) &&
        (resolved.state.phase === 'staged' || !fs.existsSync(path.join(resolved.workspace, 'helper.ready')))) {
      try { clearRequest(resolved) } catch { /* preserve unexpected marker */ }
    }
    dialog.showErrorBox('Atlas update stopped', `${error.message}\n\nThe original library and update files are retained. No installer was run.`)
    app.exit(1)
  }
}

// Only a signed target whose isolated probe succeeded can proceed into the
// real library. An ordinary restart after failed startup asks before retrying.
async function finishingWindowsUpdate({ app, dialog }) {
  const install = path.dirname(process.execPath)
  const resolved = readRequest(install, loadPin())
  if (!resolved || resolved.state.phase !== 'launching') return null
  if (app.getVersion() !== resolved.state.nextVersion || readControl(path.join(resolved.workspace, 'probe.ok'), 256).toString() !== app.getVersion()) throw Error('Updated runtime has not passed its cold probe')
  if (!process.argv.includes('--atlas-update-finish')) {
    const answer = await dialog.showMessageBox({ type: 'warning', title: 'Atlas update startup', message: 'The previous update did not confirm a healthy library startup.', detail: 'The signed runtime and original database backup are retained. Retry the new version, or exit without changing anything.', buttons: ['Retry updated Atlas', 'Exit'], defaultId: 1, cancelId: 1, noLink: true })
    if (answer.response !== 0) { app.exit(0); return false }
  }
  return resolved
}

function finishWindowsUpdate(resolved) { acknowledgeHealthy(resolved, loadPin()) }

module.exports = { pending, loadPin, runColdWindowsUpdate, finishingWindowsUpdate, finishWindowsUpdate }
