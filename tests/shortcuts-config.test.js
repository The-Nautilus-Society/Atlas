import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Module from 'module'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)

const SETTINGS_PATH = require_.resolve('../electron/ipc/settings.js')
const PRELOAD_PATH = require_.resolve('../electron/preload.js')

let handlers
let windows
let sends
let restoreLoad
let writeConfigAtomic

const installSettingsStub = () => {
  handlers = {}
  sends = []
  const makeWindow = () => ({
    isDestroyed: () => false,
    webContents: {
      send: vi.fn((channel, payload) => sends.push({ channel, payload })),
    },
  })
  windows = [makeWindow(), makeWindow()]
  const electronStub = {
    ipcMain: { handle: (channel, fn) => { handlers[channel] = fn } },
    BrowserWindow: {
      getAllWindows: () => windows,
      fromWebContents: () => null,
    },
  }
  // Stub the persistence boundary so failure tests never touch a real INI.
  writeConfigAtomic = vi.fn()
  const originalLoad = Module._load
  Module._load = function patched(request, parent, isMain) {
    if (request === 'electron') return electronStub
    if (request === '../config/writeConfigAtomic') return { writeConfigAtomic }
    if (request === '../utils/sevenZipDetect') return { detectSevenZipPath: async () => 'detected-7z' }
    return originalLoad.call(this, request, parent, isMain)
  }
  restoreLoad = () => { Module._load = originalLoad }
}

describe('shortcut config default', () => {
  it('includes an empty Shortcuts.bindings string in the default config', () => {
    const { buildDefaultConfig } = require_('../electron/config/configSchema.js')
    expect(buildDefaultConfig('/data')).toHaveProperty('Shortcuts.bindings', '')
  })
})

describe('save-settings shortcuts broadcast', () => {
  beforeEach(() => {
    installSettingsStub()
    delete require_.cache[SETTINGS_PATH]
  })

  afterEach(() => {
    restoreLoad?.()
    delete require_.cache[SETTINGS_PATH]
  })

  const makeCtx = (bindings) => ({
    appConfig: { Shortcuts: { bindings } },
    dataDir: '/data',
    configPath: '/tmp/shortcuts.ini',
  })

  it.each([
    ['save-settings', { Shortcuts: { bindings: 'rejected' } }],
    ['set-nsfw-enabled', true],
    ['detect-seven-zip', undefined],
  ])('%s keeps a failed write out of live settings and the next save', async (channel, payload) => {
    const ctx = { ...makeCtx('original'), nsfwConfigured: false }
    const original = ctx.appConfig
    require_(SETTINGS_PATH)(ctx)
    writeConfigAtomic.mockImplementationOnce(() => { throw new Error('disk full') })

    const result = await handlers[channel]({}, payload)
    expect(result).toMatchObject({ success: false, error: 'disk full' })
    expect(ctx.appConfig).toBe(original)
    expect(ctx.nsfwConfigured).toBe(false)
    expect(sends).toEqual([])

    const unrelated = { Library: { downloadsFolder: 'other' } }
    expect(await handlers['save-settings']({}, unrelated)).toEqual({ success: true })
    expect(writeConfigAtomic).toHaveBeenLastCalledWith(ctx.configPath, { ...original, ...unrelated })
    expect(ctx.appConfig).toEqual({ ...original, ...unrelated })
  })

  it('saves named recommendation profiles atomically, validates weights, and ignores stale generic saves', async () => {
    const ctx = makeCtx('')
    require_(SETTINGS_PATH)(ctx)
    const payload = [{id:'balanced',weights:{favoriteWeight:2}},
      {id:'custom-one',name:'My profile',weights:{favoriteWeight:999,likesWeight:-2,recencyWeight:'bad',unknown:4}},
      {id:'custom-one',name:'duplicate',weights:{favoriteWeight:0}}]
    writeConfigAtomic.mockImplementationOnce(()=>{throw new Error('disk full')})
    expect(await handlers['save-recommendation-presets']({},payload)).toMatchObject({success:false})
    expect(ctx.appConfig.Recommendations).toBeUndefined()
    expect(sends).toEqual([])
    const result=await handlers['save-recommendation-presets']({},payload)
    expect(result.success).toBe(true)
    expect(result.presets.map(p=>p.id)).toEqual(['balanced','favorites-first','highly-rated','close-matches','fresh-finds','play-backlog','play-continue','play-favorites','cleanup-balanced','cleanup-space','cleanup-low-rated','update-personal','update-favorites','update-playtime','update-original','custom-one'])
    expect(result.presets[0].weights.favoriteWeight).toBe(2)
    expect(result.presets.at(-1).weights).toMatchObject({favoriteWeight:4,likesWeight:0,recencyWeight:.2})
    expect(result.presets.at(-1).weights.unknown).toBeUndefined()
    expect(sends.filter(send=>send.channel==='recommendation-presets-changed')).toHaveLength(2)
    const saved=ctx.appConfig.Recommendations.presets
    await handlers['save-settings']({}, {Recommendations:{presets:'[]'}, Library:{downloadsFolder:'elsewhere'}})
    expect(ctx.appConfig.Recommendations.presets).toBe(saved)
    const config=await handlers['get-settings']()
    expect(JSON.parse(config.Recommendations.presets)).toEqual(result.presets)
  })

  it('persists Home incoming selection atomically without changing recommendation weights', async () => {
    const ctx=makeCtx('')
    require_(SETTINGS_PATH)(ctx)
    await handlers['save-recommendation-presets']({},[{id:'custom-home',name:'Home test',weights:{favoriteWeight:3}}])
    const original=ctx.appConfig
    const presets=original.Recommendations.presets
    writeConfigAtomic.mockImplementationOnce(()=>{throw new Error('disk full')})
    expect(await handlers['save-home-incoming-preset']({},'custom-home')).toMatchObject({success:false})
    expect(ctx.appConfig).toBe(original)
    expect(await handlers['save-home-incoming-preset']({},'custom-home')).toEqual({success:true,preset:'custom-home'})
    expect(ctx.appConfig.Recommendations.presets).toBe(presets)
    await handlers['save-settings']({}, {Recommendations:{homeIncomingPreset:'fresh-finds'}, Library:{downloadsFolder:'elsewhere'}})
    expect((await handlers['get-settings']()).Recommendations.homeIncomingPreset).toBe('custom-home')
    expect(await handlers['save-home-incoming-preset']({},'play-backlog')).toEqual({success:true,preset:'balanced'})
    expect(ctx.appConfig.Recommendations.presets).toBe(presets)
    expect(await handlers['save-home-incoming-preset']({},'deleted-custom')).toEqual({success:true,preset:'balanced'})
  })

  it('broadcasts the new bindings once to every window when they change', async () => {
    const bindings = JSON.stringify({ openViewLibrary: ['Ctrl+1'] })
    require_(SETTINGS_PATH)(makeCtx(''))
    const save = handlers['save-settings']
    expect(typeof save).toBe('function')

    const result = await save({}, { Shortcuts: { bindings } })

    expect(result.success).toBe(true)
    const shortcutSends = sends.filter((s) => s.channel === 'shortcuts-changed')
    expect(shortcutSends).toHaveLength(windows.length)
    for (const win of windows) {
      expect(win.webContents.send).toHaveBeenCalledTimes(1)
      expect(win.webContents.send).toHaveBeenCalledWith('shortcuts-changed', bindings)
    }
  })

  it('does not broadcast when the bindings are unchanged', async () => {
    const bindings = JSON.stringify({ openViewLibrary: ['Ctrl+1'] })
    require_(SETTINGS_PATH)(makeCtx(bindings))
    const save = handlers['save-settings']

    const result = await save({}, { Shortcuts: { bindings } })

    expect(result.success).toBe(true)
    expect(sends.some((s) => s.channel === 'shortcuts-changed')).toBe(false)
  })
})

describe('preload shortcuts subscription', () => {
  let captured

  beforeEach(() => {
    captured = { api: null, listeners: {}, removeListenerCalls: [], removeAllListenersCalls: [] }
    const originalLoad = Module._load
    Module._load = function patched(request, parent, isMain) {
      if (request === 'electron') {
        return {
          contextBridge: {
            exposeInMainWorld: (name, api) => {
              if (name === 'electronAPI') captured.api = api
            },
          },
          ipcRenderer: {
            invoke: async () => null,
            send: () => {},
            on: (channel, handler) => {
              (captured.listeners[channel] ??= []).push(handler)
            },
            removeListener: (channel, handler) => {
              captured.removeListenerCalls.push({ channel, handler })
              captured.listeners[channel] =
                (captured.listeners[channel] ?? []).filter((h) => h !== handler)
            },
            removeAllListeners: (channel) => {
              captured.removeAllListenersCalls.push(channel)
            },
          },
          webUtils: {},
        }
      }
      return originalLoad.call(this, request, parent, isMain)
    }
    restoreLoad = () => { Module._load = originalLoad }
    delete require_.cache[PRELOAD_PATH]
    require_(PRELOAD_PATH)
  })

  afterEach(() => {
    restoreLoad?.()
    delete require_.cache[PRELOAD_PATH]
  })

  it('registers a shortcuts-changed listener and unsubscribes only its own', () => {
    const api = captured.api
    expect(typeof api.onShortcutsChanged).toBe('function')

    const cb = vi.fn()
    const unsubscribe = api.onShortcutsChanged(cb)
    expect(typeof unsubscribe).toBe('function')
    expect(captured.listeners['shortcuts-changed']).toHaveLength(1)

    ;(captured.listeners['shortcuts-changed'] ?? []).slice().forEach((h) => h({}, 'payload'))
    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb).toHaveBeenCalledWith('payload')

    unsubscribe()
    expect(
      captured.removeListenerCalls.some((c) => c.channel === 'shortcuts-changed'),
    ).toBe(true)
    expect(captured.listeners['shortcuts-changed']).toHaveLength(0)
  })

  it('allows the generic removeAllListeners helper to clear shortcuts-changed', () => {
    const api = captured.api
    expect(typeof api.removeAllListeners).toBe('function')

    api.removeAllListeners('shortcuts-changed')

    expect(captured.removeAllListenersCalls).toContain('shortcuts-changed')
  })
})
