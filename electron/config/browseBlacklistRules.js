'use strict'

const { normalizeTagText } = require('../db/tagTokens')
const fields = { tag: 'excludedTags', engine: 'excludedEngines', category: 'excludedCategories', status: 'excludedStatuses' }
// Tags use the catalog token normalizer, other fields use SQLite NOCASE semantics.
const normalizeRule = (rule) => {
  if (!rule || !Object.hasOwn(fields, rule.kind) || typeof rule.value !== 'string') return null
  const value = rule.kind === 'tag'
    ? normalizeTagText(rule.value).trim()
    : rule.value.trim().replace(/[A-Z]/g, char => char.toLowerCase())
  if (!value || value.length > 250 || value.includes('\0') || (rule.kind === 'tag' && value.includes(','))) return null
  return { kind: rule.kind, value }
}

// A damaged or obsolete config must not make Browse unusable.
const readBrowseBlacklist = (config) => {
  const section = config?.BrowseBlacklist || {}
  let parsed
  try { parsed = JSON.parse(section.rules || '[]') } catch { parsed = [] }
  const rules = []
  const seen = new Set()
  for (const rule of Array.isArray(parsed) ? parsed : []) {
    const normalized = normalizeRule(rule)
    if (!normalized) continue
    const key = JSON.stringify(normalized)
    if (seen.has(key)) continue
    seen.add(key)
    rules.push(normalized)
    if (rules.length >= 250) break
  }
  return { enabled: section.enabled !== false && section.enabled !== 'false', rules }
}

// Edit one normalized rule against live state, so concurrent windows never replace the whole list.
const editBrowseBlacklist = (config, action) => {
  const state = readBrowseBlacklist(config)
  if (action?.type === 'enable' && typeof action.enabled === 'boolean') {
    state.enabled = action.enabled
  } else if (action?.type === 'add' || action?.type === 'remove') {
    const rule = normalizeRule(action.rule)
    if (!rule) throw new Error('Choose a valid tag, engine, category or status.')
    const index = state.rules.findIndex(r => r.kind === rule.kind && r.value === rule.value)
    if (action.type === 'add' && index === -1) {
      if (state.rules.length >= 250) throw new Error('Browse blacklist is limited to 250 rules.')
      state.rules.push(rule)
    }
    if (action.type === 'remove' && index !== -1) state.rules.splice(index, 1)
  } else {
    throw new Error('Unknown Browse blacklist action.')
  }
  return { ...config, BrowseBlacklist: { enabled: state.enabled, rules: JSON.stringify(state.rules) } }
}

// The existing indexed and fallback queries already implement exact exclusions.
// Merge into their filter arrays here, not into renderer state or saved presets.
const applyBrowseBlacklist = (filters = {}, config) => {
  const { enabled, rules } = readBrowseBlacklist(config)
  if (!enabled || !rules.length) return filters
  const result = { ...filters }
  for (const { kind, value } of rules) {
    const field = fields[kind]
    const previous = result[field]
    result[field] = [...new Set([...(Array.isArray(previous) ? previous : previous ? [previous] : []), value])]
  }
  return result
}

module.exports = { readBrowseBlacklist, editBrowseBlacklist, applyBrowseBlacklist }
