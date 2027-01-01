/* Prepare the existing packaged QA driver from an actual verified Windows release ZIP.
 * Never execute Setup, rebuild an app, or use an existing installation. */
'use strict'
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const crypto=require('node:crypto')
const {spawnSync}=require('node:child_process')
const {OFFICIAL_VERSION,verifySignedArchive}=require('../electron/update/stagedWindowsUpdate')
const repo='https://github.com/The-Nautilus-Society/Atlas'
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex')

function prepare({archivePath,releaseFile,refFile,parent}){
  archivePath=path.resolve(archivePath);parent=path.resolve(parent)
  const jsonFile=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''))
  const release=jsonFile(releaseFile),ref=jsonFile(refFile)
  const tag=release.tag_name,version=typeof tag==='string'&&tag.startsWith('v')?tag.slice(1):''
  assert(OFFICIAL_VERSION.test(version),'Expected official release tag')
  const nightly=version.includes('-nightly.'),zip='Atlas-'+version+'-windows-x64.zip'
  assert(release.draft===false&&release.prerelease===nightly&&Number.isFinite(Date.parse(release.published_at))&&
    release.html_url===repo+'/releases/tag/'+tag,'Release metadata is not a published official Atlas release')
  assert(ref.ref==='refs/tags/'+tag&&ref.object?.type==='commit'&&/^[0-9a-f]{40}$/.test(ref.object.sha),'Expected exact published lightweight tag reference')
  assert.equal(path.basename(archivePath),zip,'Archive must have the official signed release name')
  const readAsset=name=>{
    const rows=release.assets.filter(a=>a.name===name)
    assert(rows.length===1&&rows[0].state==='uploaded'&&/^sha256:[a-f0-9]{64}$/.test(rows[0].digest)&&
      rows[0].browser_download_url===repo+'/releases/download/'+tag+'/'+name,'Unverified release asset '+name)
    const stat=fs.lstatSync(path.join(path.dirname(archivePath),name))
    assert(stat.isFile()&&!stat.isSymbolicLink()&&stat.size===rows[0].size,'Invalid local release asset '+name)
    return rows[0]
  }
  const archiveAsset=readAsset(zip),manifestAsset=readAsset(zip+'.staged.json'),sigAsset=readAsset(zip+'.staged.sig')
  assert(archiveAsset.size<=4*1024**3&&manifestAsset.size<=8*1024**2&&sigAsset.size===64,'Release size limit exceeded')
  const manifest={bytes:fs.readFileSync(archivePath+'.staged.json'),signature:fs.readFileSync(archivePath+'.staged.sig')}
  assert.equal('sha256:'+sha(manifest.bytes),manifestAsset.digest)
  assert.equal('sha256:'+sha(manifest.signature),sigAsset.digest)
  const publicKey=fs.readFileSync(path.join(__dirname,'../build/atlas-windows-update-public.pem'))
  const verify=()=>verifySignedArchive({archivePath,manifest,publicKey,expectedVersion:version,expectedChannel:nightly?'nightly':'stable'})
  const signed=verify()
  assert.equal(signed.sha256,archiveAsset.digest.slice(7))
  assert.equal(signed.size,archiveAsset.size)
  const parsed=JSON.parse(manifest.bytes)
  assert(parsed.files.reduce((n,f)=>n+f.size,0)<=8*1024**3,'Signed unpacked size limit exceeded')
  const root=path.join(parent,'atlas-browse-disposable-qa')
  const output=path.join(parent,'atlas-showcase-evidence')
  // Nonrecursive mkdir rejects any previous fixture or existing installation.
  fs.mkdirSync(root);fs.mkdirSync(output)
  const inventory=path.join(root,'verified-inventory.json')
  fs.writeFileSync(inventory,manifest.bytes,{flag:'wx'})
  const extracted=spawnSync(process.platform==='win32'?'python':'python3',
    [path.join(__dirname,'extract_showcase_zip.py'),archivePath,inventory,sha(manifest.bytes),root],{stdio:'inherit'})
  assert.equal(extracted.status,0,'Verified ZIP extraction failed')
  verify() // Recheck the exact archive after extracting the signed inventory.
  fs.writeFileSync(path.join(root,'application','portable.txt'),'',{flag:'wx'})
  fs.writeFileSync(path.join(root,'showcase-provenance.json'),JSON.stringify({
    version,commit:ref.object.sha,platform:'windows-x64',packageAsset:zip,packageSha256:signed.sha256,
    sampleData:true,sfwReviewed:false
  },null,2),{flag:'wx'})
  const env={ATLAS_QA_ROOT:root,ATLAS_QA_EXE:path.join(root,'application','Atlas.exe'),
    ATLAS_QA_OUTPUT:output,ATLAS_QA_VERSION:version,ATLAS_QA_SHOWCASE:'1'}
  fs.writeFileSync(path.join(parent,'showcase-env.json'),JSON.stringify(env,null,2),{flag:'wx'})
  if(process.env.GITHUB_ENV)for(const [key,value] of Object.entries(env))fs.appendFileSync(process.env.GITHUB_ENV,key+'='+value+'\n')
  console.log('Verified release package prepared as a separate portable QA copy:',version)
  return env
}
if(require.main===module){
  const [archivePath,releaseFile,refFile,parent]=process.argv.slice(2)
  if(!parent)throw Error('Usage: node qa/prepare-showcase-package.cjs ARCHIVE RELEASE_JSON TAG_REF_JSON NEW_PARENT')
  prepare({archivePath,releaseFile,refFile,parent})
}
module.exports={prepare}
