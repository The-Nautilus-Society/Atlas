// @vitest-environment jsdom
import { test, expect, vi } from 'vitest'
import { render, fireEvent, screen, cleanup } from '@testing-library/react'
import ConfirmModal from '../src/components/ui/ConfirmModal.jsx'

test('artwork folder removal is opt-in and resets after closing the prompt', () => {
  const confirm = vi.fn()
  const props = { title: 'Remove title', onConfirm: confirm, checkboxLabel: 'Also remove artwork' }
  const { rerender } = render(<ConfirmModal {...props} open />)
  expect(screen.getByRole('checkbox').checked).toBe(false)
  fireEvent.click(screen.getByText('Confirm'))
  expect(confirm).toHaveBeenLastCalledWith(false)
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(screen.getByText('Confirm'))
  expect(confirm).toHaveBeenLastCalledWith(true)
  rerender(<ConfirmModal {...props} open={false} />)
  rerender(<ConfirmModal {...props} open />)
  expect(screen.getByRole('checkbox').checked).toBe(false)
  cleanup()
})
