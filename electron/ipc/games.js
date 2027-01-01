'use strict'

const { resolveRecommendationWeights, normalizeWeights } = require('../config/recommendationPresets')
const {getLocalQueue,getUpdateQueueCandidateIds} = require('../db/localQueues')
const {readWishlistQueue}=require('../db/wishlistQueue')
const {getDraftRecommendationKeys}=require('../db/catalogRecommendations')
const {recordQueueEvent} = require('../db/queueEvents')
const {getHomeActivity} = require('../db/homeActivity')
const {getHomeOverview,readHomeIncoming} = require('../db/homeOverview')
const {readTitleMods,saveTitleMod,setVersionMod,listModCatalog,readModFilterRecordIds,saveCatalogMod}=require('../db/modTracking')
const {broadcastModTrackingChanged}=require('./modTrackingEvents')
const dbModule = require('../db')

const { readBrowseBlacklist, editBrowseBlacklist, applyBrowseBlacklist } = require('../config/browseBlacklistRules')
const { writeConfigAtomic } = require('../config/writeConfigAtomic')
const { app, ipcMain, BrowserWindow, shell } = require('electron')
const { BROWSE_MODE_ENABLED } = require('../features')
const path = require('path')
const fs = require('fs')
const cp = require('child_process')
const { once } = require('node:events')
const { recordGameLaunchStarted, recordGamePlaytime, getLibraryStats } = require('../db/games')
// Required directly rather than pulled from the ctx bundle: that bundle
// re-exports a curated list, so adding exports to db/games.js alone left these
// undefined and set-tag-override failed with "getTagState is not a function"
// AFTER already writing the override.
const { getCanonicalTagEditorState, canonicalEditorInput, clearTagOverride, getKnownTags, getKnownTagEntries, bulkEditTags } = require('../db/tagOverrides')
const {readCreatorSnapshot,hydrateCreator,readCreatorState,applyCreatorChange}=require('../db/creatorIdentity')
const {searchCreatorCredits,authorizeCreatorCredit}=require('../db/creatorManager')
const {localCreatorRecords,creatorLibraryScope}=require('../db/creatorPage')
const {readCreatorLinks,changeCreatorLink}=require('../db/creatorLinks')
const {readCanonicalTagSnapshot,canonicalGameTags,readTagManager,previewCanonicalTagState,saveCanonicalTagState}=require('../db/canonicalTags')
const {getMetadataTagRules,previewMetadataTagRules,saveMetadataTagRules}=require('../db/metadataTagRulePreview')
const {readTagPreferenceSnapshot,saveTagPreference} = require('../db/tagPreferences')
const { sanitizeChildEnv, resolveLinuxLaunch, resolveEmulatorLaunch, resolveTitleLaunch, WINDOWS_ONLY_EXTENSIONS } = require('../launchEnv')
const { readProfile, saveProfile, planProfileLaunch, readDefaults, saveDefaults, scanRunnerVersions, resolveProfile } = require('../linuxLaunchProfiles')
const linuxProfileRoot = () => path.join(path.dirname(app.getPath('userData')), 'linux-launch')
const { getEmulatorForFile } = require('../db/settings')
const { getSteamIDbyRecord } = require('../db/steam')
const { getGogIDbyRecord, addGogMapping } = require('../db/gog')
const { fetchAndStoreGogData } = require('../scanners/gogscanner')
const { applyMediaSources } = require('../db/mediaSources')
const { withholdLcMediaCandidates, withholdLcDetails } = require('../db/gamesPlusGate')
const { calculatePathSize } = require('../pathSize')
const { runDatabaseAudit, getInvalidMappingCount } = require('../db/audit')
const { getCatalogIndexStatus, rebuildCatalogIndex, isRebuildInFlight, advanceWatermark, LAST_TRACKED_ATLAS_ID_KEY } = require('../db/catalogIndex')
const { runClientAudit, repairClientAuditSection } = require('../db/clientAudit')
const { withWishlistArtwork } = require('../db/f95ArtworkRepair')
const { auditSeasonMerges, applySeasonMerge, applyAllSeasonMerges } = require('../db/seasonMerge')
const { broadcastCollectionsChanged } = require('./collections')
// Required directly for the same curated-ctx reason as tagOverrides above.
const { addBlacklistEntry, removeBlacklistEntry, getBlacklistEntries } = require('../db/blacklist')
const { parseCatalogRef } = require('../library/catalogRef')
const { linkedBrowseRecordIds, mergeBrowsePresentation } = require('../db/catalogPresentation')

// Every window, not just the sender: both delete paths use this helper so the
// renderer always sees game-deleted + downloads-changed in one broadcast.
function broadcastGameDeleted(recordId) {
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send('game-deleted', recordId)
      win.webContents.send('downloads-changed', {})
    }
  })
}

// Repairs mutate shared tables and VACUUM takes an exclusive lock, so only one
// may run at a time.
let clientAuditRepairInFlight = false
let clientAuditRun = null

// Every window, not just the sender: the Settings list and Browse live in
// different BrowserWindows, and each has to redraw when the other changes the
// blacklist. Browse cannot patch its rows in place -- the grid is a sparse array
// indexed by row offset, so one removed title shifts every loaded page -- which
// is why this is a signal to refetch rather than a diff.
function broadcastBlacklistUpdated(payload) {
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) win.webContents.send('blacklist-updated', payload)
  })
}

function emitGameUpdated(recordId) {
  if (!recordId) return
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) win.webContents.send('game-updated', recordId)
  })
}

// Merges run in Settings, but the Library window caches both the games and
// their memberships. Refresh once per batch after the transactions commit.
function broadcastSeasonMerges(results) {
  const merged = results.filter(result => result.merged)
  if (!merged.length) return
  for (const result of merged) {
    for (const recordId of result.mergedRecordIds) broadcastGameDeleted(recordId)
    emitGameUpdated(result.survivorRecordId)
  }
  broadcastCollectionsChanged()
}

// ── Running-game tracking ──────────────────────────────────────────────────
// The detail page's PLAY button used to infer "the game closed" from the
// game-updated event, but startPlaySession fires game-updated at launch *start*
// (to refresh last_played), so the button flipped to RUNNING and straight back
// to PLAY. These broadcasts are now the single source of truth for that button.
const runningSessions = new Map()
const runKey = (recordId, version) => `${recordId}::${version ?? ''}`

// Steam/GOG handoffs and shell.openPath launches give us no child process, so
// there's no exit to observe. Hold RUNNING briefly for feedback, then release it
// so the user isn't locked out of relaunching.
const UNTRACKED_RUN_STATE_MS = 20000

function broadcastRunState(recordId, version, running, tracked) {
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send('game-run-state', { recordId, version, running, tracked })
    }
  })
}

function getRunningGames() {
  return [...runningSessions.values()].map(({ recordId, version, tracked, startedAtMs }) => ({
    recordId, version, tracked, startedAtMs,
  }))
}

async function startPlaySession(recordId, version, trackPlaytime = true) {
  if (!recordId || !version) return null
  const startedAtMs = Date.now()
  const startedAtSeconds = Math.floor(startedAtMs / 1000)
  await recordGameLaunchStarted(recordId, version, startedAtSeconds, {recordActivity:true})
  emitGameUpdated(recordId)

  const key = runKey(recordId, version)
  const previous = runningSessions.get(key)
  if (previous?.expiry) clearTimeout(previous.expiry)
  const entry = { recordId, version, tracked: trackPlaytime, startedAtMs, expiry: null }
  runningSessions.set(key, entry)
  // Sent after emitGameUpdated so a renderer refresh can't clobber it.
  broadcastRunState(recordId, version, true, trackPlaytime)

  const release = () => {
    if (runningSessions.get(key) !== entry) return
    if (entry.expiry) clearTimeout(entry.expiry)
    runningSessions.delete(key)
    broadcastRunState(recordId, version, false, trackPlaytime)
  }

  if (!trackPlaytime) {
    entry.expiry = setTimeout(release, UNTRACKED_RUN_STATE_MS)
    if (typeof entry.expiry.unref === 'function') entry.expiry.unref()
  }

  return {
    release,
    finish: async () => {
      release()
      if (!trackPlaytime) return
      const elapsedMs = Math.max(0, Date.now() - startedAtMs)
      if (elapsedMs <= 0) return
      const minutes = Math.max(1, Math.ceil(elapsedMs / 60000))
      await recordGamePlaytime(recordId, version, minutes)
      emitGameUpdated(recordId)
    },
  }
}

function trackChildPlaySession(child, session, recordId) {
  if (!child || !session) return
  let finalized = false
  const finalize = async () => {
    if (finalized) return
    finalized = true
    try { await session.finish() }
    catch (err) { console.error(`Failed to finalize play session for ${recordId}:`, err) }
  }
  child.once('exit', finalize)
  child.once('close', finalize)
  child.once('error', (err) => {
    if (finalized) return
    finalized = true
    console.error(`Tracked game process error for ${recordId}:`, err)
    // No playtime worth recording, but the run state still has to be released or
    // the PLAY button stays stuck on RUNNING for the rest of the session.
    session.release?.()
  })
}

const isSteamInstallPath = (value) =>
  /(?:^|[\\/])steamapps[\\/]common(?:[\\/]|$)/i.test(String(value || ''))

/**
 * Spawn a tracked child.
 *
 * The play session is opened BEFORE the spawn. It used to be awaited after, and
 * that await performs database writes, so it yields: a child that exited during
 * it fired 'exit' before trackChildPlaySession attached a listener, the exit was
 * lost, playtime went unrecorded and the PLAY button stayed on RUNNING forever.
 * Rare on Windows, routine on Linux where a bad exec fails instantly.
 *
 * The environment is sanitised for every spawn. Under deb and pacman that is a
 * no-op; under AppImage it removes the AppDir paths AppRun injected, which would
 * otherwise hand the game Electron's bundled libraries.
 */
async function spawnTrackedGame(command, args, { recordId, version, cwd, shell = false, env = {}, confirmSpawn = false }) {
  const session = await startPlaySession(recordId, version, true)
  let child
  try {
    child = cp.spawn(command, args, {
      cwd,
      detached: true,
      stdio: 'ignore',
      shell,
      env: { ...sanitizeChildEnv(process.env), ...env },
    })
  } catch (err) {
    // Spawn threw synchronously, so no exit will ever arrive to release it.
    session?.release?.()
    throw err
  }
  trackChildPlaySession(child, session, recordId)
  // A bad runner interpreter or working directory can fail asynchronously.
  // Report that failure to the preview instead of treating spawn() as success.
  if (confirmSpawn) await once(child, 'spawn')
  child.unref()
  return child
}

async function launchGame({ execPath, gamePath, extension, recordId, version, source, sourceAppId, launcher, parameters }) {
  const hasExecutable = !!execPath && fs.existsSync(execPath)
  // Source-aware Steam launch: a version tagged source='steam' (or one sitting
  // in a steamapps/common path) launches via the Steam client. Prefer the
  // version's own appid so the right title launches even when the record holds
  // multiple sources.
  if (!hasExecutable && recordId && (source === 'steam' || (!source && isSteamInstallPath(gamePath)))) {
    const steamId = String(sourceAppId || '').trim() || await getSteamIDbyRecord(recordId)
    if (steamId) {
      await startPlaySession(recordId, version, false)
      shell.openExternal(`steam://run/${steamId}`)
      return
    }
  }
  // A title mapping can belong to a sibling. Only fall back to Galaxy for
  // GOG installs, including old scanner labels with no executable configured.
  const legacyGog = !source && !execPath && /^GOG(?: \(\d+\))?$/i.test(version)
  if (!hasExecutable && recordId && (source === 'gog' || legacyGog)) {
    const gogId = (source === 'gog' && sourceAppId) || await getGogIDbyRecord(recordId)
    if (gogId) {
      await startPlaySession(recordId, version, false)
      shell.openExternal(`goggalaxy://openGameView/${gogId}`)
      return
    }
  }
  if (!hasExecutable) {
    throw new Error(`Executable not found: ${execPath}`)
  }
  if (process.platform === 'win32' && extension === 'exe') {
    const plan = resolveTitleLaunch({ execPath, launcher, parameters })
    if (plan?.error) throw new Error(plan.error)
    if (plan) {
      await spawnTrackedGame(plan.command, plan.args, {
        recordId, version, cwd: path.dirname(execPath), confirmSpawn: true,
      })
      return
    }
  }
  let emulator
  if (process.platform === 'linux' && recordId && source !== 'steam' && !isSteamInstallPath(gamePath)) {
    const root = linuxProfileRoot()
    const profile = readProfile(root, recordId)
    const defaults = readDefaults(root)
    // Existing file-specific emulator mappings still beat a global default.
    if (profile.runner === 'default') emulator = await getEmulatorForFile({ fileName: path.basename(execPath), extension })
    const effective = resolveProfile(profile, defaults, { windowsGame: WINDOWS_ONLY_EXTENSIONS.has(String(extension || '').replace(/^\./, '').toLowerCase()), hasEmulator: Boolean(emulator) })
    const plan = planProfileLaunch({ profile: effective, root, recordId, execPath, defaults })
    if (plan) {
      await spawnTrackedGame(plan.command, plan.args, {
        recordId, version, cwd: plan.cwd, env: plan.env, confirmSpawn: true,
      })
      return plan.warning
    }
  }
  // File name first, extension second. A launcher configured for "game.sh"
  // is a deliberate exception to whatever ".sh" does, so the general rule
  // winning would leave no way to express it.
  if (emulator === undefined) emulator = await getEmulatorForFile({
    fileName: path.basename(execPath),
    extension,
  })
  if (emulator) {
    // The general wrapper mechanism: Wine, Proton, an interpreter, anything. It
    // is checked first so a configured launcher always beats built-in handling.
    const plan = resolveEmulatorLaunch({ emulator, execPath })
    if (plan.error) throw new Error(plan.error)
    await spawnTrackedGame(plan.command, plan.args, {
      recordId,
      version,
      // Previously omitted, so an emulated game inherited Atlas's own working
      // directory — /opt/Atlas on a package install, or the read-only AppImage
      // mount. Ren'Py, Unity and RPG Maker resolve their assets relative to cwd,
      // so under Wine they simply failed to find their data.
      cwd: path.dirname(execPath),
    })
  } else if (process.platform === 'linux') {
    // shell.openPath on Linux goes through xdg-open/KIO, which refuses to
    // execute binaries, so the child has to be spawned directly. resolveLinuxLaunch
    // adds a missing execute bit (archives built on Windows carry no Unix mode,
    // so an extracted Game.sh arrives at 0644) and routes Windows builds through
    // Wine, reporting a readable error when Wine is absent.
    const plan = resolveLinuxLaunch({ execPath, extension })
    if (plan.error) throw new Error(plan.error)
    if (plan.madeExecutable) {
      console.log(`Added the execute bit to ${execPath}`)
    }
    await spawnTrackedGame(plan.command, plan.args, {
      recordId,
      version,
      // Ren'Py, Unity and RPG Maker all resolve assets relative to the working
      // directory, so this is required rather than tidiness. Under Wine the cwd
      // is still the game folder, not Wine's.
      cwd: path.dirname(execPath),
    })
  } else if (['exe', 'bat', 'cmd'].includes(extension)) {
    if (extension === 'bat' || extension === 'cmd') {
      // Spawn cmd.exe explicitly (shell:false) and pass the script as its own
      // argv element so Node quotes the (possibly spaced or bracketed) path as
      // a single token. The previous shell:true path built `cmd /c "<path>"`
      // whose quoting splits at the first space, so cmd reported the truncated
      // "<drive:\path up to the space>" as not recognized and the script never
      // ran — which is why these launchers silently did nothing.
      await spawnTrackedGame('cmd.exe', ['/c', execPath], {
        recordId,
        version,
        cwd: path.dirname(execPath),
        shell: false,
      })
    } else {
      await spawnTrackedGame(execPath, [], {
        recordId,
        version,
        cwd: path.dirname(execPath),
        shell: false,
      })
    }
  } else {
    const openResult = await shell.openPath(execPath)
    if (openResult) throw new Error(openResult)
    await startPlaySession(recordId, version, false)
  }
}

async function launchTrustedVersion(data, getTrustedVersion, launch = launchGame) {
  // Both detail and context-menu launches use the trusted DB row, not a
  // renderer-supplied path or ambiguous display label when an ID is present.
  const selectedVersion = await getTrustedVersion(data?.recordId, data?.version, data?.versionId)
  const execPath = selectedVersion.exec_path || ''
  const warning = await launch({
    execPath,
    gamePath: selectedVersion.game_path || '',
    extension: execPath.includes('.') ? execPath.split('.').pop().toLowerCase() : '',
    recordId: data.recordId,
    version: selectedVersion.version,
    source: selectedVersion.source || null,
    launcher: selectedVersion.launch_program,
    parameters: selectedVersion.launch_arguments,
    sourceAppId: selectedVersion.source_app_id || null,
  })
  return { success: true, warning }
}

function registerGamesHandlers(ctx) {
  const {
    getAssetBasePath, getMediaStorageMode, appConfig, configPath,
    gameDetailsRecordMap,
    getMetadataSourceOrder,
    // db functions
    addGame, getGame, getGames, getCatalogGames, getGameRecordIds, updateGame,
    addWishlistEntry, removeWishlistEntry, toggleWishlistEntry, isWishlistEntry,
    getWishlistEntries, getWishlistEntryIdentities,
    updateVersion, deleteGameCompletely, getUniqueFilterOptions,
    updateFolderSize, countVersions, deleteVersion, getVersionForRecord,
    getInstalledVersionsForRecord,
    setGameFavorite, setGamePlaystate, setVersionPlaystate, setGamePersonalRatings, setSelectedGameVersion,
    getManualMappings, setManualMappings, addSteamMapping,
    getGameOverrides, clearGameOverrides, validateGameMetadataOverrides,
    takeStartupRepairSummary,
    // helpers
    deleteTitleRecord, getTrustedVersion, openGameFolderForVersion,
    // windows
    createGameDetailsWindow,
  } = ctx

  // Attach the configurable media-source fields (banner/hero/logo + steam id)
  // to a game (or array of games) right before it leaves for the renderer.
  // The caller-only file probe lets a downloaded banner pin its file (see
  // applyMediaSources); here because db/mediaSources is deliberately fs-free.
  const bannerFileExists = async (game) => {
    const url = String(game?.banner_url || '')
    // Remote banner_url (no local rows to pin); only real paths get probed.
    if (!url || /^https?:\/\//i.test(url)) return false
    try {
      await fs.promises.access(url.replace('file://', ''))
      return true
    } catch {
      return false
    }
  }
  const withMedia = async (data) => {
    const sourceOrder = getMetadataSourceOrder()
    const {resolver}=await readCanonicalTagSnapshot(dbModule.db)
    const creators=await readCreatorSnapshot(dbModule.db)
    const list = Array.isArray(data) ? data : [data]
    const exists = await Promise.all(list.map(bannerFileExists))
    // Then drop games+ LewdCorner art, thread link and details for users
    // without games+ access.
    const resolve = (g, i) => {
      const row=withholdLcDetails(withholdLcMediaCandidates(applyMediaSources(g, { sourceOrder, bannerFileExists: exists[i] })))
      if(!row)return row
      const canonicalTags=canonicalGameTags(resolver,row)
      return {...(creators.active?hydrateCreator(creators.resolver,row):row),canonicalTags}
    }
    if (Array.isArray(data)) return data.map(resolve)
    return resolve(data, 0)
  }

  // Hydrate local presentation only for the selected catalog page. Query
  // exact mapped records, then keep catalog identity, counts and install state.
  const withBrowsePresentation = async (rows) => {
    const catalog = await withMedia(rows)
    const ids = linkedBrowseRecordIds(catalog)
    if (!ids.length) return catalog
    try {
      const local = await getGames(getAssetBasePath(), process.defaultApp, 0, null, {
        includeUninstalled: true, skipPathValidation: true, mediaStorageMode: getMediaStorageMode(),
      }, ids)
      const originals = local.map(row => row.banner_url)
      const verified = await Promise.all(local.map(bannerFileExists))
      const resolved = await withMedia(local)
      return mergeBrowsePresentation(catalog, resolved.map((row, i) => ({
        ...row, localBannerVerified: verified[i] && row.banner_url === originals[i] &&
          (/banner_custom_/i.test(String(row.banner_url || '')) || ['download', 'download-animated'].includes(row.banner_source)),
      })))
    } catch (error) {
      console.warn('Could not hydrate Browse local card data:', error.message)
      return catalog
    }
  }

  ipcMain.handle('add-game', async (event, game) => {
    return await addGame(game, getAssetBasePath(), process.defaultApp)
  })

  // Cheap probe so the renderer can show a spinner with a real count instead of
  // an empty-library message while get-games is still running.
  ipcMain.handle('get-library-stats', async () => {
    try {
      return await getLibraryStats()
    } catch (err) {
      console.error('get-library-stats error:', err)
      return { games: 0, versions: 0, pathVersions: 0, ok: false }
    }
  })

  ipcMain.handle('count-versions', async (_, recordId) => {
    return await countVersions(recordId)
  })

  ipcMain.handle('delete-version', async (_, { recordId, version }) => {
    try {
      // Get version directly without isInstalled check — allow deleting broken versions
      const selectedVersion = await getVersionForRecord(recordId, version)
      if (!selectedVersion) return { success: false, error: 'Version not found' }

      const result = await deleteVersion(recordId, version)
      if (!result?.changes) return { success: false, error: 'Version was not removed' }
      emitGameUpdated(recordId)
      return { success: true }
    } catch (err) {
      console.error('delete-version failed:', err)
      return { success: false, error: err.message }
    }
  })

  ipcMain.handle('get-replace-version-options', async (_, { recordId }) => {
    return await getInstalledVersionsForRecord(recordId)
  })

  ipcMain.handle('delete-game-completely', async (_, recordId) => {
    const result = await deleteGameCompletely(recordId, getAssetBasePath(), process.defaultApp)
    if (result.success) {
      broadcastGameDeleted(recordId)
    }
    return result
  })

  ipcMain.handle('delete-title', async (_, { recordId, deleteFiles = false, deleteArtworkFolder = false }) => {
    return await deleteTitleRecord(recordId, { deleteFiles, deleteArtworkFolder: deleteArtworkFolder === true })
  })

  // Local mod catalog plus the exact selected installation token; no network.
  ipcMain.handle('title-mods-get',async(_, {recordId,versionId}={})=>readTitleMods(dbModule.db,recordId,versionId))
  // Library filter choices are reusable local catalog entries, not site searches.
  ipcMain.handle('mods-catalog-list',()=>listModCatalog(dbModule.db))
  // Settings only creates/edits reusable metadata. Never attaches a title or
  // changes any installed mark, per-game URL or files.
  ipcMain.handle('mods-catalog-save',async(_,input)=>{
    try {
      const result=await saveCatalogMod(dbModule.db,input)
      if(result.success)broadcastModTrackingChanged()
      return result
    }catch(error){return {success:false,error:error.message}}
  })
  // Filter before rendering/pagination, using actual installed marks rather than
  // an owned Steam path or a renderer-reported installation state.
  ipcMain.handle('mods-library-filter',(_,args)=>readModFilterRecordIds(dbModule.db,args))
  // The same catalog mod can be reused on multiple titles. Unlink tracking only.
  ipcMain.handle('title-mods-save',async(_,input={})=>{
    try {
      const result=await saveTitleMod(dbModule.db,input)
      if(result.success)broadcastModTrackingChanged()
      return result
    }
    catch(error) { return {success:false,error:error.message} }
  })
  // The DB validates actual path existence and the token together; the launch
  // reader's Steam ownership shortcut must not count as installation evidence.
  ipcMain.handle('title-mods-mark',async(_,input={})=>{
    try {
      const result=await setVersionMod(dbModule.db,input)
      if(result.success)broadcastModTrackingChanged()
      return result
    } catch(error) { return {success:false,error:error.message} }
  })

  ipcMain.handle('set-game-favorite', async (_, { recordId, isFavorite } = {}) => {
    const result = await setGameFavorite(recordId, isFavorite === true)
    if (result?.success) emitGameUpdated(result.recordId)
    return result
  })

  ipcMain.handle('set-game-playstate', async (_, { recordId, playstate } = {}) => {
    const result = await setGamePlaystate(recordId, playstate)
    if (result?.success) emitGameUpdated(result.recordId)
    return result
  })

  ipcMain.handle('set-version-playstate', async (_, { recordId, versionId, playstate } = {}) => {
    const result = await setVersionPlaystate(recordId, versionId, playstate)
    if (result?.success) emitGameUpdated(result.recordId)
    return result
  })

  ipcMain.handle('set-game-personal-ratings', async (_, { recordId, ratings } = {}) => {
    const result = await setGamePersonalRatings(recordId, ratings || {})
    if (result?.success) emitGameUpdated(result.recordId)
    return result
  })

  ipcMain.handle('get-game', async (event, recordId) => {
    const game = await getGame(recordId, getAssetBasePath(), process.defaultApp, getMediaStorageMode())
    return await withMedia(game)
  })

  ipcMain.handle('request-game-data', async (event) => {
    if (event.sender.isDestroyed()) return null
    const recordId = gameDetailsRecordMap.get(event.sender.id)
    if (recordId === undefined) {
      console.warn('request-game-data: no recordId mapped for this window')
      return null
    }
    const game = await getGame(recordId, getAssetBasePath(), process.defaultApp, getMediaStorageMode())
    if (event.sender.isDestroyed()) return null
    return await withMedia(game)
  })

  ipcMain.handle('get-games', async (event, args = {}) => {
    const { offset = 0, limit = null, includeUninstalled = false, options = {} } = args
    const games = await getGames(
      getAssetBasePath(),
      process.defaultApp,
      offset,
      limit,
      {
        ...options,
        includeUninstalled,
        mediaStorageMode: getMediaStorageMode(),
      },
    )
    return await withMedia(games)
  })

  // Local queue candidates use real installed paths even when Browse is opted
  // out. Hydrate a single chosen record, not artwork for the entire library.
  ipcMain.handle('get-local-queue', async (_, args = {}) => {
    if (!['play','cleanup'].includes(args.mode)) return {candidateKeys:[],games:[],total:0}
    const weights = resolveRecommendationWeights(ctx.appConfig?.Recommendations?.presets,args.preset,args.mode)
    const result = await getLocalQueue(dbModule.db,{mode:args.mode,weights,
      hydrateKeys:args.hydrateKeys,excludedKeys:args.excludedKeys})
    const id = Number(result.candidateKeys[0])
    const game = id ? await getGame(id,getAssetBasePath(),process.defaultApp,getMediaStorageMode()) : null
    return {...result,games:game ? [{...await withMedia(game),...(result.cleanupStorage?{cleanupStorage:result.cleanupStorage}:{})}] : []}
  })

  // Update review uses physically installed versions, not the optimistic startup list.
  ipcMain.handle('get-update-queue-candidates',async (_,recordIds)=>getUpdateQueueCandidateIds(dbModule.db,recordIds))
  // Global snapshot independent of renderer startup, saved filters and Last Seen.
  ipcMain.handle('get-update-queue',async (_,preset)=>{
    const weights=resolveRecommendationWeights(ctx.appConfig?.Recommendations?.presets,preset,'update')
    return (await getLocalQueue(dbModule.db,{mode:'update',weights,updateSnapshot:true})).entries
  })

  // Snapshot the user's wishlist in saved order and revalidate eligibility
  // through live identities before showing or enqueueing a chosen title.
  const wishlistQueue=async()=>readWishlistQueue(dbModule.db,{
    entries:await getWishlistEntries(),blacklist:await getBlacklistEntries(),
    downloads:await require('../db/downloads').listDownloads({includeFinished:false}),config:ctx.appConfig,
    canUseLc:async id=>!await require('../db/gamesPlusGate').shouldWithholdLcMediaForLcId(id)
  })
  // Compact immutable order; the renderer hydrates only the selected card.
  ipcMain.handle('get-wishlist-download-queue',async()=> (await wishlistQueue()).map(({record_id,title,f95_id})=>({record_id,title,f95_id})))
  // Recheck membership immediately before enqueue without artwork hydration.
  ipcMain.handle('validate-wishlist-download-game',async(_,recordId)=> (await wishlistQueue()).some(row=>row.record_id===recordId))
  // The existing wishlist artwork resolver and media gate hydrate only one
  // chosen card. A removed, installed, queued or blocked title returns null.
  ipcMain.handle('get-wishlist-download-game',async(_,recordId)=>{
    const game=(await wishlistQueue()).find(row=>row.record_id===recordId)
    if(!game)return null
    return (await withWishlistArtwork(dbModule.db,getAssetBasePath(),await withMedia([game])))[0]||null
  })
  const previewsByWindow=new WeakMap()
  // Draft weights are not settings; cancel superseded requests without
  // touching saved scores, history or queue records.
  ipcMain.handle('get-recommendation-preview',async(event,args={})=>{
    const mode=args?.mode
    if(!['discovery','play','cleanup','update'].includes(mode))return {games:[],reason:'invalid-mode'}
    const sender=event.sender
    previewsByWindow.get(sender)?.abort()
    const controller=new AbortController(),signal=controller.signal
    previewsByWindow.set(sender,controller)
    const weights=normalizeWeights(args.weights,{},mode)
    try{
      if(mode==='discovery'){
        if(!BROWSE_MODE_ENABLED||ctx.appConfig?.NSFW?.enabled!==true)return {games:[],reason:'browse-disabled'}
        if(!(await getCatalogIndexStatus({readOnly:true})).ready)return {games:[],reason:'index-not-ready'}
        const filters=applyBrowseBlacklist({installState:'discovery',browseSort:'recommended'},ctx.appConfig)
        const keys=await getDraftRecommendationKeys(dbModule.db,filters,weights,signal)
        if(signal.aborted||!keys.length)return {games:[]}
        const result=await getCatalogGames(getAssetBasePath(),process.defaultApp,{hydrateKeys:keys,filters,mediaStorageMode:getMediaStorageMode()})
        if(signal.aborted)return {games:[]}
        const byKey=new Map((await withBrowsePresentation(result.games||[])).map(game=>[game.catalogKey,game]))
        return {games:keys.map(key=>byKey.get(key)).filter(Boolean)}
      }
      const {candidateKeys}=await getLocalQueue(dbModule.db,{mode,weights})
      const ids=candidateKeys.slice(0,12).map(Number)
      if(signal.aborted||!ids.length)return {games:[]}
      const rows=await getGames(getAssetBasePath(),process.defaultApp,0,null,{includeUninstalled:false,mediaStorageMode:getMediaStorageMode()},ids)
      if(signal.aborted)return {games:[]}
      // Presentation may still infer a missing Steam path to be installed,
      // suppressing an actual older installation. Use the same cached
      // physical eligibility as the real queue, not that display projection.
      const actualIds=mode==='update'?new Set(await getUpdateQueueCandidateIds(dbModule.db,ids)):null
      if(signal.aborted)return {games:[]}
      const byId=new Map((await withMedia(rows)).filter(game=>!actualIds||actualIds.has(Number(game.record_id)))
        .map(game=>[Number(game.record_id),actualIds?{...game,isUpdateAvailable:true}:game]))
      return {games:ids.map(id=>byId.get(id)).filter(Boolean)}
    }catch(error){if(signal.aborted)return {games:[],reason:'superseded'};throw error}
    finally{if(previewsByWindow.get(sender)===controller)previewsByWindow.delete(sender)}
  })

  // Tags for dashboard history are fixed identifiers, not arbitrary telemetry.
  ipcMain.handle('record-queue-event', async (_,event) => ({
    success:await recordQueueEvent(dbModule.db,event),
  }))

  // Overview is a live snapshot; period changes don't repeat disk probes.
  ipcMain.handle('get-home-overview', async () => getHomeOverview(dbModule.db,{includeCatalog:BROWSE_MODE_ENABLED && ctx.appConfig?.NSFW?.enabled===true}))
  // App session fences are captured at startup rather than first Home open.
  ipcMain.handle('get-home-activity', async (_,period) => getHomeActivity(dbModule.db,period))
  // Public cards honor Browse opt-in, access tier and acquisition exclusions.
  ipcMain.handle('get-home-incoming', async (_,preset,limit) => {
    if(!BROWSE_MODE_ENABLED || ctx.appConfig?.NSFW?.enabled!==true) return {games:[],reason:'browse-disabled'}
    const filters=applyBrowseBlacklist({installState:'discovery',browseSort:'recommended'},ctx.appConfig)
    const weights=resolveRecommendationWeights(ctx.appConfig?.Recommendations?.presets,preset)
    const result=await readHomeIncoming(dbModule.db,weights,filters,Date.now(),200,limit)
    if(!result.keys.length) return {...result,games:[]}
    const hydrated=await getCatalogGames(getAssetBasePath(),process.defaultApp,{hydrateKeys:result.keys,filters,mediaStorageMode:getMediaStorageMode()})
    const games=await withBrowsePresentation(hydrated.games||[])
    const byKey=new Map(games.map(game=>[game.catalogKey,game]))
    return {...result,games:result.keys.map(key=>byKey.get(key)).filter(Boolean)}
  })

  // The direct launcher still uses the same source access and acquisition filters.
  ipcMain.handle('get-catalog-games', async (event, args = {}) => {
    if (!BROWSE_MODE_ENABLED) {
      return { games: [], offset: 0, hasMore: false, total: 0 }
    }
    const rawOffset = Number.parseInt(args?.offset, 10)
    const rawLimit = Number.parseInt(args?.limit, 10)
    const offset = Number.isInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0
    const limit = Number.isInteger(rawLimit)
      ? Math.min(1000, Math.max(50, rawLimit))
      : 250
    const result = await getCatalogGames(
      getAssetBasePath(),
      process.defaultApp,
      {
        ...(args?.options || {}),
        offset,
        limit,
        includeTotal: args?.includeTotal === true,
        filters: applyBrowseBlacklist(args?.filters || {}, ctx.appConfig),
        recommendationWeights: resolveRecommendationWeights(ctx.appConfig?.Recommendations?.presets,
          args?.options?.recommendedOrder && args?.options?.discoveryQueue
            ? args.options.recommendationPreset ?? args?.filters?.recommendationPreset
            : args?.filters?.recommendationPreset),
        search: args?.search || {},
        mediaStorageMode: getMediaStorageMode(),
        // Notify only after a complete published score generation is usable.
        onRecommendationCacheReady: payload => BrowserWindow.getAllWindows().forEach(win => {
          if (!win.isDestroyed()) win.webContents.send('recommendation-cache-ready', payload)
        }),
      },
    )
    if (Array.isArray(result)) return await withBrowsePresentation(result)
    return { ...result, games: await withBrowsePresentation(result.games || []) }
  })

  // Count-only variant of get-catalog-games — runs just the COUNT query,
  // skipping the (minimum 50-row) page fetch entirely. Used by the saved
  // filters panel to show how many catalog entries a filter would actually
  // match while in Browse mode, without paying for full rows it won't use.
  ipcMain.handle('get-catalog-count', async (event, args = {}) => {
    if (!BROWSE_MODE_ENABLED) return { total: 0 }
    const result = await getCatalogGames(
      getAssetBasePath(),
      process.defaultApp,
      {
        ...(args?.options || {}),
        offset: 0,
        limit: 50,
        countOnly: true,
        filters: applyBrowseBlacklist(args?.filters || {}, ctx.appConfig),
        recommendationWeights: resolveRecommendationWeights(ctx.appConfig?.Recommendations?.presets,
          args?.options?.recommendedOrder && args?.options?.discoveryQueue
            ? args.options.recommendationPreset ?? args?.filters?.recommendationPreset
            : args?.filters?.recommendationPreset),
        search: args?.search || {},
        mediaStorageMode: getMediaStorageMode(),
      },
    )
    return { total: Number(result?.total || 0) }
  })

  // One Browse entry by catalog ref. Single-row fetch so a banner click
  // doesn't page the catalog.
  ipcMain.handle('get-catalog-entry', async (_, ref) => {
    if (!BROWSE_MODE_ENABLED) return { success: false, error: 'Browse is not available' }
    const raw = typeof ref === 'string' ? ref : ref?.ref
    const parsed = parseCatalogRef(raw)
    if (!parsed) return { success: false, error: 'Unknown catalog entry' }
    try {
      const result = await getCatalogGames(
        getAssetBasePath(),
        process.defaultApp,
        {
          hydrateKeys: [`${parsed.kind}:${parsed.id}`],
          offset: 0,
          limit: 1,
          mediaStorageMode: getMediaStorageMode(),
        },
      )
      const game = result?.games?.[0] || null
      if (!game) return { success: false, error: 'Catalog entry not found' }
      return { success: true, game: await withMedia(game) }
    } catch (err) {
      return { success: false, error: err?.message || String(err) }
    }
  })

  ipcMain.handle('wishlist-add', async (_, entry = {}) => {
    return await addWishlistEntry(entry)
  })

  ipcMain.handle('wishlist-remove', async (_, identity = {}) => {
    return await removeWishlistEntry(identity)
  })

  ipcMain.handle('wishlist-toggle', async (_, entry = {}) => {
    return await toggleWishlistEntry(entry)
  })

  ipcMain.handle('wishlist-check', async (_, identity = {}) => {
    return await isWishlistEntry(identity)
  })

  ipcMain.handle('wishlist-list', async () => {
    const entries = await withMedia(await getWishlistEntries())
    return await withWishlistArtwork(require('../db/index').db, getAssetBasePath(), entries)
  })

  ipcMain.handle('wishlist-identities', async () => {
    return await getWishlistEntryIdentities()
  })

  // Used by the detail page's Blacklist button. The broadcast carries
  // removedFromWishlist because blacklisting can also delete a wishlist row, and
  // the main window must refresh its wishlist state from that one event rather
  // than a second wishlist-updated that would refetch Browse again.
  ipcMain.handle('blacklist-add', async (_, entry = {}) => {
    const result = await addBlacklistEntry(entry)
    broadcastBlacklistUpdated({ removedFromWishlist: result.removedFromWishlist === true })
    return result
  })

  // Called from Settings > Blacklist. The title has to reappear in Browse in the
  // main window, which is a different window from the one that made the call.
  ipcMain.handle('blacklist-remove', async (_, identity = {}) => {
    const result = await removeBlacklistEntry(identity)
    broadcastBlacklistUpdated({ removedFromWishlist: false })
    return result
  })

  // Rules live apart from named view presets and are read live from any window.
  ipcMain.handle('browse-blacklist-rules', () => readBrowseBlacklist(ctx.appConfig))

  // Persist before broadcasting; a failed write must not change the current Browse query.
  ipcMain.handle('browse-blacklist-edit', (_, action) => {
    const nextConfig = editBrowseBlacklist(ctx.appConfig, action)
    writeConfigAtomic(configPath, nextConfig)
    ctx.appConfig = nextConfig
    broadcastBlacklistUpdated({ removedFromWishlist: false })
    return readBrowseBlacklist(nextConfig)
  })

  // Raw rows, deliberately not passed through withMedia: the Settings list only
  // shows a small remote thumbnail, and localising media for every entry is work
  // the list does not need.
  ipcMain.handle('blacklist-list', async () => {
    return await getBlacklistEntries()
  })

  ipcMain.handle('validate-library-paths', async (event) => {
    if (ctx.activeLibraryValidation?.running) {
      return { success: true, alreadyRunning: true }
    }
    const sender = event.sender
    ctx.activeLibraryValidation = { running: true, canceled: false }
    setImmediate(async () => {
      try {
        const recordIds = await getGameRecordIds()
        let processed = 0
        for (const recordId of recordIds) {
          if (ctx.activeLibraryValidation?.canceled) break
          const game = await getGame(recordId, getAssetBasePath(), process.defaultApp, getMediaStorageMode())
          processed++
          if (!sender.isDestroyed()) {
            sender.send('library-validation-progress', { processed, total: recordIds.length })
            if (game) sender.send('game-updated', await withMedia(game))
          }
          if (processed % 25 === 0) await new Promise(resolve => setTimeout(resolve, 0))
        }
      } catch (err) {
        console.error('Library path validation failed:', err)
        if (!sender.isDestroyed()) {
          sender.send('library-validation-progress', { error: err.message, processed: 0, total: 0 })
        }
      } finally {
        ctx.activeLibraryValidation = null
      }
    })
    return { success: true }
  })

  ipcMain.handle('get-unique-filter-options', async () => {
    return await getUniqueFilterOptions()
  })

  // Edits from the game properties window. recordBaseEdits is what distinguishes
  // a user edit from the importer/scanner writes that also call updateGame():
  // only a user edit should mark Title/Engine/Developer as changed.
  //
  // (The previous getAssetBasePath()/process.defaultApp arguments here were
  // vestigial — updateGame has never read a second or third positional arg.)
  ipcMain.handle('update-game', async (event, game) => {
    return await updateGame(game, { recordBaseEdits: true })
  })

  ipcMain.handle('update-version', async (event, version, record_id) => {
    try {
      const result = await updateVersion(version, record_id)
      emitGameUpdated(record_id)
      return { success: true, ...result }
    } catch (err) {
      console.error('update-version failed:', err)
      return { success: false, error: err.message || 'Failed to update version' }
    }
  })

  ipcMain.handle('set-selected-game-version', async (event, { recordId, versionId }) => {
    try {
      return await setSelectedGameVersion(recordId, versionId)
    } catch (err) {
      console.error('set-selected-game-version failed:', err)
      return { success: false, error: err.message || 'Failed to save selected version' }
    }
  })

  ipcMain.handle('recalculate-version-size', async (event, { recordId, version, gamePath }) => {
    try {
      if (!recordId || !version || !gamePath) {
        return { success: false, error: 'Missing version path details' }
      }
      const result = await calculatePathSize(gamePath)
      if (result.missing) {
        return { success: false, missing: true, error: 'Path is missing' }
      }
      await updateFolderSize(recordId, version, result.sizeBytes || 0)
      emitGameUpdated(recordId)
      return {
        success: true,
        folder_size: result.sizeBytes || 0,
        warnings: result.errors || [],
      }
    } catch (err) {
      console.error('recalculate-version-size failed:', err)
      return { success: false, error: err.message }
    }
  })

  // Both of these read ctx.appConfig rather than the destructured `appConfig`
  // snapshot: saving settings replaces ctx.appConfig wholesale, so the snapshot
  // goes stale the moment the games folder is set.
  ipcMain.handle('get-default-game-folder', async () => {
    return (ctx.appConfig || appConfig)?.Library?.gameFolder || ''
  })

  ipcMain.handle('set-default-game-folder', async (event, newPath) => {
    const currentConfig = ctx.appConfig || appConfig || {}
    const newConfig = { ...currentConfig, Library: { ...currentConfig.Library, gameFolder: newPath } }
    writeConfigAtomic(configPath, newConfig)
    ctx.appConfig = newConfig
    return { success: true }
  })

  // Lets a window that mounts while a game is already running show RUNNING
  // instead of PLAY (e.g. navigating away from the detail page and back).
  ipcMain.handle('get-running-games', async () => getRunningGames())

  // ── Tag overrides ────────────────────────────────────────────────────────
  // Tags come from the catalog; a user can add to and remove from that list.
  // Their edit is stored as a snapshot and wins until reset, which restores the
  // catalog list. get-tag-state also returns catalogTags so the UI can show
  // what a reset would go back to, and can seed the editor from the DB list.
  ipcMain.handle('get-tag-state', async (event, recordId) => {
    try {
      return await getCanonicalTagEditorState(recordId,{withholdLc:await require('../db/gamesPlusGate').shouldWithholdLcMediaForRecord(recordId)})
    } catch (err) {
      console.error('get-tag-state failed:', err)
      return { recordId, tags: [], catalogTags: [], overridden: false, added: [], removed: [] }
    }
  })

  ipcMain.handle('set-tag-override', async (event, { recordId, tags } = {}) => {
    try {
      // Routed through updateGame so tag_mappings is rebuilt in the same step;
      // the filter sidebar and library query both read tag_mappings, so writing
      // the override alone would leave search disagreeing with the detail page.
      await updateGame({ record_id: recordId, tags:await canonicalEditorInput(recordId,tags) })
      emitGameUpdated(recordId)
      return { success: true, ...(await getCanonicalTagEditorState(recordId,{withholdLc:await require('../db/gamesPlusGate').shouldWithholdLcMediaForRecord(recordId)})) }
    } catch (err) {
      console.error('set-tag-override failed:', err)
      return { success: false, error: err.message }
    }
  })

  // Autocomplete source. Cached per call is fine: the list is small and this is
  // only hit when a tag field is focused.
  ipcMain.handle('get-known-tag-entries',async()=>{
    try{return (await getKnownTagEntries()).map(({tag,display,searchLabels})=>({tag,display,searchLabels}))}
    catch(error){console.warn('Known tag suggestions unavailable:',error.message);return []}
  })
  // Legacy string suggestions remain available to existing tag editors and callers.
  ipcMain.handle('get-known-tags', async () => {
    try {
      return await getKnownTags()
    } catch (err) {
      console.error('get-known-tags failed:', err)
      return []
    }
  })

  // Canonical mapping edits are previewed, then committed as a single local
  // revision. Rebuild the derived index in the background, with live fallback.
  const creatorAccess=()=>({browse:BROWSE_MODE_ENABLED&&ctx.appConfig?.NSFW?.enabled===true,plus:require('../accounts/accountStore').hasGamesPlusAccess()})
  // Resolve the origin against trusted DB rows; preserve acquisition and source access when listing its creator.
  ipcMain.handle('get-creator-page',async(_,payload={})=>{
    const db=dbModule.db,access=creatorAccess(),id=Number(payload.recordId)
    const offset=Math.max(0,Math.min(1000000,Math.floor(Number(payload.offset)||0))),limit=100
    const {resolver,revision}=await readCreatorSnapshot(db)
    let target
    if(Number.isSafeInteger(id)&&id>0){
      target=hydrateCreator(resolver,await getGame(id,getAssetBasePath(),process.defaultApp,getMediaStorageMode()))
    }else if(access.browse&&typeof payload.catalogKey==='string'&&/^(atlas|steam|gog):[1-9]\d*$/.test(payload.catalogKey)){
      const result=await getCatalogGames(getAssetBasePath(),process.defaultApp,{hydrateKeys:[payload.catalogKey],creatorProjection:true,mediaStorageMode:getMediaStorageMode()})
      target=result.games?.find(row=>row.catalogKey===payload.catalogKey)
    }
    if(!target?.creatorIdentity)throw Error('No verified developer credit is available for this title.')
    const scope=await creatorLibraryScope(db,(await getCatalogIndexStatus()).ready)
    const local=await localCreatorRecords(db,target.creatorIdentity,scope)
    const ids=[...local.installed.slice(offset,offset+limit),...local.owned.slice(offset,offset+limit)]
    const rows=ids.length?await withMedia(await getGames(getAssetBasePath(),process.defaultApp,0,null,{includeUninstalled:true,skipPathValidation:true,mediaStorageMode:getMediaStorageMode()},ids)):[]
    const byId=new Map(rows.map(row=>[Number(row.record_id),row]))
    const hydrate=(ids,installed)=>ids.slice(offset,offset+limit).map(id=>byId.get(id)).filter(Boolean).map(row=>({...row,isInstalled:installed,hasInstalledVersion:installed}))
    const remote=access.browse&&!target.creatorIdentity.startsWith('creator-source:["local"')?await getCatalogGames(getAssetBasePath(),process.defaultApp,{offset,limit,includeTotal:true,filters:{creatorIdentityKey:target.creatorIdentity,creatorRemoteOnly:true,browseSort:'titleAsc'},mediaStorageMode:getMediaStorageMode()}):{games:[],total:0}
    const links=await readCreatorLinks(db,target.creatorIdentity,target.creatorId,access)
    const now=creatorAccess()
    if(now.browse!==access.browse||now.plus!==access.plus||(await readCreatorSnapshot(db)).revision!==revision)throw Error('Creator or source access changed. Refresh the page.')
    return {identity:target.creatorIdentity,name:target.creatorDisplay||target.creator,creatorId:target.creatorId||null,revision,links,
      installed:hydrate(local.installed,true),owned:hydrate(local.owned,false),catalog:await withBrowsePresentation(remote.games||[]),
      totals:{installed:local.installed.length,owned:local.owned.length,catalog:remote.total||0},offset,limit,browseAvailable:access.browse}
  })
  // Approve only an observed, currently accessible profile URL; renderer cannot supply or guess the destination.
  ipcMain.handle('change-creator-link',async(_,payload)=>{
    try{
      const result=await changeCreatorLink(dbModule.db,payload,creatorAccess())
      BrowserWindow.getAllWindows().forEach(win=>{if(!win.isDestroyed())win.webContents.send('creator-identities-changed')})
      return result
    }catch(error){return {success:false,error:error.message}}
  })
  // Return only personal, confirmed identity mappings; provider discovery is a separate gated query.
  ipcMain.handle('get-creator-manager',async()=>readCreatorState(dbModule.db))
  // Bounded local source selection; never fetch provider pages or expose gated catalog records.
  ipcMain.handle('search-creator-credits',async(_,payload)=>{
    const access=creatorAccess(),rows=await searchCreatorCredits(dbModule.db,payload,access),now=creatorAccess()
    return access.browse===now.browse&&access.plus===now.plus?rows:[]
  })
  // Recheck revision and source access at commit, then invalidate ranking and refresh other windows.
  ipcMain.handle('save-creator-change',async(_,payload)=>{
    try{
      const state=await applyCreatorChange(dbModule.db,payload?.revision,payload?.change,entry=>authorizeCreatorCredit(dbModule.db,entry,creatorAccess()))
      require('../db/catalogRecommendations').invalidateAffinityProfile(dbModule.db)
      BrowserWindow.getAllWindows().forEach(win=>{if(!win.isDestroyed())win.webContents.send('creator-identities-changed')})
      return {success:true,state}
    }catch(error){return {success:false,error:error.message}}
  })

  // Canonical mapping edits are previewed, then committed as a single local revision.
  ipcMain.handle('get-tag-manager',async()=>readTagManager(dbModule.db))
  // One sparse label lookup per window, not repeated alias arrays in every game.
  ipcMain.handle('get-tag-query-labels',async()=>(await readCanonicalTagSnapshot(dbModule.db)).resolver.queryMap())
  // Review affected source titles and preference conflicts without writing anything.
  ipcMain.handle('preview-tag-mappings',async(_,payload)=>{
    try{return {success:true,...await previewCanonicalTagState(dbModule.db,payload?.revision,payload?.state)}}
    catch(error){return {success:false,error:error.message}}
  })
  const notifyTagRevision=async before=>{
    const after=await readCanonicalTagSnapshot(dbModule.db)
    require('../db/games').resetCachedFilterOptions()
    const notify=()=>BrowserWindow.getAllWindows().forEach(win=>{
      if(!win.isDestroyed())win.webContents.send('canonical-tags-changed')
    })
    notify()
    if(before.generation!==after.generation){
      require('../db/catalogRecommendations').invalidateAffinityProfile(dbModule.db)
      rebuildCatalogIndex({queue:true,onProgress:progress=>BrowserWindow.getAllWindows().forEach(win=>{
        if(!win.isDestroyed())win.webContents.send('catalog-index-progress',progress)
      })}).then(notify).catch(error=>console.warn('Canonical tag index rebuild failed:',error.message))
    }
  }
  // CAS the reviewed revision and rebuild only if canonical matching changed.
  ipcMain.handle('save-tag-mappings',async(_,payload)=>{
    try{
      const before=await readCanonicalTagSnapshot(dbModule.db)
      const state=await saveCanonicalTagState(dbModule.db,payload?.revision,payload?.state)
      await notifyTagRevision(before)
      return {success:true,state}
    }catch(error){return {success:false,error:error.message}}
  })
  // Metadata rules share the canonical revision; aliases and raw tags remain
  // untouched. Draft previews are local read-only and abort superseded work.
  ipcMain.handle('get-metadata-tag-rules',async()=>getMetadataTagRules(dbModule.db))
  const rulePreviews=new WeakMap()
  // One preview per sender; never include protected/disabled Browse sources.
  ipcMain.handle('preview-metadata-tag-rules',async(event,payload)=>{
    const sender=event.sender
    rulePreviews.get(sender)?.abort()
    const controller=new AbortController()
    rulePreviews.set(sender,controller)
    try{return {success:true,...await previewMetadataTagRules(dbModule.db,payload?.revision,payload?.rules,{
      includeCatalog:BROWSE_MODE_ENABLED&&ctx.appConfig?.NSFW?.enabled===true,signal:controller.signal,
    })}}catch(error){return {success:false,error:error.message}}
    finally{if(rulePreviews.get(sender)===controller)rulePreviews.delete(sender)}
  })
  // Explicit Save commits only the structured rules from the reviewed revision.
  ipcMain.handle('save-metadata-tag-rules',async(_,payload)=>{
    try{
      const before=await readCanonicalTagSnapshot(dbModule.db)
      const result=await saveMetadataTagRules(dbModule.db,payload?.revision,payload?.rules)
      await notifyTagRevision(before)
      return {success:true,...result}
    }catch(error){return {success:false,error:error.message}}
  })

  // Global preferences are separate from editing the tags assigned to one title.
  ipcMain.handle('get-tag-preferences', async () => (await readTagPreferenceSnapshot(dbModule.db)).rows)

  // Notify only after the local write commits, so other windows cannot refresh stale values.
  ipcMain.handle('save-tag-preference', async (_,payload) => {
    try {
      const rows = await saveTagPreference(dbModule.db,payload)
      BrowserWindow.getAllWindows().forEach(win=>{
        if (!win.isDestroyed()) win.webContents.send('tag-preferences-changed',rows)
      })
      return {success:true,rows}
    } catch(error) { return {success:false,error:error.message} }
  })

  ipcMain.handle('bulk-edit-tags', async (event, { recordIds, add, remove } = {}) => {
    try {
      const result = await bulkEditTags(recordIds || [], { add, remove })
      if (result.success) {
        // tag_mappings drives filtering, so rebuild it for each record that
        // actually changed, then let every window refresh.
        for (const entry of result.results) {
          if (!entry.changed) continue
          await updateGame({ record_id: entry.recordId, tags: entry.tags })
          emitGameUpdated(entry.recordId)
        }
      }
      return result
    } catch (err) {
      console.error('bulk-edit-tags failed:', err)
      return { success: false, error: err.message }
    }
  })

  ipcMain.handle('reset-tag-override', async (event, recordId) => {
    try {
      const catalogTags = await clearTagOverride(recordId)
      // Rebuild tag_mappings from the catalog list so filters follow the reset.
      await updateGame({ record_id: recordId, f95_tags: catalogTags.join(', ') })
      emitGameUpdated(recordId)
      return { success: true, ...(await getCanonicalTagEditorState(recordId,{withholdLc:await require('../db/gamesPlusGate').shouldWithholdLcMediaForRecord(recordId)})) }
    } catch (err) {
      console.error('reset-tag-override failed:', err)
      return { success: false, error: err.message }
    }
  })

  // Global Linux launch defaults and the installed versions under chosen roots.
  ipcMain.handle('get-linux-launch-defaults', (_event, roots) => {
    if (process.platform !== 'linux') throw new Error('Linux launch defaults are only available on Linux.')
    const defaults = readDefaults(linuxProfileRoot())
    return { defaults, versions: scanRunnerVersions(roots ?? defaults) }
  })

  // Save the settings and rescan folders; never execute discovered tools.
  ipcMain.handle('save-linux-launch-defaults', (_event, input) => {
    if (process.platform !== 'linux') throw new Error('Linux launch defaults are only available on Linux.')
    const defaults = saveDefaults(linuxProfileRoot(), input)
    return { defaults, versions: scanRunnerVersions(defaults) }
  })

  // Load saved overrides without resolving tools or touching a prefix.
  ipcMain.handle('get-linux-launch-profile', (_event, recordId) => {
    if (process.platform !== 'linux') throw new Error('Linux launch profiles are only available on Linux.')
    return readProfile(linuxProfileRoot(), recordId)
  })

  // Saving is separate from launch so editing options cannot start a runner.
  ipcMain.handle('save-linux-launch-profile', (_event, recordId, profile) => {
    if (process.platform !== 'linux') throw new Error('Linux launch profiles are only available on Linux.')
    return saveProfile(linuxProfileRoot(), recordId, profile)
  })

  ipcMain.handle('launch-game', async (event, data) => {
    try {
      return await launchTrustedVersion(data, getTrustedVersion)
    } catch (err) {
      console.error('Error launching game:', err)
      return { success: false, error: err.message }
    }
  })

  // Opens the installation directory of one version in the OS file manager.
  //
  // Delegates rather than resolving here: the context menu path in ipc/windows.js
  // opens the same folders, and two implementations meant two answers to "which
  // version is this" and two ways to fail silently. The reasoning for not going
  // through getTrustedVersion is in electron/library/gameFolder.js.
  //
  // Takes { recordId, versionId } -- versionId is exact where the version string
  // is not. The string is still accepted for callers that predate it.
  ipcMain.handle('open-game-folder', async (event, data) => {
    return await openGameFolderForVersion(data || {})
  })

  ipcMain.handle('open-game-image-folder', async (event, recordId) => {
    try {
      const id = String(recordId ?? '').trim()
      if (!/^\d+$/.test(id)) {
        return { success: false, error: 'A valid game record ID is required.' }
      }

      const imagesRoot = path.resolve(getAssetBasePath(), 'data', 'images')
      const folderPath = path.resolve(imagesRoot, id)
      const relativePath = path.relative(imagesRoot, folderPath)
      if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
        return { success: false, error: 'Resolved image folder is outside the media cache.' }
      }

      await fs.promises.mkdir(folderPath, { recursive: true })
      const openError = await shell.openPath(folderPath)
      if (openError) return { success: false, error: openError }
      return { success: true, path: folderPath }
    } catch (err) {
      return { success: false, error: err.message || String(err) }
    }
  })

  ipcMain.handle('open-game-properties', async (event, recordId, tab) => {
    createGameDetailsWindow(recordId, tab)
    return { success: true }
  })

  // Import rows can supply a file. Reveal it without launching its default application.
  ipcMain.handle('open-directory', (event, dirPath) => require('../utils/localMedia').openDirectory(shell, dirPath))

  // ── Browse catalog index ──────────────────────────────────────────────────
  // Browse filters and sorts against catalog_index rather than the four-branch
  // union, which is what makes the always-on newest-first sort answerable from
  // an index instead of a 32k-row temp b-tree. Status is polled by the renderer
  // so Browse can show build progress instead of an empty grid.
  ipcMain.handle('get-catalog-index-status', async () => {
    try {
      return { success: true, ...(await getCatalogIndexStatus()), inFlight: isRebuildInFlight() }
    } catch (err) {
      console.error('get-catalog-index-status error:', err)
      return { success: false, error: err.message, ready: false }
    }
  })

  // Manual full rebuild (Settings -> Database). Chunked and yielding, so the
  // library stays usable while it runs; progress is streamed to every open
  // window rather than returned, since a large catalog takes a few seconds.
  ipcMain.handle('rebuild-catalog-index', async () => {
    try {
      const summary = await rebuildCatalogIndex({
        onProgress: (payload) => {
          BrowserWindow.getAllWindows().forEach((win) => {
            if (!win.isDestroyed()) win.webContents.send('catalog-index-progress', payload)
          })
        },
      })
      return { success: true, ...summary }
    } catch (err) {
      console.error('rebuild-catalog-index error:', err)
      return { success: false, error: err.message }
    }
  })

  // ── Full client check ─────────────────────────────────────────────────────
  // Read-only. Returns one entry per section with its findings and, where a
  // repair exists, a `willChange` list so the UI can state the effect before the
  // user approves it. Nothing is modified until repair-client-audit-section is
  // called with a specific section id.
  ipcMain.handle('run-client-audit', async (event) => {
    if (clientAuditRun || clientAuditRepairInFlight) return { success: false, error: 'Another check or repair is running.' }
    const controller = new AbortController()
    clientAuditRun = { owner: event.sender, controller }
    try {
      return { success: true, ...(await runClientAudit({ ...ctx, signal: controller.signal })) }
    } catch (err) {
      if (controller.signal.aborted) return { success: false, cancelled: true, error: 'Client check cancelled; nothing was changed.' }
      console.error('run-client-audit error:', err)
      return { success: false, error: err.message, sections: [] }
    } finally {
      clientAuditRun = null
    }
  })

  // Request cancellation of the check started by this renderer. Stops at
  // the next diagnostic checkpoint; never interrupts an unrelated DB write.
  ipcMain.handle('cancel-client-audit', (event) => {
    if (clientAuditRun?.owner !== event.sender) return { success: false }
    clientAuditRun.controller.abort()
    return { success: true }
  })

  ipcMain.handle('repair-client-audit-section', async (event, sectionId) => {
    if (clientAuditRepairInFlight || clientAuditRun) {
      return { success: false, error: 'Another check or repair is already running.' }
    }
    clientAuditRepairInFlight = true
    try {
      const result = await repairClientAuditSection(String(sectionId || ''), ctx, {
        onProgress: (payload) => {
          BrowserWindow.getAllWindows().forEach((win) => {
            if (!win.isDestroyed()) win.webContents.send('catalog-index-progress', payload)
          })
        },
      })
      console.log(`client audit repair [${sectionId}]:`, (result.changes || []).join('; ') || 'no changes')
      return { success: true, section: sectionId, ...result }
    } catch (err) {
      console.error(`repair-client-audit-section (${sectionId}) error:`, err)
      return { success: false, error: err.message }
    } finally {
      clientAuditRepairInFlight = false
    }
  })

  ipcMain.handle('run-db-audit', async () => {
    try {
      return { success: true, ...(await runDatabaseAudit()) }
    } catch (err) {
      console.error('run-db-audit error:', err)
      return { success: false, error: err.message, items: [], summary: { removed: 0, orphaned: 0, unmapped: 0 }, total: 0 }
    }
  })

  // Season/version merge: find and fold multiple local records that share one
  // atlas_id into a single record whose versions carry per-source identity.
  ipcMain.handle('audit-season-merges', async () => {
    try {
      return { success: true, ...(await auditSeasonMerges()) }
    } catch (err) {
      console.error('audit-season-merges error:', err)
      return { success: false, error: err.message, items: [], total: 0 }
    }
  })

  ipcMain.handle('apply-season-merge', async (event, data) => {
    try {
      const atlasId = data?.atlasId
      const survivorRecordId = data?.survivorRecordId ?? null
      if (atlasId == null) throw new Error('atlasId is required')
      const result = await applySeasonMerge(atlasId, survivorRecordId)
      broadcastSeasonMerges([result])
      return { success: true, ...result }
    } catch (err) {
      console.error('apply-season-merge error:', err)
      return { success: false, error: err.message }
    }
  })

  ipcMain.handle('apply-all-season-merges', async () => {
    try {
      const batch = await applyAllSeasonMerges()
      broadcastSeasonMerges(batch.results)
      return { success: true, ...batch }
    } catch (err) {
      console.error('apply-all-season-merges error:', err)
      return { success: false, error: err.message, results: [], total: 0 }
    }
  })

  ipcMain.handle('get-invalid-mapping-count', async () => {
    try {
      return { success: true, count: await getInvalidMappingCount() }
    } catch (err) {
      console.error('get-invalid-mapping-count error:', err)
      return { success: false, error: err.message, count: 0 }
    }
  })

  ipcMain.handle('get-manual-mappings', async (event, recordId) => {
    try {
      return { success: true, mappings: await getManualMappings(recordId) }
    } catch (err) {
      console.error('get-manual-mappings error:', err)
      return { success: false, error: err.message, mappings: {} }
    }
  })

  ipcMain.handle('set-manual-mappings', async (event, { recordId, mappings } = {}) => {
    try {
      const saved = await setManualMappings(recordId, mappings)
      // Keep Steam art/metadata linkage working when a Steam id is set
      // manually — the blob is the record of what the user typed, but Steam
      // data joins through steam_mappings elsewhere.
      const steamId = Number.parseInt(saved.steam_appid ?? saved.steam_id, 10)
      let mappedSteamId = null
      if (Number.isInteger(steamId) && steamId > 0 && typeof addSteamMapping === 'function') {
        try {
          await addSteamMapping(recordId, steamId)
          mappedSteamId = steamId
        } catch (e) { console.warn('addSteamMapping (manual) failed:', e.message) }
      }
      // GOG: same pattern — persist the mapping so art/metadata joins through
      // gog_mappings, then fetch metadata so the details page fills in the box
      // art, description, developer, etc. right away.
      const gogId = Number.parseInt(saved.gog_id ?? saved.gog_appid, 10)
      if (Number.isInteger(gogId) && gogId > 0) {
        try { await addGogMapping(recordId, gogId) } catch (e) { console.warn('addGogMapping (manual) failed:', e.message) }
        try { await fetchAndStoreGogData(null, gogId) } catch (e) { console.warn('fetchAndStoreGogData (manual) failed:', e.message) }
      }
      // A new id brings new remote art; fetch what is not stored yet (#84).
      // Read from ctx at call time: importer.js publishes it after this
      // handler group is registered.
      ctx.startBackgroundMediaFill?.(recordId, 'set-manual-mappings', mappedSteamId)
      return { success: true, mappings: saved }
    } catch (err) {
      console.error('set-manual-mappings error:', err)
      return { success: false, error: err.message }
    }
  })

  // Which metadata fields carry a user override, and what each field would fall
  // back to if that override were cleared. Drives the custom-value markers and
  // per-field revert in the game properties window.
  ipcMain.handle('get-game-overrides', async (event, recordId) => {
    try {
      return await getGameOverrides(recordId)
    } catch (err) {
      console.error('get-game-overrides error:', err)
      return { recordId, fields: [], overriddenCount: 0, error: err.message }
    }
  })

  // Clear specific overrides (pass `fields`) or every override for the title.
  ipcMain.handle('clear-game-overrides', async (event, { recordId, fields = null } = {}) => {
    try {
      const result = await clearGameOverrides(recordId, fields)
      if (result?.success) emitGameUpdated(recordId)
      return result
    } catch (err) {
      console.error('clear-game-overrides error:', err)
      return { success: false, error: err.message, cleared: [] }
    }
  })

  // One-shot: what the startup custom-metadata repair changed, if anything.
  // Returns null when there is nothing to report. Reading it clears it, so the
  // renderer shows the notice once per launch.
  ipcMain.handle('get-startup-repair-summary', async () => {
    try {
      return typeof takeStartupRepairSummary === 'function' ? takeStartupRepairSummary() : null
    } catch (err) {
      console.error('get-startup-repair-summary error:', err)
      return null
    }
  })

  // Moves the last-tracked floor to the catalog maximum. Monotonic, so an empty
  // catalog leaves an already-set floor where it was rather than clearing it.
  ipcMain.handle('clear-last-tracked', async () => {
    try {
      const watermark = await advanceWatermark(LAST_TRACKED_ATLAS_ID_KEY)
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) win.webContents.send('last-tracked-cleared', watermark)
      })
      return { cleared: true, watermark }
    } catch (err) {
      console.error('clear-last-tracked error:', err)
      return { cleared: false }
    }
  })

  // Library-wide audit of the custom metadata table. Pass dryRun to get the
  // report without writing anything.
  ipcMain.handle('validate-game-overrides', async (event, { dryRun = false } = {}) => {
    try {
      const summary = await validateGameMetadataOverrides({ dryRun })
      return { success: true, summary }
    } catch (err) {
      console.error('validate-game-overrides error:', err)
      return { success: false, error: err.message }
    }
  })
}

module.exports = { registerGamesHandlers, launchGame, launchTrustedVersion, broadcastGameDeleted }
