'use strict'

const semver = require('semver')
const { OFFICIAL_VERSION, runtimeChannel } = require('./stagedWindowsUpdate')

// The signed updater has a forward-only activation contract; no published
// manifest declares backwards-compatible database schemas. Keep that guard
// rather than treating a valid older signature as permission to downgrade.
function selectedReleaseReason(context, version) {
  if (!context.supported) return context.reason || 'Exact-version installation is unavailable.'
  if (typeof version !== 'string' || !OFFICIAL_VERSION.test(version) || !semver.valid(version)) return 'Not an official Atlas release.'
  if (!OFFICIAL_VERSION.test(context.currentVersion) || !semver.valid(context.currentVersion)) return 'Use the normal updater to leave a test build.'
  if (version === context.currentVersion) return 'This release is already installed.'
  if (runtimeChannel(version) !== context.branch || runtimeChannel(context.currentVersion) !== context.branch) return 'Use the normal update channel switch for releases on another channel.'
  if (!semver.valid(context.baseline) || !OFFICIAL_VERSION.test(context.baseline) ||
      (context.baseline !== '0.0.0' && runtimeChannel(context.baseline) !== context.branch)) return 'The installed update baseline is not available.'
  if (!semver.gt(version,context.currentVersion) || !semver.gt(version,context.baseline)) return 'Downgrades are disabled because older database compatibility is not verified.'
  return null
}

// A note-only archived release may have a tag but no complete signed package.
// Never take an asset URL from release metadata; only the fixed asset names.
function hasStagedWindowsAssets(release,version) {
  const base='Atlas-'+version+'-windows-x64.zip'
  if (!Array.isArray(release?.assets)) return false
  const required=[[base,4*1024**3],[base+'.staged.json',8*1024**2],[base+'.staged.sig',64]]
  return required.every(([name,max])=>{
    const matches=release.assets.filter(asset=>asset?.name===name)
    return matches.length===1&&matches.every(asset=>asset.state==='uploaded'&&Number.isSafeInteger(asset.size)&&
      asset.size>0&&asset.size<=max&&(name!==base+'.staged.sig'||asset.size===64))
  })
}

// Independently retrieve the exact published tag from the configured repo.
// The renderer's history is only a presentation hint, not authorization.
async function verifyOfficialRelease({repoUrl,version,branch,fetch=globalThis.fetch,signal}) {
  const repo=/^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.exec(repoUrl||'')
  if (!repo || typeof version!=='string' || !OFFICIAL_VERSION.test(version) || !semver.valid(version) || runtimeChannel(version)!==branch) throw Error('Invalid official release selection')
  const response=await fetch('https://api.github.com/repos/'+repo[1]+'/releases/tags/v'+version,{
    signal,redirect:'error',credentials:'omit',headers:{'User-Agent':'Atlas Windows updater','Accept':'application/vnd.github+json'}
  })
  if(!response.ok||!response.body)throw Error('Could not verify this published release ('+response.status+').')
  const chunks=[]; let size=0
  for await(const chunk of response.body){
    signal?.throwIfAborted()
    size+=chunk.length
    if(size>2*1024**2)throw Error('Release metadata exceeds size limit')
    chunks.push(Buffer.from(chunk))
  }
  const release=JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if(release.tag_name!=='v'+version||release.draft!==false||release.prerelease!==(branch==='nightly')||
      !Number.isFinite(Date.parse(release.published_at))||!hasStagedWindowsAssets(release,version))throw Error('This release does not have a complete official Windows signed package.')
}

// Keep the exact target captured through native confirmation, staging and
// activation; ordinary latest checks may continue without replacing it.
async function installSelectedRelease({context,version,verify,confirm,stage,activate,isCurrent,preflight}) {
  const reason=selectedReleaseReason(context,version)
  if(reason)return {success:false,error:reason}
  let staged, activated=false
  try {
    preflight?.()
    await verify(version,context.branch)
    if(!isCurrent())throw Error('Update channel or installation state changed.')
    if(!await confirm(version,context))return {success:false,cancelled:true}
    if(!isCurrent())throw Error('Update channel or installation state changed.')
    preflight?.()
    staged=await stage(version,context.branch,context.baseline)
    if(staged?.version!==version||staged?.channel!==context.branch||!isCurrent())throw Error('Selected release changed during verification.')
    const result=await activate(staged,context.baseline,isCurrent)
    activated=result?.success===true
    return result
  } catch(error) { return {success:false,error:error.message} }
  finally { if(!activated)staged?.discard?.() }
}

module.exports={selectedReleaseReason,hasStagedWindowsAssets,verifyOfficialRelease,installSelectedRelease}
