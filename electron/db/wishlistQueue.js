'use strict'

const { readCatalogLibraryScope, readLocalVersionScope } = require('./catalogLibraryScope')
const { extractSteamAppIds,readRuleCatalogMatches } = require('./catalogIndex')
const { formatCatalogRef, parseCatalogRef } = require('../library/catalogRef')
const { readBrowseBlacklist } = require('../config/browseBlacklistRules')
const { normalizeTagText } = require('./tagTokens')
const {readCanonicalTagSnapshot}=require('./canonicalTags')
const {catalogCreatorProjection}=require('./creatorProjection')

const all = (db, sql, params = []) => new Promise((resolve, reject) =>
  db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || [])))
const id = value => /^\d+$/.test(String(value)) && Number(value)>0 ? Number(value) : null
const key = (kind,value) => id(value) ? kind+':'+id(value) : null
const keysFor = row => [key('atlas',row.atlas_id),key('f95',row.f95_id),key('lewdcorner',row.lc_id),key('steam',row.steam_id),key('gog',row.gog_id)].filter(Boolean)
const lower = value => String(value??'').trim().replace(/[A-Z]/g,c=>c.toLowerCase())
const intersects = (a,b) => [...a].some(k=>b.has(k))

// Only exact provider IDs are connected. External Steam game links (not DLC)
// can precede provider metadata; use the established parser rather than titles.
async function identityScope(db, entries, other = []) {
  const aliases = new Map(), wanted=new Set(entries.concat(other).flatMap(keysFor))
  const link = (a,b) => {
    if (!a||!b)return
    for (const [from,to] of [[a,b],[b,a]]) {
      if (!aliases.has(from))aliases.set(from,new Set())
      aliases.get(from).add(to)
    }
  }
  const rows=await all(db,`SELECT 'f95' AS kind,f95_id AS id,atlas_id FROM f95_zone_data WHERE atlas_id IS NOT NULL
    UNION ALL SELECT 'lewdcorner',lc_id,atlas_id FROM lewdcorner_data WHERE atlas_id IS NOT NULL
    UNION ALL SELECT 'steam',steam_id,atlas_id FROM steam_data WHERE atlas_id IS NOT NULL
    UNION ALL SELECT 'gog',gog_id,atlas_id FROM gog_data WHERE atlas_id IS NOT NULL`)
  for (const row of rows)link(key(row.kind,row.id),key('atlas',row.atlas_id))
  // External-only store links are exact identities, including on secondary
  // seasons; exclude DLC. Only parse external IDs when a Steam entry exists.
  if ([...wanted].some(k=>k.startsWith('steam:'))) {
    for (const row of await all(db,"SELECT atlas_id,external_ids FROM atlas_data WHERE external_ids LIKE '%steam%'")) {
      for(const app of extractSteamAppIds(row.external_ids))if(!app.isDlc)link(key('steam',app.appid),key('atlas',row.atlas_id))
    }
  }
  const expand = start => {
    const result=new Set(start)
    for(const k of result)for(const matched of aliases.get(k)||[])result.add(matched)
    return result
  }
  const expanded=entries.map(row=>({row,keys:expand(keysFor(row))}))
  const allKeys=[...new Set(expanded.flatMap(e=>[...e.keys]))]
  const {recordsByKey}=await readCatalogLibraryScope(db,{validate:false,keys:allKeys})
  // Direct F95 links without an AtlasDB row are still real local mappings.
  const f95Ids=allKeys.filter(k=>k.startsWith('f95:')).map(k=>Number(k.slice(4)))
  if(f95Ids.length)for(const row of await all(db,'SELECT f95_id,record_id FROM f95_zone_mappings WHERE f95_id IN (SELECT value FROM json_each(?))',[JSON.stringify(f95Ids)])){
    const k=key('f95',row.f95_id)
    if(!recordsByKey.has(k))recordsByKey.set(k,new Set())
    recordsByKey.get(k).add(row.record_id)
  }
  const recordsFor = set => new Set([...set].flatMap(k=>[...(recordsByKey.get(k)||[])]))
  return {expanded,expand,recordsFor}
}

// Authoritative membership snapshot; no new records, provider requests or
// wishlist writes. Re-run for the selected card and again before enqueue.
async function readWishlistQueue(db,{entries,blacklist,downloads,config,canUseLc}) {
  if(!entries.length)return []
  const active=downloads.map(item=>{
    const ref=parseCatalogRef(item.catalogRef)
    return {recordId:item.recordId,ref, ...(ref?{[ref.idColumn]:ref.id}:{})}
  })
  const {expanded,expand,recordsFor}=await identityScope(db,entries,[...blacklist,...active])
  const allRecords=[...new Set(expanded.flatMap(e=>[...recordsFor(e.keys),...(id(e.row.localRecordId)?[id(e.row.localRecordId)]:[])]))]
  const {installedVersionsByRecord}=await readLocalVersionScope(db,allRecords)
  const blockedKeys=new Set(blacklist.flatMap(row=>[...expand(keysFor(row))]))
  const blockedIdentities=new Set(blacklist.map(row=>row.identity_key))
  // Keep the exact stable creator hide meaningful in Wishlist review too.
  // Canonical Atlas credit wins over store aliases, just like Browse; no
  // string similarity or blanket hide across unrelated provider identities.
  const stableCreatorHides=new Set([...blockedIdentities].filter(value=>typeof value==='string'&&/^creator-id:[1-9]\d*$/.test(value)))
  const creatorsByKey=new Map()
  if(stableCreatorHides.size){
    const creatorKeys=[...new Set([...expanded.flatMap(entry=>[...entry.keys].filter(k=>/^(atlas|steam|gog):/.test(k))),...allRecords.map(id=>'local:'+id)])]
    const projection=catalogCreatorProjection('k.value','NULL')
    for(const row of await all(db,`SELECT k.value AS key,${projection.identity} AS identity FROM json_each(?) k ${projection.joins}`,[JSON.stringify(creatorKeys)]))creatorsByKey.set(row.key,row.identity)
  }
  const queuedKeys=new Set(active.flatMap(row=>[...expand(keysFor(row))]))
  const queuedRecords=new Set(active.map(row=>id(row.recordId)).filter(Boolean))
  const {enabled,rules}=readBrowseBlacklist(config)
  const resolver=enabled&&rules.some(rule=>rule.kind==='tag')?(await readCanonicalTagSnapshot(db)).resolver:null
  // Rule targets are effective tags, including for the existing Browse
  // blacklist. Share the bounded catalog/local projections, never infer
  // metadata from a saved wishlist snapshot or scan the full catalog.
  const derivedKeys=new Set(),derivedRecords=new Set()
  const targets=resolver?.rulesActive?new Set(rules.filter(rule=>rule.kind==='tag')
    .flatMap(rule=>resolver.queryKeys(rule.value)).filter(tag=>resolver.ruleTargets.includes(tag))):new Set()
  if(targets.size){
    const catalogKeys=[...new Set(expanded.flatMap(entry=>[...entry.keys]))].filter(value=>!value.startsWith('f95:'))
    if(catalogKeys.length)for(const matches of (await readRuleCatalogMatches(resolver,[...targets],catalogKeys)).values())for(const match of matches)derivedKeys.add(match)
    if(allRecords.length){
      const {readLocalRuleRows}=require('./metadataTagRulePreview')
      for(const row of await readLocalRuleRows(db,new Set(allRecords)))if(resolver.derivedTags(row).some(entry=>targets.has(entry.tag)))derivedRecords.add(row.record_id)
    }
  }
  const seen=new Set(),result=[]
  for(const {row,keys} of expanded){
    if(intersects(keys,seen)||intersects(keys,derivedKeys)||intersects(keys,blockedKeys)||intersects(keys,queuedKeys)||blockedIdentities.has(row.identity_key)||blockedIdentities.has('creator:'+lower(row.creator)))continue
    const records=recordsFor(keys)
    if(id(row.localRecordId))records.add(id(row.localRecordId))
    if([...records].some(record=>installedVersionsByRecord.has(record)||queuedRecords.has(record)||derivedRecords.has(record)))continue
    if(stableCreatorHides.size){
      const canonical=['atlas','steam','gog'].map(source=>[...keys].find(value=>value.startsWith(source+':'))).find(Boolean)
      if(canonical?stableCreatorHides.has(creatorsByKey.get(canonical)):[...records].some(record=>stableCreatorHides.has(creatorsByKey.get('local:'+record))))continue
    }
    if(enabled&&rules.some(rule=>rule.kind==='tag'
      ? String(row.tags||'').split(',').some(tag=>normalizeTagText(tag).trim()===rule.value||resolver?.queryKeys(rule.value).includes(resolver.resolve(row.source,tag)))
      : lower(row[rule.kind])===rule.value))continue
    const first=kind=>[...keys].find(k=>k.startsWith(kind+':'))?.split(':')[1]
    const f95Id=id(row.f95_id)||id(first('f95'))
    const lcId=id(row.lc_id)||id(first('lewdcorner'))
    const lcAllowed=lcId&&await canUseLc(lcId)
    const lcTier=lcId?(await all(db,'SELECT tier FROM lewdcorner_data WHERE lc_id=?',[lcId]))[0]?.tier:null
    // Withheld LC-only records do not enter this queue; F95 can still offer
    // its own mirrors. Store-only games have no supported thread chooser.
    if(!f95Id&&!lcAllowed)continue
    const atlasId=id(row.atlas_id)||id(first('atlas'))
    const localRecordId=records.has(id(row.localRecordId))?id(row.localRecordId):[...records][0]??null
    const catalogRef=formatCatalogRef({kind:'atlas',id:atlasId})||row.catalog_ref
    if(!catalogRef&&!localRecordId)continue
    for(const k of keys)seen.add(k)
    result.push({...row,atlas_id:atlasId,f95_id:f95Id,lc_id:lcId,lcId,lewdCornerId:lcId,lewdcornerTier:lcTier,lcWithheld:!!lcId&&!lcAllowed,localRecordId,local_record_id:localRecordId,
      catalog_ref:catalogRef,isInstalled:false,hasInstalledVersion:false,is_installed:0})
  }
  return result
}

// Success-only installation cleanup includes every exact mapped alias, even
// when an existing uninstalled record (rather than a promotion) was used.
async function wishlistKeysForInstalledRecord(db,entries,recordId,identity={}) {
  if(!id(recordId)||!entries.length)return []
  const {expanded,expand,recordsFor}=await identityScope(db,entries,[identity])
  const installedKeys=expand(keysFor(identity))
  return expanded.filter(({row,keys})=>id(row.localRecordId)===id(recordId)||recordsFor(keys).has(id(recordId))||intersects(keys,installedKeys))
    .map(({row})=>row.identity_key)
}

// Persisted completion is the authority: a requested/ready/failed transfer
// (including a done download without a successful install) cannot clear flags.
async function clearInstalledWishlist(db,downloadId,identity={}) {
  const completed=(await all(db,"SELECT record_id FROM downloads WHERE id=? AND state='done' AND installed_at>0",[downloadId]))[0]
  if(!id(completed?.record_id))return false
  const {getWishlistEntries,removeWishlistEntry}=require('./wishlist')
  const keys=await wishlistKeysForInstalledRecord(db,await getWishlistEntries(),completed.record_id,identity)
  let removed=false
  for(const identity_key of keys){
    const result=await removeWishlistEntry({identity_key})
    removed=removed||result?.removed===true
  }
  return removed
}

module.exports={readWishlistQueue,wishlistKeysForInstalledRecord,clearInstalledWishlist}
