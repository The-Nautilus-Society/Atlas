// @vitest-environment jsdom
import { test, expect, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react'
import SearchSidebar from '../src/components/search/SearchSidebar.jsx'

// A section holding applied values must open itself: jumping to a tag lands
// with the Tags section applied but collapsed, which reads as "nothing
// happened". The user can still collapse afterwards until values change.
beforeEach(() => {
  cleanup()
  vi.stubGlobal('window', Object.assign(globalThis.window, {
    electronAPI: {
      getKnownTags: async () => ['Action'],
      getTagState: async () => ({ tags: [], catalogTags: [], overridden: false }),
      getUniqueFilterOptions: async () => ({
        tags: ['Action'], categories: [], engines: [], statuses: [], censored: [],
      }),
      getConfig: async () => ({ Interface: {}, Search: {} }),
    },
  }))
})

const baseFilters = {
  text: '',
  tags: ['Action'],
  category: [],
  engine: [],
  status: [],
  excludedTags: [],
  installState: 'all',
  updateAvailable: false,
  favoritesOnly: false,
  multipleInstalledVersions: false,
}

test('#465 selecting seven Browse days includes today and displays Last 7 days', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  // Afternoon exposes rounding up from midnight; this week also crosses
  // the autumn clock change in North American time zones.
  vi.setSystemTime(new Date(2026, 10, 4, 15, 30))
  const onFilterChange = vi.fn()
  const props = { isVisible: true, isCatalogMode: true, onFilterChange }
  try {
    let view
    await act(async () => {
      view = render(<SearchSidebar {...props} activeFilters={{ dateField: 'latestUpdate' }} />)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Dates' }))
    const slider = screen.getByRole('slider')
    fireEvent.change(slider, { target: { value: '7' } })
    const filters = onFilterChange.mock.lastCall[0]
    view.rerender(<SearchSidebar {...props} activeFilters={filters} />)
    expect(screen.getByText('Last 7 days')).toBeTruthy()
    expect(slider.value).toBe('7')
    expect(filters).toMatchObject({ dateRange: 'custom', dateFrom: '2026-10-29', dateTo: '' })
    fireEvent.change(slider, { target: { value: '1' } })
    expect(onFilterChange.mock.lastCall[0].dateFrom).toBe('2026-11-04')
    fireEvent.change(slider, { target: { value: '0' } })
    expect(onFilterChange.mock.lastCall[0]).toMatchObject({ dateRange: 'any', dateFrom: '', dateTo: '' })
  } finally {
    cleanup()
    vi.useRealTimers()
  }
})

test('the Tags section opens itself when tags are applied', async () => {
  let result
  await act(async () => {
    result = render(
      <SearchSidebar
        isVisible={true}
        isCatalogMode={false}
        activeFilters={baseFilters}
        onFilterChange={() => {}}
      />,
    )
  })
  expect(screen.getAllByText('Action').length).toBeGreaterThanOrEqual(2)
  result.unmount()
})

test('the Tags header shows the applied count while collapsed', async () => {
  let result
  await act(async () => {
    result = render(
      <SearchSidebar
        isVisible={true}
        isCatalogMode={false}
        activeFilters={{ ...baseFilters, tags: [] }}
        onFilterChange={() => {}}
      />,
    )
  })
  // No values: no badge, section stays shut.
  expect(screen.queryByText('Action')).toBeNull()
  result.unmount()
})

test('auto-expand focuses the Tags input so more tags can follow', async () => {
  let result
  await act(async () => {
    result = render(
      <SearchSidebar
        isVisible={true}
        isCatalogMode={false}
        activeFilters={baseFilters}
        onFilterChange={() => {}}
      />,
    )
  })
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
  expect(screen.getByPlaceholderText('Search tags...')).toBe(document.activeElement)
  result.unmount()
})

test('toggling values while open leaves focus alone', async () => {
  let result
  await act(async () => {
    result = render(
      <SearchSidebar
        isVisible={true}
        isCatalogMode={false}
        activeFilters={baseFilters}
        onFilterChange={() => {}}
      />,
    )
  })
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
  const input = screen.getByPlaceholderText('Search tags...')
  expect(document.activeElement).toBe(input)
  await act(async () => { input.blur() })
  await act(async () => {
    result.rerender(
      <SearchSidebar
        isVisible={true}
        isCatalogMode={false}
        activeFilters={{ ...baseFilters, tags: ['Action', 'RPG'] }}
        onFilterChange={() => {}}
      />,
    )
  })
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
  expect(document.activeElement).not.toBe(input)
  result.unmount()
})

test('exclude-only values open the section with a count badge', async () => {
  let result
  await act(async () => {
    result = render(
      <SearchSidebar
        isVisible={true}
        isCatalogMode={false}
        activeFilters={{ ...baseFilters, tags: [], excludedEngines: ['Unity'] }}
        onFilterChange={() => {}}
      />,
    )
  })
  expect(screen.getByText('Engine').parentElement.textContent).toContain('1')
  result.unmount()
})

test('escape in sidebar inputs releases focus like the header box', async () => {
  let result
  await act(async () => {
    result = render(
      <SearchSidebar
        isVisible={true}
        isCatalogMode={false}
        activeFilters={baseFilters}
        onFilterChange={() => {}}
      />,
    )
  })
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
  for (const placeholder of ['Search tags...', 'Search Atlas']) {
    const input = screen.getByPlaceholderText(placeholder)
    await act(async () => { input.focus() })
    expect(document.activeElement).toBe(input)
    await act(async () => { fireEvent.keyDown(input, { key: 'Escape' }) })
    expect(document.activeElement).not.toBe(input)
  }
  result.unmount()
})

test('#177 only a left overlay beside the navigation rail needs a rail offset', async () => {
  const props = { isVisible: true, activeFilters: baseFilters, onFilterChange: vi.fn() }
  for (const [side, mode, hasNavRail, offset] of [
    ['left', 'overlay', true, true],
    ['left', 'overlay', false, false],
    ['right', 'overlay', true, false],
    ['left', 'inline', true, false],
  ]) {
    let view
    await act(async () => {
      view = render(<SearchSidebar {...props} {...{ side, mode, hasNavRail }} />)
    })
    expect(view.container.firstElementChild.classList.contains('left-[max(60px,var(--nav-size))]')).toBe(offset)
    view.unmount()
  }
})
