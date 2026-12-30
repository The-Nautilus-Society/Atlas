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
  const groups = Array.from({length:8}, (_,i)=>({key:'custom',label:'External',value:String(i),url:'https://example'+i+'.com/',dlc:[]}))
  const {unmount}=render(<ExternalLinksBar groups={groups}/>)
  const more=screen.getByRole('button',{name:'More external links'})
  fireEvent.click(more)
  expect(more.getAttribute('aria-expanded')).toBe('true')
  const overflow=screen.getByRole('region',{name:'All external links'})
  expect(overflow.parentElement).toBe(document.body)
  expect(overflow.querySelectorAll('a')).toHaveLength(8)
  fireEvent.pointerDown(overflow)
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

test('same provider has one hoverable icon with distinct season links and mapped DLC',()=>{
  window.electronAPI={openExternalUrl:vi.fn()}
  const steam=(value,title)=>({key:'steam_appid',label:'Steam',value,url:'https://store.steampowered.com/app/'+value,title,dlc:[]})
  const first={...steam('1','Season 1'),dlc:[{...steam('3','Wallpapers'),isDlc:true}]}
  const second=steam('2','Season 2')
  const {unmount}=render(<ExternalLinksBar groups={[first,second]}/>)
  const button=screen.getByRole('button',{name:'Steam links'})
  expect(screen.queryByRole('button',{name:'Open Steam 1'})).toBeNull()
  fireEvent.mouseEnter(button)
  const menu=screen.getByRole('region',{name:'Steam links'})
  expect(menu.querySelectorAll('a')).toHaveLength(3)
  expect(menu.textContent).toContain('Part of Season 1')
  fireEvent.click(screen.getByRole('link',{name:/Season 2/}))
  expect(window.electronAPI.openExternalUrl).toHaveBeenCalledExactlyOnceWith(second.url)
  expect(screen.queryByRole('region',{name:'Steam links'})).toBeNull()
  unmount();delete window.electronAPI
})

test('provider dropdown keeps exact exported IDs until curated labels are available',()=>{
  const groups=buildGroupedGameLinks({external_ids:{steam_appids:['100','200','300'],steam_dlc_appids:['300'],steam_dlc_parents:{steam:{'100':['300']}}}})
  const {unmount}=render(<ExternalLinksBar groups={groups}/>)
  fireEvent.mouseEnter(screen.getByRole('button',{name:'Steam links'}))
  const menu=screen.getByRole('region',{name:'Steam links'})
  expect(menu.textContent).toContain('Steam 100')
  expect(menu.textContent).toContain('Steam 200')
  expect(menu.textContent).toContain('Steam 300 · DLC')
  expect(menu.textContent).toContain('Part of Steam 100')
  unmount()
})
