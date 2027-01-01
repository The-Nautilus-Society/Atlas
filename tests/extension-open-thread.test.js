import {test,expect,vi} from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import {JSDOM} from 'jsdom'

const runtimeScript=file=>fs.readFileSync(path.join(__dirname,'..','extension',file),'utf8')
const forumThread='https://f95zone.to/threads/fixture.34/page-2?ignored=1#post'
const canonical='https://f95zone.to/threads/34/'

test('background accepts its own popup and exact content tab, denies spoofed source and reports missing',async()=>{
  let receive
  const calls=[]
  const fakeApi={
    runtime:{id:'fixture-extension',getURL:file=>'chrome-extension://fixture-extension/'+file,
      onMessage:{addListener:fn=>{receive=fn}},onInstalled:{addListener:()=>{}}},
    storage:{local:{get:async()=>({rpcToken:'paired-test-token'})},onChanged:{addListener:()=>{}}},
  }
  const replies=[200,200,404]
  const context=vm.createContext({chrome:fakeApi,URL,console,setTimeout:fn=>fn(),
    fetch:async(url,opts)=>{
      calls.push({url,opts})
      const status=replies.shift()
      return {status,ok:status===200,json:async()=>({error:'No matching title in Atlas.'})}
    }})
  vm.runInContext(runtimeScript('compat.js'),context)
  vm.runInContext(runtimeScript('background.js'),context)
  const request=(sender,url=canonical,wake=false)=>new Promise(resolve=>receive({action:'open_atlas_thread',url,wake},sender,resolve))
  // Popup senders can omit URL, but must be our own runtime ID.
  expect(await request({id:'fixture-extension'})).toEqual({ok:true})
  expect(await request({id:'fixture-extension',tab:{url:forumThread},frameId:0})).toEqual({ok:true})
  expect(await request({id:'wrong-extension',tab:{url:forumThread},frameId:0})).toMatchObject({ok:false})
  expect(await request({id:'fixture-extension',tab:{url:forumThread},frameId:0},'https://lewdcorner.com/threads/34/')).toMatchObject({ok:false})
  expect(await request({id:'fixture-extension',tab:{url:forumThread},frameId:1})).toMatchObject({ok:false})
  expect(await request({id:'fixture-extension'})).toEqual({ok:false,error:'No matching title in Atlas.'})
  expect(calls).toHaveLength(3)
  for(const call of calls){
    expect(call.url).toBe('http://127.0.0.1:57096/api/window/show')
    expect(call.opts.headers['X-Atlas-Token']).toBe('paired-test-token')
    expect(JSON.parse(call.opts.body)).toEqual({url:canonical})
  }
})

test('cold worker retries only offline/starting and does not retry unauthorized or missing titles',async()=>{
  let receive
  const replies=[null,503,200,401]
  const fetch=vi.fn(async()=>{
    const status=replies.shift()
    if(status===null)throw Error('offline')
    return {status,ok:status===200,json:async()=>({})}
  })
  const context=vm.createContext({URL,console,fetch,setTimeout:fn=>fn(),chrome:{
    runtime:{id:'fixture-extension',getURL:file=>'chrome-extension://fixture-extension/'+file,onMessage:{addListener:fn=>{receive=fn}},onInstalled:{addListener:()=>{}}},
    storage:{local:{get:async()=>({rpcToken:'paired-test-token'})},onChanged:{addListener:()=>{}}},
  }})
  vm.runInContext(runtimeScript('compat.js'),context)
  vm.runInContext(runtimeScript('background.js'),context)
  const open=()=>new Promise(resolve=>receive({action:'open_atlas_thread',url:canonical,wake:true},{id:'fixture-extension'},resolve))
  expect(await open()).toEqual({ok:true})
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(await open()).toEqual({ok:false,error:'Re-pair the extension in Atlas Settings.'})
  expect(fetch).toHaveBeenCalledTimes(4)
})

test.each([['Open in F95zone Library','p-title-pageAction'],['F95Zone Library','p-title-pageAction'],['Open in F95zone Library','block-outer-opposite']])('in-thread action beside %s in %s is distinct, hide-off by default and reversible',async(label,area)=>{
  const dom=new JSDOM('<body>'+(area==='block-outer-opposite'?'<header><div class="p-title-pageAction"></div></header>':'')+'<div class="'+area+'"><a id="official" class="button" href="/library/add">'+label+'</a><button id="unrelated">Other</button></div><a id="nav">Open in F95zone Library</a></body>',{url:forumThread,runScripts:'outside-only'})
  const window=dom.window,messages=[]
  let storageChanged
  const observers=[]
  const NativeMutationObserver=window.MutationObserver
  window.MutationObserver=class extends NativeMutationObserver{constructor(callback){super(callback);observers.push(this)}}
  try{
    window.chrome={
      runtime:{getURL:file=>file,onMessage:{addListener:()=>{}},sendMessage:async message=>{
        messages.push(message)
        return message.action==='get_data'?{games:[],settings:{},connection:'connected'}:{ok:true}
      }},
      storage:{local:{get:async()=>({})},onChanged:{addListener:fn=>{storageChanged=fn}}},
    }
    window.eval(runtimeScript('compat.js'))
    const ready=new Promise(resolve=>window.addEventListener('load',resolve,{once:true}))
    window.eval(runtimeScript('content.js'))
    await ready;await new Promise(resolve=>setTimeout(resolve,0))
    const official=window.document.getElementById('official'),btn=window.document.getElementById('atlas-open-thread')
    expect(btn.nextElementSibling).toBe(official)
    expect(btn.textContent).toBe('Open in Atlas')
    const style=window.document.createElement('style')
    style.textContent='#official { background: #b91c1c; color: #fff; }'+runtimeScript('styles/overlay.css')
    window.document.head.appendChild(style)
    expect(window.getComputedStyle(btn).backgroundColor).toBe('rgb(14, 116, 144)')
    expect(window.getComputedStyle(btn).color).toBe('rgb(255, 255, 255)')
    expect(window.getComputedStyle(btn).backgroundColor).not.toBe(window.getComputedStyle(official).backgroundColor)
    expect(official.classList.contains('atlas-hidden-official-library')).toBe(false)
    storageChanged({hideOfficialF95Library:{newValue:true}},'local')
    expect(official.classList.contains('atlas-hidden-official-library')).toBe(true)
    expect(window.document.getElementById('nav').classList.contains('atlas-hidden-official-library')).toBe(false)
    storageChanged({hideOfficialF95Library:{newValue:false}},'local')
    expect(official.classList.contains('atlas-hidden-official-library')).toBe(false)
    window.document.body.appendChild(window.document.createElement('div'))
    await new Promise(resolve=>setTimeout(resolve,0))
    expect(window.document.querySelectorAll('#atlas-open-thread')).toHaveLength(1)
    const click=new window.MouseEvent('click',{bubbles:true,cancelable:true})
    btn.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
    expect(messages.find(row=>row.action==='open_atlas_thread')).toEqual({action:'open_atlas_thread',url:canonical,wake:false})
  }finally{for(const observer of observers)observer.disconnect();window.close()}
})

test('thread toolbar attaches before the library sync finishes and follows late official actions',async()=>{
  const dom=new JSDOM('<body><div class="p-title-pageAction"></div><div class="block-outer-opposite"></div></body>',{url:forumThread,runScripts:'outside-only'})
  const window=dom.window
  let finish
  const observers=[]
  const NativeMutationObserver=window.MutationObserver
  window.MutationObserver=class extends NativeMutationObserver{constructor(callback){super(callback);observers.push(this)}}
  try{
    window.chrome={
      runtime:{getURL:file=>file,onMessage:{addListener:()=>{}},sendMessage:message=>message.action==='get_data'?new Promise(resolve=>{finish=resolve}):Promise.resolve({ok:true})},
      storage:{local:{get:async()=>({hideOfficialF95Library:true})},onChanged:{addListener:()=>{}}},
    }
    window.eval(runtimeScript('compat.js'))
    const ready=new Promise(resolve=>window.addEventListener('load',resolve,{once:true}))
    window.eval(runtimeScript('content.js'))
    await ready;await new Promise(resolve=>setTimeout(resolve,0))
    const toolbar=window.document.querySelector('.block-outer-opposite')
    expect(toolbar.querySelector('#atlas-open-thread')).toBeTruthy()
    toolbar.insertAdjacentHTML('afterbegin','<a class="button" id="official">Open in F95zone Library</a>')
    await new Promise(resolve=>setTimeout(resolve,0))
    const official=window.document.getElementById('official')
    expect(toolbar.firstElementChild.id).toBe('atlas-open-thread')
    expect(toolbar.firstElementChild.nextElementSibling).toBe(official)
    expect(official.classList.contains('atlas-hidden-official-library')).toBe(true)
    finish({games:[],settings:{},connection:'connected'})
    await new Promise(resolve=>setTimeout(resolve,0))
    expect(window.document.querySelectorAll('#atlas-open-thread')).toHaveLength(1)
  }finally{for(const observer of observers)observer.disconnect();window.close()}
})

test.each([['f95',forumThread,'<a id="official" class="button">Open in F95zone Library</a>'],['lc','https://lewdcorner.com/threads/fixture.34/page-2','<a id="ignore" class="button">Ignore thread</a><a class="button">Jump to new</a><a class="button">+ Add to My Games</a><a class="button">Watch</a>']])('maintainer refresh remains independent and Atlas controls lead the %s toolbar',async(source,url,actions)=>{
  const dom=new JSDOM('<body><h1 class="p-title-value">Example</h1><div class="block-outer-opposite">'+actions+'</div></body>',{url,runScripts:'outside-only'})
  const window=dom.window,messages=[]
  let enabled=true,storageChanged, floating=false
  const observers=[]
  const NativeMutationObserver=window.MutationObserver
  window.MutationObserver=class extends NativeMutationObserver{constructor(callback){super(callback);observers.push(this)}}
  try{
    window.chrome={
      runtime:{getURL:file=>file,onMessage:{addListener:()=>{}},sendMessage:async message=>{messages.push(message);return message.action==='get_data'?{games:[],connection:'connected',settings:{thread_palette:{primary:'#132435',secondary:'#243546',border:'#567890',text:'#eeeeee',accent:'#aabbcc',muted:'url(https://invalid.test/)'}}}:{ok:true,data:{}}}},
      storage:{local:{get:async()=>({showQueueRefresh:enabled,floatThreadActions:floating})},onChanged:{addListener:fn=>{storageChanged=fn}}},
    }
    window.eval(runtimeScript('compat.js'))
    const ready=new Promise(resolve=>window.addEventListener('load',resolve,{once:true}))
    window.eval(runtimeScript('content.js'))
    await ready;await new Promise(resolve=>setTimeout(resolve,0))
    const open=window.document.getElementById('atlas-open-thread'),refresh=window.document.getElementById('atlas-queue-btn')
    expect(window.document.querySelector('.block-outer-opposite').firstElementChild).toBe(open)
    expect(open.nextElementSibling).toBe(refresh)
    expect(refresh.nextElementSibling.id).toBe(source==='lc'?'ignore':'official')
    expect(open.classList.contains('atlas-has-refresh')).toBe(true)
    const style=window.document.createElement('style');style.textContent=runtimeScript('styles/overlay.css');window.document.head.appendChild(style)
    expect(window.getComputedStyle(open).height).toBe(window.getComputedStyle(refresh).height)
    expect(window.getComputedStyle(refresh).marginLeft).toBe('0px')
    expect(window.getComputedStyle(open).marginRight).toBe('0px')
    expect(window.getComputedStyle(refresh).marginRight).toBe('6px')
    const toolbar=open.parentElement
    toolbar.insertAdjacentHTML('afterbegin','<button id="late-action">New forum action</button>')
    await new Promise(resolve=>setTimeout(resolve,0))
    expect(toolbar.firstElementChild).toBe(open)
    expect(open.nextElementSibling).toBe(refresh)
    expect(refresh.nextElementSibling.id).toBe('late-action')
    storageChanged({hideOfficialF95Library:{newValue:true}},'local')
    expect(toolbar.querySelectorAll('.atlas-hidden-official-library')).toHaveLength(source==='f95'?1:0)
    expect(window.document.querySelectorAll('#atlas-queue-btn')).toHaveLength(1)
    refresh.click()
    await new Promise(resolve=>setTimeout(resolve,0))
    expect(messages.find(message=>message.action==='queue_f95_refresh')).toEqual({action:'queue_f95_refresh',f95Id:34,source})
    expect(messages.some(message=>message.action==='open_atlas_thread')).toBe(false)
    floating=true;storageChanged({floatThreadActions:{newValue:true}},'local')
    await new Promise(resolve=>setTimeout(resolve,0))
    const panel=window.document.getElementById('atlas-thread-panel')
    expect(panel).toBeTruthy()
    expect(messages.filter(message=>message.action==='get_data')).toEqual([{action:'get_data'},{action:'get_data',includePalette:true}])
    expect(panel.contains(open)).toBe(true)
    expect(open.nextElementSibling).toBe(refresh)
    expect(window.getComputedStyle(panel).position).toBe('fixed')
    expect(panel.style.getPropertyValue('--atlas-panel-primary')).toBe('#132435')
    expect(panel.style.getPropertyValue('--atlas-panel-muted')).toBe('')
    floating=false;storageChanged({floatThreadActions:{newValue:false}},'local')
    await new Promise(resolve=>setTimeout(resolve,0))
    expect(window.document.getElementById('atlas-thread-panel')).toBeNull()
    expect(toolbar.firstElementChild).toBe(open)
    expect(open.nextElementSibling).toBe(refresh)
    enabled=false;storageChanged({showQueueRefresh:{newValue:false}},'local')
    await new Promise(resolve=>setTimeout(resolve,0))
    expect(window.document.getElementById('atlas-queue-btn')).toBeNull()
    expect(open.classList.contains('atlas-has-refresh')).toBe(false)
    expect(window.getComputedStyle(open).marginRight).toBe('6px')
    expect(toolbar.firstElementChild).toBe(open)
    expect(window.document.getElementById('atlas-open-thread')).toBe(open)
  }finally{for(const observer of observers)observer.disconnect();window.close()}
})

test('unpacked extension checks paired status and reloads only once per newer bundle across worker restarts',async()=>{
  const stored={rpcToken:'paired-test-token'}
  const reload=vi.fn()
  let status={extensionVersion:'1.2.6'},installType='development',version='1.2.5',offline=false
  const fetch=vi.fn(async()=>offline?{ok:false,status:401}:{ok:true,json:async()=>status})
  const start=()=>{
    let onAlarm,receive
    const create=vi.fn()
    const api={
      runtime:{id:'fixture-extension',getURL:file=>'chrome-extension://fixture-extension/'+file,getManifest:()=>({version}),reload,onMessage:{addListener:fn=>{receive=fn}},onInstalled:{addListener:()=>{}}},
      management:{getSelf:async()=>({installType})},
      alarms:{get:async()=>null,create,onAlarm:{addListener:fn=>{onAlarm=fn}}},
      storage:{local:{get:async()=>({...stored}),set:async value=>Object.assign(stored,value),remove:async key=>delete stored[key]},onChanged:{addListener:()=>{}}},
    }
    const context=vm.createContext({chrome:api,URL,console,fetch,AbortSignal,setTimeout:fn=>fn()})
    vm.runInContext(runtimeScript('compat.js'),context)
    vm.runInContext(runtimeScript('background.js'),context)
    return {create,alarm:()=>onAlarm({name:'atlas-extension-version'}),receive}
  }
  let worker=start()
  await new Promise(resolve=>setTimeout(resolve,0))
  expect(worker.create).toHaveBeenCalledWith('atlas-extension-version',{periodInMinutes:2})
  await worker.alarm()
  expect(reload).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:57096/api/status',expect.objectContaining({headers:expect.objectContaining({'X-Atlas-Token':'paired-test-token'}),redirect:'error'}))
  worker=start()
  await worker.alarm()
  expect(reload).toHaveBeenCalledOnce()
  status={extensionVersion:'1.2.7'};offline=true
  await worker.alarm()
  expect(reload).toHaveBeenCalledOnce()
  offline=false;installType='normal'
  await worker.alarm()
  expect(reload).toHaveBeenCalledOnce()
  const storeWorker=start()
  await new Promise(resolve=>setTimeout(resolve,0))
  expect(storeWorker.create).not.toHaveBeenCalled()
  installType='development';version='1.2.10'
  await worker.alarm()
  expect(reload).toHaveBeenCalledOnce()
  version='1.2.5';stored.rpcToken='';worker=start()
  await worker.alarm()
  expect(reload).toHaveBeenCalledOnce()
  stored.rpcToken='paired-test-token';worker=start()
  await worker.alarm()
  expect(reload).toHaveBeenCalledTimes(2)
  // No automatic reload while a user is opening a title.
  status={extensionVersion:'1.2.8'}
  let resolveOpen
  fetch.mockImplementation(async url=>url.endsWith('/api/window/show')?new Promise(resolve=>{resolveOpen=resolve}):{ok:true,json:async()=>status})
  worker=start()
  const opened=new Promise(resolve=>worker.receive({action:'open_atlas_thread',url:canonical},
    {id:'fixture-extension',tab:{url:forumThread},frameId:0},resolve))
  await new Promise(resolve=>setTimeout(resolve,0))
  expect(resolveOpen).toBeTypeOf('function')
  await worker.alarm()
  expect(reload).toHaveBeenCalledTimes(2)
  resolveOpen({ok:true,status:200,json:async()=>({})})
  expect(await opened).toEqual({ok:true})
  await worker.alarm()
  expect(reload).toHaveBeenCalledTimes(3)
})
