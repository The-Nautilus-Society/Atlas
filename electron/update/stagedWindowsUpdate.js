'use strict'

// Offline transaction foundation for #567. Not connected to Electron's live
// updater: release signing, archive download/extraction, process/DB draining,
// and a separately trusted Windows helper must be implemented and tested first.
// Electron treats app.asar as a virtual directory, even in Node mode.
// The signed inventory authenticates its physical archive bytes, not the
// virtual filesystem. Use Electron's unpatched filesystem when available.
let fs
try { fs = require('original-fs') } catch { fs = require('node:fs') }
const path = require('node:path')
const crypto = require('node:crypto')

// Testing builds have an exact per-workflow-run and attempt version. They
// can be authenticated as the CURRENT runtime, never as a feed/next target.
const OFFICIAL_VERSION = /^\d+\.\d+\.\d+(?:-nightly\.\d+)?$/
const TEST_VERSION = /^\d+\.\d+\.\d+-test\.\d+\.\d+$/
const runtimeVersion = v => typeof v === 'string' && (OFFICIAL_VERSION.test(v) || TEST_VERSION.test(v))
const runtimeChannel = v => TEST_VERSION.test(v) ? 'test' : v.includes('-nightly.') ? 'nightly' : 'stable'

const MANIFEST_LIMIT = 8 * 1024 * 1024
const APP_FILES = new Set([
  'atlas.exe', 'chrome_100_percent.pak', 'chrome_200_percent.pak',
  'd3dcompiler_47.dll', 'dxcompiler.dll', 'dxil.dll', 'ffmpeg.dll',
  'icudtl.dat', 'libegl.dll', 'libglesv2.dll', 'license.electron.txt',
  'licenses.chromium.html', 'resources.pak', 'snapshot_blob.bin',
  'v8_context_snapshot.bin', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json',
  'vulkan-1.dll',
])

function fail(message) {
  throw new Error(message)
}

function checkedName(name) {
  // Deliberately use Windows rules even in Linux fixtures. Reject path aliases
  // and non-ASCII filenames until the native helper can validate them reliably.
  if (typeof name !== 'string' || !name.length || name.length > 240) fail('Invalid update path')
  const parts = name.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[^\x20-\x7e]|[<>:"\\|?*]|[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$|clock\$) *(?:\.|$)/i.test(part)) {
      fail('Unsafe update path: ' + name)
    }
  }
  const root = parts[0].toLowerCase()
  // Never move/delete user data, launchers, game files, portable markers,
  // the installer/uninstaller, update journal, or arbitrary root files.
  if (parts.length === 1 ? !APP_FILES.has(root) : !['resources', 'locales'].includes(root)) {
    fail('Path is not an Atlas runtime file: ' + name)
  }
  return parts
}

function parseSignedManifest(manifest, publicKey, expectedVersion, expectedChannel) {
  if (!manifest || !publicKey || typeof expectedVersion !== 'string') fail('Trusted update manifest and key required')
  const { bytes, signature } = manifest
  if (!Buffer.isBuffer(bytes) || bytes.length > MANIFEST_LIMIT ||
      !Buffer.isBuffer(signature) || signature.length !== 64) {
    fail('Invalid signed update manifest')
  }
  const key = publicKey.type === 'public' ? publicKey : crypto.createPublicKey(publicKey)
  if (key.asymmetricKeyType !== 'ed25519' || !crypto.verify(null, bytes, key, signature)) {
    fail('Manifest signature verification failed')
  }
  const parsed = JSON.parse(bytes.toString('utf8'))
  const { schema, product, platform, arch, version, channel, files } = parsed
  if (![1, 2].includes(schema) || product !== 'Atlas' || platform !== 'win32' || arch !== 'x64' ||
      version !== expectedVersion || channel !== expectedChannel ||
      !runtimeVersion(version) || channel !== runtimeChannel(version) ||
      (channel === 'test' && schema !== 2) ||
      !Array.isArray(files) || !files.length || files.length > 30000) {
    fail('Manifest does not match the selected Atlas Windows release')
  }
  if (schema === 2 && (!parsed.archive || parsed.archive.name !== 'Atlas-' + version + '-windows-x64.zip' ||
    !Number.isSafeInteger(parsed.archive.size) || parsed.archive.size <= 0 || !/^[0-9a-f]{64}$/.test(parsed.archive.sha256))) {
    fail('Invalid signed update archive metadata')
  }
  const names = new Map()
  const entries = new Map()
  for (const entry of files) {
    const parts = checkedName(entry.path)
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      fail('Invalid update file metadata')
    }
    for (let i = 1; i <= parts.length; i++) {
      const name = parts.slice(0, i).join('/')
      const lower = name.toLowerCase()
      if (names.has(lower) && names.get(lower) !== name) fail('Case-colliding update paths')
      names.set(lower, name)
      if (i < parts.length && entries.has(lower)) fail('File used as update directory')
    }
    const lower = entry.path.toLowerCase()
    if (entries.has(lower)) fail('Duplicate update path')
    entries.set(lower, entry)
  }
  for (const name of entries.keys()) {
    const parts = name.split('/')
    for (let i = 1; i < parts.length; i++) {
      if (entries.has(parts.slice(0, i).join('/'))) fail('File used as update directory')
    }
  }
  if (entries.get('atlas.exe')?.path !== 'Atlas.exe' ||
      entries.get('resources/app.asar')?.path !== 'resources/app.asar') {
    fail('Atlas executable and application archive are required')
  }
  return { entries, archive: schema === 2 ? parsed.archive : null }
}

function signedManifest(manifest, publicKey, expectedVersion, expectedChannel) {
  return parseSignedManifest(manifest, publicKey, expectedVersion, expectedChannel).entries
}

// Call before listing or extracting archive contents. The verified archive
// must remain in private, immutable staging; reverify after any path handoff.
function verifySignedArchive({ manifest, publicKey, expectedVersion, expectedChannel, archivePath }) {
  const { archive } = parseSignedManifest(manifest, publicKey, expectedVersion, expectedChannel)
  if (!archive) fail('Signed archive metadata is required (manifest schema 2)')
  if (typeof archivePath !== 'string' || !path.isAbsolute(archivePath)) fail('Expected absolute update archive path')
  const root = realDirectory(path.dirname(archivePath))
  const found = inspect(root, [path.basename(archivePath)])
  if (!fileMatches(found, archive)) fail('Update archive does not match signed manifest')
  return archive
}

function samePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function realDirectory(dir) {
  const resolved = path.resolve(dir)
  const stat = fs.lstatSync(resolved)
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      !samePath(fs.realpathSync.native(resolved), resolved)) {
    fail('Update directory must be a real, non-linked directory: ' + resolved)
  }
  return resolved
}

function targetDirectory(installExe) {
  if (typeof installExe !== 'string' || !path.isAbsolute(installExe) ||
    path.basename(installExe) !== 'Atlas.exe') fail('Expected the running Atlas.exe path')
  return realDirectory(path.dirname(installExe))
}

function inspect(root, parts) {
  let current = root
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i])
    let stat
    try {
      stat = fs.lstatSync(current)
    } catch (err) {
      if (err.code === 'ENOENT') return { file: path.join(root, ...parts), stat: null }
      throw err
    }
    if (stat.isSymbolicLink() || !samePath(fs.realpathSync.native(current), current)) {
      fail('Linked update path rejected: ' + current)
    }
    if (i === parts.length - 1) return { file: current, stat }
    if (!stat.isDirectory()) fail('Update path parent is not a directory: ' + current)
  }
  fail('Missing update path')
}

function lookup(root, entry) {
  return inspect(root, checkedName(entry.path))
}

function fileMatches(found, entry) {
  if (!found.stat || !found.stat.isFile() || found.stat.nlink !== 1 ||
      found.stat.size !== entry.size) return false
  const fd = fs.openSync(found.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== entry.size ||
        stat.dev !== found.stat.dev || stat.ino !== found.stat.ino) return false
    const hash = crypto.createHash('sha256')
    const buffer = Buffer.allocUnsafe(256 * 1024)
    let length
    while ((length = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, length))
    }
    const after = fs.fstatSync(fd)
    return after.size === stat.size && after.mtimeMs === stat.mtimeMs &&
      samePath(fs.realpathSync.native(found.file), found.file) && hash.digest('hex') === entry.sha256
  } finally {
    fs.closeSync(fd)
  }
}

function verified(root, entry) {
  const found = lookup(root, entry)
  if (!fileMatches(found, entry)) fail('Update file does not match signed manifest: ' + entry.path)
  return found.file
}

function parents(root, entry) {
  const parts = checkedName(entry.path)
  for (let i = 1; i < parts.length; i++) {
    const found = inspect(root, parts.slice(0, i))
    if (!found.stat) fs.mkdirSync(found.file)
    else if (!found.stat.isDirectory()) fail('Update parent is not a directory: ' + found.file)
  }
}

function plan(options) {
  const oldFiles = signedManifest(options.currentManifest, options.publicKey, options.currentVersion, options.currentChannel)
  const newFiles = signedManifest(options.nextManifest, options.publicKey, options.nextVersion, options.nextChannel)
  if (!OFFICIAL_VERSION.test(options.nextVersion) ||
      (options.currentChannel === 'test' && JSON.parse(options.nextManifest.bytes).testOriginProtocol !== 1)) {
    fail('Selected release does not support verified test-build migration')
  }
  if (options.currentVersion === options.nextVersion) fail('Update is already installed')
  // A valid signature does not by itself prevent replay of an older release.
  // Channel switching may legitimately move backwards across branches; the
  // trusted updater must separately preserve its installed-channel baseline.
  if (options.currentChannel === options.nextChannel) {
    const oldParts = options.currentVersion.match(/\d+/g).map(BigInt)
    const newParts = options.nextVersion.match(/\d+/g).map(BigInt)
    const firstChange = newParts.findIndex((part, i) => part !== oldParts[i])
    if (firstChange === -1 || newParts[firstChange] < oldParts[firstChange]) fail('Older update rejected')
  }
  for (const [key, entry] of newFiles) {
    if (oldFiles.has(key) && oldFiles.get(key).path !== entry.path) fail('Update path spelling changed')
  }
  return { oldFiles, newFiles }
}

function preflight(installDir, { oldFiles, newFiles }) {
  for (const entry of oldFiles.values()) verified(installDir, entry)
  for (const [key, entry] of newFiles) {
    // Existing untracked files are not ours. Never overwrite them even when
    // signed release metadata would otherwise authorize this destination.
    if (!oldFiles.has(key) && lookup(installDir, entry).stat) {
      fail('Update would replace an untracked file: ' + entry.path)
    }
  }
}

function workspaceRoots(installDir, workspace) {
  const root = realDirectory(workspace)
  if (!samePath(path.dirname(root), installDir) || !/^\.atlas-update-[A-Za-z0-9]+$/.test(path.basename(root))) {
    fail('Update workspace belongs to another installation')
  }
  return {
    root,
    staged: realDirectory(path.join(root, 'payload')),
    rollback: realDirectory(path.join(root, 'rollback')),
    started: path.join(root, 'activation.started'),
    complete: path.join(root, 'activation.complete'),
  }
}

function prepareStagedUpdate(options) {
  const installDir = targetDirectory(options.installExe)
  const sourceDir = realDirectory(options.payloadDir)
  // Payload must have been extracted into a separate trusted scratch area.
  const relative = path.relative(installDir, sourceDir)
  const reverse = path.relative(sourceDir, installDir)
  const inside = rel => rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))
  if (inside(relative) || inside(reverse)) fail('Payload must be outside the installation')
  const files = plan(options)
  const next = parseSignedManifest(options.nextManifest, options.publicKey, options.nextVersion, options.nextChannel)
  if (next.archive) verifySignedArchive({ manifest: options.nextManifest, publicKey: options.publicKey,
    expectedVersion: options.nextVersion, expectedChannel: options.nextChannel, archivePath: options.archivePath })
  preflight(installDir, files)

  // A writable portable installation can stage locally. No elevation, registry
  // changes or weakened executable ACLs for a protected Program Files install.
  const workspace = fs.mkdtempSync(path.join(installDir, '.atlas-update-'))
  try {
    fs.mkdirSync(path.join(workspace, 'payload'))
    fs.mkdirSync(path.join(workspace, 'rollback'))
    const roots = workspaceRoots(installDir, workspace)
    for (const entry of files.newFiles.values()) {
      const source = verified(sourceDir, entry)
      parents(roots.staged, entry)
      fs.copyFileSync(source, lookup(roots.staged, entry).file, fs.constants.COPYFILE_EXCL)
      verified(roots.staged, entry)
    }
    return workspace
  } catch (err) {
    // Only this freshly created workspace; never recurse into the installation.
    fs.rmSync(workspace, { recursive: true, force: true })
    throw err
  }
}

async function requireColdBackup(options, installDir) {
  if (typeof options.assertExclusive !== 'function' || await options.assertExclusive(installDir) !== true) {
    fail('Exclusive, offline Atlas maintenance required')
  }
  if (typeof options.assertVerifiedBackup !== 'function' ||
      await options.assertVerifiedBackup({ installDir, version: options.currentVersion }) !== true) {
    fail('Verified local rollback backup required')
  }
}

// Preflight every recovery operation before changing any files. The retained
// signed old/new manifests and exact installation path must be provided again
// by the trusted helper, not accepted from a mutable journal or renderer.
function restore(installDir, roots, files) {
  const restoreOld = []
  const removeNew = []
  for (const [key, entry] of files.oldFiles) {
    const saved = lookup(roots.rollback, entry)
    const live = lookup(installDir, entry)
    if (!saved.stat) {
      if (!fileMatches(live, entry)) fail('Cannot locate original runtime file: ' + entry.path)
      continue
    }
    if (!fileMatches(saved, entry)) fail('Rollback file verification failed: ' + entry.path)
    if (live.stat) {
      const replacement = files.newFiles.get(key)
      if (!replacement || !fileMatches(live, replacement)) fail('Unrecognized live file; rollback stopped: ' + entry.path)
    }
    restoreOld.push(entry)
  }
  for (const [key, entry] of files.newFiles) {
    if (files.oldFiles.has(key)) continue
    const live = lookup(installDir, entry)
    if (!live.stat) continue
    if (lookup(roots.staged, entry).stat || !fileMatches(live, entry)) {
      fail('Unrecognized live file; rollback stopped: ' + entry.path)
    }
    removeNew.push(entry)
  }
  for (const entry of removeNew) fs.unlinkSync(verified(installDir, entry))
  for (const entry of restoreOld) {
    const saved = verified(roots.rollback, entry)
    const live = lookup(installDir, entry)
    if (live.stat) {
      fs.unlinkSync(verified(installDir, files.newFiles.get(entry.path.toLowerCase())))
    }
    parents(installDir, entry)
    fs.renameSync(saved, lookup(installDir, entry).file)
  }
  for (const entry of files.oldFiles.values()) verified(installDir, entry)
}

async function activateStagedUpdate(options) {
  const installDir = targetDirectory(options.installExe)
  const roots = workspaceRoots(installDir, options.workspace)
  await requireColdBackup(options, installDir)
  const files = plan(options)
  preflight(installDir, files)
  for (const entry of files.newFiles.values()) verified(roots.staged, entry)
  if (fs.readdirSync(roots.rollback).length) fail('Existing rollback files must be recovered first')

  // The trusted restart helper must retain the signed manifests and use this
  // marker to identify unfinished activation before launching the new Atlas.
  fs.writeFileSync(roots.started, '', { flag: 'wx', flush: true })
  try {
    for (const entry of files.oldFiles.values()) {
      const source = verified(installDir, entry)
      parents(roots.rollback, entry)
      fs.renameSync(source, lookup(roots.rollback, entry).file)
    }
    for (const entry of files.newFiles.values()) {
      const source = verified(roots.staged, entry)
      parents(installDir, entry)
      const live = lookup(installDir, entry)
      if (live.stat) fail('Destination appeared during update: ' + entry.path)
      fs.renameSync(source, live.file)
      verified(installDir, entry)
    }
    fs.writeFileSync(roots.complete, '', { flag: 'wx', flush: true })
    // Do not prune old program files until the native restart health check and
    // rollback protocol have been implemented and verified.
    return { version: options.nextVersion, workspace: roots.root, healthCheckRequired: true }
  } catch (err) {
    try {
      restore(installDir, roots, files)
    } catch (rollbackError) {
      throw new Error('Activation interrupted; retained rollback files: ' + roots.root, {
        cause: new AggregateError([err, rollbackError]),
      })
    }
    throw new Error('Activation failed; previous runtime restored', { cause: err })
  }
}

async function recoverStagedUpdate(options) {
  const installDir = targetDirectory(options.installExe)
  const roots = workspaceRoots(installDir, options.workspace)
  if (typeof options.assertExclusive !== 'function' || await options.assertExclusive(installDir) !== true) {
    fail('Exclusive, offline Atlas maintenance required')
  }
  if (!fs.lstatSync(roots.started).isFile()) fail('No interrupted activation to recover')
  restore(installDir, roots, plan(options))
  return { recovered: true, workspace: roots.root }
}

module.exports = {
  OFFICIAL_VERSION, TEST_VERSION, runtimeVersion, runtimeChannel,
  signedManifest, verifySignedArchive, checkedName, prepareStagedUpdate, activateStagedUpdate, recoverStagedUpdate, runtimeFs: fs,
}
