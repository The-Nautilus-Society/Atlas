'use strict'

const fs = require('node:fs')
const path = require('node:path')

// Structural validation only — NOT the full field-by-field schema check.
// That's normalizeTheme() on the renderer side (src/theme/themes.js),
// which is the authoritative source for the theme shape (THEME_COLOR_KEYS,
// RADIUS_OPTIONS, etc.) and already has tests covering it. Duplicating that
// full list here in CommonJS would just create a second copy to keep in
// sync. This check exists only to stop genuinely broken files (not valid
// JSON, not an object, no colors at all) from reaching the renderer.
function isPlausibleTheme(parsed) {
  return (
    parsed &&
    typeof parsed === 'object' &&
    typeof parsed.colors === 'object' &&
    parsed.colors !== null
  )
}

// "my theme.json" -> "my-theme", "Xlibrary.JSON" -> "xlibrary". Lowercased
// and slugified so ids are stable, URL/CSS-attribute-safe (used in
// data-theme="...", see applyTheme.js), and so two filenames that only
// differ by case or spacing can't silently collide.
function idFromFilename(filename) {
  return path
    .basename(filename, path.extname(filename))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'theme'
}

function readAvailableThemes(themeTemplatesDir) {
  try {
    if (!fs.existsSync(themeTemplatesDir)) return []
    const files = fs.readdirSync(themeTemplatesDir).filter((f) => f.endsWith('.json'))

    const themes = []
    for (const filename of files) {
      const filePath = path.join(themeTemplatesDir, filename)
      try {
        const raw = fs.readFileSync(filePath, 'utf8')
        const parsed = JSON.parse(raw)
        if (!isPlausibleTheme(parsed)) {
          console.warn(`Skipping ${filename}: not a valid theme file (missing "colors" object)`)
          continue
        }
        // id is always derived from the filename, even if the file itself
        // specifies a different id — this guarantees uniqueness (the
        // filesystem already enforces no two files share a name) and
        // means renaming a file is how a person "renames" a theme's slot,
        // without needing to also edit the file's contents to match.
        themes.push({ ...parsed, id: idFromFilename(filename) })
      } catch (err) {
        console.warn(`Skipping ${filename}: failed to parse (${err.message})`)
      }
    }
    return themes
  } catch (err) {
    console.error('get-available-themes error:', err)
    return []
  }
}

module.exports = { isPlausibleTheme, idFromFilename, readAvailableThemes }
