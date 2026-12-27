'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const REQUEST = '.atlas-library-backup-request'
const CONTENT = 'atlas-library-backup-v1\n'

function hasPendingBackup(dataDir) {
  const file = path.join(dataDir, REQUEST)
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== Buffer.byteLength(CONTENT) ||
      fs.readFileSync(file, 'utf8') !== CONTENT) throw Error('Invalid pending backup request; remove the request file or use the manual backup command')
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}
function schedulePendingBackup(dataDir) {
  for (const name of ['.atlas-library-restore-request', '.atlas-library-restore-journal']) {
    try { fs.lstatSync(path.join(dataDir, name)); throw Error('Finish or cancel the restore before requesting a backup') }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  if (hasPendingBackup(dataDir)) return true
  const file = path.join(dataDir, REQUEST)
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(temp, CONTENT, { flag: 'wx', mode: 0o600, flush: true })
    // A hard link commits the fixed, complete request atomically without ever
    // replacing an unexpected existing file. No path or command is accepted.
    try { fs.linkSync(temp, file) } catch (error) {
      if (error.code !== 'EEXIST' || !hasPendingBackup(dataDir)) throw error
    }
  } finally { try { fs.unlinkSync(temp) } catch { /* request may still be safely committed */ } }
  return true
}
function cancelPendingBackup(dataDir) {
  if (!hasPendingBackup(dataDir)) return false
  fs.unlinkSync(path.join(dataDir, REQUEST))
  return true
}
function consumePendingBackup(dataDir, assertExclusive) {
  if (typeof assertExclusive !== 'function' || assertExclusive() !== true) throw Error('Pending backup must be consumed by exclusive cold startup')
  // Unlink is the single-use commit. A failed or interrupted attempt never
  // automatically retries on the next ordinary launch.
  return cancelPendingBackup(dataDir)
}

module.exports = { hasPendingBackup, schedulePendingBackup, cancelPendingBackup, consumePendingBackup }
