'use strict'

// Exact recognized profile URLs only. No product, post, invite, download,
// redirect, forum thread, tracking token, or guessed username links.
const reserved=new Set(['home','login','logout','signup','register','search','explore','about','help','settings','privacy','terms','posts','post','shop','join','membership','checkout','creators','creator','user','users','i','intent','share','download','downloads','messages','notifications','subscriptions','account','accounts','status','statuses','developer','publisher'])
const handle=value=>/^[A-Za-z0-9_.-]{1,100}$/.test(value)&&!reserved.has(value.toLowerCase())&&value!=='.'&&value!=='..'
function creatorProfileLink(raw){
  if(typeof raw!=='string'||raw.length>400||raw!==raw.trim()||/[\u0000-\u0020\u007f]/.test(raw)||/\/\.{1,2}(?:\/|$)/.test(raw)||/[\\%]/.test(raw))return null
  let url
  try{url=new URL(raw)}catch{return null}
  if(url.protocol!=='https:'||url.username||url.password||url.port||url.hash||url.pathname.includes('//'))return null
  const host=url.hostname.replace(/^www\./,'').toLowerCase(),parts=url.pathname.split('/').filter(Boolean)
  let service=null
  if(host==='patreon.com'){
    if(parts.length===1&&parts[0]==='user'&&/^\?u=[1-9]\d{0,20}$/.test(url.search))service='Patreon'
    else if(!url.search&&(parts.length===1&&handle(parts[0])||parts.length===2&&parts[0]==='c'&&handle(parts[1])))service='Patreon'
  }else if(!url.search){
    if(['x.com','twitter.com'].includes(host)&&parts.length===1&&/^[A-Za-z0-9_]{1,15}$/.test(parts[0])&&handle(parts[0]))service='X / Twitter'
    else if(['subscribestar.com','subscribestar.adult'].includes(host)&&parts.length===1&&handle(parts[0]))service='SubscribeStar'
    else if(host==='store.steampowered.com'&&parts.length===2&&parts[0]==='developer'&&handle(parts[1]))service='Steam developer'
    else if(host.endsWith('.itch.io')&&host.split('.').length===3&&handle(host.split('.')[0])&&!parts.length)service='itch.io'
    else if(host==='github.com'&&parts.length===1&&handle(parts[0]))service='GitHub'
  }
  return service?{service,url:url.origin+url.pathname.replace(/\/$/,'')+url.search}:null
}
module.exports={creatorProfileLink}
