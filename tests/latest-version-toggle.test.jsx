// @vitest-environment jsdom
import { test, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import fs from 'fs'
import path from 'path'

import LatestVersionToggle from '../src/components/detail/page/LatestVersionToggle.jsx'

// #197: the Library's Update / Import panel parsed the version out of the file
// name, while Browse installs used the catalog's latest version string. The
// toggle lets a Library update use that string too.

afterEach(cleanup)

test('shows the latest version and reports it when ticked', () => {
  const onChange = vi.fn()
  render(<LatestVersionToggle latestVersion=" 0.12.1 " checked={false} onChange={onChange} />)
  const box = screen.getByLabelText('Use latest version (0.12.1)')
  fireEvent.click(box)
  expect(onChange).toHaveBeenCalledWith(true, '0.12.1')
})

test('renders nothing when the title has no latest version', () => {
  const { container } = render(<LatestVersionToggle latestVersion="" checked={false} onChange={() => {}} />)
  expect(container.innerHTML).toBe('')
})

// GameDetailPage is too large to mount here, so pin the wiring that makes the
// checkbox matter: the import uses the latest string when ticked, and the
// typed field cannot silently override it.
test('GameDetailPage files a ticked import under the latest version', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'detail', 'GameDetailPage.jsx'), 'utf8')
  expect(src).toContain('<LatestVersionToggle')
  expect(src).toMatch(/const version = String\(localUseLatestVersion && latestVersionString\s*\?\s*latestVersionString/)
  expect(src).toMatch(/disabled=\{localImportBusy \|\| catalogImportBusy \|\| \(importPanelMode === 'local' && localUseLatestVersion\)\}/)
})
