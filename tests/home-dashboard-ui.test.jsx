// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import HomePage,{incomingColumns,incomingVisibleCount} from '../src/components/ui/HomePage.jsx'
import HomeDownloads from '../src/components/ui/HomeDownloads.jsx'
import {builtInRecommendationPresets} from '../src/utils/recommendationPresets.js'
const original=window.electronAPI
afterEach(()=>{cleanup();window.electronAPI=original})
test('Home renders separate overview, periods, source details and incoming preset without repeating overview probes',async()=>{
  const getHomeOverview=vi.fn(async()=>({library:{owned:4,installed:2},storage:{knownBytes:1024,unknownPaths:1,missingPaths:2,drives:[]},
    catalog:{canonical:10,indexReady:true,lastSync:100,sources:[{label:'AtlasDB',entries:10},{label:'F95Zone',entries:3,mappings:3,linkedTitles:2},{label:'LewdCorner',entries:2,mappings:2,linkedTitles:2}]}}))
  const getHomeActivity=vi.fn(async period=>({period,activity:{launch:{count:1}},queues:{discovery:{view:2,wishlist:1},cleanup:{deleted:1}},timeline:[]}))
  const getHomeIncoming=vi.fn(async()=>({games:[{record_id:'catalog:7',catalogKey:'atlas:7',title:'QA Arrival',creator:'QA'}],reason:'latest-ids',poolSize:5}))
  window.electronAPI={getHomeOverview,getHomeActivity,getHomeIncoming}
  const onOpenGame=vi.fn()
  render(<HomePage browseAvailable presets={builtInRecommendationPresets} onOpenGame={onOpenGame}/>)
  await screen.findByRole('heading',{name:'Your library'})
  const deleted=await screen.findByText('Deleted',{exact:true})
  expect(deleted.parentElement.textContent).toBe('Deleted1')
  expect(screen.getAllByText('Deleted',{exact:true})).toHaveLength(1)
  const sourceDetails=await screen.findByText('Catalog Statistics')
  fireEvent.click(sourceDetails)
  expect(screen.getByText('F95Zone')).toBeTruthy()
  await screen.findByRole('button',{name:'Open QA Arrival'})
  fireEvent.change(screen.getByRole('combobox',{name:'Activity period'}),{target:{value:'year'}})
  await waitFor(()=>expect(getHomeActivity).toHaveBeenLastCalledWith('year'))
  expect(getHomeOverview).toHaveBeenCalledTimes(1)
  expect(getHomeIncoming).toHaveBeenCalledTimes(1)
  const select=screen.getByRole('combobox',{name:'Incoming recommendation preset'})
  expect(within(select).queryByRole('option',{name:'Cleanup Review'})).toBeNull()
  fireEvent.change(select,{target:{value:'fresh-finds'}})
  await waitFor(()=>expect(getHomeIncoming).toHaveBeenLastCalledWith('fresh-finds',24))
  fireEvent.click(await screen.findByRole('button',{name:'Open QA Arrival'}))
  expect(onOpenGame).toHaveBeenCalledWith(expect.objectContaining({catalogKey:'atlas:7',isMetadataOnly:true}))
})
test('Browse opt-out hides public titles and incoming query but leaves Home local statistics',async()=>{
  const getHomeIncoming=vi.fn()
  window.electronAPI={getHomeOverview:async()=>({library:{},storage:{drives:[]}}),getHomeActivity:async()=>({queues:{},activity:{},timeline:[]}),getHomeIncoming}
  render(<HomePage browseAvailable={false} presets={builtInRecommendationPresets}/>)
  await screen.findByText(/Enable Browse to see/)
  expect(getHomeIncoming).not.toHaveBeenCalled()
  expect(screen.queryByRole('region',{name:'Incoming titles'})).toBeNull()
})

test('Home preset is independently restored and missing custom presets fall back to Balanced',async()=>{
  let saved='highly-rated'
  const getHomeIncoming=vi.fn(async()=>({games:[],reason:'latest-ids',poolSize:0}))
  const saveHomeIncomingPreset=vi.fn(async id=>{saved=id;return {success:true,preset:id}})
  window.electronAPI={getHomeOverview:async()=>({}),getHomeActivity:async()=>({queues:{},activity:{}}),getHomeIncoming,
    getConfig:async()=>({Recommendations:{homeIncomingPreset:saved}}),saveHomeIncomingPreset}
  const {unmount}=render(<HomePage browseAvailable presets={builtInRecommendationPresets}/>)
  await waitFor(()=>expect(getHomeIncoming).toHaveBeenLastCalledWith('highly-rated',24))
  fireEvent.change(screen.getByRole('combobox',{name:'Incoming recommendation preset'}),{target:{value:'fresh-finds'}})
  await waitFor(()=>expect(saveHomeIncomingPreset).toHaveBeenCalledWith('fresh-finds'))
  unmount()
  const next=render(<HomePage browseAvailable presets={builtInRecommendationPresets}/>)
  await waitFor(()=>expect(screen.getByRole('combobox',{name:'Incoming recommendation preset'}).value).toBe('fresh-finds'))
  next.unmount()
  saved='deleted-custom-id'
  render(<HomePage browseAvailable presets={builtInRecommendationPresets}/>)
  await waitFor(()=>expect(getHomeIncoming).toHaveBeenLastCalledWith('balanced',24))
})

test('incoming row target adapts to real width and does not invent placeholders',()=>{
  for(const [width,columns,count] of [[820,3,12],[1032,5,15],[1250,6,12],[1450,7,14],[1870,9,18]]){
    expect(incomingColumns(width)).toBe(columns)
    expect(incomingVisibleCount(columns)).toBe(count)
  }
  expect(incomingVisibleCount(incomingColumns(9000))%incomingColumns(9000)).toBe(0)
})

test('Home graph starts with no fabricated samples and measures only queue progress deltas',async()=>{
  vi.useFakeTimers()
  const handlers={}
  const subscribe=key=>fn=>{handlers[key]=fn;return ()=>delete handlers[key]}
  window.electronAPI={downloadsList:async()=>({success:true,items:[{id:1,state:'downloading',receivedBytes:100,totalBytes:10000}]}),
    onDownloadAdded:subscribe('add'),onDownloadUpdated:subscribe('update'),onDownloadRemoved:subscribe('remove'),onDownloadsSummary:subscribe('summary')}
  try {
    const {unmount}=render(<HomeDownloads/>)
    await act(async()=>{})
    expect(screen.queryByRole('img',{name:/Download speed/})).toBeNull()
    act(()=>handlers.update({id:1,state:'downloading',receivedBytes:2148}))
    act(()=>vi.advanceTimersByTime(1000))
    expect(screen.getByRole('img',{name:/Download speed, currently 2/})).toBeTruthy()
    expect(screen.getByText('Last 1s measured')).toBeTruthy()
    act(()=>handlers.update({id:1,state:'ready',receivedBytes:2148}))
    act(()=>handlers.summary({active:1,running:0,ready:1}))
    act(()=>vi.advanceTimersByTime(1000))
    expect(screen.getByRole('img',{name:'Download speed, currently 0 B/s'})).toBeTruthy()
    act(()=>vi.advanceTimersByTime(61000))
    expect(screen.getByText('Last 60s measured')).toBeTruthy()
    unmount()
    expect(Object.keys(handlers)).toHaveLength(0)
  } finally {vi.useRealTimers()}
})


test('Home releases the startup event-tracking Set when the initial downloads list fails',async()=>{
  vi.useFakeTimers()
  const handlers={}
  const subscribe=key=>fn=>{handlers[key]=fn;return ()=>delete handlers[key]}
  window.electronAPI={downloadsList:async()=>({success:false}),onDownloadAdded:subscribe('add'),
    onDownloadUpdated:subscribe('update'),onDownloadRemoved:subscribe('remove'),onDownloadsSummary:subscribe('summary')}
  try {
    const {unmount}=render(<HomeDownloads/>)
    await act(async()=>{})
    // This unique ID must not enter the temporary startup Set after the
    // snapshot failure; real progress deltas still work from live events.
    const id=987654321,add=vi.spyOn(Set.prototype,'add')
    try{
      act(()=>handlers.add({id,state:'downloading',receivedBytes:100}))
      act(()=>handlers.update({id,state:'downloading',receivedBytes:2148}))
      expect(add.mock.calls.some(([value])=>value===id)).toBe(false)
    }finally{add.mockRestore()}
    act(()=>handlers.summary({active:1,running:1}))
    act(()=>vi.advanceTimersByTime(1000))
    expect(screen.getByRole('img',{name:/Download speed, currently 2/})).toBeTruthy()
    act(()=>handlers.remove({id}))
    unmount()
    expect(Object.keys(handlers)).toHaveLength(0)
  }finally{vi.useRealTimers()}
})
