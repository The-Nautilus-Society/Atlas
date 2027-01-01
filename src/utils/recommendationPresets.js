import schema from '../../electron/config/recommendationPresets.json'

export const recommendationFields = schema.fields
export const presetMode = preset => preset?.mode || 'discovery'
export const presetsForMode = (presets, mode = 'discovery') => presets.filter(preset => presetMode(preset) === mode)
export const builtInRecommendationPresets = schema.presets.map(preset => ({
  ...preset, weights: {...Object.fromEntries(schema.fields.filter(field => (field.mode || 'discovery') === presetMode(preset)).map(field => [field.key,field.default])),...preset.weights},
}))

// Main already validates saved weights. Older builds or test fixtures may
// omit this section, so keep the shipped presets available without a fetch.
export function readRecommendationPresets(value) {
  let rows = value
  if (typeof rows === 'string') {
    try { rows = JSON.parse(rows) } catch { rows = null }
  }
  return Array.isArray(rows) && rows.length ? rows : builtInRecommendationPresets
}

// Use the same fallback as main when a previously saved profile was deleted.
export const availableRecommendationPreset = (presets,id) =>
  presetsForMode(presets).find(preset => preset.id === id)?.id || 'balanced'
