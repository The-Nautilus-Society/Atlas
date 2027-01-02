import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import http from 'http'
import Module, { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import {
  extractThreadInfo,
  startExtensionServer,
  stopExtensionServer,
  isExtensionServerRunning,
  setExtensionVersion,
} from '../electron/rpc/extensionServer'

describe('Extension Server & Thread Parser', () => {
  it('correctly extracts F95Zone thread IDs and title slugs', () => {
    const res1 = extractThreadInfo('https://f95zone.to/threads/re-lord-1-the-witch-of-hertfort.12345/')
    expect(res1).not.toBeNull()
    expect(res1.forum).toBe('f95')
    expect(res1.id).toBe('12345')
    expect(res1.numericId).toBe(12345)
    expect(res1.slugTitle).toBe('re lord 1 the witch of hertfort')

    const res2 = extractThreadInfo('f95zone.to/threads/998877/')
    expect(res2).not.toBeNull()
    expect(res2.forum).toBe('f95')
    expect(res2.id).toBe('998877')
    expect(res2.slugTitle).toBe('')
  })

  it('correctly extracts LewdCorner thread IDs', () => {
    const res = extractThreadInfo('https://lewdcorner.com/threads/some-game-title.54321/page-2')
    expect(res).not.toBeNull()
    expect(res.forum).toBe('lewdcorner')
    expect(res.id).toBe('54321')
    expect(res.slugTitle).toBe('some game title')
  })

  it('returns null for non-thread URLs', () => {
    expect(extractThreadInfo('https://google.com')).toBeNull()
    expect(extractThreadInfo('https://f95zone.to/sam/latest-updates/')).toBeNull()
  })

  it('#513 resolves a forum thread to its local title before its Browse entry', async () => {
    const { resolveThreadTarget } = await import('../electron/rpc/extensionServer')
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(':memory:')
    try {
      db.exec(`CREATE TABLE games (record_id INTEGER);
        CREATE TABLE atlas_data (atlas_id INTEGER);
        CREATE TABLE f95_zone_mappings (record_id INTEGER, f95_id INTEGER);
        CREATE TABLE f95_zone_data (f95_id INTEGER, atlas_id INTEGER);
        CREATE TABLE atlas_mappings (atlas_id INTEGER, record_id INTEGER);
        INSERT INTO games VALUES (7),(9);
        INSERT INTO atlas_data VALUES(80),(81),(82);
        INSERT INTO f95_zone_data VALUES (34, 80), (35, 81), (36, 82);
        INSERT INTO f95_zone_mappings VALUES (7, 34);
        INSERT INTO atlas_mappings VALUES (82, 9);`)
      const lookup = (sql, params) => db.prepare(sql).get(...params)
      const resolve = id => resolveThreadTarget(`https://f95zone.to/threads/a-game.${id}/page-2`, lookup)
      expect(await resolve(34)).toEqual({ recordId: 7 })
      expect(await resolve(35)).toEqual({ catalogRef: 'catalog:81' })
      expect(await resolve(36)).toEqual({ recordId: 9 })
      expect(await resolve(37)).toEqual({ error: 'No matching title in Atlas.' })
      expect(await resolveThreadTarget('https://f95zone.to.evil.test/threads/34/',lookup)).toEqual({error:'Unsupported thread URL.'})
      expect(await resolveThreadTarget('https://user:password@f95zone.to/threads/34/',lookup)).toEqual({error:'Unsupported thread URL.'})
    } finally { db.close() }
  })

  it.each([true, false])('#513 popup passes the active thread and wakes Atlas only when offline (online=%s)', async online => {
    const popupDir = path.join(__dirname, '..', 'extension', 'popup')
    const dom = new JSDOM(fs.readFileSync(path.join(popupDir, 'popup.html'), 'utf8'), { runScripts: 'outside-only' })
    const { window } = dom
    const url = 'https://f95zone.to/threads/fixture.34/'
    const messages = [],calls=[]
    try {
      window.chrome = {
        storage: { local: { get: async () => ({ rpcToken: 'fixture', floatThreadActions: true }), set: async value => { messages.push(value) } } },
        tabs: { query: async () => [{ url }] },
        runtime: { getManifest: () => ({ version: 'test' }), sendMessage: async msg => {
          messages.push(msg)
          return { ok: true }
        } },
      }
      window.eval(fs.readFileSync(path.join(popupDir,'..','compat.js'),'utf8'))
      window.alert=vi.fn()
      window.fetch = async (endpoint,options={}) => {
        calls.push({endpoint,options})
        return {ok:online,status:online?200:503,json:async()=>({})}
      }
      const ready = new Promise(resolve => window.addEventListener('load', resolve, { once: true }))
      window.eval(fs.readFileSync(path.join(popupDir, 'popup.js'), 'utf8'))
      await ready
      await new Promise(resolve => setTimeout(resolve, 0))
      const link = window.document.getElementById('btnOpenAtlas')
      const click = new window.MouseEvent('click', { bubbles: true, cancelable: true })
      link.dispatchEvent(click)
      await new Promise(resolve=>setTimeout(resolve,0))
      if(online){
        expect(messages.filter(msg=>msg.action==='open_atlas_thread')).toEqual([])
        const open=calls.find(call=>call.endpoint.endsWith('/api/window/show'))
        expect(open.options.headers['X-Atlas-Token']).toBe('fixture')
        expect(JSON.parse(open.options.body)).toEqual({url:'https://f95zone.to/threads/34/'})
      }else expect(messages.filter(msg=>msg.action==='open_atlas_thread')).toEqual([{action:'open_atlas_thread',url:'https://f95zone.to/threads/34/',wake:true}])
      expect(window.document.getElementById('chkHideOfficialLibrary').checked).toBe(false)
      const floating=window.document.getElementById('chkFloatThreadActions')
      expect(floating.checked).toBe(true)
      floating.checked=false;floating.dispatchEvent(new window.Event('change'))
      await new Promise(resolve=>setTimeout(resolve,0))
      expect(messages.at(-1)).toEqual({floatThreadActions:false})
      expect(click.defaultPrevented).toBe(online)
      expect(link.href).toBe('atlas-library://launch')
    } finally { window.close() }
  })

  describe('HTTP RPC Server Endpoints', () => {
    const TEST_PORT = 57099
    const TEST_TOKEN = 'c'.repeat(64)
    const AUTH = { 'X-Atlas-Token': TEST_TOKEN }
    const EXT_ORIGIN = 'chrome-extension://eeejnjabpobbeoklajpekhfofnokoboe'

    beforeAll(() => {
      startExtensionServer({
        port: TEST_PORT,
        getConfig: () => ({
          Appearance: {customTheme:JSON.stringify({colors:{primary:'#123456',accent:'#abcdef',text:'url(https://invalid.test/)'}})},
          Extension: {
            rpcEnabled: true,
            rpcPort: TEST_PORT,
            // The server refuses every authenticated route without this.
            rpcToken: TEST_TOKEN,
            iconGlow: true,
            highlightTags: false,
          },
        }),
      })
    })

    afterAll(() => {
      stopExtensionServer()
    })

    // isExtensionServerRunning is async, so without `await` this compared a
    // Promise against `true` and always failed -- the "is the server up?"
    // contract was never actually asserted.
    it('reports server running status', async () => {
      await expect(isExtensionServerRunning()).resolves.toBe(true)
    })

    it('responds to GET /api/status with ok status', async () => {
      setExtensionVersion('1.2.5')
      const res = await fetch(`http://127.0.0.1:${TEST_PORT}/api/status`, { headers: AUTH })
      expect(res.status).toBe(200)
      const data = await res.json()
      expect(data.status).toBe('ok')
      expect(data.extensionVersion).toBe('1.2.5')
      expect((await fetch(`http://127.0.0.1:${TEST_PORT}/api/status`)).status).toBe(401)
      setExtensionVersion('invalid')
      const cleared=await fetch(`http://127.0.0.1:${TEST_PORT}/api/status`,{headers:AUTH})
      expect((await cleared.json()).extensionVersion).toBeNull()
      expect(data.app).toBe('Atlas')
    })

    it('responds to GET /api/settings with configured options', async () => {
      const res = await fetch(`http://127.0.0.1:${TEST_PORT}/api/settings`, { headers: AUTH })
      expect(res.status).toBe(200)
      const data = await res.json()
      expect(data.rpc_port).toBe(TEST_PORT)
      expect(data.icon_glow).toBe(true)
      expect(data.thread_palette).toBeUndefined()
      const themed=await fetch(`http://127.0.0.1:${TEST_PORT}/api/settings?appearance=1`,{headers:AUTH})
      const palette=(await themed.json()).thread_palette
      expect(palette.primary).toBe('#123456')
      expect(palette.accent).toBe('#abcdef')
      expect(Object.values(palette).every(value=>/^#[0-9a-f]{6}$/i.test(value))).toBe(true)
      expect((await fetch(`http://127.0.0.1:${TEST_PORT}/api/settings?appearance=1`)).status).toBe(401)
    })

    // Was asserting Allow-Origin '*', which is the behaviour that let any site
    // the user visited read /api/games. The preflight now answers only the
    // pinned extension origin.
    it('answers a preflight from the extension origin', async () => {
      const res = await fetch(`http://127.0.0.1:${TEST_PORT}/api/games`, {
        method: 'OPTIONS',
        headers: { Origin: EXT_ORIGIN },
      })
      expect(res.status).toBe(200)
      expect(res.headers.get('access-control-allow-origin')).toBe(EXT_ORIGIN)
      expect(res.headers.get('access-control-allow-private-network')).toBe('true')
    })

    it('paired HTTP open focuses the main window for exact Library/Browse targets, rejects missing and retries readiness',async()=>{
      const {DatabaseSync}=await import('node:sqlite')
      const requireLocal=createRequire(import.meta.url)
      const serverPath=requireLocal.resolve('../electron/rpc/extensionServer')
      const originalLoad=Module._load
      const previousModule=requireLocal.cache[serverPath]
      const port=57100
      let rpc
      const db=new DatabaseSync(':memory:')
      const handoffs=[]
      let ready=false
      try{
        db.exec(`CREATE TABLE games(record_id INTEGER);
          CREATE TABLE atlas_data(atlas_id INTEGER);
          CREATE TABLE f95_zone_mappings(record_id INTEGER,f95_id INTEGER);
          CREATE TABLE f95_zone_data(f95_id INTEGER,atlas_id INTEGER);
          CREATE TABLE atlas_mappings(atlas_id INTEGER,record_id INTEGER);
          INSERT INTO games VALUES(7);
          INSERT INTO atlas_data VALUES(81);
          INSERT INTO f95_zone_mappings VALUES(7,34);
          INSERT INTO f95_zone_data VALUES(35,81);`)
        Module._load=function(request,parent,isMain){
          if(request==='../db/index')return {db:{get(sql,params,callback){try{callback(null,db.prepare(sql).get(...params))}catch(error){callback(error)}}}}
          return originalLoad.call(this,request,parent,isMain)
        }
        delete requireLocal.cache[serverPath]
        rpc=requireLocal(serverPath)
        Module._load=originalLoad
        rpc.startExtensionServer({port,getConfig:()=>({Extension:{rpcEnabled:true,rpcPort:port,rpcToken:TEST_TOKEN}})})
        rpc.setOpenThreadWindow(target=>{if(!ready)return false;handoffs.push(target);return true})
        await rpc.isExtensionServerRunning()
        const open=(url,auth=AUTH)=>fetch(`http://127.0.0.1:${port}/api/window/show`,{
          method:'POST',headers:{...auth,'Content-Type':'application/json'},body:url?JSON.stringify({url}):undefined,
        })
        expect((await open('https://f95zone.to/threads/34/')).status).toBe(503)
        ready=true
        expect((await open('https://f95zone.to/threads/34/',{})).status).toBe(401)
        expect((await open('https://f95zone.to/threads/34/')).status).toBe(200)
        expect((await open('https://f95zone.to/threads/35/')).status).toBe(200)
        expect((await open('https://f95zone.to/threads/36/')).status).toBe(404)
        expect((await open('https://f95zone.to.evil.test/threads/34/')).status).toBe(400)
        expect((await open('')).status).toBe(200)
        expect(handoffs).toEqual([{recordId:7},{catalogRef:'catalog:81'},null])
      }finally{
        rpc?.stopExtensionServer()
        Module._load=originalLoad
        delete requireLocal.cache[serverPath]
        if(previousModule)requireLocal.cache[serverPath]=previousModule
        db.close()
      }
    })

    it('does not answer a preflight from an unrelated website', async () => {
      const res = await fetch(`http://127.0.0.1:${TEST_PORT}/api/games`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      })
      expect(res.headers.get('access-control-allow-origin')).toBeNull()
    })

  })

  describe('ensureExtensionFiles', () => {
    it('syncs extension files to target appDataRoot', () => {
      const fs = require('fs')
      const os = require('os')
      const path = require('path')
      const { ensureExtensionFiles } = require('../electron/ipc/extension')

      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-ext-test-'))
      const result = ensureExtensionFiles({ appDataRoot: tempDir })

      expect(result.ok).toBe(true)
      expect(fs.existsSync(result.extensionPath)).toBe(true)
      expect(fs.existsSync(path.join(result.extensionPath, 'manifest.json'))).toBe(true)
    })
  })
})
