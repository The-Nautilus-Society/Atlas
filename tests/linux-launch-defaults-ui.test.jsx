// @vitest-environment jsdom
import { test, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import LinuxLaunchDefaults from '../src/components/settings/LinuxLaunchDefaults.jsx'
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

test('settings select root, refresh installed versions, and save chosen global runner', async () => {
  const defaults = { runner: 'automatic', wineRoot: '', protonRoot: '', prefixRoot: '', wine: '', proton: '' }
  const versions = { wine: [], proton: [], errors: [] }
  const proton = { label: 'GE Proton 10', path: '/tools/GE Proton 10' }
  const get = vi.fn().mockResolvedValueOnce({ defaults, versions }).mockResolvedValue({ defaults, versions: { ...versions, proton: [proton] } })
  const save = vi.fn().mockImplementation(input => Promise.resolve({ defaults: input, versions }))
  vi.stubGlobal('electronAPI', { getLinuxLaunchDefaults: get, saveLinuxLaunchDefaults: save })
  render(<LinuxLaunchDefaults />)
  fireEvent.change(await screen.findByLabelText('Managed prefix folder'), { target: { value: '/new prefixes' } })
  fireEvent.change(screen.getByLabelText('Proton versions folder'), { target: { value: '/tools' } })
  fireEvent.click(screen.getByText('Refresh versions'))
  await screen.findByRole('option', { name: 'GE Proton 10' })
  fireEvent.change(screen.getByLabelText('Default runner'), { target: { value: 'proton' } })
  fireEvent.change(screen.getByLabelText('Proton version'), { target: { value: proton.path } })
  fireEvent.click(screen.getByText('Save Linux defaults'))
  await waitFor(() => expect(screen.getByText('Linux launch defaults saved.')).toBeTruthy())
  expect(save).toHaveBeenCalledWith({ ...defaults, runner: 'proton', prefixRoot: '/new prefixes', protonRoot: '/tools', proton: proton.path })
})
