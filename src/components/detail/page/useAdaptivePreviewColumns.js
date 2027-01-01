import { useLayoutEffect, useRef, useState } from 'react'
import { adaptivePreviewColumns } from './thumbnailSizing.js'

// Read intrinsic sibling panels, never the band height (which can be stretched
// by the gallery itself). Fit-height wrappers already have an independent size.
export default function useAdaptivePreviewColumns(enabled, cap, count) {
  const ref = useRef(null)
  const [columns, setColumns] = useState(null)
  useLayoutEffect(() => {
    const grid = ref.current
    const panel = grid?.closest('[data-detail-panel]')
    const column = panel?.parentElement
    const band = column?.parentElement
    if (!enabled || !grid || !column?.hasAttribute('data-detail-column') || !band?.hasAttribute('data-detail-band')) {
      setColumns(null)
      return
    }
    const fitted = node => node.hasAttribute('data-detail-height-fit')
    const ownSiblings = [...column.children].filter(node => node !== panel)
    const neighbors = [...band.children].filter(node => node !== column && ![...node.children].some(fitted))
    const gap = node => parseFloat(getComputedStyle(node).rowGap) || 0
    const heightOf = node => node.getBoundingClientRect().height
    const measure = () => {
      let budget = 0
      if (fitted(panel)) budget = panel.clientHeight
      else if (!ownSiblings.some(fitted)) {
        budget = Math.max(0, ...neighbors.map(node => [...node.children].reduce((sum, child) => sum + heightOf(child), 0) + Math.max(0, node.children.length - 1) * gap(node)))
          - ownSiblings.reduce((sum, node) => sum + heightOf(node), 0) - ownSiblings.length * gap(column)
      }
      // The border/padding, headline and edit controls consume real space too.
      budget -= heightOf(grid.parentElement) - heightOf(grid)
      setColumns(adaptivePreviewColumns({ width: grid.clientWidth, height: budget, count, cap, gap: gap(grid) }))
    }
    measure()
    if (typeof ResizeObserver !== 'function') return
    let frame = null
    const observer = new ResizeObserver(() => {
      if (frame !== null) return
      frame = requestAnimationFrame(() => { frame = null; measure() })
    })
    for (const node of [grid, grid.parentElement, panel, ...ownSiblings, ...neighbors.flatMap(node => [...node.children])]) observer.observe(node)
    return () => {
      observer.disconnect()
      if (frame !== null) cancelAnimationFrame(frame)
    }
    // Rebind after each detail render: the layout can move, or a late-loaded
    // cover/description/related result can insert or remove whole panels.
  })
  return { ref, columns: enabled ? columns : null }
}
