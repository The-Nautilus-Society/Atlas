import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { signedManifest, prepareStagedUpdate, activateStagedUpdate, recoverStagedUpdate } =
  require('../electron/update/stagedWindowsUpdate.js')

describe('offline signed Windows update transaction', () => {
  let fixture, installDir, otherDir, payloadDir, options, privateKey
  const oldFiles = { 'Atlas.exe': 'old exe', 'resources/app.asar': 'old asar', 'locales/en-US.pak': 'old locale' }
  const newFiles = { 'Atlas.exe': 'new exe', 'resources/app.asar': 'new asar', 'resources/new.dll': 'new dll' }
  const userFiles = { 'data/data.db': 'user database', 'launchers/game.lnk': 'shortcut', 'portable.txt': 'marker', 'my-notes.txt': 'notes', 'resources/local-note.txt': 'custom', 'Uninstall Atlas.exe': 'installer registration target' }

  function write(root, name, content) {
    const file = path.join(root, ...name.split('/'))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
    return file
  }
  function manifest(version, files, extras = []) {
    const bytes = Buffer.from(JSON.stringify({
      schema: 1, product: 'Atlas', platform: 'win32', arch: 'x64', version,
      channel: version.includes('nightly') ? 'nightly' : 'stable',
      files: Object.entries(files).map(([name, content]) => ({
        path: name, size: Buffer.byteLength(content),
        sha256: crypto.createHash('sha256').update(content).digest('hex'),
      })).concat(extras),
    }))
    return { bytes, signature: crypto.sign(null, bytes, privateKey) }
  }
  function read(root, name) {
    return fs.readFileSync(path.join(root, ...name.split('/')), 'utf8')
  }
  function assertFiles(root, files) {
    for (const [name, content] of Object.entries(files)) expect(read(root, name)).toBe(content)
  }

  beforeEach(() => {
    // Ephemeral fixture key only. No production signing key is created or
    // accepted from the downloaded payload or its manifest.
    const keys = crypto.generateKeyPairSync('ed25519')
    privateKey = keys.privateKey
    fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-stage-test-')))
    installDir = path.join(fixture, 'Atlas A')
    otherDir = path.join(fixture, 'Atlas B')
    payloadDir = path.join(fixture, 'payload')
    for (const [name, content] of Object.entries({ ...oldFiles, ...userFiles })) {
      write(installDir, name, content)
      write(otherDir, name, content)
    }
    for (const [name, content] of Object.entries(newFiles)) write(payloadDir, name, content)
    options = {
      installExe: path.join(installDir, 'Atlas.exe'), payloadDir, publicKey: keys.publicKey,
      currentManifest: manifest('0.9.18-nightly.580', oldFiles),
      nextManifest: manifest('0.9.18-nightly.581', newFiles),
      currentVersion: '0.9.18-nightly.580', currentChannel: 'nightly',
      nextVersion: '0.9.18-nightly.581', nextChannel: 'nightly',
      assertExclusive: async () => true,
      assertVerifiedBackup: async () => true,
    }
  })
  afterEach(() => fs.rmSync(fixture, { recursive: true, force: true }))

  test('requires a trusted signature and exact selected release', () => {
    const bad = Buffer.from(options.nextManifest.bytes)
    bad[20] ^= 1
    expect(() => signedManifest({ bytes: bad, signature: options.nextManifest.signature }, options.publicKey,
      options.nextVersion, options.nextChannel)).toThrow(/signature/)
    expect(() => prepareStagedUpdate({ ...options, publicKey: undefined })).toThrow(/Trusted/)
    expect(() => prepareStagedUpdate({ ...options, nextVersion: '0.9.18-nightly.582' })).toThrow(/selected/)
    expect(() => prepareStagedUpdate({ ...options, nextChannel: 'stable' })).toThrow(/selected/)
    expect(() => prepareStagedUpdate({ ...options, nextVersion: '0.9.18-nightly.579',
      nextManifest: manifest('0.9.18-nightly.579', newFiles) })).toThrow(/Older/)
    expect(() => prepareStagedUpdate({ ...options, publicKey: crypto.generateKeyPairSync('ed25519').publicKey })).toThrow(/signature/)
    expect(fs.readdirSync(installDir).some(name => name.startsWith('.atlas-update-'))).toBe(false)
  })

  test.each(['../outside', 'resources/../../other', '/Atlas.exe', 'C:/Atlas.exe',
    'resources/test:stream', 'resources/CON.txt', 'resources/trailing. ',
    'resources\\test', 'data/data.db', 'launchers/game.lnk', 'portable.txt', 'Uninstall Atlas.exe'])('rejects signed unsafe update path %s', name => {
    const nextManifest = manifest(options.nextVersion, newFiles, [{
      path: name, size: 0, sha256: '0'.repeat(64),
    }])
    expect(() => prepareStagedUpdate({ ...options, nextManifest })).toThrow(/path|runtime file/i)
    assertFiles(installDir, { ...oldFiles, ...userFiles })
  })

  test('rejects path aliases and file/directory collisions even with a valid signature', () => {
    for (const extras of [
      [{ path: 'Resources/file.dll', size: 0, sha256: '0'.repeat(64) }],
      [{ path: 'resources/app.asar/x.dll', size: 0, sha256: '0'.repeat(64) }],
      [{ path: 'resources/new.dll', size: 0, sha256: '0'.repeat(64) }],
    ]) {
      expect(() => prepareStagedUpdate({ ...options, nextManifest: manifest(options.nextVersion, newFiles, extras) })).toThrow()
    }
  })

  test('rejects untracked collisions, corrupt data, hard links and linked directories', () => {
    const collision = write(installDir, 'resources/new.dll', 'my file')
    expect(() => prepareStagedUpdate(options)).toThrow(/untracked/)
    fs.unlinkSync(collision)
    write(payloadDir, 'resources/new.dll', 'bad bytes')
    expect(() => prepareStagedUpdate(options)).toThrow(/does not match/)
    fs.unlinkSync(path.join(payloadDir, 'resources/new.dll'))
    write(otherDir, 'resources/new.dll', newFiles['resources/new.dll'])
    fs.linkSync(path.join(otherDir, 'resources/new.dll'), path.join(payloadDir, 'resources/new.dll'))
    expect(() => prepareStagedUpdate(options)).toThrow(/does not match/)
    fs.unlinkSync(path.join(payloadDir, 'resources/new.dll'))
    // Directory junction is available on Windows without creating a
    // privileged file symlink; POSIX uses a directory symlink.
    fs.renameSync(path.join(payloadDir, 'resources'), path.join(payloadDir, 'old-resources'))
    fs.symlinkSync(path.join(otherDir, 'resources'), path.join(payloadDir, 'resources'),
      process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => prepareStagedUpdate(options)).toThrow(/Linked/)
    assertFiles(installDir, { ...oldFiles, ...userFiles })
    assertFiles(otherDir, { ...oldFiles, ...userFiles })
  })

  test('stages without modifying files; demands offline backup; updates only the selected installation and can roll back', async () => {
    const workspace = prepareStagedUpdate(options)
    assertFiles(installDir, { ...oldFiles, ...userFiles })
    await expect(activateStagedUpdate({ ...options, workspace, assertExclusive: async () => false })).rejects.toThrow(/Exclusive/)
    await expect(activateStagedUpdate({ ...options, workspace, assertVerifiedBackup: async () => false })).rejects.toThrow(/backup/)
    await expect(activateStagedUpdate({ ...options, workspace, installExe: path.join(otherDir, 'Atlas.exe') })).rejects.toThrow(/another installation/)
    const backup = vi.fn(async () => true)
    const result = await activateStagedUpdate({ ...options, workspace, assertVerifiedBackup: backup })
    expect(backup).toHaveBeenCalledWith({ installDir, version: options.currentVersion })
    expect(result).toMatchObject({ version: options.nextVersion, healthCheckRequired: true })
    assertFiles(installDir, { ...newFiles, ...userFiles })
    expect(fs.existsSync(path.join(installDir, 'locales/en-US.pak'))).toBe(false)
    assertFiles(path.join(workspace, 'rollback'), oldFiles)
    assertFiles(otherDir, { ...oldFiles, ...userFiles })
    await recoverStagedUpdate({ ...options, workspace })
    assertFiles(installDir, { ...oldFiles, ...userFiles })
    expect(fs.existsSync(path.join(installDir, 'resources/new.dll'))).toBe(false)
    assertFiles(otherDir, { ...oldFiles, ...userFiles })
  })

  test('revalidates signed staged and old files immediately before activation', async () => {
    const workspace = prepareStagedUpdate(options)
    write(path.join(workspace, 'payload'), 'Atlas.exe', 'bad')
    await expect(activateStagedUpdate({ ...options, workspace })).rejects.toThrow(/does not match/)
    write(path.join(workspace, 'payload'), 'Atlas.exe', newFiles['Atlas.exe'])
    write(installDir, 'Atlas.exe', 'user changed')
    await expect(activateStagedUpdate({ ...options, workspace })).rejects.toThrow(/does not match/)
    expect(read(installDir, 'Atlas.exe')).toBe('user changed')
    expect(fs.readdirSync(path.join(workspace, 'rollback'))).toEqual([])
  })

  test('runtime rename failure restores all original files without disturbing the other installation', async () => {
    const workspace = prepareStagedUpdate(options)
    const rename = fs.renameSync
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
      if (source === path.join(workspace, 'payload/resources/new.dll')) throw Error('injected write failure')
      return rename(source, destination)
    })
    try {
      await expect(activateStagedUpdate({ ...options, workspace })).rejects.toThrow(/previous runtime restored/)
    } finally {
      spy.mockRestore()
    }
    assertFiles(installDir, { ...oldFiles, ...userFiles })
    expect(fs.existsSync(path.join(installDir, 'resources/new.dll'))).toBe(false)
    assertFiles(otherDir, { ...oldFiles, ...userFiles })
  })

  test('can recover a simulated interrupted move after the old executable was renamed', async () => {
    const workspace = prepareStagedUpdate(options)
    fs.writeFileSync(path.join(workspace, 'activation.started'), '')
    fs.renameSync(path.join(installDir, 'Atlas.exe'), path.join(workspace, 'rollback/Atlas.exe'))
    expect(fs.existsSync(path.join(installDir, 'Atlas.exe'))).toBe(false)
    await recoverStagedUpdate({ ...options, workspace })
    assertFiles(installDir, { ...oldFiles, ...userFiles })
    assertFiles(otherDir, { ...oldFiles, ...userFiles })
  })

  test('rollback refuses to overwrite or delete unfamiliar content after activation', async () => {
    const workspace = prepareStagedUpdate(options)
    await activateStagedUpdate({ ...options, workspace })
    write(installDir, 'resources/new.dll', 'untracked content')
    await expect(recoverStagedUpdate({ ...options, workspace })).rejects.toThrow(/Unrecognized/)
    expect(read(installDir, 'resources/new.dll')).toBe('untracked content')
    assertFiles(path.join(workspace, 'rollback'), oldFiles)
  })
})
