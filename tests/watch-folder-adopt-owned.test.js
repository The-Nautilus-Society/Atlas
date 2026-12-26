import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import Module from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// #497: the watch folder is the folder Atlas downloads into, and Atlas writes
// straight to the final name. adoptFile() never asked whether a file already
// belonged to another queue row, so a direct download of one part could be
// handed to a waiting masked item of the same game -- two rows owning one file,
// finishFile() run on a half-written archive, and removing either row deleting
// the other's data.

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-dl-adopt-'))
const downloadsDir = path.join(dataDir, 'downloads')
fs.mkdirSync(downloadsDir, { recursive: true })

const handlers = new Map()
const electronStub = {
  ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
  shell: {},
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  app: { getPath: () => dataDir },
  dialog: { showOpenDialog: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s) => Buffer.from(String(s)),
    decryptString: (b) => String(b),
  },
}

const originalLoad = Module._load
Module._load = function (request, ...rest) {
  if (request === 'electron') return electronStub
  return originalLoad.call(this, request, ...rest)
}

const dbIndex = require('../electron/db/index.js')
const downloadsDb = require('../electron/db/downloads.js')
const manager = require('../electron/downloads/downloadManager.js')

const registerDownloads = require('../electron/ipc/downloads.js')
Module._load = originalLoad

// Exercise the real picker handler so pre-claiming the path and retrying
// cannot silently delete the selected file again (#548).
const attach = (id, filePath) => {
  electronStub.dialog.showOpenDialog.mockResolvedValueOnce({ filePaths: [filePath] })
  return handlers.get('downloads-attach-file')({}, { id })
}

const clearDownloads = () => new Promise((resolve, reject) => {
  dbIndex.db.run('DELETE FROM downloads', (err) => (err ? reject(err) : resolve()))
})

describe('watch folder adoption (#497)', () => {
  beforeAll(async () => {
    dbIndex.initializeDatabase(dataDir)
    await downloadsDb.initializeDownloads()
    // A background watcher would race the explicit adoption calls below.
    const start = vi.spyOn(manager, 'start').mockResolvedValue()
    registerDownloads({ appConfig: { Library: { downloadsFolder: downloadsDir } } })
    start.mockRestore()
  })

  beforeEach(async () => {
    await clearDownloads()
  })

  afterAll(() => {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true })
    } catch {
      // Best-effort temp cleanup only.
    }
  })

  it('leaves a file that another queue row is already writing to its owner', async () => {
    const filePath = path.join(downloadsDir, 'Summertime_Saga-part2.zip')
    fs.writeFileSync(filePath, 'half an archive')
    const direct = await downloadsDb.enqueueDownload({ title: 'Summertime Saga', url: 'https://example.com/p2', state: 'paused' })
    await downloadsDb.updateDownload(direct.id, { filePath, fileName: path.basename(filePath) })
    const waiting = await downloadsDb.enqueueDownload({ title: 'Summertime Saga' })
    expect(waiting.item.state).toBe('awaiting_file')

    expect(await manager.adoptFile(filePath)).toBeNull()
    const after = await downloadsDb.getDownload(waiting.id)
    expect(after.state).toBe('awaiting_file')
    expect(after.filePath || '').toBe('')
  })

  it('still adopts a browser-saved file nobody owns', async () => {
    const filePath = path.join(downloadsDir, 'Summertime_Saga-pc.zip')
    fs.writeFileSync(filePath, 'a whole archive')
    const waiting = await downloadsDb.enqueueDownload({ title: 'Summertime Saga' })

    expect(await manager.adoptFile(filePath)).toBe(waiting.id)
    expect((await downloadsDb.getDownload(waiting.id)).filePath).toBe(filePath)
  })

  it.each([downloadsDir, dataDir])('#548 attaches a picked file in %s to the requested row even when another title matches', async (dir) => {
    const filePath = path.join(dir, 'OtherGame.zip')
    fs.writeFileSync(filePath, 'archive')
    const selected = await downloadsDb.enqueueDownload({ title: 'Chosen game' })
    const other = await downloadsDb.enqueueDownload({ title: 'OtherGame' })

    expect(await attach(selected.id, filePath)).toEqual({ success: true })
    expect(fs.readFileSync(filePath, 'utf8')).toBe('archive')
    expect(await downloadsDb.getDownload(selected.id)).toMatchObject({
      state: 'ready', source: 'manual', filePath, fileName: 'OtherGame.zip',
      receivedBytes: 7, totalBytes: 7, installable: true,
    })
    expect(await downloadsDb.getDownload(other.id)).toMatchObject({ state: 'awaiting_file', filePath: '' })
  })

  it('#548 refuses another row’s file without destroying it and accepts the same row’s path', async () => {
    const filePath = path.join(downloadsDir, 'owned.zip')
    fs.writeFileSync(filePath, 'archive')
    const owner = await downloadsDb.enqueueDownload({ title: 'Owner' })
    const other = await downloadsDb.enqueueDownload({ title: 'Other' })
    await downloadsDb.updateDownload(owner.id, { filePath })

    expect(await attach(other.id, filePath)).toMatchObject({ success: false, error: expect.any(String) })
    expect(await downloadsDb.getDownload(other.id)).toMatchObject({ state: 'awaiting_file', filePath: '' })
    expect(await attach(owner.id, filePath)).toEqual({ success: true })
    expect(await downloadsDb.getDownload(owner.id)).toMatchObject({ state: 'ready', filePath })
    expect(fs.readFileSync(filePath, 'utf8')).toBe('archive')
  })

  it('#548 rejects a share page, reports the reason and lets the user choose again', async () => {
    const filePath = path.join(downloadsDir, 'Share.zip')
    fs.writeFileSync(filePath, '<html>not an archive</html>')
    const waiting = await downloadsDb.enqueueDownload({ title: 'Share' })
    expect(await attach(waiting.id, filePath)).toMatchObject({ success: false, error: expect.stringMatching(/HTML/) })
    expect(await downloadsDb.getDownload(waiting.id)).toMatchObject({
      state: 'awaiting_file', error: expect.stringMatching(/HTML/), filePath: '',
    })
    expect(fs.existsSync(filePath)).toBe(true)
  })

  it('#548 ignores a stale picker when the waiting download was canceled', async () => {
    const waiting = await downloadsDb.enqueueDownload({ title: 'Canceled' })
    const filePath = path.join(downloadsDir, 'Canceled.zip')
    fs.writeFileSync(filePath, 'archive')
    electronStub.dialog.showOpenDialog.mockImplementationOnce(async () => {
      await manager.cancel(waiting.id)
      return { filePaths: [filePath] }
    })
    expect(await handlers.get('downloads-attach-file')({}, { id: waiting.id })).toMatchObject({ success: false })
    expect(await downloadsDb.getDownload(waiting.id)).toMatchObject({ state: 'canceled', filePath: '' })
    expect(fs.existsSync(filePath)).toBe(true)
  })

  it('#548 only one waiting item can claim the same file when pickers complete together', async () => {
    const filePath = path.join(downloadsDir, 'Race.zip')
    fs.writeFileSync(filePath, 'archive')
    const first = await downloadsDb.enqueueDownload({ title: 'First' })
    const second = await downloadsDb.enqueueDownload({ title: 'Second' })

    const results = await Promise.all([attach(first.id, filePath), attach(second.id, filePath)])
    expect(results.filter(result => result.success)).toHaveLength(1)
    const rows = await downloadsDb.listDownloads()
    expect(rows.filter(r => r.filePath === filePath && r.state === 'ready')).toHaveLength(1)
    expect(fs.existsSync(filePath)).toBe(true)
  })
})
