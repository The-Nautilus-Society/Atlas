import { test, expect, vi } from 'vitest'
import { createDiscoverySession, loadDiscoveryStep, discoveryCandidateEligible } from '../src/utils/detailGalleryNavigation.js'

const row = n => ({record_id:'catalog:'+n,catalogKey:'atlas:'+n,title:'Game '+n})

test('Discovery walks live filtered results without offset skips or repeated decisions (#579)',async()=>{
 const query={search:{text:'chosen'},filters:{installState:'discovery',browseSort:'titleDesc',tags:['fixture']}}
 const initial=createDiscoverySession(query)
 let available=[row(3),row(2),row(1)]
 const fetchPage=vi.fn(async args=>{
   const left=available.filter(g=>!args.options.discoveryExcludedKeys.includes(g.catalogKey))
   return {games:left,total:left.length}
 })
 const first=await loadDiscoveryStep(initial,fetchPage)
 expect(first.game.catalogKey).toBe('atlas:3');expect(first.index).toBe(0);expect(first.total).toBe(3)
 available=available.slice(1) // successful wishlist/blacklist removes the current row server-side
 const second=await loadDiscoveryStep({...first,seen:new Set(['atlas:3'])},fetchPage)
 expect(second.game.catalogKey).toBe('atlas:2')
 // Skip is session-only; the title is still eligible server-side, but not in this queue.
 const third=await loadDiscoveryStep({...second,seen:new Set(['atlas:3','atlas:2'])},fetchPage)
 expect(third.game.catalogKey).toBe('atlas:1');expect(third.index).toBe(2);expect(third.total).toBe(3)
 expect((await loadDiscoveryStep({...third,seen:new Set(['atlas:3','atlas:2','atlas:1'])},fetchPage)).game).toBeNull()
 expect(fetchPage.mock.calls.every(([args])=>args.offset===0 && args.filters===query.filters && args.search===query.search)).toBe(true)
})

test('recommendation order is opt-in and refreshes at queue start, not each Skip',async()=>{
  const query={filters:{installState:'discovery'}}
  const fetchPage=vi.fn().mockResolvedValue({games:[row(1),row(2)],total:2})
  const first=await loadDiscoveryStep(createDiscoverySession(query,true),fetchPage)
  await loadDiscoveryStep({...first,seen:new Set(['atlas:1'])},fetchPage)
  expect(fetchPage.mock.calls[0][0].options).toMatchObject({recommendedOrder:true,refreshAffinity:true})
  expect(fetchPage.mock.calls[1][0].options).toMatchObject({recommendedOrder:true,refreshAffinity:false})
  await loadDiscoveryStep(createDiscoverySession(query),fetchPage)
  expect(fetchPage.mock.calls[2][0].options.recommendedOrder).toBe(false)
})

test('rechecks exact live eligibility before acting, and propagates a failed read',async()=>{
 const session={...createDiscoverySession({search:{},filters:{installState:'discovery'}}),game:row(2)}
 const fetch=vi.fn().mockResolvedValue({games:[row(2)]})
 expect(await discoveryCandidateEligible(session,fetch)).toBe(true)
 expect(fetch).toHaveBeenCalledWith(expect.objectContaining({options:{hydrateKeys:['atlas:2']}}))
 expect(await discoveryCandidateEligible(session,async()=>({games:[row(1)]}))).toBe(false)
 await expect(discoveryCandidateEligible(session,async()=>{throw Error('fixture read failed')})).rejects.toThrow('fixture read failed')
})
