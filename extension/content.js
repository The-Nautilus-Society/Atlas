// content.js - Atlas Browser Extension Content Script
/* global module */
;(function () {
  let gamesList = []
  let atlasConnection='offline'
  let hideOfficialF95Library=false
  let floatThreadActions=false
  let threadPalette=null
  let paletteEpoch=0
  let armedThread=null
  let downloadPending=false
  let userSettings = {
    icon_glow: true,
    highlight_tags: false,
    tags_highlights: {},
  }

  // globalThis.atlasBrowser is installed by compat.js, which every manifest
  // lists ahead of this file in content_scripts.js. Content scripts from one
  // extension share an isolated-world global, so it is already present here.
  const api = globalThis.atlasBrowser

  const logoUrl = api?.runtime?.getURL ? api.runtime.getURL('icons/logo.png') : ''

  const THREAD_ID_PATTERNS = {
    f95: /(?:^|\/\/|\.)f95zone\.to\/threads\/(?:(?:[^\/?#]*)[.-])?(\d+)/i,
    lewdcorner: /(?:^|\/\/|\.)lewdcorner\.com\/threads\/(?:(?:[^\/?#]*)[.-])?(\d+)/i,
  }

  // Parses thread URLs to extract host forum site and thread ID, ensuring site-isolated game matching
  const extractThreadInfo = (urlStr) => {
    if (!urlStr) return null
    const text = String(urlStr).trim()

    for (const [site, pattern] of Object.entries(THREAD_ID_PATTERNS)) {
      const match = pattern.exec(text)
      if (match) {
        const id = Number.parseInt(match[1], 10)
        if (Number.isInteger(id) && id > 0) {
          return { site, id }
        }
      }
    }

    // Handles relative thread paths by checking current document domain
    const relativeMatch = /^\/?threads\/(?:(?:[^\/?#]*)[.-])?(\d+)/i.exec(text)
    if (relativeMatch) {
      const id = Number.parseInt(relativeMatch[1], 10)
      if (Number.isInteger(id) && id > 0) {
        let site = null
        const hostname = typeof window !== 'undefined' ? window.location?.hostname || '' : ''
        if (hostname.includes('lewdcorner.com')) site = 'lewdcorner'
        else if (hostname.includes('f95zone.to')) site = 'f95'
        if (site) return { site, id }
      }
    }

    return null
  }

  // Matches a thread against Atlas games by verifying matching site source (f95Id vs lcId) to prevent cross-site ID collisions
  const findGameForThread = (threadInfo, customGamesList = null) => {
    if (!threadInfo || !threadInfo.site || !threadInfo.id) return null
    const list = customGamesList || gamesList
    if (!list || list.length === 0) return null

    const targetId = threadInfo.id

    const found = list.find((g) => {
      if (threadInfo.site === 'f95') {
        const f95 = g.f95Id ? Number.parseInt(g.f95Id, 10) : null
        return f95 === targetId
      }
      if (threadInfo.site === 'lewdcorner') {
        const lc = g.lcId ? Number.parseInt(g.lcId, 10) : null
        return lc === targetId
      }
      return false
    })

    return found || null
  }

  // sendMessage is the one API where the two namespaces genuinely differ in
  // shape rather than just in spelling: Firefox's browser.runtime.sendMessage
  // takes no callback and returns a promise, while Chromium MV3 accepts either.
  // Promise.resolve() over the return value covers both without branching on
  // which browser this is.
  const fetchAtlasData = async () => {
    if (!api?.runtime?.sendMessage) return
    try {
      const response = await Promise.resolve(
        api.runtime.sendMessage({ action: 'get_data' }),
      )
      if (response) {
        if (Array.isArray(response.games)) gamesList = response.games
        if (response.settings) userSettings = response.settings
        atlasConnection=response.connection||'offline'
        renderOpenThreadButton()
      }
    } catch {
      // Background asleep, extension reloading, or no host access granted yet.
      // Badges simply do not render this pass; the next refresh retries.
    }
  }

  const createContainer = () => {
    const c = document.createElement('div')
    c.classList.add('atlas-library-icons')
    c.style.display = 'inline-flex'
    c.style.alignItems = 'center'
    c.style.verticalAlign = 'middle'
    c.style.marginRight = '6px'
    return c
  }

  const createIcon = (threadInfo, targetGame = null) => {
    const badge = document.createElement('span')
    badge.classList.add('atlas-badge-pill')

    const img = document.createElement('img')
    img.src = logoUrl
    img.classList.add('atlas-badge-logo')
    img.style.width = '14px'
    img.style.height = '14px'
    img.style.objectFit = 'contain'
    img.style.verticalAlign = 'middle'
    img.style.marginRight = '3px'

    const game = targetGame || findGameForThread(threadInfo)

    let bgColor = '#3b82f6'
    let borderColor = '#60a5fa'
    let symbol = ''
    let tooltipText = 'Tracked in Atlas'

    if (game) {
      if (game.installed) {
        bgColor = '#15803d' // Green for Installed
        borderColor = '#22c55e'
        symbol = '✓'
        tooltipText = `In Atlas Library (Installed: ${game.installedVersion || 'v1.0'})`
      } else if (game.isWishlist) {
        bgColor = '#7e22ce' // Purple for Wishlist
        borderColor = '#a855f7'
        symbol = '♥'
        tooltipText = 'In Atlas Wishlist'
      } else {
        bgColor = '#1d4ed8' // Blue for Tracked
        borderColor = '#3b82f6'
        symbol = '★'
        tooltipText = 'Tracked in Atlas'
      }

      if (game.notes) tooltipText += `\n\nNotes: ${game.notes}`
      if (game.rating) tooltipText += `\nRating: ${game.rating}/10`
    }

    badge.setAttribute('title', tooltipText)
    badge.style.display = 'inline-flex'
    badge.style.alignItems = 'center'
    badge.style.justifyContent = 'center'
    badge.style.backgroundColor = bgColor
    badge.style.border = `1px solid ${borderColor}`
    badge.style.borderRadius = '4px'
    badge.style.padding = '2px 5px'
    badge.style.fontSize = '11px'
    badge.style.fontWeight = 'bold'
    badge.style.color = '#ffffff'
    badge.style.cursor = 'pointer'

    if (userSettings.icon_glow) {
      badge.style.boxShadow = `0 0 8px ${borderColor}aa`
    }

    badge.appendChild(img)
    if (symbol) {
      const symbolSpan = document.createElement('span')
      symbolSpan.textContent = symbol
      symbolSpan.style.fontSize = '11px'
      symbolSpan.style.lineHeight = '1'
      badge.appendChild(symbolSpan)
    }

    badge.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      alert(`Atlas Game Tracker\n\n${tooltipText}`)
    })

    return badge
  }

  const createNbsp = () => {
    const span = document.createElement('span')
    span.style.display = 'inline-block'
    span.innerHTML = '&nbsp;'
    return span
  }

  const isValidHrefElem = (elem, elemInfo, pageInfo) => {
    if (!elem || !elem.href) return false

    // Filter out reply links and pagination URLs (e.g. /page-2)
    if (/reply\?.*$/.test(elem.href)) return false
    if (/page-\d+/.test(elem.href)) return false

    // Filter out thread tabs (DISCUSSION, REVIEWS) and header navigation
    if (elem.closest('.pageNav') || elem.closest('.pageNavWrapper') || elem.closest('.pageNav-page')) return false

    if (elem.closest('.tabs') || elem.closest('.tabs-tab') || elem.closest('.p-body-header') || elem.closest('.memberHeader')) return false
    if (elem.classList.contains('button') || elem.classList.contains('tabs-tab') || elem.classList.contains('u-concealed')) return false

    // If we are on a thread page, do NOT spawn inline badges on links to the exact same thread
    if (pageInfo && elemInfo && pageInfo.site === elemInfo.site && pageInfo.id === elemInfo.id) return false

    return true
  }

  const renderBadges = () => {
    if (!gamesList || gamesList.length === 0) return

    // 1. Thread Header Badge (for active thread page)
    const pageInfo = extractThreadInfo(document.location.href)
    if (pageInfo) {
      const pageGame = findGameForThread(pageInfo)
      if (pageGame) {
        const titleElem =
          document.getElementsByClassName('p-title-value')[0] ||
          document.querySelector('.p-title > h1')
        if (titleElem && !titleElem.querySelector('.atlas-library-icons')) {
          const container = createContainer()
          container.appendChild(createIcon(pageInfo, pageGame))
          const childNodes = Array.from(titleElem.childNodes)
          const targetChild = childNodes[childNodes.length - 1]
          if (targetChild) {
            titleElem.insertBefore(container, targetChild)
            titleElem.insertBefore(createNbsp(), targetChild)
          } else {
            titleElem.appendChild(container)
          }
        }
      }
    }

    // 2. Thread Links Badges (Search results, latest updates, index)
    for (const elem of document.querySelectorAll('a[href*="/threads/"]')) {
      const elemInfo = extractThreadInfo(elem.href)
      if (!elemInfo) continue
      const elemGame = findGameForThread(elemInfo)
      if (!elemGame) continue
      if (!isValidHrefElem(elem, elemInfo, pageInfo)) continue
      if (elem.querySelector('.atlas-library-icons') || elem.parentNode?.querySelector('.atlas-library-icons')) continue

      const isImage =
        elem.classList.contains('resource-tile_link') ||
        (elem.parentNode && elem.parentNode.parentNode && elem.parentNode.parentNode.classList.contains('es-slides'))

      const container = createContainer()
      container.appendChild(createIcon(elemInfo, elemGame))

      if (isImage) {
        container.style.position = 'absolute'
        container.style.zIndex = '50'
        container.style.left = '5px'
        container.style.top = '5px'
        container.style.background = 'rgba(24, 24, 27, 0.85)'
        container.style.padding = '2px'
        container.style.borderRadius = '4px'
        elem.appendChild(container)
      } else if (elem.children.length > 0) {
        const whitespaces = elem.querySelectorAll('span.label-append')
        if (whitespaces.length > 0) {
          const lastWhitespace = whitespaces[whitespaces.length - 1]
          lastWhitespace.insertAdjacentElement('afterend', createNbsp())
          lastWhitespace.insertAdjacentElement('afterend', container)
        } else if (elem.classList.contains('link--internal')) {
          if (elem.querySelector('img[data-src]')) continue
          elem.insertAdjacentElement('beforebegin', container)
          elem.insertAdjacentElement('beforebegin', createNbsp())
        }
      } else {
        elem.insertAdjacentElement('beforebegin', container)
        elem.insertAdjacentElement('beforebegin', createNbsp())
      }
    }
  }

  // ── Queue Refresh button (opt-in via popup checkbox) ───────────────────────
  //
  // Shown only when the user enables "Show queue-refresh button" in the
  // extension popup. Default is off. The AtlasDB API still requires an admin
  // session; non-admins get an error toast if they enable the option and click.

  const BUTTON_TEXT = '↻'

  const showToast = (msg, isError) => {
    let t = document.getElementById('atlas-refresh-toast')
    if (!t) {
      t = document.createElement('div')
      t.id = 'atlas-refresh-toast'
      document.body.appendChild(t)
    }
    t.textContent = msg
    t.className = isError ? 'atlas-toast error' : 'atlas-toast ok'
    t.style.display = 'block'
    clearTimeout(t._hide)
    t._hide = setTimeout(() => {
      t.style.display = 'none'
    }, 6000)
  }

  const isQueueRefreshEnabled = async () => {
    if (!api?.storage?.local) return false
    try {
      const result = await api.storage.local.get(['showQueueRefresh'])
      return Boolean(result && result.showQueueRefresh)
    } catch {
      return false
    }
  }

  const queueRefreshViaBackground = async (threadId, source) => {
    if (!api?.runtime?.sendMessage) {
      throw new Error('Extension messaging unavailable')
    }
    const response = await Promise.resolve(
      api.runtime.sendMessage({
        action: 'queue_f95_refresh',
        f95Id: threadId,
        source: source,
      }),
    )
    if (!response) {
      throw new Error('No response from background')
    }
    if (!response.ok) {
      throw new Error(response.error || 'Unknown error')
    }
    return response.data || {}
  }

  const removeQueueRefreshButton = () => {
    const existing = document.getElementById('atlas-queue-btn')
    if (existing) existing.remove()
    document.getElementById('atlas-download-thread')?.classList.remove('atlas-has-refresh')
  }

  // Keep the maintainer action with Open in Atlas, even when the forum
  // replaces its toolbar dynamically. Fallback keeps legacy layouts usable.
  const placeQueueRefreshButton=btn=>{
    const actions=document.getElementById('atlas-thread-actions')
    if(actions){
      document.getElementById('atlas-download-thread')?.classList.add('atlas-has-refresh')
      btn.classList.remove('atlas-floating')
      if(btn.parentElement!==actions||actions.lastElementChild!==btn)actions.append(btn)
      return
    }
    const title=document.querySelector('.p-title-value')||document.querySelector('.p-title')||document.querySelector('h1')
    const area=title?.parentElement||document.body
    btn.classList.toggle('atlas-floating',!title)
    if(btn.parentElement!==area)area.appendChild(btn)
  }

  const addQueueRefreshButton = async () => {
    const pageInfo = extractThreadInfo(document.location.href)
    if (!pageInfo) {
      removeQueueRefreshButton()
      return
    }

    const enabled = await isQueueRefreshEnabled()
    if (!globalThis.document) return
    if (!enabled) {
      removeQueueRefreshButton()
      return
    }

    const existing=document.getElementById('atlas-queue-btn')
    if(existing){if(!existing.disabled)existing.title=`Queue thread ${pageInfo.id} for re-scrape in AtlasDB (admin)`;placeQueueRefreshButton(existing);return}

    const btn = document.createElement('button')
    btn.id = 'atlas-queue-btn'
    btn.textContent = BUTTON_TEXT
    btn.setAttribute('aria-label','Refresh AtlasDB')
    btn.title = `Queue thread ${pageInfo.id} for re-scrape in AtlasDB (admin)`

    btn.addEventListener('click', async () => {
      if (btn.disabled) return
      const pageInfo=extractThreadInfo(document.location.href)
      if(!pageInfo)return
      btn.disabled = true
      btn.setAttribute('aria-busy','true')
      btn.title = 'Queueing AtlasDB refresh…'

      const source = pageInfo.site === 'lewdcorner' ? 'lc' : 'f95'

      try {
        const result = await queueRefreshViaBackground(pageInfo.id, source)
        if (result.reused) {
          showToast(`Already queued (id ${pageInfo.id})`, false)
        } else {
          showToast(
            `Queued id ${pageInfo.id} (${source}) – worker will pick it up`,
            false,
          )
        }
      } catch (err) {
        showToast(err.message || String(err), true)
        console.error('[Atlas Queue Refresh]', err)
      } finally {
        btn.disabled = false
        btn.removeAttribute('aria-busy')
        btn.title = 'Refresh AtlasDB thread listing'
      }
    })

    placeQueueRefreshButton(btn)
  }

  // Match only the forum's title-action control, not navigation links or
  // arbitrary controls elsewhere on the page. When it isn't present, keep
  // our independent action reachable in the title action area.
  const findOfficialLibraryButton=()=>{
    // XenForo places the real thread toolbar below the header. A title
    // action area can exist but be empty, so search both, not just the first.
    const areas=document.querySelectorAll('.block-outer-opposite,.p-title-pageAction,.p-body-header')
    for(const area of areas)for(const button of area.querySelectorAll('a,button,[role="button"]')){
      if(button.id==='atlas-open-thread'||button.closest('.message-body,.message-content,.bbWrapper'))continue
      const labels=[button.textContent,button.getAttribute('title'),button.getAttribute('aria-label')]
        .map(value=>String(value||'').trim().replace(/\s+/g,' ').toLowerCase())
      if(labels.some(label=>['open in f95zone library','f95zone library','f95zone library button'].includes(label)||/\bopen in f95zone library$/.test(label)))return button
      // Some forum layouts label the official library action simply Library.
      // Only accept that label on a link whose path is actually a library
      // action inside this title's page-action container.
      const href=button.getAttribute('href')||''
      if(labels.includes('library')&&/^\/?(?:library|f95zone-library)(?:\/|\?|$)/i.test(href))return button
    }
    return null
  }

  // Move the same actions between the toolbar and a viewport-fixed panel;
  // never duplicate click handlers or allow a theme to inject arbitrary CSS.
  const floatingThreadArea=()=>{
    let panel=document.getElementById('atlas-thread-panel')
    if(!panel){
      panel=document.createElement('aside')
      panel.id='atlas-thread-panel'
      panel.setAttribute('aria-label','Atlas thread actions')
      const heading=document.createElement('div')
      heading.className='atlas-panel-heading'
      const logo=document.createElement('img')
      logo.src=logoUrl
      logo.alt=''
      const caption=document.createElement('span')
      caption.textContent='Atlas · Thread actions'
      heading.append(logo,caption)
      const actions=document.createElement('div')
      actions.className='atlas-panel-actions'
      panel.append(heading,actions)
      document.body.appendChild(panel)
    }
    panel.title=threadPalette?'Atlas theme':'Atlas theme unavailable; sync with the desktop app.'
    for(const key of ['primary','secondary','border','text','accent']){
      const value=threadPalette?.[key]
      const property='--atlas-panel-'+key
      const safe=typeof value==='string'&&/^#[0-9a-f]{6}$/i.test(value)?value:''
      if(panel.style.getPropertyValue(property)!==safe)panel.style.setProperty(property,safe)
    }
    return panel.querySelector('.atlas-panel-actions')
  }

  const PALETTE_HEX=/^#[0-9a-f]{6}$/i
  // Drop anything that is not a 6-digit hex so a theme file cannot inject CSS.
  const paletteColor=key=>{
    const value=threadPalette?.[key]
    return typeof value==='string'&&PALETTE_HEX.test(value)?value:''
  }
  // Relative luminance, not a hardcoded light/dark flag: Theme Builder can
  // emit a pale accent, and the old white labels disappear on those fills.
  const channelLuminance=hex=>{
    const channel=index=>{
      const value=parseInt(hex.slice(index,index+2),16)/255
      return value<=0.03928?value/12.92:((value+0.055)/1.055)**2.4
    }
    return 0.2126*channel(1)+0.7152*channel(3)+0.0722*channel(5)
  }
  // WCAG contrast so a custom Atlas theme cannot leave labels the same
  // luminance as the fill they sit on.
  const contrastRatio=(a,b)=>{
    const left=channelLuminance(a),right=channelLuminance(b)
    const [hi,lo]=left>right?[left,right]:[right,left]
    return (hi+0.05)/(lo+0.05)
  }
  const contrastOn=hex=>contrastRatio(hex,'#111111')>=contrastRatio(hex,'#ffffff')?'#111111':'#ffffff'
  // Avoid rewriting identical values: the forum MutationObserver re-renders often.
  const setPaletteProperty=(target,property,value)=>{
    if(target.style.getPropertyValue(property)!==value)target.style.setProperty(property,value)
  }
  // Inline buttons, the status card and the pick outline all live outside the
  // optional floating panel, so the palette has to land on a root they share.
  const applyThreadPalette=()=>{
    const root=document.documentElement
    for(const key of ['primary','secondary','border','text','accent'])
      setPaletteProperty(root,'--atlas-'+key,paletteColor(key))
    const accent=paletteColor('accent'),primary=paletteColor('primary'),text=paletteColor('text')
    setPaletteProperty(root,'--atlas-on-accent',accent?contrastOn(accent):'')
    const surfaceText=primary&&text&&contrastRatio(primary,text)>=3?text:(primary?contrastOn(primary):'')
    setPaletteProperty(root,'--atlas-on-surface',surfaceText)
  }

  // Fetch only the palette; a slow/failed library sync must not wipe it.
  // Inline mode is the default, so this cannot wait for the floating toggle.
  const fetchThreadPalette=async()=>{
    if(!globalThis.atlasOpenThreadTarget(document.location.href))return
    const epoch=++paletteEpoch
    try{
      const response=await api.runtime.sendMessage({action:'get_thread_palette'})
      if(epoch===paletteEpoch&&response?.palette){threadPalette=response.palette;applyThreadPalette();renderOpenThreadButton()}
    }catch{}
  }

  // Keep feedback in the existing Atlas corner panel where available; inline
  // mode uses the same lightweight status card without moving the toolbar.
  const showPickerStatus=(state,message)=>{
    let status=document.getElementById('atlas-download-status')
    if(!status){
      status=document.createElement('div')
      status.id='atlas-download-status'
      status.setAttribute('role','status')
      status.setAttribute('aria-live','polite')
      document.body.appendChild(status)
    }
    const panel=document.getElementById('atlas-thread-panel')
    const parent=panel||document.body
    if(status.parentElement!==parent)parent.append(status)
    status.dataset.state=state
    const icon=document.createElement('span')
    icon.className='atlas-picker-icon'
    icon.textContent=state==='queued'||state==='already_queued'?'✓':state==='pending'?'…':state==='error'?'!':''
    const label=document.createElement('span')
    label.textContent=message
    const logo=document.createElement('img')
    logo.src=logoUrl;logo.alt=''
    status.replaceChildren(logo,icon,label)
    status.hidden=false
    clearTimeout(status._hide)
    if(state!=='selecting'&&state!=='pending')status._hide=setTimeout(()=>{status.hidden=true},5000)
  }

  const setArmedThread=target=>{
    armedThread=target
    document.body.classList.toggle('atlas-pick-link',Boolean(target))
    const button=document.getElementById('atlas-download-thread')
    if(button){
      button.textContent=target?'Cancel':'Download in Atlas'
      button.setAttribute('aria-pressed',String(Boolean(target)))
    }
  }

  // Only the user's next deliberate, trusted link click on this same thread
  // is intercepted. No passive link monitoring, synthetic page clicks or
  // automatic retries of an uncertain mutation.
  const pickDownloadLink=async event=>{
    if(!armedThread||downloadPending||!event.isTrusted||event.button!==0||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return
    const anchor=event.target?.closest?.('a[href]')
    if(!anchor||anchor.closest('#atlas-thread-actions,#atlas-thread-panel,#atlas-download-status'))return
    const current=globalThis.atlasOpenThreadTarget(document.location.href)
    if(!current||current.url!==armedThread){setArmedThread(null);return}
    event.preventDefault();event.stopImmediatePropagation()
    const mirror=anchor.href
    setArmedThread(null)
    downloadPending=true
    const button=document.getElementById('atlas-download-thread')
    if(button){button.disabled=true;button.setAttribute('aria-busy','true')}
    showPickerStatus('pending','Preparing mirror in Atlas… Check Atlas if a resolver opens.')
    try{
      const result=await api.runtime.sendMessage({action:'download_atlas_link',thread:current.url,mirror})
      const claimsQueued=['queued','already_queued'].includes(result?.state)
      const committed=claimsQueued&&Number.isSafeInteger(result.id)&&result.id>0
      showPickerStatus(committed?result.state:result?.state==='needs_input'||result?.state==='needs_choice'?'notice':'error',
        committed?result.message||'Queued in Atlas.':claimsQueued?'Atlas did not confirm a queued download.':result?.message||'Atlas could not confirm this link.')
    }catch{showPickerStatus('error','Could not confirm this link. Check Downloads in Atlas.')}
    finally{
      downloadPending=false
      const live=document.getElementById('atlas-download-thread')
      if(live){live.disabled=false;live.removeAttribute('aria-busy')}
    }
  }

  const ensureDownloadButton=actions=>{
    let btn=document.getElementById('atlas-download-thread')
    if(!btn){
      btn=document.createElement('button')
      btn.type='button';btn.id='atlas-download-thread';btn.textContent='Download in Atlas'
      btn.title='Select one mirror link on this thread'
      btn.setAttribute('aria-pressed','false')
      btn.addEventListener('click',event=>{
        if(!event.isTrusted||downloadPending)return
        if(armedThread){setArmedThread(null);showPickerStatus('notice','Selection canceled.');return}
        const current=globalThis.atlasOpenThreadTarget(document.location.href)
        if(!current)return
        setArmedThread(current.url)
        showPickerStatus('selecting','Select a mirror link · Esc to cancel')
      })
    }
    if(btn.parentElement!==actions||actions.children[1]!==btn)actions.insertBefore(btn,actions.children[1]||null)
    btn.disabled=downloadPending
  }

  const renderOpenThreadButton=()=>{
    const thread=globalThis.atlasOpenThreadTarget?.(document.location.href)
    const previous=document.getElementById('atlas-open-thread')
    const official=thread?.site==='f95'?findOfficialLibraryButton():null
    for(const hidden of document.querySelectorAll('.atlas-hidden-official-library')){
      if(hidden!==official||!hideOfficialF95Library)hidden.classList.remove('atlas-hidden-official-library')
    }
    if(official&&hideOfficialF95Library)official.classList.add('atlas-hidden-official-library')
    if(armedThread&&thread?.url!==armedThread)setArmedThread(null)
    if(!thread){document.getElementById('atlas-thread-actions')?.remove();document.getElementById('atlas-thread-panel')?.remove();return}
    applyThreadPalette()
    const area=floatThreadActions?floatingThreadArea():
      official?.parentElement||document.querySelector('.block-outer-opposite')||document.querySelector('.p-title-pageAction')||
      document.querySelector('.p-title-value')?.parentElement||document.querySelector('.p-title')
    if(!area){document.getElementById('atlas-thread-panel')?.remove();return}
    const btn=previous||document.createElement('a')
    if(!previous){
      btn.id='atlas-open-thread'
      // Do not inherit XenForo's site-specific button min-height, padding or
      // gradients: both forums get exactly the same controls.
      btn.className='atlas-open-thread'
      btn.textContent='Open in Atlas'
      btn.href='atlas-library://launch'
      btn.title='Open this thread in your Atlas desktop library or Browse'
      btn.addEventListener('click',async event=>{
        const current=globalThis.atlasOpenThreadTarget(document.location.href)
        if(!current){event.preventDefault();return}
        if(atlasConnection!=='offline')event.preventDefault()
        if(atlasConnection==='unpaired'){showToast('Pair the extension in Atlas Settings first.',true);return}
        try{
          const result=await api.runtime.sendMessage({action:'open_atlas_thread',url:current.url,wake:atlasConnection==='offline'})
          if(!result?.ok)throw new Error(result?.error||'Could not open Atlas.')
          atlasConnection='connected'
        }catch(error){
          if(/offline|did not start/i.test(error.message))atlasConnection='offline'
          showToast(error.message||'Could not open Atlas.',true)
        }
      })
    }
    // One isolated flex group moves intact between native toolbar and panel.
    let actions=document.getElementById('atlas-thread-actions')
    if(!actions){
      actions=document.createElement('div')
      actions.id='atlas-thread-actions';actions.setAttribute('role','group')
      actions.setAttribute('aria-label','Atlas thread actions')
    }
    if(actions.firstElementChild!==btn)actions.prepend(btn)
    ensureDownloadButton(actions)
    if(area.firstElementChild!==actions)area.prepend(actions)
    const refresh=document.getElementById('atlas-queue-btn')
    if(refresh)placeQueueRefreshButton(refresh)
    const status=document.getElementById('atlas-download-status')
    const statusParent=floatThreadActions?document.getElementById('atlas-thread-panel'):document.body
    if(status&&statusParent&&status.parentElement!==statusParent)statusParent.append(status)
    if(!floatThreadActions)document.getElementById('atlas-thread-panel')?.remove()
  }

  const init = async () => {
    // The thread action itself does not need a library download or live RPC.
    // Put it on the page promptly, including when Atlas is asleep.
    renderOpenThreadButton()
    try {
      const prefs=await api.storage.local.get(['hideOfficialF95Library','floatThreadActions'])
      hideOfficialF95Library=prefs?.hideOfficialF95Library===true
      floatThreadActions=prefs?.floatThreadActions===true
    } catch {}
    renderOpenThreadButton()
    const dataReady=fetchAtlasData()
    fetchThreadPalette()
    document.addEventListener('click',pickDownloadLink,true)
    document.addEventListener('keydown',event=>{if(event.isTrusted&&event.key==='Escape'&&armedThread){setArmedThread(null);showPickerStatus('notice','Selection canceled.')}})
    window.addEventListener('focus',fetchThreadPalette)
    // Switching theme in Atlas does not focus this tab. Refetch when the
    // forum page is shown again so the new colors appear without a reload.
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')fetchThreadPalette()})

    // MutationObserver to render badges dynamically when user navigates or loads AJAX content
    const observer = new MutationObserver(() => {
      renderOpenThreadButton()
      renderBadges()
      addQueueRefreshButton()
    })
    observer.observe(document.body, { childList: true, subtree: true })
    // The optional admin control is also independent of the library snapshot.
    addQueueRefreshButton()

    // React when the popup checkbox changes without requiring a full reload
    if (api?.storage?.onChanged) {
      api.storage.onChanged.addListener((changes, area) => {
        if(area==='local'&&changes.hideOfficialF95Library){
          hideOfficialF95Library=changes.hideOfficialF95Library.newValue===true
          renderOpenThreadButton()
        }
        if(area==='local'&&changes.floatThreadActions){
          floatThreadActions=changes.floatThreadActions.newValue===true
          renderOpenThreadButton()
          fetchThreadPalette()
        }
        if (area === 'local' && changes.showQueueRefresh) {
          addQueueRefreshButton()
        }
      })
    }
    await dataReady
    renderOpenThreadButton()
    renderBadges()
    await addQueueRefreshButton()
  }

  // Exports for Node/Vitest test suite
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      extractThreadInfo,
      findGameForThread,
      isValidHrefElem,
    }
  }

  if (typeof document !== 'undefined') {
	// Listen for refresh triggers from background.js
    if (api?.runtime?.onMessage) {
      api.runtime.onMessage.addListener((msg) => {
        if (msg && msg.action === 'refresh') {
          fetchAtlasData().then(()=>{renderBadges();renderOpenThreadButton()});fetchThreadPalette()
        }
      })
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init)
    } else {
      init()
    }
  }
})()