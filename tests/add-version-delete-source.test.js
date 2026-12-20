import { test, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

import { addVersionImportParams } from '../src/components/detail/GameDetailsWindow.jsx'

// #259: Add Version in the Versions tab had no "delete source" option, unlike
// every other install path. Like those, it only ever deletes an archive: the
// main process ignores the flag for a folder or a bare executable.

test('asks main to delete the archive when ticked', () => {
  expect(addVersionImportParams(7, { sourcePath: 'D:/dl/Game-1.2.zip', version: ' 1.2 ', deleteSource: true }))
    .toEqual({ recordId: 7, sourcePath: 'D:/dl/Game-1.2.zip', version: '1.2', replaceExisting: false, deleteSourceArchiveAfterImport: true })
})

test('never asks for a folder or an unticked box', () => {
  expect(addVersionImportParams(7, { sourcePath: 'D:/dl/Game', version: '1', deleteSource: true }).deleteSourceArchiveAfterImport).toBe(false)
  expect(addVersionImportParams(7, { sourcePath: 'D:/dl/Game.7z', version: '1', deleteSource: false }).deleteSourceArchiveAfterImport).toBe(false)
  expect(addVersionImportParams(7, { sourcePath: 'D:/dl/Game.RAR', version: '1', deleteSource: true }).deleteSourceArchiveAfterImport).toBe(true)
})

test('the dialog offers the checkbox and sends these params', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'detail', 'GameDetailsWindow.jsx'), 'utf8')
  expect(src).toContain('importLocalGameVersion?.(addVersionImportParams(game.record_id, addVersionDraft))')
  expect(src).toContain('Delete source archive after import')
})
