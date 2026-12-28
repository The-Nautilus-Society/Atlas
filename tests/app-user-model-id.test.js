import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

// Execute the actual startup block instead of loading Electron's entire main
// process (which opens the database and starts services). The boundary markers
// deliberately fail this test if the startup code is moved or removed.
const source = readFileSync(new URL('../electron/main.js', import.meta.url), 'utf8')
const start = source.indexOf('// The shell identity is separate from the package name and data directories.')
const end = source.indexOf('// Local downloaded media (banners/previews)', start)
if (start < 0 || end <= start) throw new Error('Cannot find the shell identity startup block')
const startup = source.slice(start, end)

function initialize(platform, metadata) {
  const app = {
    setAppUserModelId: vi.fn(),
    setName: vi.fn(),
    getPath: vi.fn(),
    setPath: vi.fn(),
  }
  const requirePackage = vi.fn((name) => {
    expect(name).toBe('../package.json')
    return metadata
  })
  runInNewContext(startup, { process: { platform }, require: requirePackage, app })
  // Window/shortcut identity is not a user data migration. Do not read or
  // change Electron's path or name settings as part of this startup step.
  expect(app.setName).not.toHaveBeenCalled()
  expect(app.getPath).not.toHaveBeenCalled()
  expect(app.setPath).not.toHaveBeenCalled()
  return { app, requirePackage }
}

describe('Windows shell identity startup', () => {
  it('uses the packaged app ID even when electron-builder removes build metadata', () => {
    const { app, requirePackage } = initialize('win32', {
      name: 'atlas',
      atlasAppId: 'com.nautilussociety.atlas',
    })
    expect(requirePackage).toHaveBeenCalledOnce()
    expect(app.setAppUserModelId).toHaveBeenCalledExactlyOnceWith('com.nautilussociety.atlas')
  })

  it('prefers packaged metadata over a development build value', () => {
    const { app } = initialize('win32', {
      atlasAppId: 'com.nautilussociety.atlas',
      build: { appId: 'com.example.development' },
    })
    expect(app.setAppUserModelId).toHaveBeenCalledExactlyOnceWith('com.nautilussociety.atlas')
  })

  it('falls back to build.appId during development', () => {
    const { app } = initialize('win32', { build: { appId: 'com.nautilussociety.atlas' } })
    expect(app.setAppUserModelId).toHaveBeenCalledExactlyOnceWith('com.nautilussociety.atlas')
  })

  it('does nothing when app identity metadata is missing', () => {
    const { app } = initialize('win32', { name: 'atlas' })
    expect(app.setAppUserModelId).not.toHaveBeenCalled()
  })

  it.each(['linux', 'darwin'])('does not read package metadata or change shell identity on %s', (platform) => {
    const { app, requirePackage } = initialize(platform, { atlasAppId: 'com.nautilussociety.atlas' })
    expect(requirePackage).not.toHaveBeenCalled()
    expect(app.setAppUserModelId).not.toHaveBeenCalled()
  })
})
