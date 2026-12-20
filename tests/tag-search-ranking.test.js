import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

// #400: typing "male" in the tag filter listed "female" first, because matches
// kept the alphabetical order of the full list. Tags that start with the query
// now come first, then tags with a word starting with it, then any other
// substring match; alphabetical order is kept inside each group. One linear
// pass over the already-sorted list, so no extra cost on large tag lists.

describe('tag search ranking (#400)', async () => {
  const mod = await import('../src/utils/tagSearch.js').catch(() => ({}))

  it('lists tags that start with the query first', () => {
    expect(typeof mod.rankTagMatches).toBe('function')
    const tags = ['big ass', 'female domination', 'female protagonist', 'male domination', 'male protagonist', 'shemale']
    expect(mod.rankTagMatches(tags, 'male')).toEqual([
      'male domination', 'male protagonist', 'female domination', 'female protagonist', 'shemale',
    ])
  })

  it('ranks a word-start match above a mid-word match', () => {
    expect(mod.rankTagMatches(['animated', 'mobile game', 'game'], 'game')).toEqual(['game', 'mobile game'])
  })

  it('is case-insensitive and returns everything for an empty query', () => {
    expect(mod.rankTagMatches(['B', 'a'], '')).toEqual(['B', 'a'])
    expect(mod.rankTagMatches(['Male Protagonist', 'Female'], 'MALE')).toEqual(['Male Protagonist', 'Female'])
  })

  it('is what the filter sidebar uses', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'search', 'SearchSidebar.jsx'), 'utf8')
    expect(src).toMatch(/rankTagMatches\(sortedTags, tagSearch\)/)
  })
})
