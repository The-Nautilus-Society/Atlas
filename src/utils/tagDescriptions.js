import defaults from '../../electron/config/tagDescriptions.json'
import { normalizeTagText } from './tagTokens.js'

// Exact normalized provider words, no semantic aliases or user data.
// Bundled defaults never become stored personal preferences.
export const bundledTagKeys=Object.keys(defaults)
export function bundledTagDescription(tag){
  const key=normalizeTagText(tag).trim()
  return Object.hasOwn(defaults,key)?defaults[key]:''
}

export function effectiveTagDescription(tag,custom){
  return typeof custom==='string'&&custom.trim()?custom.trim():bundledTagDescription(tag)
}
