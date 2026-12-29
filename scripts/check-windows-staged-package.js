'use strict'

// Runs only on a disposable GitHub-hosted Windows runner, with an ephemeral
// signing key. Real packaged Atlas processes, no real user data or releases.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { spawn, execFileSync } = require('node:child_process')
const { Readable } = require('node:stream')
const sqlite3 = require('sqlite3')
const { stageWindowsRelease } = require('../electron/update/windowsUpdateDownload')
const { scheduleRequest, digest } = require('../electron/update/windowsUpdateRequest')
const { signedManifest } = require('../electron/update/stagedWindowsUpdate')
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

async function main() {
  if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true') throw Error('Only a disposable Windows CI runner is supported')
  const root = fs.realpathSync.native(path.resolve(process.argv[2]))
  const pin = fs.readFileSync(path.join(__dirname, '..', 'build', 'atlas-windows-update-public.pem'))
  const pairs = [
    ['0.9.19', '0.9.20', '0.9.19'], ['0.9.19-nightly.1', '0.9.20-nightly.900', '0.9.19-nightly.1'],
    ['0.9.19', '0.9.20-nightly.900', '0.9.19-nightly.1'], ['0.9.20-nightly.900', '0.9.19', '0.9.18'],
  ]
  for (const [old, next, baseline] of pairs) {
    const testRoot = fs.mkdtempSync(path.join(root, 'test-'))
    const a = path.join(testRoot, 'Atlas A'), b = path.join(testRoot, 'Atlas B'), exe = path.join(a, 'Atlas.exe')
    const initial = path.join(root, old, 'win-unpacked')
    fs.cpSync(initial, a, { recursive: true }); fs.cpSync(initial, b, { recursive: true })
    const bManifest = signedManifest(manifest(root, old), pin, old, channel(old))
    for (const dir of [a, b]) {
      fs.mkdirSync(path.join(dir, 'data')); fs.mkdirSync(path.join(dir, 'launchers'))
      fs.writeFileSync(path.join(dir, 'portable.txt'), 'preserve this marker')
      fs.writeFileSync(path.join(dir, 'launchers', 'keep.txt'), 'preserve this launcher')
      fs.writeFileSync(path.join(dir, 'data', 'config.ini'), '[Interface]\ncheckForAppUpdatesOnStartup=false\n[Extension]\nrpcEnabled=false\n')
      await sql(path.join(dir, 'data', 'data.db'), "CREATE TABLE sentinel(value TEXT); INSERT INTO sentinel VALUES('preserve me');")
    }
    try {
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
      assert.equal(result.ok, true, JSON.stringify(result))
      assert.equal(fs.readFileSync(path.join(staged.workspace, 'probe.ok'), 'utf8'), next)
      const newFiles = signedManifest(manifest(root, next), pin, next, channel(next))
      for (const entry of newFiles.values()) assert.deepEqual(digest(path.join(a, entry.path)), { size: entry.size, sha256: entry.sha256 })
      for (const entry of bManifest.values()) assert.deepEqual(digest(path.join(b, entry.path)), { size: entry.size, sha256: entry.sha256 })
      for (const dir of [a, b]) {
        assert.equal(fs.readFileSync(path.join(dir, 'portable.txt'), 'utf8'), 'preserve this marker')
        assert.equal(fs.readFileSync(path.join(dir, 'launchers', 'keep.txt'), 'utf8'), 'preserve this launcher')
        assert.equal((await sql(path.join(dir, 'data', 'data.db'), 'SELECT value FROM sentinel', true)).value, 'preserve me')
      }
      assert.ok(fs.readdirSync(path.join(a, 'data', 'backups')).some(n => n.endsWith('.7z')))
      console.log('PASS packaged Windows cold backup, helper, probe, and isolated activation:', old, '→', next)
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
      // Verified unique temp root is preserved on cleanup failure for CI logs.
      await fsp.rm(testRoot, { recursive: true, force: true }).catch(console.warn)
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
