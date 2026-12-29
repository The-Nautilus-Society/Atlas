'use strict'

// Runs in a separate, copied, signed Electron runtime in Node mode. The
// installed Atlas.exe/DLLs are not held open by the updater process.
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { activateStagedUpdate, recoverStagedUpdate } = require('./stagedWindowsUpdate')
const { directory, readControl, readRequest, transition, clearRequest, digest, channel } = require('./windowsUpdateRequest')
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const matches = (actual, expected) => actual.size === expected.size && actual.sha256 === expected.sha256

// The helper is copied from the already verified running release, not from an
// untrusted download or a command contained in a request file.
function prepareHelper(resolved, publicKey, backup) {
  const helper = path.join(resolved.workspace, 'helper')
  fs.mkdirSync(helper)
  for (const entry of resolved.current.values()) {
    if (entry.path.includes('/')) continue
    const source = path.join(resolved.install, entry.path), target = path.join(helper, entry.path)
    if (!matches(digest(source), entry)) throw Error('Current helper runtime changed: ' + entry.path)
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL)
    if (!matches(digest(target), entry)) throw Error('Copied helper runtime failed verification')
  }
  for (const name of ['stagedWindowsUpdate.js', 'windowsUpdateRequest.js', 'windowsUpdateHelper.js']) {
    fs.copyFileSync(path.join(__dirname, name), path.join(helper, name), fs.constants.COPYFILE_EXCL)
  }
  fs.writeFileSync(path.join(helper, 'trusted.pem'), publicKey, { flag: 'wx', flush: true })
  // A power cut can leave the installed EXE temporarily absent. A fixed
  // recovery command remains beside the copied helper, never elevated.
  fs.writeFileSync(path.join(helper, 'Recover Atlas update.cmd'), '@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\nset NODE_OPTIONS=\r\nset NODE_PATH=\r\n"%~dp0Atlas.exe" "%~dp0windowsUpdateHelper.js" --recover\r\nif errorlevel 1 pause\r\n', { flag: 'wx', flush: true })
  const backupDir = directory(path.join(resolved.install, 'data', 'backups')).path
  const backupPath = path.resolve(backup.archivePath)
  if (path.dirname(backupPath) !== backupDir || backup.manifest.version !== resolved.state.currentVersion) throw Error('Unexpected rollback backup location or version')
  const archive = { name: path.basename(backupPath), ...digest(backupPath) }
  // The helper checks the source database still matches the verified cold
  // backup. If another process writes to it after backup, do not activate.
  const data = backup.manifest.files.map(file => ({ name: file.name, size: file.bytes, sha256: file.sha256 }))
  transition(resolved, { phase: 'activating', parentPid: process.pid, archive, data })
  return helper
}

// A PID is only used to wait. Never terminate a process discovered by name or
// PID; a reused PID delays the update safely rather than killing another app.
async function waitForParent(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) throw Error('Invalid update parent')
  for (let i = 0; i < 600; i++) {
    try { process.kill(pid, 0) } catch (error) { if (error.code === 'ESRCH') return; throw error }
    await pause(250)
  }
  throw Error('Atlas did not finish closing; update was not applied')
}

function assertBackup(resolved) {
  const dataDir = directory(path.join(resolved.install, 'data')).path
  const backupDir = directory(path.join(dataDir, 'backups')).path
  const { archive, data } = resolved.state
  if (!archive || typeof archive.name !== 'string' || !/^Atlas-[A-Za-z0-9_.-]+\.7z$/.test(archive.name) || !Array.isArray(data) ||
      data.length < 1 || data.length > 2 || data[0].name !== 'data.db' || data.some(entry => !['data.db', 'config.ini'].includes(entry.name)) ||
      new Set(data.map(entry => entry.name)).size !== data.length) throw Error('Invalid verified rollback backup receipt')
  if (!matches(digest(path.join(backupDir, archive.name)), archive)) throw Error('Rollback archive changed')
  for (const sidecar of ['-wal', '-shm', '-journal']) {
    if (fs.existsSync(path.join(dataDir, 'data.db' + sidecar))) throw Error('Database sidecar appeared during update')
  }
  for (const entry of data) if (!matches(digest(path.join(dataDir, entry.name)), entry)) throw Error('Database or settings changed after backup')
  if (!data.some(entry => entry.name === 'config.ini') && fs.existsSync(path.join(dataDir, 'config.ini'))) throw Error('Settings appeared after backup')
  return true
}

// Remove Node-mode variables before launching the actual Electron application.
function appEnvironment() {
  const env = { ...process.env }
  for (const name of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'NODE_PATH']) delete env[name]
  return env
}

// This child is created by this helper for a no-database probe. It is safe to
// terminate that specific child on timeout, but never a real user instance.
function runProbe(executable, workspace, version) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['--atlas-update-probe'], { cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore', env: appEnvironment() })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill() }, 60000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => {
      clearTimeout(timer)
      try {
        if (timedOut || code !== 0 || readControl(path.join(workspace, 'probe.ok'), 256).toString() !== version) throw Error('Updated Atlas failed its cold launch probe')
        resolve()
      } catch (error) { reject(error) }
    })
  })
}

function launch(executable, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: path.dirname(executable), detached: true, stdio: 'ignore', windowsHide: false, env: appEnvironment() })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

// The actual transaction runs after the cold parent has fully exited and the
// backup is reverified. All runtime rename operations are scoped to signed
// inventory paths, so the other installation is never a target.
async function runHelper({ install, publicKey, helperDir, wait = waitForParent, probe = runProbe, restart = launch }) {
  const resolved = readRequest(install, publicKey)
  if (!resolved || !['activating', 'recovering'].includes(resolved.state.phase) || (helperDir && directory(helperDir).path !== path.join(resolved.workspace, 'helper'))) throw Error('No pending activation for this installation')
  const exe = path.join(resolved.install, 'Atlas.exe')
  const ready = path.join(resolved.workspace, 'helper.ready')
  fs.writeFileSync(ready, String(process.pid), { flag: 'wx', flush: true })
  await wait(resolved.state.parentPid)
  const current = readRequest(install, publicKey)
  if (!current || JSON.stringify(current.state) !== JSON.stringify(resolved.state)) throw Error('Update request changed while closing Atlas')
  const options = { installExe: exe, workspace: resolved.workspace, publicKey, currentManifest: resolved.currentManifest, nextManifest: resolved.nextManifest,
    currentVersion: resolved.state.currentVersion, currentChannel: channel(resolved.state.currentVersion), nextVersion: resolved.state.nextVersion, nextChannel: channel(resolved.state.nextVersion),
    assertExclusive: () => !!readRequest(install, publicKey), assertVerifiedBackup: () => assertBackup(resolved) }
  let failure
  if (resolved.state.phase === 'recovering') {
    // The original library was never opened during the signed runtime probe.
    // If it has changed, leave the evidence and backup for explicit recovery.
    assertBackup(resolved)
    if (fs.existsSync(path.join(resolved.workspace, 'activation.started'))) await recoverStagedUpdate(options)
    clearRequest(resolved)
    fs.writeFileSync(path.join(resolved.workspace, 'recovery-result.json'), JSON.stringify({ ok: true, recovered: resolved.state.currentVersion }), { flag: 'wx', flush: true })
    await restart(exe)
    return { ok: true, recovered: true }
  }
  try {
    await activateStagedUpdate(options)
    transition(resolved, { phase: 'probe' })
    await probe(exe, resolved.workspace, resolved.state.nextVersion)
  } catch (error) {
    failure = error
    // The cold probe never opens the live database. Preserve the verified
    // backup; recover only signed runtime files before an ordinary old boot.
    if (fs.existsSync(path.join(resolved.workspace, 'activation.started'))) await recoverStagedUpdate(options)
  }
  // A successful isolated probe is not yet a successful normal startup.
  // Retain the marker and rollback until the new library/renderer acknowledges.
  if (failure) clearRequest(resolved)
  else transition(resolved, { phase: 'launching' })
  fs.writeFileSync(path.join(resolved.workspace, 'result.json'), JSON.stringify({ ok: !failure, version: failure ? resolved.state.currentVersion : resolved.state.nextVersion, error: failure?.message || null }), { flag: 'wx', flush: true })
  await restart(exe, failure ? [] : ['--atlas-update-finish'])
  return { ok: !failure, error: failure?.message || null }
}

// An interrupted helper can be recovered only after the previous helper has
// exited. A reused PID is conservatively treated as live. Retain its original
// readiness evidence and require the same signed request/backup to recover.
function prepareRecovery(resolved, parentPid = process.pid) {
  if (!['activating', 'probe', 'recovering'].includes(resolved.state.phase)) throw Error('No interrupted activation to recover')
  const ready = path.join(resolved.workspace, 'helper.ready')
  try {
    const pid = Number(readControl(ready, 64).toString())
    if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('Invalid update helper PID')
    try { process.kill(pid, 0); throw Error('Previous update helper is still running') } catch (error) { if (error.code !== 'ESRCH') throw error }
    fs.renameSync(ready, path.join(resolved.workspace, 'helper.previous-' + require('node:crypto').randomUUID()))
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  if (!Number.isSafeInteger(parentPid) || parentPid <= 0) throw Error('Invalid recovery parent')
  transition(resolved, { phase: 'recovering', parentPid })
  return path.join(resolved.workspace, 'helper')
}

// Launch from the fixed helper folder only; the install is its grandparent.
// No command line supplied path, executable, or elevated action is accepted.
if (require.main === module) {
  const workspace = path.dirname(__dirname), install = path.dirname(workspace)
  const log = path.join(workspace, 'helper-error.txt')
  const publicKey = readControl(path.join(__dirname, 'trusted.pem'), 4096)
  const begin = async () => {
    if (process.argv.includes('--recover')) {
      const resolved = readRequest(install, publicKey)
      if (!resolved || directory(__dirname).path !== path.join(resolved.workspace, 'helper')) throw Error('No interrupted update for this helper')
      // Manual recovery is launched only after closing Atlas. Wait for the
      // original cold parent, then recover through the signed transaction.
      await waitForParent(resolved.state.parentPid)
      prepareRecovery(resolved, resolved.state.parentPid)
    }
    return runHelper({ install, helperDir: __dirname, publicKey })
  }
  begin().catch(error => {
    try { fs.writeFileSync(log, error.stack || String(error), { flag: 'wx', flush: true }) } catch { /* preserve original report */ }
    process.exitCode = 1
  })
}

module.exports = { prepareHelper, runHelper, assertBackup, prepareRecovery }
