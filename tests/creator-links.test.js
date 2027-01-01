import {expect,test} from 'vitest'
import sqlite3 from 'sqlite3'
const {creatorProfileLink}=require('../electron/downloads/creatorProfileLinks')
const {parseThreadDownloads}=require('../electron/downloads/xenforoThreadParser')
const {CREATOR_IDENTITY_DDL,applyCreatorChange}=require('../electron/db/creatorIdentity')
const {saveCreatorLinkObservations,readCreatorLinks,changeCreatorLink}=require('../electron/db/creatorLinks')
const exec=(db,sql)=>new Promise((resolve,reject)=>db.exec(sql,error=>error?reject(error):resolve()))
const post=(body,{logged=true,thread=10,lc=false,custom=''}={})=>`<html data-logged-in="${logged}" data-content-key="thread-${thread}">${custom}<div class="${lc?'message-userContent':'bbWrapper'}">${body}</div><div class="bbWrapper"><b>Developer:</b><a href="https://github.com/reply-fixture">Reply</a></div></html>`
test('only exact HTTPS account routes and specifically labeled developer fields are observations',()=>{
  expect(creatorProfileLink('https://www.patreon.com/c/qa-studio')).toMatchObject({service:'Patreon'})
  expect(creatorProfileLink('https://patreon.com/user?u=123')).toMatchObject({service:'Patreon'})
  for(const url of ['https://patreon.com/posts/123','https://patreon.com/user?u=123&token=secret','https://patreon.com.evil.test/qa','https://f95zone.to/threads/a.123/','https://lewdcorner.com/threads/a.123/','https://store.steampowered.com/app/123','https://qa-studio.itch.io/game','https://github.com/qa-studio/repo','https://x.com/home','https://x.com/first/../second','https://x.com//qa','https://qa@x.com/studio','https://x.com/qa?token=a','https://discord.gg/fixture','http://github.com/fixture'])expect(creatorProfileLink(url),url).toBeNull()
  const body='<b>Developer:</b> QA <a href="https://github.com/qa-studio">Github</a> <a href="https://f95zone.to/threads/other.99/">Other thread</a><br><b>Download:</b> <a href="https://patreon.com/download">Unrelated</a><br><blockquote><b>Creator:</b><a href="https://github.com/quote-fixture">Quote</a></blockquote>'
  const found=parseThreadDownloads(post(body)).creatorLinks
  expect(found).toEqual([{service:'GitHub',url:'https://github.com/qa-studio'}])
  expect(parseThreadDownloads(post(body,{logged:false})).creatorLinks).toEqual([])
  expect(parseThreadDownloads(post('<span class="u-hidden"><b>Creator:</b><a href="https://github.com/hidden-fixture">Hidden</a></span>')).creatorLinks).toEqual([])
  const custom='<dl><dt>Developer Links</dt><dd><a href="https://x.com/qa_fixture">Social</a><a href="https://store.steampowered.com/app/42">Game</a></dd></dl>'
  expect(parseThreadDownloads(post('<b>Download:</b>',{lc:true,custom}),'lewdcorner').creatorLinks).toEqual([{service:'X / Twitter',url:'https://x.com/qa_fixture'}])
})
test('same-thread source observations stay unapproved and gated; confirmed link survives rename and needs explicit local approval',async()=>{
  const db=new sqlite3.Database(':memory:')
  try{
    await exec(db,`CREATE TABLE atlas_data(atlas_id INTEGER PRIMARY KEY,creator TEXT,developer TEXT);
      CREATE TABLE steam_data(steam_id INTEGER PRIMARY KEY,developer TEXT);
      CREATE TABLE gog_data(gog_id INTEGER PRIMARY KEY,developer TEXT);
      CREATE TABLE games(record_id INTEGER PRIMARY KEY,creator TEXT);
      CREATE TABLE f95_zone_data(f95_id INTEGER PRIMARY KEY,atlas_id INTEGER);
      CREATE TABLE lewdcorner_data(lc_id INTEGER PRIMARY KEY,atlas_id INTEGER,tier TEXT);
      CREATE TABLE blacklist_entries(identity_key TEXT PRIMARY KEY,source TEXT);
      INSERT INTO atlas_data VALUES(1,'QA One',NULL),(2,'QA Two',NULL);
      INSERT INTO f95_zone_data VALUES(10,1);
      INSERT INTO lewdcorner_data VALUES(20,2,'VIP');
      ${CREATOR_IDENTITY_DDL.join(';')};`)
    const state=await applyCreatorChange(db,0,{action:'create',displayName:'QA Studio',observations:[
      {source:'atlas',role:'developer',subjectKey:'atlas:1',rawName:'QA One',scope:'title'},
      {source:'atlas',role:'developer',subjectKey:'atlas:2',rawName:'QA Two',scope:'title'}
    ]})
    const creatorId=state.identities[0].id,identity='creator-id:'+creatorId
    await saveCreatorLinkObservations(db,'f95','10',[{url:'https://github.com/qa-studio'}],100)
    await saveCreatorLinkObservations(db,'f95','10',[{url:'https://github.com/qa-studio'},{url:'https://github.com/qa-studio/repo'}],200)
    await saveCreatorLinkObservations(db,'lewdcorner','20',[{url:'https://x.com/qa_fixture'}],100)
    const free={browse:true,plus:false},plus={browse:true,plus:true}
    expect(await readCreatorLinks(db,identity,creatorId,{browse:false,plus:true})).toEqual({candidates:[],approved:[]})
    const publicRows=await readCreatorLinks(db,identity,creatorId,free)
    expect(publicRows.approved).toEqual([])
    expect(publicRows.candidates).toMatchObject([{site:'f95',thread_id:10,observed_at:200,url:'https://github.com/qa-studio'}])
    const restricted=(await readCreatorLinks(db,identity,creatorId,plus)).candidates.find(row=>row.site==='lewdcorner')
    await expect(changeCreatorLink(db,{action:'approve',revision:1,creatorId,observationId:restricted.observation_id},free)).rejects.toThrow('no longer available')
    const observationId=publicRows.candidates[0].observation_id
    await changeCreatorLink(db,{action:'approve',revision:1,creatorId,observationId},free)
    let linked=await readCreatorLinks(db,identity,creatorId,free)
    expect(linked.candidates).toEqual([])
    expect(linked.approved).toMatchObject([{site:'f95',thread_id:10,observation_id:observationId,url:'https://github.com/qa-studio'}])
    await expect(applyCreatorChange(db,1,{action:'undo'})).rejects.toThrow('Remove approved creator links')
    await applyCreatorChange(db,1,{action:'rename',creatorId,displayName:'QA Rename'})
    linked=await readCreatorLinks(db,identity,creatorId,free)
    expect(linked.approved).toHaveLength(1)
    await expect(changeCreatorLink(db,{action:'remove',revision:1,creatorId,linkId:linked.approved[0].link_id},free)).rejects.toThrow('Creator changed')
    await changeCreatorLink(db,{action:'remove',revision:2,creatorId,linkId:linked.approved[0].link_id},free)
    expect((await readCreatorLinks(db,identity,creatorId,free)).approved).toEqual([])
    const second=state.aliases.find(row=>row.subject_key==='atlas:2')
    await applyCreatorChange(db,2,{action:'unassign',creatorId,alias:second})
    const split=await applyCreatorChange(db,3,{action:'create',displayName:'Separate Studio',observations:[
      {source:'atlas',role:'developer',subjectKey:'atlas:2',rawName:'QA Two',scope:'title'}
    ]})
    const other=split.identities.find(row=>row.id!==creatorId).id
    await applyCreatorChange(db,4,{action:'merge',creatorId,mergeIds:[other]})
    await changeCreatorLink(db,{action:'approve',revision:5,creatorId,observationId:restricted.observation_id},plus)
    expect((await readCreatorLinks(db,identity,creatorId,free)).approved).toEqual([])
    const afterMerge=(await readCreatorLinks(db,identity,creatorId,plus)).approved[0]
    expect(afterMerge).toMatchObject({site:'lewdcorner',thread_id:20})
    await expect(applyCreatorChange(db,5,{action:'undo'})).rejects.toThrow('affected by this edit')
    await changeCreatorLink(db,{action:'remove',revision:5,creatorId,linkId:afterMerge.link_id},plus)
    await applyCreatorChange(db,5,{action:'undo'})
    expect((await readCreatorLinks(db,identity,creatorId,plus)).candidates.some(row=>row.observation_id===restricted.observation_id)).toBe(false)
    expect((await readCreatorLinks(db,'creator-id:'+other,other,plus)).candidates.some(row=>row.observation_id===restricted.observation_id)).toBe(true)
  }finally{await new Promise(resolve=>db.close(resolve))}
})
