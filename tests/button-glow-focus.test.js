import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

// #228: with button glow on, the Settings and Updates buttons kept glowing
// after the Settings window closed or the job finished. Clicking a button
// focuses it, the focus survives the other window opening and closing, and
// `.btn-glow:focus` painted the glow for as long as it lasted. The glow now
// follows :focus-visible, which Chromium sets for keyboard focus only, so tab
// navigation still shows it and a mouse click does not leave it behind.

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'assets', 'css', 'main.css'), 'utf8')

test('button glow is not painted for mouse focus', () => {
  expect(css).not.toMatch(/\.btn-glow:focus\s*,/)
  expect(css).toMatch(/\.btn-glow:focus-visible\s*,/)
})
