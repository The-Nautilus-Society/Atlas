import { expect, test, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Module from 'node:module'

test.each([
  ['Futanari Quest 2 v0.5', 'Futanari Quest 2', '0.5'],
  ['Summer Days 2 - 0.4.1', 'Summer Days 2', '0.4.1'],
  ['Hotel 69 v1.0', 'Hotel 69', '1.0'],
  ['Game Name 2023 v0.3', 'Game Name 2023', '0.3'],
  ['Being a DIK v0.8.2', 'Being a DIK', '0.8.2'],
  ['Title 3 Chapter 4', 'Title 3', 'Chapter4'],
  ['Title 3 Deluxe', 'Title 3 Deluxe', 'Unknown'],
  ['Demo_Game_12', 'Demo Game', '12'],
  ['Title 2 v1.5b Part 2-PC.zip', 'Title 2', '1.5bPart2'],
])('#489 keeps the actual title of %s', (name, title, version) => {
  const { parseNameMetadata } = require('../electron/scanners/f95scanner')
  expect(parseNameMetadata(name)).toEqual({ title, lookupTitle: title, version })
})

test.each([
  ['pixeldrain', 'https://pixeldrain.com/u/abc123'],
  ['gofile', 'https://gofile.io/d/AbCdEfGh'],
  ['buzzheavier', 'https://buzzheavier.com/abc123'],
])('#486 %s probe and queued names stay in the download folder', async (host, url) => {
  const { downloadPath } = require('../electron/downloads/downloadManager')
  const plugin = require('../electron/downloads/hosts/' + host)
  const dir = path.resolve('downloads')
  try {
    for (const name of ['../outside.zip', '..\\outside.zip', 'C:\\outside.zip', '...hidden.zip']) {
      // Exercise each adapter's actual metadata / URL decoding without contacting a file host.
      vi.stubGlobal('fetch', async request => {
        if (host === 'pixeldrain') return Response.json({ id: 'abc123', name, size: 123 })
        if (host === 'buzzheavier') return new Response('', {
          headers: { 'hx-redirect': 'https://cdn.buzzheavier.com/f/' + encodeURIComponent(name) },
        })
        if (String(request).includes('wt.obf.js')) return new Response('salt="bb22cc33dd44ee"')
        if (String(request).includes('/accounts')) return Response.json({ status: 'ok', data: { token: 'guest', id: 'user' } })
        const file = { type: 'file', name, size: 123, link: 'https://store1.gofile.io/download/web/u/test.zip' }
        return Response.json({ status: 'ok', data: { children: { file } } })
      })
      const probe = await plugin.probe(url)
      expect(probe.fileName).toBe(name)
      for (const result of [await downloadPath(dir, probe, {}), await downloadPath(dir, {}, { fileName: name })]) {
        expect(path.dirname(result)).toBe(dir)
        expect(path.basename(result)).not.toMatch(/^[.]|[\\/:]/)
      }
    }
  } finally { vi.unstubAllGlobals() }
})

test('#486 reject empty names and keep ordinary archive names', async () => {
  const { downloadPath } = require('../electron/downloads/downloadManager')
  const dir = path.resolve('downloads')
  await expect(downloadPath(dir, { fileName: '...' }, {})).rejects.toThrow()
  expect(await downloadPath(dir, { fileName: 'Game v2.zip' }, {})).toBe(path.join(dir, 'Game v2.zip'))
})

test('#486 resume rejects outside paths and sibling folders with the same prefix', async () => {
  const { assertDownloadPath } = require('../electron/downloads/downloadManager')
  await expect(assertDownloadPath('dl', 'dl-other/old.zip')).rejects.toThrow(/outside/i)
})

test.each(['import-catalog-entry', 'import-local-game-version'])(
  '#305 %s installs sibling assets and keeps the selected EXE', async channel => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-exe-'))
    const source = path.join(root, 'source')
    const library = path.join(root, 'library')
    const handlers = new Map()
    const upsertVersion = vi.fn()
    const importer = require.resolve('../electron/ipc/importer')
    const cached = require.cache[importer]
    const load = Module._load
    try {
      fs.mkdirSync(path.join(source, 'assets'), { recursive: true })
      fs.mkdirSync(library)
      fs.writeFileSync(path.join(source, 'assets', 'required.txt'), 'required')
      fs.writeFileSync(path.join(source, 'Game.EXE'), 'game')
      fs.writeFileSync(path.join(source, 'Config.exe'), 'config')
      // Register the real handlers with an in-memory record and a temporary library.
      delete require.cache[importer]
      Module._load = function (request, ...args) {
        if (request === 'electron') return {
          ipcMain: { handle: (key, handler) => handlers.set(key, handler) },
          BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
          app: { getPath: () => root, getAppPath: () => root },
        }
        return load.call(this, request, ...args)
      }
      require(importer)({
        dataDir: root, appConfig: { Library: { gameFolder: library } },
        db: { get: (sql, params, done) => done(null, /FROM games/i.test(sql)
          ? { record_id: 1, title: 'Game', creator: 'QA' } : null) },
        addGame: () => 1, upsertVersion, getAssetBasePath: () => root, getMediaStorageMode: () => 'remote',
      })
      const result = await handlers.get(channel)({ sender: {} }, {
        catalog: { title: 'Game', creator: 'QA' }, recordId: 1, version: '1',
        sourcePath: path.join(source, 'Game.EXE'),
      })
      expect(result.success, result.error).toBe(true)
      const { folder, execPath } = upsertVersion.mock.calls[0][0]
      expect(execPath).toBe(path.join(folder, 'Game.EXE'))
      expect(fs.readFileSync(execPath, 'utf8')).toBe('game')
      expect(fs.readFileSync(path.join(folder, 'assets', 'required.txt'), 'utf8')).toBe('required')
    } finally {
      Module._load = load
      delete require.cache[importer]
      if (cached) require.cache[importer] = cached
      fs.rmSync(root, { recursive: true, force: true })
    }
  },
)

test.each([
  ['#303 selected Steam season', { source: 'steam', source_app_id: '202', game_path: '' }, true],
  ['#549 legacy Steam path', { source: null, game_path: '/old/steamapps/common/Season 2' }, true],
  ['#549 missing local build', { source: null, game_path: '/offline/Season 2', exec_path: '/offline/Season 2/game.exe' }, false],
  ['#549 other Steam app', { source: 'steam', source_app_id: '303', game_path: '' }, false],
  ['#549 stale selected name', null, false],
])('Steam install poll respects the version provider: %s', async (_, selected, shouldRepair) => {
  const rows = [
    { version: 'Season 1', source: 'steam', source_app_id: '101', game_path: '/steam/first' },
  ]
  if (selected) rows.push({ version: 'Season 2', ...selected })
  const handlers = new Map()
  const upsertVersion = vi.fn(async update => {
    const row = rows.find(row => row.version === update.version)
    if (!row) throw new Error('Tried to recreate a stale version')
    Object.assign(row, {
      game_path: update.folder, source_app_id: update.sourceAppId, isInstalled: true,
    })
  })
  const importer = require.resolve('../electron/ipc/importer')
  const cached = require.cache[importer]
  const load = Module._load
  try {
    // Simulate Steam's manifest and the persisted rows while exercising the real poll.
    delete require.cache[importer]
    Module._load = function (request, ...args) {
      if (request === 'electron') return {
        ipcMain: { handle: (key, handler) => handlers.set(key, handler) },
        BrowserWindow: { getAllWindows: () => [] },
      }
      if (request === '../scanners/steamscanner') return {
        isSteamAppInstalled: async () => ({ installed: true, installDir: '/steam/second' }),
      }
      if (request === '../db/versions') return {
        ...load.call(this, request, ...args),
        getGame: async () => ({ hasInstalledVersion: true, versions: rows }),
      }
      return load.call(this, request, ...args)
    }
    require(importer)({ upsertVersion, getAssetBasePath: () => '', getMediaStorageMode: () => 'stream' })
    const poll = () => handlers.get('steam-check-installed')(null, { recordId: 1, appid: '202', version: 'Season 2' })
    expect(await poll()).toMatchObject({ installed: true, changed: shouldRepair })
    if (!shouldRepair) {
      expect(upsertVersion).not.toHaveBeenCalled()
      return
    }
    expect(rows.map(row => [row.game_path, row.source_app_id])).toEqual([
      ['/steam/first', '101'], ['/steam/second', '202'],
    ])
    expect(await poll()).toMatchObject({ installed: true, changed: false })
    expect(upsertVersion).toHaveBeenCalledTimes(1)
    // A manifest identifies a Steam version, even if another record uses its folder.
    expect(upsertVersion).toHaveBeenCalledWith(expect.anything(), 1, { matchByPath: false })
  } finally {
    Module._load = load
    delete require.cache[importer]
    if (cached) require.cache[importer] = cached
  }
})

test('#230 bulk match resolution reconciles only the archive with matching release digits', async () => {
  const importer = require.resolve('../electron/ipc/importer')
  const cached = require.cache[importer]
  const load = Module._load
  const handlers = new Map()
  const statusVersions = []
  try {
    delete require.cache[importer]
    Module._load = function (request, ...args) {
      if (request === 'electron') return { ipcMain: { handle: (name, fn) => handlers.set(name, fn) } }
      if (request === '../db/atlas') return {
        getImportRecordStatus: async row => {
          statusVersions.push(row.version)
          return { status: 'new' }
        },
      }
      return load.call(this, request, ...args)
    }
    const latestVersion = 'Ch.1 v0.331'
    require(importer)({ searchAtlas: async () => [{ atlas_id: 42, title: 'A Debt Paid', latestVersion }] })
    const rows = ['0331', '0330'].map(version => ({
      title: 'adebtpaid', version, filenameVersion: version, isArchive: true,
      sourceFile: `adebtpaid-v${version}-pc.zip`, scanStatus: 'pendingMatch',
    }))
    const matched = await handlers.get('resolve-import-matches')(null, rows)
    expect(matched.map(row => row.version)).toEqual([latestVersion, '0330'])
    expect(statusVersions).toEqual([latestVersion, '0330'])
  } finally {
    Module._load = load
    delete require.cache[importer]
    if (cached) require.cache[importer] = cached
  }
})

test('#488 cancelling a missing 7-Zip prompt leaves the next import usable', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-import-'))
  const handlers = new Map()
  const ctx = { dataDir, mainWindow: { webContents: { send() {} } },
    appConfig: { Library: { gameFolder: dataDir, libraryFolderStructure: 'test' } } }
  const load = Module._load
  // Replace only Electron and local executable detection, leaving the IPC handler intact.
  Module._load = function (request, ...args) {
    if (request === 'electron') return {
      ipcMain: { handle: (key, handler) => handlers.set(key, handler) },
      dialog: { showOpenDialog: async () => ({ canceled: true }) },
      app: { getPath: () => dataDir, getAppPath: () => dataDir },
    }
    if (request.endsWith('/sevenZipDetect')) return { canRunSevenZip: async () => false, buildSevenZipCandidates: () => [] }
    return load.call(this, request, ...args)
  }
  try {
    require('../electron/ipc/importer')(ctx)
    const run = handlers.get('import-games')
    await expect(run(null, { games: [{ isArchive: true }] })).rejects.toThrow(/7-Zip executable not found/)
    expect(ctx.activeImportSession).toBeNull()
    expect(await run(null, { games: [] })).toEqual([])
    expect(ctx.activeImportSession).toBeNull()
  } finally {
    Module._load = load
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

// #230: punctuation in the upload name must not turn a build into a sequel.
test.each([
  ['dream-team-0-6-7-Public-windows.zip', 'dream team', '0.6.7'],
  ['Pandoras_Box_v2-0.43-pc.zip', 'Pandoras Box', '0.43'],
])('scanner and downloader agree on the version in %s (#230)', (name, title, version) => {
  const { parseNameMetadata } = require('../electron/scanners/f95scanner')
  const { versionFromFileName } = require('../electron/downloads/versionFromFile')
  expect(parseNameMetadata(name)).toMatchObject({ title, version })
  expect(versionFromFileName(name).version).toBe(version)
})

test('compact upload digits only agree with a matching catalog release (#230)', () => {
  const { suggestVersion } = require('../electron/downloads/versionFromFile')
  const name = 'adebtpaid-v0331-pc.zip'
  expect(suggestVersion(name, 'Ch.1 v0.331')).toMatchObject({ mismatch: false, version: 'Ch.1 v0.331' })
  expect(suggestVersion(name, 'Ch.1 v0.332')).toMatchObject({ mismatch: true, fileVersion: 'v0331' })
  expect(suggestVersion('Game-2024-02-12.zip').version).toBe('')
})
