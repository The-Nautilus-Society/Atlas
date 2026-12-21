'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const cwd = mkdtempSync(join(tmpdir(), 'atlas-release-notes-test-'))
const run = (command, ...args) => execFileSync(command, args, { cwd, encoding: 'utf8' })
const git = (...args) => run('git', ...args)
const file = (name, value) => writeFileSync(join(cwd, name), value)
const notes = (tag) => run(process.execPath, join(__dirname, 'nightly-release-notes.js'), tag, 'releases.json')
const published = (tagName) => ({ tagName, isDraft: false, isPrerelease: true })
const save = (markdown, subject) => {
  file('NIGHTLY.CHANGELOG.md', markdown)
  git('add', 'NIGHTLY.CHANGELOG.md')
  git('commit', '-qm', subject)
}
try {
  git('init', '-q')
  git('config', 'user.name', 'Atlas test')
  git('config', 'user.email', 'atlas@example.test')
  save('## Unreleased\n\n- Already published.\n', 'Old change')
  git('tag', 'v0.9.18-nightly.535')
  save('## Unreleased\r\n\r\n- Already published.\r\n- Save the default sort for Favorites.\r\n  Sorting direction is remembered too.\r\n\r\n## 0.9.18-nightly.534\r\n\r\n- Historical note.\r\n', 'Remember Favorites sorting')
  git('tag', 'v0.9.18-nightly.536')
  file('releases.json', JSON.stringify([
    { ...published('v0.9.18-nightly.536'), isDraft: true },
    { ...published('v0.9.18-nightly.535'), isPrerelease: false },
    published('v0.9.18-nightly.535'),
    published('v0.9.18-nightly.534')
  ]))
  const result = notes('v0.9.18-nightly.537')
  assert.match(result, /Save the default sort for Favorites\. Sorting direction is remembered too\./)
  assert.doesNotMatch(result, /Already published|Historical note|Remember Favorites sorting/)

  file('releases.json', JSON.stringify([published('v0.9.18-nightly.536')]))
  assert.match(notes('v0.9.18-nightly.537'), /No new release notes/)
  file('empty', '')
  git('add', 'empty')
  git('commit', '-qm', 'Fix broken download preview')
  assert.match(notes('v0.9.18-nightly.537'), /Fix broken download preview/)

  file('releases.json', '[]')
  assert.match(notes('v0.9.18-nightly.537'), /Fix broken download preview/)
  assert.doesNotMatch(notes('v0.9.18-nightly.537'), /Already published|Save the default sort/)
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
console.log('Nightly release notes checks passed')
