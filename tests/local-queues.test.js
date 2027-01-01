import { afterAll,beforeAll,expect,test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createDiscoverySession,loadDiscoveryStep,discoveryCandidateEligible,queueEventContext } from '../src/utils/detailGalleryNavigation.js'

const require_ = createRequire(import.meta.url)
const dbIndex = require_('../electron/db')
const {getLocalQueue,localQueueCandidate} = require_('../electron/db/localQueues')
const {readRecommendationPresets,resolveRecommendationWeights} = require_('../electron/config/recommendationPresets')
const {QUEUE_EVENTS_DDL,COMPLETION_TRIGGER,recordQueueEvent} = require_('../electron/db/queueEvents')
const downloadsDb = require_('../electron/db/downloads')
let dir
const run = (sql,params=[]) => new Promise((resolve,reject)=>
  dbIndex.db.all(sql,params,(err,rows)=>err?reject(err):resolve(rows||[])))

beforeAll(async()=>{
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-local-queue-'))
  dbIndex.initializeDatabase(dir)
  await downloadsDb.initializeDownloads()
  for (const [id,state,favorite,size,installed,score] of [
    [1,null,1,1,true,9], [2,'played',0,40,true,2], [3,'finished',0,1,true,8],
    [4,'dropped',0,20,true,1], [5,null,0,100,false,null], [6,null,0,1,true,null],
  ]) {
    await run('INSERT INTO games(record_id,title,creator,playstate,is_favorite) VALUES(?,?,?,?,?)',[id,'Fixture '+id,'QA',state,favorite])
    // Local-only titles do not need a catalog mapping.
    await run('INSERT INTO versions(record_id,version,game_path,folder_size,source) VALUES(?,?,?,?,?)',
      [id,'1',installed?dir:path.join(dir,'missing-steam-install'),size*1024**3,id===5?'steam':'local'])
    if(score) await run('INSERT INTO game_personal_ratings(record_id,story) VALUES(?,?)',[id,score])
  }
},30000)
afterAll(async()=>{
  if(dbIndex.db) await new Promise(resolve=>dbIndex.db.close(resolve))
  if(dir) fs.rmSync(dir,{recursive:true,force:true})
})

test('mode-specific weights keep original Discovery ordering schema and persist separate custom presets',()=>{
  const presets=readRecommendationPresets([{id:'custom-play-example',name:'My Play',mode:'play',weights:{playFavorite:99,playRating:0,cleanupStorage:99}}])
  expect(presets.filter(p=>!p.mode)).toHaveLength(5)
  expect(presets.at(-1)).toMatchObject({mode:'play',weights:{playFavorite:6,playRating:0}})
  expect(presets.at(-1).weights).not.toHaveProperty('cleanupStorage')
  expect(resolveRecommendationWeights(presets,'custom-play-example')).toEqual(resolveRecommendationWeights(null,'balanced'))
  expect(resolveRecommendationWeights(presets,'favorites-first','cleanup')).toEqual(resolveRecommendationWeights(null,'cleanup-balanced','cleanup'))
})

test('play and cleanup rank actual installs, honor personal progress and do not acquire or delete anything',async()=>{
  const play=await getLocalQueue(dbIndex.db,{mode:'play',weights:resolveRecommendationWeights(null,'play-favorites','play')})
  expect(play.candidateKeys).toEqual(['1','6','2'])
  const cleanup=await getLocalQueue(dbIndex.db,{mode:'cleanup',weights:resolveRecommendationWeights(null,'cleanup-space','cleanup')})
  expect(cleanup.candidateKeys[0]).toBe('4')
  expect(cleanup.candidateKeys).not.toContain('5')
  expect(cleanup.candidateKeys).toHaveLength(5)
  await run("UPDATE games SET playstate='finished' WHERE record_id=1")
  expect((await getLocalQueue(dbIndex.db,{mode:'play',weights:resolveRecommendationWeights(null,'play-favorites','play'),hydrateKeys:['1']})).candidateKeys).toEqual([])
  expect((await run('SELECT COUNT(*) AS n FROM games'))[0].n).toBe(6)
})

test('missing public signals are neutral, and unverified online review weight is opt-in',()=>{
  const w=resolveRecommendationWeights(null,'cleanup-balanced','cleanup')
  const version=[{folder_size:0}]
  const base={release_date:'2020-01-01',likes:null,views:null,online_rating:null}
  expect(localQueueCandidate({...base,online_rating:1},version,version,'cleanup',w))
    .toBe(localQueueCandidate(base,version,version,'cleanup',w))
  expect(localQueueCandidate({...base,likes:0,views:0},version,version,'cleanup',w))
    .toBeGreaterThan(localQueueCandidate(base,version,version,'cleanup',w))
  expect(localQueueCandidate({...base,likes:0,views:0,release_date:'2026-12-31'},version,version,'cleanup',w,new Date('2027-01-01').getTime()))
    .toBe(localQueueCandidate(base,version,version,'cleanup',w))
})

test('shared queue navigation keeps real local IDs and rechecks unavailable records',async()=>{
  const rows=[{record_id:1,title:'A'},{record_id:2,title:'B'},{record_id:3,title:'C'}]
  let allowed=[...rows]
  const fetch=async({options})=>options.hydrateKeys
    ? {games:allowed.filter(g=>options.hydrateKeys.includes(String(g.record_id)))}
    : {candidateKeys:allowed.filter(g=>!options.discoveryExcludedKeys.includes(String(g.record_id))).map(g=>String(g.record_id)),games:allowed.slice(0,1),total:allowed.length}
  const first=await loadDiscoveryStep(createDiscoverySession({},true,'play-backlog','play',true),fetch)
  expect(first.game).toMatchObject({record_id:1})
  expect(first.game.isMetadataOnly).toBeUndefined()
  expect(queueEventContext(first)).toMatchObject({mode:'play',preset:'play-backlog',titleKey:'local:1'})
  allowed=allowed.filter(g=>g.record_id!==2)
  const next=await loadDiscoveryStep({...first,seen:new Set(['1'])},fetch)
  expect(next.game.record_id).toBe(3)
  expect(next.unavailable.has('2')).toBe(true)
  expect(await discoveryCandidateEligible(next,fetch)).toBe(true)
})

test('local event ledger deduplicates retries, tracks verified transfers and installations separately and retains history after download deletion',async()=>{
  await run(QUEUE_EVENTS_DDL)
  await run(COMPLETION_TRIGGER)
  const event={sessionId:'12345678-1234-1234-1234-123456789abc',mode:'discovery',preset:'favorites-first',titleKey:'atlas:100'}
  expect(await recordQueueEvent(dbIndex.db,{...event,action:'view'})).toBe(true)
  await recordQueueEvent(dbIndex.db,{...event,action:'view'})
  await recordQueueEvent(dbIndex.db,{...event,action:'skip'})
  expect(await recordQueueEvent(dbIndex.db,{...event,titleKey:'https://example.invalid/secret',action:'view'})).toBe(false)
  await run("INSERT INTO downloads(id,title,state,updated_at) VALUES(100,'QA','queued',100)")
  await recordQueueEvent(dbIndex.db,{...event,action:'download_requested'},100)
  expect((await run("SELECT action FROM queue_events ORDER BY action")).map(r=>r.action)).toEqual(['download_requested','skip','view'])
  await run("UPDATE downloads SET state='ready',updated_at=200 WHERE id=100")
  await run("UPDATE downloads SET state='ready',updated_at=250 WHERE id=100")
  await run("UPDATE downloads SET state='done',installed_at=300 WHERE id=100")
  await run("DELETE FROM downloads WHERE id=100")
  expect(await run("SELECT action,occurred_at FROM queue_events WHERE action IN ('download_completed','installed') ORDER BY occurred_at")).toEqual([
    {action:'download_completed',occurred_at:200},{action:'installed',occurred_at:300},
  ])
  // A separate review of the same title still counts; unrelated downloads don't.
  await recordQueueEvent(dbIndex.db,{...event,sessionId:'aaaaaaaa-1234-1234-1234-123456789abc',action:'view'})
  await run("INSERT INTO downloads(id,title,state,updated_at) VALUES(101,'Other','queued',500)")
  await run("UPDATE downloads SET state='ready',updated_at=600 WHERE id=101")
  expect((await run("SELECT COUNT(*) AS n FROM queue_events WHERE action='view'"))[0].n).toBe(2)
  expect((await run("SELECT COUNT(*) AS n FROM queue_events WHERE action='download_completed'"))[0].n).toBe(1)
})

test('Update candidates exclude optimistic missing paths and include an older real install despite missing latest path',async()=>{
  const {getUpdateQueueCandidateIds}=require_('../electron/db/localQueues')
  const {getGames}=require_('../electron/db/versions')
  await run("INSERT INTO atlas_data(atlas_id,title,version) VALUES(21,'QA A','2'),(25,'QA missing','2'),(26,'QA older installed','2')")
  await run("INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(1,21),(5,25),(6,26)")
  await run("INSERT INTO versions(record_id,version,game_path,source) VALUES(6,'2',?,'local')",[path.join(dir,'missing-newest')])
  const optimistic=await getGames(dir,false,0,null,{includeUninstalled:true,skipPathValidation:true})
  expect(optimistic.find(game=>game.record_id===5).isUpdateAvailable).toBe(true)
  expect(optimistic.find(game=>game.record_id===6).isUpdateAvailable).toBe(false)
  expect(await getUpdateQueueCandidateIds(dbIndex.db,[1,5,6,6,999])).toEqual([1,6])
  expect(await getUpdateQueueCandidateIds(dbIndex.db,[])).toEqual([])
})
