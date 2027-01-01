// @vitest-environment jsdom
import { afterEach,expect,test,vi } from 'vitest'
import { cleanup,fireEvent,render,screen } from '@testing-library/react'
import QueueMenu from '../src/components/ui/QueueMenu.jsx'
import {builtInRecommendationPresets} from '../src/utils/recommendationPresets.js'

afterEach(cleanup)
test.each(['sidebar','topnav'])('direct %s queue menu groups all preset modes, custom profiles and honors public Browse opt-in',placement=>{
  const onSelect=vi.fn()
  const open=(browseAvailable)=> <QueueMenu placement={placement} presets={[...builtInRecommendationPresets,{id:'custom-local',name:'Custom local',mode:'play'}]} browseAvailable={browseAvailable} onSelect={onSelect}>
    {({toggle,buttonProps})=><button onClick={toggle} {...buttonProps}>Queues</button>}
  </QueueMenu>
  const view=render(open(true))
  fireEvent.click(screen.getByRole('button',{name:'Queues'}))
  fireEvent.click(screen.getByRole('menuitem',{name:/Favorites First/}))
  expect(onSelect).toHaveBeenCalledWith('discovery','favorites-first')
  fireEvent.click(screen.getByRole('button',{name:'Queues'}))
  fireEvent.click(screen.getByRole('menuitem',{name:/Custom local/}))
  expect(onSelect).toHaveBeenCalledWith('play','custom-local')
  view.rerender(open(false))
  fireEvent.click(screen.getByRole('button',{name:'Queues'}))
  expect(screen.queryByRole('menuitem',{name:/Favorites First/})).toBeNull()
  fireEvent.click(screen.getByRole('menuitem',{name:/Reclaim Space/}))
  expect(onSelect).toHaveBeenCalledWith('cleanup','cleanup-space')
})

// jsdom cannot lay out pixels. Pin the real measured top and footer budget,
// including when the viewport shrinks while the menu is open.
test.each(['sidebar','topnav'])('%s Queue menu reserves the actual footer space and lets keyboard reach the last preset',placement=>{
  const rect=vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(()=>({top:220}))
  const viewport=vi.spyOn(window,'innerHeight','get').mockReturnValue(1000)
  const onSelect=vi.fn()
  try {
    render(<QueueMenu placement={placement} presets={builtInRecommendationPresets} browseAvailable onSelect={onSelect}>
      {({toggle,buttonProps})=><button onClick={toggle} {...buttonProps}>Queues</button>}
    </QueueMenu>)
    const trigger=screen.getByRole('button',{name:'Queues'})
    fireEvent.click(trigger)
    const menu=screen.getByRole('menu',{name:'Queues'})
    expect(menu.style.maxHeight).toBe('732px')
    viewport.mockReturnValue(860)
    fireEvent(window,new Event('resize'))
    expect(menu.style.maxHeight).toBe('592px')
    const last=screen.getByRole('menuitem',{name:/Original Title Order/})
    fireEvent.keyDown(document.activeElement,{key:'End'})
    expect(document.activeElement).toBe(last)
    fireEvent.keyDown(last,{key:'Escape'})
    expect(document.activeElement).toBe(trigger)
    expect(screen.queryByRole('menu')).toBeNull()
  } finally {rect.mockRestore();viewport.mockRestore()}
})
