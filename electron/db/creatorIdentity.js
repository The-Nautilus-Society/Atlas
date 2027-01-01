'use strict'

const {withDbTransaction,withWriteLock}=require('./writeLock')

// Client-owned identity overlay. Never edit games.creator (part of title
// uniqueness), provider metadata, title links or installation records.
const CREATOR_IDENTITY_DDL=[
  `CREATE TABLE IF NOT EXISTS creator_identities (
    id INTEGER PRIMARY KEY AUTOINCREMENT, display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('developer','publisher')),
    merged_into INTEGER REFERENCES creator_identities(id))`,
  `CREATE TABLE IF NOT EXISTS creator_aliases (
    source TEXT NOT NULL, role TEXT NOT NULL, raw_name TEXT NOT NULL,
    subject_key TEXT NOT NULL DEFAULT '', creator_id INTEGER NOT NULL REFERENCES creator_identities(id),
    PRIMARY KEY(source,role,raw_name,subject_key))`,
  `CREATE INDEX IF NOT EXISTS idx_creator_alias_identity ON creator_aliases(creator_id)`,
  `CREATE TABLE IF NOT EXISTS creator_link_observations (
    observation_id INTEGER PRIMARY KEY AUTOINCREMENT,site TEXT NOT NULL CHECK(site IN ('f95','lewdcorner')),
    thread_id INTEGER NOT NULL,url TEXT NOT NULL,service TEXT NOT NULL,observed_at INTEGER NOT NULL,
    UNIQUE(site,thread_id,url))`,
  `CREATE TABLE IF NOT EXISTS creator_links (
    link_id INTEGER PRIMARY KEY AUTOINCREMENT,creator_id INTEGER NOT NULL REFERENCES creator_identities(id),
    observation_id INTEGER NOT NULL REFERENCES creator_link_observations(observation_id),
    approved_at INTEGER NOT NULL,approved_revision INTEGER NOT NULL DEFAULT 0,UNIQUE(creator_id,observation_id))`,
  `CREATE INDEX IF NOT EXISTS creator_links_by_creator ON creator_links(creator_id)`,
  `CREATE TABLE IF NOT EXISTS creator_identity_revision (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, undo TEXT)`
]
const all=(db,sql,params=[])=>new Promise((resolve,reject)=>db.all(sql,params,(err,rows)=>err?reject(err):resolve(rows||[])))
const sourceTables={atlas:['atlas_data','atlas_id'],steam:['steam_data','steam_id'],gog:['gog_data','gog_id'],local:['games','record_id']}
const roles=new Set(['developer','publisher'])
const cleanName=value=>{
  const name=typeof value==='string'?value.trim():''
  return name.length<=200&&!/[\u0000-\u001f\u007f]/.test(name)&&!['','unknown','n/a','none','-'].includes(name.toLowerCase())?name:null
}
const id=value=>Number.isSafeInteger(value)&&value>0
const key=(source,role,name,subject='')=>JSON.stringify([source,role,name,subject])
const snapshots=new WeakMap()

// Exact source labels are provisional, not a global identity. A confirmed
// title-specific exception wins over the explicitly approved name bucket.
function createCreatorResolver(state={}) {
  const people=new Map((state.identities||[]).map(row=>[row.id,row]))
  const aliases=new Map((state.aliases||[]).map(row=>[key(row.source,row.role,row.raw_name,row.subject_key),row.creator_id]))
  const namesByCreator=new Map()
  for(const row of state.aliases||[]){
    if(!namesByCreator.has(row.creator_id))namesByCreator.set(row.creator_id,new Set())
    namesByCreator.get(row.creator_id).add(row.raw_name)
  }
  const byId=creatorId=>{
    const person=people.get(creatorId)
    if(!person?.merged_into)return person||null
    const leader=people.get(person.merged_into)
    return leader&&!leader.merged_into?leader:null
  }
  const resolve=({source,role='developer',rawName,subjectKey='' }={})=>{
    const name=cleanName(rawName)
    if(!name||!Object.hasOwn(sourceTables,source)||!roles.has(role))return null
    const creatorId=aliases.get(key(source,role,name,subjectKey))||aliases.get(key(source,role,name))
    const person=byId(creatorId)
    if(person?.role===role)return {creatorId:person.id,key:'creator-id:'+person.id,display:person.display_name,role,confirmed:true}
    return {creatorId:null,key:'creator-source:'+key(source,role,name),display:name,role,confirmed:false}
  }
  return {resolve,byId,aliasNames:creatorId=>[...(namesByCreator.get(creatorId)||[])],aliasOwner:({source,role,rawName,subjectKey},scope)=>aliases.get(key(source,role,rawName,scope==='title'?subjectKey:undefined))||null}
}

// Read only trusted raw metadata. F95/LC tables currently contain thread
// identities, not developer account identities; an Atlas record stays Atlas
// provenance even if linked to one or both forums. Publisher is never used
// as an inferred developer. Legacy comma-separated credit stays intact.
async function readCreatorObservation(db,{source,role='developer',subjectKey}={}) {
  if(!Object.hasOwn(sourceTables,source)||!roles.has(role)||typeof subjectKey!=='string'||!subjectKey.startsWith(source+':'))return null
  const value=subjectKey.slice(source.length+1)
  if(!/^[1-9]\d*$/.test(value)||!id(Number(value)))return null
  const [table,column]=sourceTables[source]
  if(role==='publisher'&&!['steam','gog'].includes(source))return null
  const fields=source==='atlas'?'creator,developer':source==='local'?'creator':role
  const [row]=await all(db,`SELECT ${fields} FROM ${table} WHERE ${column}=?`,[Number(value)])
  if(!row)return null
  const rawName=cleanName(row.creator)||cleanName(row[role])
  return rawName?{source,role,subjectKey,rawName}:null
}

const readState=async db=>{
  const [meta]=await all(db,'SELECT revision,undo FROM creator_identity_revision WHERE singleton=1')
  const identities=await all(db,'SELECT id,display_name,role,merged_into FROM creator_identities ORDER BY id')
  const aliases=await all(db,'SELECT source,role,raw_name,subject_key,creator_id FROM creator_aliases ORDER BY source,role,raw_name,subject_key')
  return {revision:meta?.revision||0,identities,aliases,undo:meta?.undo||null}
}
const visible=({revision,identities,aliases,undo})=>({revision,identities,aliases,canUndo:!!undo})
const readCreatorState=db=>withWriteLock('creator.read',async()=>visible(await readState(db)))

// One immutable snapshot per DB. All writes go through the revisioned API;
// an alias edit invalidates the snapshot only after commit.
async function readCreatorSnapshot(db) {
  let snapshot=snapshots.get(db)
  if(!snapshot){
    snapshot=await withWriteLock('creator.snapshot',async()=>{
      const state=await readState(db)
      const next={revision:state.revision,active:state.aliases.some(row=>row.role==='developer'),resolver:createCreatorResolver(state)}
      snapshots.set(db,next)
      return next
    })
  }
  return snapshot
}

// Validate the selected raw source row under the transaction. A source-name
// bucket requires deliberate scope; the exact title exception is the safer
// default, especially for same-site homonyms. A stale label cannot be saved.
async function validatedAlias(db,entry) {
  const observed=await readCreatorObservation(db,entry)
  if(!observed||observed.rawName!==entry.rawName)throw Error('Creator source changed. Review the current label.')
  if(!['title','source'].includes(entry.scope))throw Error('Choose title or exact source-name scope')
  return {source:observed.source,role:observed.role,raw_name:observed.rawName,subject_key:entry.scope==='source'?'':observed.subjectKey}
}
const leader=(state,creatorId)=>{
  const row=state.identities.find(person=>person.id===creatorId&&!person.merged_into)
  if(!row)throw Error('Choose an active creator identity')
  return row
}

// A compact last-action receipt allows exact undo without reusing IDs or
// undoing unrelated later edits. Publishers and developers remain separate;
// explicit merge keeps chosen leader and moves existing confirmed aliases.
async function applyCreatorChange(db,expectedRevision,change={},authorizeObservation=null) {
  if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0)throw Error('Invalid creator revision')
  const result=await withDbTransaction('creator.change',db,async run=>{
    const state=await readState(db)
    if(state.revision!==expectedRevision)throw Error('Creator mappings changed. Review again.')
    const hidden=new Set((await all(db,"SELECT identity_key FROM blacklist_entries WHERE source='creator' AND identity_key LIKE 'creator-id:%'")).map(row=>Number(row.identity_key.slice(11))))
    const undo=JSON.stringify({identities:state.identities,aliases:state.aliases})
    let receipt=undo
    if(change.action==='undo'){
      if(!state.undo)throw Error('No creator edit to undo')
      const previous=JSON.parse(state.undo)
      const retained=await all(db,'SELECT creator_id,approved_revision FROM creator_links')
      const aliasesFor=(rows,id)=>JSON.stringify(rows.filter(row=>row.creator_id===id))
      if(retained.some(link=>{
        const id=link.creator_id,before=previous.identities.find(person=>person.id===id)
        if(!before)return true
        if(link.approved_revision!==state.revision)return false
        const current=state.identities.find(person=>person.id===id)
        return before.merged_into!==current?.merged_into||aliasesFor(previous.aliases,id)!==aliasesFor(state.aliases,id)
      }))throw Error('Remove approved creator links affected by this edit before undoing it')
      if([...hidden].some(id=>JSON.stringify(state.aliases.filter(row=>row.creator_id===id))!==JSON.stringify(previous.aliases.filter(row=>row.creator_id===id))))throw Error('Unhide the affected creator before undoing this edit')
      await run('DELETE FROM creator_aliases')
      // Existing identities are restored in place. New IDs used by the last
      // action may disappear, but AUTOINCREMENT prevents reuse on recreation.
      await run('DELETE FROM creator_identities WHERE id NOT IN (SELECT json_extract(value,\'$.id\') FROM json_each(?))',[JSON.stringify(previous.identities)])
      for(const person of previous.identities)await run('INSERT INTO creator_identities(id,display_name,role,merged_into) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name,role=excluded.role,merged_into=excluded.merged_into',[person.id,person.display_name,person.role,person.merged_into])
      for(const alias of previous.aliases)await run('INSERT INTO creator_aliases(source,role,raw_name,subject_key,creator_id) VALUES(?,?,?,?,?)',[alias.source,alias.role,alias.raw_name,alias.subject_key,alias.creator_id])
      receipt=null
    }else if(change.action==='rename'){
      const person=leader(state,change.creatorId),name=cleanName(change.displayName)
      if(!name)throw Error('Enter a valid creator display name')
      await run('UPDATE creator_identities SET display_name=? WHERE id=?',[name,person.id])
    }else if(change.action==='merge'){
      const winner=leader(state,change.creatorId)
      if(!Array.isArray(change.mergeIds)||!change.mergeIds.length||change.mergeIds.length>100||new Set(change.mergeIds).size!==change.mergeIds.length)throw Error('Choose distinct creator identities to merge')
      const losers=change.mergeIds.map(value=>leader(state,value))
      if(losers.some(person=>person.id===winner.id||person.role!==winner.role))throw Error('Different creator roles cannot be merged')
      if(hidden.has(winner.id)||losers.some(person=>hidden.has(person.id)))throw Error('Unhide the affected creator identities before merging; you can hide the merged creator afterward')
      const ids=JSON.stringify(losers.map(person=>person.id))
      await run('UPDATE creator_aliases SET creator_id=? WHERE creator_id IN (SELECT value FROM json_each(?))',[winner.id,ids])
      // Flatten old redirects too; no chains or cycles, old IDs still resolve.
      await run('UPDATE creator_identities SET merged_into=? WHERE id IN (SELECT value FROM json_each(?)) OR merged_into IN (SELECT value FROM json_each(?))',[winner.id,ids,ids])
    }else if(change.action==='unassign'){
      const person=leader(state,change.creatorId)
      const alias=state.aliases.find(row=>row.creator_id===person.id&&row.source===change.alias?.source&&row.role===change.alias?.role&&row.raw_name===change.alias?.raw_name&&row.subject_key===change.alias?.subject_key)
      if(!alias)throw Error('Creator alias changed. Review again.')
      if(hidden.has(person.id))throw Error('Unhide the affected creator before unassigning its alias')
      await run('DELETE FROM creator_aliases WHERE source=? AND role=? AND raw_name=? AND subject_key=?',[alias.source,alias.role,alias.raw_name,alias.subject_key])
    }else if(['create','assign','move'].includes(change.action)){
      if(!Array.isArray(change.observations)||!change.observations.length||change.observations.length>100)throw Error('Select one or more observed creator credits')
      const aliases=[]
      for(const entry of change.observations){
        if(authorizeObservation)await authorizeObservation(entry)
        aliases.push(await validatedAlias(db,entry))
      }
      const role=aliases[0].role
      if(aliases.some(alias=>alias.role!==role))throw Error('Different creator roles cannot be merged')
      if(new Set(aliases.map(alias=>key(alias.source,alias.role,alias.raw_name,alias.subject_key))).size!==aliases.length)throw Error('Duplicate creator assignment')
      let creatorId
      if(change.action==='create'){
        const name=cleanName(change.displayName)
        if(!name)throw Error('Enter a valid creator display name')
        await run('INSERT INTO creator_identities(display_name,role) VALUES(?,?)',[name,role])
        creatorId=(await all(db,'SELECT last_insert_rowid() AS id'))[0].id
      }else{
        const person=leader(state,change.creatorId)
        if(person.role!==role)throw Error('Different creator roles cannot be merged')
        creatorId=person.id
      }
      for(const alias of aliases){
        const existing=state.aliases.find(row=>key(row.source,row.role,row.raw_name,row.subject_key)===key(alias.source,alias.role,alias.raw_name,alias.subject_key))
        if(existing&&existing.creator_id!==creatorId&&(change.action!=='move'||change.fromCreatorId!==existing.creator_id))throw Error('Creator alias belongs to another identity. Review or move it explicitly.')
        if(change.action==='move'&&(!existing||existing.creator_id!==change.fromCreatorId))throw Error('Creator alias changed. Review again.')
        if(existing&&hidden.has(existing.creator_id)!==hidden.has(creatorId))throw Error('Resolve differing creator hide settings before moving an alias')
        await run('INSERT INTO creator_aliases(source,role,raw_name,subject_key,creator_id) VALUES(?,?,?,?,?) ON CONFLICT(source,role,raw_name,subject_key) DO UPDATE SET creator_id=excluded.creator_id',[alias.source,alias.role,alias.raw_name,alias.subject_key,creatorId])
      }
    }else throw Error('Unknown creator change')
    await run('INSERT INTO creator_identity_revision(singleton,revision,undo) VALUES(1,?,?) ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision,undo=excluded.undo',[state.revision+1,receipt])
    return visible(await readState(db))
  })
  snapshots.delete(db)
  return result
}
// Project only existing hydrated metadata. A confirmed local credit is an
// intentional override. Otherwise use a confirmed linked provider identity,
// or retain the local credit. No inferred cross-provider names.
function hydrateCreator(resolver,game) {
  if(!game||!resolver)return game
  const candidate=(source,value,rawName)=>id(Number(value))?resolver.resolve({source,rawName,subjectKey:source+':'+Number(value)}):null
  const local=game.isCatalogEntry||game.isMetadataOnly?null:candidate('local',game.record_id,game.creator)
  const providers=[
    candidate('atlas',game.atlas_id,cleanName(game.atlas_creator)||cleanName(game.atlas_developer)),
    candidate('steam',game.steam_id,game.steam_developer),
    candidate('gog',game.gog_id,game.gog_developer)
  ].filter(Boolean)
  if(game.catalogKey&&Object.hasOwn(game,'creatorIdentity'))return game
  const person=local?.confirmed?local:providers.find(person=>person.confirmed)||providers.find(person=>person.display===local?.display)||local||providers[0]
  return person?{...game,creatorDisplay:person.display,creatorIdentity:person.key,creatorId:person.creatorId,creatorAliasNames:person.creatorId?resolver.aliasNames(person.creatorId):[]}:game
}
module.exports={hydrateCreator,CREATOR_IDENTITY_DDL,createCreatorResolver,readCreatorObservation,readCreatorState,readCreatorSnapshot,applyCreatorChange}
