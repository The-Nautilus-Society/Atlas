'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { load } = require('js-yaml')
const semver = require('semver')
const { signedManifest, verifySignedArchive } = require('../electron/update/stagedWindowsUpdate')

async function digest(file, algorithm, encoding = 'hex') {
  const hash = createHash(algorithm)
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest(encoding)
}

function requirements(platform, channel, version, signingRequired = false) {
  if (!['windows', 'linux'].includes(platform) || !['nightly', 'latest'].includes(channel)) throw Error('Invalid platform/channel')
  const zip = 'Atlas-' + version + '-windows-x64.zip'
  return {
    manifest: channel + (platform === 'linux' ? '-linux' : '') + '.yml',
    patterns: platform === 'windows'
      ? [/\.exe$/, /\.exe\.blockmap$/, zip, zip + '.sha256', ...(signingRequired ? [zip + '.staged.sig', zip + '.staged.json'] : [])]
      : [/\.AppImage$/, /\.deb$/, /\.pacman$/],
  }
}

function validateNames(names, patterns) {
  for (const pattern of patterns) {
    const matches = names.filter(name => typeof pattern === 'string' ? name === pattern : pattern.test(name))
    if (matches.length !== 1) throw Error('Expected exactly one asset matching ' + pattern)
  }
}

async function localAssets(dir, platform, channel, version, signingRequired, publicKey) {
  const { manifest, patterns } = requirements(platform, channel, version, signingRequired)
  // GitHub's publisher replaces spaces in installer names before upload.
  // Match that established name, so both the feed and blockmap resolve.
  for (const name of fs.readdirSync(dir).filter(n => n.includes(' ') && /\.exe(\.blockmap)?$/.test(n))) {
    const safe = name.replace(/ /g, '-')
    if (fs.existsSync(path.join(dir, safe))) throw Error('Colliding package names')
    fs.renameSync(path.join(dir, name), path.join(dir, safe))
  }
  const names = fs.readdirSync(dir)
  validateNames(names, patterns)
  const files = patterns.map(p => names.find(n => typeof p === 'string' ? n === p : p.test(n)))
  const info = load(fs.readFileSync(path.join(dir, manifest), 'utf8'))
  if (info.version !== version || !Array.isArray(info.files) || !info.files.length) throw Error('Unexpected updater manifest')
  for (const entry of info.files) {
    if (!files.includes(entry.url) || await digest(path.join(dir, entry.url), 'sha512', 'base64') !== entry.sha512) throw Error('Manifest file/hash mismatch: ' + entry.url)
  }
  const primary = info.files.find(f => f.url === info.path)
  if (!primary || primary.sha512 !== info.sha512 || !info.files.some(f => (platform === 'windows' ? /\.exe$/ : /\.AppImage$/).test(f.url))) throw Error('Invalid updater package')
  if (platform === 'windows') {
    if (!files.includes(primary.url + '.blockmap')) throw Error('Missing matching installer blockmap')
    const zip = files.find(n => n.endsWith('.zip'))
    const checksum = fs.readFileSync(path.join(dir, zip + '.sha256'), 'utf8').trim()
    if (checksum !== await digest(path.join(dir, zip), 'sha256') + '  ' + zip) throw Error('Invalid ZIP checksum')
    if (signingRequired) verifySignedArchive({
      archivePath: path.resolve(dir, zip), publicKey, expectedVersion: version, expectedChannel: channel === 'nightly' ? 'nightly' : 'stable',
      manifest: { bytes: fs.readFileSync(path.join(dir, zip + '.staged.json')), signature: fs.readFileSync(path.join(dir, zip + '.staged.sig')) },
    })
  }
  return { files, manifest }
}

async function publishPlatform({ dir, platform, channel, version, release, upload, promote, signingRequired = platform === 'windows', publicKey, readRemoteFile }) {
  const { manifest, patterns } = requirements(platform, channel, version, signingRequired)
  if (platform === 'windows' && signingRequired && !publicKey) throw Error('Atlas Windows release public key pin required')
  const before = await release()
  const existing = before.assets.filter(a => a.state === 'uploaded')
  if (existing.some(a => a.name === manifest)) {
    validateNames(existing.map(a => a.name), patterns)
    if (existing.filter(a => a.name === manifest || patterns.some(p => typeof p === 'string' ? p === a.name : p.test(a.name))).some(a => !/^sha256:[a-f0-9]{64}$/.test(a.digest))) throw Error('Completed platform missing remote asset digests')
    if (platform === 'windows' && signingRequired) {
      // A retry may have stopped just before promoting its draft. Reverify
      // the existing signed bytes and compare their archive hash to GitHub's
      // verified asset metadata; do not trust a marker's presence alone.
      const zip = 'Atlas-' + version + '-windows-x64.zip'
      const readVerified = async name => {
        const bytes = await readRemoteFile(name)
        const asset = existing.find(a => a.name === name)
        if (!Buffer.isBuffer(bytes) || 'sha256:' + createHash('sha256').update(bytes).digest('hex') !== asset.digest) throw Error('Remote signed metadata digest mismatch')
        return bytes
      }
      const bytes = await readVerified(zip + '.staged.json')
      const signature = await readVerified(zip + '.staged.sig')
      signedManifest({ bytes, signature }, publicKey, version, channel === 'nightly' ? 'nightly' : 'stable')
      const parsed = JSON.parse(bytes)
      const remote = existing.find(a => a.name === zip)
      if (parsed.schema !== 2 || remote.digest !== 'sha256:' + parsed.archive.sha256 || remote.size !== parsed.archive.size) throw Error('Remote signed archive mismatch')
    }
    // A manifest commits this platform. Never replace a published package
    // with nondeterministic bytes from a rerun.
    await promote(before)
    return
  }
  const local = await localAssets(dir, platform, channel, version, signingRequired, publicKey)
  for (const name of [...local.files, local.manifest]) {
    const sha = 'sha256:' + await digest(path.join(dir, name), 'sha256')
    const current = (await release()).assets.find(a => a.name === name)
    if (current?.state !== 'uploaded' || current.digest !== sha) {
      await upload(path.join(dir, name), Boolean(current))
    }
    const remote = (await release()).assets.find(a => a.name === name)
    if (remote?.state !== 'uploaded' || remote.digest !== sha) throw Error('Remote asset not verified: ' + name)
  }
  await promote(await release())
}

async function main() {
  const [platform, channel, version] = process.argv.slice(2)
  const tag = 'v' + version
  if (!semver.valid(version)) throw Error('Invalid version')
  const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 })
  const releases = () => JSON.parse(gh('api', '--paginate', '--slurp', 'repos/{owner}/{repo}/releases?per_page=100')).flat()
  const found = releases().find(r => r.tag_name === tag)
  if (!found || found.prerelease !== (channel === 'nightly')) throw Error('Prepared release not found or incorrect channel: ' + tag)
  const release = () => JSON.parse(gh('api', 'repos/{owner}/{repo}/releases/' + found.id))
  // Both distribution channels require signed Windows assets. The workflow
  // cannot accidentally disable this by omitting an environment switch.
  const signingRequired = platform === 'windows'
  const publicKey = signingRequired ? fs.readFileSync(path.join(__dirname, '..', 'build', 'atlas-windows-update-public.pem')) : null
  await publishPlatform({
    dir: 'release', platform, channel, version, release, signingRequired, publicKey,
    upload: (file, replace) => gh('release', 'upload', tag, file, ...(replace ? ['--clobber'] : [])),
    readRemoteFile: name => execFileSync('gh', ['release', 'download', tag, '--pattern', name, '--output', '-'], { maxBuffer: 9 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] }),
    promote: r => {
      if (!r.draft) return
      // A delayed retry must not turn an older draft into the newest release.
      const newer = releases().some(other => !other.draft && other.prerelease === r.prerelease && semver.valid(other.tag_name) && semver.gt(other.tag_name, tag))
      if (newer) throw Error('A newer release is public; refusing to publish stale draft')
      gh('release', 'edit', tag, '--draft=false', ...(channel === 'nightly' ? ['--prerelease', '--latest=false'] : ['--latest']))
    },
  })
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1 })
module.exports = { publishPlatform }
