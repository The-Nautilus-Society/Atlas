import {expect,test} from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
const dbIndex=require('../electron/db/index')
const {creatorLibraryScope,localCreatorRecords}=require('../electron/db/creatorPage')
const {applyCreatorChange}=require('../electron/db/creatorIdentity')
const {invalidateCatalogPathValidation}=require('../electron/db/catalogLibraryScope')
const {withDbTransaction}=require('../electron/db/writeLock')
const run=(sql,params=[])=>new Promise((resolve,reject)=>dbIndex.db.all(sql,params,(error,rows)=>error?reject(error):resolve(rows)))
const key=name=>'creator-source:'+JSON.stringify(['atlas','developer',name,''])

test('creator page reuses membership for 5k local and 31k catalog titles but validates matching paths and sees edits',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-creator-cache-'))
  dbIndex.initializeDatabase(dir)
  try{
    await run("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<31000) INSERT INTO atlas_data(atlas_id,title,creator) SELECT i,'Title '||i,CASE WHEN i IN (1,2) THEN 'Studio' ELSE 'Other '||i END FROM n")
    await run("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<5000) INSERT INTO games(record_id,title,creator) SELECT i,'Title '||i,CASE WHEN i IN (1,2) THEN 'Studio' ELSE 'Other '||i END FROM n")
    await run("INSERT INTO atlas_mappings(record_id,atlas_id) SELECT record_id,record_id FROM games")
    await run("INSERT INTO versions(record_id,version,game_path) SELECT record_id,'1',? FROM games",[dir])
    let start=performance.now()
    const scope=await creatorLibraryScope(dbIndex.db,true)
    expect(await localCreatorRecords(dbIndex.db,key('Studio'),scope)).toEqual({installed:[1,2],owned:[]})
    const cold=performance.now()-start
    start=performance.now()
    const again=await creatorLibraryScope(dbIndex.db,true)
    expect(await localCreatorRecords(dbIndex.db,key('Studio'),again)).toEqual({installed:[1,2],owned:[]})
    console.info('Creator membership cold/warm ms',Math.round(cold),Math.round(performance.now()-start))
    expect(again).toBe(scope)
    await run("UPDATE versions SET game_path=? WHERE record_id=1",[path.join(dir,'missing')])
    invalidateCatalogPathValidation(dbIndex.db,1)
    expect(await localCreatorRecords(dbIndex.db,key('Studio'),await creatorLibraryScope(dbIndex.db,true))).toEqual({installed:[2],owned:[1]})
    await run("UPDATE atlas_data SET creator='New Studio' WHERE atlas_id=2")
    await run("UPDATE games SET creator='New Studio' WHERE record_id=2")
    const changed=await creatorLibraryScope(dbIndex.db,true)
    expect(changed).not.toBe(scope)
    expect(await localCreatorRecords(dbIndex.db,key('Studio'),changed)).toEqual({installed:[],owned:[1]})
    const state=await applyCreatorChange(dbIndex.db,0,{action:'create',displayName:'Confirmed',observations:[{source:'atlas',role:'developer',subjectKey:'atlas:1',rawName:'Studio',scope:'title'},{source:'atlas',role:'developer',subjectKey:'atlas:2',rawName:'New Studio',scope:'title'}]})
    const identity='creator-id:'+state.identities[0].id
    expect(await localCreatorRecords(dbIndex.db,identity,await creatorLibraryScope(dbIndex.db,true))).toEqual({installed:[2],owned:[1]})
  }finally{await new Promise(resolve=>dbIndex.db.close(resolve));fs.rmSync(dir,{recursive:true,force:true})}
})

test('creator membership never caches transient catalog names from a rolled-back transaction',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-creator-rollback-'))
  dbIndex.initializeDatabase(dir)
  try{
    await run("INSERT INTO atlas_data(atlas_id,title,creator) VALUES(1,'One','Studio')")
    await run("INSERT INTO games(record_id,title,creator) VALUES(1,'One','Studio')")
    await run("INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(1,1)")
    await creatorLibraryScope(dbIndex.db,true)
    let release,updated
    const hold=new Promise(resolve=>{release=resolve})
    const ready=new Promise(resolve=>{updated=resolve})
    const writer=withDbTransaction('creator fixture rollback',dbIndex.db,async execute=>{
      await execute("UPDATE atlas_data SET creator='Transient' WHERE atlas_id=1")
      await execute("UPDATE games SET creator='Transient' WHERE record_id=1")
      updated()
      await hold
      throw Error('rollback fixture')
    }).catch(error=>error)
    await ready
    const pending=creatorLibraryScope(dbIndex.db,true)
    // A membership read must wait until the write lock has settled; otherwise
    // SQLite total_changes can describe uncommitted writes even after rollback.
    const raced=await Promise.race([pending.then(()=>false),new Promise(resolve=>setTimeout(()=>resolve(true),150))])
    release()
    await writer
    expect(raced).toBe(true)
    const snapshot=await pending
    expect(await localCreatorRecords(dbIndex.db,key('Studio'),snapshot)).toEqual({installed:[],owned:[1]})
    expect(await localCreatorRecords(dbIndex.db,key('Transient'),await creatorLibraryScope(dbIndex.db,true))).toEqual({installed:[],owned:[]})
  }finally{await new Promise(resolve=>dbIndex.db.close(resolve));fs.rmSync(dir,{recursive:true,force:true})}
})
