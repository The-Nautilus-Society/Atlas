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
  fireEvent.click(screen.getByRole('button', { name: 'Download and restart' }))
  expect(onChangelog).toHaveBeenCalledTimes(1)
  expect(onCheck).toHaveBeenCalledTimes(1)
  expect(openExternalUrl).toHaveBeenCalledWith('https://github.com/The-Nautilus-Society/Atlas/releases/tag/v0.9.18-nightly.540')
  expect(onWhatsNew).toHaveBeenCalledWith('0.9.18-nightly.541')
  expect(onUpdate).toHaveBeenCalledExactlyOnceWith('0.9.18-nightly.541')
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

// #567: finding a newer release is not the same as being able to install it.
it('shows the available manual bridge as a release link rather than a failed check', () => {
  const openExternalUrl = vi.fn(), onCheck = vi.fn(), onUpdate = vi.fn()
  window.electronAPI = { openExternalUrl }
  const { result } = renderHook(() => useAppUpdate(vi.fn()))
  act(() => result.current.handleUpdateStatus({ status: 'manual_required', version: '0.9.19-nightly.585', error: 'Use the signed ZIP.' }))
  expect(result.current.appUpdateNotice).toMatchObject({ visible: true, status: 'manual_required', version: '0.9.19-nightly.585' })
  render(<AppUpdateControls version="0.9.19" notice={result.current.appUpdateNotice} onCheck={onCheck} onUpdate={onUpdate} />)
  expect(screen.getByRole('status').textContent).toContain('manual update')
  expect(screen.queryByText('Update check failed')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Release page' }))
  expect(openExternalUrl).toHaveBeenCalledWith('https://github.com/The-Nautilus-Society/Atlas/releases/tag/v0.9.19-nightly.585')
  expect(onCheck).not.toHaveBeenCalled()
  expect(onUpdate).not.toHaveBeenCalled()
})

it('Windows install labels announce the backup and restart before a single action', () => {
  const onUpdate = vi.fn()
  window.electronAPI = { isWindows: () => true }
  const version = '0.9.21'
  const { rerender } = render(<AppUpdateControls version="0.9.20" notice={{ visible: true, status: 'available', version }} onUpdate={onUpdate} />)
  fireEvent.click(screen.getByRole('button', { name: 'Download, back up & restart' }))
  expect(onUpdate).toHaveBeenCalledExactlyOnceWith(version)
  rerender(<AppUpdateControls version="0.9.20" notice={{ visible: true, status: 'downloaded', version }} onUpdate={onUpdate} />)
  fireEvent.click(screen.getByRole('button', { name: 'Back up & restart' }))
  expect(onUpdate).toHaveBeenCalledTimes(2)
})

it('a stale update action never installs a newly offered version', async () => {
  window.electronAPI = {
    checkAppUpdate: vi.fn(), downloadAndInstallAppUpdate: vi.fn(),
    installAppUpdate: vi.fn(), getAppUpdateState: async () => ({ status: 'available', version: '0.9.22' }),
  }
  const { result } = renderHook(() => useAppUpdate(vi.fn()))
  act(() => result.current.handleUpdateStatus({ status: 'available', version: '0.9.21' }))
  await act(async () => result.current.handleAppUpdateAction('0.9.21'))
  expect(window.electronAPI.installAppUpdate).not.toHaveBeenCalled()
  expect(window.electronAPI.downloadAndInstallAppUpdate).not.toHaveBeenCalled()
  expect(result.current.appUpdateNotice.version).toBe('0.9.22')
})

it('shared updater progress remains visible outside the changelog and failure clears the progress indicator',()=>{
  const setDbUpdateStatus=vi.fn()
  const {result}=renderHook(()=>useAppUpdate(setDbUpdateStatus))
  act(()=>result.current.handleUpdateStatus({status:'downloading',version:'0.9.22-nightly.629',percent:40}))
  expect(result.current.appUpdateActionBusy).toBe(true)
  expect(result.current.appUpdateNotice).toMatchObject({visible:true,version:'0.9.22-nightly.629',percent:40})
  expect(setDbUpdateStatus.mock.lastCall[0]).toMatchObject({progress:40,total:100})
  act(()=>result.current.handleUpdateStatus({status:'error',error:'Could not verify selected release'}))
  expect(result.current.appUpdateActionBusy).toBe(false)
  expect(result.current.appUpdateNotice.text).toContain('Could not verify selected release')
  expect(setDbUpdateStatus.mock.lastCall[0]).toEqual({text:'',progress:0,total:0})
})
