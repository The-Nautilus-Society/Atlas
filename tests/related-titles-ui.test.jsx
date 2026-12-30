// @vitest-environment jsdom
import {test, expect, vi, afterEach} from 'vitest'
import {render, screen, cleanup, fireEvent, act, waitFor, within} from '@testing-library/react'
import RelatedTitlesPanel, { useRelatedTitles } from '../src/components/detail/page/RelatedTitles.jsx'
import GameDetailPage from '../src/components/detail/GameDetailPage.jsx'
import { DEFAULT_DETAIL_LAYOUT, normalizeDetailLayout } from '../src/components/detail/page/DetailPanelGrid.jsx'
import {backFromDetail, createHistory, pushSnapshot} from '../src/lib/navigationHistory.js'

function RelatedTitles({game,...props}) {
  const related=useRelatedTitles(game)
  return <RelatedTitlesPanel key={related.identity} groups={related.groups} {...props}/>
}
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
  fireEvent.click(screen.getByRole('button',{name:'Same creator settings'}))
  expect(screen.getByRole('button',{name:'Similar titles settings'})).toBeTruthy()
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

test('creator row appears without waiting for similarity; the old response cannot replace a different detail', async()=>{
  const resolvers = new Map()
  fixtureApi()
  getCatalogGames.mockImplementation(({options})=>new Promise(resolve=>{
    resolvers.set(options.relatedTo.recordId+':'+options.relatedMode, resolve)
  }))
  const page=render(<RelatedTitles game={parent} onSelect={()=>{}}/>)
  expect(screen.getByRole('status').textContent).toContain('Loading related titles')
  await act(async()=>resolvers.get('7:creator')({games:[creator]}))
  expect(screen.getByRole('button',{name:'Open Creator fixture'})).toBeTruthy()
  expect(screen.getByRole('button',{name:/Similar titles/}).disabled).toBe(true)
  page.rerender(<RelatedTitles game={{...parent,record_id:10}} onSelect={()=>{}}/>)
  await act(async()=>resolvers.get('7:similar')({games:[similar]}))
  expect(screen.queryByRole('button',{name:'Open Similar fixture'})).toBeNull()
  await act(async()=>{
    resolvers.get('10:creator')({games:[]})
    resolvers.get('10:similar')({games:[similar]})
  })
  expect(screen.getByRole('button',{name:'Open Similar fixture'})).toBeTruthy()
})

test('older detail layouts append one full-width related panel, saved placement wins',()=>{
  const old={rows:[{type:'columns',columns:[{mode:'flex'},{mode:'fixed',px:422}],cells:[['previews'],['rating']]}]}
  const ids=['previews','rating','related']
  const migrated=normalizeDetailLayout(old,ids)
  expect(migrated.rows[0]).toMatchObject(old.rows[0])
  expect(migrated.rows[1]).toEqual({type:'full',panels:['related']})
  const positioned={rows:[{type:'columns',columns:old.rows[0].columns,cells:[['previews','related'],['rating']]}]}
  expect(normalizeDetailLayout(positioned,ids).rows[0].cells).toEqual(positioned.rows[0].cells)
  expect(DEFAULT_DETAIL_LAYOUT.rows.at(-1)).toEqual({type:'full',panels:['related']})
})

test('related block participates in native drag-drop editor and size changes preview and persist', async()=>{
  let config={Appearance:{detailRelatedSplit:false,detailRelatedBannerSize:'normal'}}
  fixtureApi(undefined,config)
  window.electronAPI.getConfig=async()=>config
  window.electronAPI.saveSettings.mockImplementation(async next=>{config=next;return {success:true}})
  let page
  await act(async()=>{page=render(<GameDetailPage game={parent} onOpenRelated={()=>{}}/>)})
  await screen.findByRole('button',{name:'Open Creator fixture'})
  fireEvent.click(screen.getByTitle('Edit panel layout'))
  const related=screen.getByTestId('related-titles')
  const drag=related.parentElement.parentElement.querySelector('[title="Drag to move this panel"]')
  expect(drag).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Related titles settings'}))
  await act(async()=>fireEvent.change(screen.getByLabelText('Maximum thumbnail width'),{target:{value:'280'}}))
  expect(screen.getByRole('button',{name:'Open Creator fixture'}).style.maxWidth).toBe('280px')
  expect(JSON.parse(config.Appearance.detailPanelPrefs).related.maxWidth).toBe(280)
  await act(async()=>fireEvent.change(screen.getByLabelText('Related display'),{target:{value:'grid'}}))
  expect(screen.getByTestId('related-banner-row').dataset.display).toBe('grid')
  expect(JSON.parse(config.Appearance.detailPanelPrefs).related.display).toBe('grid')
  expect(getCatalogGames).toHaveBeenCalledTimes(2)
  fireEvent.click(within(screen.getByRole('dialog',{name:'Related titles settings'})).getByRole('button',{name:'Done'}))
  fireEvent.dragStart(drag)
  await act(async()=>fireEvent.drop(screen.getByText('Drop here for a full-width row (top)')))
  const saved=JSON.parse(config.Appearance.detailLayout)
  expect(saved.rows[0]).toEqual({type:'full',panels:['related']})
  expect(JSON.parse(config.Appearance.detailPanelPrefs).related.maxWidth).toBe(280)
  expect(JSON.parse(config.Appearance.detailPanelPrefs).related.display).toBe('grid')
  expect(getCatalogGames).toHaveBeenCalledTimes(2)
  page.unmount()
  await act(async()=>{page=render(<GameDetailPage game={parent} onOpenRelated={()=>{}}/>)})
  await screen.findByRole('button',{name:'Open Creator fixture'})
  expect(screen.getByRole('button',{name:'Open Creator fixture'}).style.maxWidth).toBe('280px')
  fireEvent.click(screen.getByTitle('Edit panel layout'))
  fireEvent.click(screen.getByRole('button',{name:'Related titles settings'}))
  expect(screen.getByLabelText('Maximum thumbnail width').value).toBe('280')
  expect(screen.getByLabelText('Related display').value).toBe('grid')
  fireEvent.click(within(screen.getByRole('dialog',{name:'Related titles settings'})).getByRole('button',{name:'Done'}))
  await act(async()=>fireEvent.click(screen.getByText('Reset to defaults')))
  expect(config.Appearance.detailRelatedBannerSize).toBe('normal')
  expect(config.Appearance.detailRelatedDisplay).toBe('row')
  expect(JSON.parse(config.Appearance.detailLayout).rows.at(-1)).toEqual({type:'full',panels:['related']})
})

test('related panel can be arranged even if the current title has no matches', async()=>{
  fixtureApi({creator:[],similar:[]})
  await act(async()=>render(<GameDetailPage game={parent} onOpenRelated={()=>{}}/>))
  await waitFor(()=>expect(screen.queryByRole('status',{name:'Loading related titles…'})).toBeNull())
  expect(screen.queryByTestId('related-titles')).toBeNull()
  fireEvent.click(screen.getByTitle('Edit panel layout'))
  const placeholder=screen.getByText('No matching titles for this game.')
  const drag=placeholder.parentElement.parentElement.parentElement.querySelector('[title="Drag to move this panel"]')
  expect(drag).toBeTruthy()
  expect(getCatalogGames).toHaveBeenCalledTimes(2)
})

test('split panels move independently, keep separate caps and vertical mode after reopening', async()=>{
  let config={Appearance:{detailRelatedSplit:false}}
  fixtureApi(undefined,config)
  window.electronAPI.getConfig=async()=>config
  window.electronAPI.saveSettings.mockImplementation(async next=>{config=next;return {success:true}})
  const page=render(<GameDetailPage game={parent} onOpenRelated={()=>{}}/>)
  await screen.findByRole('button',{name:'Open Creator fixture'})
  fireEvent.click(screen.getByTitle('Edit panel layout'))
  fireEvent.click(screen.getByRole('button',{name:'Related titles settings'}))
  await act(async()=>fireEvent.click(screen.getByLabelText('Split related title rows')))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:'Done'}))
  const creatorSettings=screen.getByRole('button',{name:'Same creator settings'})
  const similarSettings=screen.getByRole('button',{name:'Similar titles settings'})
  expect(creatorSettings.parentElement).not.toBe(similarSettings.parentElement)
  fireEvent.click(similarSettings)
  await act(async()=>fireEvent.change(screen.getByLabelText('Maximum thumbnail width'),{target:{value:'160'}}))
  await act(async()=>fireEvent.change(screen.getByLabelText('Related display'),{target:{value:'vertical'}}))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:'Done'}))
  expect(screen.getByRole('button',{name:'Open Similar fixture'}).style.maxWidth).toBe('160px')
  expect(screen.getByRole('button',{name:'Open Creator fixture'}).style.maxWidth).toBe('480px')
  fireEvent.dragStart(similarSettings.parentElement.querySelector('[draggable="true"]'))
  await act(async()=>fireEvent.drop(screen.getByText('Drop here for a full-width row (top)')))
  expect(JSON.parse(config.Appearance.detailLayout).rows[0]).toEqual({type:'full',panels:['relatedSimilar']})
  expect(JSON.parse(config.Appearance.detailLayout).rows.at(-1)).toEqual({type:'full',panels:['related']})
  page.unmount()
  render(<GameDetailPage game={parent} onOpenRelated={()=>{}}/>)
  await screen.findByRole('button',{name:'Open Similar fixture'})
  expect(screen.getAllByTestId('related-banner-row').map(row=>row.dataset.display)).toEqual(['vertical','row'])
  expect(screen.getByRole('button',{name:'Open Similar fixture'}).style.maxWidth).toBe('160px')
})

test('New to me requests a full fresh similar row, persists, and can be turned off when no matches remain',async()=>{
  let config={Appearance:{}}
  fixtureApi(undefined,config)
  window.electronAPI.getConfig=async()=>config
  window.electronAPI.saveSettings.mockImplementation(async next=>{config=next;return {success:true}})
  const unseen = card(10,'New fixture')
  getCatalogGames.mockImplementation(async ({options})=>({games:options.relatedUnseenOnly ? [unseen] : options.relatedMode==='creator' ? [creator] : [similar]}))
  const page=render(<GameDetailPage game={parent} onOpenRelated={()=>{}}/>)
  await screen.findByRole('button',{name:'Open Creator fixture'})
  fireEvent.click(screen.getByRole('button',{name:'Similar titles'}))
  expect(screen.getByRole('button',{name:'Open Similar fixture'})).toBeTruthy()
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'New to me'})))
  await screen.findByRole('button',{name:'Open New fixture'})
  expect(screen.queryByRole('button',{name:'Open Similar fixture'})).toBeNull()
  expect(getCatalogGames).toHaveBeenCalledWith({options:{relatedMode:'similar',relatedUnseenOnly:true,relatedTo:{catalogKey:null,recordId:7}}})
  expect(JSON.parse(config.Appearance.detailPanelPrefs).related.unseenOnly).toBe(true)
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'New to me'})))
  await screen.findByRole('button',{name:'Open Similar fixture'})
  expect(getCatalogGames).toHaveBeenCalledTimes(3)
  getCatalogGames.mockImplementation(async ({options})=>({games:options.relatedUnseenOnly ? [] : options.relatedMode==='creator' ? [creator] : [similar]}))
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'New to me'})))
  await screen.findByText('No uninstalled, non-wishlisted matches.')
  expect(screen.getByRole('button',{name:'New to me'}).getAttribute('aria-pressed')).toBe('true')
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'New to me'})))
  expect(screen.getByRole('button',{name:'Open Similar fixture'})).toBeTruthy()
  page.unmount()
})
