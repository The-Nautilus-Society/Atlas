import { test, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { stageWindowsRelease } = require('../electron/update/windowsUpdateDownload')
const { installSelectedRelease,verifyOfficialRelease } = require('../electron/update/releaseSelection')
const {scheduleRequest,readRequest}=require('../electron/update/windowsUpdateRequest')

// Signed disposable packages, no production private keys or user installations.
async function fixture(run, { testOrigin = false, stable = false } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-download-test-')))
  try {
    const install = path.join(root, 'Atlas A'), other = path.join(root, 'Atlas B'), next = path.join(root, 'next')
    const oldFiles = { 'Atlas.exe': 'old', 'resources/app.asar': 'old asar' }
    const newFiles = { 'Atlas.exe': 'new', 'resources/app.asar': 'new asar', 'locales/en.pak': 'new locale' }
    const write = (dir, files) => { for (const [name, content] of Object.entries(files)) {
      const file = path.join(dir, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content)
    } }
    write(install, { ...oldFiles, 'data/data.db': 'private db', 'portable.txt': 'marker' }); write(other, oldFiles); write(next, newFiles)
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
    const oldVersion = testOrigin ? '0.9.19-test.100.1' : '0.9.19-nightly.585', version = stable ? '0.9.99' : '0.9.99-nightly.999'
    const archiveName = `Atlas-${version}-windows-x64.zip`
    const zip = path.join(root, archiveName)
    const exe = path.join(root, process.platform === 'win32' ? '7za.exe' : '7za')
    fs.copyFileSync(require('7zip-bin').path7za, exe); if (process.platform !== 'win32') fs.chmodSync(exe, 0o700)
    const zipResult = spawnSync(exe, ['a', '-tzip', zip, 'Atlas.exe', 'resources/app.asar', 'locales/en.pak'], { cwd: next, encoding: 'utf8' })
    expect(zipResult.status, zipResult.stderr).toBe(0)
    const contents = fs.readFileSync(zip)
    const sha = value => crypto.createHash('sha256').update(value).digest('hex')
    const sign = (v, files, archive, extra = {}) => {
      const bytes = Buffer.from(JSON.stringify({ schema: 2, product: 'Atlas', platform: 'win32', arch: 'x64', version: v, channel: v.includes('-test.') ? 'test' : v.includes('-nightly.') ? 'nightly' : 'stable', archive, ...extra,
        files: Object.entries(files).map(([name, data]) => ({ path: name, size: Buffer.byteLength(data), sha256: sha(data) })) }))
      return { bytes, signature: crypto.sign(null, bytes, privateKey) }
    }
    const current = sign(oldVersion, oldFiles, { name: `Atlas-${oldVersion}-windows-x64.zip`, size: 1, sha256: sha('x') })
    const update = sign(version, newFiles, { name: archiveName, size: contents.length, sha256: sha(contents) }, { activationProtocol: 1, testOriginProtocol: 1 })
    const assets = new Map([[`Atlas-${oldVersion}-windows-x64.zip.staged.json`, current.bytes], [`Atlas-${oldVersion}-windows-x64.zip.staged.sig`, current.signature], [archiveName + '.staged.json', update.bytes], [archiveName + '.staged.sig', update.signature], [archiveName, contents]])
    const fetched = []
    const fetch = async url => {
      const u = new URL(url); fetched.push(u.pathname)
      const data = assets.get(u.pathname.split('/').pop())
      return data ? new Response(data) : new Response('missing', { status: 404 })
    }
    if (testOrigin) {
      fs.writeFileSync(path.join(install, 'data', `.atlas-runtime-${oldVersion}.json`), current.bytes)
      fs.writeFileSync(path.join(install, 'data', `.atlas-runtime-${oldVersion}.sig`), current.signature)
    }
    await run({ install, other, root, version, current, oldVersion, archiveName, assets, contents, fetched, update, sign, newFiles,
      options: { installExe: path.join(install, 'Atlas.exe'), currentVersion: oldVersion, nextVersion: version, nextChannel: stable ? 'stable' : 'nightly', baseline: testOrigin ? version : oldVersion, publicKey,
        ...(testOrigin ? { cacheDir: path.join(install, 'data') } : {}),
        repoUrl: 'https://github.com/fixture/Atlas', fetch, scratchDir: root } })
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
}

test('jumps across version gaps by authenticating exact old and new releases, staging without touching either installation', async () => fixture(async f => {
  const result = await stageWindowsRelease(f.options)
  expect(fs.readFileSync(path.join(result.workspace, 'payload', 'Atlas.exe'), 'utf8')).toBe('new')
  expect(fs.readFileSync(path.join(f.install, 'Atlas.exe'), 'utf8')).toBe('old')
  expect(fs.readFileSync(path.join(f.install, 'data', 'data.db'), 'utf8')).toBe('private db')
  expect(fs.readFileSync(path.join(f.other, 'Atlas.exe'), 'utf8')).toBe('old')
  expect(f.fetched.some(p => p.includes('nightly.586'))).toBe(false)
}))

test('rejects invalid signature before downloading the archive; tampered archive before extraction; stale baseline', async () => fixture(async f => {
  f.assets.set(f.archiveName + '.staged.sig', Buffer.alloc(64))
  await expect(stageWindowsRelease(f.options)).rejects.toThrow(/signature/i)
  expect(f.fetched.some(p => p.endsWith('/' + f.archiveName))).toBe(false)
  f.assets.set(f.archiveName + '.staged.sig', f.update.signature)
  const bad = Buffer.from(f.contents); bad[0] ^= 1; f.assets.set(f.archiveName, bad)
  await expect(stageWindowsRelease(f.options)).rejects.toThrow(/signed manifest/i)
  await expect(stageWindowsRelease({ ...f.options, baseline: f.version })).rejects.toThrow(/newer/i)
  expect(fs.readdirSync(f.install).some(n => n.startsWith('.atlas-update-'))).toBe(false)
}))

// A manual bridge can remain installed for hundreds of nightly releases. Once
// its signed inventory is cached, deleting the old release cannot prevent a
// direct update to a later signed version.
test('uses the verified installed manifest when the original release disappeared', async () => fixture(async f => {
  const options = { ...f.options, cacheDir: path.join(f.install, 'data') }
  await stageWindowsRelease(options)
  for (const key of [...f.assets.keys()]) if (key.includes(f.options.currentVersion)) f.assets.delete(key)
  f.fetched.length = 0
  const result = await stageWindowsRelease(options)
  expect(result.version).toBe(f.version)
  expect(f.fetched.some(url => url.includes(f.options.currentVersion))).toBe(false)
}))

test.each([true, false])('verified test origin exits directly to official target, stable=%s', async stable => fixture(async f => {
  const result = await stageWindowsRelease(f.options)
  expect(result.version).toBe(f.version)
  expect(f.fetched.some(url => url.includes(f.oldVersion))).toBe(false)
  expect(fs.readFileSync(path.join(f.install, 'Atlas.exe'), 'utf8')).toBe('old')
}, { testOrigin: true, stable }))

test('test origin requires local signed inventory, compatible official target, and never accepts test as target', async () => fixture(async f => {
  const currentFile = path.join(f.install, 'data', `.atlas-runtime-${f.oldVersion}.sig`)
  fs.writeFileSync(currentFile, Buffer.alloc(64))
  await expect(stageWindowsRelease(f.options)).rejects.toThrow(/authenticated test-build inventory/)
  expect(f.fetched).toEqual([])
  fs.writeFileSync(currentFile, f.current.signature)
  const legacy = f.sign(f.version, f.newFiles, { name: f.archiveName, size: f.contents.length,
    sha256: crypto.createHash('sha256').update(f.contents).digest('hex') }, { activationProtocol: 1 })
  f.assets.set(f.archiveName + '.staged.json', legacy.bytes)
  f.assets.set(f.archiveName + '.staged.sig', legacy.signature)
  await expect(stageWindowsRelease(f.options)).rejects.toThrow(/predates verified test-build migration/)
  expect(f.fetched.some(url => url.endsWith('/' + f.archiveName))).toBe(false)
  await expect(stageWindowsRelease({ ...f.options, nextVersion: '0.9.100-test.200.1', nextChannel: 'test' })).rejects.toThrow()
  expect(fs.readdirSync(f.install).some(name => name.startsWith('.atlas-update-'))).toBe(false)
}, { testOrigin: true }))

test('selected signed version stages and schedules exactly that version, not an offered newer release',async()=>fixture(async f=>{
  const o=f.options
  const context={supported:true,currentVersion:o.currentVersion,branch:o.nextChannel,baseline:o.baseline}
  const metadata={tag_name:'v'+f.version,draft:false,prerelease:true,published_at:'2027-01-01T00:00:00Z',
    assets:[f.archiveName,f.archiveName+'.staged.json',f.archiveName+'.staged.sig'].map(name=>({name,state:'uploaded',size:f.assets.get(name).length}))}
  const input={context,version:f.version,isCurrent:()=>true,
    verify:(version,branch)=>verifyOfficialRelease({repoUrl:o.repoUrl,version,branch,fetch:async()=>new Response(JSON.stringify(metadata))}),
    confirm:async version=>version===f.version,
    stage:(version,branch,baseline)=>stageWindowsRelease({...o,nextVersion:version,nextChannel:branch,baseline,requireActivationProtocol:true}),
    activate:async(staged,baseline)=>{
      scheduleRequest({install:f.install,workspace:staged.workspace,currentVersion:o.currentVersion,nextVersion:staged.version,baseline,key:o.publicKey})
      return {success:true}
    }
  }
  // A validly signed manifest for the wrong platform must still stop.
  const incompatible=f.sign(f.version,f.newFiles,{name:f.archiveName,size:f.contents.length,
    sha256:crypto.createHash('sha256').update(f.contents).digest('hex')},{platform:'linux',activationProtocol:1})
  f.assets.set(f.archiveName+'.staged.json',incompatible.bytes)
  f.assets.set(f.archiveName+'.staged.sig',incompatible.signature)
  expect(await installSelectedRelease(input)).toMatchObject({success:false,error:expect.stringMatching(/does not match/)})
  expect(readRequest(f.install,o.publicKey)).toBeNull()
  f.assets.set(f.archiveName+'.staged.json',f.update.bytes)
  f.assets.set(f.archiveName+'.staged.sig',Buffer.alloc(64))
  expect(await installSelectedRelease(input)).toMatchObject({success:false,error:expect.stringMatching(/signature/i)})
  expect(readRequest(f.install,o.publicKey)).toBeNull()
  f.assets.set(f.archiveName+'.staged.sig',f.update.signature)
  expect(await installSelectedRelease(input)).toEqual({success:true})
  expect(readRequest(f.install,o.publicKey).state.nextVersion).toBe(f.version)
  expect(f.fetched.some(url=>url.includes('nightly.1000'))).toBe(false)
  expect(fs.readFileSync(path.join(f.install,'data/data.db'),'utf8')).toBe('private db')
  expect(fs.readFileSync(path.join(f.other,'Atlas.exe'),'utf8')).toBe('old')
}))


test('rejected exact stages delete only their own unchanged, unscheduled workspace', async () => fixture(async f => {
  const o=f.options, context={supported:true,currentVersion:o.currentVersion,branch:o.nextChannel,baseline:o.baseline}
  const unrelated=path.join(f.install,'.atlas-update-unrelated')
  fs.mkdirSync(unrelated)
  fs.writeFileSync(path.join(unrelated,'keep'),'unrelated')
  const pending=path.join(f.install,'.atlas-update-pending.json')
  let staged, stageCalls=0
  const input={context,version:f.version,isCurrent:()=>true,verify:async()=>{},confirm:async()=>true,
    stage:async()=>{stageCalls++;staged=await stageWindowsRelease(o);return staged},
    activate:async()=>({success:false,error:'busy'})}
  const workspaceNames=()=>fs.readdirSync(f.install).filter(n=>n.startsWith('.atlas-update-'))
  let preflightCalls=0
  const preflight=()=>{if(++preflightCalls===2)throw Error('maintenance busy')}
  expect(await installSelectedRelease({...input,preflight})).toMatchObject({success:false,error:'maintenance busy'})
  expect(stageCalls).toBe(0)
  expect(await installSelectedRelease(input)).toMatchObject({success:false,error:'busy'})
  expect(workspaceNames()).toEqual([path.basename(unrelated)])
  expect(await installSelectedRelease({...input,activate:async()=>{throw Error('activation failed')}})).toMatchObject({success:false,error:'activation failed'})
  expect(workspaceNames()).toEqual([path.basename(unrelated)])
  expect(await installSelectedRelease({...input,isCurrent:()=>!staged||!fs.existsSync(staged.workspace)})).toMatchObject({success:false,error:expect.stringContaining('changed')})
  expect(workspaceNames()).toEqual([path.basename(unrelated)])
  // Unexpected content or a pending marker is never deleted, including a
  // failure after the request was successfully scheduled.
  await installSelectedRelease({...input,activate:async()=>{fs.writeFileSync(path.join(staged.workspace,'rollback','keep'),'backup');return {success:false}}})
  expect(fs.readFileSync(path.join(staged.workspace,'rollback','keep'),'utf8')).toBe('backup')
  await installSelectedRelease({...input,activate:async()=>{
    const payload=path.join(staged.workspace,'payload')
    fs.renameSync(payload,path.join(f.root,'preserved-payload'))
    fs.symlinkSync(f.other,payload,'junction')
    return {success:false}
  }})
  expect(fs.lstatSync(path.join(staged.workspace,'payload')).isSymbolicLink()).toBe(true)
  expect(fs.readFileSync(path.join(f.other,'Atlas.exe'),'utf8')).toBe('old')
  await installSelectedRelease({...input,activate:async()=>{
    fs.writeFileSync(path.join(staged.workspace,'payload','Atlas.exe'),'modified')
    return {success:false}
  }})
  expect(fs.readFileSync(path.join(staged.workspace,'payload','Atlas.exe'),'utf8')).toBe('modified')
  await installSelectedRelease({...input,activate:async()=>({success:true})})
  expect(fs.existsSync(staged.workspace)).toBe(true)
  await installSelectedRelease({...input,activate:async()=>{
    scheduleRequest({install:f.install,workspace:staged.workspace,currentVersion:o.currentVersion,nextVersion:staged.version,baseline:o.baseline,key:o.publicKey})
    throw Error('restart failed')
  }})
  expect(fs.existsSync(pending)).toBe(true)
  expect(readRequest(f.install,o.publicKey).workspace).toBe(staged.workspace)
  expect(fs.existsSync(staged.workspace)).toBe(true)
  expect(fs.readFileSync(path.join(unrelated,'keep'),'utf8')).toBe('unrelated')
  expect(fs.readFileSync(path.join(f.install,'data','data.db'),'utf8')).toBe('private db')
  expect(fs.readFileSync(path.join(f.other,'Atlas.exe'),'utf8')).toBe('old')
}))
