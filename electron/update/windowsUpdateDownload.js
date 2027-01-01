'use strict'

// #567: authenticate a complete release before opening ZIP metadata. No
// installer, elevation, or mutation of live runtime/data files occurs here.
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const semver = require('semver')
const unzipper = require('unzipper')
const { OFFICIAL_VERSION, runtimeVersion, runtimeChannel: releaseChannel, signedManifest, verifySignedArchive, prepareStagedUpdate, runtimeFs: fs } = require('./stagedWindowsUpdate')
const { NAME, directory, regular } = require('./windowsUpdateRequest')
const fsp = fs.promises

const MAX_ARCHIVE = 4 * 1024 ** 3
const MAX_EXPANDED = 8 * 1024 ** 3
const MAX_MANIFEST = 8 * 1024 ** 2
const abort = signal => signal?.throwIfAborted()

// Only immutable versioned assets from the configured official repository;
// do not pass credentials or blindly follow a redirect to an arbitrary host.
async function request(fetch, url, signal) {
  let current = new URL(url)
  for (let count = 0; count < 6; count++) {
    abort(signal)
    if (current.protocol !== 'https:' || current.username || current.password || current.port ||
      !['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(current.hostname)) {
      throw Error('Unexpected update download host')
    }
    const response = await fetch(current.href, { redirect: 'manual', credentials: 'omit', signal, headers: { 'User-Agent': 'Atlas Windows updater', 'Accept-Encoding': 'identity' } })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location) throw Error('Update redirect lacks a destination')
      current = new URL(location, current)
      continue
    }
    if (!response.ok || !response.body) throw Error(`Update asset download failed (${response.status})`)
    return response.body
  }
  throw Error('Too many update asset redirects')
}

// Bound the response by signed size (or the manifest limit before signing).
async function smallAsset(fetch, url, max, signal) {
  const body = await request(fetch, url, signal)
  const chunks = []; let bytes = 0
  for await (const chunk of body) {
    abort(signal)
    bytes += chunk.length
    if (bytes > max) throw Error('Update metadata exceeds size limit')
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

async function fetchManifest(fetch, repo, version, key, signal) {
  if (!OFFICIAL_VERSION.test(version)) throw Error('Test artifacts are not official release assets')
  const base = `${repo}/releases/download/v${version}/Atlas-${version}-windows-x64.zip`
  const bytes = await smallAsset(fetch, base + '.staged.json', MAX_MANIFEST, signal)
  const signature = await smallAsset(fetch, base + '.staged.sig', 64, signal)
  const manifest = { bytes, signature }
  const entries = signedManifest(manifest, key, version, releaseChannel(version))
  const archive = JSON.parse(bytes.toString('utf8')).archive
  if (!archive || archive.size > MAX_ARCHIVE) throw Error('Signed update archive size is unsupported')
  if ([...entries.values()].reduce((n, entry) => n + entry.size, 0) > MAX_EXPANDED) throw Error('Signed update expansion exceeds limit')
  return { manifest, entries, archive, base }
}

// A user can skip hundreds of releases even if the old release is pruned.
// Keep the signed inventory associated with the installed version, not an
// unsigned checksum or a public key received from the release itself.
function manifestCacheFile(cacheDir, version, suffix) {
  const resolved = fs.realpathSync.native(cacheDir)
  if (fs.lstatSync(cacheDir).isSymbolicLink() || !fs.lstatSync(resolved).isDirectory() || !runtimeVersion(version)) throw Error('Invalid update manifest cache')
  return path.join(resolved, `.atlas-runtime-${version}.${suffix}`)
}

function cachedManifest(cacheDir, version, key) {
  if (!cacheDir) return null
  try {
    const read = (suffix, limit) => {
      const file = manifestCacheFile(cacheDir, version, suffix), stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > limit) throw Error('Invalid cached update manifest')
      return fs.readFileSync(file)
    }
    const manifest = { bytes: read('json', MAX_MANIFEST), signature: read('sig', 64) }
    signedManifest(manifest, key, version, releaseChannel(version))
    return manifest
  } catch { return null }
}

function persistManifest(cacheDir, version, manifest) {
  if (!cacheDir) return
  for (const [suffix, bytes] of [['json', manifest.bytes], ['sig', manifest.signature]]) {
    const file = manifestCacheFile(cacheDir, version, suffix)
    // An existing file is never overwritten by a download. Invalid cache
    // entries are ignored and the exact signed GitHub release is re-fetched.
    try { fs.writeFileSync(file, bytes, { flag: 'wx', flush: true }) } catch (error) { if (error.code !== 'EEXIST') throw error }
  }
}

async function rememberInstalledManifest({ cacheDir, currentVersion, publicKey, repoUrl, fetch = globalThis.fetch, signal }) {
  if (cachedManifest(cacheDir, currentVersion, publicKey)) return
  if (runtimeVersion(currentVersion) && releaseChannel(currentVersion) === 'test') {
    throw Object.assign(Error('Missing authenticated test-build inventory; install the verified test bundle or use the manual ZIP bridge.'), { code: 'UPDATE_WINDOWS_BRIDGE_REQUIRED' })
  }
  if (!OFFICIAL_VERSION.test(currentVersion) || !/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoUrl)) throw Error('Invalid installed release metadata')
  const current = await fetchManifest(fetch, repoUrl, currentVersion, publicKey, signal)
  persistManifest(cacheDir, currentVersion, current.manifest)
}

// Never call the ZIP library's extractor. Only manually create regular files
// from the authenticated inventory, with a streaming length/hash bound.
async function extractVerifiedZip(archivePath, destination, entries, signal) {
  const expected = new Map([...entries.values()].map(entry => [entry.path, entry]))
  const dirs = new Set()
  for (const name of expected.keys()) {
    const parts = name.split('/')
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
  }
  const zip = await unzipper.Open.file(archivePath)
  if (zip.files.length > expected.size + dirs.size) throw Error('Unexpected ZIP entries')
  const seen = new Set(); const files = []
  for (const entry of zip.files) {
    abort(signal)
    const name = entry.path.replace(/\\/g, '/')
    const directory = entry.type === 'Directory'
    const key = directory ? name.slice(0, -1) : name
    const attr = entry.externalFileAttributes >>> 0
    const unixType = (attr >>> 16) & 0xf000
    if (seen.has(key.toLowerCase()) || (entry.flags & 1) || (attr & 0x400) ||
      (unixType && unixType !== (directory ? 0x4000 : 0x8000))) throw Error('Unsafe or duplicate ZIP entry: ' + name)
    seen.add(key.toLowerCase())
    if (directory) {
      if (!dirs.has(key) || !/\/$/.test(name) || entry.uncompressedSize !== 0) throw Error('Unexpected ZIP directory: ' + name)
      continue
    }
    const file = expected.get(name)
    if (!file || file.size !== entry.uncompressedSize || ![0, 8].includes(entry.compressionMethod)) throw Error('ZIP entry differs from signed inventory: ' + name)
    expected.delete(name)
    files.push({ entry, file })
  }
  if (expected.size) throw Error('ZIP is missing signed runtime files')
  await fsp.mkdir(destination)
  for (const { entry, file } of files) {
    abort(signal)
    const target = path.join(destination, ...file.path.split('/'))
    await fsp.mkdir(path.dirname(target), { recursive: true })
    let size = 0; const hash = createHash('sha256')
    const bound = new Transform({ transform(chunk, _encoding, done) {
      size += chunk.length
      if (size > file.size) return done(Error('ZIP expanded beyond signed size'))
      hash.update(chunk)
      done(null, chunk)
    } })
    await pipeline(entry.stream(), bound, fs.createWriteStream(target, { flags: 'wx' }), { signal })
    if (size !== file.size || hash.digest('hex') !== file.sha256) throw Error('Extracted ZIP member failed verification: ' + file.path)
  }
}

// Only this invocation may discard its fresh, unscheduled stage. Record the
// known inventory identities, and retain anything changed or pending.
function disposableStage(workspace, entries) {
  const install = directory(path.dirname(workspace))
  const root = directory(workspace)
  const expected = new Set(['payload', 'rollback', 'current.json', 'current.sig', 'next.json', 'next.sig'])
  for (const entry of entries.values()) {
    let name = path.join('payload', ...entry.path.split('/'))
    while (name !== 'payload') { expected.add(name); name = path.dirname(name) }
  }
  const assertRoot = () => {
    if (directory(install.path).id !== install.id || directory(root.path).id !== root.id) throw Error('Stage directory changed')
  }
  const identity = file => {
    if (fs.lstatSync(file).isDirectory()) return [directory(file).id]
    const stat = regular(file)
    return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]
  }
  const snapshot = () => {
    assertRoot()
    const seen = []
    const walk = (dir, relative = '') => {
      for (const name of fs.readdirSync(dir).sort()) {
        const file = path.join(dir, name), key = path.join(relative, name)
        if (!expected.has(key)) throw Error('Unexpected staged file')
        const id = identity(file)
        seen.push([key, id])
        if (id.length === 1) walk(file, key)
      }
    }
    walk(root.path)
    if (seen.length !== expected.size) throw Error('Stage inventory changed')
    return seen
  }
  const before = snapshot(), ids = new Map(before)
  const pending = () => {
    try { fs.lstatSync(path.join(install.path, NAME)); return true }
    catch (error) { if (error.code === 'ENOENT') return false; throw error }
  }
  return () => {
    try {
      if (pending() || JSON.stringify(snapshot()) !== JSON.stringify(before) || pending()) return false
      // Never recursively delete. Recheck each known path and parent before
      // unlink/rmdir; any new file prevents removing its containing directory.
      for (const [key, id] of [...before].reverse()) {
        assertRoot()
        const file = path.join(root.path, key), parent = path.dirname(key)
        if (pending() || directory(path.dirname(file)).id !== (parent === '.' ? root.id : ids.get(parent)?.[0]) ||
            JSON.stringify(identity(file)) !== JSON.stringify(id)) return false
        if (id.length === 1) fs.rmdirSync(file)
        else fs.unlinkSync(file)
      }
      assertRoot()
      if (pending()) return false
      fs.rmdirSync(root.path)
      return true
    } catch { return false } // Unknown or interrupted transactions stay intact.
  }
}

// Existing staging engine checks the running installation's entire signed
// inventory and refuses untracked collisions. Keep the signed metadata with
// the staged payload for the future cold activation helper.
async function stageWindowsRelease({ installExe, currentVersion, nextVersion, nextChannel, baseline,
  publicKey, repoUrl, fetch = globalThis.fetch, scratchDir = os.tmpdir(), signal, onProgress, requireActivationProtocol = false, cacheDir }) {
  if (!runtimeVersion(currentVersion) || !OFFICIAL_VERSION.test(nextVersion) || !OFFICIAL_VERSION.test(baseline) || !semver.valid(baseline) ||
      (baseline !== '0.0.0' && releaseChannel(baseline) !== nextChannel) ||
      releaseChannel(nextVersion) !== nextChannel || !semver.gte(nextVersion, baseline) || currentVersion === nextVersion ||
      (releaseChannel(currentVersion) === nextChannel && !semver.gt(nextVersion, baseline)) ||
      (releaseChannel(currentVersion) === nextChannel && !semver.gt(nextVersion, currentVersion))) throw Error('Selected update must be newer than its channel baseline')
  if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoUrl)) throw Error('Update repository is not configured')
  const work = await fsp.mkdtemp(path.join(await fsp.realpath(scratchDir), 'atlas-download-'))
  let workspace
  try {
    onProgress?.({ phase: 'metadata' })
    const cached = cachedManifest(cacheDir, currentVersion, publicKey)
    if (releaseChannel(currentVersion) === 'test' && !cached) {
      throw Object.assign(Error('Missing authenticated test-build inventory; install the verified test bundle or use the manual ZIP bridge.'), { code: 'UPDATE_WINDOWS_BRIDGE_REQUIRED' })
    }
    const current = cached ? { manifest: cached } : await fetchManifest(fetch, repoUrl, currentVersion, publicKey, signal)
    const next = await fetchManifest(fetch, repoUrl, nextVersion, publicKey, signal)
    if ((requireActivationProtocol || releaseChannel(currentVersion) === 'test') && JSON.parse(next.manifest.bytes).activationProtocol !== 1) {
      throw Object.assign(Error('This release requires a one-time manual update bridge'), { code: 'UPDATE_WINDOWS_BRIDGE_REQUIRED' })
    }
    if (releaseChannel(currentVersion) === 'test' && JSON.parse(next.manifest.bytes).testOriginProtocol !== 1) {
      throw Object.assign(Error('Selected official release predates verified test-build migration'), { code: 'UPDATE_WINDOWS_BRIDGE_REQUIRED' })
    }
    const archivePath = path.join(work, next.archive.name)
    const body = await request(fetch, next.base, signal)
    let bytes = 0
    const bound = new Transform({ transform(chunk, _encoding, done) {
      bytes += chunk.length
      if (bytes > next.archive.size) return done(Error('Update archive exceeds signed size'))
      onProgress?.({ phase: 'downloading', bytes, total: next.archive.size })
      done(null, chunk)
    } })
    await pipeline(body, bound, fs.createWriteStream(archivePath, { flags: 'wx' }), { signal })
    const check = { manifest: next.manifest, publicKey, expectedVersion: nextVersion, expectedChannel: nextChannel, archivePath }
    onProgress?.({ phase: 'verifying' })
    verifySignedArchive(check)
    const payloadDir = path.join(work, 'payload')
    await extractVerifiedZip(archivePath, payloadDir, next.entries, signal)
    abort(signal)
    workspace = prepareStagedUpdate({ installExe, payloadDir, archivePath, publicKey, currentManifest: current.manifest,
      nextManifest: next.manifest, currentVersion, currentChannel: releaseChannel(currentVersion), nextVersion, nextChannel })
    for (const [name, manifest] of [['current', current.manifest], ['next', next.manifest]]) {
      fs.writeFileSync(path.join(workspace, name + '.json'), manifest.bytes, { flag: 'wx', flush: true })
      fs.writeFileSync(path.join(workspace, name + '.sig'), manifest.signature, { flag: 'wx', flush: true })
    }
    persistManifest(cacheDir, currentVersion, current.manifest)
    persistManifest(cacheDir, nextVersion, next.manifest)
    let discard
    try { discard = disposableStage(workspace, next.entries) } catch { /* Preserve any unrecognized stage. */ }
    return { workspace, version: nextVersion, channel: nextChannel, discard }
  } catch (error) {
    // Only the freshly prepared workspace, never a previous rollback directory.
    if (workspace) await fsp.rm(workspace, { recursive: true, force: true })
    throw error
  } finally { await fsp.rm(work, { recursive: true, force: true }) }
}

module.exports = { stageWindowsRelease, rememberInstalledManifest }
