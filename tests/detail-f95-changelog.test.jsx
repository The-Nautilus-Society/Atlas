// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import TitleChangelog from '../src/components/detail/page/TitleChangelog.jsx'
import InfoPanel from '../src/components/detail/page/InfoPanel.jsx'
import { PREVIEW_BACK_EVENT } from '../src/lib/keyboardShortcuts.js'
import ActionBar from '../src/components/detail/page/ActionBar.jsx'

afterEach(() => { cleanup(); delete window.electronAPI })

test('The changelog overlay displays saved history offline and keeps it after an explicit failed refresh', async () => {
  window.electronAPI = {
    getCachedF95Changelog: vi.fn(async () => ({ changelog: 'Fixed saves', version: 'v2' })),
    updateLinksGet: vi.fn(async () => ({ ok: false, code: 'RATE_LIMITED', error: 'Try again later.' })),
  }
  render(<TitleChangelog game={{ title: 'Example', f95_id: 123, changelog: 'Old catalog history' }} />)
  expect(await screen.findByText('Fixed saves')).toBeTruthy()
  expect(window.electronAPI.updateLinksGet).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Refresh from F95zone' }))
  expect((await screen.findByRole('status')).textContent).toBe('Try again later.')
  expect(screen.getByText('Fixed saves')).toBeTruthy()
})

test('cached version history renders a separate disclosure for each version without refetching', async () => {
  window.electronAPI = {
    getCachedF95Changelog: vi.fn(async () => ({
      changelog: 'v0.10.0\n- Updated menus\n\nv0.9.1\n- Fixed saves\n\nv0.9\n- Added music\n\nv0.8\n- Added gallery',
      version: 'v0.10.0',
    })),
    updateLinksGet: vi.fn(),
  }
  const { container } = render(<TitleChangelog game={{ title: 'Example', f95_id: 123 }} />)
  await screen.findByText('v0.9.1', { selector: 'summary' })
  const groups = [...container.querySelectorAll('details')]
  expect(groups.map(group => group.querySelector('summary').textContent)).toEqual(['v0.10.0', 'v0.9.1', 'v0.9', 'v0.8'])
  expect(groups.map(group => group.open)).toEqual([true, false, false, false])
  expect(groups[1].textContent).toContain('- Fixed saves')
  expect(groups[1].textContent).not.toContain('- Added music')
  expect(window.electronAPI.updateLinksGet).not.toHaveBeenCalled()
})

test('unversioned notes, standalone alternate version labels and safe plain text survive grouping', () => {
  const { container } = render(<TitleChangelog game={{ title: 'Example', changelog: 'General notes\nVersion 2.0:\nFix for v1.9 saves\n1.9a\n- Added settings' }} />)
  const groups = [...container.querySelectorAll('details')]
  expect(groups.map(group => group.querySelector('summary').textContent)).toEqual(['Version history', 'Version 2.0:', '1.9a'])
  expect(groups[0].textContent).toContain('General notes')
  expect(groups[1].textContent).toContain('Fix for v1.9 saves')
  expect(groups[2].textContent).toContain('- Added settings')
})

test('filter cards after the selected installed or actual last-played version, keeping ambiguous notes', () => {
  const game = { title: 'Example', last_played_version: '0.8', versions: [
    { version: '0.9', version_id: 1, isInstalled: true, installState: 'installed' },
    { version: '0.10', version_id: 2, isInstalled: false, installState: 'missing' },
  ], changelog: 'General note\nv0.10.0\nNew menu\nv0.9a\nRevision\nv0.9\nOld menu\nv0.8\nFirst menu' }
  const { container } = render(<TitleChangelog game={game} selectedVersion={game.versions[1]} />)
  const filter = screen.getByRole('combobox', { name: 'Changelog filter' })
  const titles = () => [...container.querySelectorAll('summary')].map(el => el.textContent)
  fireEvent.change(filter, { target: { value: 'installed' } })
  expect(titles()).toEqual(['Version history', 'v0.10.0', 'v0.9a'])
  fireEvent.change(filter, { target: { value: 'played' } })
  expect(titles()).toEqual(['Version history', 'v0.10.0', 'v0.9a', 'v0.9'])
  fireEvent.change(filter, { target: { value: 'all' } })
  expect(titles()).toContain('v0.8')
})

test('opens the title changelog from the main action bar', () => {
  const open = vi.fn()
  render(<ActionBar game={{ title: 'Example', f95_id: 123 }} onOpenChangelog={open} launchState="idle" />)
  fireEvent.click(screen.getByRole('button', { name: 'Title changelog' }))
  expect(open).toHaveBeenCalledOnce()
})

test('About no longer duplicates the changelog or starts a cache read', () => {
  window.electronAPI = { getCachedF95Changelog: vi.fn() }
  render(<InfoPanel game={{ title: 'Example', overview: 'Description', f95_id: 123, changelog: 'Old history' }} />)
  expect(screen.getByText('Description')).toBeTruthy()
  expect(screen.queryByText('Old history')).toBeNull()
  expect(window.electronAPI.getCachedF95Changelog).not.toHaveBeenCalled()
})

test('mapped Back closes the changelog before the detail page', () => {
  const onClose = vi.fn()
  render(<TitleChangelog game={{ title: 'Example', changelog: 'v2\nFixed menu' }} onClose={onClose} />)
  expect(screen.getByRole('dialog', { name: 'Example · Changelog' })).toBeTruthy()
  const event = new Event(PREVIEW_BACK_EVENT, { cancelable: true })
  expect(window.dispatchEvent(event)).toBe(false)
  expect(onClose).toHaveBeenCalledOnce()
})

test('episode headings split cached history and compare known betas and finals', () => {
  const game = { title: 'Example', versions: [{ version: 'S2 Ch.1 Ep.13 B6', version_id: 1, isInstalled: true }],
    changelog: 'VWM (S2-C1-E13-F)\nFinal notes\nVWM (S2-C1-E13-B7)\nBeta notes\nVWM (S2-C1-E13-B6)\nInstalled notes\nWVM (S2-C1-E12.1)\nPatch notes\nv0.10.0.1\nOld numeric format' }
  const { container } = render(<TitleChangelog game={game} />)
  const headings = () => [...container.querySelectorAll('summary')].map(el => el.textContent)
  expect(headings()).toEqual(['VWM (S2-C1-E13-F)', 'VWM (S2-C1-E13-B7)', 'VWM (S2-C1-E13-B6)', 'WVM (S2-C1-E12.1)', 'v0.10.0.1'])
  fireEvent.change(screen.getByRole('combobox', { name: 'Changelog filter' }), { target: { value: 'installed' } })
  expect(headings()).toEqual(['VWM (S2-C1-E13-F)', 'VWM (S2-C1-E13-B7)', 'v0.10.0.1'])
})
test('clicking card body toggles the disclosure', () => {
  const { container } = render(<TitleChangelog game={{ title: 'Example', changelog: 'v2\nFixed menu\nv1\nAdded settings' }} />)
  const card=container.querySelector('details')
  expect(card.open).toBe(true)
  fireEvent.click(screen.getByText('Fixed menu'))
  expect(card.open).toBe(false)
  fireEvent.click(card)
  expect(card.open).toBe(true)
})

test('date, named and episode-range release headings split cached history while preserving note phrases', async () => {
  const history = [
    '2026-12-28', 'Added current holiday release', '',
    'Final', 'N/A', '',
    'Epilogue', 'N/A', '',
    'Episode 1-30', 'N/A', '',
    'Episode 1-29', 'Updated menu', '',
    'Episode 1-28 Remaster', 'Remastered earlier episodes', 'Final menu fixes', '',
    'v2022 Christmas Special', '',
    '2020-12-27', 'Added', 'Christmas Special: 2020',
  ].join('\n')
  window.electronAPI = { getCachedF95Changelog: vi.fn(async () => ({ changelog: history, version: 'Xmas Special 2026' })) }
  const game = { title: 'Example', f95_id: 123, versions: [{ version: 'Episode 1-29', version_id: 1, isInstalled: true }] }
  const { container } = render(<TitleChangelog game={game} />)
  await screen.findByText('Final', { selector: 'summary' })
  const cards = () => [...container.querySelectorAll('details')]
  const headings = () => cards().map(el => el.querySelector('summary').textContent)
  expect(headings()).toEqual(['2026-12-28', 'Final', 'Epilogue', 'Episode 1-30', 'Episode 1-29', 'Episode 1-28 Remaster', 'v2022 Christmas Special', '2020-12-27'])
  expect(cards().at(-1).textContent).toContain('Christmas Special: 2020')
  expect(cards()[5].textContent).toContain('Final menu fixes')
  fireEvent.change(screen.getByRole('combobox', { name: 'Changelog filter' }), { target: { value: 'installed' } })
  expect(headings()).toEqual(['2026-12-28', 'Final', 'Epilogue', 'Episode 1-30', 'Episode 1-28 Remaster', 'v2022 Christmas Special', '2020-12-27'])
  expect(screen.getByText('Unclear version entries are kept.')).toBeTruthy()
})

test('date-based notes cannot disappear when an installed build has a year-like version', () => {
  const game = { title: 'Example', versions: [{ version: 'v2026', version_id: 1, isInstalled: true }],
    changelog: 'v2027\nLatest\n\n2020-12-27\nHoliday update\n\nv2026\nInstalled' }
  const { container } = render(<TitleChangelog game={game} />)
  fireEvent.change(screen.getByRole('combobox', { name: 'Changelog filter' }), { target: { value: 'installed' } })
  expect([...container.querySelectorAll('summary')].map(el => el.textContent)).toEqual(['v2027', '2020-12-27'])
})


test('decimal and named Episode releases start their own cards only at paragraph boundaries', () => {
  const headings = [
    'Episode 7 - Season Final', 'Episode 6 - Season Final Part 1',
    'Episode 5 - Steam Halloween Side Story', 'Episode 5 Realities',
    'Episode 4.3 Steam', 'Episode 4.2 Steam', 'Episode 4.1 Steam', 'Episode 4 Steam',
    'Episode 4', 'Episode 3.5', 'Episode 3 Full', 'Episode 3 Early access',
    'Episode 2.1 - Helen Full Release!', 'Episode 2', 'Episode 1',
  ]
  const notes = headings.map((_,i) => [
    'Fixture note '+i,
    ...(i === 0 ? ['', 'Episode 7 adds a new menu.', '', 'Episode 6 - fixed earlier notes', 'Episode 5 Realities', 'A separate paragraph belongs to this same card.'] : []),
  ])
  const history = headings.flatMap((heading,i) => [heading,...notes[i],'']).join('\n')
  const game = { title: 'Example', changelog: history,
    versions: [{version:'Episode 3.5',version_id:1,isInstalled:true}] }
  const {container} = render(<TitleChangelog game={game}/>)
  const cards = () => [...container.querySelectorAll('details')]
  const titles = () => cards().map(card=>card.querySelector('summary').textContent)
  expect(titles()).toEqual(headings)
  for(let i=0;i<headings.length;i++)
    for(const line of notes[i].filter(Boolean))
      expect(cards()[i].textContent).toContain(line)
  fireEvent.change(screen.getByRole('combobox',{name:'Changelog filter'}),{target:{value:'installed'}})
  // Decimal plain releases compare safely, but titles/Steam/early access
  // have separate meanings; do not hide those on a plain Episode baseline.
  expect(titles()).toEqual(headings.filter(heading=>!['Episode 3.5','Episode 2','Episode 1'].includes(heading)))
  fireEvent.change(screen.getByRole('combobox',{name:'Changelog filter'}),{target:{value:'all'}})
  expect(titles()).toEqual(headings)
})

test('an incomparable decorated Episode baseline keeps even plain older releases visible', () => {
  const game = { title: 'Example',
    changelog: 'Episode 5 Realities\nRelease note\n\nEpisode 4.3 Steam\nStore note\n\nEpisode 4.3\nPlain version note\n\nEpisode 4.2\nEarlier note',
    versions:[{version:'Episode 4.3 Steam',version_id:1,isInstalled:true}] }
  const {container}=render(<TitleChangelog game={game}/>)
  const titles=()=>[...container.querySelectorAll('summary')].map(el=>el.textContent)
  fireEvent.change(screen.getByRole('combobox',{name:'Changelog filter'}),{target:{value:'installed'}})
  expect(titles()).toEqual(['Episode 5 Realities','Episode 4.3 Steam','Episode 4.3','Episode 4.2'])
})
