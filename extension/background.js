 // background.js - Atlas Browser Extension background context
//
// ── How this file gets `atlasBrowser` ────────────────────────────────────────
//
// Chromium runs this as an MV3 service worker declared via
// `background.service_worker`, which cannot list a second file -- so compat.js
// is pulled in with importScripts, which is available in a worker global and
// nowhere else.
//
// Firefox runs MV3 backgrounds as non-persistent event pages declared via
// `background.scripts`, an array. compat.js is listed first there and is
// already loaded by the time this runs; importScripts does not exist in that
// context, and calling it would throw before a single listener registered.
//
// Hence the double guard: only call it where it exists, and only if the shim
// has not already been loaded by the manifest. That second half also covers a
// future Firefox that switches to service_worker, where both mechanisms would
// otherwise fire.
if (typeof importScripts === 'function' && !globalThis.atlasBrowser) {
  importScripts('./compat.js')
}

const api = globalThis.atlasBrowser

const DEFAULT_RPC_PORT = 57096
let rpcPort = DEFAULT_RPC_PORT
let rpcURL = `http://127.0.0.1:${rpcPort}`

// Pairing token, copied by the user from Atlas Settings. Atlas rejects every
// request without it, so a page the user happens to be visiting cannot reach
// the local server and read their library.
let rpcToken = ''

// Promise form rather than the old callback form: see compat.js for why the
// callback signature is not portable to Firefox.
const loadToken = async () => {
  try {
    const result = await api.storage.local.get(['rpcToken'])
    rpcToken = result?.rpcToken || ''
  } catch (err) {
    rpcToken = ''
    console.warn('Atlas: could not read stored pairing token:', err)
  }
}
const tokenReady = loadToken()

api.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.rpcToken) {
    rpcToken = changes.rpcToken.newValue || ''
  }
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let activeActions=0

// A background update must not interrupt a user-initiated action.
const withUserAction=async action=>{
  activeActions++
  try{return await action()}finally{activeActions--}
}

const VERSION_ALARM='atlas-extension-version'
let checkingVersion=false
// Alarms survive MV3 worker suspension; never keep the service worker awake
// via setInterval. A cheap paired status request is enough every two minutes.
async function ensureVersionAlarm(){
  if(!api.alarms?.get||!api.management?.getSelf)return
  try{
    if((await api.management.getSelf())?.installType!=='development'){
      await api.alarms.clear?.(VERSION_ALARM)
      return
    }
    if(!await api.alarms.get(VERSION_ALARM))await api.alarms.create(VERSION_ALARM,{periodInMinutes:2})
  }catch{}
}
async function canReloadNow(){
  if(activeActions)return false
  // Defer while a Chromium popup is open: reload closes it.
  if(api.runtime.getContexts&&(await api.runtime.getContexts({contextTypes:['POPUP']})).length)return false
  return activeActions===0
}
async function checkExtensionVersion(){
  if(checkingVersion||!api.runtime.reload||!api.management?.getSelf)return
  checkingVersion=true
  try{
    await tokenReady
    const token=rpcToken
    if(!token||!await canReloadNow())return
    const self=await api.management.getSelf()
    if(self?.installType!=='development')return
    const current=api.runtime.getManifest?.().version
    const response=await fetch(rpcURL+'/api/status',{headers:{'X-Atlas-Token':token},redirect:'error',credentials:'omit',signal:AbortSignal.timeout(5000)})
    if(!response.ok||rpcToken!==token)return
    const {extensionVersion:target}=await response.json()
    if(!globalThis.atlasExtensionVersionIsNewer(target,current))return
    const attempt=current+' → '+target
    if((await api.storage.local.get(['atlasExtensionReloadAttempt'])).atlasExtensionReloadAttempt===attempt)return
    if(!await canReloadNow()||rpcToken!==token)return
    // Persist before reload. If a different folder is loaded, don't spin.
    await api.storage.local.set({atlasExtensionReloadAttempt:attempt})
    if(!await canReloadNow()||activeActions||rpcToken!==token){
      await api.storage.local.remove('atlasExtensionReloadAttempt')
      return
    }
    api.runtime.reload()
  }catch{/* Offline/unsupported browser: try the next alarm. */}
  finally{checkingVersion=false}
}
api.alarms?.onAlarm?.addListener(alarm=>alarm.name===VERSION_ALARM?checkExtensionVersion():undefined)
api.runtime.onStartup?.addListener(()=>{ensureVersionAlarm();checkExtensionVersion()})
ensureVersionAlarm()


const rpcCall = async (method, path, body, tabId) => {
  if (
    typeof method !== 'string' ||
    typeof path !== 'string' ||
    (typeof body !== 'string' && body !== null)
  ) {
    return null
  }
  try {
    await tokenReady
    const headers = {}
    if (body) headers['Content-Type'] = 'application/json'
    // Atlas answers 401 to anything without this. An empty token is still
    // sent so the server's reply is a clean 401 rather than a network error,
    // which is what lets the popup say "not paired" instead of "offline".
    headers['X-Atlas-Token'] = rpcToken

    const res = await fetch(`${rpcURL}${path}`, {
      method: method,
      headers: headers,
      body: body,
    })
    if (!res.ok) {
      throw res.status
    }
    return res
  } catch (err) {
    if (tabId) {
      Promise.resolve(
        api.scripting.executeScript({
          target: { tabId: tabId },
          func: () => {
            alert(
              'Could not connect to Atlas!\nIs Atlas running and RPC enabled in Settings?',
            )
          },
        }),
      ).catch(() => {})
    }
    return null
  }
}

const notifyTabsToRefresh = async () => {
  try {
    const tabs = await api.tabs.query({
      url: ['*://*.f95zone.to/*', '*://*.lewdcorner.com/*'],
    })
    for (const tab of tabs || []) {
      if (tab && tab.id) {
        // Firefox rejects rather than resolving-with-lastError when no content
        // script is listening in that tab, so the catch is load-bearing there.
        Promise.resolve(
          api.tabs.sendMessage(tab.id, { action: 'refresh' }),
        ).catch(() => {})
      }
    }
  } catch (err) {
    console.warn('Error notifying tabs:', err)
  }
}

const addGame = async (url, tabId) => {
  await rpcCall('POST', '/api/games/add', JSON.stringify([url]), tabId)
  await sleep(400)
  await notifyTabsToRefresh()
}

// ── Remote AtlasDB queue-refresh (admin API) ────────────────────────────────
//
// The content script cannot safely do a credentialed cross-origin POST itself
// in every browser, so it asks the background to perform it. credentials:
// "include" is required so the user's existing atlas-gamesdb.com session cookie
// is sent; without it the admin endpoint returns 401.
const ATLAS_GAMESDB_ORIGIN = 'https://atlas-gamesdb.com'

// Cache admin-session check for a few minutes so MutationObserver + page
// navigations do not hammer the admin origin.
let adminSessionCache = { ok: false, checkedAt: 0 }
const ADMIN_SESSION_TTL_MS = 5 * 60 * 1000

const checkAdminSession = async (force = false) => {
  const now = Date.now()
  if (
    !force &&
    adminSessionCache.checkedAt &&
    now - adminSessionCache.checkedAt < ADMIN_SESSION_TTL_MS
  ) {
    return adminSessionCache.ok
  }

  try {
    // Hitting /admin/home:
    //   - logged in  → stays on /admin/home
    //   - logged out → redirected to /admin
    const res = await fetch(`${ATLAS_GAMESDB_ORIGIN}/admin/home`, {
      method: 'GET',
      credentials: 'include',
      redirect: 'follow',
      cache: 'no-store',
    })

    const finalUrl = (res.url || '').toLowerCase()
    const ok = finalUrl.includes('/admin/home')

    adminSessionCache = { ok, checkedAt: now }
    return ok
  } catch (err) {
    console.warn('[Atlas] admin session check failed:', err)
    adminSessionCache = { ok: false, checkedAt: now }
    return false
  }
}

const queueF95Refresh = async (f95Id, source) => {
  const id = Number(f95Id)
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error('Invalid thread id')
  }

  const body = { f95Id: id }
  if (source) body.source = source

  const res = await fetch(`${ATLAS_GAMESDB_ORIGIN}/admin/api/f95-refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'include',
  })

  let data = null
  try {
    data = await res.json()
  } catch (_) {
    // non-JSON body is fine; we still surface status
  }

  if (res.status >= 200 && res.status < 300) {
    // Successful queue implies a valid admin session — refresh the cache.
    adminSessionCache = { ok: true, checkedAt: Date.now() }
    return data || {}
  }

  // Auth failure → clear cache so the button disappears on next check
  if (res.status === 401 || res.status === 403) {
    adminSessionCache = { ok: false, checkedAt: Date.now() }
  }

  const errMsg =
    (data && (data.error || data.message)) ||
    (typeof data === 'string' ? data : null) ||
    `HTTP ${res.status}`
  throw new Error(`${res.status}: ${errMsg}`)
}

// Firefox keeps context menus under browser.menus and aliases contextMenus
// only when that permission is present. Chromium has no `menus` namespace at
// all. Resolve once rather than at every call site.
const menus = api.contextMenus || api.menus

// Extension Lifecycle Setup
api.runtime.onInstalled.addListener(async () => {
  if (!menus) return
  // Reloading an unpacked extension fires onInstalled again. Recreate only
  // our own menus, otherwise their existing IDs cause duplicate errors.
  await menus.removeAll?.()

  menus.create({
    id: 'add-page-to-atlas',
    title: 'Add this game to wishlist',
    contexts: ['page'],
    documentUrlPatterns: [
      '*://*.f95zone.to/threads/*',
      '*://*.lewdcorner.com/threads/*',
    ],
  })

  menus.create({
    id: 'add-link-to-atlas',
    title: 'Add this game to wishlist',
    contexts: ['link'],
    targetUrlPatterns: [
      '*://*.f95zone.to/threads/*',
      '*://*.lewdcorner.com/threads/*',
    ],
  })
})

if (menus) {
  menus.onClicked.addListener((info, tab) => {
    if (tab && tab.id) {
      switch (info.menuItemId) {
        case 'add-page-to-atlas':
          withUserAction(()=>addGame(info.pageUrl, tab.id))
          break
        case 'add-link-to-atlas':
          withUserAction(()=>addGame(info.linkUrl || info.pageUrl, tab.id))
          break
      }
    }
  })
}

// ── There is deliberately no action.onClicked listener here ──────────────────
//
// There used to be one, and it never ran. `action.default_popup` is set in
// every manifest, and when a popup is declared the browser opens it instead of
// dispatching onClicked -- in Chrome, Edge and Firefox alike. The toolbar-click
// path is served by the "Add Current Page to Atlas" button in popup.js, which
// is the code that was actually doing the work all along. Re-adding a listener
// here will not fix a toolbar button that appears unresponsive; removing
// default_popup from the manifests is the only thing that would, and that
// would cost the pairing UI.

// Handle messages from content.js (proxy RPC requests cleanly to prevent
// cross-origin issues or special permission popups)
api.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if(request?.action==='download_atlas_link'){
    const own=sender.id===api.runtime.id&&sender.tab&&(sender.frameId==null||sender.frameId===0)
    const origin=own&&globalThis.atlasOpenThreadTarget(sender.tab.url)
    const requested=globalThis.atlasOpenThreadTarget(request.thread)
    if(!origin||!requested||origin.url!==requested.url||typeof request.mirror!=='string'||request.mirror.length>4096){
      sendResponse({state:'error',message:'Unsupported Atlas download request.'});return false
    }
    const transfer=async()=>{
      await loadToken()
      const token=rpcToken
      if(!token)return {state:'error',message:'Pair the extension in Atlas Settings first.'}
      const headers={'X-Atlas-Token':token,'Content-Type':'application/json'}
      const call=async(path,options)=>fetch(rpcURL+path,{headers,redirect:'error',credentials:'omit',signal:AbortSignal.timeout(10000),...options})
      try{
        const res=await call('/api/downloads/picked',{method:'POST',body:JSON.stringify({thread:origin.url,mirror:request.mirror})})
        if(res.status===401)return {state:'error',message:'Re-pair the extension in Atlas Settings.'}
        const receipt=await res.json()
        if(res.status!==202)return receipt.state?receipt:{state:'error',message:'Update Atlas to use link selection.'}
        if(typeof receipt.id!=='string'||!/^[-a-f0-9]{36}$/i.test(receipt.id))return {state:'error',message:'Atlas did not confirm this request.'}
        // Poll the receipt, never repeat the POST: a lost response may still
        // have queued the file. Browser gates can need the user's attention.
        for(let attempt=0;attempt<130;attempt++){
          if(rpcToken!==token)return {state:'error',message:'Atlas pairing changed. Check Downloads.'}
          const status=await call('/api/downloads/picked?id='+encodeURIComponent(receipt.id),{})
          if(status.status===401)return {state:'error',message:'Atlas pairing changed. Check Downloads.'}
          const result=await status.json()
          if(result.state!=='pending')return result
          await sleep(2000)
        }
        return {state:'needs_input',message:'Still processing in Atlas. Check the resolver or Downloads.'}
      }catch{return {state:'error',message:'Could not confirm the link. Start Atlas or check Downloads before retrying.'}}
    }
    withUserAction(transfer).then(sendResponse,()=>sendResponse({state:'error',message:'Could not confirm the link. Check Atlas Downloads.'}))
    return true
  }
  if(request?.action==='get_thread_palette'){
    const popupUrl=api.runtime.getURL('popup/popup.html')
    const own=sender.id===api.runtime.id
    // The popup has no tab, but it is the same trusted extension document that
    // already opens Atlas. A random page still cannot ask for the palette.
    const fromPopup=own&&!sender.tab&&(!sender.url||sender.url===popupUrl)
    const fromThread=own&&sender.tab&&(sender.frameId==null||sender.frameId===0)&&globalThis.atlasOpenThreadTarget(sender.tab.url)
    if(!fromPopup&&!fromThread){
      sendResponse({palette:null});return false
    }
    // Theme sync must not wait for or fail with the potentially large library
    // snapshot. This narrow paired request is independent of /api/games.
    rpcCall('GET','/api/settings?appearance=1',null)
      .then(async res=>sendResponse({palette:res?(await res.json()).thread_palette:null}))
      .catch(()=>sendResponse({palette:null}))
    return true
  }
  if (request?.action === 'open_atlas_thread') {
    const popupUrl = api.runtime.getURL('popup/popup.html')
    const ownSender = sender.id === api.runtime.id || (!sender.id && sender.url === popupUrl)
    const fromPopup = ownSender && !sender.tab && (!sender.url || sender.url === popupUrl)
    const tabThread = ownSender && (sender.frameId == null || sender.frameId === 0)
      ? globalThis.atlasOpenThreadTarget(sender.tab?.url || sender.url) : null
    const requested = request.url ? globalThis.atlasOpenThreadTarget(request.url) : null
    // A page content script may only open its own current forum thread.
    if ((!fromPopup && (!tabThread || !requested || tabThread.url !== requested.url)) ||
        (request.url && !requested)) {
      sendResponse({ ok:false,error:'Unsupported Atlas open request.' })
      return false
    }
    const open = async () => {
      await loadToken()
      if (!rpcToken) throw new Error('Pair the extension in Atlas Settings first.')
      for (let attempt = 0; attempt < 90; attempt++) {
        const res = await fetch(`${rpcURL}/api/window/show`, {
          method: 'POST',
          headers: { 'X-Atlas-Token': rpcToken, 'Content-Type': 'application/json' },
          body: requested ? JSON.stringify({ url: requested.url }) : undefined,
        }).catch(() => null)
        if (res && res.status !== 503) {
          if (!res.ok) {
            const data=await res.json().catch(()=>null)
            throw new Error(res.status===401?'Re-pair the extension in Atlas Settings.':data?.error||'Atlas could not open this title.')
          }
          return
        }
        // A cold click has already requested the native protocol launch;
        // a warm content click should not silently wait 45s for a closed app.
        if (!request.wake && !res) throw new Error('Atlas is offline. Click again to start it.')
        await sleep(500)
      }
      throw new Error('Atlas did not start. Check the desktop app and its extension settings.')
    }
    withUserAction(open).then(() => sendResponse({ ok: true }), err => sendResponse({ ok: false, error: err.message }))
    return true
  }
  if (request && request.action === 'get_data') {
    Promise.all([
      rpcCall('GET', '/api/games', null),
      rpcCall('GET', '/api/settings', null),
    ])
      .then(async ([resG, resS]) => {
        const games = resG ? await resG.json() : []
        const settings = resS ? await resS.json() : {}
        let connection='connected'
        if (!resG || !resS) {
          const ping=await fetch(`${rpcURL}/api/ping`).catch(()=>null)
          connection=ping?.ok?'unpaired':'offline'
        }
        sendResponse({ games, settings, connection })
      })
      .catch(() => {
        sendResponse({ games: [], settings: {}, connection:'offline' })
      })
    return true // async response
  }

  if (request && request.action === 'queue_f95_refresh') {
    withUserAction(()=>queueF95Refresh(request.f95Id, request.source))
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err && err.message ? err.message : String(err),
        }),
      )
    return true // async response
  }

  if (request && request.action === 'check_admin_session') {
    checkAdminSession(Boolean(request.force))
      .then((ok) => sendResponse({ ok }))
      .catch(() => sendResponse({ ok: false }))
    return true // async response
  }
})