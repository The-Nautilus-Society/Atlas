import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest'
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

const electronStub = {
  ipcMain: { handle: () => {} },
  shell: {},
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => dataDir },
  dialog: {},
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

Module._load = originalLoad

const clearDownloads = () => new Promise((resolve, reject) => {
  dbIndex.db.run('DELETE FROM downloads', (err) => (err ? reject(err) : resolve()))
})

describe('watch folder adoption (#497)', () => {
  beforeAll(async () => {
    dbIndex.initializeDatabase(dataDir)
    await downloadsDb.initializeDownloads()
    manager.configure({ resolveDownloadsDir: () => downloadsDir })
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
})
