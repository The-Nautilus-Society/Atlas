// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen,within} from '@testing-library/react'
import CreatorPage from '../src/components/detail/CreatorPage.jsx'
afterEach(()=>{cleanup();delete window.electronAPI})
test('creator page uses trusted target reference and displays installed above distinct uninstalled titles',async()=>{
  const getCreatorPage=vi.fn(async()=>({identity:'creator-id:7',name:'Unified',creatorId:7,installed:[{record_id:1,title:'Installed'}],owned:[{record_id:2,title:'Owned missing'}],catalog:[{catalogKey:'atlas:3',title:'Remote'}],totals:{installed:1,owned:1,catalog:1},offset:0,limit:100,browseAvailable:true}))
  window.electronAPI={getCreatorPage}
  const back=vi.fn(),open=vi.fn()
  render(<CreatorPage game={{record_id:1,creator:'Raw'}} browseAvailable onBack={back} onOpenGame={open}/>)
  await screen.findByRole('heading',{name:'Unified'})
  expect(getCreatorPage).toHaveBeenCalledWith({recordId:1,offset:0})
  const installed=screen.getByRole('region',{name:'Installed titles'})
  const missing=screen.getByRole('region',{name:'Not installed titles'})
  expect(within(installed).getByRole('button',{name:'Open Installed'})).toBeTruthy()
  expect(within(missing).getByRole('button',{name:'Open Owned missing'})).toBeTruthy()
  expect(within(missing).getByText('In library · not installed')).toBeTruthy()
  expect(within(missing).getByRole('button',{name:'Open Remote'})).toBeTruthy()
  fireEvent.click(within(missing).getByRole('button',{name:'Open Remote'}))
  expect(open).toHaveBeenCalledWith({catalogKey:'atlas:3',title:'Remote'})
  fireEvent.click(screen.getByRole('button',{name:/Back to title/}))
  expect(back).toHaveBeenCalled()
})

test('creator page requires explicit confirmation before an observed account becomes clickable',async()=>{
  const candidate={observation_id:9,site:'f95',thread_id:10,url:'https://github.com/qa-fixture',service:'GitHub',observed_at:1700000000000}
  let approved=false
  const getCreatorPage=vi.fn(async()=>({identity:'creator-id:7',name:'Unified',creatorId:7,revision:3,installed:[],owned:[],catalog:[],totals:{installed:0,owned:0,catalog:0},offset:0,limit:100,browseAvailable:true,links:{candidates:approved?[]:[candidate],approved:approved?[{...candidate,link_id:11}]:[]}}))
  const changeCreatorLink=vi.fn(async payload=>{approved=payload.action==='approve';return {success:true}})
  const openExternalUrl=vi.fn()
  window.electronAPI={getCreatorPage,changeCreatorLink,openExternalUrl}
  render(<CreatorPage game={{record_id:1}} browseAvailable onBack={()=>{}} onOpenGame={()=>{}}/>)
  await screen.findByText('Review source candidates (1)')
  expect(screen.queryByRole('button',{name:'GitHub'})).toBeNull()
  fireEvent.click(screen.getByText('Review source candidates (1)'))
  fireEvent.click(screen.getByRole('button',{name:'Confirm account link'}))
  await screen.findByRole('button',{name:'GitHub'})
  expect(changeCreatorLink).toHaveBeenCalledWith({action:'approve',creatorId:7,revision:3,observationId:9,linkId:undefined})
  expect(openExternalUrl).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'Remove',exact:true}))
  await screen.findByText('Review source candidates (1)')
  expect(screen.queryByRole('button',{name:'GitHub'})).toBeNull()
})

test('open creator page clears already shown restricted data on existing metadata access broadcast',async()=>{
  let refresh,allowed=true
  const getCreatorPage=vi.fn(async()=>({identity:'creator-id:1',name:'Creator',creatorId:1,installed:[],owned:[],catalog:allowed?[{catalogKey:'atlas:5',title:'Restricted QA'}]:[],totals:{installed:0,owned:0,catalog:allowed?1:0},offset:0,limit:100,browseAvailable:true}))
  window.electronAPI={getCreatorPage,onMetadataChanged:callback=>{refresh=callback;return ()=>{}}}
  render(<CreatorPage game={{record_id:1}} browseAvailable onBack={()=>{}} onOpenGame={()=>{}}/>)
  await screen.findByRole('button',{name:'Open Restricted QA'})
  allowed=false
  await act(async()=>refresh())
  expect(screen.queryByRole('button',{name:'Open Restricted QA'})).toBeNull()
  expect(getCreatorPage).toHaveBeenCalledTimes(2)
})


test('creator highlights sample a bounded mix of titles without delaying title cards or requesting provider metadata',async()=>{
  let resolveFirst
  const installed=Array.from({length:5},(_,i)=>({record_id:i+1,title:`Installed ${i+1}`,banner_url:`https://local.test/title-${i+1}.jpg`}))
  const owned=Array.from({length:5},(_,i)=>({record_id:i+11,title:`Owned ${i+1}`}))
  const catalog=Array.from({length:5},(_,i)=>({catalogKey:`atlas:${i+21}`,atlas_id:i+21,title:`Catalog ${i+1}`,isCatalogEntry:true}))
  const getCreatorPage=vi.fn(async()=>({identity:'creator-id:8',name:'Creator',creatorId:8,installed,owned,catalog,
    totals:{installed:5,owned:5,catalog:5},offset:0,limit:100,browseAvailable:true}))
  const images=id=>[{type:'video',url:`https://media.test/${id}.mp4`},{type:'image',source:'custom',url:`https://media.test/custom-${id}.jpg`},
    ...Array.from({length:3},(_,i)=>({type:'image',url:`https://media.test/${id}/shot-${i}.jpg`}))]
  const getPreviewsMeta=vi.fn(id=>id===1?new Promise(resolve=>{resolveFirst=()=>resolve(images(id))}):Promise.resolve(images(id)))
  const getBrowsePreviewUrls=vi.fn(async({atlas_id})=>images(atlas_id).map(row=>row.url).filter(url=>!url.includes('custom-')))
  const ensureSteamBrowseMedia=vi.fn()
  const open=vi.fn()
  window.electronAPI={getCreatorPage,getPreviewsMeta,getBrowsePreviewUrls,ensureSteamBrowseMedia}
  render(<CreatorPage game={{record_id:1}} browseAvailable onBack={()=>{}} onOpenGame={open}/>)
  const card=await screen.findByRole('button',{name:'Open Installed 1'})
  expect(card.querySelector('img').loading||card.querySelector('img').getAttribute('loading')).toBe('lazy')
  await screen.findByRole('region',{name:'Creator highlights'})
  expect(getPreviewsMeta.mock.calls.map(([id])=>id)).toEqual([1,11,2,12])
  expect(getBrowsePreviewUrls.mock.calls.map(([row])=>row.atlas_id)).toEqual([21,22])
  expect(ensureSteamBrowseMedia).not.toHaveBeenCalled()
  await act(async()=>resolveFirst())
  const highlights=screen.getByRole('region',{name:'Creator highlights'})
  const tiles=within(highlights).getAllByRole('button',{name:/^Open preview from /})
  expect(tiles).toHaveLength(12)
  expect(tiles.slice(0,6).map(tile=>tile.getAttribute('aria-label'))).toEqual([
    'Open preview from Installed 1','Open preview from Owned 1','Open preview from Catalog 1',
    'Open preview from Installed 2','Open preview from Owned 2','Open preview from Catalog 2'])
  expect([...highlights.querySelectorAll('img')].every(img=>img.getAttribute('loading')==='lazy'&&!/custom-|\.mp4/.test(img.src))).toBe(true)
  fireEvent.click(tiles[2])
  expect(open).toHaveBeenCalledWith(catalog[0])
})

test('creator highlights discard pending preview results after source access changes',async()=>{
  let refresh,resolvePreview,allowed=true
  const getCreatorPage=vi.fn(async()=>({identity:'creator-id:1',name:'Creator',creatorId:1,installed:[],owned:[],
    catalog:allowed?[{catalogKey:'atlas:5',atlas_id:5,title:'Restricted QA',isCatalogEntry:true}]:[],totals:{installed:0,owned:0,catalog:allowed?1:0},offset:0,limit:100,browseAvailable:true}))
  const getBrowsePreviewUrls=vi.fn(()=>new Promise(resolve=>{resolvePreview=resolve}))
  window.electronAPI={getCreatorPage,getBrowsePreviewUrls,onMetadataChanged:callback=>{refresh=callback;return ()=>{}}}
  render(<CreatorPage game={{record_id:1}} browseAvailable onBack={()=>{}} onOpenGame={()=>{}}/>)
  await screen.findByRole('button',{name:'Open Restricted QA'})
  await screen.findByRole('region',{name:'Creator highlights'})
  expect(getBrowsePreviewUrls).toHaveBeenCalledTimes(1)
  allowed=false
  await act(async()=>refresh())
  await act(async()=>resolvePreview(['https://media.test/old-preview.jpg']))
  expect(screen.queryByRole('button',{name:'Open preview from Restricted QA'})).toBeNull()
})


test('creator settings are accessible while highlights are off and restore global saved columns and fill',async()=>{
  let resolveConfig
  let appearance={creatorHighlightsEnabled:false,creatorHighlightsColumns:'1',creatorHighlightsFit:false}
  const getConfig=vi.fn(()=>new Promise(resolve=>{resolveConfig=()=>resolve({Appearance:appearance})}))
  const saveSettings=vi.fn(async patch=>{appearance={...appearance,...patch.Appearance};return {success:true}})
  const getCreatorPage=vi.fn(async()=>({identity:'creator-id:1',name:'Creator',creatorId:1,
    installed:[{record_id:1,title:'Installed'}],owned:[],catalog:[],totals:{installed:1,owned:0,catalog:0},offset:0,limit:100,browseAvailable:true}))
  const getPreviewsMeta=vi.fn(async()=>Array.from({length:4},(_,i)=>({type:'image',url:`https://media.test/one/shot-${i}.jpg`})))
  window.electronAPI={getCreatorPage,getConfig,saveSettings,getPreviewsMeta}
  const view=render(<CreatorPage game={{record_id:1}} browseAvailable onBack={()=>{}} onOpenGame={()=>{}}/>)
  await screen.findByRole('button',{name:'Open Installed'})
  expect(getPreviewsMeta).not.toHaveBeenCalled()
  await act(async()=>resolveConfig())
  expect(getPreviewsMeta).not.toHaveBeenCalled()
  expect(screen.queryByRole('region',{name:'Creator highlights'})).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Creator page settings'}))
  const panel=screen.getByRole('region',{name:'Creator page settings'})
  const enabled=within(panel).getByRole('checkbox',{name:'Show creator highlights'})
  const columns=within(panel).getByRole('combobox',{name:'Highlight columns'})
  const fit=within(panel).getByRole('checkbox',{name:'Fill available creator space'})
  expect(enabled.checked).toBe(false);expect(columns.value).toBe('1');expect(fit.checked).toBe(false)
  fireEvent.click(enabled)
  await screen.findAllByRole('button',{name:'Open preview from Installed'})
  expect(screen.getByTestId('creator-highlights-grid').style.gridTemplateColumns).toBe('minmax(0, 1fr)')
  fireEvent.change(columns,{target:{value:'3'}})
  fireEvent.click(fit)
  await act(async()=>{})
  expect(getPreviewsMeta).toHaveBeenCalledTimes(1)
  expect(appearance).toMatchObject({creatorHighlightsEnabled:true,creatorHighlightsColumns:3,creatorHighlightsFit:true})
  view.unmount()
  render(<CreatorPage game={{record_id:2}} browseAvailable onBack={()=>{}} onOpenGame={()=>{}}/>)
  await screen.findByRole('button',{name:'Open Installed'})
  await act(async()=>resolveConfig())
  fireEvent.click(screen.getByRole('button',{name:'Creator page settings'}))
  expect(screen.getByRole('combobox',{name:'Highlight columns'}).value).toBe('3')
  expect(screen.getByRole('checkbox',{name:'Fill available creator space'}).checked).toBe(true)
})

test('turning highlights off drops pending media and reenabling starts only the new read',async()=>{
  let resolveOld,resolveNew
  const getConfig=vi.fn(async()=>({Appearance:{creatorHighlightsEnabled:true,creatorHighlightsColumns:'auto',creatorHighlightsFit:true}}))
  const saveSettings=vi.fn(async()=>({success:true}))
  const getCreatorPage=vi.fn(async()=>({identity:'creator-id:1',name:'Creator',creatorId:1,installed:[{record_id:1,title:'Installed'}],owned:[],catalog:[],totals:{installed:1,owned:0,catalog:0},offset:0,limit:100,browseAvailable:true}))
  const getPreviewsMeta=vi.fn().mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve})).mockImplementationOnce(()=>new Promise(resolve=>{resolveNew=resolve}))
  window.electronAPI={getCreatorPage,getConfig,saveSettings,getPreviewsMeta}
  render(<CreatorPage game={{record_id:1}} browseAvailable onBack={()=>{}} onOpenGame={()=>{}}/>)
  await screen.findByRole('region',{name:'Creator highlights'})
  fireEvent.click(screen.getByRole('button',{name:'Creator page settings'}))
  const enabled=screen.getByRole('checkbox',{name:'Show creator highlights'})
  fireEvent.click(enabled)
  expect(screen.queryByRole('region',{name:'Creator highlights'})).toBeNull()
  await act(async()=>resolveOld([{type:'image',url:'https://media.test/stale.jpg'}]))
  expect(screen.queryByRole('region',{name:'Creator highlights'})).toBeNull()
  expect(getPreviewsMeta).toHaveBeenCalledTimes(1)
  fireEvent.click(enabled)
  await screen.findByRole('region',{name:'Creator highlights'})
  await act(async()=>resolveNew([{type:'image',url:'https://media.test/current.jpg'}]))
  const tile=await screen.findByRole('button',{name:'Open preview from Installed'})
  expect(tile.querySelector('img').src).toBe('https://media.test/current.jpg')
  expect(getPreviewsMeta).toHaveBeenCalledTimes(2)
})


test('creator fit height and Show more use the same bounded media sample instead of refetching',async()=>{
  let titleBottom=2400
  const originalRect=HTMLElement.prototype.getBoundingClientRect
  const geometry=vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(){
    if(this.dataset.testid==='creator-title-stack')return {bottom:titleBottom}
    if(this.dataset.testid==='creator-highlights-grid')return {top:300,width:600}
    if(this.getAttribute('aria-label')?.startsWith('Open preview from '))return {width:296,height:190}
    return originalRect.call(this)
  })
  const installed=Array.from({length:8},(_,i)=>({record_id:i+1,title:`Title ${i+1}`}))
  const getCreatorPage=vi.fn(async()=>({identity:'creator-id:2',name:'Creator',creatorId:2,installed,owned:[],catalog:[],
    totals:{installed:8,owned:0,catalog:0},offset:0,limit:100,browseAvailable:true}))
  const getPreviewsMeta=vi.fn(async id=>Array.from({length:8},(_,i)=>({type:'image',url:`https://media.test/${id}/shot-${i}.jpg`})))
  const getConfig=vi.fn(async()=>({Appearance:{creatorHighlightsEnabled:true,creatorHighlightsColumns:'auto',creatorHighlightsFit:true}}))
  const saveSettings=vi.fn(async()=>({success:true}))
  window.electronAPI={getCreatorPage,getPreviewsMeta,getConfig,saveSettings}
  try{
    render(<CreatorPage game={{record_id:1}} browseAvailable onBack={()=>{}} onOpenGame={()=>{}}/>)
    const highlights=await screen.findByRole('region',{name:'Creator highlights'})
    const tiles=()=>within(highlights).queryAllByRole('button',{name:/^Open preview from /})
    await screen.findByRole('button',{name:'Show more previews'})
    expect(tiles()).toHaveLength(20)
    expect(getPreviewsMeta).toHaveBeenCalledTimes(6)
    titleBottom=420
    fireEvent(window,new Event('resize'))
    expect(tiles()).toHaveLength(12)
    fireEvent.click(screen.getByRole('button',{name:'Creator page settings'}))
    await act(async()=>fireEvent.click(screen.getByRole('checkbox',{name:'Fill available creator space'})))
    titleBottom=4000
    fireEvent(window,new Event('resize'))
    expect(tiles()).toHaveLength(12)
    fireEvent.click(screen.getByRole('button',{name:'Show more previews'}))
    expect(tiles()).toHaveLength(24)
    expect(getPreviewsMeta).toHaveBeenCalledTimes(6)
  }finally{geometry.mockRestore()}
})
