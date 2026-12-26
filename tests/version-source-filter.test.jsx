// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'

import { filterGamesWithState, normalizeFilterState } from '../src/hooks/useFilters.js'
import { versionSourceBucket } from '../src/utils/versionSources.js'
import SearchSidebar from '../src/components/search/SearchSidebar.jsx'

// #348: filter titles by where their installed versions came from (a local
// import, Steam, GOG, ...). This is the versions.source column, not the
// Steam store link the existing source filter looks at.

const v = (source) => ({ version: '1', source, isInstalled: true })
const games = [
  { record_id: 1, title: 'Local', versions: [v(null)] },
  { record_id: 2, title: 'Steam', versions: [v('steam')] },
  { record_id: 3, title: 'Both', versions: [v('download'), v('steam')] },
  { record_id: 4, title: 'Gog', versions: [v('gog')] },
  { record_id: 5, title: 'None', versions: [] },
]
const titles = (filters) => filterGamesWithState(games, normalizeFilterState(filters)).map((g) => g.title).sort()

afterEach(() => { cleanup(); delete window.electronAPI })

describe('version source filter (#348)', () => {
  it('groups every non-store source as a local import', () => {
    for (const s of [null, '', 'download', 'manual', 'lewdcorner']) expect(versionSourceBucket(s)).toBe('local')
    expect(versionSourceBucket('steam')).toBe('steam')
    expect(versionSourceBucket('GOG')).toBe('gog')
  })

  it('includes titles with at least one matching version', () => {
    expect(titles({ versionSources: ['steam'] })).toEqual(['Both', 'Steam'])
    expect(titles({ versionSources: ['local', 'gog'] })).toEqual(['Both', 'Gog', 'Local'])
  })

  it('excludes titles with any version from an excluded source', () => {
    expect(titles({ excludedVersionSources: ['steam'] })).toEqual(['Gog', 'Local', 'None'])
  })

  it('finds titles installed from both places (duplicate hunting)', () => {
    const both = filterGamesWithState(
      filterGamesWithState(games, normalizeFilterState({ versionSources: ['steam'] })),
      normalizeFilterState({ versionSources: ['local'] }),
    ).map((g) => g.title)
    expect(both).toEqual(['Both'])
  })

  it('drops unknown values and keeps include and exclude disjoint', () => {
    const state = normalizeFilterState({ versionSources: ['steam', 'bogus'], excludedVersionSources: ['gog', 'bogus'] })
    expect(state.versionSources).toEqual(['steam'])
    expect(state.excludedVersionSources).toEqual(['gog'])
    const both = normalizeFilterState({ versionSources: ['steam'], excludedVersionSources: ['steam'] })
    expect(both.versionSources).toEqual([])
    expect(both.excludedVersionSources).toEqual(['steam'])
  })

  it('offers include and exclude buttons in the Library sidebar', () => {
    window.electronAPI = {
      getKnownTags: async () => [],
      getTagState: async () => ({ tags: [], catalogTags: [], overridden: false }),
      getUniqueFilterOptions: async () => ({ tags: [], categories: [], engines: [], statuses: [], censored: [] }),
      getConfig: async () => ({ Interface: {}, Search: {} }),
    }
    let last = null
    const { container } = render(
      <SearchSidebar isVisible activeFilters={normalizeFilterState({})} onFilterChange={(n) => { last = n }}
        onSearchChange={() => {}} onResetFilters={() => {}} onClose={() => {}} />,
    )
    const header = [...container.querySelectorAll('button')].find((b) => /Version Source/.test(b.textContent))
    expect(header).toBeTruthy()
    fireEvent.click(header)
    fireEvent.click(container.querySelector('button[aria-label="Include steam"]'))
    expect(last?.versionSources).toEqual(['steam'])
  })
})

describe('mixed version playstate filters (#245)', () => {
  const mixed = { title: 'Two seasons', versions: [{ playstate: 'played' }, { playstate: 'planned' }] }
  const matches = (game, filters) => filterGamesWithState([game], normalizeFilterState(filters)).length === 1

  it.each(['played', 'planned'])('matches %s independently for include and exclude', state => {
    expect(matches(mixed, { playstates: [state] })).toBe(true)
    expect(matches(mixed, { excludedPlaystates: [state] })).toBe(false)
  })

  it('keeps explicit title overrides and ignores unrelated states', () => {
    expect(matches({ ...mixed, playstate: 'finished' }, { playstates: ['played'] })).toBe(false)
    expect(matches({ ...mixed, playstate: 'finished' }, { playstates: ['finished'] })).toBe(true)
    expect(matches(mixed, { playstates: ['dropped'] })).toBe(false)
    expect(matches(mixed, { playstates: ['played'], excludedPlaystates: ['planned'] })).toBe(false)
  })
})
