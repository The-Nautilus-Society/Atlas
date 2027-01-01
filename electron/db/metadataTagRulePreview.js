'use strict'

const {normalizeMetadataTagRules}=require('./metadataTagRules')
const {readCanonicalTagSnapshot,createCanonicalTagResolver,canonicalRawGameTags}=require('./canonicalTags')
const accountStore=require('../accounts/accountStore')
const hasGamesPlusAccess=()=>accountStore.hasGamesPlusAccess()

const all=(db,sql,params=[])=>new Promise((resolve,reject)=>db.all(sql,params,(error,rows)=>error?reject(error):resolve(rows||[])))

// Same local effective metadata precedence as versions.js. This query reads
// no versions, artwork, previews or file paths; rule preview/ranking uses it
// once per snapshot, not once per displayed game. LC raw tags are masked in
// SQL before evaluation when the current account lacks access.
async function readLocalRuleRows(db,ids=null) {
  if(ids&&ids.size===0)return []
  const gamesPlus=hasGamesPlusAccess()
  const restricted=`(COALESCE(dl.lc_id,l.lc_id) IS NOT NULL AND COALESCE(dl.tier,l.tier,'')<>'Free')`
  const withhold=gamesPlus?'0':restricted
  const rows=await all(db,`SELECT g.record_id,g.title,g.engine,
    COALESCE(o.status,a.status) AS status,
    COALESCE(o.category,NULLIF(a.category,''),NULLIF(s.category,''),gg.category) AS category,
    COALESCE(o.language,NULLIF(a.language,''),NULLIF(s.language,''),gg.language) AS language,
    COALESCE(o.censored,NULLIF(a.censored,''),NULLIF(s.censored,''),gg.censored) AS censored,
    CASE WHEN o.censored IS NOT NULL THEN 'local' WHEN NULLIF(a.censored,'') IS NOT NULL THEN 'atlas' END AS censoredSource,
    f.f95_id,COALESCE(sm.steam_id,s.steam_id) AS steam_id,COALESCE(gm.gog_id,gg.gog_id) AS gog_id,
    o.tags AS tag_override,a.tags AS atlas_tags,f.tags AS f95_tags,s.tags AS steam_tags,gg.tags AS gog_tags,
    CASE WHEN ${withhold} THEN NULL ELSE COALESCE(dl.tags,l.tags) END AS lc_tags,
    CASE WHEN ${withhold} THEN NULL ELSE COALESCE(dl.prefixes,l.prefixes) END AS lewdcornerPrefixes,
    CASE WHEN ${withhold} THEN 1 ELSE 0 END AS lcWithheld,
    (SELECT GROUP_CONCAT(t.tag) FROM tag_mappings tm JOIN tags t ON t.tag_id=tm.tag_id WHERE tm.record_id=g.record_id) AS local_tags
    FROM games g LEFT JOIN atlas_mappings am ON am.record_id=g.record_id LEFT JOIN atlas_data a ON am.atlas_id=a.atlas_id
    LEFT JOIN f95_zone_data f ON am.atlas_id=f.atlas_id
    LEFT JOIN lewdcorner_mappings lm ON lm.record_id=g.record_id LEFT JOIN lewdcorner_data dl ON lm.lc_id=dl.lc_id
    LEFT JOIN lewdcorner_data l ON dl.lc_id IS NULL AND am.atlas_id=l.atlas_id
    LEFT JOIN steam_mappings sm ON sm.record_id=g.record_id LEFT JOIN steam_data s ON sm.steam_id=s.steam_id OR (sm.steam_id IS NULL AND am.atlas_id=s.atlas_id)
    LEFT JOIN gog_mappings gm ON gm.record_id=g.record_id LEFT JOIN gog_data gg ON gm.gog_id=gg.gog_id OR (gm.gog_id IS NULL AND am.atlas_id=gg.atlas_id)
    LEFT JOIN game_metadata_overrides o ON o.record_id=g.record_id
    ${ids?'WHERE g.record_id IN (SELECT value FROM json_each(?))':''}
    GROUP BY g.record_id ORDER BY g.record_id`,ids?[JSON.stringify([...ids])]:[])
  return rows.map(row=>({...row,engine:row.engine==null?null:String(row.engine).replace(/''/g,"'")}))
}

// A debounced draft can change several times without metadata changing. Reuse
// only the immutable lightweight rows, never a prior draft's matches. Both
// connection-local and other-connection writes invalidate this short lease.
const previewRows=new WeakMap()
async function readPreviewRows(db,includeCatalog) {
  const [version]=await all(db,'SELECT total_changes() AS writes,(SELECT data_version FROM pragma_data_version) AS external')
  const access=hasGamesPlusAccess()
  const key=JSON.stringify([version?.writes,version?.external,access,includeCatalog])
  let entry=previewRows.get(db)
  if(!entry||entry.key!==key||entry.expires<Date.now()){
    const promise=(async()=>{
      const local=await readLocalRuleRows(db),catalog=[]
      if(includeCatalog){
        const {readRuleCatalogProjectionRows}=require('./catalogIndex')
        for await(const batch of readRuleCatalogProjectionRows())catalog.push(...batch)
      }
      return {local,catalog,access}
    })()
    entry={key,promise,expires:Date.now()+15_000}
    previewRows.set(db,entry)
    promise.catch(()=>{if(previewRows.get(db)===entry)previewRows.delete(db)})
  }
  return entry.promise
}

const emptyCounts=available=>({available,matched:0,added:0,removed:0})
const abort=signal=>{if(signal?.aborted)throw Error('Preview superseded')}
async function previewMetadataTagRules(db,expectedRevision,draft,{includeCatalog=false,signal}={}) {
  if(!Array.isArray(draft))throw Error('Invalid metadata tag rules')
  const before=await readCanonicalTagSnapshot(db)
  if(before.revision!==expectedRevision)throw Error('Tag mappings changed. Review again.')
  const rules=normalizeMetadataTagRules(draft)
  const proposed=createCanonicalTagResolver({...before,aliases:before.effectiveAliases,rules})
  const counts={local:emptyCounts(true),catalog:emptyCounts(includeCatalog)},sample=[]
  if(!before.resolver.rulesActive&&!proposed.rulesActive)return {revision:before.revision,rules,counts,sample}
  const {local,catalog,access}=await readPreviewRows(db,includeCatalog)
  abort(signal)
  const compare=(scope,title,raw,metadata)=>{
    const pre=before.resolver.projectDerived(metadata,raw),post=proposed.projectDerived(metadata,raw)
    const a=new Set(pre.map(entry=>entry.tag)),b=new Set(post.map(entry=>entry.tag))
    const added=[...b].filter(tag=>!a.has(tag)),removed=[...a].filter(tag=>!b.has(tag))
    if(post.some(entry=>entry.ruleIds?.length))counts[scope].matched++
    if(added.length)counts[scope].added++
    if(removed.length)counts[scope].removed++
    if((added.length||removed.length)&&sample.length<8)sample.push({scope,title:String(title||''),added,removed})
  }
  for(const [scope,rows] of [['local',local],['catalog',catalog]]){
    const seen=new Set()
    for(let i=0;i<rows.length;i++){
      if(i%300===0){abort(signal);await new Promise(resolve=>setImmediate(resolve))}
      const row=rows[i],identity=scope==='local'?row.record_id:row.key
      if(seen.has(identity))continue
      seen.add(identity)
      if(scope==='local')compare(scope,row.title,canonicalRawGameTags(before.resolver,row),row)
      else compare(scope,row.title,before.resolver.canonicalize(...row.sources),row.metadata)
    }
  }
  // Access or a parallel alias/rule save changed while the preview was open.
  abort(signal)
  if(access!==hasGamesPlusAccess()||(await readCanonicalTagSnapshot(db)).revision!==expectedRevision)throw Error('Metadata or tag mappings changed. Review again.')
  return {revision:before.revision,rules,counts,sample}
}

async function getMetadataTagRules(db){
  const {revision,rules=[]}=await readCanonicalTagSnapshot(db)
  return {revision,rules}
}

async function saveMetadataTagRules(db,revision,draft){
  if(!Array.isArray(draft))throw Error('Invalid metadata tag rules')
  const rules=normalizeMetadataTagRules(draft)
  const {saveCanonicalTagState}=require('./canonicalTags')
  const saved=await saveCanonicalTagState(db,revision,{rules},{ruleEdit:true})
  previewRows.delete(db)
  return {revision:saved.revision,rules:saved.rules}
}
module.exports={readLocalRuleRows,getMetadataTagRules,previewMetadataTagRules,saveMetadataTagRules}
