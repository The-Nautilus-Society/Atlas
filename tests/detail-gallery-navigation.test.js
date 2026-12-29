import { expect, test, vi } from 'vitest'
import { createDetailGallery, loadDetailNeighbor, detailKeyDirection } from '../src/utils/detailGalleryNavigation.js'

const game = (n) => ({ record_id: `catalog:${n}`, catalogKey: `atlas:${n}`, title: `Title ${n}` })

test('detail navigation uses the filtered local ordering, not record IDs (#569)', async () => {
  const rows = [{record_id: 99}, {record_id: 4}, {record_id: 101}]
  const session = createDetailGallery(rows, rows[1])
  expect(session.index).toBe(1)
  expect(await loadDetailNeighbor(session, -1)).toMatchObject({ index: 0, game: rows[0] })
  expect(await loadDetailNeighbor(session, 1)).toMatchObject({ index: 2, game: rows[2] })
  expect(await loadDetailNeighbor({ ...session, index: 0 }, -1)).toBeNull()
  expect(await loadDetailNeighbor({ ...session, index: 2 }, 1)).toBeNull()
})

test('crosses a sparse Browse page with the captured filter/order; preserves page order', async () => {
  const rows = [game(1), game(2), null, null, null]
  const query = { search: {text:'tag:fixture'}, filters: { browseSort: 'titleDesc' } }
  const session = createDetailGallery(rows, rows[1], query)
  const fetchPage = vi.fn().mockResolvedValue({games:[game(2), game(3), game(4), game(5)]})
  const next = await loadDetailNeighbor(session, 1, fetchPage)
  expect(next.game.catalogKey).toBe('atlas:3')
  expect(fetchPage).toHaveBeenCalledWith({ ...query, offset: 1, limit: 50, includeTotal: false })
  expect(await loadDetailNeighbor(next, -1, fetchPage)).toMatchObject({ game: game(2), index: 1 })
  expect(fetchPage).toHaveBeenCalledTimes(1)
  expect(rows[2]).toBeNull() // does not rebuild the grid/scroll position
})

test('missing neighbors or failed requests do not jump to another title', async () => {
  const rows = [game(1), null, game(3)]
  const session = createDetailGallery(rows, rows[0], {search:{},filters:{}})
  expect(await loadDetailNeighbor(session, 1, async () => ({games:[]}))).toBeNull()
  expect(session.index).toBe(0)
  await expect(loadDetailNeighbor(session, 1, async () => {throw new Error('fixture refused')})).rejects.toThrow('fixture refused')
})

test('arrow navigation is ignored when a control, media or modal owns the key', () => {
  expect(detailKeyDirection({key:'ArrowLeft'})).toBe(-1)
  expect(detailKeyDirection({key:'ArrowRight'})).toBe(1)
  for(const flags of [{ctrlKey:true},{altKey:true},{shiftKey:true},{metaKey:true},{defaultPrevented:true},{repeat:true}]) expect(detailKeyDirection({key:'ArrowRight',...flags})).toBe(0)
  expect(detailKeyDirection({key:'ArrowRight',target:{closest:()=>({})}})).toBe(0)
  expect(detailKeyDirection({key:'ArrowRight'},{blocked:true})).toBe(0)
})
