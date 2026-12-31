import { test, expect, vi } from 'vitest'
import { createDiscoverySession, loadDiscoveryStep, discoveryCandidateEligible } from '../src/utils/detailGalleryNavigation.js'

const row = n => ({record_id:'catalog:'+n,catalogKey:'atlas:'+n,title:'Game '+n})

const mockQueue = available => vi.fn(async args=>{
  const options=args.options
  if (options.hydrateKeys) return {games:available().filter(g=>options.hydrateKeys.includes(g.catalogKey))}
  const left=available().filter(g=>!options.discoveryExcludedKeys.includes(g.catalogKey))
  return {games:left.slice(0,1),candidateKeys:left.slice(0,50).map(g=>g.catalogKey),total:left.length}
})
const advance = (session, fetchPage) => loadDiscoveryStep({...session,seen:new Set([...session.seen,session.game.catalogKey])},fetchPage)

test('Discovery caches a bounded ordered key window but validates each next title live',async()=>{
 const query={search:{text:'chosen'},filters:{installState:'discovery',browseSort:'titleDesc',tags:['fixture']}}
 let available=[row(4),row(3),row(2),row(1)]
 const fetchPage=mockQueue(()=>available)
 const first=await loadDiscoveryStep(createDiscoverySession(query),fetchPage)
 expect(first.game.catalogKey).toBe('atlas:4');expect(first.index).toBe(0);expect(first.total).toBe(4)
 expect(first.queue).toEqual(['atlas:3','atlas:2','atlas:1'])
 available=available.filter(g=>!['atlas:4','atlas:3'].includes(g.catalogKey)) // wishlist/blacklist while reviewing
 const second=await advance(first,fetchPage)
 expect(second.game.catalogKey).toBe('atlas:2');expect(second.index).toBe(1);expect(second.total).toBe(3)
 expect(second.unavailable).toEqual(new Set(['atlas:3']))
 const third=await advance(second,fetchPage)
 expect(third.game.catalogKey).toBe('atlas:1');expect(third.index).toBe(2)
 expect((await advance(third,fetchPage)).game).toBeNull()
 expect(fetchPage.mock.calls.filter(([a])=>a.options.discoveryQueue)).toHaveLength(2)
 expect(fetchPage.mock.calls.filter(([a])=>a.options.hydrateKeys).map(([a])=>a.options.hydrateKeys)).toEqual([['atlas:3'],['atlas:2'],['atlas:1']])
 expect(fetchPage.mock.calls.every(([args])=>args.offset===0 && args.filters===query.filters && args.search===query.search)).toBe(true)
})

test('recommended order refreshes at a new queue, not across its key window or refill',async()=>{
  const query={filters:{installState:'discovery'}}
  const available=Array.from({length:51},(_,i)=>row(i+1))
  const fetchPage=mockQueue(()=>available)
  let current=await loadDiscoveryStep(createDiscoverySession(query,true,'favorites-first'),fetchPage)
  expect(current.queue).toHaveLength(49)
  expect(fetchPage.mock.calls[0][0].options).toMatchObject({recommendedOrder:true,recommendationPreset:'favorites-first',refreshAffinity:true})
  for(let i=1;i<=50;i++){
    current=await advance(current,fetchPage)
    expect(current.game.catalogKey).toBe('atlas:'+(i+1))
  }
  const ranks=fetchPage.mock.calls.filter(([args])=>args.options.discoveryQueue)
  expect(ranks).toHaveLength(2)
  expect(ranks[1][0].options).toMatchObject({recommendedOrder:true,recommendationPreset:'favorites-first',refreshAffinity:false})
  await loadDiscoveryStep(createDiscoverySession(query),fetchPage)
  expect(fetchPage.mock.calls.at(-1)[0].options).toMatchObject({recommendedOrder:false,refreshAffinity:true})
})

test('cold-index fallback keeps only ordered keys; failed next read is retryable without repeating action',async()=>{
  const first=await loadDiscoveryStep(createDiscoverySession({filters:{installState:'discovery'}}),async()=>({games:[row(1),row(2)],total:2}))
  const pending={...first,seen:new Set(['atlas:1'])}
  await expect(loadDiscoveryStep(pending,async()=>{throw Error('fixture error')})).rejects.toThrow('fixture error')
  const next=await loadDiscoveryStep(pending,async args=>({games:args.options.hydrateKeys.map(key=>row(Number(key.split(':')[1])))}))
  expect(next.game.catalogKey).toBe('atlas:2')
  expect(next.seen).toEqual(new Set(['atlas:1']))
})

test('rechecks exact live eligibility before acting, and propagates a failed read',async()=>{
 const session={...createDiscoverySession({search:{},filters:{installState:'discovery'}}),game:row(2)}
 const fetch=vi.fn().mockResolvedValue({games:[row(2)]})
 expect(await discoveryCandidateEligible(session,fetch)).toBe(true)
 expect(fetch).toHaveBeenCalledWith(expect.objectContaining({options:{hydrateKeys:['atlas:2']}}))
 expect(await discoveryCandidateEligible(session,async()=>({games:[row(1)]}))).toBe(false)
 await expect(discoveryCandidateEligible(session,async()=>{throw Error('fixture read failed')})).rejects.toThrow('fixture read failed')
})
