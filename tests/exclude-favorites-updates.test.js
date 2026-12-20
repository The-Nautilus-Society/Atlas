import { describe, it, expect } from 'vitest'

import { filterGamesWithState, normalizeFilterState } from '../src/hooks/useFilters.js'

// #111: tags, engines, statuses and categories could already be excluded;
// favourite status and update status could only be included. Each now has an
// exclude side, and the two sides of one filter cannot both be on.

const games = [
  { record_id: 1, title: 'Fav+Update', isFavorite: true, isUpdateAvailable: true, isInstalled: true },
  { record_id: 2, title: 'Fav', is_favorite: 1, isUpdateAvailable: false, isInstalled: true },
  { record_id: 3, title: 'Update', isFavorite: false, isUpdateAvailable: true, isInstalled: true },
  { record_id: 4, title: 'Plain', isFavorite: false, isUpdateAvailable: false, isInstalled: true },
]
const titles = (filters) => filterGamesWithState(games, normalizeFilterState(filters)).map((g) => g.title).sort()

describe('favourite and update exclusions (#111)', () => {
  it('hides favourites', () => {
    expect(titles({ excludeFavorites: true })).toEqual(['Plain', 'Update'])
  })

  it('hides games with an update available', () => {
    expect(titles({ excludeUpdateAvailable: true })).toEqual(['Fav', 'Plain'])
  })

  it('combines with the other filter', () => {
    expect(titles({ favoritesOnly: true, excludeUpdateAvailable: true })).toEqual(['Fav'])
  })

  it('lets exclude win when a saved filter has both sides on', () => {
    const state = normalizeFilterState({ favoritesOnly: true, excludeFavorites: true })
    expect(state.favoritesOnly).toBe(false)
    expect(state.excludeFavorites).toBe(true)
    const upd = normalizeFilterState({ updateAvailable: true, excludeUpdateAvailable: true })
    expect(upd.updateAvailable).toBe(false)
  })

  it('defaults off', () => {
    const state = normalizeFilterState({})
    expect(state.excludeFavorites).toBe(false)
    expect(state.excludeUpdateAvailable).toBe(false)
    expect(titles({})).toHaveLength(4)
  })
})
