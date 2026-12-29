// @vitest-environment jsdom
import { test, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import GameDetailPage from '../src/components/detail/GameDetailPage.jsx'

const game = {record_id:7,title:'Synthetic title',versions:[],creator:'Fixture'}
const api = window.electronAPI
afterEach(() => {cleanup();window.electronAPI=api})
const setup = async props => {
  window.electronAPI = {getPreviews:async()=>[],onGameUpdated:()=>()=>{},getConfig:async()=>({})}
  let page
  await act(async()=>{page=render(<GameDetailPage game={game} {...props}/>)})
  return page
}

test('compact position beside Back tracks bare arrows without leaving the page',async()=>{
  const onMove=vi.fn()
  const navigation={index:1,total:3,onMove}
  const page=await setup({navigation})
  const counter=screen.getByRole('status',{name:'Gallery position'})
  expect(counter.textContent).toBe('2 / 3')
  expect(counter.parentElement.querySelector('button').textContent).toContain('Back')
  expect(screen.queryByLabelText('Detail gallery navigation')).toBeNull()
  expect(screen.queryByTitle('Previous title (Left arrow)')).toBeNull()
  expect(screen.queryByTitle('Next title (Right arrow)')).toBeNull()
  fireEvent.keyDown(window,{key:'ArrowLeft'})
  fireEvent.keyDown(window,{key:'ArrowRight'})
  expect(onMove.mock.calls).toEqual([[-1],[1]])
  await act(async()=>page.rerender(<GameDetailPage game={game} navigation={{...navigation,index:2}}/>))
  expect(screen.getByRole('status',{name:'Gallery position'}).textContent).toBe('3 / 3')
  fireEvent.keyDown(window,{key:'ArrowRight'})
  expect(onMove).toHaveBeenCalledTimes(2)
  const input=document.createElement('input');document.body.appendChild(input)
  fireEvent.keyDown(input,{key:'ArrowLeft'});input.remove()
  expect(onMove).toHaveBeenCalledTimes(2)
  await act(async()=>page.rerender(<GameDetailPage game={game} navigation={navigation} navigationBlocked/>))
  fireEvent.keyDown(window,{key:'ArrowLeft'})
  expect(onMove).toHaveBeenCalledTimes(2)
})

test('Discovery detail actions recheck eligibility, report only successful writes, and open chooser explicitly', async()=>{
 const catalog={record_id:'catalog:2',catalogKey:'atlas:2',title:'Discovery fixture',versions:[],isCatalogEntry:true,isMetadataOnly:true,f95_id:9002}
 const onWishlistChanged=vi.fn(), onBlacklisted=vi.fn(), onOpenUpdate=vi.fn(), validate=vi.fn().mockResolvedValue(true)
 const toggleWishlistEntry=vi.fn().mockResolvedValueOnce({success:false,error:'Refused fixture'}).mockResolvedValueOnce({success:true,isWishlisted:true})
 const addBlacklistEntry=vi.fn().mockResolvedValue({success:true})
 window.electronAPI={getBrowsePreviewUrls:async()=>[],onGameUpdated:()=>()=>{},getConfig:async()=>({}),isWishlistEntry:async()=>false,toggleWishlistEntry,addBlacklistEntry}
 const nav={discovery:true,sessionId:{filters:{}},index:0,total:2,onSkip:vi.fn(),onExit:vi.fn(),validate}
 await act(async()=>render(<GameDetailPage game={catalog} navigation={nav} onWishlistChanged={onWishlistChanged} onBlacklisted={onBlacklisted} onOpenUpdate={onOpenUpdate}/>))
 expect(screen.queryByRole('status',{name:'Gallery position'})).toBeNull()
 expect(screen.getByLabelText('Discovery Queue actions')).toBeTruthy()
 expect(onOpenUpdate).not.toHaveBeenCalled()
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Download',exact:true})))
 expect(onOpenUpdate).toHaveBeenCalledWith(catalog)
 expect(onWishlistChanged).not.toHaveBeenCalled()
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Wishlist',exact:true})))
 expect(screen.getByText(/Refused fixture/)).toBeTruthy()
 expect(onWishlistChanged).not.toHaveBeenCalled()
 fireEvent.click(screen.getByRole('button',{name:'OK'}))
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Wishlist',exact:true})))
 expect(onWishlistChanged).toHaveBeenCalledWith({success:true,isWishlisted:true},catalog,nav.sessionId)
 validate.mockResolvedValueOnce(false)
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Blacklist',exact:true})))
 expect(addBlacklistEntry).not.toHaveBeenCalled()
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Blacklist',exact:true})))
 expect(onBlacklisted).toHaveBeenCalledWith({success:true},catalog,nav.sessionId)
 fireEvent.click(screen.getByRole('button',{name:'Skip',exact:true}))
 expect(nav.onSkip).toHaveBeenCalledTimes(1)
 fireEvent.keyDown(window,{key:'ArrowRight'})
 expect(nav.onSkip).toHaveBeenCalledTimes(1)
})
