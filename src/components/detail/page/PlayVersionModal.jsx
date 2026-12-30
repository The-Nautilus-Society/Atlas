import { useEffect, useLayoutEffect, useRef } from 'react'
import { useEscapeKey } from '../../../hooks/useEscapeKey.js'
import { PREVIEW_BACK_EVENT } from '../../../lib/keyboardShortcuts.js'

// The label is presentation only. Clicking any row launches its actual DB
// version; source and path distinguish builds with the same or blank label.
export default function PlayVersionModal({ open, versions = [], selectedVersionId, onSelect, onClose }) {
  const firstFocus = useRef(null)
  const selectedIndex = versions.findIndex((version) => selectedVersionId != null && version.version_id === selectedVersionId)
  const focusIndex = Math.max(0, selectedIndex)
  useEscapeKey(onClose, open)
  // Consume a configured Back mouse/keyboard action before the detail page.
  useEffect(() => {
    if (!open) return undefined
    const back = (event) => {
      if (event.defaultPrevented) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener(PREVIEW_BACK_EVENT, back)
    return () => window.removeEventListener(PREVIEW_BACK_EVENT, back)
  }, [open, onClose])
  useLayoutEffect(() => {
    if (!open) return undefined
    const previous = document.activeElement
    firstFocus.current?.focus()
    return () => previous?.focus()
  }, [open])
  if (!open) return null

  return (
    <div className="fixed inset-0 z-[1600] bg-black/60 flex items-center justify-center p-4"
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section role="dialog" aria-modal="true" aria-label="Choose version to play"
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return
          const buttons = event.currentTarget.querySelectorAll('button')
          const first = buttons[0], last = buttons[buttons.length - 1]
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
        }}
        className="w-full max-w-sm max-h-full flex flex-col rounded-lg border border-border bg-primary shadow-2xl overflow-hidden">
        <h2 className="px-4 py-3 border-b border-border text-base">Choose version to play</h2>
        <div className="p-2 overflow-y-auto space-y-1">
          {versions.map((version, index) => (
            <button key={version.version_id ?? index} type="button"
              className="w-full flex items-center gap-3 text-left rounded border border-border p-2 hover:bg-selected hover:border-accent"
              ref={index === focusIndex ? firstFocus : null}
              onClick={() => onSelect(version)}>
              <i className="fas fa-play text-accent" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-text">{version.version || 'Unknown version'}</span>
                <span className="block text-xs text-muted break-all">{[version.source, version.source_app_id ?? version.sourceAppId, version.exec_path || version.game_path].filter(Boolean).join(' · ')}</span>
              </span>
              {selectedVersionId != null && version.version_id === selectedVersionId && <i className="fas fa-check text-accent" aria-label="Selected version" />}
            </button>
          ))}
        </div>
        <div className="px-4 py-2 border-t border-border flex justify-end">
          <button type="button" onClick={onClose} className="h-8 px-3 text-xs rounded-buttonTheme bg-button hover:bg-buttonHover text-text">Cancel</button>
        </div>
      </section>
    </div>
  )
}
