import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import * as filters from '../src/hooks/useFilters.js'

// #196: the search text followed you from Browse to the Library but not back.
// Entering Browse resets every filter (so it never opens narrowed to "your
// library"), and that reset threw away the search box too. The search -- the
// text and the fields it searches -- now survives; every other filter still
// resets.

describe('entering Browse keeps the search (#196)', () => {
  it('carries the text and search fields and resets the rest', () => {
    expect(typeof filters.browseEntryFilters).toBe('function')
    const library = filters.normalizeFilterState({
      text: 'summertime',
      searchFields: ['title'],
      installState: 'installed',
      includeUninstalled: false,
      tags: ['ntr'],
      favoritesOnly: true,
    })
    const browse = filters.browseEntryFilters(library)
    expect(browse.text).toBe('summertime')
    expect(browse.searchFields).toEqual(['title'])
    expect(browse.installState).toBe('all')
    expect(browse.includeUninstalled).toBe(true)
    expect(browse.tags).toEqual([])
    expect(browse.favoritesOnly).toBe(filters.defaultFilters.favoritesOnly)
  })

  it('is what App.jsx uses when Browse is entered', () => {
    const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8')
    expect(app).toMatch(/const browseFilters = browseEntryFilters\(catalogQueryFilters, loadViewDefault\('catalog'\)\)/)
  })
})

it('carries the Browse query into the Library defaults on return', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8')
  expect(app).toContain("browseEntryFilters(activeFilters, loadViewDefault('local'))")
})
