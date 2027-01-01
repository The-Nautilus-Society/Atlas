import { useEffect, useRef } from 'react'
import { useEscapeKey } from '../../hooks/useEscapeKey.js'

// Shared confirmation/alert modal, replacing
// the native window.confirm/alert dialogs so Add / Remove / Delete actions
// all use consistent in-app modals. Two shapes:
//   - confirm: shows Cancel + a confirm button (label/tone configurable)
//   - alert  : shows a single OK button (set `alert` true, omit onConfirm)
// The body accepts a string or JSX. `tone` styles the confirm button
// ('danger' for destructive actions, 'accent' otherwise). While `busy` the
// buttons are disabled and the confirm label swaps to `busyLabel`.
export default function ConfirmModal({
  open,
  title,
  body,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  busyLabel = 'Working...',
  tone = 'accent',
  busy = false,
  alert = false,
  checkboxLabel = null,
  checkboxDefaultChecked = false,
  onCheckboxChange,
  confirmOnEnter = false,
  onConfirm,
  onCancel,
}) {
  const checkboxRef = useRef(null)
  const dialogRef = useRef(null)
  const confirmingRef = useRef(false)
  // Only the opt-in Cleanup dialog owns Enter; moving focus here also prevents
  // a continued Enter press on the button that opened it from confirming it.
  useEffect(()=>{
    if(open&&confirmOnEnter){confirmingRef.current=false;dialogRef.current?.focus()}
  },[open,confirmOnEnter,title])
  const confirm=async()=>{
    if(busy||confirmOnEnter&&confirmingRef.current)return
    if(alert){onCancel?.();return}
    if(confirmOnEnter)confirmingRef.current=true
    try { await (checkboxLabel?onConfirm?.(checkboxRef.current?.checked===true):onConfirm?.()) }
    finally { confirmingRef.current=false }
  }
  useEscapeKey(() => { if (!busy) onCancel?.() }, open)

  if (!open) return null

  const confirmClass =
    tone === 'danger'
      ? 'bg-danger hover:bg-dangerHover text-white'
      : 'bg-accent hover:bg-accentHover text-white'

  return (
    <div
      className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[60] p-4"
      onClick={() => { if (!busy) onCancel?.() }}
    >
      <div
        className="bg-secondary border border-border rounded-md max-w-lg w-full shadow-2xl"
        ref={dialogRef} tabIndex={confirmOnEnter?-1:undefined}
        onKeyDown={confirmOnEnter?event=>{
          if(event.key!=='Enter'||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return
          if(event.repeat||busy||confirmingRef.current){event.preventDefault();return}
          // Focused Cancel/Confirm buttons retain their native activation.
          if(event.target.closest?.('button'))return
          event.preventDefault();event.stopPropagation();confirm()
        }:undefined}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Same header/footer divider treatment as UpdateModal: the title sits
            in its own row above a border, the buttons in their own row below
            one, so the body reads as a distinct section. */}
        {title && (
          <div className="px-4 py-3 border-b border-border">
            <h2 className="text-lg font-semibold">{title}</h2>
          </div>
        )}
        <div className="px-4 py-4 text-sm whitespace-pre-line">{body}</div>
        {!alert && checkboxLabel && (
          <label className="px-4 pb-4 flex items-start gap-2 text-sm">
            <input key={title} ref={checkboxRef} type="checkbox" defaultChecked={checkboxDefaultChecked} onChange={event=>onCheckboxChange?.(event.target.checked)} disabled={busy} className="mt-0.5" />
            <span>{checkboxLabel}</span>
          </label>
        )}
        <div className="px-4 py-2.5 border-t border-border flex justify-end gap-2">
          {!alert && (
            <button
              onClick={() => onCancel?.()}
              disabled={busy}
              className="px-4 py-1.5 bg-button hover:bg-buttonHover rounded disabled:opacity-50"
            >
              {cancelLabel}
            </button>
          )}
          <button
            onClick={confirm}
            disabled={busy}
            className={`px-4 py-1.5 rounded disabled:opacity-50 ${alert ? 'bg-button hover:bg-buttonHover' : confirmClass}`}
          >
            {busy ? busyLabel : alert ? 'OK' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
