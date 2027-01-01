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
