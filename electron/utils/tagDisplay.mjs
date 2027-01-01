import overrides from '../config/tagDisplayOverrides.json' with {type:'json'}

// The normalized identity remains separate from its presentation. Explicit
// preferred labels (including proper names) always override this casing.
const acronyms = new Set(['2d','3d','3dcg','ai','cg','cgi','dlc','fps','lgbt','lgbtq','mmo','nsfw','ntr','nts','qa','rpg','sfw','ui','vn','vr'])

export function defaultTagDisplay(tag) {
  const key=String(tag ?? '').trim().replace(/[-_]+/g,' ').replace(/\s+/g,' ').toLowerCase()
  if(Object.hasOwn(overrides,key))return overrides[key]
  return key.replace(/[\p{L}\p{N}]+/gu,word=>acronyms.has(word)?word.toUpperCase():word[0].toUpperCase()+word.slice(1))
}
