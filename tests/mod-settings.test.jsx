// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest'
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import Mods from '../src/components/settings/Mods.jsx'
import {settingsIcons} from '../src/components/settings/settingsIcons.js'
afterEach(()=>{cleanup();delete window.electronAPI})
test('Settings searchable global editor creates or edits catalog only and shows no per-title install controls',async()=>{
  let rows=[{id:7,name:'Shared Guide',type:'Walkthrough',url:'https://example.test/global'},{id:8,name:'Other Patch',type:'Patch',url:null}]
  const saveCatalogMod=vi.fn(async args=>{
    if(args.operation==='edit')rows=rows.map(row=>row.id===args.modId?{id:row.id,name:args.name,type:args.type,url:args.url}:row)
    else rows.push({id:9,name:args.name,type:args.type,url:args.url})
    return {success:true}
  })
  window.electronAPI={listModsCatalog:async()=>[...rows],saveCatalogMod}
  expect(settingsIcons.some(item=>item.name==='Mods'&&!item.hidden)).toBe(true)
  render(<Mods/>)
  await screen.findByRole('button',{name:'Edit Shared Guide'})
  fireEvent.change(screen.getByLabelText('Search reusable mods'),{target:{value:'walkthrough'}})
  expect(screen.queryByRole('button',{name:'Edit Other Patch'})).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Edit Shared Guide'}))
  expect(screen.queryByLabelText('Title-specific URL (optional)')).toBeNull()
  fireEvent.change(screen.getByLabelText('Global mod URL (optional)'),{target:{value:'https://example.test/new'}})
  fireEvent.click(screen.getByRole('button',{name:'Save reusable mod'}))
  await screen.findByText('Reusable mod saved.')
  expect(saveCatalogMod).toHaveBeenLastCalledWith({operation:'edit',modId:7,name:'Shared Guide',type:'Walkthrough',url:'https://example.test/new'})
  fireEvent.click(screen.getByRole('button',{name:'New mod'}))
  fireEvent.change(screen.getByLabelText('Mod name'),{target:{value:'New utility'}})
  fireEvent.click(screen.getByRole('button',{name:'Save reusable mod'}))
  await waitFor(()=>expect(saveCatalogMod).toHaveBeenLastCalledWith(expect.objectContaining({operation:'create',name:'New utility'})))
  expect(screen.queryByRole('button',{name:'Mark installed'})).toBeNull()
})
