'use strict'

const { GitHubProvider } = require('electron-updater/out/providers/GitHubProvider')
const { parseUpdateInfo } = require('electron-updater/out/providers/Provider')
const { CancellationToken, HttpError, newError } = require(require.resolve('builder-util-runtime', { paths: [require.resolve('electron-updater')] }))
const semver = require('semver')

function releaseVersion(tag, channel) {
  if (typeof tag !== 'string' || !/^v\d+\.\d+\.\d+(?:-nightly\.\d+)?$/.test(tag)) return null
  const version = semver.valid(tag)
  if (!version || (channel === 'nightly') !== (semver.prerelease(version)?.[0] === 'nightly')) return null
  return version
}

function readyReleases(releases, channel, baseline, manifest, platform) {
  return releases.filter(release => {
    const version = releaseVersion(release.tag_name, channel)
    const assets = new Set((Array.isArray(release.assets) ? release.assets : []).filter(asset => asset.state === 'uploaded').map(asset => asset.name))
    const zip = 'Atlas-' + version + '-windows-x64.zip'
    return release.draft === false && release.prerelease === (channel === 'nightly') &&
      version && semver.gt(version, baseline) && assets.has(manifest) &&
      (platform !== 'win32' || (assets.has(zip) && assets.has(zip + '.sha256')))
  }).sort((a, b) => semver.rcompare(a.tag_name, b.tag_name))
}

// electron-updater's public custom provider hook. Keep its GitHub provider,
// download/hash validation and tagged URL resolution; only handle missing OS
// metadata when a platform has not finished publishing yet.
class PlatformUpdateProvider extends GitHubProvider {
  constructor(options, updater, runtimeOptions) {
    super(options, updater, runtimeOptions)
    // The upstream GitHub provider directly calls executor.request for its
    // channel manifests (not httpRequest) and retries latest.yml on ANY
    // failure. Capture non-404 errors on this instance only, preserving
    // network/rate-limit failures instead of treating them as missing files.
    const executor = this.executor
    this.executor = Object.create(executor)
    this.executor.request = async (request, ...args) => {
      try {
        return await executor.request(request, ...args)
      } catch (error) {
        if (request.path?.startsWith(this.basePath + '/download/') && request.path.split('?')[0].endsWith('.yml') &&
            !(error instanceof HttpError && error.statusCode === 404)) {
          this.manifestRequestError = error
        }
        throw error
      }
    }
  }

  assertChannel() {
    if (this.updater.channel !== this.options.channel) throw newError('Update channel changed during check', 'ERR_UPDATER_CHANNEL_CHANGED')
  }

  validateInfo(info, tag, channel) {
    if (!info || !releaseVersion(tag, channel) || releaseVersion(tag, channel) !== info.version) {
      throw newError('Update metadata does not match the release tag and channel', 'ERR_UPDATER_INVALID_UPDATE_INFO')
    }
    return info
  }

  async getLatestVersion() {
    const channel = this.options.channel
    const baseline = String(this.updater.currentVersion)
    this.manifestRequestError = null
    try {
      const info = await super.getLatestVersion()
      this.assertChannel()
      if (this.manifestRequestError) throw this.manifestRequestError
      return this.validateInfo(info, info.tag, channel)
    } catch (error) {
      this.assertChannel()
      if (this.manifestRequestError) throw this.manifestRequestError
      if (error.code !== 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') throw error
    }

    const manifest = this.getCustomChannelName(channel) + '.yml'
    const token = new CancellationToken()
    // Use official release asset metadata, only after a real manifest 404.
    // ponytail: one recent page (up to 100 releases); if none is ready,
    // report pending rather than querying the entire release history.
    const apiUrl = new URL(this.computeGithubBasePath('/repos' + this.basePath + '?per_page=100'), this.baseApiUrl)
    const releases = JSON.parse(await this.httpRequest(apiUrl, { accept: 'application/vnd.github+json', 'cache-control': 'no-cache' }, token))
    this.assertChannel()
    if (!Array.isArray(releases)) throw newError('Invalid GitHub releases response', 'ERR_UPDATER_INVALID_RELEASE_FEED')
    const candidate = readyReleases(releases, channel, baseline, manifest, this.runtimeOptions.platform)[0]
    if (!candidate) throw newError('Current platform update manifest has not been published', 'UPDATE_PACKAGE_NOT_READY')

    const url = new URL(this.getBaseDownloadPath(candidate.tag_name, manifest), this.baseUrl)
    const info = this.validateInfo(parseUpdateInfo(await this.httpRequest(url, { 'cache-control': 'no-cache' }, token), manifest, url), candidate.tag_name, channel)
    this.assertChannel()
    // Fall back only to uploads belonging to this release. Disallow paths,
    // foreign hosts, package indirection, and metadata for another version.
    const assets = new Set(candidate.assets.filter(asset => asset.state === 'uploaded').map(asset => asset.name))
    if (info.packages || !Array.isArray(info.files) || !info.files.length ||
      !info.files.every(file => typeof file.url === 'string' && /^[A-Za-z0-9_.-]+$/.test(file.url) &&
        assets.has(file.url) && typeof file.sha512 === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(file.sha512)) ||
      !info.files.some(file => file.url === info.path && file.sha512 === info.sha512) ||
      !info.files.some(file => this.runtimeOptions.platform === 'linux' ? file.url.endsWith('.AppImage') : file.url.endsWith('.exe'))) {
      throw newError('Update manifest references unexpected release assets', 'ERR_UPDATER_INVALID_UPDATE_INFO')
    }
    // Reuse the inherited resolver and actual updater's SHA-512 verification.
    return { ...info, tag: candidate.tag_name, releaseName: candidate.name || candidate.tag_name, releaseNotes: candidate.body || '' }
  }
}

module.exports = { PlatformUpdateProvider }
