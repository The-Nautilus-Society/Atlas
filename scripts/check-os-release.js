'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { publishPlatform } = require('./publish-os-release')

const version = '0.9.18-nightly.580'
function fixture(t, platform, channel = 'nightly') {
  const version = channel === 'latest' ? '0.9.19' : '0.9.18-nightly.580'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-publish-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text)
  const primary = platform === 'windows' ? 'Atlas-Setup-' + version + '.exe' : 'Atlas.AppImage'
  write(primary, 'package')
  const sha = createHash('sha512').update('package').digest('base64')
  if (platform === 'windows') {
    write(primary + '.blockmap', 'blockmap')
    const zip = 'Atlas-' + version + '-windows-x64.zip'
    write(zip, 'archive')
    write(zip + '.sha256', createHash('sha256').update('archive').digest('hex') + '  ' + zip + '\n')
  } else {
    write('atlas.deb', 'deb')
    write('atlas.pacman', 'pacman')
  }
  const manifest = channel + (platform === 'linux' ? '-linux' : '') + '.yml'
  write(manifest, JSON.stringify({ version, path: primary, sha512: sha, files: [{ url: primary, sha512: sha }] }))
  return { dir, platform, channel, version, manifest, primary, signingRequired: false }
}

function server() {
  const state = { draft: true, assets: [] }
  const events = []
  let fail
  return {
    state, events,
    fail(name) { fail = name },
    release: () => state,
    upload(file, replace) {
      const name = path.basename(file)
      if (name === fail) throw Error('simulated upload failure')
      const digest = 'sha256:' + createHash('sha256').update(fs.readFileSync(file)).digest('hex')
      const old = state.assets.findIndex(a => a.name === name)
      if (old >= 0) {
        assert.ok(replace)
        state.assets.splice(old, 1)
      }
      state.assets.push({ name, state: 'uploaded', digest, size: fs.statSync(file).size })
      events.push(name)
    },
    promote() { state.draft = false; events.push('public') },
  }
}

for (const order of [['windows', 'linux'], ['linux', 'windows']]) {
  test(order.join(' then ') + ' publishes independently with manifest last', async t => {
    const remote = server()
    for (const platform of order) {
      const local = fixture(t, platform)
      await publishPlatform({ ...local, ...remote })
      assert.equal(remote.state.draft, false)
      assert.deepEqual(remote.events.slice(-2), [local.manifest, 'public'])
    }
    assert.equal(remote.state.assets.length, 9)
  })
}

test('failed Linux upload leaves Windows usable; retry appends only Linux and complete Windows never gets overwritten', async t => {
  const remote = server()
  const win = fixture(t, 'windows')
  const linux = fixture(t, 'linux')
  await publishPlatform({ ...win, ...remote })
  remote.fail('atlas.deb')
  await assert.rejects(publishPlatform({ ...linux, ...remote }), /simulated/)
  assert.equal(remote.state.draft, false)
  assert.ok(!remote.state.assets.some(a => a.name === linux.manifest))
  const before = remote.state.assets.slice()
  remote.fail(undefined)
  await publishPlatform({ ...linux, ...remote })
  fs.writeFileSync(path.join(win.dir, win.primary), 'different rebuild')
  await publishPlatform({ ...win, ...remote })
  for (const asset of before) assert.deepEqual(remote.state.assets.find(a => a.name === asset.name), asset)
})

test('invalid package digest or missing ZIP prevents manifest publication', async t => {
  const remote = server()
  const win = fixture(t, 'windows')
  fs.writeFileSync(path.join(win.dir, win.primary), 'corrupt')
  await assert.rejects(publishPlatform({ ...win, ...remote }), /mismatch/)
  assert.deepEqual(remote.events, [])
  fs.rmSync(path.join(win.dir, 'Atlas-' + version + '-windows-x64.zip'))
  await assert.rejects(publishPlatform({ ...win, ...remote }), /exactly one/)
  assert.deepEqual(remote.events, [])
})

test('strict workflow waits for scan, report-only can publish per platform', () => {
  const { load } = require('js-yaml')
  const workflow = load(fs.readFileSync(path.join(__dirname, '..', '.github/workflows/nightly.yml'), 'utf8'))
  const jobs = workflow.jobs
  assert.equal(jobs.prepare.if, "github.ref == 'refs/heads/nightly' && (github.event_name != 'workflow_dispatch' || inputs.operation == 'release')")
  assert.match(jobs['virus-scan'].if, /inputs\.operation == 'release'/)
  assert.match(jobs['publish-strict'].if, /inputs\.operation == 'release'/)
  for (const id of ['verify-test-origin', 'sign-test-origin']) {
    assert.deepEqual(jobs[id].permissions, { contents: 'read', actions: 'read' })
    assert.match(jobs[id].if, /inputs\.operation == 'sign-test-origin'/)
  }
  assert.equal(jobs['sign-test-origin'].environment, 'atlas-windows-signing')
  assert.match(jobs['sign-test-origin'].if, /ATLAS_TEST_ORIGIN_SIGNING_ENABLED/)
  const build = jobs['build-and-prerelease']
  assert.equal(build.environment, 'atlas-windows-signing')
  const signer = build.steps.find(step => step.name === 'Sign and verify Windows staged package')
  assert.equal(signer.if, "matrix.os == 'windows-latest'")
  const pin = path.join(__dirname, '..', 'build', 'atlas-windows-update-public.pem')
  assert.equal(require('node:crypto').createPublicKey(fs.readFileSync(pin)).asymmetricKeyType, 'ed25519')
  assert.ok(require('../package.json').build.files.includes('build/atlas-windows-update-public.pem'))
  const publish = jobs['build-and-prerelease'].steps.find(step => step.name === 'Publish complete platform (manifest last)')
  assert.equal(publish.if, "env.FAIL_ON_DETECTION != 'true'")
  assert.equal(publish.env.ATLAS_SIGN_WINDOWS_UPDATES, 'true')
  assert.equal(jobs['publish-strict'].steps.at(-1).env.ATLAS_SIGN_WINDOWS_UPDATES, 'true')
  assert.ok(jobs['publish-strict'].needs.includes('virus-scan'))
  assert.match(jobs['publish-strict'].if, /needs\.virus-scan\.result == 'success'/)
  assert.match(jobs['publish-strict'].if, /needs\.build-and-prerelease\.result == 'success'/)
})

test('signed Windows mode fails closed and uploads signature before signed manifest and platform feed', async t => {
  const { generateKeyPairSync, sign } = require('node:crypto')
  const local = fixture(t, 'windows')
  const remote = server()
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const options = { ...local, ...remote, signingRequired: true, publicKey }
  await assert.rejects(publishPlatform({ ...options, publicKey: null }), /public key/)
  await assert.rejects(publishPlatform(options), /exactly one/)
  const zip = 'Atlas-' + version + '-windows-x64.zip'
  const zipBytes = fs.readFileSync(path.join(local.dir, zip))
  const bytes = Buffer.from(JSON.stringify({
    schema: 2, product: 'Atlas', platform: 'win32', arch: 'x64', version, channel: 'nightly',
    archive: { name: zip, size: zipBytes.length, sha256: createHash('sha256').update(zipBytes).digest('hex') },
    files: ['Atlas.exe', 'resources/app.asar'].map(name => ({ path: name, size: 1, sha256: 'a'.repeat(64) })),
  }))
  const signature = sign(null, bytes, privateKey)
  fs.writeFileSync(path.join(local.dir, zip + '.staged.json'), bytes)
  fs.writeFileSync(path.join(local.dir, zip + '.staged.sig'), Buffer.alloc(64))
  await assert.rejects(publishPlatform(options), /signature/)
  assert.deepEqual(remote.events, [])
  fs.writeFileSync(path.join(local.dir, zip + '.staged.sig'), signature)
  await publishPlatform(options)
  assert.deepEqual(remote.events.slice(-4), [zip + '.staged.sig', zip + '.staged.json', local.manifest, 'public'])
  // A completed draft retry verifies remote signed material before publication.
  remote.state.assets.find(a => a.name === zip).size = zipBytes.length
  const readRemoteFile = name => fs.readFileSync(path.join(local.dir, name))
  await publishPlatform({ ...options, readRemoteFile })
  remote.state.assets.find(a => a.name === zip).digest = 'sha256:' + '0'.repeat(64)
  await assert.rejects(publishPlatform({ ...options, readRemoteFile }), /Remote signed archive mismatch/)
})

test('stable workflow publishes signed latest Windows and independent Linux packages, never through electron-builder', () => {
  const { load } = require('js-yaml')
  const workflow = load(fs.readFileSync(path.join(__dirname, '..', '.github/workflows/main.yml'), 'utf8'))
  const jobs = workflow.jobs
  assert.equal(jobs.prepare.if, "github.ref == 'refs/heads/main'")
  assert.equal(jobs.prepare.steps.find(step => step.id === 'release').run, 'bash scripts/prepare-stable-release.sh')
  const win = jobs['build-windows']
  const linux = jobs['build-linux']
  assert.equal(win.environment, 'atlas-windows-stable-signing')
  assert.equal(linux.environment, undefined)
  assert.equal(linux.needs, 'prepare')
  assert.equal(win.needs, 'prepare')
  for (const build of [win, linux]) {
    const builder = build.steps.find(step => step.run?.includes('electron-builder'))
    assert.match(builder.run, /-p never/)
    assert.match(builder.run, /--config.publish.channel=latest/)
    assert.ok(!builder.run.includes('-p always'))
    const publish = build.steps.at(-1)
    assert.equal(publish.if, "env.FAIL_ON_DETECTION != 'true'")
    assert.match(publish.run, /publish-os-release\.js (windows|linux) latest/)
  }
  const zip = win.steps.find(step => step.name === 'Build Windows manual update ZIP')
  const signer = win.steps.find(step => step.name === 'Sign and verify Windows staged package')
  assert.ok(win.steps.indexOf(zip) < win.steps.indexOf(signer))
  assert.ok(win.steps.indexOf(signer) < win.steps.findIndex(step => step.uses === 'actions/upload-artifact@v4'))
  assert.equal(zip.run, './scripts/build-windows-update-zip.ps1')
  assert.match(signer.run, /sign-windows-update\.js .* stable/)
  assert.match(signer.run, /verify-windows-update-zip\.ps1/)
  assert.equal(Object.keys(signer.env).length, 1)
  assert.ok(!JSON.stringify(linux).includes('ATLAS_WINDOWS_SIGNING_PRIVATE_KEY'))
  const upload = win.steps.find(step => step.uses === 'actions/upload-artifact@v4')
  for (const file of ['release/latest.yml', 'release/*-windows-x64.zip', 'release/*-windows-x64.zip.sha256', 'release/*-windows-x64.zip.staged.json', 'release/*-windows-x64.zip.staged.sig']) {
    assert.ok(upload.with.path.split('\n').includes(file), 'Missing Windows artifact: ' + file)
  }
  assert.match(linux.steps.find(step => step.uses === 'actions/upload-artifact@v4').with.path, /latest-linux\.yml/)
  const strict = jobs['publish-strict']
  assert.ok(strict.needs.includes('virus-scan'))
  assert.ok(strict.needs.includes('build-windows') && strict.needs.includes('build-linux'))
  assert.match(strict.if, /needs\.virus-scan\.result == 'success'/)
  assert.match(strict.if, /needs\.build-windows\.result == 'success'/)
  assert.match(strict.if, /needs\.build-linux\.result == 'success'/)
  assert.match(strict.steps.at(-1).run, /publish-os-release\.js .* latest/)
})

test('stable Windows publication requires a matching pinned key and signed stable archive; latest manifest is last', async t => {
  const { generateKeyPairSync, sign } = require('node:crypto')
  const { signWindowsPackage } = require('./sign-windows-update')
  const win = fixture(t, 'windows', 'latest')
  const linux = fixture(t, 'linux', 'latest')
  const remote = server()
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const { signingRequired: unsignedFixture, ...defaultWin } = win
  assert.equal(unsignedFixture, false)
  const options = { ...defaultWin, ...remote, publicKey }
  // Signing is required by default for Windows, without an environment switch.
  await assert.rejects(publishPlatform({ ...defaultWin, ...remote }), /public key/)
  await assert.rejects(publishPlatform(options), /exactly one/)
  assert.deepEqual(remote.events, [])
  // A failed/missing Windows signer must not block a complete Linux platform.
  await publishPlatform({ ...linux, ...remote })
  assert.deepEqual(remote.events.slice(-2), ['latest-linux.yml', 'public'])
  assert.ok(!remote.state.assets.some(a => a.name === 'latest.yml'))
  const archivePath = path.join(win.dir, 'Atlas-' + win.version + '-windows-x64.zip')
  const runtimeDir = path.join(win.dir, 'runtime')
  fs.mkdirSync(path.join(runtimeDir, 'resources'), { recursive: true })
  fs.writeFileSync(path.join(runtimeDir, 'Atlas.exe'), 'fixture exe')
  fs.writeFileSync(path.join(runtimeDir, 'resources', 'app.asar'), 'fixture app')
  const args = { runtimeDir, archivePath, version: win.version, channel: 'stable', publicKey, privateKey }
  assert.throws(() => signWindowsPackage({ ...args, privateKey: null }), /signing secret/)
  assert.throws(() => signWindowsPackage({ ...args, privateKey: generateKeyPairSync('ed25519').privateKey }), /does not match/)
  const manifest = signWindowsPackage(args)
  const wrongChannel = Buffer.from(JSON.stringify({ ...JSON.parse(manifest.bytes), channel: 'nightly' }))
  const metadata = archivePath + '.staged.json'
  const signature = archivePath + '.staged.sig'
  fs.writeFileSync(metadata, wrongChannel)
  fs.writeFileSync(signature, sign(null, wrongChannel, privateKey))
  const before = remote.events.slice()
  await assert.rejects(publishPlatform(options), /selected Atlas Windows release/)
  assert.deepEqual(remote.events, before)
  fs.writeFileSync(metadata, manifest.bytes)
  fs.writeFileSync(signature, manifest.signature)
  await publishPlatform(options)
  assert.deepEqual(remote.events.slice(-4), [path.basename(signature), path.basename(metadata), 'latest.yml', 'public'])
  const readRemoteFile = name => fs.readFileSync(path.join(win.dir, name))
  await publishPlatform({ ...options, readRemoteFile })
  remote.state.assets.find(a => a.name === path.basename(archivePath)).digest = 'sha256:' + '0'.repeat(64)
  await assert.rejects(publishPlatform({ ...options, readRemoteFile }), /Remote signed archive mismatch/)
})

test('stable preparation refuses an existing version at another commit, and resumes only the exact stable draft', { skip: process.platform === 'win32' }, t => {
  const { execFileSync, spawnSync } = require('node:child_process')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-stable-prepare-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const repo = path.join(root, 'repo')
  const remote = path.join(root, 'remote.git')
  const bin = path.join(root, 'bin')
  const output = path.join(root, 'output')
  const marker = path.join(root, 'fake-release')
  const calls = path.join(root, 'gh-calls')
  const prepare = path.join(__dirname, 'prepare-stable-release.sh')
  fs.mkdirSync(repo)
  fs.mkdirSync(bin)
  // A CI checkout can inject shell startup files, Git config/credentials,
  // npm's NODE_OPTIONS, or a different cwd. Build a hermetic environment
  // for both fixture Git and the release subprocess; only local file remotes
  // and the fake gh executable are allowed. Never inherit the runner token.
  const env = {
    PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter),
    HOME: root,
    XDG_CONFIG_HOME: path.join(root, 'config'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'),
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    LANG: 'C',
  }
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init', '-b', 'main')
  git('init', '--bare', remote)
  git('config', 'user.name', 'Atlas release fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  git('remote', 'add', 'origin', remote) // local disposable remote; never GitHub
  const commit = (version, subject) => {
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ version }))
    fs.writeFileSync(path.join(repo, 'fixture'), subject)
    git('add', 'package.json', 'fixture')
    git('commit', '-m', subject)
    return git('rev-parse', 'HEAD')
  }
  const old = commit('0.9.18', 'old stable')
  git('tag', 'v0.9.18')
  git('push', 'origin', 'refs/tags/v0.9.18')
  const duplicate = commit('0.9.18', 'different source, same version')
  const gh = path.join(bin, 'gh')
  fs.writeFileSync(gh, '#!/bin/sh\n' +
    'echo "$*" >> "$ATLAS_FIXTURE_CALLS"\n' +
    'if [ "$1 $2" = "release view" ]; then [ -f "$ATLAS_FIXTURE_RELEASE" ] && cat "$ATLAS_FIXTURE_RELEASE"; exit $?; fi\n' +
    'if [ "$1 $2" = "release create" ]; then printf \'{"isPrerelease":false}\' > "$ATLAS_FIXTURE_RELEASE"; exit 0; fi\n' +
    'exit 2\n', { mode: 0o700 })
  const run = (sha, ref = 'refs/heads/main') => {
    const result = spawnSync('bash', ['--noprofile', '--norc', prepare], {
      cwd: repo, encoding: 'utf8',
      env: { ...env, GITHUB_REF: ref, GITHUB_SHA: sha, GITHUB_OUTPUT: output,
        ATLAS_FIXTURE_RELEASE: marker, ATLAS_FIXTURE_CALLS: calls },
    })
    assert.ifError(result.error)
    assert.equal(result.signal, null, 'Release fixture was interrupted: ' + result.signal)
    return result
  }
  const diagnostic = result => 'exit=' + result.status + '\nstdout: ' + result.stdout + '\nstderr: ' + result.stderr
  const rejected = (result, expected, stream = 'stdout') => {
    assert.equal(result.status, 1, diagnostic(result))
    assert.match(result[stream], expected, diagnostic(result))
  }
  const collision = run(duplicate)
  rejected(collision, /already assigned to another commit/)
  assert.equal(git('ls-remote', 'origin', 'refs/tags/v0.9.18').split('\t')[0], old)
  assert.ok(!fs.existsSync(calls) && !fs.existsSync(output))
  const older = commit('0.9.17', 'older unused stable version')
  const stale = run(older)
  rejected(stale, /older than 0\.9\.18/)
  assert.equal(git('ls-remote', 'origin', 'refs/tags/v0.9.17'), '')
  assert.ok(!fs.existsSync(calls) && !fs.existsSync(output))
  const next = commit('0.9.19', 'approved new version fixture')
  rejected(run(next, 'refs/heads/nightly'), /requires the exact main-branch checkout/)
  const first = run(next)
  assert.equal(first.status, 0, diagnostic(first))
  assert.equal(git('ls-remote', 'origin', 'refs/tags/v0.9.19').split('\t')[0], next)
  assert.match(fs.readFileSync(output, 'utf8'), /version=0.9.19\ntag=v0.9.19/)
  const retry = run(next)
  assert.equal(retry.status, 0, diagnostic(retry))
  assert.equal(fs.readFileSync(calls, 'utf8').split('\n').filter(line => line.startsWith('release create')).length, 1)
  fs.writeFileSync(marker, '{"isPrerelease":true}')
  rejected(run(next), /Existing tag is not a stable release/, 'stderr')
  assert.equal(git('ls-remote', 'origin', 'refs/tags/v0.9.19').split('\t')[0], next)
})
