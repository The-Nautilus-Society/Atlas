// @vitest-environment jsdom
import { test, expect, afterEach, beforeEach, vi } from 'vitest'
import { useRef } from 'react'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

import LibraryUpdateModal from '../src/components/ui/LibraryUpdateModal.jsx'
import UpdateAllSession from '../src/components/downloads/UpdateAllSession.jsx'

// ── The frame around the run, asserted where it is actually built ────────────
//
// updateAllQueue.js is unit tested next door and is NOT the whole story: the
// counters are computed there but PRINTED here, the skip button is what calls
// advanceQueue, and "the run keeps its own list" is a property of this
// component's effect rather than of any function. A pure test cannot see any of
// that.

afterEach(cleanup)

const game = (id, title) => ({
  record_id: id,
  title,
  isUpdateAvailable: true,
  f95_id: 1000 + id,
})

// These fixtures simulate the main process's already ranked rows; ranking
// itself is covered against real SQLite in local-queues.test.js.
function FixtureSession({games=[], ...props}) {
  const loadQueue=useRef(async()=>games)
  return <UpdateAllSession {...props} loadQueue={loadQueue.current}/>
}

beforeEach(() => {
  // updateLinksGet is called twice per game here: once by the modal for the
  // game on screen, once by the session warming the next one. Both resolve to a
  // thread with no usable mirrors, which is a real outcome and keeps these
  // tests on the frame rather than on the mirror list.
  window.electronAPI = {
    updateLinksGet: vi.fn().mockResolvedValue({ ok: true, links: [], threadId: 1 }),
    openExternalUrl: vi.fn(),
  }
})

test('cold launch waits for a global snapshot rather than finishing an empty renderer list',async()=>{
  let complete
  const loadQueue=vi.fn(()=>new Promise(resolve=>{complete=resolve}))
  const loadGame=vi.fn(async id=>game(id,id===2?'Beta':'Alpha'))
  const onCurrent=vi.fn()
  const view=render(<UpdateAllSession open games={[]} loadQueue={loadQueue} preset="update-personal" loadGame={loadGame} onCurrent={onCurrent}/>)
  expect(screen.getByRole('status').textContent).toContain('Checking installed paths')
  expect(screen.queryByText('Finished checking for updates')).toBeNull()
  view.rerender(<UpdateAllSession open games={[game(2,'Beta')]} loadQueue={loadQueue} preset="update-personal" loadGame={loadGame} onCurrent={onCurrent}/>)
  complete([game(1,'Alpha'),game(2,'Beta')])
  await screen.findByText('Update Alpha')
  expect(loadQueue).toHaveBeenCalledExactlyOnceWith('update-personal')
  expect(screen.getByText(/Game 1 of 2/)).toBeTruthy()
  expect(loadGame).toHaveBeenCalledExactlyOnceWith(1)
  expect(onCurrent).toHaveBeenCalledExactlyOnceWith(game(1,'Alpha'))
})

test('exiting while the global snapshot is pending cannot open a stale detail',async()=>{
  let complete
  const loadQueue=vi.fn(()=>new Promise(resolve=>{complete=resolve})),onClose=vi.fn(),onCurrent=vi.fn()
  const view=render(<UpdateAllSession open loadQueue={loadQueue} onClose={onClose} onCurrent={onCurrent}/>)
  fireEvent.click(screen.getByRole('button',{name:'Exit Queue'}))
  expect(onClose).toHaveBeenCalledOnce()
  view.unmount()
  complete([game(1,'Alpha')])
  await Promise.resolve()
  expect(onCurrent).not.toHaveBeenCalled()
})

test('the chooser disables the run when nothing has an update', () => {
  const onChoose = vi.fn()
  render(<LibraryUpdateModal open updateCount={0} onChoose={onChoose} onClose={() => {}} />)

  const card = screen.getByText('Update all games').closest('button')
  expect(card.disabled).toBe(true)
  fireEvent.click(card)
  expect(onChoose).not.toHaveBeenCalled()
})

test('the chooser reports each choice by id', () => {
  const onChoose = vi.fn()
  render(<LibraryUpdateModal open updateCount={4} onChoose={onChoose} onClose={() => {}} />)

  fireEvent.click(screen.getByText('Check for client updates').closest('button'))
  expect(onChoose).toHaveBeenCalledWith('client')

  fireEvent.click(screen.getByText('Update all games').closest('button'))
  expect(onChoose).toHaveBeenCalledWith('games')

  fireEvent.click(screen.getByText('Fetch missing F95 changelogs').closest('button'))
  expect(onChoose).toHaveBeenCalledWith('changelogs')
  const changelogs = screen.getByText('Fetch missing F95 changelogs').closest('button')
  expect(screen.queryByText('Force check all (including cached)')).toBeNull()
  fireEvent.contextMenu(changelogs)
  fireEvent.click(screen.getByRole('button', { name: 'Force check all (including cached)' }))
  expect(onChoose).toHaveBeenCalledWith('changelogs-all')
  fireEvent.keyDown(changelogs, { key: 'F10', shiftKey: true })
  const choice = screen.getByRole('button', { name: 'Force check all (including cached)' })
  expect(document.activeElement).toBe(choice)
  fireEvent.keyDown(choice, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(changelogs)
  fireEvent.click(screen.getByText('Refresh library metadata').closest('button'))
  expect(onChoose).toHaveBeenCalledWith('metadata')
})

test('the run prints its position and how many are left', async () => {
  render(<FixtureSession open games={[game(1, 'Alpha'), game(2, 'Beta'), game(3, 'Gamma')]} onClose={() => {}} />)

  await screen.findByText('Update Alpha')
  expect(screen.getByText(/Game 1 of 3/)).toBeTruthy()
  expect(screen.getByText(/3 left/)).toBeTruthy()
})

test('Skip advances to the next game without queueing a download', async () => {
  const onQueued = vi.fn()
  render(
    <FixtureSession
      open
      games={[game(1, 'Alpha'), game(2, 'Beta')]}
      onClose={() => {}}
      onQueued={onQueued}
    />,
  )

  await screen.findByText('Update Alpha')
  fireEvent.click(screen.getByText('Skip'))

  await screen.findByText('Update Beta')
  expect(screen.getByText(/Game 2 of 2/)).toBeTruthy()
  expect(screen.getByText(/1 left/)).toBeTruthy()
  expect(onQueued).not.toHaveBeenCalled()
})

test('stopping ends the run and says the queued downloads keep going', async () => {
  const onClose = vi.fn()
  render(<FixtureSession open games={[game(1, 'Alpha'), game(2, 'Beta')]} onClose={onClose} />)

  await screen.findByText('Update Alpha')
  fireEvent.click(screen.getByText('Stop checking'))

  await screen.findByText('Stopped checking for updates')
  // The whole reason this sentence exists: "Stop" reasonably reads as stopping
  // everything, including the transfers the user just spent ten minutes
  // starting.
  expect(screen.getByText(/Downloads already queued keep going/)).toBeTruthy()
  // Two, not one. The game on screen when Stop was pressed was not dealt with
  // either, and counting it as checked would overstate what the run did.
  expect(screen.getByText(/2/)).toBeTruthy()
  expect(screen.getByText(/games were/)).toBeTruthy()
  // Ending the run is not the same as dismissing the summary — the summary is
  // the only place the user finds out what the run did.
  expect(onClose).not.toHaveBeenCalled()

  fireEvent.click(screen.getByText('Done'))
  expect(onClose).toHaveBeenCalled()
})

test('working through every game reports finished rather than stopped', async () => {
  render(<FixtureSession open games={[game(1, 'Alpha')]} onClose={() => {}} />)

  await screen.findByText('Update Alpha')
  fireEvent.click(screen.getByText('Skip'))

  await screen.findByText('Finished checking for updates')
})

test('the run keeps its own list when the library refetches under it', async () => {
  // The library refetches after every queued download, and isUpdateAvailable
  // flips off for the game just dealt with. A reactive queue would renumber
  // itself mid-run: the counter would go backwards and games already handled
  // would reappear.
  const { rerender } = render(
    <FixtureSession open games={[game(1, 'Alpha'), game(2, 'Beta')]} onClose={() => {}} />,
  )

  await screen.findByText('Update Alpha')
  rerender(<FixtureSession open games={[game(2, 'Beta')]} onClose={() => {}} />)

  await waitFor(() => expect(screen.getByText(/Game 1 of 2/)).toBeTruthy())
  expect(screen.getByText('Update Alpha')).toBeTruthy()
})

test('the next game is warmed while the user works on the current one', async () => {
  render(<FixtureSession open games={[game(1, 'Alpha'), game(2, 'Beta')]} onClose={() => {}} />)

  await screen.findByText('Update Alpha')
  await waitFor(() =>
    expect(window.electronAPI.updateLinksGet).toHaveBeenCalledWith({ threadId: 1002, force: false }),
  )
})

test('docked chooser follows live detail, navigates previous, and never offers stale updates',async()=>{
  const rows=[game(1,'Alpha'),game(2,'Beta')]
  const onCurrent=vi.fn()
  const loadGame=vi.fn(async id=>rows.find(row=>row.record_id===id))
  render(<FixtureSession open games={rows} onCurrent={onCurrent} loadGame={loadGame}/>)
  await screen.findByText('Update Alpha')
  const dock=screen.getByRole('region',{name:'Update Queue'})
  expect(dock.className).not.toMatch(/fixed|bg-black|max-w-4xl/)
  expect(dock.className).toContain('max-w-xl')
  expect(dock.className).toContain('pointer-events-auto')
  expect(dock.parentElement.className).not.toMatch(/bg-primary|bg-black/)
  expect(dock.querySelector('.overflow-y-auto')).toBeTruthy()
  fireEvent.click(screen.getByText('Skip'))
  await screen.findByText('Update Beta')
  fireEvent.click(screen.getByText('Previous'))
  await screen.findByText('Update Alpha')
  expect(onCurrent).toHaveBeenLastCalledWith(rows[0])
})
test('a vanished update never opens a mirror chooser',async()=>{
  const row=game(1,'Alpha')
  render(<FixtureSession open games={[row]} loadGame={async()=>({...row,isUpdateAvailable:false})}/>)
  await screen.findByText('No update is currently available.')
  expect(window.electronAPI.updateLinksGet).not.toHaveBeenCalled()
})

test('the walkthrough preserves the backend preset order without resorting it by title',async()=>{
  const rows=[game(2,'Beta'),game(1,'Alpha')],onCurrent=vi.fn()
  const loadQueue=vi.fn().mockResolvedValue(rows)
  render(<UpdateAllSession open preset="update-favorites" loadQueue={loadQueue} onCurrent={onCurrent}/>)
  await screen.findByText('Update Beta')
  expect(loadQueue).toHaveBeenCalledExactlyOnceWith('update-favorites')
  // The detail observer runs in an effect, after the visible heading renders.
  await waitFor(()=>expect(onCurrent).toHaveBeenLastCalledWith(expect.objectContaining({record_id:2})))
  fireEvent.click(screen.getByText('Skip'))
  await screen.findByText('Update Alpha')
  await waitFor(()=>expect(onCurrent).toHaveBeenLastCalledWith(expect.objectContaining({record_id:1})))
})

test('authoritative startup membership excludes missing records and includes overlooked older installs',async()=>{
  const real={...game(2,'Beta real'),isUpdateAvailable:false}
  const loadCandidates=vi.fn().mockResolvedValue([2])
  const onCurrent=vi.fn()
  const loadQueue=vi.fn().mockResolvedValue([{record_id:2,title:real.title,f95_id:real.f95_id}])
  const loadGame=vi.fn().mockResolvedValue(real)
  render(<UpdateAllSession open loadQueue={loadQueue} loadGame={loadGame} loadCandidates={loadCandidates} onCurrent={onCurrent}/>)
  await screen.findByText('Update Beta real')
  expect(screen.getByText(/Game 1 of 1/)).toBeTruthy()
  expect(onCurrent.mock.lastCall[0]).toMatchObject({record_id:2,isUpdateAvailable:true})
  expect(window.electronAPI.updateLinksGet).not.toHaveBeenCalledWith(expect.objectContaining({threadId:1001}))
})

test('Update chooser waits for real eligibility instead of presenting a guessed count',()=>{
  const onChoose=vi.fn()
  render(<LibraryUpdateModal open updateCount={null} onChoose={onChoose}/>)
  const card=screen.getByText('Update all games').closest('button')
  expect(card.disabled).toBe(true)
  expect(screen.getByText('Checking installed paths…')).toBeTruthy()
  fireEvent.click(card)
  expect(onChoose).not.toHaveBeenCalled()
})

test('failed eligibility check does not fall back to optimistic membership and can retry',async()=>{
  const loadQueue=vi.fn().mockRejectedValueOnce(new Error('Fixture check failed')).mockResolvedValueOnce([game(1,'Alpha')])
  render(<UpdateAllSession open loadQueue={loadQueue}/>)
  await screen.findByRole('alert')
  expect(window.electronAPI.updateLinksGet).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'Retry'}))
  await screen.findByText('Update Alpha')
  expect(loadQueue).toHaveBeenCalledTimes(2)
})

test('wishlist uses the same visual chooser without update eligibility or automatic enqueue',async()=>{
  const rows=[{record_id:'wishlist:1',title:'First sample',f95_id:1},{record_id:'wishlist:2',title:'Second sample',f95_id:2}]
  const onClose=vi.fn(),onCurrent=vi.fn(),validateGame=vi.fn(async()=>true)
  window.electronAPI.downloadsEnqueue=vi.fn()
  render(<FixtureSession open wishlist games={rows} loadGame={async id=>rows.find(g=>g.record_id===id)} validateGame={validateGame} onCurrent={onCurrent} onClose={onClose}/>)
  await screen.findByText('Download First sample')
  expect(screen.getByRole('region',{name:'Wishlist Download Queue'})).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Skip',exact:true}))
  await screen.findByText('Download Second sample')
  fireEvent.click(screen.getByRole('button',{name:'Previous'}))
  await screen.findByText('Download First sample')
  fireEvent.click(screen.getByRole('button',{name:'Stop checking'}))
  await screen.findByText('Stopped reviewing wishlist')
  expect(window.electronAPI.downloadsEnqueue).not.toHaveBeenCalled()
  expect(validateGame).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'Done'}))
  expect(onClose).toHaveBeenCalledOnce()
})

test('wishlist mirror selection rechecks eligibility, adds a new install and leaves wishlist flags alone',async()=>{
  const row={record_id:'wishlist:3',title:'Sample',f95_id:3,catalog_ref:'catalog:3',localRecordId:30}
  const validateGame=vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  window.electronAPI.updateLinksGet.mockResolvedValue({ok:true,threadId:3,links:[{
    url:'https://pixel.example.invalid/sample',host:'pixeldrain.com',group:'Sample build',label:'Download',platforms:[]}]})
  window.electronAPI.downloadsResolveMasked=vi.fn().mockResolvedValue({ok:true,url:'https://example.invalid/file',host:'pixeldrain.com'})
  window.electronAPI.downloadsEnqueue=vi.fn().mockResolvedValue({success:true,item:{}})
  window.electronAPI.removeWishlistEntry=vi.fn()
  render(<FixtureSession open wishlist games={[row]} loadGame={async()=>row} validateGame={validateGame}/>)
  const mirror=await screen.findByText('pixeldrain.com')
  expect(window.electronAPI.downloadsEnqueue).not.toHaveBeenCalled()
  fireEvent.click(mirror)
  await screen.findByText('This title is no longer eligible for download. Skip or check again.')
  expect(window.electronAPI.downloadsEnqueue).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button',{name:'Try again'}))
  fireEvent.click(await screen.findByText('pixeldrain.com'))
  await waitFor(()=>expect(window.electronAPI.downloadsEnqueue).toHaveBeenCalledOnce())
  expect(window.electronAPI.downloadsEnqueue.mock.calls[0][0]).toMatchObject({recordId:30,catalogRef:'catalog:3',onComplete:'add'})
  expect(window.electronAPI.removeWishlistEntry).not.toHaveBeenCalled()
  await screen.findByText('Finished reviewing wishlist')
})
