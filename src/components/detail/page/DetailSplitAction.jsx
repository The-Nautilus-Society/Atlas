import { useLayoutEffect, useRef } from 'react'
import { animateDetailSplitAction } from './animateDetailSplitAction.js'
import './detailSplitAction.css'

// Both actions remain native buttons, including tab focus and keyboard activation.
// The clip paths partition the same space without changing either click route.
export default function DetailSplitAction({ settings, onPlay, onUpdate, playStatus = 'idle', updateTitle = 'Choose a download mirror' }) {
  const running = playStatus === 'running', launching = playStatus === 'launching'
  const busy = running || launching
  const label = running ? 'Running' : launching ? 'Launching' : 'Play'
  const root = useRef(null), play = useRef(null), update = useRef(null), seam = useRef(null), line = useRef(null)
  useLayoutEffect(() => animateDetailSplitAction(root.current, play.current, update.current, seam.current, line.current, settings), [settings, playStatus])
  return <div ref={root} className="detail-split-action" role="group" aria-label={label + ' and Update'} style={{
    '--split-play': running ? 'var(--color-detail-running)' : launching ? 'var(--color-detail-launching)' : settings.playColor, '--split-update': settings.updateColor,
    '--split-play-text': busy ? 'var(--color-text)' : settings.playTextColor, '--split-update-text': settings.updateTextColor,
    '--split-label-size': settings.labelSize + 'px', '--split-icon-size': settings.iconSize + 'px',
    '--split-icon-gap': settings.iconGap + 'px', '--split-icon-y': settings.iconY + 'px',
  }}>
    <button ref={play} type="button" className="detail-split-play" onClick={busy ? undefined : onPlay} title={label} aria-label={label} aria-disabled={busy || undefined} tabIndex={busy ? -1 : undefined}>
      <span className="detail-split-label"><i className={running ? "fas fa-circle" : launching ? "fas fa-circle-notch fa-spin" : "fas fa-play"} style={running ? { color: 'var(--color-success)', fontSize: '0.6em' } : undefined} aria-hidden="true" />{label.toUpperCase()}</span>
    </button>
    <button ref={update} type="button" className="detail-split-update" onClick={onUpdate} title={updateTitle} aria-label="Update">
      <span className="detail-split-label"><i className="fas fa-arrow-up" aria-hidden="true" />UPDATE</span>
    </button>
    <svg ref={seam} className="detail-split-seam" aria-hidden="true">
      <path ref={line} fill="none" stroke={settings.seamUseThemeBackground ? 'var(--color-primary)' : settings.seamColor} strokeOpacity={settings.seamUseThemeBackground ? 1 : .75} strokeWidth={settings.seamWidth} style={{ display: settings.seamWidth ? undefined : 'none' }} />
    </svg>
  </div>
}
