'use strict'

// ── shared SQL tag predicate builder ───────────────────────────────────────
//
// One builder core used by both the index (catalogIndex.js) and the union
// fallback (versions.js). Lives electron-only; the pure token helpers are in
// ./tagTokens.js (mirrored to src/utils/tagTokens.js).
//
// Exact-token matching via comma-anchored LIKE against a dedicated
// `tags_filter` column (index) or a 3-REPLACE column wrapper (fallback).
// `;`/`|` are literal, commas are the delimiter and are NEVER touched by
// tagColumnExpr so they survive as token boundaries.

// Escape SQLite LIKE wildcards `%`, `_` and the escape char `\` itself.
const escapeLike = (value) => String(value).replace(/[\\%_]/g, (c) => `\\${c}`)

// Flat column wrapper for the union fallback: lower, trim, strip `-` `_` and
// space. Commas are the delimiter and are NEVER touched, so they survive as
// token boundaries. NOTE: `;` and `|` are intentionally NOT converted to commas
// so the fallback tokenizes exactly like the library (comma-only).
const tagColumnExpr = (col) =>
  `REPLACE(REPLACE(REPLACE(LOWER(TRIM(COALESCE(${col}, ''))), '-', ''), '_', ''), ' ', '')`

// Asymmetry is explicit and stays paired: index binds normalizeTagText(tag),
// fallback binds stripSpaces(normalizeTagText(tag)) against tagColumnExpr(col).
const stripSpaces = (value) => String(value).replace(/\s+/g, '')

// Core predicate: comma-anchored LIKE with mandatory leading/trailing comma
// and COALESCE guard so `NOT(...)` never deletes untagged rows. Single
// `{sql, params}` shape used by both paths.
function tokenPredicate(columnExpr, token) {
  return {
    sql: `(',' || COALESCE(${columnExpr}, '') || ',') LIKE ? ESCAPE '\\'`,
    params: ['%,' + escapeLike(token) + ',%'],
  }
}

// Alias-aware fallback must not strip all spaces: that would accidentally
// merge distinct words before the user has explicitly approved an alias.
function canonicalSourcePredicate(column, candidates) {
  let normalized = "LOWER(REPLACE(REPLACE(value,'-',' '),'_',' '))"
  for (const whitespace of [9,10,11,12,13,160]) normalized=`REPLACE(${normalized},CHAR(${whitespace}),' ')`
  for(let i=0;i<8;i++) normalized=`REPLACE(${normalized},'  ',' ')`
  // SQLite LOWER is ASCII-only. Include observed Unicode casing forms of
  // bounded exact query tokens (e.g. accented letters), without folding
  // punctuation or conflating adjacent words.
  const variants=new Set()
  for(const candidate of candidates){
    let forms=['']
    for(const char of candidate){
      const upper=char.toUpperCase()
      if(char.codePointAt(0)>127&&upper!==char&&upper.length===char.length&&forms.length<128)
        forms=forms.flatMap(prefix=>[prefix+char,prefix+upper])
      else forms=forms.map(prefix=>prefix+char)
    }
    for(const form of forms)variants.add(form)
  }
  return {
    sql:`EXISTS (SELECT 1 FROM json_each('[' || REPLACE(json_quote(COALESCE(${column},'')),',','","') || ']') WHERE TRIM(${normalized}) IN (SELECT value FROM json_each(?)))`,
    params:[JSON.stringify([...variants])],
  }
}
// The union's duplicated provider-only f95_tags field is NOT F95 metadata.
const canonicalCatalogPredicates = (resolver, keys) => {
  const fields = [
    ['f95','catalog.f95_tags',"catalog.atlas_id IS NOT NULL"],
    ['atlas','catalog.tags','catalog.atlas_id IS NOT NULL'],
    ['steam','catalog.tags',"catalog.source='steam' AND catalog.atlas_id IS NULL"],
    ['gog','catalog.tags',"catalog.source='gog' AND catalog.atlas_id IS NULL"],
    ['lewdcorner','catalog.lewdcornerTags','1=1'],
    ['lewdcorner','catalog.lewdcornerPrefixes','1=1'],
    ['lewdcorner','catalog.tags',"catalog.source='lewdcorner' AND catalog.atlas_id IS NULL"],
  ]
  const clauses=[],params=[]
  for(const [source,field,condition] of fields){
    const candidates=resolver.sourceTerms(source,keys)
    if(!candidates.length)continue
    const predicate=canonicalSourcePredicate(field,candidates)
    clauses.push(`((${condition}) AND ${predicate.sql})`)
    params.push(...predicate.params)
  }
  return {sql:clauses.join(' OR ')||'0',params}
}
module.exports = { escapeLike, tagColumnExpr, stripSpaces, tokenPredicate, canonicalSourcePredicate, canonicalCatalogPredicates }
