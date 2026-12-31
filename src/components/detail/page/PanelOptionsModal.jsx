import { useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useEscapeKey } from '../../../hooks/useEscapeKey.js'
import { PREVIEW_BACK_EVENT } from '../../../lib/keyboardShortcuts.js'

// Keep settings above the drag overlay and consume one Back action before
// the detail page can navigate away. The caller owns each live preference.
export default function PanelOptionsModal({ title, children, onClose }) {
  const done = useRef(null)
  useEscapeKey(onClose)
  useEffect(() => {
    const handleBack = (event) => {
      if (event.defaultPrevented) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener(PREVIEW_BACK_EVENT, handleBack)
    return () => window.removeEventListener(PREVIEW_BACK_EVENT, handleBack)
  }, [onClose])
  useLayoutEffect(() => {
    const previous = document.activeElement
    done.current?.focus()
    return () => previous?.focus()
  }, [])

  return createPortal(
    <div className="fixed inset-0 z-[1600] bg-black/60 flex items-center justify-center p-4"
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section role="dialog" aria-modal="true" aria-label={`${title} settings`}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return
          const controls = [...event.currentTarget.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')]
          const first = controls[0], last = controls[controls.length - 1]
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
        }}
        className="w-full max-w-lg max-h-full flex flex-col rounded-lg border border-border bg-primary shadow-2xl overflow-hidden">
        <h2 className="px-4 py-3 border-b border-border text-base font-semibold">{title} settings</h2>
        <div className="p-4 overflow-y-auto space-y-3 [&_select]:bg-primary [&_select]:text-text [&_select]:border [&_select]:border-border [&_select]:p-1 [&_option]:bg-primary [&_option]:text-text">{children}</div>
        <div className="px-4 py-2 border-t border-border flex justify-end">
          <button ref={done} type="button" onClick={onClose} className="h-8 px-4 text-xs rounded-buttonTheme bg-accent hover:bg-selected text-white">Done</button>
        </div>
      </section>
    </div>,
    document.body,
  )
}
