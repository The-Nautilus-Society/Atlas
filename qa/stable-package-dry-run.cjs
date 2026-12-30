// Isolated native release-package gate. No GitHub API or signing secret is used.
'use strict'
const fs=require('fs'),path=require('path'),crypto=require('crypto'),assert=require('assert/strict')
const { publishPlatform }=require('../scripts/publish-os-release')
const { signWindowsPackage }=require('../scripts/sign-windows-update')
const version=require('../package.json').version
assert.equal(version,'0.9.22')
assert.equal(process.env.GITHUB_ACTIONS,'true')
const platform=process.platform==='win32'?'windows':'linux'
const dir=path.resolve('release')
let publicKey
if(platform==='windows'){
  const packed=JSON.parse(require('@electron/asar').extractFile(path.join(dir,'win-unpacked','resources','app.asar'),'package.json'))
  assert.equal(packed.name,'atlas');assert.equal(packed.version,version);assert.equal(packed.atlasAppId,'com.nautilussociety.atlas')
  const pair=crypto.generateKeyPairSync('ed25519')
  publicKey=pair.publicKey
  const zip=path.join(dir,'Atlas-'+version+'-windows-x64.zip')
  const result=signWindowsPackage({runtimeDir:path.join(dir,'win-unpacked'),archivePath:zip,version,channel:'stable',privateKey:pair.privateKey,publicKey})
  fs.writeFileSync(zip+'.staged.json',result.bytes,{flag:'wx'})
  fs.writeFileSync(zip+'.staged.sig',result.signature,{flag:'wx'})
  console.log('Real Stable version runtime signed with disposable test key; no production secret read')
}
const assets=[],ordered=[]
;(async()=>{
  await publishPlatform({dir,platform,channel:'latest',version,publicKey,release:async()=>({assets:[...assets],draft:true}),
    upload:async(file,replace)=>{
      assert(!replace)
      const name=path.basename(file)
      assets.push({name,state:'uploaded',size:fs.statSync(file).size,digest:'sha256:'+crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')})
      ordered.push(name)
    },
    promote:async()=>{assert.equal(ordered.at(-1),platform==='windows'?'latest.yml':'latest-linux.yml');console.log('Local-only manifest-last publisher verified',platform,ordered.join(', '))}})
  console.log('No artifacts uploaded or published.')
})().catch(e=>{console.error(e);process.exitCode=1})
