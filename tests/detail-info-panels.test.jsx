// @vitest-environment jsdom
import { test, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { CoverPanel, DescriptionPanel, hasCoverArt, hasDescription } from '../src/components/detail/page/InfoPanel.jsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const successfulProbe = () => vi.stubGlobal('Image', class { set src(value) { this.url = value; this.onload?.() } get src() { return this.url } })

test('separate cover respects selected Steam season and restored primary artwork', () => {
  successfulProbe()
  const game = { title: 'Example', steam_id: '1072420', steam_library_capsule: 'https://example.com/primary.jpg' }
  const primary = { source: 'steam', source_app_id: '1072420' }
  const second = { source: 'steam', source_app_id: '1096900' }
  const { rerender } = render(<CoverPanel game={game} selectedVersion={primary} />)
  const poster = () => screen.getByAltText('Example box art')
  expect(poster().getAttribute('src')).toBe(game.steam_library_capsule)
  expect(poster().style.maxHeight).toBe('300px')
  rerender(<CoverPanel game={game} selectedVersion={second} />)
  expect(poster().getAttribute('src')).toBe('https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/1096900/library_600x900.jpg')
  rerender(<CoverPanel game={game} selectedVersion={primary} />)
  expect(poster().getAttribute('src')).toBe(game.steam_library_capsule)
})

test('cover keeps known GOG artwork and no speculative lookup for unknown games', () => {
  const probe = vi.fn(function () {})
  vi.stubGlobal('Image', probe)
  const unknown = { title: 'Unknown', steam_library_capsule: 'https://example.com/orphan.jpg' }
  expect(hasCoverArt(unknown)).toBe(false)
  const { rerender } = render(<CoverPanel game={unknown} selectedVersion={{ source: 'steam', source_app_id: 'invalid' }} />)
  expect(probe).not.toHaveBeenCalled()
  expect(screen.queryByRole('region', { name: 'Cover' })).toBeNull()
  const gog = { title: 'GOG test', gog_id: '123', gog_library_capsule: 'https://example.com/gog.jpg' }
  expect(hasCoverArt(gog)).toBe(true)
  rerender(<CoverPanel game={gog} />)
  expect(screen.queryByRole('region', { name: 'Cover' })).toBeNull()
  act(() => probe.mock.instances[0].onload())
  expect(screen.getByAltText('GOG test box art').getAttribute('src')).toBe(gog.gog_library_capsule)
})

test('failed known capsule probes hide the entire cover panel', () => {
  const probes = []
  vi.stubGlobal('Image', vi.fn(function () { probes.push(this) }))
  render(<CoverPanel game={{ title: 'GOG test', gog_id: '123', gog_library_capsule: 'https://example.com/gog.jpg' }} />)
  expect(screen.queryByRole('region', { name: 'Cover' })).toBeNull()
  act(() => probes[0].onerror())
  expect(screen.queryByRole('region', { name: 'Cover' })).toBeNull()
})

test('description clamps actual rendered overflow and can expand and collapse without losing text', () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(250)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100)
  const text = 'A description with enough rendered lines to need expanding.'
  render(<DescriptionPanel game={{ title: 'Example', overview: `<b>${text}</b>` }} />)
  const description = screen.getByText(text)
  const more = screen.getByRole('button', { name: 'Read more' })
  expect(more.getAttribute('aria-expanded')).toBe('false')
  expect(description.style.webkitLineClamp).toBe('5')
  fireEvent.click(more)
  expect(description.style.webkitLineClamp).toBe('')
  expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
  expect(description.style.webkitLineClamp).toBe('5')
})

test('short or absent description needs no expand button', () => {
  const { rerender } = render(<DescriptionPanel game={{ overview: 'Short.' }} />)
  expect(screen.queryByRole('button', { name: 'Read more' })).toBeNull()
  rerender(<DescriptionPanel game={{}} />)
  expect(screen.queryByRole('region', { name: 'Description' })).toBeNull()
  expect(hasDescription({ overview: '<p>&nbsp; </p>' })).toBe(false)
  rerender(<DescriptionPanel game={{ overview: '<p>&nbsp; </p>' }} />)
  expect(screen.queryByRole('region', { name: 'Description' })).toBeNull()
})

test('hidden cover heading leaves named region and valid artwork intact', () => {
  successfulProbe()
  const game = { title: 'Example', atlas_cover: 'https://example.com/cover.jpg' }
  const { rerender } = render(<CoverPanel game={game} />)
  expect(screen.getByRole('heading', { name: 'Cover' })).toBeTruthy()
  rerender(<CoverPanel hideHeading game={game} />)
  expect(screen.queryByRole('heading', { name: 'Cover' })).toBeNull()
  expect(screen.getByRole('region', { name: 'Cover' }).firstElementChild.getAttribute('src')).toBe(game.atlas_cover)
})

test('hidden description heading retains region and disclosure', () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(250)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100)
  render(<DescriptionPanel hideHeading game={{ overview: 'Description body.' }} />)
  expect(screen.queryByRole('heading', { name: 'Description' })).toBeNull()
  expect(screen.getByRole('region', { name: 'Description' }).firstElementChild.textContent).toBe('Description body.')
  fireEvent.click(screen.getByRole('button', { name: 'Read more' }))
  expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy()
})

test('Atlas-only cover is available and uses the stored local media path', () => {
  const probe = vi.fn(function () {})
  vi.stubGlobal('Image', probe)
  const game = { title: 'Atlas test', atlas_cover: 'C:/Atlas/data/images/atlas_cover.jpg' }
  const localSrc = 'atlas-media://local/C%3A%2FAtlas%2Fdata%2Fimages%2Fatlas_cover.jpg'
  expect(hasCoverArt(game)).toBe(true)
  render(<CoverPanel game={game} />)
  expect(screen.queryByRole('region', { name: 'Cover' })).toBeNull()
  act(() => probe.mock.instances[0].onload())
  expect(screen.getByAltText('Atlas test box art').getAttribute('src')).toBe(localSrc)
  expect(probe).toHaveBeenCalledTimes(1)
  expect(probe.mock.instances[0].src).toBe(localSrc)
})

test('Atlas record cover can fall back after stored provider artwork but never cross a Steam season', () => {
  const probes = []
  vi.stubGlobal('Image', vi.fn(function () { probes.push(this) }))
  const game = { title: 'Atlas test', steam_id: '123', steam_library_capsule: 'https://example.com/steam.jpg', atlas_cover: 'https://example.com/atlas.jpg' }
  const { rerender } = render(<CoverPanel game={game} />)
  expect(probes[0].src).toBe(game.steam_library_capsule)
  act(() => probes[0].onerror())
  expect(probes[1].src).toBe(game.atlas_cover)
  act(() => probes[1].onload())
  expect(screen.getByAltText('Atlas test box art').getAttribute('src')).toBe(game.atlas_cover)
  rerender(<CoverPanel game={game} selectedVersion={{ source: 'steam', source_app_id: '456' }} />)
  expect(probes[2].src).toBe('https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/456/library_600x900.jpg')
  act(() => probes[2].onerror())
  expect(probes.length).toBe(3)
  expect(screen.queryByRole('region', { name: 'Cover' })).toBeNull()
})

test('cover that fails during display also removes the whole standalone panel', () => {
  successfulProbe()
  render(<CoverPanel game={{ title: 'Example', atlas_cover: 'https://example.com/cover.jpg' }} />)
  fireEvent.error(screen.getByAltText('Example box art'))
  expect(screen.queryByRole('region', { name: 'Cover' })).toBeNull()
})

// Persisted full-description preference bypasses measurement and disclosure;
// turning it off restores the usual per-title expansion behavior.
test('full description opt-in renders all lines without disclosure and preserves hidden headings', () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100)
  const text = 'Long overview. '.repeat(100)
  const { rerender } = render(<DescriptionPanel game={{ overview: text }} showFull hideHeading />)
  const region = screen.getByRole('region', { name: 'Description' })
  expect(region.firstElementChild.textContent.trim()).toBe(text.trim())
  expect(region.firstElementChild.style.webkitLineClamp).toBe('')
  expect(screen.queryByRole('button', { name: /Read more|Show less/ })).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Description' })).toBeNull()
  rerender(<DescriptionPanel game={{ overview: text }} />)
  expect(region.querySelector('div').style.webkitLineClamp).toBe('5')
  expect(screen.getByRole('button', { name: 'Read more' })).toBeTruthy()
  rerender(<DescriptionPanel game={{ overview: 'Short.' }} showFull />)
  expect(screen.queryByRole('button', { name: /Read more|Show less/ })).toBeNull()
  rerender(<DescriptionPanel game={{ overview: '&nbsp;' }} showFull />)
  expect(screen.queryByRole('region', { name: 'Description' })).toBeNull()
})
