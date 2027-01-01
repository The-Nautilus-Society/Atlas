import {expect,test} from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const dbIndex=require('../electron/db/index')
const {searchCreatorCredits}=require('../electron/db/creatorManager')
const run=(sql,params=[])=>new Promise((resolve,reject)=>dbIndex.db.all(sql,params,(error,rows)=>error?reject(error):resolve(rows)))

test('creator overview contains every visible exact source label, counts titles and keeps source/role access boundaries',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-creator-overview-'))
  dbIndex.initializeDatabase(dir)
  try{
    await run("WITH RECURSIVE numbers(id) AS (VALUES(1) UNION ALL SELECT id+1 FROM numbers WHERE id<120) INSERT INTO atlas_data(atlas_id,title,creator) SELECT id,'Neutral '||id,'Studio '||id FROM numbers")
    await run("INSERT INTO atlas_data(atlas_id,title,creator) VALUES(121,'Second title','Studio 1'),(122,'Hidden title','Studio 1'),(123,'Hidden label','Hidden only'),(124,'Unrelated title Studio 1','Other')")
    await run("INSERT INTO lewdcorner_data(lc_id,atlas_id,tier) VALUES(1000,122,'VIP'),(1001,123,'VIP')")
    await run("INSERT INTO steam_data(steam_id,title,developer,publisher) VALUES(3,'Shop title','Shop studio','Publisher studio')")
    await run("INSERT INTO games(record_id,title,creator) VALUES(1,'Local game','Local studio')")
    const access={browse:true,plus:false}, overview={mode:'overview',role:'developer',source:'all'}
    const rows=await searchCreatorCredits(dbIndex.db,overview,access)
    expect(rows).toHaveLength(123)
    expect(rows).toContainEqual({source:'atlas',role:'developer',rawName:'Studio 1',count:2,creatorId:null})
    expect(rows.find(row=>row.rawName==='Hidden only')).toBeUndefined()
    expect(rows.map(row=>row.rawName)).toContain('Studio 120')
    expect(await searchCreatorCredits(dbIndex.db,overview,{browse:false,plus:true})).toEqual([{source:'local',role:'developer',rawName:'Local studio',count:1,creatorId:null}])
    expect(await searchCreatorCredits(dbIndex.db,{...overview,role:'publisher'},access)).toEqual([{source:'steam',role:'publisher',rawName:'Publisher studio',count:1,creatorId:null}])
    expect((await searchCreatorCredits(dbIndex.db,{source:'atlas',query:'Studio 1',exact:true},access)).map(row=>row.subjectKey)).toEqual(['atlas:1','atlas:121'])
  }finally{await new Promise(resolve=>dbIndex.db.close(resolve));fs.rmSync(dir,{recursive:true,force:true})}
})
