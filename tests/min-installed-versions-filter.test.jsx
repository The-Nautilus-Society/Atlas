// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'

import { filterGamesWithState, normalizeFilterState } from '../src/hooks/useFilters.js'
import SearchSidebar from '../src/components/search/SearchSidebar.jsx'

// #149: "multiple installed versions" was a fixed "more than one" toggle. The
// count is now a number, so "at least 3 installed versions" can be searched
// for. The toggle and its default of 2 keep old saved filters meaning the same.

const games = [1, 2, 3, 4].map((count) => ({
  record_id: count, title: `Game ${count}`, installedVersionCount: count, isInstalled: true,
}))
const titles = (filters) => filterGamesWithState(games, normalizeFilterState(filters)).map((g) => g.title).sort()

afterEach(cleanup)

describe('Wishlist filters use the matching Library record and retain the saved entry', () => {
  const linked = {
    title: 'Same title', record_id: 'wishlist:1', localRecordId: 7,
    isMetadataOnly: true, hasInstalledVersion: false, installedVersionCount: 0, isUpdateAvailable: false,
  }
  const remote = { ...linked, record_id: 'wishlist:2', localRecordId: null }
  const gamesByRecordId = new Map([[7, {
    record_id: 7, hasInstalledVersion: true, installedVersionCount: 3, isUpdateAvailable: true,
    isFavorite: true, playstate: 'played', versions: [{ source: 'steam' }],
    personalRatingOverall: 8, lastPlayed: Date.UTC(2026, 1, 15), lastInstalled: Date.UTC(2026, 1, 16),
  }]])
  it.each([
    [{ installState: 'installed' }, linked],
    [{ installState: 'uninstalled' }, remote],
    [{ updateAvailable: true }, linked],
    [{ excludeUpdateAvailable: true }, remote],
    [{ multipleInstalledVersions: true, minInstalledVersions: 3 }, linked],
    [{ favoritesOnly: true }, linked],
    [{ excludeFavorites: true }, remote],
    [{ playstates: ['played'] }, linked],
    [{ versionSources: ['steam'] }, linked],
    [{ excludedVersionSources: ['steam'] }, remote],
    [{ personalRatingMin: 7 }, linked],
    [{ dateField: 'lastPlayed', dateRange: 'custom', dateFrom: '2026-02-01' }, linked],
    [{ dateField: 'lastInstalled', dateRange: 'custom', dateFrom: '2026-02-01' }, linked],
  ])('applies %j without replacing the Wishlist identity', (filters, expected) => {
    const result = filterGamesWithState([linked, remote], filters, { gamesByRecordId })
    expect(result).toEqual([expected])
  })
})

describe('installed-version count filter (#149)', () => {
  it('defaults to more than one installed version', () => {
    expect(titles({ multipleInstalledVersions: true })).toEqual(['Game 2', 'Game 3', 'Game 4'])
  })

  it('honours a higher minimum', () => {
    expect(titles({ multipleInstalledVersions: true, minInstalledVersions: 3 })).toEqual(['Game 3', 'Game 4'])
  })

  it('has no effect while the toggle is off', () => {
    expect(titles({ multipleInstalledVersions: false, minInstalledVersions: 4 })).toHaveLength(4)
  })

  it('clamps nonsense to the supported range', () => {
    expect(normalizeFilterState({ minInstalledVersions: 'x' }).minInstalledVersions).toBe(2)
    expect(normalizeFilterState({ minInstalledVersions: 1 }).minInstalledVersions).toBe(2)
    expect(normalizeFilterState({ minInstalledVersions: 3.6 }).minInstalledVersions).toBe(4)
    expect(normalizeFilterState({ minInstalledVersions: 500 }).minInstalledVersions).toBe(99)
  })

  it('exposes the count in the sidebar', () => {
    window.electronAPI = {
      getKnownTags: async () => [],
      getTagState: async () => ({ tags: [], catalogTags: [], overridden: false }),
      getUniqueFilterOptions: async () => ({ tags: [], categories: [], engines: [], statuses: [], censored: [] }),
      getConfig: async () => ({ Interface: {}, Search: {} }),
    }
    let last = null
    const { container } = render(
      <SearchSidebar
        isVisible
        activeFilters={normalizeFilterState({ multipleInstalledVersions: true })}
        onFilterChange={(next) => { last = next }}
        onSearchChange={() => {}}
        onResetFilters={() => {}}
        onClose={() => {}}
      />,
    )
    const header = [...container.querySelectorAll('button')].find((b) => /Quick Filters/.test(b.textContent))
    if (header && !container.querySelector('input[aria-label="Minimum installed versions"]')) fireEvent.click(header)
    const input = container.querySelector('input[aria-label="Minimum installed versions"]')
    expect(input).toBeTruthy()
    fireEvent.change(input, { target: { value: '3' } })
    expect(last?.minInstalledVersions).toBe(3)
    delete window.electronAPI
  })
})
