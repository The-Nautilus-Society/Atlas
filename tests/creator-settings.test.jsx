// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest'
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import CreatorsSettings from '../src/components/settings/CreatorsSettings.jsx'
import {settingsIcons} from '../src/components/settings/settingsIcons.js'
afterEach(()=>{cleanup();delete window.electronAPI})
test('creator settings stages explicit exact credit scope and does not write until confirmed',async()=>{
  const first={source:'atlas',role:'developer',subjectKey:'atlas:1',rawName:'StudioName',title:'Neutral Fixture',creatorId:7,titleCreatorId:null,sourceCreatorId:7}
  const initial={revision:4,identities:[{id:7,role:'developer',display_name:'Existing'}],aliases:[],canUndo:false}
  const saveCreatorChange=vi.fn(async()=>({success:true,state:{...initial,revision:5,identities:[...initial.identities,{id:8,role:'developer',display_name:'New Studio'}],canUndo:true}}))
  window.electronAPI={getCreatorManager:async()=>initial,searchCreatorCredits:vi.fn(async()=>[first]),saveCreatorChange}
  expect(settingsIcons.some(row=>row.name==='Creators'&&!row.hidden)).toBe(true)
  render(<CreatorsSettings/>)
  await screen.findByRole('option',{name:'Existing (developer, #7)'})
  fireEvent.change(screen.getByLabelText('Source'),{target:{value:'atlas'}})
  fireEvent.change(screen.getByLabelText('Creator or title'),{target:{value:'Studio'}})
  fireEvent.click(screen.getByRole('button',{name:'Search'}))
  await screen.findByText('Neutral Fixture · atlas:1 · Existing')
  fireEvent.click(screen.getByRole('button',{name:'This title only'}))
  fireEvent.change(screen.getByLabelText('Display name'),{target:{value:'New Studio'}})
  expect(saveCreatorChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'Create identity and aliases'}))
  await waitFor(()=>expect(saveCreatorChange).toHaveBeenCalledWith({revision:4,change:{action:'create',displayName:'New Studio',observations:[{...first,scope:'title',ownerId:null}]}}))
  await screen.findByText('Creator identities saved. Original title credits are unchanged.')
  expect(screen.getByRole('button',{name:'Undo last creator edit'}).disabled).toBe(false)
})
