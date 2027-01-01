'use strict'

const all = (db,sql,params=[]) => new Promise((resolve,reject)=>
  db.all(sql,params,(err,rows)=>err ? reject(err) : resolve(rows || [])))
const run = (db,sql,params=[]) => new Promise((resolve,reject)=>
  db.run(sql,params,function(err){err ? reject(err) : resolve(this.changes)}))
const epoch = "CAST(strftime('%s','now') AS INTEGER)"

// Rows are facts recorded at their actual transition, not reconstructed
// snapshots. Initial historical catalog imports are not recent public releases.
const HOME_CATALOG_TRIGGER = "CREATE TRIGGER IF NOT EXISTS home_catalog_arrival AFTER INSERT ON atlas_data WHEN EXISTS (SELECT 1 FROM home_meta WHERE key='catalog_baseline') BEGIN INSERT OR IGNORE INTO home_catalog_arrivals VALUES(NEW.atlas_id,"+epoch+"); END"
const HOME_DDL = [
  'CREATE TABLE IF NOT EXISTS home_meta(key TEXT PRIMARY KEY,value INTEGER NOT NULL)',
  "INSERT OR IGNORE INTO home_meta VALUES('activity_started',"+epoch+")",
  "INSERT OR IGNORE INTO home_meta SELECT 'catalog_baseline',1 WHERE EXISTS (SELECT 1 FROM atlas_data)",
  'CREATE TABLE IF NOT EXISTS home_activity(event_id INTEGER PRIMARY KEY,action TEXT NOT NULL,subject_key TEXT NOT NULL,value INTEGER NOT NULL DEFAULT 1,occurred_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_home_activity_time ON home_activity(occurred_at,action)',
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_home_download_once ON home_activity(action,subject_key) WHERE action IN ('download_requested','download_completed','installed')",
  'CREATE TABLE IF NOT EXISTS home_catalog_arrivals(atlas_id INTEGER PRIMARY KEY,arrived_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_home_arrival_time ON home_catalog_arrivals(arrived_at DESC)',
  HOME_CATALOG_TRIGGER,
  "CREATE TRIGGER IF NOT EXISTS home_catalog_baseline AFTER INSERT ON updates BEGIN INSERT OR IGNORE INTO home_meta VALUES('catalog_baseline',1); END",
  "CREATE TRIGGER IF NOT EXISTS home_library_added AFTER INSERT ON games BEGIN INSERT INTO home_activity(action,subject_key,occurred_at) VALUES('library_added','local:'||NEW.record_id,"+epoch+"); END",
  "CREATE TRIGGER IF NOT EXISTS home_library_removed AFTER DELETE ON games BEGIN INSERT INTO home_activity(action,subject_key,occurred_at) VALUES('library_removed','local:'||OLD.record_id,"+epoch+"); END",
  // Attribute a later favorite only to the exact record of a confirmed queue
  // install. The provenance remains after its download row is deleted.
  "CREATE TRIGGER IF NOT EXISTS home_favorite_changed AFTER UPDATE OF is_favorite ON games WHEN COALESCE(OLD.is_favorite,0)<>COALESCE(NEW.is_favorite,0) BEGIN "+
    "INSERT INTO home_activity(action,subject_key,occurred_at) VALUES(CASE WHEN NEW.is_favorite=1 THEN 'favorite_added' ELSE 'favorite_removed' END,'local:'||NEW.record_id,"+epoch+"); "+
    "INSERT OR IGNORE INTO queue_events(session_id,mode,preset,title_key,action,occurred_at,download_id,record_id) SELECT session_id,mode,preset,title_key,'favorite_after_install',"+epoch+",download_id,record_id FROM queue_events WHERE action='installed' AND mode='discovery' AND record_id=NEW.record_id AND NEW.is_favorite=1 ORDER BY occurred_at DESC,rowid DESC LIMIT 1; END",
]
const HOME_DOWNLOAD_TRIGGERS = [
  "CREATE TRIGGER IF NOT EXISTS home_download_requested AFTER INSERT ON downloads BEGIN INSERT OR IGNORE INTO home_activity(action,subject_key,occurred_at) VALUES('download_requested','download:'||NEW.id,COALESCE(NEW.created_at,"+epoch+")); END",
  "CREATE TRIGGER IF NOT EXISTS home_download_finished AFTER UPDATE OF state,installed_at ON downloads BEGIN "+
    "INSERT OR IGNORE INTO home_activity(action,subject_key,value,occurred_at) SELECT 'download_completed','download:'||NEW.id,COALESCE(NEW.received_bytes,0),COALESCE(NEW.updated_at,"+epoch+") WHERE NEW.state='ready' AND OLD.state<>'ready'; "+
    "INSERT OR IGNORE INTO home_activity(action,subject_key,occurred_at) SELECT 'installed','download:'||NEW.id,NEW.installed_at WHERE NEW.installed_at>0 AND COALESCE(OLD.installed_at,0)=0; END",
]

// Main-process lifetime is the app session. Rowid fences distinguish a fast
// restart in the same second and record delayed completions in their true session.
const sessions = new WeakMap()
async function initializeHomeSession(db,now=Date.now()) {
  if (sessions.has(db)) return sessions.get(db)
  const pending = all(db,'SELECT (SELECT COALESCE(MAX(event_id),0) FROM home_activity) AS activity,(SELECT COALESCE(MAX(rowid),0) FROM queue_events) AS queue')
    .then(([row])=>({...row,startedAt:Math.floor(now/1000)}))
  sessions.set(db,pending)
  try { return await pending } catch(err) { sessions.delete(db);throw err }
}
async function recordHomeActivity(db,action,recordId,value=1) {
  // A diagnostic write must not turn a successful launch into a failure.
  try { await run(db,'INSERT INTO home_activity(action,subject_key,value,occurred_at) VALUES(?,?,?,?)',
    [action,'local:'+recordId,value,Math.floor(Date.now()/1000)]) }
  catch(err) { console.warn('Home activity:',err.message) }
}

// Local calendar boundaries (Monday-based weeks), including DST and leap days.
function periodBounds(period,now=Date.now()) {
  const date = new Date(now)
  let start = new Date(date.getFullYear(),date.getMonth(),date.getDate())
  if (period==='week') start.setDate(start.getDate()-(start.getDay()+6)%7)
  if (period==='month') start=new Date(date.getFullYear(),date.getMonth(),1)
  if (period==='year') start=new Date(date.getFullYear(),0,1)
  return {start:Math.floor(start.getTime()/1000),end:Math.floor(now/1000)}
}

// Global metrics include queue actions; they must never be added to the queue subset.
async function getHomeActivity(db,period,now=Date.now()) {
  period=['session','day','week','month','year'].includes(period)?period:'session'
  const session=await initializeHomeSession(db,now)
  const bounds=periodBounds(period,now), timeWhere='occurred_at>=? AND occurred_at<=?'
  const globalWhere=period==='session'?'event_id>? AND occurred_at<=?':timeWhere
  const queueWhere=period==='session'?'rowid>? AND occurred_at<=?':timeWhere
  const globalArgs=[period==='session'?session.activity:bounds.start,bounds.end]
  const queueArgs=[period==='session'?session.queue:bounds.start,bounds.end]
  const bucket=period==='year'?'%Y-%m':period==='month'||period==='week'?'%Y-%m-%d':'%Y-%m-%d %H:00'
  const groups=await Promise.all([
    all(db,'SELECT action,COUNT(*) AS count,SUM(value) AS value FROM home_activity WHERE '+globalWhere+' GROUP BY action',globalArgs),
    all(db,'SELECT mode,action,COUNT(*) AS count FROM queue_events WHERE '+queueWhere+' GROUP BY mode,action',queueArgs),
    all(db,"SELECT value FROM home_meta WHERE key='activity_started'"),
    all(db,'SELECT MIN(occurred_at) AS first FROM queue_events'),
    all(db,"SELECT strftime('"+bucket+"',occurred_at,'unixepoch','localtime') AS bucket,COUNT(*) AS count FROM home_activity WHERE "+globalWhere+" GROUP BY bucket ORDER BY bucket DESC LIMIT 366",globalArgs),
    all(db,"SELECT strftime('"+bucket+"',occurred_at,'unixepoch','localtime') AS bucket,COUNT(*) AS count FROM queue_events WHERE action='view' AND "+queueWhere+" GROUP BY bucket ORDER BY bucket DESC LIMIT 366",queueArgs),
  ])
  const activity=Object.fromEntries(groups[0].map(row=>[row.action,{count:row.count,value:row.value}]))
  const queues={}
  for(const row of groups[1]) (queues[row.mode] ||= {})[row.action]=row.count
  const timeline=new Map()
  for(const [rows,key] of [[groups[4],'activity'],[groups[5],'reviewed']]) for(const row of rows) {
    const item=timeline.get(row.bucket)||{bucket:row.bucket,activity:0,reviewed:0}
    item[key]=row.count
    timeline.set(row.bucket,item)
  }
  return {period,start:period==='session'?session.startedAt:bounds.start,end:bounds.end,
    activityStarted:groups[2][0]?.value ?? null,queueFirstEvent:groups[3][0]?.first ?? null,
    activity,queues,timeline:[...timeline.values()].sort((a,b)=>a.bucket.localeCompare(b.bucket))}
}
module.exports={HOME_DDL,HOME_CATALOG_TRIGGER,HOME_DOWNLOAD_TRIGGERS,initializeHomeSession,recordHomeActivity,periodBounds,getHomeActivity}
