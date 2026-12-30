import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import Module from 'module'

// run-context-action reported {success:true} for everything, unconditionally.
// The renderer then discarded it anyway (App.jsx fired and forgot), so a failed
// "Open Game Folder" was a click that did nothing, with the reason -- when there
// was one -- going to a main-process console the user does not have open.
//
// Both ends change: the handler reports what happened, and the renderer has
// something worth reading.

const ipcHandlers = new Map()
let restoreLoad
let launchCalls = []
let launchResult
let broadcastCalls = []
let toggleWishlistResult
let toggleWishlistCalls = []
let blacklistBroadcasts = []
let blacklistResult
let blacklistCalls = []
let collectionVisibilityCalls = []
let collectionVisibilityResult
let collectionBroadcastCount = 0
let dialogResponse = 1

beforeEach(() => {
  ipcHandlers.clear()
  launchCalls = []
  launchResult = async () => undefined
  broadcastCalls = []
  toggleWishlistCalls = []
  toggleWishlistResult = async () => ({ success: true })
  blacklistBroadcasts = []
  blacklistCalls = []
  collectionVisibilityCalls = []
  collectionVisibilityResult = { success: true }
  collectionBroadcastCount = 0
  dialogResponse = 1
  blacklistResult = async () => ({ success: true, isBlacklisted: true, removedFromWishlist: false })

  const electronStub = {
    ipcMain: { handle: (channel, fn) => ipcHandlers.set(channel, fn) },
    BrowserWindow: {
      getAllWindows: () => [{
        isDestroyed: () => false,
        webContents: {
          send: (channel, payload) => {
            if (channel === 'wishlist-updated') broadcastCalls.push(payload)
            if (channel === 'blacklist-updated') blacklistBroadcasts.push(payload)
          },
        },
      }],
      fromWebContents: () => null,
    },
    dialog: { showMessageBox: async () => ({ response: dialogResponse }) },
    shell: { openPath: async () => '', openExternal: () => {} },
    app: { getVersion: () => '0.0.0' },
    Menu: { buildFromTemplate: () => ({ popup: () => {} }) },
    desktopCapturer: { getSources: async () => [] },
    screen: { getAllDisplays: () => [] },
  }
  const originalLoad = Module._load
  Module._load = function patched(request, parent, isMain) {
    if (request === 'electron') return electronStub
    if (request === './games') {
      const { launchTrustedVersion } = require('../electron/ipc/games')
      return {
        launchTrustedVersion: (data, lookup) => launchTrustedVersion(data, lookup, async args => {
          launchCalls.push(args)
          return launchResult(args)
        }),
      }
    }
    if (request === '../db/wishlist') {
      return {
        toggleWishlistEntry: async (entry) => {
          toggleWishlistCalls.push(entry)
          return toggleWishlistResult(entry)
        },
      }
    }
    if (request === '../db/blacklist') {
      return {
        addBlacklistEntry: async (entry) => {
          blacklistCalls.push(entry)
          return blacklistResult(entry)
        },
      }
    }
    if (request === '../db/collections') {
      return {
        setCollectionHiddenFromLibrary: async (...args) => {
          collectionVisibilityCalls.push(args)
          return collectionVisibilityResult
        },
      }
    }
    if (request === './collections') {
      return { broadcastCollectionsChanged: () => { collectionBroadcastCount += 1 } }
    }
    return originalLoad.call(this, request, parent, isMain)
  }
  restoreLoad = () => { Module._load = originalLoad }
})

afterEach(() => {
  if (restoreLoad) restoreLoad()
})

const register = (over = {}) => {
  const registerWindowsHandlers = require('../electron/ipc/windows.js')
  const ctx = {
    contextMenuData: new Map(),
    contextMenuId: 1,
    mainWindow: null,
    openGameFolderForVersion: async () => ({ success: true }),
    getTrustedVersion: async () => ({ version: 'v1.0', exec_path: '', game_path: '/g' }),
    createGameDetailsWindow: () => {},
    ...over,
  }
  registerWindowsHandlers(ctx)
  return ipcHandlers.get('run-context-action')
}

describe('run-context-action', () => {
  test('collection visibility writes and broadcasts only successful changes', async () => {
    const run = register()
    const action = { action: 'setCollectionHiddenFromLibrary', collectionId: 4, hideFromLibrary: true }
    expect(await run({ sender: null }, action)).toEqual({ success: true })
    expect(collectionVisibilityCalls).toEqual([[4, true]])
    expect(collectionBroadcastCount).toBe(1)
    collectionVisibilityResult = { success: false, error: 'Collection not found' }
    expect(await run({ sender: null }, { ...action, hideFromLibrary: false })).toMatchObject(collectionVisibilityResult)
    expect(collectionBroadcastCount).toBe(1)
  })

  test('reports a launch failure rather than a premature success', async () => {
    const run = register()
    launchResult = async () => { throw new Error('Install umu-launcher to run this game.') }
    expect(await run({ sender: null }, { action: 'launch', recordId: 7, version: 'v1.0' }))
      .toMatchObject({ success: false, error: 'Install umu-launcher to run this game.' })
  })

  test('returns an optional Gamescope warning on a successful launch', async () => {
    const run = register()
    launchResult = async () => 'Gamescope is not installed. Launching without it.'
    expect(await run({ sender: null }, { action: 'launch', recordId: 7, version: 'v1.0' }))
      .toMatchObject({ success: true, warning: 'Gamescope is not installed. Launching without it.' })
  })

  test('carries an open-folder failure back to the renderer', async () => {
    const run = register({
      openGameFolderForVersion: async () => ({
        success: false,
        error: 'The folder no longer exists: /games/Test/gone',
      }),
    })

    const result = await run({ sender: null }, { action: 'openFolder', recordId: 7, versionId: 11 })
    expect(result.success).toBe(false)
    expect(result.error).toContain('/games/Test/gone')
  })

  test('carries an open-folder success back too', async () => {
    const run = register()
    const result = await run({ sender: null }, { action: 'openFolder', recordId: 7, versionId: 11 })
    expect(result.success).toBe(true)
  })

  test('passes the version id straight through to the opener', async () => {
    let seen = null
    const run = register({
      openGameFolderForVersion: async (data) => { seen = data; return { success: true } },
    })
    await run({ sender: null }, { action: 'openFolder', recordId: 7, versionId: 33 })
    expect(seen.recordId).toBe(7)
    expect(seen.versionId).toBe(33)
  })

  // Fire-and-forget actions keep their old shape, so nothing else has to change.
  test('an action that reports nothing still reads as success', async () => {
    const run = register()
    const result = await run({ sender: null }, { action: 'properties', recordId: 7 })
    expect(result.success).toBe(true)
  })

  // launchGame picks steam:// over goggalaxy:// from `source`, and prefers the
  // VERSION's appid over the title-level mapping (electron/ipc/games.js).
  // handleContextAction dropped both, so it fell back to getSteamIDbyRecord --
  // which resolves the TITLE mapping, and therefore launches the wrong version
  // for a title holding two Steam versions.
  test('launch forwards the version source and appid', async () => {
    const run = register({
      getTrustedVersion: async () => ({
        version: 'Steam',
        exec_path: '',
        game_path: '/steam/steamapps/common/Test',
        source: 'steam',
        source_app_id: '620',
      }),
    })

    await run({ sender: null }, { action: 'launch', recordId: 7, versionId: 22 })
    await new Promise((resolve) => setImmediate(resolve))

    expect(launchCalls).toHaveLength(1)
    expect(launchCalls[0].source).toBe('steam')
    expect(launchCalls[0].sourceAppId).toBe('620')
  })

  test('forwards trusted launcher settings and rejects an untrusted version before execution', async () => {
    const lookup = async (recordId, version) => {
      expect(recordId).toBe(7)
      if (version !== 'v1') throw new Error('Version not found')
      return {
        version, exec_path: '/game/Game.EXE', game_path: '/game',
        source: 'local', launch_program: '/game/Launcher.exe', launch_arguments: '--example',
      }
    }
    const run = register({ getTrustedVersion: lookup })
    const { launchTrustedVersion } = require('../electron/ipc/games')
    const args = []
    const data = { action: 'launch', recordId: 7, version: 'v1', execPath: '/untrusted.exe' }
    await launchTrustedVersion(data, lookup, async options => args.push(options))
    await run({ sender: null }, data)
    expect(launchCalls[0]).toEqual(args[0])
    expect(args[0]).toEqual({
      recordId: 7, version: 'v1', execPath: '/game/Game.EXE', gamePath: '/game',
      extension: 'exe', source: 'local', sourceAppId: null,
      launcher: '/game/Launcher.exe', parameters: '--example',
    })
    expect(await run({ sender: null }, { ...data, version: 'missing' }))
      .toMatchObject({ success: false, error: 'Version not found' })
    expect(launchCalls).toHaveLength(1)
  })

  test('both launch routes pass the exact version id through and trust the chosen database row', async () => {
    const lookup = async (recordId, version, versionId) => {
      expect(recordId).toBe(7)
      expect(version).toBe('same label')
      if (versionId !== 2) throw new Error('Version not found')
      return { version, exec_path: '', game_path: '/steam', source: 'steam', source_app_id: '620' }
    }
    const run = register({ getTrustedVersion: lookup })
    const { launchTrustedVersion } = require('../electron/ipc/games')
    const data = { action: 'launch', recordId: 7, version: 'same label', versionId: 2, sourceAppId: '999' }
    const direct = []
    await launchTrustedVersion(data, lookup, async (args) => direct.push(args))
    await run({ sender: null }, data)
    expect(direct[0]).toMatchObject({ source: 'steam', sourceAppId: '620', gamePath: '/steam' })
    expect(launchCalls).toEqual(direct)
    expect(await run({ sender: null }, { ...data, versionId: 3 })).toMatchObject({ success: false, error: 'Version not found' })
    expect(launchCalls).toHaveLength(1)
  })

  // The context-menu toggleWishlist path broadcasts wishlist-updated with a
  // source tag so the renderer can decide whether to refetch the catalog.
  test('toggleWishlist broadcasts wishlist-updated with source context-menu', async () => {
    const run = register()
    await run({ sender: null }, { action: 'toggleWishlist', recordId: 7 })
    expect(broadcastCalls).toHaveLength(1)
    expect(broadcastCalls[0].source).toBe('context-menu')
    expect(broadcastCalls[0].success).toBe(true)
  })

  // The renderer flips its identity-key set optimistically and discards the
  // result, so the broadcast has to fire on failure too -- otherwise nothing
  // ever tells it to re-read the DB and the grid keeps the wrong state.
  test('toggleWishlist still broadcasts when the write fails', async () => {
    toggleWishlistResult = async () => ({ success: false, inLibrary: true })
    const run = register()
    await run({ sender: null }, { action: 'toggleWishlist', recordId: 7 })
    expect(broadcastCalls).toHaveLength(1)
    expect(broadcastCalls[0]).toEqual({
      source: 'context-menu',
      success: false,
      inLibrary: true,
    })
  })

  test('toggleWishlist still broadcasts when the toggle throws', async () => {
    toggleWishlistResult = async () => { throw new Error('db is gone') }
    const run = register()
    await expect(run({ sender: null }, { action: 'toggleWishlist', recordId: 7 }))
      .resolves.toBeDefined()
    expect(broadcastCalls).toHaveLength(1)
    expect(broadcastCalls[0].success).toBe(false)
  })

  test('toggleWishlist passes the action payload through to the db layer', async () => {
    const run = register()
    await run({ sender: null }, { action: 'toggleWishlist', f95_id: 44821, title: 'Foo' })
    expect(toggleWishlistCalls).toHaveLength(1)
    expect(toggleWishlistCalls[0].f95_id).toBe(44821)
    expect(toggleWishlistCalls[0].title).toBe('Foo')
  })

  // Browse refreshes only on blacklist-updated, so a successful blacklist that
  // did not broadcast would leave the title on screen until something else
  // refetched the catalog.
  test('blacklistGame writes the entry and broadcasts blacklist-updated', async () => {
    blacklistResult = async () => ({ success: true, isBlacklisted: true, removedFromWishlist: true })
    const run = register()
    const result = await run({ sender: null }, { action: 'blacklistGame', f95_id: 321, title: 'Unwanted' })
    expect(blacklistCalls).toHaveLength(1)
    expect(blacklistCalls[0]).toMatchObject({ f95_id: 321, title: 'Unwanted' })
    expect(result.success).toBe(true)
    expect(blacklistBroadcasts).toEqual([{ removedFromWishlist: true }])
  })

  test('hiding a creator is confirmed, cancellable, and does not remove wishlist rows', async () => {
    const run = register()
    const action = { action: 'blacklistGame', kind: 'creator', creator: 'Studio' }
    expect(await run({ sender: null }, action)).toMatchObject({ success: true, cancelled: true })
    expect(blacklistCalls).toHaveLength(0)
    expect(blacklistBroadcasts).toHaveLength(0)
    dialogResponse = 0
    expect(await run({ sender: null }, action)).toMatchObject({ success: true })
    expect(blacklistCalls).toEqual([action])
    expect(blacklistBroadcasts).toEqual([{ removedFromWishlist: false }])
  })

  // No optimistic flip exists to reconcile, so a failure broadcasts nothing and
  // is returned instead -- App.jsx toasts it.
  test('a failed blacklist is returned, not broadcast', async () => {
    blacklistResult = async () => { throw new Error('db is gone') }
    const run = register()
    const result = await run({ sender: null }, { action: 'blacklistGame', f95_id: 321 })
    expect(result.success).toBe(false)
    expect(result.error).toContain('db is gone')
    expect(blacklistBroadcasts).toEqual([])
  })
})
