const { contextBridge } = require('electron')

// Adapted from adzzse/Atlas GPLv3 commit a3a3620: websites feature-detect
// these methods in their own world before writing an app-wide badge.
contextBridge.executeInMainWorld({
  func: () => {
    const prototype = Object.getPrototypeOf(navigator)
    Reflect.deleteProperty(prototype, 'setAppBadge')
    Reflect.deleteProperty(prototype, 'clearAppBadge')
  },
})
