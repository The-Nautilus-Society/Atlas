'use strict'

const { normalizeTagText } = require('./tagTokens')

// Only fields already projected by Library/Browse, with their existing list
// semantics. No regex, SQL fragments, negation, free-text search or code.
const RULE_FIELDS = Object.freeze(['language', 'censored', 'engine', 'category', 'status'])
const MULTI_VALUE = new Set(['language', 'category'])
const UNKNOWN = new Set(['', '-', 'unknown', 'n/a', 'na', 'not available', 'unspecified', 'none', 'null'])
const VERIFIED_CENSORSHIP = new Set(['atlas', 'local'])
const MAX_RULES = 100
const MAX_CONDITIONS = 12
const text = value => typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : ''
const known = value => !UNKNOWN.has(value)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const onlyKeys = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key))

// Validate the entire draft before persisting or previewing it. A disabled
// rule remains editable, but only an explicit boolean true enables matching.
function normalizeMetadataTagRules(rules = []) {
  if (!Array.isArray(rules) || rules.length > MAX_RULES) throw Error('Invalid metadata tag rules')
  const ids = new Set()
  return rules.map(rule => {
    if (!onlyKeys(rule, ['id', 'tag', 'enabled', 'match', 'conditions']) ||
        typeof rule.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(rule.id) || ids.has(rule.id)) throw Error('Invalid or duplicate rule ID')
    ids.add(rule.id)
    const tag = typeof rule.tag === 'string' ? normalizeTagText(rule.tag) : ''
    if (!known(tag) || tag.length > 200 || /[,\0]/.test(tag)) throw Error('Enter one valid rule tag')
    if (rule.enabled !== undefined && typeof rule.enabled !== 'boolean') throw Error('Rule enabled must be boolean')
    if (!['all', 'any'].includes(rule.match) || !Array.isArray(rule.conditions) || !rule.conditions.length || rule.conditions.length > MAX_CONDITIONS) throw Error('Choose AND or OR and at least one condition')
    const conditions = rule.conditions.map(condition => {
      if (!onlyKeys(condition, ['field', 'value', 'operator']) || !RULE_FIELDS.includes(condition.field)) throw Error('Unknown metadata rule field')
      const operator=condition.operator===undefined?'equals':condition.operator
      if(!['equals','contains'].includes(operator)||(condition.field==='censored'&&operator!=='equals'))throw Error('Choose a valid metadata rule operator')
      const value = text(condition.value)
      if (!known(value) || value.length > 200 || /[,\0]/.test(value) || (condition.field === 'censored' && !['yes', 'no'].includes(value))) throw Error('Choose one known metadata value')
      // Keep the original serialized exact rule shape to avoid invalidating
      // existing saved revisions merely because the client was upgraded.
      return {field:condition.field,value,...(operator==='contains'?{operator}:{})}
    })
    return {id:rule.id,tag,enabled:rule.enabled===true,match:rule.match,conditions}
  })
}

function metadataTokens(metadata, field) {
  // Steam/GOG scanners populate censored from age/content descriptors, not
  // actual visual censorship. Do not turn that store value into a rule fact.
  // The eventual projection passes explicit Atlas/local provenance; absent or
  // inferred provenance stays unknown, even when its display value is "yes".
  if (field === 'censored' && !VERIFIED_CENSORSHIP.has(metadata.censoredSource)) return []
  const raw = metadata[field]
  const values = MULTI_VALUE.has(field) && typeof raw === 'string' ? raw.split(',') : [raw]
  return values.map(text).filter(value => known(value) && (field !== 'censored' || ['yes', 'no'].includes(value)))
}

// Compile once per immutable rules revision, evaluate many lightweight rows.
// Return only derived identities and rule provenance, never mutate provider,
// manual or existing tags. Calling again after a metadata/rule change naturally
// retracts matches; the caller will union these with canonical raw tags.
function createMetadataTagEvaluator(rules = []) {
  const enabled = normalizeMetadataTagRules(rules).filter(rule => rule.enabled)
  return row => {
    const metadata = object(row) ? row : {}
    const fields = new Map(), derived = new Map()
    const matches = ({field,value,operator}) => {
      if (!fields.has(field)) fields.set(field, new Set(metadataTokens(metadata, field)))
      return operator==='contains'?[...fields.get(field)].some(token=>token.includes(value)):fields.get(field).has(value)
    }
    for (const rule of enabled) {
      const matched = rule.match === 'all' ? rule.conditions.every(matches) : rule.conditions.some(matches)
      if (!matched) continue
      if (!derived.has(rule.tag)) derived.set(rule.tag, [])
      derived.get(rule.tag).push(rule.id)
    }
    return [...derived].map(([tag,ruleIds])=>({tag,ruleIds}))
  }
}

module.exports = { RULE_FIELDS, normalizeMetadataTagRules, createMetadataTagEvaluator }
