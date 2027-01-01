import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import UpdateModal from './UpdateModal.jsx'
import {splitTagSources} from '../../utils/tagTokens.js'
import {tagPreferenceScores,explicitTagSignal} from '../../../electron/utils/tagPreferenceSignal.mjs'
import { advanceQueue, createSession, prefetchTarget, queueProgress } from './updateAllQueue.js'

// ── Update all games ─────────────────────────────────────────────────────────
//
// Walks every library record the database says has a newer version, showing the
// normal update dialog for each one, and stops whenever the user says so.
//
// The run is a walkthrough, not a batch job. Each game still needs a person:
// which build, which mirror, and then F95's own gate in a browser window. What
// the run removes is the twenty round trips back to the library grid to find
// the next game with an update badge on it.
//
// Stopping is a first-class outcome rather than an error path. Someone who does
// ten of thirty and stops has got what they came for; the ten downloads keep
// going, because the run only ever produced queue entries and the queue does not
// care where its entries came from.

export default function UpdateAllSession({ open, games = [], weights, onCurrent, loadGame, loadCandidates, onClose, onQueued }) {
  const [state, setState] = useState(() => createSession([]))
  // Set when the run ends, so the summary can be shown over the library rather
  // than the run vanishing and leaving the user to guess what it did.
  const [summary, setSummary] = useState(null)
  const [live,setLive]=useState(null)
  const [retry,setRetry]=useState(0)
  const [initialError,setInitialError]=useState('')
  const [initializeRetry,setInitializeRetry]=useState(0)
  const onCurrentRef=useRef(onCurrent)
  onCurrentRef.current=onCurrent
  // Thread ids we have already asked the main process to warm. update-links-get
  // caches per session, so a repeat call is cheap - but it is still an
  // authenticated request to F95 if the cache missed, and firing one per render
  // would be a request storm on a slow fetch.
  const prefetchedRef = useRef(new Set())

  useEffect(() => {
    if (!open) return
    setSummary(null)
    setState(createSession([]))
    prefetchedRef.current = new Set()
    setLive(null)
    setInitialError('')
    let active=true
    // Read explicit preferences once before snapshotting the order.
    const initialize=(rows,eligibleIds)=>{
      if(!active)return
      const scores=tagPreferenceScores(rows||[])
      const ids=eligibleIds==null?null:new Set(eligibleIds.map(String))
      const candidates=ids?games.filter(game=>ids.has(String(game.record_id??game.recordId??game.localRecordId))).map(game=>({...game,isUpdateAvailable:true})):games
      const ranked=!scores.size?candidates:candidates.map(game=>({...game,updateTagScore:explicitTagSignal(game.tag_override!=null?splitTagSources(game.tag_override):splitTagSources(game.tags,game.atlas_tags,game.f95_tags,game.lewdcornerTags),scores)}))
      const next=createSession(ranked,weights)
      setState(next)
      if(!next.queue.length)setSummary({total:0,queued:0,skipped:0,done:0,stopped:false})
    }
    const readTags=weights?.updateTags>0&&window.electronAPI.getTagPreferences
      ? window.electronAPI.getTagPreferences().catch(()=>[]) : null
    if(loadCandidates||readTags)Promise.all([readTags||[],loadCandidates?loadCandidates(games):null])
      .then(([rows,ids])=>initialize(rows,ids))
      .catch(error=>{if(active)setInitialError(error.message||'Could not verify installed paths')})
    else initialize([])
    return()=>{active=false}
    // games is deliberately not a dependency. The list is snapshotted when the
    // run starts: the library refetches after every queued download, and a
    // reactive queue would reshuffle and re-number itself under the user
    // mid-run - the counter would go backwards and games already dealt with
    // would reappear.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open,initializeRetry])

  const current = state.queue[state.index] || null
  const progress = useMemo(() => queueProgress(state), [state])
  const queuedBefore=state.outcomes?.[state.index]==='queued'
  // A fixed order is retained, but each card's current installation is checked
  // before its chooser is offered.
  useEffect(()=>{
    if(!open||!current||state.finished)return
    let cancelled=false
    onCurrentRef.current?.(current)
    if(!loadGame)return
    setLive(null)
    loadGame(current.record_id??current.recordId??current.localRecordId).then(async game=>{
      // The detailed record may still infer a Steam path is installed.
      // Membership and final enqueue validation use the same physical check.
      if(game&&loadCandidates)game={...game,isUpdateAvailable:(await loadCandidates([game])).length>0}
      if(cancelled)return
      setLive({current,game})
      if(game)onCurrentRef.current?.(game)
    }).catch(error=>{if(!cancelled)setLive({current,error:error.message})})
    return()=>{cancelled=true}
  },[open,current,state.finished,loadGame,loadCandidates,retry])
  const candidate=loadGame?(live?.current===current&&live.game?.isUpdateAvailable===true?live.game:null):current

  // Warm the NEXT game's links while the user is busy with this one. The fetch
  // is the slow half of each step (a full thread page under the user's session),
  // so paying for it during a click the user was going to make anyway is the
  // difference between a run that pauses at every game and one that does not.
  //
  // Failure is ignored on purpose: this is a cache warm, and the real fetch that
  // follows owns the error reporting. Surfacing a prefetch failure would report
  // the NEXT game's problem while the user is looking at the current one.
  useEffect(() => {
    if (!open || state.finished) return
    const next = prefetchTarget(state)
    const threadId = next?.f95_id || next?.f95Id || null
    if (!threadId) return
    const key = String(threadId)
    if (prefetchedRef.current.has(key)) return
    prefetchedRef.current.add(key)
    window.electronAPI.updateLinksGet?.({ threadId, force: false })?.catch?.(() => {})
  }, [open, state])

  const finish = useCallback((next) => {
    setSummary({
      total: next.queue.length,
      queued: next.queued,
      skipped: next.skipped,
      done: next.queued+next.skipped,
      stopped: next.queued+next.skipped<next.queue.length,
    })
  }, [])

  const step = useCallback((outcome) => {
    setState((previous) => {
      const next = advanceQueue(previous, outcome)
      if (next.finished) finish(next)
      return next
    })
  }, [finish])

  const stop = useCallback(() => {
    setState((previous) => {
      finish({ ...previous, finished: true })
      return { ...previous, finished: true }
    })
  }, [finish])

  if (!open) return null

  if (summary) {
    return (
      <div className="shrink-0 flex items-center justify-center p-2" role="region" aria-label="Update Queue summary">
        <div className="w-full max-w-md rounded-lg border border-border bg-primary shadow-2xl">
          <div className="px-4 py-3 border-b border-border">
            <h2 className="text-base text-text">
              {summary.stopped ? 'Stopped checking for updates' : 'Finished checking for updates'}
            </h2>
          </div>
          <div className="px-4 py-3 text-xs text-text space-y-1">
            <p>
              {summary.queued} {summary.queued === 1 ? 'download' : 'downloads'} added to the queue
              {summary.skipped > 0 && `, ${summary.skipped} skipped`}.
            </p>
            {/* Said explicitly. "Stop" is the word on the button the user just
                pressed, and the reasonable reading of it is that everything
                stops - including the transfers they spent the last ten minutes
                starting. */}
            <p className="text-muted">
              Downloads already queued keep going. You can watch them on the
              Downloads page.
            </p>
            {summary.stopped && summary.total - summary.done > 0 && (
              <p className="text-muted">
                {summary.total - summary.done} {summary.total - summary.done === 1 ? 'game was' : 'games were'} not
                checked.
              </p>
            )}
          </div>
          <div className="px-4 py-3 border-t border-border flex justify-end">
            <button
              type="button"
              onClick={() => { setSummary(null); onClose?.() }}
              className="h-8 px-4 text-xs rounded-buttonTheme bg-accent hover:bg-accentHover text-white"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    )
  }

  if(!current)return <div className="p-3 text-sm text-muted">
    {initialError?<><p role="alert">Cannot prepare Update Queue: {initialError}</p><button type="button" onClick={()=>setInitializeRetry(n=>n+1)}>Retry</button></>:<span role="status">Checking installed paths…</span>}
    <button type="button" onClick={onClose}>Exit Queue</button>
  </div>
  if(queuedBefore||!candidate)return <div className="shrink-0 border border-border bg-primary px-4 py-3 space-y-2" role="region" aria-label="Update Queue">
    <p className="text-text">Update {current.title} · Game {progress.position} of {progress.total}</p>
    <p className="text-muted text-xs">{queuedBefore?'Download already queued.':live?.current!==current?'Checking current version…':live.error||'No update is currently available.'}</p>
    <div className="flex gap-2 items-center text-xs">
      <button type="button" disabled={!state.index} onClick={()=>setState(previous=>({...previous,index:previous.index-1}))}>Previous</button>
      {live?.error&&<button type="button" onClick={()=>setRetry(n=>n+1)}>Retry</button>}
      <button type="button" onClick={()=>step('skipped')}>Next</button><button type="button" onClick={stop}>Stop checking</button>
    </div>
  </div>
  return (
    <UpdateModal
      key={candidate.record_id??candidate.recordId??candidate.localRecordId}
      game={candidate}
      docked
      open
      // The X in the corner ends the run, same as the labelled button. Both are
      // the user asking to leave, and having one of them do something subtly
      // different is how a dialog earns a reputation for being unpredictable.
      onClose={stop}
      onQueued={(item) => { onQueued?.(item); step('queued') }}
      session={{
        validate:loadCandidates?async()=> (await loadCandidates([candidate])).length>0:loadGame?async()=> (await loadGame(candidate.record_id??candidate.recordId??candidate.localRecordId))?.isUpdateAvailable===true:null,
        position: progress.position,
        total: progress.total,
        remaining: progress.remaining,
        onSkip: () => step('skipped'),
        onPrevious:state.index>0?()=>setState(previous=>({...previous,index:previous.index-1})):null,
        onStop: stop,
      }}
    />
  )
}
