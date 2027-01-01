'use strict'

const fs=require('fs')
const { withTransaction } = require('./writeLock')
const { safeModUrl, modThreadUrl, discoveredModUrl } = require('../downloads/modListingUrl')
const { compareVersionStrings } = require('../utils/versionCompare')
const {readLocalVersionScope}=require('./catalogLibraryScope')

// A version rowid is not stable across VACUUM or replacement. The token maps
// to the concrete registered title/version; identity changes invalidate only
// that installation's tracking. A no-op metadata refresh preserves the token.
const clearVersion = (row) => `DELETE FROM version_mods WHERE installation_key IN (SELECT installation_key FROM mod_version_keys WHERE record_id=${row}.record_id AND version=${row}.version); DELETE FROM mod_version_keys WHERE record_id=${row}.record_id AND version=${row}.version;`
const newVersion = `INSERT INTO mod_version_keys(record_id,version,installation_key) SELECT NEW.record_id,NEW.version,lower(hex(randomblob(16))) WHERE NEW.record_id IS NOT NULL AND NEW.version IS NOT NULL;`
const MOD_SCHEMA = [
  'CREATE TABLE IF NOT EXISTS mods(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,type TEXT NOT NULL,url TEXT,source_key TEXT UNIQUE)',
  'CREATE TABLE IF NOT EXISTS title_mods(record_id INTEGER NOT NULL,mod_id INTEGER NOT NULL,PRIMARY KEY(record_id,mod_id))',
  'CREATE TABLE IF NOT EXISTS title_mod_urls(record_id INTEGER NOT NULL,mod_id INTEGER NOT NULL,url TEXT NOT NULL,PRIMARY KEY(record_id,mod_id))',
  'CREATE TRIGGER IF NOT EXISTS mod_title_url_detach AFTER DELETE ON title_mods BEGIN DELETE FROM title_mod_urls WHERE record_id=OLD.record_id AND mod_id=OLD.mod_id; END',
  'CREATE TABLE IF NOT EXISTS mod_version_keys(record_id INTEGER NOT NULL,version TEXT NOT NULL,installation_key TEXT NOT NULL UNIQUE,PRIMARY KEY(record_id,version))',
  'CREATE TABLE IF NOT EXISTS version_mods(installation_key TEXT NOT NULL,mod_id INTEGER NOT NULL,mod_version TEXT NOT NULL DEFAULT \'\',notes TEXT NOT NULL DEFAULT \'\',updated_at INTEGER NOT NULL,PRIMARY KEY(installation_key,mod_id))',
  'CREATE TABLE IF NOT EXISTS f95_mod_listings(f95_id TEXT NOT NULL,mod_id INTEGER NOT NULL,advertised_version TEXT NOT NULL DEFAULT \'\',fetched_at INTEGER NOT NULL,PRIMARY KEY(f95_id,mod_id))',
  // One refreshed set per source/title and stable catalog ID. Existing
  // source_key URLs remain readable until a successful new observation.
  'CREATE TABLE IF NOT EXISTS f95_mod_listing_urls(f95_id TEXT NOT NULL,mod_id INTEGER NOT NULL,urls TEXT NOT NULL,PRIMARY KEY(f95_id,mod_id))',
  // INSERT also handles REPLACE even when SQLite implicit delete triggers are disabled.
  `CREATE TRIGGER IF NOT EXISTS mod_version_insert AFTER INSERT ON versions BEGIN ${clearVersion('NEW')} ${newVersion} END`,
  `CREATE TRIGGER IF NOT EXISTS mod_version_delete AFTER DELETE ON versions BEGIN ${clearVersion('OLD')} END`,
  `CREATE TRIGGER IF NOT EXISTS mod_version_change AFTER UPDATE OF record_id,version,game_path ON versions WHEN OLD.record_id IS NOT NEW.record_id OR OLD.version IS NOT NEW.version OR OLD.game_path IS NOT NEW.game_path BEGIN ${clearVersion('OLD')} ${clearVersion('NEW')} ${newVersion} END`,
  `CREATE TRIGGER IF NOT EXISTS mod_title_delete AFTER DELETE ON games BEGIN DELETE FROM title_mods WHERE record_id=OLD.record_id; DELETE FROM version_mods WHERE installation_key IN (SELECT installation_key FROM mod_version_keys WHERE record_id=OLD.record_id); DELETE FROM mod_version_keys WHERE record_id=OLD.record_id; END`,
  'CREATE TRIGGER IF NOT EXISTS mod_title_url_delete AFTER DELETE ON games BEGIN DELETE FROM title_mod_urls WHERE record_id=OLD.record_id; END',
  'INSERT OR IGNORE INTO mod_version_keys(record_id,version,installation_key) SELECT record_id,version,lower(hex(randomblob(16))) FROM versions WHERE record_id IS NOT NULL AND version IS NOT NULL',
]
const all = (db,sql,params=[]) => new Promise((resolve,reject)=>db.all(sql,params,(err,rows)=>err?reject(err):resolve(rows||[])))
const run = (db,sql,params=[]) => new Promise((resolve,reject)=>db.run(sql,params,function(err){err?reject(err):resolve({changes:this.changes,id:this.lastID})}))
const one = async (db,sql,params=[]) => (await all(db,sql,params))[0] || null
const listModCatalog=db=>all(db,'SELECT id,name,type,url FROM mods ORDER BY lower(name),id')
const validId = id => Number.isSafeInteger(Number(id)) && Number(id)>0
const text = (value,max) => typeof value==='string' ? value.trim().slice(0,max) : ''
// The general Steam launch reader can treat an owned version with a saved
// folder as runnable. Tracking a mod is stricter: both the concrete game
// path and any recorded executable must exist, just as physical library
// installation validation requires. Never trust a renderer or launch hint.
function hasActualInstallation(row) {
  try { return Boolean(row?.game_path && fs.existsSync(row.game_path) && (!row.exec_path || fs.existsSync(row.exec_path))) }
  catch { return false }
}
const assertRecord = async (db,recordId) => {
  if (!validId(recordId) || !await one(db,'SELECT 1 FROM games WHERE record_id=?',[recordId])) throw new Error('Title not found')
}

// Discoveries are scoped by the title's real local provider mappings, not a
// renderer-supplied thread ID. A shared mod can be listed by several games.
const THREAD_SCOPE = `SELECT CAST(f95_id AS TEXT) FROM f95_zone_mappings WHERE record_id=? AND f95_id>0 UNION SELECT CAST(f.f95_id AS TEXT) FROM atlas_mappings m JOIN f95_zone_data f ON f.atlas_id=m.atlas_id WHERE m.record_id=? AND f.f95_id>0`
const scopedMods = async (db,recordId) => {
  const links=await all(db,`SELECT l.mod_id,u.urls,m.source_key FROM f95_mod_listings l JOIN mods m ON m.id=l.mod_id LEFT JOIN f95_mod_listing_urls u ON u.f95_id=l.f95_id AND u.mod_id=l.mod_id WHERE l.f95_id IN (${THREAD_SCOPE}) ORDER BY l.f95_id`,[recordId,recordId])
  const urlsByMod=new Map()
  for(const {mod_id,urls,source_key} of links) {
    const existing=urlsByMod.get(mod_id)||[]
    const observed=urls?JSON.parse(urls):[modThreadUrl(source_key?.split('\n')[0])].filter(Boolean)
    urlsByMod.set(mod_id,[...new Set([...existing,...observed])])
  }
  return (await all(db,`SELECT m.id,m.name,m.type,m.url, (SELECT t.url FROM title_mod_urls t WHERE t.record_id=? AND t.mod_id=m.id) AS titleUrl, EXISTS(SELECT 1 FROM title_mods t WHERE t.record_id=? AND t.mod_id=m.id) AS manual,
  MAX(l.fetched_at) AS fetchedAt, (SELECT x.advertised_version FROM f95_mod_listings x WHERE x.mod_id=m.id AND x.f95_id IN (${THREAD_SCOPE}) ORDER BY x.fetched_at DESC LIMIT 1) AS advertisedVersion
  FROM mods m LEFT JOIN f95_mod_listings l ON l.mod_id=m.id AND l.f95_id IN (${THREAD_SCOPE})
  WHERE l.mod_id IS NOT NULL OR EXISTS(SELECT 1 FROM title_mods t WHERE t.record_id=? AND t.mod_id=m.id)
  GROUP BY m.id ORDER BY lower(m.name),m.id`,[recordId,recordId,recordId,recordId,recordId,recordId,recordId])).map(mod=>{
    const discoveredUrls=urlsByMod.get(mod.id)||[]
    return {...mod,discoveredUrls,discoveredUrl:discoveredUrls[0]||null}
  })
}

// The renderer receives an opaque key and must return it when marking a
// version, so a stale rowid or a re-registered same-name build cannot inherit.
async function readTitleMods(db,recordId,versionId) {
  await assertRecord(db,recordId)
  const versions=await all(db,`SELECT k.installation_key AS key,v.rowid AS versionId,v.version,v.game_path,v.exec_path,v.date_added FROM versions v JOIN mod_version_keys k ON k.record_id=v.record_id AND k.version=v.version WHERE v.record_id=?`,[recordId])
  const selected=versions.find(row=>row.versionId===Number(versionId))
  const installation=selected?{key:selected.key,version:selected.version}:null
  const [mods,catalog,allMarks,source] = await Promise.all([
    scopedMods(db,recordId),
    listModCatalog(db),
    all(db,'SELECT vm.installation_key AS key,vm.mod_id AS modId,vm.mod_version AS modVersion,vm.notes,vm.updated_at AS updatedAt FROM version_mods vm JOIN mod_version_keys k ON k.installation_key=vm.installation_key WHERE k.record_id=?',[recordId]),
    one(db,`WITH linked(f95_id) AS (${THREAD_SCOPE}) SELECT COUNT(*) AS linked,MAX(c.fetched_at) AS cachedAt FROM linked l LEFT JOIN f95_changelog_cache c ON c.f95_id=l.f95_id`,[recordId,recordId]),
  ])
  const marksByKey=new Map()
  for(const {key,...mark} of allMarks) {
    if(!marksByKey.has(key))marksByKey.set(key,[])
    marksByKey.get(key).push(mark)
  }
  // Scheme-aware ordering; incomparable or equivalent versions prefer the
  // most recently registered build rather than guessing from digits.
  const installedVersions=versions.filter(hasActualInstallation).sort((a,b)=>
    compareVersionStrings(b.version,a.version) || Number(b.date_added||0)-Number(a.date_added||0) || b.versionId-a.versionId
  ).map(({key,versionId,version})=>({key,versionId,version,marks:marksByKey.get(key)||[]}))
  return {mods,catalog,marks:marksByKey.get(installation?.key)||[],installation,source,canMark:hasActualInstallation(selected),installedVersions}
}

// URL identity does not merge unrelated no-URL mods with generic names. A
// shared explicit link plus the same name can be reused without overwriting
// the user's chosen type or metadata.
async function findNamedMod(db,name,url) {
  if (!url) return null
  const identity = modThreadUrl(url) || url
  const rows = await all(db,'SELECT id,url FROM mods WHERE lower(name)=lower(?) AND url IS NOT NULL',[name])
  return rows.find(row => (modThreadUrl(row.url)||row.url)===identity) || null
}
function modFields(input) {
  const name = text(input.name,160), type = text(input.type,80)||'Other'
  const url = input.url ? safeModUrl(input.url) : null
  if (!name) throw new Error('Mod name is required')
  if (input.url && !url) throw new Error('Use an HTTP or HTTPS mod link without credentials')
  return {name,type,url}
}

// Shared global catalog writes; creating from Settings does not attach the
// record to a title. Repeated identical explicit entries reuse the ID.
async function createCatalogMod(db,input) {
  const {name,type,url}=modFields(input)
  const existing=url?await findNamedMod(db,name,url):await one(db,"SELECT id FROM mods WHERE lower(name)=lower(?) AND lower(type)=lower(?) AND url IS NULL AND source_key IS NULL ORDER BY id LIMIT 1",[name,type])
  return existing?.id||(await run(db,'INSERT INTO mods(name,type,url) VALUES(?,?,?)',[name,type,url])).id
}
async function editCatalogMod(db,modId,input) {
  if(!validId(modId)||!await one(db,'SELECT 1 FROM mods WHERE id=?',[modId]))throw new Error('Mod not found')
  const {name,type,url}=modFields(input)
  await run(db,'UPDATE mods SET name=?,type=?,url=? WHERE id=?',[name,type,url,Number(modId)])
}
async function saveCatalogMod(db,input={}) {
  return withTransaction('mods.catalog',(sql,params)=>run(db,sql,params),async()=>{
    let modId=Number(input.modId)
    if(input.operation==='create')modId=await createCatalogMod(db,input)
    else if(input.operation==='edit')await editCatalogMod(db,modId,input)
    else throw new Error('Unsupported catalog action')
    return {success:true,modId}
  },{immediate:true})
}

// Catalog edits are global, title associations are independent. Unlink only
// clears that title's tracking; it never deletes a mod, directory or payload.
async function saveTitleMod(db,input={}) {
  const { recordId,operation } = input
  return withTransaction('mods.title', (sql,params)=>run(db,sql,params), async()=>{
    await assertRecord(db,recordId)
    let modId = Number(input.modId)
    // Undefined means leave the association unchanged; explicit blank clears.
    const titleUrl=input.titleUrl?safeModUrl(input.titleUrl):null
    if(input.titleUrl&&!titleUrl)throw new Error('Use an HTTP or HTTPS title-specific link without credentials')
    if (operation==='create') {
      modId=await createCatalogMod(db,input)
    } else if (!validId(modId)||!await one(db,'SELECT 1 FROM mods WHERE id=?',[modId])) throw new Error('Mod not found')
    if (operation==='create'||operation==='attach') await run(db,'INSERT OR IGNORE INTO title_mods(record_id,mod_id) VALUES(?,?)',[recordId,modId])
    else if (operation==='edit') {
      if (!(await scopedMods(db,recordId)).some(mod=>mod.id===modId)) throw new Error('Mod is not linked to this title')
      await editCatalogMod(db,modId,input)
    } else if (operation==='detach') {
      await run(db,'DELETE FROM version_mods WHERE mod_id=? AND installation_key IN (SELECT installation_key FROM mod_version_keys WHERE record_id=?)',[modId,recordId])
      await run(db,'DELETE FROM title_mods WHERE record_id=? AND mod_id=?',[recordId,modId])
    } else throw new Error('Unsupported mod action')
    if(operation!=='detach' && input.titleUrl!==undefined) {
      // A nonblank title link implies a manual association. A blank edit only
      // clears that URL; it must not attach a source-discovered-only mod.
      if(titleUrl) {
        await run(db,'INSERT OR IGNORE INTO title_mods(record_id,mod_id) VALUES(?,?)',[recordId,modId])
        await run(db,'INSERT INTO title_mod_urls(record_id,mod_id,url) VALUES(?,?,?) ON CONFLICT(record_id,mod_id) DO UPDATE SET url=excluded.url',[recordId,modId,titleUrl])
      } else await run(db,'DELETE FROM title_mod_urls WHERE record_id=? AND mod_id=?',[recordId,modId])
    }
    return {success:true,modId}
  },{immediate:true})
}

// Verify the exact opaque key and physical installation together inside the
// write transaction, so Steam ownership cannot authorize an installed mark.
async function setVersionMod(db,input={}) {
  const {recordId,versionId,installationKey,modId,installed}=input
  return withTransaction('mods.version',(sql,params)=>run(db,sql,params),async()=>{
    await assertRecord(db,recordId)
    if (!validId(versionId)||!validId(modId)||!/^[0-9a-f]{32}$/.test(String(installationKey))) throw new Error('Invalid mod or version')
    const current=await one(db,`SELECT k.installation_key,v.game_path,v.exec_path FROM versions v JOIN mod_version_keys k ON k.record_id=v.record_id AND k.version=v.version WHERE v.record_id=? AND v.rowid=? AND k.installation_key=?`,[recordId,versionId,installationKey])
    if (!current) throw new Error('Game version changed; reload tracking')
    if (installed===true) {
      if (!hasActualInstallation(current)) throw new Error('Selected game version is not installed')
      if (!(await scopedMods(db,recordId)).some(mod=>mod.id===Number(modId))) throw new Error('Mod is not linked to this title')
      await run(db,'INSERT OR IGNORE INTO title_mods(record_id,mod_id) VALUES(?,?)',[recordId,modId])
      await run(db,`INSERT INTO version_mods(installation_key,mod_id,mod_version,notes,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(installation_key,mod_id) DO UPDATE SET mod_version=excluded.mod_version,notes=excluded.notes,updated_at=excluded.updated_at`,[installationKey,modId,text(input.modVersion,120),text(input.notes,4000),Date.now()])
    } else if (installed===false) await run(db,'DELETE FROM version_mods WHERE installation_key=? AND mod_id=?',[installationKey,modId])
    else throw new Error('Choose installed or unmarked')
    return {success:true}
  },{immediate:true})
}

// An absent/unrecognized list is not evidence that previous listings vanished.
// Only positive observations are inserted or updated. Never alter catalog
// identity or editable metadata on a subsequent scrape.
async function saveDiscoveredMods(db,threadId,listings,fetchedAt=Date.now()) {
  if (!/^[1-9]\d*$/.test(String(threadId))||!Array.isArray(listings)||!listings.length) return false
  return withTransaction('mods.discovered',(sql,params)=>run(db,sql,params),async()=>{
    const observed=new Map()
    for (const item of listings.slice(0,100)) {
      const name=text(item.name,160),url=item.url?(validId(item.modId)?discoveredModUrl(item.url):modThreadUrl(item.url)):null
      if (!name||(item.url&&!url)||url===modThreadUrl(`https://f95zone.to/threads/${threadId}/`)) continue
      // Generic unlinked mod names are distinct by source game thread. A
      // direct shared mod thread/post reference can be reused across titles.
      const sourceKey=(url||'f95:'+threadId)+'\n'+name.toLowerCase()
      const catalogMatch=validId(item.modId)?await one(db,'SELECT id FROM mods WHERE id=? AND lower(name)=lower(?)',[item.modId,name]):null
      if(validId(item.modId)&&!catalogMatch)continue
      const existing=catalogMatch||await one(db,'SELECT id FROM mods WHERE source_key=?',[sourceKey])||await findNamedMod(db,name,url)
      const modId=existing?.id||(await run(db,'INSERT INTO mods(name,type,url,source_key) VALUES(?,?,?,?)',[name,text(item.type,80)||'Other',null,sourceKey])).id
      if (existing&&!catalogMatch) await run(db,'UPDATE mods SET source_key=? WHERE id=? AND source_key IS NULL',[sourceKey,modId])
      const prior=await one(db,'SELECT fetched_at FROM f95_mod_listings WHERE f95_id=? AND mod_id=?',[String(threadId),modId])
      if(prior&&prior.fetched_at>fetchedAt)continue
      if(!observed.has(modId))observed.set(modId,new Set())
      if(url)observed.get(modId).add(url)
      await run(db,`INSERT INTO f95_mod_listings(f95_id,mod_id,advertised_version,fetched_at) VALUES(?,?,?,?) ON CONFLICT(f95_id,mod_id) DO UPDATE SET advertised_version=CASE WHEN excluded.advertised_version<>'' THEN excluded.advertised_version ELSE f95_mod_listings.advertised_version END,fetched_at=excluded.fetched_at WHERE excluded.fetched_at>=f95_mod_listings.fetched_at`,[String(threadId),modId,text(item.version,120),fetchedAt])
    }
    // Replace positively observed URL sets atomically, not one link at a
    // time. An empty/unrecognized snapshot still preserves past evidence.
    for(const [modId,urls] of observed) if(urls.size) await run(db,`INSERT INTO f95_mod_listing_urls(f95_id,mod_id,urls) VALUES(?,?,?) ON CONFLICT(f95_id,mod_id) DO UPDATE SET urls=excluded.urls`,[String(threadId),modId,JSON.stringify([...urls])])
    return observed.size>0
  },{immediate:true})
}

// Local library matches only. Source mappings may reveal a cached listing
// without a manual link; UNION avoids double counting the same association.
// Only records with saved marks need physical-install validation, using the
// same bounded cached validation as other local-library scopes.
async function readModFilterRecordIds(db,{modId=null,state='any'}={}) {
  const id=validId(modId)?Number(modId):null
  if(!['any','listed','installed','no-installed'].includes(state))throw new Error('Invalid mod filter state')
  if(state==='any'&&!id)return []
  const rows=await all(db,`WITH associations AS (
    SELECT record_id,mod_id FROM title_mods
    UNION SELECT fm.record_id,l.mod_id FROM f95_zone_mappings fm JOIN f95_mod_listings l ON CAST(fm.f95_id AS TEXT)=l.f95_id
    UNION SELECT am.record_id,l.mod_id FROM atlas_mappings am JOIN f95_zone_data f ON f.atlas_id=am.atlas_id JOIN f95_mod_listings l ON CAST(f.f95_id AS TEXT)=l.f95_id
  ) SELECT DISTINCT a.record_id FROM associations a JOIN games g ON g.record_id=a.record_id WHERE (? IS NULL OR a.mod_id=?)`,[id,id])
  const listed=new Set(rows.map(row=>row.record_id))
  if(state==='any'||state==='listed')return [...listed]
  const marks=await all(db,`SELECT DISTINCT k.record_id,v.rowid AS version_id FROM version_mods m
    JOIN mod_version_keys k ON k.installation_key=m.installation_key
    JOIN versions v ON v.record_id=k.record_id AND v.version=k.version
    WHERE (? IS NULL OR m.mod_id=?)`,[id,id])
  const markedRows=marks.filter(row=>listed.has(row.record_id))
  const {installedVersionsByRecord}=await readLocalVersionScope(db,[...new Set(markedRows.map(row=>row.record_id))])
  const installedIds=new Map([...installedVersionsByRecord].map(([recordId,versions])=>[recordId,new Set(versions.map(v=>v.version_id))]))
  const marked=new Set(markedRows.filter(row=>installedIds.get(row.record_id)?.has(row.version_id)).map(row=>row.record_id))
  return state==='installed'?[...marked]:[...listed].filter(recordId=>!marked.has(recordId))
}

module.exports={MOD_SCHEMA,readTitleMods,saveTitleMod,setVersionMod,saveDiscoveredMods,listModCatalog,readModFilterRecordIds,saveCatalogMod}
