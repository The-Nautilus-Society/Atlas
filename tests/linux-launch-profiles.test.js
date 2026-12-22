import { afterEach, beforeEach, expect, test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const { readProfile, saveProfile, planProfileLaunch } = require('../electron/linuxLaunchProfiles')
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
  expect(readProfile(root, 13).runner).toBe('automatic')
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
