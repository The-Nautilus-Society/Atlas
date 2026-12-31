/* Real packaged Chromium/Electron and SQLite; no app module mocking or live account. */
const { _electron: electron } = require('playwright')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.resolve(process.env.ATLAS_QA_ROOT)
const exe = path.resolve(process.env.ATLAS_QA_EXE)
const output = path.resolve(process.env.ATLAS_QA_OUTPUT)
assert.equal(path.basename(root), 'atlas-browse-disposable-qa')
assert.equal(path.dirname(exe), path.join(root, 'application'))
assert(fs.existsSync(path.join(path.dirname(exe), 'portable.txt')))
const data = path.join(path.dirname(exe), 'data')
assert(!fs.existsSync(data), 'No existing library may be used')
fs.mkdirSync(data)
fs.writeFileSync(path.join(data,'config.ini'), [
  '[Interface]', 'checkForAppUpdatesOnStartup=false', 'showReleaseNotesOnStartup=false',
  'showFilterSidebar=true', 'showGameList=false', '[NSFW]', 'enabled=true',
  '[Extension]', 'rpcEnabled=false', '',
].join('\n'))
const env = { ...process.env,
  HOME:path.join(root,'home'), USERPROFILE:path.join(root,'home'),
  APPDATA:path.join(root,'home','AppData','Roaming'), LOCALAPPDATA:path.join(root,'home','AppData','Local'),
  XDG_CONFIG_HOME:path.join(root,'config'), XDG_CACHE_HOME:path.join(root,'cache'),
  HTTP_PROXY:'http://127.0.0.1:1', HTTPS_PROXY:'http://127.0.0.1:1', ALL_PROXY:'http://127.0.0.1:1',
  http_proxy:'http://127.0.0.1:1', https_proxy:'http://127.0.0.1:1', all_proxy:'http://127.0.0.1:1',
  NO_PROXY:'', no_proxy:'', NODE_USE_ENV_PROXY:'1',
}
for(const key of ['HOME','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_CACHE_HOME']) fs.mkdirSync(env[key],{recursive:true})
let app, main, settings
const results = [], pageErrors=[]
const sleep = ms => new Promise(r=>setTimeout(r,ms))
const api = (page,method,...args)=>page.evaluate(({method,args})=>window.electronAPI[method](...args),{method,args})
const nav = name => main.locator(`[data-tour="${name}"]`).first()
async function eventually(fn,label,timeout=30000) {
  const until=Date.now()+timeout
  let last
  do {
    try {const result=await fn();if(result)return result} catch(e){last=e}
    await sleep(250)
  } while(Date.now()<until)
  throw Error(label+(last?': '+last.message:''))
}
async function shot(page,name) {
  if(page&&!page.isClosed())await page.screenshot({path:path.join(output,name+'.png'),timeout:10000})
}
async function check(name,fn,page=()=>main) {
  try {await fn();results.push({name,status:'PASS'});console.log('PASS',name)}
  catch(e){results.push({name,status:'FAIL',error:e.stack});console.error(e.stack);await shot(page(),'failure-'+results.length).catch(()=>{})}
  finally{fs.writeFileSync(path.join(output,'results.json'),JSON.stringify(results,null,2))}
}
async function launch() {
  app=await electron.launch({
    executablePath:exe,cwd:path.dirname(exe),env,
    args:['--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--proxy-server=http://127.0.0.1:1','--proxy-bypass-list=<-loopback>'],
    timeout:60000,
  })
  // Explicit offline renderer route. Startup checks disabled in config, and no
  // external URLs or account secrets are present in the fixtures.
  await app.evaluate(({session})=>session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_details,callback)=>callback({cancel:true})))
  const attach=p=>p.on('pageerror',error=>{
    pageErrors.push(String(error.stack||error))
    fs.writeFileSync(path.join(output,'renderer-errors.txt'),pageErrors.join('\n'))
  })
  app.on('window',attach)
  for(const p of app.windows())attach(p)
  main=await eventually(async()=>{
    for(const p of app.windows())if(await p.locator('[data-tour="Library"]').count().catch(()=>0))return p
  },'main library not rendered',90000)
  await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows())if(w.webContents.getURL().includes('index.html'))w.setSize(1400,1000)})
  for(const label of ['Get Started','No','Skip','Got it']){
    const button=main.getByRole('button',{name:label,exact:true}).first()
    if(await button.isVisible().catch(()=>false)) await button.click({timeout:5000})
    await sleep(250)
  }
  assert(await app.evaluate(({app})=>app.isPackaged))
  assert.equal(await api(main,'getVersion'),process.env.ATLAS_QA_VERSION)
  assert.equal((await api(main,'getNsfwStatus')).enabled,true)
}
async function close(){if(app){await app.close();app=null;main=null;settings=null;await sleep(500)}}
async function appear(){
  await nav('Settings').click()
  settings=await eventually(async()=>{
    for(const p of app.windows())if(await p.locator('[data-tour="settings-Appearance"]').count().catch(()=>0))return p
  },'Settings window not rendered')
  await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows())if(w.webContents.getURL().includes('settings'))w.setSize(1200,1000)})
  const skip=settings.getByRole('button',{name:'Skip',exact:true})
  if(await skip.isVisible().catch(()=>false))await skip.click()
  await settings.locator('[data-tour="settings-Appearance"]').click()
  await settings.getByRole('combobox',{name:'Browse banner preset'}).waitFor()
}
const expectedKeys=async(filters,expected)=>{
  const result=await api(main,'getCatalogGames',{filters:{browseSort:'titleAsc',...filters},includeTotal:true,limit:50})
  assert.deepEqual(result.games.map(g=>g.catalogKey).sort(),expected.slice().sort())
  assert.equal(result.total,expected.length)
  return result.games
}
const card=title=>main.locator('.banner-root').filter({hasText:title})
async function visible(title){await card(title).first().waitFor({timeout:25000})}
async function absent(title){await eventually(async()=>!(await card(title).count()),title+' should be absent')}
const scopeSelector=()=>main.locator('select').filter({has:main.locator('option[value="discovery"]')}).first()
const sourceSelector=()=>main.locator('select').filter({has:main.locator('option[value="lewdcorner"]')}).first()
const preset=scope=>settings.getByRole('combobox',{name:scope+' banner preset'})
;(async()=>{
  try{
    await check('Cold packaged startup and disposable DB',async()=>{
      await launch()
      assert(fs.existsSync(path.join(data,'data.db')))
      await shot(main,'01-empty-library')
      await close()
      const run=spawnSync('python',['qa/seed_browse_fixture.py',root],{stdio:'inherit'})
      assert.equal(run.status,0,'Fixture seed failed')
      await launch()
      await eventually(async()=>(await api(main,'getCatalogIndexStatus')).ready,'Index not ready',60000)
    })
    assert(main,'First launch or fixture setup failed')
    await check('Real catalog IPC: installed, updates, discovery, provider membership and LC eligibility',async()=>{
      const installed=await expectedKeys({installState:'installed'},['atlas:1','atlas:2'])
      const update=installed.find(g=>g.catalogKey==='atlas:1')
      assert.equal(update.bannerInstalledVersion,'1.0')
      assert.equal(update.isFavorite,true)
      assert.equal(update.record_id,'catalog:1')
      assert(!update.versions?.length)
      await expectedKeys({installState:'installed',updateAvailable:true},['atlas:1'])
      await expectedKeys({installState:'discovery'},['atlas:4','atlas:6'])
      await expectedKeys({browseSource:'lewdcorner'},['atlas:4'])
      await expectedKeys({browseSource:'f95'},['atlas:1','atlas:4','atlas:6'])
      await expectedKeys({browseSource:'f95',installState:'discovery'},['atlas:4','atlas:6'])
    })
    await check('Packaged Browse rule and cached changelog IPC',async()=>{
      const rule={kind:'engine',value:'QA Special Engine'}
      try {
        const result=await api(main,'editBrowseBlacklistRules',{type:'add',rule})
        assert(result.rules.some(r=>r.kind==='engine'&&r.value==='qa special engine'))
        await expectedKeys({installState:'discovery'},['atlas:6'])
        await api(main,'editBrowseBlacklistRules',{type:'enable',enabled:false})
        await expectedKeys({installState:'discovery'},['atlas:4','atlas:6'])
      } finally {
        await api(main,'editBrowseBlacklistRules',{type:'remove',rule})
        await api(main,'editBrowseBlacklistRules',{type:'enable',enabled:true})
      }
      assert.equal((await api(main,'getCachedF95Changelog',{threadId:900001})).changelog,'QA cached offline changelog')
      assert.equal(await api(main,'getCachedF95Changelog',{threadId:900002}),null)
    })
    await check('Real Browse filters and cards',async()=>{
      await nav('Browse').click()
      await visible('QA Discovery Shared')
      if(!await main.getByRole('button',{name:'Quick Filters',exact:true}).isVisible().catch(()=>false)) {
        await main.locator('button').filter({has:main.locator('.fa-sliders')}).first().click()
      }
      if(!await scopeSelector().isVisible().catch(()=>false))await main.getByRole('button',{name:'Quick Filters',exact:true}).click()
      await scopeSelector().selectOption('discovery')
      await visible('QA Discovery Shared')
      await visible('QA Discovery Other')
      await absent('QA Installed Current')
      await shot(main,'02-discovery')
      await sourceSelector().selectOption('lewdcorner')
      await absent('QA Discovery Other')
      await visible('QA Discovery Shared')
      await absent('QA Restricted')
      await shot(main,'03-lewdcorner-free')
      await sourceSelector().selectOption('all')
      await main.getByText('Installed titles with updates available',{exact:true}).click()
      await visible('QA Installed Update')
      await absent('QA Installed Current')
      await absent('QA Discovery Shared')
      await shot(main,'04-installed-updates')
      await scopeSelector().selectOption('discovery')
      await visible('QA Discovery Shared')
      await card('QA Discovery Shared').first().click({button:'right'})
      await main.getByText('Download Version…',{exact:true}).waitFor()
      await main.getByText('Add to Wishlist',{exact:true}).waitFor()
      await main.getByText('Hide creator from Browse',{exact:true}).waitFor()
      await shot(main,'05-browse-menu')
      await main.getByText('Add to Wishlist',{exact:true}).click()
      await absent('QA Discovery Shared')
      await visible('QA Discovery Other')
      await expectedKeys({installState:'discovery'},['atlas:6'])
      await shot(main,'05a-discovery-wishlisted')
      const wishlisted=(await api(main,'getWishlistEntries')).find(game=>game.atlas_id===4)
      assert(wishlisted,'Hidden Discovery title should remain in Wishlist')
      // Remove via the same native context action as the Wishlist row. The
      // broadcast must refresh this active Discovery grid without navigation.
      await api(main,'runContextAction',{...wishlisted,action:'toggleWishlist'})
      await visible('QA Discovery Shared')
      await expectedKeys({installState:'discovery'},['atlas:4','atlas:6'])
    })
    await check('Actual detail Original Name beneath title',async()=>{
      await card('QA Discovery Shared').first().click()
      const title=main.getByRole('heading',{name:'QA Discovery Shared',exact:true})
      await title.waitFor()
      await main.getByText('Our Bright Days',{exact:true}).waitFor()
      assert(await title.evaluate(h=>h.nextElementSibling?.textContent==='Our Bright Days'))
      await shot(main,'08-original-name-discovery')
      await main.getByRole('button',{name:'Back',exact:true}).first().click()
      await nav('Library').click()
      await card('QA Installed Update').first().click()
      await main.getByRole('heading',{name:'QA Installed Update',exact:true}).waitFor()
      await main.getByText('Original Library Name',{exact:true}).waitFor()
      await shot(main,'09-original-name-library')
      // Native Chromium clip-path hit-testing: don't launch the filesystem-only fixture.
      const combined=main.getByRole('group',{name:'Play and Update'})
      await combined.waitFor()
      const box=await combined.boundingBox()
      assert(box && box.width>=200)
      const seam=combined.locator('path')
      const resting=await seam.getAttribute('d')
      assert.match(resting,/^M [\d.]+ 0 L [\d.]+ [\d.]+$/)
      await main.mouse.move(box.x+box.width*.15,box.y+box.height*.5)
      await eventually(async()=>await seam.getAttribute('d')!==resting,'Play hover did not animate')
      const hits=await combined.evaluate(el=>{
        const r=el.getBoundingClientRect()
        return [.1,.9].map(x=>document.elementFromPoint(r.left+r.width*x,r.top+r.height/2)?.closest('button')?.getAttribute('aria-label'))
      })
      assert.deepEqual(hits,['Play','Update'])
      await shot(main,'09-play-update-hover')
      await main.getByTitle('Title changelog').click()
      await main.getByRole('dialog',{name:'QA Installed Update · Changelog'}).waitFor()
      const filter=main.getByLabel('Changelog filter')
      await filter.waitFor()
      const headings=main.locator('details > summary').filter({hasText:/^v\d/})
      await eventually(async()=>await headings.count()===3,'Cached changelog version groups did not render')
      assert.deepEqual(await headings.allTextContents(),['v2.0','v1.0','v0.5'])
      const openBefore=await headings.nth(1).evaluate(el=>el.parentElement.open)
      await headings.nth(1).click()
      assert.equal(await headings.nth(1).evaluate(el=>el.parentElement.open),!openBefore)
      await filter.selectOption('installed')
      assert.deepEqual(await headings.allTextContents(),['v2.0'])
      await filter.selectOption('played')
      assert.deepEqual(await headings.allTextContents(),['v2.0','v1.0'])
      await shot(main,'09a-cached-changelog-since-played')
      await main.getByRole('button',{name:'Close changelog'}).click()
      assert.equal(await main.getByLabel('Changelog filter').count(),0)
      assert.equal(await main.getByTitle('About & Description').count(),0)
      const icon=main.getByRole('button',{name:/^Open F95/}).first().locator('img')
      await eventually(async()=>await icon.evaluate(img=>img.complete&&img.naturalWidth>0),'Bundled F95 icon did not decode')
      await main.getByTitle('Edit panel layout').click()
      await main.getByRole('button',{name:'Details settings'}).click()
      await main.getByRole('dialog',{name:'Details settings'}).getByLabel('Show panel heading and count').uncheck()
      await shot(main,'09b-detail-panel-options')
      await main.getByRole('dialog',{name:'Details settings'}).getByLabel('Show panel heading and count').check()
      await main.getByRole('dialog',{name:'Details settings'}).getByRole('button',{name:'Done'}).click()
      await main.getByRole('button',{name:'Done',exact:true}).click()
      await main.getByRole('button',{name:'Back',exact:true}).first().click()
    })
    await check('Actual detail navigation preserves gallery ordering',async()=>{
      await card('QA Installed Current').first().click()
      await main.getByRole('heading',{name:'QA Installed Current',exact:true}).waitFor()
      const counter=main.getByRole('status',{name:'Gallery position'})
      await counter.waitFor()
      assert(await counter.evaluate(node=>node.parentElement.querySelector('button')?.textContent.includes('Back')))
      assert.equal(await main.getByLabel('Detail gallery navigation').count(),0)
      const [index,total]=(await counter.innerText()).split('/').map(Number)
      assert(total>1)
      const direction=index<total?'ArrowRight':'ArrowLeft'
      await main.keyboard.press(direction)
      await main.getByRole('heading',{name:'QA Installed Update',exact:true}).waitFor()
      assert.equal(await counter.innerText(),`${index+(direction==='ArrowRight'?1:-1)} / ${total}`)
      await main.keyboard.press(direction==='ArrowRight'?'ArrowLeft':'ArrowRight')
      await main.getByRole('heading',{name:'QA Installed Current',exact:true}).waitFor()
      assert.equal(await counter.innerText(),`${index} / ${total}`)
      await shot(main,'10-detail-navigation')
      await main.getByRole('button',{name:'Back',exact:true}).first().click()
      await visible('QA Installed Current')
    })
    await check('Actual preview Back closes one layer at a time',async()=>{
      const heading=main.getByRole('heading',{name:'QA Installed Current',exact:true})
      const close=main.getByTitle('Close (Esc)')
      const nextPreview=main.getByTitle('Next (→)')
      const preview=main.getByAltText('Preview 1').last()
      const inputs=[
        ['middle mouse',()=>preview.click({button:'middle'}),()=>heading.click({button:'middle'})],
        ['middle on viewer button',()=>nextPreview.click({button:'middle'}),()=>heading.click({button:'middle'})],
        ['mouse side button',()=>preview.dispatchEvent('mousedown',{button:3,bubbles:true,cancelable:true}),()=>heading.dispatchEvent('mousedown',{button:3,bubbles:true,cancelable:true})],
        ['keyboard mapping',()=>main.keyboard.press('Control+ArrowLeft'),()=>main.keyboard.press('Control+ArrowLeft')],
        ['Backspace',()=>main.keyboard.press('Backspace'),()=>main.keyboard.press('Backspace')],
        ['Escape',()=>main.keyboard.press('Escape'),()=>main.keyboard.press('Escape')],
      ]
      for(const [name,first,second] of inputs){
        await card('QA Installed Current').first().click()
        await heading.waitFor()
        await main.getByTitle('Click to view').first().click()
        await close.waitFor()
        await eventually(()=>preview.evaluate(img=>img.complete && img.naturalWidth>0),'Expected decoded local image')
        if(name==='middle mouse'){
          const widths=await main.getByTestId('preview-thumbnail-grid').evaluate(el=>{
            const thumb=el.firstElementChild
            const before=thumb.getBoundingClientRect().width
            el.style.width='100px'
            const narrow=thumb.getBoundingClientRect().width
            el.style.width=''
            return {before,narrow}
          })
          assert(widths.before<=209 && widths.narrow<widths.before && widths.narrow<=101,'Responsive preview width: '+JSON.stringify(widths))
        }
        await first()
        await close.waitFor({state:'detached'})
        assert(await heading.isVisible(),name+' also left the title')
        await second()
        await heading.waitFor({state:'detached'})
        await visible('QA Installed Current')
        console.log('PASS one-layer preview Back:',name)
      }
      await shot(main,'13-preview-back')
    })
    await check('Actual related banners, toggle, layout persistence and parent Back',async()=>{
      await nav('Library').click()
      await card('QA Installed Update').first().click()
      const heading=main.getByRole('heading',{name:'QA Installed Update',exact:true})
      await heading.waitFor()
      const row=main.getByTestId('related-banner-row')
      await row.waitFor()
      assert.equal(await row.count(),1)
      const creator=main.getByRole('button',{name:'Same creator',exact:true})
      const similar=main.getByRole('button',{name:'Similar titles',exact:true})
      assert.equal(await creator.getAttribute('aria-pressed'),'true')
      await row.scrollIntoViewIfNeeded()
      await shot(main,'14-same-creator')
      await similar.click()
      await main.getByRole('button',{name:'Open QA Discovery Other',exact:true}).waitFor()
      await shot(main,'15-similar-titles')
      const position=main.getByRole('status',{name:'Gallery position'})
      const before=await position.innerText()
      await main.getByRole('button',{name:'Open QA Discovery Other',exact:true}).click()
      await main.getByRole('heading',{name:'QA Discovery Other',exact:true}).waitFor()
      await main.getByRole('button',{name:'Back',exact:true}).first().click()
      await heading.waitFor()
      assert.equal(await position.innerText(),before)
      await main.getByTitle('Edit panel layout').click()
      const related=main.getByTestId('related-titles')
      assert(await related.evaluate(node=>!!node.parentElement.parentElement.querySelector('[title="Drag to move this panel"][draggable="true"]')))
      await main.getByRole('button',{name:'Related titles settings'}).click()
      await main.getByLabel('Maximum thumbnail width').selectOption('280')
      await main.getByLabel('Related display').selectOption('grid')
      await eventually(async()=>await row.first().evaluate(el=>el.dataset.display==='grid' && el.firstElementChild.style.maxWidth==='280px'),'Related grid or small banner setting not applied')
      await shot(main,'16a-related-grid-settings')
      await main.getByLabel('Split related title rows').check()
      await eventually(async()=>await row.count()===2,'Split layout missing')
      await main.getByRole('dialog',{name:'Same creator settings'}).getByRole('button',{name:'Done'}).click()
      await main.getByRole('button',{name:'Similar titles settings'}).click()
      await main.getByLabel('Maximum thumbnail width').selectOption('160')
      await main.getByLabel('Related display').selectOption('vertical')
      await main.getByRole('dialog',{name:'Similar titles settings'}).getByRole('button',{name:'Done'}).click()
      await eventually(async()=>await main.getByRole('region',{name:'Similar titles'}).getByTestId('related-banner-row').getAttribute('data-display')==='vertical','Separate vertical related panel missing')
      await main.getByRole('button',{name:'Done',exact:true}).click()
      await row.first().scrollIntoViewIfNeeded()
      await shot(main,'16-split-related-rows')
      const creatorSection=main.getByRole('region',{name:'Same creator'})
      const geometry=await creatorSection.evaluate(el=>{
        const card=el.querySelector('[data-testid="related-banner-row"] > div')
        const banner=card.querySelector('.banner-root')
        const before=banner.getBoundingClientRect().width
        el.style.width='200px'
        const narrow=banner.getBoundingClientRect().width
        const cell=card.getBoundingClientRect().width
        el.style.width=''
        return {before,narrow,cell}
      })
      assert(geometry.before<=281 && geometry.narrow<geometry.before && Math.abs(geometry.narrow-geometry.cell)<2, 'Banner must scale to fixed column: '+JSON.stringify(geometry))
      await main.getByRole('button',{name:'Back',exact:true}).first().click()
      await card('QA Installed Update').first().click()
      await eventually(async()=>await row.count()===2,'Split layout did not persist')
      await main.getByTitle('Edit panel layout').click()
      await main.getByRole('button',{name:'Same creator settings'}).click()
      assert.equal(await main.getByLabel('Maximum thumbnail width').inputValue(),'280')
      assert.equal(await main.getByLabel('Related display').inputValue(),'grid')
      await main.getByLabel('Maximum thumbnail width').selectOption('480')
      await main.getByLabel('Related display').selectOption('row')
      await main.getByLabel('Split related title rows').uncheck()
      await main.getByRole('dialog',{name:'Related titles settings'}).getByRole('button',{name:'Done'}).click()
      await main.getByRole('button',{name:'Done',exact:true}).click()
      await main.getByRole('button',{name:'Back',exact:true}).first().click()
    })
    await check('Actual optional recommended Discovery queue order',async()=>{
      await nav('Browse').click()
      await visible('QA Discovery Shared')
      if(!await scopeSelector().isVisible().catch(()=>false))await main.getByRole('button',{name:'Quick Filters',exact:true}).click()
      await scopeSelector().selectOption('discovery')
      const recommendedSort=main.getByRole('button',{name:'Recommended for you',exact:true})
      await recommendedSort.click()
      await eventually(async()=>{
        const result=await api(main,'getCatalogGames',{filters:{installState:'discovery',browseSort:'recommended'},includeTotal:true,limit:50})
        return result.recommendationGeneration>0 && result.games[0]?.catalogKey==='atlas:6'
      },'Recommended gallery did not publish its cached order')
      await eventually(async()=>(await main.locator('.banner-root').first().innerText()).includes('QA Discovery Other'),'Recommended gallery first banner was not personalized')
      // Online rating remains visible to its explicit sort and filters, but
      // has no effect on Recommended (the favorite match wins instead).
      const explicitRating=await api(main,'getCatalogGames',{filters:{installState:'discovery',communityRatingMin:4.5,browseSort:'ratingDesc'},includeTotal:true,limit:50})
      assert.deepEqual(explicitRating.games.map(game=>game.catalogKey),['atlas:4'])
      await shot(main,'17a-recommended-gallery')
      const order=main.getByRole('combobox',{name:'Discovery queue order'})
      assert.equal(await order.inputValue(),'browse')
      await order.selectOption('recommended')
      await shot(main,'17-recommended-queue-selector')
      await main.getByRole('button',{name:'Start Discovery Queue',exact:true}).click()
      await main.getByRole('heading',{name:'QA Discovery Other',exact:true}).waitFor()
      assert.equal(await main.getByTestId('related-titles').count(),0)
      const bar=main.locator('[aria-label="Discovery Queue actions"]')
      const start=main.getByRole('button',{name:'Start Discovery Queue',exact:true})
      await bar.getByText('Discovery 1 / 2',{exact:true}).waitFor()
      await bar.getByRole('button',{name:'Skip',exact:true}).click()
      await main.getByRole('heading',{name:'QA Discovery Shared',exact:true}).waitFor()
      await bar.getByText('Discovery 2 / 2',{exact:true}).waitFor()
      await bar.getByRole('button',{name:'Skip',exact:true}).click()
      await bar.waitFor({state:'detached'})
      await start.waitFor()
      // A new session starts fresh. Another window can blacklist the second
      // candidate while it waits in the ranked window; never show it afterward.
      await start.click()
      await main.getByRole('heading',{name:'QA Discovery Other',exact:true}).waitFor()
      const hidden=await api(main,'addBlacklistEntry',{atlas_id:4,title:'QA Discovery Shared'})
      assert(hidden.success)
      try{
        await bar.getByRole('button',{name:'Skip',exact:true}).click()
        await bar.waitFor({state:'detached'})
        await start.waitFor()
        assert.equal((await api(main,'getBlacklistEntries')).length,1)
        await expectedKeys({installState:'discovery'},['atlas:6'])
      }finally{
        await api(main,'removeBlacklistEntry',hidden.identityKey)
      }
      await expectedKeys({installState:'discovery'},['atlas:4','atlas:6'])
      await order.selectOption('browse')
      await main.getByRole('button',{name:'Last Updated',exact:true}).click()
    })
    await check('Actual Discovery Queue explicit actions, cancellation and exhaustion',async()=>{
      await nav('Browse').click()
      await visible('QA Discovery Shared')
      if(!await scopeSelector().isVisible().catch(()=>false))await main.getByRole('button',{name:'Quick Filters',exact:true}).click()
      await scopeSelector().selectOption('discovery')
      await visible('QA Discovery Shared')
      await visible('QA Discovery Other')
      const start=main.getByRole('button',{name:'Start Discovery Queue',exact:true})
      const bar=main.locator('[aria-label="Discovery Queue actions"]')
      const title=()=>main.locator('h1').first().innerText()
      await start.click()
      await bar.getByText('Discovery 1 / 2',{exact:true}).waitFor()
      const first=await title()
      assert(['QA Discovery Shared','QA Discovery Other'].includes(first))
      const before=await api(main,'downloadsList',{})
      await bar.getByRole('button',{name:'Download',exact:true}).click()
      await main.getByRole('heading',{name:'Update '+first,exact:true}).waitFor()
      await main.getByRole('button',{name:'Close',exact:true}).first().click()
      await bar.getByText('Discovery 1 / 2',{exact:true}).waitFor()
      assert.equal(await title(),first,'Cancelling the chooser advanced Discovery')
      assert.deepEqual(await api(main,'downloadsList',{}),before,'Cancelling enqueued a download')
      await shot(main,'11-discovery-queue')
      await bar.getByRole('button',{name:'Skip',exact:true}).click()
      await bar.getByText('Discovery 2 / 2',{exact:true}).waitFor()
      const second=await title()
      assert.notEqual(first,second)
      assert.equal((await api(main,'getWishlistEntries')).length,0)
      assert.equal((await api(main,'getBlacklistEntries')).length,0)
      await bar.getByRole('button',{name:'Exit Queue',exact:true}).click()
      await start.waitFor()
      await visible('QA Discovery Shared')
      await visible('QA Discovery Other')
      await start.click()
      await bar.getByText('Discovery 1 / 2',{exact:true}).waitFor()
      assert.equal(await title(),first,'Skip unexpectedly persisted across sessions')
      await bar.getByRole('button',{name:'Wishlist',exact:true}).click()
      await bar.getByText('Discovery 2 / 2',{exact:true}).waitFor()
      assert.equal(await title(),second)
      assert.equal((await api(main,'getWishlistEntries')).length,1)
      await bar.getByRole('button',{name:'Blacklist',exact:true}).click()
      await bar.waitFor({state:'detached'})
      await start.waitFor()
      assert.equal((await api(main,'getBlacklistEntries')).length,1)
      await expectedKeys({installState:'discovery'},[])
      await shot(main,'12-discovery-exhausted')
    })
    await check('Packaged notification history and read controls',async()=>{
      await main.getByRole('button',{name:/^Notifications/}).first().click()
      const panel=main.getByRole('dialog',{name:'Notification history'})
      const completions=panel.getByText('Discovery Queue complete',{exact:true})
      await completions.first().waitFor()
      assert.equal(await completions.count(),3,'Each exhausted Discovery session should record one completion')
      await shot(main,'13-notifications')
      await panel.getByRole('button',{name:'Mark all read',exact:true}).click()
      assert(await panel.getByRole('button',{name:'Mark all read',exact:true}).isDisabled())
      await panel.getByRole('button',{name:'Close notifications'}).click()
    })
    await check('Packaged exact Play picker (cancel without launching)',async()=>{
      await nav('Library').click()
      await card('QA Installed Current').first().click()
      await main.getByRole('heading',{name:'QA Installed Current',exact:true}).waitFor()
      await main.getByRole('button',{name:'Choose version or install options'}).click()
      const picker=main.getByRole('dialog',{name:'Choose version'})
      await picker.getByText('2.0',{exact:true}).waitFor()
      await picker.getByText('1.5',{exact:true}).waitFor()
      await picker.getByRole('button',{name:/QA Steam Season Not installed/}).waitFor()
      await picker.getByRole('button',{name:/QA Steam Season Not installed/}).click()
      await main.getByRole('button',{name:'INSTALL',exact:true}).waitFor()
      await main.getByRole('button',{name:'Choose version or install options'}).click()
      await picker.getByRole('button',{name:/2.0 Installed/}).click()
      const standalone=main.getByRole('button',{name:'PLAY',exact:true})
      await standalone.waitFor()
      assert.equal(Math.round((await standalone.boundingBox()).width),130)
      const caret=main.getByRole('button',{name:'Choose version or install options'})
      await caret.hover()
      await picker.waitFor()
      await picker.hover()
      await main.waitForTimeout(2200)
      assert(await picker.isVisible(),'Quick picker closed while hovered')
      await main.getByRole('heading',{name:'QA Installed Current',exact:true}).hover()
      await picker.waitFor({state:'detached',timeout:5000})
      await caret.click()
      await shot(main,'14-exact-play-picker')
      await main.keyboard.press('Escape')
      await picker.waitFor({state:'detached'})
      await main.getByRole('button',{name:'Back',exact:true}).first().click()
    })
    await check('Packaged collection visibility and read-only Client Check',async()=>{
      const collection=await api(main,'createCollection',{name:'QA Hidden Collection'})
      assert(collection.success)
      try {
        assert((await api(main,'addGameToCollection',{collectionId:collection.id,recordId:102})).success)
        assert((await api(main,'runContextAction',{action:'setCollectionHiddenFromLibrary',collectionId:collection.id,hideFromLibrary:true})).success)
        await absent('QA Installed Current')
        assert((await api(main,'getCollections')).collections.find(c=>c.id===collection.id).hideFromLibrary)
        assert((await api(main,'runContextAction',{action:'setCollectionHiddenFromLibrary',collectionId:collection.id,hideFromLibrary:false})).success)
        await visible('QA Installed Current')
      } finally { await api(main,'deleteCollection',collection.id) }
      const report=await api(main,'runClientAudit')
      assert(report.success,report.error)
      assert(report.sections.some(s=>s.id==='imageCache'))
    })
    await check('About is accessible only through the client version changelog',async()=>{
      assert.equal(await main.getByRole('button',{name:'About',exact:true}).count(),0)
      await main.getByRole('button',{name:/Atlas .*: open changelog/}).click()
      const changelog=main.getByRole('dialog',{name:'Atlas Changelog'})
      assert.equal(await changelog.getByRole('tab',{name:'changelog',exact:false}).getAttribute('aria-selected'),'true')
      await changelog.getByRole('tab',{name:'about',exact:false}).click()
      await changelog.getByRole('heading',{name:'About Atlas'}).waitFor()
      await changelog.getByRole('button',{name:/Third-party licenses/i}).click()
      await changelog.getByText('Electron',{exact:true}).waitFor()
      await changelog.getByRole('button',{name:'Take the tour'}).waitFor()
      await shot(main,'about-changelog-tab')
      await changelog.getByRole('button',{name:'Close changelog'}).click()
      await changelog.waitFor({state:'detached'})
    })
    await check('Actual Appearance settings: independent per-view selection and persistence',async()=>{
      await appear()
      for(const scope of ['Library','Browse','Wishlist','Favorites'])assert.equal(await preset(scope).inputValue(),'')
      await preset('Browse').selectOption('f95')
      await preset('Favorites').selectOption('classic')
      await eventually(async()=>await api(settings,'getSelectedBannerTemplate','browse')==='f95','Browse preset not persisted')
      assert.equal(await api(settings,'getSelectedBannerTemplate','favorites'),'classic')
      assert.equal(await preset('Library').inputValue(),'')
      assert.equal(await preset('Wishlist').inputValue(),'')
      await preset('Browse').scrollIntoViewIfNeeded()
      await shot(settings,'06-presets')
      await close()
      await launch()
      await appear()
      assert.equal(await preset('Browse').inputValue(),'f95')
      assert.equal(await preset('Favorites').inputValue(),'classic')
      await preset('Browse').selectOption('')
      await eventually(async()=>!(await api(settings,'getSelectedBannerTemplate','browse')),'Browse inherit not persisted')
      assert.equal(await preset('Favorites').inputValue(),'classic')
      await preset('Browse').scrollIntoViewIfNeeded()
      await shot(settings,'07-presets-after-restart')
    },()=>settings)
    await check('Actual Theme Builder saves split-action configuration and reusable presets',async()=>{
      await settings.getByRole('button',{name:'Open Theme Builder'}).click()
      const builder=await eventually(async()=>{
        for(const p of app.windows())if(await p.getByRole('button',{name:'Play / Update',exact:true}).count().catch(()=>0))return p
      },'Theme Builder did not render')
      await builder.getByRole('button',{name:'Play / Update',exact:true}).click()
      const vertical=builder.getByRole('button',{name:'Vertical Spring (default)'})
      assert.equal(await vertical.getAttribute('aria-pressed'),'true')
      assert(await builder.getByRole('checkbox',{name:'Use theme accent for version dropdown'}).isChecked())
      await builder.getByRole('button',{name:'Running + Update',exact:true}).click()
      const running=builder.getByRole('group',{name:'Running and Update'})
      assert.equal(await running.getByRole('button',{name:'Running'}).getAttribute('aria-disabled'),'true')
      await running.getByRole('button',{name:'Update'}).click({position:{x:220,y:18}})
      await builder.getByText('Update selected (preview only).',{exact:true}).waitFor()
      await shot(builder,'theme-running-update')
      await builder.getByRole('button',{name:'Play + Update',exact:true}).click()
      await builder.getByRole('button',{name:'Classic Split',exact:true}).click()
      const classic=builder.getByRole('group',{name:'Play and Update'}).locator('path')
      assert.equal(await classic.getAttribute('stroke-width'),'4')
      assert.equal(await classic.getAttribute('stroke'),'var(--color-primary)')
      assert(await builder.getByRole('checkbox',{name:'Match divider to theme background'}).isChecked())
      await shot(builder,'theme-classic-split')
      await builder.getByRole('button',{name:'Arcade',exact:true}).click()
      // Use real range input keyboard interaction rather than synthetic renderer state.
      const slider=builder.getByRole('slider',{name:'Horizontal spring'})
      await slider.focus()
      await slider.press('ArrowRight')
      await builder.getByRole('textbox',{name:'Preset name'}).fill('QA Arcade')
      await builder.getByRole('button',{name:'Save preset',exact:true}).click()
      await builder.getByRole('button',{name:'Glide',exact:true}).click()
      await builder.getByPlaceholder('Theme name').fill('QA Split Theme')
      await builder.getByRole('button',{name:'Save as New Theme'}).click()
      const read=async()=> (await api(settings,'getAvailableThemes')).find(t=>t.name==='QA Split Theme')
      const stored=await eventually(read,'Theme file did not save')
      assert.equal(stored.detailSplitAction.restAngle,120)
      assert.equal(stored.detailSplitActionPresets[0].name,'QA Arcade')
      assert.equal(stored.detailSplitActionPresets[0].settings.horizontalBounce,31)
      await shot(builder,'theme-split-action')
      await builder.getByRole('button',{name:'Back to Appearance'}).click()
      await eventually(()=>builder.isClosed(),'Theme Builder did not close')
    },()=>settings)
  }catch(error){
    results.push({name:'Harness',status:'FAIL',error:error.stack});console.error(error.stack)
  }finally{
    fs.writeFileSync(path.join(output,'results.json'),JSON.stringify(results,null,2))
    if(app)await close().catch(e=>console.error(e))
    if(pageErrors.length||results.some(r=>r.status==='FAIL'))process.exitCode=1
  }
})()
