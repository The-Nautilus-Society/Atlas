// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import Recommendations from '../src/components/settings/Recommendations.jsx'
import SearchSidebar from '../src/components/search/SearchSidebar.jsx'
import { builtInRecommendationPresets } from '../src/utils/recommendationPresets.js'
import { settingsIcons } from '../src/components/settings/settingsIcons.js'

const originalApi=window.electronAPI
afterEach(()=>{cleanup();window.electronAPI=originalApi})

test('Settings edits and saves named weight profiles; Browse can select saved profiles without changing tag filters',async()=>{
  let presets=builtInRecommendationPresets
  const save=vi.fn(async value=>{presets=value;return {success:true,presets}})
  window.electronAPI={...originalApi,getConfig:async()=>({Recommendations:{presets:JSON.stringify(presets)}}),
    saveRecommendationPresets:save,getUniqueFilterOptions:async()=>({categories:[],engines:[],statuses:[],censored:[],languages:[],tags:[]})}
  expect(settingsIcons.some(item=>item.name==='Recommendations'&&!item.hidden)).toBe(true)
  const page=render(<Recommendations/>)
  const select=screen.getByRole('combobox',{name:'Weight preset'})
  fireEvent.change(select,{target:{value:'favorites-first'}})
  expect(screen.getByRole('spinbutton',{name:'Favorites'}).value).toBe('2.5')
  fireEvent.change(screen.getByRole('spinbutton',{name:'Favorites'}),{target:{value:'3'}})
  fireEvent.change(screen.getByRole('textbox',{name:'New preset name'}),{target:{value:'My weights'}})
  fireEvent.click(screen.getByRole('button',{name:'Save as preset'}))
  await screen.findByText('Saved. The next Recommended sort uses these weights.')
  expect(presets.at(-1)).toMatchObject({name:'My weights',weights:{favoriteWeight:3}})
  expect(presets.find(p=>p.id==='favorites-first').weights.favoriteWeight).toBe(2.5)
  page.unmount()

  render(<Recommendations/>)
  await waitFor(()=>expect(screen.getByRole('option',{name:'My weights'})).toBeTruthy())
  fireEvent.change(screen.getByRole('combobox',{name:'Weight preset'}),{target:{value:'favorites-first'}})
  fireEvent.change(screen.getByRole('spinbutton',{name:'Favorites'}),{target:{value:'1.5'}})
  fireEvent.click(screen.getByRole('button',{name:'Reset to default'}))
  expect(screen.getByRole('spinbutton',{name:'Favorites'}).value).toBe('2.5')
  cleanup()
  const sort=vi.fn()
  render(<SearchSidebar isVisible isCatalogMode activeFilters={{browseSort:'recommended',tags:['fixture']}}
    recommendationPresets={presets} onSearchChange={()=>{}} onFilterChange={()=>{}} onSortChange={sort}/>)
  const dropdown=screen.getByRole('combobox',{name:'Recommendation preset'})
  fireEvent.change(dropdown,{target:{value:presets.at(-1).id}})
  expect(sort).toHaveBeenCalledWith({browseSort:'recommended',recommendationPreset:presets.at(-1).id})
})

test('draft preview debounces and rejects stale responses without saving (#632)',async()=>{
  const pending=[]
  const preview=vi.fn(payload=>new Promise(resolve=>pending.push({payload,resolve}))),save=vi.fn()
  window.electronAPI={...originalApi,getConfig:async()=>({Recommendations:{presets:JSON.stringify(builtInRecommendationPresets)}}),getRecommendationPreview:preview,saveRecommendationPresets:save}
  render(<Recommendations/>)
  await waitFor(()=>expect(preview).toHaveBeenCalledTimes(1))
  const weights=screen.getByRole('spinbutton',{name:'Favorites'})
  const previewPanel=screen.getByRole('region',{name:'Live recommendation preview'})
  expect(weights.compareDocumentPosition(previewPanel)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  fireEvent.change(weights,{target:{value:'2'}})
  fireEvent.change(screen.getByRole('spinbutton',{name:'Favorites'}),{target:{value:'3'}})
  await waitFor(()=>expect(preview).toHaveBeenCalledTimes(2))
  expect(pending[1].payload).toMatchObject({mode:'discovery',weights:{favoriteWeight:3}})
  pending[1].resolve({games:[{record_id:2,title:'New draft',creator:'QA'}]})
  await screen.findByText('New draft')
  pending[0].resolve({games:[{record_id:1,title:'Old draft',creator:'QA'}]})
  await waitFor(()=>expect(screen.queryByText('Old draft')).toBeNull())
  expect(screen.getByText('New draft')).toBeTruthy()
  fireEvent.change(screen.getByRole('combobox',{name:'Weight preset'}),{target:{value:'cleanup-balanced'}})
  expect(screen.getByRole('spinbutton',{name:'On Hold releases'}).value).toBe('0.75')
  await waitFor(()=>expect(preview).toHaveBeenCalledTimes(3))
  expect(pending[2].payload.mode).toBe('cleanup')
  pending[2].resolve({games:[]})
  await screen.findByText('No eligible titles.')
  expect(save).not.toHaveBeenCalled()
})
