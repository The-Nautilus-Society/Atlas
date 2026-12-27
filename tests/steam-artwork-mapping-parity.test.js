import { test, expect, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { waitForSchema, closeFixture } from './sqlite-fixture.js'

const dbIndex = require('../electron/db/index')
const { getRemotePreviewUrls, getAllDownloadableAssetUrlsForRecord, getSteamMovieThumbnails } = require('../electron/db/media')
const axios = require('axios')

test('Steam artwork keeps corrected, scalar, array and version linkage policies in each query', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-steam-artwork-'))
  const network = vi.spyOn(axios, 'get').mockResolvedValue({ data: {} })
  const run = (sql, params = []) => new Promise((resolve, reject) => {
    dbIndex.db.run(sql, params, err => err ? reject(err) : resolve())
  })
  const screenshot = id => `https://steam.test/${id}.jpg`
  const movie = id => `https://steam.test/${id}.mp4`
  const sorted = (ids, fn) => ids.map(fn).sort()
  const screenshots = async options => (await getRemotePreviewUrls(1, options)).filter(url => url.endsWith('.jpg')).sort()
  const movies = async options => (await getRemotePreviewUrls(1, options)).filter(url => url.endsWith('.mp4')).sort()
  const downloadScreens = async () => (await getAllDownloadableAssetUrlsForRecord(1))
    .filter(entry => entry.assetType === 'steam_screenshot').map(entry => entry.url).sort()
  const trailers = async appId => (await getSteamMovieThumbnails(1, appId)).map(entry => entry.url).sort()
  try {
    dbIndex.initializeDatabase(dir)
    await waitForSchema(dbIndex.db, 'SELECT steam_id FROM steam_screens LIMIT 0')
    await run("INSERT INTO games (record_id,title,creator) VALUES (1,'Disposable','QA')")
    await run('INSERT INTO atlas_data (atlas_id, external_ids) VALUES (1, ?)', ['{"steam_appid": "101", "steam_id":"107", "steam_appids":["102"]}'])
    await run('INSERT INTO atlas_mappings (record_id, atlas_id) VALUES (1, 1)')
    for (const id of [101, 102, 103, 104, 105, 107, 300]) {
      await run('INSERT INTO steam_data (steam_id, atlas_id) VALUES (?, ?)', [id, id === 105 ? 1 : null])
      await run('INSERT INTO steam_screens (steam_id, screen_url) VALUES (?, ?)', [id, screenshot(id)])
      await run('INSERT INTO steam_movies (steam_id, movie_url, thumbnail) VALUES (?, ?, ?)', [id, movie(id), screenshot(id)])
    }
    await run("INSERT INTO versions (record_id, version, source, source_app_id) VALUES (1, 'Season 3', 'steam', '103')")
    const catalog = [101, 102, 103, 105, 107]
    expect(await screenshots()).toEqual(sorted(catalog, screenshot))
    expect(await downloadScreens()).toEqual(sorted(catalog, screenshot))
    expect(await movies()).toEqual(sorted(catalog, movie))
    expect(await trailers()).toEqual(sorted(catalog, movie))

    await run('INSERT INTO steam_mappings (record_id, steam_id) VALUES (1, 300)')
    expect(await screenshots()).toEqual(sorted([103, 300], screenshot))
    expect(await screenshots({ includeCatalogSeasons: true })).toEqual(sorted([103, 105, 300], screenshot))
    expect(await downloadScreens()).toEqual(sorted([103, 300], screenshot))
    // Existing movies intentionally aggregate more broadly than screenshots.
    expect(await movies()).toEqual(sorted([...catalog, 300], movie))
    expect(await trailers()).toEqual(sorted([...catalog, 300], movie))
    expect(await screenshots({ sourceAppId: 103 })).toEqual([screenshot(103)])
    expect(await trailers(103)).toEqual([movie(103)])
    expect(network).toHaveBeenCalledTimes(2)
  } finally {
    network.mockRestore()
    await closeFixture(dbIndex.db, dir)
  }
})
