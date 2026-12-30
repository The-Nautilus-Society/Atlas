// @vitest-environment jsdom
import { test, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react'
import GameDetailPage from '../src/components/detail/GameDetailPage.jsx'
import { getRunnableVersions } from '../src/components/detail/page/gameDetailUtils.js'
import { closeOpenPreview } from '../src/lib/keyboardShortcuts.js'

const savedApi = window.electronAPI
afterEach(() => { cleanup(); window.electronAPI = savedApi })
const local = (id, exec) => ({ version_id: id, version: 'Chapter 1', exec_path: `/g/${exec}.exe`, game_path: '/g', isInstalled: true })
const missing = { ...local(4, 'Gone'), isInstalled: false }
const nonRunnable = { version_id: 6, version: 'Notes', game_path: '/g', isInstalled: true }
const steam = { version_id: 3, version: 'Steam', source: 'steam', source_app_id: '900', game_path: '/steam/steamapps/common/G', isInstalled: true }
const gog = { version_id: 5, version: 'GOG', source: 'gog', source_app_id: '91', game_path: '/gog/G', isInstalled: true }

async function setup(versions, extra = {}) {
  const launchGame = vi.fn().mockResolvedValue({ success: true })
  window.electronAPI = { getPreviews: async () => [], onGameUpdated: () => () => {}, getConfig: async () => ({}),
    launchGame, setSelectedGameVersion: vi.fn().mockResolvedValue({ success: true }) }
  const onBack = vi.fn(), onMove = vi.fn()
  const pageGame = { record_id: 7, title: 'Fixture', creator: 'QA', versions, selected_version_id: versions[0]?.version_id, ...extra }
  await act(async () => render(<GameDetailPage game={pageGame} onBack={onBack} navigation={{index:1,total:3,onMove}} />))
  return { launchGame, onBack, onMove }
}

test('one runnable build launches directly, not the selected unavailable build', async () => {
  const { launchGame } = await setup([missing, local(1, 'Game'), nonRunnable])
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'PLAY', exact: true })))
  expect(screen.queryByRole('dialog', {name: 'Choose version to play'})).toBeNull()
  expect(launchGame).toHaveBeenCalledWith({ recordId: 7, versionId: 1, version: 'Chapter 1' })
})

test('multiple runnable builds show exact rows; Escape and arrows stay within chooser', async () => {
  const { launchGame, onBack, onMove } = await setup([local(1, 'A'), local(2, 'B'), missing, nonRunnable, steam, gog])
  fireEvent.click(screen.getByRole('button', {name: 'PLAY', exact: true}))
  let dialog = screen.getByRole('dialog', {name: 'Choose version to play'})
  expect(within(dialog).queryByText(/Gone/)).toBeNull()
  expect(within(dialog).queryByText('Notes')).toBeNull()
  expect(within(dialog).getAllByText('Chapter 1')).toHaveLength(2)
  expect(within(dialog).getByText('Steam')).toBeTruthy()
  expect(within(dialog).getByText('GOG')).toBeTruthy()
  expect(launchGame).not.toHaveBeenCalled()
  expect(document.activeElement.textContent).toContain('A.exe')
  const cancel = within(dialog).getByRole('button', {name: 'Cancel'})
  cancel.focus()
  fireEvent.keyDown(cancel, {key: 'Tab'})
  expect(document.activeElement).toBe(within(dialog).getAllByRole('button')[0])
  fireEvent.keyDown(window, {key: 'ArrowLeft'})
  expect(onMove).not.toHaveBeenCalled()
  fireEvent.keyDown(window, {key: 'Escape'})
  expect(screen.queryByRole('dialog', {name: 'Choose version to play'})).toBeNull()
  expect(onBack).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', {name:'PLAY', exact:true}))
  act(() => { expect(closeOpenPreview()).toBe(true) })
  expect(screen.queryByRole('dialog', {name: 'Choose version to play'})).toBeNull()
  expect(onBack).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', {name:'PLAY', exact:true}))
  dialog = screen.getByRole('dialog', {name:'Choose version to play'})
  await act(async () => fireEvent.click(within(dialog).getByRole('button', {name: /Chapter 1.*B.exe/})))
  expect(launchGame).toHaveBeenCalledTimes(1)
  expect(launchGame).toHaveBeenCalledWith({ recordId: 7, versionId: 2, version: 'Chapter 1' })
})

test('provider rows need a trusted mapping; legacy Steam path still works and missing local builds do not', () => {
  const legacy = {...steam, source: null, source_app_id: null, version_id: 9 }
  const noProvider = {...gog, source_app_id: null, version_id: 10 }
  expect(getRunnableVersions({record_id:7, steam_id: '100', versions:[legacy, noProvider, missing]})).toEqual([legacy])
  expect(getRunnableVersions({record_id:7, versions:[steam, gog]})).toEqual([steam, gog])
})
