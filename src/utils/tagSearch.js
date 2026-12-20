// Typing "male" used to list "female" first because matches kept the full
// list's alphabetical order (#400). Prefix matches come first, then a word
// inside the tag starting with the query, then any other substring. Input is
// expected pre-sorted; one pass keeps that order within each group, so a long
// tag list costs no more than the plain filter did.
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function rankTagMatches(tags, query) {
  const list = Array.isArray(tags) ? tags : []
  const needle = String(query || '').toLowerCase()
  if (!needle) return list
  const wordStart = new RegExp(`[\\s\\-_/(]${escapeRegExp(needle)}`)
  const starts = []
  const wordStarts = []
  const contains = []
  for (const tag of list) {
    const lower = String(tag).toLowerCase()
    if (lower.startsWith(needle)) starts.push(tag)
    else if (wordStart.test(lower)) wordStarts.push(tag)
    else if (lower.includes(needle)) contains.push(tag)
  }
  return [...starts, ...wordStarts, ...contains]
}
