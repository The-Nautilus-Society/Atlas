// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { act, screen } from '@testing-library/react'

let mountedRoot
vi.mock('react-dom/client', async importOriginal => {
  const actual = await importOriginal()
  return { ...actual, createRoot: (...args) => {
    mountedRoot = actual.createRoot(...args)
    return mountedRoot
  } }
})

afterEach(async () => {
  if (mountedRoot) await act(async () => mountedRoot.unmount())
  mountedRoot = null
  delete window.electronAPI
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

test('actual Settings window entry mounts its Interface page with the saved theme and update controls', async () => {
  document.body.innerHTML = '<div id="root"></div>'
  window.electronAPI = {
    isWindows: () => true,
    isLinux: () => false,
    getConfig: async () => ({ Appearance: { themeId: 'fixture' }, Interface: { appUpdateBranch: 'nightly' }, Search: {} }),
    getAvailableThemes: async () => [{ id: 'fixture', name: 'Fixture theme', colors: { primary: '#181a18', text: '#e0e0e0', progressForeground: '#81aa35' } }],
    listBrowsers: async () => [],
    getAppUpdateState: async () => ({ status: 'available', version: '0.9.21-nightly.589', branch: 'nightly' }),
    getNsfwStatus: async () => ({ enabled: false }),
    onWindowStateChanged: () => () => {},
  }
  const errors = vi.spyOn(console, 'error')
  await act(async () => import('../src/windows/settings.jsx'))
  expect(await screen.findByText('ATLAS SETTINGS')).toBeTruthy()
  expect(await screen.findByRole('button', { name: 'Download, back up & restart' })).toBeTruthy()
  expect(document.documentElement.style.getPropertyValue('--color-primary')).toBe('#181a18')
  expect(errors).not.toHaveBeenCalled()
})
