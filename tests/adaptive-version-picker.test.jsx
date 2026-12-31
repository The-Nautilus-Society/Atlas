// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within, act } from '@testing-library/react'
import AdaptiveVersionPicker from '../src/components/detail/page/AdaptiveVersionPicker.jsx'
import VersionCard from '../src/components/detail/page/VersionCard.jsx'
import { PREVIEW_BACK_EVENT } from '../src/lib/keyboardShortcuts.js'

afterEach(() => { cleanup(); vi.useRealTimers() })
const version = (id, extra = {}) => ({ version_id: id, version: 'v' + id, isInstalled: true, game_path: 'P' + id, ...extra })
function setup(versions, extras = {}) {
  const onSelectVersion = vi.fn(), download = vi.fn(), manual = vi.fn(), manage = vi.fn(), onOpenSteam = vi.fn(), onUninstallSteam = vi.fn(), onOpenChange = vi.fn()
  const items = [{ label: 'Download Version', id: 'download', onSelect: download }, { label: 'Manual Install', id: 'manual', onSelect: manual }]
  render(<AdaptiveVersionPicker versions={versions} selectedVersionId={1}
    onSelectVersion={onSelectVersion} items={items} onManageVersions={manage} onOpenSteam={onOpenSteam}
    onOpenFolder={vi.fn()} onVersionProperties={vi.fn()} onUninstallSteam={onUninstallSteam} onOpenChange={onOpenChange} {...extras}>
    <button>PLAY</button>
  </AdaptiveVersionPicker>)
  return { onSelectVersion, download, manual, manage, onOpenSteam, onUninstallSteam, onOpenChange }
}
const caret = () => screen.getByRole('button', { name: 'Choose version or install options' })
const open = () => fireEvent.click(caret())
test('quick picker contains only actual installed versions and preserves install actions', () => {
  const builds = [version(1), version(2), version(3, { isInstalled: false }), version(4, { installState: 'pending' }), { version_id: 5, version: 'unknown' }]
  const { onSelectVersion, download, manual, manage } = setup(builds)
  open()
  expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBeNull()
  expect(screen.getByText('2 installed')).toBeTruthy()
  expect(screen.queryByText('v3')).toBeNull()
  expect(screen.queryByText('v4')).toBeNull()
  expect(screen.queryByText('unknown')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /v2 Installed/ }))
  expect(onSelectVersion).toHaveBeenCalledWith(builds[1])
  expect(screen.queryByRole('dialog')).toBeNull()
  for (const [name, fn] of [['Download Version', download], ['Manual Install', manual], ['Manage Versions', manage]]) {
    open(); fireEvent.click(screen.getByRole('button', { name })); expect(fn).toHaveBeenCalledOnce()
  }
})
test('6+ versions use scrollable modal with exact IDs and permanent acquisition actions', () => {
  const builds = Array.from({ length: 6 }, (_, i) => version(i + 1, { version: 'same label' }))
  const { onSelectVersion, download, manual } = setup(builds)
  open()
  const dialog = screen.getByRole('dialog')
  expect(dialog.getAttribute('aria-modal')).toBe('true')
  expect(within(dialog).getByText('6 installed')).toBeTruthy()
  expect(within(dialog).getByRole('button', { name: 'Download Version' })).toBeTruthy()
  expect(within(dialog).getByRole('button', { name: 'Manual Install' })).toBeTruthy()
  fireEvent.click(within(dialog).getAllByRole('button', { name: /same label Installed/ })[4])
  expect(onSelectVersion).toHaveBeenCalledWith(builds[5])
  expect(download).not.toHaveBeenCalled()
  expect(manual).not.toHaveBeenCalled()
})
test('Steam badge, right click and ellipsis route to exact per-version callbacks', () => {
  const builds = [version(1, { source: 'steam', source_app_id: 111 }), version(2, { source: 'steam', source_app_id: 222 })]
  const { onOpenSteam, onSelectVersion, onUninstallSteam } = setup(builds)
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Open v2 in Steam' }))
  expect(onOpenSteam).toHaveBeenLastCalledWith(builds[1])
  fireEvent.contextMenu(screen.getByRole('button', { name: /v2 Installed/ }))
  fireEvent.click(within(screen.getByRole('menu')).getByRole('button', { name: 'Open Steam library page' }))
  expect(onOpenSteam).toHaveBeenLastCalledWith(builds[1])
  fireEvent.click(screen.getByRole('button', { name: 'Actions for v2' }))
  fireEvent.click(within(screen.getByRole('menu')).getByRole('button', { name: 'Uninstall from Steam…' }))
  expect(onUninstallSteam).toHaveBeenCalledWith(builds[1])
  expect(onSelectVersion).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
})
test('hover opens only quick picker; Escape and mapped Back restore caret focus', () => {
  vi.useFakeTimers()
  const { onOpenChange } = setup([version(1)])
  fireEvent.mouseEnter(caret())
  act(() => { vi.advanceTimersByTime(150) })
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.mouseLeave(caret())
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(caret())
  expect(onOpenChange).toHaveBeenLastCalledWith(false)
  open()
  const event = new Event(PREVIEW_BACK_EVENT, { cancelable: true })
  act(() => { window.dispatchEvent(event) })
  expect(event.defaultPrevented).toBe(true)
  expect(screen.queryByRole('dialog')).toBeNull()
  cleanup()
  setup(Array.from({ length: 6 }, (_, i) => version(i + 1)))
  fireEvent.mouseEnter(caret())
  act(() => { vi.advanceTimersByTime(150) })
  expect(screen.queryByRole('dialog')).toBeNull()
})
test('Versions card Steam badge and both menus target same version; Back consumes one action', () => {
  const build = version(2, { source: 'steam', source_app_id: 222 })
  const onSelect = vi.fn(), onOpenSteam = vi.fn(), onUninstallSteam = vi.fn(), onActionsOpenChange = vi.fn()
  render(<VersionCard version={build} onSelect={onSelect} onOpenSteam={onOpenSteam} onUninstallSteam={onUninstallSteam} onActionsOpenChange={onActionsOpenChange} />)
  expect(onActionsOpenChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Open v2 in Steam' }))
  expect(onOpenSteam).toHaveBeenCalledWith(build)
  fireEvent.contextMenu(screen.getByText('v2'))
  expect(onActionsOpenChange).toHaveBeenLastCalledWith(true)
  const event = new Event(PREVIEW_BACK_EVENT, { cancelable: true })
  act(() => { window.dispatchEvent(event) })
  expect(event.defaultPrevented).toBe(true)
  expect(screen.queryByRole('menu')).toBeNull()
  expect(onActionsOpenChange).toHaveBeenLastCalledWith(false)
  fireEvent.click(screen.getByRole('button', { name: 'Actions for v2' }))
  fireEvent.click(within(screen.getByRole('menu')).getByRole('button', { name: 'Uninstall from Steam…' }))
  expect(onUninstallSteam).toHaveBeenCalledWith(build)
  expect(onSelect).not.toHaveBeenCalled()
})
test('duplicate labels display source and path-tail; full path remains accessible', () => {
  setup([
    version(1, { version: 'Chapter 1', exec_path: '/games/title/buildA/game.exe' }),
    version(2, { version: 'Chapter 1', exec_path: 'C:\\Games\\Title\\BuildB\\game.exe' }),
    version(3, { version: 'Chapter 1', source: 'gog', source_app_id: '91', game_path: '/gog/title' }),
    version(4, { version: 'Unique', source: 'steam', source_app_id: '222' }),
  ])
  open()
  const first = screen.getByRole('button', { name: /Chapter 1 Selected.*Local.*buildA\/game.exe/ })
  expect(within(first).getByText('Local · …/buildA/game.exe')).toBeTruthy()
  expect(first.title).toContain('/games/title/buildA/game.exe')
  expect(screen.getByText('Local · …/BuildB/game.exe')).toBeTruthy()
  expect(screen.getByText('GOG · 91 · /gog/title')).toBeTruthy()
  const unique = screen.getByRole('button', { name: /Unique Installed.*Steam.*222/ })
  expect(within(unique).queryByText(/Steam · 222/)).toBeNull()
})

test('uninstalled owned Steam versions count toward the large picker while pending local records stay hidden', () => {
  const builds=Array.from({length:6},(_,i)=>version(i+1,{source:'steam',source_app_id:100+i,isInstalled:i===0,installState:i===0?'installed':'missing'}))
  setup([...builds,version(7,{isInstalled:false})])
  open()
  const dialog=screen.getByRole('dialog',{name:'Choose version'})
  expect(dialog.getAttribute('aria-modal')).toBe('true')
  expect(within(dialog).getByText('1 installed · 5 not installed')).toBeTruthy()
  expect(within(dialog).getByRole('button',{name:/v6 Not installed/})).toBeTruthy()
  expect(within(dialog).queryByText('v7')).toBeNull()
})

test('quick picker dismisses after two seconds away, but reentry and keyboard cancel it', () => {
  vi.useFakeTimers()
  setup([version(1)])
  fireEvent.mouseEnter(caret())
  act(() => { vi.advanceTimersByTime(120) })
  fireEvent.mouseLeave(caret())
  act(() => { vi.advanceTimersByTime(1000) })
  const panel = screen.getByRole('dialog')
  fireEvent.mouseEnter(panel)
  act(() => { vi.advanceTimersByTime(2500) })
  expect(screen.getByRole('dialog')).toBe(panel)
  fireEvent.mouseLeave(panel)
  act(() => { vi.advanceTimersByTime(1000) })
  fireEvent.keyDown(panel, { key: 'Tab' })
  act(() => { vi.advanceTimersByTime(2500) })
  expect(screen.getByRole('dialog')).toBe(panel)
  fireEvent.mouseEnter(panel)
  fireEvent.mouseLeave(panel)
  act(() => { vi.advanceTimersByTime(1999) })
  expect(screen.getByRole('dialog')).toBe(panel)
  act(() => { vi.advanceTimersByTime(1) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(caret())
})
