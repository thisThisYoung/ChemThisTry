import { useEffect, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { GvShape, GvShapeType, GvCharStyle } from '../../types'
import { ensureCharStyles, spliceCharStyles, textRuns, renderFontSize, renderBaselineShift } from './gvTextStyle'

/** HTML-escape text inserted into the contentEditable overlay's innerHTML. */
function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Build the contentEditable overlay's innerHTML from the model: one <span> per
 *  style run, each carrying the per-character bold/italic/underline/super/sub so
 *  the in-place editor shows live rich text — mirroring Canvas's i-text display. */
function buildInnerHTML(text: string, styles: GvCharStyle[], base: number): string {
  if (!text) return ''
  const runs = textRuns(text, styles)
  return runs
    .map((r) => {
      const st = r.style
      const fs = renderFontSize(base, st)
      const shift = st.super ? 'super' : st.sub ? 'sub' : 'baseline'
      const fw = st.fontWeight === 'bold' ? 'bold' : 'normal'
      const fst = st.fontStyle === 'italic' ? 'italic' : 'normal'
      const dec = st.underline ? 'underline' : 'none'
      const style = `font-weight:${fw};font-style:${fst};text-decoration:${dec};font-size:${fs}px;vertical-align:${shift};`
      return `<span style="${style}">${esc(r.chars)}</span>`
    })
    .join('')
}

/** All text nodes under `el`, in document order (spans' text included). */
function collectTextNodes(el: HTMLElement): Text[] {
  const nodes: Text[] = []
  el.childNodes.forEach((c) => {
    if (c.nodeType === Node.TEXT_NODE) nodes.push(c as Text)
    else nodes.push(...collectTextNodes(c as HTMLElement))
  })
  return nodes
}

/** Map a model (plain-text) offset to a DOM (node, localOffset) inside `el`. */
function modelOffsetToDom(el: HTMLElement, offset: number): { node: Node; local: number } {
  const nodes = collectTextNodes(el)
  let acc = 0
  for (const n of nodes) {
    const len = n.textContent?.length ?? 0
    if (offset <= acc + len) return { node: n, local: offset - acc }
    acc += len
  }
  const last = nodes[nodes.length - 1]
  if (last) return { node: last, local: last.textContent?.length ?? 0 }
  return { node: el, local: 0 }
}

/** Restore the caret to model offset `offset` after the overlay's DOM is rebuilt. */
function restoreCaret(el: HTMLElement, offset: number) {
  const sel = window.getSelection()
  if (!sel) return
  const { node, local } = modelOffsetToDom(el, offset)
  sel.removeAllRanges()
  const range = document.createRange()
  range.setStart(node, local)
  range.collapse(true)
  sel.addRange(range)
}

/** Read the current DOM selection back as a model (plain-text) [start, end) range. */
function domSelectionToModel(el: HTMLElement): { start: number; end: number } | null {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) return null
  const r = sel.getRangeAt(0)
  if (!el.contains(r.startContainer)) return null
  const countBefore = (container: Node, contOffset: number): number => {
    let off = 0
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let n: Node | null
    while ((n = w.nextNode())) {
      if (n === container) {
        off += contOffset
        break
      }
      off += n.textContent?.length ?? 0
    }
    return off
  }
  const start = countBefore(r.startContainer, r.startOffset)
  const end = countBefore(r.endContainer, r.endOffset)
  return { start: Math.min(start, end), end: Math.max(start, end) }
}

interface ShapeOverlayProps {
  shapes: GvShape[]
  /** Chart pixel dimensions (matches the ECharts container). */
  plotW: number
  plotH: number
  /** Current viewer zoom (the overlay shares the chart's scale transform). */
  zoom: number
  selectedId: string | null
  /** When set, the next click on the chart places a new shape of this type. */
  pendingType: GvShapeType | null
  /** Commit a new shapes array to the document (persisted). Called on
   *  placement / drag-end / scale-end / text-edit — never on every frame. */
  onChange: (next: GvShape[]) => void
  /** Report selection changes up to the host (for the delete button + key). */
  onSelect: (id: string | null) => void
  /** Fired after a shape is placed so the host can clear `pendingType`. */
  onPlaced: () => void
  /** Id of the text shape currently being edited inline, lifted from the host so
   *  the property-panel format buttons can read its live selection/caret. */
  editingId: string | null
  /** Notify the host when inline editing starts/stops (enters/stops edit). */
  onEditingChange: (id: string | null) => void
  /** Ref to the contentEditable overlay so the host can rebuild/restore its DOM. */
  inlineEditRef: React.RefObject<HTMLDivElement>
  /** Persistent mirror of the inline editor's selection/caret (start/end). Canvas
   *  keeps the selection on the Fabric object so it survives blur; we mirror that
   *  here so a format click still formats the exact selected range. */
  editSelRef: MutableRefObject<{ start: number; end: number }>
  /** Live pending typing style (Canvas's `_pendingTextStyle`). Newly typed chars
   *  inherit this instead of the surrounding char, so a collapsed-caret toggle
   *  affects only the text the user types next. */
  pendingStyleRef: MutableRefObject<GvCharStyle | null>
  /** Clear the pending typing style (called when a range selection is made). */
  onClearPending: () => void
  /** Persist a text edit (text + re-aligned per-character styles) from the inline editor. */
  onInlineTextChange: (id: string, text: string, charStyles: GvCharStyle[]) => void
}

export const DEFAULT_STYLE = {
  fill: '#ffd966',
  stroke: '#d97706',
  strokeWidth: 2,
  angle: 0,
  opacity: 1,
  dash: 'solid' as const,
  lineCap: 'butt' as const,
  cornerRadius: 0,
  arrowType: 'triangle' as const,
  arrowStart: 0,
  arrowEnd: 14,
}

/** Stroke dash array (in chart px) for the three line-style presets. */
export function dashArray(dash: GvShape['dash']): string | undefined {
  if (dash === 'dashed') return '6 4'
  if (dash === 'dotted') return '2 4'
  return undefined
}

/** Center of a shape's (non-negative) bounding box — rotation pivot. */
export function centerOf(s: GvShape) {
  const b = bbox(s)
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 }
}

/**
 * Pure arrowhead geometry. Returns the key points so BOTH the on-screen React
 * renderer (`ArrowHead` below) and the off-screen SVG-string serializer
 * (`shapeSerialize.ts`) emit pixel-identical arrowheads. `null` when the
 * arrowhead is empty (size ≤ 0).
 */
export function arrowHeadGeometry(
  type: string,
  tipX: number,
  tipY: number,
  ang: number,
  size: number,
  strokeWidth: number,
): {
  lx: number
  ly: number
  rx: number
  ry: number
  bx: number
  by: number
  halfW: number
  open: boolean
  isCircle: boolean
  isLine: boolean
  sw: number
  points: string
} | null {
  if (size <= 0) return null
  const len = size
  const open = type.endsWith('Open') || type === 'reverseV'
  const halfW = (open ? 0.95 : type === 'sharp' ? 0.35 : 0.55) * size
  const bx = tipX - len * Math.cos(ang)
  const by = tipY - len * Math.sin(ang)
  const px = Math.cos(ang + Math.PI / 2)
  const py = Math.sin(ang + Math.PI / 2)
  const lx = bx + halfW * px
  const ly = by + halfW * py
  const rx = bx - halfW * px
  const ry = by - halfW * py
  const sw = Math.max(1, strokeWidth)
  const isCircle = type === 'circle' || type === 'circleOpen'
  const isLine = type === 'triangleOpen' || type === 'reverseV' || type === 'sharp'
  let points: string
  if (type === 'diamond') points = `${tipX},${tipY} ${bx},${by} ${lx},${ly} ${rx},${ry}`
  else if (type === 'stealth') points = `${tipX},${tipY} ${lx},${ly} ${bx},${by} ${rx},${ry}`
  else if (type === 'triangle') points = `${tipX},${tipY} ${lx},${ly} ${rx},${ry}`
  else points = `${tipX},${tipY} ${lx},${ly} ${bx},${by} ${rx},${ry}`
  return { lx, ly, rx, ry, bx, by, halfW, open, isCircle, isLine, sw, points }
}

/** Render one arrowhead at its tip, pointing along `ang` (radians). */
function ArrowHead({
  type,
  tipX,
  tipY,
  ang,
  size,
  color,
  strokeWidth,
}: {
  type: string
  tipX: number
  tipY: number
  ang: number
  size: number
  color: string
  strokeWidth: number
}) {
  const g = arrowHeadGeometry(type, tipX, tipY, ang, size, strokeWidth)
  if (!g) return null
  if (g.isCircle) {
    return (
      <circle
        cx={g.bx}
        cy={g.by}
        r={g.halfW}
        fill={g.open ? 'none' : color}
        stroke={g.open ? color : undefined}
        strokeWidth={g.open ? g.sw : undefined}
      />
    )
  }
  if (g.isLine) {
    return (
      <polyline
        points={`${g.lx},${g.ly} ${tipX},${tipY} ${g.rx},${g.ry}`}
        fill="none"
        stroke={color}
        strokeWidth={g.sw}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    )
  }
  return <polygon points={g.points} fill={color} />
}

function uid(): string {
  return 'sh' + Math.random().toString(36).slice(2, 9)
}

/** Horizontal alignment of a text shape inside its box (x … x + w). SVG places
 *  text at `x` with `text-anchor`, so:
 *    left   → x = box left,   anchor 'start'
 *    centre → x = box centre, anchor 'middle'
 *    right  → x = box right,  anchor 'end'
 *  The text shape always carries a box width (see makeShape), so centre/right
 *  produce a visible shift — mirroring Fabric's `textAlign` on the Canvas. */
export function textAlignAnchor(s: GvShape): 'start' | 'middle' | 'end' {
  return s.align === 'center' ? 'middle' : s.align === 'right' ? 'end' : 'start'
}

export function textAlignX(s: GvShape): number {
  if (s.align === 'center') return s.x + s.w / 2
  if (s.align === 'right') return s.x + s.w
  return s.x
}

function makeShape(type: GvShapeType, px: number, py: number, plotW: number, plotH: number): GvShape {
  const base = { id: uid(), type, ...DEFAULT_STYLE }
  // Default geometry, centered on the click, then clamped inside the plot.
  let s: GvShape
  switch (type) {
    case 'rect':
    case 'ellipse':
      s = { ...base, x: px - 60, y: py - 40, w: 120, h: 80 }
      break
    case 'line':
    case 'arrow':
      s = { ...base, x: px - 60, y: py, w: 120, h: 0, fill: 'none' }
      break
    case 'text':
      s = { ...base, x: px - 40, y: py - 12, w: 120, h: 24, fill: '#333333', stroke: '#333333', strokeWidth: 1, text: 'Text', fontSize: 18 }
      break
  }
  s.x = Math.max(0, Math.min(s.x, plotW - Math.abs(s.w)))
  s.y = Math.max(0, Math.min(s.y, plotH - Math.abs(s.h)))
  return s
}

/** Geometry from a start point (sx,sy) to a current point (cx,cy). For
 *  line/arrow this is the signed delta (the shape stores endpoints as x/y + w/h);
 *  for rect/ellipse it is the axis-aligned bounding box. */
function makeShapeGeom(type: GvShapeType, sx: number, sy: number, cx: number, cy: number) {
  if (type === 'line' || type === 'arrow') {
    return { x: sx, y: sy, w: cx - sx, h: cy - sy, fill: 'none' as const }
  }
  return { x: Math.min(sx, cx), y: Math.min(sy, cy), w: Math.abs(cx - sx), h: Math.abs(cy - sy) }
}

/** Build a committed shape (fresh id) from start → current point. */
function commitShape(type: GvShapeType, sx: number, sy: number, cx: number, cy: number): GvShape {
  return { id: uid(), type, ...DEFAULT_STYLE, ...makeShapeGeom(type, sx, sy, cx, cy) } as GvShape
}

/** Axis-aligned bounding box of a shape (handles line/arrow deltas). */
export function bbox(s: GvShape) {
  if (s.type === 'line' || s.type === 'arrow') {
    const x1 = s.x
    const y1 = s.y
    const x2 = s.x + s.w
    const y2 = s.y + s.h
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(s.w), h: Math.abs(s.h) }
  }
  return { x: s.x, y: s.y, w: s.w, h: s.h }
}

type Corner = 'nw' | 'ne' | 'sw' | 'se'

function handlePoints(s: GvShape): Array<{ corner: Corner; x: number; y: number }> {
  if (s.type === 'line' || s.type === 'arrow') {
    // Endpoints only — dragging an endpoint resizes the line.
    return [
      { corner: 'nw', x: s.x, y: s.y },
      { corner: 'se', x: s.x + s.w, y: s.y + s.h },
    ]
  }
  const b = bbox(s)
  return [
    { corner: 'nw', x: b.x, y: b.y },
    { corner: 'ne', x: b.x + b.w, y: b.y },
    { corner: 'sw', x: b.x, y: b.y + b.h },
    { corner: 'se', x: b.x + b.w, y: b.y + b.h },
  ]
}

interface Interaction {
  mode: 'drag' | 'scale'
  id: string
  corner?: Corner
  startX: number
  startY: number
  orig: GvShape
  /** Whether the shape was already selected at pointer-down (so a subsequent
   *  click-without-drag on a text shape enters inline edit, mirroring Canvas). */
  wasSelected?: boolean
  /** Live drag-modifier state (drag mode only), mirroring the Canvas viewer:
   *  Ctrl/Cmd = duplicate, Shift = axis-align. Read LIVE on every move, so the
   *  effect starts or cancels when a key is pressed/released mid-drag. */
  dupActive: boolean
  /** Fresh id of the dragged copy; null when moving the original. The copy is
   *  kept in `dragClone` state and rendered on top of the (pinned) original. */
  cloneId: string | null
  /** Esc cancelled the gesture: view was rolled back, nothing will commit. */
  cancelled?: boolean
  /** Last pointer position (svg coords) so a keydown/keyup can re-apply the
   *  drag when the mouse is still (a bare key event carries no pointer). */
  lastP: { x: number; y: number } | null
}

export default function ShapeOverlay({
  shapes,
  plotW,
  plotH,
  zoom,
  selectedId,
  pendingType,
  onChange,
  onSelect,
  onPlaced,
  editingId,
  onEditingChange,
  inlineEditRef,
  editSelRef,
  pendingStyleRef,
  onClearPending,
  onInlineTextChange,
}: ShapeOverlayProps) {
  // Inline editing: when a text shape enters edit mode, build the editable DOM from
  // the per-character style model and collapse the caret to the end. On any
  // subsequent model change (typing, paste, or a format toggle applied to a
  // selection) we rebuild the DOM from the model and restore the caret, so the
  // contentEditable stays a faithful live view of the rich-text model — like
  // Canvas's in-place i-text editor. A collapsed-caret format toggle only sets the
  // pending typing style (handled in the host) and does NOT change the model, so
  // the DOM is left untouched until the user actually types.
  const prevEditingId = useRef<string | null>(null)
  const editingView = editingId ? shapes.find((x) => x.id === editingId) : null
  useEffect(() => {
    const el = inlineEditRef.current
    if (!editingId || !el || !editingView || editingView.type !== 'text') {
      prevEditingId.current = editingId
      return
    }
    const fresh = prevEditingId.current !== editingId
    el.innerHTML = buildInnerHTML(editingView.text ?? '', ensureCharStyles(editingView), editingView.fontSize ?? 18)
    if (fresh) {
      const len = (editingView.text ?? '').length
      editSelRef.current = { start: len, end: len }
      restoreCaret(el, len)
    } else {
      restoreCaret(el, editSelRef.current.end)
    }
    prevEditingId.current = editingId
    // Rebuild whenever the edited text or its per-character styles change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingId, editingView?.text, editingView ? JSON.stringify(ensureCharStyles(editingView)) : ''])
  const svgRef = useRef<SVGSVGElement | null>(null)
  const interaction = useRef<Interaction | null>(null)
  // Two-click placement (aligned with the Canvas viewer): the first click on
  // the chart arms a start point and shows a rubber-band preview; the second
  // click commits the shape at the dragged extent. `preview` is the live shape
  // being dragged; `placing` holds the armed start + a stable preview id so the
  // preview doesn't flicker on every pointer move.
  const placing = useRef<{ type: GvShapeType; sx: number; sy: number; id: string } | null>(null)
  const [preview, setPreview] = useState<GvShape | null>(null)
  const ADD_MIN_DIST = 4
  const [view, setView] = useState<GvShape[]>(shapes)
  // Live mirror of `view` for the window-level key handlers (keydown/keyup
  // listeners close over stale state, so they read the ref instead).
  const viewRef = useRef(view)
  viewRef.current = view
  // The dragged copy while a Ctrl/Cmd duplicate is in progress. Kept OUT of
  // `view` (the model draft) so commit/rollback stay simple: commit appends it,
  // rollback just drops the state.
  const [dragClone, setDragClone] = useState<GvShape | null>(null)
  const dragCloneRef = useRef<GvShape | null>(null)
  dragCloneRef.current = dragClone
  // Committed model mirror (for rollback): the key handlers close over the
  // first render, so they must not read the `shapes` prop directly.
  const shapesRef = useRef(shapes)
  shapesRef.current = shapes

  // Mirror the controlled prop, unless we are mid-interaction (then keep the
  // local draft so we don't fight the parent re-render on every frame).
  useEffect(() => {
    if (!interaction.current) setView(shapes)
  }, [shapes])

  // Drop any in-progress two-click placement when the host clears `pendingType`
  // (shape committed, Escape, or a different tool selected).
  useEffect(() => {
    if (!pendingType) {
      placing.current = null
      setPreview(null)
    }
  }, [pendingType])

  function toSvg(e: ReactPointerEvent): { x: number; y: number } {
    const svg = svgRef.current
    if (!svg) return { x: 0, y: 0 }
    const pt = svg.createSVGPoint()
    pt.x = e.clientX
    pt.y = e.clientY
    const m = svg.getScreenCTM()
    if (!m) return { x: 0, y: 0 }
    const p = pt.matrixTransform(m.inverse())
    return { x: p.x, y: p.y }
  }

  function commit(next: GvShape[]) {
    setView(next)
    onChange(next)
  }

  function onBackgroundDown(e: ReactPointerEvent) {
    if (!pendingType) return
    e.preventDefault()
    const p = toSvg(e)
    // Text is point-placed with a fixed size (matches Canvas text/formula/table).
    if (pendingType === 'text') {
      const s = makeShape('text', p.x, p.y, plotW, plotH)
      commit([...view, s])
      onSelect(s.id)
      onPlaced()
      return
    }
    // Two-click model for rect/ellipse/arrow/line: first click arms the start
    // point + rubber-band preview; second click commits the dragged extent.
    if (!placing.current) {
      placing.current = { type: pendingType, sx: p.x, sy: p.y, id: uid() }
      setPreview({
        id: placing.current.id,
        type: pendingType,
        ...DEFAULT_STYLE,
        ...makeShapeGeom(pendingType, p.x, p.y, p.x, p.y),
      })
      return
    }
    const { type, sx, sy } = placing.current
    // Degenerate drag (second click on/near the start) → keep armed, wait for a
    // real second click. Mirrors Canvas's ADD_MIN_DIST rejection.
    if (Math.hypot(p.x - sx, p.y - sy) < ADD_MIN_DIST) return
    const s = commitShape(type, sx, sy, p.x, p.y)
    commit([...view, s])
    onSelect(s.id)
    placing.current = null
    setPreview(null)
    onPlaced()
  }

  function onShapeDown(e: ReactPointerEvent, id: string) {
    if (pendingType) return // placing mode: ignore shape hits, let background take it
    const orig = view.find((s) => s.id === id)
    if (!orig || orig.locked) return // locked layers are not selectable/draggable
    e.stopPropagation()
    const p = toSvg(e)
    onSelect(id)
    // Modifiers are deliberately NOT read here: like the Canvas viewer, they
    // are read LIVE on every move so the gesture can morph mid-drag.
    interaction.current = { mode: 'drag', id, startX: p.x, startY: p.y, orig, wasSelected: selectedId === id, dupActive: false, cloneId: null, lastP: p }
    svgRef.current?.setPointerCapture(e.pointerId)
  }

  function onHandleDown(e: ReactPointerEvent, id: string, corner: Corner) {
    const orig = view.find((s) => s.id === id)
    if (!orig || orig.locked) return // locked layers expose no handles
    e.stopPropagation()
    const p = toSvg(e)
    // scale gestures don't use the drag modifiers; the fields are just defaults.
    interaction.current = { mode: 'scale', id, corner, startX: p.x, startY: p.y, orig, dupActive: false, cloneId: null, lastP: p }
    svgRef.current?.setPointerCapture(e.pointerId)
  }

  // ---- Drag modifiers (Canvas parity) --------------------------------------
  // Ctrl/Cmd = duplicate (the original stays pinned at its start, a copy follows
  // the cursor), Shift = axis-align (the moved position is constrained to the
  // ORIGINAL position's horizontal/vertical line, chosen by the dominant delta
  // axis). Both are read LIVE on every move AND from key events, so pressing or
  // releasing a key mid-drag morphs the gesture: Ctrl+drag → +Shift makes an
  // aligned copy; Shift+drag → +Ctrl makes an aligned copy; releasing Ctrl
  // cancels the copy (the original resumes tracking from the clone's offset,
  // no snap-back); releasing Shift just unlocks the axis. Esc cancels the whole
  // gesture (rollback, nothing committed).
  function updateDrag(it: Interaction, p: { x: number; y: number }, dup: boolean, align: boolean) {
    if (it.mode !== 'drag' || it.cancelled) return
    let dx = p.x - it.startX
    let dy = p.y - it.startY
    if (align) {
      if (Math.abs(dx) >= Math.abs(dy)) dy = 0
      else dx = 0
    }
    if (dup) {
      it.dupActive = true
      if (!it.cloneId) it.cloneId = uid()
      const clone = { ...it.orig, id: it.cloneId, x: it.orig.x + dx, y: it.orig.y + dy } as GvShape
      if (it.orig.charStyles) clone.charStyles = it.orig.charStyles.map((c) => ({ ...c }))
      dragCloneRef.current = clone
      setDragClone(clone)
      // Pin the original back at its start position (it may have moved before
      // Ctrl was pressed). Everything derives from it.orig + the live delta, so
      // morphing between the four modes never accumulates drift or snap-back.
      setView(viewRef.current.map((s) => (s.id === it.id ? it.orig : s)))
    } else {
      it.dupActive = false
      it.cloneId = null
      dragCloneRef.current = null
      setDragClone(null)
      // Ctrl released mid-drag: the original jumps to where the copy was (no
      // one-frame flicker) and keeps tracking the cursor.
      setView(viewRef.current.map((s) => (s.id === it.id ? ({ ...it.orig, x: it.orig.x + dx, y: it.orig.y + dy } as GvShape) : s)))
    }
  }

  function cancelDrag() {
    const it = interaction.current
    if (!it || it.mode !== 'drag') return
    it.cancelled = true
    dragCloneRef.current = null
    setDragClone(null)
    setView(shapesRef.current) // roll back to the committed model
    interaction.current = null // gesture over: later moves/ups are ignored
  }

  function onMove(e: ReactPointerEvent) {
    if (placing.current) {
      const p = toSvg(e)
      const { type, sx, sy, id } = placing.current
      setPreview({ id, type, ...DEFAULT_STYLE, ...makeShapeGeom(type, sx, sy, p.x, p.y) })
      return
    }
    const it = interaction.current
    if (!it) return
    const p = toSvg(e)
    if (it.mode === 'drag') {
      it.lastP = p
      updateDrag(it, p, !!(e.ctrlKey || e.metaKey), !!e.shiftKey)
      return
    }
    const dx = p.x - it.startX
    const dy = p.y - it.startY
    const o = it.orig
    // scale mode only — drags return through updateDrag above.
    const c = it.corner!
    // Bounding-box resize. For line/arrow only nw/se (endpoints) are offered.
    let x = o.x
    let y = o.y
    let w = o.w
    let h = o.h
    if (c === 'nw') {
      x = o.x + dx
      y = o.y + dy
      w = o.w - dx
      h = o.h - dy
    } else if (c === 'se') {
      w = o.w + dx
      h = o.h + dy
    } else if (c === 'ne') {
      y = o.y + dy
      w = o.w + dx
      h = o.h - dy
    } else {
      x = o.x + dx
      w = o.w - dx
      h = o.h + dy
    }
    const next = { ...o, x, y, w, h }
    setView(view.map((s) => (s.id === it.id ? next : s)))
  }

  function onUp(e: ReactPointerEvent) {
    const it = interaction.current
    if (!it) return
    svgRef.current?.releasePointerCapture(e.pointerId)
    if (it.mode === 'drag') {
      const p = toSvg(e)
      const moved = Math.hypot(p.x - it.startX, p.y - it.startY)
      const click = moved < 3 // chart px — a stationary press is a click, not a drag
      const shape = view.find((s) => s.id === it.id)
      const enterEdit = click && it.wasSelected && !!shape && shape.type === 'text' && shape.locked !== true
      if (click) {
        // A stationary press is a click: discard a just-spawned duplicate and
        // restore the original before treating this as a plain click.
        if (it.dupActive || it.cloneId) {
          dragCloneRef.current = null
          setDragClone(null)
          setView(viewRef.current.map((s) => (s.id === it.id ? it.orig : s)))
        }
        interaction.current = null
        // Clicking an already-selected text shape again enters inline edit
        // (Canvas behaviour). A click that also moved is a drag, not an edit.
        if (enterEdit) onEditingChange(it.id)
        return
      }
      const dup = !!(e.ctrlKey || e.metaKey)
      const align = !!e.shiftKey
      interaction.current = null
      if (dup) {
        // Duplicate commit: the original stays pinned at its start, the copy
        // lands at the final position and becomes the selected object.
        updateDrag(it, p, true, align)
        const clone = dragCloneRef.current
        dragCloneRef.current = null
        setDragClone(null)
        if (clone) {
          commit([...viewRef.current.map((s) => (s.id === it.id ? it.orig : s)), clone])
          onSelect(clone.id)
        }
        return
      }
      // Plain / axis-aligned move: the draft already holds the final position.
      commit(viewRef.current)
      return
    }
    commit(view.map((s) => (s.id === it.id ? s : s)))
    interaction.current = null
  }

  // Keyboard half of the live drag modifiers. While a drag is in progress,
  // pressing/releasing Shift or Ctrl/Cmd re-applies the drag at the last
  // pointer position (the mouse may be perfectly still, so the bare key event
  // is the only signal). Escape cancels the whole gesture — captured at the
  // window so it also beats the host's Escape-clears-selection listener, and
  // stopPropagation keeps the selection intact after a cancel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const it = interaction.current
      if (!it || it.mode !== 'drag' || it.cancelled) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        cancelDrag()
        return
      }
      if (e.key !== 'Shift' && e.key !== 'Control' && e.key !== 'Meta') return
      if (!it.lastP) return
      updateDrag(it, it.lastP, !!(e.ctrlKey || e.metaKey), !!e.shiftKey)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function editText(id: string) {
    onEditingChange(id)
  }

  // Render a single shape node. `interactive` = a committed, selectable shape
  // (attaches drag/dblclick handlers, full opacity); false = the live rubber-
  // band preview (pointer-transparent, semi-transparent fill).
  function renderShapeNode(s: GvShape, interactive: boolean) {
    if (s.visible === false) return null
    const locked = s.locked === true
    const pe = !interactive || pendingType || locked ? ('none' as const) : ('all' as const)
    const cursor = interactive && !locked ? 'move' : 'default'
    const onDown = interactive ? (e: ReactPointerEvent) => onShapeDown(e, s.id) : undefined
    const onDbl = interactive ? () => editText(s.id) : undefined
    const fillOp = interactive ? undefined : 0.4
    const op = s.opacity ?? 1
    const a = s.angle ?? 0
    const da = dashArray(s.dash)
    const cap = s.lineCap ?? 'butt'
    const c = centerOf(s)
    const wrap = (inner: ReactNode) => (
      <g key={s.id} opacity={op} transform={a ? `rotate(${a} ${c.x} ${c.y})` : undefined}>
        {inner}
      </g>
    )
    if (s.type === 'rect') {
      return wrap(
        <rect
          x={s.x}
          y={s.y}
          width={s.w}
          height={s.h}
          rx={s.cornerRadius ?? 0}
          ry={s.cornerRadius ?? 0}
          fill={s.fill}
          fillOpacity={fillOp}
          stroke={s.stroke}
          strokeWidth={s.strokeWidth}
          strokeDasharray={da}
          strokeLinecap={cap}
          onPointerDown={onDown}
          onDoubleClick={onDbl}
          style={{ cursor, pointerEvents: pe }}
        />,
      )
    }
    if (s.type === 'ellipse') {
      return wrap(
        <ellipse
          cx={s.x + s.w / 2}
          cy={s.y + s.h / 2}
          rx={Math.max(0.5, Math.abs(s.w) / 2)}
          ry={Math.max(0.5, Math.abs(s.h) / 2)}
          fill={s.fill}
          fillOpacity={fillOp}
          stroke={s.stroke}
          strokeWidth={s.strokeWidth}
          strokeDasharray={da}
          strokeLinecap={cap}
          onPointerDown={onDown}
          onDoubleClick={onDbl}
          style={{ cursor, pointerEvents: pe }}
        />,
      )
    }
    if (s.type === 'text') {
      const base = s.fontSize ?? 18
      const globalWeight = s.fontWeight ?? 'normal'
      const globalStyle = s.fontStyle ?? 'normal'
      const globalUnderline = s.underline ? 'underline' : undefined
      // Split the text into per-character style runs so each glyph can carry its
      // own bold/italic/underline/super/sub. The stored font size is never
      // rewritten for super/sub — the smaller size (base*0.6) and baseline shift
      // are computed at render time, so cancelling restores the original size.
      const text = s.text ?? ''
      const runs = text ? textRuns(text, ensureCharStyles(s)) : []
      const tspans = runs.map((r, idx) => {
        const st = r.style
        return (
          <tspan
            key={idx}
            fontSize={renderFontSize(base, st)}
            fontWeight={st.fontWeight ?? globalWeight}
            fontStyle={st.fontStyle ?? globalStyle}
            textDecoration={st.underline ? 'underline' : globalUnderline}
            baselineShift={renderBaselineShift(st, base)}
          >
            {r.chars}
          </tspan>
        )
      })
      return wrap(
        <text
          x={textAlignX(s)}
          y={s.y + base}
          fontSize={base}
          fill={s.fill}
          fontFamily="sans-serif"
          textAnchor={textAlignAnchor(s)}
          onPointerDown={onDown}
          onDoubleClick={onDbl}
          style={{ cursor, pointerEvents: pe, userSelect: 'none' }}
        >
          {tspans.length ? tspans : s.text || 'Text'}
        </text>,
      )
    }
    // line / arrow
    const x2 = s.x + s.w
    const y2 = s.y + s.h
    const ang = Math.atan2(s.h, s.w)
    const strokeW = Math.max(12, s.strokeWidth + 10)
    const headEnd =
      s.type === 'arrow' ? (
        <ArrowHead type={s.arrowType ?? 'triangle'} tipX={x2} tipY={y2} ang={ang} size={s.arrowEnd ?? 0} color={s.stroke} strokeWidth={s.strokeWidth} />
      ) : null
    const headStart =
      s.type === 'arrow' ? (
        <ArrowHead type={s.arrowType ?? 'triangle'} tipX={s.x} tipY={s.y} ang={ang + Math.PI} size={s.arrowStart ?? 0} color={s.stroke} strokeWidth={s.strokeWidth} />
      ) : null
    return wrap(
      <g>
        {/* invisible fat hit-line for easy selection/drag */}
        <line
          x1={s.x}
          y1={s.y}
          x2={x2}
          y2={y2}
          stroke="transparent"
          strokeWidth={strokeW}
          onPointerDown={onDown}
          style={{ cursor, pointerEvents: pe }}
        />
        <line
          x1={s.x}
          y1={s.y}
          x2={x2}
          y2={y2}
          stroke={s.stroke}
          strokeWidth={s.strokeWidth}
          strokeDasharray={da}
          strokeLinecap={cap}
          style={{ pointerEvents: 'none' }}
        />
        {headStart}
        {headEnd}
      </g>,
    )
  }

  const hs = 7 / zoom // handle half-size in chart px (constant on screen)
  const ow = 1 / zoom // selection outline width

  return (
    <svg
      ref={svgRef}
      width="100%"
      height="100%"
      viewBox={`0 0 ${plotW} ${plotH}`}
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: pendingType ? 'auto' : 'none',
        cursor: pendingType ? 'crosshair' : 'default',
      }}
      onPointerDown={onBackgroundDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
    >
      {view.map((s) => renderShapeNode(s, true))}
      {dragClone && renderShapeNode(dragClone, true)}
      {preview && renderShapeNode(preview, false)}

      {/* Selection outline + handles (only for the selected, unlocked shape, never
          while placing or while its text is being edited inline). During a
          Ctrl/Cmd duplicate the outline tracks the dragged COPY (Canvas parity:
          the clone is the active object). */}
      {!pendingType &&
        selectedId &&
        !editingId &&
        (() => {
          const s = dragClone ?? view.find((x) => x.id === selectedId)
          if (!s || s.locked) return null
          const b = bbox(s)
          const pts = handlePoints(s)
          const a = s.angle ?? 0
          const c = centerOf(s)
          return (
            <g transform={a ? `rotate(${a} ${c.x} ${c.y})` : undefined}>
              <rect
                x={b.x}
                y={b.y}
                width={b.w}
                height={b.h}
                fill="none"
                stroke="#1a73e8"
                strokeWidth={ow}
                strokeDasharray={`${4 / zoom} ${3 / zoom}`}
                style={{ pointerEvents: 'none' }}
              />
              {pts.map((hp) => (
                <rect
                  key={hp.corner}
                  x={hp.x - hs}
                  y={hp.y - hs}
                  width={hs * 2}
                  height={hs * 2}
                  fill="#ffffff"
                  stroke="#1a73e8"
                  strokeWidth={ow}
                  onPointerDown={(e) => onHandleDown(e, s.id, hp.corner)}
                  style={{ pointerEvents: 'all', cursor: hp.corner === 'nw' || hp.corner === 'se' ? 'nwse-resize' : 'nesw-resize' }}
                />
              ))}
            </g>
          )
        })()}

      {/* Inline text editor overlay — replaces window.prompt so editing a text
          label feels like the Canvas viewer's in-place i-text editor. Shown only
          for the shape currently being edited. The input is controlled by the
          shape's text and re-aligns the per-character style array on every edit so
          formatting survives typing / paste / delete. */}
      {editingId &&
        (() => {
          const s = view.find((x) => x.id === editingId)
          if (!s || s.type !== 'text') return null
          const fs = s.fontSize ?? 18
          const text = s.text ?? ''
          const w = Math.max(s.w, (text.length + 2) * fs * 0.6)
          const h = fs * 1.5
          // Commit the current DOM text back to the model, re-aligning the
          // per-character style array and inheriting the active pending typing
          // style for any newly inserted characters (Canvas's _pendingTextStyle).
          const commitFromDom = () => {
            const el = inlineEditRef.current
            if (!el) return
            const newText = el.textContent ?? ''
            const sel = domSelectionToModel(el)
            if (sel) editSelRef.current = sel
            const s0 = view.find((x) => x.id === editingId)
            if (!s0) return
            const nextStyles = spliceCharStyles(
              ensureCharStyles(s0),
              s0.text ?? '',
              newText,
              pendingStyleRef.current ?? undefined,
            )
            onInlineTextChange(s0.id, newText, nextStyles)
          }
          // Sync the persistent selection mirror and clear the pending style once
          // the user picks a (non-collapsed) range to format.
          const syncSel = () => {
            const el = inlineEditRef.current
            if (!el) return
            const sel = domSelectionToModel(el)
            if (!sel) return
            editSelRef.current = sel
            if (sel.start !== sel.end && pendingStyleRef.current) onClearPending()
          }
          return (
            <foreignObject
              x={s.x}
              y={s.y}
              width={w}
              height={h}
              style={{ pointerEvents: 'all', overflow: 'visible' }}
            >
              <div
                ref={inlineEditRef}
                contentEditable
                suppressContentEditableWarning
                role="textbox"
                spellCheck={false}
                onPointerDown={(e) => e.stopPropagation()}
                onInput={(e) => {
                  // Skip intermediate IME composition events; commit on compositionend.
                  if ((e.nativeEvent as InputEvent).isComposing) return
                  commitFromDom()
                }}
                onCompositionEnd={commitFromDom}
                onKeyUp={syncSel}
                onMouseUp={syncSel}
                onSelect={syncSel}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    commitFromDom()
                    onEditingChange(null)
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    onEditingChange(null)
                  }
                }}
                onBlur={(e) => {
                  commitFromDom()
                  onEditingChange(null)
                }}
                style={{
                  width: '100%',
                  height: '100%',
                  fontSize: fs,
                  fontFamily: 'sans-serif',
                  fontWeight: s.fontWeight ?? 'normal',
                  fontStyle: s.fontStyle ?? 'normal',
                  textDecoration: s.underline ? 'underline' : 'none',
                  // Keep the caret and text on the same alignment as the
                  // committed render (left / centre / right inside the box).
                  textAlign: s.align ?? 'left',
                  color: s.fill,
                  background: 'rgba(255,255,255,0.95)',
                  border: '1px solid #1a73e8',
                  borderRadius: 2,
                  padding: '0 2px',
                  margin: 0,
                  outline: 'none',
                  boxSizing: 'border-box',
                  whiteSpace: 'pre',
                  cursor: 'text',
                }}
              />
            </foreignObject>
          )
        })()}
    </svg>
  )
}
