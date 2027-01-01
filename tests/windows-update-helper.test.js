import { test, expect, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { prepareStagedUpdate, runtimeChannel: channel } = require('../electron/update/stagedWindowsUpdate')
const { readRequest, scheduleRequest, acknowledgeHealthy } = require('../electron/update/windowsUpdateRequest')
const { prepareHelper, runHelper, prepareRecovery } = require('../electron/update/windowsUpdateHelper')
const {installSelectedRelease}=require('../electron/update/releaseSelection')
const sha = content => crypto.createHash('sha256').update(content).digest('hex')

async function fixture(currentVersion, nextVersion, baseline, run, protocol = 1) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-helper-test-')))
  try {
    const install = path.join(root, 'Atlas A'), other = path.join(root, 'Atlas B'), payloadDir = path.join(root, 'new')
    const old = { 'Atlas.exe': 'old runtime', 'resources/app.asar': 'old app' }, next = { 'Atlas.exe': 'new runtime', 'resources/app.asar': 'new app' }
    const user = { 'data/data.db': 'private database', 'data/config.ini': 'configuration', 'portable.txt': 'portable', 'launchers/a.lnk': 'link', 'Uninstall Atlas.exe': 'uninstaller' }
    const write = (dir, files) => { for (const [name, content] of Object.entries(files)) { const file = path.join(dir, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content) } }
    write(install, { ...old, ...user }); write(other, { ...old, ...user }); write(payloadDir, next)
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
    const pin = publicKey.export({ type: 'spki', format: 'pem' })
    const manifest = (version, files, activationProtocol) => {
      const bytes = Buffer.from(JSON.stringify({ schema: channel(version) === 'test' ? 2 : 1, ...(channel(version) === 'test' ? { archive: { name: `Atlas-${version}-windows-x64.zip`, size: 1, sha256: sha('x') } } : { testOriginProtocol: 1 }), product: 'Atlas', platform: 'win32', arch: 'x64', version, channel: channel(version), activationProtocol, files: Object.entries(files).map(([name, content]) => ({ path: name, size: Buffer.byteLength(content), sha256: sha(content) })) }))
      return { bytes, signature: crypto.sign(null, bytes, privateKey) }
    }
    const currentManifest = manifest(currentVersion, old, 1), nextManifest = manifest(nextVersion, next, protocol)
    const workspace = prepareStagedUpdate({ installExe: path.join(install, 'Atlas.exe'), payloadDir, currentManifest, nextManifest, publicKey: pin, currentVersion, currentChannel: channel(currentVersion), nextVersion, nextChannel: channel(nextVersion) })
    for (const [label, m] of [['current', currentManifest], ['next', nextManifest]]) {
      fs.writeFileSync(path.join(workspace, label + '.json'), m.bytes); fs.writeFileSync(path.join(workspace, label + '.sig'), m.signature)
    }
    const archivePath = path.join(install, 'data', 'backups', 'Atlas-offline.7z')
    write(install, { 'data/backups/Atlas-offline.7z': 'verified backup fixture' })
    const backup = { archivePath, manifest: { version: currentVersion, files: ['data.db', 'config.ini'].map(name => ({ name, bytes: Buffer.byteLength(user['data/' + name]), sha256: sha(user['data/' + name]) })) } }
    const request = { install, workspace, currentVersion, nextVersion, baseline, key: pin }
    const assertUnchanged = () => { for (const [name, value] of Object.entries(user)) { expect(fs.readFileSync(path.join(install, name), 'utf8')).toBe(value); expect(fs.readFileSync(path.join(other, name), 'utf8')).toBe(value) } expect(fs.readFileSync(path.join(other, 'Atlas.exe'), 'utf8')).toBe(old['Atlas.exe']) }
    await run({ install, other, workspace, pin, backup, request, assertUnchanged, manifest, currentManifest, nextManifest })
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
}

test.each([
  ['0.9.19', '0.9.30', '0.9.19'],
  ['0.9.19-test.100.1', '0.9.30', '0.9.30'],
  ['0.9.19-test.100.1', '0.9.30-nightly.900', '0.9.30-nightly.900'],
  ['0.9.19-nightly.1', '0.9.30-nightly.900', '0.9.19-nightly.1'],
  ['0.9.19', '0.9.19-nightly.900', '0.9.18-nightly.2'],
  ['0.9.30-nightly.900', '0.9.19', '0.9.18'],
  ['0.9.30-nightly.900', '0.9.19', '0.9.19'],
  ['0.9.19', '0.9.19-nightly.900', '0.9.19-nightly.900'],
])('isolated restart transaction %s → %s preserves both libraries and uses the requested channel baseline', async (current, next, baseline) => fixture(current, next, baseline, async f => {
  const resolved = scheduleRequest(f.request)
  prepareHelper(resolved, f.pin, f.backup)
  // Simulate the native parent-exit/probe/restart boundaries here; packaged
  // Windows workflow exercises the actual processes independently.
  const wait = vi.fn(), probe = vi.fn(async (_exe, workspace, version) => fs.writeFileSync(path.join(workspace, 'probe.ok'), version)), restart = vi.fn()
  expect(await runHelper({ install: f.install, publicKey: f.pin, wait, probe, restart })).toEqual({ ok: true, error: null })
  expect(wait).toHaveBeenCalledOnce(); expect(probe).toHaveBeenCalledWith(path.join(f.install, 'Atlas.exe'), f.workspace, next)
  expect(restart).toHaveBeenCalledOnce()
  expect(fs.readFileSync(path.join(f.install, 'Atlas.exe'), 'utf8')).toBe('new runtime')
  expect(fs.readFileSync(path.join(f.workspace, 'rollback', 'Atlas.exe'), 'utf8')).toBe('old runtime')
  const pending = readRequest(f.install, f.pin)
  expect(pending.state.phase).toBe('launching')
  acknowledgeHealthy(pending, f.pin)
  expect(readRequest(f.install, f.pin)).toBeNull()
  expect(fs.readFileSync(path.join(f.workspace, 'normal.ok'), 'utf8')).toBe(next)
  f.assertUnchanged()
}))

test.each(['0.9.19', '0.9.19-test.100.1'])('failed launch probe restores signed original runtime %s without touching either library', async old => fixture(old, '0.9.20', '0.9.19', async f => {
  prepareHelper(scheduleRequest(f.request), f.pin, f.backup)
  const restart = vi.fn()
  const result = await runHelper({ install: f.install, publicKey: f.pin, wait: async () => {}, probe: async () => { throw Error('probe failed') }, restart })
  expect(result.ok).toBe(false)
  expect(fs.readFileSync(path.join(f.install, 'Atlas.exe'), 'utf8')).toBe('old runtime')
  expect(restart).toHaveBeenCalledOnce()
  f.assertUnchanged()
}))

test('legacy target cannot be activated even when signed', async () => fixture('0.9.19-nightly.1', '0.9.20', '0.9.19', async f => {
  expect(() => scheduleRequest(f.request)).toThrow(/manual update bridge/)
  f.assertUnchanged()
}, 0))

test('modified backup prevents activation, and a request cannot target the second installation', async () => fixture('0.9.19', '0.9.20', '0.9.19', async f => {
  expect(() => scheduleRequest({ ...f.request, install: f.other })).toThrow()
  prepareHelper(scheduleRequest(f.request), f.pin, f.backup)
  fs.appendFileSync(f.backup.archivePath, 'changed')
  const probe = vi.fn()
  const result = await runHelper({ install: f.install, publicKey: f.pin, wait: async () => {}, probe, restart: vi.fn() })
  expect(result.ok).toBe(false); expect(probe).not.toHaveBeenCalled()
  expect(fs.readFileSync(path.join(f.install, 'Atlas.exe'), 'utf8')).toBe('old runtime')
  f.assertUnchanged()
}))

// Actual Electron (not ordinary Node) virtualizes .asar even in Node mode.
// Before the physical-fs fix the signed inventory falsely rejected app.asar.
// On a cold runner Electron may download its runtime on first require. Allow
// bounded time for that setup, without relaxing either digest assertion.
test.runIf(process.platform === 'win32')('verifies physical ASAR bytes inside the real Electron Node runtime', async () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-asar-test-')))
  try {
    const src = path.join(root, 'contents'), archive = path.join(root, 'app.asar')
    fs.mkdirSync(src); fs.writeFileSync(path.join(src, 'fixture.txt'), 'test archive')
    await require('@electron/asar').createPackage(src, archive)
    const expected = sha(fs.readFileSync(archive))
    const modulePath = require.resolve('../electron/update/windowsUpdateRequest')
    const child = spawnSync(require('electron'), ['-e', 'const d=require(process.argv[1]).digest(process.argv[2]); console.log(d.sha256)', modulePath, archive], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', windowsHide: true,
    })
    expect(child.status, child.stderr).toBe(0)
    expect(child.stdout.trim()).toBe(expected)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
}, 60_000)

// A crash between renames leaves a reachable signed transaction state. The
// independent helper restores the missing executable, never the user library.
test('interrupted activation recovers the old runtime and refuses a live competing helper', async () => fixture('0.9.19', '0.9.20', '0.9.19', async f => {
  const resolved = scheduleRequest(f.request)
  prepareHelper(resolved, f.pin, f.backup)
  const ready = path.join(f.workspace, 'helper.ready')
  fs.writeFileSync(ready, String(process.pid))
  expect(() => prepareRecovery(resolved)).toThrow(/still running/)
  fs.unlinkSync(ready)
  fs.writeFileSync(path.join(f.workspace, 'activation.started'), '')
  fs.renameSync(path.join(f.install, 'Atlas.exe'), path.join(f.workspace, 'rollback', 'Atlas.exe'))
  prepareRecovery(resolved)
  const restart = vi.fn()
  const result = await runHelper({ install: f.install, publicKey: f.pin, wait: async () => {}, restart })
  expect(result).toEqual({ ok: true, recovered: true })
  expect(fs.readFileSync(path.join(f.install, 'Atlas.exe'), 'utf8')).toBe('old runtime')
  expect(restart).toHaveBeenCalledOnce()
  expect(readRequest(f.install, f.pin)).toBeNull()
  f.assertUnchanged()
}))

// Keep exactly one verified healthy rollback, but leave unfamiliar workspaces
// alone. This prevents hundreds of routine nightly updates accumulating full
// Electron runtimes on disk.
test('successful ordinary startup prunes old verified rollback only', async () => fixture('0.9.19', '0.9.20', '0.9.19', async f => {
  prepareHelper(scheduleRequest(f.request), f.pin, f.backup)
  await runHelper({ install: f.install, publicKey: f.pin, wait: async () => {}, probe: async (_exe, work, ver) => fs.writeFileSync(path.join(work, 'probe.ok'), ver), restart: async () => {} })
  const older = path.join(f.install, '.atlas-update-OldHealthy'), unfamiliar = path.join(f.install, '.atlas-update-Keep')
  fs.cpSync(f.workspace, older, { recursive: true }); fs.writeFileSync(path.join(older, 'normal.ok'), '0.9.20')
  fs.cpSync(older, unfamiliar, { recursive: true }); fs.writeFileSync(path.join(unfamiliar, 'private.txt'), 'not owned by updater')
  acknowledgeHealthy(readRequest(f.install, f.pin), f.pin)
  expect(fs.existsSync(older)).toBe(false)
  expect(fs.existsSync(f.workspace)).toBe(true)
  expect(fs.readFileSync(path.join(unfamiliar, 'private.txt'), 'utf8')).toBe('not owned by updater')
  f.assertUnchanged()
}))


test.each([true, false])('prune only authenticated older runtime manifest pairs after healthy startup (current cache present: %s)', async complete => fixture('0.9.19', '0.9.20', '0.9.19', async f => {
  const data = path.join(f.install, 'data')
  const file = (version, suffix) => path.join(data, `.atlas-runtime-${version}.${suffix}`)
  const save = (version, m) => {
    fs.writeFileSync(file(version, 'json'), m.bytes)
    fs.writeFileSync(file(version, 'sig'), m.signature)
  }
  save('0.9.19', f.currentManifest)
  if (complete) save('0.9.20', f.nextManifest)
  const older = f.manifest('0.9.18', { 'Atlas.exe': 'old', 'resources/app.asar': 'old app' }, 1)
  const invalid = f.manifest('0.9.17', { 'Atlas.exe': 'invalid', 'resources/app.asar': 'invalid app' }, 1)
  save('0.9.18', older)
  save('0.9.17', invalid); fs.appendFileSync(file('0.9.17', 'json'), 'tampered')
  fs.writeFileSync(file('0.9.16', 'json'), 'partial')
  const linked = f.manifest('0.9.15', { 'Atlas.exe': 'linked', 'resources/app.asar': 'linked app' }, 1)
  save('0.9.15', linked); fs.linkSync(file('0.9.15', 'json'), path.join(data, 'unrelated-hardlink'))
  fs.writeFileSync(path.join(data, '.atlas-runtime-not-a-version.json'), 'unrelated')
  prepareHelper(scheduleRequest(f.request), f.pin, f.backup)
  await runHelper({ install: f.install, publicKey: f.pin, wait: async () => {}, probe: async (_exe, work, ver) => fs.writeFileSync(path.join(work, 'probe.ok'), ver), restart: async () => {} })
  acknowledgeHealthy(readRequest(f.install, f.pin), f.pin)
  for (const suffix of ['json', 'sig']) {
    expect(fs.existsSync(file('0.9.18', suffix))).toBe(!complete)
    for (const version of ['0.9.19', '0.9.17', '0.9.15']) expect(fs.existsSync(file(version, suffix))).toBe(true)
    expect(fs.existsSync(file('0.9.20', suffix))).toBe(complete)
  }
  expect(fs.readFileSync(file('0.9.16', 'json'), 'utf8')).toBe('partial')
  expect(fs.readFileSync(path.join(data, '.atlas-runtime-not-a-version.json'), 'utf8')).toBe('unrelated')
  f.assertUnchanged()
}))

test('selected older-than-latest forward release uses the existing verified backup and rollback boundary',async()=>fixture('0.9.22-nightly.611','0.9.22-nightly.612','0.9.22-nightly.611',async f=>{
  const context={supported:true,currentVersion:f.request.currentVersion,baseline:f.request.baseline,branch:'nightly'}
  const result=await installSelectedRelease({context,version:f.request.nextVersion,
    verify:async()=>{},confirm:async()=>true,isCurrent:()=>true,
    stage:async(version,branch)=>({workspace:f.workspace,version,channel:branch}),
    activate:async(staged,baseline)=>{
      const resolved=scheduleRequest({...f.request,workspace:staged.workspace,nextVersion:staged.version,baseline})
      prepareHelper(resolved,f.pin,f.backup)
      return {success:true}
    }})
  expect(result).toEqual({success:true})
  const restart=vi.fn()
  const rolledBack=await runHelper({install:f.install,publicKey:f.pin,wait:async()=>{},probe:async()=>{throw Error('probe failed')},restart})
  expect(rolledBack.ok).toBe(false)
  expect(fs.readFileSync(path.join(f.install,'Atlas.exe'),'utf8')).toBe('old runtime')
  expect(restart).toHaveBeenCalledOnce()
  f.assertUnchanged()
}))
