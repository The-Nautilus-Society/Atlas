'use strict'

const fs = require('node:fs')
const ini = require('ini')
const { randomUUID } = require('node:crypto')

// Stage beside the original so the final rename stays on one filesystem.
// A failed serialization, write or flush leaves the last good config in place.
function writeConfigAtomic(file, config) {
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(temp, ini.stringify(config), { flag: 'wx', mode: 0o600, flush: true })
    fs.renameSync(temp, file)
  } catch (error) {
    try { fs.unlinkSync(temp) } catch { /* The temporary file might never have been created. */ }
    throw error
  }
}

module.exports = { writeConfigAtomic }
