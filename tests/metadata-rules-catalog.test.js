import {expect,test,vi} from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
const accountStore=require('../electron/accounts/accountStore')
const access=vi.spyOn(accountStore,'hasGamesPlusAccess').mockReturnValue(false)
const dbIndex=require('../electron/db/index')
const {getCatalogGames,getGame,getGames}=require('../electron/db/versions')
const {saveCanonicalTagState,readCanonicalTagSnapshot,canonicalGameTags}=require('../electron/db/canonicalTags')
const {getCatalogIndexStatus,rebuildCatalogIndex,refreshCatalogIndexForAtlasIds,readRuleCatalogProjectionRows,readRuleCatalogMatches}=require('../electron/db/catalogIndex')
const run=(sql,params=[])=>new Promise((resolve,reject)=>dbIndex.db.all(sql,params,(error,rows)=>error?reject(error):resolve(rows)))
const heuristic={id:'jp',tag:'origin alias',enabled:true,match:'all',conditions:[{field:'language',value:'Japanese'},{field:'censored',value:'Yes'}]}
const multi={id:'multi',tag:'special metadata',enabled:true,match:'any',conditions:[{field:'engine',value:'Méga Engine'},{field:'category',value:'Étage'}]}

test('derived Browse rules match indexed and stale filters before pagination, with verified censorship and private LC scope',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-rules-catalog-'))
  dbIndex.initializeDatabase(dir)
  try{
    await run(`INSERT INTO atlas_data(atlas_id,title,language,censored,engine,tags) VALUES
      (1,'Rule match','English, JAPANESE','Yes',NULL,'raw tag'),
      (2,'Rule near miss','Japanese voice','yes',NULL,'raw tag'),
      (3,'Unverified store metadata','Japanese',NULL,NULL,'raw tag'),
      (4,'Unicode engine',NULL,NULL,?,'raw tag'),
      (7,'Hidden title','Japanese','yes',NULL,'raw hidden'),
      (8,'Public cross-list','Japanese','yes',NULL,'raw public'),
      (9,'Raw duplicate','Japanese','yes',NULL,'origin heuristic')`,['MÉGA\t  ENGINE'])
    await run("INSERT INTO steam_data(steam_id,atlas_id,title,language,censored,engine,tags) VALUES (31,3,'Store linked','Japanese','yes',NULL,'store tag'),(50,NULL,'Store alone','Japanese','yes','MÉGA ENGINE','store tag')")
    await run("INSERT INTO gog_data(gog_id,title,category,tags) VALUES (60,'List category','Other, Étage','store tag')")
    await run("INSERT INTO lewdcorner_data(lc_id,atlas_id,tier,tags,prefixes) VALUES (70,7,'VIP','restricted test','restricted prefix'),(80,8,'VIP','restricted test','restricted prefix'),(90,NULL,'Free','orphan public',NULL)")
    await run("INSERT INTO f95_zone_data(f95_id,atlas_id,tags) VALUES (81,8,'public forum tag')")
    // Force the matches beyond the first unfiltered page: rule predicates
    // must apply before both count and LIMIT, not as a post-hydration filter.
    await run("WITH RECURSIVE n(i) AS (SELECT 100 UNION ALL SELECT i+1 FROM n WHERE i<159) INSERT INTO atlas_data(atlas_id,title) SELECT i,'A neutral '||i FROM n")
    await rebuildCatalogIndex()
    const alias=await saveCanonicalTagState(dbIndex.db,0,{aliases:[{source:'local',alias:'origin alias',canonical:'origin heuristic'}],names:[{tag:'origin heuristic',display:'Japan Heuristic'}]})
    const {previewMetadataTagRules}=require('../electron/db/metadataTagRulePreview')
    const preview=await previewMetadataTagRules(dbIndex.db,alias.revision,[heuristic,multi],{includeCatalog:true})
    expect(preview.counts.catalog).toEqual({available:true,matched:6,added:5,removed:0})
    expect(preview.sample.some(row=>row.title==='Hidden title')).toBe(false)
    access.mockReturnValue(true)
    expect((await previewMetadataTagRules(dbIndex.db,alias.revision,[heuristic,multi],{includeCatalog:true})).counts.catalog).toEqual({available:true,matched:7,added:6,removed:0})
    access.mockReturnValue(false)
    const saved=await saveCanonicalTagState(dbIndex.db,alias.revision,{rules:[heuristic,multi]},{ruleEdit:true})
    expect((await getCatalogIndexStatus()).ready).toBe(false)
    const browse=async(filters={},search={})=>await getCatalogGames(dir,false,{filters:{browseSort:'titleAsc',...filters},search,limit:50,includeTotal:true})
    const keys=result=>result.games.map(game=>game.catalogKey).sort()
    const verify=async()=>{
      const includes=await browse({tags:['Japan Heuristic']})
      expect(keys(includes)).toEqual(['atlas:1','atlas:8','atlas:9'])
      expect(includes.total).toBe(3)
      expect(keys(await browse({}, {text:'origin heur',fields:['tags']}))).toEqual(['atlas:1','atlas:8','atlas:9'])
      expect(keys(await browse({tags:['special metadata']}))).toEqual(['atlas:4','gog:60','steam:50'])
      const exclusions=await getCatalogGames(dir,false,{filters:{excludedTags:['origin alias']},limit:50,offset:50,includeTotal:true})
      const all=await getCatalogGames(dir,false,{filters:{},limit:50,includeTotal:true})
      expect(exclusions.total).toBe(all.total-3)
      for(const key of keys(exclusions))expect(['atlas:1','atlas:8','atlas:9']).not.toContain(key)
      expect(includes.games.find(game=>game.catalogKey==='atlas:1').censoredSource).toBe('atlas')
      expect((await browse({tags:['special metadata']})).games.find(game=>game.catalogKey==='steam:50').censoredSource).toBeNull()
    }
    await verify() // live fallback, stale canonical generation
    const {resolver}=await readCanonicalTagSnapshot(dbIndex.db)
    const matches=await readRuleCatalogMatches(resolver,['origin heuristic'])
    expect(matches.get('origin heuristic').sort()).toEqual(['atlas:1','atlas:8','atlas:9'])
    expect(await readRuleCatalogMatches(resolver,['origin heuristic'])).toBe(matches)
    access.mockReturnValue(true)
    expect((await readRuleCatalogMatches(resolver,['origin heuristic'])).get('origin heuristic').sort()).toEqual(['atlas:1','atlas:7','atlas:8','atlas:9'])
    expect(keys(await browse({tags:['origin heuristic']}))).toEqual(['atlas:1','atlas:7','atlas:8','atlas:9'])
    access.mockReturnValue(false)
    let previewRows=[]
    for await(const batch of readRuleCatalogProjectionRows({chunkSize:10}))previewRows.push(...batch)
    expect(previewRows.some(row=>row.key==='atlas:7')).toBe(false)
    const cross=previewRows.find(row=>row.key==='atlas:8')
    expect(cross.sources).toContainEqual(['f95','public forum tag'])
    expect(cross.sources.some(([source])=>source==='lewdcorner')).toBe(false)
    const targeted=[]
    for await(const batch of readRuleCatalogProjectionRows({keys:['atlas:1','steam:50','lewdcorner:90']}))targeted.push(...batch)
    expect(targeted.map(row=>row.key)).toEqual(['atlas:1','steam:50','lewdcorner:90'])
    await rebuildCatalogIndex()
    expect((await getCatalogIndexStatus()).ready).toBe(true)
    await verify() // index + restricted hydration
    // Access flips are query-time gates: derived index keys on a title whose
    // only listing is Games+ cannot escape, and enabling access needs no rebuild.
    access.mockReturnValue(true)
    expect(keys(await browse({tags:['origin heuristic']}))).toEqual(['atlas:1','atlas:7','atlas:8','atlas:9'])
    access.mockReturnValue(false)
    expect(keys(await browse({tags:['origin heuristic']}))).toEqual(['atlas:1','atlas:8','atlas:9'])
    const raw=await run("SELECT tags FROM atlas_data WHERE atlas_id=1")
    expect(raw).toEqual([{tags:'raw tag'}])
    await run("UPDATE atlas_data SET language='English' WHERE atlas_id=1")
    expect((await readRuleCatalogMatches(resolver,['origin heuristic'])).get('origin heuristic').sort()).toEqual(['atlas:8','atlas:9'])
    await refreshCatalogIndexForAtlasIds([1])
    expect(keys(await browse({tags:['origin heuristic']}))).toEqual(['atlas:8','atlas:9'])
    await saveCanonicalTagState(dbIndex.db,saved.revision,{rules:[]},{ruleEdit:true})
    expect((await getCatalogIndexStatus()).ready).toBe(false)
    expect(keys(await browse({tags:['origin heuristic']}))).toEqual(['atlas:9']) // raw tag not erased
    await rebuildCatalogIndex()
    expect(keys(await browse({tags:['origin heuristic']}))).toEqual(['atlas:9'])
  }finally{
    await new Promise(resolve=>dbIndex.db.close(resolve))
    fs.rmSync(dir,{recursive:true,force:true})
    access.mockRestore()
  }
})

test('Library row and detail hydration verify explicit override/Atlas censorship but not Steam/GOG',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-rules-library-'))
  dbIndex.initializeDatabase(dir)
  try{
    await run("INSERT INTO games(record_id,title,creator) VALUES (1,'Atlas','QA'),(2,'Store','QA'),(3,'Manual','QA'),(4,'Override No','QA')")
    await run("INSERT INTO atlas_data(atlas_id,title,language,censored) VALUES (1,'Atlas','Japanese','yes'),(4,'Override','Japanese','yes')")
    await run('INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(1,1),(4,4)')
    await run("INSERT INTO steam_data(steam_id,title,language,censored) VALUES(20,'Store metadata','Japanese','yes')")
    await run('INSERT INTO steam_mappings(record_id,steam_id) VALUES(2,20)')
    await run("INSERT INTO game_metadata_overrides(record_id,language,censored) VALUES(3,'Japanese','yes'),(4,NULL,'no')")
    await saveCanonicalTagState(dbIndex.db,0,{rules:[heuristic]},{ruleEdit:true})
    const {resolver}=await readCanonicalTagSnapshot(dbIndex.db)
    const rows=await getGames(dir,false,0,null,{includeUninstalled:true,skipPathValidation:true})
    const sources=Object.fromEntries(rows.map(row=>[row.record_id,row.censoredSource]))
    expect(sources).toEqual({1:'atlas',2:null,3:'local',4:'local'})
    for(const row of rows){
      const detail=await getGame(row.record_id,dir,false)
      expect(detail.censoredSource).toBe(row.censoredSource)
      const hasDerived=game=>canonicalGameTags(resolver,game).some(entry=>entry.ruleIds?.includes('jp'))
      expect(hasDerived(row)).toBe([1,3].includes(row.record_id))
      expect(hasDerived(detail)).toBe(hasDerived(row))
    }
  }finally{
    await new Promise(resolve=>dbIndex.db.close(resolve))
    fs.rmSync(dir,{recursive:true,force:true})
  }
})


test('rule preview includes an accessible blacklisted title while ordinary Browse still excludes it',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-rules-blacklist-'))
  dbIndex.initializeDatabase(dir)
  try{
    await run("INSERT INTO atlas_data(atlas_id,title,language,censored) VALUES(2,'Rule local','Japanese','Yes'),(4,'Rule hidden','Japanese','Yes'),(5,'Restricted','Japanese','Yes')")
    await run("INSERT INTO f95_zone_data(f95_id,atlas_id) VALUES(42,2),(44,4)")
    await run("INSERT INTO lewdcorner_data(lc_id,atlas_id,tier) VALUES(55,5,'VIP')")
    const {addBlacklistEntry,removeBlacklistEntry,getBlacklistEntries}=require('../electron/db/blacklist')
    const {getMetadataTagRules,previewMetadataTagRules,saveMetadataTagRules}=require('../electron/db/metadataTagRulePreview')
    const hidden=await addBlacklistEntry({atlas_id:4,title:'Rule hidden',source:'atlas'})
    expect((await getBlacklistEntries()).map(row=>row.atlas_id)).toEqual([4])
    const {revision}=await getMetadataTagRules(dbIndex.db)
    const rule={...heuristic,tag:'qa metadata rule'}
    const browse=()=>getCatalogGames(dir,false,{filters:{tags:[rule.tag]},includeTotal:true,limit:20})
    const keys=result=>result.games.map(row=>row.catalogKey).sort()
    const preview=await previewMetadataTagRules(dbIndex.db,revision,[rule],{includeCatalog:true})
    expect(preview.counts.catalog).toEqual({available:true,matched:2,added:2,removed:0})
    expect((await browse()).total).toBe(0)
    const saved=await saveMetadataTagRules(dbIndex.db,revision,[rule])
    expect(keys(await browse())).toEqual(['atlas:2']) // stale-index fallback respects blacklist
    expect((await browse()).total).toBe(1)
    await rebuildCatalogIndex()
    expect(keys(await browse())).toEqual(['atlas:2'])
    expect((await browse()).total).toBe(1)
    expect((await getBlacklistEntries()).map(row=>row.atlas_id)).toEqual([4])
    expect((await removeBlacklistEntry(hidden.identityKey)).removed).toBe(true)
    expect(keys(await browse())).toEqual(['atlas:2','atlas:4'])
    expect((await browse()).total).toBe(2)
    await addBlacklistEntry({atlas_id:4,title:'Rule hidden',source:'atlas'})
    expect(keys(await browse())).toEqual(['atlas:2'])
    expect((await browse()).total).toBe(1)
    expect((await previewMetadataTagRules(dbIndex.db,saved.revision,[],{includeCatalog:true})).counts.catalog.removed).toBe(2)
  }finally{
    await new Promise(resolve=>dbIndex.db.close(resolve))
    fs.rmSync(dir,{recursive:true,force:true})
  }
})
