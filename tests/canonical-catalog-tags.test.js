import {expect,test} from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
const dbIndex=require('../electron/db/index')
const {getCatalogGames}=require('../electron/db/versions')
const {saveCanonicalTagState,previewCanonicalTagState,readCanonicalTagSnapshot,readTagManager}=require('../electron/db/canonicalTags')
const {getCatalogIndexStatus,rebuildCatalogIndex,queryCatalogIndex,refreshCatalogIndexForAtlasIds}=require('../electron/db/catalogIndex')
const run=(sql,params=[])=>new Promise((resolve,reject)=>dbIndex.db.all(sql,params,(error,rows)=>error?reject(error):resolve(rows)))
test('alias revision gates stale index, source precedence gives same indexed and live-fallback filters, undo keeps provider tags raw',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-canonical-'))
  dbIndex.initializeDatabase(dir)
  try{
    await run("INSERT INTO atlas_data(atlas_id,title,tags) VALUES (1,'One','Spacecraft'),(2,'Two','space ship'),(3,'Three','Spaceship'),(4,'Four','Other'),(5,'Five','BIG DERRIÈRE')")
    await run("INSERT INTO f95_zone_data(f95_id,atlas_id,tags) VALUES (101,1,'SPACE_SHIP'),(102,4,'Spacecraft')")
    await rebuildCatalogIndex()
    const proposal={aliases:[
      {source:'',alias:'spacecraft',canonical:'space ship'},
      {source:'f95',alias:'spacecraft',canonical:'aircraft'},
    ]}
    const preview=await previewCanonicalTagState(dbIndex.db,0,proposal)
    expect(preview.catalogTitles).toBe(2)
    const state=await saveCanonicalTagState(dbIndex.db,0,proposal)
    expect((await getCatalogIndexStatus()).ready).toBe(false)
    const browse=async (filters,search)=>(await getCatalogGames(dir,false,{filters,search,includeTotal:true,limit:50})).games.map(game=>game.catalogKey).sort()
    expect(await browse({tags:['space ship']})).toEqual(['atlas:1','atlas:2'])
    expect(await browse({tags:['aircraft']})).toEqual(['atlas:4'])
    expect(await browse({tags:['large buttocks']})).toEqual(['atlas:5'])
    expect(await browse({}, {text:'spacecraft',fields:['tags']})).toEqual(['atlas:1','atlas:2','atlas:4'])
    expect(await browse({excludedTags:['Space Ship']})).toEqual(['atlas:3','atlas:4','atlas:5'])
    await rebuildCatalogIndex()
    expect((await getCatalogIndexStatus()).ready).toBe(true)
    expect(await browse({tags:['space ship']})).toEqual(['atlas:1','atlas:2'])
    expect(await browse({tags:['aircraft']})).toEqual(['atlas:4'])
    expect(await browse({tags:['large buttocks']})).toEqual(['atlas:5'])
    expect(await browse({}, {text:'spacecraft',fields:['tags']})).toEqual(['atlas:1','atlas:2','atlas:4'])
    expect(await browse({excludedTags:['Space Ship']})).toEqual(['atlas:3','atlas:4','atlas:5'])
    expect((await queryCatalogIndex({filters:{tags:['spacecraft']}})).keys.sort()).toEqual(['atlas:1','atlas:2','atlas:4'])
    expect((await run("SELECT tag FROM catalog_index_tags WHERE catalog_key='atlas:1'")).map(row=>row.tag)).toEqual(['space ship'])
    await run("UPDATE atlas_data SET tags='Spacecraft, Extra' WHERE atlas_id=1")
    await refreshCatalogIndexForAtlasIds([1])
    expect(await browse({tags:['space ship','extra']})).toEqual(['atlas:1'])
    const manager=await readTagManager(dbIndex.db)
    expect(manager.entries.find(entry=>entry.tag==='space ship').catalogCount).toBe(2)
    const prior=(await readCanonicalTagSnapshot(dbIndex.db)).generation
    const renamed=await saveCanonicalTagState(dbIndex.db,state.revision,{...proposal,names:[{tag:'space ship',display:'Star Vessel'}]})
    expect((await readCanonicalTagSnapshot(dbIndex.db)).generation).toBe(prior)
    expect((await getCatalogIndexStatus()).ready).toBe(true)
    expect(await browse({tags:['Star Vessel']})).toEqual(['atlas:1','atlas:2'])
    expect(await browse({}, {text:'Star Vessel',fields:['tags']})).toEqual(['atlas:1','atlas:2'])
    await saveCanonicalTagState(dbIndex.db,renamed.revision,{})
    expect((await getCatalogIndexStatus()).ready).toBe(false)
    await rebuildCatalogIndex()
    expect(await browse({tags:['spacecraft']})).toEqual(['atlas:1','atlas:4'])
    expect(await run('SELECT tags FROM f95_zone_data WHERE f95_id=102')).toEqual([{tags:'Spacecraft'}])
  } finally {
    await new Promise(resolve=>dbIndex.db.close(resolve))
    fs.rmSync(dir,{recursive:true,force:true})
  }
})
