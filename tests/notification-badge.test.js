import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'

const { setNotificationBadge } = createRequire(import.meta.url)('../electron/notificationBadge.js')

// Model BrowserWindow lifecycle without changing the host taskbar in CI.
function fixture() {
  const win = new EventEmitter()
  win.isDestroyed = () => false
  win.setOverlayIcon = vi.fn()
  return win
}

describe('Windows notification overlay', () => {
  it('applies counts and re-applies after show/restore; zero removes overlay', async () => {
    const win = fixture()
    const makeIcon = vi.fn(async (count) => 'icon-' + count)
    expect(await setNotificationBadge(win, 5, makeIcon)).toBe(true)
    expect(win.setOverlayIcon).toHaveBeenLastCalledWith('icon-5', '5 unread notifications')
    win.emit('show')
    win.emit('restore')
    expect(win.setOverlayIcon).toHaveBeenCalledTimes(3)
    await setNotificationBadge(win, 0, makeIcon)
    expect(win.setOverlayIcon).toHaveBeenLastCalledWith(null, '')
    expect(await setNotificationBadge(win, 101, makeIcon)).toBe(false)
  })

  it('discards asynchronous stale count renders and never paints a destroyed window', async () => {
    const win = fixture()
    let finish
    const slow = setNotificationBadge(win, 2, () => new Promise((resolve) => { finish = resolve }))
    await setNotificationBadge(win, 0)
    finish('stale')
    expect(await slow).toBe(false)
    expect(win.setOverlayIcon).toHaveBeenCalledTimes(1)
    expect(win.setOverlayIcon).toHaveBeenLastCalledWith(null, '')
    win.isDestroyed = () => true
    expect(await setNotificationBadge(win, 1, async () => 'unused')).toBe(false)
  })
})
