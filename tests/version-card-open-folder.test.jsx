// @vitest-environment jsdom
import { test, expect, afterEach, vi } from 'vitest'
import { render, screen, within, cleanup, fireEvent, act } from '@testing-library/react'
import fs from 'fs'
import path from 'path'

import GameDetailPage from '../src/components/detail/GameDetailPage.jsx'
import ActionBar from '../src/components/detail/page/ActionBar.jsx'
import VersionCard from '../src/components/detail/page/VersionCard.jsx'

// The nav bar's folder button could only ever open ONE version -- actionVersion,
// the selected one -- while sitting in a bar that says nothing about versions.
// To open a different one you had to select it first, which is a different
// action with a persisted side effect (games.selected_version_id).
//
// It moves onto the card, beside that version's playstate control, where the
// version it acts on is the one you are looking at.

afterEach(cleanup)

const GAME = { record_id: 1, title: 'Test Game', isUpdateAvailable: false }

const version = (over = {}) => ({
  version: 'v1.0',
  version_id: 11,
  game_path: '/games/Test/v1.0',
  exec_path: '/games/Test/v1.0/game.exe',
  isInstalled: true,
  playstate: null,
  ...over,
})

const renderCard = (props = {}) =>
  render(
    <VersionCard
      version={version()}
      isSelected={false}
      canManageLocalTitle={true}
      onSelect={() => {}}
      onSetPlaystate={() => {}}
      onOpenFolder={() => {}}
      {...props}
    />,
  )

const folderButton = () => screen.queryByRole('button', { name: /open folder/i })

// ── Gone from the nav bar ───────────────────────────────────────────────────

test('the action bar no longer carries a folder button', () => {
  render(
    <ActionBar
      game={GAME}
      canLaunch={true}
      canManageLocalTitle={true}
      launchState="idle"
      onLaunch={() => {}}
    />,
  )
  expect(folderButton()).toBeNull()
})

// The prop going unused would leave a dead wire between the page and the bar,
// which is the shape of every "adding a handler with no caller" note in
// CLAUDE.md.
test('ActionBar takes no folder props at all', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'components', 'detail', 'page', 'ActionBar.jsx'),
    'utf8',
  )
  expect(source).not.toContain('canOpenFolder')
  expect(source).not.toContain('onOpenFolder')
})

// ── On the card ─────────────────────────────────────────────────────────────

test('each card carries its own folder button', () => {
  renderCard()
  expect(folderButton()).not.toBeNull()
})

test('the button opens THAT card, not the selected one', () => {
  const onOpenFolder = vi.fn()
  const onSelect = vi.fn()
  renderCard({ version: version({ version: 'v0.9', version_id: 9 }), onOpenFolder, onSelect })

  fireEvent.click(folderButton())
  expect(onOpenFolder).toHaveBeenCalledTimes(1)
  // Opening a folder must not change which version is selected -- selection is
  // persisted as games.selected_version_id and is a different decision.
  expect(onSelect).not.toHaveBeenCalled()
})

// The card body is itself a <button> (it selects the version), so the folder
// control has to sit outside it. A nested button is invalid HTML and the inner
// click does not reliably fire.
test('the folder button is not nested inside the select button', () => {
  const { container } = renderCard()
  expect(container.querySelector('button button')).toBeNull()
})

test('a missing version shows the button disabled rather than hiding it', () => {
  const onOpenFolder = vi.fn()
  renderCard({ version: version({ isInstalled: false }), onOpenFolder })

  const button = folderButton()
  expect(button).not.toBeNull()
  expect(button.disabled).toBe(true)
  fireEvent.click(button)
  expect(onOpenFolder).not.toHaveBeenCalled()
})

// Nothing to open, so nothing to offer -- same rule the context menu uses.
test('a version with no path recorded gets no folder button', () => {
  renderCard({ version: version({ game_path: '' }) })
  expect(folderButton()).toBeNull()
})

// ── Playstate control, unchanged ────────────────────────────────────────────

test('the folder button sits beside the playstate control', () => {
  const { container } = renderCard()
  const row = folderButton().parentElement
  expect(row.textContent).toMatch(/set playstate/i)
  expect(container.textContent).toContain('v1.0')
})

// A catalog-ish row has no playstate control, and that must not take the folder
// button with it -- they answer to different conditions.
test('the folder button survives without a playstate control', () => {
  renderCard({ canManageLocalTitle: false })
  expect(folderButton()).not.toBeNull()
  expect(screen.queryByText(/set playstate/i)).toBeNull()
})

test('selecting the card still works', () => {
  const onSelect = vi.fn()
  renderCard({ onSelect })
  fireEvent.click(screen.getByText('v1.0'))
  expect(onSelect).toHaveBeenCalledTimes(1)
})

test('reopened Detail restores the saved version when the fresh game replaces the cached tile (#215)', async () => {
  const previous = window.electronAPI
  window.electronAPI = { getPreviews: async () => [], onGameUpdated: () => () => {} }
  try {
    const versions = [
      version({ version_id: 1, version: 'Season 1' }),
      version({ version_id: 2, version: 'Season 2' }),
    ]
    const game = { ...GAME, versions, selected_version_id: 1 }
    const { rerender } = render(<GameDetailPage game={game} />)
    await act(async () => {})
    const selected = () => screen.getByText('Selected Version').parentElement.textContent
    expect(selected()).toContain('Season 1')
    rerender(<GameDetailPage game={{ ...game, selected_version_id: 2 }} />)
    await act(async () => {})
    expect(selected()).toContain('Season 2')
  } finally {
    window.electronAPI = previous
  }
})

test.each(['999990001', 'https://f95zone.to/threads/999990001/'])('Detail Website opens manual F95 mapping %s without a catalog URL (#235)', async (mapping) => {
  const previous = window.electronAPI
  const openExternalUrl = vi.fn()
  window.electronAPI = { getPreviews: async () => [], onGameUpdated: () => () => {}, openExternalUrl }
  try {
    const game = { ...GAME, siteUrl: null, manual_external_ids: JSON.stringify({ f95_id: mapping }) }
    render(<GameDetailPage game={game} />)
    await act(async () => {})
    fireEvent.click(screen.getByTitle('Website'))
    expect(openExternalUrl).toHaveBeenCalledWith('https://f95zone.to/threads/999990001/')
  } finally {
    window.electronAPI = previous
  }
})

test('#549 Detail polls selected Steam versions and leaves a missing local installation alone', async () => {
  const previous = window.electronAPI
  const steamCheckInstalled = vi.fn()
  window.electronAPI = { getPreviews: async () => [], onGameUpdated: () => () => {}, steamCheckInstalled }
  vi.useFakeTimers()
  try {
    const versions = [
      version({ source: null, source_app_id: null, isInstalled: false }),
      version({ version_id: 12, version: 'Season 2', source: 'steam', source_app_id: '202', game_path: '', exec_path: '', isInstalled: false }),
    ]
    const game = { ...GAME, versions, selected_version_id: 11, steam_id: '101' }
    const { rerender } = render(<GameDetailPage game={game} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(15000) })
    expect(steamCheckInstalled).not.toHaveBeenCalled()
    rerender(<GameDetailPage game={{ ...game, selected_version_id: 12 }} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(15000) })
    expect(steamCheckInstalled).toHaveBeenCalledExactlyOnceWith({ recordId: 1, appid: '202', version: 'Season 2' })
  } finally {
    vi.useRealTimers()
    window.electronAPI = previous
  }
})

test('Detail offers Play for the selected Galaxy-only version of a mixed title', async () => {
  const previous = window.electronAPI
  const launchGame = vi.fn()
  window.electronAPI = { getPreviews: async () => [], onGameUpdated: () => () => {}, launchGame }
  try {
    const versions = [
      version(),
      version({ version_id: 12, version: 'GOG', source: 'gog', source_app_id: '602', exec_path: '' }),
    ]
    render(<GameDetailPage game={{ ...GAME, gog_id: 601, versions, selected_version_id: 12 }} />)
    await act(async () => {})
    await act(async () => { fireEvent.click(screen.getByText('PLAY')) })
    expect(launchGame).not.toHaveBeenCalled()
    const picker = screen.getByRole('dialog', { name: 'Choose version to play' })
    await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: /GOG.*602/ })) })
    expect(launchGame).toHaveBeenCalledExactlyOnceWith({ recordId: 1, versionId: 12, version: 'GOG' })
  } finally {
    window.electronAPI = previous
  }
})
