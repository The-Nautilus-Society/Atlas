// @vitest-environment jsdom
import { act, renderHook, cleanup } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import useF95ChangelogRefresh from '../src/hooks/useF95ChangelogRefresh.js'

afterEach(() => { cleanup(); delete window.electronAPI; vi.useRealTimers() })

test('a large library dedupes thread IDs, runs sequentially, and stops after the current fetch', async () => {
  let finish
  const toast = { warning: vi.fn(), info: vi.fn() }
  window.electronAPI = {
    getGames: vi.fn(async () => Array.from({ length: 5000 }, (_, i) => ({ f95_id: (i % 2500) + 1, title: 'Example' }))),
    updateLinksGet: vi.fn(() => new Promise(resolve => { finish = resolve })),
  }
  const { result } = renderHook(() => useF95ChangelogRefresh(toast))
  let run
  await act(async () => { run = result.current.refresh() })
  expect(result.current.progress.total).toBe(2500)
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledTimes(1)
  act(() => result.current.stop())
  await act(async () => { finish({ ok: true, changelogSaved: true, changelog: 'Change' }); await run })
  expect(result.current.progress).toBe(null)
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledTimes(1)
  expect(toast.info.mock.calls[0][1].message).toContain('Stopped.')
})

test('rate limited refresh stops without starting the next title', async () => {
  const toast = { warning: vi.fn(), info: vi.fn() }
  window.electronAPI = {
    getGames: vi.fn(async () => [{ f95_id: 1 }, { f95_id: 2 }]),
    updateLinksGet: vi.fn(async () => ({ ok: false, code: 'RATE_LIMITED' })),
  }
  const { result } = renderHook(() => useF95ChangelogRefresh(toast))
  await act(async () => { await result.current.refresh() })
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledTimes(1)
  expect(toast.warning.mock.calls[0][1].message).toContain('limiting requests')
})

test('new updates use the same background queue without scanning library, dedupe and skip fresh cache', async () => {
  vi.useFakeTimers()
  const toast = { warning: vi.fn(), info: vi.fn() }
  const events = vi.fn()
  window.addEventListener('f95-changelog-saved', events)
  window.electronAPI = {
    listAccounts: vi.fn(async () => [{ site: 'f95', connected: true }]),
    getGames: vi.fn(),
    getCachedF95Changelog: vi.fn(async ({ threadId }) => threadId === '3' ? { version: 'v1.2' } : null),
    updateLinksGet: vi.fn(async () => ({ ok: true, changelogSaved: true, changelog: 'Change' })),
  }
  const { result } = renderHook(() => useF95ChangelogRefresh(toast))
  const candidates = [1, 2, 3, 1].map(threadId => ({ threadId, title: 'Example', version: 'v1.2' }))
  let run
  await act(async () => { run = result.current.refreshDetected(candidates) })
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledTimes(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); await run })
  expect(window.electronAPI.getGames).not.toHaveBeenCalled()
  expect(window.electronAPI.updateLinksGet.mock.calls.map(([params]) => params)).toEqual([
    { threadId: '1', force: true, reuseSession: false, background: true },
    { threadId: '2', force: true, reuseSession: true, background: true },
  ])
  expect(events.mock.calls.map(([event]) => event.detail)).toEqual(['1', '2'])
  await act(async () => { await result.current.refreshDetected(candidates) })
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledTimes(2)
  window.removeEventListener('f95-changelog-saved', events)
})

test('signed-out background detection never fetches or scans library', async () => {
  const toast = { warning: vi.fn(), info: vi.fn() }
  window.electronAPI = {
    listAccounts: vi.fn(async () => [{ site: 'f95', connected: false }]),
    getGames: vi.fn(), updateLinksGet: vi.fn(),
  }
  const { result } = renderHook(() => useF95ChangelogRefresh(toast))
  await act(async () => { await result.current.refreshDetected([{ threadId: 1, version: 'v2' }]) })
  expect(window.electronAPI.getGames).not.toHaveBeenCalled()
  expect(window.electronAPI.updateLinksGet).not.toHaveBeenCalled()
  expect(result.current.progress).toBeNull()
})

test('new update detected during manual batch waits for it and inherits the request gap', async () => {
  vi.useFakeTimers()
  const toast = { warning: vi.fn(), info: vi.fn() }
  let finish
  window.electronAPI = {
    getGames: vi.fn(async () => [{ f95_id: 1 }]),
    listAccounts: vi.fn(async () => [{ site: 'f95', connected: true }]),
    getCachedF95Changelog: vi.fn(async () => null),
    updateLinksGet: vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValue({ ok: true, changelogSaved: true, changelog: 'Change' }),
  }
  const { result } = renderHook(() => useF95ChangelogRefresh(toast))
  let run
  await act(async () => { run = result.current.refresh() })
  await act(async () => { await result.current.refreshDetected([{ threadId: 2, version: 'v2' }]) })
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledTimes(1)
  await act(async () => { finish({ ok: true, changelogSaved: true, changelog: 'Change' }) })
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledTimes(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); await run })
  expect(window.electronAPI.updateLinksGet).toHaveBeenLastCalledWith({ threadId: '2', force: true, reuseSession: false, background: true })
})

test('background challenge stops batch without starting next thread', async () => {
  const toast = { warning: vi.fn(), info: vi.fn() }
  window.electronAPI = {
    listAccounts: vi.fn(async () => [{ site: 'f95', connected: true }]),
    updateLinksGet: vi.fn(async () => ({ ok: false, code: 'CHALLENGE_REQUIRED' })),
  }
  const { result } = renderHook(() => useF95ChangelogRefresh(toast))
  await act(async () => { await result.current.refreshDetected([1, 2].map(threadId => ({ threadId, version: 'v2' }))) })
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledTimes(1)
  expect(toast.warning.mock.calls[0][1].message).toContain('requires verification')
})
