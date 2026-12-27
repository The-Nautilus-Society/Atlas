'use strict'

const fsp = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const backupName = /^Atlas-(.+)-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z)-[a-f0-9-]{36}\.7z$/i
const identity = stat => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
const INDEX = '.atlas-backups.json'
const empty = () => ({ keep: 0, managed: [] })
const validKeep = value => Number.isInteger(value) && value >= 0 && value <= 1000

async function readRetention(folder) {
  try {
    const dir = await fsp.lstat(folder)
    if (!dir.isDirectory() || dir.isSymbolicLink()) throw Error('Backup folder must be a real directory')
    const index = path.join(folder, INDEX)
    const stat = await fsp.lstat(index)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024) throw Error('Invalid backup history index')
    const value = JSON.parse(await fsp.readFile(index, 'utf8'))
    if (!validKeep(value.keep) || !Array.isArray(value.managed) || value.managed.some(row =>
      !row || typeof row.name !== 'string' || !backupName.test(row.name) || path.basename(row.name) !== row.name ||
      typeof row.identity !== 'string' || !Number.isFinite(Date.parse(row.createdAt)))) throw Error('Invalid backup history index')
    return value
  } catch (error) {
    if (error.code === 'ENOENT') return empty()
    throw error
  }
}
async function writeRetention(folder, state) {
  const file = path.join(folder, INDEX)
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await fsp.writeFile(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600, flush: true })
    await fsp.rename(temp, file)
  } finally { await fsp.rm(temp, { force: true }).catch(() => {}) }
}
async function setRetention(folder, keep) {
  if (!validKeep(keep)) throw Error('Enter a whole number of backups from 0 to 1000')
  await fsp.mkdir(folder, { recursive: true, mode: 0o700 })
  const state = await readRetention(folder)
  state.keep = keep
  await writeRetention(folder, state)
  return keep // Deletion only on completion of a subsequent verified offline backup.
}
async function stillManaged(folder, row) {
  try {
    const stat = await fsp.lstat(path.join(folder, row.name), { bigint: true })
    return stat.isFile() && !stat.isSymbolicLink() && identity(stat) === row.identity
  } catch (error) { if (error.code === 'ENOENT') return false; throw error }
}

// Called ONLY after atomic promotion of a new verified archive, while the
// caller still holds the cold instance lock. Untracked and externally replaced
// files are not managed, even if they match the normal filename convention.
async function recordVerifiedBackup(folder, archivePath, manifest) {
  const name = path.basename(archivePath)
  if (path.dirname(archivePath) !== folder || !backupName.test(name)) throw Error('Invalid managed backup path')
  const state = await readRetention(folder)
  const stat = await fsp.lstat(archivePath, { bigint: true })
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Invalid managed backup file')
  const current = { name, createdAt: manifest.createdAt, identity: identity(stat) }
  const managed = [current]
  for (const row of state.managed.sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    if (row.name !== name && await stillManaged(folder, row)) managed.push(row)
  }
  state.managed = managed
  // Persist the verified new backup first. A failed index write cannot prune.
  await writeRetention(folder, state)
  if (!state.keep || managed.length <= state.keep) return 0
  let removed = 0
  for (const row of managed.slice(state.keep)) {
    // Recheck identity immediately before unlink. Never follow a symlink.
    if (await stillManaged(folder, row)) {
      await fsp.unlink(path.join(folder, row.name))
      removed++
    }
  }
  state.managed = managed.slice(0, state.keep)
  await writeRetention(folder, state)
  return removed
}

module.exports = { backupName, readRetention, setRetention, recordVerifiedBackup }
