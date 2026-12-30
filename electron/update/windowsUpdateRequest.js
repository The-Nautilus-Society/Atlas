'use strict'

// Shared by the running client, cold maintenance boot and detached updater.
// A fixed, install-local request is not an arbitrary executable/file path.
const path = require('node:path')
const crypto = require('node:crypto')
const { OFFICIAL_VERSION, runtimeVersion, runtimeChannel: channel, signedManifest, runtimeFs: fs } = require('./stagedWindowsUpdate')
const NAME = '.atlas-update-pending.json'
const WORKSPACE = /^\.atlas-update-[A-Za-z0-9]+$/
// The detached helper has no npm dependencies. Installed baselines must
// belong to the selected channel, except for the never-installed sentinel.
function eligible(version, baseline, allowEqual) {
  if (!OFFICIAL_VERSION.test(baseline) || (baseline !== '0.0.0' && channel(version) !== channel(baseline))) return false
  const a = version.match(/\d+/g).map(BigInt), b = baseline.match(/\d+/g).map(BigInt)
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  if (a.length !== b.length) return false
  return a.length === 4 ? (a[3] > b[3] || (allowEqual && a[3] === b[3])) : allowEqual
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
      !runtimeVersion(state.currentVersion) || !OFFICIAL_VERSION.test(state.nextVersion) || !eligible(state.nextVersion, state.baseline, channel(state.currentVersion) !== channel(state.nextVersion)) ||
      state.currentVersion === state.nextVersion ||
      !['staged', 'activating', 'probe', 'recovering', 'launching'].includes(state.phase)) throw Error('Invalid Atlas update request')
  const workspace = directory(path.join(root.path, state.workspace)).path
  const load = label => ({ bytes: readControl(path.join(workspace, label + '.json'), 8 * 1024 ** 2), signature: readControl(path.join(workspace, label + '.sig'), 64) })
  const currentManifest = load('current'), nextManifest = load('next')
  const current = signedManifest(currentManifest, key, state.currentVersion, channel(state.currentVersion))
  signedManifest(nextManifest, key, state.nextVersion, channel(state.nextVersion))
  // Do not auto-activate an older target that cannot participate in this
  // protocol, even if the archive is otherwise signed and a channel switch is allowed.
  if (JSON.parse(nextManifest.bytes).activationProtocol !== 1 ||
      (channel(state.currentVersion) === 'test' && JSON.parse(nextManifest.bytes).testOriginProtocol !== 1)) throw Error('Selected release requires a manual update bridge')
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

// Keep the current authenticated inventory and the immediate rollback version.
// Only verified generated pairs are eligible for cleanup; invalid, partial or
// externally replaced files are not ours. A failed cleanup is non-fatal.
function pruneRuntimeManifestCache(resolved, key) {
  try {
    const cache = directory(path.join(resolved.install, 'data')).path
    const keep = new Set([resolved.state.currentVersion, resolved.state.nextVersion])
    const stamp = stat => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')
    const readPair = version => {
      const files = [['json', 8 * 1024 ** 2], ['sig', 64]].map(([suffix, limit]) => {
        const file = path.join(cache, `.atlas-runtime-${version}.${suffix}`)
        const identity = stamp(regular(file, limit)), bytes = fs.readFileSync(file)
        if (identity !== stamp(regular(file, limit))) throw Error('Cached manifest changed')
        return { file, limit, identity, bytes }
      })
      signedManifest({ bytes: files[0].bytes, signature: files[1].bytes }, key, version, channel(version))
      return files
    }
    // Both retained versions must be authenticated and intact before pruning.
    for (const version of keep) readPair(version)
    for (const name of fs.readdirSync(cache)) {
      const match = /^\.atlas-runtime-(\d+\.\d+\.\d+(?:-nightly\.\d+|-test\.\d+\.\d+)?)\.json$/.exec(name)
      if (!match || keep.has(match[1])) continue
      try {
        const files = readPair(match[1])
        if (files.some(f => stamp(regular(f.file, f.limit)) !== f.identity)) continue
        for (const f of files) {
          if (stamp(regular(f.file, f.limit)) !== f.identity) break
          fs.unlinkSync(f.file)
        }
      } catch { /* Preserve unknown, partial, linked or modified pairs. */ }
    }
  } catch { /* Keep caches if the current or rollback inventory is unavailable. */ }
}

// The ordinary library window acknowledges only after it has loaded and basic
// DB queries succeed. Keep its own previous runtime; prune older successful
// generated workspaces, never an interrupted/unrecognized one or a backup.
function acknowledgeHealthy(resolved, key) {
  if (resolved.state.phase !== 'launching' || readControl(path.join(resolved.workspace, 'probe.ok'), 256).toString() !== resolved.state.nextVersion) throw Error('Update startup was not verified')
  const result = JSON.parse(readControl(path.join(resolved.workspace, 'result.json'), 4096))
  if (!result.ok || result.version !== resolved.state.nextVersion) throw Error('Update transaction not completed')
  const health = path.join(resolved.workspace, 'normal.ok')
  if (fs.existsSync(health)) {
    if (readControl(health, 256).toString() !== result.version) throw Error('Update health marker changed')
  } else fs.writeFileSync(health, result.version, { flag: 'wx', flush: true })
  clearRequest(resolved)
  pruneRuntimeManifestCache(resolved, key)
  for (const name of fs.readdirSync(resolved.install)) {
    if (!WORKSPACE.test(name) || name === path.basename(resolved.workspace)) continue
    try {
      const workspace = directory(path.join(resolved.install, name)).path
      const version = readControl(path.join(workspace, 'normal.ok'), 256).toString()
      const past = JSON.parse(readControl(path.join(workspace, 'result.json'), 4096))
      if (!OFFICIAL_VERSION.test(version) || !past.ok || past.version !== version || !fs.existsSync(path.join(workspace, 'activation.complete'))) continue
      const load = label => ({ bytes: readControl(path.join(workspace, label + '.json'), 8 * 1024 ** 2), signature: readControl(path.join(workspace, label + '.sig'), 64) })
      const next = load('next'), current = load('current'), oldVersion = JSON.parse(current.bytes).version
      if (!runtimeVersion(oldVersion)) continue
      signedManifest(current, key, oldVersion, channel(oldVersion))
      signedManifest(next, key, version, channel(version))
      // Refuse unknown top-level paths, links or hardlinks. The probe profile
      // and copied runtime are generated private files inside this workspace.
      const allowed = new Set(['current.json','current.sig','next.json','next.sig','payload','rollback','helper','helper.ready','activation.started','activation.complete','probe.ok','result.json','normal.ok'])
      if (fs.readdirSync(workspace).some(entry => !allowed.has(entry) && !/^probe-profile-[A-Za-z0-9]+$/.test(entry))) continue
      const checkTree = root => {
        directory(root)
        for (const entry of fs.readdirSync(root)) {
          const file = path.join(root, entry), stat = fs.lstatSync(file)
          if (stat.isSymbolicLink() || !same(fs.realpathSync.native(file), file)) throw Error('Unexpected link in old update workspace')
          if (stat.isDirectory()) checkTree(file)
          else regular(file)
        }
      }
      checkTree(workspace)
      if (!same(path.dirname(workspace), resolved.install)) throw Error('Unexpected old update location')
      fs.rmSync(workspace, { recursive: true, force: false })
    } catch { /* Retain unfamiliar, interrupted or locked workspaces. */ }
  }
}

module.exports = { NAME, channel, directory, regular, readControl, readRequest, scheduleRequest, transition, clearRequest, digest, acknowledgeHealthy }
