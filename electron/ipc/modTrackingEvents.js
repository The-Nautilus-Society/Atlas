'use strict'

const { BrowserWindow } = require('electron')

// A local catalog edit can affect several titles and both detail/properties
// windows. Send only a change signal, never notes, links or paths.
function broadcastModTrackingChanged() {
  for(const win of BrowserWindow?.getAllWindows?.()||[]) {
    try { if(!win.isDestroyed())win.webContents.send('title-mods-changed') } catch { /* Window closed after the committed write. */ }
  }
}

module.exports={broadcastModTrackingChanged}
