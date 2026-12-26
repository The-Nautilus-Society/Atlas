// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useRef } from 'react'
import SearchSidebar from '../src/components/search/SearchSidebar.jsx'
import { browseEntryFilters, normalizeFilterState, loadViewDefault, rememberDefaultSort, saveViewDefault, useFilters, useViewFilterMemory } from '../src/hooks/useFilters.js'

const named = { id: 'my-preset', filters: { sort: 'name', sortDirection: 'asc', tags: ['other'] } }
const noGames = async () => []

const Library = ({ savedFilterId = '' }) => {
  const { activeFilters, handleFilterChange } = useFilters([], useRef(true), noGames, () => {})
  const current = savedFilterId ? named.filters : activeFilters
  return <SearchSidebar
    isVisible
    activeFilters={current}
    activeSavedFilterId={savedFilterId}
    onSaveViewDefault={(filters) => saveViewDefault('local', filters)}
    onSortChange={(change) => {
      rememberDefaultSort('local', savedFilterId, { ...current, ...change })
      handleFilterChange(change)
    }}
  />
}

beforeEach(() => {
  localStorage.clear()
  window.electronAPI = { getUniqueFilterOptions: async () => ({ tags: [], categories: [], engines: [], statuses: [], censored: [], languages: [] }) }
})
afterEach(cleanup)

it('remembers both Last Played directions between Library mounts without editing a named filter (#92)', async () => {
  await act(async () => { render(<Library />) })
  const lastPlayed = () => screen.getByRole('button', { name: 'Last Played' })
  fireEvent.click(lastPlayed())
  expect(lastPlayed().querySelector('.fa-caret-down')).not.toBeNull()
  fireEvent.click(lastPlayed())
  cleanup()
  await act(async () => { render(<Library />) })
  expect(lastPlayed().querySelector('.fa-caret-up')).not.toBeNull()
  cleanup()

  await act(async () => { render(<Library savedFilterId={named.id} />) })
  fireEvent.click(lastPlayed())
  expect(loadViewDefault('local')).toMatchObject({ sort: 'newlyPlayed', sortDirection: 'asc', tags: [] })
  expect(named.filters).toEqual({ sort: 'name', sortDirection: 'asc', tags: ['other'] })
})

it('snapshots criteria only on explicit save and keeps separate defaults for each view (#92)', async () => {
  await act(async () => { render(<Library savedFilterId={named.id} />) })
  fireEvent.click(screen.getByRole('button', { name: 'Save current filters' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save as default' }))
  expect(loadViewDefault('local').tags).toEqual(['other'])
  rememberDefaultSort('local', '', { sort: 'newlyPlayed', sortDirection: 'desc', tags: ['temporary'] })
  expect(loadViewDefault('local')).toMatchObject({ sort: 'newlyPlayed', sortDirection: 'desc', tags: ['other'] })

  saveViewDefault('catalog', { excludedTags: ['hidden'], text: 'catalog default' })
  rememberDefaultSort('catalog', '', { browseSort: 'titleDesc' })
  rememberDefaultSort('wishlist', '', { sort: 'creator', sortDirection: 'desc' })
  expect(browseEntryFilters({ text: 'live search', searchFields: ['title'] }, loadViewDefault('catalog')))
    .toMatchObject({ text: 'live search', browseSort: 'titleDesc', excludedTags: ['hidden'] })
  expect(loadViewDefault('catalog').text).toBe('catalog default')
  expect(loadViewDefault('wishlist')).toMatchObject({ sort: 'creator', sortDirection: 'desc', tags: [] })

  saveViewDefault('local', null)
  expect(loadViewDefault('local')).toMatchObject({ sort: 'newlyPlayed', sortDirection: 'desc', tags: [] })
})

it('keeps Favorites sorting and exclusions separate from Library while preserving favorites-only (#92)', () => {
  saveViewDefault('local', { sort: 'name', sortDirection: 'asc', tags: ['library'] })
  saveViewDefault('favorites', { excludedTags: ['hidden'], favoritesOnly: false, excludeFavorites: true })
  rememberDefaultSort('favorites', '', { sort: 'newlyPlayed', sortDirection: 'desc' })
  expect(loadViewDefault('favorites')).toMatchObject({
    sort: 'newlyPlayed', sortDirection: 'desc', excludedTags: ['hidden'],
    favoritesOnly: true, excludeFavorites: false,
  })
  expect(loadViewDefault('local')).toMatchObject({ sort: 'name', sortDirection: 'asc', tags: ['library'] })
  saveViewDefault('favorites', null)
  expect(loadViewDefault('favorites')).toMatchObject({
    sort: 'newlyPlayed', sortDirection: 'desc', excludedTags: [], favoritesOnly: true,
  })
})

it('offers Wishlist sorts with available values and recovers a saved Library-only sort (#336)', async () => {
  rememberDefaultSort('wishlist', '', { sort: 'playtime', sortDirection: 'desc' })
  const filters = loadViewDefault('wishlist')
  await act(async () => { render(<SearchSidebar isVisible isWishlistMode activeFilters={filters} />) })
  expect(screen.queryByRole('button', { name: 'Playtime' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Date Added' })).toBeTruthy()
  expect(filters).toMatchObject({ sort: 'name', sortDirection: 'asc' })
})

it('restores separate live criteria on returning to Library, Browse and Wishlist (#151)', () => {
  const library = { playstates: ['played'] }
  const browse = { excludedTags: ['demo'] }
  const wishlist = { status: ['Completed'] }
  const { result, rerender } = renderHook(({ mode, criteria }) =>
    useViewFilterMemory(mode, normalizeFilterState(criteria)), {
    initialProps: { mode: 'local', criteria: library },
  })
  const visit = (mode, criteria) => rerender({ mode, criteria })
  expect(result.current('catalog').playstates).toEqual([])
  visit('catalog', browse)
  visit('wishlist', wishlist)
  // A named preset or collection has its own navigation identity.
  visit(null, { tags: ['preset'] })
  for (const [mode, criteria] of [['local', library], ['catalog', browse], ['wishlist', wishlist]]) {
    const restored = result.current(mode)
    expect(restored).toMatchObject(criteria)
    expect(restored.tags).toEqual([])
    visit(mode, restored)
  }
  expect(loadViewDefault('local').playstates).toEqual([])
})
