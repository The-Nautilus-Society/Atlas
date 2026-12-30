import { expect, test } from 'vitest'
const { readBrowseBlacklist, editBrowseBlacklist, applyBrowseBlacklist } = require('../electron/config/browseBlacklistRules')
const ini = require('ini')
const { buildDefaultConfig, mergeWithDefaults } = require('../electron/config/configSchema')

test('typed rules normalize and persist without touching saved, unrelated settings', () => {
  const filters = { excludedStatuses: ['Paused'], tags: ['x'] }
  const initial = { Interface: { theme: 'green' } }
  const rules = [
    { kind: 'tag', value: ' X ' },
    { kind: 'tag', value: 'x' },
    { kind: 'engine', value: 'RenPy' },
    { kind: 'category', value: 'RPG' },
    { kind: 'status', value: 'Completed' },
  ]
  const config = rules.reduce((c, rule) => editBrowseBlacklist(c, { type: 'add', rule }), initial)
  const persisted = mergeWithDefaults(ini.parse(ini.stringify(config)), buildDefaultConfig())
  expect(persisted.Interface.theme).toBe('green')
  expect(readBrowseBlacklist(persisted).rules).toHaveLength(4)
  expect(applyBrowseBlacklist(filters, persisted)).toEqual({
    excludedStatuses: ['Paused', 'completed'], tags: ['x'],
    excludedTags: ['x'], excludedEngines: ['renpy'], excludedCategories: ['rpg'],
  })
  expect(filters).toEqual({ excludedStatuses: ['Paused'], tags: ['x'] })
  const off = editBrowseBlacklist(persisted, { type: 'enable', enabled: false })
  expect(applyBrowseBlacklist(filters, off)).toBe(filters)
  expect(readBrowseBlacklist(off).rules).toHaveLength(4)
})

test('rejects invalid rule values and kinds; tolerates malformed files', () => {
  for (const rule of [{ kind: 'tag', value: '-_' }, { kind: 'tag', value: 'x,y' }, { kind: 'constructor', value: 'x' }, { kind: 'tag', value: 3 }]) {
    expect(() => editBrowseBlacklist({}, { type: 'add', rule })).toThrow()
  }
  expect(readBrowseBlacklist({ BrowseBlacklist: { rules: '[' } }).rules).toEqual([])
  expect(readBrowseBlacklist({ BrowseBlacklist: { enabled: 'false', rules: '[]' } }).enabled).toBe(false)
})
