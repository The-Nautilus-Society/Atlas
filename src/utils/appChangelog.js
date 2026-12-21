import { APP_REPO_OWNER, APP_REPO_NAME } from './appRepo.js'

const parseVersion = (value) => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-nightly\.(\d+))?$/i.exec(String(value ?? '').trim())
  return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? Infinity : Number(match[4])] : null
}

export const changelogChannel = (version) => parseVersion(version)?.[3] < Infinity ? 'nightly' : 'stable'

// Each section retains entries independently; Nightly's Unreleased section
// accumulates across builds, so its entries must be compared, not shown wholesale.
export function parseAppChangelog(markdown) {
  return String(markdown ?? '').split(/^## /m).slice(1).map((section) => {
    const [title, ...lines] = section.trim().split(/\r?\n/)
    const entries = lines.join('\n').trim().split(/\n(?=[-*] |#{3,} )|\n[ \t]*\n/).map((entry) => entry.trim()).filter(Boolean)
    return { title: title.trim(), entries }
  }).filter(({ entries }) => entries.length)
}

function compareVersion(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] < b[i]) return -1
    if (a[i] > b[i]) return 1
  }
  return 0
}

export function newerChangelogEntries(current, target, installedVersion, targetVersion) {
  const installed = parseVersion(installedVersion)
  const offered = parseVersion(targetVersion)
  if (!installed || !offered || compareVersion(offered, installed) <= 0) return []

  const before = new Set(parseAppChangelog(current).flatMap(({ entries }) => entries))
  return parseAppChangelog(target).flatMap(({ title, entries }) => {
    const version = parseVersion(title.replace(/\s+.*$/, ''))
    if (version && (compareVersion(version, installed) <= 0 || compareVersion(version, offered) > 0)) return []
    if (!version && title.toLowerCase() !== 'unreleased') return []
    const added = entries.filter((entry) => !before.has(entry))
    return added.length ? [{ title: version ? title : `Changes in ${targetVersion}`, entries: added }] : []
  })
}

// Only fetch history from immutable release tags in Atlas's configured repo.
// Neither the updater nor the changelog body can choose a different host/path.
export async function fetchReleaseChangelog(version, signal) {
  if (!parseVersion(version) || !APP_REPO_OWNER || !APP_REPO_NAME) throw new Error('Release version is unavailable.')
  const tag = 'v' + String(version).trim().replace(/^v/i, '')
  const filename = changelogChannel(version) === 'nightly' ? 'NIGHTLY.CHANGELOG.md' : 'CHANGELOG.md'
  const url = `https://raw.githubusercontent.com/${APP_REPO_OWNER}/${APP_REPO_NAME}/${tag}/${filename}`
  const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error' })
  if (!response.ok) throw new Error('The release changelog could not be loaded.')
  return response.text()
}
