'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { TEST_VERSION, checkedName, signedManifest, verifySignedArchive } = require('../electron/update/stagedWindowsUpdate')

function fingerprint(file) {
  const before = fs.lstatSync(file)
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) throw Error('Not a regular package file: ' + file)
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const stat = fs.fstatSync(fd)
    if (before.dev !== stat.dev || before.ino !== stat.ino || before.size !== stat.size || before.mtimeMs !== stat.mtimeMs) throw Error('Package file changed: ' + file)
    const hash = crypto.createHash('sha256')
    const buffer = Buffer.allocUnsafe(256 * 1024)
    let count
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count))
    const after = fs.fstatSync(fd)
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw Error('Package file changed: ' + file)
    return { size: stat.size, sha256: hash.digest('hex') }
  } finally { fs.closeSync(fd) }
}

function inventory(root, relative = '') {
  const dir = path.resolve(root, relative)
  const stat = fs.lstatSync(dir)
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync.native(dir) !== dir) throw Error('Linked package directory: ' + dir)
  return fs.readdirSync(dir).sort().flatMap(name => {
    const entry = relative ? relative + '/' + name : name
    const full = path.join(dir, name)
    const stat = fs.lstatSync(full)
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      if (!relative && !['resources', 'locales'].includes(name)) throw Error('Unexpected packaged directory: ' + name)
      if (relative) checkedName(entry)
      return inventory(root, entry)
    }
    checkedName(entry)
    return [{ path: entry, ...fingerprint(full) }]
  })
}

function signWindowsPackage({ runtimeDir, archivePath, version, channel, privateKey, publicKey }) {
  if (!privateKey || !publicKey) throw Error('Atlas-only signing secret and pinned public key are required')
  let signingKey, pinnedKey
  try {
    signingKey = privateKey.type === 'private' ? privateKey : crypto.createPrivateKey(privateKey)
    pinnedKey = publicKey.type === 'public' ? publicKey : crypto.createPublicKey(publicKey)
  } catch {
    throw Error('Invalid Atlas signing key or public key pin')
  }
  if (signingKey.asymmetricKeyType !== 'ed25519' || pinnedKey.asymmetricKeyType !== 'ed25519' ||
    !crypto.createPublicKey(signingKey).export({ format: 'der', type: 'spki' }).equals(pinnedKey.export({ format: 'der', type: 'spki' }))) {
    throw Error('Atlas signing key does not match pinned Ed25519 public key')
  }
  if (path.basename(archivePath) !== 'Atlas-' + version + '-windows-x64.zip') throw Error('Unexpected update archive filename')
  const bytes = Buffer.from(JSON.stringify({
    schema: 2, product: 'Atlas', platform: 'win32', arch: 'x64', version, channel,
    activationProtocol: 1,
    ...(channel === 'test' ? {} : { testOriginProtocol: 1 }),
    archive: { name: path.basename(archivePath), ...fingerprint(archivePath) },
    files: inventory(runtimeDir),
  }) + '\n')
  const signature = crypto.sign(null, bytes, signingKey)
  const manifest = { bytes, signature }
  signedManifest(manifest, pinnedKey, version, channel)
  verifySignedArchive({ manifest, publicKey: pinnedKey, expectedVersion: version, expectedChannel: channel, archivePath: path.resolve(archivePath) })
  return manifest
}

function verifyTestOriginMetadata(runtimeDir, version, pin) {
  // Reject symlinks, hardlinks and unknown paths before parsing candidate metadata.
  inventory(runtimeDir)
  const asar = require('@electron/asar')
  const archive = path.join(runtimeDir, 'resources', 'app.asar')
  // Do not load the candidate's module code or use its dependencies.
  const read = name => {
    const info = asar.statFile(archive, name, false)
    if (!info || info.link || info.unpacked || !Number.isSafeInteger(info.size) || info.size > 65536) {
      throw Error('Invalid test metadata in application archive: ' + name)
    }
    return asar.extractFile(archive, name)
  }
  if (JSON.parse(read('package.json')).version !== version ||
      !read('build/atlas-windows-update-public.pem').equals(fs.readFileSync(pin))) {
    throw Error('Test build version or packaged signing key does not match trusted inputs')
  }
}

if (require.main === module) {
  try {
    const [runtimeDir, archivePath, version, channel, authorization] = process.argv.slice(2)
    if (channel === 'test' && (authorization !== '--test-origin' || !TEST_VERSION.test(version))) {
      throw Error('Test origin signing requires explicit --test-origin and a unique test version')
    }
    if (channel !== 'test' && authorization) throw Error('Unexpected signing option')
    const pin = path.join(__dirname, '..', 'build', 'atlas-windows-update-public.pem')
    if (channel === 'test') verifyTestOriginMetadata(runtimeDir, version, pin)
    const manifest = signWindowsPackage({
      runtimeDir, archivePath, version, channel,
      privateKey: process.env.ATLAS_WINDOWS_SIGNING_PRIVATE_KEY,
      publicKey: fs.existsSync(pin) ? fs.readFileSync(pin) : null,
    })
    fs.writeFileSync(archivePath + '.staged.json', manifest.bytes, { flag: 'wx' })
    fs.writeFileSync(archivePath + '.staged.sig', manifest.signature, { flag: 'wx' })
    console.log('Signed Atlas ' + version + ' Windows runtime manifest and archive digest verified.')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

module.exports = { signWindowsPackage, verifyTestOriginMetadata }
