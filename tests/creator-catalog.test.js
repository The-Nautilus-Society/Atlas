import {expect,test} from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
const dbIndex=require('../electron/db/index')
const {getCatalogGames}=require('../electron/db/versions')
const {applyCreatorChange,hydrateCreator,readCreatorSnapshot}=require('../electron/db/creatorIdentity')
const {searchCreatorCredits,authorizeCreatorCredit}=require('../electron/db/creatorManager')
const {localCreatorRecords,creatorLibraryScope}=require('../electron/db/creatorPage')
const {saveMetadataTagRules}=require('../electron/db/metadataTagRulePreview')
const {addBlacklistEntry,removeBlacklistEntry,getBlacklistEntries}=require('../electron/db/blacklist')
const {rebuildCatalogIndex,markCatalogIndexStale}=require('../electron/db/catalogIndex')
const {getAffinityProfile}=require('../electron/db/catalogRecommendations')
const {requestRecommendationCache,readRecommendationGeneration}=require('../electron/db/catalogRecommendationCache')
const run=(sql,params=[])=>new Promise((resolve,reject)=>dbIndex.db.all(sql,params,(error,rows)=>error?reject(error):resolve(rows)))

test('confirmed creator display, alias text search, exact identity filter, sorting and legacy hides agree in index and fallback',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-creators-'))
  dbIndex.initializeDatabase(dir)
  try{
    await run("INSERT INTO atlas_data(atlas_id,title,creator) VALUES(1,'One','Zulu Studio'),(2,'Two','Beta'),(3,'Three','Zulu Studio')")
    await run("INSERT INTO steam_data(steam_id,title,developer,publisher) VALUES(20,'Four','Different Studio','Other Publisher'),(21,'Five','Beta','Zulu Studio'),(22,'Six','','Zulu Studio')")
    await rebuildCatalogIndex()
    const state=await applyCreatorChange(dbIndex.db,0,{action:'create',displayName:'Alpha Leader',observations:[
      {source:'atlas',role:'developer',subjectKey:'atlas:1',rawName:'Zulu Studio',scope:'title'},
      {source:'steam',role:'developer',subjectKey:'steam:20',rawName:'Different Studio',scope:'title'},
    ]})
    const id=state.identities[0].id
    const snapshot=await readCreatorSnapshot(dbIndex.db)
    const local=hydrateCreator(snapshot.resolver,{record_id:99,creator:'Zulu Studio',atlas_id:1,atlas_creator:'Zulu Studio'})
    expect(local.creatorAliasNames.sort()).toEqual(['Different Studio','Zulu Studio'])
    const browse=(filters={},search={})=>getCatalogGames(dir,false,{filters,search,includeTotal:true,offset:0,limit:50})
    const keys=result=>result.games.map(game=>game.catalogKey)
    for(let i=0;i<2;i++){
      const selected=await browse({creatorIdentityId:id,browseSort:'titleAsc'})
      expect(selected.total).toBe(2)
      expect(keys(selected).sort()).toEqual(['atlas:1','steam:20'])
      expect(selected.games.find(game=>game.catalogKey==='atlas:1')).toMatchObject({creator:'Zulu Studio',creatorDisplay:'Alpha Leader',creatorId:id,creatorIdentity:'creator-id:'+id})
      expect(selected.games.find(game=>game.catalogKey==='steam:20')).toMatchObject({creator:'Different Studio',creatorDisplay:'Alpha Leader'})
      expect(keys(await browse({}, {text:'Alpha Leader',fields:['creator']})).sort()).toEqual(['atlas:1','steam:20'])
      expect(keys(await browse({}, {text:'Different Studio',fields:['creator']})).sort()).toEqual(['atlas:1','steam:20'])
      expect(keys(await browse({browseSort:'creatorAsc'})).slice(0,2).sort()).toEqual(['atlas:1','steam:20'])
      await run("INSERT INTO blacklist_entries(identity_key,source,title,blacklisted_at) VALUES('creator-id:'||?,'creator','Alpha Leader',1)",[id])
      expect(keys(await browse()).includes('atlas:1')).toBe(false)
      expect(keys(await browse()).includes('steam:20')).toBe(false)
      expect(keys(await browse()).includes('atlas:3')).toBe(true)
      await run("DELETE FROM blacklist_entries WHERE identity_key='creator-id:'||?",[id])
      await run("INSERT INTO blacklist_entries(identity_key,source,title,blacklisted_at) VALUES('creator:zulu studio','creator','Zulu Studio',1)")
      expect(keys(await browse()).includes('atlas:1')).toBe(false)
      expect(keys(await browse()).includes('atlas:3')).toBe(false)
      expect(keys(await browse()).includes('steam:20')).toBe(true)
      await run("DELETE FROM blacklist_entries WHERE identity_key='creator:zulu studio'")
      if(i===0)await markCatalogIndexStale('creator fixture forces live fallback')
    }
    expect(await run('SELECT creator FROM atlas_data ORDER BY atlas_id')).toEqual([{creator:'Zulu Studio'},{creator:'Beta'},{creator:'Zulu Studio'}])
  }finally{await new Promise(resolve=>dbIndex.db.close(resolve));fs.rmSync(dir,{recursive:true,force:true})}
})

test('confirmed cross-provider identity changes Same Creator and personal affinity without matching unrelated homonyms or stale profiles',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-creator-ranking-'))
  dbIndex.initializeDatabase(dir)
  try{
    await run("INSERT INTO atlas_data(atlas_id,title,creator,tags) VALUES(1,'Seed','Studio One','Puzzle'),(2,'Homonym','Studio One','Puzzle'),(3,'Other','Someone','Puzzle')")
    await run("INSERT INTO steam_data(steam_id,title,developer) VALUES(20,'Alias','StudioOne')")
    await run("INSERT INTO games(record_id,title,creator,is_favorite,engine) VALUES(1,'Seed','Studio One',1,'QA Engine')")
    await run("UPDATE atlas_data SET engine='QA Engine' WHERE atlas_id=1")
    await saveMetadataTagRules(dbIndex.db,0,[{id:'creator-qa',tag:'qa creator rule',enabled:true,match:'all',conditions:[{field:'engine',value:'QA Engine'}]}])
    await run("INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(1,1)")
    await rebuildCatalogIndex()
    const related=mode=>getCatalogGames(dir,false,{relatedMode:mode,relatedTo:{catalogKey:'atlas:1'}})
    const keys=result=>result.games.map(game=>game.catalogKey)
    expect(keys(await related('creator'))).toContain('atlas:2')
    const before=await getAffinityProfile(dbIndex.db)
    const cache=await requestRecommendationCache(dbIndex.db)
    await cache.refreshing
    expect(await readRecommendationGeneration(dbIndex.db)).toBeGreaterThan(0)
    const state=await applyCreatorChange(dbIndex.db,0,{action:'create',displayName:'Unified Studio',observations:[
      {source:'atlas',role:'developer',subjectKey:'atlas:1',rawName:'Studio One',scope:'title'},
      {source:'steam',role:'developer',subjectKey:'steam:20',rawName:'StudioOne',scope:'title'},
    ]})
    expect(await readRecommendationGeneration(dbIndex.db)).toBe(0)
    const after=await getAffinityProfile(dbIndex.db)
    expect(after).not.toBe(before)
    expect(after.creatorWeights['creator-id:'+state.identities[0].id]).toBeGreaterThan(0)
    expect(after.tagWeights['qa creator rule']).toBeGreaterThan(0)
    expect(after.scores['steam:20']||0).toBeGreaterThan(before.scores['steam:20']||0)
    expect(keys(await related('creator'))).toEqual(['steam:20'])
    expect(keys(await related('similar'))).toContain('atlas:2')
  }finally{
    const cache=await requestRecommendationCache(dbIndex.db)
    await cache.refreshing
    await new Promise(resolve=>dbIndex.db.close(resolve));fs.rmSync(dir,{recursive:true,force:true})
  }
})

test('creator manager source access, hydration and stable hide preserve raw credits',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-creator-manager-'))
  dbIndex.initializeDatabase(dir)
  try{
    await run("INSERT INTO atlas_data(atlas_id,title,creator) VALUES(1,'Open','Studio'),(2,'Restricted','Studio')")
    await run("INSERT INTO lewdcorner_data(lc_id,atlas_id,tier) VALUES(90,2,'VIP')")
    await run("INSERT INTO steam_data(steam_id,title,developer) VALUES(20,'Store Title','Studio Name')")
    await run("INSERT INTO games(record_id,title,creator) VALUES(10,'Local','Studio')")
    const publicAccess={browse:true,plus:false}
    const credits=await searchCreatorCredits(dbIndex.db,{source:'atlas',query:'Studio'},publicAccess)
    expect(credits.map(row=>row.subjectKey)).toEqual(['atlas:1'])
    expect(await searchCreatorCredits(dbIndex.db,{source:'atlas',query:'Studio'},{browse:false,plus:true})).toEqual([])
    await expect(authorizeCreatorCredit(dbIndex.db,{...credits[0],scope:'source'},publicAccess)).rejects.toThrow('Whole-source')
    await expect(authorizeCreatorCredit(dbIndex.db,{...credits[0],subjectKey:'atlas:2',scope:'title'},publicAccess)).rejects.toThrow('unavailable')
    const state=await applyCreatorChange(dbIndex.db,0,{action:'create',displayName:'Canonical Studio',observations:[{...credits[0],scope:'title'}]},row=>authorizeCreatorCredit(dbIndex.db,row,publicAccess))
    const id=state.identities[0].id
    const raw={record_id:10,creator:'Studio',atlas_id:1,atlas_creator:'Studio'}
    expect(hydrateCreator((await readCreatorSnapshot(dbIndex.db)).resolver,raw)).toMatchObject({creator:'Studio',creatorDisplay:'Canonical Studio',creatorId:id})
    const hidden=await addBlacklistEntry({kind:'creator',creator:'Canonical Studio',creatorId:id})
    expect(hidden.identityKey).toBe('creator-id:'+id)
    await applyCreatorChange(dbIndex.db,1,{action:'rename',creatorId:id,displayName:'Renamed Studio'})
    expect(hydrateCreator((await readCreatorSnapshot(dbIndex.db)).resolver,raw)).toMatchObject({creator:'Studio',creatorDisplay:'Renamed Studio',creatorId:id})
    expect((await getBlacklistEntries()).find(row=>row.identity_key===hidden.identityKey).title).toBe('Renamed Studio')
    await expect(applyCreatorChange(dbIndex.db,2,{action:'unassign',creatorId:id,alias:state.aliases[0]})).rejects.toThrow('Unhide')
    await removeBlacklistEntry(hidden.identityKey)
    await applyCreatorChange(dbIndex.db,2,{action:'unassign',creatorId:id,alias:state.aliases[0]})
    expect((await readCreatorSnapshot(dbIndex.db)).active).toBe(false)
    expect(await run('SELECT creator FROM games')).toEqual([{creator:'Studio'}])
  }finally{await new Promise(resolve=>dbIndex.db.close(resolve));fs.rmSync(dir,{recursive:true,force:true})}
})

test('creator page separates actual installation, owned missing and accessible remote by exact same-source credit before pagination',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-creator-page-'))
  dbIndex.initializeDatabase(dir)
  try{
    await run("INSERT INTO atlas_data(atlas_id,title,creator) VALUES(1,'Installed','Studio'),(2,'Owned missing','Studio'),(3,'Remote','Studio'),(4,'Restricted','Studio'),(5,'Other creator','Studio Name')")
    await run("INSERT INTO lewdcorner_data(lc_id,atlas_id,tier) VALUES(90,4,'VIP')")
    await run("INSERT INTO games(record_id,title,creator) VALUES(10,'Installed','Studio'),(20,'Owned missing','Studio')")
    await run("INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(10,1),(20,2)")
    await run("INSERT INTO versions(record_id,version,game_path) VALUES(10,'1',?),(20,'1',?)",[dir,path.join(dir,'nonexistent')])
    await rebuildCatalogIndex()
    const target=await getCatalogGames(dir,false,{hydrateKeys:['atlas:1'],creatorProjection:true})
    const key=target.games[0].creatorIdentity
    expect(key).toBe('creator-source:'+JSON.stringify(['atlas','developer','Studio','']))
    const scope=await creatorLibraryScope(dbIndex.db,true)
    expect(await localCreatorRecords(dbIndex.db,key,scope)).toEqual({installed:[10],owned:[20]})
    const request=()=>getCatalogGames(dir,false,{filters:{creatorIdentityKey:key,creatorRemoteOnly:true,browseSort:'titleAsc'},offset:0,limit:50,includeTotal:true})
    let page=await request()
    expect(page.total).toBe(1)
    expect(page.games.map(row=>row.catalogKey)).toEqual(['atlas:3'])
    const created=await applyCreatorChange(dbIndex.db,0,{action:'create',displayName:'Confirmed Studio',observations:[
      {source:'atlas',role:'developer',subjectKey:'atlas:3',rawName:'Studio',scope:'title'},
      {source:'atlas',role:'developer',subjectKey:'atlas:4',rawName:'Studio',scope:'title'}]})
    const identityId=created.identities[0].id
    await run("UPDATE atlas_data SET engine='QA Engine' WHERE atlas_id IN (3,4)")
    await saveMetadataTagRules(dbIndex.db,0,[{id:'page-rule',tag:'qa derived',enabled:true,match:'all',conditions:[{field:'engine',value:'QA Engine'}]}])
    const confirmed=()=>getCatalogGames(dir,false,{filters:{creatorIdentityId:identityId,tags:['qa derived']},search:{text:'confirmed derived',fields:['creator','tags']},includeTotal:true})
    let active=await confirmed()
    expect(active.total).toBe(1)
    expect(active.games.map(row=>row.catalogKey)).toEqual(['atlas:3'])
    await rebuildCatalogIndex()
    active=await confirmed()
    expect(active.total).toBe(1)
    expect(active.games.map(row=>row.catalogKey)).toEqual(['atlas:3'])
    await markCatalogIndexStale('creator page fixture')
    active=await confirmed()
    expect(active.total).toBe(1)
    expect(active.games.map(row=>row.catalogKey)).toEqual(['atlas:3'])
    await applyCreatorChange(dbIndex.db,1,{action:'undo'})
    page=await request()
    expect(page.total).toBe(1)
    expect(page.games.map(row=>row.catalogKey)).toEqual(['atlas:3'])
  }finally{await new Promise(resolve=>dbIndex.db.close(resolve));fs.rmSync(dir,{recursive:true,force:true})}
})
