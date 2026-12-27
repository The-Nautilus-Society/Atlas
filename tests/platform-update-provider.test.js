import { test, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { PlatformUpdateProvider } = require('../electron/update/platformUpdateProvider')
const { createClient } = require('electron-updater/out/providerFactory')
const { HttpError } = require('builder-util-runtime')
const { normalizeUpdateError } = require('../electron/utils/updateErrors')

const latest = '0.9.18-nightly.582'
const previous = '0.9.18-nightly.581'
const stable = '0.9.18'
function fixture({ platform = 'linux', channel = 'nightly', baseline = '0.9.18-nightly.580', entries, absent = [], firstError, wrongVersion, unsafeAsset, changeChannel }) {
  const suffix = platform === 'linux' ? '-linux' : ''
  const manifest = channel + suffix + '.yml'
  const sha512 = createHash('sha512').update('fixture').digest('base64')
  const file = platform === 'linux' ? 'Atlas.AppImage' : 'Atlas.exe'
  const entriesList = entries || [
    { version: latest, ready: true },
    { version: previous, ready: true },
  ]
  const release = ({ version, ready, prerelease = version.includes('-nightly'), draft = false }) => ({
    tag_name: 'v' + version, name: version, body: 'Release notes', prerelease, draft,
    assets: ready ? [manifest, file, ...(platform === 'win32' ? ['Atlas-' + version + '-windows-x64.zip', 'Atlas-' + version + '-windows-x64.zip.sha256'] : [])].map(name => ({ name, state: 'uploaded' })) : [],
  })
  const calls = []
  const updater = { channel, allowPrerelease: channel === 'nightly', currentVersion: baseline, fullChangelog: false }
  const executor = {
    async request({ hostname, path }) {
      calls.push({ hostname, path })
      if (path.endsWith('.atom')) return '<feed>' + entriesList.map(e => '<entry><link href="https://github.com/fixture/atlas/releases/tag/v' + e.version + '"/><title>' + e.version + '</title><content>Note</content></entry>').join('') + '</feed>'
      if (path === '/fixture/atlas/releases/latest') return JSON.stringify({ tag_name: 'v' + entriesList[0].version })
      if (hostname === 'api.github.com') {
        if (changeChannel) updater.channel = channel === 'nightly' ? 'latest' : 'nightly'
        return JSON.stringify(entriesList.map(release))
      }
      const tag = path.match(/\/download\/v([^/]+)\//)?.[1]
      if (tag) {
        if (firstError && path.endsWith(manifest) && tag === entriesList[0].version) throw firstError
        if (absent.includes(tag) || !entriesList.find(e => e.version === tag)?.ready) throw new HttpError(404)
        return JSON.stringify({ version: wrongVersion || tag, files: [{ url: unsafeAsset || file, sha512 }], path: unsafeAsset || file, sha512 })
      }
      throw Error('Unexpected URL: ' + hostname + path)
    },
  }
  const provider = createClient({ provider: 'custom', updateProvider: PlatformUpdateProvider, owner: 'fixture', repo: 'atlas', channel }, updater, { platform, executor })
  return { provider, calls, file }
}

for (const platform of ['linux', 'win32']) {
  test(platform + ' newest ready release uses the normal provider with no API fallback', async () => {
    const { provider, calls } = fixture({ platform })
    const info = await provider.getLatestVersion()
    expect(info.version).toBe(latest)
    expect(calls.some(c => c.hostname === 'api.github.com')).toBe(false)
  })
  test(platform + ' missing newest manifest selects previous ready version and keeps tagged download URLs', async () => {
    const { provider, calls, file } = fixture({ platform, entries: [{ version: latest, ready: false }, { version: previous, ready: true }] })
    const info = await provider.getLatestVersion()
    expect(info.version).toBe(previous)
    expect(calls.filter(c => c.hostname === 'api.github.com')).toHaveLength(1)
    expect(provider.resolveFiles(info)[0].url.href).toBe('https://github.com/fixture/atlas/releases/download/v' + previous + '/' + file)
  })
}

test('no newer ready release means pending, not replay or misleading up-to-date', async () => {
  const { provider } = fixture({ baseline: previous, entries: [{ version: latest, ready: false }, { version: previous, ready: true }] })
  const error = await provider.getLatestVersion().catch(e => e)
  expect(normalizeUpdateError(error)).toMatchObject({ code: 'UPDATE_PACKAGE_NOT_READY', retryable: true })
})

test('nightly fallback ignores stable, drafts and old releases', async () => {
  const { provider } = fixture({ entries: [
    { version: latest, ready: false },
    { version: '0.9.19', ready: true },
    { version: '0.9.18-nightly.583', ready: true, draft: true },
    { version: previous, ready: true },
  ] })
  expect((await provider.getLatestVersion()).version).toBe(previous)
})

test('stable fallback ignores nightly and uses own installed baseline even when switching', async () => {
  const { provider } = fixture({ channel: 'latest', baseline: '0.0.0', entries: [
    { version: '0.9.19', ready: false },
    { version: latest, ready: true },
    { version: stable, ready: true },
  ] })
  expect((await provider.getLatestVersion()).version).toBe(stable)
})

test('network and 403 errors cannot become a missing package', async () => {
  for (const firstError of [new HttpError(403), Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })]) {
    const { provider, calls } = fixture({ firstError, entries: [{ version: latest, ready: false }, { version: previous, ready: true }] })
    await expect(provider.getLatestVersion()).rejects.toBe(firstError)
    expect(calls.some(c => c.hostname === 'api.github.com')).toBe(false)
  }
})

test('fallback rejects wrong versions, external or traversing assets and channel changes mid-check', async () => {
  const entries = [{ version: latest, ready: false }, { version: previous, ready: true }]
  for (const options of [{ wrongVersion: latest }, { unsafeAsset: '../Atlas.AppImage' }, { unsafeAsset: 'https://other.example/Atlas.AppImage' }]) {
    const { provider } = fixture({ entries, ...options })
    await expect(provider.getLatestVersion()).rejects.toMatchObject({ code: 'ERR_UPDATER_INVALID_UPDATE_INFO' })
  }
  const { provider } = fixture({ entries, changeChannel: true })
  await expect(provider.getLatestVersion()).rejects.toMatchObject({ code: 'ERR_UPDATER_CHANNEL_CHANGED' })
})
