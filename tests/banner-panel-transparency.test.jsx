// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'

import BannerLayoutRenderer from '../src/components/library/bannerLayout/BannerLayoutRenderer.jsx'

// #261: a side panel with a translucent background showed a solid dark box
// instead of the page behind it, because the banner's outer box painted the
// image-fallback colour across its whole area, panels included. The fallback
// colour belongs to the image region only.

afterEach(cleanup)

describe('banner panels can be transparent (#261)', () => {
  it('does not paint the image fallback colour behind a panel', () => {
    const layout = { panels: { bottom: { enabled: true, size: 60, background: 'rgba(0,0,0,0.1)' } } }
    const game = { record_id: 1, title: 'Game', banner_url: '' }
    const { container } = render(<BannerLayoutRenderer game={game} layout={layout} onSelect={() => {}} />)
    const root = container.querySelector('.banner-root')
    expect(root).toBeTruthy()
    expect(root.className).not.toMatch(/bg-\[#1F2937\]|bg-secondary/)
    // The image region (inset by the panel) still carries the fallback colour.
    const region = [...root.children].find((el) => el.style.bottom === '60px')
    expect(region?.className).toMatch(/bg-\[#1F2937\]/)
  })
})

it('uses independent uninstalled badge and text colors while preserving installed colors', () => {
  const layout = { fields: [{ id: 'installedState', visible: true, badge: true, textColor: '#112233',
    badgeColor: '#223344', uninstalledTextColor: '#445566', uninstalledBadgeColor: '#556677' }] }
  const game = { record_id: 1, title: 'Example', hasInstalledVersion: true }
  const { getByText, rerender } = render(<BannerLayoutRenderer game={game} layout={layout} />)
  expect(getByText('Installed').style.color).toBe('rgb(17, 34, 51)')
  rerender(<BannerLayoutRenderer game={{...game, hasInstalledVersion: false}} layout={layout} />)
  expect(getByText('Uninstalled').style.color).toBe('rgb(68, 85, 102)')
  expect(getByText('Uninstalled').style.backgroundColor).toBe('rgb(85, 102, 119)')
})
