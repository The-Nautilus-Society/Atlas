// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import AppChangelog from '../src/components/ui/AppChangelog.jsx'
import { appReleaseCards, filterReleaseCards } from '../src/utils/appChangelog.js'

const release = (version, date, body, name = 'Atlas v' + version) => ({
  tag_name: 'v' + version, name, body, published_at: date,
  prerelease: version.includes('-nightly.'), draft: false,
  html_url: 'https://example.invalid/not-allowlisted',
})
const history = [
  release('0.9.18-nightly.543', '2026-12-22T00:00:00Z', '## What’s new\n\n- Next change'),
  release('0.9.18-nightly.542', '2026-12-21T23:20:00Z', '## What’s new\n\n- **Media** Add Asset Processing', 'Media processing'),
  release('0.9.18-nightly.541', '2026-12-21T23:00:00Z', '- New update controls'),
  release('0.9.17', '2026-12-20T01:00:00Z', '- Stable fixes'),
]

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete window.electronAPI
})

it('shows published versions as cards, distinguishes the installed build and applies both filters', async () => {
  const openExternalUrl = vi.fn()
  window.electronAPI = { openExternalUrl }
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => history })))
  render(<AppChangelog view={{}} installed="0.9.18-nightly.541" onClose={vi.fn()} />)
  expect(await screen.findByText('Media processing')).toBeTruthy()
  expect(screen.getByText('Installed')).toBeTruthy()
  expect(screen.getAllByRole('article')).toHaveLength(4)
  expect(screen.queryByText('## What’s new')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Open v0.9.18-nightly.542 on GitHub' }))
  expect(openExternalUrl).toHaveBeenCalledWith('https://github.com/The-Nautilus-Society/Atlas/releases/tag/v0.9.18-nightly.542')
  fireEvent.click(screen.getByRole('checkbox', { name: 'From the installed version on' }))
  expect(screen.getAllByRole('article')).toHaveLength(3)
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(screen.getByRole('button', { name: /^stable$/i }))
  expect(screen.getAllByRole('article')).toHaveLength(1)
  expect(screen.getByText('Stable fixes')).toBeTruthy()
})

it('omits drafts and unknown tags and limits update notes to the exact offered version', async () => {
  const data = [...history, { ...history[0], tag_name: 'unsafe/path' },
    { ...history[0], tag_name: 'v0.9.18-nightly.544', draft: true }]
  const cards = appReleaseCards(data)
  expect(cards).toHaveLength(4)
  expect(filterReleaseCards(cards, { installed: '0.9.18-nightly.541', target: '0.9.18-nightly.542' }).map(c => c.version))
    .toEqual(['0.9.18-nightly.542'])
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => data })))
  render(<AppChangelog view={{ target: '0.9.18-nightly.542' }} installed="0.9.18-nightly.541" onClose={vi.fn()} />)
  expect(await screen.findByText('Media processing')).toBeTruthy()
  expect(screen.getAllByRole('article')).toHaveLength(1)
  expect(screen.queryByText('Next change')).toBeNull()
})

it('falls back to bundled notes when the public release list cannot be loaded', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })))
  render(<AppChangelog view={{}} installed="0.9.18-nightly.541" onClose={vi.fn()} />)
  expect(await screen.findByText(/Showing bundled notes/)).toBeTruthy()
  expect(screen.getAllByRole('article').length).toBeGreaterThan(0)
})

it('version changelog has an About tab with existing links, notices and tour controls', async()=>{
  const openExternalUrl=vi.fn(), onReplayTour=vi.fn(), onShowReleaseNotes=vi.fn(), onClose=vi.fn()
  window.electronAPI={openExternalUrl}
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>history})))
  render(<AppChangelog view={{}} installed="0.9.18-nightly.541" onClose={onClose} onReplayTour={onReplayTour} onShowReleaseNotes={onShowReleaseNotes}/>)
  await screen.findByText('Media processing')
  expect(screen.getByRole('tab',{name:/changelog/i}).getAttribute('aria-selected')).toBe('true')
  fireEvent.click(screen.getByRole('tab',{name:/about/i}))
  expect(screen.getByRole('heading',{name:'About Atlas'})).toBeTruthy()
  expect(screen.queryByRole('article')).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:/third-party licenses/i}))
  expect(screen.getByText('Electron',{exact:true})).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:/GitHub Source code/i}))
  expect(openExternalUrl).toHaveBeenCalledWith('https://github.com/The-Nautilus-Society/Atlas')
  fireEvent.click(screen.getByRole('button',{name:'Take the tour'}))
  expect(onReplayTour).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button',{name:'Release notes'}))
  expect(onShowReleaseNotes).toHaveBeenCalledOnce()
  fireEvent.keyDown(screen.getByRole('tab',{name:/about/i}),{key:'ArrowLeft'})
  expect(screen.getByRole('tab',{name:/changelog/i}).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByText('Media processing')).toBeTruthy()
  fireEvent.keyDown(window,{key:'Escape'})
  expect(onClose).toHaveBeenCalledOnce()
})

it('offers a complete non-latest exact update, keeps unsupported cards readable and does not pick latest automatically',async()=>{
  const signed=row=>({...row,assets:['','.staged.json','.staged.sig'].map(suffix=>({
    name:'Atlas-'+row.tag_name.slice(1)+'-windows-x64.zip'+suffix,size:suffix==='.staged.sig'?64:100,state:'uploaded'
  }))})
  const data=[...history.map(signed),
    release('0.9.18-nightly.540','2026-12-19T00:00:00Z','- Older notes'),
    release('0.9.18-nightly.544','2026-12-23T00:00:00Z','- Archived notes')]
  const installSelectedAppRelease=vi.fn(async()=>({success:false,cancelled:true}))
  window.electronAPI={getAppUpdateState:async()=>({status:'available',version:'0.9.18-nightly.543',selectedRelease:{
    supported:true,currentVersion:'0.9.18-nightly.541',baseline:'0.9.18-nightly.541',branch:'nightly'
  }}),installSelectedAppRelease}
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>data})))
  render(<AppChangelog view={{}} installed="0.9.18-nightly.541" onClose={vi.fn()} />)
  const pick=await screen.findByRole('button',{name:'Install v0.9.18-nightly.542'})
  await waitFor(()=>expect(pick.disabled).toBe(false))
  expect(screen.getByRole('button',{name:'Install v0.9.18-nightly.543'}).disabled).toBe(false)
  expect(screen.getByRole('button',{name:'Install v0.9.18-nightly.544'}).disabled).toBe(true)
  expect(screen.getByRole('button',{name:'Install v0.9.18-nightly.540'}).disabled).toBe(true)
  expect(screen.getByRole('button',{name:'Install v0.9.17'}).disabled).toBe(true)
  expect(screen.queryByRole('button',{name:'Install v0.9.18-nightly.541'})).toBeNull()
  expect(screen.getByText(/No complete signed Windows package/)).toBeTruthy()
  fireEvent.click(pick)
  await waitFor(()=>expect(installSelectedAppRelease).toHaveBeenCalledWith('0.9.18-nightly.542'))
  expect(installSelectedAppRelease).toHaveBeenCalledOnce()
  await waitFor(()=>expect(pick.disabled).toBe(false))
})

it('non-Windows platform retains changelog but disables exact-version install with explanation',async()=>{
  window.electronAPI={getAppUpdateState:async()=>({selectedRelease:{supported:false,reason:'Exact-version installation requires Windows x64'}})}
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>history})))
  render(<AppChangelog view={{}} installed="0.9.18-nightly.541" onClose={vi.fn()} />)
  expect(await screen.findByText('Exact-version installation requires Windows x64')).toBeTruthy()
  expect((await screen.findByRole('button',{name:'Install v0.9.18-nightly.542'})).disabled).toBe(true)
  expect(screen.getByRole('button',{name:'Check for updates'}).disabled).toBe(false)
})

it('allows closing the changelog while exact release verification continues',async()=>{
  const signed=history.map(row=>({...row,assets:['','.staged.json','.staged.sig'].map(suffix=>({
    name:'Atlas-'+row.tag_name.slice(1)+'-windows-x64.zip'+suffix,size:suffix==='.staged.sig'?64:100,state:'uploaded'
  }))}))
  let finish
  const installSelectedAppRelease=vi.fn(()=>new Promise(resolve=>{finish=resolve}))
  const onClose=vi.fn()
  window.electronAPI={getAppUpdateState:async()=>({selectedRelease:{supported:true,currentVersion:'0.9.18-nightly.541',baseline:'0.9.18-nightly.541',branch:'nightly'}}),installSelectedAppRelease}
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>signed})))
  const {rerender}=render(<AppChangelog view={{}} installed="0.9.18-nightly.541" onClose={onClose}/>)
  const pick=await screen.findByRole('button',{name:'Install v0.9.18-nightly.542'})
  await waitFor(()=>expect(pick.disabled).toBe(false))
  fireEvent.click(pick)
  expect(installSelectedAppRelease).toHaveBeenCalledOnce()
  expect(pick.disabled).toBe(true)
  expect(screen.getByRole('button',{name:'Close changelog'}).disabled).toBe(false)
  fireEvent.click(screen.getByRole('button',{name:'Close changelog'}))
  fireEvent.keyDown(window,{key:'Escape'})
  fireEvent.click(screen.getByRole('presentation'))
  expect(onClose).toHaveBeenCalledTimes(3)
  finish({success:true})
  await waitFor(()=>expect(pick.disabled).toBe(false))
  rerender(<AppChangelog view={{}} installed="0.9.18-nightly.541" onClose={onClose} updateBusy={true} updateVersion="0.9.18-nightly.542"/>)
  expect(pick.disabled).toBe(true)
  expect(screen.getByRole('button',{name:'Close changelog'}).disabled).toBe(false)
})
