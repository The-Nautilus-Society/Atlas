'use strict'

const schema = require('./recommendationPresets.json')

// Stable key order makes the normalized weights a cache identity, independent
// of preset name, UI property order or a deleted custom preset's stale ID.
const presetMode = preset => ['play', 'cleanup', 'update'].includes(preset?.mode) ? preset.mode : 'discovery'
const fieldsForMode = mode => schema.fields.filter(field => (field.mode || 'discovery') === mode)
const normalizeWeights = (values = {}, fallback = {}, mode = 'discovery') => Object.fromEntries(fieldsForMode(mode).map(field => {
  const value = values?.[field.key]
  const fallbackValue = fallback[field.key] ?? field.default
  return [field.key, typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(field.max, value)) : fallbackValue]
}))
const defaultPresets = schema.presets.map(preset => ({...preset, weights: normalizeWeights(preset.weights, {}, presetMode(preset))}))

// Treat config and IPC payloads as untrusted; only known bounded numeric
// weights, unique non-reserved IDs and short named profiles are retained.
function readRecommendationPresets(value) {
  let entries = value
  if (typeof value === 'string') {
    try { entries = value.length <= 64000 ? JSON.parse(value) : null } catch { entries = null }
  }
  entries = Array.isArray(entries) ? entries.slice(0, 100) : []
  const builtins = defaultPresets.map(preset => {
    const saved = entries.find(row => row?.id === preset.id)
    return {...preset, weights: normalizeWeights(saved?.weights, preset.weights, presetMode(preset))}
  })
  const ids = new Set(builtins.map(preset => preset.id))
  const custom = []
  for (const row of entries) {
    const id = row?.id
    const name = typeof row?.name === 'string' ? row.name.trim().slice(0, 40) : ''
    if (typeof id !== 'string' || !/^custom-[a-z0-9-]{1,64}$/.test(id) || !name || ids.has(id)) continue
    ids.add(id)
    const mode = presetMode(row)
    custom.push({id,name,...(mode === 'discovery' ? {} : {mode}),weights: normalizeWeights(row.weights, {}, mode)})
    if (custom.length >= 12) break
  }
  return [...builtins,...custom]
}

// Only the main process reads arbitrary saved IDs and weights. The renderer
// picks a preset ID; a missing/deleted preset falls back to Balanced.
const resolveRecommendationWeights = (value, id, mode = 'discovery') => {
  const presets = readRecommendationPresets(value).filter(preset => presetMode(preset) === mode)
  return (presets.find(preset => preset.id === id) || presets[0]).weights
}

module.exports = {normalizeWeights, readRecommendationPresets, resolveRecommendationWeights}
