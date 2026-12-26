import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import Module from 'module'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

// #84: adding a source mapping by hand (a Steam/F95/LC id, or a remap to an
// Atlas entry) left the title's art untouched until a manual Refresh Media.
// Both save paths now start the background media fill the Browse install
// uses, which downloads only URLs that are not already stored.

const require_ = createRequire(import.meta.url)
const ipcHandlers = new Map()
const fetchSteamMetadata = vi.fn()
let restoreLoad = null

beforeAll(() => {
  const originalLoad = Module._load
  Module._load = function patched(request, parent, isMain) {
    if (request === 'electron') {
      return {
        ipcMain: { handle: (channel, fn) => ipcHandlers.set(channel, fn) },
        BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
        shell: {}, app: {}, dialog: {},
      }
    }
    if (request === "../scanners/steamscanner" && parent.filename.endsWith("importer.js")) {
      return { fetchAndStoreSteamData: fetchSteamMetadata }
    }
    // Only the post-install refresh needs a live library connection.
    if (request === '../db/versions' && parent.filename.endsWith('importer.js')) {
      return { getGame: async () => null }
    }
    return originalLoad.call(this, request, parent, isMain)
  }
  restoreLoad = () => { Module._load = originalLoad }
})
afterAll(() => {
  restoreLoad?.()
})

describe('mapping saves start a media fill (#84)', () => {
  it('set-manual-mappings calls ctx.startBackgroundMediaFill at call time', async () => {
    const ctx = { setManualMappings: async (id, mappings) => mappings }
    require_('../electron/ipc/games.js').registerGamesHandlers(ctx)
    // Assigned after registration, the way importer.js publishes it: a value
    // destructured at registration time would still be undefined here.
    ctx.startBackgroundMediaFill = vi.fn()
    const handler = ipcHandlers.get('set-manual-mappings')
    const result = await handler({}, { recordId: 5, mappings: { f95_id: '123' } })
    expect(result.error).toBeUndefined()
    expect(result.success).toBe(true)
    expect(ctx.startBackgroundMediaFill).toHaveBeenCalledWith(5, 'set-manual-mappings', null)
  })

  it('populates cold Steam metadata before resolving artwork for a manual mapping (#84)', async () => {
    let cached = false
    fetchSteamMetadata.mockImplementation(async () => { cached = true })
    const resolved = []
    const ctx = {
      db: { get: (_sql, _params, callback) => callback(null, cached ? { present: 1 } : null) },
      getMediaStorageMode: () => 'download', getMetadataSourceOrder: () => ['steam'],
      setManualMappings: async (_id, mappings) => mappings, addSteamMapping: vi.fn(),
      GetAtlasIDbyRecord: async () => null,
      getRemoteBannerUrl: async () => { resolved.push(cached); return null },
      getRemotePreviewUrls: async () => [], getStoredBannerUrls: async () => [],
      getStoredPreviewUrls: async () => [],
    }
    require_('../electron/ipc/games.js').registerGamesHandlers(ctx)
    require_('../electron/ipc/importer.js')(ctx)
    const save = () => ipcHandlers.get('set-manual-mappings')({}, { recordId: 5, mappings: { steam_appid: '4349910' } })
    await save()
    await vi.waitFor(() => expect(resolved).toEqual([true]))
    await save()
    await vi.waitFor(() => expect(resolved).toEqual([true, true]))
    expect(fetchSteamMetadata).toHaveBeenCalledTimes(1)
  })

  it('does not start a fill when the save fails', async () => {
    const ctx = {
      setManualMappings: async () => { throw new Error('disk full') },
      startBackgroundMediaFill: vi.fn(),
    }
    require_('../electron/ipc/games.js').registerGamesHandlers(ctx)
    const handler = ipcHandlers.get('set-manual-mappings')
    const result = await handler({}, { recordId: 5, mappings: { f95_id: '1' } })
    expect(result.success).toBe(false)
    expect(ctx.startBackgroundMediaFill).not.toHaveBeenCalled()
  })

  it('add-atlas-mapping starts the fill after the mapping is written', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'importer.js'), 'utf8')
    const handler = src.slice(src.indexOf('ipcMain.handle("add-atlas-mapping"'), src.indexOf('ipcMain.handle("find-f95-id"'))
    expect(handler.indexOf('await addAtlasMapping(')).toBeGreaterThan(-1)
    expect(handler.indexOf('startBackgroundMediaFill(recordId')).toBeGreaterThan(handler.indexOf('await addAtlasMapping('))
    expect(src).toContain('ctx.startBackgroundMediaFill = startBackgroundMediaFill')
  })
})

// Run the real Browse drop handler with a fresh title, without network or a user database.
it.each(['download', 'stream'])('Browse install fills missing artwork only in download mode (%s, #231)', async mode => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-browse-'))
  try {
    const sourcePath = path.join(root, 'game.exe')
    fs.writeFileSync(sourcePath, 'fixture')
    const ctx = {
      db: { get: (_sql, _params, cb) => cb(null, null) },
      appConfig: { Library: { gameFolder: root } },
      addGame: async () => 7, addAtlasMapping: vi.fn(),
      upsertVersion: vi.fn(), getAssetBasePath: () => root,
      getMediaStorageMode: () => mode, getMetadataSourceOrder: () => [],
      GetAtlasIDbyRecord: vi.fn(async () => 42),
      getRemoteBannerUrl: async () => null, getRemotePreviewUrls: async () => [],
      getStoredPreviewUrls: async () => [], getStoredBannerUrls: async () => [],
    }
    require_('../electron/ipc/importer.js')(ctx)
    const result = await ipcHandlers.get('import-catalog-entry')({}, {
      catalog: { title: 'Sample', creator: 'Fixture', atlas_id: 42 }, sourcePath, version: '1.0',
    })
    expect(result.error).toBeUndefined()
    expect(result.success).toBe(true)
    expect(ctx.GetAtlasIDbyRecord).toHaveBeenCalledTimes(mode === 'download' ? 1 : 0)
    if (mode === 'download') {
      expect(ctx.GetAtlasIDbyRecord).toHaveBeenCalledWith(7)
      expect(ctx.upsertVersion.mock.invocationCallOrder[0]).toBeLessThan(ctx.GetAtlasIDbyRecord.mock.invocationCallOrder[0])
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
