import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it('generates release notes from the real tag comparison entry point', () => {
  const fixture = fileURLToPath(new URL('../scripts/check-nightly-release-notes.js', import.meta.url))
  expect(execFileSync(process.execPath, [fixture], { encoding: 'utf8' })).toMatch(/Nightly release notes checks passed/)
})
