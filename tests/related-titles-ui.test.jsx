// @vitest-environment jsdom
import {test, expect, vi, afterEach} from 'vitest'
import {render, screen, cleanup, fireEvent, act, waitFor} from '@testing-library/react'
import RelatedTitles from '../src/components/detail/page/RelatedTitles.jsx'
import GameDetailPage from '../src/components/detail/GameDetailPage.jsx'
import {backFromDetail, createHistory, pushSnapshot} from '../src/lib/navigationHistory.js'

const api = window.electronAPI
const parent = {record_id:7,title:'Parent fixture',creator:'QA Team',versions:[]}
const card = (id,title) => ({catalogKey:'atlas:'+id,record_id:'catalog:'+id,title,creator:'QA Team',isCatalogEntry:true,versions:[]})
const creator = card(8,'Creator fixture'), similar = card(9,'Similar fixture')
const getCatalogGames = vi.fn()
afterEach(()=>{cleanup();window.electronAPI=api;getCatalogGames.mockReset()})
const fixtureApi = (groups={creator:[creator],similar:[similar]},config={})=>{
  getCatalogGames.mockImplementation(async args=>({games:groups[args.options.relatedMode]}))
  window.electronAPI={getCatalogGames,getPreviews:async()=>[],onGameUpdated:()=>()=>{},getConfig:async()=>config,saveSettings:vi.fn().mockResolvedValue({success:true})}
}
test('same creator preferred in the shared real banner row; toggle uses prefetched content',async()=>{
  fixtureApi()
  const select=vi.fn()
  render(<RelatedTitles game={parent} onSelect={select}/>)
  await screen.findByRole('button',{name:'Open Creator fixture'})
  expect(screen.getByRole('button',{name:'Same creator'}).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getAllByTestId('related-banner-row')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button',{name:'Similar titles'}))
  expect(screen.getByRole('button',{name:'Open Similar fixture'})).toBeTruthy()
  expect(screen.queryByRole('button',{name:'Open Creator fixture'})).toBeNull()
  fireEvent.keyDown(screen.getByRole('button',{name:'Open Similar fixture'}),{key:'Enter'})
  expect(select.mock.calls[0][0].catalogKey).toBe('atlas:9')
  expect(getCatalogGames).toHaveBeenCalledTimes(2)
})
test('no creator falls back to similar; empty modes and empty rows disappear',async()=>{
  fixtureApi({creator:[],similar:[similar]})
  const page=render(<RelatedTitles game={parent} onSelect={()=>{}}/>)
  await screen.findByRole('button',{name:'Open Similar fixture'})
  expect(screen.getByRole('button',{name:'Same creator'}).disabled).toBe(true)
  fixtureApi({creator:[],similar:[]})
  page.rerender(<RelatedTitles game={{...parent,record_id:10}} onSelect={()=>{}}/>)
  await waitFor(()=>expect(screen.queryByTestId('related-titles')).toBeNull())
})
test('real detail layout editor persists split mode; active Discovery never loads related titles',async()=>{
  fixtureApi({creator:[creator],similar:[similar]}, {Appearance:{detailRelatedSplit:true}})
  let page
  await act(async()=>{page=render(<GameDetailPage game={parent} onOpenRelated={()=>{}}/>)})
  await screen.findByRole('button',{name:'Open Creator fixture'})
  expect(screen.getAllByTestId('related-banner-row')).toHaveLength(2)
  fireEvent.click(screen.getByTitle('Edit panel layout'))
  const split=screen.getByLabelText('Split related title rows')
  expect(split.checked).toBe(true)
  await act(async()=>fireEvent.click(split))
  expect(window.electronAPI.saveSettings).toHaveBeenCalledWith(expect.objectContaining({Appearance:{detailRelatedSplit:false}}))
  expect(screen.getAllByTestId('related-banner-row')).toHaveLength(1)
  page.unmount()
  getCatalogGames.mockClear()
  await act(async()=>render(<GameDetailPage game={parent} onOpenRelated={()=>{}} navigation={{discovery:true}}/>))
  expect(getCatalogGames).not.toHaveBeenCalled()
})
test('detail Back returns to original title for related children, then uncovers the gallery',()=>{
  const gallery={view:'browse'}, source={view:'detail',game:parent}, child={view:'detail',game:similar,relatedOrigin:true}
  const history=[gallery,source,child].reduce(pushSnapshot,createHistory())
  const back=backFromDetail(history)
  expect(back.snapshot).toEqual(source)
  expect(backFromDetail(back.history).snapshot).toEqual(gallery)
})
