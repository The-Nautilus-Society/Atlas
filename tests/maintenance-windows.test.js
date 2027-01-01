import { afterEach, describe, expect, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { DEFAULT_THEME } from '../src/theme/themes.js'
const require = createRequire(import.meta.url)
const { readMaintenanceConfig, maintenanceTheme, bootProgressHtml } = require('../electron/ui/maintenanceWindows')
const homes = []
afterEach(async () => { for (const home of homes.splice(0)) await fs.rm(home, { recursive: true, force: true }) })
const fixture = async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-maintenance-theme-'))
  homes.push(root)
  return root
}

describe('theme-aware maintenance windows', () => {
  test('cold startup reads the saved external theme by the same filename id as Appearance', async () => {
    const root = await fixture()
    const themeFile = path.join(root, 'My Theme.json')
    const configPath = path.join(root, 'config.ini')
    const theme = { id: 'ignored-file-id', colors: {
      primary: '#121512', progressForeground: '#a1bc32', progressBackground: '#304416',
    } }
    await fs.writeFile(themeFile, JSON.stringify(theme))
    await fs.writeFile(configPath, '[Appearance]\nthemeId=my-theme\n')
    const saved = await maintenanceTheme(readMaintenanceConfig(configPath), root)
    expect(saved.colors).toMatchObject({ ...theme.colors, text: DEFAULT_THEME.colors.text })
    const backupHtml = bootProgressHtml(saved, 'Preparing verified Atlas update')
    expect(backupHtml).toContain('--progressForeground:#a1bc32')
    expect(backupHtml).toContain('--progressBackground:#304416')
    expect(backupHtml).toContain('role="progressbar"')
    const logo = await fs.readFile(path.join(__dirname, '../src/assets/ui/appicon.png'))
    expect(backupHtml).toContain('data:image/png;base64,' + logo.toString('base64'))
    expect(backupHtml.indexOf('class="logo"')).toBeLessThan(backupHtml.indexOf('class="heading"'))

    expect((await fs.readFile(themeFile, 'utf8'))).toBe(JSON.stringify(theme))
  })

  test('legacy custom theme wins, partial and missing theme values fall back to Atlas defaults', async () => {
    const root = await fixture()
    const legacy = { Appearance: { themeId: 'missing', customTheme: JSON.stringify({
      radius: 'lg', colors: { primary: { type: 'linear', angle: 180, stops: ['#123', '#abcdef'] }, text: '#aabbcc' },
    }) } }
    const saved = await maintenanceTheme(legacy, root)
    expect(saved.colors.primary).toBe('#112233')
    expect(saved.colors.text).toBe('#aabbcc')
    expect(saved.colors.progressForeground).toBe(DEFAULT_THEME.colors.progressForeground)
    const fallback = await maintenanceTheme(readMaintenanceConfig(path.join(root, 'missing.ini')), root)
    expect(fallback.colors.primary).toBe(DEFAULT_THEME.colors.primary)
    expect(fallback.colors.progressForeground).toBe(DEFAULT_THEME.colors.progressForeground)
  })

  test('theme and version text cannot inject styles, markup or page scripts', async () => {
    const root = await fixture()
    const bad = 'red;}</style><script>danger()</script>'
    const saved = await maintenanceTheme({ Appearance: { customTheme: JSON.stringify({
      font: bad, colors: { primary: bad, progressForeground: bad, border: 'url(https://example.invalid)' },
    }) } }, root)
    expect(saved.colors.primary).toBe(DEFAULT_THEME.colors.primary)
    expect(saved.colors.progressForeground).toBe(DEFAULT_THEME.colors.progressForeground)
    expect(saved.font).toBe(DEFAULT_THEME.font)
    const html = bootProgressHtml(saved, '<script>danger()</script>')
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('https://example.invalid')
    expect(html).toContain('&lt;script&gt;danger()&lt;/script&gt;')
    expect(html).toContain("default-src 'none'; style-src 'unsafe-inline'")
    expect(html).toContain('img-src data:')
    expect(require('../package.json').build.files).toContain('src/theme/themes.js')
    expect(require('../package.json').build.files).toContain('src/theme/detailSplitAction.js')
    expect(require('../package.json').build.files).toContain('src/assets/ui/**/*')
  })
})
