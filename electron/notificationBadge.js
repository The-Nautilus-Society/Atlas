'use strict'

// BrowserWindow's native overlay belongs to this window, unlike web Badging
// which any loaded site or service worker can write app-wide. Generate only an
// integer count on a fixed SVG, using Atlas's existing image library.
async function countIcon(count) {
  const label = count > 99 ? '99+' : String(count)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32">
    <circle cx="16" cy="16" r="15" fill="#d83b3b"/>
    <text x="16" y="21" font-family="Arial,sans-serif" font-weight="bold" font-size="${label.length > 2 ? 12 : 18}" text-anchor="middle" fill="#fff">${label}</text>
  </svg>`
  const png = await require('sharp')(Buffer.from(svg)).png().toBuffer()
  return require('electron').nativeImage.createFromBuffer(png)
}

const states = new WeakMap()
// On Windows a hidden window can lose its taskbar overlay. Re-apply the last
// completed count when shown/restored and ignore stale asynchronous icon renders.
async function setNotificationBadge(win, count, makeIcon = countIcon) {
  if (!win || win.isDestroyed() || !Number.isInteger(count) || count < 0 || count > 100) return false
  let state = states.get(win)
  if (!state) {
    state = { count: 0, icon: null, revision: 0 }
    states.set(win, state)
    const apply = () => {
      if (!win.isDestroyed()) win.setOverlayIcon(state.icon, state.count ? `${state.count} unread notifications` : '')
    }
    win.on('show', apply)
    win.on('restore', apply)
    state.apply = apply
  }
  const revision = ++state.revision
  const icon = count ? await makeIcon(count) : null
  if (win.isDestroyed() || revision !== state.revision) return false
  state.count = count
  state.icon = icon
  state.apply()
  return true
}

module.exports = { setNotificationBadge }
