'use strict'

// Only called by the cold maintenance boot (before initializeDatabase or any
// IPC/background writers) while it holds Atlas's per-data-root instance lock.
// The raw archive is a private rollback copy, not a shareable export.
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const sqlite3 = require('sqlite3')
const { resolveUnpacked } = require('../unpackedPath')

const DB_NAME = 'data.db'
const CONFIG_NAME = 'config.ini'
const MANIFEST_NAME = 'atlas-backup.json'
const allowed = new Set([DB_NAME, CONFIG_NAME, MANIFEST_NAME])
const MAX_MANIFEST_BYTES = 64 * 1024
const MAX_LIST_BYTES = 128 * 1024

const abortIfNeeded = signal => signal?.throwIfAborted()
async function requireExclusive(assertExclusive) {
  if (typeof assertExclusive !== 'function' || await assertExclusive() !== true) {
    throw Error('Atlas library backup requires exclusive offline maintenance')
  }
  // The app's ordinary shared handle must never be open on this boot. The
  // maintenance process opens only a short-lived private SQLite handle below.
  if (require('../db/index').db) throw Error('Atlas library database is already open')
}

async function regularFile(file, { optional = false } = {}) {
  try {
    const stat = await fsp.lstat(file, { bigint: true })
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Not a regular file: ' + path.basename(file))
    return stat
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null
    throw error
  }
}
const fingerprint = stat => stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')

async function ensureNoSidecars(database) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (await regularFile(database + suffix, { optional: true })) {
      throw Error('SQLite sidecar still present: ' + path.basename(database + suffix) + '; close every database connection first')
    }
  }
}

function openDatabase(file, flags) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, flags, error => error ? reject(error) : resolve(db))
  })
}
const closeDatabase = db => new Promise((resolve, reject) => db.close(error => error ? reject(error) : resolve()))
const queryAll = (db, sql) => new Promise((resolve, reject) => db.all(sql, (error, rows) => error ? reject(error) : resolve(rows)))

async function checkpointOffline(database, signal) {
  await regularFile(database)
  const db = await openDatabase(database, sqlite3.OPEN_READWRITE)
  try {
    // Don't wait indefinitely for a competing reader/writer. It is an error
    // to have one in an exclusive maintenance phase.
    await queryAll(db, 'PRAGMA busy_timeout = 0')
    abortIfNeeded(signal)
    const [result] = await queryAll(db, 'PRAGMA wal_checkpoint(TRUNCATE)')
    if (!result || result.busy !== 0 || result.log !== result.checkpointed) {
      throw Error('SQLite checkpoint incomplete; close every database connection first')
    }
  } finally { await closeDatabase(db) }
  await ensureNoSidecars(database)
}

// 7za ships with Atlas. AppImage and some npm packages leave it non-executable;
// copy just the bundled executable into our private work dir in that case.
// No external dependency, downloaded program, or user-selected binary.
async function sevenZip(workDir, executable) {
  if (executable) return executable // Tests / trusted internal caller only.
  const bundled = resolveUnpacked(require('7zip-bin').path7za)
  if (!path.isAbsolute(bundled)) throw Error('Bundled 7-Zip unavailable')
  if (process.platform === 'win32') return bundled
  try {
    await fsp.access(bundled, fs.constants.X_OK)
    return bundled
  } catch {
    const copied = path.join(workDir, '7za')
    await fsp.copyFile(bundled, copied, fs.constants.COPYFILE_EXCL)
    await fsp.chmod(copied, 0o700)
    return copied
  }
}

// Stream binary stdout; every caller bounds how many bytes it is willing to
// consume. Child stdin is closed so encrypted archives cannot prompt. Never
// create paths from 7-Zip output, nor accept warning/partial-success statuses.
async function archiveCommand(executable, args, { cwd, signal, consume } = {}) {
  abortIfNeeded(signal)
  const child = spawn(executable, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stderr.resume()
  const finished = new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve() : reject(Error(`7-Zip failed (exit ${code})`)))
  })
  // Register a handler immediately, even if consuming a large member first.
  finished.catch(() => {})
  const stop = () => child.kill()
  signal?.addEventListener('abort', stop, { once: true })
  try {
    for await (const chunk of child.stdout) {
      abortIfNeeded(signal)
      if (consume) await consume(chunk)
    }
    await finished
    abortIfNeeded(signal)
  } catch (error) {
    stop()
    await finished.catch(() => {})
    abortIfNeeded(signal)
    throw error
  } finally {
    signal?.removeEventListener('abort', stop)
  }
}

async function collectCommand(executable, args, limit, options) {
  const chunks = []
  let size = 0
  await archiveCommand(executable, args, { ...options, consume: chunk => {
    size += chunk.length
    if (size > limit) throw Error('Archive metadata exceeds allowed size')
    chunks.push(chunk)
  } })
  return Buffer.concat(chunks).toString('utf8')
}

async function digestFile(file, signal, onBytes) {
  let size = 0
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file, { signal })) {
    abortIfNeeded(signal)
    size += chunk.length
    hash.update(chunk)
    onBytes?.(chunk.length)
  }
  return { bytes: size, sha256: hash.digest('hex') }
}

// A fixed, flat allowlist rather than generic archive extraction. 7-Zip -so
// never writes the embedded path; we choose each destination ourselves.
async function listMembers(executable, archive, signal) {
  const output = await collectCommand(executable, ['l', '-slt', '-ba', '-sccUTF-8', archive], MAX_LIST_BYTES, { signal })
  const entries = new Map()
  for (const block of output.trim().split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/)
    const paths = lines.filter(line => line.startsWith('Path = '))
    const sizes = lines.filter(line => line.startsWith('Size = '))
    const name = paths[0]?.slice(7)
    const sizeText = sizes[0]?.slice(7)
    const size = Number(sizeText)
    if (paths.length !== 1 || sizes.length !== 1 || !allowed.has(name) || entries.has(name) ||
        !/^\d+$/.test(sizeText || '') || !Number.isSafeInteger(size) || size < 0 ||
        lines.some(line => /^Encrypted = \+|^Folder = \+|^Attributes = D|^Symbolic Link = |^Hard Link = /i.test(line))) {
      throw Error('Unexpected archive entry')
    }
    entries.set(name, size)
  }
  if (!entries.has(DB_NAME) || !entries.has(MANIFEST_NAME) || entries.get(MANIFEST_NAME) > MAX_MANIFEST_BYTES) {
    throw Error('Required backup entries missing or invalid')
  }
  return entries
}
const extractArgs = (archive, name) => ['x', '-so', '-y', '-bd', '-bsp0', '-bse2', '-spd', '-ssc', archive, name]

function validateManifest(manifest, entries) {
  if (manifest?.format !== 'atlas-library-backup' || manifest.schema !== 1 || manifest.private !== true ||
      typeof manifest.version !== 'string' || !manifest.version || !Number.isFinite(Date.parse(manifest.createdAt)) ||
      !Array.isArray(manifest.files) || manifest.files.length !== entries.size - 1) throw Error('Invalid Atlas backup manifest')
  const names = new Set()
  for (const item of manifest.files) {
    if (!item || (item.name !== DB_NAME && item.name !== CONFIG_NAME) || names.has(item.name) ||
        entries.get(item.name) !== item.bytes || !/^[a-f0-9]{64}$/.test(item.sha256 || '') ||
        (item.name === DB_NAME && item.bytes < 100)) throw Error('Invalid Atlas backup member manifest')
    names.add(item.name)
  }
  if (!names.has(DB_NAME)) throw Error('Database missing from backup manifest')
}

async function verifyArchive(executable, archive, { signal, onProgress, stageDir } = {}) {
  const entries = await listMembers(executable, archive, signal)
  const manifestText = await collectCommand(executable, extractArgs(archive, MANIFEST_NAME), MAX_MANIFEST_BYTES, { signal })
  const manifest = JSON.parse(manifestText)
  validateManifest(manifest, entries)
  let verified = 0
  const total = manifest.files.reduce((sum, file) => sum + file.bytes, 0)
  if (!Number.isSafeInteger(total)) throw Error('Backup size is invalid')
  if (stageDir) {
    const free = await fsp.statfs(stageDir, { bigint: true })
    if (BigInt(total) > free.bavail * free.bsize) throw Error('Insufficient free disk space for restore')
  }
  for (const item of manifest.files) {
    const hash = createHash('sha256')
    let size = 0
    const handle = stageDir ? await fsp.open(path.join(stageDir, item.name), 'wx', 0o600) : null
    try {
      await archiveCommand(executable, extractArgs(archive, item.name), { signal, consume: async chunk => {
        size += chunk.length
        if (size > item.bytes) throw Error('Archive member exceeds manifest size')
        hash.update(chunk)
        if (handle) {
          let offset = 0
          while (offset < chunk.length) {
            const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset)
            if (!bytesWritten) throw Error('Incomplete restore staging write')
            offset += bytesWritten
          }
        }
        verified += chunk.length
        onProgress?.({ phase: 'verifying', bytes: verified, total })
      } })
      if (size !== item.bytes || hash.digest('hex') !== item.sha256) throw Error('Backup verification checksum mismatch: ' + item.name)
      if (handle) await handle.sync()
    } finally { if (handle) await handle.close() }
  }
  return manifest
}

/** Create an offline raw rollback archive; leave existing backups untouched. */
async function createLibraryBackup({ dataDir, version, backupDir, assertExclusive, signal, onProgress, executable }) {
  if (typeof version !== 'string' || !version || version.length > 128) throw Error('Backup version required')
  await requireExclusive(assertExclusive)
  abortIfNeeded(signal)
  const root = await fsp.realpath(dataDir)
  const database = path.join(root, DB_NAME)
  onProgress?.({ phase: 'checkpointing' })
  await checkpointOffline(database, signal)
  await requireExclusive(assertExclusive)
  const config = path.join(root, CONFIG_NAME)
  const files = [DB_NAME]
  if (await regularFile(config, { optional: true })) files.push(CONFIG_NAME)
  const original = new Map()
  const metadata = []
  let bytes = 0, total = 0
  for (const name of files) {
    const stat = await regularFile(path.join(root, name))
    const size = Number(stat.size)
    if (!Number.isSafeInteger(size)) throw Error('Database too large to back up safely')
    total += size
    original.set(name, fingerprint(stat))
  }
  const checkSources = async () => {
    await requireExclusive(assertExclusive)
    await ensureNoSidecars(database)
    for (const name of files) {
      if (original.get(name) !== fingerprint(await regularFile(path.join(root, name)))) throw Error('Backup source changed during maintenance: ' + name)
    }
    if (!files.includes(CONFIG_NAME) && await regularFile(config, { optional: true })) throw Error('Configuration appeared during maintenance')
  }
  const destination = path.resolve(backupDir || path.join(root, 'backups'))
  await fsp.mkdir(destination, { recursive: true, mode: 0o700 })
  const workDir = await fsp.mkdtemp(path.join(destination, '.atlas-backup-'))
  await fsp.chmod(workDir, 0o700)
  try {
    const exe = await sevenZip(workDir, executable)
    for (const name of files) {
      metadata.push({ name, ...await digestFile(path.join(root, name), signal, chunk => {
        bytes += chunk
        onProgress?.({ phase: 'hashing', bytes, total })
      }) })
    }
    await checkSources()
    const createdAt = new Date().toISOString()
    const manifest = { format: 'atlas-library-backup', schema: 1, private: true, version, createdAt, files: metadata }
    await fsp.writeFile(path.join(workDir, MANIFEST_NAME), JSON.stringify(manifest), { mode: 0o600, flag: 'wx' })
    const archive = path.join(workDir, 'backup.7z')
    onProgress?.({ phase: 'compressing', total })
    await archiveCommand(exe, ['a', '-t7z', '-mx=5', '-ms=off', '-bd', '-bso0', '-bsp0', '-bse2', archive, ...files], { cwd: root, signal })
    await archiveCommand(exe, ['a', '-t7z', '-bd', '-bso0', '-bsp0', '-bse2', archive, MANIFEST_NAME], { cwd: workDir, signal })
    await fsp.chmod(archive, 0o600)
    const verified = await verifyArchive(exe, archive, { signal, onProgress })
    if (JSON.stringify(verified) !== JSON.stringify(manifest)) throw Error('Backup manifest changed')
    await checkSources()
    const handle = await fsp.open(archive, 'r+')
    try { await handle.sync() } finally { await handle.close() }
    abortIfNeeded(signal)
    const archiveName = `Atlas-${version.replace(/[^a-z0-9._-]/gi, '_')}-${createdAt.replace(/[:.]/g, '-')}-${randomUUID()}.7z`
    const finalPath = path.join(destination, archiveName)
    // Publish only after verification. Unique filename means no good backup is
    // replaced; no pruning of old archives occurs here.
    await fsp.rename(archive, finalPath)
    onProgress?.({ phase: 'complete' })
    return { archivePath: finalPath, manifest, bytes: (await fsp.stat(finalPath)).size }
  } finally { await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {}) }
}

/** Verify and extract into a NEW staging folder. Never overwrite a live DB. */
async function prepareLibraryRestore({ archivePath, destinationDir, signal, onProgress, executable }) {
  const source = path.resolve(archivePath)
  await regularFile(source)
  const dest = path.resolve(destinationDir)
  // Refuse existing directory, even if empty: an accidental live-data path
  // must never be treated as a restore stage.
  await fsp.mkdir(dest, { mode: 0o700 })
  let workDir
  try {
    workDir = await fsp.mkdtemp(path.join(dest, '.atlas-restore-'))
    await fsp.chmod(dest, 0o700)
    const exe = await sevenZip(workDir, executable)
    const manifest = await verifyArchive(exe, source, { signal, onProgress, stageDir: dest })
    abortIfNeeded(signal)
    // OPEN_READWRITE is safe here: this is a private verified stage, not the
    // source. A read-only connection to a WAL-mode image can leave new WAL/SHM
    // files behind. Let SQLite close them itself, then recheck the raw bytes.
    const db = await openDatabase(path.join(dest, DB_NAME), sqlite3.OPEN_READWRITE)
    try {
      const rows = await queryAll(db, 'PRAGMA quick_check')
      if (rows.length !== 1 || rows[0].quick_check !== 'ok') throw Error('Restored database failed SQLite quick_check')
    } finally { await closeDatabase(db) }
    await ensureNoSidecars(path.join(dest, DB_NAME))
    const expected = manifest.files.find(item => item.name === DB_NAME)
    const after = await digestFile(path.join(dest, DB_NAME), signal)
    if (after.bytes !== expected.bytes || after.sha256 !== expected.sha256) throw Error('Database changed during restore validation')
    abortIfNeeded(signal)
    await fsp.writeFile(path.join(dest, MANIFEST_NAME), JSON.stringify(manifest), { mode: 0o600, flag: 'wx' })
    return { stagingDir: dest, manifest }
  } catch (error) {
    await fsp.rm(dest, { recursive: true, force: true }).catch(() => {})
    throw error
  } finally { if (workDir) await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {}) }
}

module.exports = { createLibraryBackup, prepareLibraryRestore }
