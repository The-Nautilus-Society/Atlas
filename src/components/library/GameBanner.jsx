import React from 'react'
import useImageFallback from '../../hooks/useImageFallback.js'
import BannerLayoutRenderer from './bannerLayout/BannerLayoutRenderer.jsx'
import { useBannerTemplate } from '../../theme/BannerTemplateProvider.jsx'

const GameBanner = ({ game, onSelect, onContextMenu, onOpenUpdate = null, templateScope = 'global', sameCreator = false }) => {
  // Resolved once per window by BannerTemplateProvider (see src/theme/
  // BannerTemplateProvider.jsx) instead of once per card — previously every
  // <GameBanner> instance fetched this itself via getSelectedBannerTemplate()
  // (and sometimes getCustomBannerLayout()/getUserBannerLayouts() too) on
  // mount, which meant hundreds of redundant IPC round trips firing at once
  // on a 250-item Browse page.
  const selectedTemplate = useBannerTemplate(templateScope)

  const bannerChain = game.banner_candidates || (game.banner_url ? [game.banner_url] : [])
  const { src: resolvedBannerUrl } = useImageFallback(bannerChain)
  const resolvedGame =
    resolvedBannerUrl === game.banner_url
      ? game
      : { ...game, banner_url: resolvedBannerUrl }

  // The menu itself is built and rendered by App.jsx (see gameContextMenu.js), so
  // the grid and the library tree present exactly the same menu. This used to
  // assemble a native Electron template here, which could not be styled and
  // ignored clicks on any row that had a submenu.
  const handleContextMenu = (event) => {
    event.preventDefault()
    onContextMenu?.(game, event)
  }

  if (selectedTemplate.type === 'legacy') {
    return React.createElement(selectedTemplate.value, { game: resolvedGame, onSelect, sameCreator })
  }

  return (
    <BannerLayoutRenderer
      game={resolvedGame}
      layout={selectedTemplate.value}
      onSelect={onSelect}
      onContextMenu={handleContextMenu}
      onOpenUpdate={onOpenUpdate}
      sameCreator={sameCreator}
    />
  )
}

export default GameBanner
