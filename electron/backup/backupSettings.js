'use strict'

const fsp = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { BACKUP_FLAG } = require('./coldBackup')
const { prepareLibraryRestore } = require('./libraryBackup')
const { backupName, readRetention } = require('./retention')

// Only files using the final, atomically promoted backup filename convention.
// Do not claim these are verified today: users can replace archive contents.
async function listLibraryBackups(dataDir) {
  const folder = path.join(dataDir, 'backups')
  const retention = await readRetention(folder)
  let entries
  try { entries = await fsp.readdir(folder, { withFileTypes: true }) } catch (error) {
    if (error.code === 'ENOENT') return { folder, archives: [], keep: retention.keep }
    throw error
  }
  const archives = []
  for (const entry of entries) {
    const match = entry.name.match(backupName)
    if (!match || !entry.isFile()) continue
    const iso = match[2].replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, 'T$1:$2:$3.$4Z')
    if (!Number.isFinite(Date.parse(iso))) continue
    try {
      const stat = await fsp.lstat(path.join(folder, entry.name))
      if (stat.isFile()) archives.push({ name: entry.name, version: match[1], createdAt: iso, bytes: stat.size })
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  archives.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return { folder, archives, keep: retention.keep }
}

function coldBackupCommand({ isPackaged, platform = process.platform, execPath = process.execPath, env = process.env }) {
  if (!isPackaged) return null
  const executable = platform === 'win32' ? env.PORTABLE_EXECUTABLE_FILE || execPath : env.APPIMAGE || execPath
  // Display a copyable command only. Never execute a shell or accept renderer
  // arguments. Paths may contain spaces, quotes, or other shell metacharacters.
  if (platform === 'win32') return `& '${executable.replace(/'/g, "''")}' ${BACKUP_FLAG}`
  return `'${executable.replace(/'/g, "'\\''")}' ${BACKUP_FLAG}`
}

async function restoreIntoNewFolder({ dataDir, archivePath, parentDir, prepare = prepareLibraryRestore }) {
  const current = await fsp.realpath(dataDir)
  const parent = await fsp.realpath(parentDir)
  const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value
  const rel = path.relative(normalize(current), normalize(parent))
  if (!rel || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))) {
    throw Error('Choose a restore folder outside the current Atlas data directory')
  }
  // Never use a user-specified output pathname directly. Only the existing
  // parent is picked; the engine refuses an already existing generated child.
  return prepare({ archivePath, destinationDir: path.join(parent, `Atlas-restore-${randomUUID()}`) })
}

module.exports = { listLibraryBackups, coldBackupCommand, restoreIntoNewFolder }
