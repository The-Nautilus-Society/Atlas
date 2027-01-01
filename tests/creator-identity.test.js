import {expect,test} from 'vitest'
import sqlite3 from 'sqlite3'
const {CREATOR_IDENTITY_DDL,createCreatorResolver,readCreatorObservation,readCreatorState,readCreatorSnapshot,applyCreatorChange}=require('../electron/db/creatorIdentity')
const exec=(db,sql)=>new Promise((resolve,reject)=>db.exec(sql,error=>error?reject(error):resolve()))
const all=(db,sql)=>new Promise((resolve,reject)=>db.all(sql,(error,rows)=>error?reject(error):resolve(rows)))
const credit=(source,n,rawName,scope='title',role='developer')=>({source,role,subjectKey:source+':'+n,rawName,scope})
const resolve=(snapshot,observation)=>snapshot.resolver.resolve(observation)
async function fixture(){
  const db=new sqlite3.Database(':memory:')
  await exec(db,`CREATE TABLE games(record_id INTEGER PRIMARY KEY,title TEXT,creator TEXT,engine TEXT,UNIQUE(title,creator,engine));
    CREATE TABLE blacklist_entries(identity_key TEXT PRIMARY KEY,source TEXT);
    CREATE TABLE atlas_data(atlas_id INTEGER PRIMARY KEY,creator TEXT,developer TEXT);
    CREATE TABLE steam_data(steam_id INTEGER PRIMARY KEY,developer TEXT,publisher TEXT);
    CREATE TABLE gog_data(gog_id INTEGER PRIMARY KEY,developer TEXT,publisher TEXT);
    INSERT INTO games VALUES(1,'QA A','StudioName','Engine'),(2,'QA A','Studio Name','Engine');
    INSERT INTO atlas_data VALUES(10,'StudioName',NULL),(11,'StudioName',NULL),(12,'studioName',NULL),(13,'Unknown','Known fallback');
    INSERT INTO steam_data VALUES(20,'Studio Name','StudioName'),(21,'StudioName','Other publisher'),(22,'One, Two','Unknown');
    INSERT INTO gog_data VALUES(30,'StudioName','StudioName');
    ${CREATOR_IDENTITY_DDL.join(';')};`)
  return db
}
const close=db=>new Promise(resolve=>db.close(resolve))

test('only exact source-and-role labels are provisional; no cross-site, case, space or placeholder merges',async()=>{
  const resolver=createCreatorResolver()
  const first=resolver.resolve(credit('atlas',10,'StudioName'))
  expect(first).toMatchObject({creatorId:null,display:'StudioName',confirmed:false})
  expect(resolver.resolve(credit('atlas',11,'StudioName')).key).toBe(first.key)
  for(const other of [credit('atlas',12,'studioName'),credit('steam',20,'Studio Name'),credit('steam',21,'StudioName'),credit('steam',20,'StudioName','title','publisher'),credit('local',1,'StudioName')])
    expect(resolver.resolve(other).key).not.toBe(first.key)
  expect(resolver.resolve(credit('atlas',13,'Unknown'))).toBeNull()
  const db=await fixture()
  try{
    expect(await readCreatorObservation(db,credit('atlas',13,'Known fallback'))).toMatchObject({rawName:'Known fallback'})
    expect(await readCreatorObservation(db,credit('steam',22,'One, Two'))).toMatchObject({rawName:'One, Two'})
    expect(await readCreatorObservation(db,credit('steam',20,'StudioName','title','publisher'))).toMatchObject({rawName:'StudioName',role:'publisher'})
    expect(await readCreatorObservation(db,credit('f95',123,'StudioName'))).toBeNull()
    expect(await readCreatorObservation(db,{...credit('steam',20,'Studio Name'),subjectKey:'atlas:20'})).toBeNull()
  }finally{await close(db)}
})

test('explicit same-source bucket and homonym exception, cross-site merge and undo retain stable leader and raw title uniqueness',async()=>{
  const db=await fixture()
  try{
    const raw=await all(db,'SELECT * FROM games ORDER BY record_id')
    const first=await applyCreatorChange(db,0,{action:'create',displayName:'Studio Name',observations:[credit('atlas',10,'StudioName','source'),credit('local',1,'StudioName')]})
    const A=first.identities[0].id
    const oldSnapshot=await readCreatorSnapshot(db)
    expect(resolve(oldSnapshot,credit('atlas',11,'StudioName'))).toMatchObject({creatorId:A,display:'Studio Name'})
    expect(resolve(oldSnapshot,credit('atlas',12,'studioName')).creatorId).toBeNull()
    const second=await applyCreatorChange(db,1,{action:'create',displayName:'Different Studio',observations:[credit('atlas',11,'StudioName')]})
    const B=second.identities.find(row=>row.id!==A).id
    let snapshot=await readCreatorSnapshot(db)
    expect(resolve(snapshot,credit('atlas',10,'StudioName')).creatorId).toBe(A)
    expect(resolve(snapshot,credit('atlas',11,'StudioName')).creatorId).toBe(B)
    expect(resolve(oldSnapshot,credit('atlas',11,'StudioName')).creatorId).toBe(A)
    const third=await applyCreatorChange(db,2,{action:'create',displayName:'Steam Studio',observations:[credit('steam',20,'Studio Name','source')]})
    const C=third.identities.find(row=>row.id!==A&&row.id!==B).id
    const merged=await applyCreatorChange(db,3,{action:'merge',creatorId:A,mergeIds:[C]})
    expect(merged.identities.find(row=>row.id===C)).toMatchObject({merged_into:A,display_name:'Steam Studio'})
    snapshot=await readCreatorSnapshot(db)
    expect(resolve(snapshot,credit('steam',20,'Studio Name')).creatorId).toBe(A)
    expect(snapshot.resolver.byId(C).id).toBe(A)
    expect(resolve(snapshot,credit('atlas',11,'StudioName')).creatorId).toBe(B)
    await expect(applyCreatorChange(db,3,{action:'undo'})).rejects.toThrow('changed')
    const undone=await applyCreatorChange(db,4,{action:'undo'})
    expect(undone.identities).toEqual(third.identities)
    expect(undone.aliases).toEqual(third.aliases)
    expect(undone.canUndo).toBe(false)
    expect(resolve(await readCreatorSnapshot(db),credit('steam',20,'Studio Name')).creatorId).toBe(C)
    expect(await all(db,'SELECT * FROM games ORDER BY record_id')).toEqual(raw)
  }finally{await close(db)}
})

test('role conflict, stale source or revision and alias conflict roll back; moving exact alias is deliberate; IDs never reused',async()=>{
  const db=await fixture()
  try{
    const first=await applyCreatorChange(db,0,{action:'create',displayName:'A',observations:[credit('atlas',10,'StudioName')]})
    const A=first.identities[0].id
    const second=await applyCreatorChange(db,1,{action:'create',displayName:'B',observations:[credit('steam',20,'StudioName','title','publisher')]})
    const B=second.identities.find(row=>row.id!==A).id
    await expect(applyCreatorChange(db,2,{action:'merge',creatorId:A,mergeIds:[B]})).rejects.toThrow('roles')
    await expect(applyCreatorChange(db,2,{action:'assign',creatorId:A,observations:[credit('steam',20,'Wrong label')]})).rejects.toThrow('source changed')
    await expect(applyCreatorChange(db,2,{action:'create',displayName:'C',observations:[credit('atlas',10,'StudioName')]})).rejects.toThrow('belongs')
    expect(await readCreatorState(db)).toEqual(second)
    const third=await applyCreatorChange(db,2,{action:'create',displayName:'C',observations:[credit('gog',30,'StudioName')]})
    const C=third.identities.find(row=>row.id!==A&&row.id!==B).id
    await expect(applyCreatorChange(db,3,{action:'assign',creatorId:C,observations:[credit('atlas',10,'StudioName')]})).rejects.toThrow('belongs')
    const moved=await applyCreatorChange(db,3,{action:'move',creatorId:C,fromCreatorId:A,observations:[credit('atlas',10,'StudioName')]})
    expect(resolve(await readCreatorSnapshot(db),credit('atlas',10,'StudioName')).creatorId).toBe(C)
    const undone=await applyCreatorChange(db,moved.revision,{action:'undo'})
    expect(resolve(await readCreatorSnapshot(db),credit('atlas',10,'StudioName')).creatorId).toBe(A)
    const fourth=await applyCreatorChange(db,undone.revision,{action:'create',displayName:'D',observations:[credit('atlas',12,'studioName')]})
    const D=fourth.identities.at(-1).id
    const removed=await applyCreatorChange(db,fourth.revision,{action:'undo'})
    const fifth=await applyCreatorChange(db,removed.revision,{action:'create',displayName:'D again',observations:[credit('atlas',12,'studioName')]})
    expect(fifth.identities.at(-1).id).toBeGreaterThan(D)
    await exec(db,"UPDATE atlas_data SET creator='Changed' WHERE atlas_id=10")
    expect(resolve(await readCreatorSnapshot(db),credit('atlas',10,'Changed')).creatorId).toBeNull()
    await expect(applyCreatorChange(db,fifth.revision,{action:'assign',creatorId:A,observations:[credit('atlas',10,'StudioName')]})).rejects.toThrow('source changed')
  }finally{await close(db)}
})


test('catalog and local SQL projection matches resolver, keeps one row per key and ignores publisher fallbacks',async()=>{
  const db=await fixture()
  try{
    const first=await applyCreatorChange(db,0,{action:'create',displayName:'Canonical Studio',observations:[credit('atlas',10,'StudioName','source'),credit('steam',20,'Studio Name')]})
    const A=first.identities[0].id
    await applyCreatorChange(db,1,{action:'create',displayName:'Separate Studio',observations:[credit('atlas',11,'StudioName')]})
    await exec(db,`INSERT INTO steam_data VALUES(23,'Unknown','StudioName'),(24,'Odd'||CHAR(9)||'Name',NULL);
      CREATE TABLE fixture_catalog(key TEXT PRIMARY KEY,creator TEXT);
      INSERT INTO fixture_catalog VALUES('atlas:10','StudioName'),('atlas:11','StudioName'),('atlas:12','studioName'),('atlas:13','Unknown'),('steam:20','Studio Name'),('steam:21','StudioName'),('steam:23','StudioName'),('steam:24','Odd'||CHAR(9)||'Name'),('gog:30','StudioName'),('local:1','StudioName'),('lewdcorner:42','Unknown');`)
    const {catalogCreatorProjection}=require('../electron/db/creatorProjection')
    const projection=catalogCreatorProjection('f.key','f.creator')
    const rows=await all(db,`SELECT f.key,${projection.identity} AS identity,${projection.creatorId} AS creatorId,${projection.display} AS display FROM fixture_catalog f ${projection.joins} ORDER BY f.key`)
    expect(rows).toHaveLength(11)
    const snapshot=await readCreatorSnapshot(db)
    for(const row of rows){
      const [source,n]=row.key.split(':')
      const observed=await readCreatorObservation(db,credit(source,Number(n),''))
      const expected=observed?snapshot.resolver.resolve(observed):null
      expect(row.identity).toBe(expected?.key??null)
      expect(row.creatorId).toBe(expected?.creatorId??null)
      if(expected)expect(row.display).toBe(expected.display)
    }
    expect(rows.find(row=>row.key==='atlas:10')).toMatchObject({creatorId:A,display:'Canonical Studio'})
    expect(rows.find(row=>row.key==='steam:23')).toMatchObject({creatorId:null,identity:null,display:'StudioName'})
    const selected=await all(db,`SELECT f.key FROM fixture_catalog f ${projection.joins} WHERE ${projection.creatorId}=${A} ORDER BY f.key`)
    expect(selected.map(row=>row.key)).toEqual(['atlas:10','steam:20'])
  }finally{await close(db)}
})
