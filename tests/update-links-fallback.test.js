import { describe, it, expect, vi, afterEach } from 'vitest'
import Module from 'module'
import { isCloudflareChallenge, F95_HOST } from '../electron/downloads/maskedResolver.js'

// Covers the F95 403-challenge handoff: headless fetch answers
// cf-mitigated=challenge, so the thread loads in a real window instead.
// The window module is stubbed (no BrowserWindow under test); what is
// verified is the delegation, its arguments, and that the returned HTML
// flows through the existing parser into offerable links. The fallback
// branch logic itself is unit-tested against the real helper in
// window-fallback.test.js; this stub copy only has to mirror it.

const COOKIES = 'xf_user=1; xf_session=2'

const f95page = (loggedIn, body, contentKey = 'thread-308445', title = 'Summertime Saga [v21.0.0 wip.8194] [Kompas Productions] | F95zone') =>
  `<html data-content-key="${contentKey}" data-logged-in="${loggedIn}">` +
  `<head><title>${title}</title></head>` +
  `<div class="bbWrapper">${body}</div></html>`

const bodyWithMega = `<b>DOWNLOAD</b><br><a href="https://mega.nz/file/abc">MEGA</a>`

const challengeResponse = () => ({
  ok: false,
  status: 403,
  headers: { get: (name) => (String(name).toLowerCase() === 'cf-mitigated' ? 'challenge' : null) },
})

let restoreLoad = null

const installStubs = ({ windowHtml = null, withPartition = false, cookieHeader = COOKIES, db = null } = {}) => {
  // Records every cookie seeded into the resolver partition's jar (name, value).
  const partitionSeeds = []
  const fakeSes = {
    fetch: vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => f95page('true', bodyWithMega),
    })),
    cookies: {
      set: vi.fn(async ({ name, value }) => {
        partitionSeeds.push([name, value])
      }),
    },
  }
  const fetchViaWindow = vi.fn(async () => windowHtml)
  const windowStub = {
    isAvailable: () => windowHtml !== null,
    fetchThreadHtmlViaWindow: fetchViaWindow,
    // Mirrors the real tail so the delegation arguments stay asserted here.
    withWindowFallback: async (threadId, cookies, { response, siteLabel, host = F95_HOST, onSteer } = {}) => {
      const viaWindow = async () => {
        if (onSteer) onSteer(response.status)
        return fetchViaWindow(threadId, cookies, { host })
      }
      if (!response.ok) {
        if (response.status === 403 && windowHtml !== null) return { html: await viaWindow(), stages: {} }
        throw new Error(`${siteLabel} returned ${response.status} for thread ${threadId}`)
      }
      const body = await response.text()
      if (isCloudflareChallenge(body) && windowHtml !== null) return { html: await viaWindow(), stages: {} }
      return { html: body, stages: {} }
    },
  }
  const accountStub = {
    ensureFreshCookies: vi.fn(async () => true),
    getCookieHeaderForUrl: vi.fn(() => cookieHeader),
  }
  const electronStub = { ipcMain: { handle: vi.fn() } }
  if (withPartition) electronStub.session = { fromPartition: () => fakeSes }
  const originalLoad = Module._load
  Module._load = function patched(request, parent, isMain) {
    if (request === 'electron') return electronStub
    if (request === '../db/index') return { db }
    if (String(request).endsWith('accounts/accountStore')) return accountStub
    if (String(request).endsWith('downloads/forumWindowFetch')) return windowStub
    return originalLoad.call(this, request, parent, isMain)
  }
  restoreLoad = () => {
    Module._load = originalLoad
  }
  return { windowStub, partitionSeeds, fakeSes, handle: electronStub.ipcMain.handle }
}

afterEach(() => {
  if (restoreLoad) {
    restoreLoad()
    restoreLoad = null
  }
  vi.unstubAllGlobals()
  vi.resetModules()
})

const fresh = (path) => {
  const resolved = require.resolve(path)
  delete require.cache[resolved]
  return require(path)
}

describe('f95 challenge fallback', () => {
  it('loads the thread in a window when the headless fetch is challenged', async () => {
    const { windowStub } = installStubs({ windowHtml: f95page('true', bodyWithMega) })
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    vi.stubGlobal('fetch', vi.fn(async () => challengeResponse()))

    const result = await updateLinks.getUpdateLinks('308445', { force: true })
    expect(windowStub.fetchThreadHtmlViaWindow).toHaveBeenCalledWith(
      '308445',
      COOKIES,
      { host: F95_HOST },
    )
    expect(result.ok).toBe(true)
    expect(result.links.length).toBeGreaterThan(0)
    expect(result.links[0].host).toContain('mega')
    expect(result.version).toBe('v21.0.0 wip.8194')
  })

  it('automatic refresh stops on challenge without opening an interactive window', async () => {
    const { windowStub } = installStubs({ windowHtml: f95page('true', bodyWithMega) })
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    vi.stubGlobal('fetch', vi.fn(async () => challengeResponse()))
    await expect(updateLinks.getUpdateLinks('308445', { force: true, background: true })).rejects.toMatchObject({ code: 'CHALLENGE_REQUIRED' })
    expect(windowStub.fetchThreadHtmlViaWindow).not.toHaveBeenCalled()
    await expect(updateLinks.getUpdateLinks('308445', { force: true })).resolves.toMatchObject({ ok: true })
    expect(windowStub.fetchThreadHtmlViaWindow).toHaveBeenCalledTimes(1)
  })

  it('throws the 403 when no window runtime is available', async () => {
    installStubs({ windowHtml: null })
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    vi.stubGlobal('fetch', vi.fn(async () => challengeResponse()))

    await expect(updateLinks.getUpdateLinks('308445', { force: true })).rejects.toThrow(
      'F95zone returned 403 for thread 308445',
    )
  })

  it('seeds the partition jar with forum cookies before ses.fetch — Chromium strips a manual Cookie header', async () => {
    const { partitionSeeds, fakeSes } = installStubs({
      withPartition: true,
      cookieHeader: 'xf_user=1; xf_session=2; cf_clearance=stale-harvest',
    })
    const updateLinks = fresh('../electron/ipc/updateLinks.js')

    const result = await updateLinks.getUpdateLinks('308445', { force: true })

    expect(result.ok).toBe(true)
    expect(result.links.length).toBeGreaterThan(0)
    expect(partitionSeeds).toEqual(
      expect.arrayContaining([
        ['xf_user', '1'],
        ['xf_session', '2'],
      ]),
    )
    // A stale harvested grant must never overwrite a solved one in the jar.
    expect(partitionSeeds.some(([name]) => name === 'cf_clearance')).toBe(false)
    // Seeding must precede the fetch, or the request rides whatever stale
    // cookies happen to sit in the jar for exactly one request.
    expect(Math.max(...fakeSes.cookies.set.mock.invocationCallOrder)).toBeLessThan(
      Math.min(...fakeSes.fetch.mock.invocationCallOrder),
    )
  })

  it('routes a challenge delivered as HTTP 200 into the window instead of parsing it as a guest page', async () => {
    const { windowStub } = installStubs({ windowHtml: f95page('true', bodyWithMega) })
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    const challengeBody = '<html><body>Just a moment... Enable JavaScript and cookies to continue.</body></html>'
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, text: async () => challengeBody })))

    const result = await updateLinks.getUpdateLinks('308445', { force: true })

    expect(windowStub.fetchThreadHtmlViaWindow).toHaveBeenCalled()
    expect(result.ok).toBe(true)
    expect(result.links.length).toBeGreaterThan(0)
  })

  it('passes stripped cookies to the window fallback when the partition session exists', async () => {
    const { windowStub, fakeSes } = installStubs({
      windowHtml: f95page('true', bodyWithMega),
      withPartition: true,
      cookieHeader: 'xf_user=1; xf_session=2; cf_clearance=stale-harvest',
    })
    // Partition present means ses.fetch is the stack under test; it answers
    // the challenge, which must hand the window the stripped forum header.
    fakeSes.fetch = vi.fn(async () => challengeResponse())
    const updateLinks = fresh('../electron/ipc/updateLinks.js')

    const result = await updateLinks.getUpdateLinks('308445', { force: true })

    expect(windowStub.fetchThreadHtmlViaWindow).toHaveBeenCalledWith(
      '308445',
      'xf_user=1; xf_session=2',
      { host: F95_HOST },
    )
    expect(result.ok).toBe(true)
    expect(result.links.length).toBeGreaterThan(0)
  })

  it('throws the parse error when a 200 challenge arrives with no window runtime', async () => {
    installStubs({ windowHtml: null })
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    const challengeBody = '<html><body>Just a moment... Enable JavaScript and cookies to continue.</body></html>'
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, text: async () => challengeBody })))

    await expect(updateLinks.getUpdateLinks('308445', { force: true })).rejects.toThrow(
      'Could not read the thread',
    )
  })

  it('offers dl-redirect mirrors with the favicon-recovered host through getUpdateLinks', async () => {
    const dl = (t, style, label) =>
      `<a href="https://f95zone.to/dl/21960808/?u=45151&k=5fbe367c8e88&r=1792644872&t=${t}"`
      + (style ? ` style="background-image: url(&quot;${style}&quot;);"` : "")
      + `>${label}</a>`
    const bodyWithDl = `<b>DOWNLOAD</b><br><b>Win</b>: `
      + dl('B', 'https://external-content.duckduckgo.com/ip3/bzzhr.to.ico', 'BUZZHEAVIER') + ` - `
      + dl('C', 'https://external-content.duckduckgo.com/ip3/datanodes.to.ico', 'DATANODES')
    const { fakeSes } = installStubs({ withPartition: true })
    // The parser's host recovery is the behavior under test; the fetch only
    // has to hand it a logged-in /dl/ thread page.
    fakeSes.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => f95page('true', bodyWithDl),
    }))
    const updateLinks = fresh('../electron/ipc/updateLinks.js')

    const result = await updateLinks.getUpdateLinks('308445', { force: true })

    const bzzhr = result.links.find((link) => link.host === 'bzzhr.to')
    const datanodes = result.links.find((link) => link.host === 'datanodes.to')
    expect(bzzhr).toBeDefined()
    expect(bzzhr.unsupported).toBeUndefined()
    expect(bzzhr.masked).toBe(true)
    expect(datanodes).toBeDefined()
    expect(datanodes.unsupported).toBe(true)
  })
})

describe('local changelog snapshots', () => {
  it('deduplicates in-flight refreshes, caches only text and stops on rate limiting', async () => {
    const db = { run: vi.fn((_sql, _params, callback) => callback(null)) }
    installStubs({ db })
    const updateLinks = fresh('../electron/ipc/updateLinks.js')
    const request = vi.fn(async () => ({
      ok: true, status: 200,
      text: async () => f95page('true', '<b>Changelog:</b><br>Fixed saves<br>' + bodyWithMega),
    }))
    vi.stubGlobal('fetch', request)
    const results = await Promise.all([
      updateLinks.getUpdateLinks('308445', { force: true }),
      updateLinks.getUpdateLinks('308445', { force: true }),
    ])
    expect(request).toHaveBeenCalledTimes(1)
    expect(db.run).toHaveBeenCalledTimes(1)
    expect(db.run.mock.calls[0][1]).toEqual(['308445', 'Fixed saves', expect.any(String), expect.any(Number)])
    expect(results[0].changelogSaved).toBe(true)
    request.mockResolvedValue({ ok: false, status: 429 })
    await expect(updateLinks.getUpdateLinks('308445', { force: true })).rejects.toMatchObject({ code: 'RATE_LIMITED' })
    expect(db.run).toHaveBeenCalledTimes(1)
  })
})


describe('local mod listing snapshots',()=>{
  it('reuses one authenticated thread fetch for links, changelog and named mod listings without overwriting cached observations on absence',async()=>{
    const sqlite3=require('sqlite3')
    const db=new sqlite3.Database(':memory:')
    const {MOD_SCHEMA}=require('../electron/db/modTracking')
    const sql=(statement,params=[])=>new Promise((resolve,reject)=>db.all(statement,params,(err,rows)=>err?reject(err):resolve(rows||[])))
    try {
      await sql('CREATE TABLE games(record_id INTEGER PRIMARY KEY)')
      await sql('CREATE TABLE versions(record_id INTEGER,version TEXT,game_path TEXT)')
      await sql('CREATE TABLE f95_changelog_cache(f95_id TEXT PRIMARY KEY,changelog TEXT,version TEXT,fetched_at INTEGER)')
      for(const statement of MOD_SCHEMA)await sql(statement)
      await sql("INSERT INTO mods(name,type) VALUES('Gallery Unlocker','Gallery')")
      installStubs({db})
      const updateLinks=fresh('../electron/ipc/updateLinks.js')
      const html='<b>Changelog:</b><br>Fixed menu<br><b>Mods:</b><br><a href="/threads/guide.9001/">Walkthrough [v2]</a><br><b>Extras:</b><a href="https://example.test/gallery">Gallery Unlocker</a><br>'+bodyWithMega
      const request=vi.fn(async()=>({ok:true,status:200,text:async()=>f95page('true',html)}))
      vi.stubGlobal('fetch',request)
      const result=await updateLinks.getUpdateLinks('308445',{force:true})
      expect(result.changelogSaved).toBe(true)
      expect(result.links.length).toBeGreaterThan(0)
      expect(request).toHaveBeenCalledTimes(1)
      expect(await sql('SELECT name,type FROM mods ORDER BY id')).toEqual([{name:'Gallery Unlocker',type:'Gallery'},{name:'Walkthrough',type:'Walkthrough'}])
      expect(await sql('SELECT urls FROM f95_mod_listing_urls WHERE mod_id=1')).toEqual([{urls:JSON.stringify(['https://example.test/gallery'])}])
      expect(await sql('SELECT f95_id,advertised_version FROM f95_mod_listings ORDER BY mod_id')).toEqual([{f95_id:'308445',advertised_version:''},{f95_id:'308445',advertised_version:'v2'}])
      await updateLinks.getUpdateLinks('308445')
      expect(request).toHaveBeenCalledTimes(1)
      request.mockResolvedValue({ok:true,status:200,text:async()=>f95page('true',bodyWithMega)})
      await updateLinks.getUpdateLinks('308445',{force:true})
      expect(request).toHaveBeenCalledTimes(2)
      expect(await sql('SELECT f95_id,advertised_version FROM f95_mod_listings ORDER BY mod_id')).toEqual([{f95_id:'308445',advertised_version:''},{f95_id:'308445',advertised_version:'v2'}])
    } finally {await new Promise(resolve=>db.close(resolve))}
  })
})


it('bulk cache presence IPC reports authenticated checked-empty rows and returns only IDs without a fetch', async()=>{
  const sqlite3=require('sqlite3')
  const db=new sqlite3.Database(':memory:')
  const sql=(statement,params=[])=>new Promise((resolve,reject)=>db.run(statement,params,err=>err?reject(err):resolve()))
  try {
    await sql('CREATE TABLE f95_changelog_cache(f95_id TEXT PRIMARY KEY,changelog TEXT,version TEXT,fetched_at INTEGER)')
    await sql('INSERT INTO f95_changelog_cache VALUES (?, ?, ?, ?), (?, ?, ?, ?)', ['1','History','v1',100,'2','','',200])
    const {handle}=installStubs({db})
    fresh('../electron/ipc/updateLinks.js')()
    const handler=handle.mock.calls.find(([channel])=>channel==='f95-changelog-cache-ids')[1]
    const request=vi.fn()
    vi.stubGlobal('fetch',request)
    expect((await handler()).sort()).toEqual(['1','2'])
    expect(request).not.toHaveBeenCalled()
  } finally { await new Promise(resolve=>db.close(resolve)) }
})
