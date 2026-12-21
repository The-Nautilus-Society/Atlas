// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import Metadata from '../src/components/settings/Metadata.jsx'

afterEach(() => {
  cleanup()
  delete window.electronAPI
})

it('shows one opt-in checkbox per provider and saves the independently selected sources', async () => {
  let config = { Metadata: { mediaStorageMode: 'download', sourceOrder: 'f95,steam' } }
  const saveSettings = vi.fn(async next => { config = next; return { success: true } })
  window.electronAPI = {
    getConfig: async () => config,
    saveSettings,
    getWebImageCacheInfo: async () => ({ sizeBytes: 0 }),
  }
  const view = render(<Metadata />)
  const settings = within(screen.getByRole('group', { name: 'Also download artwork from' }))
  const boxes = settings.getAllByRole('checkbox')
  expect(boxes).toHaveLength(4)
  expect(boxes.every(box => !box.checked)).toBe(true)
  const steam = settings.getByRole('checkbox', { name: 'Steam' })
  const gog = settings.getByRole('checkbox', { name: 'GOG' })
  await waitFor(() => expect(steam.matches(':disabled')).toBe(false))
  fireEvent.click(steam)
  fireEvent.click(gog)
  await waitFor(() => expect(saveSettings).toHaveBeenLastCalledWith({
    Metadata: { mediaStorageMode: 'download', sourceOrder: 'f95,steam', archiveArtworkSources: 'steam,gog' },
  }))
  fireEvent.click(steam)
  await waitFor(() => expect(config.Metadata.archiveArtworkSources).toBe('gog'))
  view.unmount()
  render(<Metadata />)
  await waitFor(() => expect(within(screen.getByRole('group', { name: 'Also download artwork from' }))
    .getByRole('checkbox', { name: 'GOG' }).checked).toBe(true))
})
