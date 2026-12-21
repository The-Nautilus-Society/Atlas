// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import AssetProcessing from '../src/components/settings/AssetProcessing.jsx'

afterEach(() => {
  cleanup()
  delete window.electronAPI
})

it('runs no automatic job and keeps audit and download as separate explicit actions', async () => {
  let finish, finishScan, progress
  const audit = { success: true, checked: 6, avif: 2, candidates: 4 }
  const processF95Artwork = vi.fn(repair => repair
    ? new Promise(resolve => { finish = resolve })
    : new Promise(resolve => { finishScan = resolve }))
  const unlisten = vi.fn()
  window.electronAPI = {
    processF95Artwork,
    onF95ArtworkProgress: callback => { progress = callback; return unlisten },
  }
  const view = render(<AssetProcessing />)
  expect(processF95Artwork).not.toHaveBeenCalled()
  const check = screen.getByRole('button', { name: 'Scan formats only' })
  const repair = screen.getByRole('button', { name: 'Refresh links and repair images' })
  fireEvent.click(check)
  expect(screen.getByRole('progressbar', { name: 'Image records scanned' }).hasAttribute('value')).toBe(false)
  act(() => progress({ phase: 'scan', processed: 3, total: 6 }))
  expect(screen.getByRole('progressbar', { name: 'Image records scanned' }).value).toBe(3)
  expect(screen.getByText('Scanning image records: 3 of 6')).toBeTruthy()
  await act(() => finishScan(audit))
  expect(await screen.findByText(/4 repair candidates/)).toBeTruthy()
  expect(screen.getByText('Scan complete. No files changed.')).toBeTruthy()
  fireEvent.click(repair)
  expect(check.disabled).toBe(true)
  act(() => progress({ phase: 'scan', processed: 6, total: 6 }))
  expect(screen.getByRole('progressbar', { name: 'Image records scanned' }).value).toBe(6)
  act(() => progress({ phase: 'refresh', processed: 1, total: 3, image: 2, imagesTotal: 5 }))
  expect(screen.getByRole('progressbar', { name: 'Titles processed' }).value).toBe(1)
  expect(screen.getByText(/Image 2 of 5/)).toBeTruthy()
  await act(() => finish({ ...audit, refreshed: 2, titles: 3, replaced: 1, kept: 3, added: 8, limited: true }))
  expect(await screen.findByText(/8 new images added/)).toBeTruthy()
  expect(processF95Artwork.mock.calls).toEqual([[false], [true]])
  view.unmount()
  expect(unlisten).toHaveBeenCalledTimes(1)
})
