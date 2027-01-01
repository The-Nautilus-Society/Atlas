/* Restore the app's own immutable public icon stylesheet from verified local
 * bytes, without allowing the packaged application to make network requests. */
'use strict'
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const crypto=require('node:crypto')
const base='https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/'
const assetPins={
  'css/all.min.css':'c22cfb6520a7fdbb738632834019acf47c78b1279462c0eb4cb83bae83ecb5a7',
  'webfonts/fa-brands-400.ttf':'5656d596bc597165a42182f67b2b9f17d2ae47a9e3ef1b042b9a729739730705',
  'webfonts/fa-brands-400.woff2':'3a8924cd5203a28628716aedb5cef0943da4c3b44e3ffcee90ab06387b41c490',
  'webfonts/fa-regular-400.ttf':'5d02dc9b858e3c85a794f87e379857f4fedc4e26cf15001714a9a0e0b1d2294d',
  'webfonts/fa-regular-400.woff2':'2bccecf0bc7e96cd5ce4003abeb3ae9ee4a3d19158c4e6edfd2df32d2f0d5721',
  'webfonts/fa-solid-900.ttf':'fbbf06d7437aa30f3cd44c968380193545a8fc3eadfb7ad897bbb101eefec5a2',
  'webfonts/fa-solid-900.woff2':'9fc85f3a4544ab0d570c7f8f9bbb88db8d92c359b2707580ea8b07c75673eae2',
  'webfonts/fa-v4compatibility.ttf':'09663a36fc05e7190af8324b855105c5bb511ad94f94b81b34afee503279eca2',
  'webfonts/fa-v4compatibility.woff2':'4d4a2d7fd1c6684845cb174fdd7fc073bd64cb741286fb247f8b76c2b7b852c4',
}
const verify=(name,bytes)=>{
  assert(Object.hasOwn(assetPins,name),'Unexpected icon asset')
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),assetPins[name],name)
  return bytes
}
async function download(cache){
  fs.mkdirSync(cache,{recursive:false})
  for(const name of Object.keys(assetPins)){
    const response=await fetch(base+name,{redirect:'error',signal:AbortSignal.timeout(30000)})
    assert(response.ok,name)
    const bytes=verify(name,Buffer.from(await response.arrayBuffer()))
    fs.writeFileSync(path.join(cache,path.basename(name)),bytes,{flag:'wx'})
  }
}
function localCss(cache){
  const read=name=>verify(name,fs.readFileSync(path.join(cache,path.basename(name))))
  const names=new Set()
  const css=read('css/all.min.css').toString('utf8').replace(/url\(\.\.\/(webfonts\/[^)]+)\)/g,(_match,name)=>{
    names.add(name)
    const mime=name.endsWith('.woff2')?'font/woff2':'font/ttf'
    return 'url(data:'+mime+';base64,'+read(name).toString('base64')+')'
  })
  assert.deepEqual([...names].sort(),Object.keys(assetPins).filter(name=>name.startsWith('webfonts/')).sort(),'Unexpected stylesheet asset inventory')
  assert(!/url\((?!data:)/.test(css),'External resource in static stylesheet')
  return css
}
async function restoreIconStyles(page){
  assert(process.env.ATLAS_QA_FONT_CACHE,'Expected verified icon cache')
  const css=localCss(process.env.ATLAS_QA_FONT_CACHE)
  await page.evaluate(async({href,css})=>{
    // Replace only the originally requested stylesheet resource at its
    // existing cascade position. No layout, element, or data overrides.
    const link=[...document.querySelectorAll('link[rel="stylesheet"]')].find(el=>el.href===href)
    if(!link)throw Error('Packaged UI does not reference expected icon assets')
    if(!document.getElementById('atlas-qa-local-icon-styles')){
      const style=document.createElement('style')
      style.id='atlas-qa-local-icon-styles'
      style.textContent=css
      link.after(style)
    }
    const loaded=await document.fonts.load('900 16px "Font Awesome 6 Free"')
    if(!loaded.length||loaded.some(face=>face.status!=='loaded'))throw Error('Verified icon font did not load')
    await document.fonts.ready
  },{href:base+'css/all.min.css',css})
}
if(require.main===module)download(process.argv[2]).catch(error=>{console.error(error);process.exitCode=1})
module.exports={restoreIconStyles,localCss,assetPins}
