// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import AppUpdateControls from '../src/components/ui/AppUpdateControls.jsx'
import AppChangelog from '../src/components/ui/AppChangelog.jsx'
import { useAppUpdate } from '../src/hooks/useAppUpdate.js'

vi.mock('../NIGHTLY.CHANGELOG.md?raw', () => ({ default: '## Unreleased\n\n- Already installed.' }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete window.electronAPI
})

it('routes left, right and middle click to different version actions', () => {
  const onChangelog = vi.fn()
  const onCheck = vi.fn()
  const onUpdate = vi.fn()
  const onWhatsNew = vi.fn()
  const openExternalUrl = vi.fn()
  window.electronAPI = { openExternalUrl }
  render(<AppUpdateControls version="0.9.18-nightly.540"
    notice={{ visible: true, status: 'available', version: '0.9.18-nightly.541' }}
    onChangelog={onChangelog} onCheck={onCheck} onWhatsNew={onWhatsNew} onUpdate={onUpdate} />)
  const version = screen.getByRole('button', { name: /open changelog/ })
  fireEvent.click(version)
  fireEvent.contextMenu(version)
  fireEvent(version, new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))
  fireEvent.click(screen.getByRole('button', { name: 'What’s New' }))
  fireEvent.click(screen.getByRole('button', { name: 'Update' }))
  expect(onChangelog).toHaveBeenCalledTimes(1)
  expect(onCheck).toHaveBeenCalledTimes(1)
  expect(openExternalUrl).toHaveBeenCalledWith('https://github.com/The-Nautilus-Society/Atlas/releases/tag/v0.9.18-nightly.540')
  expect(onWhatsNew).toHaveBeenCalledWith('0.9.18-nightly.541')
  expect(onUpdate).toHaveBeenCalledTimes(1)
})

it('keeps an offered update visible and an explicit check never installs it', async () => {
  vi.useFakeTimers()
  const current = { status: 'available', version: '0.9.18-nightly.541' }
  const checkAppUpdate = vi.fn().mockResolvedValue({ success: true })
  const downloadAndInstallAppUpdate = vi.fn()
  window.electronAPI = { checkAppUpdate, downloadAndInstallAppUpdate, getAppUpdateState: async () => current }
  const setDbUpdateStatus = vi.fn()
  const { result } = renderHook(() => useAppUpdate(setDbUpdateStatus))
  act(() => result.current.handleUpdateStatus(current))
  act(() => vi.advanceTimersByTime(30000))
  expect(result.current.appUpdateNotice).toMatchObject({ visible: true, status: 'available' })
  await act(async () => result.current.checkAppUpdate())
  expect(checkAppUpdate).toHaveBeenCalledTimes(1)
  expect(downloadAndInstallAppUpdate).not.toHaveBeenCalled()
  expect(result.current.appUpdateNotice).toMatchObject({ visible: true, status: 'available' })
})

it('compares the bundled installed changelog with the offered tag and shows only new entries', async () => {
  const fetch = vi.fn(async () => ({
    ok: true,
    text: async () => '## Unreleased\n\n- New update box.\n- Already installed.\n\n## 0.9.17\n\n- Older release.',
  }))
  vi.stubGlobal('fetch', fetch)
  render(<AppChangelog view={{ target: '0.9.18-nightly.541' }} installed="0.9.18-nightly.540" onClose={vi.fn()} />)
  expect(await screen.findByText('New update box.')).toBeTruthy()
  expect(screen.queryByText('Already installed.')).toBeNull()
  expect(screen.queryByText('Older release.')).toBeNull()
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'https://api.github.com/repos/The-Nautilus-Society/Atlas/releases?per_page=50',
    'https://raw.githubusercontent.com/The-Nautilus-Society/Atlas/v0.9.18-nightly.541/NIGHTLY.CHANGELOG.md',
  ])
})
