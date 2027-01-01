// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest'
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import Recommendations from '../src/components/settings/Recommendations.jsx'
import DetailTagsPanel from '../src/components/detail/page/DetailTagsPanel.jsx'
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
  const page=render(<Recommendations/>)
  fireEvent.click(screen.getByRole('button',{name:'Tag preferences'}))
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
  render(<Recommendations/>)
  fireEvent.click(screen.getByRole('button',{name:'Tag preferences'}))
  fireEvent.click(await screen.findByRole('button',{name:'Edit quiet scenes'}))
  expect(screen.getByRole('combobox',{name:'Personal tag rating'}).value).toBe('-3')
  fireEvent.click(screen.getByRole('button',{name:'Clear tag preference'}))
  await screen.findByText('Preference cleared.')
  expect(rows).toEqual([])
})
