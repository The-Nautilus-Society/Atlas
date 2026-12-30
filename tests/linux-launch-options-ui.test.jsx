// @vitest-environment jsdom
import { test, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import LinuxLaunchOptions from '../src/components/detail/LinuxLaunchOptions.jsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

test('launch options dialog loads the title, saves edited settings and consumes Escape', async () => {
  const profile = { runner: 'default', wine: '', proton: '', prefix: '', args: '', cwd: '', gamescope: false }
  const load = vi.fn().mockResolvedValue(profile)
  const save = vi.fn().mockImplementation((_recordId, draft) => Promise.resolve(draft))
  const close = vi.fn()
  vi.stubGlobal('electronAPI', { getLinuxLaunchProfile: load, saveLinuxLaunchProfile: save, getLinuxLaunchDefaults: vi.fn().mockResolvedValue({ defaults: { runner: 'wine' }, versions: { wine: [{ label: 'Wine GE', path: '/opt/Wine GE/bin/wine' }] } }) })
  render(<LinuxLaunchOptions recordId={42} onClose={close} />)
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.change(await screen.findByLabelText('Runner'), { target: { value: 'wine' } })
  fireEvent.change(screen.getByLabelText('Wine version'), { target: { value: '/opt/Wine GE/bin/wine' } })
  expect(screen.getByLabelText('Wine executable').value).toBe('/opt/Wine GE/bin/wine')
  fireEvent.change(screen.getByLabelText('Wine executable'), { target: { value: '/usr/bin/wine' } })
  fireEvent.click(screen.getByText('Save launch options'))
  await waitFor(() => expect(screen.getByText('Launch options saved.')).toBeTruthy())
  expect(load).toHaveBeenCalledWith(42)
  expect(save).toHaveBeenCalledWith(42, { ...profile, runner: 'wine', wine: '/usr/bin/wine' })
  await waitFor(() => expect(screen.getByRole('button', { name: 'Close' }).disabled).toBe(false))
  const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
  window.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  expect(close).toHaveBeenCalledOnce()
})
