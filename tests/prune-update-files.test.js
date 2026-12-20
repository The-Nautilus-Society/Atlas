import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import Module from 'module'

// #232: every .update package stayed on disk forever. Which packages have
// been applied is recorded in the `updates` table, not by the files, so once
// an explicitly flagged full snapshot has been applied the older packages are
// dead weight. The snapshot itself and anything newer are kept.

const originalLoad = Module._load
Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') return { app: {}, BrowserWindow: { getAllWindows: () => [] } }
  return originalLoad.call(this, request, parent, isMain)
}
const { __testables } = require('../electron/db/updates.js')
Module._load = originalLoad
const { pruneUpdateFilesBefore } = __testables

let dir
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-updates-'))
  for (const name of ['100.update', '200.update', '300.update', 'notes.txt', '150.update.part']) {
    fs.writeFileSync(path.join(dir, name), 'x')
  }
})
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

describe('pruneUpdateFilesBefore (#232)', () => {
  it('removes only packages older than the snapshot', async () => {
    const removed = await pruneUpdateFilesBefore(dir, 200)
    expect(removed).toBe(1)
    expect(fs.readdirSync(dir).sort()).toEqual(['150.update.part', '200.update', '300.update', 'notes.txt'])
  })

  it('does nothing without a usable snapshot date or folder', async () => {
    expect(await pruneUpdateFilesBefore(dir, 0)).toBe(0)
    expect(await pruneUpdateFilesBefore(path.join(dir, 'missing'), 500)).toBe(0)
    expect(fs.readdirSync(dir)).toHaveLength(5)
  })
})
