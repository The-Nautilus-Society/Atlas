// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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
