'use strict'

// Trusted Nightly checkout, never candidate checkout or candidate execution.
const fs = require('node:fs')
const fsp = fs.promises
const path = require('node:path')
const { createHash } = require('node:crypto')
const { Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const unzipper = require('unzipper')
const { checkedName, TEST_VERSION } = require('../electron/update/stagedWindowsUpdate')
const { verifyTestOriginMetadata } = require('./sign-windows-update')

const REPO = 'The-Nautilus-Society/Atlas'
const WORKFLOW = '.github/workflows/browse-discovery-packaged-qa.yml'
const MAX_ARCHIVE = 4 * 1024 ** 3
const MAX_EXPANDED = 8 * 1024 ** 3
const id = value => /^[1-9]\d{0,15}$/.test(value)
const fail = message => { throw Error(message) }

function parseApproval(env) {
  const approval = {
    artifactId: env.TEST_ARTIFACT_ID, runId: env.TEST_RUN_ID, attempt: env.TEST_RUN_ATTEMPT,
    sha: env.TEST_HEAD_SHA, digest: env.TEST_ARTIFACT_DIGEST, branch: env.TEST_BRANCH,
  }
  if (![approval.artifactId, approval.runId, approval.attempt].every(id) ||
      !/^[0-9a-f]{40}$/.test(approval.sha) || !/^sha256:[0-9a-f]{64}$/.test(approval.digest) ||
      typeof approval.branch !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(approval.branch) ||
      /\.\.|\/\/|\/$/.test(approval.branch) || ['main', 'nightly'].includes(approval.branch)) {
    fail('Explicit test artifact ID, run ID/attempt, head SHA, digest, and feature branch required')
  }
  return approval
}

function validateArtifactIdentity(approval, artifact, run, workflow) {
  const linked = artifact.workflow_run
  if (String(artifact.id) !== approval.artifactId || artifact.expired !== false ||
      artifact.name !== 'atlas-browse-test-win-' + approval.sha ||
      artifact.digest !== approval.digest || !Number.isSafeInteger(artifact.size_in_bytes) ||
      artifact.size_in_bytes < 1 || artifact.size_in_bytes > MAX_ARCHIVE ||
      !linked || String(linked.id) !== approval.runId || linked.head_sha !== approval.sha ||
      linked.head_branch !== approval.branch ||
      String(run.id) !== approval.runId || String(run.run_attempt) !== approval.attempt ||
      run.head_sha !== approval.sha || run.head_branch !== approval.branch ||
      run.status !== 'completed' || run.conclusion !== 'success' ||
      !['push', 'workflow_dispatch'].includes(run.event) ||
      run.repository?.full_name !== REPO || run.head_repository?.full_name !== REPO ||
      linked.repository_id !== run.repository.id || linked.head_repository_id !== run.head_repository.id ||
      workflow.path !== WORKFLOW || ![WORKFLOW, WORKFLOW + '@refs/heads/' + approval.branch].includes(run.path) || run.workflow_id !== workflow.id ||
      !(Date.parse(artifact.created_at) >= Date.parse(run.run_started_at)) ||
      !(Date.parse(artifact.created_at) <= Date.parse(run.updated_at))) {
    fail('Artifact does not match the explicitly approved successful Atlas Windows QA workflow attempt')
  }
  return artifact.size_in_bytes
}

// Never send the GitHub bearer token to its signed artifact storage redirect.
async function downloadArtifact(approval, expectedSize, destination, token, fetcher = globalThis.fetch) {
  const u = 'https://api.github.com/repos/' + REPO + '/actions/artifacts/' + approval.artifactId + '/zip'
  const headers = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'User-Agent': 'Atlas test origin signer' }
  const signal = AbortSignal.timeout(20 * 60 * 1000)
  const redirect = await fetcher(u, { headers, redirect: 'manual', signal })
  if (redirect.status !== 302) fail('GitHub did not provide an artifact download redirect')
  const url = new URL(redirect.headers.get('location'))
  await redirect.body?.cancel()
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !(url.hostname.endsWith('.blob.core.windows.net') || url.hostname.endsWith('.actions.githubusercontent.com'))) {
    fail('Unexpected GitHub artifact storage host')
  }
  const response = await fetcher(url.href, { redirect: 'error', credentials: 'omit', signal })
  if (!response.ok || !response.body) fail('Artifact download failed')
  let bytes = 0
  const hash = createHash('sha256')
  const bound = new Transform({ transform(chunk, _, cb) {
    bytes += chunk.length
    if (bytes > expectedSize) return cb(Error('Artifact exceeds approved size'))
    hash.update(chunk); cb(null, chunk)
  } })
  await pipeline(response.body, bound, fs.createWriteStream(destination, { flags: 'wx' }), { signal })
  if (bytes !== expectedSize || 'sha256:' + hash.digest('hex') !== approval.digest) fail('Artifact size/digest differs from approval')
}

function regularEntry(entry, max) {
  const attr = entry.externalFileAttributes >>> 0
  const unixType = (attr >>> 16) & 0xf000
  if (entry.type !== 'File' || entry.flags & 1 || attr & 0x400 ||
      (unixType && unixType !== 0x8000) || ![0, 8].includes(entry.compressionMethod) ||
      !Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 ||
      entry.uncompressedSize > max) fail('Unsafe artifact ZIP entry')
}

async function extractFile(entry, destination) {
  let bytes = 0
  const bound = new Transform({ transform(chunk, _, cb) {
    bytes += chunk.length
    if (bytes > entry.uncompressedSize) return cb(Error('Artifact entry expanded beyond its declared size'))
    cb(null, chunk)
  } })
  await pipeline(entry.stream(), bound, fs.createWriteStream(destination, { flags: 'wx' }))
  if (bytes !== entry.uncompressedSize) fail('Artifact entry size mismatch')
}

async function extractTestArtifact(archivePath, root, approval) {
  const outer = await unzipper.Open.file(archivePath)
  if (outer.files.length !== 2) fail('Expected only the portable Windows test ZIP and README')
  const readme = outer.files.find(entry => entry.path === 'README.txt')
  const prefix = 'Atlas-'
  const suffix = '-browse-test-' + approval.sha.slice(0, 12) + '-windows-x64.zip'
  const entry = outer.files.find(entry => entry.path.startsWith(prefix) && entry.path.endsWith(suffix))
  if (!entry || !readme) fail('Unexpected artifact layout')
  regularEntry(readme, 65536)
  regularEntry(entry, MAX_ARCHIVE)
  const version = entry.path.slice(prefix.length, -suffix.length)
  if (!TEST_VERSION.test(version) || !version.endsWith('-test.' + approval.runId + '.' + approval.attempt)) fail('Artifact has the wrong test run/attempt version')
  const inner = path.join(root, 'candidate.zip')
  await extractFile(entry, inner)
  const zip = await unzipper.Open.file(inner)
  if (zip.files.length < 3 || zip.files.length > 30001) fail('Unexpected runtime inventory size')
  // The known QA generator emits files only, not directory/link entries.
  // Validate every name and collision before writing the first runtime byte.
  const names = new Map(), files = new Set()
  let total = 0, portable = false
  for (const file of zip.files) {
    regularEntry(file, MAX_EXPANDED)
    total += file.uncompressedSize
    if (total > MAX_EXPANDED) fail('Test runtime expansion exceeds limit')
    if (file.path === 'portable.txt') {
      if (portable || file.uncompressedSize !== 0) fail('Unexpected portable marker')
      portable = true
      continue
    }
    const parts = checkedName(file.path)
    const key = file.path.toLowerCase()
    if (files.has(key)) fail('Duplicate test runtime path')
    files.add(key)
    for (let i = 1; i <= parts.length; i++) {
      const name = parts.slice(0, i).join('/'), lower = name.toLowerCase()
      if (names.has(lower) && names.get(lower) !== name) fail('Case-colliding test runtime paths')
      names.set(lower, name)
    }
  }
  if (!portable || !files.has('atlas.exe') || !files.has('resources/app.asar')) fail('Incomplete portable test runtime')
  for (const key of files) {
    const parts = key.split('/')
    for (let i = 1; i < parts.length; i++) if (files.has(parts.slice(0, i).join('/'))) fail('Test runtime file used as directory')
  }
  const runtimeDir = path.join(root, 'runtime')
  await fsp.mkdir(runtimeDir)
  for (const file of zip.files) {
    if (file.path === 'portable.txt') continue
    const destination = path.join(runtimeDir, ...checkedName(file.path))
    await fsp.mkdir(path.dirname(destination), { recursive: true })
    await extractFile(file, destination)
  }
  return { version, runtimeDir }
}

async function main() {
  if (process.env.GITHUB_REPOSITORY !== REPO || !process.env.GITHUB_TOKEN || !process.env.RUNNER_TEMP) fail('Only the trusted Atlas workflow may fetch the approved artifact')
  const approval = parseApproval(process.env)
  const token = process.env.GITHUB_TOKEN
  const api = async endpoint => {
    const response = await fetch('https://api.github.com/repos/' + REPO + '/actions/' + endpoint, {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'User-Agent': 'Atlas test origin signer' },
      redirect: 'error', signal: AbortSignal.timeout(30000),
    })
    if (!response.ok) fail('GitHub QA metadata unavailable')
    return response.json()
  }
  const [artifact, run, workflow] = await Promise.all([
    api('artifacts/' + approval.artifactId), api('runs/' + approval.runId),
    api('workflows/' + path.posix.basename(WORKFLOW)),
  ])
  const size = validateArtifactIdentity(approval, artifact, run, workflow)
  const root = path.join(fs.realpathSync.native(process.env.RUNNER_TEMP), 'atlas-test-origin')
  await fsp.mkdir(root)
  const archivePath = path.join(root, 'artifact.zip')
  await downloadArtifact(approval, size, archivePath, token)
  const { runtimeDir, version } = await extractTestArtifact(archivePath, root, approval)
  verifyTestOriginMetadata(runtimeDir, version, path.join(__dirname, '..', 'build', 'atlas-windows-update-public.pem'))
  fs.writeFileSync(path.join(root, 'version.txt'), version, { flag: 'wx' })
  console.log('Verified explicitly approved Windows test origin ' + version + ' at head ' + approval.sha)
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { parseApproval, validateArtifactIdentity, downloadArtifact, extractTestArtifact }
