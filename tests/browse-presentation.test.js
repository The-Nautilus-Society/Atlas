import { afterAll, beforeAll, expect, test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { waitForSchema, closeFixture } from './sqlite-fixture.js'
import { getNewestVersion } from '../src/components/library/bannerLayout/bannerFieldResolvers.js'
import { buildGameContextMenu } from '../src/components/library/gameContextMenu.js'
const dbIndex = require('../electron/db/index')
const { getGames } = require('../electron/db/versions')
const { linkedBrowseRecordIds, mergeBrowsePresentation } = require('../electron/db/catalogPresentation')
let dir
const run = (sql,args=[]) => new Promise((resolve,reject)=>dbIndex.db.run(sql,args,e=>e?reject(e):resolve()))
beforeAll(async()=>{
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-card-'))
  dbIndex.initializeDatabase(dir)
  await waitForSchema(dbIndex.db, 'SELECT record_id FROM games LIMIT 0')
  await run("INSERT INTO games (record_id,title,creator,total_playtime,is_favorite) VALUES (11,'One','QA',135,1),(22,'Two','QA',10,0)")
  await run("INSERT INTO versions (record_id,version,game_path) VALUES (11,'1.0','example'),(22,'2.0','other')")
})
afterAll(async()=>closeFixture(dbIndex.db,dir))
test('real local SQLite projection returns only selected ids; invalid/empty scopes never fall back to all',async()=>{
  const args=[dir,false,0,null,{includeUninstalled:true,skipPathValidation:true}]
  expect((await getGames(...args,[11,11,-1,NaN,1.5,Number.MAX_SAFE_INTEGER+1])).map(x=>x.record_id)).toEqual([11])
  const [game]=await getGames(...args,[11])
  expect(game.versions.map(v=>v.version)).toEqual(['1.0'])
  expect(await getGames(...args,[])).toEqual([])
  expect(await getGames(...args,[-1,NaN,'11'])).toEqual([])
  expect(await getGames(...args,{})).toEqual([])
  expect(await getGames(...args)).toHaveLength(2)
})
test('exact mapped local rows supply only display data, keep actual scope and synthetic catalog identity',()=>{
  const rows=[{record_id:'atlas:1',localRecordId:11,atlas_id:1,hasInstalledVersion:false,versionCount:0,isUpdateAvailable:false,banner_candidates:['remote']},{record_id:'atlas:2'}]
  expect(linkedBrowseRecordIds([...rows,{localRecordId:11},{localRecordId:-1}])).toEqual([11])
  const [mapped,unmapped]=mergeBrowsePresentation(rows,[{record_id:11,is_favorite:1,total_playtime:135,personalRatingOverall:8,banner_url:'local',localBannerVerified:true,versions:[{exec_path:'private'}],hasInstalledVersion:true,isUpdateAvailable:true}])
  expect(mapped).toMatchObject({record_id:'atlas:1',atlas_id:1,localRecordId:11,isFavorite:true,totalPlaytime:135,personalRatingOverall:8,banner_candidates:['local','remote'],hasLocalBannerData:true,hasInstalledVersion:false,versionCount:0,isUpdateAvailable:false})
  expect(mapped.versions).toBeUndefined()
  expect(unmapped).toBe(rows[1])
  expect(mergeBrowsePresentation(rows,[])).toEqual(rows)
})
test('display-only installed version is distinct from catalog latest; eligible downloads open chooser',()=>{
  const game={record_id:'atlas:1',isCatalogEntry:true,latestVersion:'3.0',bannerInstalledVersion:'2.0',f95_id:20,versions:[]}
  expect(getNewestVersion(game)).toBe('2.0')
  const download=buildGameContextMenu({game}).find(x=>x.label==='Download Version…')
  expect(download.data).toEqual({action:'downloadVersionRequested',game})
  for(const denied of [{...game,f95_id:null,lc_id:9,lcWithheld:true},{...game,f95_id:null,steam_id:9},{...game,f95_id:null,gog_id:9}]) {
    expect(buildGameContextMenu({game:denied}).some(x=>x.label==='Download Version…')).toBe(false)
  }
})
