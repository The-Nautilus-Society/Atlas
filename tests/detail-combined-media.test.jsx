// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import GameDetailPage from '../src/components/detail/GameDetailPage.jsx'
import { buildPreviewMedia } from '../src/components/detail/page/previewMedia.js'
import { toMediaSrc } from '../src/utils/mediaSrc.js'

const video = 'https://example.test/trailer.webm'
const image1 = 'https://example.test/screens/screenshot1.png'
const image2 = 'https://example.test/screens/screenshot2.png'
const cover = 'C:/Atlas/data/images/cover.jpg'
const game = { record_id: 71, title: 'Gallery fixture', versions: [], atlas_cover: cover }
const api = window.electronAPI

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  vi.stubGlobal('Image', class {
    set src(value) { this.value = value; this.onload?.() }
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.electronAPI = api
})

test('gallery orders video, screenshots, resolved cover and removes duplicate and failed items before assigning indices', () => {
  const youtube = 'https://www.youtube.com/embed/abcdef123'
  const youtubeAlias = 'https://youtu.be/abcdef123'
  const out = buildPreviewMedia([image1, video, video, image2, youtube, youtubeAlias, cover, image1], new Set([image2]), toMediaSrc(cover))
  expect(out.map(({ url, type, index }) => [url, type, index])).toEqual([
    [video, 'video', 0], [youtube, 'video', 1], [image1, 'image', 2], [toMediaSrc(cover), 'cover', 3],
  ])
})

test('independent preview switches persist and actual viewer moves bidirectionally between videos, screenshots and cover', async () => {
  let config = { Appearance: { detailPanelPrefs: JSON.stringify({ previews: { maxWidth: 160 } }) } }
  window.electronAPI = {
    getPreviews: async () => [image1, video, image2, image1],
    onGameUpdated: () => () => {},
    getConfig: async () => config,
    saveSettings: vi.fn(async next => { config = next; return { success: true } }),
  }
  await act(async () => { render(<GameDetailPage game={game} />) })
  const grid = () => screen.getByTestId('preview-thumbnail-grid')
  const kinds = () => [...grid().children].map(el => el.dataset.mediaKind)
  expect(kinds()).toEqual(['image', 'image'])
  expect(screen.getByRole('heading', { name: 'Videos' })).toBeTruthy()
  expect(screen.getByRole('region', { name: 'Cover' })).toBeTruthy()

  fireEvent.click(screen.getByTitle('Edit panel layout'))
  fireEvent.click(screen.getByRole('button', { name: 'Previews settings' }))
  const modal = screen.getByRole('dialog', { name: 'Previews settings' })
  const videos = within(modal).getByRole('checkbox', { name: 'Show videos' })
  const covers = within(modal).getByRole('checkbox', { name: 'Show cover' })
  expect(videos.checked).toBe(false)
  expect(covers.checked).toBe(false)
  await act(async () => { fireEvent.click(videos) })
  expect(kinds()).toEqual(['video', 'image', 'image'])
  await act(async () => { fireEvent.click(covers) })
  expect(kinds()).toEqual(['video', 'image', 'image', 'cover'])
  expect([...grid().children].every(el => el.style.maxWidth === '160px')).toBe(true)
  await waitFor(() => expect(JSON.parse(config.Appearance.detailPanelPrefs).previews).toEqual({ maxWidth: 160, showVideos: true, showCover: true }))

  fireEvent.click(within(modal).getByRole('button', { name: 'Done' }))
  fireEvent.click(screen.getByTitle('Done editing layout'))
  fireEvent.click(within(grid()).getByRole('button', { name: 'Trailer 1' }))
  const viewer = () => within(screen.getByTitle('Close (Esc)').parentElement.parentElement)
  expect(viewer().getByText('1 / 4')).toBeTruthy()
  expect(viewer().getByText('1 / 4').closest('div').parentElement.querySelector('video').src).toBe(video)
  fireEvent.click(viewer().getByTitle('Next (→)'))
  expect(viewer().getByAltText('Preview 2').src).toBe(image1)
  fireEvent.keyDown(window, { key: 'ArrowRight' })
  expect(viewer().getByAltText('Preview 3').src).toBe(image2)
  fireEvent.click(viewer().getByTitle('Next (→)'))
  expect(viewer().getByAltText('Preview 4').src).toBe(toMediaSrc(cover))
  fireEvent.click(viewer().getByTitle('Next (→)'))
  expect(viewer().getByText('1 / 4')).toBeTruthy()
  fireEvent.keyDown(window, { key: 'ArrowLeft' })
  expect(viewer().getByAltText('Preview 4').src).toBe(toMediaSrc(cover))
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByTitle('Close (Esc)')).toBeNull()
  // The independent standalone panels remain visible.
  expect(screen.getByRole('heading', { name: 'Videos' })).toBeTruthy()
  expect(screen.getByRole('region', { name: 'Cover' })).toBeTruthy()
  fireEvent.click(screen.getByTitle('Edit panel layout'))
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Remove Videos panel' })))
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Remove Cover panel' })))
  fireEvent.click(screen.getByTitle('Done editing layout'))
  expect(screen.queryByRole('heading', { name: 'Videos' })).toBeNull()
  expect(screen.queryByRole('region', { name: 'Cover' })).toBeNull()
  expect(kinds()).toEqual(['video', 'image', 'image', 'cover'])
  await waitFor(() => expect(JSON.parse(config.Appearance.detailLayout).disabledPanels).toEqual(expect.arrayContaining(['videos', 'cover'])))
})

test('empty title does not show description or phantom cover even with combined cover enabled', async () => {
  const config = { Appearance: { detailPanelPrefs: JSON.stringify({ previews: { showCover: true } }) } }
  window.electronAPI = { getPreviews: async () => [image1], onGameUpdated: () => () => {}, getConfig: async () => config }
  await act(async () => { render(<GameDetailPage game={{ record_id: 72, title: 'Sparse fixture', versions: [] }} />) })
  expect(screen.queryByRole('region', { name: 'Cover' })).toBeNull()
  expect(screen.queryByRole('region', { name: 'Description' })).toBeNull()
  expect(screen.queryByText('No description available')).toBeNull()
  expect(screen.queryByText('Box art unavailable')).toBeNull()
  expect([...screen.getByTestId('preview-thumbnail-grid').children].map(el => el.dataset.mediaKind)).toEqual(['image'])
})

test('height fit is optional in every panel settings overlay and saved globally',async()=>{
  let config={Appearance:{}}
  window.electronAPI={getPreviews:async()=>[image1],onGameUpdated:()=>()=>{},getConfig:async()=>config,saveSettings:vi.fn(async next=>{config=next;return {success:true}})}
  const page=render(<GameDetailPage game={game}/>)
  await screen.findByTestId('preview-thumbnail-grid')
  fireEvent.click(screen.getByTitle('Edit panel layout'))
  fireEvent.click(screen.getByRole('button',{name:'Previews settings'}))
  const toggle=()=>screen.getByRole('checkbox',{name:'Fit height to neighboring panels'})
  expect(toggle().checked).toBe(false)
  await act(async()=>fireEvent.click(toggle()))
  expect(JSON.parse(config.Appearance.detailPanelPrefs).previews.fitHeight).toBe(true)
  fireEvent.click(within(screen.getByRole('dialog',{name:'Previews settings'})).getByRole('button',{name:'Done'}))
  fireEvent.click(screen.getByRole('button',{name:'Details settings'}))
  expect(toggle().checked).toBe(false)
  fireEvent.click(within(screen.getByRole('dialog',{name:'Details settings'})).getByRole('button',{name:'Done'}))
  fireEvent.click(screen.getByTitle('Done editing layout'))
  // The fixture has no related panel, so the preference is saved but the
  // preview retains its natural height. Discovery similarly hides related.
  expect(screen.queryByTestId('detail-height-fit-previews')).toBeNull()
  page.unmount()
  render(<GameDetailPage game={{...game,record_id:72}} navigation={{discovery:true,index:0,total:2}} onOpenRelated={()=>{}}/>)
  await screen.findByTestId('preview-thumbnail-grid')
  expect(screen.queryByTestId('detail-height-fit-previews')).toBeNull()
  fireEvent.click(screen.getByTitle('Edit panel layout'))
  fireEvent.click(screen.getByRole('button',{name:'Previews settings'}))
  expect(toggle().checked).toBe(true)
})

test('Show all tags preference persists for subsequent detail pages',async()=>{
  let config={Appearance:{}}
  const tags=Array.from({length:16},(_,i)=>'Tag'+i).join(',')
  window.electronAPI={getPreviews:async()=>[],onGameUpdated:()=>()=>{},getConfig:async()=>config,saveSettings:vi.fn(async next=>{config=next;return {success:true}})}
  const record={catalogKey:'atlas:9001',atlas_id:9001,isCatalogEntry:true,title:'Tags fixture',tags,versions:[]}
  const view=render(<GameDetailPage game={record}/>)
  await screen.findByRole('button',{name:'+7 more'})
  fireEvent.click(screen.getByTitle('Edit panel layout'))
  fireEvent.click(screen.getByRole('button',{name:'Tags settings'}))
  const modal=screen.getByRole('dialog',{name:'Tags settings'})
  const toggle=within(modal).getByRole('checkbox',{name:'Show all tags'})
  expect(toggle.checked).toBe(false)
  await act(async()=>fireEvent.click(toggle))
  expect(JSON.parse(config.Appearance.detailPanelPrefs).tags.showAllTags).toBe(true)
  fireEvent.click(within(modal).getByRole('button',{name:'Done'}))
  fireEvent.click(screen.getByTitle('Done editing layout'))
  expect(screen.getByRole('button',{name:'Tag15'})).toBeTruthy()
  view.unmount()
  render(<GameDetailPage game={{...record,atlas_id:9002,catalogKey:'atlas:9002'}}/>)
  await screen.findByRole('button',{name:'Tag15'})
})

test('adaptive previews and full description are independent opt-ins saved through the existing editor', async () => {
  let config = { Appearance: {} }
  window.electronAPI = { getPreviews: async () => [image1, image2], onGameUpdated: () => () => {}, getConfig: async () => config, saveSettings: vi.fn(async next => { config = next; return { success: true } }) }
  await act(async () => render(<GameDetailPage game={{ ...game, overview: 'Description line. '.repeat(100) }} />))
  fireEvent.click(screen.getByTitle('Edit panel layout'))
  fireEvent.click(screen.getByRole('button', { name: 'Description settings' }))
  let modal = screen.getByRole('dialog', { name: 'Description settings' })
  const full = within(modal).getByRole('checkbox', { name: 'Show full description' })
  expect(full.checked).toBe(false)
  await act(async () => fireEvent.click(full))
  fireEvent.click(within(modal).getByRole('button', { name: 'Done' }))
  fireEvent.click(screen.getByRole('button', { name: 'Previews settings' }))
  modal = screen.getByRole('dialog', { name: 'Previews settings' })
  const adaptive = within(modal).getByRole('checkbox', { name: 'Adapt thumbnail columns to neighboring height' })
  expect(adaptive.checked).toBe(false)
  await act(async () => fireEvent.click(adaptive))
  fireEvent.change(within(modal).getByLabelText('Maximum thumbnail width'), { target: { value: '0' } })
  fireEvent.click(within(modal).getByRole('button', { name: 'Done' }))
  fireEvent.click(screen.getByTitle('Done editing layout'))
  await waitFor(() => expect(JSON.parse(config.Appearance.detailPanelPrefs)).toMatchObject({ description: { showFull: true }, previews: { adaptiveColumns: true, maxWidth: 0 } }))
  expect(screen.getByRole('region', { name: 'Description' }).querySelector('div').style.webkitLineClamp).toBe('')
})

test('derived-only tag panel appears without raw tags and never persists automatic tags through the pencil editor',async()=>{
  const derived={tag:'space ship',display:'Space Ship',ruleIds:['rule-1'],derivedOnly:true}
  const raw={tag:'action',display:'Action'}
  let tags=[]
  const tagState=()=>({tags,entries:tags.map(tag=>({tag:tag.toLowerCase(),display:tag})),catalogTags:[],overridden:true})
  const setTagOverride=vi.fn(async ({tags:next})=>{tags=next;return {success:true,...tagState()}})
  window.electronAPI={getPreviews:async()=>[],onGameUpdated:()=>()=>{},getConfig:async()=>({Appearance:{}}),getTagState:async()=>tagState(),setTagOverride,getKnownTags:async()=>[]}
  const onMetadataSearch=vi.fn()
  const record={record_id:72,title:'Rule fixture',versions:[],canonicalTags:[derived]}
  const view=render(<GameDetailPage game={record} onMetadataSearch={onMetadataSearch}/>)
  const panel=()=>within(screen.getByRole('region',{name:'Tags'}))
  const tag=await screen.findByRole('button',{name:'Space Ship'})
  expect(tag.title).toContain('Rule-derived')
  expect(panel().getByText('1 tags')).toBeTruthy()
  fireEvent.click(tag)
  expect(onMetadataSearch).toHaveBeenCalledWith(expect.objectContaining({field:'tag',value:'space ship'}),expect.anything())
  await act(async()=>fireEvent.click(panel().getByRole('button',{name:'Edit tags'})))
  expect(panel().getByText('No tags')).toBeTruthy()
  expect(panel().queryByRole('button',{name:'Remove Space Ship'})).toBeNull()
  const editor=panel().getByPlaceholderText(/add a tag/i)
  fireEvent.change(editor,{target:{value:'Action'}})
  fireEvent.keyDown(editor,{key:'Enter'})
  await waitFor(()=>expect(setTagOverride).toHaveBeenCalledWith({recordId:72,tags:['Action']}))
  view.rerender(<GameDetailPage game={{...record,canonicalTags:[derived,raw]}} onMetadataSearch={onMetadataSearch}/>)
  fireEvent.click(panel().getByRole('button',{name:'Done editing'}))
  expect(panel().getByText('2 tags')).toBeTruthy()
  expect(panel().getByRole('button',{name:'Space Ship'}).title).toContain('Rule-derived')
  expect(panel().getByRole('button',{name:'Action'}).title).not.toContain('Rule-derived')
  // The same canonical identity may be contributed by both a rule and a raw tag.
  view.rerender(<GameDetailPage game={{...record,canonicalTags:[derived,{...raw,ruleIds:['rule-2'],derivedOnly:false}]}} onMetadataSearch={onMetadataSearch}/>)
  expect(panel().getByText('2 tags')).toBeTruthy()
  expect(panel().getByRole('button',{name:'Action'}).title).toContain('also present in source or manual tags')
  await act(async()=>fireEvent.click(panel().getByRole('button',{name:'Edit tags'})))
  expect(panel().getByRole('button',{name:'Remove Action'})).toBeTruthy()
  expect(panel().queryByRole('button',{name:'Remove Space Ship'})).toBeNull()
  // Disable the rules: the raw tag survives, while the derived-only one disappears.
  view.rerender(<GameDetailPage game={{...record,canonicalTags:[raw]}} onMetadataSearch={onMetadataSearch}/>)
  fireEvent.click(panel().getByRole('button',{name:'Done editing'}))
  expect(panel().getByText('1 tags')).toBeTruthy()
  expect(panel().queryByRole('button',{name:'Space Ship'})).toBeNull()
  expect(panel().getByRole('button',{name:'Action'}).title).not.toContain('Rule-derived')
})
