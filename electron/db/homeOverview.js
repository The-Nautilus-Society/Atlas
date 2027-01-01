'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const {readLocalVersionScope,readCatalogLibraryScope} = require('./catalogLibraryScope')
const {effectiveTitlePlaystate} = require('./playstates')
const {getCatalogIndexStatus,queryCatalogIndex,parseDateToMs} = require('./catalogIndex')
const {getAffinityProfile} = require('./catalogRecommendations')
const {readRecommendationGeneration} = require('./catalogRecommendationCache')

const all = (db,sql,params=[]) => new Promise((resolve,reject)=>
  db.all(sql,params,(err,rows)=>err?reject(err):resolve(rows||[])))
const one = async (db,sql,params=[]) => (await all(db,sql,params))[0] || {}
const numeric = n => Number.isFinite(Number(n)) ? Math.max(0,Number(n)) : 0
const pathApi = platform => platform==='win32'?path.win32:path.posix
const normalizePath = (value,platform) => {
  const api=pathApi(platform), normalized=api.normalize(value)
  const trimmed=normalized===api.parse(normalized).root?normalized:normalized.replace(/[\\/]+$/,'')
  return platform==='win32'?trimmed.toLowerCase():trimmed
}

// Native Linux mount points, macOS /Volumes, Windows drive/UNC roots.
// Do not recursively enumerate any directory.
function parseMountInfo(text) {
  return String(text).split('\n').map(line=>line.split(' ')[4]).filter(Boolean)
    .map(value=>value.replace(/\\([0-7]{3})/g,(_,oct)=>String.fromCharCode(parseInt(oct,8))))
    .sort((a,b)=>b.length-a.length)
}
function volumeForPath(value,platform,mounts=[]) {
  if(platform==='win32') return path.win32.parse(value).root.toUpperCase()
  if(platform==='darwin') return /^\/Volumes\/[^/]+/.exec(value)?.[0] || '/'
  return mounts.find(mount=>mount==='/' || value===mount || value.startsWith(mount+'/')) || '/'
}

// Same/ancestor folder bytes are not additive. Missing size is a lower-bound
// gap, not a known zero-byte install. Count registered missing paths separately.
function summarizeStorage(versionsByRecord,installedByRecord,{platform=process.platform,mounts=[]}={}) {
  const paths=new Map(),missing=new Set(),installedIds=new Set()
  for(const [id,rows] of installedByRecord) for(const row of rows) {
    if(!row.game_path) continue
    const key=normalizePath(row.game_path,platform)
    paths.set(key,Math.max(paths.get(key)||0,numeric(row.folder_size)))
    installedIds.add(id+':'+row.version_id)
  }
  for(const [id,rows] of versionsByRecord) for(const row of rows)
    if(row.game_path&&!installedIds.has(id+':'+row.version_id)) missing.add(normalizePath(row.game_path,platform))
  const drives=new Map(),api=pathApi(platform)
  const driveFor=folder=>{
    const root=volumeForPath(folder,platform,mounts)
    if(!drives.has(root)) drives.set(root,{root,knownBytes:0,knownPaths:0,unknownPaths:0,missingPaths:0})
    return drives.get(root)
  }
  for(const [folder,bytes] of paths) {
    const drive=driveFor(folder)
    if(bytes>0) {
      drive.knownPaths++
      let parent=api.dirname(folder),covered=false
      while(parent!==folder) {
        if((paths.get(parent)||0)>0&&volumeForPath(parent,platform,mounts)===drive.root){covered=true;break}
        const next=api.dirname(parent)
        if(next===parent)break
        parent=next
      }
      if(!covered)drive.knownBytes+=bytes
    } else drive.unknownPaths++
  }
  for(const folder of missing) if(!paths.has(folder))driveFor(folder).missingPaths++
  const result=[...drives.values()].sort((a,b)=>b.knownBytes-a.knownBytes||a.root.localeCompare(b.root))
  return {knownBytes:result.reduce((sum,row)=>sum+row.knownBytes,0),unknownPaths:result.reduce((sum,row)=>sum+row.unknownPaths,0),
    missingPaths:result.reduce((sum,row)=>sum+row.missingPaths,0),drives:result}
}

// One statfs per volume, not per version. Slow or unavailable volumes remain
// explicitly unknown rather than blocking the whole dashboard.
async function addDriveCapacity(storage,statfs=fs.statfs) {
  const drives=await Promise.all(storage.drives.map(async drive=>{
    // A mount absent from the mount table might now be just an empty folder on
    // another disk, so do not claim drive capacity from missing paths alone.
    if(!drive.knownPaths&&!drive.unknownPaths)return {...drive,totalBytes:null,freeBytes:null}
    let timer
    try{
      const info=await Promise.race([statfs(drive.root,{bigint:true}),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1800)})])
      if(!info||!info.bsize)return {...drive,totalBytes:null,freeBytes:null}
      return {...drive,totalBytes:Number(info.blocks)*Number(info.bsize),freeBytes:Number(info.bavail)*Number(info.bsize)}
    }catch{return {...drive,totalBytes:null,freeBytes:null}}
    finally{clearTimeout(timer)}
  }))
  return {...storage,drives}
}

// Multiple forum links can point at one canonical AtlasDB title. Count source
// rows and mappings separately, never sum them as unique public games.
async function readCatalogSummary(db,status) {
  const index=status||await getCatalogIndexStatus({readOnly:true})
  const [atlas,f95,lc,sync,mapped]=await Promise.all([
    one(db,"SELECT COUNT(*) AS entries,SUM(CASE WHEN removed_from_server=1 THEN 1 ELSE 0 END) AS retainedRemoved,MAX(last_record_update) AS updated FROM atlas_data"),
    one(db,"SELECT COUNT(*) AS entries,COUNT(DISTINCT CASE WHEN a.atlas_id IS NOT NULL THEN f.atlas_id END) AS linkedTitles,COUNT(CASE WHEN a.atlas_id IS NOT NULL THEN 1 END) AS mappings,MAX(f.last_record_update) AS updated FROM f95_zone_data f LEFT JOIN atlas_data a ON a.atlas_id=f.atlas_id"),
    one(db,"SELECT COUNT(*) AS entries,COUNT(DISTINCT CASE WHEN a.atlas_id IS NOT NULL THEN l.atlas_id END) AS linkedTitles,COUNT(CASE WHEN a.atlas_id IS NOT NULL THEN 1 END) AS mappings,MAX(l.last_record_update) AS updated FROM lewdcorner_data l LEFT JOIN atlas_data a ON a.atlas_id=l.atlas_id"),
    one(db,"SELECT MAX(processed_time) AS lastSync,MAX(update_time) AS lastPackage FROM updates"),
    one(db,"SELECT COUNT(DISTINCT m.atlas_id) AS linkedTitles FROM (SELECT atlas_id,record_id FROM atlas_mappings UNION SELECT f.atlas_id,fm.record_id FROM f95_zone_mappings fm JOIN f95_zone_data f ON f.f95_id=fm.f95_id UNION SELECT l.atlas_id,lm.record_id FROM lewdcorner_mappings lm JOIN lewdcorner_data l ON l.lc_id=lm.lc_id) m JOIN games g ON g.record_id=m.record_id JOIN atlas_data a ON a.atlas_id=m.atlas_id"),
  ])
  const source=(row,label)=>({label,entries:row.entries??null,mappings:row.mappings??null,linkedTitles:row.linkedTitles??null,updated:parseDateToMs(row.updated)||null})
  return {canonical:index.ready?index.rowCount:null,indexReady:index.ready,indexBuiltAt:index.builtAt,
    lastSync:sync.lastSync??null,lastPackage:sync.lastPackage??null,mappedAtlasTitles:mapped.linkedTitles??null,
    sources:[{...source(atlas,'AtlasDB'),retainedRemoved:numeric(atlas.retainedRemoved)},source(f95,'F95Zone'),source(lc,'LewdCorner')]}
}

async function getHomeOverview(db,{includeCatalog=false}={}) {
  const [games,counts,catalog,mountinfo]=await Promise.all([
    all(db,'SELECT record_id,playstate,is_favorite,total_playtime,last_played_r FROM games'),
    one(db,"SELECT (SELECT COUNT(*) FROM wishlist_entries) AS wishlist,(SELECT COUNT(*) FROM blacklist_entries WHERE identity_key NOT LIKE 'creator:%') AS blacklisted,(SELECT COUNT(*) FROM blacklist_entries WHERE identity_key LIKE 'creator:%') AS hiddenCreators"),
    includeCatalog?readCatalogSummary(db).catch(err=>({error:err.message})):Promise.resolve(null),
    process.platform==='linux'?fs.readFile('/proc/self/mountinfo','utf8').catch(()=> ''):Promise.resolve(''),
  ])
  const {versionsByRecord,installedVersionsByRecord}=await readLocalVersionScope(db,games.map(row=>row.record_id),true)
  let unfinished=0,unplayed=0,finished=0,favorites=0,playtime=0
  for(const game of games){
    const versions=versionsByRecord.get(game.record_id)||[]
    const state=effectiveTitlePlaystate(game.playstate,versions)
    const minutes=Math.max(numeric(game.total_playtime),versions.reduce((sum,v)=>sum+numeric(v.version_playtime),0))
    playtime+=minutes
    if(game.is_favorite)favorites++
    if(state==='finished')finished++
    if(!installedVersionsByRecord.has(game.record_id))continue
    if(state!=='finished'&&state!=='dropped')unfinished++
    if(!minutes&&!numeric(game.last_played_r)&&!versions.some(v=>numeric(v.last_played))&&!['played','finished','dropped','on_hold'].includes(state))unplayed++
  }
  const storage=await addDriveCapacity(summarizeStorage(versionsByRecord,installedVersionsByRecord,{mounts:parseMountInfo(mountinfo)}))
  return {library:{owned:games.length,installed:installedVersionsByRecord.size,unfinished,unplayed,finished,favorites,playtime,
    versions:[...versionsByRecord.values()].reduce((sum,rows)=>sum+rows.length,0),...counts},catalog,storage}
}

// Rank only the recent pool. Existing catalog IDs are an honest fallback,
// not proof of first arrival dates before activity recording was introduced.
async function readHomeIncoming(db,weights,filters={},now=Date.now(),poolLimit=200,limit=12) {
  const status=await getCatalogIndexStatus({readOnly:true})
  if(!status.ready)return {keys:[],reason:'index-not-ready'}
  const since=Math.floor(now/1000)-30*86400
  const recent=await all(db,"SELECT ci.catalog_key,ha.arrived_at FROM home_catalog_arrivals ha JOIN catalog_index ci ON ci.atlas_id=ha.atlas_id JOIN atlas_data a ON a.atlas_id=ha.atlas_id WHERE ha.arrived_at>=? AND COALESCE(a.removed_from_server,0)=0 ORDER BY ha.arrived_at DESC,ha.atlas_id DESC LIMIT ?",[since,poolLimit])
  const candidates=recent.length?recent:await all(db,"SELECT ci.catalog_key FROM catalog_index ci JOIN atlas_data a ON a.atlas_id=ci.atlas_id WHERE COALESCE(a.removed_from_server,0)=0 ORDER BY ci.atlas_id DESC LIMIT ?",[poolLimit])
  const reason=recent.length?'recorded-arrivals':'latest-ids'
  if(!candidates.length)return {keys:[],reason,poolSize:0}
  const scope=await readCatalogLibraryScope(db,{validate:false,indexedAliases:true,excludeWishlist:true})
  const generation=await readRecommendationGeneration(db,weights)
  const ranking=generation?{mode:'cached',generation}:await getAffinityProfile(db,false,weights)
  const {keys}=await queryCatalogIndex({filters:{...filters,installState:'discovery',browseSort:'recommended'},
    scope,ranking,candidateKeys:candidates.map(row=>row.catalog_key),limit:Math.min(24, Math.max(1, Math.floor(Number(limit)||12)))})
  return {keys,reason,poolSize:candidates.length,arrivals:Object.fromEntries(recent.filter(row=>keys.includes(row.catalog_key)).map(row=>[row.catalog_key,row.arrived_at]))}
}
module.exports={parseMountInfo,volumeForPath,summarizeStorage,addDriveCapacity,readCatalogSummary,getHomeOverview,readHomeIncoming}
