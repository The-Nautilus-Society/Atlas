import { afterAll,beforeAll,expect,test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createRequire} from 'node:module'
const require_=createRequire(import.meta.url)
const dbIndex=require_('../electron/db')
const sqlite3=require_('sqlite3')
const {readTitleMods,saveTitleMod,setVersionMod,saveDiscoveredMods}=require_('../electron/db/modTracking')
const {parseThreadDownloads}=require_('../electron/downloads/f95ThreadParser')
const {safeModUrl,modThreadUrl}=require_('../electron/downloads/modListingUrl')
const all=(db,sql,params=[])=>new Promise((resolve,reject)=>db.all(sql,params,(error,rows)=>error?reject(error):resolve(rows||[])))
const close=db=>new Promise(resolve=>db.close(resolve))
const run=(sql,params=[])=>all(dbIndex.db,sql,params)
let dir
const versionId=async(record,version)=>(await run('SELECT rowid AS id FROM versions WHERE record_id=? AND version=?',[record,version]))[0].id
beforeAll(async()=>{
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-mod-tracking-'))
  // Existing database with pre-mod game/version rows exercises the migration,
  // rather than relying only on new-version insert triggers.
  dbIndex.initializeDatabase(dir)
  await run("INSERT INTO games(record_id,title,creator) VALUES(1,'Example A','QA'),(2,'Example B','QA')")
  await run("INSERT INTO versions(record_id,version,game_path,exec_path) VALUES(1,'1.0',?,?),(1,'2.0',?,?),(2,'1.0',?,?)",[dir,'',dir,'',dir,''])
  await run('INSERT INTO f95_zone_mappings(record_id,f95_id) VALUES(1,1001),(2,1002)')
  await close(dbIndex.db)
  // Simulate pre-feature schema with an existing installed library.
  const prior=new sqlite3.Database(path.join(dir,'data.db'))
  await all(prior,'DROP TRIGGER mod_version_insert;')
  await all(prior,'DROP TRIGGER mod_version_delete;')
  await all(prior,'DROP TRIGGER mod_version_change;')
  await all(prior,'DROP TRIGGER mod_title_delete;')
  for(const table of ['mods','title_mods','mod_version_keys','version_mods','f95_mod_listings'])await all(prior,'DROP TABLE '+table)
  await close(prior)
  dbIndex.initializeDatabase(dir)
  expect((await run('SELECT * FROM mod_version_keys')).length).toBe(3)
})
afterAll(async()=>{if(dbIndex.db)await close(dbIndex.db);if(dir)fs.rmSync(dir,{recursive:true,force:true})})

test('global mod IDs reuse explicit links, manual metadata, and independent title associations',async()=>{
  const created=await saveTitleMod(dbIndex.db,{recordId:1,operation:'create',name:'Guide Mod',type:'Walkthrough',url:'https://f95zone.to/threads/guide.9001/'})
  const same=await saveTitleMod(dbIndex.db,{recordId:2,operation:'create',name:'Guide Mod',type:'Other',url:'https://f95zone.to/threads/9001/'})
  expect(same.modId).toBe(created.modId)
  const second=await readTitleMods(dbIndex.db,2,await versionId(2,'1.0'))
  expect(second.mods).toHaveLength(1)
  expect(second.mods[0]).toMatchObject({id:created.modId,type:'Walkthrough'})
  const distinct=await saveTitleMod(dbIndex.db,{recordId:1,operation:'create',name:'Guide Mod',type:'Other'})
  expect(distinct.modId).not.toBe(created.modId)
  await expect(saveTitleMod(dbIndex.db,{recordId:1,operation:'create',name:'Bad',url:'javascript:alert(1)'})).rejects.toThrow(/HTTP/)
})

test('installed marks are isolated to exact durable installation, survive VACUUM and unchanged metadata, never inherit on replace or re-register',async()=>{
  const recordId=1,modId=(await readTitleMods(dbIndex.db,1)).mods.find(m=>m.url).id
  let one=await versionId(1,'1.0'), two=await versionId(1,'2.0')
  const {installation}=await readTitleMods(dbIndex.db,recordId,one)
  const request={recordId,versionId:one,installationKey:installation.key,modId,installed:true,modVersion:'2.4',notes:'Local notes'}
  expect((await readTitleMods(dbIndex.db,recordId,one)).canMark).toBe(true)
  expect(await setVersionMod(dbIndex.db,request,true)).toMatchObject({success:true})
  expect((await readTitleMods(dbIndex.db,1,two)).marks).toEqual([])
  expect((await readTitleMods(dbIndex.db,2,await versionId(2,'1.0'))).marks).toEqual([])
  await run("UPDATE versions SET game_path=game_path,version=version,folder_size=42,source='local' WHERE record_id=1 AND version='1.0'")
  await run('VACUUM')
  one=await versionId(1,'1.0');two=await versionId(1,'2.0')
  const after=await readTitleMods(dbIndex.db,1,one)
  expect(after.installation.key).toBe(installation.key)
  expect(after.marks).toMatchObject([{modId,modVersion:'2.4',notes:'Local notes'}])
  // Update-in-place to a genuinely different build invalidates even same rowid.
  await run("UPDATE versions SET version='1.1' WHERE record_id=1 AND version='1.0'")
  const updated=await readTitleMods(dbIndex.db,1,await versionId(1,'1.1'))
  expect(updated.installation.key).not.toBe(installation.key)
  expect(updated.marks).toEqual([])
  await expect(setVersionMod(dbIndex.db,request,true)).rejects.toThrow(/changed/)
  const mark={...request,versionId:await versionId(1,'1.1'),installationKey:updated.installation.key}
  await setVersionMod(dbIndex.db,mark,true)
  await run("INSERT OR REPLACE INTO versions(record_id,version,game_path,exec_path) VALUES(1,'1.1',?,'')",[dir])
  let replaced=await readTitleMods(dbIndex.db,1,await versionId(1,'1.1'))
  expect(replaced.installation.key).not.toBe(updated.installation.key)
  expect(replaced.marks).toEqual([])
  await setVersionMod(dbIndex.db,{...mark,versionId:await versionId(1,'1.1'),installationKey:replaced.installation.key},true)
  await run("DELETE FROM versions WHERE record_id=1 AND version='1.1'")
  await run("INSERT INTO versions(record_id,version,game_path,exec_path) VALUES(1,'1.1',?,'')",[dir])
  const again=await readTitleMods(dbIndex.db,1,await versionId(1,'1.1'))
  expect(again.installation.key).not.toBe(replaced.installation.key)
  expect(again.marks).toEqual([])
  expect((await run('SELECT COUNT(*) AS count FROM version_mods'))[0].count).toBe(0)
})

const page=(content,{auth=true,thread=1001}={})=>`<html data-logged-in="${auth}" data-content-key="thread-${thread}"><title>Example [1.0] [QA]</title><div class="bbWrapper">${content}</div><div class="bbWrapper"><b>Mods:</b><a href="/threads/reply.9999/">Reply Mod</a></div></html>`
test('scrapes only explicit named mod-thread references, excludes payloads, replies, guest and unrelated sections',()=>{
  const body=`<b>Overview:</b><a href="/threads/unrelated.8888/">Unrelated</a><br><b>Mods:</b><br><a href="/threads/guide.9001/">Guide Mod [v3.0]</a><br><a href="https://f95zone.to/threads/cheat.9002/">Cheat Utility</a><br><a href="https://example.test/file.zip">Payload</a><br><a href="javascript:alert(1)">Script</a><br><a href="/threads/7777/">Here</a><br><b>Downloads:</b><br><a href="/threads/6666/">Not a mod</a>`
  expect(parseThreadDownloads(page(body)).mods).toEqual([{name:'Guide Mod',url:'https://f95zone.to/threads/9001/',type:'Other',version:'v3.0'},{name:'Cheat Utility',url:'https://f95zone.to/threads/9002/',type:'Cheat',version:''}])
  expect(parseThreadDownloads(page(body,{auth:false})).mods).toEqual([])
  expect(parseThreadDownloads(page('<a href="/threads/9001/">Guide Mod</a>')).mods).toEqual([])
  const spoiler='<button class="bbCodeSpoiler-button"><span class="bbCodeSpoiler-button-title">Mods</span></button><div class="bbCodeSpoiler-content"><a href="/threads/9003/">Translation Mod</a></div>'
  expect(parseThreadDownloads(page(spoiler)).mods).toHaveLength(1)
  expect(safeModUrl('https://user:password@example.test/')).toBeNull()
  expect(modThreadUrl('https://f95zone.to/masked/a')).toBeNull()
  expect(modThreadUrl('https://example.test/threads/9001/')).toBeNull()
  const comment='<b>Mods:</b><br><a href="#post-4567">Comment Utility</a><ul><li>Accessibility Mod [v2]</li><li>Use the installer to patch files.</li><li><a href="https://example.test/payload.zip">Cheat Mod</a></li></ul><b>Downloads:</b><br><li>Not a Cheat Mod</li>'
  expect(parseThreadDownloads(page(comment)).mods).toEqual([{name:'Comment Utility',url:'https://f95zone.to/posts/4567/',type:'Other',version:''},{name:'Accessibility Mod',url:null,type:'Accessibility',version:'v2'}])
  expect(modThreadUrl('https://f95zone.to/threads/guide.9001/page-2#post-4567')).toBe('https://f95zone.to/posts/4567/')
})

test('positive cached discoveries preserve manual metadata, last successful listing and separate installation state',async()=>{
  const original=(await readTitleMods(dbIndex.db,1)).mods.find(m=>m.url)
  const items=[{name:'Guide Mod',url:'https://f95zone.to/threads/9001/',type:'Other',version:'3.0'},{name:'New Utility',url:'https://f95zone.to/threads/9002/',type:'Cheat',version:'1.0'}]
  await saveDiscoveredMods(dbIndex.db,'1001',items,100)
  await saveDiscoveredMods(dbIndex.db,'1002',[items[1]],200)
  const first=await readTitleMods(dbIndex.db,1,await versionId(1,'2.0'))
  expect(first.mods.find(m=>m.id===original.id)).toMatchObject({manual:1,type:'Walkthrough',advertisedVersion:'3.0'})
  expect(first.marks).toEqual([])
  const utility=first.mods.find(m=>m.name==='New Utility')
  expect(utility).toMatchObject({manual:0,type:'Cheat'})
  expect((await readTitleMods(dbIndex.db,2)).mods.find(m=>m.name==='New Utility').id).toBe(utility.id)
  await saveTitleMod(dbIndex.db,{recordId:1,operation:'edit',modId:utility.id,name:'Renamed Utility',type:'Accessibility',url:'https://example.test/mod-info'})
  await saveDiscoveredMods(dbIndex.db,'1001',[],300)
  await saveDiscoveredMods(dbIndex.db,'1001',[items[1]],400)
  expect((await readTitleMods(dbIndex.db,1)).mods.find(m=>m.id===utility.id)).toMatchObject({name:'Renamed Utility',type:'Accessibility',url:'https://example.test/mod-info',advertisedVersion:'1.0',fetchedAt:400})
  const v=await versionId(1,'2.0'),key=(await readTitleMods(dbIndex.db,1,v)).installation.key
  const mark={recordId:1,versionId:v,installationKey:key,modId:utility.id,installed:true,modVersion:'Manual v1',notes:'checked'}
  await setVersionMod(dbIndex.db,mark,true)
  await setVersionMod(dbIndex.db,{...mark,installed:false},false)
  expect((await readTitleMods(dbIndex.db,1,v)).marks).toEqual([])
  await saveTitleMod(dbIndex.db,{recordId:1,operation:'detach',modId:utility.id})
  expect((await readTitleMods(dbIndex.db,1,v)).mods.find(m=>m.id===utility.id).manual).toBe(0)
  const unlinked={name:'Generic Walkthrough',type:'Walkthrough',url:null,version:'1.0'}
  await saveDiscoveredMods(dbIndex.db,'1001',[unlinked],450)
  await saveDiscoveredMods(dbIndex.db,'1002',[unlinked],460)
  const a=await readTitleMods(dbIndex.db,1),b=await readTitleMods(dbIndex.db,2)
  expect(a.source.linked).toBe(1)
  expect(a.mods.find(m=>m.name===unlinked.name).id).not.toBe(b.mods.find(m=>m.name===unlinked.name).id)
  expect(fs.existsSync(dir)).toBe(true)
})


test('owned Steam row with a saved missing folder cannot be marked installed',async()=>{
  await run("INSERT INTO versions(record_id,version,game_path,exec_path,source,source_app_id) VALUES(2,'Owned but missing',?,'','steam','9999')",[path.join(dir,'missing-steam')])
  const id=await versionId(2,'Owned but missing')
  const value=await readTitleMods(dbIndex.db,2,id)
  const {modId}=await saveTitleMod(dbIndex.db,{recordId:2,operation:'create',name:'Missing Steam regression mod',type:'Other'})
  // The general launcher reader may treat Steam ownership as runnable; mod
  // tracking must independently reject nonexistent folders even if a caller
  // supplies a positive hint. No renderer-supplied path or boolean is trusted.
  await expect(setVersionMod(dbIndex.db,{recordId:2,versionId:id,installationKey:value.installation.key,modId,installed:true},true)).rejects.toThrow(/not installed/)
  expect((await readTitleMods(dbIndex.db,2,id)).canMark).toBe(false)
  expect((await readTitleMods(dbIndex.db,2,id)).marks).toEqual([])
  // A directory alone is insufficient when an executable is recorded but
  // missing. Once that harmless fixture exists the selected version can mark.
  const executable=path.join(dir,'missing-executable.exe')
  await run("UPDATE versions SET game_path=?,exec_path=? WHERE rowid=?",[dir,executable,id])
  const missingExe=await readTitleMods(dbIndex.db,2,id)
  expect(missingExe.canMark).toBe(false)
  await expect(setVersionMod(dbIndex.db,{recordId:2,versionId:id,installationKey:missingExe.installation.key,modId,installed:true})).rejects.toThrow(/not installed/)
  fs.writeFileSync(executable,'Harmless existence fixture, never executed.')
  expect((await readTitleMods(dbIndex.db,2,id)).canMark).toBe(true)
  expect(await setVersionMod(dbIndex.db,{recordId:2,versionId:id,installationKey:missingExe.installation.key,modId,installed:true})).toEqual({success:true})
})
