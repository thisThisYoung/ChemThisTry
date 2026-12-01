import React, { useRef, useState } from 'react'
import type * as echarts from 'echarts'
import type { BaselineOverlay, BaselinePoint } from '../../types'

interface Props {
  /** The selected baseline whose anchors are drawn & draggable. */
  baseline: BaselineOverlay
  /** Unscaled plot pixel size (the SVG viewBox space, before the CSS zoom). */
  plotW: number
  plotH: number
  /** CSS zoom applied to the wrapper (handles stay screen-constant). */
  zoom: number
  /** ECharts instance — used to map plot pixels ↔ data coordinates. */
  chartRef: React.MutableRefObject<echarts.ECharts | null>
  /** Commit on drag end (one history entry). */
  onCommit: (points: BaselinePoint[]) => void
  /** When locked the handles are not interactive. */
  locked?: boolean
}

type DragState = { idx: number; x: number; y: number }

/**
 * Renders the selected baseline's anchor points as draggable handles ON TOP of
 * the chart. Coordinates are resolved through ECharts' own `convertFromPixel` /
 * `convertToPixel` (xAxisIndex 0 / yAxisIndex 0), so handles stay glued to the
 * data under any zoom / pan — exactly like the two-point baseline placement in
 * GraphViewer. The SVG itself is pointer-transparent; only the handle circles
 * capture pointers, so chart tooltips / zoom keep working everywhere else.
 *
 * The dragged handle position is kept in LOCAL state during the drag (the
 * circle follows the cursor live), and the final anchor set is committed only on
 * pointer-up. This mirrors ShapeOverlay and deliberately avoids touching
 * `setBaselines` / the store on every move — `setGraphPlot` records one undo
 * step per call, so a live commit would flood the history stack while dragging.
 */
export function BaselineAnchorsOverlay({
  baseline,
  plotW,
  plotH,
  zoom,
  chartRef,
  onCommit,
  locked,
}: Props) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [drag, setDrag] = useState<DragState | null>(null)

  const pts: BaselinePoint[] =
    baseline.points && baseline.points.length >= 2 ? baseline.points : []

  // Pointer event → plot-internal pixel coords (unscaled 0..plotW). The SVG
  // screen CTM already folds in the ancestor CSS `transform: scale(zoom)`.
  const toPlot = (e: React.PointerEvent): [number, number] | null => {
    const svg = svgRef.current
    if (!svg) return null
    const ctm = svg.getScreenCTM()
    if (!ctm) return null
    const pt = svg.createSVGPoint()
    pt.x = e.clientX
    pt.y = e.clientY
    const p = pt.matrixTransform(ctm.inverse())
    return [p.x, p.y]
  }

  // Plot pixel → data coords (ECharts' own axis transform).
  const toData = (px: number, py: number): [number, number] | null => {
    const chart = chartRef.current
    if (!chart) return null
    try {
      const gp = chart.convertFromPixel(
        { xAxisIndex: 0, yAxisIndex: 0 },
        [px, py],
      ) as number[] | undefined
      if (gp && gp.length >= 2 && Number.isFinite(gp[0]) && Number.isFinite(gp[1]))
        return [gp[0], gp[1]]
    } catch {
      /* edges / non-cartesian charts */
    }
    return null
  }

  // Data coords → plot pixel (for placing the handle circles).
  const toPixel = (x: number, y: number): [number, number] | null => {
    const chart = chartRef.current
    if (!chart) return null
    try {
      const pp = chart.convertToPixel(
        { xAxisIndex: 0, yAxisIndex: 0 },
        [x, y],
      ) as number[] | undefined
      if (pp && pp.length >= 2 && Number.isFinite(pp[0]) && Number.isFinite(pp[1]))
        return [pp[0], pp[1]]
    } catch {
      /* edges / non-cartesian charts */
    }
    return null
  }

  const onHandleDown = (e: React.PointerEvent, idx: number) => {
    if (locked) return
    e.stopPropagation()
    e.preventDefault()
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
    const plot = toPlot(e)
    const d = plot ? toData(plot[0], plot[1]) : null
    setDrag({ idx, x: d ? d[0] : pts[idx].x, y: d ? d[1] : pts[idx].y })
  }

  const onMove = (e: React.PointerEvent) => {
    if (!drag) return
    const plot = toPlot(e)
    if (!plot) return
    const d = toData(plot[0], plot[1])
    if (d) setDrag({ idx: drag.idx, x: d[0], y: d[1] })
  }

  const onUp = (e: React.PointerEvent) => {
    if (!drag) return
    ;(e.target as Element).releasePointerCapture?.(e.pointerId)
    const plot = toPlot(e)
    const d = plot ? toData(plot[0], plot[1]) : null
    const fx = d ? d[0] : drag.x
    const fy = d ? d[1] : drag.y
    setDrag(null)
    const next = pts
      .map((p, i) => (i === drag.idx ? { x: fx, y: fy } : p))
      .sort((a, c) => a.x - c.x)
    onCommit(next)
  }

  if (pts.length === 0) return null

  // Screen-constant handle radius (shrinks in SVG units as zoom grows).
  const hs = 7 / zoom
  return (
    <svg
      ref={svgRef}
      width="100%"
      height="100%"
      viewBox={`0 0 ${plotW} ${plotH}`}
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'visible' }}
    >
      {pts.map((p, i) => {
        const isDragged = drag?.idx === i
        const dx = isDragged ? drag!.x : p.x
        const dy = isDragged ? drag!.y : p.y
        const px = toPixel(dx, dy)
        if (!px) return null
        return (
          <circle
            key={i}
            cx={px[0]}
            cy={px[1]}
            r={hs}
            fill={baseline.color}
            stroke="#ffffff"
            strokeWidth={1.5 / zoom}
            opacity={isDragged ? 1 : 0.95}
            style={{ pointerEvents: locked ? 'none' : 'auto', cursor: locked ? 'default' : 'grab' }}
            onPointerDown={(e) => onHandleDown(e, i)}
            onPointerMove={onMove}
            onPointerUp={onUp}
          />
        )
      })}
    </svg>
  )
}
