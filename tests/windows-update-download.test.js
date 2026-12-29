import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { stageWindowsRelease } = require('../electron/update/windowsUpdateDownload')

// Signed disposable packages, no production private keys or user installations.
async function fixture(run) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-download-test-')))
  try {
    const install = path.join(root, 'Atlas A'), other = path.join(root, 'Atlas B'), next = path.join(root, 'next')
    const oldFiles = { 'Atlas.exe': 'old', 'resources/app.asar': 'old asar' }
    const newFiles = { 'Atlas.exe': 'new', 'resources/app.asar': 'new asar', 'locales/en.pak': 'new locale' }
    const write = (dir, files) => { for (const [name, content] of Object.entries(files)) {
      const file = path.join(dir, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content)
    } }
    write(install, { ...oldFiles, 'data/data.db': 'private db', 'portable.txt': 'marker' }); write(other, oldFiles); write(next, newFiles)
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
    const oldVersion = '0.9.19-nightly.585', version = '0.9.99-nightly.999'
    const archiveName = `Atlas-${version}-windows-x64.zip`
    const zip = path.join(root, archiveName)
    const exe = path.join(root, process.platform === 'win32' ? '7za.exe' : '7za')
    fs.copyFileSync(require('7zip-bin').path7za, exe); if (process.platform !== 'win32') fs.chmodSync(exe, 0o700)
    const zipResult = spawnSync(exe, ['a', '-tzip', zip, 'Atlas.exe', 'resources/app.asar', 'locales/en.pak'], { cwd: next, encoding: 'utf8' })
    expect(zipResult.status, zipResult.stderr).toBe(0)
    const contents = fs.readFileSync(zip)
    const sha = value => crypto.createHash('sha256').update(value).digest('hex')
    const sign = (v, files, archive) => {
      const bytes = Buffer.from(JSON.stringify({ schema: 2, product: 'Atlas', platform: 'win32', arch: 'x64', version: v, channel: 'nightly', archive,
        files: Object.entries(files).map(([name, data]) => ({ path: name, size: Buffer.byteLength(data), sha256: sha(data) })) }))
      return { bytes, signature: crypto.sign(null, bytes, privateKey) }
    }
    const current = sign(oldVersion, oldFiles, { name: `Atlas-${oldVersion}-windows-x64.zip`, size: 1, sha256: sha('x') })
    const update = sign(version, newFiles, { name: archiveName, size: contents.length, sha256: sha(contents) })
    const assets = new Map([[`Atlas-${oldVersion}-windows-x64.zip.staged.json`, current.bytes], [`Atlas-${oldVersion}-windows-x64.zip.staged.sig`, current.signature], [archiveName + '.staged.json', update.bytes], [archiveName + '.staged.sig', update.signature], [archiveName, contents]])
    const fetched = []
    const fetch = async url => {
      const u = new URL(url); fetched.push(u.pathname)
      const data = assets.get(u.pathname.split('/').pop())
      return data ? new Response(data) : new Response('missing', { status: 404 })
    }
    await run({ install, other, root, version, archiveName, assets, contents, fetched, update, sign, newFiles,
      options: { installExe: path.join(install, 'Atlas.exe'), currentVersion: oldVersion, nextVersion: version, nextChannel: 'nightly', baseline: oldVersion, publicKey,
        repoUrl: 'https://github.com/fixture/Atlas', fetch, scratchDir: root } })
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
}

test('jumps across version gaps by authenticating exact old and new releases, staging without touching either installation', async () => fixture(async f => {
  const result = await stageWindowsRelease(f.options)
  expect(fs.readFileSync(path.join(result.workspace, 'payload', 'Atlas.exe'), 'utf8')).toBe('new')
  expect(fs.readFileSync(path.join(f.install, 'Atlas.exe'), 'utf8')).toBe('old')
  expect(fs.readFileSync(path.join(f.install, 'data', 'data.db'), 'utf8')).toBe('private db')
  expect(fs.readFileSync(path.join(f.other, 'Atlas.exe'), 'utf8')).toBe('old')
  expect(f.fetched.some(p => p.includes('nightly.586'))).toBe(false)
}))

test('rejects invalid signature before downloading the archive; tampered archive before extraction; stale baseline', async () => fixture(async f => {
  f.assets.set(f.archiveName + '.staged.sig', Buffer.alloc(64))
  await expect(stageWindowsRelease(f.options)).rejects.toThrow(/signature/i)
  expect(f.fetched.some(p => p.endsWith('/' + f.archiveName))).toBe(false)
  f.assets.set(f.archiveName + '.staged.sig', f.update.signature)
  const bad = Buffer.from(f.contents); bad[0] ^= 1; f.assets.set(f.archiveName, bad)
  await expect(stageWindowsRelease(f.options)).rejects.toThrow(/signed manifest/i)
  await expect(stageWindowsRelease({ ...f.options, baseline: f.version })).rejects.toThrow(/newer/i)
  expect(fs.readdirSync(f.install).some(n => n.startsWith('.atlas-update-'))).toBe(false)
}))

// A manual bridge can remain installed for hundreds of nightly releases. Once
// its signed inventory is cached, deleting the old release cannot prevent a
// direct update to a later signed version.
test('uses the verified installed manifest when the original release disappeared', async () => fixture(async f => {
  const options = { ...f.options, cacheDir: path.join(f.install, 'data') }
  await stageWindowsRelease(options)
  for (const key of [...f.assets.keys()]) if (key.includes(f.options.currentVersion)) f.assets.delete(key)
  f.fetched.length = 0
  const result = await stageWindowsRelease(options)
  expect(result.version).toBe(f.version)
  expect(f.fetched.some(url => url.includes(f.options.currentVersion))).toBe(false)
}))
