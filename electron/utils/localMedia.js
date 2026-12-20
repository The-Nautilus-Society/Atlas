'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')

// openPath delegates files to their registered handler, including executables.
async function openDirectory(shell, target) {
  if (typeof target !== 'string' || !path.isAbsolute(target)) {
    return { success: false, error: 'An absolute path is required' }
  }
  try {
    const stat = await fs.stat(target)
    if (stat.isDirectory()) {
      const error = await shell.openPath(target)
      if (error) return { success: false, error }
    } else if (stat.isFile()) {
      shell.showItemInFolder(target)
    } else {
      return { success: false, error: 'Unsupported path' }
    }
    return { success: true }
  } catch (error) {
    return { success: false, error: error.message }
  }
}

// Use the platform's case rules and check the real target as well as the requested
// path. A linked subfolder must not expose credentials or the database.
async function localImage(dataDir, file) {
  const root = path.resolve(dataDir, 'images')
  const inside = (base, target) => {
    const rel = path.relative(base, target)
    return rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
  }
  const image = /\.(webp|jpe?g|jfif|png|gif|avif|bmp)$/i
  if (!path.isAbsolute(file) || !inside(root, file) || !image.test(file)) return null
  const real = await fs.realpath(file)
  const realRoot = await fs.realpath(root)
  // An alias to a different image could also bypass the games+ path check.
  const expected = path.join(realRoot, path.relative(root, file))
  if (!inside(realRoot, real) || path.relative(expected, real) || !image.test(real)) return null
  const stat = await fs.stat(real)
  return stat.isFile() && stat.nlink === 1 ? path.resolve(file) : null
}

module.exports = { openDirectory, localImage }
