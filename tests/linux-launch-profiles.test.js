import { afterEach, beforeEach, expect, test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const { readProfile, saveProfile, planProfileLaunch, readDefaults, saveDefaults, scanRunnerVersions, resolveProfile } = require('../electron/linuxLaunchProfiles')
let root
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-linux-profile ')) })
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))
const linux = test.skipIf(process.platform !== 'linux')

function executable(label, content = '#!/bin/sh\nexit 0\n') {
  const file = path.join(root, label)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, { mode: 0o700 })
  return file
}

test('default leaves legacy launch handling alone; options persist by title', () => {
  expect(planProfileLaunch({ profile: readProfile(root, 12) })).toBeNull()
  saveProfile(root, 12, { runner: 'wine', gamescope: true, prefix: root })
  expect(readProfile(root, 12)).toMatchObject({ runner: 'wine', gamescope: true, prefix: root })
  expect(readProfile(root, 13).runner).toBe('default')
  expect(() => saveProfile(root, '../12', {})).toThrow('local game record')
  expect(() => saveProfile(root, 12, { runner: 'wine', prefix: './relative' })).toThrow('absolute path')
})

linux('Wine starts through the selected executable with spaces intact and its own prefix', () => {
  const wine = executable('custom wine', '#!/bin/sh\nprintf "%s\\n" "$WINEPREFIX" "$@"\n')
  const execPath = path.join(root, 'My Game.exe')
  const profile = saveProfile(root, 12, { runner: 'wine', wine, args: '--label "two words"', gamescope: true })
  const plan = planProfileLaunch({ profile, root, recordId: 12, execPath, find: () => '' })
  expect(plan.warning).toContain('Launching without it')
  const result = spawnSync(plan.command, plan.args, { cwd: plan.cwd, env: { ...process.env, ...plan.env }, encoding: 'utf8' })
  expect(result.status).toBe(0)
  expect(result.stdout.trimEnd().split('\n')).toEqual([path.join(root, 'prefixes/12/wine'), execPath, '--label', 'two words'])
})

linux('Proton uses umu, the chosen build and a separate prefix; Gamescope is optional', () => {
  const umu = executable('umu-run')
  const gamescope = executable('gamescope')
  const proton = path.dirname(executable('GE Proton/proton'))
  const execPath = path.join(root, 'Game.exe')
  const profile = saveProfile(root, 12, { runner: 'proton', proton, gamescope: true })
  const find = name => ({ 'umu-run': umu, gamescope })[name]
  const { command, args, env } = planProfileLaunch({ profile, root, recordId: 12, execPath, find })
  expect(command).toBe(gamescope)
  expect(args).toEqual(['--', umu, execPath])
  expect(env).toEqual({ WINEPREFIX: path.join(root, 'prefixes/12/proton'), PROTONPATH: proton })
  expect(() => planProfileLaunch({ profile, root, recordId: 12, execPath, find: () => '' })).toThrow('umu-run not found')
})

linux('explicit native launch does not pick Wine or create a prefix', () => {
  const execPath = executable('native.sh')
  const profile = saveProfile(root, 12, { runner: 'native' })
  expect(planProfileLaunch({ profile, root, recordId: 12, execPath })).toMatchObject({
    command: execPath, args: [], env: {},
  })
})

linux('configured roots discover installed versions and defaults leave emulators and native games alone', () => {
  const wineRoot = path.join(root, 'Wine builds')
  const wine = executable('Wine builds/Wine 10/bin/wine')
  const protonRoot = path.join(root, 'Proton builds')
  const proton = path.dirname(executable('Proton builds/GE 9/proton'))
  fs.mkdirSync(path.join(protonRoot, 'not installed'))
  const defaults = saveDefaults(root, { runner: 'proton', wineRoot, protonRoot, wine, proton, prefixRoot: path.join(root, 'new prefixes') })
  expect(readDefaults(root)).toEqual(defaults)
  expect(scanRunnerVersions(defaults)).toEqual({ wine: [{ label: 'Wine 10', path: wine }], proton: [{ label: 'GE 9', path: proton }], errors: [] })
  const profile = readProfile(root, 10)
  expect(resolveProfile(profile, defaults, { windowsGame: true })).toMatchObject({ runner: 'proton', proton })
  expect(resolveProfile(profile, defaults, { windowsGame: true, hasEmulator: true }).runner).toBe('automatic')
  expect(resolveProfile(profile, defaults, { windowsGame: false }).runner).toBe('automatic')
  expect(resolveProfile(saveProfile(root, 10, { runner: 'automatic' }), defaults, { windowsGame: true }).runner).toBe('automatic')
  expect(resolveProfile(saveProfile(root, 10, { runner: 'wine' }), defaults).wine).toBe(wine)
  expect(resolveProfile(saveProfile(root, 10, { runner: 'wine', wine: 'system' }), defaults).wine).toBe('system')
})

linux('new managed prefixes use the chosen root and existing prefixes stay pinned after changing it', () => {
  const wine = executable('wine')
  const execPath = path.join(root, 'Game.exe')
  const profile = { runner: 'wine', wine }
  const first = { prefixRoot: path.join(root, 'prefix root A') }
  const second = { prefixRoot: path.join(root, 'prefix root B') }
  const launch = (recordId, defaults) => planProfileLaunch({ profile, root, recordId, execPath, defaults })
  const firstPrefix = launch(1, first).env.WINEPREFIX
  expect(firstPrefix).toBe(path.join(first.prefixRoot, '1/wine'))
  expect(launch(1, second).env.WINEPREFIX).toBe(firstPrefix)
  expect(launch(2, second).env.WINEPREFIX).toBe(path.join(second.prefixRoot, '2/wine'))
  const legacy = path.join(root, 'prefixes/3/wine')
  fs.mkdirSync(legacy, { recursive: true })
  expect(launch(3, second).env.WINEPREFIX).toBe(legacy)
  const custom = path.join(root, 'direct prefix')
  expect(planProfileLaunch({ profile: { ...profile, prefix: custom }, root, recordId: 1, execPath, defaults: second }).env.WINEPREFIX).toBe(custom)
})
