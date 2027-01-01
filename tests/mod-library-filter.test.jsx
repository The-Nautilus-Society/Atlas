// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest'
import {act,cleanup,fireEvent,render,renderHook,screen,waitFor,within} from '@testing-library/react'
import {normalizeFilterState,useFilters} from '../src/hooks/useFilters.js'
import SearchSidebar from '../src/components/search/SearchSidebar.jsx'
afterEach(()=>{cleanup();localStorage.clear();delete window.electronAPI})
const games=[{record_id:1,title:'One',hasInstalledVersion:true},{record_id:2,title:'Two',hasInstalledVersion:true}]
test('Library filters apply exact backend result before displayed count and re-evaluate on mod edits',async()=>{
  let changed
  const getModFilterRecordIds=vi.fn(async({state})=>state==='installed'?[1]:[2])
  window.electronAPI={getModFilterRecordIds,onTitleModsChanged:fn=>{changed=fn;return()=>{}}}
  const {result}=renderHook(()=>useFilters(games,{current:false},async()=>{},()=>{}))
  act(()=>result.current.handleFilterChange({modId:7,modState:'installed'}))
  await waitFor(()=>expect(result.current.filteredGames.map(g=>g.record_id)).toEqual([1]))
  expect(getModFilterRecordIds).toHaveBeenLastCalledWith({modId:7,state:'installed'})
  act(()=>result.current.handleFilterChange({modState:'no-installed'}))
  await waitFor(()=>expect(result.current.filteredGames.map(g=>g.record_id)).toEqual([2]))
  getModFilterRecordIds.mockResolvedValue([])
  await act(async()=>changed())
  expect(result.current.filteredGames).toEqual([])
  act(()=>result.current.handleFilterChange({modId:null,modState:'any'}))
  expect(result.current.filteredGames).toHaveLength(2)
})
test('Library sidebar displays searchable reusable choices and distinguishes installed from listed, hidden for Browse',async()=>{
  window.electronAPI={listModsCatalog:async()=>[{id:7,name:'Utility',type:'Walkthrough'},{id:8,name:'Patch',type:'Other'}],getUniqueFilterOptions:async()=>({tags:[],categories:[],engines:[],statuses:[],censored:[],languages:[]}),getKnownTags:async()=>[],getConfig:async()=>({})}
  const onFilterChange=vi.fn()
  const props={isVisible:true,activeFilters:normalizeFilterState({}),onFilterChange}
  const view=render(<SearchSidebar {...props}/>)
  fireEvent.click(screen.getByRole('button',{name:'Mods',exact:true}))
  await screen.findByRole('option',{name:'Utility (Walkthrough)'})
  fireEvent.change(screen.getByLabelText('Search mods'),{target:{value:'walkthrough'}})
  expect(within(screen.getByLabelText('Filter by mod')).queryByRole('option',{name:'Patch (Other)'})).toBeNull()
  fireEvent.change(screen.getByLabelText('Filter by mod'),{target:{value:'7'}})
  expect(onFilterChange).toHaveBeenLastCalledWith(expect.objectContaining({modId:7}))
  fireEvent.change(screen.getByLabelText('Mod tracking state'),{target:{value:'no-installed'}})
  expect(onFilterChange).toHaveBeenLastCalledWith(expect.objectContaining({modState:'no-installed'}))
  view.rerender(<SearchSidebar {...props} isCatalogMode/>)
  expect(screen.queryByLabelText('Filter by mod')).toBeNull()
})
