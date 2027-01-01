import {afterAll,beforeAll,expect,test} from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createRequire} from 'node:module'
const require_=createRequire(import.meta.url)
const dbIndex=require_('../electron/db')
const {readWishlistQueue,wishlistKeysForInstalledRecord,clearInstalledWishlist}=require_('../electron/db/wishlistQueue')
const {getWishlistEntries}=require_('../electron/db/wishlist')
const downloadsDb=require_('../electron/db/downloads')
let dir
const run=(sql,params=[])=>new Promise((resolve,reject)=>dbIndex.db.all(sql,params,(err,rows)=>err?reject(err):resolve(rows||[])))
beforeAll(async()=>{
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-wishlist-queue-'))
  dbIndex.initializeDatabase(dir)
  await downloadsDb.initializeDownloads()
  for(let i=1;i<=6;i++){
    await run('INSERT INTO atlas_data(atlas_id,title,creator,version,external_ids) VALUES(?,?,?,?,?)',[i,'Sample '+i,'QA','1',i===1?JSON.stringify({steam_appid:7001}):null])
    await run('INSERT INTO f95_zone_data(f95_id,atlas_id) VALUES(?,?)',[9000+i,i])
    await run('INSERT INTO wishlist_entries(identity_key,source,atlas_id,title,creator,flagged_at) VALUES(?,?,?,?,?,?)',['atlas:'+i,'atlas',i,'Sample '+i,'QA',i])
  }
  await run("INSERT INTO wishlist_entries(identity_key,source,steam_id,title,creator,flagged_at) VALUES('steam:7001','steam',7001,'Sample 1','QA',10)")
  await run("INSERT INTO wishlist_entries(identity_key,source,lc_id,title,creator,flagged_at) VALUES('lewdcorner:888','lewdcorner',888,'Restricted','QA',11)")
  // A saved record that is owned but not physically installed remains eligible.
  for(const i of [1,2]){
    await run('INSERT INTO games(record_id,title,creator) VALUES(?,?,?)',[i,'Local '+i,'QA'])
    await run('INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(?,?)',[i,i])
    await run('INSERT INTO versions(record_id,version,game_path,source) VALUES(?,?,?,?)',[i,'1',i===1?path.join(dir,'missing'):dir,'steam'])
  }
},30000)
afterAll(async()=>{
  if(dbIndex.db)await new Promise(resolve=>dbIndex.db.close(resolve))
  if(dir)fs.rmSync(dir,{recursive:true,force:true})
})
test('Wishlist add declines an already tracked title while existing stale wishlist entries remain filtered',async()=>{
  const {addWishlistEntry}=require_('../electron/db/wishlist')
  const entries=await getWishlistEntries()
  const result=await addWishlistEntry({atlas_id:2,title:'Sample 2',source:'atlas'})
  expect(result).toMatchObject({success:false,inLibrary:true,recordId:2})
  expect(await getWishlistEntries()).toEqual(entries)
  const queue=await readWishlistQueue(dbIndex.db,{entries,blacklist:[],downloads:[],config:{BrowseBlacklist:{rules:'[]'}},canUseLc:async()=>false})
  expect(queue.map(row=>row.atlas_id)).not.toContain(2)
})

test('global saved order deduplicates external Steam alias, excludes physical installs, queued and blocked titles, and does not mutate wishlist',async()=>{
  const entries=await getWishlistEntries()
  const opts={entries,blacklist:[{atlas_id:4,identity_key:'atlas:4'}],downloads:[{catalogRef:'catalog:3'}],
    config:{BrowseBlacklist:{rules:'[]'}},canUseLc:async()=>false}
  const queue=await readWishlistQueue(dbIndex.db,opts)
  expect(queue.map(g=>g.atlas_id)).toEqual([1,6,5])
  expect(queue[0]).toMatchObject({f95_id:9001,localRecordId:1,catalog_ref:'catalog:1',hasInstalledVersion:false})
  expect(await getWishlistEntries()).toEqual(entries)
  // An active download with a different provider alias still excludes title.
  expect((await readWishlistQueue(dbIndex.db,{...opts,downloads:[{catalogRef:'catalog:steam:7001'}]})).map(g=>g.atlas_id)).not.toContain(1)
  // Success-path identity lookup covers existing linked record and all aliases.
  const keys=await wishlistKeysForInstalledRecord(dbIndex.db,entries,1)
  expect(new Set(keys)).toEqual(new Set(['steam:7001','atlas:1']))
  expect(await getWishlistEntries()).toEqual(entries)
  await run("INSERT INTO downloads(id,record_id,title,state,updated_at) VALUES(100,1,'Sample 1','queued',100)")
  for(const state of ['queued','downloading','ready','failed','canceled','done']){
    await run('UPDATE downloads SET state=?,installed_at=NULL WHERE id=100',[state])
    expect(await clearInstalledWishlist(dbIndex.db,100)).toBe(false)
    expect(await getWishlistEntries()).toEqual(entries)
  }
  await run("UPDATE downloads SET state='done',installed_at=200 WHERE id=100")
  expect(await clearInstalledWishlist(dbIndex.db,100)).toBe(true)
  expect(await clearInstalledWishlist(dbIndex.db,100)).toBe(false)
  expect((await getWishlistEntries()).map(row=>row.identity_key)).not.toContain('steam:7001')
  expect((await getWishlistEntries()).map(row=>row.identity_key)).toContain('atlas:2')
})


test('enabled derived tag exclusions apply to Wishlist without persisting tags',async()=>{
  const {getMetadataTagRules,saveMetadataTagRules}=require_('../electron/db/metadataTagRulePreview')
  await run("UPDATE atlas_data SET language='Japanese',censored='Yes' WHERE atlas_id=6")
  const rules=await getMetadataTagRules(dbIndex.db)
  const saved=await saveMetadataTagRules(dbIndex.db,rules.revision,[{id:'qa-wishlist-rule',tag:'qa derived',enabled:true,match:'all',conditions:[{field:'language',value:'Japanese'},{field:'censored',value:'Yes'}]}])
  const entries=await getWishlistEntries()
  const opts={entries,blacklist:[],downloads:[],config:{BrowseBlacklist:{rules:JSON.stringify([{kind:'tag',value:'qa derived'}])}},canUseLc:async()=>false}
  expect((await readWishlistQueue(dbIndex.db,opts)).map(game=>game.atlas_id)).not.toContain(6)
  expect(await getWishlistEntries()).toEqual(entries)
  await saveMetadataTagRules(dbIndex.db,saved.revision,[])
  expect((await readWishlistQueue(dbIndex.db,opts)).map(game=>game.atlas_id)).toContain(6)
})

test('stable hidden creator identities exclude only confirmed wishlist credits, without clearing flags or guessing homonyms',async()=>{
  const {applyCreatorChange}=require_('../electron/db/creatorIdentity')
  const {addBlacklistEntry,getBlacklistEntries,removeBlacklistEntry}=require_('../electron/db/blacklist')
  const state=await applyCreatorChange(dbIndex.db,0,{action:'create',displayName:'Confirmed QA',observations:[
    {source:'atlas',role:'developer',subjectKey:'atlas:5',rawName:'QA',scope:'title'},
    {source:'atlas',role:'developer',subjectKey:'atlas:6',rawName:'QA',scope:'title'}
  ]})
  const hidden=await addBlacklistEntry({kind:'creator',creator:'Confirmed QA',creatorId:state.identities[0].id})
  const entries=await getWishlistEntries()
  const opts={entries,blacklist:await getBlacklistEntries(),downloads:[],config:{BrowseBlacklist:{rules:'[]'}},canUseLc:async()=>false}
  const ids=(await readWishlistQueue(dbIndex.db,opts)).map(row=>row.atlas_id)
  expect(ids).toContain(3)
  expect(ids).toContain(4)
  expect(ids).not.toContain(5)
  expect(ids).not.toContain(6)
  expect(await getWishlistEntries()).toEqual(entries)
  await removeBlacklistEntry(hidden.identityKey)
  expect((await readWishlistQueue(dbIndex.db,{...opts,blacklist:[]})).map(row=>row.atlas_id)).toContain(6)
})
