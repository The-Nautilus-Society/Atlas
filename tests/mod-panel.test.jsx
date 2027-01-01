// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import GameDetailPage from '../src/components/detail/GameDetailPage.jsx'
import ModsPanel from '../src/components/detail/page/ModsPanel.jsx'
import VersionsTab from '../src/components/detail/window/VersionsTab.jsx'
const original=window.electronAPI
afterEach(()=>{cleanup();window.electronAPI=original})
const initialLayout={rows:[{type:'columns',columns:[{mode:'flex'}],cells:[['previews','details']]}],disabledPanels:[]}
const game={record_id:51,title:'Mod tracking fixture',selected_version_id:101,versions:[{version_id:101,version:'2.0',game_path:'/fixture/current',exec_path:'/fixture/current/game.exe',isInstalled:true},{version_id:102,version:'1.0',game_path:'/fixture/older',exec_path:'/fixture/older/game.exe',isInstalled:true},{version_id:103,version:'3.0',game_path:'',isInstalled:false,source:'steam',source_app_id:'9999'}]}

test('Mods opt-in preserves existing editor, reuses catalog and marks only selected installed version',async()=>{
  let config={Appearance:{detailLayout:JSON.stringify(initialLayout)}}
  let linked=[{id:1,name:'Cached Utility',type:'Cheat',url:'https://example.test/info',manual:0,fetchedAt:1000,advertisedVersion:'3.1'}]
  const catalog=[...linked,{id:2,name:'Reusable Guide',type:'Walkthrough',url:null}]
  const marks=new Map()
  const getTitleMods=vi.fn(async({versionId})=>({mods:[...linked],catalog:[...catalog],marks:marks.get(versionId)||[],installation:{key:'key-'+versionId},canMark:versionId!==103,installedVersions:[101,102].map(id=>({versionId:id,key:'key-'+id,version:id===101?'2.0':'1.0',marks:marks.get(id)||[]}))}))
  const saveTitleMod=vi.fn(async args=>{
    if(args.operation==='attach')linked.push({...catalog.find(m=>m.id===args.modId),manual:1,titleUrl:args.titleUrl})
    if(args.operation==='create'){const mod={id:3,name:args.name,type:args.type,url:args.url,titleUrl:args.titleUrl,manual:1};linked.push(mod);catalog.push(mod)}
    return {success:true}
  })
  const markVersionMod=vi.fn(async args=>{const previous=(marks.get(args.versionId)||[]).filter(m=>m.modId!==args.modId);if(args.installed)previous.push({modId:args.modId,modVersion:args.modVersion,notes:args.notes});marks.set(args.versionId,previous);return {success:true}})
  window.electronAPI={getPreviews:async()=>[],onGameUpdated:()=>()=>{},getConfig:async()=>config,saveSettings:vi.fn(async next=>{config=next;return {success:true}}),getTitleMods,saveTitleMod,markVersionMod,setSelectedGameVersion:vi.fn(async()=>({success:true}))}
  await act(async()=>render(<GameDetailPage game={game}/>))
  expect(screen.queryByRole('region',{name:'Mods'})).toBeNull()
  expect(getTitleMods).not.toHaveBeenCalled()
  fireEvent.click(screen.getByTitle('Edit panel layout'))
  fireEvent.change(screen.getByRole('combobox',{name:'Add panel'}),{target:{value:'mods'}})
  fireEvent.click(screen.getByTitle('Done editing layout'))
  const panel=()=>within(screen.getByRole('region',{name:'Mods'}))
  await screen.findByText('Cached Utility')
  expect(panel().getByText('Not marked installed')).toBeTruthy()
  expect(panel().getByText(/Listed 3.1/)).toBeTruthy()
  await waitFor(()=>expect(JSON.parse(config.Appearance.detailLayout).disabledPanels).not.toContain('mods'))
  fireEvent.click(panel().getByRole('button',{name:'Add mod'}))
  fireEvent.change(panel().getByLabelText('Search reusable mods'),{target:{value:'walkthrough'}})
  expect(within(panel().getByLabelText('Existing catalog mod')).getByRole('option',{name:'Reusable Guide (Walkthrough)'})).toBeTruthy()
  fireEvent.change(panel().getByLabelText('Existing catalog mod'),{target:{value:'2'}})
  fireEvent.change(panel().getByLabelText('Title-specific URL (optional)'),{target:{value:'https://example.test/game-51-guide'}})
  await act(async()=>fireEvent.click(panel().getByRole('button',{name:'Attach'})))
  expect(saveTitleMod).toHaveBeenLastCalledWith(expect.objectContaining({operation:'attach',modId:2,titleUrl:'https://example.test/game-51-guide'}))
  expect(panel().getByRole('button',{name:'Open Reusable Guide title link'})).toBeTruthy()
  expect(panel().getByText('Reusable Guide')).toBeTruthy()
  fireEvent.click(panel().getByRole('button',{name:'Add mod'}))
  fireEvent.change(panel().getByLabelText('Mod name'),{target:{value:'My Patch'}})
  fireEvent.change(panel().getByLabelText('Mod type'),{target:{value:'Custom type'}})
  fireEvent.change(panel().getByLabelText('Global mod URL (optional)'),{target:{value:'https://example.test/global'}})
  fireEvent.change(panel().getByLabelText('Title-specific URL (optional)'),{target:{value:'https://example.test/title'}})
  await act(async()=>fireEvent.click(panel().getByRole('button',{name:'Create & link'})))
  const row=()=>within(panel().getByLabelText('Mod My Patch'))
  fireEvent.click(row().getByRole('button',{name:'Mark installed'}))
  expect(markVersionMod).not.toHaveBeenCalled()
  expect(panel().getByLabelText('Installed game version').value).toBe('key-101')
  expect(within(panel().getByLabelText('Installed game version')).queryByRole('option',{name:'3.0'})).toBeNull()
  fireEvent.change(panel().getByLabelText('Installed mod version'),{target:{value:'v2.5'}})
  fireEvent.change(panel().getByLabelText('Mod notes'),{target:{value:'Fixture notes'}})
  await act(async()=>fireEvent.click(panel().getByRole('button',{name:'Save installed tracking'})))
  expect(markVersionMod).toHaveBeenCalledWith({recordId:51,versionId:101,installationKey:'key-101',modId:3,installed:true,modVersion:'v2.5',notes:'Fixture notes'})
  expect(row().getByText('Marked installed · v2.5')).toBeTruthy()
  const pick=async regex=>{
    fireEvent.click(screen.getByRole('button',{name:'Choose version or install options'}))
    await act(async()=>fireEvent.click(within(screen.getByRole('dialog',{name:'Choose version'})).getByRole('button',{name:regex})))
    await screen.findByText('My Patch')
  }
  await pick(/^1\.0 Installed/)
  expect(row().getByText('Not marked installed')).toBeTruthy()
  await pick(/^3\.0 Not installed/)
  // Missing selected Steam build may still track a different physical build.
  fireEvent.click(row().getByRole('button',{name:'Mark installed'}))
  expect(panel().getByLabelText('Installed game version').value).toBe('key-101')
  fireEvent.change(panel().getByLabelText('Installed game version'),{target:{value:'key-102'}})
  expect(panel().getByLabelText('Mod notes').value).toBe('')
  fireEvent.change(panel().getByLabelText('Mod notes'),{target:{value:'Older only'}})
  await act(async()=>fireEvent.click(panel().getByRole('button',{name:'Save installed tracking'})))
  expect(markVersionMod).toHaveBeenLastCalledWith(expect.objectContaining({versionId:102,installationKey:'key-102',notes:'Older only'}))
  expect(row().getByText(/Also tracked on:.*1.0/)).toBeTruthy()
  await pick(/^2\.0 Installed/)
  expect(row().getByText('Fixture notes')).toBeTruthy()
  fireEvent.click(row().getByRole('button',{name:'Unmark'}))
  fireEvent.click(screen.getByRole('button',{name:'Cancel'}))
  expect(row().getByText('Marked installed · v2.5')).toBeTruthy()
  fireEvent.click(row().getByRole('button',{name:'Unmark'}))
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Unmark tracking'})))
  expect(row().getByText('Not marked installed')).toBeTruthy()
  expect(markVersionMod).toHaveBeenLastCalledWith(expect.objectContaining({versionId:101,installationKey:'key-101',installed:false}))
})


test('collapsed Properties Mods section reuses the same component and refreshes selected-version marks in both views',async()=>{
  const marks=new Map(),listeners=new Set(),mod={id:8,name:'Shared Mod',type:'Other',manual:1}
  const getTitleMods=vi.fn(async({versionId})=>({mods:[mod],catalog:[mod],marks:marks.get(versionId)||[],installation:{key:'key-'+versionId},canMark:true,source:{linked:0,cachedAt:null}}))
  const markVersionMod=vi.fn(async args=>{marks.set(args.versionId,args.installed?[{modId:8,modVersion:args.modVersion,notes:args.notes}]:[]);listeners.forEach(fn=>fn());return {success:true}})
  window.electronAPI={getTitleMods,markVersionMod,onTitleModsChanged:fn=>{listeners.add(fn);return()=>listeners.delete(fn)}}
  const renderViews=version=><div><ModsPanel recordId={51} version={game.versions[0]}/><VersionsTab recordId={51} versions={game.versions} selectedVersion={version} versionData={{}} onVersionInputChange={()=>{}} /></div>
  const view=render(renderViews(game.versions[0]))
  await screen.findByText('Shared Mod')
  expect(getTitleMods).toHaveBeenCalledTimes(1)
  expect(screen.getByText(/No supported F95 thread/)).toBeTruthy()
  const summary=screen.getByText('Mods for selected version')
  fireEvent.click(summary)
  await waitFor(()=>expect(screen.getAllByRole('region',{name:'Mods'})).toHaveLength(2))
  await waitFor(()=>expect(screen.getAllByText('Shared Mod')).toHaveLength(2))
  const [detail,property]=screen.getAllByRole('region',{name:'Mods'}).map(node=>within(node))
  fireEvent.click(property.getByRole('button',{name:'Mark installed'}))
  expect(property.queryByLabelText('Installed game version')).toBeNull()
  fireEvent.change(property.getByLabelText('Installed mod version'),{target:{value:'Properties v2'}})
  fireEvent.change(property.getByLabelText('Mod notes'),{target:{value:'Cross-view notes'}})
  await act(async()=>fireEvent.click(property.getByRole('button',{name:'Save installed tracking'})))
  await waitFor(()=>expect(detail.getByText('Cross-view notes')).toBeTruthy())
  view.rerender(renderViews(game.versions[1]))
  await waitFor(()=>expect(screen.getAllByRole('region',{name:'Mods'})[1].textContent).toContain('Not marked installed'))
  expect(detail.getByText('Marked installed · Properties v2')).toBeTruthy()
  expect(listeners.size).toBe(2)
  view.unmount()
  expect(listeners.size).toBe(0)
})
