'use strict'

const fs=require('fs')
const { withTransaction } = require('./writeLock')
const { safeModUrl, modThreadUrl } = require('../downloads/modListingUrl')

// A version rowid is not stable across VACUUM or replacement. The token maps
// to the concrete registered title/version; identity changes invalidate only
// that installation's tracking. A no-op metadata refresh preserves the token.
const clearVersion = (row) => `DELETE FROM version_mods WHERE installation_key IN (SELECT installation_key FROM mod_version_keys WHERE record_id=${row}.record_id AND version=${row}.version); DELETE FROM mod_version_keys WHERE record_id=${row}.record_id AND version=${row}.version;`
const newVersion = `INSERT INTO mod_version_keys(record_id,version,installation_key) SELECT NEW.record_id,NEW.version,lower(hex(randomblob(16))) WHERE NEW.record_id IS NOT NULL AND NEW.version IS NOT NULL;`
const MOD_SCHEMA = [
  'CREATE TABLE IF NOT EXISTS mods(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,type TEXT NOT NULL,url TEXT,source_key TEXT UNIQUE)',
  'CREATE TABLE IF NOT EXISTS title_mods(record_id INTEGER NOT NULL,mod_id INTEGER NOT NULL,PRIMARY KEY(record_id,mod_id))',
  'CREATE TABLE IF NOT EXISTS mod_version_keys(record_id INTEGER NOT NULL,version TEXT NOT NULL,installation_key TEXT NOT NULL UNIQUE,PRIMARY KEY(record_id,version))',
  'CREATE TABLE IF NOT EXISTS version_mods(installation_key TEXT NOT NULL,mod_id INTEGER NOT NULL,mod_version TEXT NOT NULL DEFAULT \'\',notes TEXT NOT NULL DEFAULT \'\',updated_at INTEGER NOT NULL,PRIMARY KEY(installation_key,mod_id))',
  'CREATE TABLE IF NOT EXISTS f95_mod_listings(f95_id TEXT NOT NULL,mod_id INTEGER NOT NULL,advertised_version TEXT NOT NULL DEFAULT \'\',fetched_at INTEGER NOT NULL,PRIMARY KEY(f95_id,mod_id))',
  // INSERT also handles REPLACE even when SQLite implicit delete triggers are disabled.
  `CREATE TRIGGER IF NOT EXISTS mod_version_insert AFTER INSERT ON versions BEGIN ${clearVersion('NEW')} ${newVersion} END`,
  `CREATE TRIGGER IF NOT EXISTS mod_version_delete AFTER DELETE ON versions BEGIN ${clearVersion('OLD')} END`,
  `CREATE TRIGGER IF NOT EXISTS mod_version_change AFTER UPDATE OF record_id,version,game_path ON versions WHEN OLD.record_id IS NOT NEW.record_id OR OLD.version IS NOT NEW.version OR OLD.game_path IS NOT NEW.game_path BEGIN ${clearVersion('OLD')} ${clearVersion('NEW')} ${newVersion} END`,
  `CREATE TRIGGER IF NOT EXISTS mod_title_delete AFTER DELETE ON games BEGIN DELETE FROM title_mods WHERE record_id=OLD.record_id; DELETE FROM version_mods WHERE installation_key IN (SELECT installation_key FROM mod_version_keys WHERE record_id=OLD.record_id); DELETE FROM mod_version_keys WHERE record_id=OLD.record_id; END`,
  'INSERT OR IGNORE INTO mod_version_keys(record_id,version,installation_key) SELECT record_id,version,lower(hex(randomblob(16))) FROM versions WHERE record_id IS NOT NULL AND version IS NOT NULL',
]
const all = (db,sql,params=[]) => new Promise((resolve,reject)=>db.all(sql,params,(err,rows)=>err?reject(err):resolve(rows||[])))
const run = (db,sql,params=[]) => new Promise((resolve,reject)=>db.run(sql,params,function(err){err?reject(err):resolve({changes:this.changes,id:this.lastID})}))
const one = async (db,sql,params=[]) => (await all(db,sql,params))[0] || null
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
const scopedMods = async (db,recordId) => all(db,`SELECT m.id,m.name,m.type,m.url, EXISTS(SELECT 1 FROM title_mods t WHERE t.record_id=? AND t.mod_id=m.id) AS manual,
  MAX(l.fetched_at) AS fetchedAt, (SELECT x.advertised_version FROM f95_mod_listings x WHERE x.mod_id=m.id AND x.f95_id IN (${THREAD_SCOPE}) ORDER BY x.fetched_at DESC LIMIT 1) AS advertisedVersion
  FROM mods m LEFT JOIN f95_mod_listings l ON l.mod_id=m.id AND l.f95_id IN (${THREAD_SCOPE})
  WHERE l.mod_id IS NOT NULL OR EXISTS(SELECT 1 FROM title_mods t WHERE t.record_id=? AND t.mod_id=m.id)
  GROUP BY m.id ORDER BY lower(m.name),m.id`,[recordId,recordId,recordId,recordId,recordId,recordId])

// The renderer receives an opaque key and must return it when marking a
// version, so a stale rowid or a re-registered same-name build cannot inherit.
async function readTitleMods(db,recordId,versionId) {
  await assertRecord(db,recordId)
  const selected = validId(versionId) ? await one(db,`SELECT k.installation_key AS key,v.version,v.game_path,v.exec_path FROM versions v JOIN mod_version_keys k ON k.record_id=v.record_id AND k.version=v.version WHERE v.record_id=? AND v.rowid=?`,[recordId,versionId]) : null
  const installation=selected?{key:selected.key,version:selected.version}:null
  const [mods,catalog,marks,source] = await Promise.all([
    scopedMods(db,recordId),
    all(db,'SELECT id,name,type,url FROM mods ORDER BY lower(name),id'),
    installation ? all(db,'SELECT mod_id AS modId,mod_version AS modVersion,notes,updated_at AS updatedAt FROM version_mods WHERE installation_key=?',[installation.key]) : [],
    one(db,`WITH linked(f95_id) AS (${THREAD_SCOPE}) SELECT COUNT(*) AS linked,MAX(c.fetched_at) AS cachedAt FROM linked l LEFT JOIN f95_changelog_cache c ON c.f95_id=l.f95_id`,[recordId,recordId]),
  ])
  return {mods,catalog,marks,installation,source,canMark:hasActualInstallation(selected)}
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

// Catalog edits are global, title associations are independent. Unlink only
// clears that title's tracking; it never deletes a mod, directory or payload.
async function saveTitleMod(db,input={}) {
  const { recordId,operation } = input
  return withTransaction('mods.title', (sql,params)=>run(db,sql,params), async()=>{
    await assertRecord(db,recordId)
    let modId = Number(input.modId)
    if (operation==='create') {
      const {name,type,url}=modFields(input)
      const existing=await findNamedMod(db,name,url)
      modId=existing?.id||(await run(db,'INSERT INTO mods(name,type,url) VALUES(?,?,?)',[name,type,url])).id
    } else if (!validId(modId)||!await one(db,'SELECT 1 FROM mods WHERE id=?',[modId])) throw new Error('Mod not found')
    if (operation==='create'||operation==='attach') await run(db,'INSERT OR IGNORE INTO title_mods(record_id,mod_id) VALUES(?,?)',[recordId,modId])
    else if (operation==='edit') {
      if (!(await scopedMods(db,recordId)).some(mod=>mod.id===modId)) throw new Error('Mod is not linked to this title')
      const {name,type,url}=modFields(input)
      await run(db,'UPDATE mods SET name=?,type=?,url=? WHERE id=?',[name,type,url,modId])
    } else if (operation==='detach') {
      await run(db,'DELETE FROM version_mods WHERE mod_id=? AND installation_key IN (SELECT installation_key FROM mod_version_keys WHERE record_id=?)',[modId,recordId])
      await run(db,'DELETE FROM title_mods WHERE record_id=? AND mod_id=?',[recordId,modId])
    } else throw new Error('Unsupported mod action')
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
    for (const item of listings.slice(0,100)) {
      const name=text(item.name,160),url=item.url?modThreadUrl(item.url):null
      if (!name||(item.url&&!url)||url===modThreadUrl(`https://f95zone.to/threads/${threadId}/`)) continue
      // Generic unlinked mod names are distinct by source game thread. A
      // direct shared mod thread/post reference can be reused across titles.
      const sourceKey=(url||'f95:'+threadId)+'\n'+name.toLowerCase()
      const existing=await one(db,'SELECT id FROM mods WHERE source_key=?',[sourceKey])||await findNamedMod(db,name,url)
      const modId=existing?.id||(await run(db,'INSERT INTO mods(name,type,url,source_key) VALUES(?,?,?,?)',[name,text(item.type,80)||'Other',url,sourceKey])).id
      if (existing) await run(db,'UPDATE mods SET source_key=? WHERE id=? AND source_key IS NULL',[sourceKey,modId])
      await run(db,`INSERT INTO f95_mod_listings(f95_id,mod_id,advertised_version,fetched_at) VALUES(?,?,?,?) ON CONFLICT(f95_id,mod_id) DO UPDATE SET advertised_version=CASE WHEN excluded.advertised_version<>'' THEN excluded.advertised_version ELSE f95_mod_listings.advertised_version END,fetched_at=excluded.fetched_at WHERE excluded.fetched_at>=f95_mod_listings.fetched_at`,[String(threadId),modId,text(item.version,120),fetchedAt])
    }
    return true
  },{immediate:true})
}

module.exports={MOD_SCHEMA,readTitleMods,saveTitleMod,setVersionMod,saveDiscoveredMods}
