// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { DEFAULT_THEME, normalizeTheme } from '../src/theme/themes.js'
import { SPLIT_ACTION_DEFAULT, SPLIT_ACTION_PRESETS, normalizeSplitAction, splitDropdownStyle } from '../src/theme/detailSplitAction.js'
import { ThemeProvider } from '../src/theme/ThemeProvider.jsx'
import ThemeBuilder from '../src/components/settings/ThemeBuilder.jsx'
import DetailSplitAction from '../src/components/detail/page/DetailSplitAction.jsx'
import ActionBar from '../src/components/detail/page/ActionBar.jsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('theme-controlled detail action', () => {
  it('migrates old themes to the approved Vertical Spring and validates imported settings', () => {
    expect(normalizeTheme({ colors: {} }).detailSplitAction).toEqual(SPLIT_ACTION_DEFAULT)
    expect(SPLIT_ACTION_DEFAULT).toMatchObject({ dropdownUseThemeAccent: true, restAngle: 90, tiltSwing: 0, bounce: 0, horizontalBounce: 30, seamWidth: 0 })
    expect(Object.keys(SPLIT_ACTION_PRESETS)).toHaveLength(10)
    for (const preset of Object.values(SPLIT_ACTION_PRESETS)) {
      expect(normalizeSplitAction(preset)).toEqual(preset)
      expect(preset.labelSize).toBe(16)
      expect(preset.iconSize).toBe(16)
    }
    expect(SPLIT_ACTION_PRESETS.classic).toMatchObject({ seamWidth: 4, restAngle: 90, expansion: 0, disableMotion: true, seamUseThemeBackground: true })
    expect(normalizeSplitAction({ seamColor: '#bb55ff' }).seamUseThemeBackground).toBe(false)
    expect(normalizeSplitAction({ seamColor: '#e0e9c7' }).seamUseThemeBackground).toBe(true)
    expect(normalizeSplitAction({ dropdownColor: '#be783a', dropdownTextColor: '#17110c' }).dropdownUseThemeAccent).toBe(true)
    expect(normalizeSplitAction({ dropdownColor: '#ff77bb' }).dropdownUseThemeAccent).toBe(false)
    expect(splitDropdownStyle(normalizeSplitAction({ dropdownColor: '#ff77bb' })).background).toBe('#ff77bb')
    expect(splitDropdownStyle(SPLIT_ACTION_DEFAULT).background).toContain('var(--color-accent)')
    expect(normalizeSplitAction({ expansion: 900, bounce: 17, playColor: 'url(x)', playLabelX: -5 })).toMatchObject({
      expansion: 25, bounce: 17, horizontalBounce: 17, playColor: SPLIT_ACTION_DEFAULT.playColor, playHoverX: -5,
    })
  })

  it('uses two native hit targets and real straight clip paths for Snap', async () => {
    const play = vi.fn(), update = vi.fn()
    render(<DetailSplitAction settings={SPLIT_ACTION_PRESETS.snap} onPlay={play} onUpdate={update} />)
    const group = screen.getByRole('group', { name: 'Play and Update' })
    group.getBoundingClientRect = () => ({ left: 0, top: 0, width: 260, height: 36 })
    const line = group.querySelector('path')
    const move = x => fireEvent(group, new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: 18 }))
    const pathAtRest = line.getAttribute('d')
    expect(pathAtRest).toMatch(/^M [\d.]+ 0 L [\d.]+ 36$/)
    move(0)
    await waitFor(() => expect(line.getAttribute('d')).not.toBe(pathAtRest))
    const left = line.getAttribute('d')
    move(260)
    await waitFor(() => expect(line.getAttribute('d')).not.toBe(left))
    expect(line.getAttribute('d')).not.toContain(' C ')
    fireEvent.click(screen.getByRole('button', { name: 'Play' }))
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    expect(play).toHaveBeenCalledOnce()
    expect(update).toHaveBeenCalledOnce()
  })

  it('Classic Split has a solid theme-colored divider and supports custom seam colors', () => {
    const { rerender } = render(<DetailSplitAction settings={SPLIT_ACTION_PRESETS.classic} />)
    const path = screen.getByRole('group', { name: 'Play and Update' }).querySelector('path')
    expect(path.getAttribute('stroke')).toBe('var(--color-primary)')
    expect(path.getAttribute('stroke-opacity')).toBe('1')
    expect(path.getAttribute('stroke-width')).toBe('4')
    expect(path.getAttribute('d')).toBe('M 130.00 0 L 130.00 36')
    rerender(<DetailSplitAction settings={{ ...SPLIT_ACTION_PRESETS.classic, seamUseThemeBackground: false, seamColor: '#bb55ff' }} />)
    expect(path.getAttribute('stroke')).toBe('#bb55ff')
  })

  it('preserves exact launch/update/caret routes and never replaces uninstalled Steam install', () => {
    const onLaunch = vi.fn(), onOpenUpdate = vi.fn(), onToggleLocalImport = vi.fn(), onSteamInstall = vi.fn()
    const props = { game: { title: 'Fixture', f95_id: 1, isUpdateAvailable: true }, canLaunch: true, launchState: 'idle',
      versionPicker: {}, onLaunch, onOpenUpdate, onToggleLocalImport, onSteamInstall }
    const { rerender } = render(<ActionBar {...props} />)
    expect(screen.getByRole('group', { name: 'Play and Update' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Play' }))
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    expect(onLaunch).toHaveBeenCalledOnce()
    expect(onOpenUpdate).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Choose version or install options' }))
    fireEvent.click(screen.getByText('Manual Install'))
    expect(onToggleLocalImport).toHaveBeenCalledOnce()
    rerender(<ActionBar {...props} canLaunch={false} canInstallFromDetail installSources={[{ id: 'steam' }]} />)
    expect(screen.queryByRole('group', { name: 'Play and Update' })).toBeNull()
    fireEvent.click(screen.getByText('INSTALL'))
    expect(onSteamInstall).toHaveBeenCalledOnce()
    expect(onLaunch).toHaveBeenCalledOnce()
    rerender(<ActionBar {...props} launchState="running" />)
    expect(screen.getByRole('group', { name: 'Running and Update' })).toBeTruthy()
    const running = screen.getByRole('button', { name: 'Running' })
    expect(running.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(running)
    expect(onLaunch).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    expect(onOpenUpdate).toHaveBeenCalledTimes(2)
    rerender(<ActionBar {...props} launchState="launching" />)
    expect(screen.getByRole('group', { name: 'Launching and Update' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Launching' }))
    expect(onLaunch).toHaveBeenCalledOnce()
    rerender(<ActionBar {...props} game={{ ...props.game, isUpdateAvailable: false }} />)
    const single = screen.getByRole('button', { name: 'PLAY' })
    expect(single.style.width).toBe('130px')
    expect(single.querySelector('span').style.fontSize).toBe('16px')
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull()
    fireEvent.click(single)
    expect(onLaunch).toHaveBeenCalledTimes(2)
  })

  it('saves edited action and reusable named presets through normal theme saving and loads them again', async () => {
    const current = { ...DEFAULT_THEME, id: 'fixture', name: 'Fixture' }
    let stored = current
    const saveTheme = vi.fn(async draft => { stored = { ...structuredClone(draft), id: 'fixture' }; return { success: true } })
    const broadcastThemePreview = vi.fn()
    vi.stubGlobal('window', Object.assign(window, { electronAPI: {
      getConfig: async () => ({ Appearance: { themeId: 'fixture' } }),
      getAvailableThemes: async () => [stored], getSystemFonts: async () => [],
      saveTheme, broadcastThemePreview, saveSettings: vi.fn(),
    } }))
    const mount = async () => {
      let result
      await act(async () => { result = render(<ThemeProvider><ThemeBuilder onClose={() => {}} /></ThemeProvider>) })
      fireEvent.click(screen.getByRole('button', { name: 'Play / Update' }))
      return result
    }
    const first = await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Arcade' }))
    fireEvent.change(screen.getByRole('slider', { name: 'Horizontal spring' }), { target: { value: '44' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Preset name' }), { target: { value: 'My custom design' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save preset' }))
    expect(saveTheme).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Glide' }))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Save Changes to/ })))
    expect(stored.detailSplitAction).toEqual(SPLIT_ACTION_PRESETS.glide)
    expect(stored.detailSplitActionPresets).toEqual([{ name: 'My custom design', settings: { ...SPLIT_ACTION_PRESETS.arcade, horizontalBounce: 44 } }])
    expect(broadcastThemePreview.mock.calls.at(-1)[0].detailSplitAction).toEqual(SPLIT_ACTION_PRESETS.glide)
    first.unmount()
    const second = await mount()
    expect(screen.getByRole('button', { name: 'Glide' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'My custom design' }))
    expect(screen.getByRole('slider', { name: 'Horizontal spring' }).value).toBe('44')
    second.unmount()
  })
})
