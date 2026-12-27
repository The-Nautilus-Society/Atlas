'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { createLibraryBackup, prepareLibraryRestore, validateStagedBackup, requireExclusive, ensureNoSidecars, digestFile, pauseRestoredDownloads } = require('./libraryBackup')
const { hasPendingBackup } = require('./pendingBackup')

const REQUEST = '.atlas-library-restore-request'
const JOURNAL = '.atlas-library-restore-journal'
const STAGING = 'restore-staging'
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const hashPattern = /^[a-f0-9]{64}$/
const requestValid = row => row && Object.keys(row).length === 4 && row.schema === 1 && row.mode === 'database-only' && idPattern.test(row.id || '') && hashPattern.test(row.manifestSha256 || '')
const journalValid = row => row && Object.keys(row).length === 4 && row.schema === 1 && idPattern.test(row.id || '') && hashPattern.test(row.newHash || '') &&
  (row.oldHash === null || hashPattern.test(row.oldHash || ''))
const markerPath = (root, name) => path.join(root, name)

function readMarker(root, name, validate) {
  const file = markerPath(root, name)
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw Error('Invalid Atlas restore control file: ' + name)
    const row = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!validate(row)) throw Error('Invalid Atlas restore control file: ' + name)
    return row
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}
function writeMarker(root, name, row, validate) {
  if (!validate(row)) throw Error('Invalid Atlas restore control data')
  const file = markerPath(root, name)
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(temp, JSON.stringify(row), { flag: 'wx', mode: 0o600, flush: true })
    fs.linkSync(temp, file)
  } finally { try { fs.unlinkSync(temp) } catch { /* no incomplete marker was promoted */ } }
}
// On Windows directory handles cannot be flushed in Node; file content is
// flushed, file moves are same-volume and the original remains separately.
// POSIX directory fsync also persists the rename/write ordering.
async function syncDir(dir) {
  if (process.platform === 'win32') return
  const handle = await fsp.open(dir, 'r')
  try { await handle.sync() } finally { await handle.close() }
}
const getRequest = root => readMarker(root, REQUEST, requestValid)
const getJournal = root => readMarker(root, JOURNAL, journalValid)
async function realDirectory(dir) {
  const stat = await fsp.lstat(dir)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Invalid restore directory: ' + path.basename(dir))
  return stat
}
async function stagePath(root, id) {
  if (!idPattern.test(id)) throw Error('Invalid restore stage ID')
  const parent = path.join(root, STAGING)
  await realDirectory(parent)
  const stage = path.join(parent, id)
  const info = await realDirectory(stage)
  if (info.dev !== (await realDirectory(root)).dev) throw Error('Restore stage must be on the same volume')
  return stage
}
async function fileHash(file) {
  try {
    const stat = await fsp.lstat(file)
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Unexpected restore file: ' + path.basename(file))
    return (await digestFile(file)).sha256
  } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
async function requireMissing(file) {
  try { await fsp.lstat(file) } catch (error) { if (error.code === 'ENOENT') return; throw error }
  throw Error('Restore destination already exists: ' + path.basename(file))
}

async function stageLibraryRestore({ dataDir, archivePath, onProgress, signal }) {
  const root = await fsp.realpath(dataDir)
  if (getRequest(root) || getJournal(root) || hasPendingBackup(root)) throw Error('Cancel or finish the pending maintenance request first')
  const parent = path.join(root, STAGING)
  await fsp.mkdir(parent, { recursive: true, mode: 0o700 })
  await realDirectory(parent)
  const id = randomUUID()
  const stage = path.join(parent, id)
  await prepareLibraryRestore({ archivePath, destinationDir: stage, onProgress, signal })
  try {
    const validated = await validateStagedBackup(stage, null, { signal })
    return { id, stagingDir: stage, ...validated }
  } catch (error) {
    await fsp.rm(stage, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}
async function scheduleLibraryRestore(dataDir, staged) {
  const root = await fsp.realpath(dataDir)
  if (getRequest(root) || getJournal(root) || hasPendingBackup(root)) throw Error('Cancel or finish the pending maintenance request first')
  const stage = await stagePath(root, staged.id)
  await validateStagedBackup(stage, staged.manifestSha256)
  const request = { schema: 1, mode: 'database-only', id: staged.id, manifestSha256: staged.manifestSha256 }
  writeMarker(root, REQUEST, request, requestValid)
  await syncDir(root)
  return request
}
// A canceled restore owns only its generated stage. Verify the exact stage
// before deleting known files; refuse recursive removal, symlinks or extras.
async function discardStagedLibraryRestore(dataDir, staged) {
  const root = await fsp.realpath(dataDir)
  const stage = path.join(root, STAGING, staged.id)
  try {
    if (getRequest(root)?.id === staged.id || getJournal(root)?.id === staged.id) throw Error('Restore stage is still active')
    const resolved = await stagePath(root, staged.id)
    const verified = await validateStagedBackup(resolved, staged.manifestSha256)
    for (const item of verified.manifest.files) await fsp.unlink(path.join(resolved, item.name))
    await fsp.unlink(path.join(resolved, 'atlas-backup.json'))
    await fsp.rmdir(resolved)
    return { cleanupWarning: null }
  } catch (error) {
    return { cleanupWarning: 'Restore stage cleanup could not finish. Inspect retained files at ' + stage + ': ' + error.message }
  }
}
async function cancelLibraryRestore(dataDir) {
  const root = await fsp.realpath(dataDir)
  const request = getRequest(root)
  if (!request) return { canceled: false, cleanupWarning: null }
  fs.unlinkSync(markerPath(root, REQUEST))
  await syncDir(root)
  return { canceled: true, ...(await discardStagedLibraryRestore(root, request)) }
}

// Crash recovery is deterministic, based on validated file names and hashes,
// never on arbitrary positions or guessing. The original remains available
// until the journal is durably removed, even if activation had already moved
// the new database into the live path.
async function recoverLibraryRestore({ dataDir, assertExclusive }) {
  await requireExclusive(assertExclusive)
  const root = await fsp.realpath(dataDir)
  const journal = getJournal(root)
  if (!journal) return false
  const stage = await stagePath(root, journal.id)
  const live = path.join(root, 'data.db')
  const incoming = path.join(stage, 'data.db')
  const previous = path.join(stage, 'previous.db')
  for (const file of [live, incoming, previous]) await ensureNoSidecars(file)
  const [liveHash, incomingHash, oldHash] = await Promise.all([fileHash(live), fileHash(incoming), fileHash(previous)])
  // Before any destructive rename, verify this is precisely a reachable
  // state of our transaction. Any other state needs human intervention.
  const { newHash, oldHash: expectedOld } = journal
  if (expectedOld !== null && liveHash === expectedOld && oldHash === null && incomingHash === newHash) {
    // Journal was committed but original has not moved.
  } else if (expectedOld !== null && liveHash === null && oldHash === expectedOld && incomingHash === newHash) {
    await requireMissing(live)
    await fsp.rename(previous, live)
  } else if (liveHash === newHash && incomingHash === null && oldHash === expectedOld) {
    await requireMissing(incoming)
    await fsp.rename(live, incoming)
    if (expectedOld !== null) { await requireMissing(live); await fsp.rename(previous, live) }
  } else if (!(expectedOld === null && liveHash === null && oldHash === null && incomingHash === newHash)) {
    throw Error('Restore interruption has unexpected files or checksums; original files and journal retained')
  }
  await syncDir(stage)
  await syncDir(root)
  fs.unlinkSync(markerPath(root, JOURNAL))
  await syncDir(root)
  return true
}

async function activateLibraryRestore({ dataDir, version, assertExclusive, onProgress, signal, onStep }) {
  await requireExclusive(assertExclusive)
  const root = await fsp.realpath(dataDir)
  if (getJournal(root)) throw Error('An interrupted restore must be recovered before attempting another')
  const request = getRequest(root)
  if (!request) throw Error('Pending restore request is missing')
  // Consume before validation/backup to prevent a failed attempt retrying on
  // the next startup. The already verified stage is kept for recovery.
  fs.unlinkSync(markerPath(root, REQUEST))
  await syncDir(root)
  const stage = await stagePath(root, request.id)
  const live = path.join(root, 'data.db')
  const incoming = path.join(stage, 'data.db')
  const previous = path.join(stage, 'previous.db')
  await requireMissing(previous)
  onProgress?.({ phase: 'validating-restore' })
  const validated = await validateStagedBackup(stage, request.manifestSha256, { signal, full: true })
  const verifiedSourceHash = validated.manifest.files.find(item => item.name === 'data.db').sha256
  let backup = null
  let oldHash = null
  if (await fileHash(live) !== null) {
    onProgress?.({ phase: 'backing-up-current' })
    backup = await createLibraryBackup({ dataDir: root, version, assertExclusive, signal, onProgress, retain: false })
    oldHash = backup.manifest.files.find(item => item.name === 'data.db').sha256
  }
  await requireExclusive(assertExclusive)
  await ensureNoSidecars(live)
  await ensureNoSidecars(incoming)
  if (await fileHash(live) !== oldHash || await fileHash(incoming) !== verifiedSourceHash) throw Error('Database changed after restore verification')
  signal?.throwIfAborted()
  onProgress?.({ phase: 'pausing-restored-downloads' })
  const prepared = await pauseRestoredDownloads(incoming, signal)
  const newHash = prepared.sha256
  await requireExclusive(assertExclusive)
  await ensureNoSidecars(live)
  await ensureNoSidecars(incoming)
  if (await fileHash(live) !== oldHash || await fileHash(incoming) !== newHash) throw Error('Database changed during restore preparation')
  signal?.throwIfAborted()
  // The old DB and config are backed up and verified. Do not consult or
  // prune regular backup retention during this mandatory safety copy.
  writeMarker(root, JOURNAL, { schema: 1, id: request.id, oldHash, newHash }, journalValid)
  await syncDir(root)
  try {
    onStep?.('journal')
    if (oldHash !== null) { await requireMissing(previous); await fsp.rename(live, previous) }
    await syncDir(stage)
    await syncDir(root)
    onStep?.('original-moved')
    await requireMissing(live)
    await fsp.rename(incoming, live)
    await syncDir(stage)
    await syncDir(root)
    onStep?.('new-moved')
    await ensureNoSidecars(live)
    if (await fileHash(live) !== newHash) throw Error('Activated database checksum mismatch')
    fs.unlinkSync(markerPath(root, JOURNAL))
    await syncDir(root)
    onProgress?.({ phase: 'restore-complete' })
    return { manifest: validated.manifest, pausedDownloads: prepared.paused, clearedDownloadPaths: prepared.clearedPaths, backupPath: backup?.archivePath || null, previousPath: oldHash !== null ? previous : null, stagingDir: stage }
  } catch (error) {
    try { await recoverLibraryRestore({ dataDir: root, assertExclusive }) } catch (recoveryError) {
      throw Error(error.message + '; restore rollback requires attention: ' + recoveryError.message)
    }
    throw error
  }
}

module.exports = { getRequest, getJournal, stageLibraryRestore, scheduleLibraryRestore, cancelLibraryRestore, discardStagedLibraryRestore, activateLibraryRestore, recoverLibraryRestore }
