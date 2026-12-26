// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import ImporterSourceMenu from '../src/components/importer/ImporterSourceMenu.jsx'

describe('ImporterSourceMenu placement', () => {
  it('opens above the sidebar Add button and passes the selected GOG source to the importer', () => {
    const onSelect = vi.fn()
    render(
      <ImporterSourceMenu placement="sidebar" onSelect={onSelect}>
        {({ toggle, buttonProps }) => (
          <button type="button" onClick={toggle} {...buttonProps}>Add</button>
        )}
      </ImporterSourceMenu>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Choose import source' }))
    const menu = screen.getByRole('menu')
    // jsdom cannot paint the menu, so pin the class that decides which edge it grows from.
    expect(menu.className).toContain('bottom-0')
    expect(menu.className).not.toContain('top-0')

    fireEvent.click(screen.getByRole('menuitem', { name: /GOG Library/ }))
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('gog')
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
