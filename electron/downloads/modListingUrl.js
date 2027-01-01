'use strict'

// Manual mod links may point to any ordinary web page but cannot be local
// paths, scripts, credentials, or custom schemes. They are never fetched.
function safeModUrl(value) {
  if (typeof value!=='string'||value.length>2048) return null
  try {
    const url=new URL(value.trim())
    if (!['http:','https:'].includes(url.protocol)||url.username||url.password) return null
    return url.href
  } catch { return null }
}

// A scraped listing is only a direct same-site mod thread reference, never
// a session-bound masked link, download URL, or external payload.
function modThreadUrl(value) {
  if (typeof value!=='string'||value.length>2048) return null
  try {
    const url=new URL(value,'https://f95zone.to')
    if (!['http:','https:'].includes(url.protocol)||!['f95zone.to','www.f95zone.to'].includes(url.hostname)||url.username||url.password||url.port||url.search) return null
    const post=url.pathname.match(/^\/posts\/([1-9]\d*)\/?$/i)?.[1]
    if(post&&!url.hash)return `https://f95zone.to/posts/${post}/`
    const thread=url.pathname.match(/^\/threads\/(?:[^/]+\.)?([1-9]\d*)(?:\/page-[1-9]\d*)?\/?$/i)?.[1]
    if(!thread)return null
    // Explicit posts are stable references, including mods that live in a
    // comment on the game's own thread rather than a separate mod thread.
    const comment=url.hash.match(/^#post-([1-9]\d*)$/i)?.[1]
    if(comment)return `https://f95zone.to/posts/${comment}/`
    return url.hash?null:`https://f95zone.to/threads/${thread}/`
  } catch { return null }
}

module.exports={safeModUrl,modThreadUrl}
