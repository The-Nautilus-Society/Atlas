import {expect,test} from 'vitest'
import sqlite3 from 'sqlite3'
const {CANONICAL_TAGS_DDL,composeTagMappings,createCanonicalTagResolver,projectTagPreferences,readCanonicalTagState,saveCanonicalTagState}=require('../electron/db/canonicalTags')
const {TAG_PREFERENCES_DDL,saveTagPreference,readTagPreferenceSnapshot}=require('../electron/db/tagPreferences')
const exec=(db,sql)=>new Promise((resolve,reject)=>db.exec(sql,err=>err?reject(err):resolve()))

test('source-specific aliases override global ones, dedupe canonical postings and use shared display casing',()=>{
  const resolver=createCanonicalTagResolver({
    names:[{tag:'visual novel',display:'Visual Novel'},{tag:'virtual network',display:'Virtual Network'}],
    aliases:[{source:'',alias:'VN',canonical:'visual novel'},{source:'steam',alias:'VN',canonical:'virtual network'}],
  })
  expect(resolver.resolve('atlas',' VN ')).toBe('visual novel')
  expect(resolver.resolve('steam','vn')).toBe('virtual network')
  expect(resolver.canonicalize(['atlas','VN, Visual-Novel, Quiet_Scenes, ;literal|tag'],
    ['f95','visual_novel'],['steam','VN'])).toEqual([
    {tag:'visual novel',display:'Visual Novel'},{tag:'quiet scenes',display:'Quiet Scenes'},
    {tag:';literal|tag',display:';Literal|Tag'},{tag:'virtual network',display:'Virtual Network'},
  ])
  expect(createCanonicalTagResolver().canonicalize(['local',' Original Tag , original_tag'])).toEqual([{tag:'original tag',display:'Original Tag'}])
})

test('invalid, self, duplicate, chained, cyclic and cross-source ambiguous targets are rejected without rewriting raw input',()=>{
  const alias=(source,alias,canonical)=>({source,alias,canonical})
  for(const aliases of [
    [alias('','a','a')],[alias('invalid','a','b')],[alias('','a,b','c')],
    [alias('','a','b'),alias('','A','c')],
    [alias('','a','b'),alias('','b','c')],
    [alias('f95','a','b'),alias('','b','a')],
    [alias('','a','b'),alias('steam','b','c')],
  ]) expect(()=>createCanonicalTagResolver({aliases})).toThrow()
})

test('conflicting raw preferences require explicit selection, no preference ownership inferred for provider-only aliases, and undo preserves both',async()=>{
  const db=new sqlite3.Database(':memory:')
  try {
    await exec(db,TAG_PREFERENCES_DDL)
    await exec(db,CANONICAL_TAGS_DDL)
    await saveTagPreference(db,{tag:'vn',rating:4,description:'First note'})
    await saveTagPreference(db,{tag:'visual novel',favorite:true,rating:-2,description:'Second note'})
    const before=(await readTagPreferenceSnapshot(db)).rows
    const provider={aliases:[{source:'f95',alias:'vn',canonical:'visual novel'}]}
    expect(projectTagPreferences(createCanonicalTagResolver(provider),before).preferences).toEqual(before)
    const global={aliases:[{source:'',alias:'vn',canonical:'visual novel'}]}
    expect(projectTagPreferences(createCanonicalTagResolver(global),before).conflicts).toHaveLength(1)
    await expect(saveCanonicalTagState(db,0,global)).rejects.toThrow('conflicting')
    expect((await readCanonicalTagState(db)).revision).toBe(0)
    const selected=await saveCanonicalTagState(db,0,{...global,choices:{'visual novel':'vn'}})
    expect(await readCanonicalTagState(db)).toEqual(selected)
    expect(projectTagPreferences(createCanonicalTagResolver(selected),before,selected.choices)).toEqual({
      preferences:[{tag:'visual novel',favorite:0,rating:4,description:'First note'}],conflicts:[],
    })
    expect((await readTagPreferenceSnapshot(db)).rawRows).toEqual(before)
    expect((await readTagPreferenceSnapshot(db)).rows).toEqual([{tag:'visual novel',favorite:0,rating:4,description:'First note'}])
    await expect(saveCanonicalTagState(db,0,{})).rejects.toThrow('changed')
    const undone=await saveCanonicalTagState(db,1,{})
    expect(undone.revision).toBe(2)
    expect(projectTagPreferences(createCanonicalTagResolver(undone),before).preferences).toEqual(before)
    expect((await readTagPreferenceSnapshot(db)).rows).toEqual(before)
  } finally {await new Promise(resolve=>db.close(resolve))}
})


test('read-only defaults respect local overrides, disablement and conflicting preferences without rewriting them',()=>{
  const defaults=[{source:'',alias:'spacecraft',canonical:'space ship'},{source:'f95',alias:'vn',canonical:'visual novel'}]
  const raw=[{tag:'spacecraft',favorite:1,rating:2,description:'One'},{tag:'space ship',favorite:0,rating:4,description:'Two'}]
  const pending=composeTagMappings({},raw,defaults)
  expect(pending.pending).toEqual([{...defaults[0],reason:'preference-conflict'}])
  expect(pending.resolver.resolve('f95','vn')).toBe('visual novel')
  expect(pending.resolver.resolve('atlas','spacecraft')).toBe('spacecraft')
  const chosen=composeTagMappings({choices:{'space ship':'spacecraft'}},raw,defaults)
  expect(chosen.resolver.resolve('atlas','spacecraft')).toBe('space ship')
  expect(chosen.generation).not.toBe(pending.generation)
  const personal=composeTagMappings({
    names:[{tag:'space ship',display:'Star Vessel'}],
    aliases:[{source:'f95',alias:'vn',canonical:'virtual network'}],
    disabled:[{source:'',alias:'spacecraft'}],
  },raw,defaults)
  expect(personal.resolver.resolve('f95','vn')).toBe('virtual network')
  expect(personal.resolver.resolve('atlas','spacecraft')).toBe('spacecraft')
  expect(personal.resolver.queryKeys('Star Vessel')).toEqual(['space ship'])
  expect(personal.resolver.queryKeys('Space Ship')).toEqual(['space ship'])
})


test('packaged contextual defaults preserve distinct canonical size keys, provider scopes and unrelated terms',()=>{
  const {resolver}=composeTagMappings({})
  const map=require('../electron/config/tagSizeAliases.json')
  expect(Object.keys(map)).toHaveLength(285)
  expect(new Set(Object.values(map)).size).toBe(15)
  expect(Object.keys(map).every(alias=>!Object.values(map).includes(alias))).toBe(true)
  expect(resolver.resolve('atlas','BIGTITS')).toBe('large breasts')
  expect(resolver.resolve('local','huge breasts')).toBe('huge breasts')
  expect(resolver.resolve('steam','big tits')).toBe('big tits')
  expect(resolver.resolve('f95','NTR')).toBe('netorare')
  expect(resolver.resolve('f95','NTS')).toBe('nts')
  expect(resolver.resolve('atlas','futanari')).not.toBe(resolver.resolve('atlas','futa shemale'))
})


test('explicit local aliases carry prior personal preferences unless two raw rows conflict; provider-only aliases never presume ownership',()=>{
  const defaults=[{source:'local',alias:'spacecraft',canonical:'space ship'},{source:'f95',alias:'spacecraft',canonical:'space ship'}]
  const one=[{tag:'spacecraft',favorite:1,rating:3,description:'My local note'}]
  const resolved=composeTagMappings({},one,defaults)
  expect(projectTagPreferences(resolved.resolver,one).preferences).toEqual([{...one[0],tag:'space ship'}])
  const two=[...one,{tag:'space ship',favorite:0,rating:-2,description:'Other note'}]
  const blocked=composeTagMappings({},two,defaults)
  expect(blocked.pending).toEqual([{...defaults[0],reason:'preference-conflict'}])
  expect(blocked.resolver.resolve('f95','spacecraft')).toBe('space ship')
  expect(projectTagPreferences(blocked.resolver,two).preferences).toEqual(two)
})
