import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const { pickLinuxPasswordStore } = require('../electron/utils/linuxPasswordStore')

// #362: on Hyprland (and other desktops Chromium does not recognise) safeStorage
// fell back to basic_text and reported encryption unavailable, so accounts
// could not be saved even though gnome-keyring was running.

const pick = (env, extra = {}) => pickLinuxPasswordStore({ platform: 'linux', env, argv: [], ...extra })

describe('Linux password store selection (#362)', () => {
  it('asks for libsecret on desktops Chromium does not recognise', () => {
    expect(pick({ XDG_CURRENT_DESKTOP: 'Hyprland' })).toBe('gnome-libsecret')
    expect(pick({ XDG_CURRENT_DESKTOP: 'sway' })).toBe('gnome-libsecret')
    expect(pick({})).toBe('gnome-libsecret')
  })

  it("leaves Chromium's own choice on recognised desktops", () => {
    expect(pick({ XDG_CURRENT_DESKTOP: 'KDE' })).toBeNull()
    expect(pick({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' })).toBeNull()
    expect(pick({ XDG_CURRENT_DESKTOP: 'X-Cinnamon' })).toBeNull()
  })

  it('never overrides an explicit --password-store or other platforms', () => {
    expect(pick({ XDG_CURRENT_DESKTOP: 'Hyprland' }, { argv: ['atlas', '--password-store=basic'] })).toBeNull()
    expect(pickLinuxPasswordStore({ platform: 'win32', env: {}, argv: [] })).toBeNull()
  })

  it('main.js applies it before the app is ready', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8')
    expect(main).toMatch(/pickLinuxPasswordStore\(\)/)
    expect(main).toMatch(/appendSwitch\('password-store', linuxPasswordStore\)/)
    expect(main.indexOf("appendSwitch('password-store'")).toBeLessThan(main.indexOf('app.whenReady'))
  })
})
