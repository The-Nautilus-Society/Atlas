import { test, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { waitForSchema, closeFixture } from './sqlite-fixture.js'

const dbIndex = require('../electron/db/index')
const { getCatalogGames } = require('../electron/db/versions')
const { rebuildCatalogIndex } = require('../electron/db/catalogIndex')
const { requestRecommendationCache, readRecommendationGeneration } = require('../electron/db/catalogRecommendationCache')
const {getDraftRecommendationKeys}=require('../electron/db/catalogRecommendations')
const { addBlacklistEntry } = require('../electron/db/blacklist')
const {saveTagPreference,readTagPreferenceSnapshot} = require('../electron/db/tagPreferences')
const {getAffinityProfile} = require('../electron/db/catalogRecommendations')
const all = (sql, params=[]) => new Promise((resolve,reject) => dbIndex.db.all(sql,params,(err,rows)=>err?reject(err):resolve(rows||[])))
const close = () => new Promise((resolve,reject)=>dbIndex.db.close(err=>err?reject(err):resolve()))
const date = days => new Date(Date.now()-days*86400000).toISOString()
const browse = (opts={}) => getCatalogGames(dir,false,{
  filters:{installState:'discovery',browseSort:'recommended'},offset:0,limit:50,includeTotal:true,...opts,
})
const keys = result => result.games.map(game=>game.catalogKey)
let dir
beforeAll(async()=>{
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-recommendation-cache-'))
  dbIndex.initializeDatabase(dir)
  await waitForSchema(dbIndex.db,'SELECT catalog_key FROM catalog_recommendation_scores LIMIT 0')
  for(const [id,title,tags,release] of [
    [1,'QA Favorite','rare',null],[2,'QA Affinity','rare',null],
    [3,'QA Popular Old','other',date(400)],[4,'QA Popular New','other',date(1)],
    [5,'QA Missing Signals','neutral',null],[6,'QA Popular Mirror','other',date(1)],
    [7,'QA Routine Update','neutral',date(400)],[8,'QA Recent Release','neutral',date(1)],
    [9,'QA Future Release','neutral',date(-30)],
    [10,'QA Popular Unrated','other',date(1)],
    [11,'QA One Like','neutral',null],[12,'QA Two Likes','neutral',null],
    [13,'QA Three Likes','neutral',null],[14,'QA Hundred Likes','neutral',null],
  ]) await all('INSERT INTO atlas_data(atlas_id,title,creator,tags,release_date) VALUES(?,?,?,?,?)',[id,title,'Studio '+id,tags,release])
  for(const id of [3,4,6,10]) await all('INSERT INTO f95_zone_data(f95_id,atlas_id,rating,likes,thread_publish_date) VALUES(?,?,?,?,?)',[id+100,id,id===6?'0.5':id===10?null:'5','1000000',date(id===3?400:1)])
  await all("INSERT INTO lewdcorner_data(lc_id,atlas_id,rating,likes,register_date,tier) VALUES(206,6,'0.5','1000000',?,'Free')",[date(1)])
  for(const [id,likes] of [[11,1],[12,2],[13,3],[14,102]]) {
    await all('INSERT INTO f95_zone_data(f95_id,atlas_id,rating,likes) VALUES(?,?,?,?)',[id+100,id,'5',String(likes)])
  }
  await all('INSERT INTO f95_zone_data(f95_id,atlas_id,thread_publish_date,thread_updated) VALUES(107,7,?,?)',[date(400),date(1)])
  await all('INSERT INTO f95_zone_data(f95_id,atlas_id,thread_publish_date) VALUES(109,9,?)',[date(1)])
  await all("INSERT INTO games(record_id,title,creator,is_favorite) VALUES(1,'QA Favorite','Studio 1',1)")
  await all("INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(1,1)")
  await all("INSERT INTO versions(record_id,version,game_path) VALUES(1,'1',?)",[dir])
  await all('INSERT INTO game_personal_ratings(record_id,story) VALUES(1,10)')
  await rebuildCatalogIndex()
})
afterAll(async()=>{
  await closeFixture(dbIndex.db,dir)
})

test('#603 publishes a compact generation in the background; identical gallery and queue order, score bonuses bounded',async()=>{
  const notifications=[]
  const cold=await browse({onRecommendationCacheReady: payload=>notifications.push(payload)})
  expect(cold.recommendationGeneration).toBe(0)
  const first=await requestRecommendationCache(dbIndex.db)
  const second=await requestRecommendationCache(dbIndex.db)
  expect(first.refreshing).toBe(second.refreshing)
  await first.refreshing
  const warm=await browse()
  const generation=warm.recommendationGeneration
  expect(generation).toBeGreaterThan(0)
  expect(notifications).toEqual([{generation}])
  const queue=await browse({discoveryQueue:true,recommendedOrder:true})
  expect(queue.candidateKeys).toEqual(keys(warm))
  expect(keys(queue)).toEqual(keys(warm).slice(0,1))
  const scores=Object.fromEntries((await all('SELECT catalog_key,score FROM catalog_recommendation_scores WHERE generation=?',[generation])).map(row=>[row.catalog_key,row.score]))
  expect(scores['atlas:2']).toBeGreaterThan(scores['atlas:4']) // strong personal affinity wins over hype
  expect(scores['atlas:4']).toBeGreaterThan(scores['atlas:3']) // comparable popular new beats old
  expect(scores['atlas:4']).toBeCloseTo(scores['atlas:6'],5) // cross-source mirror not doubled
  expect(scores['atlas:4']).toBeCloseTo(scores['atlas:10'],5) // missing rating is just as neutral
  expect(scores['atlas:4']).toBeLessThanOrEqual(0.60)
  expect(scores['atlas:11']).toBeUndefined() // one like and perfect rating are neutral
  expect(scores['atlas:12']).toBeUndefined() // two likes and perfect rating are neutral
  expect(scores['atlas:13']).toBeGreaterThan(0)
  expect(scores['atlas:14']).toBeCloseTo(0.20,8) // half the maximum at 102 likes
  expect(scores['atlas:14']).toBeGreaterThan(scores['atlas:13'])
  expect(scores['atlas:3']).toBeGreaterThan(scores['atlas:14']) // saturates, does not grow unbounded
  expect(scores['atlas:3']).toBeLessThanOrEqual(0.40)
  expect(scores['atlas:4']).toBeGreaterThan(scores['atlas:8']) // independent likes bonus survives
  expect(scores['atlas:8']).toBeGreaterThan(0)
  expect(scores['atlas:5']).toBeUndefined() // missing metadata neutral
  expect(scores['atlas:7']).toBeUndefined() // update isn't a new release
  expect(scores['atlas:9']).toBeUndefined() // planned future release isn't new today
  expect(keys(warm).indexOf('atlas:2')).toBe(0)
  const previewFilters={installState:'discovery',browseSort:'recommended'}
  const beforePreview=await all("SELECT value FROM catalog_index_meta WHERE key='recommendation_cache_v1'")
  expect(await getDraftRecommendationKeys(dbIndex.db,previewFilters,{})).toEqual(keys(warm).slice(0,12))
  const popular=await getDraftRecommendationKeys(dbIndex.db,previewFilters,{favoriteWeight:0,ratingWeight:0,installedWeight:0,exampleWeight:0,tagAffinity:0,creatorAffinity:0,engineAffinity:0,recencyWeight:0,likesWeight:2})
  expect(popular[0]).not.toBe('atlas:2')
  expect(popular).not.toContain('atlas:1')
  expect(await readRecommendationGeneration(dbIndex.db)).toBe(generation)
  expect(await all("SELECT value FROM catalog_index_meta WHERE key='recommendation_cache_v1'")).toEqual(beforePreview)
  const aborted=new AbortController();aborted.abort()
  await expect(getDraftRecommendationKeys(dbIndex.db,previewFilters,{},aborted.signal)).rejects.toThrow('superseded')
  // The updates-available comparator deliberately falls through to the live
  // union; recommendation order must still apply after version validation.
  await all("UPDATE atlas_data SET version='2' WHERE atlas_id IN (1,3)")
  await all("INSERT INTO games(record_id,title,creator) VALUES(3,'QA Popular Old','Studio 3')")
  await all("INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(3,3)")
  await all("INSERT INTO versions(record_id,version,game_path) VALUES(3,'1',?)",[dir])
  const updates=await browse({filters:{installState:'installed',updateAvailable:true,browseSort:'recommended'}})
  expect(keys(updates)).toEqual(['atlas:1','atlas:3'])
  expect(updates.recommendationGeneration).toBe(generation)
  await all("DELETE FROM versions WHERE record_id=3")
  await all("DELETE FROM atlas_mappings WHERE record_id=3")
  await all("DELETE FROM games WHERE record_id=3")
  await all("UPDATE atlas_data SET version=NULL WHERE atlas_id IN (1,3)")
  await close()
  dbIndex.initializeDatabase(dir)
  await waitForSchema(dbIndex.db,'SELECT catalog_key FROM catalog_recommendation_scores LIMIT 0')
  const unchanged=await requestRecommendationCache(dbIndex.db)
  expect(unchanged.generation).toBe(generation)
  await unchanged.refreshing
  expect((await requestRecommendationCache(dbIndex.db)).generation).toBe(generation)
  // The cached gallery is not a duplicate catalog, nor a frozen eligibility list.
  await addBlacklistEntry({atlas_id:4,title:'QA Popular New'})
  const live=await browse()
  expect(live.recommendationGeneration).toBe(generation)
  expect(keys(live)).not.toContain('atlas:4')
  expect((await browse({filters:{installState:'discovery',browseSort:'recommended',tags:['rare']}})).games.map(g=>g.catalogKey)).toEqual(['atlas:2'])
  // A score-algorithm upgrade never serves old score weights, even from a
  // just-built generation; rows remain available for in-flight pages.
  await all("UPDATE catalog_index_meta SET value=json_remove(value,'$.rankingVersion') WHERE key='recommendation_cache_v1'")
  await all("INSERT OR REPLACE INTO catalog_recommendation_scores(generation,catalog_key,score) VALUES(?,'atlas:8',123)",[generation])
  await close()
  dbIndex.initializeDatabase(dir)
  await waitForSchema(dbIndex.db,'SELECT catalog_key FROM catalog_recommendation_scores LIMIT 0')
  const restarted=await requestRecommendationCache(dbIndex.db)
  expect(restarted.generation).toBe(0)
  expect(await readRecommendationGeneration(dbIndex.db)).toBe(0)
  const upgradedQueue=await browse({discoveryQueue:true,recommendedOrder:true})
  expect(upgradedQueue.candidateKeys[0]).toBe('atlas:2')
  expect(upgradedQueue.candidateKeys).not.toContain('atlas:4')
  await restarted.refreshing
  const rebuilt=await requestRecommendationCache(dbIndex.db)
  expect(rebuilt.generation).toBeGreaterThan(generation)
  expect((await all('SELECT DISTINCT generation FROM catalog_recommendation_scores ORDER BY generation')).map(x=>x.generation)).toEqual([generation,rebuilt.generation])
  const upgradedWarm=await browse()
  expect(keys(upgradedWarm)).not.toContain('atlas:4')
  expect(keys(upgradedWarm)).toEqual(upgradedQueue.candidateKeys)
  const corrected=await all("SELECT score FROM catalog_recommendation_scores WHERE generation=? AND catalog_key='atlas:8'",[rebuilt.generation])
  expect(corrected[0].score).toBeLessThanOrEqual(0.20)
  // A meaningful preference edit triggers refresh before the daily expiry,
  // once the short burst-coalescing window has elapsed.
  await all("INSERT INTO wishlist_entries(identity_key,source,atlas_id,title,flagged_at) VALUES('atlas:5','atlas',5,'QA Missing Signals',1)")
  await all("UPDATE catalog_index_meta SET value=json_set(value,'$.builtAt',?) WHERE key='recommendation_cache_v1'",[Date.now()-180_000])
  await close()
  dbIndex.initializeDatabase(dir)
  await waitForSchema(dbIndex.db,'SELECT catalog_key FROM catalog_recommendation_scores LIMIT 0')
  const preferenceChange=await requestRecommendationCache(dbIndex.db)
  expect(preferenceChange.generation).toBe(rebuilt.generation)
  await preferenceChange.refreshing
  expect((await requestRecommendationCache(dbIndex.db)).generation).toBeGreaterThan(rebuilt.generation)
})

test('explicit tag opinions isolate score generations, survive restart and preserve hard eligibility',async()=>{
  const db=dbIndex.db
  const before=(await getAffinityProfile(db,true)).scores
  const old=await requestRecommendationCache(db)
  await old.refreshing
  const oldGeneration=await readRecommendationGeneration(db)
  await saveTagPreference(db,{tag:'Other',rating:5})
  await saveTagPreference(db,{tag:'RARE',rating:-5})
  expect(await readRecommendationGeneration(db)).toBe(0)
  const after=(await getAffinityProfile(db)).scores
  expect(after['atlas:4']-before['atlas:4']).toBeCloseTo(.5)
  expect(after['atlas:2']-before['atlas:2']).toBeCloseTo(-.5)
  expect(after['atlas:2']).toBeGreaterThan(after['atlas:4'])
  const disabled=(await getAffinityProfile(db,false,{explicitTagWeight:0})).scores
  expect(Object.keys(disabled)).toEqual(Object.keys(before))
  for(const key of Object.keys(before))expect(disabled[key]).toBeCloseTo(before[key],6)
  const next=await requestRecommendationCache(db)
  expect(next.generation).toBe(0)
  await next.refreshing
  expect(await readRecommendationGeneration(db)).not.toBe(oldGeneration)
  const filtered=await browse({filters:{installState:'discovery',tags:['other'],browseSort:'recommended'}})
  expect(keys(filtered)).not.toContain('atlas:1')
  expect(keys(filtered)).not.toContain('atlas:4') // blacklist still wins over positive tag
  expect(filtered.games.every(row=>row.catalogKey!=='atlas:2')).toBe(true)
  await close()
  dbIndex.initializeDatabase(dir)
  await waitForSchema(dbIndex.db,'SELECT catalog_key FROM catalog_recommendation_scores LIMIT 0')
  expect((await readTagPreferenceSnapshot(dbIndex.db)).rows).toEqual(expect.arrayContaining([
    expect.objectContaining({tag:'other',rating:5}),expect.objectContaining({tag:'rare',rating:-5})
  ]))
  await saveTagPreference(dbIndex.db,{tag:'other'})
  await saveTagPreference(dbIndex.db,{tag:'rare'})
  expect(await readRecommendationGeneration(dbIndex.db)).toBe(0)
})
