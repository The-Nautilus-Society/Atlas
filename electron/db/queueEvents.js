'use strict'

// The ledger is local and append-only. A title counts once per action per
// queue session, even if React effects retry or a transfer state is broadcast twice.
const QUEUE_EVENTS_DDL = 'CREATE TABLE IF NOT EXISTS queue_events (' +
  'session_id TEXT NOT NULL, mode TEXT NOT NULL, preset TEXT NOT NULL, ' +
  'title_key TEXT NOT NULL, action TEXT NOT NULL, occurred_at INTEGER NOT NULL, ' +
  'download_id INTEGER, record_id INTEGER, PRIMARY KEY(session_id,title_key,action))'
const QUEUE_EVENTS_INDEX = 'CREATE INDEX IF NOT EXISTS idx_queue_events_time ON queue_events(occurred_at,mode)'
const QUEUE_RECORD_INDEX = "CREATE INDEX IF NOT EXISTS idx_queue_install_record ON queue_events(record_id) WHERE action='installed'"
const QUEUE_DOWNLOAD_INDEX = "CREATE INDEX IF NOT EXISTS idx_queue_download_request ON queue_events(download_id) WHERE action='download_requested'"
const run = (db, sql, params = []) => new Promise((resolve,reject) =>
  db.run(sql,params,function(err){err ? reject(err) : resolve(this.changes)}))

// Startup after downloads migrations: persistent trigger tracks successful
// transfers and confirmed installs even if the renderer or queue has exited.
const completionSelect = (action, condition, timestamp, downloadId) =>
  'INSERT OR IGNORE INTO queue_events(session_id,mode,preset,title_key,action,occurred_at,download_id,record_id) ' +
  "SELECT e.session_id,e.mode,e.preset,e.title_key,'" + action + "'," + timestamp + ",NEW.id,NEW.record_id " +
  "FROM queue_events e WHERE e.action='download_requested' AND e.download_id=" + downloadId + ' AND ' + condition
const COMPLETION_TRIGGER = 'CREATE TRIGGER IF NOT EXISTS queue_download_completion AFTER UPDATE OF state,installed_at ON downloads BEGIN ' +
  completionSelect('download_completed',"NEW.state IN ('ready','done')",'COALESCE(NEW.completed_at,NEW.updated_at)', 'NEW.id') + '; ' +
  completionSelect('installed','NEW.installed_at IS NOT NULL AND NEW.installed_at > 0','NEW.installed_at','NEW.id') + '; END'

// Accept fixed actions and stable identifiers only. No names, URLs, arbitrary
// text, directory paths or media are ever put in the history table.
function validateQueueEvent(event, allowDownload = false) {
  if (!event || typeof event.sessionId !== 'string' || typeof event.preset !== 'string' || typeof event.titleKey !== 'string' ||
    !/^[0-9a-f-]{36}$/i.test(event.sessionId) ||
    !['discovery','play','cleanup'].includes(event.mode) ||
    !/^[a-z0-9-]{1,80}$/.test(String(event.preset)) ||
    !/^(atlas|steam|gog|lewdcorner|local):[1-9]\d*$/.test(String(event.titleKey)) ||
    !['view','skip','keep','wishlist','blacklist','favorite','play',...(event.mode === 'cleanup' ? ['deleted'] : []),...(allowDownload ? ['download_requested'] : [])].includes(event.action)) return false
  return event.mode === 'discovery' ? !event.titleKey.startsWith('local:') : event.titleKey.startsWith('local:')
}

// Invoke after successful actions; an early transfer completion is reconciled
// here as well, rather than assuming the request event always wins the race.
async function recordQueueEvent(db,event,downloadId = null) {
  if (!validateQueueEvent(event,Boolean(downloadId))) return false
  const {sessionId,mode,preset,titleKey,action} = event
  await run(db,'INSERT OR IGNORE INTO queue_events(session_id,mode,preset,title_key,action,occurred_at,download_id) VALUES (?,?,?,?,?,?,?)',
    [sessionId,mode,preset,titleKey,action,Math.floor(Date.now()/1000),downloadId])
  if (action === 'download_requested' && downloadId) {
    for (const [state,condition,time] of [
      ['download_completed',"d.state IN ('ready','done')",'COALESCE(d.completed_at,d.updated_at)'],
      ['installed','d.installed_at IS NOT NULL AND d.installed_at > 0','d.installed_at'],
    ]) await run(db,"INSERT OR IGNORE INTO queue_events(session_id,mode,preset,title_key,action,occurred_at,download_id,record_id) SELECT e.session_id,e.mode,e.preset,e.title_key,?,"+time+
      ",d.id,d.record_id FROM queue_events e JOIN downloads d ON e.download_id=d.id WHERE e.action='download_requested' AND d.id=? AND "+condition,[state,downloadId])
  }
  return true
}

module.exports = {QUEUE_EVENTS_DDL,QUEUE_EVENTS_INDEX,QUEUE_DOWNLOAD_INDEX,QUEUE_RECORD_INDEX,COMPLETION_TRIGGER,recordQueueEvent,validateQueueEvent}
