import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const accountStore = require_('../electron/accounts/accountStore')
const tier = vi.spyOn(accountStore, 'hasGamesPlusAccess').mockReturnValue(false)
const dbIndex = require_('../electron/db/index')
const {getCatalogGames} = require_('../electron/db/versions')
const {rebuildCatalogIndex, markCatalogIndexStale, queryCatalogIndex} = require_('../electron/db/catalogIndex')
const {affinityWeight, normalizeCreator, getAffinityProfile} = require_('../electron/db/catalogRecommendations')
const {requestRecommendationCache} = require_('../electron/db/catalogRecommendationCache')
const {addBlacklistEntry} = require_('../electron/db/blacklist')
const {addWishlistEntry, removeWishlistEntry} = require_('../electron/db/wishlist')

let dir
const run = (sql, params = []) => new Promise((resolve, reject) =>
  dbIndex.db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || [])))
const atlas = (id, title, creator, tags, external = null) => run(
  'INSERT INTO atlas_data (atlas_id,title,creator,tags,external_ids) VALUES (?,?,?,?,?)',
  [id,title,creator,tags,external])
const local = async (id, catalog, creator, rating = null, favorite = false) => {
  await run('INSERT INTO games(record_id,title,creator,is_favorite) VALUES(?,?,?,?)',
    [id,'Local '+id,creator,Number(favorite)])
  await run('INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(?,?)',[id,catalog])
  await run('INSERT INTO versions(record_id,version,game_path) VALUES(?,?,?)',[id,'1',dir])
  if (rating !== null) await run('INSERT INTO game_personal_ratings(record_id,story) VALUES(?,?)',[id,rating])
}
const browse = (options = {}) => getCatalogGames(dir,false,{
  offset:0,limit:50,includeTotal:true,filters:{installState:'discovery',browseSort:'titleAsc'},...options,
})
const related = (mode, relatedTo) => getCatalogGames(dir,false,{relatedMode:mode,relatedTo})
const keys = result => result.games.map(game => game.catalogKey)

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(),'atlas-recommendations-'))
  dbIndex.initializeDatabase(dir)
  for(let i=0;i<200;i++){
    if(dbIndex.db&&(await run("SELECT name FROM sqlite_master WHERE name='catalog_index'").catch(()=>[])).length)break
    await new Promise(resolve=>setTimeout(resolve,25))
  }
  await atlas(1,'Favorite seed',' Team A ','Adventure,Universal',JSON.stringify({steam_appid:101}))
  await atlas(2,'Ordinary seed','Team B','Arcade,Universal')
  await atlas(3,'Low-rated seed','Team C','Puzzle,Universal')
  await local(101,1,'Team A',9,true)
  await local(102,2,'Team B')
  await local(103,3,'Team C',1)
  await run('INSERT INTO steam_mappings(record_id,steam_id) VALUES(101,101)')
  await addWishlistEntry({atlas_id:1,title:'Favorite seed'})
  await atlas(4,'Z Creator candidate','team a','Adventure,Universal')
  await atlas(5,'Z Similar candidate','Other','Adventure,Universal')
  await atlas(6,'Z Ordinary candidate','Other','Arcade,Universal')
  await atlas(7,'Z Low candidate','Other','Puzzle,Universal')
  await atlas(8,'Z Hidden candidate','Team A','Adventure')
  await atlas(9,'Z Wishlisted candidate','Team A','Adventure')
  await atlas(10,'Z Restricted candidate','Team A','Adventure')
  await atlas(11,'Z Unknown creator','Unknown','Adventure')
  await atlas(12,'Z Unknown other','unknown','Adventure')
  await atlas(13,'Z Prefix creator','Team A Studio','Adventure')
  await run("INSERT INTO lewdcorner_data(lc_id,atlas_id,tier) VALUES(900,10,'VIP')")
  await addBlacklistEntry({atlas_id:8,title:'Hidden candidate'})
  await addWishlistEntry({atlas_id:9,title:'Wishlisted candidate'})
  for(let id=20;id<85;id++)await atlas(id,'A Filler '+id,'Fixture','Universal')
  await rebuildCatalogIndex()
}, 30000)

afterAll(async()=>{
  tier.mockRestore()
  if(dbIndex.db){
    const cache=await requestRecommendationCache(dbIndex.db)
    await cache.refreshing
    await new Promise(resolve=>dbIndex.db.close(resolve))
  }
  fs.rmSync(dir,{recursive:true,force:true})
})

test('personal ratings, favorite and ASCII creator identity distinguish low and absent signals',()=>{
  expect(affinityWeight(true,9)).toBeGreaterThan(affinityWeight(false,9))
  expect(affinityWeight(false,9)).toBeGreaterThan(affinityWeight(false,null))
  expect(affinityWeight(false,1)).toBeLessThan(affinityWeight(false,0))
  expect(normalizeCreator(' TEAM A ')).toBe('team a')
  expect(normalizeCreator('Unknown')).toBe('')
})

test('real catalog ranking runs before pagination, filters, Skip, and access gate remain live',async()=>{
  const ordinary=await browse()
  expect(keys(ordinary)).not.toContain('atlas:4')
  const ordered=await browse({recommendedOrder:true,refreshAffinity:true})
  expect(keys(ordered)[0]).toBe('atlas:4')
  expect(keys(ordered).indexOf('atlas:5')).toBeLessThan(keys(ordered).indexOf('atlas:6'))
  expect(keys(ordered).indexOf('atlas:6')).toBeLessThan(keys(ordered).indexOf('atlas:7'))
  for(const id of [1,2,3,8,9,10])expect(keys(ordered)).not.toContain('atlas:'+id)
  expect(ordered.total).toBe(ordinary.total)
  const skipped=await browse({recommendedOrder:true,discoveryExcludedKeys:['atlas:4']})
  expect(keys(skipped)).not.toContain('atlas:4')
  const filtered=await browse({recommendedOrder:true,filters:{installState:'discovery',tags:['arcade'],browseSort:'titleAsc'}})
  expect(keys(filtered)).toEqual(['atlas:6'])
})

test('same creator and similar are bounded and disjoint, unknown creators do not match',async()=>{
  const creator=await related('creator',{recordId:101})
  expect(keys(creator)).toEqual(expect.arrayContaining(['atlas:4','atlas:9']))
  expect(creator.games.find(x=>x.catalogKey==='atlas:9').isWishlisted).toBe(true)
  for(const id of [1,5,8,10,13])expect(keys(creator)).not.toContain('atlas:'+id)
  const similar=await related('similar',{catalogKey:'atlas:1'})
  expect(keys(similar)).toContain('atlas:5')
  for(const key of keys(creator))expect(keys(similar)).not.toContain(key)
  expect(keys(similar)).not.toContain('atlas:1')
  expect(similar.games.length).toBeLessThanOrEqual(12)
  expect(keys(await related('creator',{catalogKey:'atlas:11'}))).toEqual([])
  expect(keys(await related('similar',{catalogKey:'atlas:11'}))).toContain('atlas:12')
})

test('queue ranks once and exact next-key hydration rechecks blacklist/wishlist/acquisition',async()=>{
  const opts={filters:{installState:'discovery',browseSort:'titleAsc'},limit:50,includeTotal:true,recommendedOrder:true,refreshAffinity:true}
  const ranked=await getCatalogGames(dir,false,opts)
  const queued=await getCatalogGames(dir,false,{...opts,discoveryQueue:true})
  expect(queued.candidateKeys).toEqual(keys(ranked))
  expect(keys(queued)).toEqual(queued.candidateKeys.slice(0,1))
  const key=queued.candidateKeys[0]
  expect(key).toBe('atlas:4')
  const check=async key=>keys(await getCatalogGames(dir,false,{...opts,hydrateKeys:[key],includeTotal:false}))
  expect(await check(key)).toEqual([key])
  // Creator hide is strict in related titles and in live queued candidates,
  // even when a suggestion is locally acquired.
  await local(106,9,'Team A')
  expect(keys(await related('creator',{recordId:101}))).toContain('atlas:9')
  await addBlacklistEntry({kind:'creator',creator:'Team A'})
  expect(await check(key)).toEqual([])
  expect(keys(await related('creator',{recordId:101}))).toEqual([])
  const simBefore=await related('similar',{recordId:101})
  const simKey=keys(simBefore)[0]
  if(simKey){
    const id=Number(simKey.split(':')[1])
    await addBlacklistEntry({atlas_id:id,title:'Hidden existing suggestion'})
    expect(keys(await related('similar',{recordId:101}))).not.toContain(simKey)
  }
  await addWishlistEntry({atlas_id:6,title:'Wishlist while queue open'})
  expect(await check('atlas:6')).toEqual([])
  await removeWishlistEntry({atlas_id:6})
  await local(104,7,'Other')
  expect(await check('atlas:7')).toEqual([])
  // Restore original fixture state for the fallback regression.
  await run("DELETE FROM blacklist_entries WHERE identity_key='creator:team a' OR title='Hidden existing suggestion'")
  await run('DELETE FROM games WHERE record_id IN (104,106)')
  await run('DELETE FROM atlas_mappings WHERE record_id IN (104,106)')
  await run('DELETE FROM versions WHERE record_id IN (104,106)')
})

test('blacklisted titles give gentle bounded tag penalties, deduped aliases; positive favorites win',async()=>{
  await atlas(1000,'Dislike A','QA creator','gentle,extra1,extra2',JSON.stringify({steam_appid:771000}))
  await atlas(1001,'Dislike B','QA creator','gentle,extra3,extra4')
  await atlas(1002,'Positive','QA creator','gentle')
  await atlas(1003,'Cold Candidate Neutral','QA other','neutral')
  await atlas(1004,'Cold Candidate Negative','QA other','gentle')
  await rebuildCatalogIndex()
  const profile=()=>getAffinityProfile(dbIndex.db,true)
  const baseline=await profile()
  expect(baseline.tagWeights.gentle).toBeUndefined()
  await addBlacklistEntry({atlas_id:1000,title:'Dislike A'})
  const first=await getAffinityProfile(dbIndex.db)
  expect(first.tagWeights.gentle).toBeLessThan(0)
  await run("INSERT INTO blacklist_entries(identity_key, source, steam_id, title, blacklisted_at) VALUES('steam:771000','steam',771000,'Dislike A alias',1)")
  expect((await profile()).tagWeights.gentle).toBe(first.tagWeights.gentle)
  await addBlacklistEntry({atlas_id:1001,title:'Dislike B'})
  const twice=await getAffinityProfile(dbIndex.db)
  expect(twice.tagWeights.gentle).toBeLessThan(first.tagWeights.gentle)
  expect(Math.abs(first.tagWeights.gentle)).toBeLessThan(Math.log1p(1))
  // Cold positive-history test: neutral sorts ahead of matching negative tags
  // without excluding a title, even though the latter's Browse sort comes first.
  const cache=await requestRecommendationCache(dbIndex.db)
  await cache.refreshing
  await run('BEGIN')
  try{
    await run('DELETE FROM games')
    await run('DELETE FROM wishlist_entries')
    const search={text:'Cold Candidate'}
    expect(keys(await browse({search}))).toEqual(['atlas:1004','atlas:1003'])
    const coldProfile=await profile()
    const cold=await queryCatalogIndex({search,filters:{installState:'discovery',browseSort:'titleAsc'},ranking:coldProfile})
    expect(cold.keys).toEqual(['atlas:1003','atlas:1004'])
    expect(coldProfile.tagWeights.gentle).toBeLessThan(0)
    expect(Object.keys(coldProfile.creatorWeights)).toHaveLength(0)
  }finally{await run('ROLLBACK')}
  await local(105,1002,'QA creator',10,true)
  expect((await profile()).tagWeights.gentle).toBeGreaterThan(0)
})

test('refresh reflects changed wishlist and a cold index never exposes an unrestricted related page',async()=>{
  await removeWishlistEntry({atlas_id:9})
  const result=await browse({recommendedOrder:true,refreshAffinity:true})
  expect(keys(result)).toContain('atlas:9')
  const prior=await browse({recommendedOrder:true})
  await markCatalogIndexStale('fixture fallback')
  expect(keys(await related('creator',{recordId:101}))).toEqual([])
  // The last complete cached score generation survives a catalog-index
  // rebuild, while source eligibility is still evaluated by the live union.
  expect(keys(await browse({recommendedOrder:true}))).toEqual(keys(prior))
})

test('favorite examples beat the averaged library and coherent matches beat mixed tags; online rating averages are neutral',async()=>{
  await atlas(2001,'QA Favorite A','Example A','navigation,exploration')
  await atlas(2002,'QA Favorite B','Example B','cooking,crafting')
  await local(201,2001,'Example A',null,true)
  await local(202,2002,'Example B',null,true)
  // A much larger collection of merely acquired games must not swamp
  // explicit favorites. Unrated favorites need no numerical rating.
  for(let i=2100;i<2140;i++){
    await atlas(i,'QA Owned '+i,'Common Studio','broad,arcade')
    await local(i,i,'Common Studio')
  }
  await atlas(2003,'QA Rank Good','Unfamiliar','navigation,exploration')
  await atlas(2004,'QA Rank Poor','Unfamiliar','navigation,exploration')
  await atlas(2005,'QA Rank Mixed','Unfamiliar','navigation,cooking')
  await atlas(2006,'QA Rank Favorite B','Unfamiliar','cooking,crafting')
  await atlas(2007,'QA Rank Ordinary','Common Studio','broad,arcade')
  await atlas(2008,'QA Rank Unrated','Unfamiliar','navigation,exploration')
  await run("INSERT INTO f95_zone_data(f95_id,atlas_id,rating,likes) VALUES(2003,2003,'5','150'),(2004,2004,'0.5','150'),(2007,2007,'5','1000'),(2008,2008,NULL,'150')")
  await rebuildCatalogIndex()
  const affinity=await getAffinityProfile(dbIndex.db,true)
  const {keys:ranked}=await queryCatalogIndex({search:{text:'QA Rank'},filters:{installState:'discovery',browseSort:'titleAsc'},ranking:affinity})
  expect(ranked[0]).toBe('atlas:2003')
  expect(ranked.indexOf('atlas:2006')).toBeLessThan(ranked.indexOf('atlas:2005'))
  expect(ranked.indexOf('atlas:2006')).toBeLessThan(ranked.indexOf('atlas:2007'))
  // Displayed online rating differs (10/10, 1/10, absent) but their
  // recommendation score is identical when personal affinity/likes match.
  expect(affinity.scores['atlas:2003']).toBe(affinity.scores['atlas:2004'])
  expect(affinity.scores['atlas:2003']).toBe(affinity.scores['atlas:2008'])
  expect(affinity.scores['atlas:2003']).toBeGreaterThan(affinity.scores['atlas:2007'])
  const onlineRatingFilter=await browse({search:{text:'QA Rank'},filters:{installState:'discovery',communityRatingMin:4.5,browseSort:'ratingDesc'}})
  expect(keys(onlineRatingFilter)).toEqual(expect.arrayContaining(['atlas:2003','atlas:2007']))
  expect(keys(onlineRatingFilter)).not.toContain('atlas:2004')
  expect(keys(onlineRatingFilter)).not.toContain('atlas:2008')
})

test('new-to-me filters acquired titles including uninstalled Steam and wishlist aliases before top twelve',async()=>{
  await atlas(1800,'Exact filter seed','Filter QA','filter-only')
  for(let i=0;i<14;i++){
    const id=1801+i
    await atlas(id,'A Filter '+String(i).padStart(2,'0'),'Other QA','filter-only')
    if(i<7) await local(2801+i,id,'Other QA')
    else await addWishlistEntry({atlas_id:id,title:'Filter wish'})
  }
  await atlas(1820,'Z New filter match','Other QA','filter-only')
  await atlas(1821,'Z Owned missing filter match','Other QA','filter-only')
  await local(2821,1821,'Other QA')
  await run('UPDATE versions SET game_path=? WHERE record_id=?',[path.join(dir,'missing-filter-fixture'),2821])
  await atlas(1823,'A Owned Steam alias','Other QA','filter-only',JSON.stringify({steam_appids:[91823,91824]}))
  await run('INSERT INTO games(record_id,title,creator) VALUES(?,?,?)',[2823,'Owned Steam','Other QA'])
  await run('INSERT INTO steam_mappings(record_id,steam_id) VALUES(?,?)',[2823,91824])
  await run('INSERT INTO versions(record_id,version,source,source_app_id) VALUES(?,?,?,?)',[2823,'1','steam','91824'])
  await atlas(1824,'A Installed creator match','Filter QA','filter-only')
  await local(2824,1824,'Filter QA')
  await atlas(1825,'Z New creator match','Filter QA','filter-only')
  await atlas(1822,'A Alias filter match','Other QA','filter-only',JSON.stringify({steam_appid:91822}))
  await addWishlistEntry({steam_id:91822,title:'Wish alias'})
  await rebuildCatalogIndex()
  const options={relatedMode:'similar',relatedTo:{catalogKey:'atlas:1800'}}
  const normal=await getCatalogGames(dir,false,options)
  expect(normal.games.length).toBe(12)
  const extended=await getCatalogGames(dir,false,{...options,relatedLimit:15})
  expect(extended.games.length).toBe(15)
  expect(keys(extended).slice(0,12)).toEqual(keys(normal))
  expect(keys(normal)).not.toContain('atlas:1820')
  const filtered=await getCatalogGames(dir,false,{...options,relatedUnseenOnly:true})
  expect(keys(filtered)).toEqual(['atlas:1820'])
  const creatorFiltered=await getCatalogGames(dir,false,{...options,relatedMode:'creator',relatedUnseenOnly:true})
  expect(keys(creatorFiltered)).toEqual(['atlas:1825'])
  expect(filtered.games.every(game=>!game.isWishlisted&&!game.hasInstalledVersion)).toBe(true)
  expect(keys(await getCatalogGames(dir,false,options))).toEqual(keys(normal))
})


test('recommendation weights switch owned and favorite influence, never reuse a different weight cache, and preserve filters',async()=>{
  await atlas(3001,'Preset favorite seed','Preset QA','favorite-specific')
  await atlas(3002,'Preset owned seed','Preset other','owned-specific')
  await local(3001,3001,'Preset QA',null,true)
  await local(3002,3002,'Preset other')
  await atlas(3005,'Preset owned seed two','Preset other','owned-specific')
  await local(3005,3005,'Preset other')
  await atlas(3003,'Preset Candidate A','Candidate','favorite-specific')
  await atlas(3004,'Preset Candidate B','Candidate','owned-specific')
  await rebuildCatalogIndex()
  const search={text:'Preset Candidate'}
  const favoriteWeights={favoriteWeight:2,installedWeight:0,wishlistWeight:0,ratingWeight:0,exampleWeight:4,creatorAffinity:0,engineAffinity:0,likesWeight:0,recencyWeight:0}
  const ownedWeights={...favoriteWeights,favoriteWeight:0,installedWeight:2,exampleWeight:0}
  const opts={search,recommendedOrder:true,discoveryQueue:true,recommendationPreset:'custom-test',recommendationWeights:favoriteWeights}
  const first=await browse(opts)
  expect(first.candidateKeys[0]).toBe('atlas:3003')
  expect((await browse({...opts,recommendationWeights:ownedWeights})).candidateKeys[0]).toBe('atlas:3004')
  expect((await browse({...opts,filters:{installState:'discovery',tags:['owned-specific'],browseSort:'recommended'}})).candidateKeys).toEqual(['atlas:3004'])
  await (await requestRecommendationCache(dbIndex.db)).refreshing
  const cache=await requestRecommendationCache(dbIndex.db,undefined,favoriteWeights)
  await cache.refreshing
  const warm=await requestRecommendationCache(dbIndex.db,undefined,favoriteWeights)
  expect(warm.generation).toBeGreaterThan(0)
  const switched=await requestRecommendationCache(dbIndex.db,undefined,ownedWeights)
  expect(switched.generation).toBe(0)
  await switched.refreshing
  expect((await requestRecommendationCache(dbIndex.db,undefined,ownedWeights)).generation).not.toBe(warm.generation)
})


test('a strongly rated favorite is not penalized by a ratings-first preset',async()=>{
  await atlas(3100,'Rated favorite fixture','Example QA','rating-favorite')
  await atlas(3101,'Rated nonfavorite fixture','Example QA','rating-ordinary')
  await local(3100,3100,'Example QA',10,true)
  await local(3101,3101,'Example QA',10,false)
  await atlas(3102,'Favorite match','Other QA','rating-favorite')
  await atlas(3103,'Ordinary match','Other QA','rating-ordinary')
  await rebuildCatalogIndex()
  const preferences={favoriteWeight:.25,ratingWeight:2.5,tagAffinity:0,creatorAffinity:0,engineAffinity:0,likesWeight:0,recencyWeight:0}
  const scores=(await getAffinityProfile(dbIndex.db,true,preferences)).scores
  expect(scores['atlas:3102']).toBeCloseTo(scores['atlas:3103'],10)
  expect(scores['atlas:3102']).toBeGreaterThan(0)
})
