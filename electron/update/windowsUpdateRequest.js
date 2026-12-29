'use strict'

// Shared by the running client, cold maintenance boot and detached updater.
// A fixed, install-local request is not an arbitrary executable/file path.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { signedManifest } = require('./stagedWindowsUpdate')
const NAME = '.atlas-update-pending.json'
const WORKSPACE = /^\.atlas-update-[A-Za-z0-9]+$/
const VERSION = /^\d+\.\d+\.\d+(?:-nightly\.\d+)?$/
const channel = v => v.includes('-nightly.') ? 'nightly' : 'stable'
// The detached helper has no npm dependencies. Installed baselines must
// belong to the selected channel, except for the never-installed sentinel.
function newer(version, baseline) {
  if (!VERSION.test(baseline) || (baseline !== '0.0.0' && channel(version) !== channel(baseline))) return false
  const a = version.match(/\d+/g).map(BigInt), b = baseline.match(/\d+/g).map(BigInt)
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return a.length === b.length && a.length === 4 && a[3] > b[3]
}
const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b

// Refuse directory aliases (including junctions) at every process handoff.
function directory(dir) {
  const resolved = path.resolve(dir)
  const stat = fs.lstatSync(resolved, { bigint: true })
  if (!stat.isDirectory() || stat.isSymbolicLink() || !same(fs.realpathSync.native(resolved), resolved)) throw Error('Linked update directory rejected')
  return { path: resolved, id: `${stat.dev}:${stat.ino}` }
}

function regular(file, limit = Number.MAX_SAFE_INTEGER) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > limit || !same(fs.realpathSync.native(file), file)) throw Error('Unsafe update control file')
  return stat
}

function readControl(file, limit) {
  regular(file, limit)
  return fs.readFileSync(file)
}

function requestFile(install) { return path.join(install, NAME) }

function resolveRequest(install, state, key) {
  const root = directory(install)
  if (!state || state.schema !== 1 || state.installId !== root.id || !WORKSPACE.test(state.workspace) ||
      !VERSION.test(state.currentVersion) || !VERSION.test(state.nextVersion) || !newer(state.nextVersion, state.baseline) ||
      state.currentVersion === state.nextVersion ||
      !['staged', 'activating', 'probe'].includes(state.phase)) throw Error('Invalid Atlas update request')
  const workspace = directory(path.join(root.path, state.workspace)).path
  const load = label => ({ bytes: readControl(path.join(workspace, label + '.json'), 8 * 1024 ** 2), signature: readControl(path.join(workspace, label + '.sig'), 64) })
  const currentManifest = load('current'), nextManifest = load('next')
  const current = signedManifest(currentManifest, key, state.currentVersion, channel(state.currentVersion))
  signedManifest(nextManifest, key, state.nextVersion, channel(state.nextVersion))
  // Do not auto-activate an older target that cannot participate in this
  // protocol, even if the archive is otherwise signed and a channel switch is allowed.
  if (JSON.parse(nextManifest.bytes).activationProtocol !== 1) throw Error('Selected release requires a manual update bridge')
  return { install: root.path, workspace, state, current, currentManifest, nextManifest }
}

function readRequest(install, key) {
  try { return resolveRequest(install, JSON.parse(readControl(requestFile(install), 16384)), key) }
  catch (error) { if (error.code === 'ENOENT' && !fs.existsSync(requestFile(install))) return null; throw error }
}

// Create only after the user explicitly chooses Install and restart; don't
// leave a live marker merely because a preview/automatic check ran.
function scheduleRequest({ install, workspace, currentVersion, nextVersion, baseline, key }) {
  const state = { schema: 1, installId: directory(install).id, workspace: path.basename(workspace), currentVersion, nextVersion, baseline, phase: 'staged' }
  const resolved = resolveRequest(install, state, key)
  if (!same(resolved.workspace, path.resolve(workspace))) throw Error('Workspace belongs to another installation')
  fs.writeFileSync(requestFile(resolved.install), JSON.stringify(state), { flag: 'wx', flush: true })
  return resolved
}

// State replacements are atomic within the same directory; refuse if someone
// changed the request instead of blindly overwriting an unexpected marker.
function transition(resolved, next) {
  const file = requestFile(resolved.install)
  const expected = JSON.stringify(resolved.state)
  if (readControl(file, 16384).toString() !== expected) throw Error('Atlas update request changed')
  const state = { ...resolved.state, ...next }
  const temp = file + '.' + crypto.randomUUID() + '.tmp'
  try {
    fs.writeFileSync(temp, JSON.stringify(state), { flag: 'wx', flush: true })
    if (readControl(file, 16384).toString() !== expected) throw Error('Atlas update request changed')
    fs.renameSync(temp, file)
  } finally { try { fs.unlinkSync(temp) } catch { /* renamed or not created */ } }
  resolved.state = state
  return resolved
}

function clearRequest(resolved) {
  const file = requestFile(resolved.install)
  if (readControl(file, 16384).toString() !== JSON.stringify(resolved.state)) throw Error('Atlas update request changed')
  fs.unlinkSync(file)
}

function digest(file) {
  const stat = regular(file)
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const before = fs.fstatSync(fd)
    if (stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size || stat.mtimeMs !== before.mtimeMs || before.nlink !== 1) throw Error('Update file changed')
    const hash = crypto.createHash('sha256'), buffer = Buffer.allocUnsafe(256 * 1024)
    let n
    while ((n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, n))
    const after = fs.fstatSync(fd)
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || !same(fs.realpathSync.native(file), file)) throw Error('Update file changed')
    return { size: stat.size, sha256: hash.digest('hex') }
  } finally { fs.closeSync(fd) }
}

module.exports = { NAME, channel, directory, regular, readControl, readRequest, scheduleRequest, transition, clearRequest, digest }
