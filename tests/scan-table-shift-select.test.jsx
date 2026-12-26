// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, render, cleanup, fireEvent, waitFor } from '@testing-library/react'

import Importer from '../src/components/importer/Importer.jsx'
import ScanTable from '../src/components/importer/steps/ScanTable.jsx'

// #119: Shift+click selects a range of scan rows, but the browser also treats
// a shift-mousedown as "extend the text selection", so every cell between the
// two clicks lit up as highlighted text. The mousedown default is cancelled
// for shift-clicks on the row itself; plain drags and the row's text inputs
// keep normal text selection.

const rows = ['A', 'B', 'C'].map((title, originalIndex) => ({
  game: { title, folder: `/lib/${title}`, results: [] },
  originalIndex,
}))

const mount = () => {
  window.electronAPI = {}
  return render(
    <ScanTable
      sortedRows={rows}
      sortConfig={{ key: '', direction: 'asc' }}
      onSort={() => {}}
      onUpdateGame={() => {}}
      onDeleteGame={() => {}}
      onResultChange={() => {}}
      getGameKey={(game) => game.title}
      getRowImportStatus={() => ({ text: '', type: 'ok' })}
      selectedRowKeys={new Set(['A'])}
      lastSelectedRowKey="A"
      onToggleRowSelection={vi.fn()}
      onSelectRowRange={vi.fn()}
      onSetVisibleRowSelection={vi.fn()}
    />,
  )
}

afterEach(() => { cleanup(); delete window.electronAPI })

describe('ScanTable shift-click (#119)', () => {
  it('cancels the text-selecting mousedown when shift-clicking a row', () => {
    const { container } = mount()
    const row = container.querySelectorAll('tbody tr')[2]
    const cell = row.querySelectorAll('td')[row.querySelectorAll('td').length - 2]
    const allowed = fireEvent.mouseDown(cell, { shiftKey: true })
    expect(allowed).toBe(false)
  })

  it('leaves a plain mousedown alone so text can still be selected', () => {
    const { container } = mount()
    const row = container.querySelectorAll('tbody tr')[2]
    expect(fireEvent.mouseDown(row.querySelectorAll('td')[1], {})).toBe(true)
  })

  it('leaves shift-mousedown in a text input alone', () => {
    const { container } = mount()
    const input = container.querySelectorAll('tbody tr')[2].querySelector('input:not([type="checkbox"])')
    expect(fireEvent.mouseDown(input, { shiftKey: true })).toBe(true)
  })
})

it('restores a manually resized Database Match column after reopening the scanner (#155)', () => {
  const first = mount()
  const headers = [...first.container.querySelectorAll('thead th')]
  const index = headers.findIndex(cell => cell.textContent.includes('Database Match'))
  const handle = headers[index].querySelector('[role=separator]')
  const width = parseInt(first.container.querySelectorAll('col')[index].style.width, 10)
  fireEvent.mouseDown(handle, { clientX: 100 })
  fireEvent.mouseMove(document, { clientX: 165 })
  fireEvent.mouseUp(document)
  first.unmount()
  const second = mount()
  expect(second.container.querySelectorAll('col')[index].style.width).toBe((width + 65) + 'px')
  window.localStorage.removeItem('atlas.scanTable.widths')
})

it('Update Matches completes every lookup without publishing progress per stale row (#114)', async () => {
  const api = window.electronAPI = {
    log: vi.fn(), onWindowStateChanged: vi.fn(), onScanProgress: vi.fn(),
    onScanComplete: vi.fn(), onScanCompleteFinal: vi.fn(), onPromptSteamDirectory: vi.fn(),
    removeAllListeners: vi.fn(), getConfig: async () => ({}), getDefaultGameFolder: async () => '',
    searchAtlas: vi.fn(async () => []), getImportRecordStatus: async () => ({ status: 'new' }),
    sendUpdateProgress: vi.fn(),
  }
  const games = Array.from({ length: 8 }, (_, i) => ({
    title: `Unmatched ${i}`, folder: `/scan/game${i}`, results: [],
  }))
  const page = render(<Importer />)
  await act(async () => api.onScanCompleteFinal.mock.calls[0][0](games))
  // Fast IPC replies in one reporting interval should require only the final tick.
  const clock = vi.spyOn(performance, 'now').mockReturnValue(1000)
  try {
    fireEvent.click(page.getByRole('button', { name: 'Update Matches' }))
    await waitFor(() => expect(page.getByRole('button', { name: 'Update Matches' }).disabled).toBe(false))
    expect(api.searchAtlas).toHaveBeenCalledTimes(games.length)
    expect(api.sendUpdateProgress.mock.calls).toEqual([[{ value: games.length, total: games.length }]])
  } finally {
    clock.mockRestore()
  }
})
