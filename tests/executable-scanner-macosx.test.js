import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const { findExecutables } = require('../electron/scanners/executableScanner')

// #254: archives zipped on a Mac carry a __MACOSX folder of AppleDouble
// metadata files that reuse the real names with a `._` prefix, so
// `__MACOSX/._Game.exe` looks like a launcher. The install scans for the exe
// BEFORE it deletes __MACOSX, so the single-game installer mapped one of those
// -- a path that no longer existed a moment later.

let root
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-exec-macosx-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

const write = (relative) => {
  const full = path.join(root, relative)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, 'x')
}

describe('findExecutables skips macOS archive metadata (#254)', () => {
  it('never returns a file under __MACOSX', async () => {
    write('__MACOSX/._KissMyCamera.exe')
    write('Game/KissMyCamera.exe')
    expect(await findExecutables(root, ['exe'])).toEqual([path.join('Game', 'KissMyCamera.exe')])
  })

  it('ignores AppleDouble ._ files next to the real launcher', async () => {
    write('._KissMyCamera.exe')
    write('KissMyCamera.exe')
    expect(await findExecutables(root, ['exe'])).toEqual(['KissMyCamera.exe'])
  })

  it('finds nothing when the only exe is macOS metadata', async () => {
    write('__MACOSX/Game/._Game.exe')
    expect(await findExecutables(root, ['exe'])).toEqual([])
  })
})
