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

const versionText = (version) => String(version ?? '').trim().replace(/^v/i, '')

// Normalize GitHub metadata before rendering. Only known release tags may
// supply a version; outbound links are built locally from that version.
export function appReleaseCards(releases) {
  if (!Array.isArray(releases)) throw new Error('Release history is unavailable.')
  return releases.flatMap((release) => {
    const version = versionText(release?.tag_name)
    const parsed = parseVersion(version)
    if (!parsed || release.draft || !release.published_at) return []
    const channel = changelogChannel(version)
    if (Boolean(release.prerelease) !== (channel === 'nightly')) return []
    // Asset presence is a UI hint only; the main process independently
    // re-fetches this exact release and verifies its signed archive.
    const archive='Atlas-'+version+'-windows-x64.zip'
    const stagedWindowsPackage=Array.isArray(release.assets)&&[archive,archive+'.staged.json',archive+'.staged.sig'].every(name=>
      release.assets?.some(asset=>asset.name===name&&asset.state==='uploaded'&&Number.isSafeInteger(asset.size)&&asset.size>0))
    const title = String(release.name ?? '').trim()
    const dated = new Date(release.published_at)
    if (!Number.isFinite(dated.getTime())) return []
    return [{
      version, channel, dated, stagedWindowsPackage,
      title: title && !/^(?:atlas(?: nightly)?\s+)?v?\d+\.\d+\.\d+(?:-nightly\.\d+)?$/i.test(title) ? title : '',
      entries: String(release.body ?? '').slice(0, 16000).split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !/^#{1,6}\s+what[’']s new\s*$/i.test(line) && !/^(?:\*\*)?full changelog\b/i.test(line) && !/^automated nightly build from [a-f0-9]+\.?$/i.test(line)),
    }]
  }).sort((a, b) => b.dated - a.dated || compareVersion(parseVersion(b.version), parseVersion(a.version)))
}

// Mirror the restrictive selection policy for clear disabled card reasons.
// These labels cannot authorize installation; only the main-side check can.
export function releaseInstallReason(release,context) {
  if(!context?.supported)return context?.reason||'Exact-version installation is unavailable.'
  const installed=parseVersion(context.currentVersion), target=parseVersion(release.version), baseline=parseVersion(context.baseline)
  if(!installed||!target||!baseline)return 'Use Check for updates for this installation.'
  if(compareVersion(target,installed)===0)return 'This release is already installed.'
  if(release.channel!==context.branch||changelogChannel(context.currentVersion)!==context.branch)return 'Use the normal update channel switch for this release.'
  if(compareVersion(target,installed)<0||compareVersion(target,baseline)<=0)return 'Downgrade unavailable: older database compatibility is not verified.'
  if(!release.stagedWindowsPackage)return 'No complete signed Windows package is listed for this release.'
  return null
}

// Update notes cover the exact offered channel and version range, never releases
// newer than the installer currently offered by the updater.
export function filterReleaseCards(cards, { channel = 'all', installed, target, fromInstalled = false } = {}) {
  const since = parseVersion(installed)
  const until = parseVersion(target)
  const selected = until ? changelogChannel(target) : channel
  return cards.filter((card) => {
    const version = parseVersion(card.version)
    if (selected !== 'all' && card.channel !== selected) return false
    if ((until || fromInstalled) && since) {
      const delta = compareVersion(version, since)
      if (delta < (until ? 1 : 0)) return false
    }
    return !until || compareVersion(version, until) <= 0
  })
}

// Reuse the public repository's release notes without holding a GitHub token
// or taking a URL from the release payload.
export async function fetchAppReleaseCards(signal) {
  if (!APP_REPO_OWNER || !APP_REPO_NAME) throw new Error('Release history is unavailable.')
  const url = `https://api.github.com/repos/${APP_REPO_OWNER}/${APP_REPO_NAME}/releases?per_page=50`
  const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error' })
  if (!response.ok) throw new Error('Release history could not be loaded.')
  const cards = appReleaseCards(await response.json())
  if (!cards.length) throw new Error('No published releases were found.')
  return cards
}
