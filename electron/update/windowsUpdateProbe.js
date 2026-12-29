'use strict'

// A new runtime proves it can start Electron and load its native SQLite addon
// before the updater commits. No real data root, configuration, downloads,
// migrations or user-facing windows are touched during this boot.
const fs = require('node:fs')
const path = require('node:path')
const { readRequest } = require('./windowsUpdateRequest')

async function runWindowsUpdateProbe({ app, BrowserWindow }) {
  let window
  try {
    if (process.platform !== 'win32' || !app.isPackaged) throw Error('Update probe requires packaged Windows Atlas')
    const key = fs.readFileSync(path.join(__dirname, '..', '..', 'build', 'atlas-windows-update-public.pem'))
    const state = readRequest(path.dirname(process.execPath), key)
    if (!state || state.state.phase !== 'probe' || app.getVersion() !== state.state.nextVersion) throw Error('Unexpected update probe version')
    const profile = fs.mkdtempSync(path.join(state.workspace, 'probe-profile-'))
    app.setPath('userData', profile)
    app.setPath('sessionData', profile)
    app.setPath('crashDumps', profile)
    await app.whenReady()
    const sqlite3 = require('sqlite3')
    const db = await new Promise((resolve, reject) => {
      const connection = new sqlite3.Database(':memory:', error => error ? reject(error) : resolve(connection))
    })
    try {
      const row = await new Promise((resolve, reject) => db.get('SELECT 1 AS ok', (error, value) => error ? reject(error) : resolve(value)))
      if (row.ok !== 1) throw Error('SQLite smoke query failed')
    } finally { await new Promise((resolve, reject) => db.close(error => error ? reject(error) : resolve())) }
    if (!fs.existsSync(path.join(app.getAppPath(), 'dist', 'renderer', 'index.html'))) throw Error('Packaged renderer missing')
    window = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } })
    await window.loadURL('data:text/html;charset=utf-8,<title>Atlas update probe</title>')
    if (window.webContents.getTitle() !== 'Atlas update probe') throw Error('Chromium smoke load failed')
    fs.writeFileSync(path.join(state.workspace, 'probe.ok'), app.getVersion(), { flag: 'wx', flush: true })
    window.destroy()
    app.exit(0)
  } catch (error) {
    console.error('Atlas update probe failed:', error.message)
    if (window && !window.isDestroyed()) window.destroy()
    app.exit(1)
  }
}
module.exports = { runWindowsUpdateProbe }
