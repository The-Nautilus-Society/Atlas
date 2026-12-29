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

test('real detail controls and bare arrows navigate without leaving the page',async()=>{
  const onMove=vi.fn()
  const navigation={index:1,total:3,onMove}
  const page=await setup({navigation})
  fireEvent.click(screen.getByTitle('Previous title (Left arrow)'))
  fireEvent.keyDown(window,{key:'ArrowRight'})
  expect(onMove.mock.calls).toEqual([[-1],[1]])
  await act(async()=>page.rerender(<GameDetailPage game={game} navigation={{...navigation,index:2}}/>))
  expect(screen.getByTitle('Next title (Right arrow)').disabled).toBe(true)
  fireEvent.keyDown(window,{key:'ArrowRight'})
  expect(onMove).toHaveBeenCalledTimes(2)
  const input=document.createElement('input');document.body.appendChild(input)
  fireEvent.keyDown(input,{key:'ArrowLeft'});input.remove()
  expect(onMove).toHaveBeenCalledTimes(2)
  await act(async()=>page.rerender(<GameDetailPage game={game} navigation={navigation} navigationBlocked/>))
  expect(screen.getByTitle('Previous title (Left arrow)').disabled).toBe(true)
  fireEvent.keyDown(window,{key:'ArrowLeft'})
  expect(onMove).toHaveBeenCalledTimes(2)
})
