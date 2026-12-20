'use strict'

// Chromium picks the Linux secret store from XDG_CURRENT_DESKTOP. Desktops it
// does not recognise (Hyprland, Sway, i3, niri...) get the "basic_text" store,
// which safeStorage reports as encryption unavailable -- so account saving was
// refused even with gnome-keyring or KeePassXC running (#362). Those desktops
// almost always run a Secret Service provider, and Chromium falls back to
// basic_text on its own when libsecret finds none, so asking for libsecret
// there costs nothing. Recognised desktops keep Chromium's own choice (KDE's
// kwallet in particular), and an explicit --password-store always wins.
const CHROMIUM_KNOWN_DESKTOPS = [
  'gnome', 'kde', 'unity', 'pantheon', 'xfce', 'cinnamon', 'deepin', 'ukui', 'lxqt', 'mate', 'budgie',
]

function pickLinuxPasswordStore({ platform = process.platform, env = process.env, argv = process.argv } = {}) {
  if (platform !== 'linux') return null
  if ((argv || []).some((arg) => String(arg).startsWith('--password-store'))) return null
  const desktops = String(env?.XDG_CURRENT_DESKTOP || '')
    .toLowerCase()
    .split(':')
    .map((name) => name.trim())
    .filter(Boolean)
  if (desktops.some((name) => CHROMIUM_KNOWN_DESKTOPS.some((known) => name.includes(known)))) return null
  return 'gnome-libsecret'
}

module.exports = { pickLinuxPasswordStore }
