// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import LibraryBackup from '../src/components/settings/LibraryBackup.jsx'

afterEach(() => { cleanup(); delete window.electronAPI })
it('shows history and only offers a cold command; never restarts or starts a live backup', async () => {
  const copy = vi.fn(async () => ({ success: true }))
  window.electronAPI = {
    getLibraryBackups: vi.fn(async () => ({ success: true, folder: '/test/backups', command: "'/test/Atlas' --atlas-library-backup", archives: [{ name: 'example.7z', version: '1.0', createdAt: '2026-12-27T08:00:00Z', bytes: 10_000 }] })),
    copyLibraryBackupCommand: copy,
  }
  render(<LibraryBackup />)
  await screen.findByText('/test/backups')
  expect(screen.getByText('Backup history (1)')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Backup now (restart required)' }))
  expect(screen.getByText(/Finish any imports/)).toBeTruthy()
  expect(copy).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Copy backup command' }))
  await screen.findByText(/Backup command copied/)
  expect(copy).toHaveBeenCalledTimes(1)
})
it('reports restore stage, cancellation, and verification errors without implying activation', async () => {
  const restore = vi.fn().mockResolvedValueOnce({ success: true, canceled: true })
    .mockResolvedValueOnce({ success: false, error: 'Archive checksum failed' })
    .mockResolvedValueOnce({ success: true, restorePending: true, manifest: { version: '1.0', createdAt: '2026-12-27T08:00:00Z' } })
  window.electronAPI = {
    getLibraryBackups: async () => ({ success: true, folder: '/test/backups', command: 'Atlas --atlas-library-backup', archives: [] }),
    prepareLibraryRestore: restore,
  }
  render(<LibraryBackup />)
  await screen.findByText('/test/backups')
  const button = screen.getByRole('button', { name: 'Restore database from archive…' })
  fireEvent.click(button)
  await waitFor(() => expect(button.disabled).toBe(false))
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.click(button)
  await screen.findByRole('alert')
  expect(screen.getByText('Archive checksum failed')).toBeTruthy()
  fireEvent.click(button)
  await screen.findByRole('status')
  expect(screen.getByRole('status').textContent).toContain('Your current database has not been replaced yet')
})

it('schedules and cancels a backup for next startup without restarting the current app', async () => {
  const schedule = vi.fn(async () => ({ success: true, pending: true }))
  const cancel = vi.fn(async () => ({ success: true, pending: false }))
  window.electronAPI = {
    getLibraryBackups: async () => ({ success: true, folder: '/test/backups', command: 'Atlas --atlas-library-backup', archives: [] }),
    requestLibraryBackup: schedule,
    cancelLibraryBackupRequest: cancel,
  }
  render(<LibraryBackup />)
  await screen.findByText('/test/backups')
  fireEvent.click(screen.getByRole('button', { name: 'Backup now (restart required)' }))
  expect(schedule).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Schedule backup on next start' }))
  await screen.findByText(/Backup pending for the next startup/)
  expect(schedule).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('button', { name: 'Backup now (restart required)' }).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel pending backup' }))
  await screen.findByText('Pending backup canceled.')
  expect(cancel).toHaveBeenCalledTimes(1)
})
