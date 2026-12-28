const { _electron: electron }=require('playwright')
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict')
const {spawnSync}=require('node:child_process')
assert(process.platform==='win32'&&process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted')
const root=path.resolve(process.env.ATLAS_UPGRADE_ROOT),out=path.resolve(process.env.ATLAS_QA_OUTPUT)
assert(root.startsWith(path.resolve(process.env.RUNNER_TEMP)+path.sep))
const registered=path.join(root,'Registered Stable'),portable=path.join(root,'Portable Stable'),runtime=path.join(root,'verified-new-runtime')
assert(!fs.existsSync(registered)&&!fs.existsSync(portable))
const old=path.join(root,'Atlas-Setup-0.9.18.exe'),next=path.join(root,'Atlas-Setup-0.9.18-nightly.584.exe')
const zip=path.join(root,'Atlas-0.9.18-nightly.584-windows-x64.zip')
const bytes=fs.readFileSync(zip+'.staged.json'),signature=fs.readFileSync(zip+'.staged.sig')
assert(crypto.verify(null,bytes,crypto.createPublicKey(fs.readFileSync('build/atlas-windows-update-public.pem')),signature))
const manifest=JSON.parse(bytes)
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
assert.equal(manifest.archive.sha256,hash(zip));assert.equal(manifest.version,'0.9.18-nightly.584')
const exeHash=hash(path.join(runtime,'Atlas.exe'));const results=[]
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
let app,main
function ps(code){const r=spawnSync('powershell.exe',['-NoProfile','-Command',code],{encoding:'utf8',timeout:120000});assert.equal(r.status,0,r.stderr);return r.stdout.trim()}
function setup(exe,target,updated=false){
  assert(target.startsWith(root+path.sep))
  const q=x=>"'"+x.replaceAll("'","''")+"'"
  return Number(ps(`$ErrorActionPreference='Stop';$p=Start-Process -FilePath ${q(exe)} -ArgumentList ${q('/S '+(updated?'--updated ':'')+'/D='+target)} -PassThru -Wait;Write-Output $p.ExitCode`))
}
const GUID='f959af4d-0d11-55fc-bf4d-c3e3a1b4f967'
function registry(){
  return JSON.parse(ps(`$a=Get-ItemProperty 'HKLM:\\Software\\${GUID}';$b=Get-ItemProperty 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${GUID}';@{path=$a.InstallLocation;version=$b.DisplayVersion}|ConvertTo-Json -Compress`))
}
async function api(method,...args){return main.evaluate(async ({method,args})=>window.electronAPI[method](...args),{method,args})}
async function eventually(fn,label,ms=60000){const end=Date.now()+ms;let last;while(Date.now()<end){try{const v=await fn();if(v)return v}catch(e){last=e}await sleep(250)}throw Error(label+': '+(last?.message||''))}
async function launch(folder,version){
  app=await electron.launch({executablePath:path.join(folder,'Atlas.exe'),args:['--no-sandbox','--disable-gpu'],cwd:folder,timeout:60000})
  main=await eventually(async()=>{for(const p of app.windows())if(await p.locator('[data-tour="Library"]').count().catch(()=>0))return p},'main window not rendered')
  assert.equal(await api('getVersion'),version)
  const pid=app.process().pid
  await app.evaluate(({app,BrowserWindow},filename)=>{
    const fs=process.getBuiltinModule('fs')
    const note=(event,extra={})=>{try{fs.appendFileSync(filename,JSON.stringify({time:new Date().toISOString(),pid:process.pid,event,...extra})+'\n')}catch{}}
    const watch=win=>{
      const id=win.id
      note('window-observed',{id})
      for(const event of ['close','closed'])win.on(event,()=>note('window-'+event,{id}))
      win.webContents.on('will-prevent-unload',()=>note('will-prevent-unload',{id}))
      win.webContents.on('destroyed',()=>note('contents-destroyed',{id}))
    }
    for(const win of BrowserWindow.getAllWindows())watch(win)
    app.on('browser-window-created',(_event,win)=>watch(win))
    for(const event of ['before-quit','will-quit','window-all-closed','quit'])app.on(event,()=>note(event))
    note('trace-ready')
  },path.join(out,'quit-'+pid+'.jsonl'))
  for(const label of ['Get Started','No','Skip']){const b=main.getByRole('button',{name:label,exact:true});if(await b.isVisible().catch(()=>false))await b.click();await sleep(400)}
  await api('setNsfwEnabled',false)
}
function nativeProcessSnapshot(pid){
  // Independently observe the actual Windows image, not a Playwright target.
  // No command lines or other user data: this runs only in the disposable VM.
  const r=spawnSync('powershell.exe',['-NoProfile','-Command',
    `Get-CimInstance Win32_Process -Filter "ProcessId = ${pid} OR ParentProcessId = ${pid}" | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath | ConvertTo-Json -Compress`],{encoding:'utf8',timeout:10000})
  console.log('Native process snapshot',pid,r.status,r.error?.message||'',r.stdout?.trim()||'(none)',r.stderr?.trim()||'')
}
function waitBounded(promise,ms){
  let timer
  return Promise.race([promise,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),ms)})]).finally(()=>clearTimeout(timer))
}
async function close(){
  if(!app)return
  const active=app,page=main,child=active.process(),pid=child.pid
  assert(Number.isInteger(pid)&&pid>0)
  const alreadyExited=()=>child.exitCode!==null||child.signalCode!==null
  const exited=alreadyExited()?Promise.resolve({code:child.exitCode,signal:child.signalCode}):new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})))
  active.once('close',()=>console.log('Electron application target closed',pid))
  page.once('close',()=>console.log('Renderer target closed',pid))
  console.log('Request normal client Quit, pid',pid,'renderer closed?',page.isClosed())
  // A rejected evaluate after a successful target shutdown is normal; log it
  // rather than hiding whether the original request ever reached the app.
  void page.evaluate(()=>window.electronAPI.quitApp()).then(
    value=>console.log('Quit IPC returned',pid,JSON.stringify(value)),
    error=>console.log('Quit IPC rejected',pid,error.message))
  let result=await waitBounded(exited,45000)
  if(!result){
    nativeProcessSnapshot(pid)
    console.log('Normal Quit did not exit within 45s; request Electron quit as fallback')
    void active.evaluate(({app,BrowserWindow})=>{
      const fs=process.getBuiltinModule('fs')
      fs.appendFileSync(process.env.ATLAS_QA_OUTPUT+'/quit-'+process.pid+'.jsonl',
        JSON.stringify({time:new Date().toISOString(),pid:process.pid,event:'fallback-app-quit',windows:BrowserWindow.getAllWindows().map(w=>({id:w.id,destroyed:w.isDestroyed(),visible:w.isVisible()}))})+'\n')
      app.quit()
    }).then(()=>console.log('Electron quit returned',pid),error=>console.log('Electron quit rejected',pid,error.message))
    result=await waitBounded(exited,25000)
  }
  app=null;main=null
  const trace=path.join(out,'quit-'+pid+'.jsonl')
  if(fs.existsSync(trace))console.log('Quit lifecycle',pid,fs.readFileSync(trace,'utf8'))
  if(!result){
    nativeProcessSnapshot(pid)
    // Stop only the unique disposable runner process; retain failure even if
    // the harness can kill it. A clean normal exit is still a release gate.
    child.kill()
    throw Error('Previous Atlas process did not exit cleanly after Quit')
  }
  console.log('Atlas process exited',JSON.stringify(result))
  assert.equal(result.code,0,'Atlas did not close successfully')
  assert.equal(result.signal,null)
  await sleep(1000)
}
async function shot(n){await main.screenshot({path:path.join(out,n+'.png'),timeout:20000})}
async function check(name,fn){try{await fn();results.push({name,status:'PASS'});console.log('PASS',name)}catch(e){results.push({name,status:'FAIL',error:e.stack});console.error('FAIL',name,e.stack);if(main&&!main.isClosed())await shot('failure-'+results.length).catch(()=>{});throw e}finally{fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(results,null,2))}}
async function seed(folder,title){
  await launch(folder,'0.9.18');const id=await api('addGame',{title,creator:'QA Migration',engine:'Unknown'})
  assert(Number.isInteger(id)&&id>0);assert((await api('setGameFavorite',id,true)).success)
  const collection=await api('createCollection',{name:title+' Collection'});assert(collection.success)
  assert((await api('addGameToCollection',{collectionId:collection.id,recordId:id})).success)
  const library=path.join(folder,'synthetic-library');fs.mkdirSync(library)
  assert((await api('saveSettings',{Library:{gameFolder:library}})).success)
  await main.reload();await eventually(async()=>await main.getByText(title,{exact:true}).count()>0,'old library row not visible')
  await shot(title.includes('Portable')?'02-old-portable':'01-old-registered')
  console.log('Old Stable fixture seeded',title,id)
  assert.equal((await api('getGame',id)).title,title)
  await close()
  const data=path.join(folder,'data')
  assert(fs.existsSync(path.join(data,'data.db')))
  fs.writeFileSync(path.join(data,'qa-sentinel.txt'),title)
  fs.mkdirSync(path.join(folder,'launchers'),{recursive:true})
  fs.writeFileSync(path.join(folder,'launchers','qa-sentinel.txt'),title+' launcher')
  return {id,title,collection:collection.id,library,folder,oldExe:hash(path.join(folder,'Atlas.exe'))}
}
function sentinels(info){assert.equal(fs.readFileSync(path.join(info.folder,'data','qa-sentinel.txt'),'utf8'),info.title);assert.equal(fs.readFileSync(path.join(info.folder,'launchers','qa-sentinel.txt'),'utf8'),info.title+' launcher')}
async function verifyNew(info,label){
  sentinels(info);assert.equal(hash(path.join(info.folder,'Atlas.exe')),exeHash)
  await launch(info.folder,'0.9.18-nightly.584')
  const game=await api('getGame',info.id);assert.equal(game.title,info.title);assert.equal(game.isFavorite,true)
  assert((await api('getCollectionsForGame',info.id)).includes(info.collection))
  assert.equal((await api('getConfig')).Library.gameFolder,info.library)
  await eventually(async()=>await main.getByText(info.title,{exact:true}).count()>0,'migrated record not visible')
  await shot(label);await close();sentinels(info)
}
;(async()=>{try{
  let reg,port
  await check('01 install exact Stable 555, seed real registered and portable clients',async()=>{
    ps(`if(Test-Path 'HKLM:\\Software\\${GUID}'){throw 'Unexpected existing Atlas installation'};if(Get-Process Atlas -ErrorAction SilentlyContinue){throw 'Unexpected Atlas process'}`)
    assert.equal(setup(old,registered),0)
    assert.equal(registry().version,'0.9.18')
    fs.cpSync(registered,portable,{recursive:true,filter:src=>!path.basename(src).startsWith('Uninstall')})
    fs.writeFileSync(path.join(portable,'portable.txt'),'')
    reg=await seed(registered,'QA Registered Stable')
    port=await seed(portable,'QA Portable Stable')
    assert.notEqual(reg.oldExe,exeHash)
  })
  await check('02 old installer-based update to separate portable is blocked; both real libraries unchanged',async()=>{
    assert.notEqual(setup(next,portable,true),0)
    assert.equal(registry().version,'0.9.18')
    for(const info of [reg,port]){sentinels(info);assert.equal(hash(path.join(info.folder,'Atlas.exe')),info.oldExe)}
  })
  await check('03 same-path manual installer upgrade from real Stable keeps library, launchers and registry identity',async()=>{
    assert.equal(setup(next,registered),0);const r=registry();assert.equal(r.version,'0.9.18-nightly.584');assert.equal(path.resolve(r.path),registered)
    sentinels(port);assert.equal(hash(path.join(portable,'Atlas.exe')),port.oldExe)
    await verifyNew(reg,'03-upgraded-registered')
  })
  await check('04 independently signed Windows ZIP manual bridge keeps separate portable DB, marker and settings',async()=>{
    for(const entry of manifest.files){
      const src=path.resolve(runtime,entry.path),dest=path.resolve(portable,entry.path)
      assert(src.startsWith(runtime+path.sep)&&dest.startsWith(portable+path.sep))
      assert.equal(hash(src),entry.sha256)
      fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(src,dest)
    }
    assert(fs.existsSync(path.join(portable,'portable.txt')))
    await verifyNew(port,'04-upgraded-portable')
    assert.equal(registry().version,'0.9.18-nightly.584');sentinels(reg)
  })
  await check('05 fully loaded sidebar and tiles agree after synthetic season merge (#557)',async()=>{
    await launch(port.folder,'0.9.18-nightly.584')
    const create=title=>api('addGame',{title,creator:'QA Merge',engine:'Unknown'})
    const left=await create('QA Merge One'),right=await create('QA Merge Two')
    const one=await api('createCollection',{name:'QA Season One'}),two=await api('createCollection',{name:'QA Season Two'})
    await api('addGameToCollection',{collectionId:one.id,recordId:left});await api('addGameToCollection',{collectionId:two.id,recordId:right})
    const atlasId=900000002
    await app.evaluate(async({app},atlasId)=>{
      const req=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json')
      await new Promise((resolve,reject)=>req('./electron/db/index.js').db.run('INSERT INTO atlas_data(atlas_id,title,creator) VALUES(?,?,?)',[atlasId,'QA Merge Fixture','QA Merge'],e=>e?reject(e):resolve()))
    },atlasId)
    await api('addAtlasMapping',left,atlasId);await api('addAtlasMapping',right,atlasId)
    await main.reload()
    const rowCount=async name=>(await main.locator('[title="'+name+'"]').first().locator('..').innerText()).trim().endsWith('1')
    await eventually(async()=>await rowCount('QA Season One')&&await rowCount('QA Season Two'),'pre-merge fixture rows not loaded')
    const merged=await api('applySeasonMerge',atlasId,left);assert(merged.success&&merged.merged)
    const memberships=await api('getCollectionsForGame',left);assert(memberships.includes(one.id)&&memberships.includes(two.id))
    await main.locator('[data-tour="Collections"]').click()
    await eventually(async()=>await rowCount('QA Season One')&&await rowCount('QA Season Two'),'sidebar collection count stale after merge')
    await shot('05-consistent-merge-collections')
    await close()
  })
} catch(e){console.error(e)}finally{await close().catch(()=>{});fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2));// A blocked Electron inspector can keep the driver alive even after the
    // test process is killed. Persist all results before ending a failed run.
    if(results.some(r=>r.status==='FAIL'))process.exit(1);process.exitCode=0}})()
