// Phase 1 (#301): cross-representation preview dedupe.
//
// The same picture can arrive as a downloaded disk file (keyed by its stored
// remote_url) and as a remote URL with a rotated ?t= cache-buster, a swapped
// CDN host, or a different source host (devs re-upload identical files to
// Steam and F95 — same embedded hash). getPreviews must list it once, with
// the disk file winning.
import { describe, it, expect, vi } from 'vitest'
const fs = require('fs')
const os = require('os')
const path = require('path')

const dbIndex = require('../electron/db/index.js')
const { getPreviews, getBrowsePreviewUrls, getRemotePreviewUrls, getRemoteBannerUrl, getAllDownloadableAssetUrlsForRecord, getSteamMovieThumbnails } = require('../electron/db/media.js')

const freshDataDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-preview-dedupe-'))

const openFreshDatabase = async () => {
  const dataDir = freshDataDir()
  dbIndex.initializeDatabase(dataDir)
  return new Promise((resolve, reject) => {
    dbIndex.db.get('PRAGMA table_info(previews)', (err, rows) => {
      if (err) reject(err)
      else resolve({ dataDir, rows: rows || [] })
    })
  })
}

const run = (sql, params = []) => new Promise((resolve, reject) => {
  dbIndex.db.run(sql, params, (err) => (err ? reject(err) : resolve()))
})

const saveFile = (dataDir, relPath) => {
  const full = path.join(dataDir, relPath)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, 'fake-image-bytes')
}

const insertGame = async (recordId = 1) => {
  await run(`INSERT OR REPLACE INTO games (record_id, title, creator, engine) VALUES (?, ?, ?, ?)`, [recordId, 'Test Game', 'TestCreator', 'TestEngine'])
  await run(`INSERT OR IGNORE INTO atlas_mappings (record_id, atlas_id) VALUES (?, 1)`, [recordId])
}

const linkSteam = async (recordId = 1, appid = 100) => {
  await run(`INSERT OR IGNORE INTO steam_mappings (record_id, steam_id) VALUES (?, ?)`, [recordId, appid])
  await run(`INSERT OR IGNORE INTO steam_data (steam_id) VALUES (?)`, [appid])
}

const addSteamScreen = async (appid, url) => {
  await run(`INSERT OR IGNORE INTO steam_screens (steam_id, screen_url) VALUES (?, ?)`, [appid, url])
}

const linkF95Screen = async (url) => {
  await run(`INSERT OR IGNORE INTO f95_zone_data (f95_id, atlas_id) VALUES (1, 1)`)
  await run(`INSERT INTO f95_zone_screens (f95_id, screen_url) VALUES (?, ?)`, [1, url])
}

const saveDownload = async (recordId, relPath, remoteUrl, dataDir) => {
  saveFile(dataDir, relPath)
  await run(`INSERT OR REPLACE INTO previews (record_id, path, remote_url, is_custom) VALUES (?, ?, ?, 0)`, [recordId, relPath, remoteUrl])
}

const HASH = '1c9404709062641ab14d795cf3c627cedf83a8f7'
const steamUrl = (t) => `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/100/ss_${HASH}.1920x1080.jpg?t=${t}`
const F95_TWIN = `https://attachments.f95zone.to/2023/07/2779350_ss_${HASH}.1920x1080.jpg`
const F95_OTHER = 'https://attachments.f95zone.to/2023/07/2779390_brianna_3_8.png'

describe('preview cross-representation dedupe (#301)', () => {
  it('rotated ?t= collapses to the downloaded file', async () => {
    const { dataDir } = await openFreshDatabase()
    await insertGame(1)
    await linkSteam(1, 100)
    await addSteamScreen(100, steamUrl(222))
    await saveDownload(1, 'data/images/1/s.webp', steamUrl(111), dataDir)

    const urls = await getPreviews(1, dataDir, false, { mode: 'stream' })

    expect(urls).toHaveLength(1)
    expect(urls[0]).toMatch(/data\/images\/1\/s\.webp$/)
  })

  it('shared-hash F95 twin collapses to the downloaded file', async () => {
    const { dataDir } = await openFreshDatabase()
    await insertGame(1)
    await linkF95Screen(F95_TWIN)
    await saveDownload(1, 'data/images/1/s.webp', steamUrl(111), dataDir)

    const urls = await getPreviews(1, dataDir, false, { mode: 'stream' })

    expect(urls).toHaveLength(1)
    expect(urls[0]).toMatch(/data\/images\/1\/s\.webp$/)
  })

  it('distinct pictures are all kept (no over-dedupe)', async () => {
    const { dataDir } = await openFreshDatabase()
    await insertGame(1)
    await linkF95Screen(F95_OTHER)
    await saveDownload(1, 'data/images/1/s.webp', steamUrl(111), dataDir)

    const urls = await getPreviews(1, dataDir, false, { mode: 'stream' })

    expect(urls).toHaveLength(2)
    expect(urls[0]).toMatch(/data\/images\/1\/s\.webp$/)
    expect(urls).toContain(F95_OTHER)
  })

  it('remote-only ?t= variants collapse to one', async () => {
    const { dataDir } = await openFreshDatabase()
    await insertGame(1)
    await linkSteam(1, 100)
    await addSteamScreen(100, steamUrl(111))
    await addSteamScreen(100, steamUrl(222))

    const urls = await getPreviews(1, dataDir, false, { mode: 'stream' })

    expect(urls).toHaveLength(1)
  })
})

describe('cold Steam season previews (#222)', () => {
  it('resolves uncached catalog seasons for refresh and includes their screenshots once fetched', async () => {
    await openFreshDatabase()
    await insertGame(1)
    await linkSteam(1, 100)
    await run('INSERT INTO atlas_data (atlas_id, external_ids) VALUES (1, ?)', [
      JSON.stringify({ steam_appid: '100', steam_appids: [100, 200] }),
    ])
    const { getSteamPreviewAppIds } = require('../electron/db/steam.js')
    expect(await getSteamPreviewAppIds(1)).toEqual([100, 200])
    await run('INSERT INTO steam_data (steam_id) VALUES (200)')
    await addSteamScreen(200, 'https://steam.test/season2.jpg')
    expect(await getRemotePreviewUrls(1)).toContain('https://steam.test/season2.jpg')
    await run('UPDATE steam_mappings SET steam_id = 300 WHERE record_id = 1')
    expect(await getSteamPreviewAppIds(1)).toEqual([300])
    expect(await getRemotePreviewUrls(1)).not.toContain('https://steam.test/season2.jpg')
  })
})

describe('preview season scoping (#301)', () => {
  const S1 = 101
  const S2 = 102
  const S1_HASH = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const S2_HASH = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  const s1Url = (t) => `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${S1}/ss_${S1_HASH}.1920x1080.jpg?t=${t}`
  const s2Url = (t) => `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${S2}/ss_${S2_HASH}.1920x1080.jpg?t=${t}`

  // A second season reaches the same record through the shared atlas link:
  // steam_mappings holds one steam_id per record, so S2's steam_data row is
  // atlas-linked instead of mapped.
  const linkAtlasSeason = (appid) =>
    run(`INSERT OR IGNORE INTO steam_data (steam_id, atlas_id) VALUES (?, 1)`, [appid])

  const twoSeasonLibrary = async () => {
    await insertGame(1)
    await linkSteam(1, S1)
    await addSteamScreen(S1, s1Url(111))
    await linkAtlasSeason(S2)
    await addSteamScreen(S2, s2Url(111))
  }

  it('downloaded S1 files stay hidden while S2 is selected', async () => {
    const { dataDir } = await openFreshDatabase()
    await twoSeasonLibrary()
    await saveDownload(1, 'data/images/1/s1.webp', s1Url(222), dataDir)

    const urls = await getPreviews(1, dataDir, false, { mode: 'stream', sourceAppId: String(S2) })

    expect(urls).toHaveLength(1)
    expect(urls[0]).toBe(s2Url(111))
  })

  it('downloaded S1 files collapse with their remote twin while S1 is selected', async () => {
    const { dataDir } = await openFreshDatabase()
    await twoSeasonLibrary()
    await saveDownload(1, 'data/images/1/s1.webp', s1Url(222), dataDir)

    const urls = await getPreviews(1, dataDir, false, { mode: 'stream', sourceAppId: String(S1) })

    expect(urls).toHaveLength(1)
    expect(urls[0]).toMatch(/data\/images\/1\/s1\.webp$/)
  })

  it('no season selected shows every downloaded set', async () => {
    const { dataDir } = await openFreshDatabase()
    await twoSeasonLibrary()
    await saveDownload(1, 'data/images/1/s1.webp', s1Url(222), dataDir)

    const urls = await getPreviews(1, dataDir, false, { mode: 'stream' })

    expect(urls).toHaveLength(2)
    expect(urls[0]).toMatch(/data\/images\/1\/s1\.webp$/)
    expect(urls).toContain(s2Url(111))
  })

  it('selected season shows only its own art when nothing is downloaded', async () => {
    const { dataDir } = await openFreshDatabase()
    await twoSeasonLibrary()

    const urls = await getPreviews(1, dataDir, false, { mode: 'stream', sourceAppId: String(S2) })

    expect(urls).toHaveLength(1)
    expect(urls[0]).toBe(s2Url(111))
  })

  it('customs and videos pass through the season filter', async () => {
    const { dataDir } = await openFreshDatabase()
    await twoSeasonLibrary()
    saveFile(dataDir, 'data/images/1/custom.webp')
    await run(`INSERT OR REPLACE INTO previews (record_id, path, remote_url, is_custom) VALUES (1, ?, NULL, 1)`, ['data/images/1/custom.webp'])
    const s1Mp4 = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${S1}/movie_1080.mp4`
    saveFile(dataDir, 'data/images/1/s1clip.mp4')
    await run(`INSERT OR REPLACE INTO previews (record_id, path, remote_url, is_custom) VALUES (1, ?, ?, 0)`, ['data/images/1/s1clip.mp4', s1Mp4])

    const urls = await getPreviews(1, dataDir, false, { mode: 'stream', sourceAppId: String(S2) })

    expect(urls).toContain(s2Url(111))
    expect(urls.find((u) => /custom\.webp$/.test(String(u)))).toBeTruthy()
    expect(urls.find((u) => /s1clip\.mp4$/.test(String(u)))).toBeTruthy()
  })
})

describe('preview season linkage without atlas (#301)', () => {
  const S1 = 101
  const S2 = 102
  const s1Shot = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${S1}/ss_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.1920x1080.jpg`
  const s2Shot = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${S2}/ss_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.1920x1080.jpg`
  const s2Movie = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${S2}/movie_1080.mp4`

  // Production shape for on-demand rows: fetchAndStoreSteamData is the only
  // steam_data writer and stores atlas_id NULL, steam_mappings holds S1 only,
  // and no atlas_data row links S2. The season exists solely as a version row
  // (source/appid), exactly like an owned-but-uninstalled season.
  const unlinkedSecondSeason = async () => {
    await insertGame(1)
    await linkSteam(1, S1)
    await run(`INSERT OR IGNORE INTO steam_data (steam_id) VALUES (?)`, [S2])
    await addSteamScreen(S1, s1Shot)
    await addSteamScreen(S2, s2Shot)
    const now = Date.now()
    await run(`INSERT INTO versions (record_id, version, game_path, exec_path, in_place, date_added, source, source_app_id)
               VALUES (1, 'Season 1', '', '', 0, ?, 'steam', ?)`, [now, String(S1)])
    await run(`INSERT INTO versions (record_id, version, game_path, exec_path, in_place, date_added, source, source_app_id)
               VALUES (1, 'Season 2', '', '', 0, ?, 'steam', ?)`, [now + 1, String(S2)])
  }

  it('season linked only by its version row shows its own steam art', async () => {
    const { dataDir } = await openFreshDatabase()
    await unlinkedSecondSeason()

    const urls = await getPreviews(1, dataDir, false, { mode: 'stream', sourceAppId: String(S2) })

    expect(urls).toHaveLength(1)
    expect(urls[0]).toBe(s2Shot)
  })

  it('season linked only by its version row shows its trailers', async () => {
    const { dataDir } = await openFreshDatabase()
    await unlinkedSecondSeason()
    await run(`INSERT INTO steam_movies (steam_id, movie_url, thumbnail) VALUES (?, ?, ?)`, [S2, s2Movie, s2Shot])

    const urls = await getPreviews(1, dataDir, false, { mode: 'stream', sourceAppId: String(S2) })

    expect(urls).toContain(s2Movie)
  })
})

describe('browse season scoping (#301)', () => {
  const S1 = 101
  const S2 = 102
  const S1_HASH = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const S2_HASH = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  const s1Url = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${S1}/ss_${S1_HASH}.1920x1080.jpg`
  const s2Url = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${S2}/ss_${S2_HASH}.1920x1080.jpg`

  // Production shape: the server links several appids to one atlas_id via
  // steam_data.atlas_id, so both seasons are atlas-linked (no steam_mappings
  // involved on the catalog path).
  const twoAtlasLinkedSeasons = async () => {
    await run(`INSERT OR IGNORE INTO steam_data (steam_id, atlas_id) VALUES (?, 1)`, [S1])
    await run(`INSERT OR IGNORE INTO steam_data (steam_id, atlas_id) VALUES (?, 1)`, [S2])
    await addSteamScreen(S1, s1Url)
    await addSteamScreen(S2, s2Url)
  }

  it('picked season hides the other atlas-linked season', async () => {
    await openFreshDatabase()
    await twoAtlasLinkedSeasons()

    const urls = await getBrowsePreviewUrls({ atlasId: 1, steamId: S2 })

    expect(urls).toHaveLength(1)
    expect(urls[0]).toBe(s2Url)
  })

  it('atlas-only lookup still aggregates when no season is picked', async () => {
    await openFreshDatabase()
    await twoAtlasLinkedSeasons()

    const urls = await getBrowsePreviewUrls({ atlasId: 1 })

    expect(urls).toHaveLength(2)
  })
})

describe('download mode f95 priority (legacy column)', () => {
  const F95_A = 'https://attachments.f95zone.to/2023/07/2779350_legacy_a.png'
  const F95_B = 'https://attachments.f95zone.to/2023/07/2779351_legacy_b.png'
  const STEAM = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/100/ss_1c9404709062641ab14d795cf3c627cedf83a8f7.1920x1080.jpg`

  // f95 screens live only in the legacy f95_zone_data.screens column; the
  // f95_zone_screens table is empty in production, so this is the real shape.
  const linkF95Legacy = async () => {
    await run(`INSERT OR IGNORE INTO f95_zone_data (f95_id, atlas_id, screens) VALUES (?, ?, ?)`, [1, 1, `${F95_A},${F95_B}`])
  }

  it('f95 legacy screens win over Steam in Download mode', async () => {
    await openFreshDatabase()
    await insertGame(1)
    await linkF95Legacy()
    await linkSteam(1, 100)
    await addSteamScreen(100, STEAM)

    const urls = await getRemotePreviewUrls(1, {})

    expect(urls).toEqual([F95_A, F95_B])
  })

  it('Steam-only game still shows Steam when no f95 legacy screens exist', async () => {
    await openFreshDatabase()
    await insertGame(1)
    await linkSteam(1, 100)
    await addSteamScreen(100, STEAM)

    const urls = await getRemotePreviewUrls(1, {})

    expect(urls).toEqual([STEAM])
  })
})

describe('Steam trailers survive source priority (#301)', () => {
  const MOVIE = 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/100/movie_1080.mp4'
  const F95_A = 'https://attachments.f95zone.to/2023/07/2779350_legacy_a.png'

  const trailerLibrary = async () => {
    await insertGame(1)
    await linkSteam(1, 100)
    await run(`INSERT INTO steam_movies (steam_id, movie_url, thumbnail) VALUES (?, ?, ?)`, [100, MOVIE, ''])
    await run(`INSERT OR IGNORE INTO f95_zone_data (f95_id, atlas_id, screens) VALUES (1, 1, ?)`, [F95_A])
  }

  it('keeps a Steam trailer when f95 legacy screens win source priority', async () => {
    await openFreshDatabase()
    await trailerLibrary()

    const urls = await getRemotePreviewUrls(1, {})

    expect(urls).toContain(MOVIE)
    expect(urls).toContain(F95_A)
  })

  it('links trailers from every appid in steam_appids', async () => {
    await openFreshDatabase()
    await insertGame(1)
    await run(`INSERT OR REPLACE INTO atlas_data (atlas_id, external_ids) VALUES (1, ?)`, [JSON.stringify({ steam_appids: ['101', '102'] })])
    await run(`INSERT OR IGNORE INTO steam_data (steam_id) VALUES (101)`)
    await run(`INSERT OR IGNORE INTO steam_data (steam_id) VALUES (102)`)
    const movie = (appid) => `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appid}/movie_1080.mp4`
    await run(`INSERT INTO steam_movies (steam_id, movie_url, thumbnail) VALUES (?, ?, '')`, [101, movie(101)])
    await run(`INSERT INTO steam_movies (steam_id, movie_url, thumbnail) VALUES (?, ?, '')`, [102, movie(102)])

    const urls = await getRemotePreviewUrls(1, {})

    expect(urls).toContain(movie(101))
    expect(urls).toContain(movie(102))
  })

  it('does not duplicate a trailer when Steam is the priority source', async () => {
    await openFreshDatabase()
    await trailerLibrary()

    const urls = await getRemotePreviewUrls(1, { sourceOrder: ['steam', 'f95', 'lewdcorner'] })

    expect(urls.filter((u) => u === MOVIE)).toHaveLength(1)
    expect(urls).toContain(F95_A)
  })

  it('keeps f95 screens when a trailer-only Steam source wins priority', async () => {
    await openFreshDatabase()
    await insertGame(1)
    await run(`INSERT OR REPLACE INTO atlas_data (atlas_id, external_ids) VALUES (1, ?)`, [JSON.stringify({ steam_appids: ['100'] })])
    await run(`INSERT OR IGNORE INTO steam_data (steam_id) VALUES (100)`)
    await run(`INSERT INTO steam_movies (steam_id, movie_url, thumbnail) VALUES (?, ?, '')`, [100, MOVIE])
    await run(`INSERT OR IGNORE INTO f95_zone_data (f95_id, atlas_id, screens) VALUES (1, 1, ?)`, [F95_A])

    const urls = await getRemotePreviewUrls(1, { sourceOrder: ['steam', 'f95', 'lewdcorner'] })

    expect(urls).toContain(MOVIE)
    expect(urls).toContain(F95_A)
  })

  it('returns a poster for a trailer linked only by its version row', async () => {
    await openFreshDatabase()
    await insertGame(1)
    await run(`INSERT OR IGNORE INTO steam_data (steam_id) VALUES (101)`)
    await run(`INSERT INTO steam_movies (steam_id, movie_url, thumbnail) VALUES (?, ?, ?)`, [101, MOVIE, 'https://x/poster.jpg'])
    await run(`INSERT INTO versions (record_id, version, game_path, date_added, source, source_app_id)
               VALUES (1, ?, '', ?, 'steam', ?)`, ['Season 1', Date.now(), '101'])

    const thumbs = await getSteamMovieThumbnails(1, null)

    expect(thumbs).toEqual([{ url: MOVIE, thumbnail: 'https://x/poster.jpg' }])
  })

  it('links steam screens from every appid in steam_appids', async () => {
    await openFreshDatabase()
    await insertGame(1)
    await run(`INSERT OR REPLACE INTO atlas_data (atlas_id, external_ids) VALUES (1, ?)`, [JSON.stringify({ steam_appids: ['101', '102'] })])
    await run(`INSERT OR IGNORE INTO steam_data (steam_id) VALUES (101)`)
    await run(`INSERT OR IGNORE INTO steam_data (steam_id) VALUES (102)`)
    const shot = (appid) => `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appid}/ss_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.1920x1080.jpg`
    await run(`INSERT INTO steam_screens (steam_id, screen_url) VALUES (?, ?)`, [101, shot(101)])
    await run(`INSERT INTO steam_screens (steam_id, screen_url) VALUES (?, ?)`, [102, shot(102)])

    const urls = await getRemotePreviewUrls(1, { sourceOrder: ['steam', 'f95', 'lewdcorner'] })

    expect(urls).toContain(shot(101))
    expect(urls).toContain(shot(102))
  })
})

it('uses the explicit Steam mapping over stale catalog screenshots (#223)', async () => {
  await openFreshDatabase()
  await insertGame()
  await linkSteam(1, 2076030)
  await run('INSERT INTO atlas_data (atlas_id, external_ids) VALUES (1, ?)', [JSON.stringify({ steam_appid: '2475780' })])
  await run('INSERT INTO steam_data (steam_id, atlas_id) VALUES (2475780, 1)')
  const mirador = 'https://cdn.akamai.steamstatic.com/steam/apps/2076030/mirador.jpg'
  const shrink = 'https://cdn.akamai.steamstatic.com/steam/apps/2475780/shrink.jpg'
  await addSteamScreen(2076030, mirador)
  await addSteamScreen(2475780, shrink)
  expect(await getRemotePreviewUrls(1)).toEqual([mirador])
  // The assertion is about SQLite linkage, not the live Steam Store API.
  const lookup = vi.spyOn(require('axios'), 'get').mockResolvedValue({ data: {} })
  try {
    const assets = await getAllDownloadableAssetUrlsForRecord(1)
    expect(assets.filter(asset => asset.assetType === 'steam_screenshot').map(asset => asset.url)).toEqual([mirador])
  } finally {
    lookup.mockRestore()
  }
})

it('uses synced artwork for a directly mapped F95 title before the Atlas-linked fallback', async () => {
  await openFreshDatabase()
  await insertGame(1)
  const base = 'https://attachments.f95zone.to/2023/02/'
  const directBanner = base + 'direct-banner.jpg'
  const directScreen = base + 'direct-screen.jpg'
  await run('INSERT INTO f95_zone_data (f95_id, atlas_id, banner_url, screens) VALUES (?, ?, ?, ?)',
    [1, 1, base + 'atlas-banner.jpg', base + 'atlas-screen.jpg'])
  await run('INSERT INTO f95_zone_data (f95_id, banner_url, screens) VALUES (?, ?, ?)', [2, directBanner, directScreen])
  await run('INSERT INTO f95_zone_mappings (record_id, f95_id) VALUES (1, 2)')
  const options = { sourceOrder: ['f95'] }
  expect(await getRemoteBannerUrl(1, options)).toBe(directBanner)
  expect(await getRemotePreviewUrls(1, options)).toEqual([directScreen])
  expect((await getAllDownloadableAssetUrlsForRecord(1, options)).map(asset => asset.url))
    .toEqual(expect.arrayContaining([directBanner, directScreen]))
  await run('DELETE FROM f95_zone_data WHERE f95_id = 2')
  expect(await getRemoteBannerUrl(1, options)).toBe(base + 'atlas-banner.jpg')
  expect(await getRemotePreviewUrls(1, options)).toEqual([base + 'atlas-screen.jpg'])
})

it('uses the current AtlasDB artwork for an F95-only saved Wishlist snapshot', async () => {
  await openFreshDatabase()
  const { getWishlistEntries } = require('../electron/db/wishlist')
  const base = 'https://attachments.f95zone.to/2023/02/'
  const older = base + 'old.jpg'
  const fresh = base + 'fresh.jpg'
  const other = 'https://cdn.example/cover.jpg'
  await run('INSERT INTO f95_zone_data (f95_id, banner_url, screens) VALUES (?, ?, ?)', [2, fresh, fresh])
  for (const [key, url] of [['f95:2', older], ['alt:f95:2', other]]) {
    await run(`INSERT INTO wishlist_entries (identity_key, source, f95_id, title, banner_url, preview_urls, flagged_at)
      VALUES (?, 'f95', 2, 'Fixture', ?, ?, 1)`, [key, url, url])
  }
  const entries = await getWishlistEntries()
  const updated = entries.find(entry => entry.identity_key === 'f95:2')
  expect(updated).toMatchObject({ banner_url: fresh, preview_urls: fresh })
  const unchanged = entries.find(entry => entry.identity_key === 'alt:f95:2')
  expect(unchanged).toMatchObject({ banner_url: other, preview_urls: other })
})

it('links a saved Wishlist entry to its Library detail by provider ID (#336)', async () => {
  await openFreshDatabase()
  await insertGame(7)
  await linkSteam(7, 1072420)
  for (const id of [1072420, 999]) {
    await run('INSERT INTO wishlist_entries (identity_key, source, steam_id, title, flagged_at) VALUES (?, ?, ?, ?, 1)',
      [`steam:${id}`, 'steam', id, 'Same title'])
  }
  const { getWishlistEntries } = require('../electron/db/wishlist')
  const entries = await getWishlistEntries()
  expect(entries.find(row => row.identity_key === 'steam:1072420').localRecordId).toBe(7)
  expect(entries.find(row => row.identity_key === 'steam:999').localRecordId).toBeNull()
})

it('supplies catalog likes, best community rating and thread dates for Wishlist sorting (#336)', async () => {
  await openFreshDatabase()
  await run("INSERT INTO f95_zone_data (f95_id, likes, rating, thread_updated) VALUES (10, 40, 3, 1717784940)")
  await run("INSERT INTO lewdcorner_data (lc_id, likes, rating, thread_updated) VALUES (20, 219, 4, 1700000000)")
  await run("INSERT INTO wishlist_entries (identity_key, source, f95_id, lc_id, title, flagged_at) VALUES ('f95:10', 'f95', 10, 20, 'Fixture', 1)")
  const { getWishlistEntries } = require('../electron/db/wishlist')
  const [entry] = await getWishlistEntries()
  expect(Number(entry.likes)).toBe(219)
  expect(Number(entry.rating)).toBe(4)
  expect(Number(entry.thread_updated)).toBe(1717784940)
})

it('shows legacy numbered downloads once in detail and Properties while retaining remote-only previews (#415)', async () => {
  const { dataDir } = await openFreshDatabase()
  await insertGame()
  const base = 'https://attachments.f95zone.to/2023/07/'
  await run('INSERT INTO f95_zone_data (f95_id, atlas_id, screens) VALUES (1, 1, ?)',
    [['one.jpg', 'two.jpg', 'three.jpg'].map(name => base + name).join(',')])
  const first = 'data/images/1/preview_f95_001_pr.webp'
  const second = 'data/images/1/preview_f95_002_pr.webp'
  await saveDownload(1, first, null, dataDir)
  await saveDownload(1, second, null, dataDir)
  const mode = { mode: 'download', sourceOrder: ['f95'] }
  const urls = await getPreviews(1, dataDir, false, mode)
  expect(urls).toHaveLength(3)
  expect(urls[0]).toContain(first)
  expect(urls[1]).toContain(second)
  expect(urls[2]).toBe(base + 'three.jpg')
  const items = await getPreviews(1, dataDir, false, mode, true)
  expect(items.map(item => item.url)).toEqual(urls)
  expect(items.map(item => item.identifier)).toEqual([first, second, base + 'three.jpg'])
  expect(items.map(item => item.source)).toEqual(['f95', 'f95', 'f95'])
})
