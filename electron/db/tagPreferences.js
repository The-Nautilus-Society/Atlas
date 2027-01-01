'use strict'

const { createHash } = require('node:crypto')
const { normalizeTagText } = require('./tagTokens')
const { withWriteLock } = require('./writeLock')
const {readCanonicalTagSnapshot,projectTagPreferences}=require('./canonicalTags')
const {tagPreferenceScores,explicitTagSignal}=require('../utils/tagPreferenceSignal.mjs')

// Independent of the catalog and tag_mappings: refreshes, title deletion and
// aliases must not erase user preferences for a tag.
const TAG_PREFERENCES_DDL = `CREATE TABLE IF NOT EXISTS tag_preferences (
  tag TEXT PRIMARY KEY,
  favorite INTEGER NOT NULL CHECK(favorite IN (0,1)),
  rating INTEGER NOT NULL CHECK(rating BETWEEN -5 AND 5),
  description TEXT NOT NULL
) WITHOUT ROWID`

const cached = new WeakMap()
const keyFor = tag => typeof tag === 'string' ? normalizeTagText(tag).trim() : ''
const run = (db, sql, params) => new Promise((resolve,reject) =>
  db.run(sql,params,error=>error ? reject(error) : resolve()))

// Read only the sparse explicit preferences, once per connection/change.
// The digest reflects ranking only: changing a note need not rescore titles.
async function readTagPreferenceSnapshot(db) {
  const mapping=await readCanonicalTagSnapshot(db)
  if (cached.get(db)?.revision !== mapping.generation) {
    const promise = new Promise((resolve,reject)=>db.all(
      'SELECT tag,favorite,rating,description FROM tag_preferences ORDER BY tag',
      (error,rows)=>error ? reject(error) : resolve(rows)))
      .then(rawRows=>{
        const rows=mapping.resolver.active ? projectTagPreferences(mapping.resolver,rawRows,mapping.choices).preferences : rawRows
        const scores = tagPreferenceScores(rows)
        return {rows,rawRows,scores,key:createHash('sha256').update(JSON.stringify([mapping.generation,[...scores]])).digest('hex')}
      })
    const entry={revision:mapping.generation,promise}
    cached.set(db,entry)
    promise.catch(()=>{if(cached.get(db)===entry)cached.delete(db)})
  }
  return cached.get(db).promise
}

// Treat IPC input as untrusted and delete neutral empty entries; do not
// create a row for every tag in the catalog just to represent neutrality.
async function saveTagPreference(db, payload) {
  let tag = keyFor(payload?.tag)
  if (!tag || tag.length > 200 || tag.includes(',')) throw Error('Enter one valid tag')
  const favorite = payload.favorite === true || payload.favorite === 1 ? 1 : 0
  const rating = typeof payload.rating === 'number' && Number.isFinite(payload.rating)
    ? Math.max(-5,Math.min(5,Math.round(payload.rating))) : 0
  const description = typeof payload.description === 'string' ? payload.description.trim().slice(0,1000) : ''
  return withWriteLock('tagPreferences.save',async()=>{
    const mapping=await readCanonicalTagSnapshot(db)
    let retainNeutral=false
    if (mapping.resolver.active) {
      tag=mapping.resolver.preferenceKey(tag)
      const {rawRows}=await readTagPreferenceSnapshot(db)
      const matching=rawRows.filter(row=>mapping.resolver.resolve('local',row.tag)===tag)
      const selected=matching.find(row=>row.tag===mapping.choices[tag]) || (matching.length===1 ? matching[0] : null)
      if (matching.length>1&&!selected) throw Error('Resolve conflicting tag preferences first')
      // A neutral chosen row is kept while another raw preference remains;
      // otherwise clearing the merged preference would resurrect that row.
      retainNeutral=matching.length>1
      tag=selected?.tag || tag
    }
    if (!favorite && !rating && !description&&!retainNeutral) await run(db,'DELETE FROM tag_preferences WHERE tag=?',[tag])
    else await run(db,`INSERT INTO tag_preferences(tag,favorite,rating,description) VALUES(?,?,?,?)
      ON CONFLICT(tag) DO UPDATE SET favorite=excluded.favorite,rating=excluded.rating,description=excluded.description`,
      [tag,favorite,rating,description])
    cached.delete(db)
    return (await readTagPreferenceSnapshot(db)).rows
  })
}


module.exports = {TAG_PREFERENCES_DDL,readTagPreferenceSnapshot,saveTagPreference,explicitTagSignal}
