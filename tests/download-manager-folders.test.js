import { describe, it, expect, beforeAll, afterEach, afterAll, vi } from 'vitest'
import Module from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The queue's safety net for a folder URL that reaches it unpicked: fail
// fatal with "pick one", never silently first-file. Runs the real manager
// against a temp database with fetch stubbed (electron stubbed too).

process.env.ATLAS_GOFILE_PAUSE_MS = '0'

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-dm-folders-'))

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
const gofile = require('../electron/downloads/hosts/gofile.js')

Module._load = originalLoad

const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
})

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
  delete process.env.ATLAS_USER_DATA
  gofile.saltStore.resetGuest()
})
afterAll(() => {
  try {
    fs.rmSync(dataDir, { recursive: true, force: true })
  } catch {
    // Best-effort temp cleanup only.
  }
})

const waitForState = async (id, want, tries = 100) => {
  for (let i = 0; i < tries; i += 1) {
    const item = await downloadsDb.getDownload(id)
    if (item?.state === want) return item
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`download ${id} never reached ${want}`)
}

describe('download manager folder guard', () => {
  beforeAll(async () => {
    dbIndex.initializeDatabase(dataDir)
    await downloadsDb.initializeDownloads()
    manager.configure({
      onEvent: () => {},
      resolveDownloadsDir: () => dataDir,
      resolveHostCredentials: () => ({}),
    })
  })

  it('fails a multi-file folder with a pick-one message, never first-files it', async () => {
    globalThis.fetch = async (url) => {
      const text = String(url)
      if (text.includes('wt.obf.js')) {
        return { ok: true, status: 200, text: async () => 'salt="bb22cc33dd44ee"' }
      }
      if (text.includes('/accounts')) {
        return json({ status: 'ok', data: { token: 'guest-token', id: 'account-1' } })
      }
      if (text.includes('/contents/')) {
        return json({
          status: 'ok',
          data: {
            children: {
              a: { id: 'u1', type: 'file', name: 'part1.zip', size: 10, link: 'https://store1.gofile.io/1' },
              b: { id: 'u2', type: 'file', name: 'part2.zip', size: 20, link: 'https://store1.gofile.io/2' },
            },
          },
        })
      }
      throw new Error(`unstubbed fetch: ${text}`)
    }
    const queued = await manager.enqueue({
      title: 'Season 2',
      url: 'https://gofile.io/d/AbCdEfGh',
      host: 'gofile',
    })
    expect(queued.success).toBe(true)
    const item = await waitForState(queued.id, 'failed')
    expect(item.error).toMatch(/2 files\. Pick one/i)
  })
  it('routes a .net share page to the Pixeldrain archive API', async () => {
    const hosts = require('../electron/downloads/hosts')
    const url = 'https://pixeldrain.net/u/QA123456'
    expect(hosts.pluginFor(url)?.id).toBe('pixeldrain')
    globalThis.fetch = async () => json({ name: 'Game.rar', size: 12345 })
    expect(await hosts.resolveDirectUrl(url)).toMatchObject({
      ok: true, plugin: 'pixeldrain', directUrl: 'https://pixeldrain.com/api/file/QA123456?download',
      fileName: 'Game.rar',
    })
  })

  it.each(['application/octet-stream', 'text/html'])('rejects an HTML share page served as %s', async (contentType) => {
    const server = require('node:http').createServer((_req, res) => {
      res.setHeader('Content-Type', contentType)
      res.end('  <!DOCTYPE html><title>Game.rar ~ pixeldrain</title>')
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const { id } = await manager.enqueue({ title: 'Game', url: 'http://127.0.0.1:' + server.address().port + '/Game.rar' })
      const item = await waitForState(id, 'failed', 70)
      expect(item.error).toMatch(/HTML/i)
    } finally {
      server.close()
    }
  })

  it('defers a second scheduling pass until the pending queue lookup finishes', async () => {
    // Reordering while the old SELECT is pending must trigger a fresh
    // lookup without letting two runners take the same entry.
    const lookup = Promise.withResolvers()
    const claim = vi.spyOn(downloadsDb, 'claimNextQueued').mockImplementationOnce(async () => {
      await manager.reorder([])
      await new Promise(resolve => setImmediate(resolve))
      lookup.resolve(claim.mock.calls.length)
      return null
    })
    try {
      await manager.reorder([])
      expect(await lookup.promise).toBe(1)
      await vi.waitFor(() => expect(claim).toHaveBeenCalledTimes(2))
    } finally {
      claim.mockRestore()
    }
  })

  it('reserves both transfer slots while downloads folder creation is pending', async () => {
    // Seed several runnable rows as after a batch enqueue. Stop at the end of
    // the first scheduling pass rather than guessing how long SQLite takes.
    const ids = []
    for (let i = 0; i < 4; i++) {
      const row = await downloadsDb.enqueueDownload({ title: 'Queued ' + i, url: 'https://pixeldrain.com/u/slow000' + i })
      ids.push(row.id)
    }
    const folder = Promise.withResolvers()
    const mkdir = vi.spyOn(fs.promises, 'mkdir').mockImplementation(() => folder.promise)
    const schedule = vi.spyOn(globalThis, 'setImmediate')
    globalThis.fetch = async () => json({ success: false }, 404)
    try {
      let run
      schedule.mockImplementationOnce(callback => { run = callback })
      await manager.reorder(ids)
      await run()
      const rows = await Promise.all(ids.map(id => downloadsDb.getDownload(id)))
      expect(rows.map(row => row.state)).toEqual(['downloading', 'downloading', 'queued', 'queued'])
    } finally {
      schedule.mockRestore()
      mkdir.mockRestore()
      folder.resolve()
      await Promise.all(ids.map(id => waitForState(id, 'failed')))
    }
  })

  it('reports a blocked downloads directory and releases its slot for the next item', async () => {
    const blocked = path.join(dataDir, 'not-a-folder')
    fs.writeFileSync(blocked, 'existing file')
    manager.configure({ resolveDownloadsDir: () => blocked })
    try {
      const ids = []
      for (let i = 0; i < 3; i++) {
        const row = await downloadsDb.enqueueDownload({ title: 'Blocked', url: 'https://pixeldrain.com/u/blocked' + i })
        ids.push(row.id)
      }
      await manager.reorder(ids)
      const items = await Promise.all(ids.map(id => waitForState(id, 'failed', 40)))
      for (const item of items) expect(item.error).toMatch(/directory|folder/i)
      expect(fs.readFileSync(blocked, 'utf8')).toBe('existing file')
    } finally {
      manager.configure({ resolveDownloadsDir: () => dataDir })
    }
  })
})
