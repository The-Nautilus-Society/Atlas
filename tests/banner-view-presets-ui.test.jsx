// @vitest-environment jsdom
import { test, expect, afterEach, vi } from 'vitest'
import { render, screen, waitFor, act, cleanup, fireEvent } from '@testing-library/react'
import { BannerTemplateProvider, useBannerTemplate } from '../src/theme/BannerTemplateProvider.jsx'
import { bannerViewFor } from '../src/theme/bannerViewScopes.js'
import { getBannerTotalSize } from '../src/components/library/bannerLayout/bannerLayoutSchema.js'
import GameBanner from '../src/components/library/GameBanner.jsx'
import Appearance from '../src/components/settings/Appearance.jsx'
vi.mock('../src/theme/ThemeProvider.jsx', () => ({
  useTheme: () => ({ theme: { id: 'fixture' }, availableThemes: [], setTheme: vi.fn() }),
}))
afterEach(()=>{cleanup();delete window.electronAPI})
const preset=(id,width)=>({id,name:id,layout:{id,name:id,width,height:200,fields:[]}})
const GridProbe=({libraryMode,savedFilter=''})=>{
  const scope=bannerViewFor(libraryMode,savedFilter)
  const template=useBannerTemplate(scope)
  const {width,height}=getBannerTotalSize(template.value)
  return <><output data-testid="grid-size">{width}x{height}</output><GameBanner templateScope={scope} game={{record_id:1,title:'Fixture'}} /></>
}
test('four view switches, live changes and deleted/invalid presets preserve global inheritance and geometry', async()=>{
  const ids={global:'classic',library:'user-library',browse:'user-browse',wishlist:'user-wishlist',favorites:'user-favorites'}
  const presets=[preset('user-library',610),preset('user-browse',420),preset('user-wishlist',333),preset('user-favorites',700)]
  let refresh
  window.electronAPI={
    getSelectedBannerTemplate:vi.fn(async scope=>ids[scope||'global']),
    getUserBannerLayouts:vi.fn(async()=>presets),
    getCustomBannerLayout:async()=>({broken:true}),
    onBannerLayoutUpdated:fn=>{refresh=fn;return ()=>{}},
  }
  const scene=(mode,filter)=><BannerTemplateProvider><GridProbe libraryMode={mode} savedFilter={filter}/></BannerTemplateProvider>
  const {container,rerender}=render(scene('local'))
  const assertWidth=width=>{
    expect(screen.getByTestId('grid-size').textContent).toContain(width+'x')
    expect(container.querySelector('.banner-root').style.width).toBe(width+'px')
  }
  await waitFor(()=>assertWidth(610))
  expect(window.electronAPI.getSelectedBannerTemplate).toHaveBeenCalledTimes(5)
  expect(window.electronAPI.getUserBannerLayouts).toHaveBeenCalledTimes(1)
  rerender(scene('catalog'));assertWidth(420)
  rerender(scene('wishlist'));assertWidth(333)
  rerender(scene('local','builtin-favorites'));assertWidth(700)
  ids.favorites=null;await act(async()=>await refresh());assertWidth(537)
  rerender(scene('catalog'));assertWidth(420)
  ids.browse='user-deleted';await act(async()=>await refresh());assertWidth(537)
  ids.browse='custom';await act(async()=>await refresh());assertWidth(537)
  rerender(scene('local'));assertWidth(610)
})
test('Appearance four independent selects choose and clear overrides',async()=>{
  const set=vi.fn(async()=>({success:true}))
  window.electronAPI={
    getSelectedBannerTemplate:async scope=>!scope?'classic':scope==='browse'?'user-browse':null,
    getUserBannerLayouts:async()=>[preset('user-browse',420)],
    setSelectedBannerTemplate:set,
  }
  render(<Appearance/>)
  const browse=screen.getByRole('combobox',{name:/browse banner preset/i})
  const favorites=screen.getByRole('combobox',{name:/favorites banner preset/i})
  await waitFor(()=>expect(browse.value).toBe('user-browse'))
  expect(favorites.value).toBe('')
  expect(screen.getByRole('combobox',{name:/library banner preset/i}).value).toBe('')
  expect(screen.getByRole('combobox',{name:/wishlist banner preset/i}).value).toBe('')
  fireEvent.change(favorites,{target:{value:'clean-art'}})
  await waitFor(()=>expect(favorites.value).toBe('clean-art'))
  expect(set).toHaveBeenCalledWith('clean-art','favorites')
  fireEvent.change(browse,{target:{value:''}})
  await waitFor(()=>expect(browse.value).toBe(''))
  expect(set).toHaveBeenCalledWith(null,'browse')
  expect(favorites.value).toBe('clean-art')
})
