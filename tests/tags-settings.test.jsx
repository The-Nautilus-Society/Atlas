// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest'
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import TagsSettings from '../src/components/settings/TagsSettings.jsx'

const original=window.electronAPI
afterEach(()=>{cleanup();window.electronAPI=original})
test('dedicated manager selects one crown, reviews scoped alias and preference conflict before save',async()=>{
  let state={revision:0,names:[],aliases:[],choices:{},disabled:[],previous:null}
  const entries=[{tag:'space ship',display:'Space Ship',catalogCount:2,spellings:[{source:'atlas',value:'SPACE SHIP'}],searchLabels:['space ship']},
    {tag:'spacecraft',display:'Spacecraft',catalogCount:1,spellings:[],searchLabels:['spacecraft']}]
  const manager=()=>({state,effectiveAliases:state.aliases,pendingDefaults:[],defaults:[],entries})
  const conflict={tag:'space ship',candidates:[{tag:'space ship',favorite:1,rating:3,description:'Keep one'},{tag:'spacecraft',favorite:0,rating:-1,description:'Keep two'}]}
  const preview=vi.fn(async ({revision,state})=>({success:true,revision,state,catalogTitles:2,localOverrides:1,conflicts:state.aliases.length&&!state.choices['space ship']?[conflict]:[]}))
  const save=vi.fn(async ({revision,state:next})=>{state={...next,revision:revision+1,previous:state};return {success:true,state}})
  window.electronAPI={getTagManager:async()=>manager(),getTagPreferences:async()=>[],previewTagMappings:preview,saveTagMappings:save}
  render(<TagsSettings/>)
  await screen.findByRole('button',{name:'Set SPACE SHIP as leader'})
  fireEvent.click(screen.getByRole('button',{name:'Set SPACE SHIP as leader'}))
  expect(screen.getByRole('heading',{name:'SPACE SHIP'})).toBeTruthy()
  expect(screen.getByRole('button',{name:'Set SPACE SHIP as leader'}).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('button',{name:'Set Space Ship as leader'}).getAttribute('aria-pressed')).toBe('false')
  fireEvent.change(screen.getByRole('textbox',{name:'Alias spelling'}),{target:{value:'spacecraft'}})
  fireEvent.click(screen.getByRole('button',{name:'Add alias',exact:true}))
  fireEvent.click(screen.getByRole('button',{name:'Preview changes'}))
  await screen.findByText('Choose preference for space ship')
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('radio',{name:/Keep one/}))
  fireEvent.click(screen.getByRole('button',{name:'Preview changes'}))
  await screen.findByRole('button',{name:'Apply reviewed changes'})
  fireEvent.click(screen.getByRole('button',{name:'Apply reviewed changes'}))
  await screen.findByText('Tag mappings saved.')
  expect(save).toHaveBeenCalledWith({revision:0,state:{names:[{tag:'space ship',display:'SPACE SHIP'}],aliases:[{source:'',alias:'spacecraft',canonical:'space ship'}],choices:{'space ship':'space ship'},disabled:[]}})
  expect(screen.getByRole('button',{name:'Review undo'}).disabled).toBe(false)
  fireEvent.change(screen.getByRole('textbox',{name:'Search tags or aliases'}),{target:{value:'spacecraft'}})
  await waitFor(()=>expect(screen.getByRole('button',{name:/Spacecraft/})).toBeTruthy())
})

test('all 480 tags are available in a single scrollable list and remain searchable',async()=>{
  const state={revision:0,names:[],aliases:[],choices:{},disabled:[],previous:null}
  const entries=Array.from({length:480},(_,i)=>({tag:'sample '+i,display:'Sample '+i,catalogCount:i,spellings:[],searchLabels:[]}))
  window.electronAPI={getTagManager:async()=>({state,entries,defaults:[],pendingDefaults:[]}),getTagPreferences:async()=>[]}
  render(<TagsSettings/>)
  await screen.findByRole('button',{name:'Sample 479 479'})
  expect(screen.queryByRole('button',{name:'Next',exact:true})).toBeNull()
  fireEvent.change(screen.getByRole('textbox',{name:'Search tags or aliases'}),{target:{value:'sample 479'}})
  expect(screen.queryByRole('button',{name:'Sample 0 0'})).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Sample 479 479'}))
  expect(screen.getByRole('heading',{name:'Sample 479'})).toBeTruthy()
})

test('tag manager sorts by display name, accessible title count, or personal rating',async()=>{
  const state={revision:0,names:[],aliases:[],choices:{},disabled:[],previous:null}
  const entries=[
    {tag:'alpha',display:'Alpha',catalogCount:3,rating:1},
    {tag:'beta',display:'Beta',catalogCount:9,rating:-2},
    {tag:'gamma',display:'Gamma',catalogCount:null,rating:5},
  ]
  window.electronAPI={getTagManager:async()=>({state,entries,defaults:[]}),getTagPreferences:async()=>[]}
  const {container}=render(<TagsSettings/>)
  await screen.findByRole('button',{name:'Alpha 3'})
  const order=()=>[...container.querySelectorAll('[aria-label="Tag list"] button[aria-pressed]')].map(b=>b.firstElementChild.textContent)
  expect(order()).toEqual(['Alpha','Beta','Gamma'])
  const sort=screen.getByRole('combobox',{name:'Sort tags'})
  fireEvent.change(sort,{target:{value:'count-desc'}})
  expect(order()).toEqual(['Beta','Alpha','Gamma'])
  fireEvent.change(sort,{target:{value:'rating-desc'}})
  expect(order()).toEqual(['Gamma','Alpha','Beta'])
  fireEvent.change(sort,{target:{value:'count-asc'}})
  expect(order()).toEqual(['Alpha','Beta','Gamma'])
})
