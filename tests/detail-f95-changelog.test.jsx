// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import InfoPanel from '../src/components/detail/page/InfoPanel.jsx'

afterEach(() => { cleanup(); delete window.electronAPI })

test('About displays saved history offline and keeps it after an explicit failed refresh', async () => {
  window.electronAPI = {
    getCachedF95Changelog: vi.fn(async () => ({ changelog: 'Fixed saves', version: 'v2' })),
    updateLinksGet: vi.fn(async () => ({ ok: false, code: 'RATE_LIMITED', error: 'Try again later.' })),
  }
  render(<InfoPanel game={{ title: 'Example', f95_id: 123, changelog: 'Old catalog history' }} />)
  expect(await screen.findByText('Fixed saves')).toBeTruthy()
  expect(window.electronAPI.updateLinksGet).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Refresh from F95zone' }))
  expect((await screen.findByRole('status')).textContent).toBe('Try again later.')
  expect(screen.getByText('Fixed saves')).toBeTruthy()
})
