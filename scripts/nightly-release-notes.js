'use strict'

const { execFileSync } = require('node:child_process')
const { readFileSync } = require('node:fs')

const changelog = 'NIGHTLY.CHANGELOG.md'
const tagPattern = /^v\d+\.\d+\.\d+-nightly\.(\d+)$/
const [tag, releasesFile] = process.argv.slice(2)
if (!tagPattern.test(tag || '') || !releasesFile) {
  throw new Error('Usage: node scripts/nightly-release-notes.js <nightly-tag> <releases.json>')
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

function isAncestor(candidate) {
  try {
    // A release can outlive its tag. Skip it without blocking the next build.
    git('show-ref', '--verify', 'refs/tags/' + candidate)
  } catch (error) {
    if (error.status === 128 || error.status === 1) return false
    throw error
  }
  try {
    git('merge-base', '--is-ancestor', candidate, 'HEAD')
    return true
  } catch (error) {
    if (error.status === 1) return false
    throw error
  }
}

function entries(markdown) {
  const result = []
  let section = ''
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^##\s+(.+)$/.exec(line)
    if (heading) section = heading[1].trim()
    else if (/^[-*] /.test(line)) result.push({ section, text: line.slice(2).trim() })
    else if (/^ {2,}\S/.test(line) && result.at(-1)?.section === section) {
      result.at(-1).text += ' ' + line.trim()
    }
  }
  return result
}

const runNumber = (name) => Number(tagPattern.exec(name)?.[1])
const previous = JSON.parse(readFileSync(releasesFile, 'utf8'))
  .filter((release) => release.isPrerelease && !release.isDraft && runNumber(release.tagName) < runNumber(tag))
  .sort((a, b) => runNumber(b.tagName) - runNumber(a.tagName))
  .find((release) => isAncestor(release.tagName))?.tagName

const current = entries(readFileSync(changelog, 'utf8'))
const old = previous && git('ls-tree', '--name-only', previous, '--', changelog)
  ? entries(git('show', previous + ':' + changelog))
  : []
const known = new Set(old.map(({ text }) => text))
const notes = new Map()
for (const { section, text } of current) {
  if (known.has(text) || (section !== tag.slice(1) && !(previous && section === 'Unreleased'))) continue
  // Exclude history; on the first publishing run without an older tag, cumulative
  // Unreleased bullets cannot be attributed to this build.
  notes.set(text, '- ' + text)
}

console.log('## What’s new\n')
if (notes.size) {
  console.log([...notes.values()].join('\n'))
} else {
  // Report real subjects only, without merge noise or a repeated changelog.
  const commits = git('log', '--no-merges', '-n', previous ? '12' : '1', '--format=%s', previous ? previous + '..HEAD' : 'HEAD')
  if (commits) {
    console.log(commits.split('\n').map((subject) => '- ' + subject.replace(/[&<>]/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;'
    })[char]).replace(/[@`]/g, '\\$&')).join('\n'))
  } else {
    console.log('No new release notes for this build.')
  }
}
