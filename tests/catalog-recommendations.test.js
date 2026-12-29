import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require_ = createRequire(import.meta.url)
const accountStore = require_('../electron/accounts/accountStore')
const tier = vi.spyOn(accountStore, 'hasGamesPlusAccess').mockReturnValue(false)
const dbIndex = require_('../electron/db/index')
const {getCatalogGames} = require_('../electron/db/versions')
const {rebuildCatalogIndex, markCatalogIndexStale} = require_('../electron/db/catalogIndex')
const {affinityWeight, normalizeCreator} = require_('../electron/db/catalogRecommendations')
const {addBlacklistEntry} = require_('../electron/db/blacklist')
const {addWishlistEntry, removeWishlistEntry} = require_('../electron/db/wishlist')

let dir
const run = (sql, params = []) => new Promise((resolve, reject) =>
  dbIndex.db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || [])))
const atlas = (id, title, creator, tags, external = null) => run(
  'INSERT INTO atlas_data (atlas_id,title,creator,tags,external_ids) VALUES (?,?,?,?,?)',
  [id,title,creator,tags,external])
const local = async (id, catalog, creator, rating = null, favorite = false) => {
  await run('INSERT INTO games(record_id,title,creator,is_favorite) VALUES(?,?,?,?)',
    [id,'Local '+id,creator,Number(favorite)])
  await run('INSERT INTO atlas_mappings(record_id,atlas_id) VALUES(?,?)',[id,catalog])
  await run('INSERT INTO versions(record_id,version,game_path) VALUES(?,?,?)',[id,'1',dir])
  if (rating !== null) await run('INSERT INTO game_personal_ratings(record_id,story) VALUES(?,?)',[id,rating])
}
const browse = (options = {}) => getCatalogGames(dir,false,{
  offset:0,limit:50,includeTotal:true,filters:{installState:'discovery',browseSort:'titleAsc'},...options,
})
const related = (mode, relatedTo) => getCatalogGames(dir,false,{relatedMode:mode,relatedTo})
const keys = result => result.games.map(game => game.catalogKey)

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(),'atlas-recommendations-'))
  dbIndex.initializeDatabase(dir)
  for(let i=0;i<200;i++){
    if(dbIndex.db&&(await run("SELECT name FROM sqlite_master WHERE name='catalog_index'").catch(()=>[])).length)break
    await new Promise(resolve=>setTimeout(resolve,25))
  }
  await atlas(1,'Favorite seed',' Team A ','Adventure,Universal',JSON.stringify({steam_appid:101}))
  await atlas(2,'Ordinary seed','Team B','Arcade,Universal')
  await atlas(3,'Low-rated seed','Team C','Puzzle,Universal')
  await local(101,1,'Team A',9,true)
  await local(102,2,'Team B')
  await local(103,3,'Team C',1)
  await run('INSERT INTO steam_mappings(record_id,steam_id) VALUES(101,101)')
  await addWishlistEntry({atlas_id:1,title:'Favorite seed'})
  await atlas(4,'Z Creator candidate','team a','Adventure,Universal')
  await atlas(5,'Z Similar candidate','Other','Adventure,Universal')
  await atlas(6,'Z Ordinary candidate','Other','Arcade,Universal')
  await atlas(7,'Z Low candidate','Other','Puzzle,Universal')
  await atlas(8,'Z Hidden candidate','Team A','Adventure')
  await atlas(9,'Z Wishlisted candidate','Team A','Adventure')
  await atlas(10,'Z Restricted candidate','Team A','Adventure')
  await atlas(11,'Z Unknown creator','Unknown','Adventure')
  await atlas(12,'Z Unknown other','unknown','Adventure')
  await atlas(13,'Z Prefix creator','Team A Studio','Adventure')
  await run("INSERT INTO lewdcorner_data(lc_id,atlas_id,tier) VALUES(900,10,'VIP')")
  await addBlacklistEntry({atlas_id:8,title:'Hidden candidate'})
  await addWishlistEntry({atlas_id:9,title:'Wishlisted candidate'})
  for(let id=20;id<85;id++)await atlas(id,'A Filler '+id,'Fixture','Universal')
  await rebuildCatalogIndex()
}, 30000)

afterAll(async()=>{
  tier.mockRestore()
  if(dbIndex.db)await new Promise(resolve=>dbIndex.db.close(resolve))
  fs.rmSync(dir,{recursive:true,force:true})
})

test('personal ratings, favorite and ASCII creator identity distinguish low and absent signals',()=>{
  expect(affinityWeight(true,9)).toBeGreaterThan(affinityWeight(false,9))
  expect(affinityWeight(false,9)).toBeGreaterThan(affinityWeight(false,null))
  expect(affinityWeight(false,1)).toBeLessThan(affinityWeight(false,0))
  expect(normalizeCreator(' TEAM A ')).toBe('team a')
  expect(normalizeCreator('Unknown')).toBe('')
})

test('real catalog ranking runs before pagination, filters, Skip, and access gate remain live',async()=>{
  const ordinary=await browse()
  expect(keys(ordinary)).not.toContain('atlas:4')
  const ordered=await browse({recommendedOrder:true,refreshAffinity:true})
  expect(keys(ordered)[0]).toBe('atlas:4')
  expect(keys(ordered).indexOf('atlas:5')).toBeLessThan(keys(ordered).indexOf('atlas:6'))
  expect(keys(ordered).indexOf('atlas:6')).toBeLessThan(keys(ordered).indexOf('atlas:7'))
  for(const id of [1,2,3,8,9,10])expect(keys(ordered)).not.toContain('atlas:'+id)
  expect(ordered.total).toBe(ordinary.total)
  const skipped=await browse({recommendedOrder:true,discoveryExcludedKeys:['atlas:4']})
  expect(keys(skipped)).not.toContain('atlas:4')
  const filtered=await browse({recommendedOrder:true,filters:{installState:'discovery',tags:['arcade'],browseSort:'titleAsc'}})
  expect(keys(filtered)).toEqual(['atlas:6'])
})

test('same creator and similar are bounded and disjoint, unknown creators do not match',async()=>{
  const creator=await related('creator',{recordId:101})
  expect(keys(creator)).toEqual(expect.arrayContaining(['atlas:4','atlas:9']))
  expect(creator.games.find(x=>x.catalogKey==='atlas:9').isWishlisted).toBe(true)
  for(const id of [1,5,8,10,13])expect(keys(creator)).not.toContain('atlas:'+id)
  const similar=await related('similar',{catalogKey:'atlas:1'})
  expect(keys(similar)).toContain('atlas:5')
  for(const key of keys(creator))expect(keys(similar)).not.toContain(key)
  expect(keys(similar)).not.toContain('atlas:1')
  expect(similar.games.length).toBeLessThanOrEqual(12)
  expect(keys(await related('creator',{catalogKey:'atlas:11'}))).toEqual([])
  expect(keys(await related('similar',{catalogKey:'atlas:11'}))).toContain('atlas:12')
})

test('refresh reflects changed wishlist and a cold index never exposes an unrestricted related page',async()=>{
  await removeWishlistEntry({atlas_id:9})
  const result=await browse({recommendedOrder:true,refreshAffinity:true})
  expect(keys(result)).toContain('atlas:9')
  await markCatalogIndexStale('fixture fallback')
  expect(keys(await related('creator',{recordId:101}))).toEqual([])
  expect(keys(await browse({recommendedOrder:true}))).toEqual(keys(await browse()))
})
