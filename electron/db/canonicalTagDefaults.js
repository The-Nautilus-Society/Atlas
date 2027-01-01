'use strict'

// Source-proven direct equivalent terms and user-confirmed spelling variants.
// These are data, not raw catalog patches. A local mapping can override or
// disable any entry. Never infer neighboring size tiers or related concepts.
const global = [
  ['adjustableage','adjustable age'],['futatrans','futa/trans'],
  ['futatrans avoidable','futa/trans (avoidable)'],
  ['futatrans protagonist','futa/trans protagonist'],['futatransprotagonist','futa/trans protagonist'],
  ['hanjob','handjob'],['horro','horror'],['male protagonis','male protagonist'],
]
const provider = [
  ['f95','ntr','netorare'],
  ...['atlas','f95','lewdcorner','local'].flatMap(source=>Object.entries(require('../config/tagSizeAliases.json')).map(([alias,canonical])=>[source,alias,canonical])),
  ...['atlas','lewdcorner','local'].map(source=>[source,'flat chests','flat chest']),
]
const DEFAULT_TAG_ALIASES=Object.freeze([
  ...global.map(([alias,canonical])=>({source:'',alias,canonical})),
  ...provider.map(([source,alias,canonical])=>({source,alias,canonical})),
])
module.exports={DEFAULT_TAG_ALIASES}
