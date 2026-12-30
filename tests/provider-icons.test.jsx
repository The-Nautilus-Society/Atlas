// @vitest-environment jsdom
import { expect, test, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { providerIcon } from '../src/components/detail/providerIcons.js'
import { buildGroupedGameLinks } from '../src/components/detail/gameLinks.js'
import { buildExternalLinks } from '../src/components/detail/externalLinks.js'
import { ExternalLinksBar } from '../src/components/detail/ExternalLinksSection.jsx'
test('bundles common providers and shares one offline icon for creator subdomains', () => {
  for (const url of ['https://patreon.com/a','https://f95zone.to/threads/1','https://lewdcorner.com/threads/2','https://store.steampowered.com/app/1','https://gog.com/game/test','https://discord.gg/test','https://ko-fi.com/example','https://vndb.org/v1','https://fantia.jp/fanclubs/1','https://subscribestar.adult/creator','https://dlsite.com/example','https://oppaiman.com/example']) {
    const image = providerIcon({url}).image
    expect(image).toBeTruthy()
    expect(image).not.toMatch(/^https?:/)
  }
  expect(providerIcon({url:'https://one.itch.io/a'}).image).toBe(providerIcon({url:'https://two.itch.io/b'}).image)
  expect(providerIcon({url:'https://itch.io.example.test/a'}).image).toBeNull()
  expect(providerIcon({url:'https://oppaiman.com/a'}).image).toBeTruthy()
})
test('banner opens a source link, never a remote favicon', () => {
  window.electronAPI = { openExternalUrl: vi.fn() }
  const group={key:'patreon',label:'Patreon',value:'creator',url:'https://patreon.com/creator',dlc:[]}
  const {container,unmount}=render(<ExternalLinksBar groups={[group]}/>)
  expect(container.querySelector('img').getAttribute('src')).not.toMatch(/^https?:/)
  fireEvent.click(screen.getByRole('button',{name:'Open Patreon creator'}))
  expect(window.electronAPI.openExternalUrl).toHaveBeenCalledWith(group.url)
  unmount();delete window.electronAPI
})

test('custom URLs keep their actual provider icon; overflow dismisses with Escape', () => {
  const links=buildExternalLinks({custom:['https://oppaiman.com/example']})
  expect(links[0].url).toBe('https://oppaiman.com/example')
  expect(providerIcon(links[0]).image).toBeTruthy()
  const groups = Array.from({length:8}, (_,i)=>({key:'custom',label:'External',value:String(i),url:'https://example.com/'+i,dlc:[]}))
  const {unmount}=render(<ExternalLinksBar groups={groups}/>)
  const more=screen.getByRole('button',{name:'More external links'})
  fireEvent.click(more)
  expect(more.getAttribute('aria-expanded')).toBe('true')
  fireEvent.keyDown(window,{key:'Escape'})
  expect(more.getAttribute('aria-expanded')).toBe('false')
  unmount()
})

test('numeric catalog mappings expose bundled F95 and LewdCorner icons without stored URLs', () => {
  const groups=buildGroupedGameLinks({f95_id:'900005',lc_id:'900006'})
  expect(groups.map(g=>[g.label,g.url])).toEqual([
    ['F95 Thread','https://f95zone.to/threads/900005/'],
    ['LewdCorner','https://lewdcorner.com/threads/900006/'],
  ])
  const {container,unmount}=render(<ExternalLinksBar groups={groups}/>)
  expect(screen.getByRole('button',{name:'Open F95 Thread 900005'})).toBeTruthy()
  expect(screen.getByRole('button',{name:'Open LewdCorner 900006'})).toBeTruthy()
  expect([...container.querySelectorAll('img')].every(image=>!/^https?:/.test(image.getAttribute('src')))).toBe(true)
  expect(container.querySelectorAll('img')).toHaveLength(2)
  unmount()
})
test('a stored LC thread and an F95 mapping retain both distinct links', () => {
  const links=buildGroupedGameLinks({siteUrl:'https://lewdcorner.com/threads/example.900006/',lc_id:900006,f95_id:900005})
  expect(links.map(g=>g.url)).toEqual(['https://lewdcorner.com/threads/example.900006/','https://f95zone.to/threads/900005/'])
})
