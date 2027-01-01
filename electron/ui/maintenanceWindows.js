'use strict'

// The cold splash is self-contained with no preload or renderer IPC. Render
// only validated theme CSS and escaped text from the saved theme.
const fs = require('node:fs')
const path = require('node:path')
const { readAvailableThemes } = require('../config/themeStore')

function readMaintenanceConfig(configPath, fallback) {
  try { return require('ini').parse(fs.readFileSync(configPath, 'utf8')) }
  catch { return fallback || {} }
}

const hexColor = (value) => {
  if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) return null
  return value.length === 4 ? '#' + [...value.slice(1)].map(c => c + c).join('') : value
}

async function maintenanceTheme(config, themeTemplatesDir, colorKeys = ['primary', 'border', 'text', 'muted', 'progressBackground', 'progressForeground']) {
  // Use the renderer's actual default and schema, including gradient
  // fallbacks. This pure module is packaged explicitly.
  const { DEFAULT_THEME, getThemeById, normalizeTheme, resolveColorValue } = await import('../../src/theme/themes.js')
  const appearance = config?.Appearance || {}
  let custom
  try { custom = appearance.customTheme && JSON.parse(appearance.customTheme) } catch { /* fallback */ }
  const selected = custom || getThemeById(appearance.themeId, [DEFAULT_THEME, ...(appearance.themeId && appearance.themeId !== 'default' ? readAvailableThemes(themeTemplatesDir) : [])])
  const theme = normalizeTheme(selected)
  const colors = {}
  for (const key of colorKeys) {
    const { solid } = resolveColorValue(key, theme.colors[key])
    colors[key] = hexColor(solid) || DEFAULT_THEME.colors[key]
  }
  return {
    colors,
    // A font stack is optional; never embed delimiters or markup from a file.
    font: typeof theme.font === 'string' && /^[\w ,"'-]+$/.test(theme.font) ? theme.font : DEFAULT_THEME.font,
  }
}

const escapeHtml = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const dialogUrl = html => 'data:text/html;charset=utf-8,' + encodeURIComponent(html)
const vars = theme => Object.entries(theme.colors).map(([key, value]) => '--' + key + ':' + value).join(';') + ';--font:' + theme.font

function page(theme, title, style, content) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${escapeHtml(title)}</title><style>
:root { ${vars(theme)}; }
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body { background: var(--primary); color: var(--text); font: 13px/1.5 var(--font); border: 1px solid var(--border); overflow: hidden; }
${style}</style></head><body>${content}</body></html>`
}

function bootProgressHtml(theme, heading) {
  // The same fixed, already-packaged Atlas app icon used by the native shell.
  // Do not load arbitrary file paths or any remote/user-supplied image.
  let logo = ''
  try {
    const bytes = fs.readFileSync(path.join(__dirname, '../../src/assets/ui/appicon.png'))
    logo = `<img class="logo" alt="Atlas" src="data:image/png;base64,${bytes.toString('base64')}">`
  } catch { /* no logo must not prevent maintenance */ }
  return page(theme, heading, `
body { display: flex; align-items: center; }
.wrap { width: 100%; padding: 20px 22px; }
.logo { display: block; width: 46px; height: 46px; object-fit: contain; margin: 0 auto 10px; }
.heading { font-size: 15px; font-weight: 650; text-align: center; margin-bottom: 10px; overflow-wrap: anywhere; }
.status { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; font-size: 12px; color: var(--muted); }
.msg { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pct { color: var(--text); font-variant-numeric: tabular-nums; }
.track { height: 6px; background: var(--progressBackground); border-radius: 3px; overflow: hidden; }
.bar { height: 100%; width: 0%; background: var(--progressForeground); border-radius: 3px; transition: width .18s linear; }
.bar.indeterminate { width: 35%; animation: slide 1.1s ease-in-out infinite; }
@keyframes slide { 0% { transform: translateX(-100%); } 100% { transform: translateX(320%); } }
@media (prefers-reduced-motion: reduce) {
  .bar { transition: none; }
  .bar.indeterminate { animation: none; width: 100%; opacity: .5; }
}
`, `<div class="wrap">
${logo}
<div class="heading">${escapeHtml(heading)}</div>
<div class="status"><div class="msg" id="msg" role="status">Working&hellip;</div><span id="pct" class="pct"></span></div>
<div class="track" id="track" role="progressbar" aria-label="Maintenance progress" aria-valuemin="0" aria-valuemax="100"><div class="bar indeterminate" id="bar"></div></div>
</div>`)
}

module.exports = { readMaintenanceConfig, maintenanceTheme, bootProgressHtml, dialogUrl }
