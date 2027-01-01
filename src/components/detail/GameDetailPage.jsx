import LinuxLaunchOptions from './LinuxLaunchOptions.jsx'
import { useState, useEffect, useRef, useMemo } from 'react'
import RatingModal from './RatingModal.jsx'
import {
  PERSONAL_RATING_CATEGORIES,
  computeOnlineRating, computeRatingAverage, readRatingsFromGame,
} from '../../utils/ratingCategories.js'
import { canEditTags as canEditTagsFor } from '../../utils/tagEditing.js'
import { useTagState } from '../../hooks/useTagState.js'
import HeroBanner from './page/HeroBanner.jsx'
import { detailKeyDirection } from '../../utils/detailGalleryNavigation.js'
import ActionBar from './page/ActionBar.jsx'
import LatestVersionToggle from './page/LatestVersionToggle.jsx'
import { ResolvedCoverPanel, DescriptionPanel, hasDescription, useResolvedCoverArt } from './page/InfoPanel.jsx'
import TitleChangelog from './page/TitleChangelog.jsx'
import PreviewLightbox from './page/PreviewLightbox.jsx'
import HoverVideo from './page/HoverVideo.jsx'
import { buildPreviewMedia } from './page/previewMedia.js'
import DetailPanelGrid, { DEFAULT_DETAIL_LAYOUT } from './page/DetailPanelGrid.jsx'
import DetailTagsPanel from './page/DetailTagsPanel.jsx'
import ModsPanel from './page/ModsPanel.jsx'
import RelatedTitles, { normalizeRelatedBannerSize, normalizeRelatedDisplay, useRelatedTitles } from './page/RelatedTitles.jsx'
import { THUMBNAIL_WIDTHS, normalizeThumbnailWidth, thumbnailGridColumns } from './page/thumbnailSizing.js'
import useAdaptivePreviewColumns from './page/useAdaptivePreviewColumns.js'
import DetailMetadataPanel, { DetailMetadataFieldsControl, DEFAULT_DETAIL_METADATA_FIELDS, normalizeDetailMetadataFields } from './page/DetailMetadataPanel.jsx'
import { isSecondaryModeClick, detailFieldForLabel, escClosesDetail } from '../../utils/metadataSearch.js'
import SafeImage from '../ui/SafeImage.jsx'
import ConfirmModal from '../ui/ConfirmModal.jsx'
import { titleDeletionConfirmation } from './titleDeletionConfirmation.js'
import VersionCard from './page/VersionCard.jsx'
import RefreshMediaModal from '../ui/RefreshMediaModal.jsx'
import {
  LAUNCH_STATE, filterOutBanner, formatPlaytime,
  sortVersionsDesc, getRunnableVersions, getDefaultVersion, formatReleaseDate,
  isSteamGame, getMappedSteamAppId, getMappedGogId, resolveDeveloper, formatLanguages, splitCsv,
  seasonLogoOverride,
} from './page/gameDetailUtils.js'
import { buildGroupedGameLinks, gogStoreUrl } from './gameLinks.js'
import { buildThreadUrl } from '../downloads/threadUrl.js'
import { parseExternalIds } from './externalLinks.js'
import InstallSourceModal from './page/InstallSourceModal.jsx'
import PlayVersionModal from './page/PlayVersionModal.jsx'
import { parseSourceOrder, resolveInstallSources } from './page/installSources.js'
import { ExternalLinksBar } from './ExternalLinksSection.jsx'
import ExternalLinksEditor from './ExternalLinksEditor.jsx'
import PlaystatePicker from '../ui/PlaystatePicker.jsx'
import { effectiveTitlePlaystate } from '../../utils/playstates.js'
import { toMediaSrc } from '../../utils/mediaSrc.js'

const isSteamInstallPath = (value) =>
  /(?:^|[\\/])steamapps[\\/]common(?:[\\/]|$)/i.test(String(value || ''))

// Category list now lives in src/utils/ratingCategories.js so the renderer and
// the database cannot disagree about it.
const personalRatingFields = PERSONAL_RATING_CATEGORIES.map(({ key, label, gameKey }) => [
  key,
  label,
  gameKey,
])

const normalizeRatingInput = (value) => {
  if (value === undefined || value === null || value === '') return ''
  const number = Number(value)
  if (!Number.isFinite(number)) return ''
  return String(Math.max(0, Math.min(10, Math.round(number))))
}

const buildPersonalRatingsDraft = (game = {}) =>
  Object.fromEntries(
    personalRatingFields.map(([key, , gameKey]) => [key, normalizeRatingInput(game?.[gameKey])]),
  )

// Zero marks a skipped category. Save it explicitly so averages exclude it.
const getPersonalRatingsPayload = (draft) =>
  Object.fromEntries(
    PERSONAL_RATING_CATEGORIES.map(({ key }) => [key, Number(draft?.[key]) || 0]),
  )

const splitPreviewUrls = (value) => {
  if (Array.isArray(value)) return value.map((url) => String(url || '').trim()).filter(Boolean)
  return String(value || '').split(',').map((url) => url.trim()).filter(Boolean)
}

const getDetailTags = (game = {}) => {
  if(Array.isArray(game.canonicalTags))return game.canonicalTags.map(entry=>entry.display)
  const seen = new Set()
  return [
    ...splitCsv(game.f95_tags),
    ...splitCsv(game.tags),
    ...splitCsv(game.lewdcornerTags || game.lewdcorner_tags),
  ].filter((tag) => {
    const key = tag.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// The renderer pre-fills the field before IPC. Keep its upload handling in
// step with inferCatalogImportVersion, including older compact build numbers.
export const inferImportVersion = (game = {}, sourcePath = '') => {
  const name = String(sourcePath || '').split(/[\\/]/).pop() || ''
  const parent = String(sourcePath || '').split(/[\\/]/).slice(-2, -1)[0] || ''
  const upload = name.replace(/\.[^.]+$/, '')
    .replace(/(^|[-_ ])v\d+-(?=0\.\d+)/i, ' ')
    .replace(/(?:^|[-_ ])(v?0)-(\d+)-(\d+)(?=$|[-_ ](?:public|pc|win(?:dows)?|linux|mac|android|demo|patreon)\b)/i, ' $1.$2.$3')
  const compact = upload.match(/(?:^|[-_ ])v(0\d{2,})(?=$|[-_ ])/i)
  if (compact) {
    const catalog = String(game.latestVersion || game.latest_version || game.version || '').trim()
    const dotted = catalog.match(/\bv?(0\.\d+(?:\.\d+)*)$/i)
    return dotted && dotted[1].replace(/\./g, '') === compact[1] ? catalog : 'v' + compact[1]
  }
  const candidates = [upload, parent, game.latestVersion, game.latest_version, game.version]
  const patterns = [
    /\bv(?:ersion)?[\s._-]*([0-9]+(?:[._-][0-9a-z]+){0,4})\b/i,
    /\b((?:ch|chapter)[\s._-]*[0-9]+[a-z]?)\b/i,
    /\b([0-9]+(?:\.[0-9a-z]+){1,4})\b/i,
  ]
  for (const candidate of candidates) {
    const value = String(candidate || '').trim()
    if (!value) continue
    for (const pattern of patterns) {
      const match = value.match(pattern)
      if (match?.[0]) return match[0]
    }
  }
  return String(game.latestVersion || game.latest_version || 'Unknown').trim() || 'Unknown'
}

const getDroppedPath = async (event) => {
  const files = Array.from(event.dataTransfer?.files || [])
  const items = Array.from(event.dataTransfer?.items || [])
  const file = files[0] || items.find((item) => item.kind === 'file')?.getAsFile?.()
  if (!file) return ''
  if (window.electronAPI.getDroppedFilePath) {
    return window.electronAPI.getDroppedFilePath(file)
  }
  return file.path || ''
}

const getArchiveSourceExtension = (sourcePath = '') => {
  const fileName = String(sourcePath || '').trim().split(/[\\/]/).pop() || ''
  const match = fileName.match(/\.([^.]+)$/)
  return match ? match[1].toLowerCase() : ''
}

const isArchiveSourcePath = (sourcePath = '', archiveExtensions = ['zip', '7z', 'rar']) => {
  const ext = getArchiveSourceExtension(sourcePath)
  return Boolean(ext && archiveExtensions.includes(ext))
}

// Same guard App uses for Backspace: inputs keep the keystroke so Escape
// never navigates away from typing.
const isTextInputTarget = (target) => {
  if (!target) return false
  const tagName = target.tagName?.toLowerCase()
  return tagName === 'input' || tagName === 'textarea' || tagName === 'select' || target.isContentEditable
}

const GameDetailPage = ({ game, onBack, onRefresh, onWishlistChanged, openRatingFor = null,
  onRatingOpened, onOpenRelated = null,onOpenCreator=null,
  // Called after a successful blacklist so App can close this page; the title
  // it shows is about to disappear from Browse.
  onBlacklisted = null,
  // Raised to App so the mirror picker survives navigation. Update All
  // drives it across many games, and a modal owned by this page would
  // drag the detail view along with each one.
  onOpenUpdate = null,
  // Raised to App when a metadata chip is clicked so it can search the grid.
  // Shift-click targets the secondary mode (Library vs Browse).
  onMetadataSearch = null,
  // Falls back to Browse when App passes no click-to-search mode.
  defaultSearchMode = 'browse',
  navigation = null, navigationBlocked = false,
}) => {
  const [previews, setPreviews] = useState([])
  const [movieThumbs, setMovieThumbs] = useState({}) // video url -> steam thumbnail url
  const [previewsLoading, setPreviewsLoading] = useState(false)
  // Preview image URLs that failed to load; excluded from the grid so we never
  // render a broken "unavailable" tile. If everything fails, the section shows
  // the "No previews available" note instead.
  const [failedPreviews, setFailedPreviews] = useState(() => new Set())
  const [isWishlisted, setIsWishlisted] = useState(game?.isWishlisted === true)
  const [wishlistBusy, setWishlistBusy] = useState(false)
  const [blacklistBusy, setBlacklistBusy] = useState(false)
  const [discoveryDownloadBusy, setDiscoveryDownloadBusy] = useState(false)
  const discoveryDownloadPendingRef = useRef(false)
  const [isFavorite, setIsFavorite] = useState(game?.isFavorite === true || game?.is_favorite === 1)
  const [favoriteBusy, setFavoriteBusy] = useState(false)
  const [selectedVersion, setSelectedVersion] = useState(null)
  const [isRefreshingMedia, setIsRefreshingMedia] = useState(false)
  const [refreshModalOpen, setRefreshModalOpen] = useState(false)
  const [externalLinksModalOpen, setExternalLinksModalOpen] = useState(false)
  // Which sources the user has enabled in Settings > Metadata. Null until the
  // config has been read, which is NOT the same as 'none': null means "do not
  // know yet" and resolveInstallSources reads it as "all", so the picker never
  // starts out hiding a source it is merely uninformed about.
  const [metadataSourceOrder, setMetadataSourceOrder] = useState(null)
  const [installSourceModalOpen, setInstallSourceModalOpen] = useState(false)
  const [playPickerRecordId, setPlayPickerRecordId] = useState(null)
  const playPickerOpen = playPickerRecordId !== null && playPickerRecordId === game?.record_id
  const [linuxLaunchRecordId, setLinuxLaunchRecordId] = useState(null)
  const linuxLaunchOpen = linuxLaunchRecordId !== null && linuxLaunchRecordId === game?.record_id
  // Why a folder could not be opened. shell.openPath RESOLVES with an error
  // string rather than throwing, and this result used to be discarded outright,
  // so a click on a folder that had been moved did nothing at all.
  const [folderError, setFolderError] = useState('')
  const [launchState, setLaunchState] = useState(LAUNCH_STATE.IDLE)
  const [lightbox, setLightbox] = useState(null)
  const lightboxIndex = lightbox?.index ?? null
  const [bannerMask, setBannerMask] = useState({ image: 'none', composite: null })
  const [catalogImportPath, setCatalogImportPath] = useState('')
  const [catalogImportVersion, setCatalogImportVersion] = useState('')
  const [catalogImportBusy, setCatalogImportBusy] = useState(false)
  const [catalogImportStatus, setCatalogImportStatus] = useState('')
  const [catalogImportError, setCatalogImportError] = useState('')
  const [catalogImportDragging, setCatalogImportDragging] = useState(false)
  const [catalogImportConflict, setCatalogImportConflict] = useState(null)
  const [catalogDeleteSourceArchive, setCatalogDeleteSourceArchive] = useState(false)
  const [localImportPath, setLocalImportPath] = useState('')
  const [localImportVersion, setLocalImportVersion] = useState('')
  const [localImportBusy, setLocalImportBusy] = useState(false)
  const [localImportStatus, setLocalImportStatus] = useState('')
  const [localImportError, setLocalImportError] = useState('')
  const [localImportDragging, setLocalImportDragging] = useState(false)
  const [localReplaceExisting, setLocalReplaceExisting] = useState(false)
  const [localReplaceVersionId, setLocalReplaceVersionId] = useState('')
  const [localDeleteSourceArchive, setLocalDeleteSourceArchive] = useState(false)
  const [localUseLatestVersion, setLocalUseLatestVersion] = useState(false)
  const [showLocalImportPanel, setShowLocalImportPanel] = useState(false)
  const [localArchiveExtensions, setLocalArchiveExtensions] = useState(['zip', '7z', 'rar'])
  const [personalRatingsDraft, setPersonalRatingsDraft] = useState(() => buildPersonalRatingsDraft(game))
  const [personalRatingsBusy, setPersonalRatingsBusy] = useState(false)
  const [personalRatingsError, setPersonalRatingsError] = useState('')
  const [ratingModalOpen, setRatingModalOpen] = useState(false)
  // In-app confirm/alert modal to avoid native dialogs that steal focus from
  // the BrowserWindow (the root cause of the search-box focus bug after delete).
  const [dialog, setDialog] = useState(null)
  const [dialogBusy, setDialogBusy] = useState(false)
  const showAlert = (title, body) => setDialog({ alert: true, title, body })
  const openConfirm = (opts) => setDialog(opts)
  const closeDialog = () => { if (!dialogBusy) setDialog(null) }
  const runDialogAction = async (action) => {
    setDialogBusy(true)
    try { await action?.() }
    finally { setDialogBusy(false) }
  }

  // Customizable 3-column panel layout (shared across all games, saved to config
  // under Appearance.detailLayout). editingLayout toggles drag-and-drop.
  const [detailLayout, setDetailLayout] = useState(DEFAULT_DETAIL_LAYOUT)
  const [relatedSplit, setRelatedSplit] = useState(false)
  const [relatedBannerSize, setRelatedBannerSize] = useState(480)
  const [relatedDisplay, setRelatedDisplay] = useState('row')
  // Keep fetched groups above the movable grid: toggling editing, dragging the
  // panel or changing card sizing must not refetch the recommendation queries.
  const [panelPrefs, setPanelPrefs] = useState({})
  const showPreviewVideos = panelPrefs.previews?.showVideos === true
  const showPreviewCover = panelPrefs.previews?.showCover === true
  const disabledPanels = Array.isArray(detailLayout.disabledPanels) ? detailLayout.disabledPanels : []
  const coverSrc = useResolvedCoverArt(game, selectedVersion, !disabledPanels.includes('cover') || (!disabledPanels.includes('previews') && showPreviewCover))
  const relatedUnseenOnly = panelPrefs.related?.unseenOnly === true
  const relatedCombined = !relatedSplit && panelPrefs.related?.combined === true
  const related = useRelatedTitles(game, Boolean(onOpenRelated && !navigation?.discovery), relatedUnseenOnly)
  const relatedAvailable = related.groups.creator === null || related.groups.similar === null
    || Boolean(related.groups.creator.length || related.groups.similar.length)
  const [editingLayout, setEditingLayout] = useState(false)
  // The About/description panel is hidden by default; toggled by the info
  // button in the action bar. Its Read More expansion is internal to the panel.
  const [detailFields, setDetailFields] = useState(DEFAULT_DETAIL_METADATA_FIELDS)
  const [versionPickerOpen, setVersionPickerOpen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const panelSaveQueue = useRef(Promise.resolve())
  const [changelogOpen, setChangelogOpen] = useState(false)
  // True once the sticky ActionBar has "stuck" (user scrolled past the hero).
  // Drives moving the Back button from the hero into the ActionBar.
  const [barStuck, setBarStuck] = useState(false)
  const isRunningRef  = useRef(false)
  // Set when the main process reports the game closed. Guards against a
  // fast-exiting game reporting closed *before* the launchGame invoke resolves,
  // which would otherwise leave the button stuck on RUNNING.
  const closedDuringLaunchRef = useRef(false)
  const rootRef       = useRef(null)
  const stickySentinelRef = useRef(null)
  const bannerRef     = useRef(null)
  const bannerDimsRef = useRef(null)
  const browsePreviewCacheRef = useRef(new Map())
  // A deliberate pick takes precedence while this Detail view is open, even
  // if a slower getGame response still contains the previous selection.
  const manualSelectionRecordRef = useRef(null)

  // ── Effects ───────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!game?.record_id) return
    const versions = game.versions || []
    const persisted = versions.find(
      (version) => Number(version.version_id) === Number(game.selected_version_id)
    )
    if (manualSelectionRecordRef.current !== game.record_id) {
      manualSelectionRecordRef.current = null
      // The initial Library tile can carry an older preference. Reconcile
      // again when the full record arrives, until the user makes a choice.
      setSelectedVersion(persisted || getDefaultVersion(versions))
    } else {
      setSelectedVersion((current) => {
        const match = current && versions.find((version) => current.version_id != null
          ? version.version_id === current.version_id
          : version.version === current.version && version.game_path === current.game_path)
        return match || persisted || getDefaultVersion(versions)
      })
    }
    const loadPreviews = async () => {
      setPreviewsLoading(true)
      setFailedPreviews(new Set())
      try {
        if (game.isCatalogEntry === true) {
          // In browse mode the selected season's Steam appid (from the
          // synthesized versions) drives which appid's media we show. Fall back
          // to the game's single steam id.
          const browseSteamAppId = (selectedVersion && selectedVersion.source === 'steam')
            ? (selectedVersion.source_app_id ?? selectedVersion.sourceAppId ?? null)
            : (game.steam_id || game.steam_appid || null)
          const savedArtwork = game.saved_wishlist_artwork || []
          const cacheKey = `${game.wishlist_id || ''}:${savedArtwork.map(({ url }) => url).join('|')}:${game.atlas_id || ''}:${game.f95_id || ''}:${game.lc_id || game.lcId || ''}:${browseSteamAppId || game.steam_id || game.steam_appid || ''}`
          if (browsePreviewCacheRef.current.has(cacheKey)) {
            setPreviews(filterOutBanner(browsePreviewCacheRef.current.get(cacheKey), game.banner_url))
            return
          }
          // Fetch the selected season's media BEFORE reading: the browse query
          // only returns season rows already in the local DB. Trailers are
          // prepended (the browse query returns screenshots only) and their
          // thumbnails feed the movieThumbs map used by the Videos section.
          let trailerUrls = []
          if (browseSteamAppId) {
            try {
              const media = await window.electronAPI.ensureSteamBrowseMedia?.(browseSteamAppId)
              if (media) {
                trailerUrls = (media.trailers || []).map((t) => String(t?.url || '').trim()).filter(Boolean)
                if ((media.trailers || []).length > 0) {
                  setMovieThumbs((prev) => {
                    const next = { ...prev }
                    for (const t of media.trailers) if (t?.url && t?.thumbnail) next[t.url] = t.thumbnail
                    return next
                  })
                }
              }
            } catch (mediaErr) {
              console.warn('Failed to load browse steam media:', mediaErr?.message)
            }
          }
          const urls = await window.electronAPI.getBrowsePreviewUrls?.({
            atlas_id: game.atlas_id,
            f95_id: game.f95_id,
            lc_id: game.lc_id || game.lcId,
            steam_id: browseSteamAppId,
            gog_id: game.gog_id || game.gog_appid,
          })
          const safeUrls = Array.isArray(urls) ? urls : []
          const snapshotPreviews = splitPreviewUrls(game.preview_urls || game.previewUrls)
          const downloadedUrls = new Set(savedArtwork.map(({ remoteUrl }) => remoteUrl))
          // Season trailers first, then the browse query result (which already
          // includes the season's screens), then the snapshot fallback.
          const remote = safeUrls.length === 0 && trailerUrls.length === 0 ? snapshotPreviews : safeUrls
          const merged = [...new Set([...trailerUrls, ...savedArtwork.map(({ url }) => url), ...remote.filter(url => !downloadedUrls.has(url))])]
          browsePreviewCacheRef.current.set(cacheKey, merged)
          setPreviews(filterOutBanner(merged, game.banner_url))
          return
        }
        // Posters are fetched by record so every linked season's trailer gets
        // one, independent of the selected version's appid.
        try {
          const pairs = await window.electronAPI.getSteamMovieThumbnails?.(game.record_id, null) || []
          if (pairs.length > 0) {
            setMovieThumbs((prev) => {
              const next = { ...prev }
              for (const p of pairs) if (p?.url && p?.thumbnail) next[p.url] = p.thumbnail
              return next
            })
          }
        } catch (mediaErr) {
          console.warn('Failed to load record trailers:', mediaErr?.message)
        }
        const urls = await window.electronAPI.getPreviews(game.record_id)
        const localPreviews = Array.isArray(urls) ? urls : []
        setPreviews(filterOutBanner(localPreviews, game.banner_url))
      } catch (err) {
        console.error('Failed to load previews:', err)
        setPreviews([])
      } finally {
        setPreviewsLoading(false)
      }
    }
    loadPreviews()
  }, [game?.record_id, game?.versions, game?.selected_version_id, game?.banner_url, game?.isCatalogEntry, game?.atlas_id, game?.f95_id, game?.lc_id, game?.lcId, game?.steam_id, game?.saved_wishlist_artwork, selectedVersion?.version_id, selectedVersion?.source_app_id, selectedVersion?.sourceAppId])

  // Steam provides a poster thumbnail per trailer; fetch a url->thumbnail map so
  // the Videos section can show it instead of a video first-frame. Real records
  // only (catalog entries have no record_id to query).
  useEffect(() => {
    let cancelled = false
    // Catalog (browse) entries have no record_id to query; their trailer
    // thumbnails are populated on demand by loadPreviews (ensureSteamBrowseMedia).
    // So here we only handle real records; don't clear browse thumbs.
    if (game.isCatalogEntry === true) {
      return undefined
    }
    if (!game?.record_id) {
      setMovieThumbs({})
      return undefined
    }
    ;(async () => {
      try {
        const pairs = await window.electronAPI.getSteamMovieThumbnails?.(game.record_id, null)
        if (cancelled || !Array.isArray(pairs) || pairs.length === 0) return
        // Merge, don't replace: loadPreviews fetches the same record-wide
        // thumbnails in parallel, so replacing here would wipe its entries.
        setMovieThumbs((prev) => {
          const next = { ...prev }
          for (const p of pairs) if (p?.url && p?.thumbnail) next[p.url] = p.thumbnail
          return next
        })
      } catch (err) {
        console.warn('Failed to load movie thumbnails:', err?.message)
      }
    })()
    return () => { cancelled = true }
  }, [game?.record_id, game?.isCatalogEntry, selectedVersion?.version_id, selectedVersion?.source_app_id])

  useEffect(() => {
    setVersionPickerOpen(false)
    setAdvancedOpen(false)
    setLightbox(null)
    // Seed synchronously from the derived flag so the panel renders the correct
    // state immediately — and, when the game prop changes on an already-mounted
    // panel, before the async DB check below has a chance to resolve. Without it,
    // switching games would flash the previous game's wishlist state.
    setIsWishlisted(game?.isWishlisted === true)
    let cancelledWishCheck = false
    if (window.electronAPI?.isWishlistEntry && game) {
      window.electronAPI.isWishlistEntry(game).then((isWish) => {
        // The live DB result is authoritative: it must be able to CLEAR the
        // seeded value, so it is applied outright rather than OR'd into it.
        if (!cancelledWishCheck && typeof isWish === 'boolean') {
          setIsWishlisted(isWish)
        }
      })
    }
    setIsFavorite(game?.isFavorite === true || game?.is_favorite === 1)
    setCatalogImportPath('')
    setCatalogImportVersion(String(game?.latestVersion || game?.latest_version || 'Unknown').trim() || 'Unknown')
    setCatalogImportStatus('')
    setCatalogImportError('')
    setCatalogImportDragging(false)
    setCatalogImportConflict(null)
    setLocalImportPath('')
    setLocalImportVersion('')
    setLocalUseLatestVersion(false)
    setLocalImportStatus('')
    setLocalImportError('')
    setLocalImportDragging(false)
    setLocalReplaceExisting(false)
    setLocalReplaceVersionId('')
    setLocalDeleteSourceArchive(false)
    setShowLocalImportPanel(false)
    const nextRatings = buildPersonalRatingsDraft(game)
    setPersonalRatingsDraft(nextRatings)
    setPersonalRatingsError('')
    setPersonalRatingsBusy(false)
    return () => { cancelledWishCheck = true }
  }, [
    game?.record_id,
    game?.isWishlisted,
    game?.isFavorite,
    game?.is_favorite,
    game?.personalRatingStory,
    game?.personalRatingGraphics,
    game?.personalRatingGameplay,
    game?.personalRatingFappability,
  ])

  useEffect(() => {
    let canceled = false
    const loadImportConfig = async () => {
      try {
        const config = await window.electronAPI.getConfig?.()
        const extensions = String(config?.Library?.extractionExtensions || 'zip,7z,rar')
          .split(',')
          .map((ext) => ext.trim().toLowerCase().replace(/^\./, ''))
          .filter(Boolean)
        if (!canceled && extensions.length > 0) setLocalArchiveExtensions(extensions)
        // Which install sources the user still has enabled. Read from the same
        // config fetch rather than its own, and stored raw so
        // resolveInstallSources applies the null-vs-empty-string rule in one
        // place: an unset key means every source, an empty string means the
        // user removed them all.
        if (!canceled) setMetadataSourceOrder(config?.Metadata?.sourceOrder ?? null)
        // Load the shared detail-panel layout.
        if (!canceled) {
          try { setPanelPrefs(JSON.parse(config?.Appearance?.detailPanelPrefs || '{}') || {}) } catch { setPanelPrefs({}) }
          try { setDetailFields(normalizeDetailMetadataFields(JSON.parse(config?.Appearance?.detailMetadataFields || 'null'))) } catch { setDetailFields(DEFAULT_DETAIL_METADATA_FIELDS) }
          setRelatedSplit(config?.Appearance?.detailRelatedSplit === true || config?.Appearance?.detailRelatedSplit === 'true')
          setRelatedBannerSize(normalizeRelatedBannerSize(config?.Appearance?.detailRelatedBannerSize))
          setRelatedDisplay(normalizeRelatedDisplay(config?.Appearance?.detailRelatedDisplay))
        }
        try {
          const raw = config?.Appearance?.detailLayout
          if (raw && !canceled) {
            const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
            if (parsed && (Array.isArray(parsed.rows) || Array.isArray(parsed.items) || Array.isArray(parsed.columns))) setDetailLayout(parsed)
          }
        } catch (err) {
          console.warn('Failed to parse detail layout:', err)
        }
      } catch (err) {
        console.warn('Failed to load archive extensions:', err)
      }
    }
    loadImportConfig()
    return () => { canceled = true }
  }, [])

  useEffect(() => {
    const findScroller = (el) => {
      let node = el?.parentElement
      while (node) {
        const oy = getComputedStyle(node).overflowY
        if (oy === 'auto' || oy === 'scroll') return node
        node = node.parentElement
      }
      return null
    }
    const scroller = findScroller(rootRef.current)
    if (scroller) scroller.scrollTop = 0
    else rootRef.current?.scrollIntoView?.({ block: 'start' })
  }, [game?.record_id])

  // ── Banner feathering ─────────────────────────────────────────────────────
  const recomputeFeather = () => {
    const c = bannerRef.current
    const dims = bannerDimsRef.current
    if (!c || !dims || !dims.w || !dims.h) return
    const cw = c.clientWidth, ch = c.clientHeight
    if (!cw || !ch) return
    const scale = Math.min(cw / dims.w, ch / dims.h)
    const rw = dims.w * scale, rh = dims.h * scale
    const offX = (cw - rw) / 2, offY = (ch - rh) / 2
    const eps = 1
    const masks = []
    if (offX > eps) {
      const L = (offX / cw) * 100, R = ((offX + rw) / cw) * 100
      const band = (Math.min(48, rw * 0.08) / cw) * 100
      masks.push(`linear-gradient(to right, transparent ${L}%, black ${L + band}%, black ${R - band}%, transparent ${R}%)`)
    }
    if (offY > eps) {
      const T = (offY / ch) * 100, B = ((offY + rh) / ch) * 100
      const band = (Math.min(48, rh * 0.08) / ch) * 100
      masks.push(`linear-gradient(to bottom, transparent ${T}%, black ${T + band}%, black ${B - band}%, transparent ${B}%)`)
    }
    if (masks.length === 0) setBannerMask({ image: 'none', composite: null })
    else setBannerMask({ image: masks.join(', '), composite: masks.length > 1 ? 'intersect' : null })
  }

  useEffect(() => {
    setBannerMask({ image: 'none', composite: null })
    bannerDimsRef.current = null
    window.addEventListener('resize', recomputeFeather)
    return () => window.removeEventListener('resize', recomputeFeather)
  }, [game?.record_id, game?.banner_url])

  // Detect when the sticky ActionBar has stuck: a zero-height sentinel sits just
  // above the bar; once it scrolls out of the top of the scroll viewport, the
  // bar is pinned and we move the Back button into it.
  useEffect(() => {
    const sentinel = stickySentinelRef.current
    if (!sentinel || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      ([entry]) => setBarStuck(!entry.isIntersecting),
      { threshold: 0 },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [game?.record_id])

  useEffect(() => {
    if (!game?.record_id) return
    const handleGameUpdated = (event, payload) => {
      const updatedId = typeof payload === 'object' ? payload?.record_id : payload
      if (updatedId !== game.record_id) return
      // Deliberately does NOT touch launchState: game-updated also fires at
      // launch *start* (last_played), which is what used to snap the button
      // straight back to PLAY. game-run-state owns that state now.
      onRefresh?.(game.record_id)
    }
    const removeListener = window.electronAPI.onGameUpdated(handleGameUpdated)
    return () => {
      if (typeof removeListener === 'function') removeListener()
      else window.electronAPI.removeAllListeners?.('game-updated')
    }
  }, [game?.record_id, onRefresh])

  // Escape closes the page, but only when nothing else owns the key: the
  // lightbox closes itself and open modals keep focus.
  useEffect(() => {
    const modalOpen = versionPickerOpen || advancedOpen || changelogOpen || ratingModalOpen || refreshModalOpen || installSourceModalOpen || playPickerOpen || externalLinksModalOpen || linuxLaunchOpen || Boolean(folderError) || Boolean(dialog)
    const onKey = (event) => {
      if (navigation && !navigation.discovery && !navigation.queueMode && !navigation.busy) {
        const direction = detailKeyDirection(event, { blocked: navigationBlocked || modalOpen || lightboxIndex !== null || editingLayout || wishlistBusy || blacklistBusy })
        if (direction) {
          event.preventDefault()
          if (navigation.index + direction >= 0 && navigation.index + direction < navigation.total) navigation.onMove(direction)
          return
        }
      }
      if (event.key !== 'Escape') return
      if (!escClosesDetail({
        consumed: event.defaultPrevented === true,
        lightboxOpen: lightboxIndex !== null,
        modalOpen,
        inTextInput: isTextInputTarget(event.target),
      })) return
      onBack?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightboxIndex, versionPickerOpen, advancedOpen, changelogOpen, ratingModalOpen, refreshModalOpen, installSourceModalOpen, playPickerOpen, externalLinksModalOpen, linuxLaunchOpen, folderError, dialog, onBack, navigation, navigationBlocked, editingLayout, wishlistBusy, blacklistBusy])

  // Authoritative launch state, driven by the main process: RUNNING is held for
  // the lifetime of the game process (tracked launches) and released on exit.
  // Matched on record id only — the title is running whichever version it is.
  useEffect(() => {
    const recordId = game?.record_id
    if (!recordId) return
    let cancelled = false

    // Switching records starts from a clean slate; the query below re-asserts
    // RUNNING if this particular title happens to be running.
    isRunningRef.current = false
    closedDuringLaunchRef.current = false
    setLaunchState(LAUNCH_STATE.IDLE)

    const applyRunState = (running) => {
      isRunningRef.current = running
      if (!running) closedDuringLaunchRef.current = true
      setLaunchState(running ? LAUNCH_STATE.RUNNING : LAUNCH_STATE.IDLE)
    }

    // A game may already be running when this page mounts.
    ;(async () => {
      try {
        const rows = await window.electronAPI.getRunningGames?.()
        if (cancelled || !Array.isArray(rows)) return
        if (rows.some((row) => String(row?.recordId) === String(recordId))) {
          isRunningRef.current = true
          setLaunchState(LAUNCH_STATE.RUNNING)
        }
      } catch (err) {
        console.warn('Failed to read running games:', err?.message)
      }
    })()

    const removeListener = window.electronAPI.onGameRunState?.((payload) => {
      if (cancelled || String(payload?.recordId) !== String(recordId)) return
      applyRunState(payload?.running === true)
    })

    return () => {
      cancelled = true
      if (typeof removeListener === 'function') removeListener()
    }
  }, [game?.record_id])

  // ── Derived state ─────────────────────────────────────────────────────────
  const runnableVersions = getRunnableVersions(game)
  const actionVersion = selectedVersion || getDefaultVersion(game.versions || [])
  const canManageLocalTitle = game.isMetadataOnly !== true && game.isCatalogEntry !== true
  // See src/utils/tagEditing.js for why Browse rows are read-only.
  const tagsEditable = canEditTagsFor(game)
  const canManageFavorite = canManageLocalTitle && Boolean(Number.parseInt(game.record_id, 10) > 0)
  const canManagePersonalRatings = canManageFavorite
  // Opened from a context menu in the grid or tree: App.jsx selects the game and
  // passes its id through, and this clears the request so re-selecting the same
  // title later does not reopen the modal.
  useEffect(() => {
    if (!openRatingFor || openRatingFor !== game?.record_id) return
    if (canManagePersonalRatings) {
      setPersonalRatingsError('')
      setRatingModalOpen(true)
    }
    onRatingOpened?.()
  }, [openRatingFor, game?.record_id, canManagePersonalRatings, onRatingOpened])
  // Title playstate: explicit override on the game wins; otherwise derived from
  // the versions. `game.playstate` is the raw override; effectivePlaystate is
  // provided by the backend but recomputed here so optimistic UI stays correct.
  const titlePlaystate = effectiveTitlePlaystate(game.playstate, game.versions || [])
  const titlePlaystateIsDerived = !game.playstate && !!titlePlaystate
  // Wishlist rows are catalog rows (electron/db/wishlist.js sets isCatalogEntry),
  // so the catalog flag alone covers them. The old isWishlistEntry flag is gone.
  const canManageWishlist = game.isCatalogEntry === true
  // Same rule as the context menu (gameContextMenu.js): the Browse exclusion
  // never hides an installed title, so the button is not offered for one.
  const canBlacklist = canManageWishlist && game.hasInstalledVersion !== true
  const gogId = getMappedGogId(game)
  const importPanelMode = canManageWishlist ? 'catalog' : 'local'
  const latestVersion = game.latestVersion || game.latest_version || ''
  const versionOptions = sortVersionsDesc(game.versions || [])

  const galleryCover = showPreviewCover ? coverSrc : null
  const mediaGallery = useMemo(() => buildPreviewMedia(previews, failedPreviews, galleryCover), [previews, failedPreviews, galleryCover])
  const videoPreviews = mediaGallery.filter(item => item.type === 'video')
  const previewTiles = mediaGallery.filter(item => item.type !== 'video' || showPreviewVideos)
  // Snapshot this exact ordered set when the viewer opens; an asynchronously
  // resolved cover or a failed background thumbnail must not move its index.
  const openMedia = index => setLightbox({ items: mediaGallery, index })
  const moveMedia = offset => setLightbox(current => current ? {
    ...current, index: (current.index + offset + current.items.length) % current.items.length,
  } : null)
  const videoTile = ({ url, index, youtubeId }) => youtubeId ? (
    <button type="button" className="border border-border hover:border-accent relative w-full h-full overflow-hidden bg-black"
      title="Click to play trailer" aria-label={'Trailer ' + (index + 1)} onClick={() => openMedia(index)}>
      <SafeImage src={movieThumbs[url] || 'https://i.ytimg.com/vi/' + youtubeId + '/hqdefault.jpg'} alt="" fallbackMode="hidden"
        style={{ width: '100%', height: '100%', objectFit: 'cover' }}/>
      <span className="absolute inset-0 flex items-center justify-center bg-black/25 pointer-events-none">
        <i className="fas fa-play-circle text-4xl text-white" aria-hidden="true"/>
      </span>
    </button>
  ) : (
    <button type="button" className="w-full h-full block" aria-label={'Trailer ' + (index + 1)} onClick={() => openMedia(index)}>
      <HoverVideo src={toMediaSrc(url)} poster={movieThumbs[url] || ''}/>
    </button>
  )

  const steamAppId = getMappedSteamAppId(game)
  // Version-aware Steam identity: when the selected/acted-on version is itself a
  // Steam version, its source_app_id is the appid to install/launch/uninstall —
  // not the title-level mapping. This lets a title hold an F95 version and a
  // Steam version side by side, with the buttons acting on whichever is
  // selected. Falls back to the title mapping for legacy Steam records that
  // predate per-version source tagging.
  const actionVersionIsSteam =
    actionVersion?.source === 'steam' ||
    (!actionVersion?.source && isSteamInstallPath(actionVersion?.game_path))
  const activeSteamAppId = actionVersionIsSteam
    ? String(actionVersion.source_app_id ?? actionVersion.sourceAppId ?? steamAppId)
    : steamAppId
  // A selected missing Steam season must never launch another installed season.
  // Keep the usual multi-source install picker for an untouched uninstalled title.
  const specificSteamInstall = launchState === LAUNCH_STATE.IDLE && actionVersionIsSteam
    && /^\d+$/.test(activeSteamAppId) && (actionVersion.isInstalled === false || actionVersion.installState === 'missing')
    && (runnableVersions.length > 0 || manualSelectionRecordRef.current === game.record_id)
  const canLaunch = runnableVersions.length > 0 && !specificSteamInstall
  const canInstallFromDetail = !canLaunch && (canManageWishlist || canManageLocalTitle || game.hasInstalledVersion === false)
  const steam = isSteamGame(game)
  const developer = resolveDeveloper(game)
  const categories = splitCsv(game.category)
  const detailTags = getDetailTags(game)
  // Forwards a tag-chip click to App as a grid search. Null-safe so the panel
  // renders read-only chips even where App does not pass a search handler.
  const onSearchTag = (tag, event) =>
    onMetadataSearch?.({ field: 'tag', value: tag, secondaryMode: isSecondaryModeClick(event) }, event)
  // Forwards a Details-row click the same way. Only index-covered rows arrive
  // here; anything else stays plain text and never calls this.
  const onSearchDetail = (label, token, event) =>
    onMetadataSearch?.({ field: detailFieldForLabel(label), value: token, secondaryMode: isSecondaryModeClick(event) }, event)
  // Community scores are 0-5 at source; computeOnlineRating converts to 0-10.
  const onlineRating = computeOnlineRating({
    f95Rating: game.rating,
    lewdcornerRating: game.lewdcornerRating,
  })
  const onlineRatingSources = [
    Number(game.rating) > 0 ? 'F95' : null,
    Number(game.lewdcornerRating) > 0 ? 'LewdCorner' : null,
  ].filter(Boolean)
  // onSaved refreshes the record so the library grid and filter sidebar pick up
  // the new tag list rather than showing a stale one until the next navigation.
  const tagState = useTagState(game?.record_id, {
    onSaved: () => onRefresh?.(game?.record_id),
  })
  // The editor's fresh raw entries win after a manual edit. Only the rule
  // contributions come from the game projection; never seed the editor with
  // derived-only identities or an automatic tag could become permanent.
  const ruleTags = Array.isArray(game.canonicalTags) ? game.canonicalTags.filter(entry => entry.ruleIds?.length) : []
  const displayCanonicalTags = canManageLocalTitle && Array.isArray(tagState.entries)
    ? [
      ...tagState.entries.map(entry => {
        const derived = ruleTags.find(row => row.tag === entry.tag)
        return derived ? {...entry,ruleIds:derived.ruleIds,derivedOnly:false} : entry
      }),
      ...ruleTags.filter(entry => !tagState.entries.some(raw => raw.tag === entry.tag)).map(entry => ({...entry,derivedOnly:true})),
    ]
    : game.canonicalTags
  const totalTitlePlaytime = game.totalPlaytime ?? game.total_playtime

  // Comprehensive Details card. Only known fields render (empties filtered).
  // Rules: collapse long language lists; hide Translations for Steam (its
  // language list already covers it); Category renders specially for Steam.
  const metadataRows = [
    ['Total Playtime', formatPlaytime(totalTitlePlaytime)],
    ['Developer', developer],
    ['Publisher', game.publisher],
    ['Release Date', formatReleaseDate(game)],
    ['Status', game.status],
    ['Engine', game.engine],
    ['Genre', game.genre],
    ['Language', formatLanguages(game.language)],
    ...(steam ? [] : [['Translations', game.translations]]),
    ['Voice', game.voice],
    ['OS', game.os],
    ['Censored', game.censored],
    ['Rating', game.rating || game.lewdcornerRating],
    ['Likes', game.likes || game.lewdcornerLikes],
    ['Views', game.views || game.lewdcornerViews],
    ['LewdCorner Tier', game.lewdcornerTier],
    ['LewdCorner Prefixes', game.lewdcornerPrefixes],
    // Non-steam category stays a normal inline row; steam renders as a list.
    ...(steam ? [] : [['Category', game.category]]),
  ].filter(([, v]) => v !== undefined && v !== null && v !== '')

  const localImportIsArchive = isArchiveSourcePath(localImportPath, localArchiveExtensions)

  // Folded so DLC render under the game they belong to instead of as a flat
  // run of identical Steam rows. The flat list stays for anything counting links.
  const externalLinkGroups = buildGroupedGameLinks(game)
  // Shared with RatingModal and electron/db/ratingCategories.js rather than
  // averaged here, because a private copy is exactly how this diverged: the
  // local one counted an unrated 0 as a score of zero and dragged the average
  // down, so the page and the modal open on top of it disagreed.
  const personalRatingsOverall = computeRatingAverage(personalRatingsDraft)

  // While viewing an uninstalled Steam game, poll every 15s to see if Steam has
  // finished installing it (e.g. after the Install button handed off to Steam).
  // When the state flips, the backend heals the version path and we refresh the
  // page so the Play button and installed UI appear without a manual reload.
  // An empty title can acquire its first Steam version. A missing local
  // version must never inherit the title's Steam mapping during this poll.
  const canPollSteam = !actionVersion || actionVersionIsSteam
  useEffect(() => {
    if (!canPollSteam || !activeSteamAppId || canLaunch || !game?.record_id) return undefined
    let cancelled = false
    const versionName = actionVersion?.version
    const tick = async () => {
      try {
        const res = await window.electronAPI.steamCheckInstalled?.({
          recordId: game.record_id,
          appid: activeSteamAppId,
          version: versionName,
        })
        if (!cancelled && res?.changed) {
          onRefresh?.(game.record_id)
        }
      } catch (err) {
        // Non-fatal — just try again next tick.
        console.warn('Steam install check failed:', err?.message)
      }
    }
    const id = setInterval(tick, 15000)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [canPollSteam, activeSteamAppId, canLaunch, game?.record_id, actionVersion?.version, onRefresh])

  // ── Handlers ──────────────────────────────────────────────────────────────
  const launchSelectedGame = async (version) => {
    if (!version || launchState !== LAUNCH_STATE.IDLE) return
    setPlayPickerRecordId(null)
    if (version.version_id !== selectedVersion?.version_id) {
      selectVersion(version).catch((err) => console.warn('Failed to save selected version:', err))
    }
    closedDuringLaunchRef.current = false
    setLaunchState(LAUNCH_STATE.LAUNCHING)
    try {
      const result = await window.electronAPI.launchGame({
        recordId: game.record_id, versionId: version.version_id, version: version.version,
      })
      if (result?.success === false) throw new Error(result.error || 'Could not launch the game.')
      if (result?.warning) showAlert('Launch notice', result.warning)
      navigation?.recordAction?.('play')
      // If the process already exited (crash, instant-close launcher stub), the
      // main process has told us so — don't claim RUNNING after the fact.
      if (closedDuringLaunchRef.current) return
      isRunningRef.current = true
      setLaunchState(LAUNCH_STATE.RUNNING)
    } catch (err) {
      console.error('Launch failed:', err)
      showAlert('Could not launch this game', err.message)
      setLaunchState(LAUNCH_STATE.IDLE)
      isRunningRef.current = false
    }
  }

  // Avoid an extra click for one runnable build. A multi-version title needs
  // an explicit choice, even if one build is currently selected for metadata.
  const openPlay = () => {
    if (launchState !== LAUNCH_STATE.IDLE || !canLaunch) return
    const selected = runnableVersions.find(v => v.version_id != null && v.version_id === selectedVersion?.version_id)
    if (selected) launchSelectedGame(selected)
    else if (runnableVersions.length === 1) launchSelectedGame(runnableVersions[0])
    else setPlayPickerRecordId(game.record_id)
  }

  // Takes the version it was clicked on, not the selected one. versionId is
  // exact where the version string is not -- see the note in gameContextMenu.js
  // about duplicate and blank version labels.
  const openVersionFolder = async (version) => {
    if (!version?.game_path || version.isInstalled === false) return
    const result = await window.electronAPI.openGameFolder({
      recordId: game.record_id,
      versionId: version.version_id,
      version: version.version,
    })
    if (result?.success === false) setFolderError(result.error || 'The folder could not be opened.')
  }

  const openProperties = async (tab) => {
    if (!canManageLocalTitle) return
    await window.electronAPI.openGameProperties(game.record_id, tab)
  }
  // A Website link saved in the external links editor overrides the catalog's
  // site URL for the action button.
  const manualLinks = parseExternalIds(game.manual_external_ids)
  const websiteUrl = manualLinks.website || buildThreadUrl({
    siteUrl: game.siteUrl || game.site_url || manualLinks.f95_id,
    f95Id: manualLinks.f95_id || game.f95_id || game.f95Id,
  })
  const openWebsite = async () => {
    if (!websiteUrl) return
    await window.electronAPI.openExternalUrl(websiteUrl)
  }
  const getVersionSteamAppId = version => {
    if (!version || (version.source !== 'steam' && !isSteamInstallPath(version.game_path))) return null
    const id = version.source_app_id ?? version.sourceAppId ?? steamAppId
    return /^\d+$/.test(String(id || '')) ? id : null
  }
  const openVersionSteam = async version => {
    const id = getVersionSteamAppId(version)
    if (id) await window.electronAPI.openExternalUrl(`steam://nav/games/details/${id}`)
  }
  // After handing an install/uninstall to the Steam client, its work happens
  // asynchronously and out of our control. Best-effort: re-pull the record a few
  // seconds later so the installed state / Play button updates without the user
  // having to manually refresh. This is a nudge, not a guarantee — a large
  // install won't be done in seconds, so the manual refresh still matters.
  const scheduleInstalledStateRefresh = () => {
    if (!onRefresh || !game?.record_id) return
    ;[4000, 12000].forEach((delay) => {
      setTimeout(() => onRefresh(game.record_id), delay)
    })
  }
  const steamInstall = activeSteamAppId
    ? async () => {
        await window.electronAPI.openExternalUrl(`steam://install/${activeSteamAppId}`)
        scheduleInstalledStateRefresh()
      }
    : null
  // GOG has no install protocol -- there is no gog:// equivalent of
  // steam://install -- so 'install from GOG' can only mean 'open the store page
  // and let the user take it from there'. That is worth offering as a source
  // when a store page exists and worth omitting when one does not, which is
  // exactly what resolveInstallSources tests. Deliberately separate from
  // openGog, the toolbar icon: same destination today, but one is a link and
  // the other is an install route, and folding them together would mean the
  // day GOG grows a real handoff, changing one changes the other.
  const gogInstallUrl = gogId ? gogStoreUrl(game, gogId) : ''
  const gogInstall = gogInstallUrl
    ? async () => {
        await window.electronAPI.openExternalUrl(gogInstallUrl)
        scheduleInstalledStateRefresh()
      }
    : null

  // Every route into the library for this title, filtered by what the user has
  // left enabled in Settings > Metadata and ordered by the same preference.
  //
  // hasMirrors is `Boolean(onOpenUpdate)` and not `Boolean(game.f95_id)`: the
  // modal is what makes mirrors reachable, and a page rendered without that
  // prop has an f95 id it cannot do anything with. Counting it would produce a
  // two-source picker with one dead entry.
  const installSources = resolveInstallSources({
    hasMirrors: Boolean(onOpenUpdate),
    hasSteamInstall: typeof steamInstall === 'function',
    gogStoreUrl: gogInstallUrl,
    sourceOrder: specificSteamInstall && parseSourceOrder(metadataSourceOrder).includes('steam') ? 'steam' : metadataSourceOrder,
  })

  const uninstallVersionSteam = version => {
    const id = getVersionSteamAppId(version)
    if (!id || !canManageLocalTitle || version.isInstalled !== true) return
    openConfirm({
      title: 'Uninstall via Steam',
      body: `Ask Steam to uninstall "${game.title}" (${version.version || 'selected version'})? Atlas will keep the title and its metadata.`,
      confirmLabel: 'Uninstall',
      tone: 'danger',
      onConfirm: () => runDialogAction(async () => {
        await window.electronAPI.openExternalUrl(`steam://uninstall/${id}`)
        scheduleInstalledStateRefresh()
      }),
    })
  }

  // The catalog's latest version string, used by the "Use latest version"
  // toggle (#197) in the Library's Update / Import panel.
  const latestVersionString = String(game?.latestVersion || game?.latest_version || '').trim()

  const chooseDefaultReplaceVersionId = (nextVersion = localImportVersion) => {
    const versions = game.versions || []
    if (versions.length === 0) return ''
    const normalized = String(nextVersion || '').trim().toLowerCase()
    const matching = versions.find((version) => String(version.version || '').trim().toLowerCase() === normalized)
    const current = selectedVersion
      ? versions.find((version) => version.version_id === selectedVersion.version_id || (version.version === selectedVersion.version && version.game_path === selectedVersion.game_path))
      : null
    return String((matching || current || versions[0])?.version_id || '')
  }

  const chooseLocalImportSource = async () => {
    if (!canManageLocalTitle || !window.electronAPI.selectCatalogImportSource) return
    const selectedPath = await window.electronAPI.selectCatalogImportSource()
    if (!selectedPath) return
    const inferred = inferImportVersion(game, selectedPath)
    setLocalImportPath(selectedPath)
    setLocalImportVersion((current) => current || inferred)
    if (!isArchiveSourcePath(selectedPath, localArchiveExtensions)) setLocalDeleteSourceArchive(false)
    if (localReplaceExisting && !localReplaceVersionId) setLocalReplaceVersionId(chooseDefaultReplaceVersionId(inferred))
    setLocalImportError('')
  }

  const runLocalImport = async () => {
    const sourcePath = localImportPath
    const version = String(localUseLatestVersion && latestVersionString
      ? latestVersionString
      : localImportVersion || inferImportVersion(game, sourcePath)).trim()
    if (!sourcePath) {
      setLocalImportError('Choose a game folder, archive, or executable first.')
      return
    }
    if (!version) {
      setLocalImportError('Version is required.')
      return
    }
    if (localReplaceExisting && !localReplaceVersionId) {
      setLocalImportError('Choose the version to replace.')
      return
    }
    setLocalImportBusy(true)
    setLocalImportError('')
    setLocalImportStatus(localReplaceExisting ? 'Replacing version...' : 'Importing new version...')
    try {
      const result = await window.electronAPI.importLocalGameVersion?.({
        recordId: game.record_id,
        sourcePath,
        version,
        replaceExisting: localReplaceExisting,
        replaceVersionId: localReplaceExisting ? localReplaceVersionId : null,
        deleteSourceArchiveAfterImport: localDeleteSourceArchive && localImportIsArchive,
      })
      if (!result?.success) throw new Error(result?.error || 'Import failed')
      setLocalImportPath('')
      setLocalDeleteSourceArchive(false)
      const messages = [`${result.replaced ? 'Replaced' : 'Imported'} ${result.version || version}.`]
      if (result.oldVersionDeleted) messages.push('Old version files deleted.')
      if (result.sourceArchiveDeleted) messages.push('Source archive deleted.')
      const warnings = [result.oldVersionDeleteError, result.sourceArchiveDeleteError].filter(Boolean)
      setLocalImportStatus([...messages, ...warnings.map((warning) => `Warning: ${warning}`)].join(' '))
      if (warnings.length === 0) setShowLocalImportPanel(false)
      onRefresh?.(game.record_id)
    } catch (err) {
      setLocalImportStatus('')
      setLocalImportError(err.message || String(err))
    } finally {
      setLocalImportBusy(false)
    }
  }

  const handleLocalDrop = async (event) => {
    event.preventDefault()
    setLocalImportDragging(false)
    const droppedPath = await getDroppedPath(event)
    if (!droppedPath) {
      setLocalImportError('Atlas could not read the dropped file path. Try using Import Files instead.')
      return
    }
    const inferred = inferImportVersion(game, droppedPath)
    setLocalImportPath(droppedPath)
    setLocalImportVersion((current) => current || inferred)
    if (!isArchiveSourcePath(droppedPath, localArchiveExtensions)) setLocalDeleteSourceArchive(false)
    if (localReplaceExisting && !localReplaceVersionId) setLocalReplaceVersionId(chooseDefaultReplaceVersionId(inferred))
    setLocalImportError('')
  }

  const chooseCatalogImportSource = async () => {
    if (!canManageWishlist || !window.electronAPI.selectCatalogImportSource) return
    const selectedPath = await window.electronAPI.selectCatalogImportSource()
    if (!selectedPath) return
    setCatalogImportPath(selectedPath)
    setCatalogImportVersion((current) => current || inferImportVersion(game, selectedPath))
    if (!isArchiveSourcePath(selectedPath, localArchiveExtensions)) setCatalogDeleteSourceArchive(false)
    setCatalogImportError('')
    setCatalogImportConflict(null)
  }

  const runCatalogImport = async (options = {}) => {
    const sourcePath = options.sourcePath || catalogImportPath
    const version = String(options.version || catalogImportVersion || inferImportVersion(game, sourcePath)).trim()
    if (!sourcePath) {
      setCatalogImportError('Choose a game folder, archive, or executable first.')
      return
    }
    if (!version) {
      setCatalogImportError('Version is required.')
      return
    }
    setCatalogImportBusy(true)
    setCatalogImportError('')
    setCatalogImportStatus('Importing this title...')
    setCatalogImportConflict(null)
    try {
      const result = await window.electronAPI.importCatalogEntry?.({
        catalog: game,
        sourcePath,
        version,
        conflictMode: options.conflictMode || 'check',
        deleteSourceArchiveAfterImport: catalogDeleteSourceArchive && isArchiveSourcePath(sourcePath, localArchiveExtensions),
      })
      if (result?.conflict) {
        const suggested = result.suggestedVersion || `${version} (2)`
        setCatalogImportVersion(suggested)
        setCatalogImportStatus('')
        setCatalogImportConflict({ sourcePath, version, suggestedVersion: suggested })
        return
      }
      if (!result?.success) throw new Error(result?.error || 'Import failed')
      setCatalogImportPath('')
      setCatalogDeleteSourceArchive(false)
      setCatalogImportStatus([
        `Imported ${result.version || version} into the Library.`,
        result.sourceArchiveDeleted ? 'Source archive deleted.' : '',
        result.sourceArchiveDeleteError ? `Warning: ${result.sourceArchiveDeleteError}` : '',
      ].filter(Boolean).join(' '))
      setShowLocalImportPanel(false)
      onRefresh?.(result.recordId)
    } catch (err) {
      setCatalogImportStatus('')
      setCatalogImportError(err.message || String(err))
    } finally {
      setCatalogImportBusy(false)
    }
  }

  const handleCatalogDrop = async (event) => {
    event.preventDefault()
    setCatalogImportDragging(false)
    const droppedPath = await getDroppedPath(event)
    if (!droppedPath) {
      setCatalogImportError('Atlas could not read the dropped file path. Try using Import Files instead.')
      return
    }
    setCatalogImportPath(droppedPath)
    setCatalogImportVersion((current) => current || inferImportVersion(game, droppedPath))
    if (!isArchiveSourcePath(droppedPath, localArchiveExtensions)) setCatalogDeleteSourceArchive(false)
    setCatalogImportError('')
    setCatalogImportConflict(null)
  }

  const toggleWishlist = async () => {
    if (!canManageWishlist || wishlistBusy) return
    setWishlistBusy(true)
    try {
      if (navigation?.discovery && !await navigation.validate()) return
      const result = isWishlisted
        ? await window.electronAPI.removeWishlistEntry?.(game)
        : await window.electronAPI.toggleWishlistEntry?.(game)
      if (!result?.success) {
        if (result?.inLibrary) {
          showAlert('Duplicate', 'This title is already in your Library.')
          return
        }
        throw new Error(result?.error || 'Wishlist update failed')
      }
      const nextWishlisted = result.isWishlisted !== false
      setIsWishlisted(nextWishlisted)
      if (nextWishlisted) navigation?.recordAction?.('wishlist')
      await onWishlistChanged?.({ ...result, isWishlisted: nextWishlisted }, game, ...(navigation?.discovery ? [navigation.sessionId] : []))
    } catch (err) {
      console.error('Failed to update wishlist:', err)
      showAlert('Wishlist update failed', `Failed to update Wishlist: ${err.message || err}`)
    } finally {
      setWishlistBusy(false)
    }
  }

  // Blacklisting is one-way from here (undone only in Settings > Blacklist), so
  // unlike the wishlist toggle there is no local on/off state to keep: on
  // success the page asks App to close it, and the blacklist-updated broadcast
  // from the main process refreshes Browse.
  const blacklistGame = async () => {
    if (!canBlacklist || blacklistBusy) return
    setBlacklistBusy(true)
    try {
      if (navigation?.discovery && !await navigation.validate()) return
      const result = await window.electronAPI.addBlacklistEntry?.(game)
      if (!result?.success) throw new Error(result?.error || 'Blacklist update failed')
      navigation?.recordAction?.('blacklist')
      onBlacklisted?.(result, game, ...(navigation?.discovery ? [navigation.sessionId] : []))
    } catch (err) {
      console.error('Failed to blacklist game:', err)
      showAlert('Blacklist update failed', `Failed to blacklist this game: ${err.message || err}`)
    } finally {
      setBlacklistBusy(false)
    }
  }

  // The existing chooser only advances after its successful enqueue callback;
  // opening or cancelling the chooser is not a decision.
  const openDiscoveryDownload = async () => {
    if (discoveryDownloadPendingRef.current || wishlistBusy || blacklistBusy || navigation?.advancePending) return
    discoveryDownloadPendingRef.current = true
    setDiscoveryDownloadBusy(true)
    try {
      if (await navigation?.validate()) onOpenUpdate?.(game)
    } catch (err) {
      showAlert('Discovery check failed', err.message || String(err))
    } finally {
      discoveryDownloadPendingRef.current = false
      setDiscoveryDownloadBusy(false)
    }
  }

  const toggleFavorite = async () => {
    if (!canManageFavorite || favoriteBusy) return
    const nextFavorite = !isFavorite
    setFavoriteBusy(true)
    setIsFavorite(nextFavorite)
    try {
      const result = await window.electronAPI.setGameFavorite?.(game.record_id, nextFavorite)
      if (!result?.success) throw new Error(result?.error || 'Favorite update failed')
      setIsFavorite(result.isFavorite === true)
      if (result.isFavorite === true) navigation?.recordAction?.('favorite')
      onRefresh?.(game.record_id)
    } catch (err) {
      setIsFavorite(!nextFavorite)
      console.error('Failed to update favorite:', err)
      showAlert('Favorite update failed', `Failed to update Favorite: ${err.message || err}`)
    } finally {
      setFavoriteBusy(false)
    }
  }

  const handleSetTitlePlaystate = async (nextPlaystate) => {
    if (!canManageLocalTitle || !game?.record_id) return
    try {
      const result = await window.electronAPI.setGamePlaystate?.(game.record_id, nextPlaystate)
      if (!result?.success) throw new Error(result?.error || 'Playstate update failed')
      onRefresh?.(game.record_id)
    } catch (err) {
      console.error('Failed to update title playstate:', err)
      showAlert('Playstate update failed', `Failed to update playstate: ${err.message || err}`)
    }
  }

  const handleSetVersionPlaystate = async (versionId, nextPlaystate) => {
    if (!canManageLocalTitle || !game?.record_id || !versionId) return
    try {
      const result = await window.electronAPI.setVersionPlaystate?.(game.record_id, versionId, nextPlaystate)
      if (!result?.success) throw new Error(result?.error || 'Version playstate update failed')
      onRefresh?.(game.record_id)
    } catch (err) {
      console.error('Failed to update version playstate:', err)
      showAlert('Playstate update failed', `Failed to update version playstate: ${err.message || err}`)
    }
  }

  const savePersonalRatings = async (draft) => {
    if (!canManagePersonalRatings || personalRatingsBusy) return
    setPersonalRatingsBusy(true)
    setPersonalRatingsError('')
    try {
      const payload = getPersonalRatingsPayload(draft)
      const result = await window.electronAPI.setGamePersonalRatings?.(game.record_id, payload)
      if (!result?.success) throw new Error(result?.error || 'Personal rating update failed')
      const saved = Object.fromEntries(
        PERSONAL_RATING_CATEGORIES.map(({ key, gameKey }) => [
          key,
          normalizeRatingInput(result[gameKey]),
        ]),
      )
      setPersonalRatingsDraft(saved)
      setRatingModalOpen(false)
      onRefresh?.(game.record_id)
    } catch (err) {
      console.error('Failed to update personal ratings:', err)
      setPersonalRatingsError(err.message || 'Failed to update personal ratings')
    } finally {
      setPersonalRatingsBusy(false)
    }
  }

  const removeTitleFromLibrary = async () => {
    if (!canManageLocalTitle) return
    openConfirm(titleDeletionConfirmation(game, false, {
      runDialogAction, showAlert, onSuccess: onBack,
    }))
  }

  const deleteTitleAndFiles = async () => {
    if (!canManageLocalTitle) return
    const cleanup = navigation?.queueMode === 'cleanup' && navigation.onDeleted
    openConfirm(titleDeletionConfirmation(game, true, {
      // The main process broadcasts deletion before replying to this confirmed
      // request; retain the exact queue title until the reply advances it.
      runDialogAction: cleanup ? async action => {
        navigation.onDeletePending?.(true)
        try { await runDialogAction(action) }
        finally { navigation.onDeletePending?.(false) }
      } : runDialogAction,
      showAlert,
      onSuccess: cleanup ? () => { setDialog(null); navigation.onDeleted() } : onBack,
      ...(cleanup?{checkboxDefaultChecked:navigation.cleanupDeleteArtwork===true,onCheckboxChange:navigation.onCleanupArtworkChange,confirmOnEnter:true}:{})
    }))
  }

  const refreshMetadataAndImages = () => {
    if (!game?.record_id || !canManageLocalTitle || isRefreshingMedia) return
    setRefreshModalOpen(true)
  }

  const doRefreshMedia = async (mode) => {
    if (!game?.record_id || !canManageLocalTitle) return
    setIsRefreshingMedia(true)
    try {
      const result = await window.electronAPI.refreshGameMedia(game.record_id, { mode })
      if (result?.success === false) throw new Error(result.error || 'Refresh failed')
      if (Array.isArray(result?.previewUrls)) setPreviews(filterOutBanner(result.previewUrls, game.banner_url))
      onRefresh?.(game.record_id)
      setRefreshModalOpen(false)
    } catch (error) {
      showAlert('Refresh failed', `Failed to refresh media: ${error.message}`)
    } finally {
      setIsRefreshingMedia(false)
    }
  }

  const selectVersion = async (version) => {
    setSelectedVersion(version)
    manualSelectionRecordRef.current = game?.record_id
    if (!canManageLocalTitle || !game?.record_id || !version?.version_id) return
    const result = await window.electronAPI.setSelectedGameVersion(
      game.record_id,
      version.version_id,
    )
    if (result?.success === false) {
      console.error('Failed to save selected version:', result.error)
    }
  }

  const saveAppearance = (patch) => {
    panelSaveQueue.current = panelSaveQueue.current.catch(() => {}).then(async () => {
      const config = await window.electronAPI.getConfig()
      const result = await window.electronAPI.saveSettings({ ...config, Appearance: { ...config.Appearance, ...patch } })
      if (result?.success === false) throw new Error(result.error)
    }).catch(error => console.error('Failed to save detail options:', error))
  }
  const handleLayoutChange = (layout, reset = false) => {
    setDetailLayout(layout)
    const patch = { detailLayout: JSON.stringify(layout) }
    if (reset) {
      setRelatedSplit(false); setRelatedBannerSize(480); setRelatedDisplay('row')
      setPanelPrefs({}); setDetailFields(DEFAULT_DETAIL_METADATA_FIELDS)
      Object.assign(patch, { detailRelatedSplit:false, detailRelatedBannerSize:'normal', detailRelatedDisplay:'row', detailPanelPrefs:'{}', detailMetadataFields:JSON.stringify(DEFAULT_DETAIL_METADATA_FIELDS) })
    }
    saveAppearance(patch)
  }
  const changeRelatedSplit = value => {
    setRelatedSplit(value)
    const patch = {detailRelatedSplit:value}
    if (value && !panelPrefs.relatedSimilar) {
      const next = {...panelPrefs, relatedSimilar:{...panelPrefs.related, maxWidth:widthForPanel('related'), display:displayForPanel('related')}}
      setPanelPrefs(next)
      patch.detailPanelPrefs = JSON.stringify(next)
    }
    saveAppearance(patch)
  }
  const updatePanel = (id, patch) => {
    const next = { ...panelPrefs, [id]: { ...panelPrefs[id], ...patch } }
    setPanelPrefs(next); saveAppearance({ detailPanelPrefs: JSON.stringify(next) })
  }
  const hideHeading = id => panelPrefs[id]?.hideHeading === true
  const widthForPanel = id => normalizeThumbnailWidth(panelPrefs[id]?.maxWidth ?? (id === 'relatedSimilar' ? panelPrefs.related?.maxWidth : undefined), id === 'previews' ? 208 : relatedBannerSize)
  const previewWidth = widthForPanel('previews')
  const adaptivePreview = useAdaptivePreviewColumns(!editingLayout && panelPrefs.previews?.adaptiveColumns === true, previewWidth, previewTiles.length)
  const displayForPanel = id => normalizeRelatedDisplay(panelPrefs[id]?.display ?? (id === 'relatedSimilar' ? panelPrefs.related?.display : undefined) ?? relatedDisplay)
  const thumbnailOption = id => <label className="flex items-center justify-between gap-3">Maximum thumbnail width <select className="bg-primary border border-border p-1" value={widthForPanel(id)} onChange={e=>updatePanel(id,{maxWidth:Number(e.target.value)})}>{THUMBNAIL_WIDTHS.map(v=><option key={v} value={v}>{v ? v+' px':'Unlimited'}</option>)}</select></label>
  const renderRelated = (id, mode) => {
    const available = mode && mode !== 'combined' ? related.groups[mode] === null || Boolean(related.groups[mode]?.length) : relatedAvailable
    return onOpenRelated && !navigation?.discovery && (available || editingLayout)
      ? <RelatedTitles key={related.identity} groups={related.groups} mode={mode} editing={editingLayout} bannerSize={widthForPanel(id)} display={displayForPanel(id)} hideHeading={hideHeading(id)} unseenOnly={relatedUnseenOnly} unseenGroups={related.unseenGroups} onRequestLimit={related.requestLimit} onToggleUnseen={value=>updatePanel('related',{unseenOnly:value})} onSelect={onOpenRelated}/>
      : editingLayout ? <section className="border border-border bg-secondary p-3"><h2 className="font-semibold">{mode === 'creator' ? 'Same creator' : mode === 'similar' ? 'Similar titles' : 'Related titles'}</h2><p className="text-sm text-muted">Unavailable in this view.</p></section> : null
  }
  const headingOption = id => <label className="flex items-center gap-2"><input type="checkbox" checked={!hideHeading(id)} onChange={e => updatePanel(id, {hideHeading:!e.target.checked})}/> Show panel heading and count</label>
  const panelOptions = Object.fromEntries(Object.entries({videos:'Videos',previews:'Previews',versions:'Versions',cover:'Cover',description:'Description',details:'Details',tags:'Tags',mods:'Mods',related:relatedSplit ? 'Same creator' : 'Related titles', ...(relatedSplit ? {relatedSimilar:'Similar titles'} : {})}).map(([id,title])=>[id,{title,content:<div className="space-y-3">
    {headingOption(id)}
    <label className="flex items-center gap-2"><input type="checkbox" checked={panelPrefs[id]?.fitHeight === true} onChange={e=>updatePanel(id,{fitHeight:e.target.checked})}/> Fit height to neighboring panels</label>
    <p className="text-xs text-muted">Scroll overflow within the column band, using uncapped neighboring panels as the height reference. Full-width or lone panels retain their natural height.</p>
    {id === 'description' && <label className="flex items-center gap-2"><input type="checkbox" checked={panelPrefs.description?.showFull === true} onChange={e=>updatePanel(id,{showFull:e.target.checked})}/> Show full description</label>}
    {id === 'tags' && <label className="flex items-center gap-2"><input type="checkbox" checked={panelPrefs.tags?.showAllTags === true} onChange={e=>updatePanel(id,{showAllTags:e.target.checked})}/> Show all tags</label>}
    {id === 'details' && <DetailMetadataFieldsControl metadataRows={metadataRows} fields={detailFields} onFieldsChange={fields => { setDetailFields(fields); saveAppearance({detailMetadataFields:JSON.stringify(fields)}) }}/>}
    {['previews','related','relatedSimilar'].includes(id) && thumbnailOption(id)}
    {id === 'previews' && <>
      <label className="flex items-center gap-2"><input type="checkbox" checked={panelPrefs.previews?.adaptiveColumns === true} onChange={e=>updatePanel(id,{adaptiveColumns:e.target.checked})}/> Adapt thumbnail columns to neighboring height</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={showPreviewVideos} onChange={e=>updatePanel(id,{showVideos:e.target.checked})}/> Show videos</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={showPreviewCover} onChange={e=>updatePanel(id,{showCover:e.target.checked})}/> Show cover</label>
    </>}
    {id === 'related' && <>
      <label className="flex items-center gap-2"><input type="checkbox" checked={relatedSplit} onChange={e=>changeRelatedSplit(e.target.checked)}/> Split related title rows</label>
      {!relatedSplit && <label className="flex items-center gap-2"><input type="checkbox" checked={relatedCombined} onChange={e=>updatePanel(id,{combined:e.target.checked})}/> Combined related list (same creator first)</label>}
    </>}
    {['related','relatedSimilar'].includes(id) && <label className="flex items-center gap-2">Related display <select value={displayForPanel(id)} onChange={e=>updatePanel(id,{display:normalizeRelatedDisplay(e.target.value)})}><option value="row">Horizontal row</option><option value="grid">Wrapping grid</option><option value="vertical">Vertical scrolling list</option></select></label>}
  </div>}]))
  // A newly introduced optional panel starts hidden even for a previously
  // saved layout with its own explicit disabled-panel list. Adding it through
  // the editor stores its position and visibility like every existing panel.
  const defaultHidden = panelPrefs.versions?.visible === true ? [] : ['versions']
  const modsPlaced = detailLayout.rows?.some(row=>row.panels?.includes('mods') || row.cells?.some(cell=>cell?.includes('mods')))
  const layoutWithMods = modsPlaced ? detailLayout : { ...detailLayout, disabledPanels:[...new Set([...(Array.isArray(detailLayout.disabledPanels)?detailLayout.disabledPanels:defaultHidden),'mods'])] }
  const versionPicker = {
    versions: versionOptions, selectedVersionId: selectedVersion?.version_id,
    onSelectVersion: selectVersion, onManageVersions: canManageLocalTitle ? () => openProperties('Versions') : null,
    getSteamAppId: getVersionSteamAppId, onOpenSteam: openVersionSteam, onOpenFolder: openVersionFolder,
    onVersionProperties: canManageLocalTitle ? () => openProperties('Versions') : null, onUninstallSteam: canManageLocalTitle ? uninstallVersionSteam : null,
    onSetPlaystate: canManageLocalTitle ? (v,next) => handleSetVersionPlaystate(v.version_id,next) : null,
    titlePlaystate, onSetTitlePlaystate: canManageLocalTitle ? handleSetTitlePlaystate : null, onOpenChange:setVersionPickerOpen,
  }
  // Keep the exported provider IDs until AtlasDB supplies curated link labels.
  const bannerLinks = websiteUrl && !externalLinkGroups.some(g=>g.url===websiteUrl)
    ? [...externalLinkGroups,{key:'website',label:'Website',value:websiteUrl,url:websiteUrl,dlc:[]}]
    : externalLinkGroups

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div ref={rootRef} className="min-h-full bg-tertiary text-text flex flex-col">

      <HeroBanner
        game={game}
        heroOverride={(() => {
          const appId = (selectedVersion && selectedVersion.source === 'steam')
            ? (selectedVersion.source_app_id ?? selectedVersion.sourceAppId ?? null)
            : null
          if (!appId) return null
          // The tile's default hero uses the first steam id; when a different
          // Steam version is selected, prefer that appid's hero. HeroBanner
          // falls through its candidate chain if this URL fails to load.
          return `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/library_hero.jpg`
        })()}
        logoOverride={seasonLogoOverride(selectedVersion)}
        bannerRef={bannerRef}
        bannerDimsRef={bannerDimsRef}
        bannerMask={bannerMask}
        onLoad={recomputeFeather}
        onBack={onBack}
        onOpenCreator={developer?onOpenCreator:null}
        showBack={!barStuck}
        navigation={navigation}
        externalLinks={<ExternalLinksBar key={game.record_id ?? game.catalogKey} groups={bannerLinks} onOpenChange={setAdvancedOpen} onEditLinks={canManageLocalTitle ? ()=>setExternalLinksModalOpen(true) : undefined}/>}
      />

      {Number(game?.atlas_removed_from_server) > 0 && (
        <div className="mx-4 mt-3 flex items-start gap-2 rounded border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-warning">
          <i className="fas fa-triangle-exclamation mt-0.5"></i>
          <span>
            This game is no longer listed in the Atlas database. Your local copy and metadata have been kept,
            but it won&apos;t receive further metadata updates.
          </span>
        </div>
      )}

      {/* Sentinel for sticky detection — sits just above the action bar. */}
      <div ref={stickySentinelRef} style={{ height: 0 }} aria-hidden="true" />

      <ActionBar
        navigation={navigation}
        navigationBlocked={navigationBlocked || wishlistBusy || blacklistBusy || discoveryDownloadBusy || editingLayout || playPickerOpen || changelogOpen || Boolean(dialog)}
        discoveryActions={navigation?.discovery ? { wishlist: toggleWishlist, blacklist: blacklistGame, download: openDiscoveryDownload,
          canWishlist: canManageWishlist && !isWishlisted, canBlacklist, canDownload: !!(game.f95_id || game.f95Id || game.lc_id || game.lcId || game.lewdCornerId) } : null}
        game={game}
        actionVersion={actionVersion}
        latestVersion={latestVersion}
        canLaunch={canLaunch}
        canInstallFromDetail={canInstallFromDetail}
        onSteamInstall={steamInstall}
        onGogInstall={gogInstall}
        installSources={installSources}
        onOpenInstallSources={() => setInstallSourceModalOpen(true)}
        canManageWishlist={canManageWishlist}
        isWishlisted={isWishlisted}
        wishlistBusy={wishlistBusy}
        canBlacklist={canBlacklist}
        blacklistBusy={blacklistBusy}
        onBlacklist={blacklistGame}
        canManageFavorite={canManageFavorite}
        isFavorite={isFavorite}
        favoriteBusy={favoriteBusy}
        launchState={launchState}
        isRefreshingMedia={isRefreshingMedia}
        canManageLocalTitle={canManageLocalTitle}
        onLaunch={openPlay}
        onOpenLinuxLaunchOptions={window.electronAPI?.isLinux?.() && canManageLocalTitle && actionVersion?.exec_path && actionVersion?.source !== 'steam'
          ? () => setLinuxLaunchRecordId(game.record_id) : null}
        onOpenProperties={() => openProperties()}
        onToggleWishlist={toggleWishlist}
        onToggleFavorite={toggleFavorite}
        onRefreshMedia={refreshMetadataAndImages}
        onOpenWebsite={websiteUrl ? openWebsite : null}
        onOpenUpdate={onOpenUpdate ? (navigation?.discovery ? openDiscoveryDownload : () => onOpenUpdate(game)) : null}
        onToggleLocalImport={() => setShowLocalImportPanel((value) => !value)}
        onRemoveTitle={removeTitleFromLibrary}
        onDeleteTitle={deleteTitleAndFiles}
        onBack={onBack}
        showBack={barStuck}
        editingLayout={editingLayout}
        onToggleEditLayout={() => setEditingLayout((v) => !v)}
        versionPicker={versionPicker}
        onlineRating={onlineRating}
        onlineRatingSources={onlineRatingSources}
        personalRating={personalRatingsOverall}
        canManagePersonalRatings={canManagePersonalRatings}
        onRate={() => {setPersonalRatingsError('');setRatingModalOpen(true)}}
        personalRatingsError={personalRatingsError}
        onAdvancedOpenChange={setAdvancedOpen}
        onOpenChangelog={game.changelog || game.f95_id || game.f95Id ? () => setChangelogOpen(true) : null}
      />

      {linuxLaunchOpen && (
        <LinuxLaunchOptions key={game.record_id} recordId={game.record_id} onClose={() => setLinuxLaunchRecordId(null)} />
      )}

      {(canManageLocalTitle || canManageWishlist) && showLocalImportPanel && (
        <section className="mx-6 mt-3 border border-border bg-secondary p-4">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 10 }}>
            <div>
              <h2 className="text-base font-semibold">{importPanelMode === 'catalog' ? 'Install / Import Files' : 'Update / Import Files'}</h2>
              <p style={{ color: 'var(--color-muted)', fontSize: 12 }}>
                {importPanelMode === 'catalog'
                  ? 'Drop a folder, archive, or executable here to install this title into your Library.'
                  : 'Drop a folder, archive, or executable here to add or replace files for this Library title.'}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {websiteUrl && (
                <button
                  onClick={openWebsite}
                  disabled={localImportBusy || catalogImportBusy}
                  className="bg-primary border border-border px-3 py-2 hover:bg-selected disabled:opacity-60"
                >
                  Open update page
                </button>
              )}
              <button
                onClick={() => setShowLocalImportPanel(false)}
                disabled={localImportBusy || catalogImportBusy}
                className="bg-primary border border-border px-3 py-2 hover:bg-selected disabled:opacity-60"
                title="Close"
              >
                <i className="fas fa-times" style={{ fontSize: 12 }}></i>
              </button>
            </div>
          </div>
          <div
            onDragOver={(event) => {
              event.preventDefault()
              if (importPanelMode === 'catalog') setCatalogImportDragging(true)
              else setLocalImportDragging(true)
            }}
            onDragLeave={() => {
              setCatalogImportDragging(false)
              setLocalImportDragging(false)
            }}
            onDrop={importPanelMode === 'catalog' ? handleCatalogDrop : handleLocalDrop}
            className={`border border-dashed p-4 transition-colors ${
              (importPanelMode === 'catalog' ? catalogImportDragging : localImportDragging)
                ? 'border-accent bg-selected'
                : 'border-border bg-primary'
            }`}
            style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 160px auto', gap: 10, alignItems: 'center' }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {(importPanelMode === 'catalog' ? catalogImportPath : localImportPath) || 'No source selected'}
              </div>
              <div style={{ color: 'var(--color-muted)', fontSize: 12 }}>
                Accepted: folder, .zip, .7z, .rar, or launchable file.
              </div>
            </div>
            <input
              value={importPanelMode === 'catalog' ? catalogImportVersion : localImportVersion}
              onChange={(event) => {
                if (importPanelMode === 'catalog') setCatalogImportVersion(event.target.value)
                else setLocalImportVersion(event.target.value)
              }}
              disabled={localImportBusy || catalogImportBusy || (importPanelMode === 'local' && localUseLatestVersion)}
              className="bg-secondary border border-border p-2"
              placeholder="Version"
            />
            <button
              onClick={importPanelMode === 'catalog' ? chooseCatalogImportSource : chooseLocalImportSource}
              disabled={localImportBusy || catalogImportBusy}
              className="bg-primary border border-border px-3 py-2 hover:bg-selected disabled:opacity-60"
            >
              Choose
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 10, flexWrap: 'wrap' }}>
            {importPanelMode === 'local' && (
              <>
                <LatestVersionToggle
                  latestVersion={latestVersionString}
                  checked={localUseLatestVersion}
                  disabled={localImportBusy}
                  onChange={(checked, latest) => {
                    setLocalUseLatestVersion(checked)
                    if (checked) {
                      setLocalImportVersion(latest)
                      if (localReplaceExisting && !localReplaceVersionId) setLocalReplaceVersionId(chooseDefaultReplaceVersionId(latest))
                    }
                  }}
                />
                <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={localReplaceExisting}
                    onChange={(event) => {
                      const checked = event.target.checked
                      setLocalReplaceExisting(checked)
                      if (checked && !localReplaceVersionId) setLocalReplaceVersionId(chooseDefaultReplaceVersionId())
                    }}
                    disabled={localImportBusy || (game.versions || []).length === 0}
                  />
                  Replace existing version
                </label>
                {localReplaceExisting && (
                  <select
                    value={localReplaceVersionId}
                    onChange={(event) => setLocalReplaceVersionId(event.target.value)}
                    disabled={localImportBusy}
                    className="bg-primary border border-border p-2"
                    style={{ minWidth: 260 }}
                  >
                    {(game.versions || []).map((version) => (
                      <option key={version.version_id || `${version.version}-${version.game_path}`} value={String(version.version_id || '')}>
                        {version.version || 'Unknown version'} - {version.game_path || 'No path set'}
                      </option>
                    ))}
                  </select>
                )}
                {localImportIsArchive && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={localDeleteSourceArchive}
                      onChange={(event) => setLocalDeleteSourceArchive(event.target.checked)}
                      disabled={localImportBusy}
                    />
                    Delete source archive after successful import
                  </label>
                )}
              </>
            )}
            {importPanelMode === 'catalog' && isArchiveSourcePath(catalogImportPath, localArchiveExtensions) && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={catalogDeleteSourceArchive}
                  onChange={(event) => setCatalogDeleteSourceArchive(event.target.checked)}
                  disabled={catalogImportBusy}
                />
                Delete source archive after successful import
              </label>
            )}
            <button
              onClick={importPanelMode === 'catalog' ? () => runCatalogImport() : runLocalImport}
              disabled={importPanelMode === 'catalog' ? (catalogImportBusy || !catalogImportPath) : (localImportBusy || !localImportPath)}
              className="bg-accent px-4 py-2 hover:bg-accentHover disabled:opacity-60"
            >
              {localImportBusy || catalogImportBusy ? 'Importing...' : 'Import'}
            </button>
          </div>
          {importPanelMode === 'local' && localReplaceExisting && (
            <div style={{ color: 'var(--color-muted)', fontSize: 12, marginTop: 6 }}>
              Old version files will be deleted after the replacement succeeds. If deletion fails, Atlas will keep the import and show a warning.
            </div>
          )}
          {catalogImportConflict && (
            <div className="border border-border bg-primary p-3" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 10 }}>
              <div style={{ color: 'var(--color-warning)', fontSize: 12 }}>
                Version "{catalogImportConflict.version}" already exists for this title.
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  onClick={() => runCatalogImport({
                    sourcePath: catalogImportConflict.sourcePath,
                    version: catalogImportConflict.suggestedVersion,
                    conflictMode: 'unique',
                  })}
                  disabled={catalogImportBusy}
                  className="bg-accent px-3 py-2 hover:bg-accentHover disabled:opacity-60"
                >
                  Use {catalogImportConflict.suggestedVersion}
                </button>
                <button
                  onClick={() => {
                    setCatalogImportConflict(null)
                    setCatalogImportError('Import canceled because that version already exists.')
                  }}
                  disabled={catalogImportBusy}
                  className="bg-primary border border-border px-3 py-2 hover:bg-selected disabled:opacity-60"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {importPanelMode === 'catalog' && catalogImportStatus && <div style={{ color: 'var(--color-success)', fontSize: 12, marginTop: 8 }}>{catalogImportStatus}</div>}
          {importPanelMode === 'catalog' && catalogImportError && <div style={{ color: 'var(--color-danger)', fontSize: 12, marginTop: 8 }}>{catalogImportError}</div>}
          {importPanelMode === 'local' && localImportStatus && <div style={{ color: localImportStatus.includes('Warning:') ? 'var(--color-warning)' : 'var(--color-success)', fontSize: 12, marginTop: 8 }}>{localImportStatus}</div>}
          {importPanelMode === 'local' && localImportError && <div style={{ color: 'var(--color-danger)', fontSize: 12, marginTop: 8 }}>{localImportError}</div>}
        </section>
      )}

      {(canManageLocalTitle || canManageWishlist) && !showLocalImportPanel && (localImportStatus || localImportError || catalogImportStatus || catalogImportError) && (
        <div className="mx-6 mt-3 border border-border bg-secondary px-3 py-2" style={{ color: localImportError || catalogImportError ? 'var(--color-danger)' : localImportStatus.includes('Warning:') ? 'var(--color-warning)' : 'var(--color-success)', fontSize: 12 }}>
          {localImportError || catalogImportError || localImportStatus || catalogImportStatus}
        </div>
      )}

      {/* Body — customizable 3-column panel grid (task: drag & drop). The
          previews/versions/rating/details/links/tags sections are panels;
          each is only included when it has content. */}
      <div className="p-3">
        {editingLayout && (
          <div className="mb-4 flex flex-wrap items-center gap-2 rounded border border-accent/50 bg-accent/10 px-3 py-2 text-sm">
            <i className="fas fa-up-down-left-right text-accent" aria-hidden="true"></i>
            <span className="flex-1">Editing layout — drag panels between columns, add/remove columns and set each column's width, or drop a panel into a full-width row. Changes save automatically.</span>
            <button onClick={() => handleLayoutChange(DEFAULT_DETAIL_LAYOUT, true)} className="px-3 py-1 rounded border border-border bg-secondary hover:bg-selected">Reset to defaults</button>
            <button onClick={() => setEditingLayout(false)} className="px-3 py-1 rounded bg-accent text-white hover:bg-accentHover">Done</button>
          </div>
        )}
        <DetailPanelGrid
          layout={layoutWithMods}
          editing={editingLayout}
          onLayoutChange={handleLayoutChange}
          panelOptions={panelOptions}
          fitHeightPanels={Object.keys(panelPrefs).filter(id => panelPrefs[id]?.fitHeight === true)}
          defaultDisabledPanels={defaultHidden}
          panels={{
            mods: canManageLocalTitle && game.record_id ? <ModsPanel key={`${game.record_id}:${actionVersion?.version_id??''}`} recordId={game.record_id} version={actionVersion} chooseInstalledVersion hideHeading={hideHeading('mods')}/> : null,
            description: hasDescription(game) ? <DescriptionPanel game={game} hideHeading={hideHeading('description')} showFull={panelPrefs.description?.showFull === true}/> : null,
            cover: coverSrc ? <ResolvedCoverPanel game={game} src={coverSrc} hideHeading={hideHeading('cover')}/> : null,
            videos: videoPreviews.length > 0 ? (
              <section className="border border-border bg-secondary" style={{ padding: 6 }}>
                {!hideHeading('videos') && <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                  <h2 className="text-lg font-semibold">Videos</h2>
                  <span style={{ fontSize: 11, color: 'var(--color-muted)' }}>{videoPreviews.length} available</span>
                </div>}
                {/* Single row, scrolls horizontally. Each tile is a fixed height
                    (10% shorter than the previous ~180px row) with 16:9 width. */}
                <div
                  style={{
                    display: 'flex',
                    gap: 12,
                    overflowX: 'auto',
                    overflowY: 'hidden',
                    paddingBottom: 4,
                  }}
                >
                  {videoPreviews.map(item => (
                    <div key={item.url} style={{ flex: '0 0 auto', height: 162, aspectRatio: '16 / 9' }}>
                      {videoTile(item)}
                    </div>
                  ))}
                </div>
              </section>
            ) : null,
            previews: (
              <section className="border border-border bg-secondary" style={{ padding: 6 }}>
                {!hideHeading('previews') && <div className="flex items-center justify-between mb-2">
                  <h2 className="text-lg font-semibold">Previews</h2>
                  <span style={{fontSize:11,color:'var(--color-muted)'}}>{previewTiles.length} available</span>
                </div>}
                {previewTiles.length > 0 ? (
                  <div
                    ref={adaptivePreview.ref}
                    className="grid gap-3"
                    style={{ gridTemplateColumns: adaptivePreview.columns ? `repeat(${adaptivePreview.columns}, minmax(0, 1fr))` : thumbnailGridColumns(previewWidth, previewTiles.length) }} data-testid="preview-thumbnail-grid"
                  >
                    {previewTiles.map(item => (
                      <div key={item.url} data-media-kind={item.type} className="aspect-video w-full" style={{ maxWidth: previewWidth || undefined }}>
                        {item.type === 'video' ? videoTile(item) : (
                          <button type="button" className="border border-border overflow-hidden hover:border-accent transition-colors relative w-full h-full"
                            onClick={() => openMedia(item.index)}
                            title="Click to view">
                            <SafeImage
                              src={item.url}
                              alt={item.type === 'cover' ? (game.title || 'Game') + ' box art' : 'Preview ' + (item.index + 1)}
                              fallbackMode="hidden"
                              onError={item.type === 'cover' ? undefined : () => setFailedPreviews(prev => prev.has(item.url) ? prev : new Set([...prev, item.url]))}
                              style={{ width: '100%', height: '100%', objectFit: item.type === 'cover' ? 'contain' : 'cover', display: 'block' }}
                            />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ minHeight: 140, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-muted)' }}>
                    {previewsLoading ? 'Loading previews...' : 'No previews available'}
                  </div>
                )}
                {canManageLocalTitle && <div className="flex justify-end mt-1">
                  <button type="button" onClick={() => openProperties('Media')} aria-label="Edit previews" title="Edit previews" className="text-muted hover:text-accent"><i className="fas fa-pen text-xs" aria-hidden="true"/></button>
                </div>}
              </section>
            ),
            versions: (
              <section className="bg-secondary border border-border p-2">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                  {!hideHeading('versions') && <h2 className="text-lg font-semibold">Versions</h2>}
                  {canManageLocalTitle && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <PlaystatePicker
                        value={titlePlaystate}
                        onChange={handleSetTitlePlaystate}
                        size="sm"
                        label="Title"
                      />
                      {titlePlaystateIsDerived && (
                        <span
                          title="Derived from this title's versions. Choosing a state here sets an explicit title override."
                          style={{ fontSize: 10, color: 'var(--color-muted)', fontStyle: 'italic' }}
                        >
                          (from versions)
                        </span>
                      )}
                    </span>
                  )}
                </div>
                {versionOptions.length > 0 ? (
                  <div className="space-y-2">
                    {versionOptions.map((version) => (
                      <VersionCard
                        key={version.version_id ?? `${version.version}-${version.game_path}`}
                        version={version}
                        isSelected={selectedVersion?.version_id != null
                          ? selectedVersion.version_id === version.version_id
                          : selectedVersion?.version === version.version && selectedVersion?.game_path === version.game_path}
                        canManageLocalTitle={canManageLocalTitle}
                        onSelect={() => selectVersion(version)}
                        onSetPlaystate={(next) => handleSetVersionPlaystate(version.version_id, next)}
                        onOpenFolder={() => openVersionFolder(version)}
                        getSteamAppId={getVersionSteamAppId}
                        onOpenSteam={openVersionSteam}
                        onVersionProperties={() => openProperties('Versions')}
                        onUninstallSteam={uninstallVersionSteam}
                        onActionsOpenChange={setAdvancedOpen}
                      />
                    ))}
                  </div>
                ) : (
                  <div style={{ color: 'var(--color-muted)' }}>No versions recorded</div>
                )}
              </section>
            ),
            details: <DetailMetadataPanel metadataRows={metadataRows} steam={steam} categories={categories} defaultSearchMode={defaultSearchMode} onSearchDetail={onSearchDetail} onOpenCreator={developer?onOpenCreator:null} fields={detailFields} hideHeading={hideHeading('details')}/>,
            // Editable here as well as in the properties window. When an
            // override exists the editor is the source of truth; otherwise it
            // seeds from the catalog list, which is also what detailTags shows
            // for records the user has never touched.
            related: renderRelated('related', relatedSplit ? 'creator' : relatedCombined ? 'combined' : null),
            ...(relatedSplit ? {relatedSimilar:renderRelated('relatedSimilar','similar')} : {}),
            tags: (tagsEditable
              ? (tagState.tags.length > 0 || tagState.catalogTags.length > 0 || tagState.loading || ruleTags.length > 0)
              : detailTags.length > 0) ? (
              <DetailTagsPanel
                key={game?.record_id ?? 'catalog'}
                editable={tagsEditable}
                tags={tagState.tags}
                catalogTags={tagState.catalogTags}
                overridden={tagState.overridden}
                busy={tagState.busy}
                loading={tagState.loading}
                error={tagState.error}
                onApplyTags={tagState.applyTags}
                onResetTags={tagState.resetTags}
                hideHeading={hideHeading('tags')}
                showAllTags={panelPrefs.tags?.showAllTags === true}
                readOnlyTags={detailTags}
                canonicalTags={displayCanonicalTags}
                onSearchTag={onSearchTag}
                defaultSearchMode={defaultSearchMode}
              />
            ) : null,
          }}
        />
      </div>

      {changelogOpen && <TitleChangelog game={game} selectedVersion={actionVersion} onClose={() => setChangelogOpen(false)} />}

      <PreviewLightbox
        previews={lightbox?.items || []}
        lightboxIndex={lightboxIndex}
        onClose={() => setLightbox(null)}
        onPrev={() => moveMedia(-1)}
        onNext={() => moveMedia(1)}
      />

      <RatingModal
        open={ratingModalOpen}
        title={game.title || ''}
        ratings={readRatingsFromGame(game)}
        busy={personalRatingsBusy}
        error={personalRatingsError}
        onSave={savePersonalRatings}
        onCancel={() => { if (!personalRatingsBusy) setRatingModalOpen(false) }}
      />

      <ConfirmModal
        open={Boolean(folderError)}
        alert
        title="Could not open folder"
        body={folderError}
        confirmLabel="OK"
        onCancel={() => setFolderError('')}
      />

      <ConfirmModal
        open={!!dialog}
        title={dialog?.title}
        body={dialog?.body}
        confirmLabel={dialog?.confirmLabel}
        cancelLabel={dialog?.cancelLabel}
        tone={dialog?.tone}
        checkboxLabel={dialog?.checkboxLabel}
        checkboxDefaultChecked={dialog?.checkboxDefaultChecked}
        onCheckboxChange={dialog?.onCheckboxChange}
        confirmOnEnter={dialog?.confirmOnEnter}
        alert={dialog?.alert}
        busy={dialogBusy}
        onConfirm={dialog?.onConfirm}
        onCancel={closeDialog}
      />

      <RefreshMediaModal
        open={refreshModalOpen}
        scope="game"
        busy={isRefreshingMedia}
        onConfirm={doRefreshMedia}
        onClose={() => { if (!isRefreshingMedia) setRefreshModalOpen(false) }}
      />

      <PlayVersionModal
        open={playPickerOpen}
        versions={runnableVersions}
        selectedVersionId={actionVersion?.version_id}
        onSelect={launchSelectedGame}
        onClose={() => setPlayPickerRecordId(null)}
      />

      <ExternalLinksEditor
        open={externalLinksModalOpen}
        recordId={game.record_id}
        onClose={() => setExternalLinksModalOpen(false)}
        onSaved={() => onRefresh?.(game.record_id)}
      />

      {/* Only ever opened by ActionBar's 'picker' route, which needs two or
          more sources. The handlers are the SAME ones the single-source
          shortcut calls, so "Steam-only goes straight to Steam" and "Steam
          chosen from the picker" cannot diverge. */}
      <InstallSourceModal
        open={installSourceModalOpen}
        title={game.title || ''}
        sources={installSources}
        onClose={() => setInstallSourceModalOpen(false)}
        onSelect={(sourceId) => {
          setInstallSourceModalOpen(false)
          if (sourceId === 'steam') steamInstall?.()
          else if (sourceId === 'gog') gogInstall?.()
          else if (sourceId === 'f95') onOpenUpdate?.(game)
        }}
      />

    </div>
  )
}

export default GameDetailPage
