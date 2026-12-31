// @vitest-environment jsdom
import { test, expect, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react'

// The Tags panel must default to read-only (whole chip is a search link) and
// only show the destructive × / input behind an explicit pencil toggle, so a
// search click can never delete a tag by accident.
import DetailTagsPanel from '../src/components/detail/page/DetailTagsPanel.jsx'

const baseProps = {
  editable: true,
  tags: ['Action', 'mine'],
  catalogTags: ['Action'],
  overridden: true,
  busy: false,
  loading: false,
  error: '',
  onApplyTags: () => {},
  onResetTags: () => {},
  readOnlyTags: [],
  onSearchTag: () => {},
}

beforeEach(() => {
  cleanup()
  vi.stubGlobal('window', Object.assign(globalThis.window, {
    electronAPI: { getKnownTags: async () => [] },
  }))
})

test('read-only by default: pencil shown, no remove buttons or input', async () => {
  let result
  await act(async () => { result = render(<DetailTagsPanel {...baseProps} />) })
  expect(screen.getByTitle('Edit tags')).toBeTruthy()
  expect(screen.queryByPlaceholderText(/add a tag/i)).toBeNull()
  expect(screen.queryByLabelText(/remove action/i)).toBeNull()
  result.unmount()
})

test('pencil toggles the editor with remove buttons and input', async () => {
  let result
  await act(async () => { result = render(<DetailTagsPanel {...baseProps} />) })
  await act(async () => { fireEvent.click(screen.getByTitle('Edit tags')) })
  expect(screen.getByPlaceholderText(/add a tag/i)).toBeTruthy()
  expect(screen.getByLabelText(/remove action/i)).toBeTruthy()
  result.unmount()
})

test('read-only chip click reports a search, not an edit', async () => {
  let searched = null
  let result
  await act(async () => {
    result = render(<DetailTagsPanel {...baseProps} onSearchTag={(tag) => { searched = tag }} />)
  })
  await act(async () => { fireEvent.click(screen.getByText('Action')) })
  expect(searched).toBe('Action')
  result.unmount()
})

test('non-editable rows show chips with no pencil', async () => {
  let result
  await act(async () => {
    result = render(<DetailTagsPanel {...baseProps} editable={false} readOnlyTags={['RPG']} />)
  })
  expect(screen.queryByTitle('Edit tags')).toBeNull()
  expect(screen.getByText('RPG')).toBeTruthy()
  result.unmount()
})

test('large tag lists show every chip, none silently dropped', async () => {
  const tags = Array.from({ length: 33 }, (_, i) => `Tag${i}`)
  let result
  await act(async () => {
    result = render(<DetailTagsPanel {...baseProps} editable={false} readOnlyTags={tags} />)
  })
  expect(screen.queryByText('Tag32')).toBeNull()
  expect(screen.getByRole('button', { name: '+24 more' })).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '+24 more' })) })
  expect(screen.getByText('Tag32')).toBeTruthy()
  expect(screen.getAllByRole('button').length).toBe(34)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show less' })) })
  expect(screen.queryByText('Tag32')).toBeNull()
  result.unmount()
})

test('hidden heading and count preserve tag editing, expansion and search', async () => {
  const tags = Array.from({ length: 12 }, (_, i) => `Tag${i}`)
  const onSearchTag = vi.fn()
  render(<DetailTagsPanel {...baseProps} hideHeading tags={tags} onSearchTag={onSearchTag} />)
  expect(screen.queryByRole('heading', { name: 'Tags' })).toBeNull()
  expect(screen.queryByText('12 tags')).toBeNull()
  expect(screen.getByRole('region', { name: 'Tags' })).toBeTruthy()
  expect(screen.queryByText('Tag11')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '+3 more' }))
  fireEvent.click(screen.getByRole('button', { name: 'Tag11' }))
  expect(onSearchTag).toHaveBeenCalledWith('Tag11', expect.anything())
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Edit tags' })) })
  expect(screen.getByLabelText('Remove Tag11')).toBeTruthy()
})

test('read-only hidden tag heading leaves no header row', () => {
  render(<DetailTagsPanel {...baseProps} hideHeading editable={false} readOnlyTags={['RPG']} />)
  const region = screen.getByRole('region', { name: 'Tags' })
  expect(region.children.length).toBe(1)
  expect(region.firstElementChild.textContent).toBe('RPG')
  expect(screen.queryByText('1 tags')).toBeNull()
})

test('opt-in all tags displays every chip without a disclosure button',()=>{
  const tags=Array.from({length:16},(_,i)=>'Tag'+i)
  const view=render(<DetailTagsPanel {...baseProps} tags={tags} showAllTags/>)
  expect(screen.getByRole('button',{name:'Tag15'})).toBeTruthy()
  expect(screen.queryByRole('button',{name:'+7 more'})).toBeNull()
  view.rerender(<DetailTagsPanel {...baseProps} editable={false} readOnlyTags={tags} showAllTags/>)
  expect(screen.getByRole('button',{name:'Tag15'})).toBeTruthy()
  expect(screen.queryByRole('button',{name:'Show less'})).toBeNull()
  view.rerender(<DetailTagsPanel {...baseProps} editable={false} readOnlyTags={tags}/>)
  expect(screen.getByRole('button',{name:'+7 more'})).toBeTruthy()
})
