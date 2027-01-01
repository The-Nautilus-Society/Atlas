'use strict'

const {hydrateCreator,readCreatorSnapshot}=require('./creatorIdentity')
const {catalogCreatorProjection}=require('./creatorProjection')
const {readCatalogLibraryScope}=require('./catalogLibraryScope')
const all=(db,sql,params=[])=>new Promise((resolve,reject)=>db.all(sql,params,(error,rows)=>error?reject(error):resolve(rows||[])))

// Read only local credit metadata before selecting hydrated title cards. The
// shared installation snapshot distinguishes owned/missing versions from
// actually installed ones, including Steam; it also handles mapped aliases.
async function localCreatorRecords(db,identity,scope){
  const {resolver}=await readCreatorSnapshot(db)
  const rows=await all(db,`SELECT g.record_id,g.title,g.creator,a.atlas_id,a.creator AS atlas_creator,a.developer AS atlas_developer,s.steam_id,s.developer AS steam_developer,
    o.gog_id,o.developer AS gog_developer FROM games g
    LEFT JOIN atlas_data a ON a.atlas_id=(SELECT MIN(atlas_id) FROM atlas_mappings WHERE record_id=g.record_id)
    LEFT JOIN steam_data s ON s.steam_id=(SELECT MIN(steam_id) FROM steam_mappings WHERE record_id=g.record_id)
    LEFT JOIN gog_data o ON o.gog_id=(SELECT MIN(gog_id) FROM gog_mappings WHERE record_id=g.record_id) ORDER BY g.title COLLATE NOCASE,g.record_id`)
  const projection=catalogCreatorProjection('k.value','NULL')
  const matching=await all(db,`SELECT k.value AS key FROM json_each(?) k ${projection.joins} WHERE ${projection.identity}=?`,[JSON.stringify([...scope.recordsByKey.keys()]),identity])
  const linked=new Set(matching.flatMap(row=>[...(scope.recordsByKey.get(row.key)||[])]))
  const installed=[],owned=[]
  for(const row of rows){
    const local=resolver.resolve({source:'local',rawName:row.creator,subjectKey:'local:'+row.record_id})
    const effective=hydrateCreator(resolver,row)
    const matches=local?.confirmed?local.key===identity:effective.creatorIdentity===identity||linked.has(row.record_id)
    if(matches)(scope.installedRecordIds.has(row.record_id)?installed:owned).push(row.record_id)
  }
  return {installed,owned}
}

async function creatorLibraryScope(db,indexReady){
  return readCatalogLibraryScope(db,{validate:true,indexedAliases:indexReady,includeUnmapped:true})
}
module.exports={localCreatorRecords,creatorLibraryScope}
