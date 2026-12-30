import { test, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { parseApproval, validateArtifactIdentity, downloadArtifact, extractTestArtifact } = require('../scripts/prepare-test-origin-artifact')
const sha = 'a'.repeat(40)
const digest = 'sha256:' + 'b'.repeat(64)
const repo = { id: 42, full_name: 'The-Nautilus-Society/Atlas' }
const p = '.github/workflows/browse-discovery-packaged-qa.yml'
const approval = parseApproval({ TEST_ARTIFACT_ID: '11', TEST_RUN_ID: '22', TEST_RUN_ATTEMPT: '2', TEST_HEAD_SHA: sha, TEST_ARTIFACT_DIGEST: digest, TEST_BRANCH: 'dot/test' })
const workflow = { id: 66, path: p }
const run = { id: 22, run_attempt: 2, path: p, workflow_id: 66, event: 'push', head_sha: sha, head_branch: 'dot/test', repository: repo, head_repository: repo,
  status: 'completed', conclusion: 'success', run_started_at: '2026-01-01T01:00:00Z', updated_at: '2026-01-01T01:15:00Z' }
const artifact = { id: 11, expired: false, name: 'atlas-browse-test-win-' + sha, size_in_bytes: 128, digest, created_at: '2026-01-01T01:10:00Z',
  workflow_run: { id: 22, repository_id: 42, head_repository_id: 42, head_sha: sha, head_branch: 'dot/test' } }

test('requires immutable artifact, exact same-repo successful reviewed run, branch, attempt, workflow and digest', () => {
  expect(validateArtifactIdentity(approval, artifact, run, workflow)).toBe(128)
  for (const changed of [{ ...artifact, id: 12 }, { ...artifact, expired: true }, { ...artifact, digest: 'sha256:' + 'c'.repeat(64) },
    { ...artifact, created_at: '2026-01-01T00:00:00Z' }, { ...artifact, size_in_bytes: 5 * 1024 ** 3 },
    { ...artifact, workflow_run: { ...artifact.workflow_run, head_repository_id: 99 } }]) {
    expect(() => validateArtifactIdentity(approval, changed, run, workflow)).toThrow()
  }
  for (const changed of [{ ...run, run_attempt: 3 }, { ...run, conclusion: 'failure' }, { ...run, head_sha: 'c'.repeat(40) },
    { ...run, head_branch: 'nightly' }, { ...run, event: 'pull_request' }, { ...run, workflow_id: 99 },
    { ...run, head_repository: { id: 99, full_name: 'fork/Atlas' } }]) {
    expect(() => validateArtifactIdentity(approval, artifact, changed, workflow)).toThrow()
  }
  expect(() => parseApproval({ TEST_ARTIFACT_ID: '11' })).toThrow()
  expect(() => parseApproval({ TEST_ARTIFACT_ID: '11', TEST_RUN_ID: '22', TEST_RUN_ATTEMPT: '2', TEST_HEAD_SHA: sha, TEST_ARTIFACT_DIGEST: digest, TEST_BRANCH: 'nightly' })).toThrow()
})

test('download checks exact bytes and never forwards bearer credentials to artifact storage', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-origin-download-'))
  try {
    const bytes = Buffer.from('artifact fixture')
    const expected = { ...approval, digest: 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex') }
    const calls = []
    const fetch = async (url, options) => {
      calls.push({ url, options })
      if (calls.length % 2 === 1) return new Response(null, { status: 302, headers: { location: 'https://fixture.blob.core.windows.net/asset' } })
      return new Response(bytes)
    }
    await downloadArtifact(expected, bytes.length, path.join(root, 'ok'), 'fixture-token', fetch)
    expect(calls[0].options.headers.Authorization).toBe('Bearer fixture-token')
    expect(calls[1].options.headers).toBeUndefined()
    expect(calls[1].options.credentials).toBe('omit')
    await expect(downloadArtifact({ ...expected, digest }, bytes.length, path.join(root, 'bad'), 'fixture-token', fetch)).rejects.toThrow(/digest/)
    await expect(downloadArtifact(expected, bytes.length - 1, path.join(root, 'size'), 'fixture-token', fetch)).rejects.toThrow(/size/)
    await expect(downloadArtifact(expected, bytes.length, path.join(root, 'redirect'), 'fixture-token',
      async () => new Response(null, { status: 302, headers: { location: 'https://example.com/asset' } }))).rejects.toThrow(/storage host/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

async function zipFixture(runFixture, { version = '0.9.21-test.22.2', forbidden = false } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-origin-zip-')))
  try {
    const innerDir = path.join(root, 'inner'), outerDir = path.join(root, 'outer'), dest = path.join(root, 'dest')
    for (const dir of [path.join(innerDir, 'resources'), outerDir, dest]) fs.mkdirSync(dir, { recursive: true })
    const exe = path.join(root, process.platform === 'win32' ? '7za.exe' : '7za')
    fs.copyFileSync(require('7zip-bin').path7za, exe); if (process.platform !== 'win32') fs.chmodSync(exe, 0o700)
    const files = { 'Atlas.exe': 'fixture exe', 'resources/app.asar': 'fixture app', 'portable.txt': '' }
    if (forbidden) files['data/data.db'] = 'must not extract'
    for (const [name, value] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(innerDir, name)), { recursive: true })
      fs.writeFileSync(path.join(innerDir, name), value)
    }
    const name = 'Atlas-' + version + '-browse-test-' + sha.slice(0, 12) + '-windows-x64.zip'
    function zip(cwd, archive, entries) {
      const result = spawnSync(exe, ['a', '-tzip', archive, ...entries], { cwd, encoding: 'utf8' })
      expect(result.status, result.stderr).toBe(0)
    }
    zip(innerDir, path.join(outerDir, name), Object.keys(files))
    fs.writeFileSync(path.join(outerDir, 'README.txt'), 'fixture')
    const archive = path.join(root, 'artifact.zip')
    zip(outerDir, archive, [name, 'README.txt'])
    await runFixture(archive, dest)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
}

test('unpacks exact runtime files and excludes portable marker from the signed runtime inventory', async () => zipFixture(async (archive, dest) => {
  const result = await extractTestArtifact(archive, dest, approval)
  expect(result.version).toBe('0.9.21-test.22.2')
  expect(fs.readFileSync(path.join(result.runtimeDir, 'Atlas.exe'), 'utf8')).toBe('fixture exe')
  expect(fs.existsSync(path.join(result.runtimeDir, 'portable.txt'))).toBe(false)
}))

test('refuses wrong attempt and user data before writing runtime files', async () => {
  await zipFixture(async (archive, dest) => {
    await expect(extractTestArtifact(archive, dest, approval)).rejects.toThrow(/wrong test run/)
    expect(fs.existsSync(path.join(dest, 'runtime'))).toBe(false)
  }, { version: '0.9.21-test.22.1' })
  await zipFixture(async (archive, dest) => {
    await expect(extractTestArtifact(archive, dest, approval)).rejects.toThrow(/not an Atlas runtime/)
    expect(fs.existsSync(path.join(dest, 'runtime'))).toBe(false)
  }, { forbidden: true })
})
