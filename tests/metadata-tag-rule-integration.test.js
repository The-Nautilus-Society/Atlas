import { afterAll,beforeAll,expect,test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
const require_=createRequire(import.meta.url)
const dbIndex=require_('../electron/db')
const {readCanonicalTagSnapshot,readCanonicalTagState,saveCanonicalTagState,canonicalGameTags}=require_('../electron/db/canonicalTags')
const {readLocalRuleRows,getMetadataTagRules,previewMetadataTagRules,saveMetadataTagRules}=require_('../electron/db/metadataTagRulePreview')
const {saveTagPreference}=require_('../electron/db/tagPreferences')
const {getLocalQueue}=require_('../electron/db/localQueues')
const run=(sql,params=[])=>new Promise((resolve,reject)=>dbIndex.db.all(sql,params,(err,rows)=>err?reject(err):resolve(rows||[])))
let dir
const rule={id:'qa-japanese',tag:'japanese game',enabled:true,match:'all',conditions:[{field:'language',value:'japanese'},{field:'censored',value:'yes'}]}
beforeAll(async()=>{
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-rules-'))
  dbIndex.initializeDatabase(dir)
  await run("INSERT INTO games(record_id,title,creator,engine) VALUES(1,'Z verified','QA','RenPy'),(2,'Store inferred','QA','RenPy'),(3,'Raw tag','QA','Unity'),(4,'A no rule','QA','Unity')")
  await run("INSERT INTO atlas_data(atlas_id,title,language,censored,version,tags) VALUES(11,'QA verified','Japanese','Yes','2','manual-one'),(14,'QA no rule','English','No','2','manual-two')")
  await run("INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(1,11),(4,14)")
  await run("INSERT INTO steam_data(steam_id,title,language,censored) VALUES(22,'QA store','Japanese','yes')")
  await run("INSERT INTO steam_mappings(record_id,steam_id) VALUES(2,22)")
  await run("INSERT INTO game_metadata_overrides(record_id,language,censored,tags) VALUES(3,'Japanese','yes','japanese game, manual')")
  await run("INSERT INTO versions(record_id,version,game_path,source) VALUES(1,'1',?,'local'),(4,'1',?,'local')",[dir,dir])
},30000)
afterAll(async()=>{
  if(dbIndex.db)await new Promise(resolve=>dbIndex.db.close(resolve))
  if(dir)fs.rmSync(dir,{recursive:true,force:true})
})

test('preview counts unique local titles, raw overlap is not a new tag, and preview does not write',async()=>{
  const original=await getMetadataTagRules(dbIndex.db)
  expect(original).toEqual({revision:0,rules:[]})
  const preview=await previewMetadataTagRules(dbIndex.db,0,[rule])
  expect(preview.counts.local).toEqual({available:true,matched:2,added:1,removed:0})
  expect(preview.counts.catalog).toEqual({available:false,matched:0,added:0,removed:0})
  expect(preview.sample).toEqual([{scope:'local',title:'Z verified',added:['japanese game'],removed:[]}])
  expect(await getMetadataTagRules(dbIndex.db)).toEqual(original)
  expect((await run('SELECT COUNT(*) AS n FROM canonical_tag_state'))[0].n).toBe(0)
  expect((await run('SELECT COUNT(*) AS n FROM tag_mappings'))[0].n).toBe(0)
})

test('explicit save preserves aliases, disabled/leader edits do not rebuild, and metadata changes retract only derived tags',async()=>{
  const before=await readCanonicalTagSnapshot(dbIndex.db)
  const disabled=await saveMetadataTagRules(dbIndex.db,0,[{...rule,enabled:false}])
  expect(disabled.revision).toBe(1)
  expect((await readCanonicalTagSnapshot(dbIndex.db)).generation).toBe(before.generation)
  const saved=await saveMetadataTagRules(dbIndex.db,1,[rule])
  let snapshot=await readCanonicalTagSnapshot(dbIndex.db)
  expect(snapshot.generation).not.toBe(before.generation)
  const activeGeneration=snapshot.generation
  const project=async()=>Object.fromEntries((await readLocalRuleRows(dbIndex.db)).map(row=>[row.record_id,canonicalGameTags(snapshot.resolver,row)]))
  let rows=await project()
  expect(rows[1]).toContainEqual({tag:'japanese game',display:'Japanese Game',ruleIds:['qa-japanese'],derivedOnly:true})
  expect(rows[2].map(t=>t.tag)).not.toContain('japanese game')
  expect(rows[3].find(t=>t.tag==='japanese game')).toMatchObject({ruleIds:['qa-japanese'],derivedOnly:false})
  expect(rows[4].map(t=>t.tag)).not.toContain('japanese game')
  expect((await run('SELECT tags FROM game_metadata_overrides WHERE record_id=3'))[0].tags).toBe('japanese game, manual')
  // The alias editor may submit its old schema without rules. The canonical
  // generation and applied rules survive the display-only change.
  const leader=await saveCanonicalTagState(dbIndex.db,saved.revision,{names:[{tag:'japanese game',display:'QA JP Rule'}]})
  snapshot=await readCanonicalTagSnapshot(dbIndex.db)
  expect(snapshot.generation).toBe(activeGeneration)
  expect(snapshot.rules).toMatchObject([rule])
  expect((await project())[1].find(t=>t.tag==='japanese game').display).toBe('QA JP Rule')
  await expect(saveMetadataTagRules(dbIndex.db,saved.revision,[])).rejects.toThrow(/changed/i)
  // Real Update Queue ranking uses the same local derived canonical signal.
  await saveTagPreference(dbIndex.db,{tag:'japanese game',favorite:true})
  expect((await getLocalQueue(dbIndex.db,{mode:'update',weights:{updateTags:1}})).candidateKeys).toEqual(['1','4'])
  await run("INSERT INTO game_metadata_overrides(record_id,language) VALUES(1,'English')")
  expect((await project())[1].map(t=>t.tag)).not.toContain('japanese game')
  expect((await getLocalQueue(dbIndex.db,{mode:'update',weights:{updateTags:1}})).candidateKeys).toEqual(['4','1'])
  const pending=await previewMetadataTagRules(dbIndex.db,leader.revision,[])
  expect(pending.counts.local).toEqual({available:true,matched:0,added:0,removed:0}) // raw duplicate survives; 1 no longer qualifies
  await saveMetadataTagRules(dbIndex.db,leader.revision,[])
  snapshot=await readCanonicalTagSnapshot(dbIndex.db)
  rows=await project()
  expect(rows[3].find(t=>t.tag==='japanese game')).toMatchObject({display:'QA JP Rule'})
  expect(rows[3].find(t=>t.tag==='japanese game').ruleIds).toBeUndefined()
  expect((await readCanonicalTagState(dbIndex.db)).names).toEqual([{tag:'japanese game',display:'QA JP Rule'}])
})

// The local revision lease must not leave a cached score window stale when
// actual derived metadata changes, nor rebuild for irrelevant/no-match edits.
test('only meaningful local derived changes refresh a recommendation generation',async()=>{
  const {requestRecommendationCache}=require_('../electron/db/catalogRecommendationCache')
  const {rebuildCatalogIndex}=require_('../electron/db/catalogIndex')
  const {updateGame}=require_('../electron/db/games')
  await saveMetadataTagRules(dbIndex.db,(await getMetadataTagRules(dbIndex.db)).revision,[rule])
  await rebuildCatalogIndex()
  let cache=await requestRecommendationCache(dbIndex.db)
  await cache.refreshing
  cache=await requestRecommendationCache(dbIndex.db)
  const first=cache.generation
  expect(first).toBeGreaterThan(0)
  await updateGame({record_id:1,language:'French'}) // English -> French: neither matches
  cache=await requestRecommendationCache(dbIndex.db)
  await cache.refreshing
  expect((await requestRecommendationCache(dbIndex.db)).generation).toBe(first)
  await updateGame({record_id:1,language:'Japanese'})
  cache=await requestRecommendationCache(dbIndex.db)
  await cache.refreshing
  expect((await requestRecommendationCache(dbIndex.db)).generation).toBeGreaterThan(first)
})

// A local owned record is not itself authority to derive tags from restricted
// source metadata. A public cross-list may still supply public metadata.
test('local Games+ only title cannot derive protected metadata while public cross-list can',async()=>{
  await run("INSERT INTO games(record_id,title,creator) VALUES(5,'Restricted local','QA'),(6,'Public local','QA')")
  await run("INSERT INTO atlas_data(atlas_id,title,language,censored) VALUES(15,'QA protected','Japanese','yes'),(16,'QA public','Japanese','yes')")
  await run('INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(5,15),(6,16)')
  await run("INSERT INTO lewdcorner_data(lc_id,atlas_id,tier,tags) VALUES(151,15,'VIP','protected tag'),(161,16,'VIP','protected tag')")
  await run("INSERT INTO f95_zone_data(f95_id,atlas_id,tags) VALUES(162,16,'public tag')")
  const {resolver}=await readCanonicalTagSnapshot(dbIndex.db)
  const rows=await readLocalRuleRows(dbIndex.db,new Set([5,6]))
  expect(rows.every(row=>row.lcWithheld&&row.lc_tags===null)).toBe(true)
  expect(canonicalGameTags(resolver,rows[0]).some(entry=>entry.ruleIds?.length)).toBe(false)
  expect(canonicalGameTags(resolver,rows[1]).some(entry=>entry.ruleIds?.length)).toBe(true)
  const current=await getMetadataTagRules(dbIndex.db)
  expect((await previewMetadataTagRules(dbIndex.db,current.revision,[rule])).counts.local.matched).toBe(3)
})
