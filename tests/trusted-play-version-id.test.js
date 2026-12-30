import { test, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { waitForSchema, closeFixture } from './sqlite-fixture.js'

const dbIndex = require('../electron/db/index')
const { addGame } = require('../electron/db/games')
const { getVersionForRecord } = require('../electron/db/versions')
let tmpDir
beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-exact-play-'))
  dbIndex.initializeDatabase(tmpDir)
  await waitForSchema(dbIndex.db, 'SELECT record_id FROM games LIMIT 1')
})
afterAll(async () => { await closeFixture(dbIndex.db, tmpDir) })

test('blank-label siblings resolve their exact trusted rows with normal path validation', async () => {
  const recordId = await addGame({ title: 'Fixture', creator: 'QA', engine: 'Unknown' })
  const other = await addGame({ title: 'Other fixture', creator: 'QA', engine: 'Unknown' })
  const insert = async (title, name, source, sourceAppId) => {
    const folder = fs.mkdtempSync(path.join(tmpDir, 'build-'))
    const exec = name ? path.join(folder, name) : ''
    if (exec) fs.writeFileSync(exec, 'synthetic fixture')
    const versionId = await new Promise((resolve, reject) => {
      dbIndex.db.run('INSERT INTO versions(record_id, version, game_path, exec_path, source, source_app_id) VALUES (?, NULL, ?, ?, ?, ?)', [title,folder,exec,source,sourceAppId], function(err) {
        if (err) reject(err); else resolve(this.lastID)
      })
    })
    return { versionId, folder, exec }
  }
  const a = await insert(recordId, 'A.exe', 'local', null)
  const b = await insert(recordId, '', 'gog', '234')
  const foreign = await insert(other, 'Foreign.exe', 'local', null)
  expect(await getVersionForRecord(recordId, '', a.versionId)).toMatchObject({version_id:a.versionId, exec_path:a.exec, isInstalled:true})
  expect(await getVersionForRecord(recordId, '', b.versionId)).toMatchObject({version_id:b.versionId, source:'gog', source_app_id:'234', isInstalled:true})
  expect(await getVersionForRecord(recordId, '', foreign.versionId)).toBeNull()
  expect(await getVersionForRecord(recordId, '', 987654)).toBeNull()
  await expect(getVersionForRecord(recordId, '', 'bad')).rejects.toThrow('Invalid version ID')
  fs.rmSync(a.exec)
  expect(await getVersionForRecord(recordId, '', a.versionId)).toMatchObject({isInstalled:false})
})
