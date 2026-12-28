/* Disposable QA of an unmodified published Atlas package. Only native picker selections
 * and confirmation clicks for synthetic data are substituted; all app IPC, UI, DB,
 * download and backup implementations execute as shipped. */
const { _electron: electron } = require('playwright')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const root = path.resolve(process.env.ATLAS_QA_ROOT)
const exe = path.resolve(process.env.ATLAS_QA_EXE)
const output = path.resolve(process.env.ATLAS_QA_OUTPUT)
const version = process.env.ATLAS_QA_VERSION
const data = path.join(path.dirname(exe), 'data')
fs.mkdirSync(output, { recursive: true })
assert(exe.startsWith(root + path.sep), 'only a disposable extracted executable is allowed')
fs.writeFileSync(path.join(path.dirname(exe), 'portable.txt'), '')
assert(!fs.existsSync(data), 'refusing to reuse an existing library')
const home = path.join(root, 'qa-home')
fs.mkdirSync(home, { recursive: true })
const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home,'AppData','Roaming'),
  LOCALAPPDATA: path.join(home,'AppData','Local'), XDG_CONFIG_HOME: path.join(home,'config'), XDG_CACHE_HOME: path.join(home,'cache') }
for (const key of ['APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_CACHE_HOME']) fs.mkdirSync(env[key],{recursive:true})
const results = []
let app, main, settings, alpha, bravo, collection, archive, pendingId
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function eventually(fn, label, ms=45000) {
  const until=Date.now()+ms
  let last
  while(Date.now()<until) { try { const value=await fn(); if(value) return value }catch(e) {last=e} await sleep(300) }
  throw Error(label + (last ? ': '+last.message : ''))
}
async function api(page, method, ...args) { return page.evaluate(async ({method,args}) => await window.electronAPI[method](...args),{method,args}) }
async function shot(page, name) { if(page && !page.isClosed()) await page.screenshot({path:path.join(output,name+'.png'),timeout:20000}) }
async function check(name, fn, page=()=>main) {
  try { await fn(); results.push({name,status:'PASS'}); console.log('PASS',name) }
  catch(e) { results.push({name,status:'FAIL',error:e.stack}); console.error('FAIL',name,e.stack); await shot(page(), 'failure-'+results.length).catch(()=>{}) }
  finally {fs.writeFileSync(path.join(output,'results.json'),JSON.stringify(results,null,2))}
}
async function launch() {
  app=await electron.launch({executablePath:exe,args:['--no-sandbox','--disable-gpu','--disable-dev-shm-usage'],env,cwd:path.dirname(exe),timeout:60000})
  main=await eventually(async()=> {
    for (const page of app.windows()) if(await page.locator('[data-tour="Library"]').count().catch(()=>0)) return page
    return null
  },'main window did not load',90000)
  main.on('pageerror',e=>{fs.appendFileSync(path.join(output,'renderer-errors.txt'),e.stack+'\n')})
  await app.evaluate(({BrowserWindow})=> {const w=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('index.html')); if(w) w.setSize(1350,930)})
  return main
}
async function dismissWelcome() {
  for(const label of ['Get Started','No','Skip']) {
    const button=main.getByRole('button',{name:label,exact:true})
    if(await button.isVisible().catch(()=>false)) await button.click({timeout:5000})
    await sleep(500)
  }
}
async function openSettings() {
  if(settings&&!settings.isClosed()) return settings
  await main.locator('[data-tour="Settings"]').click()
  settings=await eventually(async()=> {
    for(const p of app.windows()) if(await p.locator('[data-tour="settings-Database"]').count().catch(()=>0))return p
  },'settings window not created')
  await app.evaluate(({BrowserWindow}) => { for(const w of BrowserWindow.getAllWindows()) if(w.webContents.getURL().includes('settings'))w.setSize(1220,940)})
  const skip=settings.getByRole('button',{name:'Skip',exact:true})
  if(await skip.isVisible().catch(()=>false))await skip.click()
  await settings.locator('[data-tour="settings-Database"]').click()
  await settings.getByText('Library database backup',{exact:true}).scrollIntoViewIfNeeded()
  return settings
}
async function close() {
  if(app){ await app.close().catch(()=>{}); app=null; settings=null; main=null; await sleep(1200) }
}
async function pickFile(file, confirmation=false) {
  await app.evaluate(({dialog}, v)=>{
    const original=dialog.showOpenDialog
    dialog.showOpenDialog=async (...args)=>{dialog.showOpenDialog=original;return {canceled:false,filePaths:[v.file]}}
    if(v.confirmation){const orig=dialog.showMessageBox;dialog.showMessageBox=async(...args)=>{
      const options=args.at(-1)
      if(options?.message==='Replace the Atlas database on next startup?'){dialog.showMessageBox=orig;return {response:0,checkboxChecked:false}}
      return orig(...args)
    }}
  },{file,confirmation})
}
async function coldBoot(label, expectedCount) {
  // The actual maintenance boot runs independently, never on the live database.
  // Its info dialog remains open after success. Capture the archived result and
  // acknowledge only that known completion dialog via the OS keyboard.
  const child=spawn(exe,['--no-sandbox','--disable-gpu','--disable-dev-shm-usage'],{env,cwd:path.dirname(exe),stdio:['ignore','pipe','pipe']})
  const log=fs.createWriteStream(path.join(output,label+'-process.log'))
  child.stdout.pipe(log); child.stderr.pipe(log)
  let exit
  child.on('exit',code=>exit=code)
  const dir=path.join(data,'backups')
  try{
    await eventually(()=> fs.existsSync(dir) && fs.readdirSync(dir).filter(x=>x.endsWith('.7z')).length>=expectedCount,'verified archive not created',120000)
    // Wait for named native completion dialog, not for a blind timer.
    if(process.platform==='win32') {
      const title = label==='backup'?'Atlas — verified library backup':'Atlas — database restore'
      const ps = `$w=New-Object -ComObject WScript.Shell; if($w.AppActivate('${title}')){Start-Sleep -Milliseconds 300;$w.SendKeys('{ESC}');exit 0};exit 1`
      await eventually(async()=>await new Promise(resolve=>spawn('powershell.exe',['-NoProfile','-Command',ps],{stdio:'ignore'}).on('exit',c=>resolve(c===0))),'completion dialog not found',45000)
    } else {
      // GTK title can be blank depending on host theme; xdotool searches exactly
      // for the named dialog if present. Otherwise report an unverified exit.
      const title=label==='backup'?'Atlas.*verified library backup':'Atlas.*database restore'
      await eventually(async()=>await new Promise(resolve=>spawn('bash',['-c','id=$(xdotool search --onlyvisible --name "$1" | tail -1); test -n "$id" && xdotool windowactivate --sync "$id" key Escape','qa',title],{stdio:'ignore'}).on('exit',c=>resolve(c===0))),'completion dialog not found',45000)
    }
    await eventually(()=>exit===0,'maintenance process did not exit successfully',30000)
  }finally{ if(exit===undefined) child.kill(); log.end(); await sleep(1000) }
}
;(async()=>{
  try {
    await check('01 actual packaged startup / portable, welcome and adult content disabled',async()=>{
      await launch()
      assert.equal(await api(main,'getVersion'),version)
      assert(await app.evaluate(({app})=>app.isPackaged))
      await shot(main,'01-welcome')
      await dismissWelcome()
      if(!(await api(main,'getNsfwStatus')).configured) await api(main,'setNsfwEnabled',false)
      assert.equal((await api(main,'getNsfwStatus')).enabled,false)
      assert(fs.existsSync(path.join(data,'data.db')))
      await shot(main,'02-empty-library')
    })
    assert(main,'main startup failed')
    await check('02 synthetic games, favorite, collection, high-water record identity (#424, #557)',async()=>{
      for(const title of ['QA Aurora','QA Borealis','QA Compass','QA Drift']) {
        const id=await api(main,'addGame',{title,creator:'QA Fixture',engine:'Unknown'})
        assert(Number.isInteger(id)&&id>0,JSON.stringify(id))
        if(title==='QA Aurora')alpha=id
        if(title==='QA Borealis')bravo=id
      }
      const fav=await api(main,'setGameFavorite',alpha,true);assert(fav.success,JSON.stringify(fav))
      collection=await api(main,'createCollection',{name:'QA Collection'});assert(collection.success,JSON.stringify(collection))
      assert((await api(main,'addGameToCollection',{collectionId:collection.id,recordId:alpha})).success)
      assert.equal((await api(main,'getGame',alpha)).title,'QA Aurora')
      const del=await api(main,'addGame',{title:'Temporary QA Title',creator:'QA Fixture',engine:'Unknown'})
      assert((await api(main,'deleteTitle',{recordId:del,deleteFiles:false,deleteArtworkFolder:false})).success)
      const next=await api(main,'addGame',{title:'QA Replacement',creator:'QA Fixture',engine:'Unknown'})
      assert(next>del,'record ID reused')
      await main.reload(); await main.locator('[data-tour="Library"]').waitFor({timeout:30000});await dismissWelcome()
      await eventually(async()=>await main.getByText('QA Aurora',{exact:true}).count()>0,'fixture library not rendered')
      await shot(main,'03-fixture-library')
    })
    await check('03 real navigation, Favorites, Collections, and detail UI (#92, #554, #555)',async()=>{
      await main.locator('[data-tour="Favorites"]').click()
      await eventually(async()=>await main.getByText('QA Aurora',{exact:true}).count()>0,'favorite missing')
      assert.equal(await main.getByText('QA Borealis',{exact:true}).count(),0)
      await shot(main,'04-favorites')
      await main.locator('[data-tour="Library"]').click()
      await main.getByText('QA Borealis',{exact:true}).first().waitFor({timeout:20000})
      await main.locator('[data-tour="Collections"]').click()
      await main.getByText('QA Collection',{exact:true}).first().waitFor({timeout:20000})
      await shot(main,'05-collections')
      await main.locator('[data-tour="Library"]').click()
      await main.getByText('QA Aurora',{exact:true}).first().dblclick()
      await sleep(1000);await shot(main,'06-detail')
    })
    await check('04 manual file adoption, explicit row selection and safe archive retention (#497, #547, #548)',async()=>{
      assert(alpha,'fixture failed')
      const zip=path.join(root,'fixture.zip');assert(fs.existsSync(zip))
      const digest=crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex')
      const enqueue=title=>api(main,'downloadsEnqueue',{recordId:alpha,title,creator:'QA Fixture',version:'1.0',url:'',onComplete:'add'})
      const a=await enqueue('QA Aurora unrelated archive name');const b=await enqueue('QA Aurora other row')
      assert(a.success&&b.success,JSON.stringify([a,b]))
      await pickFile(zip)
      const adopted=await api(main,'downloadsAttachFile',{id:a.id});assert(adopted.success,JSON.stringify(adopted))
      const rows=(await api(main,'downloadsList',{})).items
      const one=rows.find(x=>x.id===a.id), two=rows.find(x=>x.id===b.id)
      assert(['ready','done'].includes(one.state),JSON.stringify(one))
      assert.equal(two.state,'awaiting_file')
      await main.locator('[data-tour="Downloads"]').click();await sleep(700);await shot(main,'07-downloads-adopted')
      assert((await api(main,'downloadsRemove',{id:a.id,deleteFile:false})).success)
      assert(fs.existsSync(zip),'original manually attached archive was deleted')
      assert.equal(crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex'),digest)
      pendingId=b.id
      await shot(main,'08-downloads-after-removal')
    })
    await check('05 real Settings backup, retention and pending request (#319)',async()=>{
      await openSettings()
      const state=await api(settings,'getLibraryBackups');assert(state.success&&state.command,JSON.stringify(state))
      assert.equal(path.resolve(state.folder),path.resolve(data,'backups'))
      await settings.locator('#backup-keep').fill('2')
      await settings.getByRole('button',{name:'Save retention',exact:true}).click()
      await eventually(async()=> (await api(settings,'getLibraryBackups')).keep===2,'retention not saved')
      await settings.getByRole('button',{name:'Backup now (restart required)',exact:true}).click()
      await settings.getByRole('button',{name:'Schedule backup on next start',exact:true}).click()
      await eventually(async()=> (await api(settings,'getLibraryBackups')).pending,'request not saved')
      await shot(settings,'09-backup-pending')
    },()=>settings)
    await check('06 exclusive native offline backup and verified history (#319)',async()=>{
      assert((await api(settings,'getLibraryBackups')).pending,'backup not scheduled')
      await close(); await coldBoot('backup',1); await launch(); await dismissWelcome();await openSettings()
      const state=await api(settings,'getLibraryBackups');assert(state.success&&!state.pending&&state.archives.length===1,JSON.stringify(state))
      archive=path.join(state.folder,state.archives[0].name);assert(fs.statSync(archive).size>0)
      await settings.getByText('Backup history (1)',{exact:true}).click()
      await shot(settings,'10-backup-history')
      assert.equal((await api(main,'getGame',alpha)).title,'QA Aurora')
    },()=>settings)
    await check('07 verified native restore stages then replaces DB, retains config and rolls back (#319)',async()=>{
      assert(archive,'backup failed')
      const extra=await api(main,'addGame',{title:'QA Added After Backup',creator:'QA Fixture',engine:'Unknown'})
      assert((await api(main,'getGame',extra)).title==='QA Added After Backup')
      const before=await api(main,'getConfig')
      await pickFile(archive,true)
      await settings.getByRole('button',{name:'Restore database from archive…',exact:true}).click()
      await eventually(async()=> (await api(settings,'getLibraryBackups')).restorePending,'restore not scheduled')
      assert.equal((await api(main,'getGame',extra)).title,'QA Added After Backup')
      await shot(settings,'11-restore-pending')
      await close(); await coldBoot('restore',2); await launch();await dismissWelcome();await openSettings()
      const state=await api(settings,'getLibraryBackups')
      assert(state.success&&!state.restorePending&&state.archives.length>=2,JSON.stringify(state))
      assert.equal((await api(main,'getGame',alpha)).title,'QA Aurora')
      const list=await api(main,'getGames',{includeUninstalled:true})
      assert(!list.some(x=>x.title==='QA Added After Backup'),'restored DB retained post-backup row')
      const after=await api(main,'getConfig');assert.deepEqual(after.Library,before.Library)
      if(pendingId){const row=(await api(main,'downloadsList',{})).items.find(x=>x.id===pendingId);assert(row&&row.state==='paused'&&!row.filePath,JSON.stringify(row))}
      await shot(settings,'12-restored-history')
    },()=>settings)
  } catch(e){results.push({name:'suite prerequisite',status:'FAIL',error:e.stack});console.error(e)}
  finally{await close();fs.writeFileSync(path.join(output,'results.json'),JSON.stringify(results,null,2)); console.log(JSON.stringify(results,null,2));process.exitCode=results.some(x=>x.status!=='PASS')?1:0}
})()
