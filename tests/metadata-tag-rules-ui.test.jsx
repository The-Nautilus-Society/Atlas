// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import TagsSettings from '../src/components/settings/TagsSettings.jsx'

const original=window.electronAPI
afterEach(()=>{cleanup();window.electronAPI=original;vi.useRealTimers()})

const counts={local:{matched:2,added:1,removed:0},catalog:{matched:5,added:2,removed:1}}
const setup=()=>{
  let saved={revision:1,rules:[]}
  let onChanged=[]
  const preview=vi.fn(async ({revision,rules})=>({success:true,revision,rules,counts}))
  const save=vi.fn(async ({revision,rules})=>{
    saved={revision:revision+1,rules}
    for(const cb of onChanged)cb()
    return {success:true,...saved}
  })
  window.electronAPI={
    getTagManager:async()=>({state:{revision:saved.revision,names:[],aliases:[],choices:{},disabled:[]},entries:[{tag:'space ship',display:'Space Ship',spellings:[]}],defaults:[],pendingDefaults:[]}),
    getTagPreferences:async()=>[],
    getMetadataTagRules:async()=>saved,
    previewMetadataTagRules:preview,saveMetadataTagRules:save,
    onCanonicalTagsChanged:cb=>{onChanged.push(cb);return()=>{onChanged=onChanged.filter(value=>value!==cb)}},
  }
  return {preview,save,refresh:()=>{for(const cb of onChanged)cb()},externalChange:()=>{saved={...saved,revision:saved.revision+1};for(const cb of onChanged)cb()}}
}

const openRules=async()=>{
  render(<TagsSettings/>)
  fireEvent.click(await screen.findByRole('tab',{name:'Rules'}))
  await screen.findByRole('button',{name:'Add rule'})
}

const makeRule=()=>{
  fireEvent.click(screen.getByRole('button',{name:'Add rule'}))
  expect(screen.getByRole('checkbox',{name:'Enable rule 1'}).checked).toBe(false)
  fireEvent.change(screen.getByRole('combobox',{name:'Target tag 1'}),{target:{value:'space ship'}})
  fireEvent.change(screen.getByRole('textbox',{name:'Rule 1 condition 1 value'}),{target:{value:'Japanese'}})
  fireEvent.click(screen.getByRole('button',{name:'Add condition'}))
  fireEvent.change(screen.getByRole('combobox',{name:'Rule 1 condition 2 field'}),{target:{value:'censored'}})
  fireEvent.change(screen.getByRole('combobox',{name:'Rule 1 condition 2 value'}),{target:{value:'yes'}})
  fireEvent.change(screen.getByRole('combobox',{name:'Match conditions 1'}),{target:{value:'any'}})
  fireEvent.click(screen.getByRole('checkbox',{name:'Enable rule 1'}))
}

test('Rules tab creates a disabled draft, previews exact AND/OR conditions, and saves only after review',async()=>{
  const {preview,save}=setup()
  await openRules()
  expect(screen.getByText(/not a claim about nationality/)).toBeTruthy()
  expect(screen.getByRole('button',{name:'Save reviewed rules'}).disabled).toBe(true)
  makeRule()
  expect(save).not.toHaveBeenCalled()
  expect(screen.getByRole('button',{name:'Save reviewed rules'}).disabled).toBe(true)
  await waitFor(()=>expect(preview).toHaveBeenCalledTimes(1))
  await screen.findByText('Library: 2 matching · 1 additions · 0 removals')
  expect(screen.getByText('Browse: 5 matching · 2 additions · 1 removals')).toBeTruthy()
  expect(preview.mock.lastCall[0]).toMatchObject({revision:1,rules:[{tag:'space ship',enabled:true,match:'any',conditions:[{field:'language',value:'Japanese'},{field:'censored',value:'yes'}]}]})
  fireEvent.click(screen.getByRole('button',{name:'Save reviewed rules'}))
  await screen.findByText('Metadata tag rules saved.')
  expect(save).toHaveBeenCalledWith(preview.mock.lastCall[0])
  fireEvent.click(screen.getByRole('tab',{name:'Aliases'}))
  await waitFor(()=>expect(screen.getByRole('textbox',{name:'Alias spelling'})).toBeTruthy())
  fireEvent.click(screen.getByRole('tab',{name:'Rules'}))
  expect(screen.getByRole('checkbox',{name:'Enable rule 1'}).checked).toBe(true)
  fireEvent.click(screen.getByRole('button',{name:'Remove rule 1'}))
  expect(save).toHaveBeenCalledTimes(1)
  await screen.findByText('Library: 2 matching · 1 additions · 0 removals')
  fireEvent.click(screen.getByRole('button',{name:'Save reviewed rules'}))
  await waitFor(()=>expect(save).toHaveBeenCalledWith({revision:2,rules:[]}))
})

test('same-revision index rebuild completion preserves the visible save confirmation',async()=>{
  const {refresh,externalChange}=setup()
  await openRules()
  makeRule()
  await screen.findByText('Library: 2 matching · 1 additions · 0 removals')
  fireEvent.click(screen.getByRole('button',{name:'Save reviewed rules'}))
  await screen.findByText('Metadata tag rules saved.')
  await act(async()=>refresh())
  expect(screen.getByText('Metadata tag rules saved.')).toBeTruthy()
  expect(screen.getByRole('button',{name:'Save reviewed rules'}).disabled).toBe(true)
  await act(async()=>externalChange())
  await waitFor(()=>expect(screen.queryByText('Metadata tag rules saved.')).toBeNull())
})

test('superseded IPC previews cannot enable save and a changed revision preserves unsaved draft',async()=>{
  const {preview,save,externalChange}=setup()
  const pending=[]
  preview.mockImplementation(payload=>new Promise(resolve=>pending.push({payload,resolve})))
  await openRules()
  makeRule()
  await waitFor(()=>expect(pending).toHaveLength(1))
  fireEvent.change(screen.getByRole('textbox',{name:'Rule 1 condition 1 value'}),{target:{value:'English'}})
  await waitFor(()=>expect(pending).toHaveLength(2))
  await act(async()=>pending[0].resolve({success:true,...pending[0].payload,counts}))
  expect(screen.getByRole('button',{name:'Save reviewed rules'}).disabled).toBe(true)
  await act(async()=>pending[1].resolve({success:true,...pending[1].payload,counts}))
  expect(screen.getByRole('button',{name:'Save reviewed rules'}).disabled).toBe(false)
  await act(async()=>externalChange())
  await screen.findByText('Tag settings changed elsewhere. Discard and reload before previewing again.')
  expect(screen.getByRole('textbox',{name:'Rule 1 condition 1 value'}).value).toBe('English')
  expect(screen.getByRole('button',{name:'Save reviewed rules'}).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button',{name:'Discard and reload rules'}))
  await screen.findByText('No metadata tag rules. Add one to get started.')
  expect(save).not.toHaveBeenCalled()
})

test('unavailable Browse shows no misleading count, and preview sample is bounded',async()=>{
  const {preview}=setup()
  preview.mockImplementation(async ({revision,rules})=>({success:true,revision,rules,counts:{...counts,catalog:{available:false}},sample:[{scope:'local',title:'Example',added:['space ship'],removed:[]}]}))
  await openRules()
  makeRule()
  await screen.findByText('Browse disabled.')
  expect(screen.getByText('Example (Library) · Add: space ship')).toBeTruthy()
  expect(screen.queryByText(/Browse: 0 matching/)).toBeNull()
})

test('changing the operator previews the new draft and preserves exact censorship',async()=>{
  const {preview,save}=setup()
  await openRules()
  makeRule()
  await screen.findByText('Library: 2 matching · 1 additions · 0 removals')
  const operator=screen.getByRole('combobox',{name:'Rule 1 condition 1 operator'})
  expect(operator.value).toBe('equals')
  fireEvent.change(operator,{target:{value:'contains'}})
  expect(screen.getByRole('button',{name:'Save reviewed rules'}).disabled).toBe(true)
  await screen.findByText('Library: 2 matching · 1 additions · 0 removals')
  expect(preview.mock.lastCall[0].rules[0].conditions[0]).toMatchObject({field:'language',value:'Japanese',operator:'contains'})
  expect(screen.getByRole('combobox',{name:'Rule 1 condition 2 operator'}).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button',{name:'Save reviewed rules'}))
  await screen.findByText('Metadata tag rules saved.')
  expect(save.mock.lastCall[0].rules[0].conditions[0].operator).toBe('contains')
})
