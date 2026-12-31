// @vitest-environment jsdom
import { test, expect, vi } from 'vitest'
import { render, screen, act, fireEvent } from '@testing-library/react'
import { ThemeProvider } from '../src/theme/ThemeProvider.jsx'
import Sidebar from '../src/components/ui/Sidebar.jsx'
import TopNav from '../src/components/ui/TopNav.jsx'

// Programmatic mode jumps (detail metadata clicks) change libraryMode without
// touching the rail's click flag. The rail must follow the mode, or the jump
// leaves both Library and Browse highlighted.
const railProps = {
  onToggleGameList: () => {},
  onCheckDbUpdates: () => {},
  onGoHome: () => {},
  onBrowseCatalog: () => {},
  onOpenWishlist: () => {},
  onToggleSearchSidebar: () => {},
  onOpenCollections: () => {},
  showGameList: false,
  browseAvailable: true,
}

const navNodeFor = (name) => screen.getByTitle(name)

const clickNav = (name) => { fireEvent.click(navNodeFor(name)) }

vi.stubGlobal('window', Object.assign(globalThis.window, {
  electronAPI: { getConfig: async () => ({ Interface: {} }) },
}))

const withTheme = (ui) => <ThemeProvider>{ui}</ThemeProvider>

test('Sidebar follows a programmatic jump back to Library', async () => {
  let result
  await act(async () => {
    result = render(withTheme(<Sidebar {...railProps} libraryMode="catalog" />))
  })
  await act(async () => { clickNav('Browse') })
  expect(navNodeFor('Browse').className).toMatch(/active/)
  await act(async () => {
    result.rerender(withTheme(<Sidebar {...railProps} libraryMode="local" />))
  })
  expect(navNodeFor('Library').className).toMatch(/active/)
  expect(navNodeFor('Browse').className).not.toMatch(/active/)
  result.unmount()
})

test('the top navigation Filters button toggles the search panel once', async () => {
  const onToggleSearchSidebar = vi.fn()
  let view
  await act(async () => {
    view = render(withTheme(<TopNav {...railProps} onToggleSearchSidebar={onToggleSearchSidebar} />))
  })
  clickNav('Filters')
  expect(onToggleSearchSidebar).toHaveBeenCalledTimes(1)
  view.unmount()
})

test('TopNav follows a programmatic jump back to Library', async () => {
  let result
  await act(async () => {
    result = render(withTheme(<TopNav {...railProps} libraryMode="catalog" group="left" />))
  })
  await act(async () => { clickNav('Browse') })
  await act(async () => {
    result.rerender(withTheme(<TopNav {...railProps} libraryMode="local" group="left" />))
  })
  expect(navNodeFor('Library').className).toMatch(/active/)
  expect(navNodeFor('Browse').className).not.toMatch(/active/)
  result.unmount()
})

test('#177 selected top navigation uses the theme accent for its foreground', async () => {
  let view
  await act(async () => {
    view = render(withTheme(<TopNav {...railProps} libraryMode="local" group="left" />))
  })
  expect(navNodeFor('Library').classList.contains('text-accent')).toBe(true)
  expect(navNodeFor('Library').classList.contains('bg-accent')).toBe(false)
  view.unmount()
})

test('top navigation no longer duplicates About beside the notification/version controls',async()=>{
  const view=render(withTheme(<TopNav {...railProps} group="right"/>))
  expect(screen.queryByTitle('About')).toBeNull()
  view.unmount()
})
