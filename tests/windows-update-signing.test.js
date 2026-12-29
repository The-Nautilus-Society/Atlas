import { test, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { signWindowsPackage } = require('../scripts/sign-windows-update')
const { verifySignedArchive, signedManifest } = require('../electron/update/stagedWindowsUpdate')

const version = '0.9.18-nightly.582'
function fixture() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-sign-')))
  const runtimeDir = path.join(root, 'runtime')
  fs.mkdirSync(path.join(runtimeDir, 'resources'), { recursive: true })
  fs.mkdirSync(path.join(runtimeDir, 'locales'))
  fs.writeFileSync(path.join(runtimeDir, 'Atlas.exe'), 'test executable')
  fs.writeFileSync(path.join(runtimeDir, 'resources', 'app.asar'), 'test application')
  fs.writeFileSync(path.join(runtimeDir, 'locales', 'en-US.pak'), 'test locale')
  const archivePath = path.join(root, 'Atlas-' + version + '-windows-x64.zip')
  // The verifier hashes the complete archive before extraction. The actual ZIP
  // entry comparison is a separate Windows CI check, not simulated extraction.
  fs.writeFileSync(archivePath, 'fixture archive bytes')
  const keys = crypto.generateKeyPairSync('ed25519')
  const options = { runtimeDir, archivePath, version, channel: 'nightly', ...keys }
  return { root, options, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

test('ephemeral Atlas key signs full file inventory and archive digest; verifier authenticates exact bytes', () => {
  const { options, cleanup } = fixture()
  try {
    const manifest = signWindowsPackage(options)
    const verified = verifySignedArchive({ manifest, publicKey: options.publicKey, expectedVersion: version, expectedChannel: 'nightly', archivePath: options.archivePath })
    expect(verified).toEqual({
      name: path.basename(options.archivePath), size: fs.statSync(options.archivePath).size,
      sha256: crypto.createHash('sha256').update(fs.readFileSync(options.archivePath)).digest('hex'),
    })
    expect([...signedManifest(manifest, options.publicKey, version, 'nightly').keys()]).toEqual(['atlas.exe', 'locales/en-us.pak', 'resources/app.asar'])
    expect(manifest.signature.length).toBe(64)
  } finally { cleanup() }
})

test('missing, mismatched, or non-Ed25519 key refuses signing', () => {
  const { options, cleanup } = fixture()
  try {
    expect(() => signWindowsPackage({ ...options, privateKey: null })).toThrow(/required/)
    expect(() => signWindowsPackage({ ...options, publicKey: null })).toThrow(/required/)
    expect(() => signWindowsPackage({ ...options, publicKey: crypto.generateKeyPairSync('ed25519').publicKey })).toThrow(/does not match/)
    expect(() => signWindowsPackage({ ...options, ...crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }) })).toThrow(/Ed25519/)
  } finally { cleanup() }
})

test('altered manifest bytes, signature, version, channel and archive bytes are rejected', () => {
  const { options, cleanup } = fixture()
  try {
    const manifest = signWindowsPackage(options)
    const verify = (overrides = {}) => verifySignedArchive({ manifest, publicKey: options.publicKey, expectedVersion: version,
      expectedChannel: 'nightly', archivePath: options.archivePath, ...overrides })
    expect(() => verify({ manifest: { ...manifest, bytes: Buffer.concat([manifest.bytes, Buffer.from(' ')]) } })).toThrow(/signature/)
    expect(() => verify({ manifest: { ...manifest, signature: Buffer.alloc(64) } })).toThrow(/signature/)
    expect(() => verify({ expectedVersion: '0.9.18-nightly.583' })).toThrow(/selected/)
    expect(() => verify({ expectedChannel: 'stable' })).toThrow(/selected/)
    const bytes = fs.readFileSync(options.archivePath)
    bytes[0] ^= 1
    fs.writeFileSync(options.archivePath, bytes)
    expect(() => verify()).toThrow(/archive does not match/)
  } finally { cleanup() }
})

test('schema 1 file-only signature cannot authenticate archive; wrong archive name cannot be signed', () => {
  const { options, cleanup } = fixture()
  try {
    const signed = signWindowsPackage(options)
    const parsed = JSON.parse(signed.bytes)
    parsed.schema = 1
    delete parsed.archive
    const bytes = Buffer.from(JSON.stringify(parsed))
    expect(() => verifySignedArchive({ manifest: { bytes, signature: crypto.sign(null, bytes, options.privateKey) },
      publicKey: options.publicKey, expectedVersion: version, expectedChannel: 'nightly', archivePath: options.archivePath })).toThrow(/metadata is required/)
    expect(() => signWindowsPackage({ ...options, version: '0.9.18-nightly.583' })).toThrow(/filename/)
  } finally { cleanup() }
})

test('signer refuses unknown user-owned files and linked runtime files', () => {
  const { options, cleanup } = fixture()
  try {
    fs.writeFileSync(path.join(options.runtimeDir, 'portable.txt'), 'user file')
    expect(() => signWindowsPackage(options)).toThrow(/not an Atlas runtime file/)
    fs.unlinkSync(path.join(options.runtimeDir, 'portable.txt'))
    fs.linkSync(path.join(options.runtimeDir, 'Atlas.exe'), path.join(options.runtimeDir, 'resources', 'link.exe'))
    expect(() => signWindowsPackage(options)).toThrow(/regular package file/)
  } finally { cleanup() }
})
