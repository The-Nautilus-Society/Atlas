'use strict'

const {creatorProfileLink}=require('../downloads/creatorProfileLinks')
const {catalogCreatorProjection}=require('./creatorProjection')
const {withDbTransaction}=require('./writeLock')
const all=(db,sql,params=[])=>new Promise((resolve,reject)=>db.all(sql,params,(error,rows)=>error?reject(error):resolve(rows||[])))

// The caller passes only positively authenticated, exact-thread parser
// output from an existing fetch. Store evidence, never approval or media.
async function saveCreatorLinkObservations(db,site,threadId,links,observedAt){
  if(!['f95','lewdcorner'].includes(site)||!(/^[1-9]\d*$/.test(String(threadId)))||!Number.isSafeInteger(Number(threadId))||!Number.isSafeInteger(observedAt))return false
  const valid=[...new Map((Array.isArray(links)?links.slice(0,20):[]).map(row=>creatorProfileLink(row?.url)).filter(Boolean).map(row=>[row.url,row])).values()]
  if(!valid.length)return false
  return withDbTransaction('creator.links.observe',db,async run=>{
    for(const row of valid)await run(`INSERT INTO creator_link_observations(site,thread_id,url,service,observed_at) VALUES(?,?,?,?,?)
      ON CONFLICT(site,thread_id,url) DO UPDATE SET observed_at=MAX(creator_link_observations.observed_at,excluded.observed_at)`,[site,Number(threadId),row.url,row.service,observedAt])
    return true
  })
}
const sourceJoin=`LEFT JOIN f95_zone_data f ON o.site='f95' AND f.f95_id=o.thread_id
  LEFT JOIN lewdcorner_data l ON o.site='lewdcorner' AND l.lc_id=o.thread_id`
const sourceGate=access=>access.browse?`(o.site='f95' AND f.f95_id IS NOT NULL OR o.site='lewdcorner' AND l.lc_id IS NOT NULL AND (${access.plus?'1=1':"l.tier='Free'"}))`:'0=1'
const evidenceProjection=catalogCreatorProjection("'atlas:'||COALESCE(f.atlas_id,l.atlas_id)",'NULL','evidence_creator')
const currentEvidence=(db,identity,access,observationId=null)=>all(db,`SELECT o.observation_id,o.site,o.thread_id,o.url,o.service,o.observed_at
  FROM creator_link_observations o ${sourceJoin} ${evidenceProjection.joins}
  WHERE ${sourceGate(access)} AND ${evidenceProjection.identity}=? ${observationId?'AND o.observation_id=?':''}
  ORDER BY o.observed_at DESC,o.observation_id DESC LIMIT 100`,observationId?[identity,observationId]:[identity])
async function readCreatorLinks(db,identity,creatorId,access){
  if(!access.browse)return {candidates:[],approved:[]}
  const candidates=await currentEvidence(db,identity,access)
  const approved=creatorId?await all(db,`SELECT a.link_id,o.observation_id,o.site,o.thread_id,o.url,o.service,o.observed_at,a.approved_at
    FROM creator_links a JOIN creator_identities p ON p.id=a.creator_id
    JOIN creator_link_observations o ON o.observation_id=a.observation_id ${sourceJoin}
    WHERE COALESCE(p.merged_into,p.id)=? AND ${sourceGate(access)}
    ORDER BY o.service,o.url,a.link_id`,[creatorId]):[]
  return {candidates:candidates.filter(row=>!approved.some(link=>link.observation_id===row.observation_id)),approved}
}
async function changeCreatorLink(db,{revision,creatorId,observationId,linkId,action}={},access={}){
  if(!Number.isSafeInteger(creatorId)||creatorId<=0||!Number.isSafeInteger(revision)||revision<0)throw Error('Choose a confirmed creator identity')
  return withDbTransaction('creator.links.review',db,async run=>{
    const [meta]=await all(db,'SELECT revision FROM creator_identity_revision WHERE singleton=1')
    const [person]=await all(db,"SELECT id FROM creator_identities WHERE id=? AND merged_into IS NULL AND role='developer'",[creatorId])
    if(!person||meta?.revision!==revision)throw Error('Creator changed. Refresh before reviewing links.')
    if(action==='approve'){
      if(!Number.isSafeInteger(observationId)||observationId<=0)throw Error('Select a source observation')
      const [candidate]=await currentEvidence(db,'creator-id:'+creatorId,access,observationId)
      if(!candidate||!creatorProfileLink(candidate.url))throw Error('Creator link evidence is no longer available')
      await run('INSERT OR IGNORE INTO creator_links(creator_id,observation_id,approved_at,approved_revision) VALUES(?,?,?,?)',[creatorId,observationId,Date.now(),revision])
    }else if(action==='remove'){
      if(!Number.isSafeInteger(linkId)||linkId<=0)throw Error('Select a saved creator link')
      const [link]=await all(db,`SELECT a.link_id FROM creator_links a JOIN creator_identities p ON p.id=a.creator_id
        WHERE a.link_id=? AND COALESCE(p.merged_into,p.id)=?`,[linkId,creatorId])
      if(!link)throw Error('Creator link changed. Refresh.')
      await run('DELETE FROM creator_links WHERE link_id=?',[linkId])
    }else throw Error('Unknown creator link action')
    return {success:true}
  })
}
module.exports={saveCreatorLinkObservations,readCreatorLinks,changeCreatorLink}
