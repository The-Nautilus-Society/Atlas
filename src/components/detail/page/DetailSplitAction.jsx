import { useLayoutEffect, useRef } from 'react'
import { animateDetailSplitAction } from './animateDetailSplitAction.js'
import './detailSplitAction.css'

// Both actions remain native buttons, including tab focus and keyboard activation.
// The clip paths partition the same space without changing either click route.
export default function DetailSplitAction({ settings, onPlay, onUpdate, updateTitle = 'Choose a download mirror' }) {
  const root = useRef(null), play = useRef(null), update = useRef(null), seam = useRef(null), line = useRef(null)
  useLayoutEffect(() => animateDetailSplitAction(root.current, play.current, update.current, seam.current, line.current, settings), [settings])
  return <div ref={root} className="detail-split-action" role="group" aria-label="Play and Update" style={{
    '--split-play': settings.playColor, '--split-update': settings.updateColor,
    '--split-play-text': settings.playTextColor, '--split-update-text': settings.updateTextColor,
    '--split-label-size': settings.labelSize + 'px', '--split-icon-size': settings.iconSize + 'px',
    '--split-icon-gap': settings.iconGap + 'px', '--split-icon-y': settings.iconY + 'px',
  }}>
    <button ref={play} type="button" className="detail-split-play" onClick={onPlay} title="Play" aria-label="Play">
      <span className="detail-split-label"><i className="fas fa-play" aria-hidden="true" />PLAY</span>
    </button>
    <button ref={update} type="button" className="detail-split-update" onClick={onUpdate} title={updateTitle} aria-label="Update">
      <span className="detail-split-label"><i className="fas fa-arrow-up" aria-hidden="true" />UPDATE</span>
    </button>
    <svg ref={seam} className="detail-split-seam" aria-hidden="true">
      <path ref={line} fill="none" stroke={settings.seamColor} strokeOpacity=".75" strokeWidth={settings.seamWidth} style={{ display: settings.seamWidth ? undefined : 'none' }} />
    </svg>
  </div>
}
