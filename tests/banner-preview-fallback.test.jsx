// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react'

import BannerLayoutRenderer from '../src/components/library/bannerLayout/BannerLayoutRenderer.jsx'

// #206: LewdCorner often fails to serve a thread's main banner while its
// attachments load fine. A banner that fails to load is replaced by the first
// still preview instead of leaving an empty tile.

const imgSrcs = (container) => [...container.querySelectorAll('img')].map((img) => img.getAttribute('src'))

afterEach(() => { cleanup(); delete window.electronAPI })

describe('banner falls back to a preview (#206)', () => {
  it('swaps a failed library banner for the first image preview', async () => {
    const getPreviews = vi.fn().mockResolvedValue(['https://x/clip.mp4', 'https://x/trailer.mpd?t=1', 'https://x/shot1.png', 'https://x/shot2.png'])
    window.electronAPI = { getPreviews }
    const game = { record_id: 7, title: 'Game', banner_url: 'https://x/banner.webp' }
    const { container } = render(<BannerLayoutRenderer game={game} layout={null} onSelect={() => {}} />)
    const banner = container.querySelector('img')
    expect(banner.getAttribute('src')).toContain('banner.webp')
    fireEvent.error(banner)
    await waitFor(() => expect(imgSrcs(container).some((s) => s.includes('shot1.png'))).toBe(true))
    expect(getPreviews).toHaveBeenCalledWith(7)
  })

  it('uses the browse preview source for catalog entries', async () => {
    const getBrowsePreviewUrls = vi.fn().mockResolvedValue(['https://x/lc-attachment.1234/'])
    window.electronAPI = { getPreviews: vi.fn(), getBrowsePreviewUrls }
    const game = { record_id: 'catalog:9', atlas_id: 9, isCatalogEntry: true, title: 'Game', banner_url: 'https://x/banner.webp' }
    const { container } = render(<BannerLayoutRenderer game={game} layout={null} onSelect={() => {}} />)
    fireEvent.error(container.querySelector('img'))
    await waitFor(() => expect(imgSrcs(container).some((s) => s.includes('lc-attachment.1234'))).toBe(true))
  })

  it('only tries once, so a failing preview does not loop', async () => {
    const getPreviews = vi.fn().mockResolvedValue(['https://x/shot1.png'])
    window.electronAPI = { getPreviews }
    const game = { record_id: 7, title: 'Game', banner_url: 'https://x/banner.webp' }
    const { container } = render(<BannerLayoutRenderer game={game} layout={null} onSelect={() => {}} />)
    fireEvent.error(container.querySelector('img'))
    await waitFor(() => expect(imgSrcs(container).some((s) => s.includes('shot1.png'))).toBe(true))
    fireEvent.error(container.querySelector('img'))
    await new Promise((r) => setTimeout(r, 10))
    expect(getPreviews).toHaveBeenCalledTimes(1)
  })
})
