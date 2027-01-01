import { describe, it, expect } from 'vitest'
import {
  advanceQueue,
  createSession,
  prefetchTarget,
  queueProgress,
} from '../src/components/downloads/updateAllQueue.js'
import {rankUpdateQueue} from '../electron/utils/updateRanking.mjs'

// ── Update-all queue ─────────────────────────────────────────────────────────
//
// The counters in the modal header are the only thing telling a user how much of
// the run is left, and they are watching them precisely because they are
// deciding whether to stop. An off-by-one here is invisible to a render test and
// obvious to the person twenty games in.

const game = (id, extra = {}) => ({
  record_id: id,
  title: `Game ${id}`,
  isUpdateAvailable: true,
  ...extra,
})

// Actual missing/duplicate/threadless membership is covered against SQLite
// in local-queues.test.js. The shared scorer alone determines the rank.
it('orders by title and record identity so a restarted run is deterministic',()=>{
  const rows=[game(1,{title:'Zebra'}),game(3,{title:'apple'}),game(2,{title:'apple'})]
  expect(rankUpdateQueue(rows).map(g=>g.record_id)).toEqual([2,3,1])
})

describe('queueProgress', () => {
  it('counts the current game as remaining, not as done', () => {
    // "0 left" while a dialog is still asking for a mirror is the confusing
    // version of this.
    const progress = queueProgress({ queue: [game(1), game(2), game(3)], index: 0 })
    expect(progress).toMatchObject({ position: 1, total: 3, remaining: 3, done: 0 })
  })

  it('reports the last game as 3 of 3 with one left', () => {
    const progress = queueProgress({ queue: [game(1), game(2), game(3)], index: 2 })
    expect(progress).toMatchObject({ position: 3, total: 3, remaining: 1 })
  })

  it('does not print a position past the end of a finished run', () => {
    const progress = queueProgress({ queue: [game(1)], index: 1 })
    expect(progress).toMatchObject({ position: 1, remaining: 0 })
  })

  it('reports an empty run as zero rather than as game 1 of 0', () => {
    expect(queueProgress({ queue: [], index: 0 })).toMatchObject({ position: 0, total: 0, remaining: 0 })
  })
})

describe('advanceQueue', () => {
  it('tallies a queued download separately from a skip', () => {
    let state = createSession([game(1), game(2)])
    state = advanceQueue(state, 'queued')
    expect(state).toMatchObject({ index: 1, queued: 1, skipped: 0, finished: false })
    state = advanceQueue(state, 'skipped')
    expect(state).toMatchObject({ index: 2, queued: 1, skipped: 1, finished: true })
  })

  it('finishes exactly when the last game is dealt with, not one early', () => {
    let state = createSession([game(1)])
    expect(state.finished).toBe(false)
    state = advanceQueue(state, 'queued')
    expect(state.finished).toBe(true)
  })

  it('treats an outcome it does not recognise as a skip rather than a success', () => {
    const state = advanceQueue(createSession([game(1), game(2)]), 'exploded')
    expect(state).toMatchObject({ queued: 0, skipped: 1 })
  })
})

describe('prefetchTarget', () => {
  it('warms the next game, not the current one', () => {
    const state = createSession([game(1), game(2), game(3)])
    expect(prefetchTarget(state).record_id).toBe(1 + 1)
  })

  it('returns null at the end rather than wrapping to the start', () => {
    // Wrapping would spend an authenticated F95 request re-fetching a thread the
    // run has already finished with.
    const state = { ...createSession([game(1), game(2)]), index: 1 }
    expect(prefetchTarget(state)).toBeNull()
  })
})

describe('createSession', () => {
  it('starts an empty library already finished so the run does not hang on nothing', () => {
    expect(createSession([]).finished).toBe(true)
    expect(createSession([game(1)]).finished).toBe(false)
  })
})

test('ordinal Update weights prioritize personal Finished over any popularity, then playtime',()=>{
  const rows=[game(1,{status:'Completed',totalPlaytime:1e8,isFavorite:true,likes:1e9}),game(2,{effectivePlaystate:'finished'}),game(3,{totalPlaytime:1e8,isFavorite:false})]
  expect(rankUpdateQueue(rows,{updateFinished:6,updatePlaytime:5,updateFavorite:4,updateLikes:2}).map(g=>g.record_id)).toEqual([2,1,3])
  expect(rankUpdateQueue(rows,{updateFavorite:6,updateFinished:5}).map(g=>g.record_id)).toEqual([1,2,3])
  const first=advanceQueue(createSession(rows),'queued')
  expect(queueProgress(advanceQueue({...first,index:0},'skipped'))).toMatchObject({queued:1,skipped:0,remaining:2})
})

test('positive/negative explicit tags break equal update criteria; descriptions alone are neutral',async()=>{
  const {tagPreferenceScores,explicitTagSignal}=await import('../electron/utils/tagPreferenceSignal.mjs')
  const scores=tagPreferenceScores([{tag:'favorite',favorite:1,rating:0},{tag:'note',favorite:0,rating:0,description:'note'},{tag:'dislike',favorite:0,rating:-5}])
  expect(explicitTagSignal(['note'],scores)).toBe(0)
  const rows=[game(1,{updateTagScore:0,views:5}),game(2,{updateTagScore:explicitTagSignal(['favorite'],scores),views:5}),game(3,{updateTagScore:explicitTagSignal(['dislike'],scores),views:6})]
  expect(rankUpdateQueue(rows,{updateViews:1,updateTags:.5}).map(g=>g.record_id)).toEqual([3,2,1])
  expect(rankUpdateQueue(rows,{updateViews:1,updateTags:2}).map(g=>g.record_id)).toEqual([2,1,3])
})
