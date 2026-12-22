'use strict'

const fs = require('node:fs')
const path = require('node:path')
const ini = require('ini')
const { execFileSync } = require('node:child_process')
const { writeConfigAtomic } = require('./config/writeConfigAtomic')
const { ensureExecutable, isExecutableFile, parseCommandArgs, sanitizeChildEnv } = require('./launchEnv')

const RUNNERS = ['automatic', 'native', 'wine', 'proton']

function profileFile(root, recordId) {
  if (!/^[1-9]\d*$/.test(String(recordId))) throw new Error('A local game record is required.')
  return path.join(root, 'launch-profiles', recordId + '.ini')
}

function cleanProfile(input = {}) {
  const runner = input.runner ?? 'automatic'
  if (!RUNNERS.includes(runner)) throw new Error('Unknown Linux game runner.')
  const profile = { runner, gamescope: input.gamescope === true }
  for (const field of ['wine', 'proton', 'prefix', 'cwd', 'args']) {
    const value = typeof input[field] === 'string' ? input[field].trim() : ''
    if (value.includes('\0') || value.length > 4096) throw new Error('Invalid launch option: ' + field)
    if (value && field !== 'args' && !path.isAbsolute(value)) throw new Error('Use an absolute path for ' + field + '.')
    profile[field] = value
  }
  return profile
}

function readProfile(root, recordId) {
  try {
    return cleanProfile(ini.parse(fs.readFileSync(profileFile(root, recordId), 'utf8')))
  } catch (err) {
    if (err.code === 'ENOENT') return cleanProfile()
    throw err
  }
}

function saveProfile(root, recordId, input) {
  const file = profileFile(root, recordId)
  const profile = cleanProfile(input)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeConfigAtomic(file, profile)
  return profile
}

function findCommand(name) {
  try {
    return execFileSync('which', [name], {
      encoding: 'utf8', env: sanitizeChildEnv(process.env), timeout: 1500,
    }).trim()
  } catch { return '' }
}

function planProfileLaunch({ profile, root, recordId, execPath, find = findCommand }) {
  if (!profile || profile.runner === 'automatic') return null
  const args = parseCommandArgs(profile.args)
  const cwd = profile.cwd || path.dirname(execPath)
  if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('Working directory not found: ' + cwd)
  }
  let command = execPath
  const env = {}
  if (profile.runner === 'native') {
    const result = ensureExecutable(execPath)
    if (!result.ok) throw new Error('Cannot launch this native executable: ' + result.error)
  } else {
    // Separate managed prefixes for Wine and Proton. Do not move, replace, or
    // remove prefixes when a game changes its version or launcher.
    env.WINEPREFIX = profile.prefix || path.join(root, 'prefixes', String(recordId), profile.runner)
    args.unshift(execPath)
    if (profile.runner === 'wine') {
      command = profile.wine || find('wine') || find('wine64')
      if (!isExecutableFile(command)) throw new Error('Wine not found. Install Wine or choose its executable in Launch options.')
    } else {
      command = find('umu-run')
      if (!isExecutableFile(command)) throw new Error('umu-run not found. Install umu-launcher to use Proton outside Steam.')
      if (!profile.proton || !isExecutableFile(path.join(profile.proton, 'proton'))) {
        throw new Error('Choose an installed Proton folder containing its proton executable.')
      }
      env.PROTONPATH = profile.proton
    }
    if (!profile.prefix) {
      fs.mkdirSync(path.dirname(env.WINEPREFIX), { recursive: true })
    }
  }
  let warning
  if (profile.gamescope) {
    const gamescope = find('gamescope')
    if (isExecutableFile(gamescope)) {
      args.unshift('--', command)
      command = gamescope
    } else {
      warning = 'Gamescope is not installed. Launching without it.'
    }
  }
  return { command, args, cwd, env, warning }
}

module.exports = { readProfile, saveProfile, planProfileLaunch }
