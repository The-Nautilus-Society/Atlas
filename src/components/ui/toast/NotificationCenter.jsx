import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PREVIEW_BACK_EVENT } from '../../../lib/keyboardShortcuts.js'
import { useNotifications } from './ToastContext.jsx'

// Selectively adapted from adzzse/Atlas GPLv3 commits a108160 and 7087316.
// History is deliberately display-only; actions in live toasts stay executable.
const VARIANTS = {
  info: ['Info', 'fas fa-circle-info', 'var(--color-info)'],
  success: ['Success', 'fas fa-circle-check', 'var(--color-success)'],
  warning: ['Warning', 'fas fa-triangle-exclamation', 'var(--color-warning)'],
  error: ['Error', 'fas fa-circle-exclamation', 'var(--color-danger)'],
}

// Use the same compact header control in either layout. Portal the panel outside
// the draggable titlebar's stacking context and keep it within the viewport.
export default function NotificationCenter() {
  const { history, unreadCount, markRead, markAllRead, deleteNotification, clearAll } = useNotifications()
  const [open, setOpen] = useState(false)
  const button = useRef(null)
  const panel = useRef(null)
  const id = useId()

  useEffect(() => {
    if (!open) return undefined
    panel.current?.focus()
    // Spend Escape or the configured Back action before it can clear filters
    // or navigate away from the current title. Don't steal focus on outside click.
    const close = () => {
      setOpen(false)
      button.current?.focus()
    }
    const onKey = (event) => {
      if (!['Escape', 'Backspace'].includes(event.key) || event.defaultPrevented) return
      event.preventDefault()
      close()
    }
    const onBack = (event) => {
      event.preventDefault()
      close()
    }
    const outside = (event) => {
      if (!panel.current?.contains(event.target) && !button.current?.contains(event.target)) setOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener(PREVIEW_BACK_EVENT, onBack)
    document.addEventListener('pointerdown', outside)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener(PREVIEW_BACK_EVENT, onBack)
      document.removeEventListener('pointerdown', outside)
    }
  }, [open])

  return (
    <>
      <button
        ref={button}
        type="button"
        title="Notifications"
        aria-label={unreadCount ? `Notifications (${unreadCount} unread)` : 'Notifications'}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((value) => !value)}
        className="relative shrink-0 w-7 h-7 flex items-center justify-center rounded-buttonTheme text-text hover:bg-tertiary focus-visible:outline focus-visible:outline-accent -webkit-app-region-no-drag"
      >
        <i className="fas fa-bell text-[16px]" aria-hidden="true" />
        {unreadCount > 0 && <span aria-hidden="true" className="absolute -top-1 -right-1 rounded-full px-1 bg-accent text-white text-[10px] leading-4 min-w-4 text-center">{unreadCount}</span>}
      </button>
      {open && createPortal(
        <section id={id} ref={panel} tabIndex={-1} role="dialog" aria-label="Notification history"
          className="fixed top-[66px] right-2 z-[100] w-[360px] max-w-[calc(100vw-16px)] max-h-[calc(100vh-82px)] flex flex-col bg-primary border border-border rounded-buttonTheme shadow-xl text-text outline-none -webkit-app-region-no-drag">
          <div className="flex justify-between items-center gap-2 px-3 py-2 border-b border-border">
            <h2 className="font-semibold text-sm">Notifications</h2>
            <div className="flex gap-2 text-[11px]">
              <button className="text-muted hover:text-highlight disabled:opacity-50 focus-visible:outline" disabled={!unreadCount} onClick={() => { markAllRead(); panel.current?.focus() }}>Mark all read</button>
              <button className="text-muted hover:text-highlight disabled:opacity-50 focus-visible:outline" disabled={!history.length} onClick={() => { clearAll(); panel.current?.focus() }}>Clear all</button>
              <button type="button" className="text-muted hover:text-highlight px-1 focus-visible:outline" aria-label="Close notifications"
                onClick={() => { setOpen(false); button.current?.focus() }}><i className="fas fa-times" aria-hidden="true" /></button>
            </div>
          </div>
          <ul className="overflow-y-auto overscroll-contain min-h-0 divide-y divide-border">
            {!history.length && <li className="text-muted px-3 py-4 text-center text-[12px]">No notifications yet.</li>}
            {history.map((item) => {
              const [label, icon, accent] = VARIANTS[item.variant] || VARIANTS.info
              return <li key={item.id} className={`flex items-start gap-2 px-3 py-2 text-[12px] ${item.read ? '' : 'bg-secondary'}`}>
                <i className={`${icon} mt-1`} title={label} style={{ color: accent }} aria-hidden="true" />
                <div className="min-w-0 flex-1 break-words">
                  <div className={`${item.read ? 'text-muted' : 'font-semibold text-text'}`}>{item.title}</div>
                  {item.message && <div className="text-muted mt-0.5">{item.message}</div>}
                  {item.actionLabel && <div className="text-muted mt-0.5">Original action: {item.actionLabel}</div>}
                  <time className="text-muted text-[10px]" dateTime={new Date(item.createdAt).toISOString()}>{new Date(item.createdAt).toLocaleString()}</time>
                </div>
                <div className="flex flex-col gap-2 shrink-0 text-muted">
                  {!item.read && <button aria-label={`Mark ${item.title} read`} className="hover:text-highlight focus-visible:outline" onClick={() => { markRead(item.id); panel.current?.focus() }}><i className="fas fa-check" aria-hidden="true" /></button>}
                  <button aria-label={`Delete ${item.title}`} className="hover:text-danger focus-visible:outline" onClick={() => { deleteNotification(item.id); panel.current?.focus() }}><i className="fas fa-trash" aria-hidden="true" /></button>
                </div>
              </li>
            })}
          </ul>
        </section>, document.body)}
    </>
  )
}
