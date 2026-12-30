'use strict'

// Exercise the actual production-minified Settings entry, not the source
// transform. A previous build passed every source test but emitted an
// out-of-scope variable when lowering an optional chain in a default argument.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL, fileURLToPath } = require('node:url')
const { JSDOM } = require('jsdom')

async function main() {
  const renderer = path.resolve(__dirname, '../dist/renderer')
  const html = path.join(renderer, 'settings.html')
  const dom = new JSDOM(fs.readFileSync(html, 'utf8'), {
    url: pathToFileURL(html).href, pretendToBeVisual: true,
  })
  const originalError = console.error
  const errors = []
  try {
    for (const key of ['window', 'document', 'navigator', 'MutationObserver', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'getComputedStyle']) {
      Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom.window : dom.window[key] })
    }
    console.error = (...args) => {
      // Node's own warning about reparsing Vite's .js as ESM is not a
      // renderer exception. Preserve every actual renderer error.
      if (!String(args[0]).match(/^\(node:\d+\) \[MODULE_TYPELESS_PACKAGE_JSON\] Warning/)) {
        errors.push(args.map(value => value?.stack || String(value)).join(' '))
      }
      originalError(...args)
    }
    // JSDOM does not load stylesheets or resources by default. Vite's
    // module-preload polyfill may call fetch: verify that it requests only
    // files present in the local build, never contact any external service.
    globalThis.fetch = async value => {
      const url = new URL(value, dom.window.location.href)
      assert.equal(url.protocol, 'file:', 'unexpected renderer network request')
      const file = fileURLToPath(url)
      const relative = path.relative(renderer, file)
      assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative) && fs.statSync(file).isFile(), 'missing or nonlocal renderer asset')
      return { ok: true }
    }
    window.electronAPI = {
      isWindows: () => true, isLinux: () => false,
      getConfig: async () => ({ Appearance: { themeId: 'fixture' }, Interface: { appUpdateBranch: 'nightly' }, Search: {} }),
      getAvailableThemes: async () => [{ id: 'fixture', name: 'Fixture theme', colors: { primary: '#181a18', text: '#e0e0e0' } }],
      listBrowsers: async () => [],
      getAppUpdateState: async () => ({ status: 'available', version: '0.9.21-nightly.999', branch: 'nightly' }),
      getNsfwStatus: async () => ({ enabled: false }),
      onWindowStateChanged: () => () => {},
    }
    const entry = document.querySelector('script[type="module"]')
    assert.ok(entry?.src, 'built Settings entry is missing')
    await import(entry.src)
    const mounted = () => document.body.textContent.includes('ATLAS SETTINGS') &&
      document.body.textContent.includes('Download, back up & restart') &&
      document.documentElement.style.getPropertyValue('--color-primary') === '#181a18'
    for (let i = 0; i < 100 && !mounted() && !errors.length; i++) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(errors.length, 0, errors.join('\n'))
    assert.ok(mounted(), 'built Settings renderer failed to mount its sidebar, update action or saved theme')
    console.log('PASS: production-built Settings entry renders with the saved theme and explicit update action')
  } finally {
    console.error = originalError
    dom.window.close()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
