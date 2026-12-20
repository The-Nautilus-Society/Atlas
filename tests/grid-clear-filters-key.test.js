import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

// #148: Escape or Backspace on a grid (Library, Browse, Wishlist) with no text
// field focused clears the filters, as a quick way back to the base view. The
// keys keep their existing jobs first: overlays spend Escape in the capture
// phase (useEscapeKey marks it defaultPrevented), Backspace on an open detail
// page goes back to the grid, and text fields keep both keys for editing.

const shortcuts = await import('../src/lib/keyboardShortcuts.js')
const key = (k, extra = {}) => ({ key: k, defaultPrevented: false, repeat: false, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...extra })
const grid = { selectedGame: null, libraryView: 'grid', isTextInput: false }

describe('clearing filters from the keyboard (#148)', () => {
  it('clears on bare Escape or Backspace on a grid', () => {
    expect(typeof shortcuts.shouldClearFiltersOnKey).toBe('function')
    expect(shortcuts.shouldClearFiltersOnKey(key('Escape'), grid)).toBe(true)
    expect(shortcuts.shouldClearFiltersOnKey(key('Backspace'), grid)).toBe(true)
  })

  it('leaves the keys alone everywhere else', () => {
    const f = shortcuts.shouldClearFiltersOnKey
    expect(f(key('Escape', { defaultPrevented: true }), grid)).toBe(false)
    expect(f(key('Backspace'), { ...grid, selectedGame: { record_id: 1 } })).toBe(false)
    expect(f(key('Escape'), { ...grid, isTextInput: true })).toBe(false)
    expect(f(key('Escape'), { ...grid, libraryView: 'downloads' })).toBe(false)
    expect(f(key('Backspace', { ctrlKey: true }), grid)).toBe(false)
    expect(f(key('Escape', { repeat: true }), grid)).toBe(false)
    expect(f(key('a'), grid)).toBe(false)
  })

  it('App.jsx resets the filters with it', () => {
    const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8')
    expect(app).toMatch(/shouldClearFiltersOnKey\(event,/)
  })
})
