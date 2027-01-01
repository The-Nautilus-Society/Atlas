import { describe, expect, test } from 'vitest'
import { adaptivePreviewColumns, thumbnailGridColumns } from '../src/components/detail/page/thumbnailSizing.js'

const choose = (height, cap = 0, width = 1200, count = 8) => adaptivePreviewColumns({ width, height, count, cap })

describe('adaptive detail preview geometry', () => {
  test('may enlarge eight thumbnails from four to three or two when height permits', () => {
    expect(choose(730)).toBe(3)
    expect(choose(1400)).toBe(2)
    expect(choose(560)).toBeNull()
  })
  test('480px maximum allows fewer columns but never larger-than-cap tiles', () => {
    expect(choose(730, 480)).toBeNull() // natural three-column grid fits
    expect(choose(1140, 480)).toBe(2)  // four rows of capped 480px tiles
    expect(choose(1800, 480)).toBe(2)  // no enlargement from two capped tracks to one
    expect(choose(1800, 208)).toBe(5) // never trade columns for extra empty space at cap
  })
  test('keeps the normal flow without useful neighboring space', () => {
    expect(choose(0)).toBeNull()
    expect(choose(60)).toBeNull()
    expect(choose(360, 0, 1200, 1)).toBeNull()
    expect(choose(500, 480, 260)).toBeNull()
    expect(thumbnailGridColumns(0, 8)).toContain('repeat(4,')
  })
  test('stable for identical measurements and responsive width changes', () => {
    const results = [1200, 960, 600, 260].map(width => choose(730, 0, width))
    expect(results).toEqual([3, 3, 2, 2])
    expect([1200, 960, 600, 260].map(width => choose(730, 0, width))).toEqual(results)
  })
  test('does not force incomplete rows when a nearly equal complete fit exists', () => {
    // Four cards, width 640, two complete rows fit the available height.
    expect(choose(400, 0, 640, 4)).toBe(2)
  })
})
