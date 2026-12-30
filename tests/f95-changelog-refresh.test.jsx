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
