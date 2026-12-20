import { describe, it, expect, afterEach } from 'vitest'
import Module from 'node:module'

// #275: Steam's GetItems names the current transparent logo library_logo /
// library_logo_2x, with a hashed path (".../4349910/<hash>/logo_2x.png").
// electron/db/media.js only looked for the older logo / logo_2x keys, found
// nothing, and fell back to the flat ".../4349910/logo.png" convention URL,
// which 404s for newer apps (Kelly's Family in the report). The scanner in
// electron/scanners/steamscanner.js already tried all four keys.

let restore = null
afterEach(() => { if (restore) restore(); restore = null })

const loadMediaWith = (assets) => {
  const axiosStub = { get: async () => ({ data: { response: { store_items: [{ assets }] } } }) }
  const electronStub = { app: { getPath: () => '/tmp' }, ipcMain: { handle: () => {} }, BrowserWindow: { getAllWindows: () => [] }, safeStorage: { isEncryptionAvailable: () => false } }
  const originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'axios' && /db[\\/]media\.js$/.test(parent?.filename || '')) return axiosStub
    if (request === 'electron') return electronStub
    return originalLoad.call(this, request, parent, isMain)
  }
  restore = () => { Module._load = originalLoad }
  const resolved = require.resolve('../electron/db/media.js')
  delete require.cache[resolved]
  return require('../electron/db/media.js')
}

const BASE = 'https://shared.fastly.steamstatic.com/store_item_assets/'
const FORMAT = 'steam/apps/4349910/${FILENAME}?t=1'
const HASH = 'ad2227c49864e4cab415ed2a6cc337c66d2b300d'

describe('Steam logo from GetItems (#275)', () => {
  it('uses library_logo_2x when the response only has library_* logo keys', async () => {
    const media = loadMediaWith({
      asset_url_format: FORMAT,
      library_logo: `${HASH}/logo.png`,
      library_logo_2x: `${HASH}/logo_2x.png`,
    })
    const urls = await media.__testables.fetchSteamStoreAssetUrls(4349910)
    expect(urls.logo).toBe(`${BASE}steam/apps/4349910/${HASH}/logo_2x.png?t=1`)
  })

  it('prefers the GetItems logo over a stored flat logo.png guess, but not over a real stored URL', () => {
    const { pickSteamLogoUrl } = loadMediaWith({}).__testables
    const api = `${BASE}steam/apps/4349910/${HASH}/logo_2x.png?t=1`
    expect(pickSteamLogoUrl(`${BASE}steam/apps/4349910/logo.png`, api, 4349910)).toBe(api)
    const stored = `${BASE}steam/apps/4349910/${HASH}/logo.png`
    expect(pickSteamLogoUrl(stored, api, 4349910)).toBe(stored)
    expect(pickSteamLogoUrl('', '', 4349910)).toBe(`${BASE}steam/apps/4349910/logo.png`)
  })

  it('still reads the older logo keys', async () => {
    const media = loadMediaWith({ asset_url_format: FORMAT, logo: 'logo.png' })
    const urls = await media.__testables.fetchSteamStoreAssetUrls(4349910)
    expect(urls.logo).toBe(`${BASE}steam/apps/4349910/logo.png?t=1`)
  })
})
