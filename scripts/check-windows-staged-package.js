'use strict'

// Runs only on a disposable GitHub-hosted Windows runner, with an ephemeral
// signing key. Real packaged Atlas processes, no real user data or releases.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { spawn, spawnSync, execFileSync } = require('node:child_process')
const { Readable } = require('node:stream')
const sqlite3 = require('sqlite3')
const { stageWindowsRelease } = require('../electron/update/windowsUpdateDownload')
const { scheduleRequest, digest, transition } = require('../electron/update/windowsUpdateRequest')
const { signedManifest } = require('../electron/update/stagedWindowsUpdate')
const { createLibraryBackup } = require('../electron/backup/libraryBackup')
const { prepareHelper } = require('../electron/update/windowsUpdateHelper')
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const channel = version => version.includes('-nightly.') ? 'nightly' : 'stable'

function sql(file, statement, query = false) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, error => {
      if (error) return reject(error)
      const done = (err, row) => db.close(closeError => err || closeError ? reject(err || closeError) : resolve(row))
      if (query) db.get(statement, done); else db.exec(statement, done)
    })
  })
}

// Only processes with an exact executable path under the temporary test root
// are ever stopped. No broad taskkill/kill-by-name even on a disposable VM.
function stopFixture(executable) {
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$p=$env:ATLAS_FIXTURE_EXE; Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath -ieq $p } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }'],
  { env: { ...process.env, ATLAS_FIXTURE_EXE: executable }, windowsHide: true, stdio: 'ignore' })
}

async function poll(file, limit = 180000) {
  const until = Date.now() + limit
  while (Date.now() < until) {
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8')
    await pause(250)
  }
  throw Error('Timed out waiting for ' + file)
}

function manifest(root, version) {
  const archive = path.join(root, version, `Atlas-${version}-windows-x64.zip`)
  return { bytes: fs.readFileSync(archive + '.staged.json'), signature: fs.readFileSync(archive + '.staged.sig') }
}

// #561: exercise the real registry identifiers on an ephemeral GitHub
// Windows VM only. Signed activation must never consult or retarget NSIS.
const INSTALL_GUID = 'f959af4d-0d11-55fc-bf4d-c3e3a1b4f967'
const registrationKeys = hive => [
  hive + '\\Software\\' + INSTALL_GUID,
  hive + '\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + INSTALL_GUID,
]
function queryRegistration(key) {
  const result = spawnSync('reg.exe', ['query', key, '/reg:64'], { encoding: 'utf8', windowsHide: true })
  if (result.error) throw result.error
  if (result.status === 1 && /unable to find|cannot find/i.test(result.stderr || '')) return null
  if (result.status !== 0) throw Error('Registry fixture query failed: ' + result.stderr)
  return result.stdout
}
function emptyRegistration() {
  for (const hive of ['HKLM', 'HKCU']) {
    for (const key of registrationKeys(hive)) assert.equal(queryRegistration(key), null, 'Unexpected pre-existing Atlas registration')
  }
}
// Create only the exact disposable keys that were verified absent. This is
// fixture state, not an actual installation or a user's registry.
function seedRegistration(registeredPath, version, created) {
  emptyRegistration()
  const [installKey, uninstallKey] = registrationKeys('HKLM')
  const fields = [
    [installKey, 'InstallLocation', registeredPath],
    [uninstallKey, 'InstallLocation', registeredPath],
    [uninstallKey, 'DisplayName', 'Atlas disposable fixture'],
    [uninstallKey, 'DisplayVersion', version],
    [uninstallKey, 'UninstallString', '"' + path.join(registeredPath, 'Uninstall Atlas.exe') + '"'],
    [uninstallKey, 'QuietUninstallString', '"' + path.join(registeredPath, 'Uninstall Atlas.exe') + '" /S'],
  ]
  for (const [key, name, value] of fields) {
    execFileSync('reg.exe', ['add', key, '/v', name, '/t', 'REG_SZ', '/d', value, '/f', '/reg:64'], { windowsHide: true, stdio: 'ignore' })
    if (!created.includes(key)) created.push(key)
  }
  return created.map(queryRegistration)
}

async function main() {
  if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') throw Error('Only a disposable GitHub-hosted Windows CI runner is supported')
  emptyRegistration()
  const root = fs.realpathSync.native(path.resolve(process.argv[2]))
  const pin = fs.readFileSync(path.join(__dirname, '..', 'build', 'atlas-windows-update-public.pem'))
  // Exercise the packaged ASAR path, not just the source-tree dynamic import.
  // A cold splash must resolve the saved theme and packaged logo without a
  // normal renderer or access to a real user's configuration.
  const packaged = path.join(root, '0.9.19', 'win-unpacked')
  const maintenanceModule = path.join(packaged, 'resources', 'app.asar', 'electron', 'ui', 'maintenanceWindows.js')
  const splash = execFileSync(path.join(packaged, 'Atlas.exe'), ['-e',
    "const m=require(process.argv[1]); m.maintenanceTheme({Appearance:{customTheme:JSON.stringify({colors:{primary:'#123456',progressForeground:'#abcdef'}})}}).then(t=>{const h=m.bootProgressHtml(t,'Test'); if(t.colors.primary!=='#123456'||t.colors.progressForeground!=='#abcdef'||!h.includes('data:image/png;base64,'))throw Error('Packaged splash theme/logo missing'); console.log('PASS packaged maintenance theme and logo')}).catch(e=>{console.error(e);process.exitCode=1})",
    maintenanceModule], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', windowsHide: true, timeout: 30000 })
  assert.ok(splash.includes('PASS packaged maintenance theme and logo'), splash)
  console.log(splash.trim())
  const pairs = [
    ['0.9.19', '0.9.20', '0.9.19', true, 'peer'],
    ['0.9.19-nightly.1', '0.9.20-nightly.900', '0.9.19-nightly.1', true, 'target'],
    ['0.9.19', '0.9.20-nightly.900', '0.9.20-nightly.900', true, 'moved'],
    ['0.9.20-nightly.900', '0.9.19', '0.9.19'],
    ['0.9.19', '0.9.21', '0.9.19', false],
  ]
  for (const [old, next, baseline, shouldSucceed = true, registration] of pairs) {
    const testRoot = fs.mkdtempSync(path.join(root, 'test-'))
    const a = path.join(testRoot, 'Atlas A'), b = path.join(testRoot, 'Atlas B'), exe = path.join(a, 'Atlas.exe')
    const initial = path.join(root, old, 'win-unpacked')
    fs.cpSync(initial, a, { recursive: true }); fs.cpSync(initial, b, { recursive: true })
    const bManifest = signedManifest(manifest(root, old), pin, old, channel(old))
    const originalRegisteredPath = registration === 'peer' ? b : registration === 'target' ? a : path.join(testRoot, 'Moved-away-install')
    const created = []
    let registryBefore
    for (const dir of [a, b]) {
      fs.mkdirSync(path.join(dir, 'data')); fs.mkdirSync(path.join(dir, 'launchers'))
      if (!registration || dir !== originalRegisteredPath) fs.writeFileSync(path.join(dir, 'portable.txt'), 'preserve this marker')
      fs.writeFileSync(path.join(dir, 'harmless-fixture.txt'), 'preserve non-runtime file')
      fs.writeFileSync(path.join(dir, 'launchers', 'keep.txt'), 'preserve this launcher')
      fs.writeFileSync(path.join(dir, 'data', 'config.ini'), '[Interface]\ncheckForAppUpdatesOnStartup=false\n[Extension]\nrpcEnabled=false\n')
      await sql(path.join(dir, 'data', 'data.db'), "CREATE TABLE sentinel(value TEXT); INSERT INTO sentinel VALUES('preserve me');")
    }
    try {
      if (registration) registryBefore = seedRegistration(originalRegisteredPath, old, created)
      const fetch = async url => {
        const name = new URL(url).pathname.split('/').pop()
        const version = new URL(url).pathname.split('/').at(-2).slice(1)
        const file = path.join(root, version, name)
        return new Response(Readable.toWeb(fs.createReadStream(file)))
      }
      const staged = await stageWindowsRelease({ installExe: exe, currentVersion: old, nextVersion: next, nextChannel: channel(next), baseline, publicKey: pin,
        repoUrl: 'https://github.com/fixture/Atlas', fetch, scratchDir: testRoot, requireActivationProtocol: true })
      scheduleRequest({ install: a, workspace: staged.workspace, currentVersion: old, nextVersion: next, baseline, key: pin })
      const child = spawn(exe, [], { cwd: a, detached: true, stdio: 'ignore', windowsHide: true }); child.unref()
      const result = JSON.parse(await poll(path.join(staged.workspace, 'result.json')))
      assert.equal(result.ok, shouldSucceed, JSON.stringify(result))
      if (shouldSucceed) {
        assert.equal(fs.readFileSync(path.join(staged.workspace, 'probe.ok'), 'utf8'), next)
        assert.equal(await poll(path.join(staged.workspace, 'normal.ok')), next)
      } else {
        assert.match(result.error, /cold launch probe/)
        assert.equal(fs.existsSync(path.join(staged.workspace, 'probe.ok')), false)
      }
      for (let i = 0; fs.existsSync(path.join(a, '.atlas-update-pending.json')) && i < 40; i++) await pause(100)
      assert.equal(fs.existsSync(path.join(a, '.atlas-update-pending.json')), false)
      const installed = shouldSucceed ? next : old
      const newFiles = signedManifest(manifest(root, installed), pin, installed, channel(installed))
      for (const entry of newFiles.values()) assert.deepEqual(digest(path.join(a, entry.path)), { size: entry.size, sha256: entry.sha256 })
      for (const entry of bManifest.values()) assert.deepEqual(digest(path.join(b, entry.path)), { size: entry.size, sha256: entry.sha256 })
      for (const dir of [a, b]) {
        if (!registration || dir !== originalRegisteredPath) assert.equal(fs.readFileSync(path.join(dir, 'portable.txt'), 'utf8'), 'preserve this marker')
        else assert.equal(fs.existsSync(path.join(dir, 'portable.txt')), false)
        assert.equal(fs.readFileSync(path.join(dir, 'harmless-fixture.txt'), 'utf8'), 'preserve non-runtime file')
        assert.equal(fs.readFileSync(path.join(dir, 'launchers', 'keep.txt'), 'utf8'), 'preserve this launcher')
        assert.equal((await sql(path.join(dir, 'data', 'data.db'), 'SELECT value FROM sentinel', true)).value, 'preserve me')
      }
      assert.ok(fs.readdirSync(path.join(a, 'data', 'backups')).some(n => n.endsWith('.7z')))
      if (registration) {
        assert.deepEqual(created.map(queryRegistration), registryBefore, 'NSIS registration changed during signed runtime update')
        for (const key of registrationKeys('HKCU')) assert.equal(queryRegistration(key), null)
        if (registration === 'moved') assert.equal(fs.existsSync(originalRegisteredPath), false)
        console.log('PASS #561 registered/moved isolation:', registration, '— registry, both runtime and sentinel checks')
      }
      console.log(shouldSucceed ? 'PASS packaged Windows cold backup, helper, probe and healthy startup:' : 'PASS failed-probe rollback:', old, '→', next)
    } catch (error) {
      for (const name of fs.readdirSync(a).filter(n => n.startsWith('.atlas-update-'))) {
        const dir = path.join(a, name)
        for (const file of ['helper-error.txt', 'result.json', 'helper.ready']) {
          try { console.error(file, fs.readFileSync(path.join(dir, file), 'utf8')) } catch { /* absent */ }
        }
      }
      throw error
    } finally {
      stopFixture(exe)
      const workspaces = fs.readdirSync(a).filter(n => /^\.atlas-update-[A-Za-z0-9]+$/.test(n))
      for (const name of workspaces) stopFixture(path.join(a, name, 'helper', 'Atlas.exe'))
      await pause(1000)
      for (const key of created.reverse()) {
        execFileSync('reg.exe', ['delete', key, '/f', '/reg:64'], { windowsHide: true, stdio: 'ignore' })
      }
      // Verified unique temp root is preserved on cleanup failure for CI logs.
      await fsp.rm(testRoot, { recursive: true, force: true }).catch(console.warn)
    }
  }
  // Simulate a power interruption after the first real runtime rename. The
  // installed EXE is absent, so only the retained independent helper can
  // recover it; invoke that actual packaged Windows helper, not a Node stub.
  const root2 = fs.mkdtempSync(path.join(root, 'interrupt-'))
  const a = path.join(root2, 'Atlas A'), b = path.join(root2, 'Atlas B'), exe = path.join(a, 'Atlas.exe')
  const old = '0.9.19', next = '0.9.20'
  fs.cpSync(path.join(root, old, 'win-unpacked'), a, { recursive: true }); fs.cpSync(path.join(root, old, 'win-unpacked'), b, { recursive: true })
  fs.mkdirSync(path.join(a, 'data')); fs.mkdirSync(path.join(b, 'data'))
  for (const dir of [a, b]) fs.writeFileSync(path.join(dir, 'data', 'config.ini'), '[Interface]\ncheckForAppUpdatesOnStartup=false\n[Extension]\nrpcEnabled=false\n')
  await sql(path.join(a, 'data', 'data.db'), "CREATE TABLE sentinel(value TEXT); INSERT INTO sentinel VALUES('recover me');")
  await sql(path.join(b, 'data', 'data.db'), "CREATE TABLE sentinel(value TEXT); INSERT INTO sentinel VALUES('other library');")
  let helperExe
  try {
    const fetch = async url => {
      const u = new URL(url), parts = u.pathname.split('/'), version = parts.at(-2).slice(1)
      return new Response(Readable.toWeb(fs.createReadStream(path.join(root, version, parts.at(-1)))))
    }
    const staged = await stageWindowsRelease({ installExe: exe, currentVersion: old, nextVersion: next, nextChannel: 'stable', baseline: old, publicKey: pin,
      repoUrl: 'https://github.com/fixture/Atlas', fetch, scratchDir: root2, requireActivationProtocol: true })
    const request = scheduleRequest({ install: a, workspace: staged.workspace, currentVersion: old, nextVersion: next, baseline: old, key: pin })
    const backup = await createLibraryBackup({ dataDir: path.join(a, 'data'), version: old, assertExclusive: () => true })
    const helper = prepareHelper(request, pin, backup)
    helperExe = path.join(helper, 'Atlas.exe')
    const departed = spawn(process.execPath, ['-e', 'process.exit(0)'], { windowsHide: true, stdio: 'ignore' })
    await new Promise((resolve, reject) => { departed.once('error', reject); departed.once('close', resolve) })
    transition(request, { parentPid: departed.pid })
    fs.writeFileSync(path.join(staged.workspace, 'activation.started'), '')
    fs.renameSync(exe, path.join(staged.workspace, 'rollback', 'Atlas.exe'))
    const child = spawn(helperExe, [path.join(helper, 'windowsUpdateHelper.js'), '--recover'], { cwd: helper, detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }); child.unref()
    const recovery = JSON.parse(await poll(path.join(staged.workspace, 'recovery-result.json')))
    assert.equal(recovery.recovered, old)
    for (const entry of signedManifest(manifest(root, old), pin, old, 'stable').values()) {
      assert.deepEqual(digest(path.join(a, entry.path)), { size: entry.size, sha256: entry.sha256 })
      assert.deepEqual(digest(path.join(b, entry.path)), { size: entry.size, sha256: entry.sha256 })
    }
    assert.equal((await sql(path.join(a, 'data', 'data.db'), 'SELECT value FROM sentinel', true)).value, 'recover me')
    assert.equal((await sql(path.join(b, 'data', 'data.db'), 'SELECT value FROM sentinel', true)).value, 'other library')
    console.log('PASS native recovery with installed Atlas.exe temporarily absent')
  } finally { stopFixture(exe); if (helperExe) stopFixture(helperExe); await pause(1000); await fsp.rm(root2, { recursive: true, force: true }).catch(console.warn) }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
