import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { menuImporterSources } from './importerSources.js'
import GogIcon from '../ui/GogIcon.jsx'

const placementClasses = {
  sidebar: {
    wrapper: 'relative w-full',
    // Grow upward from the bottom-group Add button to keep the menu on screen.
    menu: 'absolute left-[calc(100%+8px)] bottom-0 w-56',
  },
  sidebarTop: {
    wrapper: 'relative w-full',
    menu: 'absolute left-[calc(100%+8px)] top-0 w-64',
  },
  footer: {
    wrapper: 'relative justify-self-start',
    menu: 'absolute left-0 bottom-[calc(100%+8px)] w-56',
  },
  topnav: {
    wrapper: 'relative',
    // Left-align to the button so the menu opens rightward into open space.
    // (Right-aligning made it extend left from the +, which sits near the
    // window's left edge, pushing the menu behind the logo and off-screen.)
    menu: 'absolute left-0 top-[calc(100%+8px)] w-60',
  },
}

export function ActionMenu({
  children,
  placement = 'sidebar',
  onSelect,
  label = 'Choose import source',
  items = menuImporterSources,
  fitViewport = false,
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)
  const menuRef = useRef(null)
  const classes = placementClasses[placement] || placementClasses.sidebar

  useLayoutEffect(() => {
    if (!open || !fitViewport) return undefined
    const menu = menuRef.current
    const fit = () => {
      // Measure the actual anchor: the window has a fixed 40px footer,
      // which can intercept otherwise visible rows of a long queue menu.
      menu.style.maxHeight = `${Math.max(0, window.innerHeight - menu.getBoundingClientRect().top - 48)}px`
    }
    fit()
    menu.querySelector('[role=menuitem]')?.focus()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [open, fitViewport])

  useEffect(() => {
    if (!open) return undefined
    const handlePointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false)
    }
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setOpen(false)
        if (fitViewport) rootRef.current?.querySelector('[aria-haspopup=menu]')?.focus()
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open, fitViewport])

  const handleMenuKeyDown = (event) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const buttons = Array.from(menuRef.current.querySelectorAll('[role=menuitem]'))
    const index = buttons.indexOf(document.activeElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
    event.preventDefault()
    buttons[next]?.focus()
  }

  const chooseSource = (source) => {
    setOpen(false)
    onSelect?.(source.id)
  }

  return (
    <div ref={rootRef} className={`${classes.wrapper} -webkit-app-region-no-drag`}>
      {children({
        open,
        toggle: () => setOpen((value) => !value),
        buttonProps: {
          'aria-haspopup': 'menu',
          'aria-expanded': open,
          'aria-label': label,
        },
      })}
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={label}
          onKeyDown={fitViewport ? handleMenuKeyDown : undefined}
          className={`${classes.menu} ${fitViewport ? 'overflow-y-auto' : ''} z-[1600] border border-border bg-primary shadow-lg rounded p-1 text-text`}
        >
          {items.map((source,index) => (
            <div key={source.id}>
            {source.group && source.group !== items[index-1]?.group && <div className="text-xs font-semibold text-muted px-2 pt-2 pb-1">{source.group}</div>}
            <button
              key={source.id}
              type="button"
              role="menuitem"
              onClick={() => chooseSource(source)}
              className="w-full flex items-center gap-2 rounded px-2 py-2 text-left hover:bg-tertiary focus:bg-tertiary focus:outline-none"
            >
              <span className="w-7 h-7 flex items-center justify-center shrink-0 text-accent">
                {source.iconType === 'image'
                  ? <img src={source.icon} alt="" className="w-5 h-5 object-contain" />
                  : source.iconType === 'gog'
                    ? <GogIcon size={20} />
                    : <i className={`${source.icon} text-lg`}></i>}
              </span>
              <span className="min-w-0">
                <span className="block text-sm leading-tight">{source.label}</span>
                <span className="block text-[10px] leading-tight text-muted truncate">{source.description}</span>
              </span>
            </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// Existing importer callers keep the same menu and source list.
export default ActionMenu
