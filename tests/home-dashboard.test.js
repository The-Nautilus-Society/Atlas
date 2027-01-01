import {afterAll,beforeAll,expect,test,vi} from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createRequire} from 'node:module'
const require_=createRequire(import.meta.url)
const sqlite3=require_('sqlite3')
const dbIndex=require_('../electron/db')
const downloads=require_('../electron/db/downloads')
const {initializeHomeSession,getHomeActivity,periodBounds}=require_('../electron/db/homeActivity')
const {summarizeStorage,addDriveCapacity,parseMountInfo,readCatalogSummary,getHomeOverview,readHomeIncoming}=require_('../electron/db/homeOverview')
const {recordQueueEvent}=require_('../electron/db/queueEvents')
const {resolveRecommendationWeights}=require_('../electron/config/recommendationPresets')
const {rebuildCatalogIndex}=require_('../electron/db/catalogIndex')
const {addWishlistEntry}=require_('../electron/db/wishlist')
const {addBlacklistEntry}=require_('../electron/db/blacklist')
const all=(db,sql,params=[])=>new Promise((resolve,reject)=>db.all(sql,params,(err,rows)=>err?reject(err):resolve(rows||[])))
const run=(sql,params=[])=>all(dbIndex.db,sql,params)
let dir
const close=db=>new Promise(resolve=>db.close(resolve))
const event={sessionId:'12345678-1234-1234-1234-123456789abc',mode:'discovery',preset:'favorites-first',titleKey:'atlas:10'}

beforeAll(async()=>{
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-home-'))
  // Real phase-one ledger fixture, before Home adds immutable local record provenance.
  const legacy=new sqlite3.Database(path.join(dir,'data.db'))
  await all(legacy,'CREATE TABLE queue_events(session_id TEXT NOT NULL,mode TEXT NOT NULL,preset TEXT NOT NULL,title_key TEXT NOT NULL,action TEXT NOT NULL,occurred_at INTEGER NOT NULL,download_id INTEGER,PRIMARY KEY(session_id,title_key,action))')
  await all(legacy,'INSERT INTO queue_events VALUES(?,?,?,?,?,?,?)',[event.sessionId,event.mode,event.preset,'atlas:9','view',Math.floor(Date.now()/1000)-86400,null])
  await close(legacy)
  dbIndex.initializeDatabase(dir)
  await downloads.initializeDownloads()
  await initializeHomeSession(dbIndex.db)
  const separate=path.join(dir,'separate')
  fs.mkdirSync(separate)
  for(const [id,state,favorite,folder,size] of [
    [1,null,0,dir,1024**3],[2,'played',1,dir,2*1024**3],[3,null,0,separate,0],[4,null,0,path.join(dir,'missing'),5*1024**3],
  ]){
    await run('INSERT INTO games(record_id,title,creator,playstate,is_favorite) VALUES(?,?,?,?,?)',[id,'QA '+id,'QA',state,favorite])
    await run('INSERT INTO versions(record_id,version,game_path,folder_size) VALUES(?,?,?,?)',[id,'1',folder,size])
  }
  // Empty first catalog is seeded as a baseline, not fake recent arrivals.
  for(const id of [1,2,3,4,10])await run('INSERT INTO atlas_data(atlas_id,title,creator,tags) VALUES(?,?,?,?)',[id,'Catalog '+id,'QA','Adventure'])
  await run('INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(?,?)',[1,1])
  await run('INSERT INTO f95_zone_data(f95_id,atlas_id) VALUES(?,?),(?,?)',[101,1,102,1])
  await run("INSERT INTO lewdcorner_data(lc_id,atlas_id,tier) VALUES(?,?,'Free')",[201,1])
  await run('INSERT INTO updates(update_time,processed_time,md5) VALUES(?,?,?)',[1700000000,1700000001,'qa'])
  await rebuildCatalogIndex()
},30000)
afterAll(async()=>{if(dbIndex.db)await close(dbIndex.db);if(dir)fs.rmSync(dir,{recursive:true,force:true})})

test('calendar periods use local day, Monday week, month and year boundaries',()=>{
  const now=new Date(2027,0,1,15,30).getTime()
  expect(periodBounds('day',now).start).toBe(new Date(2027,0,1).getTime()/1000)
  expect(periodBounds('week',now).start).toBe(new Date(2026,11,28).getTime()/1000)
  expect(periodBounds('month',now).start).toBe(new Date(2027,0,1).getTime()/1000)
  expect(periodBounds('year',now).start).toBe(new Date(2027,0,1).getTime()/1000)
  expect(periodBounds('month',new Date(2028,1,29,12).getTime()).start).toBe(new Date(2028,1,1).getTime()/1000)
})

test('phase-one ledger survives schema upgrade, current session excludes earlier rows, state transitions and later favorite attribution are durable',async()=>{
  const existing=await run("SELECT * FROM queue_events WHERE title_key='atlas:9'")
  expect(existing).toHaveLength(1)
  expect(existing[0].record_id).toBeNull()
  expect((await getHomeActivity(dbIndex.db,'session')).queues.discovery?.view||0).toBe(0)
  await recordQueueEvent(dbIndex.db,{...event,action:'view'})
  await recordQueueEvent(dbIndex.db,{...event,action:'view'})
  await run("INSERT INTO downloads(id,title,state,created_at,updated_at) VALUES(100,'QA','queued',?,?)",[Math.floor(Date.now()/1000),Math.floor(Date.now()/1000)])
  await recordQueueEvent(dbIndex.db,{...event,action:'download_requested'},100)
  let activity=await getHomeActivity(dbIndex.db,'session')
  expect(activity.queues.discovery).toMatchObject({view:1,download_requested:1})
  expect(activity.queues.discovery.download_completed).toBeUndefined()
  await run("UPDATE downloads SET state='ready' WHERE id=100")
  await run("UPDATE downloads SET state='ready' WHERE id=100")
  await run("UPDATE downloads SET state='done',record_id=1,installed_at=? WHERE id=100",[Math.floor(Date.now()/1000)])
  await run('DELETE FROM downloads WHERE id=100')
  // Even after clearing Completed, exact installed record provenance survives.
  await run('UPDATE games SET is_favorite=1 WHERE record_id=1')
  await run('UPDATE games SET is_favorite=1 WHERE record_id=1')
  activity=await getHomeActivity(dbIndex.db,'session')
  expect(activity.queues.discovery).toMatchObject({view:1,download_requested:1,download_completed:1,installed:1,favorite_after_install:1})
  expect(activity.activity.favorite_added.count).toBe(1)
  expect(activity.activity.download_completed.count).toBe(1)
  expect(activity.activity.installed.count).toBe(1)
  // Restart in the same second creates a fresh fence, not a synthetic history.
  const reopened=new sqlite3.Database(path.join(dir,'data.db'))
  await initializeHomeSession(reopened)
  expect((await getHomeActivity(reopened,'session')).queues).toEqual({})
  expect((await getHomeActivity(reopened,'day')).queues.discovery.view).toBeGreaterThanOrEqual(1)
  await close(reopened)
})

test('stored sizes deduplicate exact/ancestor paths and unknown/unavailable disks stay explicit',async()=>{
  const rows=[
    {version_id:1,game_path:'C:\\Games\\A',folder_size:100},
    {version_id:2,game_path:'c:\\games\\a\\',folder_size:120},
    {version_id:3,game_path:'C:\\Games\\A\\sub',folder_size:30},
    {version_id:4,game_path:'D:\\B',folder_size:0},
    {version_id:5,game_path:'E:\\Missing',folder_size:200},
  ]
  const allRows=new Map([[1,rows]])
  const storage=summarizeStorage(allRows,new Map([[1,rows.slice(0,4)]]),{platform:'win32'})
  expect(storage).toMatchObject({knownBytes:120,unknownPaths:1,missingPaths:1})
  const capacity=await addDriveCapacity(storage,async root=>{
    if(root==='C:\\')return {bsize:1024n,blocks:1000n,bavail:500n}
    throw Error('unavailable')
  })
  expect(capacity.drives.find(row=>row.root==='C:\\')).toMatchObject({totalBytes:1024000,freeBytes:512000})
  expect(capacity.drives.find(row=>row.root==='D:\\')).toMatchObject({totalBytes:null,freeBytes:null})
  expect(parseMountInfo('1 0 0:1 / / rw - ext4 root rw\n2 1 0:2 / /mnt/My\\040Drive rw - ext4 disk rw')).toEqual(['/mnt/My Drive','/'])
})

test('live overview compares actual installs with independent synced source coverage, not summed titles',async()=>{
  const result=await getHomeOverview(dbIndex.db,{includeCatalog:true})
  expect(result.library).toMatchObject({owned:4,installed:3,unfinished:3,unplayed:2,versions:4})
  expect(result.storage).toMatchObject({knownBytes:2*1024**3,unknownPaths:1,missingPaths:1})
  expect(result.catalog).toMatchObject({canonical:5,mappedAtlasTitles:1,lastSync:1700000001})
  expect(result.catalog.sources.find(s=>s.label==='F95Zone')).toMatchObject({entries:2,mappings:2,linkedTitles:1})
  expect(result.catalog.sources.find(s=>s.label==='LewdCorner')).toMatchObject({entries:1,mappings:1,linkedTitles:1})
  expect((await readCatalogSummary(dbIndex.db,{ready:false})).canonical).toBeNull()
})

test('incoming ranks genuine subsequent arrivals, excludes acquired/wishlist/hidden, and labels old ID fallback',async()=>{
  const weights=resolveRecommendationWeights(null,'favorites-first')
  const before=await readHomeIncoming(dbIndex.db,weights)
  expect(before.reason).toBe('latest-ids')
  expect(before.keys).not.toContain('atlas:1')
  // Real new inserts after the baseline. Updating an old row must not create history.
  await run("UPDATE atlas_data SET title='Updated' WHERE atlas_id=2")
  for(const id of [11,12,13])await run('INSERT INTO atlas_data(atlas_id,title,creator,tags) VALUES(?,?,?,?)',[id,'Arrived '+id,'QA','Adventure'])
  await addWishlistEntry({atlas_id:12,title:'QA'})
  await addBlacklistEntry({atlas_id:13,title:'QA'})
  await rebuildCatalogIndex()
  const recent=await readHomeIncoming(dbIndex.db,weights)
  expect(recent.reason).toBe('recorded-arrivals')
  expect(recent.keys).toEqual(['atlas:11'])
  expect(recent.arrivals['atlas:11']).toBeGreaterThan(0)
  // A bounded reserve lets the renderer finish genuine rows across resizes;
  // source exclusions still apply before limit and hydration.
  for(let id=1000;id<1030;id++) await run('INSERT INTO atlas_data(atlas_id,title,creator,tags) VALUES(?,?,?,?)',[id,'Recent '+id,'QA','Adventure'])
  await rebuildCatalogIndex()
  const extended=await readHomeIncoming(dbIndex.db,weights,{},Date.now(),200,999)
  expect(extended.keys).toHaveLength(24)
  expect(new Set(extended.keys).size).toBe(24)
  expect(extended.keys).not.toContain('atlas:12')
  expect(extended.keys).not.toContain('atlas:13')
  expect((await run("SELECT * FROM home_catalog_arrivals WHERE atlas_id=2"))).toHaveLength(0)
})

test('historical external-library last-played import does not fabricate a current Home launch',async()=>{
  const {applyExternalLibraryState}=require_('../electron/scanners/externalLibrary/applyState')
  const {recordGameLaunchStarted}=require_('../electron/db/games')
  const before=(await getHomeActivity(dbIndex.db,'session')).activity.launch?.count||0
  const historical=1600000000
  const imported=await applyExternalLibraryState({recordId:1,savedVersion:'1',state:{lastPlayed:historical}})
  expect(imported.applied).toContain('lastPlayed')
  expect((await run('SELECT last_played_r FROM games WHERE record_id=1'))[0].last_played_r).toBe(historical)
  expect((await getHomeActivity(dbIndex.db,'session')).activity.launch?.count||0).toBe(before)
  await recordGameLaunchStarted(1,'1',Math.floor(Date.now()/1000),{recordActivity:true})
  expect((await getHomeActivity(dbIndex.db,'session')).activity.launch?.count).toBe(before+1)
})


test('confirmed Cleanup deletion is one queue outcome and one existing global removal, never an extra global count',async()=>{
  const deletion={sessionId:'bbbbbbbb-1234-1234-1234-123456789abc',mode:'cleanup',preset:'cleanup-space',titleKey:'local:99',action:'deleted'}
  const before=(await getHomeActivity(dbIndex.db,'session')).activity.library_removed?.count||0
  await run("INSERT INTO games(record_id,title,creator) VALUES(99,'Disposable cleanup fixture','QA')")
  await run('DELETE FROM games WHERE record_id=99')
  expect(await recordQueueEvent(dbIndex.db,deletion)).toBe(true)
  expect(await recordQueueEvent(dbIndex.db,deletion)).toBe(true)
  expect(await recordQueueEvent(dbIndex.db,{...deletion,mode:'play'})).toBe(false)
  expect(await recordQueueEvent(dbIndex.db,{...deletion,mode:'discovery',titleKey:'atlas:99'})).toBe(false)
  const activity=await getHomeActivity(dbIndex.db,'session')
  expect(activity.queues.cleanup.deleted).toBe(1)
  expect(activity.activity.library_removed.count).toBe(before+1)
  expect(activity.activity.deleted).toBeUndefined()
})
