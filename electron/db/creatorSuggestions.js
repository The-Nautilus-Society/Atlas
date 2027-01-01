'use strict'

const {extractSteamAppIds}=require('./catalogIndex')
const {readCreatorSnapshot}=require('./creatorIdentity')
const {knownName}=require('./creatorProjection')
const all=(db,sql,params=[])=>new Promise((resolve,reject)=>db.all(sql,params,(error,rows)=>error?reject(error):resolve(rows||[])))

// Bundled, conservative spelling variants observed on directly mapped
// storefront titles. No personal title IDs/counts, fuzzy matches, co-credits,
// or inferred developer/publisher identity. The local relationship must
// still be verified before a suggestion can be explicitly reviewed.
const DEFAULTS=Object.freeze([
  ['DrPinkCake','Dr PinkCake'],
  ['HoneyTalesFactory','Honey Tales Factory'],
  ['MrStrangelove','Mr Strangelove'],
  ['NaughtyGames','Naughty Games'],
  ['TheGreys','The Greys'],
  ['DanGames','Dan Games'],
  ['Ghosthug Games','Ghost Hug Games'],
  ['GloomyWasher','Gloomy Washer'],
  ['TowerBoyGames','TowerBoy Games'],
  ['VirtuousDevelopment','Virtuous Development']
])

// Recheck the live direct non-DLC mapping and both source credits. Do not
// override any existing confirmation, even when the spelling looks similar.
async function readBundledCreatorSuggestions(db,access,authorize){
  if(!access.browse)return []
  const {resolver}=await readCreatorSnapshot(db)
  const defaults=new Map(DEFAULTS)
  const atlasName=`COALESCE(${knownName('creator')},${knownName('developer')})`
  const atlas=await all(db,`SELECT atlas_id,title,external_ids,${atlasName} AS rawName FROM atlas_data
    WHERE ${atlasName} IN (SELECT value FROM json_each(?)) ORDER BY atlas_id`,[JSON.stringify([...defaults.keys()])])
  const steam=await all(db,`SELECT steam_id,title,${knownName('developer')} AS rawName FROM steam_data
    WHERE ${knownName('developer')} IN (SELECT value FROM json_each(?))`,[JSON.stringify([...defaults.values()])])
  const steamById=new Map(steam.map(row=>[Number(row.steam_id),row]))
  const result=[]
  for(const a of atlas){
    const displayName=defaults.get(a.rawName)
    if(result.some(row=>row.displayName===displayName))continue
    for(const {appid,isDlc} of extractSteamAppIds(a.external_ids)){
      const s=steamById.get(Number(appid))
      if(isDlc||s?.rawName!==displayName)continue
      const observations=[
        {source:'atlas',role:'developer',subjectKey:'atlas:'+a.atlas_id,rawName:a.rawName,title:a.title,scope:'title'},
        {source:'steam',role:'developer',subjectKey:'steam:'+s.steam_id,rawName:s.rawName,title:s.title,scope:'title'}
      ]
      if(observations.some(row=>resolver.resolve(row)?.confirmed))continue
      try{for(const row of observations)await authorize(db,row,access)}
      catch{continue}
      result.push({displayName,observations,mappingEvidence:'Direct non-DLC Atlas-to-Steam title mapping'})
      break
    }
  }
  return result
}
module.exports={readBundledCreatorSuggestions}
