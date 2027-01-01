import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'

const require=createRequire(import.meta.url)
const {signedManifest}=require('../electron/update/stagedWindowsUpdate')
const root=path.dirname(fileURLToPath(import.meta.url))
const repo='The-Nautilus-Society/Atlas'
const github='https://github.com/'+repo
const api='https://api.github.com/repos/'+repo
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex')
const sha=/^[0-9a-f]{64}$/
const commit=/^[0-9a-f]{40}$/
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const releaseUrl=tag=>github+'/releases/tag/'+tag
const assetUrl=(tag,name)=>github+'/releases/download/'+tag+'/'+name
const dateLabel=date=>new Date(date).toISOString().slice(0,10)

function versionOf(tag){
  const match=/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-nightly\.(0|[1-9]\d*))?$/.exec(tag||'')
  if(!match)return null
  const numbers=match.slice(1).filter(v=>v!==undefined).map(Number)
  return numbers.every(Number.isSafeInteger)?{numbers,channel:match[4]===undefined?'stable':'nightly'}:null
}
function compareVersions(a,b){
  const x=versionOf(a.tag_name).numbers,y=versionOf(b.tag_name).numbers
  for(let i=0;i<Math.max(x.length,y.length);i++)if(x[i]!==y[i])return (y[i]??-1)-(x[i]??-1)
  return 0
}
export function publishedReleases(rows){
  return rows.filter(row=>{
    const version=versionOf(row?.tag_name)
    return version&&row.draft===false&&row.prerelease===(version.channel==='nightly')&&Number.isFinite(Date.parse(row.published_at))
  }).sort(compareVersions)
}
export function selectLatest(rows){
  const releases=publishedReleases(rows)
  return {stable:releases.find(r=>!r.prerelease),nightly:releases.find(r=>r.prerelease)}
}
// A platform is only advertised after its manifest-last publisher marker
// and every expected asset are uploaded, with a GitHub-reported SHA-256.
export function platformAssets(release){
  const version=release.tag_name.slice(1), channel=release.prerelease?'nightly':'latest'
  const zip='Atlas-'+version+'-windows-x64.zip',installer='Atlas-Setup-'+version+'.exe'
  const asset=name=>{
    const matches=(release.assets||[]).filter(a=>a.name===name)
    const a=matches[0]
    return matches.length===1&&a.state==='uploaded'&&Number.isSafeInteger(a.size)&&a.size>0&&
      /^sha256:[a-f0-9]{64}$/.test(a.digest)&&a.browser_download_url===assetUrl(release.tag_name,name)?a:null
  }
  const winNames=[installer,installer+'.blockmap',zip,zip+'.sha256',zip+'.staged.json',zip+'.staged.sig',channel+'.yml']
  const linuxNames=['Atlas-'+version+'.AppImage','atlas_'+version+'_amd64.deb','atlas-'+version+'.pacman',channel+'-linux.yml']
  const win=winNames.map(asset),linux=linuxNames.map(asset)
  return {windows:win.every(Boolean)&&win[5].size===64?win:null,linux:linux.every(Boolean)?linux:null}
}

// Verify small signing metadata against the committed public pin; enormous
// installers/archives are NOT fetched by the site builder. The signed archive
// digest and size must match the GitHub-reported immutable uploaded asset.
export async function verifyWindows(release,windows,readAsset,publicKey){
  if(!windows)return null
  const archive=windows[2],manifestAsset=windows[4],sigAsset=windows[5]
  const bytes=await readAsset(manifestAsset,8*1024*1024),signature=await readAsset(sigAsset,64)
  for(const [a,b] of [[manifestAsset,bytes],[sigAsset,signature]])
    if(b.length!==a.size||'sha256:'+sha256(b)!==a.digest)throw Error('Signed metadata asset digest mismatch')
  signedManifest({bytes,signature},publicKey,release.tag_name.slice(1),release.prerelease?'nightly':'stable')
  const parsed=JSON.parse(bytes)
  if(parsed.schema!==2||parsed.archive.name!==archive.name||parsed.archive.size!==archive.size||
     'sha256:'+parsed.archive.sha256!==archive.digest)throw Error('Signed archive differs from published asset')
  return windows
}
async function bounded(response,limit){
  if(!response.ok||!response.body)throw Error('GitHub response unavailable ('+response.status+')')
  const chunks=[];let size=0
  for await(const chunk of response.body){
    size+=chunk.length
    if(size>limit)throw Error('GitHub response exceeds expected size')
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}
async function getJson(endpoint){
  if(!endpoint.startsWith(api+'/'))throw Error('Unexpected API endpoint')
  const response=await fetch(endpoint,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(25000),
    headers:{'User-Agent':'Atlas Pages build','Accept':'application/vnd.github+json',
      ...(process.env.GITHUB_TOKEN?{Authorization:'Bearer '+process.env.GITHUB_TOKEN}:{})}})
  return JSON.parse(await bounded(response,16*1024*1024))
}
async function listReleases(){
  const releases=[]
  for(let page=1;page<=20;page++){
    const rows=await getJson(api+'/releases?per_page=100&page='+page)
    if(!Array.isArray(rows))throw Error('Invalid release listing')
    releases.push(...rows)
    if(rows.length<100)return releases
  }
  throw Error('Release listing exceeded safe page limit')
}
async function tagCommit(tag){
  if(!versionOf(tag))throw Error('Invalid release tag')
  const ref=await getJson(api+'/git/ref/tags/'+tag)
  let obj=ref.object
  if(obj?.type==='tag'&&commit.test(obj.sha))obj=(await getJson(api+'/git/tags/'+obj.sha)).object
  if(obj?.type!=='commit'||!commit.test(obj.sha))throw Error('Unverified release tag commit')
  return obj.sha
}
async function readPublishedAsset(asset,limit){
  let url=new URL(asset.browser_download_url)
  for(let i=0;i<5;i++){
    if(url.protocol!=='https:'||url.username||url.password||url.port||
      !['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(url.hostname))
      throw Error('Unexpected release asset host')
    const response=await fetch(url,{redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(25000)})
    if([301,302,303,307,308].includes(response.status)){
      const location=response.headers.get('location')
      await response.body?.cancel()
      if(!location)throw Error('Missing release asset redirect')
      url=new URL(location,url);continue
    }
    return bounded(response,limit)
  }
  throw Error('Too many release asset redirects')
}
// workflow_run may come from a signed test-origin artifact job. Only a
// completed official release whose exact tag and commit match may refresh.
export async function isReleaseRun(event,latest,resolveTag){
  const run=event?.workflow_run
  if(!run||run.conclusion!=='success'||run.head_repository?.full_name!==repo||
     !['push','workflow_dispatch'].includes(run.event)||!commit.test(run.head_sha||''))return false
  const nightly=run.name==='Atlas Nightly Prerelease'&&run.path==='.github/workflows/nightly.yml'&&run.head_branch==='nightly'
  const stable=run.name==='Atlas Release'&&run.path==='.github/workflows/main.yml'&&run.head_branch==='main'
  const release=nightly?latest.nightly:stable?latest.stable:null
  if(!release||nightly&&!release.tag_name.endsWith('-nightly.'+run.run_number))return false
  return await resolveTag(release.tag_name)===run.head_sha
}

const shots=[['library','Library gallery'],['filters','Search and filters'],['downloads','Download manager'],['detail','Title detail'],['recommendations','Recommendation weights'],['queues','Review queues'],['home','Home dashboard'],['theme-midnight','Sample Midnight'],['theme-paper','Sample Paper'],['theme','Theme controls']]
function figure(shot,version){
  return '<figure class="shot"><a href="screenshots/'+shot.file+'"><img src="screenshots/'+shot.file+'" width="'+shot.width+'" height="'+shot.height+'" alt="'+escape(shot.alt)+'" loading="'+(shot.id==='library'?'eager':'lazy')+'"></a><figcaption><strong>'+escape(shot.title)+'</strong>'+escape(shot.caption)+' · Sample library · '+escape(version)+'</figcaption></figure>'
}
export async function validateScreenshots(folder,releaseRows,resolveTag){
  const manifest=JSON.parse(await fs.readFile(path.join(folder,'manifest.json'),'utf8'))
  const release=publishedReleases(releaseRows).find(r=>r.tag_name==='v'+manifest.version)
  if(!release||manifest.sampleData!==true||manifest.sfwReviewed!==true||!commit.test(manifest.commit)||
    !Number.isFinite(Date.parse(manifest.capturedAt))||await resolveTag(release.tag_name)!==manifest.commit)
    throw Error('Screenshots require a reviewed synthetic fixture from a verified published tag')
  const platforms=platformAssets(release),platform=manifest.platform==='windows-x64'?platforms.windows:manifest.platform==='linux-x64'?platforms.linux:null
  const packageAsset=platform?.find(a=>a.name===manifest.packageAsset&&a.digest==='sha256:'+manifest.packageSha256&&
    (manifest.platform==='windows-x64'?a.name.endsWith('.zip'):a.name.endsWith('.AppImage')))
  if(!packageAsset)throw Error('Screenshot package does not match a complete published platform')
  if(!Array.isArray(manifest.screenshots)||manifest.screenshots.length!==shots.length)throw Error('Missing reviewed screenshot tour')
  const checked=[]
  for(const [id,title] of shots){
    const found=manifest.screenshots.filter(shot=>shot.id===id)
    const shot=found[0]
    if(found.length!==1||shot.file!==id+'.png'||!sha.test(shot.sha256)||typeof shot.alt!=='string'||!shot.alt.trim()||
      typeof shot.caption!=='string'||!shot.caption.trim()||shot.alt.length>240||shot.caption.length>240)throw Error('Invalid screenshot entry: '+id)
    const file=path.join(folder,shot.file),stat=await fs.lstat(file)
    if(!stat.isFile()||stat.size>10*1024*1024)throw Error('Invalid screenshot file: '+id)
    const bytes=await fs.readFile(file)
    if(bytes.length<24||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||
      bytes.subarray(12,16).toString()!=='IHDR'||bytes.readUInt32BE(16)!==shot.width||bytes.readUInt32BE(20)!==shot.height||
      !Number.isInteger(shot.width)||!Number.isInteger(shot.height)||shot.width<1000||shot.height<700||
      shot.width>3840||shot.height>2160||sha256(bytes)!==shot.sha256)throw Error('Screenshot format, dimensions or digest differ: '+id)
    checked.push({...shot,title,bytes})
  }
  return {version:manifest.version,shots:checked,commit:manifest.commit,platform:manifest.platform}
}
const link=(asset,label,klass='button secondary')=>'<a class="'+klass+'" href="'+escape(asset.browser_download_url)+'">'+escape(label)+'</a>'
function releaseCard(release,platforms){
  const nightly=release.prerelease
  let windows='<p>Windows package not yet confirmed complete. Check the official release page.</p>'
  if(platforms.windows){
    const [installer,,zip,checksum,manifest,signature]=platforms.windows
    windows='<div class="actions">'+link(installer,'Windows installer','button primary')+link(zip,'Portable ZIP')+
      '</div><div class="verify">'+link(checksum,'ZIP checksum','text-link')+link(manifest,'Signed manifest','text-link')+link(signature,'Signature','text-link')+'</div>'
  }
  let linux='<p>Linux packages not yet confirmed complete. Check the official release page.</p>'
  if(platforms.linux)linux='<div class="actions">'+platforms.linux.slice(0,3).map((a,i)=>link(a,['AppImage','DEB','Pacman'][i])).join('')+'</div>'
  return '<article class="release-card"><span class="badge '+(nightly?'nightly':'')+'">'+(nightly?'NIGHTLY':'STABLE')+'</span><h3>'+escape(release.tag_name)+'</h3>'+
    '<p class="meta">Published '+dateLabel(release.published_at)+' · '+(nightly?'Prerelease':'Stable release')+'</p>'+
    '<div class="platform"><h4>Windows x64</h4>'+windows+'</div><div class="platform"><h4>Linux x64</h4>'+linux+'</div>'+
    '<div class="platform"><a href="'+releaseUrl(release.tag_name)+'">Full release notes and assets ↗</a></div></article>'
}
export async function buildSite({out,releases,resolveTag,readAsset,publicKey,preview=false,screenshotDir=path.join(root,'screenshots')}){
  const latest=selectLatest(releases)
  if(!latest.stable||!latest.nightly)throw Error('Both published release channels must be verified')
  const channels=[]
  for(const release of [latest.stable,latest.nightly]){
    if(!commit.test(await resolveTag(release.tag_name)))throw Error('Published tag is not verified')
    const platforms=platformAssets(release)
    if(platforms.windows)platforms.windows=await verifyWindows(release,platforms.windows,readAsset,publicKey)
    if(!platforms.windows&&!platforms.linux)throw Error('No complete published platform for '+release.tag_name)
    channels.push({release,platforms})
  }
  let gallery
  if(!preview){
    gallery=await validateScreenshots(screenshotDir,releases,resolveTag)
    // For an older approved screenshot version, still verify the Windows pin
    // before advertising its provenance, even if it is not the newest release.
    const shotRelease=publishedReleases(releases).find(r=>r.tag_name==='v'+gallery.version)
    if(gallery.platform==='windows-x64')await verifyWindows(shotRelease,platformAssets(shotRelease).windows,readAsset,publicKey)
  }
  const logo='<img src="atlas.svg" width="88" height="88" alt=""><p>Native sample screenshots are pending review. No fabricated application images are used.</p>'
  const hero=gallery?figure(gallery.shots[0],gallery.version):'<div class="pending">'+logo+'</div>'
  const tour=gallery?'<div class="shots">'+gallery.shots.slice(1).filter(shot=>!shot.id.startsWith('theme')).map(shot=>figure(shot,gallery.version)).join('')+'</div><p class="tour-note">Captured from Atlas '+escape(gallery.version)+' · '+escape(gallery.platform)+' · Synthetic sample library</p>':'<p class="notice">Screenshot capture is pending. This offline preview cannot be deployed as the public showcase.</p>'
  const strip='<div class="release-strip"><div class="wrap release-inner">'+channels.map(({release})=>
    '<div><span class="badge '+(release.prerelease?'nightly':'')+'">'+(release.prerelease?'NIGHTLY':'STABLE')+'</span><a href="'+releaseUrl(release.tag_name)+'">'+escape(release.tag_name)+'</a></div>').join('')+
    '<p class="note">Release metadata checked '+new Date().toISOString().slice(0,10)+' UTC'+(preview?' · Offline fixture preview':'')+'</p></div></div>'
  const html=(await fs.readFile(path.join(root,'index.html'),'utf8')).replace('<!-- HERO_SCREENSHOT -->',hero)
    .replace('<!-- THEME_SCREENSHOTS -->',gallery?'<div class="theme-shots">'+gallery.shots.filter(shot=>shot.id.startsWith('theme')).map(shot=>figure(shot,gallery.version)).join('')+'</div>':'<p class="notice">Native theme examples pending review.</p>')
    .replace('<!-- RELEASE_STRIP -->',strip).replace('<!-- TOUR_SCREENSHOTS -->',tour)
    .replace('<!-- DOWNLOADS -->','<div class="downloads-grid">'+channels.map(({release,platforms})=>releaseCard(release,platforms)).join('')+'</div>')
  await fs.mkdir(out)
  await fs.writeFile(path.join(out,'index.html'),html)
  await fs.copyFile(path.join(root,'styles.css'),path.join(out,'styles.css'))
  await fs.copyFile(path.join(root,'../src/assets/icons/atlas_logo_mark.svg'),path.join(out,'atlas.svg'))
  await fs.writeFile(path.join(out,'.nojekyll'),'')
  if(gallery){
    await fs.mkdir(path.join(out,'screenshots'))
    for(const shot of gallery.shots)await fs.writeFile(path.join(out,'screenshots',shot.file),shot.bytes)
  }
}

async function main(){
  const args=process.argv.slice(2),out=args[0]
  if(!out||args.length>1)throw Error('Usage: node site/build.mjs OUTPUT_DIRECTORY')
  const releases=await listReleases(), latest=selectLatest(releases)
  if(process.env.GITHUB_EVENT_NAME==='workflow_run'){
    const event=JSON.parse(await fs.readFile(process.env.GITHUB_EVENT_PATH,'utf8'))
    if(!await isReleaseRun(event,latest,tagCommit)){
      await fs.appendFile(process.env.GITHUB_OUTPUT,'deploy=false\n')
      console.log('No matching newly published official release; skipping Pages build')
      return
    }
  }
  await buildSite({out,releases,resolveTag:tagCommit,readAsset:readPublishedAsset,publicKey:await fs.readFile(path.join(root,'../build/atlas-windows-update-public.pem'))})
  if(process.env.GITHUB_OUTPUT)await fs.appendFile(process.env.GITHUB_OUTPUT,'deploy=true\n')
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{
  console.error('Atlas Pages build stopped:',error.message);process.exitCode=1
})
