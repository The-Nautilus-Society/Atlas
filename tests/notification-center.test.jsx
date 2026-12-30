// @vitest-environment jsdom
// Selectively adapted from adzzse/Atlas GPLv3 notification tests (a108160, 7087316).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ToastProvider, useToast, useNotifications } from '../src/components/ui/toast/ToastContext.jsx'
import NotificationCenter from '../src/components/ui/toast/NotificationCenter.jsx'
import { closeOpenPreview } from '../src/lib/keyboardShortcuts.js'

const STORAGE_KEY = 'atlas-notification-history-v1'
let state
let toast

// Exercise the same context and bell used by the main window rather than a data-only substitute.
function Harness() {
  toast = useToast()
  state = useNotifications()
  return <NotificationCenter />
}

function mount() {
  return render(<ToastProvider><Harness /></ToastProvider>)
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('notification history (#593)', () => {
  it('retains a bounded display-only history, restores read flags and never revives callbacks', () => {
    const view = mount()
    const callback = vi.fn()
    act(() => {
      for (let n = 0; n < 105; n++) {
        toast.notify({
          id: 'private-token-' + n, title: 'Sensitive title', message: 'https://example.invalid/signed?token=secret',
          variant: 'success', action: { label: 'Private action', onClick: callback },
          history: { title: 'Safe event ' + n, message: 'Safe summary', actionLabel: 'Review results' },
        })
      }
    })
    expect(state.history).toHaveLength(100)
    expect(state.history[0].title).toBe('Safe event 104')
    const persisted = localStorage.getItem(STORAGE_KEY)
    expect(persisted).not.toMatch(/private-token|Sensitive title|signed|secret|Private action|onClick/)
    const id = state.history[0].id
    act(() => state.markRead(id))
    view.unmount()
    mount()
    expect(state.unreadCount).toBe(99)
    expect(state.history[0]).toMatchObject({ title: 'Safe event 104', read: true })
    expect(screen.queryByText('Sensitive title')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Notifications (99 unread)' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Notification history' }))
    expect(dialog.getAllByText('Original action: Review results')).toHaveLength(100)
    expect(callback).not.toHaveBeenCalled()
  })

  it('updates progress in place and keeps read state for repeated display fields', () => {
    mount()
    act(() => toast.notify({ id: 'progress', title: 'Downloading', progress: 10, history: true }))
    const id = state.history[0].id
    act(() => state.markRead(id))
    act(() => toast.notify({ id: 'progress', title: 'Downloading', progress: 75, history: true }))
    expect(state.history).toHaveLength(1)
    expect(state.history[0].id).toBe(id)
    expect(state.unreadCount).toBe(0)
    act(() => toast.notify({ id: 'progress', title: 'Complete', variant: 'success', history: true }))
    expect(state.history).toHaveLength(1)
    expect(state.history[0]).toMatchObject({ id, title: 'Complete', read: false })
  })

  it('closes or expires live toasts without deleting history; deletes and clears survive restart', () => {
    vi.useFakeTimers()
    const view = mount()
    act(() => toast.success('Retained', { history: true, duration: 100 }))
    act(() => vi.advanceTimersByTime(150))
    expect(screen.queryByText('Retained')).toBeNull()
    expect(state.history).toHaveLength(1)
    act(() => toast.info('Live', { id: 'live', history: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Notifications (2 unread)' }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'Delete Live' }))
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    act(() => toast.info('Live progress', { id: 'live', history: true }))
    expect(state.history.map((item) => item.title)).toEqual(['Retained'])
    fireEvent.click(dialog.getByRole('button', { name: 'Mark all read' }))
    expect(state.unreadCount).toBe(0)
    fireEvent.click(dialog.getByRole('button', { name: 'Clear all' }))
    expect(state.history).toEqual([])
    view.unmount()
    mount()
    expect(state.history).toEqual([])
  })

  it('does not persist unapproved or routine notices, and sends badge counts including zero', () => {
    const badge = vi.fn(() => Promise.resolve(true))
    vi.stubGlobal('electronAPI', { isWindows: () => true, setNotificationBadge: badge })
    mount()
    expect(badge).toHaveBeenLastCalledWith(0)
    act(() => toast.info('Atlas is up to date.'))
    expect(state.history).toEqual([])
    act(() => toast.info('Unsafe', { history: { title: 'token=secret' } }))
    expect(state.history).toEqual([])
    act(() => toast.success('Safe', { history: true, duration: 0 }))
    expect(badge).toHaveBeenLastCalledWith(1)
    act(() => state.markAllRead())
    expect(badge).toHaveBeenLastCalledWith(0)
  })

  it('focuses the panel and consumes Escape and the app Back event before navigation', () => {
    mount()
    const bell = screen.getByRole('button', { name: 'Notifications' })
    fireEvent.click(bell)
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    expect(fireEvent.keyDown(window, { key: 'Escape' })).toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(bell)
    fireEvent.click(bell)
    act(() => expect(closeOpenPreview()).toBe(true))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(bell)
    fireEvent.click(bell)
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
