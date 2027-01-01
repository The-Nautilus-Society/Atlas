// @vitest-environment jsdom
import {useState} from 'react'
import {afterEach, expect, test, vi} from 'vitest'
import {cleanup, fireEvent, render, screen, within} from '@testing-library/react'
import DetailPanelGrid from '../src/components/detail/page/DetailPanelGrid.jsx'

afterEach(cleanup)

const positions = {
  rows: [
    {type:'columns', columns:[{mode:'flex'}, {mode:'fixed', px:360}], cells:[['previews','cover'],['videos','versions']]},
    {type:'full', panels:['description']},
    {type:'full', panels:['relatedSimilar']},
  ],
}
const options = {
  previews:{title:'Previews'}, cover:{title:'Cover'}, videos:{title:'Videos'}, versions:{title:'Versions'}, description:{title:'Description'},
}
const panels = {
  previews:<div>Preview content</div>, cover:null, videos:<div>Video content</div>, versions:<div>Version content</div>, description:null,
}
function Harness({initial=positions, currentPanels=panels, currentOptions=options, fitHeightPanels=[], defaults=[], onSave=()=>{}}) {
  const [layout, setLayout] = useState(initial)
  const [editing, setEditing] = useState(true)
  return <>
    <button onClick={()=>setEditing(value=>!value)}>Toggle editing</button>
    <button onClick={()=>setLayout(positions)}>Reset</button>
    <DetailPanelGrid layout={layout} panels={currentPanels} editing={editing} panelOptions={currentOptions}
      fitHeightPanels={fitHeightPanels} defaultDisabledPanels={defaults} onLayoutChange={next=>{setLayout(next);onSave(next)}}/>
  </>
}
const addPanel = ()=>screen.getByRole('combobox',{name:'Add panel'})
const choices = ()=>within(addPanel()).getAllByRole('option').map(node=>node.value).filter(Boolean)

test('panel removal and add list change visibility, retain exact placement and restore preferences',()=>{
  const save=vi.fn()
  render(<Harness defaults={['versions']} onSave={save}/>)
  expect(choices()).toEqual(['versions'])
  expect(screen.queryByText('Version content')).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Remove Previews panel'}))
  expect(screen.queryByText('Preview content')).toBeNull()
  expect(choices()).toEqual(['previews','versions'])
  expect(save.mock.lastCall[0].rows[0]).toMatchObject(positions.rows[0])
  // Explicit visibility is independent of the old per-panel versions preference.
  fireEvent.change(addPanel(),{target:{value:'versions'}})
  expect(screen.getByText('Version content')).toBeTruthy()
  expect(choices()).toEqual(['previews'])
  fireEvent.change(addPanel(),{target:{value:'previews'}})
  expect(screen.getByText('Preview content')).toBeTruthy()
  expect(addPanel().disabled).toBe(true)
  expect(save.mock.lastCall[0].rows[0]).toMatchObject(positions.rows[0])
  expect(save.mock.lastCall[0].disabledPanels).toEqual([])
  fireEvent.click(screen.getByRole('button',{name:'Toggle editing'}))
  expect(screen.getByText('Video content')).toBeTruthy()
  expect(screen.queryByRole('combobox',{name:'Add panel'})).toBeNull()
  expect(screen.queryByText('Unavailable for this title.')).toBeNull()
  expect(screen.queryByText('Cover')).toBeNull()
})

test('empty and temporarily unsplit panel locations survive editing, hiding and returning',()=>{
  const save=vi.fn()
  const page=render(<Harness onSave={save}/>)
  expect(screen.getAllByText('Unavailable for this title.')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button',{name:'Remove Cover panel'}))
  expect(choices()).toEqual(['cover'])
  expect(screen.getAllByText('Unavailable for this title.')).toHaveLength(1)
  // Move another panel while the cover is empty and split related is inactive.
  const previews=screen.getByRole('button',{name:'Remove Previews panel'}).parentElement
  fireEvent.dragStart(previews.querySelector('[draggable=true]'))
  fireEvent.drop(screen.getByText('Drop here for a full-width row (top)'))
  const saved=save.mock.lastCall[0]
  expect(saved.rows[0]).toEqual({type:'full',panels:['previews']})
  expect(saved.rows[1].cells[0]).toEqual(['cover'])
  expect(saved.rows.at(-1)).toEqual({type:'full', panels:['relatedSimilar']})
  expect(saved.disabledPanels).toEqual(['cover'])
  expect(choices()).toEqual(['cover'])
  // Reopening on a title with cover art and split mode active honors both saved
  // positions and the disabled flag.
  page.unmount()
  render(<Harness initial={saved} currentPanels={{...panels,cover:<div>Cover content</div>,relatedSimilar:<div>Similar content</div>}}
    currentOptions={{...options,relatedSimilar:{title:'Similar titles'}}} onSave={save}/>)
  expect(screen.queryByText('Cover content')).toBeNull()
  expect(screen.getByText('Similar content')).toBeTruthy()
  fireEvent.change(addPanel(),{target:{value:'cover'}})
  expect(screen.getByText('Cover content')).toBeTruthy()
  expect(save.mock.lastCall[0].rows[1].cells[0]).toEqual(['cover'])
  fireEvent.click(screen.getByRole('button',{name:'Toggle editing'}))
  expect(screen.queryByText('Unavailable for this title.')).toBeNull()
  expect(screen.queryByText('Description')).toBeNull()
})

test('existing explicit visibility wins and reset brings back legacy defaults',()=>{
  render(<Harness initial={{...positions,disabledPanels:['videos']}} defaults={['versions']}/>)
  expect(screen.getByText('Version content')).toBeTruthy()
  expect(screen.queryByText('Video content')).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Reset'}))
  expect(screen.getByText('Video content')).toBeTruthy()
  expect(screen.queryByText('Version content')).toBeNull()
  expect(choices()).toEqual(['versions'])
})

test('hidden or unavailable columns do not consume rendered width but restore in editor',()=>{
  const onlyPreview={...panels,videos:null,versions:null}
  render(<Harness currentPanels={onlyPreview}/>)
  expect(screen.getByText('Col 2')).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Toggle editing'}))
  const grid=screen.getByText('Preview content').closest('.grid')
  expect(grid.style.gridTemplateColumns).toBe('minmax(0, 1fr)')
  expect(grid.children).toHaveLength(1)
  fireEvent.click(screen.getByRole('button',{name:'Toggle editing'}))
  expect(screen.getByText('Col 2')).toBeTruthy()
})

test('panel height opt-in is bounded only within a visible column band with an uncapped neighbor',()=>{
  const filled={...panels,description:<div>Description content</div>}
  const view=render(<Harness currentPanels={filled} fitHeightPanels={['previews','description']}/>)
  fireEvent.click(screen.getByRole('button',{name:'Toggle editing'}))
  const fit=()=>screen.queryByTestId('detail-height-fit-previews')
  expect(fit()).toBeTruthy()
  expect(fit().style.overflowY).toBe('auto')
  expect(fit().style.flex).toBe('1 1 0px')
  expect(screen.queryByTestId('detail-height-fit-description')).toBeNull()
  // A missing/hidden sister column must not collapse the remaining panel.
  view.rerender(<Harness currentPanels={{...filled,videos:null,versions:null}} fitHeightPanels={['previews','description']}/>)
  expect(fit()).toBeNull()
  view.rerender(<Harness currentPanels={filled} fitHeightPanels={['previews','videos','versions','description']}/>)
  expect(fit()).toBeNull()
  view.rerender(<Harness currentPanels={filled} fitHeightPanels={['previews','description']}/>)
  expect(fit()).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Toggle editing'}))
  expect(fit()).toBeNull()
})

test('fitted preview expands naturally when no subsequent full-width panel is visible',()=>{
  const fit=()=>screen.queryByTestId('detail-height-fit-previews')
  const view=render(<Harness fitHeightPanels={['previews']}/>)
  fireEvent.click(screen.getByRole('button',{name:'Toggle editing'}))
  expect(fit()).toBeNull()
  // A later visible full-width row still bounds the band even if the first
  // reserved full-width panel has no content.
  const filled={...panels,relatedSimilar:<div>Similar content</div>}
  view.rerender(<Harness currentPanels={filled} fitHeightPanels={['previews']}/>)
  expect(fit()).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Toggle editing'}))
  fireEvent.click(screen.getByRole('button',{name:'Remove relatedSimilar panel'}))
  fireEvent.click(screen.getByRole('button',{name:'Toggle editing'}))
  expect(fit()).toBeNull()
})

// jsdom does not perform native wheel scrolling; the scoped fallback is
// exercised here, while the packaged fixture drives the real wheel over gaps.
test('fitted Preview background handles wheel only while it can consume vertical overflow',()=>{
  const filled={...panels,description:<div>Description content</div>,previews:<section><div data-testid="preview-gap"><button data-media-kind="image">Preview thumbnail</button></div></section>}
  render(<Harness currentPanels={filled} fitHeightPanels={['previews']}/>)
  fireEvent.click(screen.getByRole('button',{name:'Toggle editing'}))
  const fit=screen.getByTestId('detail-height-fit-previews'),gap=screen.getByTestId('preview-gap'),thumbnail=screen.getByRole('button',{name:'Preview thumbnail'})
  Object.defineProperties(fit,{clientHeight:{value:140,configurable:true},scrollHeight:{value:1000,configurable:true}})
  expect(fireEvent.wheel(gap,{deltaY:60})).toBe(false)
  expect(fit.scrollTop).toBe(60)
  expect(fireEvent.wheel(fit,{deltaY:20})).toBe(false)
  expect(fit.scrollTop).toBe(80)
  // Existing native thumbnail scrolling, modifiers and outside areas are not intercepted.
  expect(fireEvent.wheel(thumbnail,{deltaY:45})).toBe(true)
  expect(fireEvent.wheel(gap,{deltaY:40,ctrlKey:true})).toBe(true)
  expect(fireEvent.wheel(gap,{deltaY:4,deltaX:50})).toBe(true)
  expect(fireEvent.wheel(gap,{deltaY:1,shiftKey:true})).toBe(true)
  expect(fireEvent.wheel(screen.getByText('Video content'),{deltaY:60})).toBe(true)
  expect(fit.scrollTop).toBe(80)
  expect(fireEvent.wheel(gap,{deltaY:1,deltaMode:1})).toBe(false)
  expect(fit.scrollTop).toBe(96)
  expect(fireEvent.wheel(gap,{deltaY:1,deltaMode:2})).toBe(false)
  expect(fit.scrollTop).toBe(236)
  fit.scrollTop=860
  expect(fireEvent.wheel(gap,{deltaY:80})).toBe(true)
  expect(fireEvent.wheel(gap,{deltaY:-60})).toBe(false)
  expect(fit.scrollTop).toBe(800)
  Object.defineProperty(fit,'scrollHeight',{value:140,configurable:true})
  fit.scrollTop=0
  expect(fireEvent.wheel(gap,{deltaY:80})).toBe(true)
  Object.defineProperty(fit,'scrollHeight',{value:1000,configurable:true})
  fireEvent.click(screen.getByRole('button',{name:'Toggle editing'}))
  expect(fireEvent.wheel(gap,{deltaY:80})).toBe(true)
  expect(fit.scrollTop).toBe(0)
})
