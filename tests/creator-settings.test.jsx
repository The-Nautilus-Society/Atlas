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
  window.electronAPI={getCreatorManager:async()=>initial,searchCreatorCredits:vi.fn(async payload=>payload.mode==='overview'?[]:[first]),saveCreatorChange}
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

test('full creator overview is virtualized, locally filtered and opens exact-source title review',async()=>{
  const entries=Array.from({length:19000},(_,i)=>({source:'atlas',role:'developer',rawName:'Studio '+String(i).padStart(5,'0'),count:i+1,creatorId:null}))
  const searchCreatorCredits=vi.fn(async payload=>payload.mode==='overview'?entries:[{source:'atlas',role:'developer',rawName:'Studio 18999',subjectKey:'atlas:42',title:'Exact credit fixture'}])
  window.electronAPI={getCreatorManager:async()=>({revision:0,identities:[],aliases:[],canUndo:false}),searchCreatorCredits}
  render(<CreatorsSettings/>)
  await screen.findByText('19,000 source labels')
  expect(screen.getAllByRole('button',{name:/Review Studio/}).length).toBeLessThan(40)
  fireEvent.change(screen.getByLabelText('Sort creator list'),{target:{value:'count'}})
  expect(screen.getByRole('button',{name:/Review Studio 18999/})).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Filter creator list'),{target:{value:'Studio 18999'}})
  await screen.findByText('1 of 19,000 source labels')
  expect(searchCreatorCredits).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button',{name:/Review Studio 18999/}))
  await screen.findByText('Exact credit fixture · atlas:42')
  expect(searchCreatorCredits).toHaveBeenLastCalledWith({source:'atlas',role:'developer',query:'Studio 18999',exact:true})
})

test('bundled creator pair goes through manual title-only staging and revision-checked save',async()=>{
  const observations=[
    {source:'atlas',role:'developer',rawName:'NeutralStudio',subjectKey:'atlas:1',title:'Neutral fixture',titleCreatorId:null,scope:'title'},
    {source:'steam',role:'developer',rawName:'Neutral Studio',subjectKey:'steam:2',title:'Neutral fixture',titleCreatorId:null,scope:'title'}
  ]
  const state={revision:0,identities:[],aliases:[],canUndo:false}
  const saveCreatorChange=vi.fn(async()=>({success:true,state:{...state,revision:1,identities:[{id:1,role:'developer',display_name:'Neutral Studio'}]}}))
  const searchCreatorCredits=vi.fn(async payload=>payload.mode==='suggestions'?[{displayName:'Neutral Studio',observations,mappingEvidence:'direct non-DLC mapped title'}]:[])
  window.electronAPI={getCreatorManager:async()=>state,searchCreatorCredits,saveCreatorChange}
  render(<CreatorsSettings/>)
  fireEvent.click(screen.getByRole('button',{name:'Load suggested aliases'}))
  await screen.findByRole('button',{name:'Review pair'})
  expect(saveCreatorChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'Review pair'}))
  expect(screen.getByText('Review changes (2)')).toBeTruthy()
  expect(saveCreatorChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'Create identity and aliases'}))
  await waitFor(()=>expect(saveCreatorChange).toHaveBeenCalledWith({revision:0,change:{action:'create',displayName:'Neutral Studio',observations:observations.map(row=>({...row,ownerId:null}))}}))
})
