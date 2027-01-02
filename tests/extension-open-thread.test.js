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
    expect(btn.parentElement.nextElementSibling).toBe(official)
    expect(btn.nextElementSibling.id).toBe('atlas-download-thread')
    expect(btn.textContent).toBe('Open in Atlas')
    const style=window.document.createElement('style')
    style.textContent='#official { background: #b91c1c; color: #fff; }'+runtimeScript('styles/overlay.css')
    window.document.head.appendChild(style)
    // jsdom does not resolve custom properties, so the isolated Atlas defaults
    // are asserted from the stylesheet that still carries the teal fallbacks.
    const overlay=runtimeScript('styles/overlay.css')
    expect(overlay).toMatch(/background: var\(--atlas-accent, #0e7490\) !important/)
    expect(overlay).toMatch(/color: var\(--atlas-on-accent, #fff\) !important/)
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
    expect(toolbar.firstElementChild.id).toBe('atlas-thread-actions')
    expect(toolbar.firstElementChild.firstElementChild.id).toBe('atlas-open-thread')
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
      runtime:{getURL:file=>file,onMessage:{addListener:()=>{}},sendMessage:async message=>{messages.push(message);return message.action==='get_data'?{games:[],connection:'connected',settings:{}}:message.action==='get_thread_palette'?{palette:{primary:'#132435',secondary:'#243546',border:'#567890',text:'#eeeeee',accent:'#aabbcc',muted:'url(https://invalid.test/)'}}:{ok:true,data:{}}}},
      storage:{local:{get:async()=>({showQueueRefresh:enabled,floatThreadActions:floating})},onChanged:{addListener:fn=>{storageChanged=fn}}},
    }
    window.eval(runtimeScript('compat.js'))
    const ready=new Promise(resolve=>window.addEventListener('load',resolve,{once:true}))
    window.eval(runtimeScript('content.js'))
    await ready;await new Promise(resolve=>setTimeout(resolve,0))
    const open=window.document.getElementById('atlas-open-thread'),refresh=window.document.getElementById('atlas-queue-btn')
    const group=open.parentElement,download=window.document.getElementById('atlas-download-thread')
    const toolbar=group.parentElement
    expect(window.document.querySelector('.block-outer-opposite').firstElementChild).toBe(group)
    expect(open.nextElementSibling).toBe(download)
    expect(download.nextElementSibling).toBe(refresh)
    expect(group.nextElementSibling.id).toBe(source==='lc'?'ignore':'official')
    expect(download.classList.contains('atlas-has-refresh')).toBe(true)
    expect(refresh.textContent).toBe('↻')
    expect(refresh.getAttribute('aria-label')).toBe('Refresh AtlasDB')
    const style=window.document.createElement('style');style.textContent='.button {min-height:48px!important;padding:20px!important}'+runtimeScript('styles/overlay.css');window.document.head.appendChild(style)
    expect(window.getComputedStyle(open).height).toBe(window.getComputedStyle(refresh).height)
    expect(window.getComputedStyle(open).minHeight).toBe('26px')
    expect(window.getComputedStyle(download).height).toBe('26px')
    expect(window.getComputedStyle(refresh).width).toBe('26px')
    expect(window.getComputedStyle(refresh).marginLeft).toBe('0px')
    expect(window.getComputedStyle(group).marginRight).toBe('6px')
    toolbar.insertAdjacentHTML('afterbegin','<button id="late-action">New forum action</button>')
    await new Promise(resolve=>setTimeout(resolve,0))
    expect(toolbar.firstElementChild).toBe(group)
    expect(open.nextElementSibling).toBe(download)
    expect(download.nextElementSibling).toBe(refresh)
    expect(group.nextElementSibling.id).toBe('late-action')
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
    expect(messages.filter(message=>message.action==='get_data')).toEqual([{action:'get_data'}])
    expect(messages.filter(message=>message.action==='get_thread_palette').length).toBeGreaterThan(0)
    expect(panel.contains(open)).toBe(true)
    expect(download.nextElementSibling).toBe(refresh)
    expect(window.getComputedStyle(panel).position).toBe('fixed')
    expect(panel.style.getPropertyValue('--atlas-panel-primary')).toBe('#132435')
    expect(panel.style.getPropertyValue('--atlas-panel-muted')).toBe('')
    floating=false;storageChanged({floatThreadActions:{newValue:false}},'local')
    await new Promise(resolve=>setTimeout(resolve,0))
    expect(window.document.getElementById('atlas-thread-panel')).toBeNull()
    expect(toolbar.firstElementChild).toBe(group)
    expect(download.nextElementSibling).toBe(refresh)
    enabled=false;storageChanged({showQueueRefresh:{newValue:false}},'local')
    await new Promise(resolve=>setTimeout(resolve,0))
    expect(window.document.getElementById('atlas-queue-btn')).toBeNull()
    expect(download.classList.contains('atlas-has-refresh')).toBe(false)
    expect(window.getComputedStyle(group).marginRight).toBe('6px')
    expect(toolbar.firstElementChild).toBe(group)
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

test('background download selection requires own top-level exact thread and polls rather than reposting',async()=>{
  let receive
  const calls=[]
  const results=[{status:202,body:{id:'12345678-1234-1234-1234-123456789abc',state:'pending'}},{status:200,body:{state:'pending'}},{status:200,body:{state:'queued',id:17,message:'Queued in Atlas.'}}]
  const context=vm.createContext({URL,console,AbortSignal,setTimeout:fn=>fn(),chrome:{
    runtime:{id:'fixture-extension',getURL:file=>'chrome-extension://fixture-extension/'+file,onMessage:{addListener:fn=>{receive=fn}},onInstalled:{addListener:()=>{}}},
    storage:{local:{get:async()=>({rpcToken:'paired-test-token'})},onChanged:{addListener:()=>{}}},
  },fetch:async(url,opts)=>{calls.push({url,opts});const r=results.shift();return {status:r.status,ok:r.status<400,json:async()=>r.body}}})
  vm.runInContext(runtimeScript('compat.js'),context);vm.runInContext(runtimeScript('background.js'),context)
  const send=(sender,thread=canonical)=>new Promise(resolve=>receive({action:'download_atlas_link',thread,mirror:'https://pixeldrain.com/u/Fixture'},sender,resolve))
  const own={id:'fixture-extension',tab:{url:forumThread},frameId:0}
  expect(await send({...own,frameId:1})).toMatchObject({state:'error'})
  expect(await send({...own,id:'other-extension'})).toMatchObject({state:'error'})
  expect(await send(own,'https://lewdcorner.com/threads/34/')).toMatchObject({state:'error'})
  expect(await send({id:'fixture-extension'})).toMatchObject({state:'error'})
  expect(calls).toHaveLength(0)
  expect(await send(own)).toEqual({state:'queued',id:17,message:'Queued in Atlas.'})
  expect(calls).toHaveLength(3)
  expect(calls[0].url).toBe('http://127.0.0.1:57096/api/downloads/picked')
  expect(JSON.parse(calls[0].opts.body)).toEqual({thread:canonical,mirror:'https://pixeldrain.com/u/Fixture'})
  expect(calls[0].opts.method).toBe('POST')
  expect(calls.slice(1).every(c=>!c.opts.method&&c.url.includes('?id=12345678-1234-1234-1234-123456789abc'))).toBe(true)
  expect(calls.every(c=>c.opts.credentials==='omit'&&c.opts.redirect==='error'&&c.opts.headers['X-Atlas-Token']==='paired-test-token')).toBe(true)
})

test('two trusted clicks arm and pick exactly one mirror, Esc cancels and unconfirmed response is not green',async()=>{
  const dom=new JSDOM('<body><div class="block-outer-opposite"><button>Other</button></div><a id="mirror" href="https://pixeldrain.com/u/Fixture">Mirror</a></body>',{url:forumThread,runScripts:'outside-only'})
  const w=dom.window, messages=[], originals=w.EventTarget.prototype.addEventListener
  let arm,pick,key,capturedResult={state:'queued',id:8,message:'Queued in Atlas.'}
  w.EventTarget.prototype.addEventListener=function(type,fn,...rest){
    if(this.id==='atlas-download-thread'&&type==='click')arm=fn
    if(this===w.document&&type==='click'&&rest[0]===true)pick=fn
    if(this===w.document&&type==='keydown')key=fn
    return originals.call(this,type,fn,...rest)
  }
  const observers=[],NativeMutationObserver=w.MutationObserver
  w.MutationObserver=class extends NativeMutationObserver{constructor(cb){super(cb);observers.push(this)}}
  try{
    w.chrome={runtime:{getURL:x=>x,onMessage:{addListener:()=>{}},sendMessage:async m=>{
      messages.push(m);return m.action==='download_atlas_link'?capturedResult:{games:[],settings:{},connection:'connected'}
    }},storage:{local:{get:async()=>({})},onChanged:{addListener:()=>{}}}}
    w.eval(runtimeScript('compat.js'));const ready=new Promise(r=>w.addEventListener('load',r,{once:true}));w.eval(runtimeScript('content.js'));await ready;await new Promise(r=>setTimeout(r,0))
    const button=w.document.getElementById('atlas-download-thread'),mirror=w.document.getElementById('mirror')
    // Synthetic page events must never arm the picker or consume a link.
    button.click()
    expect(button.getAttribute('aria-pressed')).toBe('false')
    const click={isTrusted:true,button:0,target:mirror,preventDefault:vi.fn(),stopImmediatePropagation:vi.fn()}
    await pick(click);expect(click.preventDefault).not.toHaveBeenCalled()
    arm({isTrusted:true});expect(button.getAttribute('aria-pressed')).toBe('true')
    await pick({...click,isTrusted:false});expect(click.preventDefault).not.toHaveBeenCalled()
    key({isTrusted:true,key:'Escape'});expect(button.getAttribute('aria-pressed')).toBe('false')
    await pick(click);expect(click.preventDefault).not.toHaveBeenCalled()
    arm({isTrusted:true});await pick(click)
    expect(click.preventDefault).toHaveBeenCalledOnce()
    expect(messages.filter(m=>m.action==='download_atlas_link')).toEqual([{action:'download_atlas_link',thread:canonical,mirror:'https://pixeldrain.com/u/Fixture'}])
    expect(w.document.getElementById('atlas-download-status').dataset.state).toBe('queued')
    capturedResult={state:'queued',message:'Unconfirmed'} // backend lacks real row id
    arm({isTrusted:true});await pick(click)
    expect(w.document.getElementById('atlas-download-status').dataset.state).toBe('error')
    expect(w.document.getElementById('atlas-download-status').textContent).not.toContain('✓')
    arm({isTrusted:true});capturedResult={state:'needs_choice',message:'Choose a file.'};await pick(click)
    expect(w.document.getElementById('atlas-download-status').dataset.state).toBe('notice')
  }finally{for(const o of observers)o.disconnect();w.close()}
})

test('floating theme loads independently when the library request is still pending',async()=>{
  const dom=new JSDOM('<body><div class="block-outer-opposite"></div></body>',{url:forumThread,runScripts:'outside-only'})
  const w=dom.window,messages=[],observers=[],NativeMutationObserver=w.MutationObserver
  w.MutationObserver=class extends NativeMutationObserver{constructor(cb){super(cb);observers.push(this)}}
  try{
    let finish
    w.chrome={runtime:{getURL:x=>x,onMessage:{addListener:()=>{}},sendMessage:m=>{
      messages.push(m)
      if(m.action==='get_data')return new Promise(r=>{finish=r})
      if(m.action==='get_thread_palette')return Promise.resolve({palette:{primary:'#223344',accent:'#acbdce'}})
      return Promise.resolve({})
    }},storage:{local:{get:async()=>({floatThreadActions:true,showQueueRefresh:true})},onChanged:{addListener:()=>{}}}}
    w.eval(runtimeScript('compat.js'));const ready=new Promise(r=>w.addEventListener('load',r,{once:true}));w.eval(runtimeScript('content.js'));await ready;await new Promise(r=>setTimeout(r,0))
    const panel=w.document.getElementById('atlas-thread-panel')
    expect(panel.querySelector('#atlas-queue-btn')).toBeTruthy()
    expect(panel.style.getPropertyValue('--atlas-panel-primary')).toBe('#223344')
    expect(messages.some(m=>m.action==='get_thread_palette')).toBe(true)
    finish({games:[],connection:'offline',settings:{}})
    await new Promise(r=>setTimeout(r,0))
    expect(panel.style.getPropertyValue('--atlas-panel-accent')).toBe('#acbdce')
  }finally{for(const o of observers)o.disconnect();w.close()}
})

test('paired palette fetch uses only the lightweight settings route and recognized content sender',async()=>{
  let receive
  const calls=[]
  const context=vm.createContext({URL,console,setTimeout,chrome:{
    runtime:{id:'fixture-extension',getURL:file=>'chrome-extension://fixture-extension/'+file,onMessage:{addListener:fn=>{receive=fn}},onInstalled:{addListener:()=>{}}},
    storage:{local:{get:async()=>({rpcToken:'paired-test-token'})},onChanged:{addListener:()=>{}}},
  },fetch:async(url,opts)=>{calls.push({url,opts});return {ok:true,json:async()=>({thread_palette:{accent:'#708e36'}})}}})
  vm.runInContext(runtimeScript('compat.js'),context);vm.runInContext(runtimeScript('background.js'),context)
  const send=sender=>new Promise(resolve=>receive({action:'get_thread_palette'},sender,resolve))
  expect(await send({id:'fixture-extension',tab:{url:'https://invalid.test/'},frameId:0})).toEqual({palette:null})
  expect(await send({id:'fixture-extension',tab:{url:forumThread},frameId:0})).toEqual({palette:{accent:'#708e36'}})
  expect(calls).toHaveLength(1)
  expect(calls[0].url).toBe('http://127.0.0.1:57096/api/settings?appearance=1')
  expect(calls[0].opts.headers['X-Atlas-Token']).toBe('paired-test-token')
})

test('#660 inline thread actions apply the active Atlas palette while floating is off',async()=>{
  const dom=new JSDOM('<body><div class="block-outer-opposite"></div></body>',{url:forumThread,runScripts:'outside-only'})
  const w=dom.window,messages=[],observers=[],NativeMutationObserver=w.MutationObserver
  w.MutationObserver=class extends NativeMutationObserver{constructor(cb){super(cb);observers.push(this)}}
  try{
    w.chrome={runtime:{getURL:x=>x,onMessage:{addListener:()=>{}},sendMessage:async m=>{
      messages.push(m)
      if(m.action==='get_thread_palette')return {palette:{primary:'#f4f1ea',secondary:'#ffffff',border:'#c8c2b4',text:'#1b1b1b',accent:'#f5e6c8'}}
      return m.action==='get_data'?{games:[],settings:{},connection:'connected'}:{ok:true}
    }},storage:{local:{get:async()=>({floatThreadActions:false})},onChanged:{addListener:()=>{}}}}
    w.eval(runtimeScript('compat.js'));const ready=new Promise(r=>w.addEventListener('load',r,{once:true}));w.eval(runtimeScript('content.js'));await ready;await new Promise(r=>setTimeout(r,0))
    expect(messages.some(m=>m.action==='get_thread_palette')).toBe(true)
    expect(w.document.getElementById('atlas-thread-panel')).toBeNull()
    const root=w.document.documentElement
    expect(root.style.getPropertyValue('--atlas-primary')).toBe('#f4f1ea')
    expect(root.style.getPropertyValue('--atlas-accent')).toBe('#f5e6c8')
    expect(root.style.getPropertyValue('--atlas-text')).toBe('#1b1b1b')
    // Light accent fills need dark labels; white-on-amber is the unreadable case.
    expect(root.style.getPropertyValue('--atlas-on-accent')).toMatch(/^#(?:0|1)/i)
    const css=runtimeScript('styles/overlay.css')
    expect(css).toMatch(/#atlas-thread-actions #atlas-open-thread[\s\S]*var\(--atlas-accent/)
    expect(css).toMatch(/\.atlas-pick-link a\[href\]:not\(#atlas-open-thread\):hover[\s\S]*var\(--atlas-accent/)
    expect(css).toMatch(/#atlas-download-status \{[\s\S]*var\(--atlas-primary/)
  }finally{for(const o of observers)o.disconnect();w.close()}
})

test('#660 a visible forum tab refetches the Atlas palette after a theme change',async()=>{
  const dom=new JSDOM('<body><div class="block-outer-opposite"></div></body>',{url:forumThread,runScripts:'outside-only'})
  const w=dom.window,messages=[],observers=[],NativeMutationObserver=w.MutationObserver
  w.MutationObserver=class extends NativeMutationObserver{constructor(cb){super(cb);observers.push(this)}}
  let accent='#112233'
  try{
    w.chrome={runtime:{getURL:x=>x,onMessage:{addListener:()=>{}},sendMessage:async m=>{
      messages.push(m)
      if(m.action==='get_thread_palette')return {palette:{primary:'#19191c',secondary:'#242629',border:'#51535a',text:'#d2d2d2',accent}}
      return m.action==='get_data'?{games:[],settings:{},connection:'connected'}:{ok:true}
    }},storage:{local:{get:async()=>({})},onChanged:{addListener:()=>{}}}}
    w.eval(runtimeScript('compat.js'));const ready=new Promise(r=>w.addEventListener('load',r,{once:true}));w.eval(runtimeScript('content.js'));await ready;await new Promise(r=>setTimeout(r,0))
    const before=messages.filter(m=>m.action==='get_thread_palette').length
    expect(before).toBeGreaterThan(0)
    accent='#abcdef'
    Object.defineProperty(w.document,'visibilityState',{configurable:true,get:()=>'hidden'})
    w.document.dispatchEvent(new w.Event('visibilitychange'))
    await new Promise(r=>setTimeout(r,0))
    expect(messages.filter(m=>m.action==='get_thread_palette')).toHaveLength(before)
    Object.defineProperty(w.document,'visibilityState',{configurable:true,get:()=>'visible'})
    w.document.dispatchEvent(new w.Event('visibilitychange'))
    await new Promise(r=>setTimeout(r,0))
    expect(messages.filter(m=>m.action==='get_thread_palette').length).toBeGreaterThan(before)
    expect(w.document.documentElement.style.getPropertyValue('--atlas-accent')).toBe('#abcdef')
  }finally{for(const o of observers)o.disconnect();w.close()}
})

test('#662 clicking an F95 /dl/ gate while armed sends the mint with its query',async()=>{
  const gate='https://f95zone.to/dl/598927/?u=45151&k=d8624d9b00d7&r=1792649814&t=peKLZ2fKKguzZ9Hs'
  const dom=new JSDOM('<body><div class="block-outer-opposite"></div><a id="mirror" href="'+gate+'">GOFILE</a></body>',{url:forumThread,runScripts:'outside-only'})
  const w=dom.window,messages=[],originals=w.EventTarget.prototype.addEventListener
  let arm,pick
  w.EventTarget.prototype.addEventListener=function(type,fn,...rest){
    if(this.id==='atlas-download-thread'&&type==='click')arm=fn
    if(this===w.document&&type==='click'&&rest[0]===true)pick=fn
    return originals.call(this,type,fn,...rest)
  }
  const observers=[],NativeMutationObserver=w.MutationObserver
  w.MutationObserver=class extends NativeMutationObserver{constructor(cb){super(cb);observers.push(this)}}
  try{
    w.chrome={runtime:{getURL:x=>x,onMessage:{addListener:()=>{}},sendMessage:async m=>{
      messages.push(m);return m.action==='download_atlas_link'?{state:'queued',id:8,message:'Queued in Atlas.'}:{games:[],settings:{},connection:'connected'}
    }},storage:{local:{get:async()=>({})},onChanged:{addListener:()=>{}}}}
    w.eval(runtimeScript('compat.js'));const ready=new Promise(r=>w.addEventListener('load',r,{once:true}));w.eval(runtimeScript('content.js'));await ready;await new Promise(r=>setTimeout(r,0))
    arm({isTrusted:true})
    await pick({isTrusted:true,button:0,target:w.document.getElementById('mirror'),preventDefault:vi.fn(),stopImmediatePropagation:vi.fn()})
    expect(messages.filter(m=>m.action==='download_atlas_link')).toEqual([{action:'download_atlas_link',thread:canonical,mirror:gate}])
  }finally{for(const o of observers)o.disconnect();w.close()}
})

test('#660 popup applies the active Atlas palette and rejects unknown palette senders',async()=>{
  let receive
  const calls=[]
  const context=vm.createContext({URL,console,setTimeout,chrome:{
    runtime:{id:'fixture-extension',getURL:file=>'chrome-extension://fixture-extension/'+file,onMessage:{addListener:fn=>{receive=fn}},onInstalled:{addListener:()=>{}}},
    storage:{local:{get:async()=>({rpcToken:'paired-test-token'})},onChanged:{addListener:()=>{}}},
  },fetch:async(url,opts)=>{calls.push({url,opts});return {ok:true,json:async()=>({thread_palette:{primary:'#f4f1ea',secondary:'#ffffff',border:'#c8c2b4',text:'#1b1b1b',accent:'#d97706'}})}}})
  vm.runInContext(runtimeScript('compat.js'),context);vm.runInContext(runtimeScript('background.js'),context)
  const send=sender=>new Promise(resolve=>receive({action:'get_thread_palette'},sender,resolve))
  expect(await send({id:'wrong-extension'})).toEqual({palette:null})
  expect(await send({id:'fixture-extension',url:'chrome-extension://fixture-extension/popup/popup.html'})).toEqual({palette:{primary:'#f4f1ea',secondary:'#ffffff',border:'#c8c2b4',text:'#1b1b1b',accent:'#d97706'}})
  expect(calls).toHaveLength(1)

  const popupDir=path.join(__dirname,'..','extension','popup')
  const popup=new JSDOM(fs.readFileSync(path.join(popupDir,'popup.html'),'utf8'),{runScripts:'outside-only'})
  const {window}=popup
  try{
    window.chrome={
      storage:{local:{get:async()=>({rpcToken:'fixture'})}},
      tabs:{query:async()=>[{url:forumThread}]},
      runtime:{getManifest:()=>({version:'test'}),sendMessage:async msg=>msg.action==='get_thread_palette'?{palette:{primary:'#f4f1ea',secondary:'#ffffff',border:'#c8c2b4',text:'#1b1b1b',accent:'#d97706'}}:{ok:true}},
    }
    window.eval(runtimeScript('compat.js'))
    window.fetch=async()=>({ok:true,status:200,json:async()=>({version:'0.9.22'})})
    const ready=new Promise(resolve=>window.addEventListener('load',resolve,{once:true}))
    window.eval(fs.readFileSync(path.join(popupDir,'popup.js'),'utf8'))
    await ready;await new Promise(resolve=>setTimeout(resolve,0))
    expect(window.document.documentElement.style.getPropertyValue('--surface')).toBe('#f4f1ea')
    expect(window.document.documentElement.style.getPropertyValue('--accent')).toBe('#d97706')
    expect(window.document.documentElement.style.getPropertyValue('--text')).toBe('#1b1b1b')
  }finally{window.close()}
})
