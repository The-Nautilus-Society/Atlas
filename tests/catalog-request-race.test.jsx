// @vitest-environment jsdom
import { test, expect, vi, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'
import { useGames } from '../src/hooks/useGames.js'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  delete window.electronAPI
})

// Resolve requests out of order without depending on SQLite or wall-clock timing.
test('#503 late errors cannot replace current results or release a new page request', async () => {
  vi.useFakeTimers()
  const requests = []
  window.electronAPI = {
    getCatalogGames: ({ offset }) => new Promise((resolve, reject) => {
      requests.push({ offset, resolve, reject })
    }),
  }
  const { result } = renderHook(() => useGames())
  const search = text => result.current.fetchCatalogGames({ search: { text } })
  const scroll = () => act(async () => {
    result.current.requestCatalogRange(300, 300)
    await vi.advanceTimersByTimeAsync(150)
  })
  await act(async () => {
    void search('old')
    void search('second')
    requests[1].resolve({ games: [], total: 600 })
  })
  await act(async () => requests[0].reject(new Error('obsolete search')))
  expect(result.current.catalogLoadError).toBe('')
  await scroll()
  await act(async () => {
    void search('current')
    requests[3].resolve({ games: [], total: 600 })
  })
  await scroll()
  await act(async () => requests[2].reject(new Error('obsolete page')))
  await scroll()
  expect(requests.map(r => r.offset)).toEqual([0, 0, 250, 0, 250])
  expect(result.current.catalogLoadError).toBe('')
  expect(result.current.catalogLoadingMore).toBe(true)
  await act(async () => requests[4].reject(new Error('current page failed')))
  expect(result.current.catalogLoadError).toBe('current page failed')
  expect(result.current.catalogLoadingMore).toBe(false)
})


test('#603 a new recommendation generation resets the gallery instead of mixing offsets',async()=>{
  vi.useFakeTimers()
  const requests=[]
  window.electronAPI={getCatalogGames:args=>new Promise(resolve=>requests.push({...args,resolve}))}
  const {result}=renderHook(()=>useGames())
  const row=n=>({record_id:'catalog:'+n,catalogKey:'atlas:'+n,title:'Fixture '+n})
  await act(async()=>{
    void result.current.fetchCatalogGames({filters:{browseSort:'recommended'}})
    requests[0].resolve({games:[row(1)],total:600,recommendationGeneration:0})
  })
  await act(async()=>{
    result.current.requestCatalogRange(300,300)
    await vi.advanceTimersByTimeAsync(150)
  })
  await act(async()=>requests[1].resolve({games:[row(251)],recommendationGeneration:42}))
  expect(requests.map(r=>r.offset)).toEqual([0,250,0])
  expect(result.current.catalogGames[250]).toBeUndefined()
  await act(async()=>requests[2].resolve({games:[row(2)],total:600,recommendationGeneration:42}))
  expect(result.current.catalogGames[0].catalogKey).toBe('atlas:2')
  expect(result.current.catalogGames[250]).toBeNull()
  expect(result.current.recommendationGeneration).toBe(42)
})
