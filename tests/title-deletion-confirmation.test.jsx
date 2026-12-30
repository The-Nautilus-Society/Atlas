// @vitest-environment jsdom
import { test, expect, vi, afterEach } from 'vitest'
import { render, fireEvent, screen, cleanup, act } from '@testing-library/react'
import GameDetailPage from '../src/components/detail/GameDetailPage.jsx'
import GameDetailsWindow from '../src/components/detail/GameDetailsWindow.jsx'

const game = {
  record_id: 7, title: 'Disposable game', selected_version_id: 11,
  versions: [{ version: 'v1', version_id: 11, game_path: '/disposable/v1', exec_path: '/disposable/v1/game.exe', folder_size: 1, isInstalled: true }],
}

const previous = window.electronAPI
afterEach(() => {
  cleanup()
  window.electronAPI = previous
})

test.each([
  ['page', false], ['page', true], ['window', false], ['window', true],
])('%s title deletion (files=%s) keeps the same opt-in, error and navigation contract', async (where, deleteFiles) => {
  const onBack = vi.fn()
  const closeWindow = vi.fn()
  const deleteTitle = vi.fn().mockResolvedValueOnce({ success: false, error: 'Fixture refused' })
    .mockResolvedValueOnce({ success: true })
  window.electronAPI = {
    getPreviews: async () => [], getPreviewsMeta: async () => [],
    onGameUpdated: () => () => {}, requestGameData: async () => game,
    onWindowStateChanged: () => {}, onGameDetailsImportProgress: () => () => {},
    onGameDetailsSelectTab: () => {}, removeGameDetailsSelectTabListener: () => {},
    deleteTitle, closeWindow,
  }
  const page = where === 'page'
  render(page ? <GameDetailPage game={game} onBack={onBack} /> : <GameDetailsWindow />)
  await act(async () => {})
  const open = () => {
    if (page) {
      fireEvent.click(screen.getByRole('button',{name:'Advanced actions'}))
      fireEvent.click(screen.getByRole('button',{name:deleteFiles ? 'Delete Title and Files' : 'Remove Title from Library'}))
    } else fireEvent.click(screen.getByRole('button', { name: deleteFiles ? 'Delete Title' : 'Remove Title' }))
  }
  const confirm = () => {
    const buttons = screen.getAllByRole('button', { name: deleteFiles ? 'Delete Everything' : 'Remove Title' })
    fireEvent.click(buttons.at(-1))
  }

  open()
  expect(screen.getByRole('checkbox').checked).toBe(false)
  if (deleteFiles) expect(screen.getByText(/Folders to delete:/).textContent).toContain('/disposable/v1')
  else expect(screen.getByText(/Game files will be kept on disk/)).toBeTruthy()
  fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' }).at(-1))
  expect(deleteTitle).not.toHaveBeenCalled()
  open()
  await act(async () => confirm())
  expect(deleteTitle).toHaveBeenLastCalledWith({ recordId: 7, deleteFiles, deleteArtworkFolder: false })
  expect(screen.getByText('Fixture refused')).toBeTruthy()
  expect(onBack).not.toHaveBeenCalled()
  expect(closeWindow).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'OK' }))

  open()
  fireEvent.click(screen.getByRole('checkbox'))
  await act(async () => confirm())
  expect(deleteTitle).toHaveBeenLastCalledWith({ recordId: 7, deleteFiles, deleteArtworkFolder: true })
  expect(page ? onBack : closeWindow).toHaveBeenCalledTimes(1)
})
