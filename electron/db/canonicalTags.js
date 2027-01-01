'use strict'

const { normalizeTagText, splitTagSources } = require('./tagTokens')
const { defaultTagDisplay } = require('../utils/tagDisplay.mjs')
const {createHash}=require('node:crypto')
const {DEFAULT_TAG_ALIASES}=require('./canonicalTagDefaults')
const { withDbTransaction } = require('./writeLock')
const {normalizeMetadataTagRules,createMetadataTagEvaluator}=require('./metadataTagRules')

// Sparse client-owned overlay. Provider fields and preference rows remain raw;
// a future projection rebuild consumes the whole immutable revision.
const CANONICAL_TAGS_DDL = `CREATE TABLE IF NOT EXISTS canonical_tag_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  revision INTEGER NOT NULL CHECK(revision>0),
  state TEXT NOT NULL
)`
const SOURCES = new Set(['', 'atlas', 'f95', 'lewdcorner', 'steam', 'gog', 'local'])
const key = value => {
  const normalized = typeof value === 'string' ? normalizeTagText(value) : ''
  if (!normalized || normalized.length > 200 || /[,\0]/.test(normalized)) throw Error('Enter one valid tag')
  return normalized
}
const pair = (source, tag) => JSON.stringify([source, tag])

function createCanonicalTagResolver(state = {}) {
  const rules=normalizeMetadataTagRules(state.rules||[])
  const evaluateRules=createMetadataTagEvaluator(rules)
  const rulesActive=rules.some(rule=>rule.enabled)
  const aliases = new Map(), names = new Map(), displayKeys = new Map(), targets = new Set()
  for (const entry of state.names || []) {
    const tag = key(entry.tag)
    const display = typeof entry.display === 'string' ? entry.display.trim() : ''
    const displayKey = key(display)
    if (displayKeys.has(displayKey)) throw Error('Duplicate canonical display name')
    displayKeys.set(displayKey, tag)
    targets.add(tag)
    if (names.has(tag)) throw Error('Duplicate canonical name')
    names.set(tag, display)
  }
  for (const entry of state.aliases || []) {
    if (!SOURCES.has(entry.source)) throw Error('Unknown tag source')
    const alias = key(entry.alias), canonical = key(entry.canonical)
    const id = pair(entry.source, alias)
    if (aliases.has(id) || alias === canonical) throw Error('Duplicate or self alias')
    aliases.set(id, canonical)
    targets.add(canonical)
  }
  for(const [label,tag] of displayKeys)if(targets.has(label)&&label!==tag)throw Error('Leader belongs to another canonical tag')
  const resolve = (source, raw) => {
    const tag = normalizeTagText(raw)
    return aliases.get(pair(source, tag)) || aliases.get(pair('', tag)) || tag
  }
  // Direct aliases only. Reject chains/cycles instead of silently changing an
  // existing canonical target. A merge editor can explicitly flatten them.
  for (const [id, canonical] of aliases) {
    const [source] = JSON.parse(id)
    for (const scope of source ? [source] : SOURCES) {
      if (resolve(scope, canonical) !== canonical) throw Error('Alias target is itself an alias')
    }
  }
  const canonicalize = (...sources) => {
    const seen = new Set(), result = []
    for (const [source, value] of sources) {
      for (const raw of String(value ?? '').split(',')) {
        const tag = normalizeTagText(raw)
        if (!tag) continue
        const canonical = resolve(source, tag)
        if (seen.has(canonical)) continue
        seen.add(canonical)
        result.push({tag:canonical,display:names.get(canonical) || defaultTagDisplay(canonical)})
      }
    }
    return result
  }
  // Source-less UI queries refer to a canonical name first. A legacy raw
  // provider-only synonym may match multiple targets, without merging them.
  const queryKeys = raw => {
    const tag = normalizeTagText(raw)
    if (!tag) return []
    if (targets.has(tag)) return [tag]
    if (displayKeys.has(tag)) return [displayKeys.get(tag)]
    const global = resolve('',tag)
    return [...new Set([global,...[...SOURCES].map(source=>resolve(source,tag))])]
  }
  // Reverse only the requested canonical terms for the live SQL fallback.
  // Existing source-aware aliases override a global alias in that source.
  const reverse=new Map()
  for(const id of aliases.keys()){
    const [scope,alias]=JSON.parse(id)
    for(const source of scope?[scope]:SOURCES){
      const key=pair(source,resolve(source,alias))
      if(!reverse.has(key))reverse.set(key,new Set())
      reverse.get(key).add(alias)
    }
  }
  const sourceTerms=(source,keys)=>[...new Set(keys.flatMap(tag=>[tag,...reverse.get(pair(source,tag))||[]]))].filter(tag=>keys.includes(resolve(source,tag)))
  const tagText = (...sources) => {
    const terms = canonicalize(...sources)
    return terms.map(({tag,display})=>tag===normalizeTagText(display)?display:tag+', '+display).join(', ')
  }
  // Expand only the query labels that can actually match these canonical
  // tags. Local JS filters use these lightweight values, never extra DB reads.
  const aliasesByQueryKey=new Map()
  for(const id of aliases.keys()){
    const [,alias]=JSON.parse(id)
    for(const tag of queryKeys(alias)){
      if(!aliasesByQueryKey.has(tag))aliasesByQueryKey.set(tag,new Set())
      aliasesByQueryKey.get(tag).add(alias)
    }
  }
  const queryLabels=entries=>[...new Set(entries.flatMap(entry=>[entry.tag,entry.display,...aliasesByQueryKey.get(entry.tag)||[]]))]
  const display=tag=>names.get(tag)||defaultTagDisplay(tag)
  // Rule targets are canonical identities, not display-leader spellings.
  // Renaming a leader changes presentation only, never rule membership.
  const ruleTargets=[...new Set(rules.filter(rule=>rule.enabled).map(rule=>resolve('local',rule.tag)))]
  const derivedTags=metadata=>{
    // A locally registered Games+ only title can still exist in Library, but
    // inaccessible provider metadata must not produce new visible tag facts.
    if(metadata?.lcWithheld&&!metadata.f95_id&&!metadata.steam_id&&!metadata.gog_id)return []
    const result=new Map()
    for(const {tag:raw,ruleIds} of evaluateRules(metadata)){
      const tag=resolve('local',raw)
      if(!result.has(tag))result.set(tag,{tag,display:display(tag),ruleIds:[],derivedOnly:true})
      result.get(tag).ruleIds.push(...ruleIds)
    }
    return [...result.values()]
  }
  const projectDerived=(metadata,rawEntries)=>{
    if(!rulesActive)return rawEntries
    const entries=new Map(rawEntries.map(entry=>[entry.tag,entry]))
    for(const derived of derivedTags(metadata)){
      const raw=entries.get(derived.tag)
      entries.set(derived.tag,raw?{...raw,ruleIds:derived.ruleIds,derivedOnly:false}:derived)
    }
    return [...entries.values()]
  }
  const projectTags=(metadata,...sources)=>projectDerived(metadata,canonicalize(...sources))
  const queryMap=()=>Object.fromEntries([...new Set([...aliasesByQueryKey.keys(),...names.keys(),...ruleTargets])].map(tag=>[tag,queryLabels([{tag,display:display(tag)}])]))
  const searchCandidates=new Set([...targets,...displayKeys.keys(),...aliasesByQueryKey.values(),...ruleTargets,...ruleTargets.map(tag=>normalizeTagText(display(tag)))].flatMap(x=>x instanceof Set?[...x]:[x]))
  const searchKeys=term=>{
    const needle=normalizeTagText(term)
    if(!needle)return []
    const candidates=searchCandidates
    return [...new Set([...candidates].filter(label=>label.includes(needle)).flatMap(queryKeys))]
  }
  const preferenceKey = raw => displayKeys.get(normalizeTagText(raw)) || resolve('local',raw)
  return {resolve,canonicalize,queryKeys,sourceTerms,tagText,queryLabels,queryMap,display,searchKeys,preferenceKey,rules,rulesActive,ruleTargets,derivedTags,projectTags,projectDerived,active:!!(aliases.size||names.size||rulesActive)}
}

// A preference is local user data; explicit local/global aliases apply, but
// a provider-only synonym cannot silently claim a source-less local note.
function projectTagPreferences(resolver, rows, choices = {}) {
  const grouped = new Map()
  for (const row of rows) {
    const tag = resolver.resolve('local', row.tag)
    if (!grouped.has(tag)) grouped.set(tag, [])
    grouped.get(tag).push(row)
  }
  const preferences = [], conflicts = []
  for (const [tag, candidates] of grouped) {
    const conflict = candidates.length > 1
    const selected = Object.hasOwn(choices,tag) && candidates.find(row=>row.tag===choices[tag])
    if (conflict && !selected) {
      conflicts.push({tag,candidates})
      continue
    }
    preferences.push({...(selected || candidates[0]),tag})
  }
  return {preferences,conflicts}
}


// Packaged defaults are a baseline, never persisted over personal mappings.
// Conflicting personal preferences or a cycle introduced by a later baseline
// remain reviewable pending defaults; no raw rating/note is silently selected.
function composeTagMappings(state, rawRows=[], defaults=DEFAULT_TAG_ALIASES) {
  const local=state.aliases||[],disabled=new Set((state.disabled||[]).map(entry=>pair(entry.source,entry.alias)))
  const localKeys=new Set(local.map(entry=>pair(entry.source,entry.alias)))
  const candidates=defaults.filter(entry=>!disabled.has(pair(entry.source,entry.alias))&&!localKeys.has(pair(entry.source,entry.alias)))
  const pending=[]
  createCanonicalTagResolver(state)
  const build=aliases=>createCanonicalTagResolver({...state,aliases})
  // Normal path: one immutable resolver for all curated defaults. Only a local
  // graph collision requires isolating individual defaults, never every scroll.
  let aliases=[...local,...candidates],resolver
  try{resolver=build(aliases)}
  catch{
    aliases=[...local]
    const append=entries=>{
      if(!entries.length)return
      try{build([...aliases,...entries]);aliases.push(...entries)}
      catch{
        if(entries.length===1)pending.push({...entries[0],reason:'mapping-conflict'})
        else {const mid=Math.floor(entries.length/2);append(entries.slice(0,mid));append(entries.slice(mid))}
      }
    }
    append(candidates)
    resolver=build(aliases)
  }
  const blocked=new Set(projectTagPreferences(resolver,rawRows,state.choices).conflicts.map(row=>row.tag))
  if(blocked.size){
    aliases=aliases.filter(entry=>{
      if((entry.source&&entry.source!=='local')||!blocked.has(entry.canonical)||localKeys.has(pair(entry.source,entry.alias)))return true
      pending.push({...entry,reason:'preference-conflict'})
      return false
    })
    resolver=build(aliases)
  }
  const hash=createHash('sha256').update(JSON.stringify(aliases.slice().sort((a,b)=>pair(a.source,a.alias).localeCompare(pair(b.source,b.alias)))))
  // Preserve the old generation when all rules are disabled. Draft edits,
  // disabled rules, leader renames and provenance-only reordering do not
  // invalidate a catalog merely because the canonical revision changed.
  const effectiveRules=[...new Set(resolver.rules.filter(rule=>rule.enabled).map(rule=>JSON.stringify({
    tag:resolver.resolve('local',rule.tag),match:rule.match,conditions:rule.conditions.map(condition=>JSON.stringify(condition)).sort(),
  })))].sort()
  if(effectiveRules.length)hash.update('\0rules:').update(JSON.stringify(effectiveRules))
  const generation=hash.digest('hex')
  return {resolver,aliases,pending,generation}
}

const get = (db, sql, params=[]) => new Promise((resolve,reject)=>
  db.get(sql,params,(error,row)=>error ? reject(error) : resolve(row)))
const all = (db, sql) => new Promise((resolve,reject)=>
  db.all(sql,[],(error,rows)=>error ? reject(error) : resolve(rows)))

async function readCanonicalTagState(db) {
  let row
  try { row = await get(db,'SELECT revision,state FROM canonical_tag_state WHERE singleton=1') }
  catch(error) {
    // Older standalone fixtures/legacy databases may not have initialized yet.
    if (!/no such table: canonical_tag_state/.test(error.message)) throw error
  }
  return row ? {rules:[],revision:row.revision,...JSON.parse(row.state)} : {revision:0,names:[],aliases:[],choices:{},disabled:[],rules:[],previous:null}
}

const snapshots = new WeakMap()
function readCanonicalTagSnapshot(db) {
  if (!snapshots.has(db)) {
    const pending = Promise.all([readCanonicalTagState(db),rawPreferenceRows(db)]).then(([state,rows])=>{
      const composed=composeTagMappings(state,rows)
      return {...state,resolver:composed.resolver,effectiveAliases:composed.aliases,pendingDefaults:composed.pending,generation:composed.generation}
    })
    snapshots.set(db,pending)
    pending.catch(()=>{if(snapshots.get(db)===pending)snapshots.delete(db)})
  }
  return snapshots.get(db)
}

function cleanTagState(state) {
  const {names=[],aliases=[],choices={},disabled=[],rules=[]}=state||{}
  if(!Array.isArray(names)||!Array.isArray(aliases)||!Array.isArray(disabled)||!choices||typeof choices!=='object'||Array.isArray(choices)||
      names.length>5000||aliases.length>5000||disabled.length>5000||Object.keys(choices).length>5000)throw Error('Invalid tag mappings')
  const clean={
    rules:normalizeMetadataTagRules(rules),
    names:names.map(entry=>({tag:key(entry.tag),display:typeof entry.display==='string'?entry.display.trim():''})),
    aliases:aliases.map(entry=>({source:entry.source,alias:key(entry.alias),canonical:key(entry.canonical)})),
    choices:Object.fromEntries(Object.entries(choices).map(([tag,choice])=>[key(tag),key(choice)])),
    disabled:disabled.map(entry=>{
      if(!SOURCES.has(entry.source))throw Error('Unknown tag source')
      return {source:entry.source,alias:key(entry.alias)}
    }),
  }
  createCanonicalTagResolver(clean)
  return clean
}
async function rawPreferenceRows(db){
  try{return await all(db,'SELECT tag,favorite,rating,description FROM tag_preferences ORDER BY tag')}
  catch(error){if(!/no such table: tag_preferences/.test(error.message))throw error;return []}
}
// Compare-and-swap prevents a stale preview (including an undo) replacing a
// more recent mapping. Store the preference choice, never overwrite either row.
async function saveCanonicalTagState(db, expectedRevision, state, {ruleEdit=false}={}) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision<0) throw Error('Invalid tag revision')
  const saved = await withDbTransaction('canonicalTags.save',db,async run=>{
    const current = await readCanonicalTagState(db)
    if (current.revision!==expectedRevision) throw Error('Tag mappings changed. Review again.')
    // Alias editors and their undo must not overwrite a separately saved rule
    // draft. Rules update the same CAS revision but leave aliases/undo intact.
    const clean=ruleEdit?cleanTagState({...current,rules:state.rules}):cleanTagState({...state,rules:current.rules||[]})
    const resolver=createCanonicalTagResolver(clean)
    const rows = await rawPreferenceRows(db)
    const {conflicts} = projectTagPreferences(resolver,rows,clean.choices)
    if (conflicts.length) throw Error('Resolve conflicting tag preferences first')
    const revision = expectedRevision+1
    const previous=ruleEdit?current.previous:cleanTagState(current)
    const stored={...clean,previous}
    await run(`INSERT INTO canonical_tag_state(singleton,revision,state) VALUES(1,?,?)
      ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision,state=excluded.state`,
      [revision,JSON.stringify(stored)])
    return {revision,...stored}
  })
  snapshots.delete(db)
  return saved
}

async function previewCanonicalTagState(db,expectedRevision,state) {
  const current=await readCanonicalTagState(db)
  if(current.revision!==expectedRevision)throw Error('Tag mappings changed. Review again.')
  const clean=cleanTagState({...state,rules:current.rules||[]})
  const rawRows=await rawPreferenceRows(db)
  const proposed=composeTagMappings({...clean,revision:expectedRevision},rawRows)
  const before=composeTagMappings(current,rawRows)
  const {conflicts}=projectTagPreferences(proposed.resolver,rawRows,clean.choices)
  // Preview each lightweight title's source terms once. Indexed counts alone
  // lose provider provenance; no path probing or per-title SQL is needed.
  const gamesPlus=require('../accounts/accountStore').hasGamesPlusAccess()
  const sources=await all(db,`
    SELECT 'atlas:'||a.atlas_id AS identity,'atlas' AS source,a.tags FROM atlas_data a WHERE a.tags IS NOT NULL
    UNION ALL SELECT COALESCE('atlas:'||a.atlas_id,'f95:'||f.f95_id),'f95',f.tags FROM f95_zone_data f LEFT JOIN atlas_data a ON a.atlas_id=f.atlas_id WHERE f.tags IS NOT NULL
    UNION ALL SELECT COALESCE('atlas:'||a.atlas_id,'lewdcorner:'||l.lc_id),'lewdcorner',l.tags FROM lewdcorner_data l LEFT JOIN atlas_data a ON a.atlas_id=l.atlas_id WHERE l.tags IS NOT NULL ${gamesPlus?'':"AND l.tier='Free'"}
    UNION ALL SELECT COALESCE('atlas:'||a.atlas_id,'lewdcorner:'||l.lc_id),'lewdcorner',l.prefixes FROM lewdcorner_data l LEFT JOIN atlas_data a ON a.atlas_id=l.atlas_id WHERE l.prefixes IS NOT NULL ${gamesPlus?'':"AND l.tier='Free'"}
    UNION ALL SELECT COALESCE('atlas:'||a.atlas_id,'steam:'||s.steam_id),'steam',s.tags FROM steam_data s LEFT JOIN atlas_data a ON a.atlas_id=s.atlas_id WHERE s.tags IS NOT NULL
    UNION ALL SELECT COALESCE('atlas:'||a.atlas_id,'gog:'||g.gog_id),'gog',g.tags FROM gog_data g LEFT JOIN atlas_data a ON a.atlas_id=g.atlas_id WHERE g.tags IS NOT NULL
    UNION ALL SELECT 'local:'||record_id,'local',tags FROM game_metadata_overrides WHERE tags IS NOT NULL
    UNION ALL SELECT 'local:'||tm.record_id,'local',GROUP_CONCAT(t.tag) FROM tag_mappings tm JOIN tags t ON t.tag_id=tm.tag_id
      WHERE NOT EXISTS(SELECT 1 FROM game_metadata_overrides o WHERE o.record_id=tm.record_id AND o.tags IS NOT NULL)
        AND NOT EXISTS(SELECT 1 FROM atlas_mappings m WHERE m.record_id=tm.record_id)
        AND NOT EXISTS(SELECT 1 FROM f95_zone_mappings m WHERE m.record_id=tm.record_id)
        AND NOT EXISTS(SELECT 1 FROM lewdcorner_mappings m WHERE m.record_id=tm.record_id)
        AND NOT EXISTS(SELECT 1 FROM steam_mappings m WHERE m.record_id=tm.record_id)
        AND NOT EXISTS(SELECT 1 FROM gog_mappings m WHERE m.record_id=tm.record_id)
      GROUP BY tm.record_id
  `)
  const affected=new Set()
  for(let i=0;i<sources.length;i++){
    const row=sources[i]
    if(JSON.stringify(before.resolver.canonicalize([row.source,row.tags]))!==JSON.stringify(proposed.resolver.canonicalize([row.source,row.tags])))affected.add(row.identity)
    if(i%500===0)await new Promise(resolve=>setImmediate(resolve))
  }
  // Catalog and local override identities are reported separately to avoid
  // pretending a local override is a second public title.
  return {state:clean,revision:current.revision,conflicts,pending:proposed.pending,
    catalogTitles:[...affected].filter(id=>!id.startsWith('local:')).length,
    localOverrides:[...affected].filter(id=>id.startsWith('local:')).length}
}
async function readTagManager(db) {
  const {resolver,effectiveAliases,pendingDefaults,generation,...state}=await readCanonicalTagSnapshot(db)
  const {rows}=await require('./tagPreferences').readTagPreferenceSnapshot(db)
  const known=await require('./tagOverrides').getKnownTagEntries()
  const entries=new Map(known.map(entry=>[entry.tag,{...entry}]))
  const include=tag=>{
    if(!entries.has(tag))entries.set(tag,{tag,display:resolver.display(tag),spellings:[]})
  }
  for(const entry of effectiveAliases)include(entry.canonical)
  for(const entry of state.names)include(entry.tag)
  for(const tag of resolver.ruleTargets)include(tag)
  for(const entry of rows)include(entry.tag)
  const mappedGlossary=new Map()
  for(const entry of effectiveAliases){
    if(!mappedGlossary.has(entry.alias))mappedGlossary.set(entry.alias,new Set())
    mappedGlossary.get(entry.alias).add(entry.canonical)
  }
  for(const tag of Object.keys(require('../config/tagDescriptions.json'))){
    const targets=mappedGlossary.get(tag)
    if(targets)for(const canonical of targets)include(canonical)
    else include(resolver.resolve('',tag))
  }
  const status=await require('./catalogIndex').getCatalogIndexStatus({readOnly:true})
  const gamesPlus=require('../accounts/accountStore').hasGamesPlusAccess()
  const counts=status.ready?new Map((await all(db,`SELECT cit.tag,COUNT(*) AS count FROM catalog_index_tags cit
    JOIN catalog_index ci ON ci.catalog_key=cit.catalog_key LEFT JOIN lewdcorner_data l ON l.lc_id=ci.lc_id
    ${gamesPlus?'':"WHERE ci.lc_id IS NULL OR l.tier='Free'"} GROUP BY cit.tag`)).map(row=>[row.tag,row.count])):null
  const preferences=new Map(rows.map(row=>[row.tag,row]))
  for(const entry of entries.values()){
    entry.catalogCount=counts?(counts.get(entry.tag)||0):null
    entry.favorite=!!preferences.get(entry.tag)?.favorite
    entry.rating=preferences.get(entry.tag)?.rating||0
    delete entry.count // provider row occurrences are not title counts
  }
  return {state,effectiveAliases,pendingDefaults,defaults:DEFAULT_TAG_ALIASES,entries:[...entries.values()].sort((a,b)=>a.display.localeCompare(b.display)),generation}
}
// Local tag_mappings historically caches provider terms as well as user tags.
// Don't resolve a cached copy as a separate local tag if the provider supplied
// the same raw token. Explicit overrides remain source-less/local user edits.
function canonicalRawGameTags(resolver, row) {
  if (row.tag_override != null && !row.isCatalogEntry) return resolver.canonicalize(['local',row.tag_override])
  const standalone = row.isCatalogEntry && row.atlas_id == null
  if(standalone&&row.source==='lewdcorner'&&row.lcWithheld)return []
  const sources = standalone
    ? [[row.source,row.tags || row.f95_tags],['lewdcorner',row.lewdcornerPrefixes]]
    : [['atlas',row.atlas_tags ?? (row.isCatalogEntry ? row.tags : null)],['f95',row.f95_tags],
        ['lewdcorner',row.lewdcornerTags ?? row.lc_tags],['lewdcorner',row.lewdcornerPrefixes],['steam',row.steam_tags],['gog',row.gog_tags]]
  if (!row.isCatalogEntry && !row.lcWithheld) {
    const providerTokens=new Set(splitTagSources(...sources.map(([,value])=>value)))
    const local=String(row.local_tags ?? row.tags ?? '').split(',').filter(value=>!providerTokens.has(normalizeTagText(value)))
    sources.push(['local',local.join(',')])
  }
  return resolver.canonicalize(...sources)
}
function canonicalGameTags(resolver,row) {
  if(row.isCatalogEntry&&row.atlas_id==null&&row.source==='lewdcorner'&&row.lcWithheld)return []
  return resolver.projectDerived(row,canonicalRawGameTags(resolver,row))
}
module.exports = {canonicalRawGameTags,readTagManager,DEFAULT_TAG_ALIASES,composeTagMappings,previewCanonicalTagState,canonicalGameTags,CANONICAL_TAGS_DDL,createCanonicalTagResolver,projectTagPreferences,readCanonicalTagState,readCanonicalTagSnapshot,saveCanonicalTagState}
