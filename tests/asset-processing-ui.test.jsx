// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import AssetProcessing from '../src/components/settings/AssetProcessing.jsx'

afterEach(() => {
  cleanup()
  delete window.electronAPI
})

function artworkIPC() {
  let state = { revision: 0, running: false, progress: null, result: null, error: '' }
  let finish
  const listeners = new Set()
  const publish = (change) => {
    state = { ...state, ...change, revision: state.revision + 1 }
    for (const listener of listeners) listener(state)
  }
  const processF95Artwork = vi.fn(repair => new Promise(resolve => {
    publish({ running: true, progress: null, result: null, error: '' })
    finish = (result) => {
      publish({ running: false, result: { ...result, repair } })
      resolve({ success: true, ...result })
    }
  }))
  window.electronAPI = {
    processF95Artwork,
    getF95ArtworkState: vi.fn(async () => state),
    onF95ArtworkProgress: callback => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
  }
  return { publish, finish: (result) => finish(result), listeners, processF95Artwork }
}

const audit = { checked: 6, avif: 2, candidates: 4 }
const repaired = { ...audit, refreshed: 2, titles: 3, replaced: 1, kept: 3, added: 8, limited: true }

it('runs no automatic job and distinguishes the audit and network phases', async () => {
  const ipc = artworkIPC()
  const view = render(<AssetProcessing />)
  expect(ipc.processF95Artwork).not.toHaveBeenCalled()
  const check = screen.getByRole('button', { name: 'Scan formats only' })
  const repair = screen.getByRole('button', { name: 'Refresh links and repair images' })
  await act(async () => { fireEvent.click(check) })
  expect(screen.getByRole('progressbar', { name: 'Image records scanned' }).hasAttribute('value')).toBe(false)
  act(() => ipc.publish({ progress: { phase: 'scan', processed: 3, total: 6 } }))
  expect(screen.getByRole('progressbar', { name: 'Image records scanned' }).value).toBe(3)
  expect(screen.getByText('Scanning image records: 3 of 6')).toBeTruthy()
  await act(() => ipc.finish(audit))
  expect(screen.getByText('Scan complete. No artwork files changed.')).toBeTruthy()
  await act(async () => { fireEvent.click(repair) })
  expect(check.disabled).toBe(true)
  act(() => ipc.publish({ progress: { phase: 'scan', processed: 6, total: 6, reusing: true } }))
  expect(screen.getByText(/Reusing recent scan for unchanged files/)).toBeTruthy()
  act(() => ipc.publish({ progress: { phase: 'refresh', processed: 1, total: 3, image: 2, imagesTotal: 5 } }))
  expect(screen.getByRole('progressbar', { name: 'Titles processed' }).value).toBe(1)
  expect(screen.getByText(/Image 2 of 5/)).toBeTruthy()
  await act(() => ipc.finish(repaired))
  expect(screen.getByText(/8 new images added/)).toBeTruthy()
  expect(ipc.processF95Artwork.mock.calls).toEqual([[false], [true]])
  view.unmount()
  expect(ipc.listeners.size).toBe(0)
})

it('restores the current progress on return and retains the result after a later remount', async () => {
  const ipc = artworkIPC()
  const first = render(<AssetProcessing />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh links and repair images' })) })
  first.unmount()
  act(() => ipc.publish({ progress: { phase: 'refresh', processed: 2, total: 3, image: 1, imagesTotal: 4 } }))
  const second = render(<AssetProcessing />)
  expect((await screen.findByRole('progressbar', { name: 'Titles processed' })).value).toBe(2)
  expect(screen.getByText(/Image 1 of 4/)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Scan formats only' }).disabled).toBe(true)
  second.unmount()
  await act(() => ipc.finish(repaired))
  render(<AssetProcessing />)
  expect(await screen.findByText(/8 new images added/)).toBeTruthy()
  expect(screen.queryByRole('progressbar')).toBeNull()
  expect(ipc.processF95Artwork).toHaveBeenCalledTimes(1)
})

it('does not let a stale initial state replace newer live progress', async () => {
  const ipc = artworkIPC()
  let returnInitial
  window.electronAPI.getF95ArtworkState.mockImplementation(() => new Promise(resolve => { returnInitial = resolve }))
  render(<AssetProcessing />)
  act(() => ipc.publish({ running: true, progress: { phase: 'scan', processed: 7, total: 10 } }))
  await act(() => returnInitial({ revision: 0, running: false }))
  expect(screen.getByRole('progressbar').value).toBe(7)
})

it('shows a specific early-stop reason and low-resolution count', async () => {
  const ipc = artworkIPC()
  render(<AssetProcessing />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh links and repair images' })) })
  await act(() => ipc.finish({ ...repaired, limited: false, blocked: true, stoppedAtThread: '102',
    stopReason: 'verification', skippedLowResolution: 2 }))
  expect(screen.getByText(/2 low-resolution copies skipped/)).toBeTruthy()
  expect(screen.getByText(/Stopped early at F95Zone thread 102.*asked for verification/)).toBeTruthy()
})

it('reports why old artwork copies were retained', async () => {
  const ipc = artworkIPC()
  render(<AssetProcessing />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh links and repair images' })) })
  await act(() => ipc.finish({ ...repaired, cleanup: 3, cleanupReasons: { EPERM: 2, referenced: 1 } }))
  expect(screen.getByText(/3 old copies left on disk.*2 EPERM.*1 still referenced/)).toBeTruthy()
})

it('stops processing without losing recorded results and clearly reports cancellation',async()=>{
  const ipc=artworkIPC()
  window.electronAPI.cancelF95Artwork=vi.fn(async()=>{ipc.publish({stopping:true});return {success:true}})
  render(<AssetProcessing/>)
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Refresh links and repair images'})))
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Stop asset processing'})))
  expect(window.electronAPI.cancelF95Artwork).toHaveBeenCalledOnce()
  expect(screen.getByText('Stopping safely…')).toBeTruthy()
  expect(screen.getByRole('button',{name:'Stop asset processing'}).disabled).toBe(true)
  await act(()=>ipc.finish({...repaired,cancelled:true,limited:false,convertedGif:1,bytesSaved:2688}))
  expect(screen.getByText(/Stopped safely/)).toBeTruthy()
  expect(screen.getByText(/1 animated GIFs converted/)).toBeTruthy()
})
