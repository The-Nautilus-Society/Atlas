// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import AssetProcessing from '../src/components/settings/AssetProcessing.jsx'

afterEach(() => {
  cleanup()
  delete window.electronAPI
})

it('runs no automatic job and keeps audit and download as separate explicit actions', async () => {
  let finish, progress
  const audit = { success: true, checked: 6, avif: 2, candidates: 4 }
  const processF95Artwork = vi.fn(repair => repair
    ? new Promise(resolve => { finish = resolve })
    : Promise.resolve(audit))
  const unlisten = vi.fn()
  window.electronAPI = {
    processF95Artwork,
    onF95ArtworkProgress: callback => { progress = callback; return unlisten },
  }
  const view = render(<AssetProcessing />)
  expect(processF95Artwork).not.toHaveBeenCalled()
  const check = screen.getByRole('button', { name: 'Check image formats' })
  const repair = screen.getByRole('button', { name: 'Refresh and repair F95Zone artwork' })
  await act(async () => { fireEvent.click(check) })
  expect(await screen.findByText(/4 repair candidates/)).toBeTruthy()
  fireEvent.click(repair)
  expect(check.disabled).toBe(true)
  act(() => progress({ processed: 1, total: 3 }))
  expect(screen.getByRole('progressbar').value).toBe(1)
  await act(() => finish({ ...audit, refreshed: 2, titles: 3, replaced: 1, kept: 3, added: 8, limited: true }))
  expect(await screen.findByText(/8 new images added/)).toBeTruthy()
  expect(processF95Artwork.mock.calls).toEqual([[false], [true]])
  view.unmount()
  expect(unlisten).toHaveBeenCalledTimes(1)
})
