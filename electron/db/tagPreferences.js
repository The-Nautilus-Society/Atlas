'use strict'

const { createHash } = require('node:crypto')
const { normalizeTagText } = require('./tagTokens')
const { withWriteLock } = require('./writeLock')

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
function readTagPreferenceSnapshot(db) {
  if (!cached.has(db)) {
    const promise = new Promise((resolve,reject)=>db.all(
      'SELECT tag,favorite,rating,description FROM tag_preferences ORDER BY tag',
      (error,rows)=>error ? reject(error) : resolve(rows)))
      .then(rows=>{
        const scores = new Map()
        for (const row of rows) {
          const score = Math.min(1,row.rating/5 + (row.favorite && row.rating >= 0 ? 0.5 : 0))
          if (score) scores.set(row.tag,score)
        }
        return {rows, scores, key:createHash('sha256').update(JSON.stringify([...scores])).digest('hex')}
      })
    cached.set(db,promise)
    promise.catch(()=>{if(cached.get(db)===promise)cached.delete(db)})
  }
  return cached.get(db)
}

// Treat IPC input as untrusted and delete neutral empty entries; do not
// create a row for every tag in the catalog just to represent neutrality.
async function saveTagPreference(db, payload) {
  const tag = keyFor(payload?.tag)
  if (!tag || tag.length > 200 || tag.includes(',')) throw Error('Enter one valid tag')
  const favorite = payload.favorite === true || payload.favorite === 1 ? 1 : 0
  const rating = typeof payload.rating === 'number' && Number.isFinite(payload.rating)
    ? Math.max(-5,Math.min(5,Math.round(payload.rating))) : 0
  const description = typeof payload.description === 'string' ? payload.description.trim().slice(0,1000) : ''
  return withWriteLock('tagPreferences.save',async()=>{
    if (!favorite && !rating && !description) await run(db,'DELETE FROM tag_preferences WHERE tag=?',[tag])
    else await run(db,`INSERT INTO tag_preferences(tag,favorite,rating,description) VALUES(?,?,?,?)
      ON CONFLICT(tag) DO UPDATE SET favorite=excluded.favorite,rating=excluded.rating,description=excluded.description`,
      [tag,favorite,rating,description])
    cached.delete(db)
    return (await readTagPreferenceSnapshot(db)).rows
  })
}

// Average the expressly rated/favorited tags only. Unrated tags are neutral,
// and a title with many preferred tags cannot accumulate an unbounded bonus.
function explicitTagSignal(tokens,scores) {
  let sum=0,count=0
  for (const token of tokens) {
    const score=scores.get(token)
    if (score) { sum+=score; count++ }
  }
  return count ? sum/count : 0
}

module.exports = {TAG_PREFERENCES_DDL,readTagPreferenceSnapshot,saveTagPreference,explicitTagSignal}
