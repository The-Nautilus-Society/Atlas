'use strict'

const {knownName}=require('./creatorProjection')
const {readCreatorSnapshot}=require('./creatorIdentity')
const all=(db,sql,params=[])=>new Promise((resolve,reject)=>db.all(sql,params,(error,rows)=>error?reject(error):resolve(rows||[])))

// A source credit is evidence, not merely a string matching a name. Use
// trusted source rows and the same LC-only access boundary as Browse.
// Explicitly saved aliases are personal local records and remain editable.
const provider={
  local:{table:'games',id:'record_id',title:'title'},
  atlas:{table:'atlas_data',id:'atlas_id',title:'title'},
  steam:{table:'steam_data',id:'steam_id',title:'title'},
  gog:{table:'gog_data',id:'gog_id',title:'title'}
}
const name=(source,role)=>source==='atlas'?`COALESCE(${knownName('p.creator')},${knownName('p.developer')})`:knownName(source==='local'?'p.creator':'p.'+role)
const atlasOpen=`(NOT EXISTS (SELECT 1 FROM lewdcorner_data l WHERE l.atlas_id=p.atlas_id)
  OR EXISTS (SELECT 1 FROM lewdcorner_data l WHERE l.atlas_id=p.atlas_id AND l.tier='Free')
  OR EXISTS (SELECT 1 FROM f95_zone_data f WHERE f.atlas_id=p.atlas_id)
  OR EXISTS (SELECT 1 FROM steam_data s WHERE s.atlas_id=p.atlas_id)
  OR EXISTS (SELECT 1 FROM gog_data g WHERE g.atlas_id=p.atlas_id))`
const allowed=(source,access)=>source==='local'?'1=1':!access.browse?'0=1':source==='atlas'&&!access.plus?atlasOpen:'1=1'
function sourceQuery(source,role,access){
  if(!Object.hasOwn(provider,source)||!['developer','publisher'].includes(role)||role==='publisher'&&!['steam','gog'].includes(source))throw Error('Choose a valid creator source and role')
  const spec=provider[source]
  return {spec,credit:name(source,role),gate:allowed(source,access)}
}
// Group exact, accessible source credits once per list refresh. The renderer
// can filter and sort the compact labels without querying SQLite on keystrokes.
async function creatorOverview(db,source,role,access){
  const sources=source==='all'?(role==='publisher'?['steam','gog']:Object.keys(provider)):[source]
  const {resolver}=await readCreatorSnapshot(db)
  const groups=await Promise.all(sources.map(async source=>{
    const {spec,credit,gate}=sourceQuery(source,role,access)
    if(gate==='0=1')return []
    const rows=await all(db,`SELECT ${credit} AS rawName,COUNT(*) AS count FROM ${spec.table} p
      WHERE (${gate}) AND (${credit}) IS NOT NULL GROUP BY rawName COLLATE BINARY`)
    return rows.map(row=>({...row,source,role,creatorId:resolver.aliasOwner({source,role,rawName:row.rawName},'source')}))
  }))
  return groups.flat()
}
async function searchCreatorCredits(db,{source='local',role='developer',query='',mode,exact=false}={},access={}){
  if(mode==='overview')return creatorOverview(db,source,role,access)
  if(mode==='suggestions')return require('./creatorSuggestions').readBundledCreatorSuggestions(db,access,authorizeCreatorCredit)
  const {spec,credit,gate}=sourceQuery(source,role,access)
  const search=String(query).trim().slice(0,200)
  if(!search)return []
  // Selecting one overview label must not broaden its title review to other
  // similar spellings or incidental matches in titles.
  const predicate=exact===true?`(${credit})=? COLLATE BINARY`:`(INSTR(LOWER(${credit}),LOWER(?))>0 OR INSTR(LOWER(p.${spec.title}),LOWER(?))>0)`
  const rows=await all(db,`SELECT p.${spec.id} AS id,p.${spec.title} AS title,${credit} AS rawName FROM ${spec.table} p
    WHERE (${gate}) AND (${credit}) IS NOT NULL AND ${predicate}
    ORDER BY rawName COLLATE NOCASE,title COLLATE NOCASE,id LIMIT 101`,exact===true?[search]:[search,search])
  const {resolver}=await readCreatorSnapshot(db)
  return rows.slice(0,100).map(row=>{
    const entry={source,role,subjectKey:source+':'+row.id,rawName:row.rawName}
    return {...entry,title:row.title,creatorId:resolver.resolve(entry)?.creatorId||null,titleCreatorId:resolver.aliasOwner(entry,'title'),sourceCreatorId:resolver.aliasOwner(entry,'source')}
  })
}
async function authorizeCreatorCredit(db,entry,access){
  const {source,role='developer',subjectKey,rawName,scope}=entry||{}
  const {spec,credit,gate}=sourceQuery(source,role,access)
  const id=Number(String(subjectKey).slice(source.length+1))
  if(!Number.isSafeInteger(id)||id<=0||subjectKey!==source+':'+id)throw Error('Choose a known creator credit')
  const [visible]=await all(db,`SELECT 1 FROM ${spec.table} p WHERE p.${spec.id}=? AND (${gate}) AND (${credit})=?`,[id,rawName])
  if(!visible)throw Error('Creator credit unavailable. Review current sources.')
  if(scope==='source'){
    const [blocked]=await all(db,`SELECT 1 FROM ${spec.table} p WHERE (${credit})=? AND NOT (${gate}) LIMIT 1`,[rawName])
    if(blocked)throw Error('Whole-source assignment is unavailable. Choose specific visible titles instead.')
  }
}
module.exports={searchCreatorCredits,authorizeCreatorCredit}
