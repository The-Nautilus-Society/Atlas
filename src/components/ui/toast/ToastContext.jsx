import { createContext, useContext, useCallback, useMemo, useRef, useState, useEffect } from 'react'
import ToastViewport from './ToastViewport.jsx'

// Lightweight app-wide toast system. Toasts are dismissible, stack bottom-right
// above the footer, support an optional action button and an optional progress
// bar, and can be UPDATED IN PLACE by id (so a single toast can transition
// through states — e.g. app-update checking -> downloading -> downloaded —
// rather than spawning a new toast per state).

const ToastContext = createContext(null)

const NotificationContext = createContext(null)
const HISTORY_LIMIT = 100
const HISTORY_KEY = 'atlas-notification-history-v1'
const MAX_VISIBLE = 3
let seq = 0
const nextId = () => `toast_${Date.now()}_${seq++}`

// Persist only fields explicitly prepared for history by the caller. Raw toast
// text often contains paths, URLs, game names or error details; it stays in memory.
// Defense in depth: reject obvious credentials and URLs even if a future
// producer accidentally marks untrusted error text as display-safe.
function displayText(value, limit) {
  if (typeof value !== 'string') return ''
  if (/https?:\/\/|file:\/\/|[a-z]:\\|(?:token|password|cookie|authorization|secret|credential|api[_ -]?key)\s*[:=]|bearer\s+\S+/i.test(value)) return ''
  return value.trim().slice(0, limit)
}

function displayFields(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.title !== 'string') return null
  const title = displayText(raw.title, 160)
  if (!title) return null
  const message = displayText(raw.message, 400)
  const actionLabel = displayText(raw.actionLabel, 80)
  return { title, message, actionLabel }
}

// Reconstruct a small display-only schema. Never revive arbitrary toast options.
function readHistory() {
  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]')
    if (!Array.isArray(saved)) return []
    return saved.flatMap((item) => {
      const fields = displayFields(item)
      if (!fields || typeof item.id !== 'string' || !/^toast_\d+_\d+$/.test(item.id) ||
          !Number.isFinite(item.createdAt) || !Number.isFinite(new Date(item.createdAt).getTime())) return []
      return [{ ...fields, id: item.id, variant: ['info', 'success', 'warning', 'error'].includes(item.variant) ? item.variant : 'info',
        createdAt: item.createdAt, read: item.read === true }]
    }).slice(0, HISTORY_LIMIT)
  } catch { return [] }
}

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([])
  const timers = useRef(new Map())
  const [history, setHistory] = useState(readHistory)
  // Raw live toast IDs are never persisted. Keep a separate identity for each
  // history item, and remember explicitly deleted live items until dismissal.
  const historyIds = useRef(new Map())
  const suppressed = useRef(new Set())
  const unreadCount = history.filter((item) => !item.read).length

  useEffect(() => {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)) } catch { /* toast delivery still works */ }
  }, [history])

  useEffect(() => {
    if (window.electronAPI?.isWindows?.()) {
      // Native overlay is scoped to the trusted main window, not website Web Badging.
      window.electronAPI.setNotificationBadge?.(unreadCount)?.catch(() => {})
    }
  }, [unreadCount])

  // Only status transitions create/unread an item; percent-only or repeated
  // updates to the same live toast retain its read status and position.
  const record = useCallback(({ id, variant, title, history: details }) => {
    const fields = displayFields(details === true ? { title } : details)
    if (!fields || (id && suppressed.current.has(id))) return
    const historyId = (id && historyIds.current.get(id)) || nextId()
    if (id) historyIds.current.set(id, historyId)
    const safeVariant = ['info', 'success', 'warning', 'error'].includes(variant) ? variant : 'info'
    setHistory((list) => {
      const existing = list.find((item) => item.id === historyId)
      if (existing && existing.title === fields.title && existing.message === fields.message &&
          existing.actionLabel === fields.actionLabel && existing.variant === safeVariant) return list
      const next = { id: historyId, ...fields, variant: safeVariant, createdAt: Date.now(), read: false }
      return [next, ...list.filter((item) => item.id !== historyId)].slice(0, HISTORY_LIMIT)
    })
  }, [])

  // Read state changes do not affect the active toast or its timer.
  const markRead = useCallback((id) => setHistory((list) => list.map((item) => item.id === id ? { ...item, read: true } : item)), [])
  const markAllRead = useCallback(() => setHistory((list) => list.map((item) => ({ ...item, read: true }))), [])
  // Prevent further updates from resurrecting an entry that was explicitly removed.
  const deleteNotification = useCallback((id) => {
    for (const [liveId, historyId] of historyIds.current) {
      if (historyId === id) suppressed.current.add(liveId)
    }
    setHistory((list) => list.filter((item) => item.id !== id))
  }, [])
  const clearAll = useCallback(() => {
    for (const id of historyIds.current.keys()) suppressed.current.add(id)
    setHistory([])
  }, [])

  const clearTimer = useCallback((id) => {
    const t = timers.current.get(id)
    if (t) { clearTimeout(t); timers.current.delete(id) }
  }, [])

  const dismiss = useCallback((id) => {
    clearTimer(id)
    historyIds.current.delete(id)
    suppressed.current.delete(id)
    setToasts((list) => {
      const t = list.find((x) => x.id === id)
      if (t && typeof t.onDismiss === 'function') {
        try { t.onDismiss() } catch { /* ignore */ }
      }
      return list.filter((x) => x.id !== id)
    })
  }, [clearTimer])

  const scheduleAutoDismiss = useCallback((id, ms) => {
    clearTimer(id)
    if (ms && ms > 0) {
      timers.current.set(id, setTimeout(() => dismiss(id), ms))
    }
  }, [clearTimer, dismiss])

  // Create or update a toast. Pass an existing `id` to update in place.
  // Options: { id, variant, title, message, action:{label,onClick,busy},
  //            progress (0-100|null), dismissible, duration (ms, 0 = sticky) }
  const notify = useCallback((opts = {}) => {
    const id = opts.id || nextId()
    record({ ...opts, id })
    setToasts((list) => {
      const existingIdx = list.findIndex((t) => t.id === id)
      const base = existingIdx >= 0 ? list[existingIdx] : {
        id,
        variant: 'info',
        title: '',
        message: '',
        action: null,
        progress: null,
        dismissible: true,
        createdAt: Date.now(),
      }
      const next = { ...base, ...opts, id }
      let out
      if (existingIdx >= 0) {
        out = list.slice()
        out[existingIdx] = next
      } else {
        out = [...list, next]
      }
      return out
    })
    // Auto-dismiss only when an explicit positive duration is provided; sticky
    // (duration 0/undefined) toasts persist until acted on or dismissed.
    if (opts.duration && opts.duration > 0) scheduleAutoDismiss(id, opts.duration)
    else clearTimer(id)
    return id
  }, [scheduleAutoDismiss, clearTimer, record])

  // Convenience variant helpers.
  const info = useCallback((title, o = {}) => notify({ variant: 'info', title, ...o }), [notify])
  const success = useCallback((title, o = {}) => notify({ variant: 'success', title, duration: 4000, ...o }), [notify])
  const warning = useCallback((title, o = {}) => notify({ variant: 'warning', title, ...o }), [notify])
  const error = useCallback((title, o = {}) => notify({ variant: 'error', title, ...o }), [notify])

  const value = useMemo(() => ({ notify, dismiss, info, success, warning, error, record }),
    [notify, dismiss, info, success, warning, error, record])

  // Cap visible toasts; keep the newest MAX_VISIBLE (older ones drop off the
  // top of the stack). They aren't destroyed from state churn — we just render
  // the tail so the UI can't be buried.
  const visible = toasts.slice(-MAX_VISIBLE)
  const notifications = useMemo(() => ({ history, unreadCount, markRead, markAllRead, deleteNotification, clearAll }),
    [history, unreadCount, markRead, markAllRead, deleteNotification, clearAll])

  return (
    <ToastContext.Provider value={value}>
      <NotificationContext.Provider value={notifications}>
        {children}
        <ToastViewport toasts={visible} onDismiss={dismiss} />
      </NotificationContext.Provider>
    </ToastContext.Provider>
  )
}

export function useToast() {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast must be used within a ToastProvider')
  return ctx
}

// A separate context keeps useToast stable so subscription effects don't rerun.
export function useNotifications() {
  const ctx = useContext(NotificationContext)
  if (!ctx) throw new Error('useNotifications must be used within a ToastProvider')
  return ctx
}
