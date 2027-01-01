import { useEffect, useMemo, useRef, useState } from 'react'
import { useTheme } from '../../../theme/ThemeProvider.jsx'
import { normalizeSplitAction, splitDropdownStyle } from '../../../theme/detailSplitAction.js'
import DetailSplitAction from './DetailSplitAction.jsx'
import { createPortal } from 'react-dom'
import { PREVIEW_BACK_EVENT } from '../../../lib/keyboardShortcuts.js'
import ContextMenu from '../../ui/ContextMenu.jsx'
import AdaptiveVersionPicker from './AdaptiveVersionPicker.jsx'
import { LAUNCH_STATE, ACTION_BTN, STEAM_GREEN, STEAM_BLUE, STEAM_YELLOW, STEAM_GRAY, iconBtn, resolveActionBarRoutes } from './gameDetailUtils.js'
import GogIcon from '../../ui/GogIcon.jsx'
import SplitButtonMenu from './SplitButtonMenu.jsx'
import GalleryPosition from './GalleryPosition.jsx'

function cleanupStorageLabel(storage) {
  if(!storage||!storage.knownBytes&&storage.unknownPaths)return 'Unknown'
  const units=['B','KiB','MiB','GiB','TiB','PiB']
  const n=storage.knownBytes
  const i=n>0?Math.min(units.length-1,Math.floor(Math.log(n)/Math.log(1024))):0
  return (storage.unknownPaths?'≥ ':'')+(n/1024**i).toLocaleString(undefined,{maximumFractionDigits:i?1:0})+' '+units[i]+(storage.unknownPaths?' (partial)':'')
}

// Portal the advanced menu so the sticky, blurred toolbar cannot clip it.
function AdvancedActions({ onRemoveTitle, onDeleteTitle, onOpenChange }) {
  const [point, setPoint] = useState(null)
  const open = point !== null
  const trigger = useRef(null)
  const notify = useRef(onOpenChange)
  useEffect(() => { notify.current = onOpenChange }, [onOpenChange])
  useEffect(() => {
    if (!open) return undefined
    notify.current?.(true)
    const back = event => {
      if (event.defaultPrevented) return
      event.preventDefault()
      setPoint(null)
      trigger.current?.focus()
    }
    const key = event => { if (event.key === 'Escape') back(event) }
    window.addEventListener(PREVIEW_BACK_EVENT, back, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener(PREVIEW_BACK_EVENT, back, true)
      window.removeEventListener('keydown', key, true)
      notify.current?.(false)
    }
  }, [open])
  const items = [
    onRemoveTitle && { label: 'Remove Title from Library', icon: 'fa-minus-circle', danger: true, onSelect: onRemoveTitle },
    onDeleteTitle && { label: 'Delete Title and Files', icon: 'fa-trash-alt', danger: true, onSelect: onDeleteTitle },
  ].filter(Boolean)
  if (!items.length) return null
  return <>
    <button ref={trigger} type="button" title="Advanced actions" aria-label="Advanced actions" aria-haspopup="menu" aria-expanded={open}
      style={iconBtn(false)} className="hover:bg-secondary hover:border-border"
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect()
        setPoint(open ? null : { x: rect.left, y: rect.bottom })
      }}><i className="fas fa-ellipsis-h" aria-hidden="true" /></button>
    {point && createPortal(<ContextMenu open x={point.x} y={point.y} items={items} onClose={() => setPoint(null)} />, document.body)}
  </>
}

// Both scores use the existing ten-point scale. Keep the personal rating
// editor reachable, while making the two values much less space-hungry.
function CompactRatings({ onlineRating, onlineRatingSources = [], personalRating, canManagePersonalRatings, onRate }) {
  return <div className="flex shrink-0 items-center gap-3 text-xs" aria-label="Title ratings">
    <div className="flex flex-col" title={onlineRatingSources.length ? `Average of ${onlineRatingSources.join(' and ')}` : 'No community scores found'}>
      <span className="text-[10px] text-muted">Online Rating</span>
      <strong className={onlineRating == null ? 'text-muted' : 'text-warning tabular-nums'}>{onlineRating == null ? 'Unrated' : `${onlineRating}/10`}</strong>
    </div>
    {canManagePersonalRatings ? <button type="button" title="Set your rating" onClick={onRate}
      className="flex flex-col text-left rounded px-1 hover:bg-secondary">
      <span className="text-[10px] text-muted">Personal Rating</span>
      <strong className={personalRating == null ? 'text-muted' : 'text-warning tabular-nums'}>{personalRating == null ? 'Unrated' : `${personalRating}/10`}</strong>
    </button> : <div className="flex flex-col"><span className="text-[10px] text-muted">Personal Rating</span><span className="text-muted">Unavailable</span></div>}
  </div>
}

export default function ActionBar({
  game, actionVersion, latestVersion, canLaunch,
  canInstallFromDetail = false,
  onSteamInstall = null,
  // Opens the source picker. Only ever called when there is more than one
  // source; with exactly one, the button goes straight there instead.
  onOpenInstallSources = null,
  onGogInstall = null,
  // Resolved by the caller via installSources.js, because it needs
  // Metadata.sourceOrder and the game's ids. Passed in rather than derived here
  // so ActionBar holds no copy of the rule -- the previous version derived
  // `steamInstallCta` in this body, and that second copy is what actually drove
  // the button and hid the mirrors.
  installSources = [],
  canManageWishlist = false, isWishlisted = false, wishlistBusy = false,
  canBlacklist = false, blacklistBusy = false, onBlacklist = null,
  canManageFavorite = false, isFavorite = false, favoriteBusy = false,
  launchState, isRefreshingMedia, canManageLocalTitle = true,
  onLaunch, onOpenProperties, onToggleWishlist, onRefreshMedia, onOpenLinuxLaunchOptions = null,
  onOpenWebsite, onOpenSteam, onOpenGog, onUninstallSteam, onToggleFavorite, onToggleLocalImport,
  onRemoveTitle, onDeleteTitle, onBack, onToggleEditLayout, editingLayout = false,
  onToggleInfo, showInfo = false, showBack = false, onOpenChangelog = null,
  // Opens the mirror picker. Falls back to the old behaviour when the
  // caller has not wired it, so the button is never dead.
  onOpenUpdate = null,
  navigation = null, navigationBlocked = false, discoveryActions = null,
  versionPicker = null, onlineRating = null, onlineRatingSources = [], personalRating = null,
  canManagePersonalRatings = false, onRate, personalRatingsError, onAdvancedOpenChange,
}) {
  // Routing lives in gameDetailUtils.resolveActionBarRoutes so it is asserted
  // rather than expressed as a chain of || inside JSX — see the note there on
  // how the local import panel came to be unreachable.
  const routes = resolveActionBarRoutes({
    canLaunch,
    canInstallFromDetail,
    canManageLocalTitle,
    canManageWishlist,
    hasOpenUpdate: Boolean(onOpenUpdate),
    hasLocalImport: typeof onToggleLocalImport === 'function',
    installSources,
  })
  const showInstallCta = routes.showInstallCta
  // The integrated detail grid owns the former link/about actions. Standalone
  // callers retain legacy layout unless they supply the new picker contract.
  const compact = versionPicker !== null
  const theme = useTheme(true)?.theme
  const splitSettings = useMemo(() => normalizeSplitAction(theme?.detailSplitAction), [theme?.detailSplitAction])
  const useAdaptivePicker = compact && (canManageLocalTitle || routes.showInstallMenu)
  const launchBusy = launchState === LAUNCH_STATE.RUNNING || launchState === LAUNCH_STATE.LAUNCHING
  const combined = useAdaptivePicker && !showInstallCta && (canLaunch || launchBusy) && game.isUpdateAvailable
  const dropdownStyle = splitDropdownStyle(splitSettings)
  const compactPlay = useAdaptivePicker && !showInstallCta && (canLaunch || launchBusy)
  const playLabelStyle = { display: 'flex', alignItems: 'center', gap: compactPlay ? splitSettings.iconGap : 7, fontSize: compactPlay ? splitSettings.labelSize : undefined }
  const playIconSize = fallback => compactPlay ? splitSettings.iconSize : fallback
  // One lookup, so the handler and the label cannot disagree. They used to:
  // the click went through `installRoute` and the label through a separate
  // `steamInstallCta` expression, and only the latter decided whether the
  // button wore a Steam glyph.
  const INSTALL_HANDLERS = {
    mirrors: onOpenUpdate,
    steam: onSteamInstall,
    gog: onGogInstall,
    picker: onOpenInstallSources,
    localImport: onToggleLocalImport,
  }
  const onInstallCta = INSTALL_HANDLERS[routes.installRoute] || onToggleLocalImport
  // Manual install lives behind a caret rather than in a button of its own: it is
  // a real route into the library but not the common one, and a full-size button
  // of its own competed with the primary action for attention and width.
  //
  // The caret hangs off UPDATE when there is one, because that is the rightmost
  // primary action and the two are the same kind of thing -- get a new build in.
  // With no UPDATE it hangs off PLAY/INSTALL instead, and takes that button's
  // colour, so it is green beside PLAY and accent beside INSTALL or UPDATE.
  const showInstallMenu = routes.showInstallMenu
  const showLinuxLaunchOptions = canLaunch && !showInstallCta && typeof onOpenLinuxLaunchOptions === 'function'
  const caretHost = showLinuxLaunchOptions ? 'primary' : !showInstallMenu ? 'none' : game.isUpdateAvailable ? 'update' : 'primary'
  // ── Download Version ──────────────────────────────────────────────────────
  //
  // Opens the same downloads modal the UPDATE button does: every build and
  // mirror the thread offers, so a different version can be fetched over one
  // already installed.
  //
  // Without this the modal is unreachable for an installed title with no
  // pending update. showInstallCta is `!canLaunch && canInstallFromDetail`, so
  // an installed game gets PLAY instead of INSTALL, and the only other door --
  // the UPDATE button -- renders only when game.isUpdateAvailable. Installing a
  // DIFFERENT version of something you already have was therefore impossible
  // from this page.
  //
  // It goes straight to the downloads modal rather than through the source
  // picker even when Steam or GOG are also available: the picker answers "where
  // should this come from", and this item has already answered it. Steam and GOG
  // remain reachable through the primary button.
  //
  // UpdateModal reads both thread ids and shows its own error when neither is
  // present, so the entry is disabled rather than hidden for a title with no
  // thread -- the route exists, this title just cannot take it, and the
  // description says so.
  const hasThread = Boolean(game?.f95_id || game?.f95Id || game?.lc_id || game?.lcId || game?.lewdCornerId)
  const canDownloadVersion = typeof onOpenUpdate === 'function' && hasThread
  // Two entries. The panel picks its own mode -- 'Install / Import Files' for
  // a catalog row, 'Update / Import Files' for a library title -- from
  // canManageWishlist, so a single handler serves both and only the wording here
  // differs.
  const installMenuItems = showInstallMenu ? [
    {
      id: 'download-version',
      label: 'Download Version',
      description: canDownloadVersion
        ? 'Pick a build and mirror from the thread, including one you do not have yet.'
        : 'No thread is linked to this title, so there are no builds to list.',
      icon: 'fas fa-cloud-arrow-down',
      disabled: !canDownloadVersion,
      onSelect: canDownloadVersion ? onOpenUpdate : undefined,
    },
    {
      id: 'manual-install',
      label: 'Manual Install',
      description: canManageWishlist
        ? 'Install from an archive, folder, or executable you already have.'
        : 'Add or replace a version from an archive, folder, or executable.',
      icon: 'fas fa-file-import',
      onSelect: onToggleLocalImport,
    },
  ] : []
  if (showLinuxLaunchOptions) installMenuItems.unshift({
    id: 'linux-launch-options',
    label: 'Linux launch options',
    description: 'Choose Wine, Proton, or native launch settings for this title.',
    icon: 'fas fa-gears',
    onSelect: onOpenLinuxLaunchOptions,
  })
  // The INSTALL button is an INSTALL button. It used to become a Steam handoff
  // whenever a Steam mapping existed -- glyph and all -- which both hid the
  // other sources and told the user the decision had already been made. The
  // glyph is now shown only when Steam is genuinely the ONLY way in, because
  // then it is a description rather than an override.
  const soleSource = routes.installSources.length === 1 ? routes.installSources[0] : null

  const playBg =
    showInstallCta ? 'var(--color-detail-accent)'
    : launchState === LAUNCH_STATE.LAUNCHING ? STEAM_YELLOW
    : launchState === LAUNCH_STATE.RUNNING ? STEAM_BLUE
    : !canLaunch ? STEAM_GRAY
    : compact ? splitSettings.playColor : STEAM_GREEN

  const playColor =
    showInstallCta ? 'var(--color-detail-accent-text)'
    : launchState === LAUNCH_STATE.RUNNING && compact ? 'var(--color-text)'
    : launchState === LAUNCH_STATE.RUNNING ? 'var(--color-detail-accent-text)'
    : !canLaunch ? 'var(--color-muted)'
    : compact ? splitSettings.playTextColor : 'var(--color-detail-play-text)'

  const playLabel =
    showInstallCta && soleSource?.id === 'steam'
      ? <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}><i className="fab fa-steam" style={{ fontSize: 12 }}></i>INSTALL</span>
    : showInstallCta
      ? <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}><i className="fas fa-download" style={{ fontSize: 11 }}></i>INSTALL</span>
    : launchState === LAUNCH_STATE.LAUNCHING
      ? <span style={playLabelStyle}><i className="fas fa-circle-notch fa-spin" style={{ fontSize: playIconSize(11) }}></i>LAUNCHING</span>
    : launchState === LAUNCH_STATE.RUNNING
      ? <span style={playLabelStyle}><i className="fas fa-circle" style={{ fontSize: compactPlay ? splitSettings.iconSize * .6 : 9, color: 'var(--color-success)' }}></i>RUNNING</span>
    : <span style={playLabelStyle}><i className="fas fa-play" style={{ fontSize: playIconSize(11) }}></i>PLAY</span>

  return (
    <div className="sticky top-0 z-30 bg-primary border-b border-border" style={{
      boxShadow: '0 2px 12px rgba(0,0,0,0.5)',
      // Pull up over the lower edge of the hero so the key-art shows behind a
      // lightly translucent, blurred bar (Steam-style). -56 ≈ this bar's height.
      marginTop: -56,
      background: 'color-mix(in srgb, var(--color-primary, #19191c) 50%, transparent)',
      backdropFilter: 'blur(6px)',
      WebkitBackdropFilter: 'blur(6px)',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 16px', flexWrap: compact ? 'wrap' : 'nowrap' }}>

        {/* BACK — shown only once the bar is stuck (scrolled); before that the
            hero shows its own top-left Back button. */}
        {showBack && (
          <button
            onClick={onBack}
            title="Back"
            style={{
              ...ACTION_BTN,
              background: 'var(--color-primary, #19191c)',
              color: 'var(--color-text)',
              border: '1px solid var(--color-border)',
              gap: 7,
            }}
            onMouseEnter={(e) => { e.currentTarget.style.filter = 'brightness(1.15)' }}
            onMouseLeave={(e) => { e.currentTarget.style.filter = 'none' }}
          >
            <i className="fas fa-arrow-left" style={{ fontSize: 12 }}></i>
            <span>Back</span>
          </button>
        )}
        {showBack && <GalleryPosition navigation={navigation} />}

        {/* PLAY / INSTALL. Declared as a value so the caret can wrap it without
            the markup being written out twice for the wrapped and bare cases. */}
        {(() => {
          const primaryButton = combined ? <DetailSplitAction settings={splitSettings} onPlay={onLaunch} playStatus={launchState}
            onUpdate={onOpenUpdate || onOpenWebsite} updateTitle={onOpenUpdate ? 'Choose a download mirror' : 'Open the game page'} /> : (
            <button
              onClick={showInstallCta ? onInstallCta : compact && launchBusy ? undefined : onLaunch}
              aria-disabled={compact && !showInstallCta && launchBusy || undefined}
              disabled={!showInstallCta && !canLaunch && launchState === LAUNCH_STATE.IDLE}
              style={{
                ...ACTION_BTN, minWidth: 130, ...(compactPlay ? { width: 130, padding: '0 4px', letterSpacing: 0 } : {}), background: playBg, color: playColor,
                cursor: showInstallCta ? 'pointer'
                  : launchState === LAUNCH_STATE.LAUNCHING ? 'wait'
                  : launchState === LAUNCH_STATE.RUNNING ? 'default'
                  : !canLaunch ? 'not-allowed' : 'pointer',
                opacity: !showInstallCta && !canLaunch && launchState === LAUNCH_STATE.IDLE ? 0.5 : 1,
              }}
              onMouseEnter={(e) => { if (showInstallCta || canLaunch || launchState !== LAUNCH_STATE.IDLE) e.currentTarget.style.filter = 'brightness(1.12)' }}
              onMouseLeave={(e) => { e.currentTarget.style.filter = 'none' }}
            >
              {playLabel}
            </button>
          )
          const updateButton = game.isUpdateAvailable && !combined ? (
            <button
              onClick={onOpenUpdate || onOpenWebsite}
              style={{ ...ACTION_BTN, minWidth: 130, background: compact ? splitSettings.updateColor : 'var(--color-detail-accent)', color: compact ? splitSettings.updateTextColor : 'var(--color-detail-accent-text)' }}
              onMouseEnter={(e) => { e.currentTarget.style.filter = 'brightness(1.12)' }}
              onMouseLeave={(e) => { e.currentTarget.style.filter = 'none' }}
              title={onOpenUpdate ? 'Choose a download mirror' : 'Open the game\u2019s page'}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <i className="fas fa-arrow-up" style={{ fontSize: 11 }}></i>UPDATE
              </span>
            </button>
          ) : null
          return (
            <>
              {/* The caret takes the colour of whatever it hangs from, so it is
                  green beside PLAY and accent beside INSTALL or UPDATE. playBg is
                  already green only when the button really is PLAY. */}
              {useAdaptivePicker ? (
                <AdaptiveVersionPicker {...versionPicker} items={installMenuItems} caretBackground={dropdownStyle.background} caretColor={dropdownStyle.color} caretBorder={dropdownStyle.border}>
                  {primaryButton}
                </AdaptiveVersionPicker>
              ) : caretHost === 'primary' ? (
                <SplitButtonMenu
                  label={showLinuxLaunchOptions ? 'More play options' : 'More install options'}
                  items={installMenuItems}
                  caretBackground={playBg}
                  caretColor={playColor}
                >
                  {primaryButton}
                </SplitButtonMenu>
              ) : primaryButton}

              {updateButton && (!useAdaptivePicker && caretHost === 'update' ? (
                <SplitButtonMenu
                  label="More install options"
                  items={installMenuItems}
                  caretBackground="var(--color-detail-accent)"
                  caretColor="var(--color-detail-accent-text)"
                >
                  {updateButton}
                </SplitButtonMenu>
              ) : updateButton)}
            </>
          )
        })()}

        {/* Version indicator */}
        {actionVersion && (
          <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', lineHeight: 1.25, marginLeft: 6, minWidth: 0 }}>
            {game.isUpdateAvailable && latestVersion && (
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-detail-accent-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'flex', alignItems: 'center', gap: 5 }}>
                <i className="fas fa-arrow-up" style={{ fontSize: 9 }}></i>{latestVersion}
              </span>
            )}
            <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--color-muted)', textTransform: 'uppercase' }}>Selected Version</span>
            <span style={{ fontSize: 13, fontWeight: 600, color: actionVersion.isInstalled !== false ? 'var(--color-text)' : 'var(--color-danger)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {actionVersion.version || 'Unknown'}
              {actionVersion.isInstalled === false && <span style={{ fontSize: 10, color: 'var(--color-danger)', marginLeft: 6 }}>(missing)</span>}
            </span>
          </div>
        )}

        {compact && <CompactRatings onlineRating={onlineRating} onlineRatingSources={onlineRatingSources}
          personalRating={personalRating} canManagePersonalRatings={canManagePersonalRatings} onRate={onRate} />}

        <div style={{ flex: 1 }} />

        {/* Icon buttons */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 2, position: 'relative' }}>
          {canManageWishlist && !navigation?.discovery && (
            <button
              onClick={onToggleWishlist}
              disabled={wishlistBusy}
              title={isWishlisted ? 'Remove from Wishlist' : 'Add to Wishlist'}
              style={{
                ...ACTION_BTN,
                minWidth: 146,
                height: 32,
                background: isWishlisted ? 'var(--color-detail-wishlist-remove)' : 'var(--color-detail-wishlist-add)',
                color: isWishlisted ? 'var(--color-detail-accent-text)' : 'var(--color-detail-accent-text)',
                opacity: wishlistBusy ? 0.65 : 1,
                cursor: wishlistBusy ? 'wait' : 'pointer',
              }}
              onMouseEnter={(e) => { if (!wishlistBusy) e.currentTarget.style.filter = 'brightness(1.12)' }}
              onMouseLeave={(e) => { e.currentTarget.style.filter = 'none' }}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 7, whiteSpace: 'nowrap' }}>
                <i className={wishlistBusy ? 'fas fa-circle-notch fa-spin' : 'fas fa-bookmark'} style={{ fontSize: 11 }}></i>
                {isWishlisted ? 'Remove from Wishlist' : 'Add to Wishlist'}
              </span>
            </button>
          )}
          {canBlacklist && onBlacklist && !navigation?.discovery && (
            // The existing danger token, not a new detail-* one: a theme that
            // predates this button has no value for a new variable, and an unset
            // one renders the button transparent.
            <button
              onClick={onBlacklist}
              disabled={blacklistBusy}
              title="Hide this game from Browse. Undo in Settings > Blacklist."
              style={{
                ...ACTION_BTN,
                height: 32,
                background: 'var(--color-danger)',
                color: 'var(--color-detail-accent-text)',
                opacity: blacklistBusy ? 0.65 : 1,
                cursor: blacklistBusy ? 'wait' : 'pointer',
              }}
              onMouseEnter={(e) => { if (!blacklistBusy) e.currentTarget.style.filter = 'brightness(1.12)' }}
              onMouseLeave={(e) => { e.currentTarget.style.filter = 'none' }}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 7, whiteSpace: 'nowrap' }}>
                <i className={blacklistBusy ? 'fas fa-circle-notch fa-spin' : 'fas fa-ban'} style={{ fontSize: 11 }}></i>
                Blacklist
              </span>
            </button>
          )}
          {canManageFavorite && (
            <button
              onClick={onToggleFavorite}
              disabled={favoriteBusy}
              title={isFavorite ? 'Remove from Favorites' : 'Add to Favorites'}
              style={{
                ...iconBtn(favoriteBusy),
                background: isFavorite ? 'color-mix(in srgb, var(--color-detail-favorite) 14%, transparent)' : 'transparent',
                borderColor: isFavorite ? 'color-mix(in srgb, var(--color-detail-favorite) 45%, transparent)' : 'transparent',
              }}
              className="hover:bg-secondary hover:border-border"
            >
              <i
                className={favoriteBusy ? 'fas fa-circle-notch fa-spin' : isFavorite ? 'fas fa-heart' : 'far fa-heart'}
                style={{ fontSize: 14, color: isFavorite ? 'var(--color-detail-favorite)' : 'inherit' }}
              ></i>
            </button>
          )}
          {/* No folder button here. It could only ever open actionVersion, from a
              bar that says nothing about which version that is; it is on each
              version card now, next to that version's playstate control. */}
          {canManageLocalTitle && (
            <>
              <button onClick={onOpenProperties} title="Properties" style={iconBtn(false)} className="hover:bg-secondary hover:border-border">
                <i className="fas fa-sliders-h" style={{ fontSize: 13 }}></i>
              </button>
              <button onClick={onRefreshMedia} disabled={isRefreshingMedia} title="Refresh Media" style={iconBtn(isRefreshingMedia)} className="hover:bg-secondary hover:border-border">
                <i className={`fas fa-sync-alt ${isRefreshingMedia ? 'fa-spin' : ''}`} style={{ fontSize: 13 }}></i>
              </button>
            </>
          )}
          {!compact && onOpenWebsite && (
            <button onClick={onOpenWebsite} title="Website" style={iconBtn(false)} className="hover:bg-secondary hover:border-border">
              <i className="fas fa-external-link-alt" style={{ fontSize: 13 }}></i>
            </button>
          )}
          {!compact && onOpenSteam && (
            <button onClick={onOpenSteam} title="Open in Steam" style={iconBtn(false)} className="hover:bg-secondary hover:border-border">
              <i className="fab fa-steam" style={{ fontSize: 14 }}></i>
            </button>
          )}
          {!compact && onOpenGog && (
            <button onClick={onOpenGog} title="Open on GOG" style={iconBtn(false)} className="hover:bg-secondary hover:border-border">
              <GogIcon size={16} />
            </button>
          )}
          {!compact && onUninstallSteam && (
            <button onClick={onUninstallSteam} title="Uninstall from Steam" style={iconBtn(false)} className="hover:bg-secondary hover:border-border">
              <i className="fas fa-unlink" style={{ fontSize: 13, color: 'var(--color-danger)' }}></i>
            </button>
          )}
          {compact && canManageLocalTitle && <AdvancedActions onRemoveTitle={onRemoveTitle} onDeleteTitle={onDeleteTitle}
            onOpenChange={onAdvancedOpenChange} />}
          {!compact && canManageLocalTitle && (
            <>
              <button onClick={onRemoveTitle} title="Remove Title from Library" style={iconBtn(false)} className="hover:bg-secondary hover:border-border">
                <i className="fas fa-minus-circle" style={{ fontSize: 13, color: 'var(--color-danger)' }}></i>
              </button>
              <button onClick={onDeleteTitle} title="Delete Title and Files" style={iconBtn(false)} className="hover:bg-secondary hover:border-border">
                <i className="fas fa-trash-alt" style={{ fontSize: 13, color: 'var(--color-danger)' }}></i>
              </button>
            </>
          )}
          <div style={{ width: 1, height: 22, background: 'rgba(255,255,255,0.15)', margin: '0 4px' }} />
          <button
            onClick={onToggleEditLayout}
            title={editingLayout ? 'Done editing layout' : 'Edit panel layout'}
            style={{ ...iconBtn(false), background: editingLayout ? 'var(--color-accent)' : 'transparent', color: editingLayout ? 'var(--color-detail-accent-text, #fff)' : 'inherit' }}
            className="hover:bg-secondary hover:border-border"
          >
            <i className="fas fa-table-cells-large" style={{ fontSize: 13 }}></i>
          </button>
          {onOpenChangelog && (
            <button type="button" onClick={onOpenChangelog} title="Title changelog" aria-label="Title changelog"
              style={iconBtn(false)} className="hover:bg-secondary hover:border-border">
              <i className="fas fa-list-alt" style={{ fontSize: 14 }} aria-hidden="true"></i>
            </button>
          )}
          {!compact && <button
            onClick={onToggleInfo}
            title="About & Description"
            style={{ ...iconBtn(false), background: showInfo ? 'rgba(255,255,255,0.08)' : 'transparent' }}
            className="hover:bg-secondary hover:border-border"
          >
            <i className="fas fa-info-circle" style={{ fontSize: 14 }}></i>
          </button>}
        </div>
      </div>
      {compact && personalRatingsError && <div className="px-4 pb-1 text-xs text-danger" role="alert">{personalRatingsError}</div>}
      {(navigation?.discovery || navigation?.queueMode) && (
        <div className="flex flex-wrap items-center justify-center gap-2 px-4 py-2 text-xs border-t border-border/50" aria-label={navigation.discovery ? "Discovery Queue actions" : navigation.queueMode === 'play' ? "Play Queue actions" : "Cleanup Review actions"}>
          <span className="mr-2 text-muted tabular-nums" aria-live="polite">{navigation.discovery ? 'Discovery' : navigation.queueMode === 'play' ? 'Play' : 'Cleanup'} {navigation.index + 1} / {navigation.total}</span>
          {navigation.queueMode==='cleanup'&&<span className="text-text tabular-nums" title="Combined cached size of physically installed game folders, counted once. Unknown sizes are not treated as zero; missing installs are excluded.">
            Installed storage: {cleanupStorageLabel(navigation.cleanupStorage)}
          </span>}
          {navigation.advancePending ? (
            <button type="button" disabled={navigation.busy} onClick={navigation.onRetry} className="rounded px-3 py-1 bg-button hover:bg-buttonHover disabled:opacity-40 text-text">{navigation.busy ? 'Loading next…' : 'Retry Next'}</button>
          ) : navigation.discovery ? (
            <>
              <button type="button" disabled={navigationBlocked || navigation.busy || !discoveryActions?.canWishlist} onClick={discoveryActions?.wishlist} className="rounded px-3 py-1 bg-accent hover:bg-accentHover text-white disabled:opacity-40">Wishlist</button>
              <button type="button" disabled={navigationBlocked || navigation.busy || !discoveryActions?.canDownload} onClick={discoveryActions?.download} className="rounded px-3 py-1 bg-button hover:bg-buttonHover text-text disabled:opacity-40" title={discoveryActions?.canDownload ? 'Choose a build and mirror' : 'No downloadable thread is linked'}>Download</button>
              <button type="button" disabled={navigationBlocked || navigation.busy} onClick={navigation.onSkip} className="rounded px-3 py-1 bg-button hover:bg-buttonHover text-text disabled:opacity-40">Skip</button>
              <button type="button" disabled={navigationBlocked || navigation.busy || !discoveryActions?.canBlacklist} onClick={discoveryActions?.blacklist} className="rounded px-3 py-1 bg-danger text-white disabled:opacity-40" title="Hide title from Browse; undo in Settings > Blacklist">Blacklist</button>
            </>
          ) : (
            <>
              {navigation.queueMode === 'cleanup' && <button type="button" disabled={navigationBlocked || navigation.busy || !canManageLocalTitle || !onDeleteTitle || launchState !== LAUNCH_STATE.IDLE} onClick={onDeleteTitle} className="rounded px-3 py-1 bg-danger hover:bg-dangerHover text-white disabled:opacity-40">Delete Title and Game Files</button>}
              {navigation.queueMode === 'play' && <button type="button" disabled={navigationBlocked || navigation.busy || !canLaunch} onClick={onLaunch} className="rounded px-3 py-1 bg-accent text-white disabled:opacity-40">Play</button>}
              <button type="button" disabled={navigationBlocked || navigation.busy} onClick={navigation.onKeep} className="rounded px-3 py-1 bg-button hover:bg-buttonHover text-text disabled:opacity-40">{navigation.queueMode === 'cleanup' ? 'Keep & next' : 'Next'}</button>
              <button type="button" disabled={navigationBlocked || navigation.busy} onClick={navigation.onSkip} className="rounded px-3 py-1 bg-button hover:bg-buttonHover text-text disabled:opacity-40">Skip</button>
            </>
          )}
          <button type="button" onClick={navigation.onExit} className="rounded px-3 py-1 border border-border hover:bg-secondary text-text">Exit Queue</button>
        </div>
      )}
    </div>
  )
}
