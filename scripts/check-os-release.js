'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { publishPlatform } = require('./publish-os-release')

const version = '0.9.18-nightly.580'
function fixture(t, platform) {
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
  const manifest = platform === 'windows' ? 'nightly.yml' : 'nightly-linux.yml'
  write(manifest, JSON.stringify({ version, path: primary, sha512: sha, files: [{ url: primary, sha512: sha }] }))
  return { dir, platform, channel: 'nightly', version, manifest, primary }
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
      state.assets.push({ name, state: 'uploaded', digest })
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
  assert.equal(jobs.prepare.if, "github.ref == 'refs/heads/nightly'")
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
