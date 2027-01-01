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
