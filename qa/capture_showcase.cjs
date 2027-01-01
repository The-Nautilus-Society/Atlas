/* Actual native screenshot views, invoked only by the isolated packaged QA
 * driver after the reviewed release package and fresh synthetic DB are ready. */
'use strict'
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const crypto=require('node:crypto')
const {restoreIconStyles,assetPins}=require('./showcase-fonts.cjs')

async function captureShowcase({root,output,app,main,nav,card,appear,getSettings,eventually}){
  const provenance=JSON.parse(fs.readFileSync(path.join(root,'showcase-provenance.json'),'utf8'))
  assert.equal(provenance.sampleData,true)
  assert.equal(provenance.sfwReviewed,false)
  const screenshots=[]
  const sizeWindow=async (target,width=1440,height=1000)=>app.evaluate(({BrowserWindow},args)=>{
    const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes(args.target))
    if(!win)throw Error('Screenshot window not found')
    win.setSize(args.width,args.height)
  },{target,width,height})
  const loaded=async locator=>await locator.evaluateAll(images=>images.filter(img=>img.complete&&img.naturalWidth>=300&&img.getBoundingClientRect().width>20).length)
  const shot=async(page,id,alt,caption)=>{
    assert.equal(await page.evaluate(()=>document.visibilityState),'visible')
    await restoreIconStyles(page)
    await page.waitForTimeout(400)
    const file=id+'.png'
    const bytes=await page.screenshot({path:path.join(output,file),timeout:15000})
    assert(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))
    const w=bytes.readUInt32BE(16),h=bytes.readUInt32BE(20)
    assert(w>=1000&&h>=700&&w<=3840&&h<=2160,'Screenshot viewport is outside expected dimensions')
    screenshots.push({id,file,width:w,height:h,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),alt,caption})
  }

  await sizeWindow('index.html',1800,1100)
  await nav('Library').click()
  const title='Northbound [Sample]'
  await card(title).first().waitFor({timeout:25000})
  await eventually(async()=>await loaded(main.locator('.banner-root img'))>=6,'Sample library banner artwork did not render')
  // Let the actual offline startup progress bar clear naturally before capturing.
  await main.waitForTimeout(5000)
  await main.getByText(/Error: connect ECONNREFUSED|Checking database updates/).waitFor({state:'hidden',timeout:20000})
  await shot(main,'library','Atlas library banner gallery with fictional sample titles','A searchable gallery of your game library')

  await card(title).first().click()
  await main.getByRole('heading',{name:title,exact:true}).waitFor()
  await eventually(async()=>await loaded(main.locator('img[src*="sample-preview-"]'))>=4,'Actual sample preview grid did not render')
  await shot(main,'detail','Atlas detail page with a fictional title, original sample artwork and preview panels','Configurable title details and preview panels')

  // The real launch menu is useful without opening an authenticated provider
  // thread, enqueueing any download, or synthesizing download progress.
  await nav('Queues').click()
  const menu=main.getByRole('menu',{name:'Queues',exact:true})
  await menu.waitFor()
  await menu.getByRole('menuitem',{name:/Favorites First/}).waitFor()
  await shot(main,'queues','Atlas Queues menu over the sample title detail page','Choose an appropriate review or discovery queue')
  await main.keyboard.press('Escape')

  await sizeWindow('index.html',1800,1400)
  await nav('Home').click()
  const home=main.getByRole('main',{name:'Home dashboard'})
  await home.waitFor()
  await home.getByRole('region',{name:'Library overview'}).waitFor()
  await home.getByRole('img',{name:'Download speed, currently 0 B/s'}).waitFor()
  const incoming=home.getByRole('region',{name:'Incoming titles'})
  await incoming.waitFor()
  await eventually(async()=>await loaded(incoming.locator('img'))>=2,'Sample incoming titles did not render')
  await eventually(async()=>await incoming.locator('img').first().evaluate(img=>img.getBoundingClientRect().bottom<=window.innerHeight),'Incoming titles are below screenshot viewport')
  await shot(main,'home','Atlas Home dashboard with sample library statistics, idle download graph and incoming titles','Local library, storage, activity and incoming recommendations')

  await appear()
  const settings=getSettings()
  await sizeWindow('settings')
  await settings.locator('[data-tour="settings-Recommendations"]').click()
  await settings.getByRole('combobox',{name:'Weight preset'}).selectOption('favorites-first')
  const preview=settings.getByRole('region',{name:'Live recommendation preview'})
  await preview.waitFor()
  await eventually(async()=>await loaded(preview.locator('img'))>=4,'Live recommendation preview sample artwork did not render')
  await shot(settings,'recommendations','Atlas Recommendations settings with editable weights and actual sample title preview','Tune recommendation weights and preview eligible titles')

  await settings.locator('[data-tour="settings-Appearance"]').click()
  await settings.getByRole('button',{name:'Open Theme Builder'}).click()
  const builder=await eventually(async()=>{
    for(const page of app.windows())if(await page.getByRole('button',{name:'Play / Update',exact:true}).count().catch(()=>0))return page
  },'Actual Theme Builder did not open')
  await sizeWindow('themebuilder.html')
  await builder.getByRole('button',{name:'Play / Update',exact:true}).click()
  await builder.getByRole('button',{name:'Arcade',exact:true}).click()
  await builder.getByRole('group',{name:'Play and Update'}).waitFor()
  await shot(builder,'theme','Atlas Theme Builder Play and Update controls and animation presets','Configure the appearance and motion of the Play/Update action')
  assert.equal(screenshots.length,6)

  // A reviewer must inspect every image before promoting this file to the
  // website's manifest.json. Never automatically set the human SFW flag.
  fs.writeFileSync(path.join(output,'manifest.unreviewed.json'),JSON.stringify({
    ...provenance,capturedAt:new Date().toISOString(),staticIconAssets:assetPins,screenshots
  },null,2),{flag:'wx'})
}
module.exports={captureShowcase}
