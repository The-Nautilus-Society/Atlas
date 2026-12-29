// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import SearchSidebar from '../src/components/search/SearchSidebar.jsx'
import { normalizeFilterState, saveViewDefault, loadViewDefault } from '../src/hooks/useFilters.js'

beforeEach(() => {
  localStorage.clear()
  window.electronAPI = {
    getUniqueFilterOptions: async () => ({ tags: [], categories: [], engines: [], statuses: [] }),
  }
})
afterEach(cleanup)

test('Browse scope selector, update filter, and saved discovery default use real Sidebar controls', async () => {
  const onFilterChange = vi.fn()
  const props = { isVisible: true, isCatalogMode: true, onFilterChange }
  let view
  await act(async () => {
    view = render(<SearchSidebar {...props} activeFilters={normalizeFilterState({})} />)
  })
  fireEvent.click(screen.getByRole('button', { name: 'Quick Filters' }))
  const select = screen.getByRole('option', { name: 'Discovery (not in library or wishlist)' }).parentElement
  fireEvent.change(select, { target: { value: 'discovery' } })
  const discovery = onFilterChange.mock.lastCall[0]
  expect(discovery).toMatchObject({ installState: 'discovery', includeUninstalled: true, updateAvailable: false })
  saveViewDefault('catalog', { ...discovery, excludedTags: ['Hidden'] })
  expect(loadViewDefault('catalog')).toMatchObject({ installState: 'discovery', excludedTags: ['Hidden'] })
  expect(loadViewDefault('local').installState).not.toBe('discovery')
  view.rerender(<SearchSidebar {...props} activeFilters={discovery} />)
  fireEvent.click(screen.getByText('Installed titles with updates available'))
  const update = onFilterChange.mock.lastCall[0]
  expect(update).toMatchObject({ installState: 'installed', includeUninstalled: false, updateAvailable: true })
  view.rerender(<SearchSidebar {...props} activeFilters={update} />)
  fireEvent.change(select, { target: { value: 'uninstalled' } })
  expect(onFilterChange.mock.lastCall[0]).toMatchObject({ installState: 'uninstalled', updateAvailable: false })
})
