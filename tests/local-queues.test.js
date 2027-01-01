import { afterAll,beforeAll,expect,test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import Module from 'node:module'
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
  await run("INSERT INTO steam_mappings(record_id,steam_id) VALUES(6,999006)")
  await run("INSERT INTO versions(record_id,version,game_path,source) VALUES(6,'2',?,'steam')",[path.join(dir,'steamapps','common','missing-newest')])
  const optimistic=await getGames(dir,false,0,null,{includeUninstalled:true,skipPathValidation:true})
  expect(optimistic.find(game=>game.record_id===5).isUpdateAvailable).toBe(true)
  expect(optimistic.find(game=>game.record_id===6).isUpdateAvailable).toBe(false)
  expect(await getUpdateQueueCandidateIds(dbIndex.db,[1,5,6,6,999])).toEqual([1,6])
  expect(await getUpdateQueueCandidateIds(dbIndex.db,[])).toEqual([])
  expect(await getUpdateQueueCandidateIds(dbIndex.db)).toEqual([1,6])
  // The ordinary row projection also infers Steam ownership from the path;
  // actual ranking and hydrated preview must both retain the older real install.
  const ordinary=await getGames(dir,false,0,null,{includeUninstalled:true})
  expect(ordinary.find(game=>game.record_id===6).isUpdateAvailable).toBe(false)
  const ranked=await getLocalQueue(dbIndex.db,{mode:'update',weights:{}})
  expect(ranked.candidateKeys).toEqual(['1','6'])
  const handlers=new Map(),oldLoad=Module._load
  try {
    Module._load=function(request,parent,isMain){
      if(request==='electron')return {ipcMain:{handle:(channel,fn)=>handlers.set(channel,fn)},BrowserWindow:{getAllWindows:()=>[]},app:{},shell:{},dialog:{}}
      return oldLoad.call(this,request,parent,isMain)
    }
    require_('../electron/ipc/games').registerGamesHandlers({
      getAssetBasePath:()=>dir,getMediaStorageMode:()=> 'download',getMetadataSourceOrder:()=>[],getGames,
    })
    const actual=await handlers.get('get-update-queue')({},'update-original')
    expect(actual).toEqual([{record_id:1,title:'Fixture 1',f95_id:null},{record_id:6,title:'Fixture 6',f95_id:null}])
    expect(await handlers.get('get-update-queue-candidates')({})).toEqual([1,6])
    const preview=await handlers.get('get-recommendation-preview')({sender:{}},{mode:'update',weights:{updateFinished:0,updatePlaytime:0,updateFavorite:0,updateRating:0,updateLikes:0,updateViews:0,updateTags:0}})
    expect(preview.games.map(game=>game.record_id)).toEqual([1,6])
    expect(preview.games.every(game=>game.isUpdateAvailable)).toBe(true)
  }finally{Module._load=oldLoad}
})

test('On Hold is a release signal, not personal playstate (#632)',()=>{
  const w=resolveRecommendationWeights(null,'cleanup-balanced','cleanup'),v=[{folder_size:0}],row={release_date:null,playstate:'played'}
  const base=localQueueCandidate(row,v,v,'cleanup',w)
  expect(localQueueCandidate({...row,status:'On Hold'},v,v,'cleanup',w)-base).toBeCloseTo(w.cleanupOnHold)
  expect(w.cleanupOnHold).toBeLessThan(w.cleanupAbandoned)
  expect(localQueueCandidate({...row,playstate:'on_hold'},v,v,'cleanup',w)).toBe(base)
  expect(resolveRecommendationWeights([{id:'cleanup-balanced',weights:{cleanupOnHold:999}}],'cleanup-balanced','cleanup').cleanupOnHold).toBe(6)
})
test('Update preview ranks actual installed eligible titles using draft priorities',async()=>{
  await run("INSERT INTO atlas_data(atlas_id,title,version) VALUES(22,'QA B','2')")
  await run("INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(2,22)")
  await run("UPDATE games SET playstate='finished' WHERE record_id=1")
  await run("UPDATE games SET total_playtime=1000 WHERE record_id=2")
  expect((await getLocalQueue(dbIndex.db,{mode:'update',weights:resolveRecommendationWeights(null,'update-personal','update')})).candidateKeys).toEqual(['1','2','6'])
  expect((await getLocalQueue(dbIndex.db,{mode:'update',weights:{updatePlaytime:6}})).candidateKeys).toEqual(['2','1','6'])
  const {saveTagPreference}=require_('../electron/db/tagPreferences')
  await run("UPDATE games SET playstate=NULL,total_playtime=0 WHERE record_id IN(1,2)")
  await run("UPDATE atlas_data SET tags='qa-note' WHERE atlas_id=21")
  await run("UPDATE atlas_data SET tags='qa-favorite' WHERE atlas_id=22")
  await saveTagPreference(dbIndex.db,{tag:'qa-note',description:'Description only'})
  await saveTagPreference(dbIndex.db,{tag:'qa-favorite',favorite:true})
  expect((await getLocalQueue(dbIndex.db,{mode:'update',weights:{updateTags:.5}})).candidateKeys).toEqual(['2','1','6'])
  expect((await getLocalQueue(dbIndex.db,{mode:'update',weights:{updateTags:.5},updateSnapshot:true})).entries.map(g=>g.record_id)).toEqual([2,1,6])
})

// The preview sample is bounded, but the walkthrough must not truncate at 50.
test('global Update snapshot is uncapped, compact, and matches count and preview rank',async()=>{
  const sequence='WITH RECURSIVE ids(i) AS (SELECT 100 UNION ALL SELECT i+1 FROM ids WHERE i<154)'
  await run(`${sequence} INSERT INTO games(record_id,title,creator) SELECT i,CASE WHEN i IN (100,101) THEN 'Same Name' ELSE 'Extra '||i END,'QA' FROM ids`)
  await run(`${sequence} INSERT INTO atlas_data(atlas_id,title,version) SELECT i,'QA extra '||i,'2' FROM ids`)
  await run(`${sequence} INSERT INTO atlas_mappings(record_id,atlas_id) SELECT i,i FROM ids`)
  await run(`${sequence} INSERT INTO versions(record_id,version,game_path,source) SELECT i,'1',?,'local' FROM ids`,[dir])
  const {getUpdateQueueCandidateIds}=require_('../electron/db/localQueues')
  const preview=await getLocalQueue(dbIndex.db,{mode:'update',weights:{}})
  const snapshot=await getLocalQueue(dbIndex.db,{mode:'update',weights:{},updateSnapshot:true})
  expect(snapshot.entries).toHaveLength(58)
  expect(snapshot.entries.filter(row=>row.title==='Same Name').map(row=>row.record_id)).toEqual([100,101])
  expect(snapshot.entries.every(row=>Number.isSafeInteger(row.record_id))).toBe(true)
  expect(snapshot.entries.find(row=>row.record_id===100).f95_id).toBeNull()
  expect(snapshot.entries.every(row=>Object.keys(row).sort().join(',')==='f95_id,record_id,title')).toBe(true)
  expect(snapshot.entries.slice(0,50).map(row=>String(row.record_id))).toEqual(preview.candidateKeys)
  expect(new Set(snapshot.entries.map(row=>row.record_id))).toEqual(new Set(await getUpdateQueueCandidateIds(dbIndex.db)))
})


test('Cleanup card reports actual installed deduplicated cached bytes and unknown folders, not missing Steam ownership',async()=>{
  const root=path.join(dir,'cleanup-size-fixture'),a=path.join(root,'a'),b=path.join(root,'b'),unknown=path.join(root,'unknown')
  for(const folder of [a,b,unknown])fs.mkdirSync(folder,{recursive:true})
  await run("INSERT INTO games(record_id,title,creator) VALUES(99,'Cleanup storage','QA')")
  for(const [version,folder,size,source] of [['1',a,1024,'local'],['2',a,2048,'local'],['3',b,4096,'local'],['4',unknown,0,'local'],['5',path.join(root,'missing'),999999999,'steam']])
    await run('INSERT INTO versions(record_id,version,game_path,folder_size,source) VALUES(99,?,?,?,?)',[version,folder,size,source])
  const result=await getLocalQueue(dbIndex.db,{mode:'cleanup',weights:resolveRecommendationWeights(null,'cleanup-space','cleanup'),hydrateKeys:['99']})
  expect(result.candidateKeys).toEqual(['99'])
  expect(result.cleanupStorage).toEqual({knownBytes:6144,unknownPaths:1,missingPaths:1})
  const play=await getLocalQueue(dbIndex.db,{mode:'play',weights:resolveRecommendationWeights(null,'play-backlog','play'),hydrateKeys:['99']})
  expect(play.cleanupStorage).toBeUndefined()
  expect(fs.existsSync(a)).toBe(true)
  const initial=createDiscoverySession({},true,'cleanup-space','cleanup',true)
  expect(initial.cleanupDeleteArtwork).toBe(false)
  const next=await loadDiscoveryStep({...initial,cleanupDeleteArtwork:true},async()=>({candidateKeys:['99'],games:[{record_id:99,cleanupStorage:result.cleanupStorage}],total:1}))
  expect(next.cleanupDeleteArtwork).toBe(true)
  expect(next.game.cleanupStorage).toEqual(result.cleanupStorage)
})


test('Update tag priorities include all mapped provider threads, deduplicate tags and respect an explicit override',async()=>{
  const fixtureIds=[200,202,203,204,205]
  for(const [id,title] of [[200,'Alpha neutral'],[202,'Zulu F95'],[203,'Zulu LC'],[204,'Beta duplicate'],[205,'Gamma override']]){
    await run('INSERT INTO games(record_id,title,creator) VALUES(?,?,?)',[id,title,'QA'])
    await run('INSERT INTO atlas_data(atlas_id,title,version) VALUES(?,?,?)',[id,title,'2'])
    await run('INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(?,?)',[id,id])
    await run('INSERT INTO versions(record_id,version,game_path,source) VALUES(?,?,?,?)',[id,'1',dir,'local'])
  }
  // Two explicit mappings per provider; plus one Atlas-linked thread. CSV
  // duplicates and case variants must cast only a single vote per tag.
  for(const [id,record,tags] of [[9201,202,'qa-union-fav'],[9202,202,'zz-neutral'],[9203,204,'qa-union-fav,QA_UNION_FAV'],[9204,204,'qa-union-fav,zz-neutral'],[9205,205,'qa-union-fav']]){
    await run('INSERT INTO f95_zone_data(f95_id,tags) VALUES(?,?)',[id,tags])
    await run('INSERT INTO f95_zone_mappings(record_id,f95_id) VALUES(?,?)',[record,id])
  }
  for(const [id,record,tags] of [[9301,203,'qa-union-fav'],[9302,203,'zz-neutral'],[9303,204,'qa-union-neg,qa-union-fav']]){
    await run('INSERT INTO lewdcorner_data(lc_id,tags) VALUES(?,?)',[id,tags])
    await run('INSERT INTO lewdcorner_mappings(record_id,lc_id) VALUES(?,?)',[record,id])
  }
  await run("INSERT INTO f95_zone_data(f95_id,atlas_id,tags) VALUES(9206,204,'qa-union-fav')")
  await run("INSERT INTO game_metadata_overrides(record_id,tags) VALUES(205,'qa-union-neutral')")
  const {saveTagPreference}=require_('../electron/db/tagPreferences')
  await saveTagPreference(dbIndex.db,{tag:'qa union fav',rating:5})
  await saveTagPreference(dbIndex.db,{tag:'qa union neg',rating:-5})
  const excludedKeys=(await run('SELECT record_id FROM games')).map(row=>row.record_id).filter(id=>!fixtureIds.includes(id))
  const args={mode:'update',weights:{updateTags:1},excludedKeys}
  const expected=['202','203','200','204','205']
  expect((await getLocalQueue(dbIndex.db,args)).candidateKeys).toEqual(expected)
  expect((await getLocalQueue(dbIndex.db,{...args,updateSnapshot:true})).entries.map(row=>String(row.record_id))).toEqual(expected)
})
