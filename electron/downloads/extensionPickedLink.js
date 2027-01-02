'use strict'

const { SITES } = require('./xenforoThreadParser')
const { pluginFor } = require('./hosts')
const { parseMegaLink } = require('./hosts/megaLink')

// Only recognized public mirror shapes cross the local RPC trust boundary;
// never let a page turn the desktop downloader into an arbitrary URL fetcher.
const mirrorHosts = /^(?:www\.)?(?:pixeldrain\.(?:com|net)|mega(?:\.co)?\.nz|gofile\.io|buzzheavier\.com|bzzhr\.(?:to|co))$/i
const publicUrl = value => {
  try {
    if (typeof value !== 'string' || value.length > 4096) return null
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : null
  } catch { return null }
}

function directMirror(value) {
  const url = publicUrl(value)
  if (!url) return null
  const host = url.hostname.toLowerCase()
  const path = url.pathname
  const base = host.replace(/^www\./, '')
  let kind = 'file'
  if (/^pixeldrain\.(com|net)$/.test(base)) {
    if (/^\/(?:l|d)\/[A-Za-z0-9_-]+(?:\/[^?#]+)?\/?$/.test(path)) kind = 'choice'
    else if(!/^\/(?:u|api\/file)\/[A-Za-z0-9_-]+\/?$/.test(path)) return null
  } else if (/^mega(?:\.co)?\.nz$/.test(base)) {
    const mega = parseMegaLink(url.href)
    if (!mega || !/^\/(?:file|folder)\/[A-Za-z0-9_-]+$|^\/$/.test(path)) return null
    const expected = mega.kind === 'file' ? 43 : 22
    if (mega.keyBase64.length !== expected) return null
    const fragment = url.hash
    if (path === '/' ? !/^#(?:!|F!)[A-Za-z0-9_-]+![A-Za-z0-9_-]+$/.test(fragment) : !/^#[A-Za-z0-9_-]+$/.test(fragment)) return null
    if (mega.kind === 'folder') kind = 'choice'
  } else if (base === 'gofile.io') {
    if (!/^\/d\/[A-Za-z0-9]+\/?$/.test(path)) return null
    kind = 'gofile'
  } else if (/^[a-z0-9-]+\.gofile\.io$/.test(host)&&host!=='api.gofile.io') {
    if (!/^\/download\/web\/[A-Za-z0-9_-]+\/[^/]+$/.test(path)) return null
  } else if (/^(?:buzzheavier\.com|bzzhr\.(?:to|co))$/.test(base)) {
    if (!/^\/(?:f\/)?[A-Za-z0-9]{4,}(?:\/[^/]+)?\/?$/.test(path)) return null
  } else if (host === 'ts.bzzhr.to' && /^\/d\/[A-Za-z0-9]+\/?$/.test(path)) {
    // This is a public signed CDN file grant issued by the normal resolver.
    // Preserve it only on the known direct file route.
    if ([...url.searchParams.keys()].some(key => key !== 'v')) return null
  } else return null
  const plugin = pluginFor(url.href)
  if (!plugin || plugin.disabled || (plugin.id === 'buzzheavier' && !plugin.fileIdFrom(url.href))) return null
  // Generic query parameters may contain session data. Only the public file
  // fragment (MEGA) and the known signed CDN file query are needed.
  if (host !== 'ts.bzzhr.to') url.search = ''
  if (!/^mega(?:\.co)?\.nz$/.test(base)) url.hash = ''
  return { url: url.href, host, kind }
}

// F95 now mints /dl/<id>/?u&k&r&t instead of putting the destination host in
// the href. The query is the gate ticket, so it has to survive; anything else
// on that path is not a mint Atlas's resolver knows how to open.
function f95DlGate(link) {
  if (link.hash || !/^\/dl\/\d+\/?$/.test(link.pathname)) return null
  const keys = [...link.searchParams.keys()]
  if (keys.length !== 4 || new Set(keys).size !== 4) return null
  if (keys.some(key => key !== 'u' && key !== 'k' && key !== 'r' && key !== 't')) return null
  const user = link.searchParams.get('u')
  const sig = link.searchParams.get('k')
  const stamp = link.searchParams.get('r')
  const token = link.searchParams.get('t')
  if (!/^\d{1,12}$/.test(user) || !/^[0-9a-f]{1,64}$/i.test(sig) || !/^\d{1,16}$/.test(stamp) || !/^[A-Za-z0-9_-]{1,64}$/.test(token)) return null
  return { url: 'https://f95zone.to' + link.pathname + link.search, host: 'f95zone.to', kind: 'masked' }
}

// LC's own existing unwrapping rules are reused, never a new gate bypass.
// F95 masked links go through the client's visible normal resolver.
function preparePickedMirror(threadUrl, value) {
  const thread = publicUrl(threadUrl), link = publicUrl(value)
  if (!thread || !link) return null
  const threadHost=thread.hostname.replace(/^www\./,'')
  if(!['f95zone.to','lewdcorner.com'].includes(threadHost)||!/^\/threads\/(?:[^/]*\.)?\d+(?:\/|$)/.test(thread.pathname))return null
  const source = threadHost === 'f95zone.to' ? 'f95' : 'lewdcorner'
  const self = SITES[source].self
  if (link.hostname.replace(/^www\./, '') === self) {
    if (source === 'lewdcorner' && link.pathname === '/masked/out') {
      const decoded = SITES.lewdcorner.unwrapLink(link.href)
      const direct = directMirror(decoded.url)
      return direct ? { ...direct, source } : null
    }
    if (source === 'f95') {
      const match = /^\/masked\/([^/]+)\/(.+)$/.exec(link.pathname)
      if (match && mirrorHosts.test(match[1]) && !link.search && !link.hash)
        return { url:'https://f95zone.to'+link.pathname, host:match[1], kind:'masked', source }
      const gate = f95DlGate(link)
      if (gate) return { ...gate, source }
    }
    return null
  }
  const direct = directMirror(link.href)
  return direct ? { ...direct, source } : null
}

module.exports = { preparePickedMirror, directMirror }
