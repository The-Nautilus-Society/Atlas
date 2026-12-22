import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backToView, uncoversViewUnderDetail } from '../src/lib/navigationHistory.js'

const page = (view, savedFilterId = '') => ({ view, game: null, savedFilterId, collectionId: null })
const detail = { view: 'detail', game: { record_id: 7 }, savedFilterId: null, collectionId: null }

// Reported on Windows nightly: apply a saved filter, open a game, press Back or
// Esc, and the grid came back sorted A-Z and scrolled to the top. Back rebuilt
// the Library from its history entry, which reloads the view default (#92).
describe('leaving a detail page', () => {
  it('uncovers the live view under the page instead of rebuilding it', () => {
    expect(uncoversViewUnderDetail(page('library'), { detailOpen: true, viewIsLive: true })).toBe(true)
    expect(uncoversViewUnderDetail(page('browse'), { detailOpen: true, viewIsLive: true })).toBe(true)
    expect(uncoversViewUnderDetail(page('favorites', 'builtin-favorites'), { detailOpen: true, viewIsLive: true })).toBe(true)
  })

  it('still applies the snapshot when there is nothing live to uncover', () => {
    // Detail to detail keeps its own restore path.
    expect(uncoversViewUnderDetail(detail, { detailOpen: true, viewIsLive: true })).toBe(false)
    // Back between ordinary views must still restore their filter identity.
    expect(uncoversViewUnderDetail(page('library'), { detailOpen: false, viewIsLive: true })).toBe(false)
    // A detail page restored on reload has no real view under it yet.
    expect(uncoversViewUnderDetail(page('browse'), { detailOpen: true, viewIsLive: false })).toBe(false)
    expect(uncoversViewUnderDetail(null, { detailOpen: true, viewIsLive: true })).toBe(false)
  })

  it('is what App consults on every Back before applying a snapshot', () => {
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../src/App.jsx'), 'utf8')
    const start = src.indexOf('const stepBackTo = useCallback(')
    const body = src.slice(start, src.indexOf('const handleGoBack = useCallback(', start))
    expect(start > 0 && body.includes('uncoversViewUnderDetail(result.snapshot'), 'Back checks the view under the page').toBe(true)
    expect(body.indexOf('uncoversViewUnderDetail') < body.indexOf('applySnapshot(result.snapshot)'), 'check comes first').toBe(true)
    expect(body.includes('pendingLibraryScrollTopRestoreRef.current = libraryScrollTopRef.current'), 'scroll is restored').toBe(true)
  })

  it('runs a queued scroll reset on any filter change, not only a new result count', () => {
    // applySavedFilter and resetFilters queue scrollTop 0. The grid's onScroll
    // ignores scrolling while one is queued, so a preset that kept the same
    // number of games left scroll unrecorded and Back landed at the top.
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../src/App.jsx'), 'utf8')
    const match = /restoreLibraryScrollIfNeeded\(\)\r?\n\s*\}, \[([^\]]*)\]/.exec(src)
    expect(Boolean(match), 'restore effect found').toBe(true)
    expect(/^\s*activeFilters,\s*$/m.test(match[1]), 'activeFilters is a dependency').toBe(true)
  })

  it('seeds a fresh session with the startup Library so a second game goes Back to the grid', () => {
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../src/App.jsx'), 'utf8')
    expect(/if \(!hadSavedHistoryRef\.current\) \{\s*setViewHistory\(\(previous\) => previous\.entries\.length > 0 \? previous : pushSnapshot\(previous, \{\s*view: 'library'/.test(src),
      'empty boot history gets a library entry').toBe(true)
  })

  it('detail Back skips every title opened in a row and lands on the view', () => {
    const lib = page('library')
    const a = { ...detail, game: { record_id: 1 } }
    const b = { ...detail, game: { record_id: 2 } }
    const c = { ...detail, game: { record_id: 3 } }
    // Library > A > B > C (titles picked from the game list or page links).
    expect(backToView({ entries: [lib, a, b, c], index: 3 })).toEqual({ history: { entries: [lib, a, b, c], index: 0 }, snapshot: lib })
    // Only titles behind it: nothing to land on, App falls back to the grid.
    expect(backToView({ entries: [a, b], index: 1 })).toBe(null)
    expect(backToView({ entries: [lib], index: 0 })).toBe(null)
    // The nearest view wins, not the oldest.
    const fav = page('favorites', 'builtin-favorites')
    expect(backToView({ entries: [lib, a, fav, b, c], index: 4 }).snapshot).toBe(fav)
  })
})
