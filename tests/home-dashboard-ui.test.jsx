// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest'
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import HomePage from '../src/components/ui/HomePage.jsx'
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
  await screen.findByRole('columnheader',{name:'Deleted'})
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
  await waitFor(()=>expect(getHomeIncoming).toHaveBeenLastCalledWith('fresh-finds'))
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
