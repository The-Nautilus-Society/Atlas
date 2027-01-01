// @vitest-environment jsdom
import {act,cleanup,renderHook,waitFor} from '@testing-library/react'
import {afterEach,expect,test,vi} from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import useCreatorHighlightsPreferences from '../src/hooks/useCreatorHighlightsPreferences.js'
const {buildDefaultConfig,mergeWithDefaults}=require('../electron/config/configSchema')
const {writeConfigAtomic}=require('../electron/config/writeConfigAtomic')
const {sanitizeParsedConfig}=require('../electron/config/configSanitizer')
const ini=require('ini')
afterEach(()=>{cleanup();delete window.electronAPI})

test('legacy and malformed highlight settings resolve to safe defaults and supported columns',async()=>{
  window.electronAPI={getConfig:async()=>({Appearance:{creatorHighlightsEnabled:'invalid',creatorHighlightsColumns:'9',creatorHighlightsFit:'invalid'}})}
  const first=renderHook(()=>useCreatorHighlightsPreferences())
  await waitFor(()=>expect(first.result.current.ready).toBe(true))
  expect(first.result.current.preferences).toEqual({enabled:true,columns:'auto',fit:true})
  first.unmount()
  window.electronAPI.getConfig=async()=>({Appearance:{creatorHighlightsEnabled:'false',creatorHighlightsColumns:'3',creatorHighlightsFit:'false'}})
  const second=renderHook(()=>useCreatorHighlightsPreferences())
  await waitFor(()=>expect(second.result.current.ready).toBe(true))
  expect(second.result.current.preferences).toEqual({enabled:false,columns:3,fit:false})
})

test('creator highlight settings survive INI restart and preserve unrelated Appearance and library keys',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-creator-prefs-')),file=path.join(dir,'config.ini')
  try{
    const defaults=buildDefaultConfig(dir)
    expect(defaults.Appearance).toMatchObject({creatorHighlightsEnabled:true,creatorHighlightsColumns:'auto',creatorHighlightsFit:true})
    writeConfigAtomic(file,{Appearance:{themeId:'test-theme'},Library:{downloadsFolder:'keep-me'}})
    const reload=()=>mergeWithDefaults(ini.parse(fs.readFileSync(file,'utf8')),defaults)
    window.electronAPI={
      getConfig:async()=>reload(),
      saveSettings:vi.fn(async patch=>{
        const current=reload()
        writeConfigAtomic(file,{...current,Appearance:{...current.Appearance,...patch.Appearance}})
        return {success:true}
      })
    }
    const first=renderHook(()=>useCreatorHighlightsPreferences())
    await waitFor(()=>expect(first.result.current.ready).toBe(true))
    await act(async()=>{
      await Promise.all([
        first.result.current.savePreferences({enabled:false,columns:1}),
        first.result.current.savePreferences({columns:3,fit:false})
      ])
    })
    expect(first.result.current.preferences).toEqual({enabled:false,columns:3,fit:false})
    expect(window.electronAPI.saveSettings).toHaveBeenLastCalledWith({Appearance:{creatorHighlightsEnabled:false,creatorHighlightsColumns:3,creatorHighlightsFit:false}})
    first.unmount()
    const stored=ini.parse(fs.readFileSync(file,'utf8'))
    expect(stored.Appearance.themeId).toBe('test-theme')
    expect(stored.Library.downloadsFolder).toBe('keep-me')
    const {report}=sanitizeParsedConfig(stored)
    expect(report.unknownKeys.some(row=>String(row.key).startsWith('creatorHighlights'))).toBe(false)
    const second=renderHook(()=>useCreatorHighlightsPreferences())
    await waitFor(()=>expect(second.result.current.ready).toBe(true))
    expect(second.result.current.preferences).toEqual({enabled:false,columns:3,fit:false})
    await act(async()=>{await second.result.current.savePreferences({enabled:true})})
    expect(second.result.current.preferences.enabled).toBe(true)
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
})

test('latest failed write rolls back and reports the error without blocking another save',async()=>{
  window.electronAPI={getConfig:async()=>({}),saveSettings:vi.fn().mockResolvedValueOnce({success:false,error:'disk full'}).mockResolvedValue({success:true})}
  const {result}=renderHook(()=>useCreatorHighlightsPreferences())
  await waitFor(()=>expect(result.current.ready).toBe(true))
  await act(async()=>{expect(await result.current.savePreferences({enabled:false})).toBe(false)})
  expect(result.current.preferences.enabled).toBe(true)
  expect(result.current.error).toBe('disk full')
  await act(async()=>{expect(await result.current.savePreferences({enabled:false})).toBe(true)})
  expect(result.current.preferences.enabled).toBe(false)
  expect(result.current.error).toBe('')
})

test('a new creator waits for an outstanding preference write before reading its settings',async()=>{
  let stored={},finish
  const saveSettings=vi.fn(async({Appearance})=>{await new Promise(resolve=>{finish=resolve});stored={Appearance};return {success:true}})
  window.electronAPI={getConfig:vi.fn(async()=>stored),saveSettings}
  const first=renderHook(()=>useCreatorHighlightsPreferences())
  await waitFor(()=>expect(first.result.current.ready).toBe(true))
  let pending
  act(()=>{pending=first.result.current.savePreferences({enabled:false})})
  await waitFor(()=>expect(finish).toBeTypeOf('function'))
  first.unmount()
  const next=renderHook(()=>useCreatorHighlightsPreferences())
  expect(next.result.current.ready).toBe(false)
  await act(async()=>{finish();await pending})
  await waitFor(()=>expect(next.result.current.ready).toBe(true))
  expect(next.result.current.preferences.enabled).toBe(false)
})
