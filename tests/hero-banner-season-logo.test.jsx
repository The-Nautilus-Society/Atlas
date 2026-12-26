// @vitest-environment jsdom
import { test, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'

import InfoPanel from '../src/components/detail/page/InfoPanel.jsx'
import HeroBanner from '../src/components/detail/page/HeroBanner.jsx'

// The hero background already re-resolves per selected season (heroOverride);
// the title logo overlay did not, so Seasons 2+ wore Season 1's logo over
// their own heroes. logoOverride puts the season's logo first while keeping
// the record chain as fallback.

afterEach(cleanup)

const S1_LOGO = 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1607130/logo.png'
const S2_LOGO = 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1754870/logo.png'

const renderBanner = (props = {}) =>
  render(
    <HeroBanner
      game={{ title: 'Test Game', creator: 'C', logo_candidates: [S1_LOGO] }}
      bannerRef={{ current: null }}
      bannerDimsRef={{ current: null }}
      bannerMask={{ image: 'none' }}
      onLoad={() => {}}
      onBack={() => {}}
      showBack={false}
      {...props}
    />,
  )

test('a season logo override leads the logo chain', () => {
  renderBanner({ logoOverride: S2_LOGO })
  expect(screen.getByAltText('Test Game').getAttribute('src')).toBe(S2_LOGO)
})

test('no override keeps the record logo', () => {
  renderBanner({})
  expect(screen.getByAltText('Test Game').getAttribute('src')).toBe(S1_LOGO)
})

test('switching Steam versions changes the About poster and restores the primary artwork (#307)', () => {
  const game = { title: 'Two seasons', steam_id: '1072420', steam_library_capsule: 'https://example.com/primary.jpg' }
  const primary = { source: 'steam', source_app_id: '1072420' }
  const second = { source: 'steam', source_app_id: '1096900' }
  const { rerender } = render(<InfoPanel game={game} selectedVersion={primary} />)
  const poster = () => screen.getByAltText('Two seasons box art').getAttribute('src')
  expect(poster()).toBe(game.steam_library_capsule)
  rerender(<InfoPanel game={game} selectedVersion={second} />)
  expect(poster()).toBe('https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1096900/library_600x900.jpg')
  rerender(<InfoPanel game={game} selectedVersion={primary} />)
  expect(poster()).toBe(game.steam_library_capsule)
})
