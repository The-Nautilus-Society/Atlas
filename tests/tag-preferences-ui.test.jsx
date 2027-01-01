// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest'
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import DetailTagsPanel from '../src/components/detail/page/DetailTagsPanel.jsx'
import TagPreferences from '../src/components/settings/TagPreferences.jsx'
import {bundledTagDescription} from '../src/utils/tagDescriptions.js'
const original=window.electronAPI
afterEach(()=>{cleanup();window.electronAPI=original})

test('compact editor saves normalized explicit opinions and clears them; detail notes enrich hover',async()=>{
  let rows=[]
  const save=vi.fn(async payload=>{
    rows=payload.favorite||payload.rating||payload.description?[{...payload}]:[]
    return {success:true,rows}
  })
  window.electronAPI={getConfig:async()=>({}),getKnownTags:async()=>['Quiet Scenes'],
    getTagPreferences:async()=>rows,saveTagPreference:save}
  const page=render(<TagPreferences/>)
  const input=screen.getByRole('combobox',{name:'Tag',exact:true})
  await waitFor(()=>expect(input.disabled).toBe(false))
  fireEvent.change(input,{target:{value:'QUIET-scenes'}})
  fireEvent.click(screen.getByRole('checkbox',{name:'Favorite tag'}))
  fireEvent.change(screen.getByRole('combobox',{name:'Personal tag rating'}),{target:{value:'-3'}})
  fireEvent.change(screen.getByRole('textbox',{name:'Tag description'}),{target:{value:'QA note'}})
  fireEvent.click(screen.getByRole('button',{name:'Save tag preference'}))
  await screen.findByText('Tag preference saved.')
  expect(save).toHaveBeenCalledWith({tag:'quiet scenes',favorite:1,rating:-3,description:'QA note'})
  page.unmount()
  const detail=render(<DetailTagsPanel readOnlyTags={['Quiet_Scenes']}/>)
  await waitFor(()=>expect(screen.getByRole('button',{name:'Quiet_Scenes'}).title).toContain('QA note'))
  fireEvent.contextMenu(screen.getByRole('button',{name:'Quiet_Scenes'}))
  fireEvent.click(screen.getByText('Edit tag preference',{exact:true}))
  await waitFor(()=>expect(screen.getByRole('combobox',{name:'Personal tag rating'}).value).toBe('-3'))
  expect(screen.getByRole('dialog',{name:'Quiet_Scenes preference settings'})).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Done',exact:true}))
  detail.unmount()
  render(<TagPreferences/>)
  fireEvent.click(await screen.findByRole('button',{name:'Edit quiet scenes'}))
  expect(screen.getByRole('combobox',{name:'Personal tag rating'}).value).toBe('-3')
  fireEvent.click(screen.getByRole('button',{name:'Clear tag preference'}))
  await screen.findByText('Preference cleared.')
  expect(rows).toEqual([])
})


test('bundled descriptions show without persistence; custom overrides and reset preserves ratings/favorites',async()=>{
  let rows=[]
  const listeners=new Set()
  const save=vi.fn(async payload=>{
    rows=payload.favorite||payload.rating||payload.description?[{...payload}]:[]
    listeners.forEach(fn=>fn(rows))
    return {success:true,rows}
  })
  window.electronAPI={getTagPreferences:async()=>rows,saveTagPreference:save,
    onTagPreferencesChanged:fn=>{listeners.add(fn);return()=>listeners.delete(fn)}}
  render(<><DetailTagsPanel readOnlyTags={['ARCADE','Unknown_fixture']}/><TagPreferences initialTag="arcade"/></>)
  const description=bundledTagDescription('arcade')
  expect(screen.getByRole('button',{name:'ARCADE'}).title).toContain(description)
  expect(screen.getByRole('button',{name:'Unknown_fixture'}).title).not.toContain(description)
  await screen.findByText('Bundled description (Atlas glossary)')
  const input=screen.getByRole('textbox',{name:'Tag description'})
  await waitFor(()=>expect(input.disabled).toBe(false))
  expect(input.value).toBe('')
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('checkbox',{name:'Favorite tag'}))
  fireEvent.change(screen.getByRole('combobox',{name:'Personal tag rating'}),{target:{value:'4'}})
  fireEvent.change(input,{target:{value:'My custom note'}})
  fireEvent.click(screen.getByRole('button',{name:'Save tag preference'}))
  await screen.findByText('Tag preference saved.')
  expect(save).toHaveBeenLastCalledWith({tag:'arcade',favorite:1,rating:4,description:'My custom note'})
  expect(screen.getByRole('button',{name:'ARCADE'}).title).toContain('My custom note')
  expect(screen.getByRole('button',{name:'ARCADE'}).title).not.toContain(description)
  // Reset a saved note without silently committing other unsaved edits.
  fireEvent.change(screen.getByRole('combobox',{name:'Personal tag rating'}),{target:{value:'-3'}})
  fireEvent.click(screen.getByRole('button',{name:'Reset description to default'}))
  await screen.findByText('Custom description cleared.')
  expect(save).toHaveBeenLastCalledWith({tag:'arcade',favorite:1,rating:4,description:''})
  expect(screen.getByRole('combobox',{name:'Personal tag rating'}).value).toBe('-3')
  expect(screen.getByRole('button',{name:'ARCADE'}).title).toContain(description)
  expect(input.value).toBe('')
})


test('reopened tag preference stays disabled until asynchronous persisted values hydrate',async()=>{
  let resolveRows
  const pending=new Promise(resolve=>{resolveRows=resolve})
  const save=vi.fn()
  window.electronAPI={getTagPreferences:()=>pending,saveTagPreference:save}
  render(<TagPreferences initialTag="qa tag 14"/>)
  const rating=screen.getByRole('combobox',{name:'Personal tag rating'})
  expect(rating.closest('fieldset').disabled).toBe(true)
  expect(save).not.toHaveBeenCalled()
  resolveRows([{tag:'qa tag 14',favorite:1,rating:4,description:'QA local note'}])
  await waitFor(()=>{
    expect(rating.closest('fieldset').disabled).toBe(false)
    expect(rating.value).toBe('4')
    expect(screen.getByRole('checkbox',{name:'Favorite tag'}).checked).toBe(true)
    expect(screen.getByRole('textbox',{name:'Tag description'}).value).toBe('QA local note')
  })
  expect(save).not.toHaveBeenCalled()
})
