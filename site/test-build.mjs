import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { buildSite, isReleaseRun, platformAssets, selectLatest, verifyWindows, validateScreenshots } from './build.mjs'

const repo='The-Nautilus-Society/Atlas',repoUrl='https://github.com/'+repo
const digest=bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex')
const {publicKey,privateKey}=generateKeyPairSync('ed25519')
const contents=new Map()
const commit='a'.repeat(40)
const fixture=(tag,nightly=false)=>{
  const version=tag.slice(1),channel=nightly?'nightly':'latest',zip='Atlas-'+version+'-windows-x64.zip',exe='Atlas-Setup-'+version+'.exe'
  const asset=(name,bytes)=>{
    const url=repoUrl+'/releases/download/'+tag+'/'+name
    const b=Buffer.from(bytes)
    contents.set(url,b)
    return {name,state:'uploaded',size:b.length,digest:digest(b),browser_download_url:url}
  }
  const archive=asset(zip,'fixture archive only, not a real package'),hash=archive.digest.slice(7)
  const manifest=Buffer.from(JSON.stringify({schema:2,product:'Atlas',platform:'win32',arch:'x64',version,channel:nightly?'nightly':'stable',
    archive:{name:zip,size:archive.size,sha256:hash},files:[
      {path:'Atlas.exe',size:1,sha256:hash},{path:'resources/app.asar',size:1,sha256:hash}
    ]}))
  return {tag_name:tag,prerelease:nightly,draft:false,published_at:'2027-01-01T00:00:00Z',
    name:'<script>untrusted title</script>',body:'<img src="https://example.invalid/private">',
    assets:[asset(exe,'fixture'),asset(exe+'.blockmap','fixture'),archive,asset(zip+'.sha256','fixture'),asset(zip+'.staged.json',manifest),asset(zip+'.staged.sig',sign(null,manifest,privateKey)),
      asset(channel+'.yml','marker'),asset('Atlas-'+version+'.AppImage','fixture'),asset('atlas_'+version+'_amd64.deb','fixture'),
      asset('atlas-'+version+'.pacman','fixture'),asset(channel+'-linux.yml','marker')]}
}
const stable=fixture('v0.9.21'),nightly=fixture('v0.9.22-nightly.619',true)
const resolveTag=async()=>commit
const readAsset=async asset=>contents.get(asset.browser_download_url)

test('chooses official channels numerically, ignores draft, malformed/test tags and incorrect prerelease state',()=>{
  const rows=[stable,fixture('v0.9.22-nightly.9',true),nightly,{...nightly,tag_name:'v0.9.22-nightly.999',draft:true},
    {...nightly,tag_name:'v9.9.9-test.100.1'},{...nightly,tag_name:'v9.9.9',prerelease:true},{...stable,tag_name:'v9.9.9',published_at:'invalid'}]
  assert.deepEqual(selectLatest(rows),{stable,nightly})
})
test('platform availability requires manifest-last marker and every exact unique uploaded digest and URL',()=>{
  assert(platformAssets(nightly).windows&&platformAssets(nightly).linux)
  const withAssets=assets=>platformAssets({...nightly,assets})
  assert.equal(withAssets(nightly.assets.filter(a=>a.name!=='nightly-linux.yml')).linux,null)
  assert(withAssets(nightly.assets.filter(a=>a.name!=='nightly-linux.yml')).windows)
  assert.equal(withAssets(nightly.assets.map(a=>a.name.endsWith('.exe')?{...a,digest:null}:a)).windows,null)
  assert.equal(withAssets(nightly.assets.map(a=>a.name.endsWith('.exe')?{...a,browser_download_url:'https://example.invalid/fake'}:a)).windows,null)
  assert.equal(withAssets([...nightly.assets,nightly.assets[0]]).windows,null)
  assert.equal(withAssets(nightly.assets.map(a=>a.name.endsWith('.pacman')?{...a,state:'new'}:a)).linux,null)
})
test('small pinned signing metadata is verified against the official reported ZIP size and digest',async()=>{
  const win=platformAssets(nightly).windows
  assert.equal(await verifyWindows(nightly,win,readAsset,publicKey),win)
  const bad=[...win];bad[2]={...bad[2],size:bad[2].size+1}
  await assert.rejects(verifyWindows(nightly,bad,readAsset,publicKey),/archive differs/)
  await assert.rejects(verifyWindows(nightly,win,async a=>a.name.endsWith('.sig')?Buffer.alloc(64):readAsset(a),publicKey),/digest mismatch/)
  const wrong=generateKeyPairSync('ed25519').publicKey
  await assert.rejects(verifyWindows(nightly,win,readAsset,wrong),/signature/i)
})
test('only trusted successful publication run with exact official tag and commit can trigger automatic build',async()=>{
  const base={workflow_run:{name:'Atlas Nightly Prerelease',path:'.github/workflows/nightly.yml',head_branch:'nightly',run_number:619,
    head_sha:commit,head_repository:{full_name:repo},event:'workflow_dispatch',conclusion:'success'}}
  const latest={stable,nightly}
  assert.equal(await isReleaseRun(base,latest,resolveTag),true)
  for(const change of [{run_number:620},{head_repository:{full_name:'fork/Atlas'}},{event:'pull_request'},
    {conclusion:'failure'},{path:'.github/workflows/other.yml'},{head_branch:'dev'}]){
    assert.equal(await isReleaseRun({workflow_run:{...base.workflow_run,...change}},latest,resolveTag),false)
  }
  assert.equal(await isReleaseRun(base,latest,async()=> 'b'.repeat(40)),false)
})
test('renders offline preview without untrusted release body or fabricated app images, and fails closed without reviewed screenshots',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'atlas-pages-test-'))
  try{
    const input={releases:[stable,nightly],resolveTag,readAsset,publicKey,screenshotDir:path.join(dir,'screenshots')}
    const out=path.join(dir,'preview')
    await buildSite({...input,out,preview:true})
    const html=await fs.readFile(path.join(out,'index.html'),'utf8')
    assert(html.includes('Offline fixture preview'))
    assert(html.includes('Native sample screenshots are pending review'))
    assert(!html.includes('<script>untrusted title'))
    assert(!html.includes('example.invalid/private'))
    assert(!html.includes('src="screenshots/'))
    assert(html.includes('Atlas-Setup-0.9.22-nightly.619.exe'))
    assert.deepEqual((await fs.readdir(out)).sort(),['.nojekyll','atlas.svg','index.html','styles.css'])
    await assert.rejects(buildSite({...input,out:path.join(dir,'public')}),/ENOENT/)
    await assert.rejects(fs.stat(path.join(dir,'public')),/ENOENT/)
  }finally{await fs.rm(dir,{recursive:true,force:true})}
})


test('approved native screenshot tour verifies all ten files and rejects an unreviewed manifest',async()=>{
  const source=path.resolve('site/screenshots')
  const manifest=JSON.parse(await fs.readFile(path.join(source,'manifest.json'),'utf8'))
  const published=fixture('v'+manifest.version,true)
  // Fixture release metadata matches the real screenshot package identity;
  // Windows signature checking is independently tested above.
  const zip=published.assets.find(a=>a.name===manifest.packageAsset)
  assert(zip)
  zip.digest='sha256:'+manifest.packageSha256
  const resolve=async()=>manifest.commit
  const gallery=await validateScreenshots(source,[published],resolve)
  assert.equal(gallery.shots.length,10)
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'atlas-pages-unreviewed-'))
  try{
    await fs.writeFile(path.join(dir,'manifest.json'),JSON.stringify({...manifest,sfwReviewed:false}))
    await assert.rejects(validateScreenshots(dir,[published],resolve),/reviewed synthetic fixture/)
  }finally{await fs.rm(dir,{recursive:true,force:true})}
})
