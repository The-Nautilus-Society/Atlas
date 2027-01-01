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

// The dedicated Cleanup decision must never reach disk before the exact shared
// confirmation, and failure/cancel must not record or advance a queue action.
test('Cleanup delete confirms linked paths, retains failed title, advances only successful deletion', async () => {
  const onBack = vi.fn(), onDeleted = vi.fn(), onDeletePending = vi.fn()
  const deleteTitle = vi.fn().mockResolvedValueOnce({success:false,error:'Refused fixture'})
    .mockRejectedValueOnce(new Error('IPC interrupted')).mockResolvedValueOnce({success:true})
  window.electronAPI = {getPreviews:async()=>[],onGameUpdated:()=>()=>{},deleteTitle}
  const navigation={queueMode:'cleanup',index:0,total:2,onDeleted,onDeletePending}
  const {rerender}=render(<GameDetailPage game={game} navigation={navigation} onBack={onBack}/>)
  await act(async()=>{})
  const open=()=>fireEvent.click(screen.getByRole('button',{name:'Delete Title and Game Files'}))
  const confirm=()=>fireEvent.click(screen.getByRole('button',{name:'Delete Everything'}))
  open()
  expect(screen.getByText(/Folders to delete:/).textContent).toContain('/disposable/v1')
  expect(screen.getByRole('checkbox').checked).toBe(false)
  fireEvent.click(screen.getByRole('button',{name:'Cancel'}))
  expect(deleteTitle).not.toHaveBeenCalled()
  expect(onDeletePending).not.toHaveBeenCalled()
  expect(onDeleted).not.toHaveBeenCalled()
  open();await act(async()=>confirm())
  expect(screen.getByText('Refused fixture')).toBeTruthy()
  expect(onDeleted).not.toHaveBeenCalled()
  expect(onDeletePending.mock.calls).toEqual([[true],[false]])
  fireEvent.click(screen.getByRole('button',{name:'OK'}))
  open();await act(async()=>confirm())
  expect(screen.getByText('IPC interrupted')).toBeTruthy()
  expect(onDeleted).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'OK'}))
  open();await act(async()=>confirm())
  expect(deleteTitle).toHaveBeenCalledTimes(3)
  expect(deleteTitle).toHaveBeenLastCalledWith({recordId:7,deleteFiles:true,deleteArtworkFolder:false})
  expect(onDeleted).toHaveBeenCalledTimes(1)
  expect(onBack).not.toHaveBeenCalled()
  expect(screen.queryByRole('button',{name:'Delete Everything'})).toBeNull()
  rerender(<GameDetailPage game={game} navigation={{...navigation,queueMode:'play'}}/>)
  expect(screen.queryByRole('button',{name:'Delete Title and Game Files'})).toBeNull()
  rerender(<GameDetailPage game={game} navigation={{...navigation,queueMode:'discovery',discovery:true}}/>)
  expect(screen.queryByRole('button',{name:'Delete Title and Game Files'})).toBeNull()
  rerender(<GameDetailPage game={game}/>)
  expect(screen.queryByRole('button',{name:'Delete Title and Game Files'})).toBeNull()
})
