// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import Accounts from '../src/components/settings/Accounts.jsx'

afterEach(() => {
  cleanup()
  delete window.electronAPI
})

it('shows the code field only after the site requests it, verifies once, then allows saving', async () => {
  const verifyAccount = vi.fn(async () => ({
    ok: false, code: 'TWO_FACTOR_REQUIRED', challengeId: 'fixture', error: 'Enter your verification code.',
  }))
  const verifyAccountTwoStep = vi.fn(async () => ({ ok: true }))
  const cancelAccountTwoStep = vi.fn(async () => ({ ok: true }))
  window.electronAPI = {
    listAccounts: async () => [],
    getLcUserTier: async () => ({ tier: null }),
    lcApiKeyStatus: async () => ({ hasKey: false }),
    steamStatus: async () => ({ connected: false }),
    getConfig: async () => ({}),
    verifyAccount, verifyAccountTwoStep, cancelAccountTwoStep,
  }
  await act(async () => { render(<Accounts />) })
  const card = screen.getByText('F95Zone', { exact: true }).closest('section')
  const connect = card ? within(card).getByRole('button', { name: 'Connect' }) : screen.getAllByRole('button', { name: 'Connect' })[0]
  fireEvent.click(connect)
  expect(screen.queryByLabelText('Verification code')).toBeNull()
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'fixture' } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Verify', exact: true })) })
  expect(screen.queryByLabelText('Password')).toBeNull()
  fireEvent.change(screen.getByLabelText('Verification code'), { target: { value: '013579' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Verify code' })) })
  expect(verifyAccountTwoStep).toHaveBeenCalledWith({ site: 'f95', challengeId: 'fixture', code: '013579' })
  expect(screen.getByRole('button', { name: 'Add account' }).disabled).toBe(false)
  expect(screen.queryByLabelText('Verification code')).toBeNull()
})
