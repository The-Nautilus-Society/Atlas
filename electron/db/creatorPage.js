'use strict'

const {hydrateCreator,readCreatorSnapshot}=require('./creatorIdentity')
const {catalogCreatorProjection}=require('./creatorProjection')
const {readCatalogLibraryScope,readLocalVersionScope}=require('./catalogLibraryScope')
const {withWriteLock}=require('./writeLock')
const all=(db,sql,params=[])=>new Promise((resolve,reject)=>db.all(sql,params,(error,rows)=>error?reject(error):resolve(rows||[])))
const cache=new WeakMap()

// The acquisition map and creator membership are independent of actual disk
// paths. Build once per DB revision, then validate only a creator's local IDs.
async function buildMembership(db,indexReady){
  const [scope,{resolver},rows]=await Promise.all([
    readCatalogLibraryScope(db,{validate:false,indexedAliases:indexReady}),
    readCreatorSnapshot(db),
    all(db,`SELECT g.record_id,g.title,g.creator,a.atlas_id,a.creator AS atlas_creator,a.developer AS atlas_developer,s.steam_id,s.developer AS steam_developer,
      o.gog_id,o.developer AS gog_developer FROM games g
      LEFT JOIN atlas_data a ON a.atlas_id=(SELECT MIN(atlas_id) FROM atlas_mappings WHERE record_id=g.record_id)
      LEFT JOIN steam_data s ON s.steam_id=(SELECT MIN(steam_id) FROM steam_mappings WHERE record_id=g.record_id)
      LEFT JOIN gog_data o ON o.gog_id=(SELECT MIN(gog_id) FROM gog_mappings WHERE record_id=g.record_id) ORDER BY g.title COLLATE NOCASE,g.record_id`)
  ])
  const projection=catalogCreatorProjection('k.value','NULL')
  const matching=await all(db,`SELECT k.value AS key,${projection.identity} AS identity FROM json_each(?) k ${projection.joins}`,[JSON.stringify([...scope.recordsByKey.keys()])])
  const linked=new Map()
  for(const {key,identity} of matching){
    if(!identity)continue
    for(const id of scope.recordsByKey.get(key)||[]){
      if(!linked.has(id))linked.set(id,new Set())
      linked.get(id).add(identity)
    }
  }
  const membership=new Map()
  for(const row of rows){
    const local=resolver.resolve({source:'local',rawName:row.creator,subjectKey:'local:'+row.record_id})
    const effective=hydrateCreator(resolver,row)
    const identities=local?.confirmed?[local.key]:new Set([effective.creatorIdentity,...(linked.get(row.record_id)||[])])
    for(const identity of identities){
      if(!identity)continue
      if(!membership.has(identity))membership.set(identity,[])
      membership.get(identity).push(row.record_id)
    }
  }
  return {...scope,membership}
}

// Keep the established local override precedence and verify the latest actual
// installation state (including ownership-only or missing installations).
async function localCreatorRecords(db,identity,scope){
  const ids=scope.membership.get(identity)||[]
  const {installedVersionsByRecord}=await readLocalVersionScope(db,ids)
  const installed=[],owned=[]
  for(const id of ids)(installedVersionsByRecord.has(id)?installed:owned).push(id)
  return {installed,owned}
}

// total_changes detects all application writes, data_version detects other
// connections. Read under the same cooperative lock as transactions so rolled
// back catalog edits can never populate a persistent in-memory snapshot. The
// lock covers lightweight SQL only; path checks remain outside it.
async function creatorLibraryScope(db,indexReady){
  return withWriteLock('creator.membership',async()=>{
    const [[{changes}],[{data_version}]]=await Promise.all([
      all(db,'SELECT total_changes() AS changes'),
      all(db,'PRAGMA data_version')
    ])
    const revision=`${changes}:${data_version}:${indexReady}`
    const current=cache.get(db)
    if(current?.revision===revision)return current.promise
    const entry={revision,promise:buildMembership(db,indexReady)}
    cache.set(db,entry)
    try{return await entry.promise}
    catch(error){if(cache.get(db)===entry)cache.delete(db);throw error}
  })
}
module.exports={localCreatorRecords,creatorLibraryScope}
