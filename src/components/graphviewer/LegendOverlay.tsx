import React, { useEffect, useRef, useState } from 'react'
import type * as echarts from 'echarts'

interface Props {
  /** ECharts instance — used to read the legend's real bounding box. */
  chartRef: React.MutableRefObject<echarts.ECharts | null>
  /** Unscaled plot pixel size (before the CSS zoom). */
  plotW: number
  plotH: number
  /** CSS zoom applied to the wrapper (the frame stays screen-constant). */
  zoom: number
  /** Whether the legend is shown at all (cfg.legend). */
  enabled: boolean
  /** Bump this counter after every chart re-render to re-measure the rect. */
  renderTick: number
  /** Selection state (parent-owned so a click elsewhere can clear it). */
  selected: boolean
  onSelect: () => void
  onDeselect: () => void
  /** Commit the moved legend position on drag end (one history entry). */
  onMove: (left: number, top: number) => void
}

interface LegendRect {
  x: number
  y: number
  w: number
  h: number
}

/**
 * Read the legend component view's real bounding box from the ECharts
 * instance. ECharts has no public API for "where did the legend end up", so
 * we walk the internal component views (model ↔ view pairing) and transform
 * the group's local bounding rect into canvas pixels. Any internal-shape
 * change across ECharts versions degrades gracefully to `null` (no overlay).
 */
function getLegendRect(chart: echarts.ECharts | null): LegendRect | null {
  if (!chart || chart.isDisposed()) return null
  try {
    const anyChart = chart as any
    const model = anyChart.getModel()
    if (!model) return null
    const comps = model.getComponent('legend')
    const comp = Array.isArray(comps) ? comps[0] : comps
    if (!comp) return null
    const views: any[] = anyChart._componentsViews || []
    const view = views.find((v) => v && v.__model === comp)
    if (!view || !view.group) return null
    const rect = view.group.getBoundingRect()
    if (!rect || (rect.width === 0 && rect.height === 0)) return null
    const t = view.group.transform
    if (t) {
      const px = rect.x * t[0] + rect.y * t[2] + t[4]
      const py = rect.x * t[1] + rect.y * t[3] + t[5]
      return { x: px, y: py, w: rect.width * t[0], h: rect.height * t[3] }
    }
    return { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
  } catch {
    return null
  }
}

const PAD = 6

/**
 * The plot legend as a first-class object (#1353): a dashed selection frame
 * renders exactly on the legend's real bounding box, and zrender-level event
 * handlers make it selectable + draggable.
 *
 * The interaction deliberately hooks `chart.getZr()` (NOT a DOM hit box): a
 * DOM overlay would swallow the legend's own click-to-toggle-series behavior.
 * With zr handlers both ECharts' handlers and ours run —
 *   • mousedown inside the legend rect → select it (frame appears);
 *   • drag (moved ≥3px) → live-move the legend via a cheap merge `setOption`
 *     of `legend.left/top`; on pointer-up commit the final position through
 *     `onMove` (one history entry, same pattern as BaselineAnchorsOverlay);
 *   • a plain click (no drag) → ECharts' normal series toggle, untouched.
 *
 * A drag suppresses the accidental series toggle ECharts fires on mouseup:
 * while `suppressToggleRef` is set, any `legendselectchanged` event is
 * immediately reverted via a second `legendToggleSelect` dispatch (the
 * revert's own event arrives with the flag already cleared, so it passes).
 *
 * NOTE on attach timing: this component is a CHILD of GraphViewer, so its
 * effects run BEFORE the parent's chart-init effect — a mount-time attach
 * would always find `chartRef.current` still null. The attach therefore rides
 * the re-measure effect (keyed on `renderTick`, which the parent bumps after
 * every successful render) and re-attaches whenever the chart instance
 * changed (doc switch / dispose / recreate).
 */
export function LegendOverlay({
  chartRef,
  plotW,
  plotH,
  zoom,
  enabled,
  renderTick,
  selected,
  onSelect,
  onDeselect,
  onMove,
}: Props) {
  // Measured legend rect (canvas px). Re-measured after every chart render.
  const [rect, setRect] = useState<LegendRect | null>(null)
  // Local drag offset while dragging (the frame follows the cursor live).
  const [dragDelta, setDragDelta] = useState<{ dx: number; dy: number } | null>(null)
  // Drag bookkeeping in refs so the zr listeners read fresh values without
  // being re-attached on every state change.
  const dragStartRef = useRef<{ px: number; py: number; left: number; top: number } | null>(null)
  const dragMovedRef = useRef(false)
  // Last move delta — the window-level pointerup fallback commits with these
  // coordinates: DOM order guarantees `pointerup` fires BEFORE the zr `mouseup`,
  // so by the time the fallback runs the zr handler will never see this
  // release. Committing with the last move delta keeps the final position
  // identical to the live-dragged one (dx=0 fallback would snap it back).
  const lastDeltaRef = useRef({ dx: 0, dy: 0 })
  const suppressToggleRef = useRef(false)
  const rectRef = useRef<LegendRect | null>(null)
  rectRef.current = rect
  // zr/chart handler unbinds + which chart instance they are bound to.
  const unbindsRef = useRef<Array<() => void>>([])
  const attachedChartRef = useRef<echarts.ECharts | null>(null)

  // Re-measure whenever the chart re-renders (renderTick bumps after
  // setOption) or the plot geometry / visibility changes — and (re-)attach
  // the interaction when the chart instance changed.
  useEffect(() => {
    if (!enabled) {
      setRect(null)
      return
    }
    // Let the rAF-driven render effect finish painting before measuring.
    const id = window.setTimeout(() => {
      const chart = chartRef.current
      setRect(getLegendRect(chart))
      if (chart && !chart.isDisposed() && attachedChartRef.current !== chart) {
        unbindsRef.current.forEach((fn) => fn())
        unbindsRef.current = []
        attachedChartRef.current = chart
        attachToChart(chart)
      }
    }, 30)
    return () => window.clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renderTick, enabled, plotW, plotH])

  // Unmount → drop every handler.
  useEffect(
    () => () => {
      unbindsRef.current.forEach((fn) => fn())
      unbindsRef.current = []
    },
    [],
  )

  const attachToChart = (chart: echarts.ECharts) => {
    const zr = chart.getZr()

    const inRect = (x: number, y: number): boolean => {
      const r = rectRef.current
      if (!r) return false
      return x >= r.x - PAD && x <= r.x + r.w + PAD && y >= r.y - PAD && y <= r.y + r.h + PAD
    }

    const applyLive = (left: number, top: number) => {
      const c = chartRef.current
      if (!c || c.isDisposed()) return
      try {
        c.setOption({ legend: { left: Math.round(left), top: Math.round(top) } })
      } catch {
        /* builders without a standard legend */
      }
    }

    const onZrDown = (e: any) => {
      if (dragStartRef.current) return
      if (inRect(e.offsetX, e.offsetY)) {
        // Begin potential drag / select. ECharts' own legend handlers also
        // run; a plain click still toggles the series (existing behavior).
        let originL = 0
        let originT = 0
        try {
          const lg = (chartRef.current as any)?.getOption()?.legend
          const l0 = Array.isArray(lg) ? lg[0] : lg
          originL = Number(l0?.left) || 0
          originT = Number(l0?.top) || 0
        } catch {
          /* fall back to 0,0 */
        }
        dragStartRef.current = { px: e.offsetX, py: e.offsetY, left: originL, top: originT }
        dragMovedRef.current = false
        lastDeltaRef.current = { dx: 0, dy: 0 }
        onSelect()
      } else {
        onDeselect()
      }
    }

    const onZrMove = (e: any) => {
      const start = dragStartRef.current
      if (!start) return
      const dx = e.offsetX - start.px
      const dy = e.offsetY - start.py
      if (!dragMovedRef.current && Math.abs(dx) < 3 && Math.abs(dy) < 3) return
      dragMovedRef.current = true
      lastDeltaRef.current = { dx, dy }
      setDragDelta({ dx, dy })
      applyLive(start.left + dx, start.top + dy)
    }

    const finishDrag = (px?: number, py?: number) => {
      const start = dragStartRef.current
      if (!start) return
      dragStartRef.current = null
      if (dragMovedRef.current) {
        // Suppress the series toggle the mouseup (landing on a different
        // legend item after the drag) would fire.
        suppressToggleRef.current = true
        const dx = px != null ? px - start.px : 0
        const dy = py != null ? py - start.py : 0
        onMove(Math.round(start.left + dx), Math.round(start.top + dy))
      }
      dragMovedRef.current = false
      setDragDelta(null)
    }

    const onZrUp = (e: any) => finishDrag(e.offsetX, e.offsetY)
    // Released possibly outside the canvas → window-level fallback so the
    // drag can never get stuck. Uses the last move delta (see lastDeltaRef).
    const onWinUp = () => {
      const start = dragStartRef.current
      if (!start) return
      finishDrag(start.px + lastDeltaRef.current.dx, start.py + lastDeltaRef.current.dy)
    }

    zr.on('mousedown', onZrDown)
    zr.on('mousemove', onZrMove)
    zr.on('mouseup', onZrUp)
    window.addEventListener('pointerup', onWinUp)
    unbindsRef.current.push(() => zr.off('mousedown', onZrDown))
    unbindsRef.current.push(() => zr.off('mousemove', onZrMove))
    unbindsRef.current.push(() => zr.off('mouseup', onZrUp))
    unbindsRef.current.push(() => window.removeEventListener('pointerup', onWinUp))

    // Neutralise the accidental series toggle after a drag.
    const onSelectChanged = (e: any) => {
      if (!suppressToggleRef.current) return
      suppressToggleRef.current = false
      try {
        chart.dispatchAction({ type: 'legendToggleSelect', name: e.name })
      } catch {
        /* legend already gone */
      }
    }
    chart.on('legendselectchanged', onSelectChanged)
    unbindsRef.current.push(() => {
      try {
        chart.off('legendselectchanged', onSelectChanged)
      } catch {
        /* disposed */
      }
    })
  }

  if (!enabled || !rect) return null
  const shown = dragDelta
    ? { x: rect.x + dragDelta.dx, y: rect.y + dragDelta.dy, w: rect.w, h: rect.h }
    : rect
  const bw = 1 / zoom
  return (
    <div
      style={{
        position: 'absolute',
        left: shown.x - PAD,
        top: shown.y - PAD,
        width: shown.w + PAD * 2,
        height: shown.h + PAD * 2,
        // Purely visual: all interaction happens at the zr level so the
        // legend's own click-to-toggle / tooltips stay fully functional.
        pointerEvents: 'none',
        border: selected
          ? `${bw}px dashed var(--accent, #28b894)`
          : `${bw}px dashed transparent`,
      }}
    />
  )
}
