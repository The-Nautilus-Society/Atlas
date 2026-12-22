'use strict'

const fs = require('node:fs')
const path = require('node:path')
const ini = require('ini')
const { execFileSync } = require('node:child_process')
const { writeConfigAtomic } = require('./config/writeConfigAtomic')
const { ensureExecutable, isExecutableFile, parseCommandArgs, sanitizeChildEnv } = require('./launchEnv')

const RUNNERS = ['default', 'automatic', 'native', 'wine', 'proton']

function profileFile(root, recordId) {
  if (!/^[1-9]\d*$/.test(String(recordId))) throw new Error('A local game record is required.')
  return path.join(root, 'launch-profiles', recordId + '.ini')
}

function cleanProfile(input = {}) {
  const runner = input.runner ?? 'default'
  if (!RUNNERS.includes(runner)) throw new Error('Unknown Linux game runner.')
  const profile = { runner, gamescope: input.gamescope === true }
  for (const field of ['wine', 'proton', 'prefix', 'cwd', 'args']) {
    const value = typeof input[field] === 'string' ? input[field].trim() : ''
    if (value.includes('\0') || value.length > 4096) throw new Error('Invalid launch option: ' + field)
    if (value && field !== 'args' && !(field === 'wine' && value === 'system') && !path.isAbsolute(value)) throw new Error('Use an absolute path for ' + field + '.')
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

// Global defaults never change the established emulator mappings, and never
// run a native Linux game through a Windows compatibility runner by accident.
function cleanDefaults(input = {}) {
  const runner = input.runner ?? 'automatic'
  if (!['automatic', 'wine', 'proton'].includes(runner)) throw new Error('Unknown default Linux runner.')
  const defaults = { runner, wine: cleanProfile({ wine: input.wine }).wine, proton: cleanProfile({ proton: input.proton }).proton }
  for (const field of ['prefixRoot', 'wineRoot', 'protonRoot']) {
    const value = typeof input[field] === 'string' ? input[field].trim() : ''
    if (value && (!path.isAbsolute(value) || value.includes('\0') || value.length > 4096)) throw new Error('Use an absolute path for ' + field + '.')
    defaults[field] = value
  }
  return defaults
}

function readDefaults(root) {
  try { return cleanDefaults(ini.parse(fs.readFileSync(path.join(root, 'defaults.ini'), 'utf8'))) }
  catch (err) { if (err.code === 'ENOENT') return cleanDefaults(); throw err }
}

function saveDefaults(root, input) {
  const defaults = cleanDefaults(input)
  if (defaults.runner === 'proton' && !defaults.proton) throw new Error('Choose a default Proton version before saving.')
  fs.mkdirSync(root, { recursive: true })
  writeConfigAtomic(path.join(root, 'defaults.ini'), defaults)
  return defaults
}

function scanRunnerVersions(input) {
  const { wineRoot, protonRoot } = cleanDefaults(input)
  const errors = []
  const scan = (directory, runner) => {
    if (!directory) return []
    try {
      const versions = []
      const folders = [directory, ...fs.readdirSync(directory).map(name => path.join(directory, name))]
      for (const folder of folders) {
        const executable = runner === 'wine'
          ? ['bin/wine', 'bin/wine64', 'wine', 'wine64'].map(name => path.join(folder, name)).find(isExecutableFile)
          : path.join(folder, 'proton')
        if (isExecutableFile(executable)) versions.push({ label: path.basename(folder), path: runner === 'wine' ? executable : folder })
      }
      return versions.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
    } catch (err) {
      errors.push(runner + ': ' + err.message)
      return []
    }
  }
  return { wine: scan(wineRoot, 'wine'), proton: scan(protonRoot, 'proton'), errors }
}

function resolveProfile(profile, defaults, { windowsGame = false, hasEmulator = false } = {}) {
  if (profile.runner === 'default') {
    if (!windowsGame || hasEmulator || defaults.runner === 'automatic') return { ...profile, runner: 'automatic' }
    return cleanProfile({ runner: defaults.runner, wine: defaults.wine, proton: defaults.proton })
  }
  return { ...profile, wine: profile.wine || defaults.wine, proton: profile.proton || defaults.proton }
}

// Remember where each managed prefix lives: changing global defaults must
// not silently abandon an existing game's saved Windows environment.
function managedPrefix(root, recordId, runner, prefixRoot) {
  profileFile(root, recordId) // Validate the same local numeric ID.
  const file = path.join(root, 'managed-prefixes', recordId + '-' + runner + '.ini')
  try {
    const saved = cleanProfile({ prefix: ini.parse(fs.readFileSync(file, 'utf8')).prefix }).prefix
    if (!saved) throw new Error('Saved managed prefix is invalid.')
    return saved
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  const legacy = path.join(root, 'prefixes', String(recordId), runner)
  const prefix = fs.existsSync(legacy) ? legacy : path.join(prefixRoot || path.join(root, 'prefixes'), String(recordId), runner)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeConfigAtomic(file, { prefix })
  return prefix
}

function findCommand(name) {
  try {
    return execFileSync('which', [name], {
      encoding: 'utf8', env: sanitizeChildEnv(process.env), timeout: 1500,
    }).trim()
  } catch { return '' }
}

function planProfileLaunch({ profile, root, recordId, execPath, defaults = {}, find = findCommand }) {
  if (!profile || ['default', 'automatic'].includes(profile.runner)) return null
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
    args.unshift(execPath)
    if (profile.runner === 'wine') {
      command = (profile.wine === 'system' ? '' : profile.wine) || find('wine') || find('wine64')
      if (!isExecutableFile(command)) throw new Error('Wine not found. Install Wine or choose its executable in Launch options.')
    } else {
      command = find('umu-run')
      if (!isExecutableFile(command)) throw new Error('umu-run not found. Install umu-launcher to use Proton outside Steam.')
      if (!profile.proton || !isExecutableFile(path.join(profile.proton, 'proton'))) {
        throw new Error('Choose an installed Proton folder containing its proton executable.')
      }
      env.PROTONPATH = profile.proton
    }
    env.WINEPREFIX = profile.prefix || managedPrefix(root, recordId, profile.runner, defaults.prefixRoot)
    if (!profile.prefix) fs.mkdirSync(path.dirname(env.WINEPREFIX), { recursive: true })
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

module.exports = { readProfile, saveProfile, planProfileLaunch, readDefaults, saveDefaults, scanRunnerVersions, resolveProfile }
