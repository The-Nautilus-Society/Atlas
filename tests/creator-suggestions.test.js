import {expect,test} from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
const dbIndex=require('../electron/db/index')
const {readBundledCreatorSuggestions}=require('../electron/db/creatorSuggestions')
const {authorizeCreatorCredit}=require('../electron/db/creatorManager')
const {applyCreatorChange}=require('../electron/db/creatorIdentity')
const run=(sql,params=[])=>new Promise((resolve,reject)=>dbIndex.db.all(sql,params,(error,rows)=>error?reject(error):resolve(rows)))

test('bundled spelling suggestions require exact accessible non-DLC mapping and preserve confirmed edits',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-creator-suggestions-'))
  dbIndex.initializeDatabase(dir)
  try{
    await run("INSERT INTO atlas_data(atlas_id,title,creator,external_ids) VALUES(1,'One','DrPinkCake',?),(2,'Two','HoneyTalesFactory',?),(3,'Three','MrStrangelove',?),(4,'Four','DanGames',?)",
      [JSON.stringify({steam_appid:20}),JSON.stringify({steam_appid:21,steam_dlc_appids:[21]}),JSON.stringify({steam_appid:24}),JSON.stringify({steam_appid:23})])
    await run("INSERT INTO steam_data(steam_id,title,developer) VALUES(20,'One','Dr PinkCake'),(21,'Two','Honey Tales Factory'),(22,'Three','Mr Strangelove'),(23,'Four','Dan Games'),(24,'Unrelated','Other Studio')")
    await run("INSERT INTO lewdcorner_data(lc_id,atlas_id,tier) VALUES(90,4,'VIP')")
    const read=access=>readBundledCreatorSuggestions(dbIndex.db,access,authorizeCreatorCredit)
    expect(await read({browse:false,plus:true})).toEqual([])
    const suggestions=await read({browse:true,plus:false})
    expect(suggestions.map(row=>row.displayName)).toEqual(['Dr PinkCake'])
    expect(suggestions[0].observations.map(row=>[row.subjectKey,row.scope])).toEqual([['atlas:1','title'],['steam:20','title']])
    expect((await read({browse:true,plus:true})).map(row=>row.displayName)).toEqual(['Dr PinkCake','Dan Games'])
    await applyCreatorChange(dbIndex.db,0,{action:'create',displayName:'My spelling',observations:[suggestions[0].observations[0]]})
    expect(await read({browse:true,plus:false})).toEqual([])
    expect(await run('SELECT display_name FROM creator_identities')).toEqual([{display_name:'My spelling'}])
  }finally{await new Promise(resolve=>dbIndex.db.close(resolve));fs.rmSync(dir,{recursive:true,force:true})}
})
