import {expect,test} from 'vitest'
import defaults from '../electron/config/tagDescriptions.json'
import {normalizeTagText} from '../src/utils/tagTokens.js'
import {bundledTagKeys,bundledTagDescription,effectiveTagDescription} from '../src/utils/tagDescriptions.js'

test('bundled glossary contains reviewed normalized strings only and no private data structure',()=>{
  expect(bundledTagKeys).toHaveLength(431)
  expect(new Set(bundledTagKeys).size).toBe(431)
  for(const [key,value] of Object.entries(defaults)){
    expect(key).toBe(normalizeTagText(key).trim())
    expect(key).not.toContain(',')
    expect(typeof value).toBe('string')
    expect(value).toBe(value.trim())
    expect(value.length).toBeLessThanOrEqual(300)
    expect(value).not.toMatch(/https?:\/\/|QA|[A-Z]:\\/)
  }
  expect(bundledTagDescription('SCI__FI')).toBe(defaults['sci fi'])
  expect(bundledTagDescription('  Visual-Novel  ')).toBe(defaults['visual novel'])
  expect(bundledTagDescription('unknown tag')).toBe('')
  expect(bundledTagDescription('qa-tag-14')).toBe('')
  expect(bundledTagDescription('hs')).toContain('Honey Select')
  expect(bundledTagDescription('3d hs')).toBe('') // proposed provider label, not an active exact key
  expect(bundledTagDescription('constructor')).toBe('')
  expect(bundledTagDescription('visual_novel_extra')).toBe('') // no semantic approximation
})

test('personal text takes precedence, blank falls back and unknown descriptions stay local',()=>{
  expect(effectiveTagDescription('arcade',' My own description ')).toBe('My own description')
  expect(effectiveTagDescription('arcade','  ')).toBe(defaults.arcade)
  expect(effectiveTagDescription('arcade',null)).toBe(defaults.arcade)
  expect(effectiveTagDescription('unknown','My private note')).toBe('My private note')
  expect(effectiveTagDescription('unknown','')).toBe('')
})


test('reviewed observed corrections are exact-key definitions, not aliases or pending labels',()=>{
  const clarified=['adjustable age','adjustableage','hanjob','horro','male protagonis','hs','hs2','koikatsu','tk17','vam']
  for(const key of clarified)expect(bundledTagDescription(key)).toBeTruthy()
  expect(bundledTagDescription('adjustable age')).toMatch(/does not establish character age or content suitability/)
  expect(bundledTagDescription('hs')).not.toContain('Honey Select 2')
  expect(bundledTagDescription('hs2')).toContain('Honey Select 2')
  expect(bundledTagDescription('vam')).toContain('Virt-A-Mate')
  expect(bundledTagDescription('hanjob')).toBe(defaults.handjob)
  expect(bundledTagKeys).toContain('hanjob')
  expect(bundledTagKeys).toContain('handjob')
  expect(bundledTagDescription('hand job extra')).toBe('')
  expect(bundledTagDescription('3d vam')).toBe('')
  expect(bundledTagDescription('oral sex')).not.toContain('Mature-content warning')
  expect(effectiveTagDescription('hs2','My own tool description')).toBe('My own tool description')
  expect(effectiveTagDescription('hs2','')).toBe(defaults.hs2)
})

test('bundled descriptions define terms rather than labeling them as content warnings',()=>{
  for(const value of Object.values(defaults))expect(value).not.toMatch(/(?:mature-)?content warning/i)
})
