import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  Canvas as FabricCanvas,
  Image as FabricImage,
  IText,
  Textbox,
  Rect,
  Line,
  Group,
  Path,
  Circle,
  ActiveSelection,
  Text,
  Point,
  Control,
  util,
  loadSVGFromString,
  type FabricObject,
  type TMat2D,
} from 'fabric'
import * as fabric from 'fabric'

// ---------------------------------------------------------------------------
// Pending typing style for IText (type-in formatting)
// ---------------------------------------------------------------------------
// When the user presses a style shortcut (Ctrl/Cmd+B/I/U) at a COLLAPSED caret
// while editing, we must NOT restyle existing text. Instead we store a
// "pending" style on the object and let only newly typed characters inherit it.
// By default Fabric gives freshly inserted characters the style of the
// preceding character; we intercept the style-block insertion to substitute
// the pending style, so only fresh input is affected and surrounding text
// stays untouched.
const _ITextProto = IText.prototype as any
if (!_ITextProto.__cttPendingPatched) {
  const _origInsertNewStyleBlock = _ITextProto.insertNewStyleBlock
  _ITextProto.insertNewStyleBlock = function (
    insertedText: string | string[],
    start: number,
    copiedStyle?: any,
  ) {
    if (this._pendingTextStyle && !copiedStyle) {
      // Build a per-char style array (one pending style object per inserted
      // grapheme). insertCharStyleObject clones each entry, so sharing the
      // same reference is safe.
      const arr: any[] = []
      const n = (insertedText as any).length || 0
      for (let i = 0; i < n; i++) arr.push(this._pendingTextStyle)
      copiedStyle = arr
    }
    return _origInsertNewStyleBlock.call(this, insertedText, start, copiedStyle)
  }
  _ITextProto.__cttPendingPatched = true
}

import { useCanvasExportStore, moleculerLinkBus, CanvasExportUI, type ExportKind, type ExportMeta, type ExportSourceType } from '../../lib/canvasExport'
import { chartDataTsv } from '../../lib/chartDataText'
import { readMoleculeFields } from '../../lib/mlcl'
import { flowAbstractText, parseFlowLite } from '../../lib/flowText'
import { exportVector, svgToPngDataUrl, insertIntoPowerPoint, type VectorFormat } from '../../lib/vectorExport'
import { requestArticlerInsert, useArticlerExportStore } from '../../lib/articlerExport'
import { IS_WEB_BUILD } from '../../lib/webExport'
import { formatShortcut } from '../../lib/shortcut'
import { molToSvg } from '../../lib/rdkitUtils'
import {
  PAGE_PRESETS,
  presetToPx,
  mmToPx,
  pxToUnit,
  unitToPx,
  type PageUnit,
  type PagePreset,
} from '../../lib/pageSize'
import { renderGraphToDataURL, renderGraphToSVGString } from '../../lib/graphRender'
import { latexToImage, formulaToTex } from '../../lib/latex'
import { booleanPaths, type BooleanOp } from './booleanOps'
import { viewerActions } from '../../lib/viewerActions'
import type { PlotConfig, CanvasNoteChunk } from '../../types'
import { useDatasetStore } from '../../store/datasetStore'
import { useProjectStore } from '../../store/projectStore'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useResponsiveStore } from '../../store/responsiveStore'
import { useT, useLanguage, translateFor } from '../../i18n'
import { ExportButton } from '../common/ExportButton'
import { ClearableNumber } from '../common/ClearableNumber'
import { ColorField } from '../common/ColorField'
import ViewerFrame, { ToolButton, ExtraInfoButton } from '../workspace/ViewerFrame'
import { PortalFlyout } from '../workspace/PortalFlyout'
import { getRegionUnderPointer } from '../../store/regionStore'
import { useDeleteConfirmStore } from '../../store/deleteConfirmStore'
import { getUserPrefs } from '../../lib/userPrefs'
import { PanelSplit } from '../workspace/PanelSplit'
import {
  GripVertical,
  Eye,
  EyeOff,
  Lock,
  Unlock,
  X,
  Minus,
  Hexagon,
  Star,
  FlipHorizontal2,
  FlipVertical2,
  AlignHorizontalSpaceBetween,
  AlignVerticalSpaceBetween,
  AlignHorizontalJustifyStart,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignVerticalJustifyStart,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  // Text alignment (left / centre / right) — distinct from the object-alignment
  // Justify* glyphs above, which align selected objects with each other.
  AlignLeft,
  AlignCenter,
  AlignRight,
  Group as GroupIcon,
  Ungroup,
  Clipboard,
  Copy,
  Scissors,
  Sigma,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Crosshair,
  Type,
  Square,
  Circle as CircleIcon,
  ArrowRight,
  Shapes,
  MousePointer2,
  MousePointerSquareDashed,
  Hand,
  Pen,
  Spline,
  Pipette,
  FileImage,
  Undo2,
  Redo2,
  FileText,
  Table,
  Folder,
  ChevronDown,
  ChevronRight,
  Trash2,
} from 'lucide-react'

// A Fabric image that was exported from a viewer and (optionally) kept linked
// to its source document, so the canvas can re-render it on change.
type LinkedImage = FabricImage & {
  sourceDocId?: string
  sourceType?: ExportSourceType
  linked?: boolean
  graphMeta?: PlotConfig
  /** 附加信息 chunk created for the import that added this figure (#1373). */
  noteChunkId?: string
}

// ECharts/zrender hardcodes `dominant-baseline:central` on every <text>, and its
// emitted `y` (or transform translate) is already the intended VERTICAL CENTER
// of the text. Fabric's SVG loader ignores dominant-baseline and draws from the
// alphabetic baseline, so every label imported to canvas is shifted UP by
// ~0.35em. Nudge the vertical position down by that amount and drop the dead
// attribute so the import matches the on-screen chart. Handles both text
// positioned via a `y` attribute and text positioned via `transform=
// translate(x y)` — ECharts uses the latter for axis tick labels (which is
// exactly why the Y-axis labels stayed too high before this fix).
// Module-level so BOTH the initial SVG import (addSvg) and the link-refresh
// rebuild (refreshGraphImages) go through the same correction.
function fixSvgCentralBaseline(svg: string): string {
  return svg.replace(
    /<text\b([^>]*?)\sdominant-baseline\s*=\s*["']central["']([^>]*)>/gi,
    (_m, pre: string, post: string) => {
      const seg = pre + post
      const fsM =
        seg.match(/font-size\s*:\s*([\d.]+)px/i) ||
        seg.match(/font\s*:\s*[^;]*?([\d.]+)px/i)
      const fs = fsM ? parseFloat(fsM[1]) : 12
      const shift = fs * 0.35
      let attrs = (pre + post).replace(/\sdominant-baseline\s*=\s*["']central["']/i, '')
      const yM = attrs.match(/\by\s*=\s*["']([\d.]+)["']/i)
      if (yM) {
        const ny = (parseFloat(yM[1]) + shift).toFixed(2)
        attrs = attrs.replace(/\by\s*=\s*["'][\d.]+["']/i, `y="${ny}"`)
      } else {
        // No x/y attr: ECharts positioned via transform="translate(x y)".
        // Shift the translate's y component down by the baseline offset.
        attrs = attrs.replace(
          /(translate\(\s*[-+]?[\d.]+[\s,]+)([-+]?[\d.]+)/i,
          (_mm, leader: string, ty: string) => `${leader}${(parseFloat(ty) + shift).toFixed(2)}`
        )
      }
      return `<text${attrs}>`
    }
  )
}

// Publication page: A4-ish at 150 DPI. Sizes are in canvas pixels.
const PAGE_W = 1240
const PAGE_H = 1754
const M = 120 // page margin / pasteboard grid reserve — page sits M px from
// each canvas edge so the grid extends generously into the pasteboard on all
// sides. (Default grid size is 20, a divisor of M, so the page corner lands
// on a grid line; a custom grid size need not divide M.)
const DEFAULT_GRID = 20
// Zoom limits (page-space magnification). Exposed as named constants so the
// "maximum zoom" cap is explicit and easy to tune. Every zoom path
// (wheel / pinch / buttons / fit-to-content) routes through clampZoom, so
// this is the single source of truth for the cap. #657b.
const MIN_ZOOM = 0.1
const MAX_ZOOM = 8

// Maximum gap between the two presses that make up a double-click.
//
// The native `dblclick` event — and therefore Fabric's `mouse:dblclick` — is
// timed by the OPERATING SYSTEM's double-click speed, which users can set very
// slow (macOS "double-click speed" slider). With a slow setting, two unhurried
// clicks on a shape were accepted as a double-click and dropped the canvas into
// isolation mode. We therefore re-check the interval between the two
// `mouse:down` events ourselves and ignore anything slower than this.
const DBLCLICK_MS = 400

// The page (artboard) is offset M px from the world origin. Users intuitively
// treat the page's top-left as (0,0), so the Properties panel reports object
// X/Y (and direct-select anchor positions) RELATIVE TO THE PAGE ORIGIN, not the
// raw world origin. Without this, drawing a rect whose corner sits on the page
// corner shows (120,120) instead of (0,0) — the page-margin offset leaks into
// the readout and the mouse position appears to disagree with the object one.
const toPageX = (wx: number) => wx - M
const toPageY = (wy: number) => wy - M
const fromPageX = (px: number) => px + M
const fromPageY = (py: number) => py + M

// ---- Vector path geometry -------------------------------------------------
// All shapes are created as genuine Fabric `Path` objects (real SVG path data)
// rather than primitive Rect/Ellipse/etc., so they're true, editable vector
// paths. Helpers below build absolute-coordinate `d` strings in local space;
// the object's `left`/`top` then positions the path on the page.
const K = 0.5522847498307936 // cubic-bezier circle constant
const rectPath = (w: number, h: number, r = 6): string => {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  if (rr <= 0) return `M 0 0 L ${w} 0 L ${w} ${h} L 0 ${h} Z`
  const c = rr * K
  return [
    `M ${rr} 0`,
    `L ${w - rr} 0`,
    `C ${w - rr + c} 0 ${w} ${c} ${w} ${rr}`,
    `L ${w} ${h - rr}`,
    `C ${w} ${h - rr + c} ${w - rr + c} ${h} ${w - rr} ${h}`,
    `L ${rr} ${h}`,
    `C ${rr - c} ${h} 0 ${h - rr + c} 0 ${h - rr}`,
    `L 0 ${rr}`,
    `C 0 ${rr - c} ${rr - c} 0 ${rr} 0`,
    'Z',
  ].join(' ')
}
// Rounded-rect path with INDEPENDENT x/y corner radii, returned as Fabric's
// path-array form (no string parsing needed), so a non-uniform (scaleX≠scaleY)
// scale can keep the on-screen corners circular: feed rx = R/|scaleX|,
// ry = R/|scaleY| and both render back to radius R.
const rectPathXYArr = (w: number, h: number, rx = 0, ry = 0): (string | number)[][] => {
  const rrx = Math.max(0, Math.min(rx, w / 2))
  const rry = Math.max(0, Math.min(ry, h / 2))
  if (rrx <= 0 && rry <= 0)
    return [['M', 0, 0], ['L', w, 0], ['L', w, h], ['L', 0, h], ['Z']]
  const cx = rrx * K
  const cy = rry * K
  return [
    ['M', rrx, 0],
    ['L', w - rrx, 0],
    ['C', w - rrx + cx, 0, w, cy, w, rry],
    ['L', w, h - rry],
    ['C', w, h - rry + cy, w - rrx + cx, h, w - rrx, h],
    ['L', rrx, h],
    ['C', rrx - cx, h, 0, h - rry + cy, 0, h - rry],
    ['L', 0, rry],
    ['C', 0, rry - cy, rrx - cx, 0, rrx, 0],
    ['Z'],
  ]
}
const ellipsePath = (w: number, h: number): string => {
  const rx = w / 2, ry = h / 2, cx = rx, cy = ry
  const kx = rx * K, ky = ry * K
  return [
    `M ${cx - rx} ${cy}`,
    `C ${cx - rx} ${cy - ky} ${cx - kx} ${cy - ry} ${cx} ${cy - ry}`,
    `C ${cx + kx} ${cy - ry} ${cx + rx} ${cy - ky} ${cx + rx} ${cy}`,
    `C ${cx + rx} ${cy + ky} ${cx + kx} ${cy + ry} ${cx} ${cy + ry}`,
    `C ${cx - kx} ${cy + ry} ${cx - rx} ${cy + ky} ${cx - rx} ${cy}`,
    'Z',
  ].join(' ')
}
const polyPath = (pts: { x: number; y: number }[]): string =>
  `M ${pts.map((p) => `${p.x} ${p.y}`).join(' L ')} Z`

// ── Knife / scissors tool geometry ───────────────────────────────────────────
// Distance from point P to segment A→B, plus the closest point on that segment.
const distToSeg = (
  P: { x: number; y: number },
  A: { x: number; y: number },
  B: { x: number; y: number },
): { dist: number; t: number; cx: number; cy: number } => {
  const abx = B.x - A.x, aby = B.y - A.y
  const apx = P.x - A.x, apy = P.y - A.y
  const len2 = abx * abx + aby * aby
  let t = len2 > 1e-12 ? (apx * abx + apy * aby) / len2 : 0
  t = Math.max(0, Math.min(1, t))
  const cx = A.x + abx * t
  const cy = A.y + aby * t
  return { dist: Math.hypot(P.x - cx, P.y - cy), t, cx, cy }
}

// Break one Fabric Path at the click point S (scene coordinates).
// Returns the resulting pieces, or null when S is not close enough to the path.
//  - Closed path (ends with Z): ONE open directed piece, starting AND ending on
//    the click point (it runs around the loop back to where it began), i.e.
//    first & last vertex coincide.
//  - Open path: TWO independent pieces split at the click point.
// Break one Fabric Path at the scene-space click point S (within tol).
// KEY: we PRESERVE the original path commands (M/L/C/Q) and split ONLY the
// single segment that contains the click — using de Casteljau subdivision for
// curves — instead of re-sampling every curve into a dense polyline. That keeps
// the vertex-edit anchor count low (a circle stays 4–5 anchors, not hundreds).
const knifeBreakAt = (
  obj: any,   S: { x: number; y: number }, tol: number,
): { pieces: string[]; dist: number; bp: { x: number; y: number }; segIndex: number; t: number } | null => {
  const m = obj.calcTransformMatrix()
  const off = obj.pathOffset
  const toScene = (cx: number, cy: number) =>
    fabric.util.transformPoint({ x: cx - off.x, y: cy - off.y }, m)

  type P2 = { x: number; y: number }
  interface Seg { type: 'L' | 'C' | 'Q' | 'Z'; cur: P2; end: P2; c1?: P2; c2?: P2 }

  // 1) Parse the path into segments (command space).
  const cmds: any[] = obj.path
  const segs: Seg[] = []
  let cur: P2 | null = null
  let startPt: P2 | null = null
  let closed = false
  for (const c of cmds) {
    const k = c[0]
    if (k === 'M') { cur = { x: c[1], y: c[2] }; startPt = { x: c[1], y: c[2] } }
    else if (k === 'L') { const e = { x: c[1], y: c[2] }; if (cur) segs.push({ type: 'L', cur: { ...cur }, end: e }); cur = e }
    else if (k === 'C') { const c1 = { x: c[1], y: c[2] }, c2 = { x: c[3], y: c[4] }, e = { x: c[5], y: c[6] }; if (cur) segs.push({ type: 'C', cur: { ...cur }, c1, c2, end: e }); cur = e }
    else if (k === 'Q') { const c1 = { x: c[1], y: c[2] }, e = { x: c[3], y: c[4] }; if (cur) segs.push({ type: 'Q', cur: { ...cur }, c1, end: e }); cur = e }
    else if (k === 'Z' || k === 'z') { closed = true; if (cur && startPt) segs.push({ type: 'Z', cur: { ...cur }, end: { ...startPt } }); cur = startPt }
  }
  if (segs.length === 0) return null

  const bezC = (P: P2, C1: P2, C2: P2, E: P2, t: number): P2 => {
    const mt = 1 - t
    return {
      x: mt * mt * mt * P.x + 3 * mt * mt * t * C1.x + 3 * mt * t * t * C2.x + t * t * t * E.x,
      y: mt * mt * mt * P.y + 3 * mt * mt * t * C1.y + 3 * mt * t * t * C2.y + t * t * t * E.y,
    }
  }
  const bezQ = (P: P2, C1: P2, E: P2, t: number): P2 => {
    const mt = 1 - t
    return { x: mt * mt * P.x + 2 * mt * t * C1.x + t * t * E.x, y: mt * mt * P.y + 2 * mt * t * C1.y + t * t * E.y }
  }

  // 2) Find the segment nearest to S and the parameter t along it (t is affine-
  //    invariant, so the same value splits the curve in command space).
  let bestSeg = -1, bestT = 0, bestDist = Infinity
  for (let s = 0; s < segs.length; s++) {
    const seg = segs[s]
    if (seg.type === 'L' || seg.type === 'Z') {
      const a = toScene(seg.cur.x, seg.cur.y), b = toScene(seg.end.x, seg.end.y)
      const r = distToSeg(S, a, b)
      if (r.dist < bestDist) { bestDist = r.dist; bestSeg = s; bestT = r.t }
    } else if (seg.type === 'C') {
      const P = toScene(seg.cur.x, seg.cur.y), C1 = toScene(seg.c1!.x, seg.c1!.y), C2 = toScene(seg.c2!.x, seg.c2!.y), E = toScene(seg.end.x, seg.end.y)
      let bd = Infinity, bt = 0
      for (let k = 0; k <= 64; k++) { const t = k / 64; const p = bezC(P, C1, C2, E, t); const d = Math.hypot(p.x - S.x, p.y - S.y); if (d < bd) { bd = d; bt = t } }
      for (let it = 0; it < 5; it++) { const lo = Math.max(0, bt - 0.03), hi = Math.min(1, bt + 0.03); for (let k = 0; k <= 16; k++) { const t = lo + (hi - lo) * k / 16; const p = bezC(P, C1, C2, E, t); const d = Math.hypot(p.x - S.x, p.y - S.y); if (d < bd) { bd = d; bt = t } } }
      if (bd < bestDist) { bestDist = bd; bestSeg = s; bestT = bt }
    } else {
      const P = toScene(seg.cur.x, seg.cur.y), C1 = toScene(seg.c1!.x, seg.c1!.y), E = toScene(seg.end.x, seg.end.y)
      let bd = Infinity, bt = 0
      for (let k = 0; k <= 64; k++) { const t = k / 64; const p = bezQ(P, C1, E, t); const d = Math.hypot(p.x - S.x, p.y - S.y); if (d < bd) { bd = d; bt = t } }
      for (let it = 0; it < 5; it++) { const lo = Math.max(0, bt - 0.03), hi = Math.min(1, bt + 0.03); for (let k = 0; k <= 16; k++) { const t = lo + (hi - lo) * k / 16; const p = bezQ(P, C1, E, t); const d = Math.hypot(p.x - S.x, p.y - S.y); if (d < bd) { bd = d; bt = t } } }
      if (bd < bestDist) { bestDist = bd; bestSeg = s; bestT = bt }
    }
  }
  if (bestSeg < 0 || bestDist > tol) return null

  // 3) Split the broken segment in command space (de Casteljau).
  const split = (seg: Seg, t: number): { left: Seg; right: Seg } => {
    const P = seg.cur, E = seg.end
    if (seg.type === 'L' || seg.type === 'Z') {
      const B = { x: P.x + (E.x - P.x) * t, y: P.y + (E.y - P.y) * t }
      return { left: { type: 'L', cur: P, end: B }, right: { type: 'L', cur: B, end: E } }
    }
    if (seg.type === 'C') {
      const c1 = seg.c1!, c2 = seg.c2!
      const c1p = { x: P.x + t * (c1.x - P.x), y: P.y + t * (c1.y - P.y) }
      const c2p = { x: c1.x + t * (c2.x - c1.x), y: c1.y + t * (c2.y - c1.y) }
      const c3p = { x: c2.x + t * (E.x - c2.x), y: c2.y + t * (E.y - c2.y) }
      const c1pp = { x: c1p.x + t * (c2p.x - c1p.x), y: c1p.y + t * (c2p.y - c1p.y) }
      const c2pp = { x: c2p.x + t * (c3p.x - c2p.x), y: c2p.y + t * (c3p.y - c2p.y) }
      const B = { x: c1pp.x + t * (c2pp.x - c1pp.x), y: c1pp.y + t * (c2pp.y - c1pp.y) }
      return {
        left: { type: 'C', cur: P, c1: c1p, c2: c1pp, end: B },
        right: { type: 'C', cur: B, c1: c2pp, c2: c3p, end: E },
      }
    }
    const c1 = seg.c1!
    const c1p = { x: P.x + t * (c1.x - P.x), y: P.y + t * (c1.y - P.y) }
    const c2p = { x: c1.x + t * (E.x - c1.x), y: c1.y + t * (E.y - c1.y) }
    const B = { x: c1p.x + t * (c2p.x - c1p.x), y: c1p.y + t * (c2p.y - c1p.y) }
    return { left: { type: 'Q', cur: P, c1: c1p, end: B }, right: { type: 'Q', cur: B, c1: c2p, end: E } }
  }
  const broken = segs[bestSeg]
  const { left: leftHalf, right: rightHalf } = split(broken, bestT)
  const Bcmd = rightHalf.cur // break point in command space

  // 4) Assemble one or two pieces, preserving command types. The `d` strings
  //    are emitted in ABSOLUTE scene coordinates (toScene directly, no
  //    translate by a bounding-box min). This is essential: Fabric computes the
  //    true path bounding box by sampling the actual curve, which can differ
  //    from the convex hull of the control points; anchoring by our own min
  //    therefore places the piece at the wrong spot. The caller positions the
  //    piece via `addCutPiece`, which locks the absolute-coordinate `d` onto
  //    the canvas using Fabric's own transform.
  const buildPiece = (segList: Seg[]): string | null => {
    if (segList.length === 0) return null
    let d = ''
    segList.forEach((seg, idx) => {
      if (idx === 0) { const s = toScene(seg.cur.x, seg.cur.y); d += `M ${s.x.toFixed(4)} ${s.y.toFixed(4)}` }
      if (seg.type === 'L' || seg.type === 'Z') { const e = toScene(seg.end.x, seg.end.y); d += ` L ${e.x.toFixed(4)} ${e.y.toFixed(4)}` }
      else if (seg.type === 'C') {
        const c1 = toScene(seg.c1!.x, seg.c1!.y), c2 = toScene(seg.c2!.x, seg.c2!.y), e = toScene(seg.end.x, seg.end.y)
        d += ` C ${c1.x.toFixed(4)} ${c1.y.toFixed(4)} ${c2.x.toFixed(4)} ${c2.y.toFixed(4)} ${e.x.toFixed(4)} ${e.y.toFixed(4)}`
      } else {
        const c1 = toScene(seg.c1!.x, seg.c1!.y), e = toScene(seg.end.x, seg.end.y)
        d += ` Q ${c1.x.toFixed(4)} ${c1.y.toFixed(4)} ${e.x.toFixed(4)} ${e.y.toFixed(4)}`
      }
    })
    return d
  }

  const pieces: string[] = []
  if (closed) {
    // Run around the loop from the break point, ending back on it (open path,
    // no Z) → first & last vertex coincide.
    const list: Seg[] = [rightHalf]
    for (let i = bestSeg + 1; i < segs.length; i++) list.push(segs[i])
    for (let i = 0; i < bestSeg; i++) list.push(segs[i])
    list.push(leftHalf)
    const r = buildPiece(list)
    if (r) pieces.push(r)
  } else {
    // Open path → two independent pieces (start→B, B→end).
    const a: Seg[] = []
    for (let i = 0; i < bestSeg; i++) a.push(segs[i])
    a.push(leftHalf)
    const b: Seg[] = [rightHalf]
    for (let i = bestSeg + 1; i < segs.length; i++) b.push(segs[i])
    const ra = buildPiece(a)
    if (ra) pieces.push(ra)
    const rb = buildPiece(b)
    if (rb) pieces.push(rb)
  }
  return { pieces, dist: bestDist, bp: toScene(Bcmd.x, Bcmd.y), segIndex: bestSeg, t: bestT }
}

// Return every on-curve ANCHOR point of a path (the M start, and the end of each
// L/C/Q segment) as an array of { x, y, vi } in SCENE coordinates. `vi` is a
// stable vertex index used by knifeBreakAtVertex and by snap detection. The Z
// segment closes back onto the M start, so its endpoint is NOT added again.
const knifeAnchorPts = (obj: any): { x: number; y: number; vi: number }[] => {
  const m = obj.calcTransformMatrix()
  const off = obj.pathOffset
  const toScene = (cx: number, cy: number) =>
    fabric.util.transformPoint({ x: cx - off.x, y: cy - off.y }, m)
  const pts: { x: number; y: number; vi: number }[] = []
  let vi = 0
  for (const c of obj.path as any[]) {
    const k = c[0]
    if (k === 'M') {
      const s = toScene(c[1], c[2])
      pts.push({ x: s.x, y: s.y, vi: 0 })
      vi = 1
    } else if (k === 'L') {
      const s = toScene(c[1], c[2])
      pts.push({ x: s.x, y: s.y, vi })
      vi++
    } else if (k === 'C') {
      const s = toScene(c[5], c[6])
      pts.push({ x: s.x, y: s.y, vi })
      vi++
    } else if (k === 'Q') {
      const s = toScene(c[3], c[4])
      pts.push({ x: s.x, y: s.y, vi })
      vi++
    }
  }
  // For a CLOSED path, the M point (key '0:1') and the final on-curve command's
  // endpoint are the SAME node — the loop's join. SVG's Z closes the loop back
  // to the M, so the closing edge already connects the last anchor to the M.
  // Drop the redundant trailing anchor so the join reads as ONE node (otherwise
  // the start and end show up as two coincident draggable points).
  if (pts.length >= 2) {
    const a0 = pts[0]
    const aN = pts[pts.length - 1]
    if (Math.hypot(a0.x - aN.x, a0.y - aN.y) < 1e-6) pts.pop()
  }
  return pts
}

// For a CLOSED path, the M point (key '0:1') and the final on-curve command's
// endpoint are the SAME node (the loop's join). Returns the two `${ci}:${pi}`
// keys, or null for open paths / malformed closures. Used by buildHandles and
// onHandleMove to treat the join as a single shared node with handles on both
// the incoming (last segment) and outgoing (first segment) sides.
const closedJoinKeys = (pathArr: (string | number)[][]): { m: string; end: string } | null => {
  const closed = pathArr.some((c) => c[0] === 'Z' || c[0] === 'z')
  if (!closed) return null
  let finalCi = -1
  for (let i = pathArr.length - 1; i >= 0; i--) {
    const k = pathArr[i][0]
    if (k === 'M' || k === 'L' || k === 'C' || k === 'Q') { finalCi = i; break }
  }
  if (finalCi < 0) return null
  const fcmd = pathArr[finalCi][0]
  const fpi = fcmd === 'C' ? 5 : fcmd === 'Q' ? 3 : 1
  // The M node and the final on-curve endpoint are only the SAME node when
  // their coordinates coincide — rounded rects and ellipses close by returning
  // the final segment exactly to the start point.  For shapes whose final
  // vertex is DISTINCT from M (regular polygon, star — both end with Z but at
  // different points) they are TWO separate anchors.  Reporting a shared join
  // there would make dragging one anchor silently move (and collapse) the
  // other, so only declare the join when the points truly coincide.
  const mX = (pathArr[0] as any[])[1] as number
  const mY = (pathArr[0] as any[])[2] as number
  const fX = (pathArr[finalCi] as any[])[fpi] as number
  const fY = (pathArr[finalCi] as any[])[fpi + 1] as number
  if (Math.hypot(fX - mX, fY - mY) >= 1e-6) return null
  return { m: '0:1', end: `${finalCi}:${fpi}` }
}

// Split a path EXACTLY at an existing on-curve anchor (vertex `vi`). Avoids the
// de Casteljau split used for arbitrary points, which degenerates at t=0/1.
//   - open path: an interior vertex (1..N-1) yields two pieces; endpoints (0 or
//     N) yield nothing (the path already ends there).
//   - closed path: any vertex (0..N) opens the loop at that vertex; the result
//     is one open path whose first and last vertices coincide.
// Returns the same shape as knifeBreakAt: { pieces, dist, bp } (dist/bp only used
// for preview parity).
const knifeBreakAtVertex = (
  obj: any, vi: number,
): { pieces: string[]; dist: number; bp: { x: number; y: number } } | null => {
  const m = obj.calcTransformMatrix()
  const off = obj.pathOffset
  const toScene = (cx: number, cy: number) =>
    fabric.util.transformPoint({ x: cx - off.x, y: cy - off.y }, m)
  interface Seg { type: 'L' | 'C' | 'Q' | 'Z'; cur: { x: number; y: number }; end: { x: number; y: number }; c1?: { x: number; y: number }; c2?: { x: number; y: number } }
  const body: Seg[] = []
  let cur: { x: number; y: number } | null = null
  let startPt: { x: number; y: number } | null = null
  let closed = false
  let zseg: Seg | null = null
  for (const c of obj.path as any[]) {
    const k = c[0]
    if (k === 'M') { cur = { x: c[1], y: c[2] }; startPt = { x: c[1], y: c[2] } }
    else if (k === 'L') { const e = { x: c[1], y: c[2] }; if (cur) body.push({ type: 'L', cur: { ...cur }, end: e }); cur = e }
    else if (k === 'C') { const e = { x: c[5], y: c[6] }; if (cur) body.push({ type: 'C', cur: { ...cur }, c1: { x: c[1], y: c[2] }, c2: { x: c[3], y: c[4] }, end: e }); cur = e }
    else if (k === 'Q') { const e = { x: c[3], y: c[4] }; if (cur) body.push({ type: 'Q', cur: { ...cur }, c1: { x: c[1], y: c[2] }, end: e }); cur = e }
    else if (k === 'Z' || k === 'z') { closed = true; if (cur && startPt) zseg = { type: 'Z', cur: { ...cur }, end: { ...startPt } }; cur = startPt }
  }
  const N = body.length
  const anchors = knifeAnchorPts(obj)
  const bpA = anchors.find((a) => a.vi === vi)
  if (!bpA) return null
  const build = (list: Seg[]): string | null => {
    if (list.length === 0) return null
    let d = ''
    list.forEach((seg, idx) => {
      if (idx === 0) { const s = toScene(seg.cur.x, seg.cur.y); d += `M ${s.x.toFixed(4)} ${s.y.toFixed(4)}` }
      if (seg.type === 'L' || seg.type === 'Z') { const e = toScene(seg.end.x, seg.end.y); d += ` L ${e.x.toFixed(4)} ${e.y.toFixed(4)}` }
      else if (seg.type === 'C') {
        const c1 = toScene(seg.c1!.x, seg.c1!.y), c2 = toScene(seg.c2!.x, seg.c2!.y), e = toScene(seg.end.x, seg.end.y)
        d += ` C ${c1.x.toFixed(4)} ${c1.y.toFixed(4)} ${c2.x.toFixed(4)} ${c2.y.toFixed(4)} ${e.x.toFixed(4)} ${e.y.toFixed(4)}`
      } else {
        const c1 = toScene(seg.c1!.x, seg.c1!.y), e = toScene(seg.end.x, seg.end.y)
        d += ` Q ${c1.x.toFixed(4)} ${c1.y.toFixed(4)} ${e.x.toFixed(4)} ${e.y.toFixed(4)}`
      }
    })
    return d
  }
  const pieces: string[] = []
  if (closed) {
    if (vi < 0 || vi > N) return null
    const list: Seg[] = [...body.slice(vi), ...(zseg ? [zseg] : []), ...body.slice(0, vi)]
    const piece = build(list)
    if (piece) pieces.push(piece)
  } else {
    if (vi <= 0 || vi >= N) return null
    const pa = build(body.slice(0, vi))
    if (pa) pieces.push(pa)
    const pb = build(body.slice(vi))
    if (pb) pieces.push(pb)
  }
  return { pieces, dist: 0, bp: { x: bpA.x, y: bpA.y } }
}

// Pen/curvature draft point. `in`/`out` are ABSOLUTE scene coordinates of the
// bezier control handles; omitted means a corner (straight) segment.
type PenPt = { x: number; y: number; in?: [number, number]; out?: [number, number] }
// Build an SVG path `d` from a list of draft points.
//  - mode 'pen': uses each point's explicit in/out handles (corner if absent).
//  - mode 'curvature': auto-computes smooth Catmull-Rom handles through points.
const buildPathD = (pts: PenPt[], closed: boolean, mode: 'pen' | 'curvature'): string => {
  if (pts.length === 0) return ''
  let d = `M ${pts[0].x} ${pts[0].y}`
  const n = pts.length
  const last = closed ? n : n - 1
  let handles: { in: [number, number]; out: [number, number] }[] | null = null
  if (mode === 'curvature') {
    handles = []
    const k = 0.34
    for (let i = 0; i < n; i++) {
      const prev = pts[Math.max(0, i - 1)]
      const next = pts[Math.min(n - 1, i + 1)]
      const cur = pts[i]
      const tx = ((next.x - prev.x) / 2) * k
      const ty = ((next.y - prev.y) / 2) * k
      handles.push({ out: [cur.x + tx, cur.y + ty], in: [cur.x - tx, cur.y - ty] })
    }
  }
  for (let i = 0; i < last; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % n]
    let seg: string
    if (mode === 'curvature' && handles) {
      const ha = handles[i]
      const hb = handles[(i + 1) % n]
      seg = `C ${ha.out[0]} ${ha.out[1]} ${hb.in[0]} ${hb.in[1]} ${b.x} ${b.y}`
    } else if (a.out && b.in) {
      seg = `C ${a.out[0]} ${a.out[1]} ${b.in[0]} ${b.in[1]} ${b.x} ${b.y}`
    } else {
      seg = `L ${b.x} ${b.y}`
    }
    d += ' ' + seg
  }
  if (closed) d += ' Z'
  return d
}
// Arc path from a center point to a dragged cursor (radius = drag distance,
// sweep angle = atan2 of the drag vector). Returns an SVG `d` string.
const arcPathD = (c: { x: number; y: number }, cur: { x: number; y: number }): string => {
  const r = Math.hypot(cur.x - c.x, cur.y - c.y)
  if (r < 1) return `M ${c.x} ${c.y} L ${c.x} ${c.y}`
  const ang = Math.atan2(cur.y - c.y, cur.x - c.x)
  const ex = c.x + r * Math.cos(ang)
  const ey = c.y + r * Math.sin(ang)
  // The arc is drawn clockwise (sweep-flag 1) from the east anchor (screen
  // angle 0) to `ang`. The swept angle is `ang` when positive, or `ang + 2π`
  // when negative (the cursor is above the center). A swept angle > π means a
  // large arc — e.g. an upper-right cursor (ang < 0, large negative) must sweep
  // the long way around (> 270°), which `ang > π` (always false for neg. ang)
  // got wrong.
  const sweep = ang > 0 ? ang : ang + 2 * Math.PI
  const large = sweep > Math.PI ? 1 : 0
  return `M ${c.x + r} ${c.y} A ${r} ${r} 0 ${large} 1 ${ex} ${ey}`
}

// Geometry-origin mode for absolute-coordinate paths (pen / line / arc / cut
// pieces). By default Fabric INCLUDES the centred stroke in the object's
// bounding box / centre, which pushes the object's (left, top) to the stroke
// edge (geometry top-left minus sw/2) and makes the selection box wrap the
// stroke. We exclude the stroke from the bounding-box / centre computation so
// the origin (and the selection box) reference the GEOMETRY top-left instead —
// which is what `left/top` should mean for a path. Rendering is unchanged: the
// stroke is still painted centred on the geometry; only the bookkeeping box is
// affected. worldOfVertex / knifeAnchorPts keep working because the geometry
// still maps 1:1 to world coordinates (the object centre equals pathOffset).
const _origGetTransformedDimensions = (Path.prototype as any)._getTransformedDimensions
;(Path.prototype as any)._getTransformedDimensions = function (opts: any) {
  const o = this as any
  if (o.geomBounds || o.__outwardStroke) {
    // Selection box hugs the GEOMETRY and ignores the stroke entirely.
    // geomBounds paths (pen / line / arc) and outward-stroke shapes (rect /
    // ellipse) both anchor left/top/width/height to the geometry; including
    // the stroke in the box made it drift with stroke width and float off the
    // shape whenever the stroke blends into the background. Rendering is
    // unchanged — only the bookkeeping box shrinks to the geometry.
    // strokeWidth: 0 → geometry-only dimensions (no stroke expansion).
    return _origGetTransformedDimensions.call(this, { ...(opts || {}), strokeWidth: 0 })
  }
  return _origGetTransformedDimensions.call(this, opts)
}

// Lock a path's origin to its geometry top-left corner. The path's `d`
// coordinates then map 1:1 to world coordinates (it renders exactly where its
// data says) and left/top / width / height describe the GEOMETRY, not the
// stroke. Gated by the `geomBounds` flag (serialized) so only
// absolute-coordinate paths opt in (relative-coordinate shapes such as rect /
// ellipse keep Fabric's default).
const applyGeomBounds = (p: Path): void => {
  ;(p as any).geomBounds = true
  p.set({ left: p.pathOffset.x - p.width / 2, top: p.pathOffset.y - p.height / 2 })
  // Disable object caching: Fabric sizes the cache bitmap from
  // `_getTransformedDimensions`, which (for geomBounds) excludes the centred
  // stroke. A cached bitmap sized to the bare geometry would clip the stroke
  // (and round line-caps) that extend sw/2 beyond the geometry. rect/ellipse/
  // arrow already disable caching for the same reason.
  p.set({ objectCaching: false } as Partial<FabricObject>)
  p.setCoords()
}

// Scan a raster image for its visible-pixel bounding box (alpha > 0). Exports
// often carry canvas-sized transparent padding, which made the Fabric bounding
// box — and therefore the selection border — float away from the picture.
// Returns null when the scan is impossible (CORS-tainted canvas) or the image
// is fully transparent.
const computeAlphaBBox = (img: HTMLImageElement): { x: number; y: number; w: number; h: number } | null => {
  const w = img.naturalWidth
  const h = img.naturalHeight
  if (!w || !h) return null
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(img, 0, 0)
  let data: Uint8ClampedArray
  try {
    data = ctx.getImageData(0, 0, w, h).data
  } catch {
    return null // tainted canvas (cross-origin without CORS) — skip trimming
  }
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < h; y++) {
    const row = y * w * 4
    for (let x = 0; x < w; x++) {
      if (data[row + x * 4 + 3] > 0) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0) return null
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
}

// Apply the alpha bounding box to a Fabric image via cropX/cropY/width/height
// so the object's box hugs the visible pixels. No-op for opaque images.
const trimTransparentMargin = (fabricImg: FabricImage, img: HTMLImageElement): void => {
  const bb = computeAlphaBBox(img)
  if (!bb) return
  if (bb.x > 0 || bb.y > 0 || bb.w !== img.naturalWidth || bb.h !== img.naturalHeight) {
    fabricImg.set({ cropX: bb.x, cropY: bb.y, width: bb.w, height: bb.h })
  }
}

// Build a Fabric Path.
//  - absolute-coordinate `d` (pen / line / arc / cut): the data already uses
//    scene coordinates. We lock the origin to the geometry top-left so the path
//    renders exactly where its coordinates say AND the object's left/top equals
//    the geometry top-left corner (no sw/2 stroke-edge offset).
//  - relative-coordinate `d` (rect / ellipse / arrow / polygon / star): the data
//    starts at (0,0); we just place the bbox-minimum at the requested target.
const spawnPath = (d: string, opts: Record<string, unknown> = {}): Path => {
  const targetLeft = opts.left as number | undefined
  const targetTop = opts.top as number | undefined
  const { left: _l, top: _t, ...rest } = opts as Record<string, unknown> & {
    left?: number
    top?: number
  }
  const p = new Path(d, { left: 0, top: 0, strokeUniform: true, ...(rest as object) })
  if (typeof targetLeft === 'number' && typeof targetTop === 'number') {
    // Relative-coordinate `d`: place the geometry at the requested target.
    p.set({ left: targetLeft, top: targetTop })
    p.setCoords()
  } else {
    // Absolute-coordinate `d`: origin = geometry top-left, data maps 1:1 to world.
    applyGeomBounds(p)
  }
  return p
}

// Place a path whose `d` is expressed in ABSOLUTE scene coordinates so it
// renders exactly where its coordinates say, independent of Fabric's internal
// bounding-box / pathOffset bookkeeping. This is required by the cut tool: its
// pieces (knifeBreakAt / knifeBreakAtVertex) are emitted in scene coordinates,
// and anchoring by our own min would misplace them (Fabric derives the true
// bbox by sampling the curve, which can differ from the control-point hull).
// Lock the origin to the geometry top-left so the piece renders where its
// coordinates say and its left/top references the geometry (not the stroke).
const addCutPiece = (d: string, opts: Record<string, unknown> = {}): Path => {
  const { left: _l, top: _t, ...rest } = opts
  const p = new Path(d, { left: 0, top: 0, strokeUniform: true, ...(rest as object) })
  applyGeomBounds(p)
  return p
}

// Outward-stroke rendering for rect/ellipse: draw the stroke fully OUTSIDE the
// geometry (content box) so the fill stays put when the stroke is thickened.
// Fabric's native stroke is centred, which pushes the geometry inward by half
// the stroke. Here we clip to everything OUTSIDE the shape, then stroke the
// path with `lineWidth = 2 * strokeWidth` (centred) — the clip keeps only the
// outer half, giving a perfect outward stroke that preserves rounded corners
// and every other bit of path geometry (unlike a non-uniform scale of the path,
// which distorts/flattens the corners).
// Bake a geometric scale (fx, fy) directly into the path commands so the
// object's `width`/`height` reflect the new size while `scaleX`/`scaleY` stay
// at 1. Used for arrows so W/H = start→end distance instead of a zoom factor.
// (Rect/ellipse keep the scale-based path because their outward-stroke render
// compensates by `scaleX`, and baking would change the on-screen stroke weight.)
const scalePathGeometry = (o: any, fx: number, fy: number) => {
  const lx = o.pathOffset.x
  const ly = o.pathOffset.y
  // `_setPath` below recomputes left/top from the NEW path bbox (it anchors the
  // geometry at `pathOffset - size/2`), which would TELEPORT the object. For
  // GEOMETRY_SHAPES the path data is relative (top-left anchored) and the
  // geometry is scaled around `pathOffset`, so the world centre is unchanged —
  // we just need to restore the prior left/top so it renders where it was.
  const keepLeft = o.left
  const keepTop = o.top
  const newPath = (o.path as any[]).map((c: any) => {
    const nc: any[] = [c[0]]
    const put = (i: number) => {
      nc[i] = ((c[i] as number) - lx) * fx + lx
      nc[i + 1] = ((c[i + 1] as number) - ly) * fy + ly
    }
    if (c[0] === 'M' || c[0] === 'L') put(1)
    else if (c[0] === 'C') { put(1); put(3); put(5) }
    else if (c[0] === 'Q') { put(1); put(3) }
    return nc
  })
  ;(o as any)._setPath(newPath, true)
  o.set({ scaleX: 1, scaleY: 1 })
  o.set({ left: keepLeft, top: keepTop })
}

const _origPathRender = Path.prototype._render

// Build a Path2D of the object's path commands in local (pathOffset-corrected)
// space, so it lines up exactly with what Fabric renders via _renderPathCommands.
const buildShapePath2D = (o: any): Path2D => {
  const l = -o.pathOffset.x
  const t = -o.pathOffset.y
  const p = new Path2D()
  for (const c of o.path) {
    switch (c[0]) {
      case 'L': p.lineTo((c[1] as number) + l, (c[2] as number) + t); break
      case 'M': p.moveTo((c[1] as number) + l, (c[2] as number) + t); break
      case 'C': p.bezierCurveTo((c[1] as number) + l, (c[2] as number) + t, (c[3] as number) + l, (c[4] as number) + t, (c[5] as number) + l, (c[6] as number) + t); break
      case 'Q': p.quadraticCurveTo((c[1] as number) + l, (c[2] as number) + t, (c[3] as number) + l, (c[4] as number) + t); break
      case 'Z': p.closePath(); break
    }
  }
  return p
}

// Arrowhead variants available on line/arrow strokes.
const ARROW_TYPES = ['triangle', 'triangleOpen', 'stealth', 'diamond', 'circle', 'circleOpen', 'reverseV', 'sharp'] as const

// Return the endpoint {x,y} that a path command moves the pen TO (in
// path-local coordinates, before pathOffset). Returns null for 'Z'.
const cmdEndPt = (cmd: any, lx: number, ly: number): { x: number; y: number } | null => {
  const c = cmd[0]
  if (c === 'Z' || c === 'z') return null
  if (c === 'C') return { x: (cmd[5] as number) + lx, y: (cmd[6] as number) + ly }
  if (c === 'Q') return { x: (cmd[3] as number) + lx, y: (cmd[4] as number) + ly }
  // M, L, T, S (use c[1], c[2])
  return { x: (cmd[1] as number) + lx, y: (cmd[2] as number) + ly }
}

// Extract the start point, end point (last coordinate-bearing command, skipping
// a trailing Z), and the tangent angles at both ends. Uses Bezier control points
// for C/Q commands (real curve tangent), not segment-to-segment chord direction.
const pathArrowInfo = (o: any) => {
  const path = o.path
  if (!Array.isArray(path) || path.length < 2) return null
  const lx = -o.pathOffset.x
  const ly = -o.pathOffset.y

  // Start point = first command endpoint (M).
  const p0 = cmdEndPt(path[0], lx, ly)
  if (!p0) return null

  // Find the last coordinate-bearing command (skip trailing Z).
  let lastIdx = path.length - 1
  while (lastIdx > 0 && !cmdEndPt(path[lastIdx], lx, ly)) lastIdx--
  const p1 = cmdEndPt(path[lastIdx], lx, ly)
  if (!p1 || lastIdx === 0) return null

  // --- Start tangent ---
  // Look at the first non-M command. If it's a curve, use its control point;
  // otherwise use the chord to the next coordinate point.
  const firstCmd = path[1]
  const fc = firstCmd?.[0]
  let startAng: number
  if (fc === 'C') {
    // C [cp1x,cp1y, cp2x,cp2y, endx,endy] — tangent at start = start → cp1
    startAng = Math.atan2((firstCmd[2] as number) + ly - p0.y, (firstCmd[1] as number) + lx - p0.x)
  } else if (fc === 'Q') {
    // Q [cpx,cpy, endx,endy] — tangent at start = start → cp
    startAng = Math.atan2((firstCmd[2] as number) + ly - p0.y, (firstCmd[1] as number) + lx - p0.x)
  } else {
    // L/M/other — fall back to chord direction
    const nextPt = cmdEndPt(firstCmd, lx, ly) || p1
    startAng = Math.atan2(nextPt.y - p0.y, nextPt.x - p0.x)
  }

  // --- End tangent ---
  // For the last coordinate command: if it's a curve use its outgoing
  // control point, otherwise use the chord from the previous point.
  const lastCmd = path[lastIdx]
  const lc = lastCmd[0]
  let endAng: number
  if (lc === 'C') {
    // C [cp1x,cp1y, cp2x,cp2y, endx,endy] — tangent at end = cp2 → end
    endAng = Math.atan2(
      (lastCmd[6] as number) - (lastCmd[4] as number),
      (lastCmd[5] as number) - (lastCmd[3] as number),
    )
  } else if (lc === 'Q') {
    // Q [cpx,cpy, endx,endy] — tangent at end = cp → end
    endAng = Math.atan2(
      (lastCmd[4] as number) - (lastCmd[2] as number),
      (lastCmd[3] as number) - (lastCmd[1] as number),
    )
  } else {
    // L/M — chord from previous coordinate point
    let prevIdx = lastIdx - 1
    while (prevIdx >= 0 && !cmdEndPt(path[prevIdx], lx, ly)) prevIdx--
    const pPrev = prevIdx >= 0 ? cmdEndPt(path[prevIdx], lx, ly)! : p0
    endAng = Math.atan2(p1.y - pPrev.y, p1.x - pPrev.x)
  }

  const closed = lastIdx < path.length - 1

  // For outward strokes (rect/ellipse/polygon/star) the visible stroke lives on
  // the OUTER half of the centreline, so its visual centre sits `sw/2` OUTSIDE
  // the centreline. Arrowheads are otherwise drawn on the centreline, which
  // makes them look shifted inward by `sw/2`. Shift each head outward along the
  // outward normal (away from the shape's centroid) so it lands on the visual
  // centre of the stroke.
  let startShift = { x: 0, y: 0 }
  let endShift = { x: 0, y: 0 }
  if (o.__outwardStroke) {
    const sw = o.strokeWidth || 1
    let cx = 0, cy = 0, n = 0
    for (const c of path) {
      const e = cmdEndPt(c, lx, ly)
      if (e) { cx += e.x; cy += e.y; n++ }
    }
    if (n > 0) {
      cx /= n; cy /= n
      // local offset so that, after the object scale, it equals sw/2 on screen
      const off = (sw / 2) / (Math.abs(o.scaleX) || 1)
      const nrm = (pt: { x: number; y: number }) => {
        const dx = pt.x - cx, dy = pt.y - cy
        const len = Math.hypot(dx, dy) || 1
        return { x: (dx / len) * off, y: (dy / len) * off }
      }
      endShift = nrm(p1)
      startShift = nrm(p0)
    }
  }

  return { p0, p1, startAng, endAng, lastIdx, closed, lx, ly, startShift, endShift }
}

// Draw one arrowhead at the local origin, pointing along +x, with total length
// `size` (already compensated for object scale) and colour `color`.
const drawArrowhead = (ctx: CanvasRenderingContext2D, size: number, type: string, color: string, sw: number) => {
  const hl = size
  const hw = size * 0.7
  const fillIt = () => { ctx.fillStyle = color; ctx.fill() }
  const strokeIt = (lw: number) => {
    ctx.strokeStyle = color
    ctx.lineWidth = lw
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.stroke()
  }
  ctx.beginPath()
  switch (type) {
    case 'triangleOpen':
      ctx.moveTo(-hl, -hw / 2); ctx.lineTo(0, 0); ctx.lineTo(-hl, hw / 2); strokeIt(sw); break
    case 'stealth':
      ctx.moveTo(0, 0); ctx.lineTo(-hl, -hw / 2); ctx.lineTo(-hl * 0.55, 0); ctx.lineTo(-hl, hw / 2); ctx.closePath(); fillIt(); break
    case 'diamond':
      ctx.moveTo(0, 0); ctx.lineTo(-hl * 0.55, -hw / 2); ctx.lineTo(-hl, 0); ctx.lineTo(-hl * 0.55, hw / 2); ctx.closePath(); fillIt(); break
    case 'circle':
      ctx.arc(-hl * 0.5, 0, hl * 0.5, 0, Math.PI * 2); fillIt(); break
    case 'circleOpen':
      ctx.arc(-hl * 0.5, 0, hl * 0.5, 0, Math.PI * 2); strokeIt(sw); break
    case 'reverseV':
      // ">" shape spanning the full 0..-hl: the tip points back INTO the shaft
      // (at -hl, exactly where the trimmed shaft ends, so there is no gap), the
      // opening faces the line end (0) — the mirror of `triangleOpen` ("<").
      ctx.moveTo(0, -hw / 2); ctx.lineTo(-hl, 0); ctx.lineTo(0, hw / 2); strokeIt(sw); break
    case 'sharp': {
      const w2 = hw * 0.45
      ctx.moveTo(0, 0); ctx.lineTo(-hl, -w2); ctx.lineTo(-hl, w2); ctx.closePath(); fillIt(); break
    }
    case 'triangle':
    default:
      ctx.moveTo(0, 0); ctx.lineTo(-hl, -hw / 2); ctx.lineTo(-hl, hw / 2); ctx.closePath(); fillIt(); break
  }
}

// "Open" arrowhead variants are stroked (hollow) rather than filled.
// NOTE: the shaft is always stroked BEFORE the head, so trimming is decided
// per-type in buildShaftPath2D (see the trimFrac table there) rather than by
// open/filled alone — e.g. filled `triangle`/`sharp` still need a full-length
// trim because their base is wide enough to cover the shaft's butt-cap, while
// `triangleOpen` (hollow) deliberately keeps the line running to the tip.
const OPEN_ARROW_TYPES = new Set(['triangleOpen', 'circleOpen', 'reverseV'])
const isOpenArrow = (t: string | undefined): boolean => OPEN_ARROW_TYPES.has(t || 'triangle')

// Effective arrowhead length in path-coordinate units (before object-scale
// compensation). The head is coupled to the stroke width so heads grow / shrink
// with the line weight: at the default arrow stroke width (2px) the rendered
// length equals the per-end setting; thicker lines get
// proportionally larger heads, thinner lines smaller ones.
const arrowRenderSize = (o: any, which: 'start' | 'end' = 'end'): number => {
  const sx = Math.abs(o.scaleX) || 1
  const sw = o.strokeWidth || 1
  const base = which === 'start'
    ? ((o.startArrowSize as number) ?? 0)
    : ((o.endArrowSize as number) ?? 0)
  return (base * sw) / (2 * sx)
}

// Draw start/end arrowheads for any path (called from _render). Correctly
// handles M/L/C/Q/Z commands: the "end" is the last coordinate-bearing
// command (skipping trailing Z), and each end uses its own tangent angle.
// When `endAngTrimmed`/`startAngTrimmed` are provided (from buildShaftPath2D),
// they replace the original-path tangents so the arrowhead rotates to match
// the actual shaft direction after trimming — critical for curved paths.
// `endPt`/`startPt` (only provided for CLOSED paths with arrows) anchor the
// head at the trimmed shaft endpoint instead of the original p0/p1, so the head
// and the broken loop meet exactly on curved closed shapes.
const drawArrowheads = (o: any, ctx: CanvasRenderingContext2D, endPt?: { x: number; y: number }, startPt?: { x: number; y: number }) => {
  const info = pathArrowInfo(o)
  if (!info) return
  const { p0, p1, startAng, endAng, startShift, endShift } = info
  const sx = Math.abs(o.scaleX) || 1
  const swLine = (o.strokeWidth || 0) / sx
  const color = (o.stroke as string) || '#f59e0b'
  const type = (o.arrowType as string) || 'triangle'
  // Arrow geometry (user spec 2026-07-31): the arrow TIP sits at the true path
  // endpoint (p1 / p0) and the MIDPOINT of the arrow's base (the starting end)
  // sits at the trimmed shaft endpoint (endPt / startPt). The arrow axis is
  // therefore the CHORD (trimmed endpoint → true endpoint), NOT a separately
  // computed curve tangent. This guarantees the head fills the trimmed gap and
  // its axis coincides with the shaft at the cut. Falls back to the raw
  // endpoint tangent when the trimmed point is unavailable (degenerate case).
  const endDir = endPt ? Math.atan2(p1.y - endPt.y, p1.x - endPt.x) : endAng
  const startDir = startPt ? Math.atan2(p0.y - startPt.y, p0.x - startPt.x) : startAng
  if ((o.endArrowSize as number) > 0) {
    const size = arrowRenderSize(o, 'end') // scales with stroke width
    // Anchor the arrow TIP at the true path endpoint p1. The shaft is trimmed
    // back by the head length to endPt, so the head body extends from p1 back
    // to endPt — tip coincides with the path end, base-centre at endPt.
    const anchor = p1
    ctx.save(); ctx.translate(anchor.x + endShift.x, anchor.y + endShift.y); ctx.rotate(endDir); drawArrowhead(ctx, size, type, color, swLine); ctx.restore()
  }
  // Start head uses the same chord rule: tip at p0, base-centre at startPt.
  // (No +Math.PI — the chord p0-startPt already encodes the correct direction.)
  if ((o.startArrowSize as number) > 0) {
    const size = arrowRenderSize(o, 'start') // scales with stroke width
    const anchor = p0
    ctx.save(); ctx.translate(anchor.x + startShift.x, anchor.y + startShift.y); ctx.rotate(startDir); drawArrowhead(ctx, size, type, color, swLine); ctx.restore()
  }
}

// ---- De Casteljau subdivision helpers ----
// Subdivide a cubic Bezier at parameter t.
// Returns {left: [P0..P0123]} (sub-curve [0,t]) and {right: [P0123..P3]} ([t,1]).
const subdivideCubic = (
  t: number,
  P0: { x: number; y: number },
  P1: { x: number; y: number },
  P2: { x: number; y: number },
  P3: { x: number; y: number },
) => {
  const l = (a: number, b: number) => a + (b - a) * t
  const pt = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: l(a.x, b.x), y: l(a.y, b.y) })
  const P01 = pt(P0, P1), P12 = pt(P1, P2), P23 = pt(P2, P3)
  const P012 = pt(P01, P12), P123 = pt(P12, P23)
  const P0123 = pt(P012, P123)
  return {
    left: [P0, P01, P012, P0123] as const,
    right: [P0123, P123, P23, P3] as const,
  }
}

// Subdivide a quadratic Bezier at parameter t.
const subdivideQuad = (
  t: number,
  P0: { x: number; y: number },
  P1: { x: number; y: number },
  P2: { x: number; y: number },
) => {
  const l = (a: number, b: number) => a + (b - a) * t
  const pt = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: l(a.x, b.x), y: l(a.y, b.y) })
  const P01 = pt(P0, P1), P12 = pt(P1, P2)
  const P012 = pt(P01, P12)
  return {
    left: [P0, P01, P012] as const,
    right: [P012, P12, P2] as const,
  }
}

// Point on a cubic / quadratic Bezier at parameter t.
const cubicPt = (P0: any, P1: any, P2: any, P3: any, t: number) => {
  const mt = 1 - t
  return {
    x: mt * mt * mt * P0.x + 3 * mt * mt * t * P1.x + 3 * mt * t * t * P2.x + t * t * t * P3.x,
    y: mt * mt * mt * P0.y + 3 * mt * mt * t * P1.y + 3 * mt * t * t * P2.y + t * t * t * P3.y,
  }
}
const quadPt = (P0: any, P1: any, P2: any, t: number) => {
  const mt = 1 - t
  return {
    x: mt * mt * P0.x + 2 * mt * t * P1.x + t * t * P2.x,
    y: mt * mt * P0.y + 2 * mt * t * P1.y + t * t * P2.y,
  }
}

// Return the de Casteljau split parameter t so that the arc length of the
// curve between `t` and the END (fromEnd=true) or between the START and `t`
// (fromEnd=false) equals `target`. Uses a dense arc-length table + binary
// search, which is exact regardless of how sharply the curve bends — unlike
// the first-order `target / (3*|end tangent|)` approximation that over-trims
// (and leaves a visible gap) on curved ends.
const paramForArcLen = (
  sample: (t: number) => { x: number; y: number },
  target: number,
  fromEnd: boolean,
): number => {
  const N = 96
  const pts: { x: number; y: number }[] = []
  for (let i = 0; i <= N; i++) pts.push(sample(i / N))
  const cum: number[] = [0]
  let total = 0
  for (let i = 1; i <= N; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    cum.push(total)
  }
  if (target <= 0) return fromEnd ? 1 : 0
  if (target >= total) return fromEnd ? 0.0001 : 0.999
  const want = fromEnd ? total - target : target
  let lo = 0
  let hi = N
  while (lo < hi) {
    const m = (lo + hi) >> 1
    if (cum[m] < want) lo = m + 1
    else hi = m
  }
  const i = lo
  const c0 = cum[i - 1]
  const c1v = cum[i]
  const frac = c1v > c0 ? (want - c0) / (c1v - c0) : 0
  return (i - 1 + frac) / N
}

// Build a trimmed Path2D for the shaft. For C/Q curves, uses de Casteljau
// subdivision to extract the exact sub-curve (instead of just translating the
// endpoint, which distorts the Bezier shape and creates visible thickness
// / direction mismatches near the arrowhead).
const buildShaftPath2D = (o: any): { path: Path2D; endAngTrimmed?: number; startAngTrimmed?: number; endPt?: { x: number; y: number }; startPt?: { x: number; y: number } } | null => {
  const info = pathArrowInfo(o)
  if (!info) return null
  const { p0, p1, startAng, endAng, lastIdx, lx, ly, closed } = info
  const path = o.path
  const sx = Math.abs(o.scaleX) || 1
  const type = (o.arrowType as string) || 'triangle'
  // Shaft trimming rule.
  // • HOLLOW/OPEN heads whose OPENING faces the line end and whose body reaches
  //   BACK into the shaft by the full arrow length (tip at -hl): `reverseV`
  //   (">") and `circleOpen` ("○"). If the shaft is only trimmed by `sw`, the
  //   line crosses straight through the hollow shape, so these must be trimmed
  //   back to the (far) tip = the full arrow length — regardless of open/closed.
  // • CLOSED paths (ellipse / circle / rect) with ANY arrowhead: per the user's
  //   explicit direction "裁剪应该裁剪箭头的长度", the shaft must be trimmed
  //   back by the FULL arrow length (not just `sw`), so the (now broken) loop
  //   ends exactly at the head base and the head/shaft connect cleanly on curved
  //   closed shapes.
  // • Everything else (open-path filled heads) → only `sw` is trimmed.
  const needsTrim = true
  const swPath = (o.strokeWidth || 1) / (Math.abs(o.scaleX) || 1)
  const hasArrows = (o.endArrowSize as number) > 0 || (o.startArrowSize as number) > 0
  // Per-arrowhead shaft-trim FRACTION of the head length (hl = arrowRenderSize).
  // The shaft is stroked BEFORE the head, so any shaft that extends past where
  // the head covers it shows through. We therefore pull the shaft back far
  // enough that its (perpendicular) butt-cap lies inside the solid head:
  //   1     → trim by the FULL head length. The shaft ends at the head's far
  //           base, fully hidden behind solid triangular heads (triangle,
  //           sharp) and behind hollow heads whose body spans the whole length
  //           (reverseV ">", circleOpen "○") where a short trim would let the
  //           line cross the hollow shape.
  //   0.55  → stealth ("燕尾") has a V-notch cut 0.55·hl back from the tip; stop
  //           the shaft exactly at the notch so it doesn't run through the open
  //           V and show past the head.
  //   0     → fall back to `swPath` (line width only) for heads that taper to a
  //           point at the cut (diamond, circle) or are hollow (triangleOpen
  //           "<"), where the line running to the tip is the intended look.
  let trimFrac: number
  if (type === 'triangle' || type === 'sharp' || type === 'reverseV' || type === 'circleOpen') {
    trimFrac = 1
  } else if (type === 'stealth') {
    trimFrac = 0.55
  } else if (closed && hasArrows) {
    // Closed shapes always trim by the full arrow length so the (now broken)
    // loop meets the head base cleanly (per user 2026-07-31); triangleOpen is
    // the lone exception — keep it at line-width trim.
    trimFrac = type === 'triangleOpen' ? 0 : 1
  } else {
    trimFrac = 0
  }
  const trimEnd = trimFrac > 0 ? arrowRenderSize(o, 'end') * trimFrac : swPath
  const trimStart = trimFrac > 0 ? arrowRenderSize(o, 'start') * trimFrac : swPath
  const hlE = (o.endArrowSize as number) > 0 && needsTrim ? trimEnd : 0
  const hlS = (o.startArrowSize as number) > 0 && needsTrim ? trimStart : 0
  const singleCmd = lastIdx === 1

  // Tangent angles at the TRIMMED endpoints (computed from subdivided control
  // points). These replace the original path's endpoint tangents so that
  // arrowheads rotate to match the actual shaft direction after trimming —
  // critical for highly curved paths where the tangent changes rapidly.
  let endAngTrimmed: number | undefined
  let startAngTrimmed: number | undefined
  // Trimmed shaft endpoints (same coordinate space as p0/p1). For CLOSED paths
  // with an arrowhead these are returned so the head anchors exactly where the
  // (now broken) loop ends; for open paths they are intentionally NOT returned
  // (caller falls back to p0/p1) to preserve the existing open-path behaviour.
  let endPt: { x: number; y: number } | undefined
  let startPt: { x: number; y: number } | undefined

  // For CLOSED paths with NO arrowhead, keep the loop COMPLETE (the head would
  // simply sit on the continuous stroke). When an arrowhead IS present we trim
  // the loop by the arrow length at the junction (below) and drop the closing Z,
  // so the shaft ends exactly where the head is anchored — the same model as
  // open paths. This fixes the rotation (tangent computed at the trimmed point)
  // and the head/shaft connection on curved closed shapes.
  if (closed && !hasArrows) {
    const p = new Path2D()
    for (const c of path) {
      const cmd = c[0]
      switch (cmd) {
        case 'M': p.moveTo((c[1] as number) + lx, (c[2] as number) + ly); break
        case 'L': p.lineTo((c[1] as number) + lx, (c[2] as number) + ly); break
        case 'C': p.bezierCurveTo((c[1] as number) + lx, (c[2] as number) + ly, (c[3] as number) + lx, (c[4] as number) + ly, (c[5] as number) + lx, (c[6] as number) + ly); break
        case 'Q': p.quadraticCurveTo((c[1] as number) + lx, (c[2] as number) + ly, (c[3] as number) + lx, (c[4] as number) + ly); break
        case 'Z': p.closePath(); break
      }
    }
    return { path: p }
  }

  // Work on a deep copy so we can mutate individual commands.
  const modPath = path.map((c: any) => [...c])

  // ---- End trim (last coordinate command) ----
  if (hlE > 0) {
    const c = modPath[lastIdx]
    const cmd = c[0]
    if (cmd === 'C') {
      let prevIdx = lastIdx - 1
      while (prevIdx >= 0 && !cmdEndPt(path[prevIdx], lx, ly)) prevIdx--
      const prevPt = prevIdx >= 0 ? cmdEndPt(path[prevIdx], lx, ly)! : p0
      const c1 = { x: (c[1] as number) + lx, y: (c[2] as number) + ly }
      const P2 = { x: (c[3] as number) + lx, y: (c[4] as number) + ly }
      const P3 = { x: (c[5] as number) + lx, y: (c[6] as number) + ly }
      // Exact arc-length trim (instead of the 1st-order `hlE/(3*|end tangent|)`
      // approximation) — the approximation over-trims sharply curving ends and
      // leaves a visible gap between the shaft and the arrowhead root.
      const t = paramForArcLen((tt) => cubicPt(prevPt, c1, P2, P3, tt), hlE, true)
      const sub = subdivideCubic(t, prevPt, c1, P2, P3)
      c[1] = sub.left[1].x - lx; c[2] = sub.left[1].y - ly
      c[3] = sub.left[2].x - lx; c[4] = sub.left[2].y - ly
      c[5] = sub.left[3].x - lx; c[6] = sub.left[3].y - ly
      // Tangent at trimmed endpoint = last control point → endpoint of left half
      endAngTrimmed = Math.atan2(sub.left[3].y - sub.left[2].y, sub.left[3].x - sub.left[2].x)
      endPt = sub.left[3]
    } else if (cmd === 'Q') {
      let prevIdx = lastIdx - 1
      while (prevIdx >= 0 && !cmdEndPt(path[prevIdx], lx, ly)) prevIdx--
      const prevPt = prevIdx >= 0 ? cmdEndPt(path[prevIdx], lx, ly)! : p0
      const P1 = { x: (c[1] as number) + lx, y: (c[2] as number) + ly }
      const P2 = { x: (c[3] as number) + lx, y: (c[4] as number) + ly }
      const t = paramForArcLen((tt) => quadPt(prevPt, P1, P2, tt), hlE, true)
      const sub = subdivideQuad(t, prevPt, P1, P2)
      c[1] = sub.left[1].x - lx; c[2] = sub.left[1].y - ly
      c[3] = sub.left[2].x - lx; c[4] = sub.left[2].y - ly
      // Tangent at trimmed endpoint = control point → endpoint of left half
      endAngTrimmed = Math.atan2(sub.left[2].y - sub.left[1].y, sub.left[2].x - sub.left[1].x)
      endPt = sub.left[2]
    } else {
      // L — simple linear trim
      c[1] = p1.x - Math.cos(endAng) * hlE - lx
      c[2] = p1.y - Math.sin(endAng) * hlE - ly
      endPt = { x: p1.x - Math.cos(endAng) * hlE, y: p1.y - Math.sin(endAng) * hlE }
    }
  }

  // ---- Start trim (first coordinate command) ----
  if (hlS > 0 && lastIdx >= 1) {
    // When the first and last command are the same (single C/Q curve with
    // arrows on both ends), we must do a compound subdivision: first trim
    // the end from the original, then trim the start from the result.
    // Otherwise the end trim distorts the curve before the start trim runs.
    if (singleCmd && hlE > 0) {
      const origC = path[1]
      const cmd = origC[0]
      const mx = (path[0][1] as number) + lx
      const my = (path[0][2] as number) + ly
      if (cmd === 'C') {
        const P0 = { x: mx, y: my }
        const P1 = { x: (origC[1] as number) + lx, y: (origC[2] as number) + ly }
        const P2 = { x: (origC[3] as number) + lx, y: (origC[4] as number) + ly }
        const P3 = { x: (origC[5] as number) + lx, y: (origC[6] as number) + ly }
        // Step 1: trim end from original (exact arc-length)
        const subE = subdivideCubic(paramForArcLen((tt) => cubicPt(P0, P1, P2, P3, tt), hlE, true), P0, P1, P2, P3)
        // Step 2: trim start from the end-trimmed left half (exact arc-length)
        const L = subE.left
        const subBoth = subdivideCubic(paramForArcLen((tt) => cubicPt(L[0], L[1], L[2], L[3], tt), hlS, false), L[0], L[1], L[2], L[3])
        modPath[0][1] = subBoth.right[0].x - lx
        modPath[0][2] = subBoth.right[0].y - ly
        const R = subBoth.right
        modPath[1] = ['C', R[1].x - lx, R[1].y - ly, R[2].x - lx, R[2].y - ly, R[3].x - lx, R[3].y - ly]
        // Tangents from the doubly-subdivided control points
        endAngTrimmed = Math.atan2(L[3].y - L[2].y, L[3].x - L[2].x)
        startAngTrimmed = Math.atan2(R[1].y - R[0].y, R[1].x - R[0].x)
        startPt = subBoth.right[0]
      } else if (cmd === 'Q') {
        const P0 = { x: mx, y: my }
        const P1 = { x: (origC[1] as number) + lx, y: (origC[2] as number) + ly }
        const P2 = { x: (origC[3] as number) + lx, y: (origC[4] as number) + ly }
        const subE = subdivideQuad(paramForArcLen((tt) => quadPt(P0, P1, P2, tt), hlE, true), P0, P1, P2)
        const L = subE.left
        const subBoth = subdivideQuad(paramForArcLen((tt) => quadPt(L[0], L[1], L[2], tt), hlS, false), L[0], L[1], L[2])
        modPath[0][1] = subBoth.right[0].x - lx
        modPath[0][2] = subBoth.right[0].y - ly
        modPath[1] = ['Q', subBoth.right[1].x - lx, subBoth.right[1].y - ly, subBoth.right[2].x - lx, subBoth.right[2].y - ly]
        endAngTrimmed = Math.atan2(L[2].y - L[1].y, L[2].x - L[1].x)
        startAngTrimmed = Math.atan2(subBoth.right[1].y - subBoth.right[0].y, subBoth.right[1].x - subBoth.right[0].x)
        startPt = subBoth.right[0]
      }
      // else L — handled by end trim + default M trim below
    } else {
      // Multi-command: start and end commands are independent.
      const c = modPath[1]
      const cmd = c[0]
      const mx = (modPath[0][1] as number) + lx
      const my = (modPath[0][2] as number) + ly
      if (cmd === 'C') {
        const P1 = { x: (c[1] as number) + lx, y: (c[2] as number) + ly }
        const P2 = { x: (c[3] as number) + lx, y: (c[4] as number) + ly }
        const P3 = { x: (c[5] as number) + lx, y: (c[6] as number) + ly }
        const sub = subdivideCubic(paramForArcLen((tt) => cubicPt({ x: mx, y: my }, P1, P2, P3, tt), hlS, false),
          { x: mx, y: my }, P1, P2, P3)
        modPath[0][1] = sub.right[0].x - lx; modPath[0][2] = sub.right[0].y - ly
        c[1] = sub.right[1].x - lx; c[2] = sub.right[1].y - ly
        c[3] = sub.right[2].x - lx; c[4] = sub.right[2].y - ly
        c[5] = sub.right[3].x - lx; c[6] = sub.right[3].y - ly
        // Tangent at trimmed start point = start → first control point of right half
        startAngTrimmed = Math.atan2(sub.right[1].y - sub.right[0].y, sub.right[1].x - sub.right[0].x)
        startPt = sub.right[0]
      } else if (cmd === 'Q') {
        const P1 = { x: (c[1] as number) + lx, y: (c[2] as number) + ly }
        const P2 = { x: (c[3] as number) + lx, y: (c[4] as number) + ly }
        const sub = subdivideQuad(paramForArcLen((tt) => quadPt({ x: mx, y: my }, P1, P2, tt), hlS, false),
          { x: mx, y: my }, P1, P2)
        modPath[0][1] = sub.right[0].x - lx; modPath[0][2] = sub.right[0].y - ly
        c[1] = sub.right[1].x - lx; c[2] = sub.right[1].y - ly
        c[3] = sub.right[2].x - lx; c[4] = sub.right[2].y - ly
        startAngTrimmed = Math.atan2(sub.right[1].y - sub.right[0].y, sub.right[1].x - sub.right[0].x)
        startPt = sub.right[0]
      } else {
        // L — simple linear trim
        modPath[0][1] = p0.x + Math.cos(startAng) * hlS - lx
        modPath[0][2] = p0.y + Math.sin(startAng) * hlS - ly
        startPt = { x: p0.x + Math.cos(startAng) * hlS, y: p0.y + Math.sin(startAng) * hlS }
      }
    }
  }

  // Build Path2D from the modified path array.
  const p = new Path2D()
  for (const c of modPath) {
    const cmd = c[0]
    switch (cmd) {
      case 'M': p.moveTo((c[1] as number) + lx, (c[2] as number) + ly); break
      case 'L': p.lineTo((c[1] as number) + lx, (c[2] as number) + ly); break
      case 'C': p.bezierCurveTo(
        (c[1] as number) + lx, (c[2] as number) + ly,
        (c[3] as number) + lx, (c[4] as number) + ly,
        (c[5] as number) + lx, (c[6] as number) + ly,
      ); break
      case 'Q': p.quadraticCurveTo(
        (c[1] as number) + lx, (c[2] as number) + ly,
        (c[3] as number) + lx, (c[4] as number) + ly,
      ); break
      case 'Z': if (!(closed && hasArrows)) p.closePath(); break
    }
  }
  const result: { path: Path2D; endAngTrimmed?: number; startAngTrimmed?: number; endPt?: { x: number; y: number }; startPt?: { x: number; y: number } } = { path: p, endAngTrimmed, startAngTrimmed }
  // Always expose the trimmed endpoints so arrowheads can derive their axis
  // from the chord (trimmed endpoint → true endpoint). endPt/startPt are only
  // assigned while trimming, which only happens when an arrow is present.
  result.endPt = endPt
  result.startPt = startPt
  return result
}

// Stroke the trimmed shaft with a centred stroke (for non-outward objects).
const drawArrowShaft = (o: any, ctx: CanvasRenderingContext2D) => {
  const result = buildShaftPath2D(o)
  if (!result) return
  const { path: p } = result
  const sx = Math.abs(o.scaleX) || 1
  o._setStrokeStyles(ctx, o)
  ctx.lineWidth = (o.strokeWidth || 0) / sx
  ctx.lineCap = (o.strokeLineCap as CanvasLineCap) || 'butt'
  o._setLineDash(ctx, o.strokeDashArray)
  ctx.stroke(p)
}

;(Path.prototype as any)._render = function (this: any, ctx: CanvasRenderingContext2D) {
  // Fabric (or the browser) may clip rendering to the object's bounding rect.
  // Replace any existing clip with a huge region so our custom rendering
  // (outward stroke / arrowheads) is never cut off at the edges.
  const _save = () => { ctx.save(); ctx.beginPath(); ctx.rect(-1e5, -1e5, 2e5, 2e5); ctx.clip() }
  const _restore = () => { ctx.restore() }

  if (this.__outwardStroke) {
    // Outward stroke for rect/ellipse (see buildShapePath2D / clip approach).
    const sw = this.strokeWidth || 0
    const stroke = this.stroke
    const hasArrows = (this.startArrowSize as number) > 0 || (this.endArrowSize as number) > 0
    if (this.fill) {
      _save()
      this._renderPathCommands(ctx)
      this._renderFill(ctx)
      _restore()
    }
    if (sw > 0 && stroke) {
      const shape = buildShapePath2D(this)
      const clip = new Path2D()
      clip.rect(-1e5, -1e5, 2e5, 2e5) // huge rectangle covering the whole scene
      clip.addPath(shape) // even-odd fill rule => shape interior is excluded
      _save()
      ctx.clip(clip, 'evenodd' as CanvasFillRule)
      const sx = Math.abs(this.scaleX) || 1
      this._setStrokeStyles(ctx, this)
      ctx.lineWidth = (2 * sw) / sx // compensate object scale so on-screen width is constant
      ctx.lineCap = (this.strokeLineCap as CanvasLineCap) || 'butt'
      this._setLineDash(ctx, this.strokeDashArray)
      if (hasArrows) {
        // Every arrowhead (solid or hollow) needs the shaft trimmed back to the
        // arrow root so the original path doesn't show through / past the head.
        const trimmed = buildShaftPath2D(this)
        if (trimmed) ctx.stroke(trimmed.path)
      } else {
        ctx.beginPath()
        this._renderPathCommands(ctx)
        ctx.stroke()
      }
      _restore()
    }
    if (hasArrows) {
      _save()
      const trimmed = buildShaftPath2D(this)
      drawArrowheads(this, ctx, trimmed?.endPt, trimmed?.startPt)
      _restore()
    }
  } else {
    const hasArrows = (this.startArrowSize as number) > 0 || (this.endArrowSize as number) > 0
    if (!hasArrows) {
      _origPathRender.call(this, ctx)
    } else {
      // Every arrowhead (solid or hollow) needs the shaft trimmed back to the
      // arrow root so the original path doesn't show through / past the head.
      ctx.save()
      ctx.beginPath()
      ctx.rect(-1e5, -1e5, 2e5, 2e5)
      ctx.clip()
      if (this.fill) { this._renderPathCommands(ctx); this._renderFill(ctx); ctx.beginPath() }
      const trimmed = buildShaftPath2D(this)
      if (trimmed) {
        const sx2 = Math.abs(this.scaleX) || 1
        this._setStrokeStyles(ctx, this)
        ctx.lineWidth = (this.strokeWidth || 0) / sx2
        ctx.lineCap = (this.strokeLineCap as CanvasLineCap) || 'butt'
        this._setLineDash(ctx, this.strokeDashArray)
        ctx.stroke(trimmed.path)
      }
      drawArrowheads(this, ctx, trimmed?.endPt, trimmed?.startPt)
      ctx.restore()
    }
  }
}

// Small inline icon for the Arc tool (lucide has no arc glyph).
const ArcIcon = ({ size = 18 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M5 19 A 10 10 0 0 1 19 5" />
    <path d="M5 19 L 5 14" />
    <path d="M19 5 L 14 5" />
  </svg>
)
// Arrows are drawn as open line paths (see spawnShape) plus configurable
// arrowhead decorations rendered in `drawArrowheads`.
// Regular polygon / star centred at (cx, cy) with radius R, in ABSOLUTE coords.
const regularPolyPath = (
  cx: number,
  cy: number,
  R: number,
  sides: number,
  star = false,
): string => {
  const pts: { x: number; y: number }[] = []
  const total = star ? sides * 2 : sides
  for (let i = 0; i < total; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / total
    const rad = star ? (i % 2 === 0 ? R : R * 0.45) : R
    pts.push({ x: cx + rad * Math.cos(a), y: cy + rad * Math.sin(a) })
  }
  return polyPath(pts)
}
// Rounded regular polygon / star, centred at (cx, cy) with elliptical radii
// (rx, ry) so a non-uniform scale is preserved, and each CONVEX vertex rounded
// with corner radius `r` (scene units) via a quadratic bezier tangent to both
// edges. Concave vertices (a star's inner valleys) stay sharp. `r <= 0` yields
// the plain polyline (identical to regularPolyPath). Returns path ARRAY form.
const roundedPolyPath = (
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  sides: number,
  star: boolean,
  r: number,
): (string | number)[][] => {
  const total = star ? sides * 2 : sides
  const pts: { x: number; y: number }[] = []
  for (let i = 0; i < total; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / total
    const rad = star ? (i % 2 === 0 ? 1 : 0.45) : 1
    pts.push({ x: cx + rx * rad * Math.cos(a), y: cy + ry * rad * Math.sin(a) })
  }
  const N = pts.length
  // Per-vertex tangent points (tin on the incoming edge, tout on the outgoing).
  const vs: { x: number; y: number; tinX: number; tinY: number; toutX: number; toutY: number; round: boolean }[] =
    pts.map((p, i) => {
      const prev = pts[(i - 1 + N) % N]
      const next = pts[(i + 1) % N]
      const ux = p.x - prev.x, uy = p.y - prev.y
      const vx = next.x - p.x, vy = next.y - p.y
      const ul = Math.hypot(ux, uy) || 1
      const vl = Math.hypot(vx, vy) || 1
      const uxn = ux / ul, uyn = uy / ul
      const vxn = vx / vl, vyn = vy / vl
      const cross = uxn * vyn - uyn * vxn
      const dot = Math.max(-1, Math.min(1, uxn * vxn + uyn * vyn))
      const beta = Math.acos(dot)
      let d = 0
      if (r > 0 && cross > 1e-6) {
        // Convex corner only: cut distance so the tangent points leave a gap the
        // bezier can round. Clamp to half an edge so adjacent rounds never overlap.
        d = beta > 1e-6 ? r * Math.tan(beta / 2) : 0
        d = Math.max(0, Math.min(d, ul / 2, vl / 2))
      }
      return {
        x: p.x, y: p.y,
        tinX: p.x - uxn * d, tinY: p.y - uyn * d,
        toutX: p.x + vxn * d, toutY: p.y + vyn * d,
        round: d > 1e-9,
      }
    })
  const out: (string | number)[][] = []
  out.push(['M', vs[0].round ? vs[0].toutX : vs[0].x, vs[0].round ? vs[0].toutY : vs[0].y])
  for (let i = 1; i < N; i++) {
    if (vs[i].round) {
      out.push(['L', vs[i].tinX, vs[i].tinY])
      out.push(['Q', vs[i].x, vs[i].y, vs[i].toutX, vs[i].toutY])
    } else {
      out.push(['L', vs[i].x, vs[i].y])
    }
  }
  if (vs[0].round) {
    out.push(['L', vs[0].tinX, vs[0].tinY])
    out.push(['Q', vs[0].x, vs[0].y, vs[0].toutX, vs[0].toutY])
  } else {
    out.push(['L', vs[0].x, vs[0].y])
  }
  out.push(['Z'])
  return out
}
// Which geometric shape the 'shape' tool currently draws.
type ShapeKind = 'rect' | 'ellipse' | 'arrow' | 'polygon' | 'star'
// Fill / stroke per shape kind (used for committed shapes).
const SHAPE_STYLE: Record<ShapeKind, { fill: string; stroke: string }> = {
  rect: { fill: '#3b82f6', stroke: '#1e40af' },
  ellipse: { fill: '#10b981', stroke: '#047857' },
  arrow: { fill: '', stroke: '#f59e0b' },
  polygon: { fill: '#8b5cf6', stroke: '#6d28d9' },
  star: { fill: '#f59e0b', stroke: '#b45309' },
}

// Shared styling for the <select> / toggle buttons added to the Properties panel.
const SELECT_STYLE: React.CSSProperties = {
  width: '100%',
  fontSize: 10,
  padding: '3px 4px',
  border: '0.5px solid var(--border-tertiary)',
  borderRadius: 3,
  background: 'var(--bg-secondary)',
  color: 'var(--text-secondary)',
}
const ACTIVE_BTN: React.CSSProperties = { background: 'var(--accent)', color: '#fff', borderColor: 'var(--accent)' }

// Curated font families for Canvas text objects. Values are CSS font-family
// strings; generic families (serif/sans-serif/monospace) and web-safe families
// always render without relying on bundled @font-face assets.
const TEXT_FONTS: { label: string; value: string }[] = [
  { label: 'Arial', value: 'Arial' },
  { label: 'Helvetica', value: 'Helvetica' },
  { label: 'Times New Roman', value: 'Times New Roman' },
  { label: 'Georgia', value: 'Georgia' },
  { label: 'Courier New', value: 'Courier New' },
  { label: 'Verdana', value: 'Verdana' },
  { label: 'Tahoma', value: 'Tahoma' },
  { label: 'Trebuchet MS', value: 'Trebuchet MS' },
  { label: 'System UI', value: 'system-ui' },
  { label: 'Serif', value: 'serif' },
  { label: 'Sans-serif', value: 'sans-serif' },
  { label: 'Monospace', value: 'monospace' },
]

// Formula (LaTeX) typefaces. The renderer bakes the font into the vector SVG at
// document-build time (MathJax), so each key maps to a distinct MathJax font
// configuration in `getMjDoc` (latex.ts). 'arial' overlays Arial sans-serif
// outlines; 'serif' keeps MathJax's built-in Computer Modern serif face.
const LATEX_FONTS: { label: string; value: string }[] = [
  { label: 'Arial', value: 'arial' },
  { label: 'Serif (TeX)', value: 'serif' },
]

// Encode an SVG string as a base64 data URL (the `;utf8,` form can fail to
// revive when Fabric serialises/loads the canvas, so always use base64).
function svgToDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg)
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return `data:image/svg+xml;base64,${btoa(bin)}`
}

/**
 * Numeric field adjusted by mouse wheel AND by the Up/Down arrow keys, in BOTH
 * directions (wheel up / ArrowUp → +step, wheel down / ArrowDown → −step).
 *
 * Implemented as a plain `type="text"` input (not `type="number"`) so the
 * browser's built-in spinner can't fight our logic. The value change is driven
 * by React's `onWheel` (reliably rebound on every render — a mount-time
 * `useEffect` listener can silently end up bound to a detached node after HMR /
 * re-render, which is what previously made the wheel do nothing). A native
 * non-passive wheel listener only suppresses panel scrolling; a native
 * capture-phase keydown intercepts ArrowUp/Down and stopPropagation's them so
 * Fabric's document-level arrow-key nudge of the selected object never fires.
 */
// Format a number for display in a numeric field, rounding to `p` decimals.
// `p === 0` reproduces the old integer-only behaviour (Math.round → String).
// `-0` is normalised to `0` so the field never shows a stray minus sign.
const fmtNum = (v: number, p: number): string => {
  if (!Number.isFinite(v)) return '0'
  const r = Math.round(v * Math.pow(10, p)) / Math.pow(10, p)
  return r.toFixed(p)
}

function WheelNumber({
  value,
  step = 1,
  min,
  max,
  onChange,
  className,
  style,
  precision = 0,
  placeholder,
  ...rest
}: {
  value: number
  step?: number
  min?: number
  max?: number
  onChange: (v: number) => void
  className?: string
  style?: CSSProperties
  precision?: number
  placeholder?: string
  'data-prop'?: string
}) {
  const cbRef = useRef(onChange)
  cbRef.current = onChange
  const optsRef = useRef({ step, min, max, precision })
  optsRef.current = { step, min, max, precision }
  const accumRef = useRef(value)
  accumRef.current = value
  // Live accumulator for wheel / arrow-key edits. Synchronous (not derived from
  // React state) so successive wheel/arrow events within the same tick build on
  // each other instead of clobbering — without this, batched renders made both
  // events read the same stale value and lost increments. Resynced to the
  // external value on every render so external changes still win.
  const cleanupRef = useRef<(() => void) | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  // True while the user is actively typing in this field. Lets us distinguish
  // "value changed because the user keyed it" from "value changed because of a
  // wheel / arrow / parent update" so the latter still refreshes the display
  // while focused without clobbering in-progress typing.
  const typingRef = useRef(false)
  // When the value is not finite (e.g. a multi-selection where the members
  // disagree) and a `placeholder` is supplied, show that placeholder text (often
  // an empty string) instead of falling back to "0" — so a mixed selection reads
  // as "blank / unset" rather than a misleading zero. Wheel/arrow nudges still
  // apply from 0 (see `apply`), which is acceptable for a mixed field.
  const display = !Number.isFinite(value) && placeholder != null ? placeholder : fmtNum(value, precision)
  const [text, setText] = useState<string>(display)
  // Reflect external value changes (wheel / arrow keys / parent updates) even
  // while the field is focused — UNLESS the change came from this field's own
  // typing, which would clobber in-progress input. This is what makes the
  // field CLEARABLE (without a local draft the controlled value snaps back to
  // the last digit and can never be deleted) AND keeps wheeled values visible.
  useEffect(() => {
    if (inputRef.current !== document.activeElement || !typingRef.current) setText(display)
  }, [display])

  // Direction-aware value change shared by wheel + arrow keys.
  const apply = useCallback(
    (rawDir: number, mult = 1) => {
      const { step, min, max } = optsRef.current
      const dir = rawDir >= 0 ? step * mult : -step * mult
      let next = (accumRef.current || 0) + dir
      if (min != null) next = Math.max(min, next)
      if (max != null) next = Math.min(max, next)
      accumRef.current = next
      // `cbRef.current` resolves through `editedTarget()` internally, which
      // reads `editTargetRef.current` (captured on focus). So even if the panel
      // re-renders mid-edit and `cbRef.current` becomes another object's
      // handler, that handler still calls `editedTarget()` which returns the
      // object captured on focus — the one being edited.
      cbRef.current(next)
    },
    [],
  )

  // Attach native listeners via a callback ref so they are (re)bound whenever
  // the DOM node changes — mount-time useEffect listeners can end up bound to a
  // detached node after HMR / re-render, silently killing wheel input. The
  // native wheel listener only suppresses panel scroll (preventDefault); the
  // actual value change is driven by React's onWheel below. Arrow keys are
  // intercepted in the capture phase and stopPropagation'd so Fabric's
  // document-level arrow-key nudge of the selected object never fires.
  const setRef = useCallback(
    (node: HTMLInputElement | null) => {
      if (cleanupRef.current) {
        cleanupRef.current()
        cleanupRef.current = null
      }
      inputRef.current = node
      if (!node) return
      const onWheelNative = (e: WheelEvent) => {
        e.preventDefault()
        e.stopPropagation()
        // Wheel nudges the CURRENTLY SELECTED object's value directly (via
        // editedTarget() -> getActiveObject()). It does NOT need the input to
        // be focused, and focusing here was found to fight the canvas
        // capture-phase mousedown handler (which blurs inputs on canvas click),
        // breaking wheel input. So we intentionally do NOT focus on wheel.
        const d = e.deltaY !== 0 ? e.deltaY : e.deltaX
        // Default (intuitive): scroll-UP (deltaY<0) GROWS the value; scroll-down
        // shrinks it. `ctt-invert-wheel` (Preferences ▸ General) flips it back
        // for users whose mouse / trackpad / OS sends the opposite sign.
        let dir = d < 0 ? 1 : -1
        try {
          if (localStorage.getItem('ctt-invert-wheel') === '1') dir = -dir
        } catch {}
        // Shift + wheel steps by 10× for fast coarse adjustment; Ctrl (or Cmd
        // on macOS) + wheel steps by 0.1× for fine fractional nudging — e.g.
        // moving W/H/X/Y by 0.1 when the panel shows 1 decimal place.
        const fine = e.ctrlKey || e.metaKey
        const mult = fine ? 0.1 : e.shiftKey ? 10 : 1
        apply(dir, mult)
      }
      const onKeyNative = (e: KeyboardEvent) => {
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          e.stopPropagation()
          apply(1)
        } else if (e.key === 'ArrowDown') {
          e.preventDefault()
          e.stopPropagation()
          apply(-1)
        } else if (e.key === 'Enter') {
          // Enter confirms the in-progress value (via onBlur) and releases focus.
          e.preventDefault()
          node.blur()
        } else if (e.key === 'Escape') {
          // Esc commits the in-progress value (via onBlur) and releases focus.
          e.preventDefault()
          node.blur()
        }
      }
      node.addEventListener('wheel', onWheelNative, { passive: false })
      node.addEventListener('keydown', onKeyNative, { capture: true })
      cleanupRef.current = () => {
        node.removeEventListener('wheel', onWheelNative)
        node.removeEventListener('keydown', onKeyNative, { capture: true } as EventListenerOptions)
      }
    },
    [apply],
  )

  return (
    <input
      ref={setRef}
      type="text"
      inputMode="decimal"
      value={text}
      onChange={(e) => {
        const raw = e.target.value.replace(/[^\d.\-]/g, '')
        // Reflect the keystroke locally (so the field stays editable and
        // clearable) but DO NOT push it to the object yet. The edit is
        // PENDING and only committed on blur / Enter — which also happens when
        // the user clicks another object on the canvas (the field blurs). This
        // is what makes "first confirm, then switch" work: typing never
        // "directly passes" the value to the object; it lands only on confirm.
        // (Wheel / arrow-key adjustments still apply live via `apply`, since
        // those are discrete nudges, not free-text editing.)
        typingRef.current = true
        setText(raw)
      }}
      onBlur={() => {
        typingRef.current = false
        const n = Number(text)
        // Empty or incomplete input: restore the previous valid value —
        // never forces 0, so negative coords / unset fields aren't clobbered.
        if (text === '' || !Number.isFinite(n)) {
          setText(display)
          return
        }
        let final = n
        if (min != null) final = Math.max(min, final)
        if (max != null) final = Math.min(max, final)
        // Snap to the configured decimal precision so the committed value and
        // the displayed text always agree (no 12.300000000000001 noise).
        const p = optsRef.current.precision
        if (p > 0) final = Math.round(final * Math.pow(10, p)) / Math.pow(10, p)
        // `cbRef.current` resolves through `editedTarget()` internally, which
        // reads `editTargetRef.current` (captured on focus, cleared on blur
        // — but blur fires AFTER this handler, so the ref is still set).
        cbRef.current(final)
        setText(fmtNum(final, p))
      }}
      className={className}
      style={style}
      {...rest}
    />
  )
}

/**
 * Corner radius that STAYS ROUND under non-uniform scaling, for BOTH rects
 * (native rx/ry) and images (a rounded-rect clipPath). Fabric renders rx/ry in
 * the object's LOCAL space, so a non-uniform scale (scaleX≠scaleY) turns a
 * circular corner elliptical. We therefore store the *intended on-screen
 * radius* R and derive local rx = R/|scaleX|, ry = R/|scaleY| — both render
 * back to R, so corners remain circular at any aspect ratio. `_cornerR` is a
 * transient session prop (not serialized); on load we fall back to
 * rx·|scaleX| (or clipPath.rx·|scaleX| for images), which equals R.
 */
// A drawn rectangle is a rounded-rect *Path* (name === 'rect'), not a Fabric
// Rect — so corner rounding must regenerate the path `d`, not set rx/ry.
const isRectPath = (o: FabricObject | null | undefined): boolean =>
  !!o && (o as any).name === 'rect' && (o as any).type === 'path'
// Polygon / star are also closed `Path` primitives that support corner rounding.
const isPolyStar = (o: FabricObject | null | undefined): boolean =>
  !!o && ((o as any).name === 'polygon' || (o as any).name === 'star') && (o as any).type === 'path'
// Any shape that can take a corner radius (rect, polygon, star).
const isCornerRadiusShape = (o: FabricObject | null | undefined): boolean =>
  isRectPath(o) || isPolyStar(o)
const getCornerR = (o: FabricObject): number => {
  const a = o as any
  if (typeof a._cornerR === 'number') return a._cornerR
  if (isRectPath(a)) {
    // The path starts `M <rr> 0`; rr is the LOCAL x-radius. On-screen radius:
    const rr = (a.path?.[0]?.[1] as number) || 0
    return rr * Math.abs(a.scaleX || 1)
  }
  if (a.type === 'image' && a.clipPath) return (a.clipPath.rx ?? 0) * Math.abs(a.scaleX || 1)
  if (a.rx != null) return a.rx * Math.abs(a.scaleX || 1)
  return 0
}
const setCornerR = (o: FabricObject, R: number) => {
  const a = o as any
  a._cornerR = R
  const sx = Math.abs(a.scaleX || 1)
  const sy = Math.abs(a.scaleY || 1)
  if (isRectPath(a)) {
    // Regenerate the rounded-rect path with separate local radii so the
    // on-screen corners stay circular under any (incl. non-uniform) scale.
    const w = a.width || 1
    const h = a.height || 1
    const newD = rectPathXYArr(w, h, R / sx, R / sy)
    const center = a.getCenterPoint()
    a.set({ path: newD })
    a.setPositionByOrigin(center, 'center', 'center')
    a.setCoords()
    a.dirty = true
    return
  }
  if (isPolyStar(a)) {
    // Regenerate the rounded polygon/star in ABSOLUTE scene coords centred on
    // the ORIGINAL geometric centre (stored at commit — `getCenterPoint` gives
    // the bbox centre, which for an asymmetric star is offset from the vertex
    // centre and makes it drift upward every frame). The circumradii come from
    // the stored `_shapeRx/_shapeRy` (NOT `a.width/2`, which shrinks once the
    // corners are rounded). Bake scale into the path, then update the stored
    // radii to the baked values so the next frame stays stable.
    const cx = (a._shapeCx as number) ?? (a.left + a.width / 2)
    const cy = (a._shapeCy as number) ?? (a.top + a.height / 2)
    const rx = ((a._shapeRx as number) ?? a.width / 2) * sx
    const ry = ((a._shapeRy as number) ?? a.height / 2) * sy
    const sides = a.name === 'star' ? 5 : 6
    const isStar = a.name === 'star'
    const newD = roundedPolyPath(cx, cy, rx, ry, sides, isStar, R)
    ;(a as any)._setPath(newD, false)
    a.set({ scaleX: 1, scaleY: 1 })
    a._shapeRx = rx
    a._shapeRy = ry
    applyGeomBounds(a)
    a.dirty = true
    return
  }
  if (a.type === 'image') {
    // Fabric Image has no native rx/ry, so round its corners with a clipPath
    // (a rounded rect). The clipPath lives in the image's local space and
    // scales WITH it, so dividing R by the scale keeps the on-screen radius
    // constant. Don't create a clipPath for a zero radius with no existing one.
    if (!a.clipPath && R <= 0) return
    if (!a.clipPath) {
      a.clipPath = new Rect({
        left: 0,
        top: 0,
        originX: 'center',
        originY: 'center',
        width: a.width || 1,
        height: a.height || 1,
        rx: 0,
        ry: 0,
      })
    }
    a.clipPath.set({ rx: R / sx, ry: R / sy })
    a.clipPath.dirty = true
  } else if (a.rx != null) {
    o.set({ rx: R / sx, ry: R / sy } as Partial<FabricObject>)
  }
}

// ---------------------------------------------------------------------------
// PPT-style image cropping. The crop window is stored in the image's clipPath
// — the SAME centered Rect used for corner rounding — so crop + rounded
// corners coexist and both survive serialisation. In the image's LOCAL
// (un-scaled, origin-at-centre) space:
//   left/top   = offset of the window CENTRE from the image centre
//   width/height = window size in source pixels (≤ image size)
//   rx/ry      = corner radius (owned by the corner-rounding feature)
// A full-image (uncropped) window is { left: 0, top: 0, width: o.width,
// height: o.height }. Cropping only ever shrinks the window; the source image
// stays intact and a reset restores it, exactly like the host apps.
// ---------------------------------------------------------------------------
interface CropWindow {
  left: number
  top: number
  width: number
  height: number
}

const isImageObject = (o: FabricObject | null | undefined): boolean => !!o && (o as any).type === 'image'

// Note: Fabric's LOCAL coordinate space is always centred on the object centre
// regardless of originX/originY (which merely position the object in its
// parent), so the clipPath crop window needs NO origin adjustment. For
// overlays, use obj.getCenterPoint() (Fabric handles any origin anchor).

// CropWindow: left/top = window CENTRE relative to the IMAGE CENTRE (local,
// un-scaled — the same space clipPath lives in). Full image = { 0, 0, W, H }.
const getCropWindow = (o: FabricObject): CropWindow => {
  const a = o as any
  const W = a.width || 1
  const H = a.height || 1
  const cp = a.clipPath as { left?: number; top?: number; width?: number; height?: number } | null | undefined
  if (!cp || typeof cp.width !== 'number' || typeof cp.height !== 'number') {
    return { left: 0, top: 0, width: W, height: H }
  }
  return {
    left: typeof cp.left === 'number' ? cp.left : 0,
    top: typeof cp.top === 'number' ? cp.top : 0,
    width: Math.min(cp.width, W),
    height: Math.min(cp.height, H),
  }
}

const applyCropWindow = (o: FabricObject, win: CropWindow) => {
  const a = o as any
  const W = a.width || 1
  const H = a.height || 1
  if (!a.clipPath) {
    // Same construction as setCornerR so the two features share one Rect.
    a.clipPath = new Rect({
      left: 0,
      top: 0,
      originX: 'center',
      originY: 'center',
      width: W,
      height: H,
      rx: 0,
      ry: 0,
    })
  }
  a.clipPath.set({
    left: win.left,
    top: win.top,
    width: Math.max(1, Math.min(win.width, W)),
    height: Math.max(1, Math.min(win.height, H)),
  })
  a.clipPath.dirty = true
  a.dirty = true
}

// Clamp a candidate window so it stays inside the image's local bounds with a
// minimum size. Returns a NEW object (does not mutate `win`).
const clampCropWindow = (win: CropWindow, o: FabricObject): CropWindow => {
  const a = o as any
  const W = a.width || 1
  const H = a.height || 1
  const minW = Math.min(8, W)
  const minH = Math.min(8, H)
  let l = win.left - win.width / 2
  let r = win.left + win.width / 2
  let t = win.top - win.height / 2
  let b = win.top + win.height / 2
  l = Math.max(-W / 2, l)
  t = Math.max(-H / 2, t)
  r = Math.min(W / 2, r)
  b = Math.min(H / 2, b)
  if (r - l < minW) {
    if (l <= -W / 2) r = l + minW
    else if (r >= W / 2) l = r - minW
    else { const c = (l + r) / 2; l = c - minW / 2; r = c + minW / 2 }
  }
  if (b - t < minH) {
    if (t <= -H / 2) b = t + minH
    else if (b >= H / 2) t = b - minH
    else { const c = (t + b) / 2; t = c - minH / 2; b = c + minH / 2 }
  }
  return { left: (l + r) / 2, top: (t + b) / 2, width: r - l, height: b - t }
}

// Origin-relative centre offset for a given width/height — needed when the
// bbox size changes (bake/reset) to keep the image centre pinned while
// left/top is the origin anchor, not the centre.
const originOffsetWH = (originX: any, originY: any, w: number, h: number) => ({
  x: originX === 'center' ? 0 : originX === 'right' ? -w / 2 : w / 2,
  y: originY === 'center' ? 0 : originY === 'bottom' ? -h / 2 : h / 2,
})

// Bake the clipPath crop window into the image itself (cropX/cropY + shrunken
// width/height), so the object's bbox collapses to the cropped region like a
// real host-app crop. The scale is left UNTOUCHED — shrinking width/height
// shrinks the bbox to the crop region while the crop pixels map 1:1 to the
// bbox, so the visible content keeps its zoom (no stretch). To keep the crop
// region pinned where it was on screen, the object is shifted by
// (old centre offset − new centre offset + window offset)·scale — necessary
// because left/top is the origin anchor (e.g. top-left), not the centre. The
// clipPath is rebuilt to cover the (smaller) image so rounding survives and no
// further clipping happens. cropX/cropY accumulate across repeated crops.
const bakeCropToImage = (o: LinkedImage) => {
  const win = getCropWindow(o)
  const W = o.width || 1
  const H = o.height || 1
  if (win.width >= W - 0.01 && win.height >= H - 0.01) return // nothing cropped
  const sx = o.scaleX || 1
  const sy = o.scaleY || 1
  const R = getCornerR(o)
  const cropX = (o.cropX || 0) + W / 2 + win.left - win.width / 2
  const cropY = (o.cropY || 0) + H / 2 + win.top - win.height / 2
  const nw = Math.max(1, win.width)
  const nh = Math.max(1, win.height)
  const oo1 = originOffsetWH(o.originX, o.originY, W, H)
  const oo2 = originOffsetWH(o.originX, o.originY, nw, nh)
  o.set({
    left: (o.left ?? 0) + (oo1.x - oo2.x + win.left) * sx,
    top: (o.top ?? 0) + (oo1.y - oo2.y + win.top) * sy,
    cropX: Math.max(0, cropX),
    cropY: Math.max(0, cropY),
    width: nw,
    height: nh,
    // scaleX/scaleY intentionally unchanged
  })
  const a = o as any
  if (!a.clipPath) {
    a.clipPath = new Rect({
      left: 0,
      top: 0,
      originX: 'center',
      originY: 'center',
      width: nw,
      height: nh,
      rx: 0,
      ry: 0,
    })
  }
  a.clipPath.set({
    left: 0,
    top: 0,
    width: nw,
    height: nh,
    rx: R / Math.abs(sx),
    ry: R / Math.abs(sy),
  })
  a.clipPath.dirty = true
  o.setCoords()
  o.dirty = true
}

// Restore the FULL source image: clear crop and reset the clipPath window to
// the source size. Scale is untouched, so the restored image shows the whole
// original at the same zoom as the cropped one. The object is shifted back by
// the same (centre-offset) delta so the image centre stays put. "Reset crop".
const resetCropToOriginal = (o: LinkedImage) => {
  const orig = (o as any).getOriginalSize ? (o as any).getOriginalSize() : null
  const W = (orig && orig.width) || o.width || 1
  const H = (orig && orig.height) || o.height || 1
  const cw = o.width || W
  const ch = o.height || H
  const sx = o.scaleX || 1
  const sy = o.scaleY || 1
  const oo1 = originOffsetWH(o.originX, o.originY, W, H)
  const oo2 = originOffsetWH(o.originX, o.originY, cw, ch)
  o.set({
    left: (o.left ?? 0) + (oo2.x - oo1.x) * sx,
    top: (o.top ?? 0) + (oo2.y - oo1.y) * sy,
    cropX: 0,
    cropY: 0,
    width: W,
    height: H,
  })
  const a = o as any
  if (a.clipPath) {
    a.clipPath.set({ left: 0, top: 0, width: W, height: H })
    a.clipPath.dirty = true
  }
  o.setCoords()
  o.dirty = true
}

/**
 * vector-editor-style 9-point reference grid for the Properties ▸ Position
 * fields. The reference point decides WHICH point of the selected object's
 * content box the X/Y numbers describe (top-left by default, exactly like
 * before this widget existed) and which point stays pinned when W/H change.
 * Keys are `<vertical><horizontal>`: t/m/b × l/c/r.
 */
const REF_POINTS = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'] as const
type RefPoint = (typeof REF_POINTS)[number]
/** Fraction of the content box (0 = left/top, .5 = center, 1 = right/bottom). */
const REF_FRACTION: Record<RefPoint, { fx: number; fy: number }> = {
  tl: { fx: 0, fy: 0 }, tc: { fx: 0.5, fy: 0 }, tr: { fx: 1, fy: 0 },
  ml: { fx: 0, fy: 0.5 }, mc: { fx: 0.5, fy: 0.5 }, mr: { fx: 1, fy: 0.5 },
  bl: { fx: 0, fy: 1 }, bc: { fx: 0.5, fy: 1 }, br: { fx: 1, fy: 1 },
}
/** Screen-reader names for the 9 cells (never shown, so English is fine). */
const REF_POINT_LABEL: Record<RefPoint, string> = {
  tl: 'top left', tc: 'top center', tr: 'top right',
  ml: 'middle left', mc: 'center', mr: 'middle right',
  bl: 'bottom left', bc: 'bottom center', br: 'bottom right',
}

/** The 3×3 clickable widget itself (pure presentation, no Fabric access). */
function RefPointPicker({
  value,
  onChange,
  title,
}: {
  value: RefPoint
  onChange: (v: RefPoint) => void
  title?: string
}) {
  return (
    <div
      title={title}
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(3, 8px)',
        gridTemplateRows: 'repeat(3, 8px)',
        gap: 3,
        padding: 3,
        flexShrink: 0,
        borderRadius: 4,
        border: '0.5px solid var(--border-tertiary)',
        background: 'var(--bg-secondary)',
      }}
    >
      {REF_POINTS.map((p) => {
        const active = p === value
        return (
          <button
            key={p}
            type="button"
            aria-label={REF_POINT_LABEL[p]}
            aria-pressed={active}
            onClick={() => onChange(p)}
            style={{
              width: 8,
              height: 8,
              padding: 0,
              margin: 0,
              cursor: 'pointer',
              borderRadius: 2,
              boxSizing: 'border-box',
              border: `0.5px solid ${active ? 'var(--accent)' : 'var(--border-tertiary)'}`,
              background: active ? 'var(--accent)' : 'var(--bg-primary)',
            }}
          />
        )
      })}
    </div>
  )
}

// Editor for a LaTeX formula image: the source is edited in the input and the
// expensive html2canvas re-render of the canvas image is deferred to a 700ms
// debounce and to blur, so typing stays smooth instead of freezing per keystroke.
function LatexEditor({
  obj,
  onRerender,
  t,
  focusSignal,
}: {
  obj: any
  onRerender: (o: any) => void
  t: (k: string) => string
  focusSignal?: number
}) {
  const [src, setSrc] = useState<string>(() => String(obj.latex ?? ''))
  const timerRef = useRef<number | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // Resync the editor when a different formula object is selected.
  useEffect(() => {
    setSrc(String(obj.latex ?? ''))
  }, [obj])

  // Focus the LaTeX field when a "second click" edit request arrives (tick > 0).
  // On first selection (tick 0) we deliberately do NOT steal focus, so the
  // canvas keeps keyboard control until the user explicitly re-clicks it.
  useEffect(() => {
    if (focusSignal && focusSignal > 0) inputRef.current?.focus()
  }, [focusSignal])

  const commit = useCallback(() => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    onRerender(obj)
  }, [obj, onRerender])

  const onChange = (v: string) => {
    setSrc(v)
    obj.latex = v
    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(commit, 700)
  }

  return (
    <>
      <label className="panel-label">LaTeX</label>
      <input
        ref={inputRef}
        type="text"
        value={src}
        placeholder="E = mc^2   或   \\frac{a}{b}  （$ 可省略）"
        onChange={(e) => onChange(e.target.value)}
        onBlur={commit}
      />
      <label className="panel-label">{t('canvas.fontSize')}</label>
      <ClearableNumber
        value={Math.round(obj.latexFontSize ?? 28)}
        onChange={(v) => {
          obj.latexFontSize = v
          if (timerRef.current) window.clearTimeout(timerRef.current)
          timerRef.current = window.setTimeout(commit, 700)
        }}
      />
      <label className="panel-label">{t('canvas.fontFamily')}</label>
      <select
        value={obj.latexFont || 'arial'}
        onChange={(e) => {
          obj.latexFont = e.target.value
          if (timerRef.current) window.clearTimeout(timerRef.current)
          timerRef.current = window.setTimeout(commit, 300)
        }}
        style={SELECT_STYLE}
      >
        {LATEX_FONTS.map((f) => (
          <option key={f.value} value={f.value}>{f.label}</option>
        ))}
      </select>
    </>
  )
}

// ---------------------------------------------------------------------------
// Thin canvas scrollbars (horizontal + vertical). They reflect the current
// viewport's position within the WORLD BOUND box and let the user drag to pan.
// Kept as its OWN component so the very frequent Fabric after:render callbacks
// only re-render the bars — never the whole Canvas tree.
// World bound: the visible region (its four edges) is constrained to
// [-WORLD_BOUND, WORLD_BOUND] on both axes (see clampViewportToWorld), so the
// scrollbars span exactly that box and stay consistent with the hard clamp.
// ---------------------------------------------------------------------------
const SCROLL_BAR = 10 // track thickness in px — thin
const SCROLL_THUMB = 6 // visible thumb thickness in px
const SCROLL_MIN_THUMB = 26 // min thumb length in px (grabbable)
const WORLD_BOUND = 10000 // 视口可见区域在世界坐标中的硬边界：左/上 ≥ -WORLD_BOUND，右/下 ≤ WORLD_BOUND
const CONTENT_MIN = -WORLD_BOUND // 滚动条/夹取所覆盖的【页码（page）坐标】下界（页左上=原点，x、y 同）
const CONTENT_MAX = WORLD_BOUND // 上界
const clampNum = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)

// Clamp a Fabric viewport transform so the *visible* region stays inside the
// world box [-WORLD_BOUND, WORLD_BOUND] on both axes. Only panX/panY (indices
// 4/5) are touched; zoom (0/3) is left alone. If the user is zoomed out so far
// that the visible span is larger than the whole box, we centre the view on the
// page origin instead of fighting an impossible constraint.
// Edges are measured in PAGE space (page top-left = origin — the user-facing
// frame; world = page + M), so the limit the user actually sees matches the
// requested ±WORLD_BOUND exactly (a world-space clamp would read ±(WORLD_BOUND∓M)
// in page space because the page is offset by M from the world origin).
const clampViewportToWorld = (fc: FabricCanvas, vpt: TMat2D) => {
  const z = vpt[0]
  if (!z) return vpt
  const vw = fc.getWidth()
  const vh = fc.getHeight()
  const visW = vw / z
  const visH = vh / z
  const span = 2 * WORLD_BOUND
  const clampEdge = (pageEdge: number, vis: number) => {
    if (vis >= span) return -vis / 2 // can't fit the whole box → centre on page origin
    return Math.min(WORLD_BOUND - vis, Math.max(-WORLD_BOUND, pageEdge))
  }
  // pageEdge = worldEdge − M = −pan/z − M
  const eL = clampEdge(-vpt[4] / z - M, visW)
  const eT = clampEdge(-vpt[5] / z - M, visH)
  // back to world pan: panX = −(pageEdge + M) · z
  vpt[4] = -(eL + M) * z
  vpt[5] = -(eT + M) * z
  return vpt
}

function CanvasScrollbars({
  fcRef,
  docId,
  scheduleSave,
}: {
  fcRef: React.MutableRefObject<FabricCanvas | null>
  docId: string
  scheduleSave: () => void
}) {
  const [view, setView] = useState<{ z: number; panX: number; panY: number; vw: number; vh: number }>({
    z: 1, panX: 0, panY: 0, vw: 0, vh: 0,
  })

  const sync = useCallback(() => {
    const fc = fcRef.current
    if (!fc) return
    const z = fc.getZoom() || 1
    const vpt = fc.viewportTransform ?? [z, 0, 0, z, 0, 0]
    const vw = fc.getWidth()
    const vh = fc.getHeight()
    setView((prev) =>
      prev.z === z && prev.panX === vpt[4] && prev.panY === vpt[5] && prev.vw === vw && prev.vh === vh
        ? prev
        : { z, panX: vpt[4] ?? 0, panY: vpt[5] ?? 0, vw, vh },
    )
  }, [fcRef])

  // Keep the bars in sync with every viewport change and canvas resize.
  useEffect(() => {
    const fc = fcRef.current
    if (!fc) return
    const onRender = () => sync()
    fc.on('after:render', onRender)
    const ro = new ResizeObserver(() => sync())
    if (fc.upperCanvasEl) ro.observe(fc.upperCanvasEl)
    sync()
    return () => {
      fc.off('after:render', onRender)
      ro.disconnect()
    }
  }, [fcRef, sync])

  // Apply a new pan (keeping the other axis), then persist like the wheel handler.
  const commitPan = (panX: number, panY: number) => {
    const fc = fcRef.current
    if (!fc) return
    const z = fc.getZoom() || 1
    const vpt = [...(fc.viewportTransform ?? [z, 0, 0, z, 0, 0])] as [number, number, number, number, number, number]
    vpt[4] = panX
    vpt[5] = panY
    fc.setViewportTransform(vpt)
    fc.renderAll()
    useWorkspaceStore.getState().setViewport(docId, [...vpt])
    scheduleSave()
  }

  // Begin a drag from (startClient, startPos). Works for both thumb drag and
  // track-click jump — in both cases we just move `startPos` by the pointer
  // delta. Self-removing listeners avoid stale-closure bugs.
  const beginScroll = (axis: 'x' | 'y', startClient: number, startPos: number) => {
    const fc0 = fcRef.current
    if (!fc0) return
    const maxOffset = axis === 'x' ? hMaxOffset : vMaxOffset
    const maxWorld = axis === 'x' ? contentW - visibleW : contentH - visibleH
    const onMove = (ev: PointerEvent) => {
      const fc = fcRef.current
      if (!fc) return
      const z = fc.getZoom() || 1
      const delta = (axis === 'x' ? ev.clientX : ev.clientY) - startClient
      const pos = clampNum(startPos + delta, 0, maxOffset)
      const frac = maxOffset ? pos / maxOffset : 0
      // Map the thumb fraction back to a PAGE-space edge inside [CONTENT_MIN, CONTENT_MAX].
      const pageAt = CONTENT_MIN + frac * maxWorld
      if (axis === 'x') commitPan(-(pageAt + M) * z, fc.viewportTransform?.[5] ?? 0)
      else commitPan(fc.viewportTransform?.[4] ?? 0, -(pageAt + M) * z)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const contentW = CONTENT_MAX - CONTENT_MIN
  const contentH = CONTENT_MAX - CONTENT_MIN
  const visibleW = view.vw / view.z
  const visibleH = view.vh / view.z

  const hOn = visibleW < contentW - 0.5
  const vOn = visibleH < contentH - 0.5

  const hTrackLen = Math.max(0, view.vw - (vOn ? SCROLL_BAR : 0))
  const vTrackLen = Math.max(0, view.vh - (hOn ? SCROLL_BAR : 0))

  const hThumb = hOn ? clampNum((visibleW / contentW) * hTrackLen, SCROLL_MIN_THUMB, Math.max(SCROLL_MIN_THUMB, hTrackLen)) : 0
  const vThumb = vOn ? clampNum((visibleH / contentH) * vTrackLen, SCROLL_MIN_THUMB, Math.max(SCROLL_MIN_THUMB, vTrackLen)) : 0

  const hMaxOffset = Math.max(0, hTrackLen - hThumb)
  const vMaxOffset = Math.max(0, vTrackLen - vThumb)

  // Edges in PAGE space (page top-left = origin), so the scrollbar range the
  // user sees lines up with the requested ±WORLD_BOUND (world = page + M).
  const pageLeft = -view.panX / view.z - M
  const pageTop = -view.panY / view.z - M

  const hFrac = hOn ? clampNum((pageLeft - CONTENT_MIN) / (contentW - visibleW), 0, 1) : 0
  const vFrac = vOn ? clampNum((pageTop - CONTENT_MIN) / (contentH - visibleH), 0, 1) : 0

  const hPos = hFrac * hMaxOffset
  const vPos = vFrac * vMaxOffset

  if (!hOn && !vOn) return null

  const thumbBase: CSSProperties = {
    position: 'absolute',
    borderRadius: 4,
    background: 'rgba(20,20,20,0.32)',
    pointerEvents: 'auto',
    cursor: 'pointer',
  }
  const trackBase: CSSProperties = {
    position: 'absolute',
    pointerEvents: 'auto',
    cursor: 'pointer',
    background: 'rgba(0,0,0,0.05)',
  }

  const onTrackDown = (axis: 'x' | 'y') => (e: React.PointerEvent) => {
    e.stopPropagation()
    e.preventDefault()
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const trackLen = axis === 'x' ? hTrackLen : vTrackLen
    const thumb = axis === 'x' ? hThumb : vThumb
    const offsetInTrack = clampNum((axis === 'x' ? e.clientX : e.clientY) - (axis === 'x' ? rect.left : rect.top), 0, trackLen)
    const startPos = clampNum(offsetInTrack - thumb / 2, 0, axis === 'x' ? hMaxOffset : vMaxOffset)
    beginScroll(axis, axis === 'x' ? e.clientX : e.clientY, startPos)
  }
  const onThumbDown = (axis: 'x' | 'y') => (e: React.PointerEvent) => {
    e.stopPropagation()
    e.preventDefault()
    beginScroll(axis, axis === 'x' ? e.clientX : e.clientY, axis === 'x' ? hPos : vPos)
  }

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 30 }}>
      {hOn && (
        <div
          onPointerDown={onTrackDown('x')}
          style={{ ...trackBase, left: 0, right: vOn ? SCROLL_BAR : 0, bottom: 0, height: SCROLL_BAR }}
        >
          <div
            onPointerDown={onThumbDown('x')}
            style={{ ...thumbBase, left: hPos, bottom: (SCROLL_BAR - SCROLL_THUMB) / 2, width: hThumb, height: SCROLL_THUMB }}
          />
        </div>
      )}
      {vOn && (
        <div
          onPointerDown={onTrackDown('y')}
          style={{ ...trackBase, top: 0, bottom: hOn ? SCROLL_BAR : 0, right: 0, width: SCROLL_BAR }}
        >
          <div
            onPointerDown={onThumbDown('y')}
            style={{ ...thumbBase, top: vPos, right: (SCROLL_BAR - SCROLL_THUMB) / 2, width: SCROLL_THUMB, height: vThumb }}
          />
        </div>
      )}
    </div>
  )
}

// Fabric pasteboard (the gray area behind the page rect). Follows the theme so
// the workspace margin isn't a bright gray in dark mode. Reads the live
// `data-theme` attribute because some call sites (grid draw, load fallback) run
// from once-bound closures that would otherwise capture a stale `theme`.
function pasteboardColor(): string {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? '#1a1c22' : '#f5f5f5'
}

// i18n label for a note-chunk kind ('graph' | 'sketch' | 'molecule' | 'flow' | 'manual').
function chunkKindLabel(kind: CanvasNoteChunk['kind'], t: (k: string) => string): string {
  return t(`canvas.chunks.kind.${kind}`)
}

/**
 * "附加信息" popover section listing the inherited info chunks — ONE block per
 * figure exported to this canvas from another viewer (GraphViewer / Sketcher /
 * Moleculer / FlowViewer). Each block shows the source badge + name + time, an
 * editable note textarea, a collapsible data snapshot (TSV / SMILES / source /
 * text abstract), a "select its figures on the canvas" button, and a delete
 * button — so a block can be operated on as a whole. Module-level (NOT inline):
 * an inline-defined component changes identity every render and remounts the
 * whole subtree, losing textarea focus on every keystroke (#1359 lesson).
 */
function CanvasNoteChunksPanel({
  docId,
  onSelectFigures,
}: {
  docId: string
  onSelectFigures: (chunkId: string, sourceDocId?: string) => void
}) {
  const t = useT()
  const chunks = useProjectStore((s) => s.docs[docId]?.noteChunks)
  const setDocNoteChunks = useProjectStore((s) => s.setDocNoteChunks)
  const list = chunks ?? []
  // Foldout state per chunk: which chunks have their note / data section
  // expanded. Note defaults to expanded (it is the chunk's primary text),
  // data defaults to collapsed. The chevron on each summary switches
  // ChevronRight → ChevronDown (same glyph pair the layer rows / Outliner
  // use) — the browser's native filled disclosure triangle is hidden via
  // .chunk-details CSS.
  const [noteOpen, setNoteOpen] = useState<Record<string, boolean>>({})
  const [dataOpen, setDataOpen] = useState<Record<string, boolean>>({})
  const updateChunk = (id: string, patch: Partial<CanvasNoteChunk>) => {
    const next = list.map((c) => (c.id === id ? { ...c, ...patch, updatedAt: Date.now() } : c))
    setDocNoteChunks(docId, next)
  }
  const editChunkNote = (id: string, note: string) => {
    // A manual note edit stops the note from following the source doc on sync
    // (#1373) — the user's text wins; the data snapshot keeps syncing.
    const next = list.map((c) => (c.id === id ? { ...c, note, noteEdited: true, updatedAt: Date.now() } : c))
    setDocNoteChunks(docId, next)
  }
  const removeChunk = (id: string) => {
    setDocNoteChunks(docId, list.filter((c) => c.id !== id))
  }
  if (list.length === 0) {
    return (
      <div style={{ color: 'var(--text-tertiary)', fontSize: 11, lineHeight: 1.5, marginBottom: 8 }}>
        {t('canvas.chunks.empty')}
      </div>
    )
  }
  return (
    <div style={{ marginBottom: 8 }}>
      {list.map((c) => (
        <div
          key={c.id}
          style={{
            border: '0.5px solid var(--border-tertiary)',
            borderRadius: 8,
            padding: '6px 8px',
            marginBottom: 6,
            background: 'var(--bg-secondary)',
          }}
        >
          {/* Header: kind badge + source name + time + actions (select / delete). */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, minWidth: 0 }}>
            <span
              style={{
                flex: '0 0 auto',
                fontSize: 10,
                fontWeight: 600,
                color: 'var(--accent)',
                border: '0.5px solid var(--accent)',
                borderRadius: 4,
                padding: '1px 5px',
              }}
            >
              {chunkKindLabel(c.kind, t)}
            </span>
            <span
              title={c.sourceDocName ?? c.sourceDocId ?? ''}
              style={{ flex: '0 1 auto', minWidth: 0, fontSize: 11, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            >
              {c.sourceDocName ?? c.sourceDocId ?? t('canvas.chunks.anonymous')}
            </span>
            <span style={{ flex: '0 0 auto', fontSize: 10, color: 'var(--text-tertiary)' }}>
              {new Date(c.createdAt).toLocaleString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
            </span>
            <span style={{ flex: 1 }} />
            {c.sourceDocId && (
              <button
                type="button"
                className="mini-btn"
                title={t('canvas.chunks.selectFigures')}
                onClick={() => onSelectFigures(c.id, c.sourceDocId!)}
                style={{ display: 'inline-flex', alignItems: 'center', padding: '2px 4px' }}
              >
                <Crosshair size={12} />
              </button>
            )}
            <button
              type="button"
              className="mini-btn"
              title={t('canvas.chunks.delete')}
              onClick={() => removeChunk(c.id)}
              style={{ display: 'inline-flex', alignItems: 'center', padding: '2px 4px' }}
            >
              <Trash2 size={12} />
            </button>
          </div>
          {/* 附加信息 text — collapsible like the data foldout, expanded by
              default. Editing in place (manual edit stops note sync). */}
          <details
            className="chunk-details"
            open={noteOpen[c.id] ?? true}
            onToggle={(e) => setNoteOpen((p) => ({ ...p, [c.id]: (e.target as HTMLDetailsElement).open }))}
          >
            <summary style={{ fontSize: 11, color: 'var(--text-tertiary)', cursor: 'pointer', userSelect: 'none' }}>
              {noteOpen[c.id] ?? true ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              {t('canvas.chunks.note')}
            </summary>
            <textarea
              value={c.note}
              placeholder={t('canvas.chunks.notePlaceholder')}
              onChange={(e) => editChunkNote(c.id, e.target.value)}
              rows={2}
              style={{
                width: '100%',
                resize: 'none',
                overflowY: 'auto',
                margin: '4px 0 0',
                padding: '4px 6px',
                borderRadius: 6,
                border: '0.5px solid var(--border-tertiary)',
                background: 'var(--bg-primary)',
                color: 'var(--text-primary)',
                fontSize: 12,
                fontFamily: 'inherit',
                lineHeight: 1.45,
                boxSizing: 'border-box',
              }}
            />
          </details>
          {/* Data — collapsible, collapsed by default; TSV / SMILES / source /
              abstract. Chevron disclosure (ChevronRight → ChevronDown) matches
              the Outliner rows; the native filled triangle is suppressed in CSS. */}
          {c.data && (
            <details
              className="chunk-details"
              style={{ marginTop: 4 }}
              onToggle={(e) => setDataOpen((p) => ({ ...p, [c.id]: (e.target as HTMLDetailsElement).open }))}
            >
              <summary style={{ fontSize: 11, color: 'var(--text-tertiary)', cursor: 'pointer', userSelect: 'none' }}>
                {dataOpen[c.id] ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                {t('canvas.chunks.data')}
              </summary>
              <pre
                style={{
                  margin: '4px 0 0',
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: '0.5px solid var(--border-tertiary)',
                  background: 'var(--bg-primary)',
                  color: 'var(--text-primary)',
                  fontSize: 10,
                  lineHeight: 1.4,
                  maxHeight: 150,
                  overflow: 'auto',
                  whiteSpace: 'pre',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                }}
              >
                {c.data}
              </pre>
            </details>
          )}
        </div>
      ))}
    </div>
  )
}

export default function Canvas({ docId }: { docId: string }) {
  const t = useT()
  const tRef = useRef(t)
  tRef.current = t
  const { language } = useLanguage()
  const theme = useProjectStore((s) => s.theme)
  const docNote = useProjectStore((s) => s.docs[docId]?.note ?? '')
  const setDocNote = useProjectStore((s) => s.setDocNote)
  // Select the canvas figure(s) an inherited info chunk belongs to. Preferred
  // match: the noteChunkId stamped onto the figure at import time (#1373 —
  // exact, works even when the same source doc was imported multiple times).
  // Fallback for legacy chunks/figures without the stamp: match sourceDocId.
  // One figure → active object; several → one ActiveSelection; none → toast.
  const selectChunkFigures = useCallback((chunkId: string, sourceDocId?: string) => {
    const fc = fcRef.current
    if (!fc) return
    const figs = fc
      .getObjects()
      .filter(
        (o) =>
          (o as { name?: string }).name !== '__border' &&
          ((o as { noteChunkId?: string }).noteChunkId
            ? (o as { noteChunkId?: string }).noteChunkId === chunkId
            : !!sourceDocId && (o as { sourceDocId?: string }).sourceDocId === sourceDocId),
      )
    if (figs.length === 0) {
      useCanvasExportStore.getState().notify(t('canvas.chunks.noFigures'))
      return
    }
    if (figs.length === 1) {
      fc.setActiveObject(figs[0])
    } else {
      fc.setActiveObject(new ActiveSelection(figs, { canvas: fc }))
    }
    fc.requestRenderAll()
  }, [])

  // ── 附加信息 chunk sync (#1373) ────────────────────────────────────────────
  // Keep inherited info chunks in step with their source documents: renaming
  // the source updates the chunk header; editing a graph's dataset (note /
  // values) rebuilds the chunk's note + TSV snapshot (SAME builder as the
  // export — lib/chartDataText.ts, so export and re-sync never diverge);
  // editing a flow doc rebuilds its text abstraction; editing a molecule
  // rebuilds its source text. Sketch SMILES need a live Ketcher instance, so
  // those snapshots stay at export time. Only chunks with a sourceDocId sync.
  const syncNoteChunks = useCallback((changedDatasets?: Set<string>) => {
    const proj = useProjectStore.getState()
    const chunks = proj.docs[docId]?.noteChunks
    if (!chunks || chunks.length === 0) return
    const datasets = useDatasetStore.getState().datasets
    const t = tRef.current
    let next: CanvasNoteChunk[] | null = null
    const upd = (i: number, patch: Partial<CanvasNoteChunk>) => {
      if (!next) next = chunks.slice()
      next[i] = { ...next[i], ...patch, updatedAt: Date.now() }
    }
    chunks.forEach((c, i) => {
      if (!c.sourceDocId) return
      const src = proj.docs[c.sourceDocId]
      if (!src) return
      if (c.sourceDocName !== src.name) upd(i, { sourceDocName: src.name })
      if (c.kind === 'graph') {
        // Current config: the persisted plotConfig, falling back to the
        // DataViewer binding for graphs never opened in the GraphViewer.
        const cfg = (src.plotConfig ?? (src.binding ? { ...src.binding } : undefined)) as Partial<PlotConfig> | undefined
        const dsId = cfg?.datasetId
        if (dsId && (!changedDatasets || changedDatasets.has(dsId))) {
          const ds = datasets[dsId]
          // Manual note edits win: a chunk flagged noteEdited keeps its text.
          const note = c.noteEdited ? c.note : (ds?.note ?? '').trim()
          const data = chartDataTsv(ds, cfg, tRef.current)
          if (note !== c.note) upd(i, { note })
          if (data !== (c.data ?? '')) upd(i, { data: data || undefined })
        }
      } else if (c.kind === 'molecule') {
        const txt = (readMoleculeFields(src.molecule)?.text ?? '').trim()
        if (txt && txt !== (c.data ?? '')) upd(i, { data: txt })
      } else if (c.kind === 'flow') {
        const model = parseFlowLite(src.flow)
        const txt = flowAbstractText(model.nodes, model.edges, t)
        if (txt && txt !== (c.data ?? '')) upd(i, { data: txt })
      }
    })
    if (next) useProjectStore.getState().setDocNoteChunks(docId, next)
  }, [docId])
  // Bumped to request the right-hand LaTeX field to grab focus (formula "edit
  // mode" on the second click). 0 = no focus request; >0 = focus.
  const [latexFocusTick, setLatexFocusTick] = useState(0)
  const elRef = useRef<HTMLCanvasElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const fcRef = useRef<FabricCanvas | null>(null)
  // Identity of the object a Properties field is currently editing. Captured on
  // focus, cleared on blur. Every setter (setRefX/setContentLeft/…) resolves
  // its target through `editedTarget()` = `editTargetRef.current ?? getActiveObject()`,
  // so as long as this ref holds A, a commit always lands on A — even if the
  // panel has already re-rendered for B and `cbRef.current` now points to B's
  // handler (because B's handler also calls `editedTarget()` internally).
  const editTargetRef = useRef<any>(null)
  // Guards against re-attaching the capture-phase mousedown listener on the
  // Fabric upper canvas — attachEvents() can be called more than once.
  const captureMousedownAttachedRef = useRef(false)
  const canvasHist = useRef<{ past: string[]; future: string[] }>({ past: [], future: [] })
  const skipHist = useRef(false)
  // Guards against rapid-fire Undo/Redo while a loadFromJSON is still settling
  // (it is async): a second call would snapshot the half-loaded canvas and
  // poison the stacks, and the skipHist flag would race. Pending restore is
  // ignored until the in-flight one finishes.
  const undoInFlightRef = useRef(false)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // "Grid" toggles whether the grid overlay is drawn; "Snap to grid" toggles
  // whether objects quantise to the grid while dragging. They are independent
  // (you can show the grid without snapping, or snap without seeing it).
  const gridVisibleRef = useRef(true)
  const snapToGridRef = useRef(false)
  const smartGuidesRef = useRef(false)
  // While an async loadFromJSON is in flight, any save must be suppressed so a
  // React 18 StrictMode unmount (which fires before the load resolves) cannot
  // overwrite the persisted content with the still-empty canvas.
  const loadingRef = useRef(false)
  const [ready, setReady] = useState(false)
  const [gridVisible, setGridVisible] = useState(() => {
    try { return localStorage.getItem('ctt-canvas-gridVisible') !== '0' } catch { return true }
  })
  const [snapToGrid, setSnapToGrid] = useState(() => {
    try { return localStorage.getItem('ctt-canvas-snapToGrid') === '1' } catch { return false }
  })
  const [smartGuides, setSmartGuides] = useState(() => {
    try { return localStorage.getItem('ctt-canvas-smartGuides') === '1' } catch { return false }
  })
  // Which of the 9 content-box points the Position X/Y fields refer to, and
  // which point stays pinned when W/H are edited. Defaults to 'tl' so the
  // panel behaves exactly as it did before the widget was added.
  const [refPoint, setRefPoint_] = useState<RefPoint>(() => {
    try {
      const v = localStorage.getItem('ctt-canvas-refPoint') as RefPoint | null
      if (v && (REF_POINTS as readonly string[]).includes(v)) return v
    } catch {}
    return 'tl'
  })
  const setRefPoint = (v: RefPoint) => {
    setRefPoint_(v)
    try { localStorage.setItem('ctt-canvas-refPoint', v) } catch {}
  }
  // Mirror of `refPoint` for Fabric event handlers (onMoving) that are bound
  // once at doc load and would otherwise capture a stale value.
  const refPointRef = useRef<RefPoint>(refPoint)
  // Aspect-ratio lock for the W/H fields in the Properties panel: when on,
  // editing one dimension scales the other to preserve the object's ratio.
  const [aspectLock, setAspectLock] = useState(() => {
    try { return localStorage.getItem('ctt-canvas-aspectLock') === '1' } catch { return false }
  })
  const setAspectLock_ = (v: boolean) => {
    setAspectLock(v)
    try { localStorage.setItem('ctt-canvas-aspectLock', v ? '1' : '0') } catch {}
  }
  useEffect(() => { localStorage.setItem('ctt-canvas-gridVisible', gridVisible ? '1' : '0') }, [gridVisible])
  useEffect(() => { localStorage.setItem('ctt-canvas-snapToGrid', snapToGrid ? '1' : '0') }, [snapToGrid])
  useEffect(() => { localStorage.setItem('ctt-canvas-smartGuides', smartGuides ? '1' : '0') }, [smartGuides])
  // Repaint the Fabric pasteboard to follow the theme (dark canvas in dark mode)
  // so the margin around the page isn't a bright gray when the app is dark.
  useEffect(() => {
    const fc = fcRef.current
    if (!fc) return
    const col = theme === 'dark' ? '#1a1c22' : '#f5f5f5'
    if (fc.backgroundColor !== col) {
      fc.backgroundColor = col
      fc.requestRenderAll()
    }
  }, [theme])
  // Grid spacing (px) and arrow-key nudge step (px). Both live in the Page
  // panel. The grid is drawn from the canvas origin (0,0) at this spacing, and
  // snapping rounds to the same lines, so they stay in sync.
  const [gridSize, setGridSize_] = useState(() => {
    try { const v = parseInt(localStorage.getItem('ctt-canvas-gridSize') ?? '', 10); if (v >= 2) return v } catch {}
    return DEFAULT_GRID
  })
  const setGridSize = (v: number) => { setGridSize_(v); localStorage.setItem('ctt-canvas-gridSize', String(v)) }
  const gridSizeRef = useRef(DEFAULT_GRID)
  const [arrowStep, setArrowStep_] = useState(() => {
    try { const v = parseInt(localStorage.getItem('ctt-canvas-arrowStep') ?? '', 10); if (v >= 1) return v } catch {}
    return 1
  })
  const setArrowStep = (v: number) => { setArrowStep_(v); localStorage.setItem('ctt-canvas-arrowStep', String(v)) }
  const arrowStepRef = useRef(1)
  const [exportDpi, setExportDpi] = useState(300)
  // Alignment always targets the current selection (align relative to each
  // other), matching the default vector-editor behaviour. The "align to artboard"
  // toggle was removed at the user's request.
  // User-saved custom page-size presets (persisted in localStorage), merged
  // into the built-in PAGE_PRESETS dropdown.
  const [customPresets, setCustomPresets] = useState<PagePreset[]>(() => {
    try {
      const raw = localStorage.getItem('ctt_custom_presets')
      return raw ? (JSON.parse(raw) as PagePreset[]) : []
    } catch {
      return []
    }
  })
  const saveCurrentAsPreset = () => {
    const mmW = Math.round(pxToUnit(pageWpx, exportDpi, 'mm'))
    const mmH = Math.round(pxToUnit(pageHpx, exportDpi, 'mm'))
    const name = window.prompt('Preset name', `${mmW} × ${mmH} mm`)
    if (!name) return
    const p: PagePreset = {
      id: `custom_${Date.now()}`,
      label: `${name} (${mmW} × ${mmH} mm)`,
      wMm: mmW,
      hMm: mmH,
    }
    const next = [...customPresets, p]
    setCustomPresets(next)
    try {
      localStorage.setItem('ctt_custom_presets', JSON.stringify(next))
    } catch {
      /* ignore quota errors */
    }
  }
  const allPresets = [...PAGE_PRESETS, ...customPresets]
  // Mirrors clipboardRef so the Paste button can enable/disable reactively.
  const [hasClip, setHasClip] = useState(false)
  // Viewport zoom level (percentage), shown in the bottom bar and driven by
  // wheel / keyboard / buttons. Not persisted — it's a view setting, not content.
  const [zoomPct, setZoomPct] = useState(100)
  // Publication page size (the white "canvas" rectangle), in canvas pixels.
  // Refs mirror the state so the one-shot mount-effect closures (resize,
  // guides, snapping, image placement) always read the live value.
  // PAGE_W / PAGE_H are the default *page* size; the canvas (artboard) is the
  // page plus a 2*M pasteboard reserve on every side, so the grid extends well
  // beyond the page.
  const [pageWpx, setPageWpx] = useState(PAGE_W)
  const [pageHpx, setPageHpx] = useState(PAGE_H)
  // Unit for the width/height inputs and the export resolution.
  const [unit, setUnit] = useState<PageUnit>('px')
  // Decimal places shown in the W/H/X/Y coordinate inputs (object panel).
  // Adjustable from the Page panel; default 1 so fractional coordinates are
  // visible and editable. Persisted so it sticks across sessions.
  const [coordPrecision, setCoordPrecision_] = useState<number>(() => {
    try { const v = parseInt(localStorage.getItem('ctt-canvas-coordPrecision') ?? '', 10); if (v >= 0 && v <= 6) return v } catch {}
    return 1
  })
  const setCoordPrecision = (v: number) => { setCoordPrecision_(v); try { localStorage.setItem('ctt-canvas-coordPrecision', String(v)) } catch {} }
  const pageWpxRef = useRef(PAGE_W)
  const pageHpxRef = useRef(PAGE_H)
  // Page background colour (the fill of the white page rect). Persisted with
  // the document so reopening keeps the chosen colour. Default white.
  const [pageColor, setPageColor] = useState('#ffffff')
  const pageColorRef = useRef('#ffffff')
  // Export the figure with a transparent background (drop the page colour).
  // Persisted alongside the page settings.
  const [pageTransparent, setPageTransparent] = useState(false)
  const pageTransparentRef = useRef(false)
  // Smart-guide (vector-editor-style) state: temporary non-interactive line
  // objects drawn while dragging, removed on mouse:up.
  const guidesRef = useRef<FabricObject[]>([])
  // Smart-guide hysteresis: once a guide line has "stuck" to an axis we keep
  // it engaged until the cursor travels well past the snap threshold, so the
  // line doesn't strobe on/off as the pointer hovers near the boundary.
  // Remembered guide line per axis while an object is "stuck" to it, PLUS the
  // index of the object point (0=left,1=centre,2=right for x; same for y) that
  // was aligned. Remembering the point index is what stops the glue from
  // flipping between the object's left/centre/right edge as it moves — that
  // flip was the "object flies away" bug. xi/yi are undefined until a stick is
  // first established.
  const guideStickRef = useRef<{
    x: number | null
    y: number | null
    xi?: number
    yi?: number
  }>({ x: null, y: null })
  // Cache of STATIC alignment target lines (artboard edges/center + every OTHER
  // object), built ONCE per drag instead of on every object:moving frame. Other
  // objects don't move during a single object drag, so their lines stay valid;
  // only the moving object's own 3 points (tX/tY) are recomputed each frame
  // (cheap). This removes the per-frame O(N) getBoundingRect over all objects —
  // the main perf cost that made smart guides stutter with many objects.
  // Keyed by the moving object so a different target (or a freshly drawn shape)
  // triggers a rebuild; invalidated on each mouse:down as well.
  const snapLinesRef = useRef<{ x: number[]; y: number[]; forObj: FabricObject } | null>(null)
  // On-canvas rounded-corner drag handle for rectangles (Canvas #657f). A
  // single shared Control instance is attached to every rect's `controls`
  // map; dragging it rewrites the rect path so the corners stay round.
  const cornerRadiusCtrlRef = useRef<Control | null>(null)
  const getCornerRadiusControl = (): Control => {
    if (!cornerRadiusCtrlRef.current) {
      cornerRadiusCtrlRef.current = new Control({
        x: 0,
        y: -0.5,
        offsetY: -20,
        sizeX: 14,
        sizeY: 14,
        cursorStyle: 'ns-resize',
        actionHandler: (_e: unknown, transform: any, x: number, y: number) => {
          const target = transform.target as FabricObject
          if (!isCornerRadiusShape(target)) return false
          let R = 0
          if (isPolyStar(target)) {
            // Measure R against the STABLE sharp top vertex (geometric centre −
            // circumradius), NOT bbox.top: rounding cuts the tips, so bbox.top
            // moves down as R grows — reading it back makes R collapse (and for
            // a star's sharp points, oscillate) every frame. cy/ry come from the
            // commit-time `_shapeCy/_shapeRy`; y is the pointer's scene Y.
            const a = target as any
            const cy = (a._shapeCy as number) ?? (a.top + a.height / 2)
            const ry = (a._shapeRy as number) ?? (a.width / 2)
            R = Math.max(0, Math.min(y - (cy - ry), ry))
          } else {
            const w = (target as any).width || 0
            const h = (target as any).height || 0
            const inv = fabric.util.invertTransform((target as any).calcTransformMatrix())
            const local = fabric.util.transformPoint(new Point(x, y), inv)
            R = Math.max(0, Math.min(local.y + h / 2, Math.min(w, h) / 2))
          }
          setCornerR(target, R)
          bump()
          fcRef.current?.renderAll()
          return true
        },
        render: (ctx: CanvasRenderingContext2D, left: number, top: number) => {
          ctx.save()
          ctx.beginPath()
          ctx.arc(left, top, 7, 0, Math.PI * 2)
          ctx.fillStyle = '#ffffff'
          ctx.fill()
          ctx.lineWidth = 1.5
          ctx.strokeStyle = '#2563eb'
          ctx.stroke()
          ctx.restore()
        },
      })
    }
    return cornerRadiusCtrlRef.current
  }
  const ensureCornerHandle = (o: FabricObject) => {
    if (!isCornerRadiusShape(o)) return
    const ctrls = (o as any).controls as Record<string, Control> | undefined
    if (ctrls && ctrls.cornerRadius) return
    // Fabric shares one controls map on the prototype; copy it per-rect so the
    // handle is added only to this rectangle and not to every object on the
    // canvas (mutating the shared map would leak it everywhere).
    ;(o as any).controls = { ...(ctrls || {}), cornerRadius: getCornerRadiusControl() }
  }
  // In-app clipboard for Ctrl/Cmd+C / V / X (Fabric clones).
  const clipboardRef = useRef<FabricObject[]>([])
  // Bumped to force the side panel (Outliner / Properties) to re-read the live
  // Fabric objects whenever selection or geometry changes.
  const [, setTick] = useState(0)
  const bump = () => setTick((t) => t + 1)
  // ---- PPT-style image cropping -------------------------------------------
  // Crop mode overlays a draggable HTML crop frame on the selected image and
  // stores the window in the image's clipPath (getCropWindow/applyCropWindow,
  // module scope). While active the Fabric canvas is non-interactive; the
  // overlay handles the pointer. Rotation is excluded (needs an axis-aligned
  // local frame) — the entry point warns instead.
  const workspaceRef = useRef<HTMLDivElement>(null)
  const [cropMode, setCropMode] = useState(false)
  const cropRef = useRef<{ obj: LinkedImage; start: CropWindow; hadClip: boolean } | null>(null)
  const cropDragRef = useRef<
    | { mode: 'handle'; handle: string; sx: number; sy: number; sw: CropWindow }
    | { mode: 'pan'; sx: number; sy: number; sl: number; st: number }
    | null
  >(null)

  const cropOnMouseDown = (e: React.MouseEvent, handle: string | null) => {
    const c = cropRef.current
    const fc = fcRef.current
    if (!c || !fc) return
    e.preventDefault()
    e.stopPropagation()
    const p = fc.getPointer(e.nativeEvent)
    if (handle) {
      cropDragRef.current = { mode: 'handle', handle, sx: p.x, sy: p.y, sw: getCropWindow(c.obj) }
    } else {
      cropDragRef.current = { mode: 'pan', sx: p.x, sy: p.y, sl: c.obj.left ?? 0, st: c.obj.top ?? 0 }
    }
  }

  // Window handlers while a crop drag is in flight. Pointer deltas are canvas
  // (viewport) pixels; converting to the image's local space divides by
  // zoom·scale (signed scale makes flipped images drag the right way).
  const cropOnMove = (e: MouseEvent) => {
    const d = cropDragRef.current
    const c = cropRef.current
    const fc = fcRef.current
    if (!d || !c || !fc) return
    const p = fc.getPointer(e)
    const dx = p.x - d.sx
    const dy = p.y - d.sy
    const zoom = fc.getZoom() || 1
    if (d.mode === 'pan') {
      // Dragging INSIDE the frame pans the image (shows a different region).
      c.obj.set({ left: d.sl + dx / zoom, top: d.st + dy / zoom })
      c.obj.setCoords()
      fc.renderAll()
      bump()
      return
    }
    const s = c.obj.scaleX || 1
    const dlx = dx / (zoom * s)
    const dly = dy / (zoom * s)
    const win: CropWindow = { ...d.sw }
    // Keep the OPPOSITE edge pinned: dragging an edge moves only that edge
    // (delta), while the window centre shifts by delta/2. A corner drag moves
    // its two edges and pins the opposite corner.
    switch (d.handle) {
      case 'tl': win.left += dlx / 2; win.width -= dlx; win.top += dly / 2; win.height -= dly; break
      case 'tr': win.left += dlx / 2; win.width += dlx; win.top += dly / 2; win.height -= dly; break
      case 'bl': win.left += dlx / 2; win.width -= dlx; win.top += dly / 2; win.height += dly; break
      case 'br': win.left += dlx / 2; win.width += dlx; win.top += dly / 2; win.height += dly; break
      case 'ml': win.left += dlx / 2; win.width -= dlx; break
      case 'mr': win.left += dlx / 2; win.width += dlx; break
      case 'mt': win.top += dly / 2; win.height -= dly; break
      case 'mb': win.top += dly / 2; win.height += dly; break
    }
    applyCropWindow(c.obj, clampCropWindow(win, c.obj))
    fc.renderAll()
    bump()
  }
  const cropOnUp = () => { cropDragRef.current = null }

  const enterCrop = () => {
    const fc = fcRef.current
    const sel = fc?.getActiveObject()
    if (!fc || !isImageObject(sel)) return
    const img = sel as LinkedImage
    const ang = ((img.angle || 0) % 360 + 360) % 360
    if (ang > 0.01 && ang < 359.99) {
      useCanvasExportStore.getState().notify(t('canvas.cropRotateHint'))
      return
    }
    cropRef.current = { obj: img, start: getCropWindow(img), hadClip: !!img.clipPath }
    fc.discardActiveObject()
    fc.selection = false
    fc.skipTargetFind = true
    fc.renderAll()
    setCropMode(true)
    bump()
  }
  const exitCrop = (apply: boolean) => {
    const fc = fcRef.current
    const c = cropRef.current
    // Never leave the app stuck in crop mode: restore the canvas and exit in
    // `finally` even if one of the steps below throws (e.g. a selection
    // handler) — otherwise the overlay stays up and the "Done" tap appears to
    // do nothing.
    try {
      if (fc) {
        if (!apply && c) {
          // Cancel → restore the original window; if the image never had a
          // clipPath, drop the one we created so nothing lingers.
          if (c.hadClip) applyCropWindow(c.obj, c.start)
          else { (c.obj as any).clipPath = null; (c.obj as any).dirty = true }
        }
        fc.selection = true
        fc.skipTargetFind = false
        if (apply && c) {
          // Bake the crop into the image (bbox collapses to the crop region),
          // then keep it selected and snapshot one undo step so Ctrl+Z
          // restores the pre-crop state.
          bakeCropToImage(c.obj)
          fc.setActiveObject(c.obj)
          pushHist()
        }
        fc.renderAll()
      }
    } catch (err) {
      console.warn('[Canvas] exitCrop failed', err)
    } finally {
      cropRef.current = null
      setCropMode(false)
      bump()
      if (apply) scheduleSave()
    }
  }
  const resetCrop = () => {
    const c = cropRef.current
    if (!c) return
    applyCropWindow(c.obj, { left: 0, top: 0, width: c.obj.width || 1, height: c.obj.height || 1 })
    fcRef.current?.renderAll()
    bump()
  }

  // While crop mode is active, a drag may continue past the overlay edge —
  // listen on the window and stop on release.
  useEffect(() => {
    if (!cropMode) return
    // Freeze canvas zoom/pan while cropping: intercept the wheel in the
    // capture phase so Fabric never sees it (otherwise the overlay would
    // drift away from the image it is editing).
    const rootEl = workspaceRef.current
    const stopWheel = (e: WheelEvent) => { e.preventDefault(); e.stopPropagation() }
    if (rootEl) rootEl.addEventListener('wheel', stopWheel, { capture: true, passive: false })
    window.addEventListener('mousemove', cropOnMove)
    window.addEventListener('mouseup', cropOnUp)
    return () => {
      if (rootEl) rootEl.removeEventListener('wheel', stopWheel, { capture: true } as EventListenerOptions)
      window.removeEventListener('mousemove', cropOnMove)
      window.removeEventListener('mouseup', cropOnUp)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cropMode])

  // The publication grid — a SINGLE, zoom- and pan-aware system drawn on the
  // Fabric lower canvas. It is NOT a Fabric object (and was never a Pattern
  // fill — Pattern fills get bilinear-interpolated by the browser on every
  // viewport transform, which made the lines permanently blurry). Instead it is
  // painted as crisp vector lines in the `after:render` hook (see
  // drawGridOverlay), aligned to the canvas-space viewport transform and
  // snapped to device pixels so the lines stay razor-sharp at any zoom. It
  // covers the visible region of the whole canvas (white page AND the gray
  // pasteboard) within the fixed universe (-10000,-10000)→(10000,10000), so the
  // page and the pasteboard share one aligned grid. Because it lives only on
  // the live canvas (never in the scene graph), it is automatically excluded
  // from every export (PNG/SVG/PDF/EPS/TIFF).
  const ensureGrid = () => {
    const fc = fcRef.current
    if (!fc) return
    // Drop any legacy grid object left over from the old Pattern approach.
    fc.getObjects()
      .filter((o) => (o as { name?: string }).name === '__grid')
      .forEach((o) => fc.remove(o))
    // Force a repaint so after:render re-paints (or clears) the overlay.
    fc.renderAll()
  }
  // Right-click context menu: screen coords, or null when closed.
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const closeMenu = () => setMenu(null)
  // Outliner (layer list) right-click menu: `{o, idx}` is set when the menu was
  // opened on a specific layer row, otherwise it's a background click.
  const [outlinerMenu, setOutlinerMenu] = useState<{
    x: number
    y: number
    target?: { o: FabricObject; idx: number }
  } | null>(null)
  const closeOutlinerMenu = () => setOutlinerMenu(null)
  // Outliner "Move" submenu: lists every folder/group the source object can be
  // moved into, plus a "Background" entry that moves it out of all folders.
  const [moveMenu, setMoveMenu] = useState<{
    x: number
    y: number
    source: FabricObject
  } | null>(null)
  const closeMoveMenu = () => setMoveMenu(null)
  // Shared "New Folder" glyph (folder outline + plus) — used by the Outliner
  // header button, the Outliner right-click menu, and the Move submenu so the
  // icon stays visually identical everywhere.
  const newFolderIcon = (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
      <line x1="12" y1="10" x2="12" y2="16" />
      <line x1="9" y1="13" x2="15" y2="13" />
    </svg>
  )
  // All folders/groups in the document that `source` could be reparented into.
  // Excludes the source itself, its own descendants (no nesting into self), and
  // its current parent (already there). Walks both top level and nested groups.
  const collectReparentTargets = (source: FabricObject): FabricObject[] => {
    const fc = fcRef.current
    if (!fc) return []
    const cur = (source as unknown as { group?: FabricObject }).group
    const out: FabricObject[] = []
    const walk = (objs: FabricObject[]) => {
      for (const o of objs) {
        if (o === source) continue
        if (isDescendantOf(o, source)) continue
        if (o.type === 'group') {
          if (o === cur) continue
          out.push(o)
          const kids = (o as unknown as { _objects?: FabricObject[] })._objects
          if (kids) walk(kids)
        }
      }
    }
    walk(fc.getObjects())
    return out
  }
  // Outliner context-menu row with an optional icon and right-aligned shortcut hint.
  const ctxRow = (
    label: string,
    hint: string | undefined,
    onClick: () => void,
    icon?: React.ReactNode,
  ) => (
    <button className="ctx-item" onClick={onClick}>
      <span
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: '100%',
          gap: 18,
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {icon}
          {label}
        </span>
        {hint ? (
          <span style={{ opacity: 0.55, fontSize: 11, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
            {hint}
          </span>
        ) : null}
      </span>
    </button>
  )
  // Live cursor read-out (top-left overlay). We write straight to the DOM node
  // on every mouse:move to avoid a React re-render on each pointer sample.
  const coordRef = useRef<HTMLSpanElement | null>(null)
  // Live world-space cursor position, kept current on every mouse:move so the
  // "Add" menu (Shift+A) can place new shapes exactly under the cursor.
  const mouseWorldRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  // Live screen-space cursor position (clientX/Y), used to anchor the Add menu
  // popup at the cursor when Shift+A is pressed.
  const mouseClientRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  // Wraps the left-toolbox "Add" button so the Add menu (portaled to <body>)
  // treats the button as "inside" — this stops the long-press release that
  // opens the menu from instantly dismissing it.
  const addBtnRef = useRef<HTMLSpanElement>(null)
  // Outliner drag-reorder: the display index currently being dragged.
  const dragIdxRef = useRef<number | null>(null)
  // Outliner inline rename: the display index being edited and its draft value.
  const [editObj, setEditObj] = useState<{ idx: number; val: string } | null>(null)
  // Collapsed state for Outliner folders/groups (object-identity keyed).
  const [collapsedFolders, setCollapsedFolders] = useState<Set<FabricObject>>(new Set())
  const collapsedFoldersRef = useRef<Set<FabricObject>>(collapsedFolders)
  useEffect(() => { collapsedFoldersRef.current = collapsedFolders }, [collapsedFolders])
  const toggleFolderCollapse = (o: FabricObject) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev)
      if (next.has(o)) next.delete(o)
      else next.add(o)
      return next
    })
  }
  // Outliner multi-select (Ctrl/Cmd+click). Implemented with React state — NOT
  // Fabric ActiveSelection — because this Fabric build has no
  // addToActiveSelection, and building an ActiveSelection of folder children
  // would detach them from their folder via Group.enterGroup. Each entry keeps
  // its display index at selection time for convenience (highlight + re-derive).
  const [outlinerSel, setOutlinerSel] = useState<{ obj: FabricObject; idx: number }[]>([])
  const outlinerSelRef = useRef<{ obj: FabricObject; idx: number }[]>([])
  useEffect(() => { outlinerSelRef.current = outlinerSel }, [outlinerSel])
  // Batch-rename dialog state (opened from the right-click menu or Ctrl/Cmd+F2
  // when 2+ Outliner rows are selected).
  const [batchRenameOpen, setBatchRenameOpen] = useState(false)
  const [batchName, setBatchName] = useState('')
  const [batchSuffix, setBatchSuffix] = useState(false)
  // Clear the Outliner multi-selection (e.g. when a single canvas object is
  // clicked, or the canvas selection changes underneath it).
  const clearOutlinerSel = () => { outlinerSelRef.current = []; setOutlinerSel([]) }
  // Active toolbox tool. 'direct' is the old "edit path" anchor-editing mode.
  type Tool = 'select' | 'direct' | 'pen' | 'curvature' | 'line' | 'arc' | 'shape' | 'text' | 'pan' | 'cut' | 'eyedropper' | 'table'
  const [tool, setTool] = useState<Tool>('select')
  const toolRef = useRef<Tool>('select')
  // Table-insert dialog state + the scene point where the table should land.
  const [tableDialogOpen, setTableDialogOpen] = useState(false)
  const [tableRows, setTableRows] = useState(3)
  const [tableCols, setTableCols] = useState(3)
  const tablePlacePtRef = useRef<{ x: number; y: number } | null>(null)
  // Phone-web profile (web build + mobile viewport) disables vertex editing.
  const isPhoneWeb = useResponsiveStore((s) => s.isPhoneWeb)
  const handlesRef = useRef<FabricObject[]>([])
  const editPathObjRef = useRef<Path | null>(null)
  // Cross-path vertex editing (direct-select): every path currently showing its
  // vertex handles, keyed by a stable per-path `_editId`. `editPathObjRef` is
  // the PRIMARY (last-clicked) path — used by the Properties panel.
  const editPathsRef = useRef<Map<number, Path>>(new Map())
  const nextEditIdRef = useRef(0)
  const dragHandleRef = useRef<FabricObject | null>(null)
  // Marquee (box-select) state for direct mode: start + current scene point,
  // the on-canvas selection rect, and whether Shift was held at start (union).
  const marqueeRef = useRef<{ sx: number; sy: number; cx: number; cy: number; shift: boolean; rect: FabricObject | null } | null>(null)
  // Vertex editor: bezier control points are hidden until their anchor is
  // selected. `selectedAnchorRef` holds the GLOBAL key `${editId}:${ci}:${pi}`
  // of the chosen anchor; `guideLinesRef` holds the anchor→control "arms";
  // `anchorHandleMap` maps a global anchor key to its handle.
  const selectedAnchorRef = useRef<string | null>(null)
  // Multi-select of anchor vertices (direct-select tool): the full set of
  // GLOBAL `${editId}:${ci}:${pi}` keys currently selected — so anchors can be
  // selected ACROSS multiple paths. `selectedAnchorRef` stays the ACTIVE
  // (last-clicked) anchor — used for control-arm reveal + the Properties panel.
  const selectedAnchorsRef = useRef<Set<string>>(new Set())
  const guideLinesRef = useRef<FabricObject[]>([])
  const anchorHandleMapRef = useRef<Map<string, FabricObject>>(new Map())

  // Stable per-path edit id (assigned once; also used to key handles/selection
  // across multiple edited paths).
  const editIdOf = (p: Path): number => {
    const pp = p as unknown as { _editId?: number }
    if (pp._editId === undefined) pp._editId = ++nextEditIdRef.current
    return pp._editId
  }
  // Global anchor key `${editId}:${ci}:${pi}` — unique across all edited paths.
  const gkey = (p: Path, ci: number, pi: number): string =>
    `${editIdOf(p)}:${ci}:${pi}`
  // Resolve a global anchor key back to its owner path + local indices.
  const parseKey = (key: string): { p: Path | null; ci: number; pi: number } => {
    const i = key.indexOf(':')
    const j = key.lastIndexOf(':')
    return {
      p: editPathsRef.current.get(Number(key.slice(0, i))) ?? null,
      ci: Number(key.slice(i + 1, j)),
      pi: Number(key.slice(j + 1)),
    }
  }
  // Drag-modifier gesture state: Ctrl/Cmd = duplicate, Shift = axis-align.
  // Modifiers are read LIVE during the drag (not just at mousedown), so the
  // effect can start OR cancel when the key is pressed/released mid-drag.
  // mouse:down / mouse:move / object:moving / mouse:up cooperate through this.
  const gestureRef = useRef<{
    obj: FabricObject
    left: number
    top: number
    pointerDownX: number
    pointerDownY: number
    startPointerX: number
    startPointerY: number
    dupActive: boolean
    cloneCreated: boolean
    drivingOriginal: boolean
    clone: FabricObject | null
  } | null>(null)
  // Last known scene pointer, tracked on every move/down so the Esc handler can
  // re-baseline a gesture (it only has a KeyboardEvent, which carries no pointer).
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null)
  // Vertex handle currently under the pointer (direct mode). Used to morph it
  // from a circle into a square while hovered, and to keep it square while the
  // same handle is being dragged.
  const hoverHandleRef = useRef<FabricObject | null>(null)
  // Pan-tool drag state: when the 'pan' tool is active, dragging the canvas
  // moves the viewport instead of selecting objects.
  const panDragRef = useRef<{ active: boolean; x: number; y: number }>({ active: false, x: 0, y: 0 })
  // When a touch gesture is driving the pan tool, this is true. It prevents the
  // Fabric-converted `mouse:move` pan handler (below) from ALSO panning, which
  // would double the movement (touch events are replayed as mouse events by
  // Fabric, so both paths would fire for the same finger drag).
  const touchPanActiveRef = useRef(false)
  // Pen / curvature draft state.
  const penPtsRef = useRef<PenPt[]>([])
  const penPreviewRef = useRef<Path | null>(null) // solid, placed portion
  const penAimRef = useRef<Path | null>(null) // dashed rubber-band to cursor
  const penDotsRef = useRef<FabricObject[]>([]) // anchor dots at placed vertices
  // Pen-tool anchor editing of EXISTING paths: pooled overlay dots for the
  // hovered path's anchors, plus the single highlight marker (add/delete).
  const penAnchorDotsRef = useRef<FabricObject[]>([])
  const penHoverRef = useRef<{ dot: Circle | null; glyph: Text | null }>({ dot: null, glyph: null })
  // Pen-tool drawing-time anchor snapping: a blue ring shown around the anchor
  // the cursor is about to snap onto, so the user sees where the next vertex
  // will land. Lazy-created and toggled visible/hidden.
  const penSnapMarkerRef = useRef<Circle | null>(null)
  // Pen-tool "continue an existing open path": when the pen starts a stroke on
  // an endpoint of an existing OPEN path we extend THAT path (instead of
  // spawning a new one). penContinueObjRef is the path being extended;
  // penContinueFrom records whether we began at its 'start' or 'end' anchor.
  const penContinueObjRef = useRef<any>(null)
  const penContinueFromRef = useRef<'start' | 'end' | null>(null)
  // Knife/scissors tool: a live "break anchor" marker shown at the exact point
  // where the path would split as the cursor hovers over it, so the user sees
  // where the cut will land before clicking.
  const knifePreviewRef = useRef<Circle | null>(null)
  // Pool of small dots shown at a path's existing on-curve anchor points while
  // the scissors tool hovers over it, so the user can see (and snap to) them.
  const knifeAnchorsRef = useRef<Circle[]>([])
  const penCursorRef = useRef<{ x: number; y: number } | null>(null)
  // Line / arc draft state.
  const lineStartRef = useRef<{ x: number; y: number } | null>(null)
  const arcCenterRef = useRef<{ x: number; y: number } | null>(null)
  // Shape (rect/ellipse/arrow/polygon/star) draft state.
  const shapeStartRef = useRef<{ x: number; y: number } | null>(null)
  const shapeKindRef = useRef<ShapeKind>('rect')
  // Unified Add-tool pending placement. Set when a shape is picked from the Add
  // menu; the next canvas clicks define the geometry instead of an immediate
  // drop at the cursor. `start` is null until the first click (toolbox path,
  // two clicks: start then end); for the Shift+A path it is pre-seeded with the
  // world cursor at menu-open time, so only the end click is needed.
  const pendingAddRef = useRef<{ kind: AddKind; start: { x: number; y: number } | null } | null>(null)
  // World-space cursor captured at the moment the Shift+A text menu opens, used
  // as the pre-seeded start point for that one-click placement variant.
  const addStartWorldRef = useRef<{ x: number; y: number } | null>(null)
  // Unsnapped cursor world position captured the moment the Add menu opens
  // (Shift+A / right-click). Used as the table's drop point so it lands exactly
  // where the menu was summoned, regardless of later mouse movement.
  const addMenuWorldRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  // Eyedropper: the most recently "picked up" visual style, applied to any
  // object created afterwards (shapes / lines / arcs / text) when no explicit
  // target was selected at pick time.
  const pickupStyleRef = useRef<Record<string, unknown> | null>(null)
  // "Remember last drawing style": the most recent stroke / fill / font the user
  // set on an object is re-applied to every newly drawn shape / text. Persisted
  // to localStorage so it survives reloads (see rememberStyle below).
  // useRef takes a VALUE, not a lazy initialiser (unlike useState) — passing the
  // reader function would store the function itself, so it is invoked here.
  const lastStyleRef = useRef<Record<string, unknown> | null>(
    (() => {
      try {
        const raw = localStorage.getItem('ctt-canvas-lastStyle')
        if (raw) return JSON.parse(raw) as Record<string, unknown>
      } catch {}
      return null
    })(),
  )
  const rememberStyle = (prop: string, val: unknown) => {
    const STYLE_PROPS = ['fill', 'stroke', 'strokeWidth', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'textAlign']
    if (!STYLE_PROPS.includes(prop)) return
    const cur = lastStyleRef.current ? { ...lastStyleRef.current } : {}
    cur[prop] = val
    lastStyleRef.current = cur
    try { localStorage.setItem('ctt-canvas-lastStyle', JSON.stringify(cur)) } catch {}
  }
  // The destination object for the Eyedropper: captured the moment the tool is
  // entered (the currently/last-selected object). Stored in a ref (rather than
  // read via getActiveObject at click time) because Fabric discards the active
  // object on the click that picks the source — so the ref is the only stable
  // handle to the object we want to restyle.
  const eyedropperDestRef = useRef<any>(null)
  // The object that was active BEFORE the current click — used by the
  // Eyedropper so clicking one shape can restyle the previously-selected one.
  const prevSelectionRef = useRef<any>(null)
  // Hidden <input type=file> used by the "Place Image" action to embed a
  // raster (png/jpg) into the canvas.
  const placeImageInputRef = useRef<HTMLInputElement | null>(null)
  // Go-to-coordinate inputs (page-space X / Y).
  const gotoXRef = useRef<HTMLInputElement | null>(null)
  const gotoYRef = useRef<HTMLInputElement | null>(null)
  // Stable holder for the latest refreshGraphImages implementation. The dataset
  // subscription (registered once per mount) calls this via the ref so it always
  // resolves to a defined function — even under React StrictMode double-invoke or
  // HMR, where a plain hoisted function declaration captured in a closure could
  // otherwise be reported as "refreshGraphImages is not defined".
  const graphRefreshRef = useRef<((changedIds?: Set<string>) => void) | null>(null)
  // Stable holder for the effect-scoped refreshSketch (RDKit re-depiction of a
  // linked Sketcher figure), so the component-scope "Update now" action can call it.
  const refreshSketchRef = useRef<((o: LinkedImage, molfile: string) => Promise<void>) | null>(null)

  useEffect(() => {
    gridVisibleRef.current = gridVisible
    ensureGrid()
  }, [gridVisible])

  useEffect(() => {
    snapToGridRef.current = snapToGrid
  }, [snapToGrid])

  useEffect(() => {
    refPointRef.current = refPoint
  }, [refPoint])

  useEffect(() => {
    smartGuidesRef.current = smartGuides
  }, [smartGuides])

  useEffect(() => {
    gridSizeRef.current = gridSize
    // The grid is painted in after:render, so a repaint redraws it at the new
    // spacing. Guard against running before the canvas exists.
    fcRef.current?.renderAll()
  }, [gridSize])

  useEffect(() => {
    arrowStepRef.current = arrowStep
  }, [arrowStep])

  // Serialise the live canvas for the undo/redo stacks, stripping the
  // non-content grid overlay (its Pattern fill would otherwise bloat every
  // snapshot with a data URL; the grid is deterministically rebuilt from
  // `gridOn` + page size after each load). The structural chrome (white page
  // border, page-size carrier) is kept so loadFromJSON restores a complete
  // canvas.
  const snapshot = (): string => {
    const fc = fcRef.current
    if (!fc) return '{}'
    // Expose __pageMeta for this serialisation (same reason as saveContentNow:
    // toObject() drops excludeFromExport objects, which would strip pw/ph and
    // make undo silently reset the page size carrier).
    const pm = fc.getObjects().find((o) => (o as { name?: string }).name === '__pageMeta')
    let pmExposed = false
    if (pm) {
      pmExposed = true
      ;(pm as unknown as FabricObject).set({ excludeFromExport: false })
    }
    const o = fc.toObject(['selectable', 'evented', 'name', 'graphMeta', 'pw', 'ph', 'pageColor', 'pageTransparent', 'sourceDocId', 'sourceType', 'linked', 'arrowType', 'startArrowSize', 'endArrowSize', 'strokeDashArray', 'strokeLineCap', 'geomBounds', '_cornerR', '_shapeCx', '_shapeCy', '_shapeRx', '_shapeRy', 'latex', 'latexColor', 'latexFontSize', 'latexFont', 'isFolder'])
    if (pmExposed && pm) {
      ;(pm as unknown as FabricObject).set({ excludeFromExport: true })
    }
    // Keep only the structural chrome (`__border` + `__pageMeta`); every other
    // `__` overlay is transient (grid pattern, pen/knife drafts, anchor + snap
    // markers, vertex handles). Their live refs are dropped by clearHandles() /
    // clearPenAnchors(), so a snapshot that carried them would restore orphans
    // no code owns any more — un-selectable dots stuck on the page.
    const objs = (o.objects as Array<{ name?: string }>).filter((x) => {
      const n = x.name
      if (typeof n === 'string' && n.startsWith('__')) return n === '__border' || n === '__pageMeta'
      return true
    })
    o.objects = objs
    return JSON.stringify(o)
  }

  const pushHist = () => {
    if (skipHist.current) return
    const fc = fcRef.current
    if (!fc) return
    canvasHist.current.past.push(snapshot())
    if (canvasHist.current.past.length > 100) canvasHist.current.past.shift()
    canvasHist.current.future = []
  }

  // Migrate rect/ellipse objects to the outward-stroke model (centred origin,
  // `__outwardStroke`). Idempotent: it simply re-centres the object on its
  // current bounding-box centre, which is a no-op once already migrated.
  const migrateStrokeModel = (fc: any) => {
    if (!fc) return
    fc.getObjects().forEach((obj: any) => {
      // Harden the hidden page-size carrier so a legacy/stale doc that
      // serialized it with Fabric's default opaque-black fill can never paint
      // the "phantom point" at world (0,0) — page coords (-120,-120). Force the
      // non-painting flags on every load regardless of what the JSON carried.
      if (obj.name === '__pageMeta') {
        obj.set({
          visible: false,
          fill: 'transparent',
          strokeWidth: 0,
          selectable: false,
          evented: false,
          excludeFromExport: true,
        })
        return
      }
      if (obj.name === 'rect' || obj.name === 'ellipse') {
        const r = obj.getBoundingRect()
        obj.set({
          originX: 'center',
          originY: 'center',
          left: r.left + r.width / 2,
          top: r.top + r.height / 2,
          __outwardStroke: true,
          objectCaching: false,
        })
        obj.setCoords()
      }
      // Arrows: recompute left/top from the absolute path commands so the start
      // point stays exactly on the pressed position even for non-right-down
      // drags. Old docs stored left = start, which Fabric misaligns because it
      // positions a Path by its bounding-box top-left, not by the start point.
      if (obj.name === 'arrow' && Array.isArray(obj.path) && obj.path.length) {
        try { (obj as any)._setPath(obj.path, true) } catch { /* noop */ }
        obj.setCoords()
      }
      // Arrows with configurable heads need caching off so arrowheads don't
      // get clipped by the cache canvas (which is sized to the path bbox).
      // Back-compat: old docs stored arrow presence as a boolean (startArrow/
      // endArrow); convert to a per-end size (size > 0 means "has an arrow").
      if ((obj.startArrow || obj.endArrow || (obj.startArrowSize as number) > 0 || (obj.endArrowSize as number) > 0) && obj.objectCaching !== false) {
        if (obj.startArrow && !((obj.startArrowSize as number) > 0)) obj.startArrowSize = 16
        if (obj.endArrow && !((obj.endArrowSize as number) > 0)) obj.endArrowSize = 16
        obj.objectCaching = false
      }
      // geomBounds paths (pen / line / arc / cut) keep caching off, otherwise
      // the centred stroke that extends beyond the geometry box is clipped by
      // the cache canvas (sized to the geometry-only bbox). applyGeomBounds
      // sets this at creation, but on document reload / undo the object is
      // rebuilt from JSON and objectCaching reverts to Fabric's default (true)
      // unless we re-apply it here.
      if ((obj as any).geomBounds && obj.objectCaching !== false) {
        ;(obj as any).objectCaching = false
      }
    })
  }

  const undoCanvas = () => {
    const fc = fcRef.current
    if (!fc || undoInFlightRef.current) return
    // Coalescing: several call sites push the POST-operation state
    // (onObjChange fires after object:added/removed/modified, and a few manual
    // pushHist() calls run after the mutation). Such a frame equals the live
    // canvas, so restoring it would be a silent no-op undo. Drop those
    // redundant frames first, then pop the previous state.
    const curSnap = snapshot()
    while (
      canvasHist.current.past.length > 0 &&
      canvasHist.current.past[canvasHist.current.past.length - 1] === curSnap
    ) {
      canvasHist.current.past.pop()
    }
    if (canvasHist.current.past.length === 0) return
    clearHandles()
    editPathObjRef.current = null
    editPathsRef.current.clear()
    guidesRef.current.forEach((g) => fc.remove(g))
    guidesRef.current = []
    canvasHist.current.future.push(curSnap)
    const json = canvasHist.current.past.pop() as string
    skipHist.current = true
    undoInFlightRef.current = true
    fc.loadFromJSON(json)
      .then(() => {
        migrateStrokeModel(fc)
        // Undo frames now carry __pageMeta again — sync the page-size
        // refs/state from the restored carrier so later saves/exports and the
        // size UI stay consistent with the undone page geometry.
        const pm = fc.getObjects().find((o) => (o as { name?: string }).name === '__pageMeta') as { pw?: number; ph?: number } | undefined
        if (pm && pm.pw && pm.ph) {
          pageWpxRef.current = pm.pw
          pageHpxRef.current = pm.ph
          setPageWpx(pm.pw)
          setPageHpx(pm.ph)
        }
        fc.renderAll()
        skipHist.current = false
        undoInFlightRef.current = false
        ensureGrid()
        bump()
        // Persist the undone content to the doc, otherwise a tab switch or
        // reopen restores the pre-undo content and the undo "doesn't stick".
        scheduleSave()
      })
      .catch(() => {
        // A failed restore must NOT leave skipHist stuck true — every later
        // pushHist / onObjChange would be swallowed (undo + autosave dead).
        skipHist.current = false
        undoInFlightRef.current = false
        console.warn('[Canvas] undo loadFromJSON failed')
      })
  }
  const redoCanvas = () => {
    const fc = fcRef.current
    if (!fc || undoInFlightRef.current) return
    // Symmetric coalescing: an undo that found nothing to restore still pushed
    // the current frame onto `future`; drop leading frames equal to the live
    // canvas before restoring the real one.
    const curSnap = snapshot()
    while (
      canvasHist.current.future.length > 0 &&
      canvasHist.current.future[0] === curSnap
    ) {
      canvasHist.current.future.shift()
    }
    if (canvasHist.current.future.length === 0) return
    clearHandles()
    editPathObjRef.current = null
    editPathsRef.current.clear()
    guidesRef.current.forEach((g) => fc.remove(g))
    guidesRef.current = []
    canvasHist.current.past.push(curSnap)
    const json = canvasHist.current.future.shift() as string
    skipHist.current = true
    undoInFlightRef.current = true
    fc.loadFromJSON(json)
      .then(() => {
        migrateStrokeModel(fc)
        // Symmetric page-size sync for redo (see undoCanvas).
        const pm = fc.getObjects().find((o) => (o as { name?: string }).name === '__pageMeta') as { pw?: number; ph?: number } | undefined
        if (pm && pm.pw && pm.ph) {
          pageWpxRef.current = pm.pw
          pageHpxRef.current = pm.ph
          setPageWpx(pm.pw)
          setPageHpx(pm.ph)
        }
        fc.renderAll()
        skipHist.current = false
        undoInFlightRef.current = false
        ensureGrid()
        bump()
        scheduleSave()
      })
      .catch(() => {
        skipHist.current = false
        undoInFlightRef.current = false
        console.warn('[Canvas] redo loadFromJSON failed')
      })
  }

  // Expose this viewer's local (Fabric) undo/redo to the global shortcut
  // dispatcher, which routes Undo/Redo to whichever viewer the mouse is over.
  useEffect(() => {
    viewerActions.register(docId, { undo: undoCanvas, redo: redoCanvas })
    return () => viewerActions.unregister(docId)
  }, [docId, undoCanvas, redoCanvas])

  // Serialise the live canvas (minus the non-interactive page border) and stash
  // it on the project doc so a tab switch doesn't discard the user's work.
  const saveContentNow = () => {
    // Never clobber the persisted content while a load is still settling.
    if (loadingRef.current) return
    const fc = fcRef.current
    if (!fc) return
    // Keep the page-size carrier in sync with the live (possibly resized) value
    // so an undo snapshot can't leave a stale size in the saved file.
    const meta = fc.getObjects().find((o) => (o as { name?: string }).name === '__pageMeta')
    if (meta) {
      meta.set({ pw: pageWpxRef.current, ph: pageHpxRef.current })
      meta.setCoords()
    }
    // Fabric's toObject() silently drops `excludeFromExport` objects, which
    // used to strip __pageMeta (and its pw/ph) from the saved JSON — the page
    // size then reset to the default on every reload. Expose it for this one
    // serialisation, then restore the flag (exports still exclude it).
    let metaExposed = false
    if (meta) {
      metaExposed = true
      ;(meta as unknown as FabricObject).set({ excludeFromExport: false })
    }
    const obj = fc.toObject(['selectable', 'evented', 'name', 'graphMeta', 'pw', 'ph', 'pageColor', 'pageTransparent', 'sourceDocId', 'sourceType', 'linked', 'arrowType', 'startArrowSize', 'endArrowSize', 'strokeDashArray', 'strokeLineCap', 'geomBounds', '_cornerR', '_shapeCx', '_shapeCy', '_shapeRx', '_shapeRy', 'latex', 'latexColor', 'latexFontSize', 'latexFont', 'isFolder'])
    if (metaExposed && meta) {
      ;(meta as unknown as FabricObject).set({ excludeFromExport: true })
    }
    // Persist viewport transform (zoom + pan) so it survives reload.
    ;(obj as any).__viewport = fc.viewportTransform ? [...fc.viewportTransform] : undefined
    // Drop every `__`-prefixed overlay (page border, smart guides, grid, pen /
    // knife drafts, anchor + snap markers, vertex handles). Only the
    // `__pageMeta` carrier round-trips, because it stores the page size/colour.
    // An explicit deny-list used to be here, but every new overlay name had to
    // be remembered — the ones that were missed got written into the project and
    // came back on reload as un-selectable, un-deletable phantom dots.
    const objs = (obj.objects as Array<{ name?: string }>).filter((o) => {
      const n = o.name
      if (typeof n === 'string' && n.startsWith('__')) return n === '__pageMeta'
      return true
    })
    obj.objects = objs
    // backgroundColor is always '#f5f5f5' at init — don't persist/restore it,
    // as loadFromJSON may call clearContext before the lower canvas is ready.
    delete (obj as any).backgroundColor
    useProjectStore.getState().setCanvasContent(docId, JSON.stringify(obj))
  }
  const scheduleSave = () => {
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(saveContentNow, 400)
  }

  // Resize the publication page (white area) to the given pixel dimensions and
  // persist the new size via the hidden __pageMeta object.
  //
  // NOTE: this deliberately does NOT touch the canvas ELEMENT size. The element
  // always matches its host container (see resizeToWorkspace) because all
  // navigation goes through the Fabric viewport transform + the custom thin
  // scrollbars. Resizing the element to `page + 2*M` used to cover the host
  // only when the page happened to be at least as large as the viewport;
  // narrowing the right panel (or any window resize that made the viewport
  // wider than the page) left an unpainted strip on the right whose width
  // tracked the page size.
  const applyPageSize = (wPx: number, hPx: number) => {
    const w = Math.max(1, Math.round(wPx))
    const h = Math.max(1, Math.round(hPx))
    setPageWpx(w)
    setPageHpx(h)
    pageWpxRef.current = w
    pageHpxRef.current = h
    const fc = fcRef.current
    if (!fc) return
    const border = fc.getObjects().find((o) => (o as { name?: string }).name === '__border')
    if (border) {
      border.set({ width: w, height: h })
      border.setCoords()
    }
    let meta = fc.getObjects().find((o) => (o as { name?: string }).name === '__pageMeta')
    if (!meta) {
      meta = new Rect({
        left: 0,
        top: 0,
        width: 1,
        height: 1,
        name: '__pageMeta',
        selectable: false,
        evented: false,
        excludeFromExport: true,
        // Data-only carrier: it must never paint. Fabric's default fill is
        // opaque black, so without these a 1x1 black dot appears at world
        // (0,0) — i.e. page coords (-120,-120) — the "phantom point".
        visible: false,
        fill: 'transparent',
        strokeWidth: 0,
        pw: w,
        ph: h,
        pageColor: pageColorRef.current,
        pageTransparent: pageTransparentRef.current,
      })
      fc.add(meta)
    } else {
      meta.set({ pw: w, ph: h })
      meta.setCoords()
    }
    fc.renderAll()
    // Re-create the grid overlay at the new page size.
    ensureGrid()
    scheduleSave()
  }

  // Apply a new page background colour: update state + ref, repaint the page
  // rect, persist it on the __pageMeta carrier, and schedule a save.
  const applyPageColor = (color: string) => {
    const c = color || '#ffffff'
    pageColorRef.current = c
    setPageColor(c)
    const fc = fcRef.current
    if (!fc) return
    const border = fc.getObjects().find((o) => (o as { name?: string }).name === '__border')
    if (border) {
      border.set({ fill: c })
      border.setCoords()
    }
    const meta = fc.getObjects().find((o) => (o as { name?: string }).name === '__pageMeta')
    if (meta) meta.set({ pageColor: c })
    fc.renderAll()
    scheduleSave()
  }

  useEffect(() => {
    if (!elRef.current) return
    let alive = true
    // Seed the element at the host's size when the layout is already available;
    // resizeToWorkspace() re-confirms it right below. The element is NEVER sized
    // from the page — see the notes on applyPageSize / resizeToWorkspace.
    const host = scrollRef.current
    const canvas = new FabricCanvas(elRef.current, {
      width: host?.clientWidth || pageWpxRef.current + 2 * M,
      height: host?.clientHeight || pageHpxRef.current + 2 * M,
      // Gray pasteboard behind the white page rect. When objects are dragged to
      // the pasteboard, they're still visible on this solid background.
      backgroundColor: pasteboardColor(),
      preserveObjectStacking: true,
    })
    fcRef.current = canvas
    ;(window as any).__canvas = canvas
    ;(window as any).__Fabric = fabric
    // Hard world-bound on navigation: wrap setViewportTransform so that EVERY pan
    // or zoom (wheel, pinch, scrollbar, space-drag, zoom buttons, file-restore)
    // is clamped to keep the visible region inside [-WORLD_BOUND, WORLD_BOUND] on
    // both axes. Fabric's own setZoom / zoomToPoint / relativePan call back into
    // this same method, so they are covered automatically — no per-call edits.
    const _origSetVP = canvas.setViewportTransform.bind(canvas)
    ;(canvas as any).setViewportTransform = (vpt: number[]) => {
      clampViewportToWorld(canvas, vpt as TMat2D)
      return _origSetVP(vpt as TMat2D)
    }
    setReady(true)

    // Direct mode owns its own selection lifecycle (handle grab / empty-space
    // marquee / manual deselect on mouse:up). Fabric's default "click empty →
    // clear selection" must NOT run, or it would tear down the vertex handles
    // the moment a marquee starts. Return false while a session is active.
    // (Direct mode also runs with skipTargetFind=true, so Fabric never sets an
    // active object — only vertices are selectable there.)
    const origShouldClear = canvas._shouldClearSelection.bind(canvas)
    ;(canvas as unknown as { _shouldClearSelection: (e: unknown, t: unknown) => boolean })
      ._shouldClearSelection = ((e: unknown, t: unknown) => {
        if (toolRef.current === 'direct' && editPathObjRef.current) return false
        return origShouldClear(e as never, t as never)
      })

    // Subtle accent-colored selection rectangle with dashed outline.
    canvas.selectionColor = 'rgba(83,74,183,0.08)'
    canvas.selectionBorderColor = '#534ab7'
    canvas.selectionLineWidth = 1.5
    canvas.selectionDashArray = [6, 4]

    // Crisp vector grid overlay. Painted directly on the lower canvas in
    // `after:render` so it tracks zoom/pan and stays pixel-sharp (a Fabric
    // Pattern fill would blur on every viewport transform). Lines are snapped
    // to device pixels; the grid lives only on the live canvas, so it never
    // enters any export.
    const drawGridOverlay = () => {
      const fc = fcRef.current
      if (!fc || !gridVisibleRef.current) return
      if (fc.backgroundColor !== pasteboardColor()) fc.backgroundColor = pasteboardColor()
      const lower = fc.lowerCanvasEl
      const ctx = fc.contextContainer
      if (!lower || !ctx) return
      const dpr = fc.getRetinaScaling()
      const W = lower.width // device px
      const H = lower.height // device px
      const vpt = fc.viewportTransform
      const zoom = vpt[0]
      if (!zoom) return
      const cssW = W / dpr
      const cssH = H / dpr
      // Visible region expressed in canvas-space coordinates.
      const x0 = -vpt[4] / zoom
      const y0 = -vpt[5] / zoom
      const x1 = x0 + cssW / zoom
      const y1 = y0 + cssH / zoom
      // Clamp to the fixed grid universe so panning far away still shows grid,
      // but we never try to draw the full 20000×20000.
      const G0 = -10000
      const G1 = 10000
      const ax0 = Math.max(x0, G0)
      const ay0 = Math.max(y0, G0)
      const ax1 = Math.min(x1, G1)
      const ay1 = Math.min(y1, G1)
      if (ax1 < ax0 || ay1 < ay0) return
      const g = gridSizeRef.current
      const startX = Math.floor(ax0 / g) * g
      const startY = Math.floor(ay0 / g) * g
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, 0, 0) // draw in raw device pixels
      ctx.strokeStyle = 'rgba(51,65,85,0.15)'
      ctx.lineWidth = Math.max(1, Math.round(dpr)) // ~1 css px
      ctx.beginPath()
      for (let x = startX; x <= ax1; x += g) {
        const sx = (x * zoom + vpt[4]) * dpr
        ctx.moveTo(sx, 0)
        ctx.lineTo(sx, H)
      }
      for (let y = startY; y <= ay1; y += g) {
        const sy = (y * zoom + vpt[5]) * dpr
        ctx.moveTo(0, sy)
        ctx.lineTo(W, sy)
      }
      ctx.stroke()
      ctx.restore()
    }
    canvas.on('after:render', (opt: { ctx: CanvasRenderingContext2D }) => {
      // renderTop() (selection drag) also fires after:render, but only clears
      // the UPPER canvas. If we draw the grid on the LOWER canvas each frame,
      // the semi-transparent grid lines compound → progressive darkening.
      if (opt.ctx !== canvas.contextContainer) return
      drawGridOverlay()
    })

    // Make the canvas *element* (the "Background" region) fill the whole
    // workspace, growing with the pane. The page geometry (PAGE_W/PAGE_H, the
    // gray page rect, guides, alignment) stays fixed — only the element grows,
    // so a set Background colour now covers the entire workspace. We never
    // shrink below the page size, so scrolling still reveals the full page on
    // small windows.
    const resizeToWorkspace = () => {
      const fc = fcRef.current
      const host = scrollRef.current
      if (!fc || !host) return
      // Size the canvas to EXACTLY the host (viewport) box. Navigation is done
      // purely through the Fabric viewport transform (wheel / drag / the custom
      // thin scrollbars), so the canvas must match the visible viewport — never
      // grow to the page size. Growing it made the canvas overflow `scrollRef`
      // (which is now `overflow:hidden`), leaving page content outside the
      // clipped window unreachable and spawning native scrollbars that overlap
      // the custom ones at the corner.
      const w = host.clientWidth
      const h = host.clientHeight
      if (fc.width !== w || fc.height !== h) {
        fc.setDimensions({ width: w, height: h })
        fc.renderAll()
        // The grid overlay is sized to the full canvas; rebuild it so it keeps
        // covering the (possibly grown) workspace after a resize.
        ensureGrid()
      }
    }
    const ro = new ResizeObserver(resizeToWorkspace)
    if (scrollRef.current) ro.observe(scrollRef.current)
    resizeToWorkspace()

    // IMPORTANT: always target the *live* Fabric canvas via fcRef.current, never
    // the `canvas` closure. In React 18 StrictMode (npm run dev) the mount effect
    // runs twice; the first mount's canvas is disposed in cleanup, so an image
    // whose async onload resolves against the closed-over canvas would land on a
    // dead instance and never appear. fcRef.current always points at the live one.
    // Fabric's loadFromJSON image revival reliably parses base64 data URLs;
    // the `;utf8,` form can fail to revive, so normalise SVGs to base64.
    // `svgToDataUrl` is a module-level helper (defined above).
    const addImage = (imageData: string, kind: ExportKind, opts?: ExportMeta) => {
      if (!fcRef.current) return
      const isSvg = kind === 'sketch' || kind === 'flow'
      const src = isSvg ? svgToDataUrl(imageData) : imageData
      const img = new Image()
      img.onload = () => {
        const fc = fcRef.current
        if (!fc) return
        const fabricImg = new FabricImage(img, {
          left: 80,
          top: 80,
          name: kind,
        }) as LinkedImage
        // Exports often carry canvas-sized transparent padding — trim it so
        // the selection border hugs the visible picture.
        trimTransparentMargin(fabricImg, img)
        const meta = opts?.meta
        if (meta) fabricImg.graphMeta = meta
        // Linkage: remember the source doc so the figure can re-render when the
        // source changes and double-click can jump back to its viewer. A dashed
        // blue outline marks it as linked (stripped on export).
        if (opts?.linked && opts.sourceDocId && opts.sourceType) {
          fabricImg.sourceDocId = opts.sourceDocId
          fabricImg.sourceType = opts.sourceType
          fabricImg.linked = true
          fabricImg.noteChunkId = opts.noteChunkId
        }
        // Place at the image's ORIGINAL pixel size — do NOT downscale to a
        // fraction of the page. A previous half-page cap silently shrank every
        // figure wider than half the page, so exports from other viewers (and
        // direct image imports) never appeared at original size.
        // Snapshot the PRE-insertion state and suppress onObjChange's automatic
        // pushHist (fired by fc.add) so this programmatic image insert is a
        // single, persistable undo step — matches addSvg/placeImage.
        pushHist()
        skipHist.current = true
        fc.add(fabricImg)
        fc.setActiveObject(fabricImg)
        skipHist.current = false
        fc.renderAll()
        scheduleSave(); bump()
      }
      img.onerror = () => {
        console.error('[Canvas] failed to load exported image')
        useCanvasExportStore.getState().notify('Failed to load image; not added to canvas')
      }
      img.src = src
    }

    // Import an SVG as REAL vector objects (paths/rects/…) via Fabric's native
    // SVG parser, so viewBox / sizing is handled correctly and the figure stays
    // crisp and editable. Rasterising an SVG through an <img> breaks when the
    // file lacks explicit width/height (renders at 0×0 → invisible).
    // `fixSvgCentralBaseline` (module level) corrects ECharts' baseline quirk.
    const addSvg = async (svgText: string, opts?: ExportMeta) => {
      // Do NOT capture `fc` before the await. Under React 18 StrictMode (npm run
      // dev) the mount effect runs twice and disposes the FIRST canvas instance,
      // so a `fc` captured here would be a dead canvas and the imported figure
      // would vanish. Read fcRef.current AFTER the async parse (as addImage
      // already does inside its img.onload) so we always add to the canvas
      // instance that actually survived.
      if (!fcRef.current) return
      try {
        const parsed = await loadSVGFromString(fixSvgCentralBaseline(svgText))
        const fc = fcRef.current
        if (!fc) return
        const items = (parsed.objects ?? []).filter((o): o is FabricObject => o != null)
        if (items.length === 0) {
          useCanvasExportStore.getState().notify('SVG contained no drawable elements')
          return
        }
        const group = util.groupSVGElements(items, parsed.options)
        // Place at the SVG's ORIGINAL size (its intrinsic width/height or, when
        // only a viewBox is present, its user-unit bounding box). A previous
        // half-page cap shrank every figure wider than half the page, so
        // viewer exports arrived smaller than original — that cap is removed.
        group.set({ left: 80, top: 80 })
        group.setCoords()
        // Item 7: keep the linkage metadata on the editable Group so double-click
        // can jump back to the source viewer and live refresh still finds it.
        if (opts?.linked && opts.sourceDocId && opts.sourceType) {
          const linked = group as unknown as {
            sourceDocId?: string
            sourceType?: ExportSourceType
            linked?: boolean
            graphMeta?: unknown
            noteChunkId?: string
          }
          linked.sourceDocId = opts.sourceDocId
          linked.sourceType = opts.sourceType
          linked.linked = true
          linked.noteChunkId = opts.noteChunkId
          // Keep the full plot config on the object so the canvas can re-render
          // the figure when its source dataset changes (same as addImage does
          // for the raster PNG path). GraphViewer relies on this for live refresh.
          if (opts.meta) linked.graphMeta = opts.meta
        }
        // Snapshot the PRE-import state, then suppress onObjChange's automatic
        // pushHist (fired by fc.add) so the SVG import is a single undo step —
        // same root cause as the boolean fix.
        pushHist()
        skipHist.current = true
        fc.add(group)
        fc.setActiveObject(group)
        skipHist.current = false
        fc.renderAll()
        // Persist so the imported vector survives save/reload.
        scheduleSave(); bump()
      } catch (err) {
        console.error('[Canvas] failed to parse SVG', err)
        useCanvasExportStore.getState().notify('Failed to parse SVG; not added to canvas')
      }
    }

    // Allow the Python terminal (Pyodide) to push a rendered figure (PNG data
    // URL) into this canvas. Registered globally so ConsolePanel can call it
    // after a Python run. Reuses addImage so the figure enters history/save and
    // is placed as the active object.
    ;(window as any).__cttAddCanvasImage = (dataUrl: string) => {
      addImage(dataUrl, 'plot')
    }

    // Swap an image's source while keeping its on-canvas display size, position
    // and rotation intact. Used by the linkage re-render paths.
    const applyImageSource = (o: LinkedImage, dataUrl: string): Promise<void> =>
      new Promise((resolve) => {
        const ow = o.getScaledWidth()
        const ol = o.left
        const ot = o.top
        const oa = o.angle
        const done = () => {
          const natW = o.width || 1
          const scale = ow / natW
          o.set({ scaleX: scale, scaleY: scale, left: ol, top: ot, angle: oa })
          o.setCoords()
          resolve()
        }
        const p = o.setSrc(dataUrl) as unknown as Promise<unknown> | undefined
        if (p && typeof p.then === 'function') p.then(done).catch(() => resolve())
        else done()
      })

    // Re-draw a linked Sketcher figure from its (changed) source MOL via the
    // RDKit sidecar, keeping the object's size/placement.
    const refreshSketch = async (o: FabricObject, molfile: string) => {
      try {
        const svg = await molToSvg(molfile, 400)
        const fc = fcRef.current
        if (!fc) return
        // Item 7: a linked Sketcher figure may now be an editable Group (the new
        // import path). Rebuild the vector Group in place — preserving its
        // placement, scale and linkage metadata — instead of swapping an image
        // source (which only works for a rasterised LinkedImage).
        if (o.type === 'group' || o instanceof Group) {
          const { objects, options } = await loadSVGFromString(svg)
          const items = (objects ?? []).filter((x): x is FabricObject => x != null)
          if (items.length === 0) return
          const fresh = util.groupSVGElements(items, options)
          const src = o as unknown as {
            sourceDocId?: string
            sourceType?: ExportSourceType
            linked?: boolean
            noteChunkId?: string
          }
          const linked = fresh as unknown as {
            sourceDocId?: string
            sourceType?: ExportSourceType
            linked?: boolean
            noteChunkId?: string
          }
          linked.sourceDocId = src.sourceDocId
          linked.sourceType = src.sourceType
          linked.linked = src.linked
          linked.noteChunkId = src.noteChunkId
          fresh.set({
            left: o.left,
            top: o.top,
            scaleX: o.scaleX,
            scaleY: o.scaleY,
            angle: o.angle,
          })
          fresh.setCoords()
          fc.remove(o)
          pushHist()
          skipHist.current = true
          fc.add(fresh)
          skipHist.current = false
          fc.renderAll()
          scheduleSave(); bump()
          return
        }
        await applyImageSource(o as LinkedImage, svgToDataUrl(svg))
        skipHist.current = true
        fc.renderAll()
        skipHist.current = false
        scheduleSave()
      } catch (e) {
        console.warn('[Canvas] sketch linkage refresh failed', e)
      }
    }
    refreshSketchRef.current = refreshSketch

    // Consume any export that targets this specific canvas (set by the
    // Export-to-Canvas modal, even if the canvas was just opened).
    const tryConsume = () => {
      const q = useCanvasExportStore.getState().queued
      if (q && q.canvasId === docId) {
        // The fabric canvas must exist before we can drop the figure. If it
        // isn't ready yet (e.g. a brand-new canvas whose mount/effect order
        // races the queued export), bail out WITHOUT clearing the queue so a
        // later on-mount/`subscribe` trigger retries. Clearing here would
        // silently drop the figure.
        if (!fcRef.current) return
        // Item 7: route Sketcher exports ('sketch') and any SVG payload (e.g.
        // GraphViewer's 2D chart, now exported as vector SVG) through the SVG
        // path so the figure lands as REAL editable vector objects (a Fabric
        // Group of paths/rects/text) instead of a static raster image. Raster
        // payloads (PNG: Moleculer, 3D GraphViewer, Python plots) go to
        // addImage. We detect by content as well as kind so a single 'graph'
        // kind can be either vector (2D) or raster (3D WebGL) without a 2nd kind.
        const d = q.imageData
        const isSvg =
          q.kind === 'svg' ||
          q.kind === 'flow' ||
          q.kind === 'sketch' ||
          d.trimStart().startsWith('<svg') ||
          d.trimStart().startsWith('<?xml') ||
          d.startsWith('data:image/svg')
        // Consume exactly once, then defer the ACTUAL insertion to the next
        // animation frame. This is the crux of the "new canvas, 2D import
        // missing on first try" fix: under React 18 StrictMode (npm run dev)
        // the mount effect runs twice — instance #1 is created, then disposed,
        // then instance #2 (the SURVIVING canvas) is created. The 3D/PNG path
        // already worked because `addImage`'s `img.onload` is a macrotask that
        // fires after paint, i.e. *after* StrictMode has settled, so it always
        // reads the live `fcRef.current` (= canvas #2). The 2D/SVG path used
        // `await loadSVGFromString`, which resumes on a microtask that can fire
        // *before* React finishes flushing the double-mount — so the insertion
        // could target the doomed instance #1 and vanish. Routing the insert
        // through requestAnimationFrame guarantees we only ever read
        // `fcRef.current` once StrictMode has fully settled, i.e. on the
        // surviving canvas #2. rAF is post-commit + post-paint, strictly
        // later than any passive-effect/microtask ordering React may use.
        useCanvasExportStore.getState().clearQueued()
        const run = () => {
          const fc = fcRef.current
          if (!fc) return
          // A source figure's 附加信息 (caption / declaration) and data snapshot
          // are never drawn onto the canvas: EVERY import lands as its OWN chunk
          // in this canvas document's `noteChunks` array (#1373 — no dedupe, no
          // merge: N exports of the same source produce N blocks). The chunk id
          // is stamped onto the inserted figure (noteChunkId) so the chunk's
          // "select" button highlights exactly the figure(s) this import added.
          const note = q.opts?.note?.trim() ?? ''
          const data = q.opts?.data?.trim() ?? ''
          let chunkId: string | undefined
          if (note || data) {
            const proj = useProjectStore.getState()
            const kind: CanvasNoteChunk['kind'] =
              q.kind === 'sketch' ? 'sketch'
              : q.kind === 'molecule' ? 'molecule'
              : q.kind === 'flow' ? 'flow'
              : 'graph'
            const srcId = q.opts?.sourceDocId
            chunkId = `chunk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
            const chunk: CanvasNoteChunk = {
              id: chunkId,
              kind,
              sourceDocId: srcId,
              sourceDocName: srcId ? proj.docs[srcId]?.name : undefined,
              note,
              data: data || undefined,
              createdAt: Date.now(),
              updatedAt: Date.now(),
            }
            proj.setDocNoteChunks(docId, [...(proj.docs[docId]?.noteChunks ?? []), chunk])
          }
          const opts: ExportMeta | undefined = chunkId ? { ...q.opts, noteChunkId: chunkId } : q.opts
          if (isSvg) addSvg(d, opts)
          else addImage(d, q.kind, opts)
        }
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
        else setTimeout(run, 0)
      }
    }
    const unsub = useCanvasExportStore.subscribe((state) => {
      if (state.queued && state.queued.canvasId === docId) tryConsume()
    })

    // Re-render any exported graph whose source dataset changed, so the canvas
    // figure stays in sync with edits made in the DataViewer.
    const unsubDs = useDatasetStore.subscribe((state, prev) => {
      const changed = new Set<string>()
      const prevDs = prev?.datasets ?? {}
      const ids = new Set([...Object.keys(state.datasets), ...Object.keys(prevDs)])
      ids.forEach((id) => {
        if (state.datasets[id] !== prevDs[id]) changed.add(id)
      })
      if (changed.size > 0) {
        graphRefreshRef.current?.(changed)
        // 附加信息 chunk sync (#1373): rebuild graph chunks bound to the
        // changed datasets (note + TSV snapshot).
        syncNoteChunks(changed)
      }
    })

    // Re-render any linked Sketcher figure when its source structure changes
    // (the user edited the molecule in Ketcher). The sidecar redraws the same
    // molecule so the canvas object stays in sync without reopening Ketcher.
    const unsubProj = useProjectStore.subscribe((state, prev) => {
      // 附加信息 chunk sync (#1373): any source-doc change (rename, molecule
      // text, flow model, plot config …) refreshes the inherited chunks. Runs
      // BEFORE the fabric guard — chunk sync is store-only, needs no canvas.
      const syncPrevDocs = prev?.docs
      if (syncPrevDocs) {
        for (const id of Object.keys(state.docs)) {
          if (state.docs[id] !== syncPrevDocs[id]) {
            syncNoteChunks()
            break
          }
        }
      }
      const fc = fcRef.current
      if (!fc || loadingRef.current) return
      const prevDocs = (prev as { docs?: Record<string, { structure?: string }> })?.docs ?? {}
      const objs = fc.getObjects() as LinkedImage[]
      for (const o of objs) {
        if (!o.linked || o.sourceType !== 'sketcher' || !o.sourceDocId) continue
        const cur = state.docs[o.sourceDocId]
        if (!cur) continue
        const newStruct = (cur as { structure?: string }).structure
        if (newStruct && newStruct !== prevDocs[o.sourceDocId]?.structure) {
          refreshSketch(o, newStruct)
        }
      }
    })

    // Keep linked Moleculer thumbnails in sync: a live 3D viewer emits an
    // updated capture via the bus when its source molecule changes.
    const unsubMol = moleculerLinkBus.onThumb((srcDocId, dataUrl) => {
      const fc = fcRef.current
      if (!fc || loadingRef.current) return
      const objs = fc.getObjects() as LinkedImage[]
      let changed = false
      for (const o of objs) {
        if (o.linked && o.sourceType === 'moleculer' && o.sourceDocId === srcDocId) {
          applyImageSource(o, dataUrl).then(() => {
            fc.renderAll()
            scheduleSave()
          })
          changed = true
        }
      }
      if (changed) bump()
    })

    // Re-render linked graph figures when their source graph's *style*
    // (plotConfig) changes in the GraphViewer — not just when the underlying
    // dataset changes. The canvas keeps a snapshot (graphMeta) taken at export
    // time, so without this the figure stays frozen at the old style. We adopt
    // the live config into the stored snapshot and then re-run the SAME proven
    // re-render path used by dataset changes (refreshGraphImages via
    // graphRefreshRef), which redraws every linked graph from its (now updated)
    // graphMeta. Comparing against the object's own graphMeta — rather than the
    // store's previous state — avoids missing updates on any edge timing.
    const unsubGraph = useProjectStore.subscribe((state) => {
      const fc = fcRef.current
      if (!fc || loadingRef.current) return
      const objs = fc.getObjects() as LinkedImage[]
      let changed = false
      for (const o of objs) {
        if (!o.linked || o.sourceType !== 'graph' || !o.sourceDocId) continue
        const cur = state.docs[o.sourceDocId] as { plotConfig?: PlotConfig } | undefined
        if (!cur?.plotConfig) continue
        // Already in sync? (graphMeta was set at export, then kept current.)
        if (cur.plotConfig === o.graphMeta) continue
        o.graphMeta = cur.plotConfig
        changed = true
      }
      if (changed) graphRefreshRef.current?.()
    })

    const addPage = () => {
      // Sweep orphan overlays left in documents saved before the serialiser
      // stripped them (stale pen/knife anchor dots, snap rings, vertex handles,
      // duplicate page borders). Nothing owns their refs after a reload, so they
      // could never be cleared and showed up as immovable stray points. The
      // `__pageMeta` carrier is the one overlay that must survive.
      for (const o of [...canvas.getObjects()]) {
        const n = (o as { name?: string }).name
        if (typeof n === 'string' && n.startsWith('__') && n !== '__pageMeta') canvas.remove(o)
      }
      // The user's "canvas" is a rectangle floating on the gray workspace.
      // Its margin shows the (darker) workspace around it. No stroke — the
      // colour contrast alone separates page from workspace. The page colour
      // (fill) is user-settable and persisted via the __pageMeta carrier.
      const page = new Rect({
        left: M,
        top: M,
        width: pageWpxRef.current,
        height: pageHpxRef.current,
        fill: pageColorRef.current,
        selectable: false,
        evented: false,
        name: '__border',
      })
      canvas.add(page)
      canvas.sendObjectToBack(page)
      // Hidden, non-interactive, non-exported carrier for the current page
      // size so it round-trips through the saved Fabric JSON.
      if (!canvas.getObjects().some((o) => (o as { name?: string }).name === '__pageMeta')) {
        const meta = new Rect({
          left: 0,
          top: 0,
          width: 1,
          height: 1,
          name: '__pageMeta',
          selectable: false,
          evented: false,
          excludeFromExport: true,
          // Data-only carrier — never paint it (see applyPageSize).
          visible: false,
          fill: 'transparent',
          strokeWidth: 0,
          pw: pageWpxRef.current,
          ph: pageHpxRef.current,
          pageColor: pageColorRef.current,
          pageTransparent: pageTransparentRef.current,
        })
        canvas.add(meta)
      }
      // Re-create the grid overlay to match the (default) page size.
      ensureGrid()
    }

    const onObjChange = (e?: { target?: FabricObject }) => {
      // While a duplicate-drag is in progress (skipHist), the clone's add and
      // move fire these events — ignore them so the whole gesture records as a
      // single undo step (see attachEvents' mouse:down/mouse:move/mouse:up).
      if (skipHist.current) return
      // Chrome objects (page border, smart guides, anchor handles, the live
      // pen/line/arc preview) are not user content — never let them into the
      // undo history or trigger a save.
      if (e?.target && isChrome(e.target)) return
      pushHist()
      bump()
      scheduleSave()
    }
    // ---- Smart Guides (vector-editor-style snapping) -------------------------
    const clearGuides = () => {
      const fc = fcRef.current
      if (!fc) return
      skipHist.current = true
      guidesRef.current.forEach((g) => fc.remove(g))
      guidesRef.current = []
      skipHist.current = false
    }
    const addGuide = (orientation: 'v' | 'h', pos: number) => {
      const fc = fcRef.current
      if (!fc) return
      skipHist.current = true
      const g =
        orientation === 'v'
          ? new Line([pos, 0, pos, pageHpxRef.current], {
              stroke: '#0ea5e9',
              strokeWidth: 1,
              strokeDashArray: [4, 4],
              selectable: false,
              evented: false,
            })
          : new Line([0, pos, pageWpxRef.current, pos], {
              stroke: '#0ea5e9',
              strokeWidth: 1,
              strokeDashArray: [4, 4],
              selectable: false,
              evented: false,
            })
      ;(g as { name?: string }).name = '__guide'
      fc.add(g)
      guidesRef.current.push(g)
      skipHist.current = false
    }

    const onMoving = (e: { target?: FabricObject | null }) => {
      // If we're editing a path's vertices, ALWAYS reposition the vertex
      // handles — otherwise they lag behind when any object (including the
      // path itself) is dragged.
      if (editPathObjRef.current) {
        positionHandles(editPathObjRef.current)
      }
      // While a single vertex HANDLE is being dragged, vertex snapping is
      // handled separately (onHandleMove + drawPenSnap) and the path body must
      // not also snap as a whole — so bail out then. But when the whole path
      // body is dragged in direct mode (no handle grabbed), we DO want grid
      // (and object) snapping, so only skip during handle drags.
      if (e.target && e.target === editPathObjRef.current && dragHandleRef.current) {
        return
      }
      const t = e.target
      if (!t) return
      const fc = fcRef.current
      if (!fc) return
      // Axis-align (Shift): constrain the drag to one axis. Read Shift live off
      // the move event so releasing it mid-drag resumes free movement. Only
      // applies while a modifier gesture (recorded on mouse:down) is active.
      const gesture = gestureRef.current
      // Axis-align only when Shift is held AND we're not in duplicate mode
      // (during a duplicate the clone is driven manually with its own Shift
      // handling, and the original is locked so constraining it is pointless).
      const align = !!(gesture && !gesture.dupActive && (e as unknown as { e?: MouseEvent }).e?.shiftKey)
      // Smart-guide (object/artboard) snapping is an independent toggle from
      // "Snap to grid". When it's OFF, never snap to other objects or the
      // artboard and never draw guides — only the grid fallback below may still
      // apply when the grid itself is on. During an axis-aligned drag we also
      // suppress object snapping so it can't fight the constraint with
      // cross-axis guides. When both are off, do nothing.
      const snapObjects = smartGuidesRef.current && !align
      const snapGrid = snapToGridRef.current
      if (!snapObjects && !snapGrid) {
        // No snapping at all — but still honour the axis constraint.
        if (align && gesture) {
          const dx = (t.left ?? 0) - gesture.left
          const dy = (t.top ?? 0) - gesture.top
          if (Math.abs(dx) >= Math.abs(dy)) t.set({ top: gesture.top })
          else t.set({ left: gesture.left })
          t.setCoords()
          fc.renderAll()
        }
        return
      }
      // Guide churn must not pollute undo history or the saved content. Preserve
      // any skipHist the duplicate-gesture already set so it stays true for the
      // whole drag; clear it again only if we turned it on here.
      const wasSkip = skipHist.current
      skipHist.current = true
      clearGuides()
      const SNAP = 6
      // Release (disengage) threshold is WIDER than the engage threshold: once a
      // guide has stuck we keep it until the cursor deviates past 2×SNAP, not
      // just past SNAP. That dead-band stops hand tremor near a guide from
      // flipping the object between snapped and free every frame (the "横跳"
      // the user reported). Engage still happens at SNAP.
      const SNAP_RELEASE = SNAP * 2
      // Object/artboard snapping only runs when smart guides are enabled.
      let gx: number | null = null
      let gy: number | null = null
      if (snapObjects) {
        // CRITICAL: Fabric sets target.left/top from the pointer WITHOUT
        // refreshing the cached `aCoords` before firing `object:moving`, and
        // getBoundingRect() reads those STALE coords (the PREVIOUS frame's
        // snapped position, not the current pointer position). That one-frame
        // lag turns the snap into a recurrence F_n = D_n − F_{n−1}, so the
        // object oscillates between "on the line" and "D px off" EVERY frame —
        // the exact "snapped ↔ unsnapped jitter" (and, at large D, "fly away").
        // Refresh coords first so we measure the object's CURRENT position.
        t.setCoords()
        const tb = t.getBoundingRect()
        const tX = [tb.left, tb.left + tb.width / 2, tb.left + tb.width]
        const tY = [tb.top, tb.top + tb.height / 2, tb.top + tb.height]
        // Candidate alignment lines: artboard edges/center + every OTHER object.
        // These are STATIC during a single drag (other objects don't move), so
        // build them ONCE per gesture and reuse — avoids calling getBoundingRect
        // on every object every frame, which is what made smart guides stutter
        // with many objects.
        if (!snapLinesRef.current || snapLinesRef.current.forObj !== t) {
          const xT: number[] = [M, M + pageWpxRef.current / 2, M + pageWpxRef.current]
          const yT: number[] = [M, M + pageHpxRef.current / 2, M + pageHpxRef.current]
          canvasObjects().forEach((o) => {
            if (o === t) return
            if (o.visible === false) return
            const b = o.getBoundingRect()
            xT.push(b.left, b.left + b.width / 2, b.left + b.width)
            yT.push(b.top, b.top + b.height / 2, b.top + b.height)
          })
          snapLinesRef.current = { x: xT, y: yT, forObj: t }
          // A new moving object => a fresh drag: clear hysteresis so we don't
          // start "stuck" to a guide left over from a previous drag.
          guideStickRef.current = { x: null, y: null }
        }
        const xT = snapLinesRef.current.x
        const yT = snapLinesRef.current.y
        const stick = guideStickRef.current
        // Snap X — Schmitt-trigger (engage at SNAP, release only past
        // SNAP_RELEASE) so hand tremor near a guide can't flick the object
        // between snapped and free. While stuck we KEEP gluing to the SAME
        // remembered line AND the SAME object edge (xi), so the object stays
        // pinned and never flips between its left/centre/right edge (which was
        // the "object flies away" bug). A fresh approach only engages at SNAP,
        // and we only re-search once the object leaves the release band.
        let dx = 0
        if (stick.x !== null) {
          const sx = stick.x
          const vi = stick.xi ?? 1
          const v = tX[vi] ?? tX[1]
          const d = Math.abs(sx - v)
          if (d <= SNAP_RELEASE) {
            // Pinned: pull the remembered edge back onto the line. Stable
            // because both sx and vi are fixed for this stick.
            gx = sx
            dx = sx - v
          }
          // else (d > SNAP_RELEASE): drop the stick, fall through to search.
        }
        if (gx === null) {
          let bestX = SNAP + 1
          tX.forEach((v, vi) => {
            xT.forEach((tv) => {
              const d = Math.abs(tv - v)
              if (d < bestX) {
                bestX = d
                dx = tv - v
                gx = tv
                stick.xi = vi
              }
            })
          })
        }
        // Safety net: a snap delta larger than the release band is anomalous
        // (e.g. a transient non-finite bounding rect). Never apply it or the
        // object would jump across the canvas — skip snapping this axis instead.
        const dxOk = Number.isFinite(dx) && Math.abs(dx) <= SNAP_RELEASE
        if (gx !== null && dxOk) { t.set({ left: (t.left ?? 0) + dx }); stick.x = gx }
        else { stick.x = null; stick.xi = undefined }
        // Snap Y — same Schmitt-trigger + remembered-edge logic.
        let dy = 0
        if (stick.y !== null) {
          const sy = stick.y
          const vi = stick.yi ?? 1
          const v = tY[vi] ?? tY[1]
          const d = Math.abs(sy - v)
          if (d <= SNAP_RELEASE) {
            gy = sy
            dy = sy - v
          }
        }
        if (gy === null) {
          let bestY = SNAP + 1
          tY.forEach((v, vi) => {
            yT.forEach((tv) => {
              const d = Math.abs(tv - v)
              if (d < bestY) {
                bestY = d
                dy = tv - v
                gy = tv
                stick.yi = vi
              }
            })
          })
        }
        const dyOk = Number.isFinite(dy) && Math.abs(dy) <= SNAP_RELEASE
        if (gy !== null && dyOk) { t.set({ top: (t.top ?? 0) + dy }); stick.y = gy }
        else { stick.y = null; stick.yi = undefined }
        // Draw guides for whatever snapped.
        if (gx !== null) addGuide('v', gx)
        if (gy !== null) addGuide('h', gy)
      }
      // Grid fallback: when nothing object-snapped (or smart guides are off)
      // and the grid is on, quantise to the grid. The snapped anchor is the
      // ACTIVE reference point (the 9-grid pick), read from the object's content
      // box so it is correct for ANY Fabric origin. Objects in this app use a
      // 'center' origin, so t.left is the CENTRE — naively rounding t.left would
      // snap the centre (not the chosen corner) to the grid, which is exactly
      // the mismatch the 9-grid is meant to control. This matches refPageXY and
      // the Position panel's X/Y inputs. (Reads refPointRef, not the state,
      // because onMoving is bound once at doc load and would see a stale pick.)
      if (gx === null && gy === null && snapGrid) {
        const g = gridSizeRef.current
        // Snap the ACTIVE reference point (the 9-grid pick) — rotation-aware,
        // so a rotated object's corner/edge snaps to the grid at its actual
        // (rotated) world position. Reads refPointRef (not the state) because
        // onMoving is bound once at doc load and would see a stale pick.
        const cur = refWorldXY(t, refPointRef.current)
        const snappedX = Math.round(cur.x / g) * g
        const snappedY = Math.round(cur.y / g) * g
        t.set({
          left: (t.left ?? 0) + (snappedX - cur.x),
          top: (t.top ?? 0) + (snappedY - cur.y),
        })
      }
      // Axis-align constraint: after snapping, force the off-axis component
      // back to its drag-start value.
      if (align && gesture) {
        const dx = (t.left ?? 0) - gesture.left
        const dy = (t.top ?? 0) - gesture.top
        if (Math.abs(dx) >= Math.abs(dy)) t.set({ top: gesture.top })
        else t.set({ left: gesture.left })
      }
      t.setCoords()
      fc.renderAll()
      skipHist.current = wasSkip
      // After snapping moved the whole path, reposition its vertex handles so
      // they follow the (snapped) transform. The positionHandles call at the
      // top of this function ran BEFORE the snap, leaving handles a frame behind
      // while dragging the shape in direct mode.
      if (e.target && e.target === editPathObjRef.current && !dragHandleRef.current) {
        positionHandles(editPathObjRef.current)
        fc.renderAll()
      }
    }

    // ---- Wheel: zoom the view toward the cursor --------------------------
    // Plain wheel pans the viewport (natural scroll); Ctrl/Cmd + wheel zooms
    // toward the cursor. Trackpad pinch arrives as a wheel event with ctrlKey
    // set, so it zooms too.
    const onWheel = (opt: { e: WheelEvent }) => {
      const e = opt.e
      e.preventDefault()
      e.stopPropagation()
      const fc = fcRef.current
      if (!fc) return
      if (e.ctrlKey || e.metaKey) {
        // Zoom toward the cursor. zoomToPoint() anchors on CANVAS-space pixels
        // (relative to the canvas element's top-left), NOT scene/world coords.
        // getPointer() returns world coords, so anchoring on it lands at the
        // wrong spot — derive the screen point from the wheel event instead.
        const rect = fc.upperCanvasEl.getBoundingClientRect()
        const sx = e.clientX - rect.left
        const sy = e.clientY - rect.top
        const factor = Math.pow(1.25, -e.deltaY / 100)
        zoomAt(factor, new Point(sx, sy))
      } else {
        const vpt = fc.viewportTransform
        const dx = e.shiftKey ? e.deltaY : e.deltaX
        const dy = e.shiftKey ? 0 : e.deltaY
        vpt[4] -= dx
        vpt[5] -= dy
        fc.setViewportTransform(vpt)
      }
      // Persist the new zoom/pan both in the doc content and the project-level
      // viewport map so File→Open restores the exact on-screen position.
      useWorkspaceStore.getState().setViewport(docId, [...(fc.viewportTransform as number[])])
      setZoomPct(Math.round((fc.viewportTransform?.[0] ?? 1) * 100))
      scheduleSave()
    }
    const attachEvents = () => {
      // Capture-phase mousedown on the Fabric canvas element: this fires
      // BEFORE Fabric's own mousedown handler AND before the browser transfers
      // focus from a Properties input to the canvas. Without it, by the time
      // Fabric's mouse:down callback runs, document.activeElement is already
      // the canvas (not the INPUT), so the blur guard there is skipped and the
      // pending edit never commits — the value then lands on the newly-clicked
      // object instead. Blurring here commits via editedTarget() = A while
      // editTargetRef.current is still set (panel-section onBlur fires later).
      const upperEl = (canvas as any).upperCanvasEl as HTMLElement | undefined
      if (upperEl && !captureMousedownAttachedRef.current) {
        captureMousedownAttachedRef.current = true
        upperEl.addEventListener(
          'mousedown',
          () => {
            const ae = document.activeElement as HTMLElement | null
            if (ae && ae.tagName === 'INPUT') ae.blur()
          },
          true, // capture — before Fabric / before focus transfer
        )
      }
      canvas.on('selection:created', () => { prevSelectionRef.current = canvas.getActiveObject(); clearOutlinerSel(); bump(); refreshPathEdit() })
      canvas.on('selection:updated', () => { prevSelectionRef.current = canvas.getActiveObject(); clearOutlinerSel(); bump(); refreshPathEdit() })
      canvas.on('selection:cleared', () => { prevSelectionRef.current = null; clearOutlinerSel(); bump(); refreshPathEdit() })
      // Clear any pending typing style when the caret moves (arrows / click /
      // selection) or editing ends, so a "type-in-bold" shortcut never leaks
      // into later text or another object. Typing itself does NOT fire these
      // events (Fabric updates the caret directly), so the pending style
      // survives across multiple keystrokes at the same position.
      canvas.on('text:selection:changed', (e: { target?: FabricObject | null }) => {
        const o = e?.target as any
        if (o && o._pendingTextStyle) { o._pendingTextStyle = undefined; bump() }
      })
      canvas.on('text:editing:exited', (e: { target?: FabricObject | null }) => {
        const o = e?.target as any
        if (o && o._pendingTextStyle) { o._pendingTextStyle = undefined; bump() }
      })
      // Single-click to edit text. Fabric only starts editing on the SECOND
      // click (once the object is already selected); the user wants the first
      // click on a text object to begin editing immediately. We detect a real
      // click (pointer moved < ~4px between down and up, so a drag-to-move is
      // NOT treated as a click) on a top-level editable text object and call
      // enterEditing() ourselves — this keeps drag-to-reposition working while
      // still letting a plain click edit. Table cells keep their double-click
      // editing (handled by the isolation flow below) and are excluded here.
      let clickDownPt: { x: number; y: number } | null = null
      // Whether the click target was ALREADY selected before this click. Fabric
      // reports this authoritatively as `opt.alreadySelected` on `mouse:down`
      // (computed before any selection runs), so we don't depend on fragile
      // getActiveObject() timing. Used to require a SECOND click to enter edit
      // mode: click 1 = select, click 2 = edit.
      let clickWasSelected = false
      canvas.on('mouse:down', (opt) => {
        const e = opt.e as MouseEvent
        clickDownPt = e && typeof e.clientX === 'number' ? { x: e.clientX, y: e.clientY } : null
        clickWasSelected = !!(opt as unknown as { alreadySelected?: boolean }).alreadySelected
      })
      canvas.on('mouse:up', (opt) => {
        const down = clickDownPt
        clickDownPt = null
        const e = opt.e as MouseEvent
        if (!down || !e || typeof e.clientX !== 'number') return
        if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return // drag, not a click
        if (toolRef.current !== 'select') return
        const target = (opt as unknown as { target?: FabricObject | null }).target as any
        if (!target) return
        // Leave isolated-table cells to their own double-click editing flow.
        if (isoGroupRef.current && getGroupObjects(isoGroupRef.current).includes(target as FabricObject)) return
        // Edit only on the SECOND click: the object must already have been
        // selected before this click (click 1 = select, click 2 = edit). A
        // fresh selection (click 1) just selects and does NOT enter edit mode.
        if (!clickWasSelected) return
        if (target.name === 'latex') {
          // Formula: focus its LaTeX field in the right-hand property panel.
          setLatexFocusTick((n) => n + 1)
          return
        }
        const isText = target.type === 'i-text' || target.type === 'text' || target.type === 'textbox'
        if (!isText) return
        if (target.isEditing || typeof target.enterEditing !== 'function') return
        target.enterEditing(e)
        if (typeof target.setCursorByClick === 'function') {
          try { target.setCursorByClick(e) } catch { /* noop */ }
        }
        fcRef.current?.renderAll()
      })
      canvas.on('object:added', onObjChange)
      canvas.on('object:added', (e) => {
        // No Fabric `padding` here: padding inflates the drawn selection box
        // beyond the object edge (visible as a fixed gap around every shape).
        if (e?.target) ensureCornerHandle(e.target as FabricObject)
      })
      canvas.on('object:removed', onObjChange)
      canvas.on('object:modified', onObjChange)
      canvas.on('object:moving', onMoving)
      // Keep rect corners ROUND while the user drags a scale handle: derive the
      // local rx/ry from the (constant) on-screen radius R so a non-uniform
      // stretch never turns them elliptical.
      canvas.on('object:scaling', (e) => {
        const o = e.target as any
        if (!o) return
        const round =
          isRectPath(o) ||
          (o.type === 'image' && o.clipPath && (o.clipPath.rx ?? 0) > 0)
        if (round) setCornerR(o, getCornerR(o))
        // Grid snap during resize (independent of smart guides). We snap the
        // OPPOSITE (fixed / anchor) corner — not the object center — so the
        // corner Fabric keeps pinned stays exactly put while the rest of the
        // object aligns to the grid. Objects here use originX/originY = 'center',
        // so o.left/o.top IS the center; snapping it would drag the fixed corner
        // off its original position. We also only snap an axis the active handle
        // actually scales (corner = both, side handle = one), so a side handle
        // doesn't introduce an unwanted shift on its free axis.
        if (snapToGridRef.current) {
          const g = gridSizeRef.current
          const tr = (e as unknown as { transform?: { originX?: string; originY?: string } }).transform
          if (tr && typeof tr.originX === 'string' && typeof tr.originY === 'string') {
            const anchor = (o as any).getPointByOrigin(tr.originX, tr.originY)
            let dx = 0
            let dy = 0
            if (tr.originX !== 'center') dx = Math.round(anchor.x / g) * g - anchor.x
            if (tr.originY !== 'center') dy = Math.round(anchor.y / g) * g - anchor.y
            if (dx !== 0 || dy !== 0) {
              o.set({ left: (o.left ?? 0) + dx, top: (o.top ?? 0) + dy })
              o.setCoords()
            }
          } else {
            // Fallback (no transform info available): snap the center.
            o.set({
              left: Math.round((o.left ?? 0) / g) * g,
              top: Math.round((o.top ?? 0) / g) * g,
            })
            o.setCoords()
          }
        }
      })
      // Capture the on-screen corner radius at the moment the user grabs the
      // object (gesture start), so a continuous non-uniform drag keeps R
      // CONSTANT instead of re-locking to the already-stretched value each frame.
      canvas.on('mouse:down', (opt) => {
        const o = (opt as unknown as { target?: FabricObject | null }).target as any
        if (!o) return
        if (isRectPath(o) || (o.type === 'image' && o.clipPath)) {
          o._cornerR = getCornerR(o)
        }
      })

      // Lightweight in-canvas auto-correct while typing: collapse repeated
      // spaces and convert straight quotes to typographic ones. Edits go
      // through Fabric's hidden editing textarea so the caret position is
      // preserved (no cursor jump).
      canvas.on('text:changed', (e: { target?: FabricObject | null }) => {
        const o = e.target as any
        if (!o || (o.type !== 'i-text' && o.type !== 'text')) return
        const ta = o.hiddenTextarea as HTMLTextAreaElement | undefined
        if (!ta) return
        const v = ta.value
        const fixed = v.replace(/  +/g, ' ').replace(/"([^"]*)"/g, '“$1”').replace(/'([^']*)'/g, '‘$1’')
        if (fixed === v) return
        const start = ta.selectionStart
        const end = ta.selectionEnd
        ta.value = fixed
        const removed = v.length - fixed.length
        ta.selectionStart = ta.selectionEnd = Math.max(start - removed, start)
        o.text = fixed
        o.set('dirty', true)
        o.initDimensions?.()
        fcRef.current?.renderAll()
      })

      // ---- Drag modifiers: Ctrl/Cmd = duplicate, Shift = axis-align -------
      // Fabric's `selectionKey` defaults to Shift, so plain Ctrl/Cmd is free to
      // use for duplication without triggering multi-select. Modifiers are read
      // LIVE from the pointer event, so the effect starts when the key is
      // pressed DURING a drag and cancels when it is released mid-drag.
      // Model ("original stays, clone drags"): when Ctrl/Cmd is active the
      // ORIGINAL snaps to the drag-START point and is locked there; we then
      // DRIVE A CLONE MANUALLY to follow the cursor (no fragile
      // `_currentTransform` swap). Pressing Ctrl mid-drag therefore pulls the
      // original back to the start and turns the dragged entity into a copy.
      // These handlers cooperate through `gestureRef`:
      //   • mouse:down  → record start position + down-pointer
      //   • mouse:move  → live Ctrl/Cmd spawns/locks-original/drives-clone
      //   • mouse:up    → finalise (single undo) or just clear the gesture
      canvas.on('mouse:down', (opt) => {
        // Fresh drag: drop the per-gesture smart-guide cache and hysteresis so a
        // new object drag starts clean (and rebuilds the target lines lazily).
        snapLinesRef.current = null
        guideStickRef.current = { x: null, y: null }
        // Commit any in-progress Properties edit BEFORE this click can change
        // the selection. Blurring the focused field fires its onBlur, which
        // commits through `editedTarget()` = `editTargetRef.current` (still
        // the object being edited, because the panel-section onBlur that
        // clears it fires AFTER this input's onBlur — focus bubbles up).
        const ae = document.activeElement as HTMLElement | null
        if (ae && ae.tagName === 'INPUT') {
          ae.blur()
        }
        if (toolRef.current !== 'select') { gestureRef.current = null; return }
        const fc = fcRef.current
        const target = (opt as unknown as { target?: FabricObject | null }).target
        if (!fc || !target || isChrome(target) || target.type === 'activeselection') {
          gestureRef.current = null
          return
        }
        const p = fc.getPointer(opt.e as MouseEvent)
        lastPointerRef.current = { x: p.x, y: p.y }
        gestureRef.current = {
          obj: target,
          left: target.left ?? 0,
          top: target.top ?? 0,
          pointerDownX: p.x,
          pointerDownY: p.y,
          startPointerX: p.x,
          startPointerY: p.y,
          dupActive: false,
          cloneCreated: false,
          drivingOriginal: false,
          clone: null,
        }
      })
      canvas.on('mouse:move', (opt) => {
        const g = gestureRef.current
        if (!g) {
          // Still track the pointer so the Esc handler can re-baseline a gesture.
          const fc = fcRef.current
          if (fc) {
            try { const pp = fc.getPointer(opt.e as MouseEvent); lastPointerRef.current = { x: pp.x, y: pp.y } } catch { /* noop */ }
          }
          return
        }
        const fc = fcRef.current
        if (!fc) return
        const e = opt.e as MouseEvent
        const pp0 = fc.getPointer(e)
        lastPointerRef.current = { x: pp0.x, y: pp0.y }
        const dup = !!(e && (e.ctrlKey || e.metaKey))
        if (dup) {
          if (!g.dupActive) {
            // Enter duplicate mode: pin the original at the drag-start and lock
            // it so Fabric's own drag can't move it. The clone (created below)
            // becomes the ACTIVE object so its 8 handles follow it as it moves.
            g.dupActive = true
            g.cloneCreated = false
            g.clone = null
            g.drivingOriginal = false
            g.obj.set({ left: g.left, top: g.top, lockMovementX: true, lockMovementY: true })
            skipHist.current = true
          }
          if (!g.cloneCreated) {
            g.cloneCreated = true
            const CLONE_PROPS = ['selectable', 'evented', 'name', 'graphMeta', 'sourceDocId', 'sourceType', 'linked', 'geomBounds', '_cornerR', '_shapeCx', '_shapeCy', '_shapeRx', '_shapeRy', 'latex', 'latexColor', 'latexFontSize', 'latexFont', 'isFolder']
            const pe = e
            g.obj.clone(CLONE_PROPS as unknown as string[]).then((cloned) => {
              const cur = gestureRef.current
              if (!cur || cur.obj !== g.obj || !cur.dupActive) {
                // Cancelled (key released / gesture ended) while resolving.
                fc.remove(cloned)
                g.cloneCreated = false
                if (cur && cur.obj === g.obj && !cur.dupActive && !cur.clone) skipHist.current = false
                return
              }
              // Position the copy where the cursor is right now, then make it the
              // active object so its 8 handles follow it. (The clone inherits the
              // original's lockMovementX/Y = true, so unlock it or the user
              // couldn't drag the copy afterwards.)
              const pp = fc.getPointer(pe)
              const dx = pp.x - g.pointerDownX
              const dy = pp.y - g.pointerDownY
              cloned.set({ left: g.left + dx, top: g.top + dy, lockMovementX: false, lockMovementY: false })
              fc.add(cloned)
              g.clone = cloned
              // Activating the clone ends the original's (now locked) transform —
              // that's fine: from here we drive the clone manually and its handles
              // track it via setCoords()+renderAll() below. We deliberately do NOT
              // rely on Fabric's _currentTransform (it was nulled by the activate
              // call) and instead gate everything on gestureRef.
              fc.setActiveObject(cloned)
              fc.renderAll()
            })
          } else if (g.clone) {
            // Drive the clone to follow the cursor, exactly mirroring where the
            // original would have gone. Honour Shift for an axis-aligned copy.
            const p = fc.getPointer(e)
            let dx = p.x - g.pointerDownX
            let dy = p.y - g.pointerDownY
            if (e.shiftKey) {
              if (Math.abs(dx) >= Math.abs(dy)) dy = 0
              else dx = 0
            }
            g.clone.set({ left: g.left + dx, top: g.top + dy })
            g.clone.setCoords()
            fc.renderAll()
          }
        } else if (g.dupActive) {
          // Ctrl/Cmd released mid-drag → cancel the duplicate. Move the original
          // to where the clone was (under the cursor) BEFORE removing the clone,
          // so there is no one-frame "snap back to start" flicker. Make the
          // original the active object again (handles follow it) and keep driving
          // it manually until mouse:up — Fabric's transform on it was ended when
          // we activated the clone, so we can't let Fabric drag it.
          g.dupActive = false
          g.cloneCreated = false
          g.drivingOriginal = true
          const p = fc.getPointer(e)
          const dx = p.x - g.pointerDownX
          const dy = p.y - g.pointerDownY
          g.obj.set({ left: g.left + dx, top: g.top + dy, lockMovementX: false, lockMovementY: false })
          g.obj.setCoords()
          if (g.clone) { fc.remove(g.clone); g.clone = null }
          fc.setActiveObject(g.obj)
          skipHist.current = false
          fc.renderAll()
        } else if (g.drivingOriginal) {
          // After a cancel, keep driving the original manually so it tracks the
          // cursor (Fabric's transform was ended when we activated the clone).
          // Honour Shift for axis-aligned movement.
          const p = fc.getPointer(e)
          let dx = p.x - g.pointerDownX
          let dy = p.y - g.pointerDownY
          if (e.shiftKey) {
            if (Math.abs(dx) >= Math.abs(dy)) dy = 0
            else dx = 0
          }
          g.obj.set({ left: g.left + dx, top: g.top + dy })
          g.obj.setCoords()
          fc.renderAll()
        }
      })
      canvas.on('mouse:up', () => {
        const g = gestureRef.current
        if (!g) return
        const fc = fcRef.current
        // The original was locked only during a duplicate; unlock it now.
        if (fc && g.dupActive) g.obj.set({ lockMovementX: false, lockMovementY: false })
        const finalize = () => {
          skipHist.current = false
          pushHist()
          bump()
          scheduleSave()
        }
        if (g.clone) {
          finalize()
          // By now Fabric has cleared _currentTransform, so it's safe to make
          // the freshly-created copy the active object for immediate editing.
          if (fc) fc.setActiveObject(g.clone)
        } else if (g.cloneCreated) {
          // Clone still resolving; finalise next tick so history includes it.
          setTimeout(finalize, 0)
        } else if (g.drivingOriginal) {
          // Cancelled mid-drag (Ctrl released or Esc pressed) then continued
          // moving the original manually — record that move as a single undo
          // step, UNLESS nothing actually moved after the cancel (e.g. Esc then
          // released without further motion) so we don't push a no-op history.
          if (g.obj.left === g.left && g.obj.top === g.top) skipHist.current = false
          else finalize()
        } else {
          // No duplicate (never activated, or cancelled) — clear the skipHist
          // guard so a normal move records its own single undo.
          skipHist.current = false
        }
        gestureRef.current = null
      })
      // Drop smart guides the moment the drag finishes.
      canvas.on('mouse:up', clearGuides)
      // Vector path editing: drag an anchor handle to reshape the Path.
      // Direct-selection vertex editing. Handles are non-interactive (evented:
      // false) so Fabric never targets them and never clears the selection. We
      // hit-test them manually against the scene pointer and drag the nearest.
      // Cross-path: a Shift+click on a DIFFERENT path adds it to the edit
      // session BEFORE Fabric's selection runs (mouse:down:before), so the
      // previously-edited path keeps its handles.
      canvas.on('mouse:down:before', (opt) => {
        if (toolRef.current !== 'direct') return
        const e = (opt as unknown as { e?: MouseEvent }).e
        if (!e || !e.shiftKey) return
        // Direct mode runs with skipTargetFind, so use our own path hit-test.
        const sp = (opt as unknown as { scenePoint?: { x: number; y: number } }).scenePoint
        if (!sp) return
        const target = pathAtPoint(sp)
        if (!target) return
        if (editPathsRef.current.has(editIdOf(target))) return
        enterEditMode(target)
      })
      canvas.on('mouse:down', (opt) => {
        if (toolRef.current !== 'direct') return
        if (dragHandleRef.current) return
        const p = editPathObjRef.current
        const sp = (opt as unknown as { scenePoint?: { x: number; y: number } }).scenePoint
        if (!sp) return
        // Shift+click toggles an anchor in/out of the multi-selection set.
        const shift = !!((opt as unknown as { e?: MouseEvent }).e?.shiftKey)
        const z = (fcRef.current?.viewportTransform[0] ?? 1) || 1
        // ~12px grab radius on screen (in scene units): generous enough to grab
        // the small anchor/control handles, but small enough that a click on a
        // path body NEAR (but not ON) a vertex counts as empty → it clears the
        // selection instead of re-selecting that vertex. The old 22px silently
        // swallowed clicks up to 22px away from a vertex, so "click blank space
        // to deselect" never worked there. Keep hover (below) at the same size.
        const tol = 12 / z
        let best: FabricObject | null = null
        let bestD = tol
        handlesRef.current.forEach((h) => {
          if (h.visible === false) return // hidden control points aren't grabbable
          const d = Math.hypot((h.left ?? 0) - sp.x, (h.top ?? 0) - sp.y)
          if (d < bestD) {
            bestD = d
            best = h
          }
        })
        if (best) {
          // Selecting an anchor reveals its bezier control arms (+ guide lines);
          // clicking a control keeps the current anchor selected.
          const isCtrl = (best as unknown as { _ctrl?: boolean })._ctrl
          if (!isCtrl) {
            const key = (best as unknown as { _key?: string })._key ?? ''
            if (shift) {
              // Toggle this anchor in the multi-selection; it becomes the active
              // anchor (so its control arms show). Removing it leaves the active
              // anchor pointing at the last remaining one, or null when empty.
              if (selectedAnchorsRef.current.has(key)) {
                selectedAnchorsRef.current.delete(key)
                selectedAnchorRef.current = selectedAnchorsRef.current.size
                  ? Array.from(selectedAnchorsRef.current)[selectedAnchorsRef.current.size - 1]
                  : null
              } else {
                selectedAnchorsRef.current.add(key)
                selectedAnchorRef.current = key
              }
            } else {
              selectedAnchorsRef.current = new Set([key])
              selectedAnchorRef.current = key
            }
            applyAnchorSelectionVisual()
            applyControlVisibility()
            bump() // surface the selected anchor(s) into the Properties panel
          }
          // Lock the body so Fabric's own drag (set up on the active path) won't
          // translate the whole shape while we reshape one vertex. Restored on
          // mouse:up. Lock the OWNER path (may differ from the primary in a
          // multi-path session).
          const owner = (best as unknown as { _owner?: Path })._owner ?? p
          if (owner) owner.set({ lockMovementX: true, lockMovementY: true })
          dragHandleRef.current = best
          setHandleHover(best, true)
          pushHist() // snapshot pre-drag state for undo
          skipHist.current = true
        } else {
          // No visible handle under the pointer. Direct mode only ever selects
          // VERTICES — a click inside a path's bbox that misses every vertex
          // must NOT light up the path's handles (that reads as object
          // selection). So, in order:
          //  (a) If the click lands exactly on a VERTEX of a path that is not
          //      yet in the edit session (its handles are invisible), add that
          //      path to the session and select the anchor.
          //  (b) Otherwise: empty space → marquee; body of an ALREADY-edited
          //      path → collapse the control arms; body of an UNEDITED path →
          //      do nothing (no session switch, no object selection).
          let picked: { p: Path; ci: number; pi: number; d: number } | null = null
          const fcNow = fcRef.current
          if (fcNow) {
            for (const o of [...fcNow.getObjects()]) {
              const q = o as FabricObject & { type?: string }
              if (q.type !== 'path') continue
              const nm = (q as { name?: string }).name
              if (typeof nm === 'string' && nm.startsWith('__')) continue
              if (q.visible === false || q.selectable === false) continue
              const pp = q as unknown as Path
              // Already-edited paths have VISIBLE handles that the handle
              // hit-test above already covered — skip them here so a click on
              // blank space near their (or any edited path's) vertex can't be
              // re-captured as "select this vertex" (that was why deselecting
              // by clicking empty space didn't work). This pass only serves
              // paths that are NOT yet in the edit session (invisible handles).
              if (editPathsRef.current.has(editIdOf(pp))) continue
              const arr = pp.path as unknown as (string | number)[][]
              for (let c = 0; c < arr.length; c++) {
                const seg = arr[c]
                if (seg[0] === 'Z' || seg[0] === 'z') continue
                // Anchor = the on-curve endpoint of the segment (the M point for
                // ci=0; closed paths revisit the M through their closing Z).
                const qa = seg.length - 2
                const w = worldOfVertex(pp, c, qa)
                const d = Math.hypot(w.x - sp.x, w.y - sp.y)
                if (d < tol && (!picked || d < picked.d)) {
                  picked = { p: pp, ci: c, pi: qa, d }
                }
              }
            }
          }
          if (picked) {
            // A vertex was hit — even on a path that isn't being edited yet.
            // Enter its session (if needed) and select exactly that anchor.
            const pp = picked.p
            if (!editPathsRef.current.has(editIdOf(pp))) enterEditMode(pp)
            const gk = gkey(pp, picked.ci, picked.pi)
            if (shift) {
              if (selectedAnchorsRef.current.has(gk)) {
                selectedAnchorsRef.current.delete(gk)
                selectedAnchorRef.current = selectedAnchorsRef.current.size
                  ? Array.from(selectedAnchorsRef.current)[selectedAnchorsRef.current.size - 1]
                  : null
              } else {
                selectedAnchorsRef.current.add(gk)
                selectedAnchorRef.current = gk
              }
            } else {
              selectedAnchorsRef.current = new Set([gk])
              selectedAnchorRef.current = gk
            }
            applyAnchorSelectionVisual()
            applyControlVisibility()
            bump()
          } else {
            // No vertex under the pointer. In direct mode the ONLY selectable
            // things are VERTICES — a click that misses every vertex is a
            // "blank" click no matter whether it lands on a path body or on
            // empty space. Treat it as a marquee start; mouse:up decides:
            //   - a real drag (>3px) → box-select the anchors inside the rect;
            //   - a plain click      → exit the WHOLE edit session (handles
            //     disappear = deselect everything).
            // Previously a body click only cleared the anchor set while the
            // session's handles stayed lit, which read as "can't deselect".
            if (fcNow) {
              for (const o of [...fcNow.getObjects()]) {
                if ((o as { name?: string }).name === '__marquee') fcNow.remove(o)
              }
            }
            marqueeRef.current = { sx: sp.x, sy: sp.y, cx: sp.x, cy: sp.y, shift, rect: null }
          }
        }
      })
      canvas.on('mouse:move', (opt) => {
        const h = dragHandleRef.current
        if (!h) return
        const pt = (opt as unknown as { scenePoint?: Point }).scenePoint
        if (!pt) return
        const z = (fcRef.current?.viewportTransform[0] ?? 1) || 1
        // Auto-snap the dragged vertex/control, mirroring the pen tool:
        // prefer the nearest existing anchor (excluding the one being dragged,
        // whose vi equals the handle's _ci), else fall back to the grid.
        const snap = penSnapAnchor(pt, z)
        const isAnchor = !(h as unknown as { _ctrl?: boolean })._ctrl
        const excludeVi = isAnchor ? (h as unknown as { _ci: number })._ci : -1
        const owner = (h as unknown as { _owner?: Path })._owner ?? editPathObjRef.current
        const snapped = !!(snap && !(snap.obj === owner && snap.vi === excludeVi))
        const cur = snapped ? snap.pt : snapPtToGrid(pt)
        h.set({ left: cur.x, top: cur.y })
        drawPenSnap(snapped ? cur : null)
        onHandleMove(h)
      })
      // Direct-mode hover affordance: while the pointer is over a vertex handle
      // (and not already dragging one), morph that handle into a square and
      // switch the cursor to 'pointer' so it reads as grabbable. Restore on
      // leave.
      canvas.on('mouse:move', (opt) => {
        if (toolRef.current !== 'direct') return
        if (dragHandleRef.current) return
        if (marqueeRef.current) return
        const sp = (opt as unknown as { scenePoint?: { x: number; y: number } }).scenePoint
        if (!sp) return
        const z = (fcRef.current?.viewportTransform[0] ?? 1) || 1
        // Same 12px grab radius as mouse:down — hover affordance and the actual
        // press must agree, or hover would promise "grabbable" where the press
        // then treats the click as blank space (deselect).
        const tol = 12 / z
        let hit: FabricObject | null = null
        let bestD = tol
        handlesRef.current.forEach((h) => {
          if (h.visible === false) return
          const d = Math.hypot((h.left ?? 0) - sp.x, (h.top ?? 0) - sp.y)
          if (d < bestD) {
            bestD = d
            hit = h
          }
        })
        if (hit !== hoverHandleRef.current) {
          if (hoverHandleRef.current) setHandleHover(hoverHandleRef.current, false)
          hoverHandleRef.current = hit
          if (hit) setHandleHover(hit, true)
          canvas.setCursor(hit ? 'pointer' : (canvas.defaultCursor ?? 'default'))
          fcRef.current?.renderAll()
        }
      })
      // Marquee (box-select) in direct mode: draw the selection rect and track
      // the current corner while dragging over empty space.
      canvas.on('mouse:move', (opt) => {
        const m = marqueeRef.current
        if (!m) return
        const pt = (opt as unknown as { scenePoint?: Point }).scenePoint
        if (!pt) return
        m.cx = pt.x
        m.cy = pt.y
        const fc = fcRef.current
        if (!fc) return
        const z = (fc.viewportTransform?.[0] ?? 1) || 1
        const left = Math.min(m.sx, m.cx)
        const top = Math.min(m.sy, m.cy)
        const w = Math.abs(m.cx - m.sx)
        const h = Math.abs(m.cy - m.sy)
        if (!m.rect) {
          const rect = new Rect({
            left, top, width: w, height: h,
            fill: 'transparent', stroke: '#534ab7', strokeWidth: 1.5 / z,
            strokeDashArray: [6, 4], selectable: false, evented: false,
            hasControls: false, hasBorders: false, excludeFromExport: true, name: '__marquee',
          })
          fc.add(rect)
          m.rect = rect
        } else {
          m.rect.set({ left, top, width: w, height: h })
          m.rect.setCoords()
        }
        fc.renderAll()
      })
      canvas.on('mouse:up', () => {
        const m = marqueeRef.current
        if (m) {
          const fc = fcRef.current
          const z = (fc?.viewportTransform?.[0] ?? 1) || 1
          const dragged = Math.hypot(m.cx - m.sx, m.cy - m.sy) > 3 / z
          if (m.rect && fc) fc.remove(m.rect)
          marqueeRef.current = null
          if (dragged) {
            // Select every anchor handle inside the marquee rect.
            const minX = Math.min(m.sx, m.cx), maxX = Math.max(m.sx, m.cx)
            const minY = Math.min(m.sy, m.cy), maxY = Math.max(m.sy, m.cy)
            // Put any path intersecting the marquee into edit mode (so its
            // anchors exist and can be selected) — works even with no prior
            // selection. Snapshot the object list: enterEditMode adds handles.
            const objs = fc ? [...fc.getObjects()] : []
            objs.forEach((o) => {
              if (o.type !== 'path') return
              const nm = (o as { name?: string }).name
              if (typeof nm === 'string' && nm.startsWith('__')) return
              if (o.visible === false || o.selectable === false) return
              if (editPathsRef.current.has(editIdOf(o as unknown as Path))) return
              const b = o.getBoundingRect()
              if (b.left <= maxX && b.left + b.width >= minX && b.top <= maxY && b.top + b.height >= minY) {
                enterEditMode(o as unknown as Path)
              }
            })
            const hit: string[] = []
            handlesRef.current.forEach((h) => {
              if ((h as unknown as { _ctrl?: boolean })._ctrl) return
              const hx = h.left ?? 0, hy = h.top ?? 0
              if (hx >= minX && hx <= maxX && hy >= minY && hy <= maxY) {
                hit.push((h as unknown as { _key?: string })._key ?? '')
              }
            })
            if (m.shift) hit.forEach((k) => k && selectedAnchorsRef.current.add(k))
            else selectedAnchorsRef.current = new Set(hit.filter(Boolean))
            selectedAnchorRef.current = selectedAnchorsRef.current.size
              ? Array.from(selectedAnchorsRef.current)[selectedAnchorsRef.current.size - 1]
              : null
            applyAnchorSelectionVisual()
            applyControlVisibility()
            bump()
          } else {
            // Plain empty click → deselect EVERYTHING: exit the whole
            // vertex-edit session so every handle disappears. This is the
            // "click somewhere with no vertex = cancel the selection" contract
            // of direct mode.
            exitAllEdit()
            fc?.discardActiveObject()
            bump()
          }
          fc?.renderAll()
          return
        }
        if (dragHandleRef.current) {
          const owner = (dragHandleRef.current as unknown as { _owner?: Path })._owner ?? editPathObjRef.current
          if (owner) owner.set({ lockMovementX: false, lockMovementY: false })
          skipHist.current = false
          // Keep the just-dragged handle square; the hover logic above restores
          // it to a circle once the pointer leaves it.
          hoverHandleRef.current = dragHandleRef.current
          dragHandleRef.current = null
          drawPenSnap(null)
          // Finalize (round) every edited path — a cross-path drag mutates
          // several of them at once.
          editPathsRef.current.forEach((p) => finalizePathEdit(p))
          scheduleSave()
          bump()
        }
      })
      // Drawing tools (pen / curvature / line / arc): route empty-canvas
      // pointer events to the draft builders. In a drawing tool, objects are
      // non-targetable (skipTargetFind) so these always see an empty target.
      canvas.on('mouse:down', (opt) => onDrawDown(opt))
      canvas.on('mouse:move', (opt) => onDrawMove(opt))
      canvas.on('mouse:up', () => onDrawUp())
      // Tighten the double-click gate (see DBLCLICK_MS): record the gap between
      // consecutive presses so the dblclick handler below can reject a "slow"
      // double-click that the OS-level timing still reports as one.
      let lastPressAt = 0
      let doubleClickOk = false
      canvas.on('mouse:down', () => {
        const now = performance.now()
        doubleClickOk = lastPressAt > 0 && now - lastPressAt <= DBLCLICK_MS
        lastPressAt = now
      })
      canvas.on('mouse:dblclick', (opt) => {
        const t = toolRef.current
        if (t === 'pen' || t === 'curvature') {
          // The 2nd click of the double-click already pushed a (near-duplicate)
          // anchor; drop it so the finish uses the real last vertex.
          const pts = penPtsRef.current
          if (pts.length > 0) pts.pop()
          finishPen(false)
        } else {
          // Our own timing window rejected this as a "slow" double-click (the
          // OS-level dblclick timing can be very lax — see DBLCLICK_MS). Only
          // the selection-changing actions below are gated; the pen/curvature
          // finish above stays purely OS-timed so drawing is unaffected.
          if (!doubleClickOk) return
          // Double-clicking a LINKED figure jumps back to its source viewer
          // (Sketcher / Moleculer / Graph), loading the same data.
          const target = (opt as unknown as { target?: FabricObject | null }).target as
            | LinkedImage
            | null
          // Isolation mode (#655): double-clicking empty space or any object
          // other than the isolated one (or its children) exits isolation and
          // restores the previously locked objects. Single clicks outside keep
          // the isolation active by design — only a double-click leaves it.
          if (isoGroupRef.current) {
            const g = isoGroupRef.current
            const inside = target === g || getGroupObjects(g).includes(target as FabricObject)
            if (!inside) { exitIsolation(); return }
          }
          if (target && target.linked && target.sourceDocId) {
            const doc = useProjectStore.getState().docs[target.sourceDocId]
            if (doc) {
              useWorkspaceStore.getState().openDoc(doc)
              useCanvasExportStore.getState().notify(`Opened source: ${doc.name}`)
            }
          } else if (
            // Inside an isolated table, double-click a cell to edit its text.
            // Checked BEFORE the generic group-isolation branch so the second
            // double-click edits the cell instead of re-entering isolation.
            isoGroupRef.current &&
            (isoGroupRef.current as unknown as { __cttTable?: boolean }).__cttTable
          ) {
            const sub =
              ((opt as unknown as { subTargets?: FabricObject[] }).subTargets?.[0] as FabricObject | undefined) ??
              target ??
              undefined
            // Each cell is a Textbox (type 'textbox'); detect it by type instead
            // of a name tag so we don't need a separate hit-target object.
            const isCell = !!sub && (sub.type === 'textbox' || sub.type === 'i-text')
            if (isCell) {
              const cell = sub as unknown as { enterEditing?: (e?: unknown) => void; selectAll?: () => void }
              if (typeof cell.enterEditing === 'function') {
                // Edit the Textbox in place. It stays a child of the group; fabric
                // positions the editing textarea from the child's full transform
                // (incl. the group), so grouping is handled correctly. We do NOT
                // setActiveObject on a group child.
                cell.enterEditing()
                cell.selectAll?.()
              }
            }
          } else if (
            target &&
            target.type !== 'activeselection' &&
            target.type !== 'textbox' &&
            // NOTE: Fabric normalises IText's type to the legacy 'i-text'
            // spelling — 'itext' never matches, which meant double-clicking
            // editable text entered isolation instead of editing it.
            target.type !== 'i-text' &&
            toolRef.current === 'select' &&
            // Don't re-enter while already isolated in this object or one of its
            // children (groups keep clicks on their sub-objects while isolated).
            !(isoGroupRef.current && (
              isoGroupRef.current === target ||
              (isoGroupRef.current as Group).getObjects?.()?.includes?.(target as FabricObject)
            ))
          ) {
            // Double-click any object to enter isolation mode (#655). Editable
            // text keeps its native double-click-to-edit behavior.
            enterIsolation(target as FabricObject)
          }
        }
      })
      // Live cursor read-out in the top-left overlay. Report artboard-relative
      // coordinates: scene point minus the page margin M so the white page's
      // top-left corner reads as (0, 0).
      canvas.on('mouse:move', (opt) => {
        const el = coordRef.current
        if (!el) return
        const p = (opt as unknown as { scenePoint?: Point }).scenePoint
          ?? canvas.getPointer((opt as { e: MouseEvent }).e)
        el.textContent = `X ${Math.round(p.x - M)}  Y ${Math.round(p.y - M)}`
      })
      // Blank the read-out when the pointer leaves the canvas.
      canvas.on('mouse:out', () => {
        const el = coordRef.current
        if (el) el.textContent = 'X —  Y —'
        drawPenSnap(null)
        if (hoverHandleRef.current) {
          setHandleHover(hoverHandleRef.current, false)
          hoverHandleRef.current = null
          fcRef.current?.renderAll()
        }
        clearPenAnchors()
      })
      // ---- Pan tool: explicit "move canvas" mode. With the 'pan' tool active
      // the viewport is dragged directly (relativePan) on mouse drag, and object
      // selection is disabled (see applyTool). This removes the ambiguity of
      // pan-vs-select on the empty canvas / touch.
      canvas.on('mouse:down', (opt) => {
        if (toolRef.current !== 'pan') return
        const fc = fcRef.current
        if (!fc) return
        panDragRef.current = { active: true, x: (opt.e as MouseEvent).clientX, y: (opt.e as MouseEvent).clientY }
        fc.setCursor('grabbing')
        fc.renderAll()
      })
      canvas.on('mouse:move', (opt) => {
        if (toolRef.current !== 'pan' || !panDragRef.current.active) return
        // If a touch gesture is already panning (see the touch effect below),
        // skip — that handler owns the viewport transform to avoid 2x speed.
        if (touchPanActiveRef.current) return
        const fc = fcRef.current
        if (!fc) return
        const e = opt.e as MouseEvent
        const dx = e.clientX - panDragRef.current.x
        const dy = e.clientY - panDragRef.current.y
        panDragRef.current.x = e.clientX
        panDragRef.current.y = e.clientY
        fc.relativePan(new Point(dx, dy))
        useWorkspaceStore.getState().setViewport(docId, [...(fc.viewportTransform as number[])])
        scheduleSave()
      })
      canvas.on('mouse:up', () => {
        if (toolRef.current !== 'pan') return
        panDragRef.current.active = false
        const fc = fcRef.current
        if (fc) {
          fc.setCursor('grab')
          fc.renderAll()
        }
      })
      // Plain wheel pans; Ctrl/Cmd + wheel zooms toward the cursor.
      canvas.on('mouse:wheel', onWheel)
    }

    // Re-apply the saved page size (read from the hidden __pageMeta carrier)
    // to the canvas element + white page rect, and sync React state/refs.
    const restorePageSize = () => {
      const meta = canvas
        .getObjects()
        .find((o) => (o as { name?: string }).name === '__pageMeta') as
        | { pw?: number; ph?: number; pageColor?: string; pageTransparent?: boolean; name?: string }
        | undefined
      // Heal projects saved before the carrier was made invisible: they contain
      // a 1x1 black rect at world (0,0) that showed up as a stray point at page
      // coords (-120,-120). Force it hidden on load.
      if (meta) (meta as unknown as FabricObject).set({ visible: false, fill: 'transparent' })
      const w = meta && meta.pw && meta.ph ? (meta.pw as number) : pageWpxRef.current
      const h = meta && meta.pw && meta.ph ? (meta.ph as number) : pageHpxRef.current
      pageWpxRef.current = w
      pageHpxRef.current = h
      setPageWpx(w)
      setPageHpx(h)
      const pc = meta?.pageColor || '#ffffff'
      pageColorRef.current = pc
      setPageColor(pc)
      const pt = !!meta?.pageTransparent
      pageTransparentRef.current = pt
      setPageTransparent(pt)
      // The canvas ELEMENT size is owned by resizeToWorkspace (it always matches
      // the host container — see the note on applyPageSize); restoring a page
      // only changes the page rect, never the element box. Sizing the element to
      // `page + 2*M` here left an unpainted strip whenever the viewport was
      // wider than the page.
      const border = canvas.getObjects().find((o) => (o as { name?: string }).name === '__border')
      if (border) {
        border.set({ width: w, height: h, fill: pc })
        border.setCoords()
      }
      canvas.renderAll()
      // Re-create the grid overlay at the restored page size.
      ensureGrid()
    }

    const saved = useProjectStore.getState().docs[docId]?.content
    // Extract persisted viewport transform before loadFromJSON modifies it
    let savedVP: number[] | null = null
    if (saved) {
      try {
        const parsed = JSON.parse(saved)
        if (parsed.__viewport && Array.isArray(parsed.__viewport)) {
          savedVP = parsed.__viewport
        }
      } catch {}
    }
    if (saved) {
      // Mark the load as in-flight so the StrictMode cleanup (which runs before
      // this promise resolves) can't flush an empty save over real content.
      loadingRef.current = true
      canvas
        .loadFromJSON(saved)
          .then(() => {
          if (!alive) return
          loadingRef.current = false
          migrateStrokeModel(canvas)
          ensureFolderSubTarget(canvas)
          addPage()
          restorePageSize()
          attachEvents()
          // The Background control was removed, so the canvas element must stay
          // transparent — otherwise a previously-saved opaque colour (restored
          // by loadFromJSON) would cover the gray workspace. Force it back.
          canvas.backgroundColor = pasteboardColor()
          canvas.renderAll()
          // Restore persisted viewport (zoom + pan). Prefer the project-level
          // viewport map (written on every pan/zoom) and fall back to the
          // transform embedded in the doc content.
          const mapVP = useWorkspaceStore.getState().viewports[docId] as number[] | undefined
          const restoreVP = mapVP && mapVP.length === 6 ? mapVP : savedVP
          if (restoreVP && restoreVP.length === 6) {
            canvas.setViewportTransform(restoreVP as [number, number, number, number, number, number])
            canvas.renderAll()
            setZoomPct(Math.round((restoreVP[0] ?? 1) * 100))
          }
          tryConsume()
          // Sync any exported graphs against the latest dataset on open.
          graphRefreshRef.current?.()
          // 附加信息 chunk sync (#1373): refresh inherited chunks from their
          // source docs when the canvas is opened.
          syncNoteChunks()
          // Seed the undo stack with the freshly-loaded canvas so the first
          // user edit can be undone back to this exact state (undo pops this
          // frame after dropping post-operation duplicates).
          canvasHist.current.past.push(snapshot())
        })
        .catch((e) => {
          if (!alive) return  // StrictMode double-mount: canvas already disposed, expected
          console.error('[Canvas] loadFromJSON failed', e)
          loadingRef.current = false
          addPage()
          restorePageSize()
          attachEvents()
          canvas.backgroundColor = pasteboardColor()
          tryConsume()
          graphRefreshRef.current?.()
          syncNoteChunks()
        })
    } else {
      loadingRef.current = false
      addPage()
      attachEvents()
      tryConsume()
      // 附加信息 chunk sync (#1373): refresh inherited chunks on open.
      syncNoteChunks()
      // Empty canvas still seeds the stack so the first edit is undoable.
      canvasHist.current.past.push(snapshot())
    }

    return () => {
      alive = false
      canvas.off('after:render', drawGridOverlay)
      ro.disconnect()
      unsub()
      unsubDs()
      unsubProj()
      unsubMol()
      unsubGraph()
      // Flush any pending debounced save before the canvas is torn down.
      if (saveTimer.current) {
        clearTimeout(saveTimer.current)
        saveTimer.current = null
      }
      saveContentNow()
      // Guard against any DOM-cleanup error during teardown. React removes the
      // host DOM before this useEffect cleanup runs, so Fabric may try to
      // removeChild a node that is already detached — swallowing it here keeps
      // the unmount from surfacing as a top-level "removeChild" crash.
      try {
        canvas.dispose()
      } catch (e) {
        console.warn('[Canvas] dispose warning', e)
      }
      fcRef.current = null
      ;(window as any).__canvas = null
      ;(window as any).__cttAddCanvasImage = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId])

  // ---- Touch (mobile): single-finger pan on empty canvas, two-finger
  // pinch-zoom + two-finger pan. Object selection / move is left to Fabric's
  // own pointer handling (we only intercept when the touch misses objects or
  // when two fingers are down). Gated on the responsive store's `isTouch`.
  useEffect(() => {
    const host = scrollRef.current
    if (!host) return
    const clamp = (z: number) => Math.max(0.1, Math.min(8, z))
    let mode: 'none' | 'pan' | 'pinch' | 'object' = 'none'
    let lastSingle: { x: number; y: number } | null = null
    let lastDist = 0
    let lastMid: { x: number; y: number } | null = null

    const onStart = (e: TouchEvent) => {
      if (!useResponsiveStore.getState().isTouch) return
      // Only the dedicated pan tool needs custom touch interception: a single
      // finger must ALWAYS pan the viewport, even when it starts on top of an
      // object. For every other tool we return immediately and let Fabric handle
      // the touch natively — its own hit-testing gives correct selection /
      // object-move, and empty-drag pans the viewport, so selection works.
      // The earlier version ran a custom findTarget + mode switch for ALL tools,
      // which shadowed Fabric's native selection and broke tap-to-select.
      if (toolRef.current !== 'pan') return
      const touches = e.touches
      if (touches.length === 1) {
        mode = 'pan'
        lastSingle = { x: touches[0].clientX, y: touches[0].clientY }
        // Claim the pan so the Fabric-converted `mouse:move` handler (which also
        // fires for this same touch) does NOT pan a second time.
        touchPanActiveRef.current = true
        e.preventDefault()
        return
      }
      if (touches.length >= 2) {
        mode = 'pinch'
        const [a, b] = [touches[0], touches[1]]
        lastDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
        lastMid = { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 }
        e.preventDefault()
        e.stopPropagation()
      }
    }

    const onMove = (e: TouchEvent) => {
      if (mode === 'object' || mode === 'none') return
      if (toolRef.current !== 'pan') return
      if (!useResponsiveStore.getState().isTouch) return
      const fc = fcRef.current
      if (!fc) return
      const touches = e.touches
      if (mode === 'pan' && touches.length === 1 && lastSingle) {
        const t = touches[0]
        const dx = t.clientX - lastSingle.x
        const dy = t.clientY - lastSingle.y
        const vpt = fc.viewportTransform
        vpt[4] += dx
        vpt[5] += dy
        fc.setViewportTransform(vpt)
        lastSingle = { x: t.clientX, y: t.clientY }
        e.preventDefault()
      } else if (mode === 'pinch' && touches.length >= 2) {
        const [a, b] = [touches[0], touches[1]]
        const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
        // mid must be in CANVAS-space pixels (relative to the canvas element),
        // which is what zoomToPoint anchors on — same fix as the wheel handler.
        const rect = fc.upperCanvasEl.getBoundingClientRect()
        const mid = { x: (a.clientX + b.clientX) / 2 - rect.left, y: (a.clientY + b.clientY) / 2 - rect.top }
        if (lastDist > 0) {
          const factor = dist / lastDist
          const z = clamp(fc.getZoom() * factor)
          try {
            fc.zoomToPoint(new Point(mid.x, mid.y), z)
          } catch {
            /* ignore */
          }
          setZoomPct(Math.round(z * 100))
        }
        if (lastMid) {
          const vpt = fc.viewportTransform
          vpt[4] += mid.x - lastMid.x
          vpt[5] += mid.y - lastMid.y
          fc.setViewportTransform(vpt)
        }
        lastDist = dist
        lastMid = mid
        e.preventDefault()
        e.stopPropagation()
      }
    }

    const onEnd = (e: TouchEvent) => {
      if (e.touches.length === 0) {
        mode = 'none'
        lastSingle = null
        lastDist = 0
        lastMid = null
        touchPanActiveRef.current = false
      } else if (e.touches.length === 1) {
        mode = 'pan'
        lastSingle = { x: e.touches[0].clientX, y: e.touches[0].clientY }
        lastDist = 0
        lastMid = null
      }
    }

    host.addEventListener('touchstart', onStart, { passive: false, capture: true } as EventListenerOptions)
    host.addEventListener('touchmove', onMove, { passive: false, capture: true } as EventListenerOptions)
    host.addEventListener('touchend', onEnd, { passive: false, capture: true } as EventListenerOptions)
    host.addEventListener('touchcancel', onEnd, { passive: false, capture: true } as EventListenerOptions)
    return () => {
      host.removeEventListener('touchstart', onStart, { capture: true } as EventListenerOptions)
      host.removeEventListener('touchmove', onMove, { capture: true } as EventListenerOptions)
      host.removeEventListener('touchend', onEnd, { capture: true } as EventListenerOptions)
      host.removeEventListener('touchcancel', onEnd, { capture: true } as EventListenerOptions)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Track the live cursor position GLOBALLY (not just over the canvas) so the
  // Shift+A "Add" menu always opens exactly at the pointer, even when the
  // mouse was last over a panel / toolbar instead of the canvas. We keep both
  // the screen-space (clientX/Y, for popover anchoring) and world-space
  // (inverse of the canvas viewport transform, for object placement) copies.
  useEffect(() => {
    const onWinMove = (e: MouseEvent) => {
      mouseClientRef.current = { x: e.clientX, y: e.clientY }
      const fc = fcRef.current
      if (fc && fc.upperCanvasEl) {
        const rect = fc.upperCanvasEl.getBoundingClientRect()
        const cssW = rect.width || fc.width || 1
        const cssH = rect.height || fc.height || 1
        const internalW = fc.width || cssW
        const internalH = fc.height || cssH
        const vx = ((e.clientX - rect.left) * internalW) / cssW
        const vy = ((e.clientY - rect.top) * internalH) / cssH
        const m = fc.viewportTransform
        const a = m[0] || 1
        const d = m[3] || 1
        mouseWorldRef.current = { x: (vx - m[4]) / a, y: (vy - m[5]) / d }
      }
    }
    window.addEventListener('mousemove', onWinMove)
    return () => window.removeEventListener('mousemove', onWinMove)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Keyboard shortcuts for tools and alignment.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ignore when typing in inputs
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement)?.isContentEditable) return
      const mod = e.metaKey || e.ctrlKey
      const shift = e.shiftKey
      const alt = e.altKey

      // Esc during an active drag gesture:
      //   1. Visually cancels — the object snaps back to the drag-START.
      //   2. Re-arms the gesture from the ORIGINAL mousedown pointer, so if the
      //      user keeps the (still pressed) mouse moving, the next move computes
      //      the object as dragStart + (pointer − startPointer), which at the Esc
      //      instant equals the "position before Esc". The object thus springs
      //      from the drag-start back to where it was and then follows the cursor.
      // For a plain move the original does this; for a Ctrl/Cmd duplicate the
      // clone is promoted to the continued object (the pinned original stays at
      // the start, released from its lock). Fabric's transform is aborted and the
      // manual drivingOriginal branch takes over on the next move.
      if (e.key === 'Escape') {
        // Isolation mode (#655): Esc exits and restores all locked objects.
        // Checked first — and at the window level so it fires regardless of
        // which element holds focus (the React onKeyDown path can miss Esc
        // when focus sits on the Fabric canvas instead of the container div).
        if (isoGroupRef.current) {
          e.preventDefault()
          exitIsolation()
          return
        }
        const g = gestureRef.current
        if (g) {
          e.preventDefault()
          const fc = fcRef.current
          if (fc) {
            // In duplicate mode the thing under the cursor is the clone — promote
            // it to the continued object. The pinned ORIGINAL must be released
            // from its lock so it stays editable back at the drag-start.
            const original = g.obj
            if (g.clone) {
              g.obj = g.clone
              g.clone = null
            }
            const cur = g.obj
            // Snap the continued object back to the drag-start (the visible
            // "cancel" feedback). The original is left pinned there too.
            cur.set({ left: g.left, top: g.top, lockMovementX: false, lockMovementY: false })
            if (cur !== original) original.set({ lockMovementX: false, lockMovementY: false })
            cur.setCoords()
            original.setCoords()
            // Fabric keeps _currentTransform while a drag is live; nulling it
            // aborts the native drag (dragHandler bails on later moves) without a
            // spurious object:modified. __onMouseUp tolerates a null transform.
            const fcAny = fc as unknown as { _currentTransform?: unknown }
            fcAny._currentTransform = null
            // Re-baseline from the ORIGINAL mousedown pointer (not the live
            // cursor): the next move computes dragStart + (pointer − startPointer),
            // which at the Esc instant equals the "position before Esc", so the
            // object springs from the drag-start back to where it was and follows.
            g.pointerDownX = g.startPointerX
            g.pointerDownY = g.startPointerY
            g.left = cur.left ?? g.left
            g.top = cur.top ?? g.top
            g.dupActive = false
            g.cloneCreated = false
            g.drivingOriginal = true
            // Keep the continued object as the active object (handles visible).
            if (fc.getActiveObject() !== cur) {
              try { fc.setActiveObject(cur) } catch { /* noop */ }
            }
            fc.renderAll()
          }
          // The continued drag records a single undo step on mouse:up (via the
          // drivingOriginal branch), so clear the skipHist guard.
          skipHist.current = false
          return
        }
        // No active gesture: Esc closes the Add menu if open, cancels a pending
        // placement, or otherwise drops back to the select tool.
        if (addMenuOpenRef.current) {
          e.preventDefault()
          setAddMenuOpen(false)
          return
        }
        if (pendingAddRef.current) {
          e.preventDefault()
          cancelDraft()
          return
        }
        e.preventDefault()
        applyTool('select')
        return
      }

      if (mod && shift) {
        switch (e.key.toLowerCase()) {
          case 'arrowleft': e.preventDefault(); align('left'); return
          case 'arrowright': e.preventDefault(); align('right'); return
          case 'arrowup': e.preventDefault(); align('top'); return
          case 'arrowdown': e.preventDefault(); align('bottom'); return
          // Letter equivalents of the arrow align (vector-editor-style mnemonics):
          // L/R/T/B = left/right/top/bottom, M = horizontal-center, C = vertical-center.
          case 'l': e.preventDefault(); align('left'); return
          case 'r': e.preventDefault(); align('right'); return
          case 't': e.preventDefault(); align('top'); return
          case 'b': e.preventDefault(); align('bottom'); return
          case 'm': e.preventDefault(); align('hcenter'); return
          case 'c': e.preventDefault(); align('vcenter'); return
          // Flip (was "distribute H"): Cmd/Ctrl+Shift+H = horizontal flip,
          // Cmd/Ctrl+Shift+V = vertical flip. Distribute moved to Cmd/Ctrl+Alt+H/V.
          case 'h': e.preventDefault(); flip('h'); return
          case 'v': e.preventDefault(); flip('v'); return
          case 'j': e.preventDefault(); distribute('v'); return
        }
        return
      }

      // Distribute selection: Cmd/Ctrl+Alt+H = horizontal distribute,
      // Cmd/Ctrl+Alt+V = vertical distribute. (J remains a vertical-distribute alias.)
      if (mod && alt) {
        switch (e.key.toLowerCase()) {
          case 'h': e.preventDefault(); distribute('h'); return
          case 'v': e.preventDefault(); distribute('v'); return
        }
        return
      }

      // When the text-style Add menu (Shift+A) is open, a single shortcut
      // letter drops that primitive at the cursor and closes the menu.
      if (addMenuOpenRef.current && addMenuStyleRef.current === 'text' && !mod && !shift) {
        const kind = ADD_KEYS[e.key.toLowerCase()]
        if (kind) {
          e.preventDefault()
          if (kind === 'table') { openTableDialog(); return }
          if (kind === 'text' || kind === 'formula') {
            // Arm placement; the NEXT canvas click chooses the position.
            beginAdd(kind, true)
            return
          }
          beginAdd(kind, true)
          return
        }
      }

      // Shift-only shortcuts (no command/ctrl)
      if (shift && !mod) {
        switch (e.key.toLowerCase()) {
          case 'a':
            // Shift+A is contextual: inside the canvas viewer (work area +
            // Outliner) it opens the canvas "Add" menu. Inside the Project
            // Explorer / Relation Graph it opens the New-document menu (those
            // panels own the shortcut there), so do nothing here unless the
            // cursor is currently over the canvas region. We hit-test the DOM
            // at the live cursor position (not the last clicked region) so
            // hovering the explorer after clicking the canvas resolves correctly.
            // It opens the SAME icon grid as the left-toolbar Add tool and the
            // Outliner "Add Shape" right-click entry, so picking a primitive
            // then requires clicking a START and an END point on the canvas
            // (beginAdd(kind, false), two-click placement) — consistent with
            // the toolbar's Add behavior.
            if (getRegionUnderPointer() !== 'canvas') return
            e.preventDefault(); openAddMenu('icon'); return
          case 'd': e.preventDefault(); copySel(); return
        }
        return
      }

      // Text alignment (Word / PowerPoint convention): Cmd/Ctrl+L = left,
      // Cmd/Ctrl+E = centre, Cmd/Ctrl+R = right. Only fires when the selection
      // actually contains a text object:
      //   • Cmd/Ctrl+E otherwise keeps its original "export PNG" meaning (that
      //     is handled by the other listener, which skips it when text is
      //     selected — see onKeyDown).
      //   • Cmd/Ctrl+R is otherwise a WINDOW RELOAD. The app menu binds reload
      //     to Cmd/Ctrl+Shift+R (electron/main.ts) precisely so this shortcut
      //     works; we still swallow the plain combination here as a safety net
      //     (e.g. in the browser build, where Cmd/Ctrl+R reloads the page).
      if (mod && !shift && !alt) {
        const ka = e.key.toLowerCase()
        if (ka === 'l' || ka === 'e' || ka === 'r') {
          if (selectionHasText()) {
            e.preventDefault()
            setProp('textAlign', ka === 'l' ? 'left' : ka === 'e' ? 'center' : 'right')
            return
          }
          if (ka === 'r') {
            e.preventDefault()
            return
          }
        }
      }

      if (mod) {
        // Modifier shortcuts (Cmd/Ctrl+G/D/J...) are owned exclusively by the
        // other keydown listener (the main canvas effect). Handling them here
        // too double-fired Cmd+D / Cmd+G (duplicate / group ran twice). Only
        // the mod+shift align/distribute block above and Shift+A below remain
        // here; everything else with `mod` is delegated to the other listener.
        return
      }

      // Single-key tool shortcuts (no modifier)
      // NOTE: the legacy line/arc/text/shape draw shortcuts (l/w/t/b) were
      // removed — those primitives are now inserted exclusively through the
      // unified Add tool (left toolbar button or Shift+A). The Add text menu
      // still accepts R/E/A/P/S/L/C/T as item shortcuts while it is open
      // (handled above, before this switch).
      switch (e.key.toLowerCase()) {
        case 'v': applyTool('select'); return
        case 'h': applyTool('pan'); return
        case 'a': applyTool('direct'); return
        case 'p': applyTool('pen'); return
        case 'c': applyTool('cut'); return
        case 's': applyTool('curvature'); return  // curvature → S
        case 'i': applyTool('eyedropper'); return  // eyedropper → I
      }
    }
    window.addEventListener('keydown', onKey)
    // Capture-phase listener for rich-text style shortcuts (Cmd/Ctrl+B/I/U).
    // Registered in CAPTURE phase on window so it fires BEFORE Fabric's hidden
    // editing textarea handler — while editing, Fabric stops keydown
    // propagation, so the bubble-phase `onKey` above never sees these keys
    // during editing. Scoped to rich-text objects only, so Cmd+B etc. still
    // fall through to their usual bindings (e.g. paste-in-back) when no text
    // is being edited.
    //   Ctrl/Cmd+B        → bold
    //   Ctrl/Cmd+I        → italic
    //   Ctrl/Cmd+U        → underline
    //   Ctrl/Cmd+=        → subscript
    //   Ctrl/Cmd+Shift+=  → superscript   (= is Shift on many layouts, so we
    //                                       also accept the literal '+' key)
    const onTextStyleKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (!mod) return
      const k = e.key.toLowerCase()
      const fc = fcRef.current
      const o = fc?.getActiveObject() as any
      if (!o || (o.type !== 'i-text' && o.type !== 'text')) return
      let kind: TextFormatKind | null = null
      if (!e.shiftKey && k === 'b') kind = 'bold'
      else if (!e.shiftKey && k === 'i') kind = 'italic'
      else if (!e.shiftKey && k === 'u') kind = 'underline'
      else if (e.shiftKey && (k === '+' || k === '=')) kind = 'superscript'
      else if (!e.shiftKey && k === '=') kind = 'subscript'
      if (!kind) return
      e.preventDefault()
      e.stopPropagation()
      applyTextFormatRef.current(kind)
    }
    window.addEventListener('keydown', onTextStyleKey, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keydown', onTextStyleKey, true)
    }
  }, [])

  // Rebuild a linked VECTOR figure (a Fabric Group imported from SVG) in place
  // from a freshly rendered SVG, preserving placement, scale, rotation and the
  // linkage metadata (sourceDocId / sourceType / linked / graphMeta). A Group
  // has no setSrc(), so the raster-style source swap used for PNG figures never
  // worked for them — which is why 2D charts on the canvas silently stopped
  // tracking their source. Mirrors the Sketcher vector-refresh path.
  async function rebuildLinkedGroupFromSvg(o: FabricObject, cfg: PlotConfig) {
    try {
      const raw = await renderGraphToSVGString(cfg)
      if (!raw) return
      // Match what GraphViewer exported: the SVG renderer always emits an opaque
      // page rect, so drop it when the plot is configured transparent (otherwise
      // a refreshed figure would suddenly gain a white background).
      const svg = cfg.transparent
        ? raw
            .replace(/<rect[^>]*fill="#FFFFFF"[^>]*\/>/i, '')
            .replace(/<rect[^>]*fill="white"[^>]*\/>/i, '')
        : raw
      const fc = fcRef.current
      if (!fc) return
      const { objects, options } = await loadSVGFromString(fixSvgCentralBaseline(svg))
      const items = (objects ?? []).filter((x): x is FabricObject => x != null)
      if (items.length === 0) return
      // Re-check after the awaits: the canvas may have been reloaded meanwhile.
      const live = fcRef.current
      if (!live || !live.getObjects().includes(o)) return
      const fresh = util.groupSVGElements(items, options)
      const src = o as unknown as {
        sourceDocId?: string
        sourceType?: ExportSourceType
        linked?: boolean
        graphMeta?: PlotConfig
        noteChunkId?: string
      }
      const dst = fresh as unknown as typeof src
      dst.sourceDocId = src.sourceDocId
      dst.sourceType = src.sourceType
      dst.linked = src.linked
      dst.graphMeta = src.graphMeta
      dst.noteChunkId = src.noteChunkId
      fresh.set({ left: o.left, top: o.top, scaleX: o.scaleX, scaleY: o.scaleY, angle: o.angle })
      fresh.setCoords()
      live.remove(o)
      pushHist()
      skipHist.current = true
      live.add(fresh)
      skipHist.current = false
      live.renderAll()
      scheduleSave(); bump()
    } catch (e) {
      console.warn('[Canvas] graph vector refresh failed', e)
    }
  }

  // Re-render any exported graph images whose source dataset changed, keeping
  // the canvas figure in sync with edits made in the DataViewer.
  function refreshGraphImages(changedIds?: Set<string>) {
    const fc = fcRef.current
    if (!fc || loadingRef.current) return
    const imgs = (fc.getObjects() as (FabricImage & { graphMeta?: PlotConfig })[]).filter(
      (o) => (o as { name?: string }).name !== '__border' && o.graphMeta
    )
    if (imgs.length === 0) return
    let refreshed = false
    imgs.forEach((img) => {
      const meta = img.graphMeta as PlotConfig
      if (changedIds && !changedIds.has(meta.datasetId)) return
      refreshed = true
      // Render WITHOUT the caption: the image caption lives in the canvas
      // document's "附加信息" (note) field, never on the figure itself.
      const cfg: PlotConfig = { ...meta, caption: '' }
      // 2D charts land on the canvas as an editable vector Group (see addSvg) —
      // rebuild the geometry instead of swapping a raster source.
      if (img.type === 'group' || img instanceof Group) {
        void rebuildLinkedGroupFromSvg(img, cfg)
        return
      }
      renderGraphToDataURL(cfg)
        .then((url) => {
          const f = fcRef.current
          if (!f || !f.getObjects().includes(img)) return
          const sx = img.scaleX
          const sy = img.scaleY
          skipHist.current = true
          img
            .setSrc(url)
            .then(() => {
              img.set({ scaleX: sx, scaleY: sy })
              f.renderAll()
              skipHist.current = false
              scheduleSave()
            })
            .catch((e) => {
              console.error('[Canvas] graph image refresh failed', e)
              skipHist.current = false
            })
        })
        .catch((e) => console.error('[Canvas] graph render failed', e))
    })
    if (refreshed) bump()
  }
  // Keep the ref pointed at the latest implementation (closes over the current
  // render's bump/scheduleSave), so dataset-change / load callbacks always call
  // a defined, up-to-date function.
  graphRefreshRef.current = refreshGraphImages

  const active = () => fcRef.current?.getActiveObject() ?? null

  const addText = (x?: number, y?: number) => {
    const fc = fcRef.current
    if (!fc) return
    const left = x ?? 80
    const top = y ?? 80
    const textObj = new IText(t('canvas.doubleClickEdit'), {
      left,
      top,
      fontSize: 28,
      fontFamily: 'Arial',
      fill: '#111827',
      name: 'text',
    })
    // Re-apply the last used drawing style (colour / font) so new text inherits
    // the most recent text style rather than always the defaults. Limit it to
    // visual properties only — never let it reposition the text.
    applyPickup(textObj)
    // The click point is authoritative: guarantee the text is anchored top-left
    // exactly at (left, top), overriding any inherited origin/position so it
    // never drifts (e.g. by a constant offset) from where the user clicked.
    textObj.set({ originX: 'left', originY: 'top', left, top })
    fc.add(textObj)
    fc.setActiveObject(textObj)
    // Place + select only; editing starts on the next click (click 1 = select,
    // click 2 = edit), consistent with the formula tool and existing objects.
    fc.renderAll()
    scheduleSave()
  }

  // Insert a formula object at (x, y). A formula is a SINGLE rendered image
  // (see makeFormulaImage below) whose LaTeX source lives on the image as the
  // `latex` prop — edited from the right-hand property panel, never on-canvas.
  // This is a SEPARATE entry from the plain-text tool: the text tool produces
  // editable IText and never converts to a formula, and the formula tool never
  // produces editable text.
  const addFormula = async (x?: number, y?: number) => {
    const fc = fcRef.current
    if (!fc) return
    const left = x ?? 80
    const top = y ?? 80
    const raw = 'E = mc^{2}'
    const lastStyle = lastStyleRef.current as Record<string, unknown> | null
    const color = lastStyle && typeof lastStyle.fill === 'string' ? lastStyle.fill : '#111827'
    const fontSize = 28
    const displayMode = formulaToTex(raw).displayMode
    const tex = formulaToTex(raw).tex
    const fontKey = 'arial'
    const r = await latexToImage(tex, color, fontSize, displayMode, 0, fontKey)
    if (!r) return
    const reqId = ++latexReqIdRef.current
    // `r.dataURL` is now a TRUE VECTOR SVG data-URL (MathJax tex→svg), so the
    // formula stays crisp at any zoom and exports cleanly to SVG/PDF. The SVG's
    // intrinsic size already equals the displayed pixel size at `fontSize`,
    // hence scale 1 (the old 0.5 compensated for a 2× rasterized PNG).
    const img = await makeFormulaImage(r.dataURL, {
      left,
      top,
      latex: raw,
      latexColor: color,
      latexFontSize: fontSize,
      latexFont: fontKey,
    })
    if (!img) return
    if (reqId !== latexReqIdRef.current) return // stale render dropped
    fc.add(img)
    fc.setActiveObject(img)
    fc.renderAll()
    pushHist(); bump(); scheduleSave()
  }

  // ---- LaTeX formula object (single rendered image) ----------------------
  // A formula is ONE FabricImage: the KaTeX-rendered PNG (the visual). Its raw
  // LaTeX source + colour + size live on the image as custom props
  // (`latex` / `latexColor` / `latexFontSize`) so the property panel can
  // re-render it and the .ctt file can round-trip it. The source is edited in
  // the right-hand property panel (not on-canvas), keeping the object a simple
  // single image — no group, no hidden text child.
  // The raster is 2× for crispness, so the base display scale is 0.5.
  const latexReqIdRef = useRef(0)

  // Build a formula IMAGE from a rendered data-URL.
  const makeFormulaImage = (
    dataURL: string,
    opts: { left: number; top: number; latex: string; latexColor: string; latexFontSize: number; latexFont: string },
  ): Promise<FabricImage | null> =>
    new Promise((resolve) => {
      const imgEl = document.createElement('img')
      imgEl.onload = () => {
        const img = new FabricImage(imgEl, {
          originX: 'center',
          originY: 'center',
          left: opts.left,
          top: opts.top,
          scaleX: 1,
          scaleY: 1,
          latex: opts.latex,
          latexColor: opts.latexColor,
          latexFontSize: opts.latexFontSize,
          latexFont: opts.latexFont,
          name: 'latex',
          selectable: true,
          evented: true,
        })
        resolve(img)
      }
      imgEl.onerror = () => resolve(null)
      imgEl.src = dataURL
    })

  // Re-render a formula IMAGE in place from its `latex` source (used by the
  // property-panel source/size edits). Regenerates the PNG and swaps it in.
  const renderLatexImage = async (o: any) => {
    const fc = fcRef.current
    if (!fc || !o || o.name !== 'latex') return
    const raw = String(o.latex ?? '')
    if (!raw.trim()) return
    const color = typeof o.latexColor === 'string' ? o.latexColor : '#111827'
    const fontSize = typeof o.latexFontSize === 'number' ? o.latexFontSize : 28
    const fontKey = typeof o.latexFont === 'string' ? o.latexFont : 'arial'
    const displayMode = formulaToTex(raw).displayMode
    const tex = formulaToTex(raw).tex
    const r = await latexToImage(tex, color, fontSize, displayMode, 0, fontKey)
    if (!r) return
    const reqId = ++latexReqIdRef.current
    if (reqId !== latexReqIdRef.current) return // stale render dropped
    await o.setSrc(r.dataURL)
    o.set({ scaleX: 1, scaleY: 1, dirty: true })
    fc.renderAll()
    bump()
    scheduleSave()
  }

  // ---- Table tool ----------------------------------------------------------
  // Insert an editable grid table (rows × cols) as a single Fabric Group. The
  // grid lines and per-cell IText are group children; double-clicking the group
  // enters isolation mode (#655) so individual cells can be selected and edited.
  const insertTable = (rowsInput: number, colsInput: number, center: { x: number; y: number }) => {
    const fc = fcRef.current
    if (!fc) return
    const r = Math.max(1, Math.min(50, Math.round(rowsInput)))
    const c = Math.max(1, Math.min(50, Math.round(colsInput)))
    const cellW = 120
    const cellH = 38
    const totalW = cellW * c
    const totalH = cellH * r
    const children: FabricObject[] = []
    const stroke = '#9aa3af'
    const strokeW = 1
    // Horizontal grid lines (rows + 1).
    for (let i = 0; i <= r; i++) {
      const y = i * cellH
      children.push(
        new Line([0, y, totalW, y], { stroke, strokeWidth: strokeW, selectable: false, evented: false }),
      )
    }
    // Vertical grid lines (cols + 1).
    for (let j = 0; j <= c; j++) {
      const x = j * cellW
      children.push(
        new Line([x, 0, x, totalH], { stroke, strokeWidth: strokeW, selectable: false, evented: false }),
      )
    }
        // One editable cell per grid slot, implemented as a SINGLE Textbox
        // (no separate hit-target Rect + label). Textbox keeps the width we give
        // it (it wraps to that width), so a cell is reliably clickable across
        // its full width — unlike a bare IText whose empty hit box collapses to
        // a near-zero-width sliver. Its height at idle is one text line (centred
        // in the cell), which is enough to double-click; pinning height to the
        // full cell would top-align the text, so we leave it natural. Isolation
        // mode (#655) turns the cell evented so a double-click can find it via
        // opt.subTargets and edit it in place.
        for (let i = 0; i < r; i++) {
          for (let j = 0; j < c; j++) {
            const tx = j * cellW + cellW / 2
            const ty = i * cellH + cellH / 2
            const cell = new Textbox('', {
              left: tx,
              top: ty,
              width: cellW,
              fontSize: 16,
              fontFamily: 'Arial',
              fill: '#111827',
              textAlign: 'center',
              originX: 'center',
              originY: 'center',
              selectable: true,
              evented: false,
            })
            children.push(cell)
          }
        }
    const grp = new Group(children, { subTargetCheck: false, interactive: true, objectCaching: false })
    ;(grp as unknown as { __cttTable: boolean }).__cttTable = true
    grp.set({ name: 'table' })
    // Centre the table on the requested scene point (the canvas click).
    grp.set({ left: center.x - totalW / 2, top: center.y - totalH / 2 })
    fc.add(grp)
    fc.setActiveObject(grp)
    fc.renderAll()
    scheduleSave()
    applyTool('select')
  }

  // Open the rows/cols dialog and remember where the table should be placed
  // (the live mouse position in scene coordinates). The table lands there on
  // confirm — i.e. it is added at the cursor, just like the other Add items.
  const openTableDialog = () => {
    setAddMenuOpen(false)
    // Drop the table where the Add menu was summoned (the Shift+A / right-click
    // cursor), not where the pointer may have drifted while picking the item.
    tablePlacePtRef.current = { x: addMenuWorldRef.current.x, y: addMenuWorldRef.current.y }
    setTableDialogOpen(true)
  }

  // ---- Geometric shapes: start -> end interaction -----------------------
  // Build the path `d` (and optional relative placement) for a shape spanning
  // start `s` to current/end `e`.
  const shapeDFor = (
    kind: ShapeKind,
    s: { x: number; y: number },
    e: { x: number; y: number },
  ): { d: string; left?: number; top?: number } => {
    if (kind === 'rect') {
      const x0 = Math.min(s.x, e.x), y0 = Math.min(s.y, e.y)
      const w = Math.max(1, Math.abs(e.x - s.x)), h = Math.max(1, Math.abs(e.y - s.y))
      return { d: rectPath(w, h, Math.min(6, w / 2, h / 2)), left: x0, top: y0 }
    }
    if (kind === 'ellipse') {
      const x0 = Math.min(s.x, e.x), y0 = Math.min(s.y, e.y)
      const w = Math.max(1, Math.abs(e.x - s.x)), h = Math.max(1, Math.abs(e.y - s.y))
      return { d: ellipsePath(w, h), left: x0, top: y0 }
    }
    // Arrows use ABSOLUTE path commands (M s.x s.y L e.x e.y) and do NOT pass
    // left/top: Fabric positions a Path by its bounding-box top-left, so letting
    // it auto-compute left/top from the absolute commands keeps BOTH endpoints
    // exactly on the pressed/released scene coordinates (a non-right-down drag
    // would otherwise shift the whole arrow, since the start is not the bbox
    // corner in that case).
    if (kind === 'arrow') return { d: `M ${s.x} ${s.y} L ${e.x} ${e.y}` }
    if (kind === 'polygon') {
      const R = Math.hypot(e.x - s.x, e.y - s.y)
      return { d: regularPolyPath(s.x, s.y, R, 6, false) } // absolute, centre s
    }
    const R = Math.hypot(e.x - s.x, e.y - s.y) // star
    return { d: regularPolyPath(s.x, s.y, R, 5, true) }
  }

  // Spawn a shape path, either as a dashed preview or the committed fill.
  const spawnShape = (
    kind: ShapeKind,
    s: { x: number; y: number },
    e: { x: number; y: number },
    preview: boolean,
  ): Path | null => {
    const { d, left, top } = shapeDFor(kind, s, e)
    if (!d) return null
    const style = SHAPE_STYLE[kind]
    const opts: Record<string, unknown> = preview
      ? { fill: 'transparent', stroke: '#111827', strokeWidth: 1.5, strokeDashArray: [6, 4], opacity: 0.7, selectable: false, evented: false, excludeFromExport: true, name: '__pen' }
      : { fill: style.fill, stroke: style.stroke, strokeWidth: 2, name: kind }
    if (typeof left === 'number' && typeof top === 'number') {
      opts.left = left
      opts.top = top
    }
    const p = spawnPath(d, opts)
    // Rect/ellipse use an OUTWARD stroke (drawn fully outside the content box)
    // with a centred origin, so the fill stays put when the stroke thickens
    // and X/Y/W/H always refer to the content box. The live preview keeps the
    // default (dashed) look, so only the committed shape is converted.
    if ((kind === 'rect' || kind === 'ellipse') && !preview) {
      const w = p.width * (p.scaleX || 1)
      const h = p.height * (p.scaleY || 1)
      p.set({
        originX: 'center',
        originY: 'center',
        left: (typeof left === 'number' ? left : p.left) + w / 2,
        top: (typeof top === 'number' ? top : p.top) + h / 2,
        __outwardStroke: true,
        objectCaching: false,
      })
      p.setCoords()
    }
    // Arrows (open line) carry configurable start/end arrowheads; set defaults.
    if (kind === 'arrow' && !preview) {
      p.set({ endArrowSize: 16, arrowType: 'triangle', objectCaching: false })
      p.setCoords()
    }
    // Polygon/star: remember the ORIGINAL geometric centre + circumradius so
    // corner-rounding can regenerate the shape stably. We can't use getCenterPoint
    // (bbox centre — for a star the bbox is NOT centred on the vertex centre, so
    // it drifts upward every frame) or width/2 (bbox half-extent ≠ circumradius,
    // so it shrinks). `s` is the click point = the geometric centre.
    if ((kind === 'polygon' || kind === 'star') && !preview) {
      const R = Math.hypot(e.x - s.x, e.y - s.y)
      ;(p as any)._shapeCx = s.x
      ;(p as any)._shapeCy = s.y
      ;(p as any)._shapeRx = R
      ;(p as any)._shapeRy = R
    }
    return p
  }

  // Live preview while aiming a shape (start dot + dashed outline).
  const previewShape = (s: { x: number; y: number }, cur: { x: number; y: number }) => {
    const fc = fcRef.current
    if (!fc) return
    clearPenPreview()
    if (Math.hypot(cur.x - s.x, cur.y - s.y) >= 1) {
      const p = spawnShape(shapeKindRef.current, s, cur, true)
      if (p) {
        penPreviewRef.current = p
        fc.add(p)
      }
    }
    const c = new Circle({
      left: s.x, top: s.y, radius: 3.5, fill: '#111827', stroke: '#ffffff', strokeWidth: 1.5,
      originX: 'center', originY: 'center', selectable: false, evented: false, excludeFromExport: true, name: '__pen-dot',
    })
    penDotsRef.current = [c]
    fc.add(c)
    fc.renderAll()
  }

  // Commit the shape on the second click.
  const finishShape = (end?: { x: number; y: number }) => {
    const fc = fcRef.current
    if (!fc) return
    const s = shapeStartRef.current
    const e = end ?? penCursorRef.current
    clearPenPreview()
    shapeStartRef.current = null
    penCursorRef.current = null
    if (s && e && Math.hypot(e.x - s.x, e.y - s.y) > 3) {
      const p = spawnShape(shapeKindRef.current, s, e, false)
      if (p) {
        fc.add(p)
        fc.setActiveObject(p)
        pushHist()
        scheduleSave()
        bump()
      }
    }
    applyTool('select')
  }

  // ---- Vector path editing (anchor handles) -------------------------------
  // Remove every handle overlay from the canvas.
  const clearHandles = () => {
    const fc = fcRef.current
    if (!fc) return
    handlesRef.current.forEach((h) => fc.remove(h))
    handlesRef.current = []
    guideLinesRef.current.forEach((g) => fc.remove(g))
    guideLinesRef.current = []
    anchorHandleMapRef.current.clear()
    hoverHandleRef.current = null
    selectedAnchorRef.current = null
    selectedAnchorsRef.current.clear()
    fc.renderAll()
  }

  // Morph a vertex handle's shape: a rounded square (looks like a circle) at
  // rest, a sharp square when hovered/dragged — so the pointer "changing shape"
  // reads as "this vertex is grabbable".
  const setHandleHover = (h: FabricObject, on: boolean) => {
    const isCtrl = (h as unknown as { _ctrl?: boolean })._ctrl
    if (isCtrl) {
      // Controls stay small circles; just tint on hover so they read as grabbable.
      h.set({ fill: on ? '#1d4ed8' : '#ffffff' })
      h.setCoords()
      return
    }
    if (on) {
      h.set({ rx: 0, ry: 0, width: 10, height: 10, fill: '#1d4ed8', strokeWidth: 2 })
    } else {
      const key = (h as unknown as { _key?: string })._key ?? ''
      const sel = selectedAnchorsRef.current.has(key)
      h.set(sel
        ? { rx: 0, ry: 0, width: 10, height: 10, fill: '#0ea5e9', strokeWidth: 1 }
        : { rx: 4, ry: 4, width: 8, height: 8, fill: '#2563eb', strokeWidth: 1 })
    }
    h.setCoords()
  }

  // Re-style every anchor handle to reflect the multi-select set: selected
  // anchors become cyan SQUARES (clearly distinct), unselected stay blue dots.
  // Cheap; called on selection change.
  const applyAnchorSelectionVisual = () => {
    handlesRef.current.forEach((h) => {
      if ((h as unknown as { _ctrl?: boolean })._ctrl) return
      const key = (h as unknown as { _key?: string })._key ?? ''
      const sel = selectedAnchorsRef.current.has(key)
      h.set(sel
        ? { rx: 0, ry: 0, width: 10, height: 10, fill: '#0ea5e9' }
        : { rx: 4, ry: 4, width: 8, height: 8, fill: '#2563eb' })
      h.setCoords()
    })
  }

  // Build a draggable handle for every on-curve / control point of a Path.
  // Anchors are always visible (blue squares). Bezier control points are
  // created hidden (small hollow circles) and only revealed — together with a
  // guide-line "arm" back to their anchor — once that anchor is selected (see
  // applyControlVisibility). This keeps primitives like circles uncluttered.
  const buildHandles = (p: Path) => {
    const fc = fcRef.current
    if (!fc) return
    const id = editIdOf(p)
    const m = p.calcTransformMatrix() as any
    const pathArr = p.path as unknown as (string | number)[][]
    // Key of the START anchor of segment `ci` (the END anchor of the prior
    // segment, or the M for the first segment). Reuses the shared helper.
    const cj = closedJoinKeys(pathArr)
    const isClosed = cj !== null
    const finalCi = isClosed ? Number(cj!.end.split(':')[0]) : -1
    // For most closed shapes (rect/ellipse/rounded-rect) the final on-curve
    // command's endpoint coincides with the M point — we skip a duplicate
    // anchor at the join.  But some closed shapes (regular polygon / star)
    // have a DISTINCT last vertex; skipping it would silently drop an
    // anchor.  Compute both points once and compare.
    let skipFinalAnchor = false
    if (isClosed && finalCi >= 0) {
      const fCmd = pathArr[finalCi] as any[]
      const fPi = fCmd[0] === 'C' ? 5 : fCmd[0] === 'Q' ? 3 : 1
      const fX = fCmd[fPi] as number, fY = fCmd[fPi + 1] as number
      const mX = (pathArr[0] as any[])[1], mY = (pathArr[0] as any[])[2]
      skipFinalAnchor = Math.hypot(fX - mX, fY - mY) < 1e-6
    }
    pathArr.forEach((seg, ci) => {
      const cmd = seg[0]
      if (cmd === 'Z' || cmd === 'z') return
      // The closing node (the final on-curve command's endpoint) coincides with
      // the M and is merged into it — so we must NOT build a separate anchor
      // handle for it, and its incoming bezier control is re-keyed to the M.
      const isFinalAnchor = isClosed && ci === finalCi && skipFinalAnchor
      // seg = [cmd, x0, y0, x1, y1, ...]; point i occupies indices (2i+1, 2i+2).
      const worldOf = (pi: number) => {
        const lx = seg[pi] as number
        const ly = seg[pi + 1] as number
        const pt = util.transformPoint(new Point(lx - p.pathOffset.x, ly - p.pathOffset.y), m)
        return { x: pt.x, y: pt.y }
      }
      // 1) Anchor handle for this segment (M/L endpoint, or C/Q END point).
      const anchorPi = cmd === 'C' ? 5 : cmd === 'Q' ? 3 : 1
      if (anchorPi < seg.length - 1 && !isFinalAnchor) {
        const a = worldOf(anchorPi)
        const ah = new Rect({
          left: a.x, top: a.y, originX: 'center', originY: 'center',
          width: 8, height: 8, rx: 4, ry: 4,
          fill: '#2563eb', stroke: '#ffffff', strokeWidth: 1,
          selectable: false, evented: false, hasControls: false, hasBorders: false,
          excludeFromExport: true, name: '__ph', hoverCursor: 'pointer',
        })
        ;(ah as { _ci?: number; _pi?: number })._ci = ci
        ;(ah as { _ci?: number; _pi?: number })._pi = anchorPi
        ;(ah as { _owner?: Path })._owner = p
        ;(ah as { _editId?: number })._editId = id
        ;(ah as { _key?: string })._key = `${id}:${ci}:${anchorPi}`
        fc.add(ah)
        handlesRef.current.push(ah)
        anchorHandleMapRef.current.set(`${id}:${ci}:${anchorPi}`, ah)
      }
      // 2) Bezier control handles + guide-line arms (hidden until anchor picked).
      const ctrlPis: number[] = cmd === 'C' ? [1, 3] : cmd === 'Q' ? [1] : []
      for (const pi of ctrlPis) {
        const c = worldOf(pi)
        const ch = new Rect({
          left: c.x, top: c.y, originX: 'center', originY: 'center',
          width: 6, height: 6, rx: 3, ry: 3,
          fill: '#ffffff', stroke: '#2563eb', strokeWidth: 1,
          selectable: false, evented: false, hasControls: false, hasBorders: false,
          excludeFromExport: true, name: '__ph', hoverCursor: 'pointer',
          visible: false,
        })
        ;(ch as { _ci?: number; _pi?: number })._ci = ci
        ;(ch as { _ci?: number; _pi?: number })._pi = pi
        ;(ch as { _ctrl?: boolean })._ctrl = true
        ;(ch as { _owner?: Path })._owner = p
        ;(ch as { _editId?: number })._editId = id
        // control1 → START anchor (outgoing arm); control2 → this END anchor.
        let anchorKey = pi === 1 ? segStartAnchorKey(p, ci) : `${id}:${ci}:${anchorPi}`
        // On a closed path the final command's END anchor IS the M node, so its
        // incoming control must attach to the M, not to a separate vanishing
        // anchor. Only when the final point truly coincides with M.
        if (skipFinalAnchor && ci === finalCi && cmd === 'C' && pi === 3) anchorKey = `${id}:0:1`
        ;(ch as { _anchorKey?: string })._anchorKey = anchorKey
        fc.add(ch)
        handlesRef.current.push(ch)
        // guide line from the anchor to this control point
        const g = new Line([c.x, c.y, c.x, c.y], {
          stroke: '#2563eb', strokeWidth: 1, opacity: 0.85,
          selectable: false, evented: false, hasControls: false, hasBorders: false,
          excludeFromExport: true, name: '__ph', visible: false,
        })
        ;(g as { _anchorH?: FabricObject })._anchorH = anchorHandleMapRef.current.get(anchorKey)
        ;(g as { _ctrlH?: FabricObject })._ctrlH = ch
        ;(g as { _owner?: Path })._owner = p
        ;(ch as { _guide?: FabricObject })._guide = g
        fc.add(g)
        guideLinesRef.current.push(g)
      }
    })
    fc.renderAll()
  }

  // Add a path to the vertex-edit session: make it primary, show its handles,
  // and record it in the edit set (so multiple paths can be edited at once).
  // Does NOT touch Fabric's active object — direct mode never object-selects.
  const enterEditMode = (p: Path) => {
    editPathObjRef.current = p
    editPathsRef.current.set(editIdOf(p), p)
    setEditMode(p, true)
    buildHandles(p)
  }

  // Top-most editable PATH under a scene point (used to enter vertex-edit mode
  // on a body click; direct mode runs with skipTargetFind, so Fabric can't
  // tell us). Returns null for empty space / non-path objects.
  const pathAtPoint = (sp: { x: number; y: number }): Path | null => {
    const fc = fcRef.current
    if (!fc) return null
    const pt = new Point(sp.x, sp.y)
    const objs = fc.getObjects()
    for (let i = objs.length - 1; i >= 0; i--) {
      const o = objs[i] as FabricObject & { type?: string }
      if (o.type !== 'path') continue
      const nm = (o as { name?: string }).name
      if (typeof nm === 'string' && nm.startsWith('__')) continue
      if (o.visible === false || o.selectable === false) continue
      if (o.containsPoint(pt)) return o as unknown as Path
    }
    return null
  }

  // Remove ONLY this path's handles/guide-lines (used before a single-path
  // rebuild). Does NOT touch selection — the global keys stay valid.
  const removePathHandles = (p: Path) => {
    const fc = fcRef.current
    if (!fc) return
    handlesRef.current = handlesRef.current.filter((h) => {
      if ((h as unknown as { _owner?: Path })._owner === p) { fc.remove(h); return false }
      return true
    })
    guideLinesRef.current = guideLinesRef.current.filter((g) => {
      if ((g as unknown as { _owner?: Path })._owner === p) { fc.remove(g); return false }
      return true
    })
    anchorHandleMapRef.current.forEach((h, k) => {
      if ((h as unknown as { _owner?: Path })._owner === p) anchorHandleMapRef.current.delete(k)
    })
  }

  // Tear down the whole vertex-edit session (all paths).
  const exitAllEdit = () => {
    clearHandles()
    editPathsRef.current.forEach((p) => setEditMode(p, false))
    editPathsRef.current.clear()
    editPathObjRef.current = null
    fcRef.current?.renderAll()
  }

  // Reveal only the control handles (and their guide-line arms) that belong to
  // the currently selected anchor; hide everything else. Called on anchor
  // selection / deselection and after rebuilds.
  const applyControlVisibility = () => {
    const fc = fcRef.current
    if (!fc) return
    const key = selectedAnchorRef.current
    handlesRef.current.forEach((h) => {
      if ((h as unknown as { _ctrl?: boolean })._ctrl) h.visible = false
    })
    guideLinesRef.current.forEach((g) => { g.visible = false })
    if (key) {
      handlesRef.current.forEach((h) => {
        const ch = h as unknown as { _ctrl?: boolean; _anchorKey?: string; _guide?: FabricObject }
        if (ch._ctrl && ch._anchorKey === key) {
          h.visible = true
          const g = ch._guide
          if (g) {
            const ah = (g as unknown as { _anchorH?: FabricObject })._anchorH
            if (ah) g.set({ x1: ah.left, y1: ah.top, x2: h.left, y2: h.top, visible: true })
          }
        }
      })
    }
    fc.renderAll()
  }

  // Reposition all handles (except the one being dragged) to match their OWN
  // path — each handle carries `_owner`, so one pass covers every edited path.
  const positionHandles = (p?: Path) => {
    const fc = fcRef.current
    if (!fc) return
    handlesRef.current.forEach((h) => {
      if (h === dragHandleRef.current) return
      const owner = (h as unknown as { _owner?: Path })._owner ?? p
      if (!owner) return
      const ci = (h as unknown as { _ci: number })._ci
      const pi = (h as unknown as { _pi: number })._pi
      const lx = (owner.path as unknown as (string | number)[][])[ci][pi] as number
      const ly = (owner.path as unknown as (string | number)[][])[ci][pi + 1] as number
      const m = owner.calcTransformMatrix() as any
      // See buildHandles: shift by -pathOffset before applying the matrix.
      const abs = util.transformPoint(
        new Point(lx - owner.pathOffset.x, ly - owner.pathOffset.y),
        m,
      )
      h.set({ left: abs.x, top: abs.y })
    })
    // Keep any visible guide-line arms attached to their anchor/control.
    guideLinesRef.current.forEach((g) => {
      if (!g.visible) return
      const ah = (g as unknown as { _anchorH?: FabricObject })._anchorH
      const ch = (g as unknown as { _ctrlH?: FabricObject })._ctrlH
      if (ah && ch) g.set({ x1: ah.left, y1: ah.top, x2: ch.left, y2: ch.top })
    })
    fc.renderAll()
  }

  // World-space position of a path command point (ci, pi). Uses the exact same
  // transform as buildHandles/positionHandles, so a vertex's handle sits on it.
  const worldOfVertex = (p: Path, ci: number, pi: number): { x: number; y: number } => {
    const m = p.calcTransformMatrix() as any
    const pathArr = p.path as unknown as (string | number)[][]
    const lx = pathArr[ci][pi] as number
    const ly = pathArr[ci][pi + 1] as number
    const pt = util.transformPoint(new Point(lx - p.pathOffset.x, ly - p.pathOffset.y), m)
    return { x: pt.x, y: pt.y }
  }

  // Global key of the START (on-curve) anchor of segment `ci` (the END anchor
  // of the prior segment, or the M for the first segment). Used to find which
  // bezier control handles are attached to a given anchor.
  const segStartAnchorKey = (p: Path, ci: number): string => {
    if (ci === 0) return gkey(p, 0, 1)
    const pathArr = p.path as unknown as (string | number)[][]
    const prev = pathArr[ci - 1]
    const pi = prev.length - 2 // last on-curve point of the previous segment
    return gkey(p, ci - 1, pi)
  }

  // Apply a dragged handle's new position back into the Path geometry.
  //
  // Strategy: convert EVERY on-curve / control point to world space, edit that
  // world set (dragged anchor -> handle position; its linked bezier controls ->
  // old world + same delta; all other points -> unchanged), then write each
  // point back using the matrix + pathOffset captured BEFORE the edit. Because
  // the matrix and pathOffset are left untouched during the move (we do NOT
  // call setBoundingBox here), every vertex lands exactly on its target world
  // coordinate — the whole-shape "fly" from the old left/top-compensation
  // approach is gone. Metadata (width/height/pathOffset) is reconciled on
  // mouse:up by finalizePathEdit so the selection bbox stays correct.
    // Reconcile the path's width/height/pathOffset AND the object position
    // (left/top) with the CURRENT geometry so the selection box tracks the
    // edited shape — in BOTH size and POSITION — WITHOUT moving the shape.
    //
    // We deliberately do NOT call Fabric's setBoundingBox(true): that calls
    // setPositionByOrigin(pathOffset, 'center', 'center') using the LOCAL
    // pathOffset (e.g. 50,50) as if it were a CANVAS coordinate, flinging the
    // whole shape to the local origin ("fly" away).
    //
    // The caller already moved each edited vertex to its true world position
    // (via inv0/po0) before calling this, so the geometry is correct on screen.
    // We then update width/height/pathOffset to the new geometry and shift
    // left/top by exactly M·(npo - po0) — the canvas-space movement of the
    // geometry's local bbox center — which keeps every vertex at its world
    // position while re-centering the (oriented) selection box on the geometry.
    const reconcilePathBBox = (p: Path, doRound: boolean) => {
      const pathArr = p.path as unknown as (string | number)[][]
      // Current frame BEFORE mutating (pathOffset-independent).
      const m = p.calcTransformMatrix() as unknown as number[]
      const a = m[0], b = m[1], c = m[2], d = m[3]
      const po = { x: p.pathOffset.x, y: p.pathOffset.y } // old local center
      const oldCenter = p.getCenterPoint() as unknown as { x: number; y: number }

      // New geometry bbox (stroke-excluded) in local path coordinates.
      const dims = (p as any)._calcDimensions()

      // Shift left/top by the canvas-space movement of the geometry center when
      // pathOffset moves po -> npo. This is what keeps the shape visually fixed.
      const dx = dims.pathOffset.x - po.x
      const dy = dims.pathOffset.y - po.y
      const shiftX = a * dx + c * dy
      const shiftY = b * dx + d * dy

      p.set({
        width: dims.width,
        height: dims.height,
        pathOffset: dims.pathOffset,
      })
      p.setPositionByOrigin(
        new Point(oldCenter.x + shiftX, oldCenter.y + shiftY),
        'center',
        'center',
      )

      // Tidy save data on mouse:up: reconstruct local coords in the NEW frame so
      // world positions are preserved (only precision changes). A positional
      // no-op — skipped during drag (doRound=false) to avoid per-frame drift.
      if (doRound) {
        const m2 = p.calcTransformMatrix() as any
        const inv2 = util.invertTransform(m2)
        const po2 = { x: dims.pathOffset.x, y: dims.pathOffset.y }
        const world = new Map<string, { x: number; y: number }>()
        pathArr.forEach((seg, cc) => {
          const cmd = seg[0]
          if (cmd === 'Z' || cmd === 'z') return
          for (let q = 1; q + 1 < seg.length; q += 2) {
            world.set(`${cc}:${q}`, worldOfVertex(p, cc, q))
          }
        })
        world.forEach((w, key) => {
          const [cc, q] = key.split(':').map(Number)
          const l = util.transformPoint(new Point(w.x, w.y), inv2)
          pathArr[cc][q] = Math.round(l.x + po2.x)
          pathArr[cc][q + 1] = Math.round(l.y + po2.y)
        })
      }
    }

  const onHandleMove = (h: FabricObject) => {
    const fc = fcRef.current
    const p0 = (h as unknown as { _owner?: Path })._owner ?? editPathObjRef.current ?? null
    if (!fc || !p0) return
    const ci = (h as unknown as { _ci: number })._ci
    const pi = (h as unknown as { _pi: number })._pi
    const isCtrl = (h as unknown as { _ctrl?: boolean })._ctrl === true
    const target = h.getCenterPoint() as unknown as { x: number; y: number }

    const anchorOld = worldOfVertex(p0, ci, pi)
    const ddx = target.x - anchorOld.x
    const ddy = target.y - anchorOld.y

    const draggedKey = gkey(p0, ci, pi)
    // Multi-select: dragging a SELECTED anchor (with 2+ selected) translates
    // every selected anchor by the same delta, so they move as a group — even
    // across multiple edited paths.
    const multi =
      !isCtrl && selectedAnchorsRef.current.size >= 2 && selectedAnchorsRef.current.has(draggedKey)

    if (!multi) {
      // ---- Single-path single-anchor (or control) drag ----
      const pathArr = p0.path as unknown as (string | number)[][]
      const m0 = p0.calcTransformMatrix() as any
      const inv0 = util.invertTransform(m0)
      const po0 = { x: p0.pathOffset.x, y: p0.pathOffset.y }
      const world = new Map<string, { x: number; y: number }>()
      pathArr.forEach((seg, c) => {
        const cmd = seg[0]
        if (cmd === 'Z' || cmd === 'z') return
        for (let q = 1; q + 1 < seg.length; q += 2) world.set(`${c}:${q}`, worldOfVertex(p0, c, q))
      })
      // On a closed path the M node and the final on-curve endpoint are the SAME
      // node. Dragging the M must move that endpoint too, so the closing edge
      // stays attached to the (single) join node.
      const cj = closedJoinKeys(pathArr)
      let partnerKey: string | null = null
      if (cj && !isCtrl) {
        const local = `${ci}:${pi}`
        if (local === cj.m) partnerKey = cj.end
        else if (local === cj.end) partnerKey = cj.m
      }
      // Which bezier controls ride along with this anchor (vector-editor-style).
      const linked = new Set<string>()
      if (!isCtrl) {
        handlesRef.current.forEach((ch) => {
          const c = ch as unknown as { _ctrl?: boolean; _anchorKey?: string; _ci: number; _pi: number }
          if (c._ctrl && c._anchorKey === draggedKey) linked.add(`${c._ci}:${c._pi}`)
        })
      }
      world.forEach((w, key) => {
        const [c, q] = key.split(':').map(Number)
        let tx = w.x
        let ty = w.y
        if (c === ci && q === pi) {
          tx = target.x; ty = target.y
        } else if (partnerKey && key === partnerKey) {
          tx = target.x; ty = target.y
        } else if (linked.has(key)) {
          tx = w.x + ddx; ty = w.y + ddy
        }
        const l = util.transformPoint(new Point(tx, ty), inv0)
        pathArr[c][q] = l.x + po0.x
        pathArr[c][q + 1] = l.y + po0.y
      })
      reconcilePathBBox(p0, false)
      p0.setCoords()
      ;(p0 as unknown as { dirty?: boolean }).dirty = true
      positionHandles(p0)
      fc.renderAll()
      return
    }

    // ---- Multi-select across paths: translate every selected anchor (plus its
    // attached bezier controls + closed-path partner) by the same delta, then
    // write each owner's points back in its own local frame. ----
    const byOwner = new Map<Path, Set<string>>() // local `${ci}:${pi}` keys per path
    selectedAnchorsRef.current.forEach((gk) => {
      const { p, ci: c, pi: q } = parseKey(gk)
      if (!p) return
      let s = byOwner.get(p)
      if (!s) { s = new Set(); byOwner.set(p, s) }
      const local = `${c}:${q}`
      s.add(local)
      const pathArr = p.path as unknown as (string | number)[][]
      const cj = closedJoinKeys(pathArr)
      if (cj) {
        if (local === cj.m) s.add(cj.end)
        else if (local === cj.end) s.add(cj.m)
      }
      handlesRef.current.forEach((ch) => {
        const cc = ch as unknown as { _ctrl?: boolean; _anchorKey?: string; _ci: number; _pi: number }
        if (cc._ctrl && cc._anchorKey === gk) s.add(`${cc._ci}:${cc._pi}`)
      })
    })

    byOwner.forEach((localKeys, p) => {
      const pathArr = p.path as unknown as (string | number)[][]
      const m0 = p.calcTransformMatrix() as any
      const inv0 = util.invertTransform(m0)
      const po0 = { x: p.pathOffset.x, y: p.pathOffset.y }
      const world = new Map<string, { x: number; y: number }>()
      pathArr.forEach((seg, c) => {
        const cmd = seg[0]
        if (cmd === 'Z' || cmd === 'z') return
        for (let q = 1; q + 1 < seg.length; q += 2) world.set(`${c}:${q}`, worldOfVertex(p, c, q))
      })
      world.forEach((w, key) => {
        if (!localKeys.has(key)) return
        const [c, q] = key.split(':').map(Number)
        // The dragged anchor lands exactly on the pointer; all others follow by
        // the same delta. (For the dragged anchor w + delta already equals target.)
        let tx = w.x + ddx
        let ty = w.y + ddy
        if (p === p0 && key === `${ci}:${pi}`) { tx = target.x; ty = target.y }
        const l = util.transformPoint(new Point(tx, ty), inv0)
        pathArr[c][q] = l.x + po0.x
        pathArr[c][q + 1] = l.y + po0.y
      })
      reconcilePathBBox(p, false)
      p.setCoords()
      ;(p as unknown as { dirty?: boolean }).dirty = true
    })
    positionHandles(p0)
    fc.renderAll()
  }

  // Reconcile path metadata (width/height/pathOffset) with the edited geometry
  // on mouse:up. Same as the per-frame reconcile used during drag, but rounds
  // to tidy save data. The shape does NOT jump because world positions are
  // preserved under the new frame.
  const finalizePathEdit = (p: Path) => {
    const fc = fcRef.current
    if (!fc) return
    reconcilePathBBox(p, true)
    p.setCoords()
    ;(p as unknown as { dirty?: boolean }).dirty = true
    positionHandles(p)
    fc.renderAll()
  }

  // ---- Anchor point properties (direct-select) -------------------------
  // Apply a set of absolute world-space positions to path command points.
  // Used by the anchor coordinate editor and the "make smooth" action. The
  // world->local conversion uses the frame captured before any bbox change,
  // exactly like onHandleMove, so geometry stays stable (no "fly").
  const applyWorldEdits = (
    p: Path,
    edits: Map<string, { x: number; y: number }>,
    doRound: boolean,
  ) => {
    const fc = fcRef.current
    if (!fc) return
    const pathArr = p.path as unknown as (string | number)[][]
    const m0 = p.calcTransformMatrix() as any
    const inv0 = util.invertTransform(m0)
    const po0 = { x: p.pathOffset.x, y: p.pathOffset.y }
    const world = new Map<string, { x: number; y: number }>()
    pathArr.forEach((seg, c) => {
      const cmd = seg[0]
      if (cmd === 'Z' || cmd === 'z') return
      for (let q = 1; q + 1 < seg.length; q += 2) {
        world.set(`${c}:${q}`, worldOfVertex(p, c, q))
      }
    })
    world.forEach((_w, key) => {
      const e = edits.get(key)
      if (!e) return
      const [c, q] = key.split(':').map(Number)
      const l = util.transformPoint(new Point(e.x, e.y), inv0)
      if (doRound) {
        pathArr[c][q] = Math.round(l.x + po0.x)
        pathArr[c][q + 1] = Math.round(l.y + po0.y)
      } else {
        pathArr[c][q] = l.x + po0.x
        pathArr[c][q + 1] = l.y + po0.y
      }
    })
    reconcilePathBBox(p, doRound)
    p.setCoords()
    ;(p as unknown as { dirty?: boolean }).dirty = true
    positionHandles(p)
    fc.renderAll()
  }

  // Move an on-curve anchor to a new world position. Any bezier control handles
  // attached to it (and the closed-path partner node, when the dragged node is
  // the shared M/close join) ride along by the same delta — vector-editor-style.
  const setAnchorWorldPos = (
    p: Path, ci: number, pi: number, x: number, y: number, doRound: boolean,
  ) => {
    const pathArr = p.path as unknown as (string | number)[][]
    const cj = closedJoinKeys(pathArr)
    const localKey = `${ci}:${pi}`
    const gk = gkey(p, ci, pi)
    let partnerKey: string | null = null
    if (cj) {
      if (localKey === cj.m) partnerKey = cj.end
      else if (localKey === cj.end) partnerKey = cj.m
    }
    const linked = new Set<string>()
    handlesRef.current.forEach((ch) => {
      const c = ch as unknown as { _ctrl?: boolean; _anchorKey?: string; _ci: number; _pi: number }
      if (c._ctrl && c._anchorKey === gk) linked.add(`${c._ci}:${c._pi}`)
    })
    const old = worldOfVertex(p, ci, pi)
    const ddx = x - old.x
    const ddy = y - old.y
    const edits = new Map<string, { x: number; y: number }>()
    edits.set(localKey, { x, y })
    if (partnerKey) edits.set(partnerKey, { x, y })
    linked.forEach((k) => {
      const [c, q] = k.split(':').map(Number)
      const w = worldOfVertex(p, c, q)
      edits.set(k, { x: w.x + ddx, y: w.y + ddy })
    })
    applyWorldEdits(p, edits, doRound)
  }

  // Local path indices of the incoming / outgoing bezier control attached to an
  // anchor. A C segment carries control2 (incoming to its end anchor) and its
  // successor carries control1 (outgoing from its start anchor). The M node's
  // incoming control is the closing segment's control2 on closed paths.
  const anchorControlKeys = (
    p: Path, ci: number, pi: number,
  ): { inC: { c: number; q: number } | null; outC: { c: number; q: number } | null } => {
    const pathArr = p.path as unknown as (string | number)[][]
    const n = pathArr.length
    const cj = closedJoinKeys(pathArr)
    let inC: { c: number; q: number } | null = null
    let outC: { c: number; q: number } | null = null
    if (ci === 0 && pi === 1) {
      // M node: outgoing = control1 of the first drawing command; incoming =
      // control2 of the final closing segment (closed paths only).
      if (n > 1) {
        const s1 = pathArr[1][0]
        if (s1 === 'C' || s1 === 'Q') outC = { c: 1, q: 1 }
      }
      if (cj) {
        const fc = Number(cj.end.split(':')[0])
        if (pathArr[fc][0] === 'C') inC = { c: fc, q: 3 }
      }
    } else {
      const seg = pathArr[ci]
      const cmd = seg[0]
      if (cmd === 'C') inC = { c: ci, q: 3 }
      let ni = ci + 1
      while (ni < n && (pathArr[ni][0] === 'Z' || pathArr[ni][0] === 'z')) ni++
      if (ni < n) {
        const ns = pathArr[ni][0]
        if (ns === 'C' || ns === 'Q') outC = { c: ni, q: 1 }
      }
    }
    return { inC, outC }
  }

  type AnchorType = 'corner' | 'smooth' | 'bezier' | 'symmetric'
  // Index of the on-curve END point of a path command (also where its incoming
  // bezier control attaches for C segments).
  const endPiOf = (seg: (string | number)[]): number =>
    seg[0] === 'C' || seg[0] === 'c' ? 5
      : seg[0] === 'Q' || seg[0] === 'q' ? 3 : 1

  // World position of the on-curve anchor that PRECEDES segment `ci` (its START
  // anchor); null for an open path's first node.
  const prevAnchorWorld = (p: Path, ci: number): { x: number; y: number } | null => {
    const pathArr = p.path as unknown as (string | number)[][]
    if (ci === 0) {
      const cj = closedJoinKeys(pathArr)
      if (cj) {
        const fc = Number(cj.end.split(':')[0])
        return worldOfVertex(p, fc, endPiOf(pathArr[fc] as (string | number)[]))
      }
      return null
    }
    return worldOfVertex(p, ci - 1, endPiOf(pathArr[ci - 1] as (string | number)[]))
  }
  // World position of the on-curve anchor that FOLLOWS segment `ci` (the END
  // anchor of the segment after ci); wraps to the M on closed paths.
  const nextAnchorWorld = (p: Path, ci: number): { x: number; y: number } | null => {
    const pathArr = p.path as unknown as (string | number)[][]
    const n = pathArr.length
    let ni = ci + 1
    while (ni < n && (pathArr[ni][0] === 'Z' || pathArr[ni][0] === 'z')) ni++
    if (ni < n) return worldOfVertex(p, ni, endPiOf(pathArr[ni] as (string | number)[]))
    const cj = closedJoinKeys(pathArr)
    if (cj) return worldOfVertex(p, 0, 1)
    return null
  }

  // Ensure BOTH the incoming and outgoing bezier control points of anchor
  // (ci, ...) exist in the path data, creating them (by rewriting adjacent
  // straight-line L segments into cubics) when missing. New controls start
  // coincident with the anchor (zero length); the caller positions them.
  // Mutates pathArr in place. Does NOT change geometry positionally.
  const ensureAnchorHandles = (p: Path, ci: number) => {
    const pathArr = p.path as unknown as (string | number)[][]
    const n = pathArr.length
    // Incoming control lives on segment ci (the segment whose END is this anchor).
    if (ci >= 1) {
      const seg = pathArr[ci] as (string | number)[]
      const cmd = seg[0]
      if (cmd === 'L' || cmd === 'l') {
        const pseg = pathArr[ci - 1] as (string | number)[]
        const ppi = endPiOf(pseg)
        const px = pseg[ppi] as number, py = pseg[ppi + 1] as number
        const bx = seg[1] as number, by = seg[2] as number
        // c1 (outgoing of prev) -> prev (zero length keeps prev a corner);
        // c2 (incoming of this anchor) -> anchor (zero length, set later).
        pathArr[ci] = ['C', px, py, bx, by, bx, by]
      }
    }
    // Outgoing control lives on the segment that STARTS at this anchor.
    let ni = ci + 1
    while (ni < n && (pathArr[ni][0] === 'Z' || pathArr[ni][0] === 'z')) ni++
    if (ni < n) {
      const seg = pathArr[ni] as (string | number)[]
      const cmd = seg[0]
      if (cmd === 'L' || cmd === 'l') {
        const cseg = pathArr[ci] as (string | number)[]
        const cpi = endPiOf(cseg)
        const bx = cseg[cpi] as number, by = cseg[cpi + 1] as number
        const nx = seg[1] as number, ny = seg[2] as number
        // c1 (outgoing of this anchor) -> anchor (zero length); c2 (incoming of
        // next) -> next (zero length keeps next a corner).
        pathArr[ni] = ['C', bx, by, nx, ny, nx, ny]
      }
    }
  }

  // Rebuild the on-canvas vertex/control handles for ONE path after its data
  // changed structurally (e.g. an L->C rewrite). Selection keys are global and
  // stay valid, so no save/restore is needed — other edited paths are untouched.
  const rebuildAnchorEditor = (p: Path) => {
    removePathHandles(p)
    buildHandles(p)
    applyControlVisibility()
    applyAnchorSelectionVisual()
    positionHandles(p)
    fcRef.current?.renderAll()
    bump()
  }

  // Classify an anchor: no control handles -> corner; both handles present and
  // colinear (opposite directions) -> smooth (equal length -> symmetric);
  // otherwise (one handle, or two non-colinear) -> bezier.
  const anchorTypeOf = (p: Path, ci: number, pi: number): AnchorType => {
    const { inC, outC } = anchorControlKeys(p, ci, pi)
    if (!inC && !outC) return 'corner'
    if (inC && outC) {
      const a = worldOfVertex(p, ci, pi)
      const iw = worldOfVertex(p, inC.c, inC.q)
      const ow = worldOfVertex(p, outC.c, outC.q)
      const vix = iw.x - a.x, viy = iw.y - a.y
      const vox = ow.x - a.x, voy = ow.y - a.y
      const cross = vix * voy - viy * vox
      const dot = vix * vox + viy * voy
      const lin = Math.hypot(vix, viy)
      const lout = Math.hypot(vox, voy)
      const tol = 1e-3 * (lin + lout + 1)
      if (dot < 0 && Math.abs(cross) <= tol) {
        if (Math.abs(lin - lout) <= tol) return 'symmetric'
        return 'smooth'
      }
      return 'bezier'
    }
    return 'bezier'
  }

  // Convert an anchor (ci, pi) to a target type:
  //  - 'corner'     : collapse both handles onto the anchor (sharp corner).
  //  - 'smooth'     : align both handles on one line through the anchor,
  //                   preserving each handle's length (tangent = bisector).
  //  - 'symmetric'  : like smooth but equal handle lengths.
  // Works for ANY anchor, including zero-length corner handles and straight
  // (L) segments — missing controls are created and a tangent is synthesised
  // from the neighbouring on-curve anchors.
  const convertAnchor = (
    p: Path, ci: number, pi: number,
    type: 'corner' | 'smooth' | 'symmetric', doRound: boolean,
  ) => {
    const A = worldOfVertex(p, ci, pi) // anchor world pos (stable across L->C)
    ensureAnchorHandles(p, ci)
    const seg = (p.path as unknown as (string | number)[][])[ci] as (string | number)[]
    const newPi = endPiOf(seg)
    // Keep the selected-anchor key valid after any L->C change (end pi 1 -> 5).
    if (selectedAnchorRef.current === gkey(p, ci, pi)) {
      selectedAnchorRef.current = gkey(p, ci, newPi)
    }
    if (selectedAnchorsRef.current.has(gkey(p, ci, pi))) {
      selectedAnchorsRef.current.delete(gkey(p, ci, pi))
      selectedAnchorsRef.current.add(gkey(p, ci, newPi))
    }
    const { inC, outC } = anchorControlKeys(p, ci, pi)
    const prev = prevAnchorWorld(p, ci)
    const next = nextAnchorWorld(p, ci)
    const sub = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: a.x - b.x, y: a.y - b.y })
    const add = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: a.x + b.x, y: a.y + b.y })
    const mag = (v: { x: number; y: number }) => Math.hypot(v.x, v.y)
    const norm = (v: { x: number; y: number }) => {
      const m = mag(v)
      return m > 1e-9 ? { x: v.x / m, y: v.y / m } : { x: 0, y: 0 }
    }
    const inVec = inC ? sub(worldOfVertex(p, inC.c, inC.q), A) : { x: 0, y: 0 }
    const outVec = outC ? sub(worldOfVertex(p, outC.c, outC.q), A) : { x: 0, y: 0 }
    const lin = mag(inVec), lout = mag(outVec)
    // Tangent arriving at / leaving the anchor. Prefer an existing handle's
    // direction; fall back to the neighbouring edge when the handle is absent
    // or zero-length (so corners get a real tangent to smooth along).
    let tIn: { x: number; y: number } | null = lin > 1e-6 ? norm({ x: -inVec.x, y: -inVec.y })
      : prev ? norm(sub(A, prev)) : null
    let tOut: { x: number; y: number } | null = lout > 1e-6 ? norm(outVec)
      : next ? norm(sub(next, A)) : null
    if (!tIn && tOut) { const r = { x: -tOut.x, y: -tOut.y }; tIn = r }
    if (!tOut && tIn) { const r = { x: -tIn.x, y: -tIn.y }; tOut = r }
    if (!tIn || !tOut) return // cannot infer a tangent (e.g. open endpoint w/o handles)
    const bis = norm(add(tOut, tIn))
    if (bis.x === 0 && bis.y === 0) return
    // Handle lengths: keep existing, else synthesise from the neighbour edge.
    const inLen = lin > 1e-6 ? lin : (prev ? Math.max(12, mag(sub(A, prev)) * 0.33) : 30)
    const outLen = lout > 1e-6 ? lout : (next ? Math.max(12, mag(sub(next, A)) * 0.33) : 30)
    const edits = new Map<string, { x: number; y: number }>()
    if (type === 'corner') {
      if (inC) edits.set(`${inC.c}:${inC.q}`, A)
      if (outC) edits.set(`${outC.c}:${outC.q}`, A)
    } else if (type === 'smooth') {
      if (inC) edits.set(`${inC.c}:${inC.q}`, { x: A.x - bis.x * inLen, y: A.y - bis.y * inLen })
      if (outC) edits.set(`${outC.c}:${outC.q}`, { x: A.x + bis.x * outLen, y: A.y + bis.y * outLen })
    } else { // symmetric
      const L = (inLen > 1e-6 && outLen > 1e-6) ? Math.min(inLen, outLen)
        : inLen > 1e-6 ? inLen
          : outLen > 1e-6 ? outLen
            : Math.max(12, (prev && next ? Math.min(mag(sub(A, prev)), mag(sub(next, A))) * 0.33 : 30))
      if (inC) edits.set(`${inC.c}:${inC.q}`, { x: A.x - bis.x * L, y: A.y - bis.y * L })
      if (outC) edits.set(`${outC.c}:${outC.q}`, { x: A.x + bis.x * L, y: A.y + bis.y * L })
    }
    // Same history guard as boolean / image import: applyWorldEdits' reconcile
    // and finalizePathEdit's reconcile both fire object:modified -> onObjChange
    // -> an automatic pushHist; skipHist collapses them into one undo entry.
    skipHist.current = true
    applyWorldEdits(p, edits, doRound)
    finalizePathEdit(p)
    skipHist.current = false
    rebuildAnchorEditor(p)
  }

  // Toggle the affordances that let a Path be vertex-edited in direct mode.
  // We hide Fabric's default 8 bounding-box handles AND the selection border
  // (hasControls:false, hasBorders:false) so the ONLY visible grips are our
  // real-vertex handles — a click on an anchor must not read as "the whole
  // object is selected". The body stays selectable so the whole shape can
  // still be moved while not in vertex-edit.
  const setEditMode = (p: FabricObject, on: boolean) => {
    p.set({
      hasControls: !on,
      hasBorders: !on,
      lockMovementX: false,
      lockMovementY: false,
    })
    // Editing a path mutates its `path` commands directly, which shifts the
    // bbox / pathOffset every frame. A raster cache (Fabric's default
    // objectCaching) can keep drawing the bitmap at a stale offset while the
    // live-computed vertex handles stay correct — the whole shape looks like
    // it "flies" during the drag. Arrows already disable caching for the same
    // reason; disable it for ANY path while it is in vertex-edit mode and
    // restore the original value on exit.
    if (on) {
      const pp = p as unknown as { __editCaching?: boolean; objectCaching?: boolean }
      if (pp.__editCaching === undefined) pp.__editCaching = pp.objectCaching ?? true
      p.set({ objectCaching: false } as Partial<FabricObject>)
    } else {
      const pp = p as unknown as { __editCaching?: boolean }
      if (pp.__editCaching !== undefined) {
        p.set({ objectCaching: pp.__editCaching } as Partial<FabricObject>)
        pp.__editCaching = undefined
      }
    }
    p.setCoords()
  }

  // Enter/refresh the vertex-edit session. Supports MULTI-path editing: a
  // Shift+click that adds another path to the edit set (via mouse:down:before)
  // registers it here BEFORE this runs, so `a` is already a member and we keep
  // the others instead of tearing the whole session down.
  const refreshPathEdit = () => {
    const fc = fcRef.current
    if (!fc) return
    if (toolRef.current !== 'direct') {
      exitAllEdit()
      return
    }
    // Direct mode: the edit session is driven by our own refs (mouse:down /
    // mouse:down:before / applyTool), never by Fabric's active object — which
    // we keep empty in direct mode so no "object selection" ever exists (only
    // vertices are selectable). We only seed a session from a previously
    // selected path when there is none yet (entering direct mode with a path).
    if (editPathsRef.current.size === 0) {
      const a = fc.getActiveObject() as FabricObject & { type?: string; isType?: (t: string) => boolean } | null
      // NOTE: Fabric 6 reports `type` as LOWERCASE ('path'), not 'Path'.
      const isPathLike =
        a && (a.type === 'path' || a.isType?.('path')) &&
        !(a.isType?.('activeselection')) &&
        !(a.isType?.('group')) &&
        !(a.isType?.('multiselection'))
      if (isPathLike) enterEditMode(a as unknown as Path)
    }
  }

  // Tear down any in-progress line/arc/pen/curvature draft.
  const cancelDraft = () => {
    clearPenPreview()
    clearKnifePreview()
    clearKnifeAnchors()
    clearPenAnchors()
    if (hideToolGuides()) fcRef.current?.renderAll()
    drawPenSnap(null)
    penPtsRef.current = []
    penCursorRef.current = null
    penContinueObjRef.current = null
    penContinueFromRef.current = null
    lineStartRef.current = null
    arcCenterRef.current = null
    shapeStartRef.current = null
    pendingAddRef.current = null
    syncInteractionFlags()
  }

  // Reconcile Fabric's interaction flags (group-selection marquee + target
  // hit-testing) with the current tool. Drawing/pan tools disable both; the
  // select tool enables both. Called on tool switch and whenever a
  // non-persistent overlay (e.g. the unified Add placement) starts or ends, so
  // the marquee never appears while placing a shape.
  const syncInteractionFlags = () => {
    const fc = fcRef.current
    if (!fc) return
    const t = toolRef.current
    const drawing = t === 'pen' || t === 'curvature' || t === 'line' || t === 'arc' || t === 'shape' || t === 'text' || t === 'cut'
    const panning = t === 'pan'
    // Direct-select disables Fabric's marquee/multi-select too: marquee must
    // select ANCHORS (handled by our own marqueeRef logic), not whole objects.
    fc.selection = !drawing && !panning && t !== 'direct'
    // Direct-select also runs with skipTargetFind: Fabric never sets an active
    // object, so clicking a path body can't "select the object" — only our
    // vertex handles are selectable (we hit-test them + paths ourselves).
    fc.skipTargetFind = drawing || panning || t === 'direct'
    // Direct-select: disable Fabric's Shift multi-select so a Shift+click on a
    // DIFFERENT object can't group both into an ActiveSelection (which shows the
    // blue border and tears down the vertex handles). Our own anchor multi-select
    // reads e.shiftKey directly, so it keeps working unaffected.
    fc.selectionKey = t === 'direct' ? null : 'shiftKey'
  }

  // Switch the active tool, wiring Fabric's interaction flags + direct-mode
  // anchor handles + draft cleanup.
  const applyTool = (t: Tool) => {
    const fc = fcRef.current
    if (!fc) return
    // Phone-web: vertex editing (direct mode) is disabled; keep draw/select.
    if (t === 'direct' && useResponsiveStore.getState().isPhoneWeb) return
    if (toolRef.current !== t) {
      if (toolRef.current === 'direct') {
        exitAllEdit()
      }
      if (
        toolRef.current === 'pen' ||
        toolRef.current === 'curvature' ||
        toolRef.current === 'line' ||
        toolRef.current === 'arc' ||
        toolRef.current === 'shape' ||
        toolRef.current === 'cut'
      ) {
        cancelDraft()
      }
    }
    toolRef.current = t
    setTool(t)
    const drawing = t === 'pen' || t === 'curvature' || t === 'line' || t === 'arc' || t === 'shape' || t === 'text' || t === 'cut'
    const panning = t === 'pan'
    // Drawing tools: no selection, ignore targets. Pan tool: no selection and
    // ignore targets so dragging always pans the viewport (never grabs objects).
    // This is what resolves the "pan vs select" conflict — pan is an explicit
    // mode instead of a modifier/empty-canvas guess.
    // Direct-select also disables Fabric's marquee/multi-select AND target
    // finding (anchors are handled by our own logic; no object selection).
    fc.selection = !drawing && !panning && t !== 'direct'
    fc.skipTargetFind = drawing || panning || t === 'direct'
    // Direct-select: disable Fabric's Shift multi-select (see syncInteractionFlags).
    fc.selectionKey = t === 'direct' ? null : 'shiftKey'
    // Eyedropper: Fabric must NOT target/select the clicked shape. If it did,
    // clicking B would select B and discard A before `onDrawDown` runs, so the
    // "restyle the previously-selected object" path would find dest===target and
    // silently fail. With skipTargetFind=true Fabric treats the click as empty
    // and discards the active object — so we capture the destination (A) right
    // now in eyedropperDestRef before that happens. The branch re-enables
    // skipTargetFind transiently to read B's style.
    if (t === 'eyedropper') {
      fc.selection = false
      fc.skipTargetFind = true
      eyedropperDestRef.current = fc.getActiveObject() ?? prevSelectionRef.current ?? null
    }
    fc.defaultCursor = panning ? 'grab' : 'default'
    if (t === 'direct') {
      // Seed the vertex-edit session from the currently-selected path, then
      // DROP the object-selection state — direct mode only selects vertices.
      refreshPathEdit()
      fc.discardActiveObject()
    }
    // #653: scissors shows NO persistent anchor highlight — an anchor is only
    // highlighted when the cursor hovers directly over it (see showKnifePreview).
    if (t === 'cut') clearKnifeAnchors()
    fc.renderAll()
  }

  // Resolve a pointer position to SCENE coordinates.
  //
  // This is the EXACT inverse of drawGridOverlay's world→device mapping, so a
  // vertex that snaps to the grid lands precisely on a visible grid
  // intersection and stays aligned under zoom / pan / scroll. We deliberately
  // compute it from the live bounding rect + the live viewportTransform instead
  // of going through Fabric's getScenePoint(): the latter relies on a cached
  // `_offset` plus a `cssScale` correction, both of which can drift when the
  // canvas sits inside a scrolled/positioned container (or under Electron's DPR
  // handling) — producing exactly the "anchor lands to the lower-right of the
  // grid line" symptom that grid snapping exposed.
  const scenePtOf = (opt: { e: Event } & Record<string, unknown>): { x: number; y: number } => {
    const fc = fcRef.current
    if (!fc) return { x: 0, y: 0 }
    const e = opt.e as MouseEvent
    if (e && typeof e.clientX === 'number') {
      const rect = fc.upperCanvasEl.getBoundingClientRect()
      const cssW = rect.width || fc.width || 1
      const cssH = rect.height || fc.height || 1
      // Map the on-screen CSS size back to Fabric's internal CSS size, so any
      // CSS scaling of the canvas element is cancelled out.
      const internalW = fc.width || cssW
      const internalH = fc.height || cssH
      const vx = ((e.clientX - rect.left) * internalW) / cssW
      const vy = ((e.clientY - rect.top) * internalH) / cssH
      const m = fc.viewportTransform
      const a = m[0] || 1
      const d = m[3] || 1
      return { x: (vx - m[4]) / a, y: (vy - m[5]) / d }
    }
    // Non-pointer events (keyboard / synthetic): fall back to Fabric's own
    // computation (which in this path has no bounding-rect dependency).
    const sp = (opt as unknown as { scenePoint?: { x: number; y: number } }).scenePoint
    if (sp) return { x: sp.x, y: sp.y }
    try {
      return fc.getScenePoint(e as MouseEvent) as { x: number; y: number }
    } catch {
      return { x: 0, y: 0 }
    }
  }

  // Quantise a point to the grid when "Snap to grid" is enabled; otherwise
  // return it unchanged. The grid overlay draws intersections at multiples of
  // gridSize, so this lands exactly on a visible intersection — and matches the
  // drag-time snapping in onMoving, so tools and object drags behave the same.
  const snapPtToGrid = (pt: { x: number; y: number }): { x: number; y: number } => {
    if (!snapToGridRef.current) return pt
    const g = gridSizeRef.current
    return { x: Math.round(pt.x / g) * g, y: Math.round(pt.y / g) * g }
  }

  // ---- Smart guides for POINT tools (pen, knife) ---------------------------
  // Object drags get their alignment guides from onMoving; a bare cursor point
  // has no bounding box, so it needs its own version: nudge the point onto the
  // artboard's edges/centre or any object's edges/centre and draw the matching
  // dashed line.
  //
  // The two lines are POOLED — created once, then only repositioned or hidden.
  // Adding/removing guide objects on every mouse:move (what the drag-time guides
  // do) is exactly what makes guides flicker, and it also invalidates Fabric's
  // render cache each frame.
  const toolGuideRef = useRef<{ v: Line | null; h: Line | null }>({ v: null, h: null })
  const TOOL_GUIDE_PX = 6

  const toolGuideLines = (): { v: Line; h: Line } | null => {
    const fc = fcRef.current
    if (!fc) return null
    const ref = toolGuideRef.current
    if (!ref.v || !ref.h) {
      const mk = () =>
        new Line([0, 0, 0, 0], {
          stroke: '#0ea5e9',
          strokeWidth: 1,
          strokeDashArray: [4, 4],
          selectable: false,
          evented: false,
          excludeFromExport: true,
          visible: false,
          name: '__guide',
        })
      ref.v = mk()
      ref.h = mk()
      fc.add(ref.v)
      fc.add(ref.h)
    }
    return { v: ref.v, h: ref.h }
  }

  /** Hide both tool guides. Returns true when something actually changed. */
  const hideToolGuides = (): boolean => {
    const ref = toolGuideRef.current
    let changed = false
    if (ref.v?.visible) { ref.v.set({ visible: false }); changed = true }
    if (ref.h?.visible) { ref.h.set({ visible: false }); changed = true }
    return changed
  }

  /**
   * Snap a bare cursor point onto the nearest alignment line and show the
   * guides. `extra` supplies additional candidate coordinates (the pen passes
   * the vertices already placed in the current stroke so a new vertex can line
   * up with them). Returns the point unchanged when smart guides are off.
   */
  const toolGuideSnap = (
    p: { x: number; y: number },
    zoom: number,
    extra?: { xs?: number[]; ys?: number[] },
  ): { x: number; y: number } => {
    const fc = fcRef.current
    if (!fc) return p
    if (!smartGuidesRef.current) {
      if (hideToolGuides()) fc.renderAll()
      return p
    }
    const tol = TOOL_GUIDE_PX / (zoom || 1)
    const xs = [M, M + pageWpxRef.current / 2, M + pageWpxRef.current, ...(extra?.xs ?? [])]
    const ys = [M, M + pageHpxRef.current / 2, M + pageHpxRef.current, ...(extra?.ys ?? [])]
    canvasObjects().forEach((o) => {
      if (o.visible === false) return
      const b = o.getBoundingRect()
      xs.push(b.left, b.left + b.width / 2, b.left + b.width)
      ys.push(b.top, b.top + b.height / 2, b.top + b.height)
    })
    let gx: number | null = null
    let gy: number | null = null
    let bx = tol
    let by = tol
    for (const v of xs) {
      const d = Math.abs(v - p.x)
      if (d <= bx) { bx = d; gx = v }
    }
    for (const v of ys) {
      const d = Math.abs(v - p.y)
      if (d <= by) { by = d; gy = v }
    }
    const lines = toolGuideLines()
    if (!lines) return p
    const fullW = pageWpxRef.current + 2 * M
    const fullH = pageHpxRef.current + 2 * M
    if (gx === null) lines.v.set({ visible: false })
    else lines.v.set({ x1: gx, y1: 0, x2: gx, y2: fullH, visible: true })
    if (gy === null) lines.h.set({ visible: false })
    else lines.h.set({ x1: 0, y1: gy, x2: fullW, y2: gy, visible: true })
    lines.v.setCoords()
    lines.h.setCoords()
    return { x: gx ?? p.x, y: gy ?? p.y }
  }

  // Hold Cmd/Ctrl while drawing to constrain geometry:
  //  - rect     -> square   (w == h, reaching the farther axis)
  //  - ellipse  -> circle   (w == h)
  //  - line     -> horizontal / vertical / nearest 45° diagonal
  //  - arc      -> sweep angle snapped to the nearest 45° multiple
  const QUARTER = Math.PI / 4
  const applyDrawConstraint = (
    tool: string,
    kind: string | null,
    s: { x: number; y: number },
    pt: { x: number; y: number },
    mod: boolean,
  ): { x: number; y: number } => {
    if (!mod) return pt
    if (tool === 'line') {
      const dx = pt.x - s.x
      const dy = pt.y - s.y
      const ang = Math.atan2(dy, dx)
      const abs = Math.abs(ang)
      const tol = QUARTER / 2
      if (abs < tol || abs > Math.PI - tol) return { x: pt.x, y: s.y } // horizontal
      if (Math.abs(abs - Math.PI / 2) < tol) return { x: s.x, y: pt.y } // vertical
      const L = Math.hypot(dx, dy)
      const a = Math.round(ang / QUARTER) * QUARTER
      return { x: s.x + L * Math.cos(a), y: s.y + L * Math.sin(a) }
    }
    if (tool === 'arc') {
      const r = Math.hypot(pt.x - s.x, pt.y - s.y)
      const a = Math.round(Math.atan2(pt.y - s.y, pt.x - s.x) / QUARTER) * QUARTER
      return { x: s.x + r * Math.cos(a), y: s.y + r * Math.sin(a) }
    }
    if (tool === 'shape' && (kind === 'rect' || kind === 'ellipse')) {
      const dx = pt.x - s.x
      const dy = pt.y - s.y
      const L = Math.max(Math.abs(dx), Math.abs(dy))
      const sx = dx >= 0 ? 1 : -1
      const sy = dy >= 0 ? 1 : -1
      return { x: s.x + sx * L, y: s.y + sy * L }
    }
    return pt
  }

  // ---- Drawing-tool preview + commit helpers -------------------------------
  // Tear down every live draft visual (solid placed portion, dashed aiming
  // segment, anchor dots) so it can be rebuilt from scratch.
  const clearPenPreview = () => {
    const fc = fcRef.current
    if (!fc) return
    if (penPreviewRef.current) fc.remove(penPreviewRef.current)
    if (penAimRef.current) fc.remove(penAimRef.current)
    penDotsRef.current.forEach((d) => fc.remove(d))
    penPreviewRef.current = null
    penAimRef.current = null
    penDotsRef.current = []
  }

  // Remove the knife break-anchor marker (if any). Safe to call any time.
  const clearKnifePreview = () => {
    const fc = fcRef.current
    if (!fc) return
    if (knifePreviewRef.current) fc.remove(knifePreviewRef.current)
    knifePreviewRef.current = null
  }

  // Remove all knife anchor-point dots (if any). Safe to call any time.
  const clearKnifeAnchors = () => {
    const fc = fcRef.current
    if (!fc) return
    for (const c of knifeAnchorsRef.current) fc.remove(c)
    knifeAnchorsRef.current = []
  }

  // Show (or move) the knife break-anchor at scene point `bp`. When `snapped` is
  // true the marker is drawn highlighted (blue, larger) to signal that the cut
  // will land exactly on an existing anchor point.
  const drawKnifeAnchor = (bp: { x: number; y: number }, snapped = false) => {
    const fc = fcRef.current
    if (!fc) return
    if (knifePreviewRef.current) {
      knifePreviewRef.current.set({
        left: bp.x,
        top: bp.y,
        radius: snapped ? 6 : 4.5,
        fill: snapped ? '#3b82f6' : '#ef4444',
      })
      knifePreviewRef.current.setCoords()
    } else {
      const c = new Circle({
        left: bp.x,
        top: bp.y,
        radius: snapped ? 6 : 4.5,
        fill: snapped ? '#3b82f6' : '#ef4444',
        stroke: '#ffffff',
        strokeWidth: 2,
        originX: 'center',
        originY: 'center',
        selectable: false,
        evented: false,
        excludeFromExport: true,
        name: '__knife-anchor',
      })
      knifePreviewRef.current = c
      fc.add(c)
    }
    fc.renderAll()
  }

  // How close (in screen pixels) the cursor must be to an existing anchor point
  // for the scissors to snap to it.
  const KNIFE_SNAP_PX = 10

  // Find the path nearest the cursor (within its stroke tolerance) and decide
  // whether the cursor is close enough to an existing anchor to SNAP there.
  // Returns the nearest path, its segment-break result `r` (from knifeBreakAt),
  // and `snappedVi` — the vertex index to cut at, or -1 if not snapping.
  const knifePick = (S: { x: number; y: number }, zoom: number) => {
    const fc = fcRef.current
    if (!fc) return null
    const cands: { obj: any; r: { pieces: string[]; dist: number; bp: { x: number; y: number }; segIndex: number; t: number } }[] = []
    fc.getObjects().forEach((obj: any) => {
      if (obj.type !== 'path') return
      if (obj.excludeFromExport) return
      if (typeof obj.name === 'string' && obj.name.startsWith('__')) return
      const sw = (obj.strokeWidth as number) || 1
      const tol = (sw / 2 + 6) / zoom
      const r = knifeBreakAt(obj, S, tol)
      if (r) cands.push({ obj, r })
    })
    if (cands.length === 0) return null
    cands.sort((a, b) => a.r.dist - b.r.dist)
    const { obj, r } = cands[0]
    const anchors = knifeAnchorPts(obj)
    let snappedVi = -1
    const snapDist = KNIFE_SNAP_PX / zoom
    let bestAd = Infinity
    for (const a of anchors) {
      const d = Math.hypot(a.x - S.x, a.y - S.y)
      if (d <= snapDist && d < bestAd) { bestAd = d; snappedVi = a.vi }
    }
    return { obj, r, snappedVi }
  }

  // ===========================================================================
  // PEN TOOL: edit anchors of an EXISTING path on hover (like pro vector editors).
  // When pen/curvature is active and NOT drawing a new path, hovering an
  // existing path shows its on-curve anchors; hovering an anchor shows a
  // delete (×) marker, hovering a segment shows an add (+) marker, and a click
  // deletes / inserts that anchor in place.
  // ===========================================================================
  const PEN_SNAP_PX = 10

  // Parse a path's commands into command-space segments (L/C/Q only; the
  // closing Z is dropped — insertions on a closed path's explicit segments are
  // enough, and the degenerate Z of ellipse/circle would be a zero-length edge).
  const parsePathSegs = (obj: any): { segs: any[]; closed: boolean } => {
    const segs: any[] = []
    let cur: { x: number; y: number } | null = null
    let closed = false
    for (const c of obj.path as any[]) {
      const k = c[0]
      if (k === 'M') cur = { x: c[1], y: c[2] }
      else if (k === 'L') { const e = { x: c[1], y: c[2] }; if (cur) segs.push({ type: 'L', cur: { ...cur }, end: e }); cur = e }
      else if (k === 'C') { const c1 = { x: c[1], y: c[2] }, c2 = { x: c[3], y: c[4] }, e = { x: c[5], y: c[6] }; if (cur) segs.push({ type: 'C', cur: { ...cur }, c1, c2, end: e }); cur = e }
      else if (k === 'Q') { const c1 = { x: c[1], y: c[2] }, e = { x: c[3], y: c[4] }; if (cur) segs.push({ type: 'Q', cur: { ...cur }, c1, end: e }); cur = e }
      else if (k === 'Z' || k === 'z') closed = true
    }
    return { segs, closed }
  }

  // de Casteljau split of one segment in command space (exact, preserves shape).
  const splitSeg = (seg: any, t: number): { left: any; right: any } => {
    const P = seg.cur, E = seg.end
    if (seg.type === 'L') {
      const B = { x: P.x + (E.x - P.x) * t, y: P.y + (E.y - P.y) * t }
      return { left: { type: 'L', cur: P, end: B }, right: { type: 'L', cur: B, end: E } }
    }
    if (seg.type === 'C') {
      const c1 = seg.c1, c2 = seg.c2
      const c1p = { x: P.x + t * (c1.x - P.x), y: P.y + t * (c1.y - P.y) }
      const c2p = { x: c1.x + t * (c2.x - c1.x), y: c1.y + t * (c2.y - c1.y) }
      const c3p = { x: c2.x + t * (E.x - c2.x), y: c2.y + t * (E.y - c2.y) }
      const c1pp = { x: c1p.x + t * (c2p.x - c1p.x), y: c1p.y + t * (c2p.y - c1p.y) }
      const c2pp = { x: c2p.x + t * (c3p.x - c2p.x), y: c2p.y + t * (c3p.y - c2p.y) }
      const B = { x: c1pp.x + t * (c2pp.x - c1pp.x), y: c1pp.y + t * (c2pp.y - c1pp.y) }
      return { left: { type: 'C', cur: P, c1: c1p, c2: c1pp, end: B }, right: { type: 'C', cur: B, c1: c2pp, c2: c3p, end: E } }
    }
    const c1 = seg.c1
    const c1p = { x: P.x + t * (c1.x - P.x), y: P.y + t * (c1.y - P.y) }
    const c2p = { x: c1.x + t * (E.x - c1.x), y: c1.y + t * (E.y - c1.y) }
    const B = { x: c1p.x + t * (c2p.x - c1p.x), y: c1p.y + t * (c2p.y - c1p.y) }
    return { left: { type: 'Q', cur: P, c1: c1p, end: B }, right: { type: 'Q', cur: B, c1: c2p, end: E } }
  }

  // Rebuild a command-space path array from segments (M + segs + optional Z).
  const rebuildPathFromSegs = (segs: any[], closed: boolean): (string | number)[][] | null => {
    if (segs.length === 0) return null
    const out: (string | number)[][] = []
    out.push(['M', segs[0].cur.x, segs[0].cur.y])
    for (const s of segs) {
      if (s.type === 'L') out.push(['L', s.end.x, s.end.y])
      else if (s.type === 'C') out.push(['C', s.c1.x, s.c1.y, s.c2.x, s.c2.y, s.end.x, s.end.y])
      else if (s.type === 'Q') out.push(['Q', s.c1.x, s.c1.y, s.end.x, s.end.y])
    }
    if (closed) out.push(['Z'])
    return out
  }

  // Insert an anchor at parameter t on segment `segIndex` (exact de Casteljau).
  const penInsertAnchor = (obj: any, segIndex: number, t: number): (string | number)[][] | null => {
    const { segs, closed } = parsePathSegs(obj)
    if (segIndex < 0 || segIndex >= segs.length) return null
    const { left, right } = splitSeg(segs[segIndex], t)
    const newSegs = [...segs]
    newSegs.splice(segIndex, 1, left, right)
    return rebuildPathFromSegs(newSegs, closed)
  }

  // Convert a segment to control points of an equivalent cubic (for merging).
  const toCubic = (seg: any) => {
    if (seg.type === 'C') return { c1: seg.c1, c2: seg.c2 }
    if (seg.type === 'Q') {
      const P = seg.cur, C1 = seg.c1, E = seg.end
      return {
        c1: { x: P.x + (2 / 3) * (C1.x - P.x), y: P.y + (2 / 3) * (C1.y - P.y) },
        c2: { x: E.x + (2 / 3) * (C1.x - E.x), y: E.y + (2 / 3) * (C1.y - E.y) },
      }
    }
    const P = seg.cur, E = seg.end
    return {
      c1: { x: P.x + (E.x - P.x) / 3, y: P.y + (E.y - P.y) / 3 },
      c2: { x: E.x - (E.x - P.x) / 3, y: E.y - (E.y - P.y) / 3 },
    }
  }

  // Delete on-curve anchor `vi`. Open paths trim endpoints or merge the two
  // adjacent segments; closed paths merge cyclically and stay closed.
  const penDeleteAnchor = (obj: any, vi: number): (string | number)[][] | null => {
    const { segs, closed } = parsePathSegs(obj)
    const N = segs.length
    if (N === 0) return null
    if (!closed) {
      if (vi <= 0) { const ns = segs.slice(1); return rebuildPathFromSegs(ns, false) }
      if (vi >= N) { const ns = segs.slice(0, N - 1); return rebuildPathFromSegs(ns, false) }
      const prev = segs[vi - 1], next = segs[vi]
      const pc = toCubic(prev), nc = toCubic(next)
      const merged = { type: 'C', cur: prev.cur, c1: pc.c2, c2: nc.c1, end: next.end }
      const newSegs = [...segs.slice(0, vi - 1), merged, ...segs.slice(vi + 1)]
      return rebuildPathFromSegs(newSegs, false)
    }
    // Closed: remove anchor vi by merging its two neighbouring segments.
    if (N < 2) return null
    const idxPrev = ((vi - 1) % N + N) % N
    const idxNext = ((vi % N) + N) % N
    const prev = segs[idxPrev], next = segs[idxNext]
    const pc = toCubic(prev), nc = toCubic(next)
    const merged = { type: 'C', cur: prev.cur, c1: pc.c2, c2: nc.c1, end: next.end }
    const newSegs = segs.map((s, i) => (i === idxPrev ? merged : s)).filter((_, i) => i !== idxNext)
    return rebuildPathFromSegs(newSegs, true)
  }

  // Apply a new command array to an existing path WITHOUT the shape jumping:
  // capture every point's world position, _setPath, then solve for command
  // coords that keep those world positions (mirrors finalizePathEdit).
  const penApplyPath = (obj: any, newPath: (string | number)[][]) => {
    const fc = fcRef.current
    if (!fc) return
    const m0 = obj.calcTransformMatrix()
    const po0 = { x: obj.pathOffset.x, y: obj.pathOffset.y }
    const world = new Map<string, { x: number; y: number }>()
    newPath.forEach((seg, c) => {
      const cmd = seg[0]
      if (cmd === 'Z' || cmd === 'z') return
      for (let q = 1; q + 1 < seg.length; q += 2) {
        const lx = (newPath[c][q] as number) - po0.x
        const ly = (newPath[c][q + 1] as number) - po0.y
        world.set(`${c}:${q}`, fabric.util.transformPoint({ x: lx, y: ly }, m0))
      }
    })
    ;(obj as any)._setPath(newPath, true)
    obj.setBoundingBox(false)
    const m2 = obj.calcTransformMatrix()
    const inv2 = fabric.util.invertTransform(m2)
    const po2 = { x: obj.pathOffset.x, y: obj.pathOffset.y }
    world.forEach((w, key) => {
      const [c, q] = key.split(':').map(Number)
      const l = fabric.util.transformPoint(new Point(w.x, w.y), inv2)
      newPath[c][q] = l.x + po2.x
      newPath[c][q + 1] = l.y + po2.y
    })
    ;(obj as any)._setPath(newPath, true)
    obj.setCoords()
    ;(obj as any).dirty = true
  }

  // Parse a simple SVG path `d` (only M/L/C/Z — what buildPathD emits) into a
  // command array. Used to turn a pen-extension preview `d` into commands.
  const parseSimpleD = (d: string): (string | number)[][] => {
    const cmds: (string | number)[][] = []
    const re = /([MLCZ])\s*([^MLCZ]*)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(d))) {
      const k = m[1]
      const nums = m[2].trim().split(/[\s,]+/).filter((s) => s.length > 0).map(Number)
      if (k === 'M' || k === 'L') cmds.push([k, nums[0], nums[1]])
      else if (k === 'C') cmds.push([k, nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]])
      else if (k === 'Z') cmds.push(['Z'])
    }
    return cmds
  }

  // Reverse a chain of commands [M p0, s1..sK] into [M pK, s'K..s'1] so it can
  // be prepended when continuing a path from its START anchor. Handles L and C
  // (control points swap when a cubic is reversed).
  const reverseChain = (cmds: (string | number)[][]): (string | number)[][] => {
    if (cmds.length === 0) return cmds
    const segs = cmds.slice(1)
    const pts: { x: number; y: number }[] = [{ x: cmds[0][1] as number, y: cmds[0][2] as number }]
    for (const s of segs) {
      if (s[0] === 'L') pts.push({ x: s[1] as number, y: s[2] as number })
      else if (s[0] === 'C') pts.push({ x: s[5] as number, y: s[6] as number })
    }
    const K = pts.length - 1
    const out: (string | number)[][] = [['M', pts[K].x, pts[K].y]]
    for (let i = K; i >= 1; i--) {
      const b = pts[i - 1]
      const s = segs[i - 1]
      if (s[0] === 'L') out.push(['L', b.x, b.y])
      else if (s[0] === 'C') out.push(['C', s[3], s[4], s[1], s[2], b.x, b.y])
    }
    return out
  }

  // Append (or prepend, for 'start') the new pen vertices `pts` (scene coords,
  // first entry is the endpoint we began from) onto `obj`, preserving the
  // existing geometry exactly and keeping the shape from jumping.
  const extendExistingPath = (obj: any, from: 'start' | 'end', pts: PenPt[], close = false) => {
    const m = obj.calcTransformMatrix()
    const invM = fabric.util.invertTransform(m)
    const off = obj.pathOffset
    const toLocal = (w: { x: number; y: number }) => {
      const p = fabric.util.transformPoint(new Point(w.x, w.y), invM)
      return { x: p.x + off.x, y: p.y + off.y }
    }
    const toLocalCmd = (c: any[]): any[] => {
      const out: any[] = [c[0]]
      for (let i = 1; i < c.length; i += 2) {
        const lp = toLocal({ x: c[i] as number, y: c[i + 1] as number })
        out.push(lp.x, lp.y)
      }
      return out
    }
    const mode = toolRef.current === 'curvature' ? 'curvature' : 'pen'
    const extPts = pts.map((p) => ({ x: p.x, y: p.y }))
    if (extPts.length < 2) return
    const d = buildPathD(extPts, false, mode)
    const extCmds = parseSimpleD(d).map(toLocalCmd)
    const base = (obj.path as any[]).map((c) => c.slice())
    let full: any[]
    if (from === 'end') {
      // obj already ends at the endpoint; drop the leading M and append.
      full = [...base, ...extCmds.slice(1)]
    } else {
      // Begin at the START anchor: the new tail is reversed and prepended; the
      // original path's segments (after its M) follow the tail's last point.
      full = [...reverseChain(extCmds), ...base.slice(1)]
    }
    if (close) full.push(['Z'])
    penApplyPath(obj, full)
  }

  // Emit a path's commands in SCENE (absolute canvas) coordinates, so two
  // different Fabric paths can be merged in a common space before being written
  // back into one object's local coordinates.
  const pathToSceneCmds = (obj: any): (string | number)[][] => {
    const m = obj.calcTransformMatrix()
    const off = obj.pathOffset
    const toScene = (cx: number, cy: number): [number, number] => {
      const p = fabric.util.transformPoint({ x: cx - off.x, y: cy - off.y }, m)
      return [p.x, p.y]
    }
    const out: (string | number)[][] = []
    for (const c of obj.path as any[]) {
      const k = c[0]
      if (k === 'M') out.push(['M', ...toScene(c[1], c[2])])
      else if (k === 'L') out.push(['L', ...toScene(c[1], c[2])])
      else if (k === 'C') out.push(['C', ...toScene(c[1], c[2]), ...toScene(c[3], c[4]), ...toScene(c[5], c[6])])
      else if (k === 'Z' || k === 'z') out.push(['Z'])
    }
    return out
  }

  // When finishing a continuation stroke, find the nearest endpoint of an
  // EXISTING OPEN path to `S` (within snap tolerance). `isSelf` marks the path
  // being extended; `isOtherEnd` is true when it is that path's OTHER endpoint
  // (i.e. clicking it closes the loop). Returns null when nothing is in range.
  const penSnapEndpoint = (S: { x: number; y: number }, zoom: number) => {
    const fc = fcRef.current
    if (!fc) return null
    const contObj = penContinueObjRef.current
    const snapDist = (PEN_SNAP_PX || 10) / zoom
    type Cand = { obj: any; vi: number; pt: { x: number; y: number }; isSelf: boolean; d: number }
    const cands: Cand[] = []
    fc.getObjects().forEach((obj: any) => {
      if (obj.type !== 'path') return
      if (obj.excludeFromExport) return
      if (typeof obj.name === 'string' && obj.name.startsWith('__')) return
      const closed = (obj.path as any[]).some((c: any) => c[0] === 'Z' || c[0] === 'z')
      if (closed) return // only endpoints of OPEN paths are connect/close targets
      const anchors = knifeAnchorPts(obj)
      const N = anchors.length
      for (const vi of [0, N - 1]) {
        const a = anchors[vi]
        const d = Math.hypot(a.x - S.x, a.y - S.y)
        if (d <= snapDist) cands.push({ obj, vi, pt: { x: a.x, y: a.y }, isSelf: obj === contObj, d })
      }
    })
    if (cands.length === 0) return null
    cands.sort((a, b) => a.d - b.d)
    const best = cands[0]
    let isOtherEnd = false
    if (best.isSelf && penContinueFromRef.current) {
      const N = knifeAnchorPts(best.obj).length
      const startVi = penContinueFromRef.current === 'start' ? 0 : N - 1
      isOtherEnd = best.vi !== startVi
    }
    return { obj: best.obj, vi: best.vi, pt: best.pt, isSelf: best.isSelf, isOtherEnd }
  }

  // General nearest-anchor snap used WHILE DRAWING: the pen cursor snaps onto
  // the closest anchor of ANY path (open or closed, endpoint or interior) so a
  // new vertex lands exactly on an existing anchor. Returns null when nothing
  // is within the snap tolerance (PEN_SNAP_PX / zoom).
  const penSnapAnchor = (S: { x: number; y: number }, zoom: number) => {
    const fc = fcRef.current
    if (!fc) return null
    const snapDist = (PEN_SNAP_PX || 10) / zoom
    type Cand = { obj: any; vi: number; pt: { x: number; y: number }; d: number }
    const cands: Cand[] = []
    fc.getObjects().forEach((obj: any) => {
      if (obj.excludeFromExport) return
      if (typeof obj.name === 'string' && obj.name.startsWith('__')) return
      if (obj.type === 'path') {
        const anchors = knifeAnchorPts(obj)
        anchors.forEach((a: { x: number; y: number; vi: number }) => {
          const d = Math.hypot(a.x - S.x, a.y - S.y)
          if (d <= snapDist) cands.push({ obj, vi: a.vi, pt: { x: a.x, y: a.y }, d })
        })
        return
      }
      // Non-path objects (rect/ellipse/text/image/group/graph figure) have no
      // path anchors, but their bounding box corners, edge midpoints and centre
      // are the points a user expects a new vertex to latch onto. vi = -1 marks
      // these as "not a real anchor" so callers never try to edit them.
      if (obj.visible === false) return
      const b = obj.getBoundingRect()
      const xs = [b.left, b.left + b.width / 2, b.left + b.width]
      const ys = [b.top, b.top + b.height / 2, b.top + b.height]
      for (const x of xs) {
        for (const y of ys) {
          const d = Math.hypot(x - S.x, y - S.y)
          if (d <= snapDist) cands.push({ obj, vi: -1, pt: { x, y }, d })
        }
      }
    })
    if (cands.length === 0) return null
    cands.sort((a, b) => a.d - b.d)
    const best = cands[0]
    return { obj: best.obj, vi: best.vi, pt: best.pt }
  }

  // Show (or hide) the draw-time snap ring: a blue ring drawn around the anchor
  // the cursor is about to snap onto. Pass null to hide it. Always re-renders.
  const drawPenSnap = (pt: { x: number; y: number } | null) => {
    const fc = fcRef.current
    if (!fc) return
    if (!pt && !penSnapMarkerRef.current) return // nothing shown yet -> no-op
    if (!penSnapMarkerRef.current) {
      const ring = new Circle({
        radius: 7, fill: 'transparent', stroke: '#2563eb', strokeWidth: 2,
        originX: 'center', originY: 'center',
        selectable: false, evented: false, excludeFromExport: true,
        name: '__pen-snap',
      })
      fc.add(ring)
      penSnapMarkerRef.current = ring
    }
    const ring = penSnapMarkerRef.current
    if (!pt) {
      ring.set({ visible: false })
    } else {
      ring.set({ left: pt.x, top: pt.y, visible: true })
    }
    ring.setCoords()
    fc.renderAll()
  }

  // Merge a continuation stroke into the path being extended AND the other
  // path whose endpoint we finished on, producing a single joined path object.
  // Merge a continuation stroke into the path being extended AND the other
  // path whose endpoint we finished on, producing a single joined path object.
  // `connPt` is the (grid-snapped) connection endpoint on the other path. The
  // merge is built entirely in scene space so it is correct for BOTH `from`
  // values (the `aPortion` runs from A's far endpoint up to its continued
  // endpoint) and for the case where no intermediate vertex was drawn (a single
  // explicit connector segment is emitted from the seed to `connPt`).
  const joinContinuation = (
    own: any, from: 'start' | 'end', pts: PenPt[], otherObj: any, otherVi: number,
    connPt: { x: number; y: number },
  ) => {
    const mode = toolRef.current === 'curvature' ? 'curvature' : 'pen'
    const ownScene = pathToSceneCmds(own)
    // A portion runs from A's FAR endpoint up to its continued (`from`) endpoint
    // so the connector can attach exactly there.
    const aPortion = from === 'start' ? reverseChain(ownScene) : ownScene
    const otherScene = pathToSceneCmds(otherObj)
    const otherTail = otherVi === 0 ? otherScene.slice(1) : reverseChain(otherScene).slice(1)
    // Connector from A's `from` endpoint to the other path's connection point.
    // When intermediate vertices were drawn the connector is that continuation
    // stroke (which already ends on the connection point); otherwise we emit an
    // explicit single segment from the seed (A's endpoint) to `connPt`.
    const extPts = pts.map((p) => ({ x: p.x, y: p.y }))
    const connector = extPts.length >= 2
      ? parseSimpleD(buildPathD(extPts, false, mode)).slice(1)
      : [['L', connPt.x, connPt.y]]
    const mergedScene = [...aPortion, ...connector, ...otherTail]
    const m = own.calcTransformMatrix()
    const invM = fabric.util.invertTransform(m)
    const off = own.pathOffset
    const toLocal = (w: { x: number; y: number }) => {
      const p = fabric.util.transformPoint(new Point(w.x, w.y), invM)
      return { x: p.x + off.x, y: p.y + off.y }
    }
    const mergedLocal = mergedScene.map((c: any[]) => {
      const out: any[] = [c[0]]
      for (let i = 1; i < c.length; i += 2) {
        const lp = toLocal({ x: c[i] as number, y: c[i + 1] as number })
        out.push(lp.x, lp.y)
      }
      return out
    })
    penApplyPath(own, mergedLocal)
  }

  // Pick what the pen cursor is over: an existing anchor (delete) or a segment
  // (add). Returns null when not over a path. Reuses knifePick for the heavy
  // nearest-segment + snap maths (it now surfaces segIndex/t).
  // The pen edits anchors of the CURRENT SELECTION only. With nothing selected,
  // a click over an existing path used to delete/insert an anchor *in that path*
  // — an edit the user never asked for. Now the path has to be selected first;
  // otherwise the click falls through to the drawing logic and drops a new
  // anchor (still snapped onto the path's anchors, see penSnapAnchor).
  const isPenEditable = (obj: FabricObject): boolean => {
    const fc = fcRef.current
    if (!fc) return false
    const act = fc.getActiveObject() as FabricObject & { getObjects?: () => FabricObject[] }
    if (!act) return false
    if (act === obj) return true
    if (act.type === 'activeselection' && typeof act.getObjects === 'function') {
      return act.getObjects().includes(obj)
    }
    return false
  }

  const penPick = (S: { x: number; y: number }, zoom: number) => {
    const pick = knifePick(S, zoom)
    if (!pick) return null
    if (!isPenEditable(pick.obj as FabricObject)) return null
    if (pick.snappedVi >= 0) {
      const anchors = knifeAnchorPts(pick.obj)
      const a = anchors.find((x: any) => x.vi === pick.snappedVi)
      if (!a) return null
      const N = anchors.length
      const closed = (pick.obj.path as any[]).some((c: any) => c[0] === 'Z' || c[0] === 'z')
      // Endpoints of an OPEN path are continue-able; the loop point of a closed
      // path has no meaningful start/end, so it stays a normal (deletable) anchor.
      const isEndpoint = !closed && (pick.snappedVi === 0 || pick.snappedVi === N - 1)
      const endpoint: 'start' | 'end' | null = !isEndpoint
        ? null
        : pick.snappedVi === 0 ? 'start' : 'end'
      return { mode: 'anchor' as const, obj: pick.obj, vi: pick.snappedVi, pt: a, isEndpoint, endpoint }
    }
    return { mode: 'segment' as const, obj: pick.obj, segIndex: pick.r.segIndex, t: pick.r.t, pt: pick.r.bp }
  }

  // Draw the on-curve anchor dots of the path currently under the pen cursor.
  const drawPenAnchors = (pts: { x: number; y: number; vi: number }[], highlight: number) => {
    const fc = fcRef.current
    if (!fc) return
    const pool = penAnchorDotsRef.current
    while (pool.length < pts.length) {
      const c = new Circle({
        radius: 4, fill: '#ffffff', stroke: '#2563eb', strokeWidth: 1.5,
        originX: 'center', originY: 'center', selectable: false, evented: false,
        excludeFromExport: true, name: '__pen-anchors',
      })
      pool.push(c); fc.add(c)
    }
    for (let i = pts.length; i < pool.length; i++) pool[i].set({ opacity: 0 })
    pts.forEach((p, i) => {
      const hot = p.vi === highlight
      pool[i].set({
        left: p.x, top: p.y, opacity: 1,
        radius: hot ? 5.5 : 4,
        fill: hot ? '#2563eb' : '#ffffff',
        stroke: hot ? '#ffffff' : '#2563eb',
        strokeWidth: hot ? 2 : 1.5,
      })
      pool[i].setCoords()
    })
  }

  // Draw the single highlighted marker (× for delete, + for add,
  // '/' for "continue this path" at an endpoint).
  const drawPenHover = (pt: { x: number; y: number }, mode: 'add' | 'delete' | 'continue') => {
    const fc = fcRef.current
    if (!fc) return
    const isAdd = mode === 'add'
    const isCont = mode === 'continue'
    const color = isAdd ? '#22c55e' : isCont ? '#111827' : '#ef4444'
    const glyphChar = isAdd ? '+' : isCont ? '/' : '×'
    const ref = penHoverRef.current
    if (!ref.dot || !ref.glyph) {
      const dot = new Circle({
        radius: 6, fill: color, stroke: '#ffffff', strokeWidth: 2,
        originX: 'center', originY: 'center', selectable: false, evented: false,
        excludeFromExport: true, name: '__pen-anchor-hi',
      })
      const glyph = new Text(isAdd ? '+' : isCont ? '/' : '×', {
        fontSize: 12, fill: '#ffffff', originX: 'center', originY: 'center',
        selectable: false, evented: false, excludeFromExport: true,
        name: '__pen-anchor-glyph', fontFamily: 'sans-serif',
      })
      fc.add(dot); fc.add(glyph)
      penHoverRef.current = { dot, glyph }
    }
    const { dot, glyph } = penHoverRef.current
    dot!.set({ left: pt.x, top: pt.y, fill: color, radius: isCont ? 5 : 6 })
    glyph!.set({ left: pt.x, top: pt.y, text: glyphChar })
    dot!.setCoords(); glyph!.setCoords()
    fc.renderAll()
  }

  const clearPenAnchors = () => {
    const fc = fcRef.current
    if (!fc) return
    for (const c of penAnchorDotsRef.current) fc.remove(c)
    penAnchorDotsRef.current = []
    if (penHoverRef.current.dot) fc.remove(penHoverRef.current.dot)
    if (penHoverRef.current.glyph) fc.remove(penHoverRef.current.glyph)
    penHoverRef.current = { dot: null, glyph: null }
  }

  // Update the pen hover affordances for a given scene point.
  const penHoverUpdate = (S: { x: number; y: number }, zoom: number) => {
    const fc = fcRef.current
    if (!fc) return
    const pick = penPick(S, zoom)
    if (!pick) { clearPenAnchors(); fc.setCursor('default'); return }
    if (pick.mode === 'anchor') {
      drawPenAnchors(knifeAnchorPts(pick.obj), pick.vi)
      if (pick.isEndpoint) {
        // Endpoint of an open path → "continue drawing" affordance, never delete.
        drawPenHover(pick.pt, 'continue')
        fc.setCursor('crosshair')
      } else {
        drawPenHover(pick.pt, 'delete')
        fc.setCursor('pointer')
      }
    } else {
      drawPenAnchors(knifeAnchorPts(pick.obj), -1)
      drawPenHover(pick.pt, 'add')
      fc.setCursor('copy')
    }
  }

  // Update the live scissors preview for the cursor at scene point `S`. No
  // anchors are shown persistently (#653) — the snap marker (knifePreviewRef)
  // highlights an anchor ONLY when the cursor hovers directly over it; over a
  // segment it shows the cut point; off any path it is hidden. Smart-alignment
  // guides follow the cut point via toolGuideSnap.
  const showKnifePreview = (S: { x: number; y: number }) => {
    const fc = fcRef.current
    if (!fc) return
    const zoom = fc.getZoom() || 1
    const pick = knifePick(S, zoom)
    if (!pick) {
      clearKnifePreview()
      hideToolGuides() // no smart guides when not over a path (#653)
      return
    }
    const { obj, r, snappedVi } = pick
    const anchors = knifeAnchorPts(obj)
    if (snappedVi >= 0) {
      const a = anchors.find((x) => x.vi === snappedVi)
      if (a) {
        // Highlight the anchor ONLY when hovering directly over it (#653); the
        // smart-alignment guides follow the cut point while cutting.
        drawKnifeAnchor(a, true)
        toolGuideSnap(a, zoom)
      } else clearKnifePreview()
    } else {
      drawKnifeAnchor(r.bp, false)
      toolGuideSnap(r.bp, zoom)
    }
  }

  // Replace the live draft visuals. `fixedD` is the SOLID path through the
  // already-placed vertices (the committed-looking content); `aimD` is a DASHED
  // rubber-band from the last vertex to the cursor (clearly a preview, not
  // content); `pts` are drawn as anchor dots so the user sees them stay put.
  const setPreviewPath = (fixedD: string, aimD: string, pts: PenPt[], stroke = '#111827', strokeWidth = 2) => {
    const fc = fcRef.current
    if (!fc) return
    clearPenPreview()
    if (fixedD) {
      const p = spawnPath(fixedD, {
        fill: 'transparent',
        stroke,
        strokeWidth,
        selectable: false,
        evented: false,
        excludeFromExport: true,
        name: '__pen',
      })
      penPreviewRef.current = p
      fc.add(p)
    }
    if (aimD) {
      const a = spawnPath(aimD, {
        fill: 'transparent',
        stroke,
        strokeWidth: Math.max(1, strokeWidth * 0.75),
        strokeDashArray: [6, 4],
        opacity: 0.6,
        selectable: false,
        evented: false,
        excludeFromExport: true,
        name: '__pen-aim',
      })
      penAimRef.current = a
      fc.add(a)
    }
    for (const pt of pts) {
      const c = new Circle({
        left: pt.x,
        top: pt.y,
        radius: 3.5,
        fill: stroke,
        stroke: '#ffffff',
        strokeWidth: 1.5,
        originX: 'center',
        originY: 'center',
        selectable: false,
        evented: false,
        excludeFromExport: true,
        name: '__pen-dot',
      })
      penDotsRef.current.push(c)
      fc.add(c)
    }
    fc.renderAll()
  }

  const updatePenPreview = () => {
    const pts = penPtsRef.current
    if (pts.length === 0) {
      setPreviewPath('', '', [])
      return
    }
    const mode = toolRef.current === 'curvature' ? 'curvature' : 'pen'
    const contObj = penContinueObjRef.current
    const previewStroke = contObj && contObj.stroke ? contObj.stroke : '#111827'
    const previewWidth = contObj && contObj.strokeWidth ? contObj.strokeWidth : 2
    const fixedD = buildPathD(pts, false, mode)
    const cur = penCursorRef.current
    const last = pts[pts.length - 1]
    const aimD = cur ? `M ${last.x} ${last.y} L ${cur.x} ${cur.y}` : ''
    setPreviewPath(fixedD, aimD, pts, previewStroke, previewWidth)
  }

  // Finish a continuation stroke by CLOSING the loop onto the path's own other
  // endpoint (the snap target). The trailing vertex is snapped onto that
  // endpoint and a Z is appended so the path becomes closed.
  const finishContinueClose = (snap: { obj: any; vi: number; pt: { x: number; y: number }; isSelf: boolean; isOtherEnd: boolean }) => {
    const fc = fcRef.current
    if (!fc) return
    const obj = penContinueObjRef.current
    const from = penContinueFromRef.current
    const pts = penPtsRef.current
    // Only snap the LAST continuation vertex (if any) onto the connection point.
    // When only the seed exists (pts.length === 1) it IS the path's own endpoint
    // and must not be moved; we simply close the loop (Z) instead.
    if (pts.length >= 2) pts[pts.length - 1] = snapPtToGrid({ x: snap.pt.x, y: snap.pt.y })
    const myIndex = canvasHist.current.past.length
    pushHist()
    skipHist.current = true
    clearPenPreview(); clearPenAnchors()
    penPtsRef.current = []; penCursorRef.current = null
    penContinueObjRef.current = null; penContinueFromRef.current = null
    if (pts.length >= 2 && obj && from) {
      extendExistingPath(obj, from, pts, true)
    } else if (obj && pts.length === 1) {
      // Clicked the path's other endpoint with no intermediate vertices: close
      // the loop (connect the two endpoints with Z) without altering geometry.
      const path = obj.path as any[]
      if (!path.some((c) => c[0] === 'Z' || c[0] === 'z')) penApplyPath(obj, [...path, ['Z']])
    }
    if (obj) fc.setActiveObject(obj)
    skipHist.current = false
    if (canvasHist.current.past.length > myIndex) canvasHist.current.past.length = myIndex + 1
    scheduleSave(); bump()
    applyTool('select')
  }

  // Finish a continuation stroke by JOINING it to ANOTHER path at that path's
  // endpoint (the snap target). The two paths are merged into a single object
  // (the one being extended keeps its identity); the other path is removed.
  const finishContinueJoin = (snap: { obj: any; vi: number; pt: { x: number; y: number }; isSelf: boolean; isOtherEnd: boolean }) => {
    const fc = fcRef.current
    if (!fc) return
    const own = penContinueObjRef.current
    const from = penContinueFromRef.current
    const pts = penPtsRef.current
    const connPt = snapPtToGrid({ x: snap.pt.x, y: snap.pt.y })
    // The last continuation vertex (if any) lands exactly on the connection
    // point. When only the seed exists (pts.length === 1) the seed IS A's own
    // endpoint and must NOT be moved — joinContinuation draws the connector from
    // it to `connPt`.
    if (pts.length >= 2) pts[pts.length - 1] = connPt
    const myIndex = canvasHist.current.past.length
    pushHist()
    skipHist.current = true
    clearPenPreview(); clearPenAnchors()
    penPtsRef.current = []; penCursorRef.current = null
    penContinueObjRef.current = null; penContinueFromRef.current = null
    if (own && from) {
      joinContinuation(own, from, pts, snap.obj, snap.vi, connPt)
      fc.remove(snap.obj)
      fc.setActiveObject(own)
    }
    skipHist.current = false
    if (canvasHist.current.past.length > myIndex) canvasHist.current.past.length = myIndex + 1
    scheduleSave(); bump()
    applyTool('select')
  }

  const finishPen = (closed: boolean) => {
    const fc = fcRef.current
    if (!fc) return
    // Continuing an existing open path: extend THAT path instead of spawning a
    // new one. `closed` is ignored — a continuation is always an open extend.
    const contObj = penContinueObjRef.current
    const contFrom = penContinueFromRef.current
    if (contObj) {
      const pts = penPtsRef.current
      clearPenPreview()
      clearPenAnchors()
      penPtsRef.current = []
      penCursorRef.current = null
      penContinueObjRef.current = null
      penContinueFromRef.current = null
      if (pts.length >= 2) {
        extendExistingPath(contObj, contFrom!, pts)
        fc.setActiveObject(contObj)
        pushHist()
        scheduleSave()
        bump()
      }
      applyTool('select')
      return
    }
    const pts = penPtsRef.current
    clearPenPreview()
    const ok = closed ? pts.length >= 3 : pts.length >= 2
    penPtsRef.current = []
    penCursorRef.current = null
    if (!ok) {
      applyTool('select')
      return
    }
    const mode = toolRef.current === 'curvature' ? 'curvature' : 'pen'
    const d = buildPathD(pts, closed, mode)
    const p = spawnPath(d, {
      fill: 'transparent',
      stroke: '#111827',
      strokeWidth: 2,
      name: mode === 'curvature' ? 'curve' : 'path',
    })
    applyPickupStroke(p)
    fc.add(p)
    fc.setActiveObject(p)
    pushHist()
    scheduleSave()
    bump()
    applyTool('select')
  }

  // Finish a FRESH pen drawing by MERGING an existing open path's tail into the
  // path being drawn. The drawn path (own, keeps its identity) ends at the
  // snapped endpoint of `otherObj`; we append otherObj's remaining segments and
  // remove it. This is the mirror of finishContinueJoin (which extends an
  // existing path) — here the newly drawn path is the primary, and the other
  // path is absorbed into it.
  const finishDrawJoin = (otherObj: any, otherVi: number) => {
    const fc = fcRef.current
    if (!fc) return
    const pts = penPtsRef.current
    const mode = toolRef.current === 'curvature' ? 'curvature' : 'pen'
    const myIndex = canvasHist.current.past.length
    pushHist()
    skipHist.current = true
    clearPenPreview(); clearPenAnchors()
    const d = buildPathD(pts, false, mode)
    const drawn = spawnPath(d, {
      fill: 'transparent',
      stroke: '#111827',
      strokeWidth: 2,
      name: mode === 'curvature' ? 'curve' : 'path',
    })
    applyPickupStroke(drawn)
    fc.add(drawn)
    // Merge otherObj's tail (from the connecting endpoint onward) into drawn.
    const ownScene = pathToSceneCmds(drawn)
    const otherScene = pathToSceneCmds(otherObj)
    const otherTail = otherVi === 0 ? otherScene.slice(1) : reverseChain(otherScene).slice(1)
    const mergedScene = [...ownScene, ...otherTail]
    const m = drawn.calcTransformMatrix()
    const invM = fabric.util.invertTransform(m)
    const off = drawn.pathOffset
    const toLocal = (w: { x: number; y: number }) => {
      const lp = fabric.util.transformPoint(new Point(w.x, w.y), invM)
      return { x: lp.x + off.x, y: lp.y + off.y }
    }
    const mergedLocal = mergedScene.map((c: any[]) => {
      const out: any[] = [c[0]]
      for (let i = 1; i < c.length; i += 2) {
        const lp = toLocal({ x: c[i] as number, y: c[i + 1] as number })
        out.push(lp.x, lp.y)
      }
      return out
    })
    penApplyPath(drawn, mergedLocal)
    fc.remove(otherObj)
    fc.setActiveObject(drawn)
    penPtsRef.current = []
    penCursorRef.current = null
    skipHist.current = false
    if (canvasHist.current.past.length > myIndex) canvasHist.current.past.length = myIndex + 1
    scheduleSave(); bump()
    applyTool('select')
  }

  // ---------------------------------------------------------------------------
  // Join two selected OPEN paths into ONE continuous path (vector-editor-style
  // Ctrl/Cmd+J). Object-level: the user multi-selects exactly two open paths and
  // invokes Join; the closest pair of their endpoints is connected by a segment,
  // so the two paths become a single continuous path.
  // ---------------------------------------------------------------------------
  // Return the [a, b] pair to join if exactly two OPEN paths are selected, else null.
  const getJoinablePair = (): [any, any] | null => {
    const fc = fcRef.current
    if (!fc) return null
    const sel = fc.getActiveObject()
    let objs: any[] = []
    if (sel && (sel as any).type === 'activeselection') {
      objs = ((sel as any)._objects ?? []) as any[]
    } else if (sel && (sel as any).type === 'path') {
      objs = [sel]
    }
    if (objs.length !== 2) return null
    const [a, b] = objs
    if (!a || !b || a.type !== 'path' || b.type !== 'path') return null
    const isClosed = (o: any) =>
      (o.path as any[]).some((c: any) => c[0] === 'Z' || c[0] === 'z')
    if (isClosed(a) || isClosed(b)) return null
    return [a, b]
  }

  // ── Direct-select VERTEX join (Ctrl/Cmd+J) ───────────────────────────────
  // Classify an anchor's role within its subpath: the subpath START (M), the
  // subpath END (last on-curve point before Z / next M / end of array), or an
  // interior MID point.
  const subpathEndRole = (p: Path, ci: number): 'start' | 'end' | 'mid' => {
    const arr = p.path as unknown as (string | number)[][]
    const cmd = arr[ci][0]
    if (cmd === 'M' || cmd === 'm') return 'start'
    for (let i = ci + 1; i < arr.length; i++) {
      const k = arr[i][0]
      if (k === 'M' || k === 'm') return 'mid'
      if (k === 'Z' || k === 'z') return 'end'
      if (k === 'L' || k === 'l' || k === 'C' || k === 'c' || k === 'Q' || k === 'q') return 'mid'
    }
    return 'end'
  }

  // World -> path-local coordinate conversion (inverse of worldOfVertex).
  const sceneToLocal = (p: Path, w: { x: number; y: number }): { x: number; y: number } => {
    const m = p.calcTransformMatrix() as any
    const inv = fabric.util.invertTransform(m)
    const lp = fabric.util.transformPoint(new Point(w.x, w.y), inv)
    return { x: lp.x + p.pathOffset.x, y: lp.y + p.pathOffset.y }
  }

  // Connect two selected anchor vertices with a straight segment.
  //  - Same path  -> a connector subpath (or close the loop when both anchors
  //    are its two open endpoints).
  //  - Two paths  -> a full merge into one continuous path when BOTH anchors
  //    are real endpoints; otherwise a connector subpath on pA (no data loss).
  // Returns true if a connection was made.
  const joinSelectedAnchors = (): boolean => {
    const fc = fcRef.current
    if (!fc) return false
    const keys = Array.from(selectedAnchorsRef.current)
    if (keys.length !== 2) return false
    const a = parseKey(keys[0])
    const b = parseKey(keys[1])
    if (!a.p || !b.p) return false
    // Only real endpoints (subpath start/end) may be joined. Mid-path vertices
    // are ignored: Ctrl+J must do nothing on them (no connector subpath).
    const roleA = subpathEndRole(a.p, a.ci)
    const roleB = subpathEndRole(b.p, b.ci)
    if (roleA === 'mid' || roleB === 'mid' || a.ci === b.ci) return false
    const pA = a.p
    const pB = b.p
    const wa = worldOfVertex(pA, a.ci, a.pi)
    const wb = worldOfVertex(pB, b.ci, b.pi)

    pushHist()

    // ---- Same path --------------------------------------------------------
    if (pA === pB) {
      const arr = pA.path as unknown as (string | number)[][]
      const alreadyClosed = arr.some((c) => c[0] === 'Z' || c[0] === 'z')
      if (!alreadyClosed) {
        // Both anchors are the two open endpoints -> close the path.
        arr.push(['Z'])
      }
      reconcilePathBBox(pA, true)
      pA.setCoords()
      ;(pA as unknown as { dirty?: boolean }).dirty = true
      removePathHandles(pA)
      buildHandles(pA)
      selectedAnchorsRef.current.clear()
      selectedAnchorRef.current = null
      applyControlVisibility()
      fc.renderAll()
      scheduleSave()
      bump()
      return true
    }

    // ---- Two different paths: both are endpoints -> full merge. -----------
    // Orient pA to END at anchor a, pB to START at anchor b, then connect.
    let orientedA = pathToSceneCmds(pA) as (string | number)[][]
    if (roleA === 'start') orientedA = reverseChain(orientedA)
    let orientedB = pathToSceneCmds(pB) as (string | number)[][]
    if (roleB === 'end') orientedB = reverseChain(orientedB)
    const tailB = orientedB.slice(1) // drop leading M (at wb)
    const mergedScene: (string | number)[][] = [...orientedA, ['L', wb.x, wb.y], ...tailB]
    const sceneToD = (cmds: (string | number)[][]) =>
      cmds
        .map((c) => {
          const k = c[0]
          if (k === 'M') return `M ${c[1]} ${c[2]}`
          if (k === 'L') return `L ${c[1]} ${c[2]}`
          if (k === 'C') return `C ${c[1]} ${c[2]} ${c[3]} ${c[4]} ${c[5]} ${c[6]}`
          if (k === 'Z' || k === 'z') return 'Z'
          return ''
        })
        .join(' ')
    const merged = spawnPath(sceneToD(mergedScene), {
      fill: pA.fill ?? 'transparent',
      stroke: pA.stroke ?? '#111827',
      strokeWidth: (pA as any).strokeWidth ?? 2,
      strokeUniform: (pA as any).strokeUniform ?? true,
      name: (pA as any).name || 'path',
      strokeLineCap: (pA as any).strokeLineCap,
      strokeDashArray: (pA as any).strokeDashArray,
      opacity: (pA as any).opacity ?? 1,
    })
    fc.add(merged)
    // Re-anchor via the proven no-jump helper so scene coords are preserved.
    const m = merged.calcTransformMatrix()
    const invM = fabric.util.invertTransform(m as any)
    const off = merged.pathOffset
    const toLocal = (w: { x: number; y: number }) => {
      const lp = fabric.util.transformPoint(new Point(w.x, w.y), invM as any)
      return { x: lp.x + off.x, y: lp.y + off.y }
    }
    const mergedLocal = mergedScene.map((c: any[]) => {
      const out: any[] = [c[0]]
      for (let i = 1; i < c.length; i += 2) {
        const lp = toLocal({ x: c[i] as number, y: c[i + 1] as number })
        out.push(lp.x, lp.y)
      }
      return out
    })
    penApplyPath(merged, mergedLocal)
    fc.remove(pA)
    fc.remove(pB)
    // Re-enter vertex-edit on the merged path so the new handles show.
    exitAllEdit()
    enterEditMode(merged as unknown as Path)
    fc.setActiveObject(merged)
    fc.renderAll()
    scheduleSave()
    bump()
    return true
  }

  // Perform the join. Returns true if something was joined.
  const joinTwoSelectedPaths = (): boolean => {
    const fc = fcRef.current
    const pair = getJoinablePair()
    if (!fc || !pair) return false
    const [a, b] = pair
    const ka = knifeAnchorPts(a)
    const kb = knifeAnchorPts(b)
    if (ka.length < 2 || kb.length < 2) return false
    const aStart = ka[0]
    const aEnd = ka[ka.length - 1]
    const bStart = kb[0]
    const bEnd = kb[kb.length - 1]
    type Pair = { pa: any; pb: any; aVi: number; bVi: number; d: number }
    const mk = (pa: any, pb: any, aVi: number, bVi: number): Pair => ({
      pa, pb, aVi, bVi, d: Math.hypot(pa.x - pb.x, pa.y - pb.y),
    })
    const cands: Pair[] = [
      mk(aStart, bStart, 0, 0),
      mk(aStart, bEnd, 0, kb.length - 1),
      mk(aEnd, bStart, ka.length - 1, 0),
      mk(aEnd, bEnd, ka.length - 1, kb.length - 1),
    ]
    cands.sort((x, y) => x.d - y.d)
    const best = cands[0]
    const aScene = pathToSceneCmds(a)
    const bScene = pathToSceneCmds(b)
    // A portion runs from its FAR endpoint up to the chosen endpoint (Pa).
    const aPortion = best.aVi === 0 ? reverseChain(aScene) : aScene
    // B tail runs from its chosen endpoint (Pb) onward to its far endpoint.
    const bTail = best.bVi === 0 ? bScene.slice(1) : reverseChain(bScene).slice(1)
    // An explicit segment Pa -> Pb keeps the merged path continuous (no gap).
    const conn: (string | number)[][] = [['L', best.pb.x, best.pb.y]]
    const mergedScene: (string | number)[][] = [...aPortion, ...conn, ...bTail]
    const myIndex = canvasHist.current.past.length
    pushHist()
    skipHist.current = true
    const sceneToD = (cmds: (string | number)[][]) =>
      cmds
        .map((c) => {
          const k = c[0]
          if (k === 'M') return `M ${c[1]} ${c[2]}`
          if (k === 'L') return `L ${c[1]} ${c[2]}`
          if (k === 'C') return `C ${c[1]} ${c[2]} ${c[3]} ${c[4]} ${c[5]} ${c[6]}`
          if (k === 'Z' || k === 'z') return 'Z'
          return ''
        })
        .join(' ')
    const merged = spawnPath(sceneToD(mergedScene), {
      fill: a.fill ?? 'transparent',
      stroke: a.stroke ?? '#111827',
      strokeWidth: a.strokeWidth ?? 2,
      strokeUniform: a.strokeUniform ?? true,
      name: a.name || 'path',
      strokeLineCap: a.strokeLineCap,
      strokeDashArray: a.strokeDashArray,
      opacity: a.opacity ?? 1,
    })
    fc.add(merged)
    // Re-anchor via the proven no-jump helper so scene coords are preserved.
    const m = merged.calcTransformMatrix()
    const invM = fabric.util.invertTransform(m)
    const off = merged.pathOffset
    const toLocal = (w: { x: number; y: number }) => {
      const lp = fabric.util.transformPoint(new Point(w.x, w.y), invM)
      return { x: lp.x + off.x, y: lp.y + off.y }
    }
    const mergedLocal = mergedScene.map((c: any[]) => {
      const out: any[] = [c[0]]
      for (let i = 1; i < c.length; i += 2) {
        const lp = toLocal({ x: c[i] as number, y: c[i + 1] as number })
        out.push(lp.x, lp.y)
      }
      return out
    })
    penApplyPath(merged, mergedLocal)
    fc.remove(a)
    fc.remove(b)
    fc.setActiveObject(merged)
    fc.renderAll()
    skipHist.current = false
    if (canvasHist.current.past.length > myIndex) canvasHist.current.past.length = myIndex + 1
    scheduleSave()
    bump()
    return true
  }

  const finishLine = (end?: { x: number; y: number }) => {
    const fc = fcRef.current
    if (!fc) return
    const s = lineStartRef.current
    const e = end ?? penCursorRef.current
    clearPenPreview()
    lineStartRef.current = null
    penCursorRef.current = null
    if (s && e && Math.hypot(e.x - s.x, e.y - s.y) > 3) {
      const p = spawnPath(`M ${s.x} ${s.y} L ${e.x} ${e.y}`, {
        fill: 'transparent',
        stroke: '#111827',
        strokeWidth: 2,
        name: 'line',
      })
      applyPickupStroke(p)
      fc.add(p)
      fc.setActiveObject(p)
      pushHist()
      scheduleSave()
      bump()
    }
    applyTool('select')
  }

  const finishArc = (end?: { x: number; y: number }) => {
    const fc = fcRef.current
    if (!fc) return
    const c = arcCenterRef.current
    const e = end ?? penCursorRef.current
    clearPenPreview()
    arcCenterRef.current = null
    penCursorRef.current = null
    if (c && e && Math.hypot(e.x - c.x, e.y - c.y) > 3) {
      const p = spawnPath(arcPathD(c, e), {
        fill: 'transparent',
        stroke: '#111827',
        strokeWidth: 2,
        name: 'arc',
      })
      applyPickupStroke(p)
      fc.add(p)
      fc.setActiveObject(p)
      pushHist()
      scheduleSave()
      bump()
    }
    applyTool('select')
  }

  // ---- Unified "Add" tool (Shift+A) --------------------------------------
  // Insert a primitive via the Add menu. After picking a kind the user clicks
  // on the canvas to define the geometry (start/end), instead of an immediate
  // drop: the left-toolbox path needs TWO clicks (start then end), while the
  // Shift+A path pre-seeds the start with the cursor and needs only the end
  // click. `commitAdd` / `beginAdd` / `handlePendingAdd` implement this.
  type AddKind = 'rect' | 'ellipse' | 'arrow' | 'polygon' | 'star' | 'line' | 'arc' | 'text' | 'formula' | 'table'
  // Minimum start->end distance (world units) for an Add placement. Clicks
  // closer than this produce a degenerate object (e.g. a polygon/star with
  // ~zero radius) and are rejected — the pending placement stays active so the
  // user can click farther away to commit.
  const ADD_MIN_DIST = 10
  // ── Style helpers (Eyedropper + boolean result styling) ───────────────────
  // Curated set of visual attributes copied by the Eyedropper and reused as the
  // fill/stroke of a freshly-created boolean result.
  const pickStyle = (o: any): Record<string, unknown> => ({
    fill: o.fill ?? '',
    stroke: o.stroke ?? '',
    strokeWidth: o.strokeWidth ?? 1,
    strokeUniform: o.strokeUniform ?? true,
    opacity: o.opacity ?? 1,
    fillRule: o.fillRule,
    strokeDashArray: o.strokeDashArray ? [...(o.strokeDashArray as number[])] : undefined,
    strokeLineCap: o.strokeLineCap,
    strokeLineJoin: o.strokeLineJoin,
  })

  // A "picked up" / "last used" style must ONLY ever carry VISUAL attributes
  // (fill / stroke / font). Geometry & transform keys must never leak into a
  // freshly placed object — otherwise the new object inherits a stale position
  // / origin / scale and lands somewhere other than the click point. A persisted
  // `lastStyle` could historically contain such keys (e.g. an older build that
  // also stashed `left`/`top`/`originX`), silently displacing new text & shapes
  // by a constant offset. Strip them here so style reuse is position-safe.
  const GEOMETRY_KEYS = new Set([
    'left', 'top', 'originX', 'originY', 'scaleX', 'scaleY', 'angle',
    'width', 'height', 'rx', 'ry', 'points', 'path', 'paths',
    'flipX', 'flipY', 'lockMovementX', 'lockMovementY',
    'selectable', 'evented', 'excludeFromExport', 'editable', 'name', 'visible',
  ])
  const styleWithoutGeometry = (
    style: Record<string, unknown> | null | undefined,
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    if (!style) return out
    for (const k of Object.keys(style)) {
      if (GEOMETRY_KEYS.has(k)) continue
      out[k] = style[k]
    }
    return out
  }
  // Apply the eyedropper-picked style (if any) to a freshly created object.
  const applyPickup = (o: any) => {
    // Eyedropper "pick up style" takes priority; otherwise re-apply the last
    // drawing style the user set (so new shapes inherit recent colours/font).
    if (pickupStyleRef.current) o.set(styleWithoutGeometry(pickupStyleRef.current))
    else if (lastStyleRef.current) o.set(styleWithoutGeometry(lastStyleRef.current))
  }
  // Same, but stroke-only — for OPEN paths (lines, arcs, pen strokes) whose
  // `fill` must stay `transparent` so the path is never filled.
  const applyPickupStroke = (o: any) => {
    const style = (pickupStyleRef.current ?? lastStyleRef.current) as Record<string, unknown> | null
    if (!style) return
    const strokeProps: Record<string, unknown> = {}
    for (const k of ['stroke', 'strokeWidth', 'strokeUniform', 'strokeDashArray', 'strokeLineCap', 'strokeLineJoin']) {
      if (style[k] !== undefined) strokeProps[k] = style[k]
    }
    if (Object.keys(strokeProps).length) o.set(strokeProps as any)
  }

  // Express a Fabric Path's geometry in WORLD coordinates as an SVG path `d`
  // string. Every command point is run through the object's transform matrix
  // (so scale / rotation / position are baked in) before the boolean op.
  const objectWorldD = (obj: any): string => {
    const m = obj.calcTransformMatrix() as unknown as number[]
    const off = obj.pathOffset as { x: number; y: number }
    const toScene = (cx: number, cy: number) =>
      fabric.util.transformPoint({ x: cx - off.x, y: cy - off.y } as any, m as any)
    const parts: string[] = []
    for (const c of obj.path as unknown as (string | number)[][]) {
      const k = c[0]
      if (k === 'M') {
        const p = toScene(c[1] as number, c[2] as number)
        parts.push(`M ${p.x.toFixed(3)} ${p.y.toFixed(3)}`)
      } else if (k === 'L') {
        const p = toScene(c[1] as number, c[2] as number)
        parts.push(`L ${p.x.toFixed(3)} ${p.y.toFixed(3)}`)
      } else if (k === 'C') {
        const c1 = toScene(c[1] as number, c[2] as number)
        const c2 = toScene(c[3] as number, c[4] as number)
        const p = toScene(c[5] as number, c[6] as number)
        parts.push(`C ${c1.x.toFixed(3)} ${c1.y.toFixed(3)} ${c2.x.toFixed(3)} ${c2.y.toFixed(3)} ${p.x.toFixed(3)} ${p.y.toFixed(3)}`)
      } else if (k === 'Q') {
        const c1 = toScene(c[1] as number, c[2] as number)
        const p = toScene(c[3] as number, c[4] as number)
        parts.push(`Q ${c1.x.toFixed(3)} ${c1.y.toFixed(3)} ${p.x.toFixed(3)} ${p.y.toFixed(3)}`)
      } else if (k === 'A') {
        // Boolean operands are closed shapes built from C/L/M/Z, so arcs are
        // rare here. Fall back to a straight chord to the arc endpoint in world
        // space (good enough for the uncommon closed user path with an arc).
        const p = toScene(c[6] as number, c[7] as number)
        parts.push(`L ${p.x.toFixed(3)} ${p.y.toFixed(3)}`)
      } else if (k === 'Z' || k === 'z') {
        parts.push('Z')
      }
    }
    return parts.join(' ')
  }

  // Exactly two CLOSED path objects (the operands for a boolean op).
  const getBooleanPair = (): [any, any] | null => {
    const fc = fcRef.current
    if (!fc) return null
    const sel = fc.getActiveObject()
    let objs: any[] = []
    if (sel && (sel as any).type === 'activeselection') {
      objs = ((sel as any)._objects ?? []) as any[]
    } else if (sel && (sel as any).type === 'path') {
      objs = [sel]
    }
    if (objs.length !== 2) return null
    const [a, b] = objs
    // Guard against non-path objects (e.g. text). A text object has no `.path`,
    // so calling `obj.path.some(...)` on it throws "Cannot read properties of
    // undefined (reading 'some')" — which previously crashed the canvas render
    // when two objects (one being text) were box-selected. Mirrors
    // getJoinablePair's type guard below.
    if (!a || !b || a.type !== 'path' || b.type !== 'path') return null
    const isClosed = (o: any) =>
      (o.path as unknown as (string | number)[][]).some((c) => c[0] === 'Z' || c[0] === 'z')
    if (!isClosed(a) || !isClosed(b)) return null
    return [a, b]
  }

  // Apply a Pathfinder boolean operation to the two selected closed paths.
  const applyBoolean = (op: BooleanOp) => {
    const fc = fcRef.current
    const pair = getBooleanPair()
    if (!fc || !pair) {
      useCanvasExportStore.getState().notify(t('canvas.booleanNeedTwo'))
      return
    }
    const [a, b] = pair
    const dA = objectWorldD(a)
    const dB = objectWorldD(b)
    const res = booleanPaths(op, dA, dB)
    if (!res) {
      useCanvasExportStore.getState().notify(t('canvas.booleanEmpty'))
      return
    }
    // Snapshot the PRE-boolean state BEFORE mutating the canvas, so that undo
    // can restore the two original shapes (a, b). Pushing history AFTER
    // remove/add would record the post-boolean state and make undo a no-op.
    pushHist()
    // Suppress onObjChange's automatic pushHist: remove(a)/remove(b)/add(p)
    // each fire object:added/removed which would otherwise create a separate
    // undo entry (forcing multiple undo presses through junk intermediate
    // states). The single manual pushHist() above is the only history step.
    skipHist.current = true
    const p = spawnPath(res, { ...pickStyle(a), name: 'path' })
    fc.discardActiveObject()
    fc.remove(a)
    fc.remove(b)
    fc.add(p)
    fc.setActiveObject(p)
    skipHist.current = false
    scheduleSave(); bump(); fc.renderAll()
  }

  // Place a raster image (png/jpg/…) selected by the user into the canvas.
  // The file is read as a data URL and embedded directly into the object, so it
  // survives document save/load (Fabric serialises an Image's `src`).
  const placeImage = (file: File) => {
    const fc = fcRef.current
    if (!fc) return
    // SVG is parsed into editable vector objects (addSvg) via the shared
    // export queue, so it cannot be treated as a single bitmap. Everything
    // else is placed as a raster FabricImage at the live cursor.
    const isSvg = /\.svg$/i.test(file.name) || file.type === 'image/svg+xml'
    if (isSvg) {
      file.text().then((svg) => {
        const exportStore = useCanvasExportStore.getState()
        exportStore.open('svg', svg)
        exportStore.selectCanvas(docId)
      })
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = reader.result as string
      const img = new Image()
      img.onload = () => {
        const f = fcRef.current
        if (!f) return
        const fabricImg = new FabricImage(img, { name: 'image' }) as LinkedImage
        // Trim fully-transparent margins (same as addImage) so dropped/pasted
        // pictures get a selection border that hugs the visible pixels.
        trimTransparentMargin(fabricImg, img)
        // Place at the image's ORIGINAL pixel size (no half-page downscale), so
        // dropped/pasted raster images keep their true dimensions.
        // Centre the image on the live cursor (world coords); falls back to the
        // cursor's last-known position when it has never moved over the canvas.
        const c = mouseWorldRef.current
        fabricImg.set({
          left: c.x - fabricImg.getScaledWidth() / 2,
          top: c.y - fabricImg.getScaledHeight() / 2,
        })
        fabricImg.setCoords()
        // Snapshot the PRE-placement state, then suppress onObjChange's
        // automatic pushHist (fired by f.add) so raster placement is a single
        // undo step — same root cause as the boolean fix.
        pushHist()
        skipHist.current = true
        f.add(fabricImg)
        f.setActiveObject(fabricImg)
        skipHist.current = false
        f.renderAll()
        scheduleSave(); bump()
      }
      img.onerror = () => useCanvasExportStore.getState().notify(t('canvas.imageError'))
      img.src = dataUrl
    }
    reader.onerror = () => useCanvasExportStore.getState().notify(t('canvas.imageError'))
    reader.readAsDataURL(file)
  }

  // Commit a primitive spanning start `s` to end `e` (world coords, already
  // grid-snapped by the caller). Mirrors the old immediate-drop geometry:
  //  - rect / ellipse / arrow: opposite-corner box
  //  - polygon / star: s = centre, radius = |e - s|
  //  - line: s -> e segment
  //  - arc: s = centre, e = endpoint
  //  - text: placed at `e` and enters edit mode
  const commitAdd = (kind: AddKind, s: { x: number; y: number }, e: { x: number; y: number }) => {
    const fc = fcRef.current
    if (!fc) return
    if (kind === 'text') {
      addText(e.x, e.y)
      pushHist(); bump()
      return
    }
    if (kind === 'formula') {
      addFormula(e.x, e.y)
      return
    }
    if (kind === 'table') {
      // Default 3×3; placed centred on the commit (click) point — mirrors how
      // the Add tool drops a textbox at the cursor.
      insertTable(3, 3, { x: e.x, y: e.y })
      pushHist(); bump()
      return
    }
    if (kind === 'line') {
      const p = spawnPath(`M ${s.x} ${s.y} L ${e.x} ${e.y}`, { fill: 'transparent', stroke: '#111827', strokeWidth: 2, name: 'line' })
      applyPickup(p)
      fc.add(p); fc.setActiveObject(p); pushHist(); scheduleSave(); bump()
      return
    }
    if (kind === 'arc') {
      const p = spawnPath(arcPathD(s, e), { fill: 'transparent', stroke: '#111827', strokeWidth: 2, name: 'arc' })
      applyPickup(p)
      fc.add(p); fc.setActiveObject(p); pushHist(); scheduleSave(); bump()
      return
    }
    const p = spawnShape(kind, s, e, false)
    if (p) { applyPickup(p); fc.add(p); fc.setActiveObject(p); pushHist(); scheduleSave(); bump() }
  }

  // Begin a pending placement for `kind` from the Add menu.
  //  - useCursorStart=false (left toolbox): wait for TWO clicks — first sets the
  //    start, second commits the end.
  //  - useCursorStart=true (Shift+A): seed the start with the cursor captured at
  //    menu-open, so only ONE further click (the end) is required.
  const beginAdd = (kind: AddKind, useCursorStart: boolean) => {
    setAddMenuOpen(false)
    const start = useCursorStart && addStartWorldRef.current
      ? { x: addStartWorldRef.current.x, y: addStartWorldRef.current.y }
      : null
    pendingAddRef.current = { kind, start }
    // The Add placement runs on top of the select tool, so suppress Fabric's
    // group-selection marquee (and target grabbing) while it is active —
    // otherwise dragging to size the shape also draws a select box.
    const fc = fcRef.current
    if (fc) { fc.selection = false; fc.skipTargetFind = true }
  }

  // Rubber-band preview while a pending-add placement is in progress.
  const updatePendingPreview = (kind: AddKind, s: { x: number; y: number }, cur: { x: number; y: number }) => {
    const fc = fcRef.current
    if (!fc) return
    if (kind === 'line') { setPreviewPath('', `M ${s.x} ${s.y} L ${cur.x} ${cur.y}`, [s]); return }
    if (kind === 'arc') { setPreviewPath('', arcPathD(s, cur), [s]); return }
    if (kind === 'text' || kind === 'formula' || kind === 'table') {
      clearPenPreview()
      const c = new Circle({
        left: cur.x, top: cur.y, radius: 3.5, fill: '#111827', stroke: '#ffffff', strokeWidth: 1.5,
        originX: 'center', originY: 'center', selectable: false, evented: false, excludeFromExport: true, name: '__pen-dot',
      })
      penDotsRef.current = [c]; fc.add(c); fc.renderAll()
      return
    }
    // rect / ellipse / arrow / polygon / star
    shapeKindRef.current = kind
    previewShape(s, cur)
  }

  // Handle a canvas click while a pending-add placement is active.
  const handlePendingAdd = (opt: { e: Event }) => {
    const fc = fcRef.current
    if (!fc) return
    const pa = pendingAddRef.current
    if (!pa) return
    const rawPt = scenePtOf(opt)
    const pt = snapPtToGrid(rawPt)
    // First click (toolbox path): record the start, show a preview anchor.
    if (!pa.start) {
      pa.start = { x: pt.x, y: pt.y }
      updatePendingPreview(pa.kind, pa.start, pt)
      return
    }
    // Second click (or the first when start was pre-seeded): commit.
    const s = pa.start
    // Reject degenerate placements for DRAG-SHAPED primitives (e.g. a
    // polygon/star with ~zero radius) so we never create an invisible/tiny
    // object. Text (and table) are point placements and must commit on the
    // click regardless of how close it is to the pre-seeded start — otherwise
    // Shift+A → T → click-at-cursor gets rejected and needs a 2nd click.
    const dragKinds = new Set<AddKind>(['rect', 'ellipse', 'arrow', 'polygon', 'star', 'line', 'arc'])
    if (dragKinds.has(pa.kind) && Math.hypot(pt.x - s.x, pt.y - s.y) < ADD_MIN_DIST) return
    commitAdd(pa.kind, s, { x: pt.x, y: pt.y })
    pendingAddRef.current = null
    clearPenPreview()
    syncInteractionFlags()
  }

  // Open the Add menu anchored at the live cursor (screen coords).
  // `style` selects the appearance — 'icon' (toolbar button, Outliner
  // "Add Shape" entry, and Shift+A) keeps the graphics grid; 'text' is the
  // legacy text-list variant (no longer opened by Shift+A).
  const openAddMenu = (style: 'icon' | 'text' = 'icon', anchor: HTMLElement | null = null) => {
    const c = mouseClientRef.current
    setAddMenuPos({ x: c.x, y: c.y })
    setAddMenuAnchor(anchor)
    setAddMenuStyle(style)
    // Remember the world cursor so a one-click placement path (if ever used)
    // can pre-seed the placement start point with it. The icon-grid path uses
    // beginAdd(kind, false), which ignores this and requires a START + END
    // click on the canvas instead.
    addStartWorldRef.current = snapPtToGrid({ x: mouseWorldRef.current.x, y: mouseWorldRef.current.y })
    // Remember the exact (unsnapped) cursor world point so a table dropped from
    // this menu lands where the menu was summoned, not where the mouse drifts
    // to afterwards (e.g. onto the "Table" row of the Shift+A list).
    addMenuWorldRef.current = { x: mouseWorldRef.current.x, y: mouseWorldRef.current.y }
    setAddMenuOpen(true)
  }

  // Every primitive offered by the unified Add menu, with its icon + label and
  // the shortcut key used in the text (Shift+A) menu. The shortcut letter is
  // underlined inline within the English name when the UI language is English.
  const addItems: {
    kind: AddKind
    icon: ReactNode
    title: string
    en: string
    key: string
  }[] = [
    { kind: 'rect', icon: <Square size={18} />, title: t('canvas.rect'), en: translateFor('en', 'canvas.rect'), key: 'R' },
    { kind: 'ellipse', icon: <CircleIcon size={18} />, title: t('canvas.ellipse'), en: translateFor('en', 'canvas.ellipse'), key: 'E' },
    { kind: 'arrow', icon: <ArrowRight size={18} />, title: t('canvas.arrow'), en: translateFor('en', 'canvas.arrow'), key: 'A' },
    { kind: 'polygon', icon: <Hexagon size={18} />, title: t('canvas.polygon'), en: translateFor('en', 'canvas.polygon'), key: 'P' },
    { kind: 'star', icon: <Star size={18} />, title: t('canvas.star'), en: translateFor('en', 'canvas.star'), key: 'S' },
    { kind: 'line', icon: <Minus size={18} />, title: t('canvas.line'), en: translateFor('en', 'canvas.line'), key: 'L' },
    { kind: 'arc', icon: <ArcIcon size={18} />, title: t('canvas.arc'), en: translateFor('en', 'canvas.arc'), key: 'C' },
    { kind: 'text', icon: <Type size={18} />, title: t('canvas.text'), en: translateFor('en', 'canvas.text'), key: 'T' },
    { kind: 'formula', icon: <Sigma size={18} />, title: t('canvas.formula'), en: translateFor('en', 'canvas.formula'), key: 'F' },
    { kind: 'table', icon: <Table size={18} />, title: t('canvas.table'), en: translateFor('en', 'canvas.table'), key: 'B' },
  ]
  // Lowercased shortcut letter -> kind, for the text-menu key handler.
  const ADD_KEYS: Record<string, AddKind> = Object.fromEntries(
    addItems.map((it) => [it.key.toLowerCase(), it.kind])
  )
  // Label for the text-style Add menu. When the UI language is English the
  // shortcut key letter is underlined *inline* within the English name
  // (e.g. "R̲ectangle"). Other languages show the translated name (the key is
  // rendered separately as a <kbd> badge by the caller).
  const renderAddLabel = (it: (typeof addItems)[number]): ReactNode => {
    if (language === 'en') {
      const idx = it.en.toLowerCase().indexOf(it.key.toLowerCase())
      if (idx >= 0) {
        return (
          <>
            {it.en.slice(0, idx)}
            <u>{it.en[idx]}</u>
            {it.en.slice(idx + 1)}
          </>
        )
      }
      return it.en
    }
    return it.title
  }

  // Drawing-tool pointer handlers (registered on the canvas in attachEvents).
  // All four tools place vertices on *click* (mouse:down) one at a time:
  //  - Pen / Curvature: each click adds a vertex; move shows a rubber-band
  //    preview to the cursor; dblclick / Enter / Esc finishes (and clicking
  //    the first vertex closes, clicking the last finishes open).
  //  - Line / Arc: first click sets the anchor, second click commits the
  //    opposite end. No drag-draw.
  const onDrawDown = (opt: { e: Event }) => {
    const fc = fcRef.current
    if (!fc) return
    // Unified Add tool: a pending placement (set by the Add menu) intercepts the
    // click so the user can click to define start/end without switching tools.
    if (pendingAddRef.current) {
      handlePendingAdd(opt)
      return
    }
    // Eyedropper: click a shape to copy its visual style. If a different object
    // was already selected (or had been, before this click), apply to it;
    // otherwise store the style for subsequently-created objects.
    if (toolRef.current === 'eyedropper') {
      const e = (opt as { e: Event }).e
      // skipTargetFind is true (so Fabric won't auto-select the clicked shape);
      // transiently re-enable it just to resolve the clicked object precisely.
      fc.skipTargetFind = false
      const finder = fc as unknown as { findTarget: (ev: Event) => FabricObject | null }
      const target = finder.findTarget(e)
      fc.skipTargetFind = true
      if (target) {
        const dest = eyedropperDestRef.current
        if (dest && dest !== target) {
          dest.set(pickStyle(target))
          dest.setCoords()
          fc.setActiveObject(dest)
          pushHist(); bump(); fc.renderAll()
        } else {
          // No pre-selected destination: stash the style so the next shape
          // created with the Add tool inherits it.
          pickupStyleRef.current = pickStyle(target)
        }
      }
      // Stay in the Eyedropper tool (don't auto-switch back to select) so the
      // user can sample multiple shapes in a row — matching pro vector editors.
      return
    }
    const tool = toolRef.current
    const rawPt = scenePtOf(opt)
    // Snap-to-grid for TOOLS: when "Snap to grid" is on, vertex/placement points
    // land on grid intersections — consistent with object dragging (onMoving).
    // The pen tool keeps the raw point for its anchor hit-testing (hover/delete/
    // continue) and only grid-quantises the fallback vertex when no anchor is near.
    const gridPt = snapPtToGrid(rawPt)
    const pt = tool === 'pen' || tool === 'curvature' ? rawPt : gridPt
    if (tool === 'pen' || tool === 'curvature') {
      // PEN TOOL: edit anchors of an EXISTING (selected) path when NOT drawing a
      // new one. When NO object is selected we never edit/continue an existing
      // path — the pen stays a pure drawing tool, so any click simply drops a NEW
      // anchor point (snapped onto a nearby existing anchor when one is near) on
      // a brand-new path, leaving the existing path untouched (#652).
      if (penPtsRef.current.length === 0 && fc.getActiveObject()) {
        const zoom = fc.getZoom() || 1
        const pick = penPick(pt, zoom)
        if (pick && pick.mode === 'anchor' && pick.isEndpoint) {
          // Begin CONTINUING this existing open path from its endpoint: seed
          // the draft with the endpoint and extend it on later clicks (no new
          // path is created; the first click just starts the continuation).
          penContinueObjRef.current = pick.obj
          penContinueFromRef.current = pick.endpoint
          penPtsRef.current = [{ x: pick.pt.x, y: pick.pt.y }]
          penCursorRef.current = { x: pick.pt.x, y: pick.pt.y }
          clearPenAnchors()
          updatePenPreview()
          return
        }
        if (pick) {
          const newPath = pick.mode === 'anchor'
            ? penDeleteAnchor(pick.obj, pick.vi)
            : penInsertAnchor(pick.obj, pick.segIndex, pick.t)
          if (newPath) {
            const myIndex = canvasHist.current.past.length
            pushHist()
            skipHist.current = true
            penApplyPath(pick.obj, newPath)
            clearPenAnchors()
            penHoverUpdate(pt, zoom)
            fc.renderAll()
            skipHist.current = false
            canvasHist.current.past.length = myIndex + 1
            scheduleSave(); bump()
          }
          return // never start a new drawing stroke on an existing path
        }
        clearPenAnchors() // not over a path — drop any stale markers
      }
      // Resolve where this click lands. While DRAWING we snap to the nearest
      // existing anchor so a vertex connects exactly onto it.
      const zoom = fc.getZoom() || 1
      const anchorSnap = penSnapAnchor(rawPt, zoom)
      // Resolve the vertex exactly like the live preview does (anchor snap wins,
      // alignment guides second) so the committed point is the one the user saw.
      const place = anchorSnap
        ? anchorSnap.pt
        : toolGuideSnap(gridPt, zoom, {
            xs: penPtsRef.current.map((v) => v.x),
            ys: penPtsRef.current.map((v) => v.y),
          })
      // Mid-stroke continuation: if the snap target is an endpoint of an OPEN
      // path we can FINISH by closing the loop (own other endpoint) or joining
      // to that path (a different path's endpoint).
      if (penContinueObjRef.current && anchorSnap) {
        const snap = penSnapEndpoint(pt, zoom)
        if (snap && snap.isSelf && snap.isOtherEnd) { finishContinueClose(snap); return }
        if (snap && !snap.isSelf) { finishContinueJoin(snap); return }
      }
      // Fresh drawing (not continuing a path): if the final vertex snaps to an
      // endpoint of ANOTHER open path, merge that path's tail into the drawn
      // path instead of dropping a coincident vertex. The drawn path keeps its
      // identity; the other path is removed. (Takes priority over the
      // close-polygon / last-vertex gestures below.)
      if (!penContinueObjRef.current && penPtsRef.current.length >= 1) {
        const snap = penSnapEndpoint(pt, zoom)
        if (snap && !snap.isSelf) {
          const snappedPt = snapPtToGrid(snap.pt)
          penPtsRef.current.push({ x: snappedPt.x, y: snappedPt.y })
          finishDrawJoin(snap.obj, snap.vi)
          return
        }
      }
      const pts = penPtsRef.current
      // Click the first vertex again (>=3 pts) to close the polygon. Disabled
      // while continuing an existing path (we only ever extend it open).
      if (tool === 'pen' && pts.length > 2 && !penContinueObjRef.current) {
        if (Math.hypot(place.x - pts[0].x, place.y - pts[0].y) < 10) {
          finishPen(true)
          return
        }
      }
      // Click the last-placed vertex again to finish without closing.
      if (pts.length > 0 && Math.hypot(place.x - pts[pts.length - 1].x, place.y - pts[pts.length - 1].y) < 4) {
        finishPen(false)
        return
      }
      pts.push({ x: place.x, y: place.y })
      penCursorRef.current = { x: place.x, y: place.y }
      drawPenSnap(null)
      updatePenPreview()
    } else if (tool === 'line') {
      if (!lineStartRef.current) {
        const s = { x: pt.x, y: pt.y }
        lineStartRef.current = s
        penCursorRef.current = { x: pt.x, y: pt.y }
        setPreviewPath('', `M ${s.x} ${s.y} L ${s.x} ${s.y}`, [s])
      } else {
        const mod = (opt.e as MouseEvent).shiftKey
        const e = applyDrawConstraint('line', null, lineStartRef.current, { x: pt.x, y: pt.y }, mod)
        finishLine(e)
      }
    } else if (tool === 'arc') {
      if (!arcCenterRef.current) {
        const c = { x: pt.x, y: pt.y }
        arcCenterRef.current = c
        penCursorRef.current = { x: pt.x, y: pt.y }
        setPreviewPath('', arcPathD(c, c), [c])
      } else {
        const mod = (opt.e as MouseEvent).shiftKey
        const e = applyDrawConstraint('arc', null, arcCenterRef.current, { x: pt.x, y: pt.y }, mod)
        finishArc(e)
      }
    } else if (tool === 'shape') {
      if (!shapeStartRef.current) {
        const s = { x: pt.x, y: pt.y }
        shapeStartRef.current = s
        penCursorRef.current = { x: pt.x, y: pt.y }
        previewShape(s, s)
      } else {
        const mod = (opt.e as MouseEvent).shiftKey
        const e = applyDrawConstraint('shape', shapeKindRef.current, shapeStartRef.current, { x: pt.x, y: pt.y }, mod)
        finishShape(e)
      }
    } else if (tool === 'text') {
      addText(pt.x, pt.y)
    } else if (tool === 'cut') {
      // Guard the preview-marker removal so it can never push a stray history
      // entry outside the cut's single undo step.
      skipHist.current = true
      clearKnifePreview()
      skipHist.current = false
      performKnifeCut({ x: pt.x, y: pt.y })
    }
  }

  const onDrawMove = (opt: { e: Event }) => {
    const fc = fcRef.current
    if (!fc) return
    // Live rubber-band preview while placing via the Add tool.
    if (pendingAddRef.current && pendingAddRef.current.start) {
      const pa = pendingAddRef.current
      const rawPt = scenePtOf(opt)
      const pt = snapPtToGrid(rawPt)
      updatePendingPreview(pa.kind, pa.start!, pt)
      return
    }
    const tool = toolRef.current
    const rawPt = scenePtOf(opt)
    const gridPt = snapPtToGrid(rawPt)
    const pt = tool === 'pen' || tool === 'curvature' ? rawPt : gridPt
    if (tool === 'pen' || tool === 'curvature') {
      // Not currently drawing a new path → edit anchors of the path under the
      // cursor (show add/delete affordances). Otherwise keep the draw preview.
      if (penPtsRef.current.length === 0) {
        drawPenSnap(null) // not drawing -> never show the draw-snap ring
        if (fc.getActiveObject()) {
          // Only edit anchors of a path the user has actually selected (#652);
          // with nothing selected the pen is a pure drawing tool, so don't show
          // delete/add affordances over an existing (unselected) path.
          penHoverUpdate(pt, fc.getZoom() || 1)
        } else {
          clearPenAnchors()
        }
        // Guides stay live before the first click so the stroke can be *started*
        // on an alignment line, not just continued along one.
        toolGuideSnap(rawPt, fc.getZoom() || 1)
        fc.renderAll()
      } else {
        // While drawing, snap the cursor to the nearest existing anchor so the
        // next vertex lands exactly on it, and show a ring around that anchor.
        const zoom = fc.getZoom() || 1
        const snap = penSnapAnchor(rawPt, zoom)
        // Anchor snapping wins over alignment guides (an exact anchor hit is a
        // stronger intent than "roughly lined up"), so only consult the guides
        // when nothing snapped. Vertices already placed in this stroke are fed
        // in as extra candidates so the next one can line up with them.
        const cur = snap
          ? snap.pt
          : toolGuideSnap(gridPt, zoom, {
              xs: penPtsRef.current.map((v) => v.x),
              ys: penPtsRef.current.map((v) => v.y),
            })
        if (snap) hideToolGuides()
        penCursorRef.current = { x: cur.x, y: cur.y }
        drawPenSnap(snap ? snap.pt : null)
        updatePenPreview()
      }
    } else if (tool === 'line') {
      if (lineStartRef.current) {
        const e = applyDrawConstraint('line', null, lineStartRef.current, pt, (opt.e as MouseEvent).shiftKey)
        penCursorRef.current = e
        setPreviewPath('', `M ${lineStartRef.current.x} ${lineStartRef.current.y} L ${e.x} ${e.y}`, [lineStartRef.current])
      }
    } else if (tool === 'arc') {
      if (arcCenterRef.current) {
        const e = applyDrawConstraint('arc', null, arcCenterRef.current, pt, (opt.e as MouseEvent).shiftKey)
        penCursorRef.current = e
        setPreviewPath('', arcPathD(arcCenterRef.current, e), [arcCenterRef.current])
      }
    } else if (tool === 'shape') {
      if (shapeStartRef.current) {
        const e = applyDrawConstraint('shape', shapeKindRef.current, shapeStartRef.current, pt, (opt.e as MouseEvent).shiftKey)
        penCursorRef.current = e
        previewShape(shapeStartRef.current, e)
      }
    } else if (tool === 'cut') {
      // Live break-anchor: show where the path will split as the cursor hovers.
      showKnifePreview(pt)
    }
  }

  // Execute a knife click: find the path nearest the click point, break it
  // there, replace the original with the piece(s), select the result, and
  // commit history. Closed paths → one open directed piece (start=end coincide);
  // open paths → two independent pieces.
  const performKnifeCut = (S: { x: number; y: number }) => {
    const fc = fcRef.current
    if (!fc) return
    const zoom = fc.getZoom() || 1
    // Pick the path nearest the click and whether to snap to an existing anchor.
    const pick = knifePick(S, zoom)
    if (!pick) return
    const { obj, r, snappedVi } = pick
    // When snapping to an anchor, cut exactly there (no de Casteljau degeneracy);
    // otherwise cut at the computed point along the segment.
    let pieces: string[]
    if (snappedVi >= 0) {
      const vr = knifeBreakAtVertex(obj, snappedVi)
      if (!vr || vr.pieces.length === 0) return
      pieces = vr.pieces
    } else {
      pieces = r.pieces
    }
    // Treat the whole cut as ONE undo step. Remove + add of two pieces would
    // otherwise each fire object:added/removed → onObjChange → pushHist,
    // recording several history entries for a single logical cut. Guard the
    // mutations so the intermediate events don't push history, and record the
    // PRE-cut state ONCE up front (matching the drag convention at ~line 2825:
    // pushHist captures the state to return to, before the mutation). This makes
    // the cut revert with a SINGLE undo press instead of a wasted no-op press.
    // Record where the pre-cut state will sit so we can COLLAPSE any stray
    // history entry an event might push during the cut (defensive — the
    // mutations below are skipHist-guarded, but this guarantees a single step
    // even if event timing ever slips past the guard).
    const myIndex = canvasHist.current.past.length
    pushHist()
    skipHist.current = true
    fc.remove(obj)
    const created: any[] = []
    // An OPEN path yields two pieces (index 0 = original start side, index 1 =
    // original end side); a CLOSED path yields a single opened loop. We must
    // preserve the original's rendering so the cut stays visually in place:
    //   - rect/ellipse carry `__outwardStroke` (stroke drawn fully outside the
    //     geometry); dropping it would shift the visible border by half the
    //     stroke width — looking like the pieces "jumped".
    //   - arrows carry start/end arrowheads; the start side keeps the start
    //     arrowhead, the end side keeps the end arrowhead, and the cut (break)
    //     point gets none.
    const isOpen = pieces.length === 2
    const o: any = obj
    for (let i = 0; i < pieces.length; i++) {
      const d = pieces[i]
      const startPiece = isOpen && i === 0
      const endPiece = isOpen && i === 1
      const opts: Record<string, unknown> = {
        fill: o.fill,
        stroke: o.stroke,
        strokeWidth: o.strokeWidth,
        strokeUniform: o.strokeUniform ?? true,
        strokeDashArray: o.strokeDashArray,
        strokeLineCap: o.strokeLineCap,
        strokeLineJoin: o.strokeLineJoin,
        opacity: o.opacity,
        fillRule: o.fillRule,
        shadow: o.shadow,
        name: 'path',
        __outwardStroke: o.__outwardStroke ?? false,
        objectCaching: o.objectCaching ?? true,
      }
      if (o.arrowType) opts.arrowType = o.arrowType
      if (startPiece) {
        if (o.startArrowSize) opts.startArrowSize = o.startArrowSize
        opts.endArrowSize = 0
      } else if (endPiece) {
        if (o.endArrowSize) opts.endArrowSize = o.endArrowSize
        opts.startArrowSize = 0
      } else {
        // single opened loop: keep both arrowheads if the original had them
        if (o.startArrowSize) opts.startArrowSize = o.startArrowSize
        if (o.endArrowSize) opts.endArrowSize = o.endArrowSize
      }
      const p = addCutPiece(d, opts)
      fc.add(p)
      created.push(p)
    }
    fc.discardActiveObject()
    if (created.length === 1) fc.setActiveObject(created[0])
    else if (created.length > 1) {
      // OPEN path → two pieces: created[0] is the original START side,
      // created[1] is the original END side. Select only the END-side piece;
      // the START-side piece stays on the canvas but is deselected, as
      // requested (cut should keep the selection near the original endpoint).
      fc.setActiveObject(created[created.length - 1])
    }
    clearKnifePreview()
    clearKnifeAnchors()
    // #653: do NOT re-show every anchor after a cut — keep highlights to direct
    // hover only (see showKnifePreview).
    fc.renderAll()
    skipHist.current = false
    // Collapse any history entry pushed during the cut so the whole cut is ONE
    // undo step regardless of event-timing quirks.
    canvasHist.current.past.length = myIndex + 1
    hideToolGuides() // drop any alignment guides shown while cutting (#653)
  }

  const onDrawUp = () => {
    // Knife and click-to-place tools commit on mouse:down; mouse:up is unused.
  }
  // ---- Distribute selected objects by EQUAL GAP (spacing) -----------------
  // Standard "distribute spacing": the first object's near edge and the last
  // object's far edge stay fixed; the gaps between adjacent objects become
  // equal. (Earlier versions spaced the CENTERS evenly, which makes mixed-size
  // objects look unevenly gapped — spacing by gap is the more natural result.)
  const distribute = (axis: 'h' | 'v') => {
    const fc = fcRef.current
    const a = active()
    if (!fc || !a) return
    const objs = a.type === 'activeselection' ? (a as ActiveSelection).getObjects().slice() : [a]
    if (objs.length < 2) return
    // Content-box edges in canvas space (accounts for rotation / scale / skew).
    const edgeOf = (o: FabricObject) => {
      const r = contentBox(o)
      return axis === 'h' ? { start: r.left, size: r.width } : { start: r.top, size: r.height }
    }
    const sorted = objs.slice().sort((x, y) => edgeOf(x).start - edgeOf(y).start)
    const L0 = edgeOf(sorted[0]).start
    const lastBox = contentBox(sorted[sorted.length - 1])
    const Rlast = axis === 'h' ? lastBox.left + lastBox.width : lastBox.top + lastBox.height
    let W = 0
    sorted.forEach((o) => { W += edgeOf(o).size })
    const gap = (Rlast - L0 - W) / (sorted.length - 1)
    // Negative gap => selection can't hold the objects without overlap; bail.
    if (!isFinite(gap) || gap < 0) return
    let cursor = L0
    sorted.forEach((o) => {
      const r = contentBox(o)
      const size = axis === 'h' ? r.width : r.height
      const newStart = cursor
      const dest = axis === 'h'
        ? new Point(newStart + r.width / 2, r.top + r.height / 2)
        : new Point(r.left + r.width / 2, newStart + r.height / 2)
      const target = o.group
        ? util.transformPoint(dest, util.invertTransform(o.group.calcTransformMatrix()))
        : dest
      o.setPositionByOrigin(target, 'center', 'center')
      o.setCoords()
      cursor = newStart + size + gap
    })
    if (a.type === 'activeselection') (a as ActiveSelection).setCoords()
    fc.renderAll()
    pushHist()
    bump()
    scheduleSave()
  }

  // ---- Align selected objects (to each other, or to the artboard) ----------
  const align = (kind: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom') => {
    const fc = fcRef.current
    const a = active()
    if (!fc || !a) return
    const objs = a.type === 'activeselection' ? (a as ActiveSelection).getObjects().slice() : [a]
    if (objs.length === 0) return

    // Resolve the alignment target rectangle from the selection bounds
    // (align relative to the selection, never to the artboard).
    let minL = Infinity, minT = Infinity, maxR = -Infinity, maxB = -Infinity
    objs.forEach((o) => {
      const r = contentBox(o)
      minL = Math.min(minL, r.left)
      minT = Math.min(minT, r.top)
      maxR = Math.max(maxR, r.left + r.width)
      maxB = Math.max(maxB, r.top + r.height)
    })
    const cx = (minL + maxR) / 2
    const cy = (minT + maxB) / 2

    objs.forEach((o) => {
      // Compute everything from contentBox() — it returns the object's
      // stroke-excluded (content) box in canvas space and accounts for
      // rotation, scale & skew, keeping all math in one coordinate system.
      const r = contentBox(o)
      let newL = r.left
      let newT = r.top
      if (kind === 'left') newL = minL
      else if (kind === 'right') newL = maxR - r.width
      else if (kind === 'hcenter') newL = cx - r.width / 2
      else if (kind === 'top') newT = minT
      else if (kind === 'bottom') newT = maxB - r.height
      else if (kind === 'vcenter') newT = cy - r.height / 2

      // Desired centre in CANVAS space.
      const dest = new Point(newL + r.width / 2, newT + r.height / 2)
      // CRITICAL: a child of an ActiveSelection stores left/top in the GROUP's
      // LOCAL coordinate frame, not canvas space. Setting canvas-space coords
      // on it directly makes the object jump. Convert the desired canvas centre
      // into the group's local frame before positioning.
      const target = o.group
        ? util.transformPoint(dest, util.invertTransform(o.group.calcTransformMatrix()))
        : dest
      o.setPositionByOrigin(target, 'center', 'center')
      o.setCoords()
    })
    if (a.type === 'activeselection') (a as ActiveSelection).setCoords()
    fc.renderAll()
    pushHist()
    bump()
    scheduleSave()
  }

  // ---- Flip selected object(s) horizontally / vertically ------------------
  const flip = (axis: 'h' | 'v') => {
    const fc = fcRef.current
    const a = active()
    if (!fc || !a) return
    const objs = a.type === 'activeselection' ? (a as ActiveSelection).getObjects().slice() : [a]
    if (objs.length === 0) return
    objs.forEach((o) => {
      if (axis === 'h') o.set({ flipX: !o.flipX })
      else o.set({ flipY: !o.flipY })
      o.setCoords()
    })
    if (a.type === 'activeselection') (a as ActiveSelection).setCoords()
    fc.renderAll()
    pushHist()
    bump()
    scheduleSave()
  }

  // ---- In-app clipboard (Ctrl/Cmd + C / V / X) ----------------------------
  const copyToClipboard = () => {
    const fc = fcRef.current
    const a = active()
    if (!fc || !a) return
    const objs = a.type === 'activeselection' ? (a as ActiveSelection).getObjects() : [a]
    Promise.all(objs.map((o) => o.clone(['selectable', 'evented', 'name', 'geomBounds']))).then((clones) => {
      clipboardRef.current = clones
      setHasClip(true)
    })
  }
  const pasteClipboard = () => {
    const fc = fcRef.current
    if (!fc || clipboardRef.current.length === 0) return
    Promise.all(clipboardRef.current.map((o) => o.clone(['selectable', 'evented', 'name', 'geomBounds']))).then((clones) => {
      skipHist.current = true
      clones.forEach((c, i) => {
        c.set({ left: (c.left ?? 0) + 24 * (i + 1), top: (c.top ?? 0) + 24 * (i + 1) })
        fc.add(c)
      })
      skipHist.current = false
      if (clones.length === 1) fc.setActiveObject(clones[0])
      else fc.setActiveObject(new ActiveSelection(clones))
      fc.renderAll()
      pushHist()
      bump()
      scheduleSave()
    })
  }
  // Paste above/below the active object's layer (vector-editor "Paste in Front /
  // Paste in Back"). `front` → clones sit just above the selection; `back` →
  // just below it. With no selection, front = top of stack, back = bottom.
  const pasteClipboardAt = (pos: 'front' | 'back') => {
    const fc = fcRef.current
    if (!fc || clipboardRef.current.length === 0) return
    const sel = active()
    Promise.all(clipboardRef.current.map((o) => o.clone(['selectable', 'evented', 'name', 'geomBounds']))).then((clones) => {
      skipHist.current = true
      clones.forEach((c, i) => {
        c.set({ left: (c.left ?? 0) + 24 * (i + 1), top: (c.top ?? 0) + 24 * (i + 1) })
        fc.add(c)
      })
      const objs = fc.getObjects()
      if (sel && objs.includes(sel)) {
        const s = objs.indexOf(sel)
        const target = pos === 'front' ? s + 1 : s
        // Insert in reverse so the first clone ends up nearest the selection.
        ;[...clones].reverse().forEach((c) => fc.moveObjectTo(c, target))
      } else if (pos === 'back') {
        ;[...clones].reverse().forEach((c) => fc.moveObjectTo(c, 0))
      }
      skipHist.current = false
      if (clones.length === 1) fc.setActiveObject(clones[0])
      else fc.setActiveObject(new ActiveSelection(clones))
      fc.renderAll()
      pushHist()
      bump()
      scheduleSave()
    })
  }
  const cutSel = () => {
    copyToClipboard()
    setHasClip(true)
    delSel()
  }
  const selectAll = () => {
    const fc = fcRef.current
    if (!fc) return
    const objs = canvasObjects()
    if (objs.length === 0) return
    fc.setActiveObject(new ActiveSelection(objs))
    fc.renderAll()
    bump()
  }

  const delSel = () => {
    const fc = fcRef.current
    const a = active()
    if (!fc || !a) return
    if (a.type === 'activeselection') (a as ActiveSelection).getObjects().forEach((o) => fc.remove(o))
    else fc.remove(a)
    fc.discardActiveObject()
    fc.renderAll()
  }

  // Global "delete selected" shortcut — App.tsx dispatches this CustomEvent
  // when the user presses X (outside a text field). Mirrors the Delete/
  // Backspace handler: remove the active selection and record it on undo.
  useEffect(() => {
    const doDelete = () => {
      const fc = fcRef.current
      if (!fc || !fc.getActiveObject()) return
      delSel()
      pushHist()
      bump()
      scheduleSave()
    }
    const onDelete = () => {
      const fc = fcRef.current
      if (!fc || !fc.getActiveObject()) return
      if (getUserPrefs().skipDeleteConfirm) {
        doDelete()
        return
      }
      useDeleteConfirmStore.getState().request({
        title: tRef.current('canvas.delete'),
        message: tRef.current('confirm.deleteObjectsBody'),
        onConfirm: doDelete,
      })
    }
    window.addEventListener('ctt:delete-selected', onDelete)
    return () => window.removeEventListener('ctt:delete-selected', onDelete)
  }, [])

  // Focus-aware Select All (Cmd/Ctrl+A) for the Fabric canvas work area:
  // App.tsx dispatches this CustomEvent when the cursor sits over the canvas
  // region. Select every canvas object.
  useEffect(() => {
    const onSelectAll = () => selectAll()
    window.addEventListener('ctt:select-all-canvas', onSelectAll)
    return () => window.removeEventListener('ctt:select-all-canvas', onSelectAll)
  }, [])

  const copySel = () => {
    const fc = fcRef.current
    const a = active()
    if (!fc || !a) return
    a.clone(['selectable', 'evented', 'name', 'geomBounds']).then((c) => {
      c.set({ left: (a.left ?? 0) + 24, top: (a.top ?? 0) + 24 })
      fc.add(c)
      fc.setActiveObject(c)
      fc.renderAll()
    })
  }

  const layer = (dir: 'up' | 'down' | 'top' | 'bottom') => {
    const fc = fcRef.current
    const a = active()
    if (!fc || !a) return
    // If the target lives inside a folder, reorder it *within* that folder's
    // child list — never pull it out onto the canvas top level. This applies
    // to every layer direction (top / bottom / forward / backward) so an
    // object inside a folder always stays in its folder.
    const parent = (a as any).group as
      | (FabricObject & { isFolder?: boolean; _objects?: FabricObject[] })
      | undefined
    if (parent && parent.isFolder && parent._objects) {
      const kids = parent._objects
      const i = kids.indexOf(a as FabricObject)
      if (i === -1) return
      let j = i
      if (dir === 'top') j = kids.length - 1
      else if (dir === 'bottom') j = 0
      else if (dir === 'up') j = Math.min(kids.length - 1, i + 1)
      else j = Math.max(0, i - 1)
      if (j !== i) {
        const item = kids[i]
        kids.splice(i, 1)
        kids.splice(j, 0, item)
      }
      // Invalidate the folder's render cache so children redraw in new order.
      ;(parent as any).dirty = true
      fc.renderAll()
      pushHist()
      bump()
      return
    }
    if (dir === 'up') fc.bringObjectForward(a)
    else if (dir === 'down') fc.sendObjectBackwards(a)
    else if (dir === 'top') fc.bringObjectToFront(a)
    else {
      // "Send to back" must not drop the object below the opaque white page
      // rect (__border) — doing so hides it behind the page. Place it just
      // above the page so it sits at the very bottom of the *content* stack.
      const page = fc.getObjects().find((o) => (o as { name?: string }).name === '__border')
      if (page) fc.moveObjectTo(a, fc.getObjects().indexOf(page as FabricObject) + 1)
      else fc.sendObjectToBack(a)
    }
    fc.renderAll()
    pushHist()
  }

  const groupSel = () => {
    // While isolating a group, grouping a new selection isn't meaningful —
    // exit isolation first so the user returns to the normal canvas.
    if (isoGroupRef.current) { exitIsolation(); return }
    const fc = fcRef.current
    const a = active()
    if (!fc || !a || a.type !== 'activeselection') return
    // Capture the children BEFORE removeAll() — removeAll() returns the
    // selection itself (not the objects), which was the original bug.
    const objs = (a as ActiveSelection).getObjects().slice()
    ;(a as ActiveSelection).removeAll()
    fc.remove(a)
    // Children must be non-interactive so Fabric's _checkTarget never returns
    // them; only the group itself can be selected.
    objs.forEach((o) => o.set({ evented: false }))
    const grp = new Group(objs, { subTargetCheck: false, interactive: true })
    fc.add(grp)
    fc.setActiveObject(grp)
    fc.renderAll()
    pushHist()
  }

  const ungroup = () => {
    const fc = fcRef.current
    const a = active()
    if (!fc || !a || a.type !== 'group') return
    // If the isolated group is being ungrouped, restore the other objects'
    // interactivity first (without discarding, since we're removing it).
    if (isoGroupRef.current === a) {
      isoSavedRef.current.forEach((st, o) => o.set(st))
      isoSavedRef.current.clear()
      isoGroupRef.current = null
      setIsoGroup(null)
    }
    const objs = (a as Group).getObjects().slice()
    ;(a as Group).removeAll()
    fc.remove(a)
    objs.forEach((o) => {
      o.set({ evented: true })
      fc.add(o)
    })
    fc.setActiveObject(new ActiveSelection(objs))
    fc.renderAll()
    pushHist()
  }

  // ---- Object isolation mode (#655) --------------------------------------
  // Double-clicking any object enters "isolation": that object stays fully
  // interactive while every other top-level object is temporarily locked
  // (non-evented, non-selectable) and dimmed so a stray click can't grab it.
  // For a group we additionally enable subTargetCheck so clicks reach its
  // children. Exit by double-clicking empty space, clicking outside the object,
  // pressing Esc, or the Outliner's exit button.
  const [isoGroup, setIsoGroup] = useState<FabricObject | null>(null)
  const isoGroupRef = useRef<FabricObject | null>(null)
  // Saves each non-isolated top-level object's interactivity + opacity so we can
  // restore them exactly on exit. Non-isolated objects are dimmed while an
  // object is isolated so the focused object reads clearly.
  const isoSavedRef = useRef<
    Map<FabricObject, { selectable: boolean; evented: boolean; opacity: number }>
  >(new Map())
  const ISO_DIM_OPACITY = 0.25

  // Returns a group's children, or [] for any non-group object. Keeps all the
  // isolation helpers group-safe now that isoGroupRef holds a plain FabricObject.
  const getGroupObjects = (o: FabricObject): FabricObject[] =>
    o.type === 'group' ? (o as unknown as Group).getObjects() : []

  // Folders are individually-selectable containers (subTargetCheck: true) so a
  // click on one child selects only that child. This guarantees every folder —
  // including ones saved before this behaviour existed — ends up with the
  // correct flag after a load. Regular groups are left untouched (subTargetCheck
  // false → they select as a unit).
  const ensureFolderSubTarget = (fc: FabricCanvas) => {
    const walk = (objs: FabricObject[]) => {
      for (const o of objs) {
        if ((o as unknown as { isFolder?: boolean }).isFolder && o.type === 'group') {
          o.set({ subTargetCheck: true })
        }
        const kids = (o as unknown as { _objects?: FabricObject[] })._objects
        if (kids && kids.length) walk(kids)
      }
    }
    walk(fc.getObjects())
  }

  const exitIsolation = () => {
    const fc = fcRef.current
    const grp = isoGroupRef.current
    if (!fc || !grp) {
      isoGroupRef.current = null
      setIsoGroup(null)
      isoSavedRef.current.clear()
      return
    }
    // Group-specific teardown only; single objects never had these set.
    if (grp.type === 'group') {
      // A folder is an individually-selectable container (subTargetCheck:
      // true) — only reset a *regular* group back to false, never a folder.
      if (!(grp as unknown as { isFolder?: boolean }).isFolder) {
        grp.set({ subTargetCheck: false })
      }
      getGroupObjects(grp).forEach((c) => c.set({ evented: false }))
    }
    // Restore the interactivity we temporarily disabled on other objects.
    isoSavedRef.current.forEach((st, o) => o.set(st))
    isoSavedRef.current.clear()
    isoGroupRef.current = null
    setIsoGroup(null)
    fc.discardActiveObject()
    fc.requestRenderAll()
    bump()
    pushHist()
  }

  const enterIsolation = (obj: FabricObject) => {
    const fc = fcRef.current
    if (!fc) return
    // Already isolating this exact object — no-op (also avoids re-saving the
    // already-dimmed state of the other objects).
    if (isoGroupRef.current === obj) return
    // If already inside a different object, leave it first so the lock states
    // don't stack inconsistently.
    if (isoGroupRef.current && isoGroupRef.current !== obj) exitIsolation()
    const saved = new Map<FabricObject, { selectable: boolean; evented: boolean; opacity: number }>()
    fc.getObjects().forEach((o) => {
      if (o === obj) return
      saved.set(o, {
        selectable: !!o.selectable,
        evented: !!o.evented,
        opacity: typeof o.opacity === 'number' ? o.opacity : 1,
      })
      // Lock interaction AND dim so the isolated object stands out visually.
      o.set({ selectable: false, evented: false, opacity: ISO_DIM_OPACITY })
    })
    isoSavedRef.current = saved
    // For a group, let clicks reach the individual children while isolated.
    if (obj.type === 'group') {
      obj.set({ subTargetCheck: true })
      getGroupObjects(obj).forEach((c) => c.set({ evented: true }))
    }
    isoGroupRef.current = obj
    setIsoGroup(obj)
    fc.setActiveObject(obj)
    fc.requestRenderAll()
    bump()
  }

  // Crop a Fabric-generated SVG's root <svg> to the publication page rect so the
  // exported vector matches the chosen journal size (not the whole canvas
  // element, which includes the surrounding margin).
  // Crop the Fabric-generated SVG's root <svg> to the publication page rect so
  // the exported vector matches the chosen journal size (not the whole canvas
  // element, which includes the surrounding margin M).
  const clipSvgToPage = (svg: string): string => {
    const w = pageWpxRef.current
    const h = pageHpxRef.current
    return svg.replace(/<svg([^>]*)>/, (_m, attrs: string) => {
      const next = attrs
        .replace(/width="[^"]*"/, `width="${w}"`)
        .replace(/height="[^"]*"/, `height="${h}"`)
        .replace(/viewBox="[^"]*"/, `viewBox="${M} ${M} ${w} ${h}"`)
      return `<svg${next}>`
    })
  }

  // Publication-grade vector export. The Canvas is the composite figure
  // surface, so SVG/PDF/EPS/PNG/TIFF all flow from the same fabric.toSVG()
  // source, cropped to the publication page rect and rasterized at `dpi`
  // (routed through the Python sidecar when available).
  // Build the publication-grade figure SVG (grid/linked/border hidden, cropped
  // to the page rect). Shared by the vector export and the PowerPoint exporter.
  const buildFigureSvg = (): string | null => {
    const fc = fcRef.current
    if (!fc) return null
    // The grid is a layout guide, never part of the exported figure.
    const grid = fc.getObjects().find((o) => (o as { name?: string }).name === '__grid')
    if (grid) grid.visible = false
    // Linked figures carry a dashed blue outline marker; it is an editor-only
    // affordance and must not appear in the exported figure.
    const linked = (fc.getObjects() as LinkedImage[]).filter((o) => o.linked)
    const saved = linked.map((o) => ({
      o,
      stroke: o.stroke,
      strokeWidth: o.strokeWidth,
      strokeDashArray: o.strokeDashArray,
    }))
    linked.forEach((o) => o.set({ stroke: '', strokeWidth: 0, strokeDashArray: undefined }))
    // Page background: the editor's gray workspace must never reach the export,
    // and when transparent export is on the page colour is dropped too.
    const prevBg = fc.backgroundColor
    const border = fc.getObjects().find((o) => (o as { name?: string }).name === '__border')
    const prevBorderVisible = border?.visible
    fc.backgroundColor = ''
    if (pageTransparentRef.current && border) border.visible = false
    const svg = clipSvgToPage(fc.toSVG())
    // Restore live editor state.
    fc.backgroundColor = prevBg
    if (border && prevBorderVisible !== undefined) border.visible = prevBorderVisible
    if (grid) grid.visible = true
    saved.forEach((s) => s.o.set({ stroke: s.stroke, strokeWidth: s.strokeWidth, strokeDashArray: s.strokeDashArray }))
    fc.renderAll()
    return svg
  }

  const exportVec = (format: VectorFormat, dpi = exportDpi) => {
    const svg = buildFigureSvg()
    if (!svg) return
    void exportVector(svg, `figure_${docId.slice(-4)}`, format, { dpi })
  }

  // Drop the current canvas figure (rasterised to a high-res PNG) into the
  // active slide of the running PowerPoint.
  const exportFigurePptx = async () => {
    const svg = buildFigureSvg()
    if (!svg) return
    const png = await svgToPngDataUrl(svg, 3)
    if (!png) { useCanvasExportStore.getState().notify('Canvas is empty'); return }
    await insertIntoPowerPoint(png)
  }

  // Drop the current canvas figure into an Articler doc. The helper takes the
  // raw SVG and rasterises it itself (3x PNG, same as the PPT path).
  const exportFigureArticler = () => {
    const svg = buildFigureSvg()
    if (!svg) { useArticlerExportStore.getState().notify('Canvas is empty'); return }
    void requestArticlerInsert(svg, docId)
  }

  // Quick PNG export (Cmd/Ctrl+E) — same publication-grade pipeline at the
  // chosen DPI.
  const exportPNG = () => exportVec('png', exportDpi)

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Isolation mode (#655): Esc exits and restores all locked objects.
    if (e.key === 'Escape' && isoGroupRef.current) {
      e.preventDefault()
      exitIsolation()
      return
    }
    if (e.key === 'Escape') {
      // Drawing tools consume Escape to finish/cancel a draft.
      if (toolRef.current === 'pen' || toolRef.current === 'curvature') {
        if (penPtsRef.current.length >= 2) finishPen(false)
        else {
          cancelDraft()
          applyTool('select')
        }
        return
      }
      if (toolRef.current === 'line' || toolRef.current === 'arc' || toolRef.current === 'shape') {
        cancelDraft()
        applyTool('select')
        return
      }
      closeMenu()
      closeOutlinerMenu()
      closeMoveMenu()
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'e' && !e.shiftKey && !e.altKey) {
      // Cmd/Ctrl+E is contextual: with a text object selected it means "centre
      // the text" — handled by the main keydown listener, so we must NOT export
      // here. Without text it keeps its original meaning: export the canvas.
      if (!selectionHasText()) {
        e.preventDefault()
        exportPNG()
      }
      return
    }
    if ((e.key === 'Enter') && (toolRef.current === 'pen' || toolRef.current === 'curvature')) {
      e.preventDefault()
      finishPen(false)
      return
    }
    // Never hijack keys typed into a form field (number/color/text/select),
    // so editing properties can't accidentally move/delete the canvas objects.
    const tag = (e.target as HTMLElement)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return

    const fc = fcRef.current
    const mod = e.ctrlKey || e.metaKey

    // ---- Outliner rename / batch rename ----
    // F2: rename the selected Outliner object (or, if none, the canvas-active
    // object). Ctrl/Cmd+F2 (or F2 with 2+ Outliner rows selected) opens the
    // batch-rename dialog. Reads selection through refs because `onKey` is
    // registered once and closes over the first-render scope.
    if (e.key === 'F2') {
      e.preventDefault()
      const sel2 = outlinerSelRef.current
      if (sel2.length >= 2 || (mod && sel2.length >= 1)) {
        openBatchRename()
      } else if (sel2.length === 1) {
        const di = findDisplayedIndex(sel2[0].obj)
        if (di >= 0) setEditObj({ idx: di, val: objLabel(sel2[0].obj) })
      } else {
        const ao = active()
        if (ao) {
          const di = findDisplayedIndex(ao)
          if (di >= 0) setEditObj({ idx: di, val: objLabel(ao) })
        }
      }
      return
    }

    // Tool-switch shortcuts (vector-editor-style, no modifier). Guarded by
    // !mod AND !shift so Cmd/Ctrl+C (copy) / Cmd/Ctrl+A (select all) are not
    // hijacked, AND Shift+A (the Add menu, handled by the other listener) does
    // not also switch to the direct-select tool here. Also skipped while the
    // Add menu is open so its shortcut letters (a/p/c among R/E/A/P/S/L/C/T)
    // drop primitives instead of switching tools.
    if (!mod && !e.shiftKey && !addMenuOpenRef.current) {
      const k0 = e.key.toLowerCase()
      if (k0 === 'v') {
        applyTool('select')
        return
      }
      if (k0 === 'a') {
        applyTool('direct')
        return
      }
      if (k0 === 'p') {
        applyTool('pen')
        return
      }
      if (k0 === 'c') {
        applyTool('curvature')
        return
      }
      // Plain M: open the same move-target submenu as the right-click "Move"
      // (works for an object selected either on the canvas or in the Outliner).
      if (k0 === 'm') {
        const ao = active()
        if (ao) {
          closeOutlinerMenu()
          closeMoveMenu()
          setMoveMenu({ x: mouseClientRef.current.x, y: mouseClientRef.current.y, source: ao })
          e.preventDefault()
        }
        return
      }
    }

    // Modifier shortcuts (vector-editor-style). Undo/Redo is intentionally
    // routed by the global dispatcher (focus-based), so we leave Z/Y alone.
    if (mod) {
      // Text-style shortcuts (Cmd/Ctrl+B = bold, Cmd/Ctrl+I = italic,
      // Cmd/Ctrl+U = underline) are handled by the separate capture-phase
      // listener (onTextStyleKey) so they also work WHILE EDITING text — Fabric
      // stops keydown propagation during IText editing, so this bubble-phase
      // handler never sees them then. That listener scopes them to rich-text
      // objects, so for non-text selections Cmd+B etc. still fall through to
      // their usual bindings (e.g. paste-in-back).
      const k = e.key.toLowerCase()
      if (k === 'c' && !e.shiftKey) {
        e.preventDefault()
        copyToClipboard()
      } else if (k === 'x') {
        e.preventDefault()
        cutSel()
      } else if (k === 'v') {
        e.preventDefault()
        pasteClipboard()
      } else if (k === 'f' && !e.shiftKey) {
        // Paste in FRONT of the active object (one layer up).
        e.preventDefault()
        pasteClipboardAt('front')
      } else if (k === 'b' && !e.shiftKey) {
        // Paste in BACK of the active object (one layer down). Guarded so
        // Cmd/Ctrl+Shift+B still means "bottom align".
        e.preventDefault()
        pasteClipboardAt('back')
      } else if (k === 'a') {
        e.preventDefault()
        selectAll()
      } else if (k === 'g') {
        e.preventDefault()
        if (e.shiftKey) ungroup()
        else groupSel()
      } else if (k === 'j') {
        // Ctrl/Cmd+J:
        //  - direct-select mode with exactly 2 vertices selected -> join those
        //    anchors (endpoint-only; mid-path points are ignored, no-op).
        //  - otherwise (non-direct) -> join two selected open paths into one.
        e.preventDefault()
        if (toolRef.current === 'direct' && selectedAnchorsRef.current.size >= 2) {
          joinSelectedAnchors()
        } else {
          joinTwoSelectedPaths()
        }
      } else if (k === ']') {
        e.preventDefault()
        layer(e.shiftKey ? 'top' : 'up')
      } else if (k === '[') {
        e.preventDefault()
        layer(e.shiftKey ? 'bottom' : 'down')
      } else if (k === '=' || k === '+') {
        // Zoom in (vector-editor convention: Cmd/Ctrl + =)
        e.preventDefault()
        zoomAt(1.1)
      } else if (k === '-') {
        // Zoom out (vector-editor convention: Cmd/Ctrl + -)
        e.preventDefault()
        zoomAt(1 / 1.1)
      } else if (k === '0') {
        // Reset zoom to 100% (vector-editor convention: Cmd/Ctrl + 0)
        e.preventDefault()
        const fc = fcRef.current
        if (fc) {
          fc.setZoom(1)
          setZoomPct(100)
          fc.renderAll()
        }
      }
      return
    }

    // Delete / Backspace removes the current selection.
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      e.stopPropagation()
      delSel()
      return
    }

    // Arrow-key nudge (Shift = 10× the configured step).
    if (e.key.startsWith('Arrow')) {
      const a = active()
      if (!a || !fc) return
      e.preventDefault()
      const step = arrowStepRef.current * (e.shiftKey ? 10 : 1)
      if (e.key === 'ArrowLeft') a.set({ left: (a.left ?? 0) - step })
      else if (e.key === 'ArrowRight') a.set({ left: (a.left ?? 0) + step })
      else if (e.key === 'ArrowUp') a.set({ top: (a.top ?? 0) - step })
      else if (e.key === 'ArrowDown') a.set({ top: (a.top ?? 0) + step })
      a.setCoords()
      fc.renderAll()
      pushHist()
      bump()
      scheduleSave()
      return
    }
  }

  // ---- Side-panel helpers (read/write the live Fabric object) --------------
  const objLabel = (o: FabricObject): string => {
    const label = (o as { name?: string }).name
    if (label && label !== '__border') return label
    if ((o as { name?: string }).name === 'latex') return 'LaTeX'
    if (o.type === 'image') return t('canvas.objImage')
    if (o.type === 'i-text' || o.type === 'text') return t('canvas.objText')
    if (o.type === 'group') {
      const n = (o as Group).getObjects?.().length ?? 0
      return t('canvas.objGroup').replace('{n}', String(n))
    }
    if (o.type === 'rect' || (o as { name?: string }).name === 'rect') return t('canvas.objRectangle')
    if (o.type === 'polygon') return t('canvas.objPolygon')
    if (o.type === 'line') return t('canvas.objLine')
    return o.type ?? t('canvas.objObject')
  }
  // True for the non-user chrome objects (page border + smart-guide lines).
  const isChrome = (o: FabricObject): boolean => {
    const n = (o as { name?: string }).name
    // Any object whose name starts with `__` is a non-content overlay (page
    // border, smart guides, pen/line/arc draft, knife snap markers, anchor
    // dots, grid, page meta). Treat ALL of them as chrome so hover/preview
    // churn never enters the undo history or triggers a save. Note: the knife
    // snap marker (`__knife-anchor`) and its pooled dots (`__knife-anchor-dot`)
    // are created/destroyed on every mouse:move in cut mode; if they were
    // missed here they would push a history entry per hover transition, making
    // undo require many presses.
    if (typeof n === 'string' && n.startsWith('__')) return true
    return n === '__border' || n === '__guide' || n === '__ph' || n === '__pen' || n === '__pen-aim' || n === '__pen-dot' || n === '__pageMeta' || n === '__grid'
  }
  const canvasObjects = (): FabricObject[] =>
    (fcRef.current?.getObjects() ?? []).filter((o) => !isChrome(o))

  // ---- Linkage actions -----------------------------------------------------
  /** Open the source viewer (Sketcher / Moleculer / Graph) behind a linked object. */
  const openSourceDoc = (o: LinkedImage) => {
    if (!o.sourceDocId) return
    const doc = useProjectStore.getState().docs[o.sourceDocId]
    if (doc) useWorkspaceStore.getState().openDoc(doc)
  }

  /** Re-render a linked object from its current source document. */
  const refreshLinkedNow = async (o: LinkedImage) => {
    if (!o.sourceDocId) return
    const doc = useProjectStore.getState().docs[o.sourceDocId]
    if (!doc) return
    if (o.sourceType === 'sketcher') {
      if (!doc.structure) return
      await refreshSketchRef.current?.(o, doc.structure)
    } else if (o.sourceType === 'moleculer') {
      // Ask a (still-alive) Moleculer viewer to recapture and push the thumb.
      moleculerLinkBus.requestRecapture(o.sourceDocId)
    } else if (o.sourceType === 'graph') {
      graphRefreshRef.current?.()
    } else if (o.sourceType === 'flow') {
      // Re-rendering a linked flow requires the editor; just re-open the
      // source so the user can re-export the latest SVG into this canvas.
      openSourceDoc(o)
    }
  }

  /** Break the link: the object becomes a plain static image (keeps its pixels). */
  const unlinkObj = (o: LinkedImage) => {
    const fc = fcRef.current
    if (!fc) return
    o.linked = false
    o.sourceDocId = undefined
    o.sourceType = undefined
    o.noteChunkId = undefined
    o.set({ stroke: '', strokeWidth: 0, strokeDashArray: undefined })
    fc.renderAll()
    pushHist()
    bump()
    scheduleSave()
  }

  /**
   * Convert a linked Sketcher figure into a standalone, editable vector object
   * on the canvas. The exported figure is already a Fabric Group of vector
   * paths/text (see `addSvg`); we (1) break the link to the source Sketcher doc
   * so it no longer re-renders when the source changes, and (2) ungroup it into
   * individual editable vector objects (atoms / bonds / labels) so they can be
   * moved, recoloured or deleted independently. After conversion the canvas and
   * Sketcher are fully disconnected.
   */
  const convertToVector = (o: LinkedImage) => {
    const fc = fcRef.current
    if (!fc) return
    // 1) Break the link to the source doc (no more live re-render / jump-back).
    o.linked = false
    o.sourceDocId = undefined
    o.sourceType = undefined
    o.noteChunkId = undefined
    o.set({ stroke: '', strokeWidth: 0, strokeDashArray: undefined })
    // 2) Ungroup the vector Group into individually editable objects (no-op for
    //    a rasterised image — which a Sketcher export never is, but be safe).
    const grp = o as unknown as Group
    if (o.type === 'group' || o instanceof Group) {
      const objs = grp.getObjects().slice()
      grp.removeAll()
      fc.remove(o)
      objs.forEach((c) => {
        c.set({ evented: true })
        fc.add(c)
      })
      fc.setActiveObject(new ActiveSelection(objs))
    }
    fc.renderAll()
    pushHist()
    bump()
    scheduleSave()
  }

  // ---- Zoom (vector-editor-style: wheel / keyboard / buttons) ----------------
  const clampZoom = (z: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z))
  const zoomAt = (factor: number, pt?: Point, store = true) => {
    const fc = fcRef.current
    if (!fc) return
    const next = clampZoom(fc.getZoom() * factor)
    if (pt) fc.zoomToPoint(pt, next)
    else fc.setZoom(next)
    if (store) setZoomPct(Math.round(next * 100))
    fc.renderAll()
  }
  // Zoom toward the centre of the current viewport (buttons / shortcuts that
  // don't have a cursor anchor, e.g. the toolbar +/- , reset to 100%).
  const zoomAtCenter = (factor: number) => {
    const fc = fcRef.current
    if (!fc) return
    zoomAt(factor, new Point(fc.getWidth() / 2, fc.getHeight() / 2))
  }
  const resetZoom = () => {
    const fc = fcRef.current
    if (!fc) return
    fc.setZoom(1)
    setZoomPct(100)
    fc.renderAll()
  }
  // "Go to coordinate": align the viewport's TOP-LEFT corner to a page-space
  // point (px, py), where page space is relative to the top-left corner of the
  // white page (world = page + M). i.e. the world coord (wx, wy) lands exactly
  // at screen (0, 0). Keeps the current zoom.
  const goToCoordinate = (px: number, py: number) => {
    const fc = fcRef.current
    if (!fc) return
    const z = fc.getZoom()
    const wx = px + M
    const wy = py + M
    const vpt = [...(fc.viewportTransform ?? [z, 0, 0, z, 0, 0])] as [number, number, number, number, number, number]
    vpt[4] = -wx * z
    vpt[5] = -wy * z
    fc.setViewportTransform(vpt as [number, number, number, number, number, number])
    fc.renderAll()
    useWorkspaceStore.getState().setViewport(docId, [...vpt])
    scheduleSave()
  }
  // Fit all content into the current viewport (Cmd/Ctrl + 0-style,
  // "fit in window" alternative). Computes a bounding box over real objects.
  const fitToContent = () => {
    const fc = fcRef.current
    if (!fc) return
    const objs = canvasObjects()
    if (objs.length === 0) {
      resetZoom()
      return
    }
    const rb = objs.reduce(
      (acc, o) => {
        const r = o.getBoundingRect()
        return {
          left: Math.min(acc.left, r.left),
          top: Math.min(acc.top, r.top),
          right: Math.max(acc.right, r.left + r.width),
          bottom: Math.max(acc.bottom, r.top + r.height),
        }
      },
      { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
    )
    const bw = Math.max(1, rb.right - rb.left)
    const bh = Math.max(1, rb.bottom - rb.top)
    const z = clampZoom(Math.min((fc.getWidth() * 0.9) / bw, (fc.getHeight() * 0.9) / bh))
    fc.setZoom(z)
    setZoomPct(Math.round(z * 100))
    fc.renderAll()
  }

  const selectObj = (o: FabricObject) => {
    const fc = fcRef.current
    if (!fc) return
    // Commit any in-progress Properties edit BEFORE changing the selection.
    const ae = document.activeElement as HTMLElement | null
    if (ae && ae.tagName === 'INPUT') {
      ae.blur()
    }
    // Isolation mode (#655): only the isolated group (or its children) may be
    // selected while isolated. Clicking another object's layer row in the
    // Outliner must NOT select it — keep the isolated group active instead.
    if (isoGroupRef.current) {
      const g = isoGroupRef.current
      const belongs = o === g || getGroupObjects(g).includes(o as FabricObject)
      if (!belongs) return
    }
    fc.setActiveObject(o)
    fc.renderAll()
    bump()
  }
  const toggleVis = (o: FabricObject) => {
    o.visible = !o.visible
    fcRef.current?.renderAll()
    bump()
    scheduleSave()
  }
  const toggleLock = (o: FabricObject) => {
    o.selectable = !o.selectable
    o.evented = o.selectable
    fcRef.current?.renderAll()
    bump()
    scheduleSave()
  }
  const removeObj = (o: FabricObject) => {
    const fc = fcRef.current
    if (!fc) return
    fc.remove(o)
    if (fc.getActiveObject() === o) fc.discardActiveObject()
    fc.renderAll()
  }
  const renameObj = (o: FabricObject, val: string) => {
    o.set('name', val)
    fcRef.current?.renderAll()
    bump()
    scheduleSave()
  }
  const setProp = (prop: string, val: unknown) => {
    const fc = fcRef.current
    const o = fc?.getActiveObject()
    if (!fc || !o) return
    // When several objects are selected (an ActiveSelection), apply the same
    // property to EVERY member so the Properties panel edits the whole group
    // at once. This is what powers the multi-select aggregated properties.
    const targets =
      o.type === 'activeselection' ? ((o as ActiveSelection).getObjects() as FabricObject[]) : [o]
    const isArrowish =
      prop === 'arrowType' || prop === 'startArrowSize' || prop === 'endArrowSize'
    for (const tgt of targets) {
      // Arrow custom props don't auto-invalidate the cache; disable caching so
      // the heads re-render live when toggled / re-typed / resized.
      if (isArrowish) (tgt as any).objectCaching = false
      if (prop === 'angle') {
        // Rotate about the active 9-grid reference point (so picking the
        // top-left cell rotates around the top-left corner, etc.). Fabric only
        // ever rotates around an object's centre, so we translate the object
        // afterwards to keep the chosen pivot fixed in world space.
        rotateAroundRef(tgt as any, val as number)
      } else {
        tgt.set(prop as keyof FabricObject, val as never)
        tgt.setCoords()
      }
      // Text alignment changes how every line is laid out inside the text box.
      // Fabric caches the measured lines, so force a re-layout — otherwise the
      // new alignment would not appear until the text is edited again (and a
      // single-line IText, whose box hugs the glyphs, would never show it).
      if (prop === 'textAlign' && typeof (tgt as any).initDimensions === 'function') {
        ;(tgt as any).initDimensions()
      }
      // Custom (non-Fabric) props like arrowType/startArrow/endArrow do
      // not invalidate the object cache automatically; force a redraw so panel
      // changes show up live even when objectCaching is on.
      ;(tgt as any).dirty = true
    }
    // Persist drawing style so new objects reuse the last fill / stroke / font.
    rememberStyle(prop, val)
    fc.renderAll()
    // Reposition vertex handles when editing path vertices
    if (editPathObjRef.current) positionHandles(editPathObjRef.current)
    bump()
    scheduleSave()
  }
  // True when the current selection contains a text object (or a multi-select
  // with at least one). Gates the Cmd/Ctrl+L/E/R text-alignment shortcuts so
  // they never shadow the bindings a text-free selection relies on
  // (Cmd/Ctrl+E = export PNG, Cmd/Ctrl+R = reload).
  const selectionHasText = () => {
    const o = fcRef.current?.getActiveObject() as unknown as {
      type?: string
      getObjects?: () => Array<{ type?: string }>
    } | null
    if (!o) return false
    const isTextObj = (x?: { type?: string }) =>
      !!x && (x.type === 'i-text' || x.type === 'text' || x.type === 'textbox')
    if (isTextObj(o)) return true
    if (o.type === 'activeselection') return (o.getObjects?.() ?? []).some(isTextObj)
    return false
  }

  // Rotate `obj` to `newAngle`, pivoting around the active 9-grid reference
  // point in world space. Fabric always spins an object about its own centre,
  // so after setting the angle we shift the object so the pivot lands back on
  // its original world position. `refPoint=mc` (centre) is a no-op shift,
  // identical to the default behaviour.
  const rotateAroundRef = (obj: any, newAngle: number) => {
    const c = obj.getCenterPoint() // world centre; rotation about centre leaves this fixed
    // Pivot = the active 9-grid reference point in WORLD space, rotation-aware
    // (so "top-left" pivots around the actual rotated top-left corner).
    const pivot = refWorldXY(obj, refPointRef.current)
    const oldAngle = (obj.angle ?? 0) as number
    const dx = pivot.x - c.x
    const dy = pivot.y - c.y
    obj.set({ angle: newAngle })
    const rad = ((newAngle - oldAngle) * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    // Where the pivot ends up after spinning about the centre: c + R(Δθ)·(pivot−c)
    const px2 = c.x + (dx * cos - dy * sin)
    const py2 = c.y + (dx * sin + dy * cos)
    // Translate the object so the pivot returns to its original world spot.
    const newCx = c.x + (pivot.x - px2)
    const newCy = c.y + (pivot.y - py2)
    obj.setPositionByOrigin(new Point(newCx, newCy), 'center', 'center')
    obj.setCoords()
  }
  // ---- Rich-text formatting for IText / Text objects --------------------
  // Toggle bold / italic / bold+italic / underline / superscript / subscript on
  // either the active text selection (while editing) or the whole object.
  type TextFormatKind =
    | 'bold' | 'italic' | 'underline' | 'superscript' | 'subscript'

  const isRichText = (o: any): boolean =>
    !!o && (o.type === 'i-text' || o.type === 'text')

  // Decide the target character range and whether we have a real selection.
  const textRange = (o: any): { start: number; end: number; hasRange: boolean } => {
    const editing = !!o.isEditing
    const len = o.text ? o.text.length : 0
    if (editing && o.selectionEnd > o.selectionStart) {
      // Explicit selection → only the selected run.
      return { start: o.selectionStart, end: o.selectionEnd, hasRange: true }
    }
    if (!editing) {
      // Whole object (selected, not being edited).
      return { start: 0, end: len, hasRange: true }
    }
    // Editing with only a caret (no selection): style from the caret ONWARD.
    // This is the word-processor behaviour — pressing Ctrl+B at a caret makes
    // the SUBSEQUENT text bold and leaves the text BEFORE the caret untouched.
    // Fabric gives newly typed characters the style of the char at the caret
    // position (getSelectionStyles(_selectionStart, +1)), so ranging to the end
    // also makes the next typed characters inherit the new style. An empty
    // object has nothing to range, so fall back to the object-level property.
    if (len === 0) return { start: 0, end: 0, hasRange: false }
    return { start: o.selectionStart, end: len, hasRange: true }
  }

  // Toggle the single attribute for `kind` inside `pending` (a style object),
  // using `ref` (the current reference style at the caret) as the basis. Only
  // the changed attribute is written, so any other pending attributes survive.
  const applyToggleToStyle = (
    pending: Record<string, unknown>,
    kind: TextFormatKind,
    ref: any,
    o: any,
  ) => {
    const base = (o.fontSize ?? 28) as number
    if (kind === 'bold') {
      const w = ref.fontWeight ?? o.fontWeight
      const on = w === 'bold' || w === 700 || w === '700'
      pending.fontWeight = on ? 'normal' : 'bold'
    } else if (kind === 'italic') {
      const s = ref.fontStyle ?? o.fontStyle
      const on = s === 'italic' || s === 'oblique'
      pending.fontStyle = on ? 'normal' : 'italic'
    } else if (kind === 'underline') {
      const u = ref.underline ?? false
      pending.underline = !u
    } else if (kind === 'superscript') {
      const dy = (ref.deltaY ?? o.deltaY ?? 0) as number
      if (dy < -1) { pending.fontSize = base; pending.deltaY = 0 } // toggle off
      else { pending.fontSize = Math.round(base * 0.6); pending.deltaY = dy + base * -0.35 }
    } else if (kind === 'subscript') {
      const dy = (ref.deltaY ?? o.deltaY ?? 0) as number
      if (dy > 1) { pending.fontSize = base; pending.deltaY = 0 } // toggle off
      else { pending.fontSize = Math.round(base * 0.6); pending.deltaY = dy + base * 0.11 }
    }
  }

  const applyTextFormat = (kind: TextFormatKind) => {
    const fc = fcRef.current
    const o = fc?.getActiveObject() as any
    if (!fc || !isRichText(o)) return
    const editing = !!o.isEditing
    const hasSelection = editing && o.selectionEnd > o.selectionStart

    // --- Collapsed caret while editing → PENDING typing style -------------
    // Pressing the shortcut toggles the style that NEWLY TYPED characters will
    // receive. Existing text before AND after the caret is left untouched — we
    // never call setSelectionStyles here, we only record the intent on the
    // object (consumed by the patched insertNewStyleBlock on the next input).
    if (editing && !hasSelection) {
      const caret = o.selectionStart
      const cs = (o.getSelectionStyles(caret, 1)[0] || {}) as any
      const hasPending = !!o._pendingTextStyle
      // Base the toggle on the active pending state (if any), otherwise on the
      // char at the caret, so repeated presses flip the input mode cleanly.
      const ref = hasPending ? o._pendingTextStyle : cs
      const pending: Record<string, unknown> = hasPending ? { ...o._pendingTextStyle } : {}
      applyToggleToStyle(pending, kind, ref, o)
      o._pendingTextStyle = pending
      o.dirty = true
      fc.renderAll()
      bump()
      // No text actually changed yet, so do NOT scheduleSave.
      return
    }

    // --- Everything else keeps the original range / object-level behaviour -
    const { start, end, hasRange } = textRange(o)
    const base = (o.fontSize ?? 28) as number

    const applyStyle = (style: Record<string, unknown>) => {
      if (hasRange) o.setSelectionStyles(style, start, end)
      else for (const [k, v] of Object.entries(style)) o.set(k, v)
    }

    if (kind === 'bold' || kind === 'italic' || kind === 'underline') {
      const cs = (start < end ? (o.getSelectionStyles(start, 1)[0] || {}) : {}) as any
      if (kind === 'bold') {
        const w = cs.fontWeight ?? o.fontWeight
        const on = w === 'bold' || w === 700 || w === '700'
        const s = cs.fontStyle ?? o.fontStyle
        applyStyle({
          fontWeight: on ? 'normal' : 'bold',
          fontStyle: s ?? 'normal',
        })
      } else if (kind === 'italic') {
        const s = cs.fontStyle ?? o.fontStyle
        const on = s === 'italic' || s === 'oblique'
        applyStyle({ fontStyle: on ? 'normal' : 'italic' })
      } else {
        // underline
        const u = cs.underline ?? o.underline
        applyStyle({ underline: !u })
      }
    } else {
      // superscript / subscript: scale font + shift baseline (Fabric schema:
      // size 0.6, baseline -0.35 super / +0.11 sub). Clicking again reverts.
      const cs = (start < end ? (o.getSelectionStyles(start, 1)[0] || {}) : {}) as any
      const curDelta = (cs.deltaY ?? o.deltaY ?? 0) as number
      if (kind === 'superscript') {
        if (curDelta < -1) {
          applyStyle({ fontSize: base, deltaY: 0 }) // toggle off
        } else {
          applyStyle({ fontSize: Math.round(base * 0.6), deltaY: curDelta + base * -0.35 })
        }
      } else {
        if (curDelta > 1) {
          applyStyle({ fontSize: base, deltaY: 0 }) // toggle off
        } else {
          applyStyle({ fontSize: Math.round(base * 0.6), deltaY: curDelta + base * 0.11 })
        }
      }
    }
    o.dirty = true
    if (o.isEditing) { try { (o as any).initDimensions() } catch { /* noop */ } }
    fc.renderAll()
    bump()
    scheduleSave()
  }

  // Always-current handle to applyTextFormat so the capture-phase keydown
  // listener (registered once, outside React's render cycle) calls the latest
  // closure rather than a stale mount-time one.
  const applyTextFormatRef = useRef<(kind: any) => void>(() => {})
  applyTextFormatRef.current = applyTextFormat

  const textFormatState = (o: any) => {
    const off = { bold: false, italic: false, underline: false, superscript: false, subscript: false }
    if (!isRichText(o)) return off
    const editing = !!o.isEditing
    const hasSelection = editing && o.selectionEnd > o.selectionStart

    // Collapsed caret with an active pending typing style → reflect it as the
    // toolbar "ghost" so the user sees the input mode they are currently in.
    if (editing && !hasSelection && o._pendingTextStyle) {
      const p = o._pendingTextStyle as any
      return {
        bold: p.fontWeight === 'bold' || p.fontWeight === 700 || p.fontWeight === '700',
        italic: p.fontStyle === 'italic' || p.fontStyle === 'oblique',
        underline: !!p.underline,
        superscript: (p.deltaY ?? 0) < -1,
        subscript: (p.deltaY ?? 0) > 1,
      }
    }

    const { start, end } = textRange(o)
    const cs = (start < end ? (o.getSelectionStyles(start, 1)[0] || {}) : {}) as any
    const ref = start < end ? cs : o
    const w = ref.fontWeight ?? o.fontWeight
    const s = ref.fontStyle ?? o.fontStyle
    const u = ref.underline ?? o.underline
    const dy = (ref.deltaY ?? o.deltaY ?? 0) as number
    return {
      bold: w === 'bold' || w === 700 || w === '700',
      italic: s === 'italic' || s === 'oblique',
      underline: !!u,
      superscript: dy < -1,
      subscript: dy > 1,
    }
  }
  // Resolve the current line-style preset from the object's dash array, and apply
  // a preset (solid / dashed / dotted) by writing strokeDashArray only. The
  // endpoint cap (strokeLineCap) is controlled independently by its own control
  // (so a rounded endpoint survives switching line styles).
  const lineStyleOf = (o: any): string => {
    const d = o.strokeDashArray
    if (!d || (Array.isArray(d) && d.length === 0)) return 'solid'
    // dotted is the [1, 6] pattern; everything else is treated as dashed
    if (Array.isArray(d) && d.length === 2 && d[0] === 1) return 'dotted'
    return 'dashed'
  }
  const setLineStyle = (s: string) => {
    if (s === 'solid') { setProp('strokeDashArray', null) }
    else if (s === 'dashed') { setProp('strokeDashArray', [8, 6]) }
    else { setProp('strokeDashArray', [1, 6]) }
  }
  // W/H represent the object's *content* (geometry) size, independent of the
  // stroke. Stroke is painted on top of this box (Fabric centers it on the edge,
  // so it straddles — half outside, half inside — which keeps the W/H content
  // box fixed). Therefore:
  //   • changing W/H only rescales the geometry (scaleX/scaleY) and never
  //     touches strokeWidth;
  //   • changing strokeWidth never moves W/H.
  // We size from the LOCAL geometry width/height (o.width/height) so the value
  // we show and the value we set are always the same content-box number.
  // These path-based shapes edit their GEOMETRY (bake the size into the path
  // and keep scale at 1) instead of zooming the object, so W/H in the panel
  // change the actual box length/size. Images & text keep the scale semantics.
  const GEOMETRY_SHAPES = new Set(['arrow', 'rect', 'ellipse', 'polygon', 'star'])
  // The object a Properties field is editing. While a field is focused this is
  // the object that was active when focus began (captured on focus), so a value
  // committed on blur is applied to THAT object even if the selection has since
  // moved on. Outside an edit it falls back to the live active object.
  const editedTarget = (): any => editTargetRef.current ?? fcRef.current?.getActiveObject() ?? null
  const setScaledW = (val: number) => {
    const fc = fcRef.current
    const o = editedTarget()
    if (!fc || !o) return
    // Arrows (open lines) legitimately become a horizontal line when W = 0, so
    // allow 0. Rect/ellipse/polygon/star keep a 1px floor to avoid degenerate
    // geometry (and, for outward-stroke shapes, a divide-by-zero in strokeWidth).
    let v = val
    if (o.name === 'arrow') {
      v = Math.max(0, val)
      // Never let BOTH W and H be 0 — a point has no direction.
      const otherH = (o.height || 0) * (o.scaleY || 1)
      if (v === 0 && otherH === 0) return
    } else {
      v = Math.max(1, val)
    }
    if (GEOMETRY_SHAPES.has(o.name)) {
      // Bake the new width into the path geometry and keep scaleX at 1.
      const R = getCornerR(o) // preserve on-screen corner radius (rect only)
      scalePathGeometry(o, v / (o.width || 1), 1)
      if (o.name === 'rect') setCornerR(o, R)
    } else {
      o.set({ scaleX: v / (o.width || 1) })
      setCornerR(o, getCornerR(o))
    }
    o.setCoords()
    fc.renderAll()
    if (editPathObjRef.current) positionHandles(editPathObjRef.current)
    bump()
    scheduleSave()
  }
  const setScaledH = (val: number) => {
    const fc = fcRef.current
    const o = editedTarget()
    if (!fc || !o) return
    let v = val
    if (o.name === 'arrow') {
      v = Math.max(0, val)
      // Never let BOTH W and H be 0 — a point has no direction.
      const otherW = (o.width || 0) * (o.scaleX || 1)
      if (v === 0 && otherW === 0) return
    } else {
      v = Math.max(1, val)
    }
    if (GEOMETRY_SHAPES.has(o.name)) {
      const R = getCornerR(o)
      scalePathGeometry(o, 1, v / (o.height || 1))
      if (o.name === 'rect') setCornerR(o, R)
    } else {
      o.set({ scaleY: v / (o.height || 1) })
      setCornerR(o, getCornerR(o))
    }
    o.setCoords()
    fc.renderAll()
    if (editPathObjRef.current) positionHandles(editPathObjRef.current)
    bump()
    scheduleSave()
  }
  // Content box (geometry, NO stroke) in CANVAS space. Fabric paints the
  // stroke centered on the edge, so the stroke-inclusive bounding box is
  // inset by half the (scaled) stroke on every side to recover the content
  // box. Position (X/Y) and alignment both use this, so they always refer to
  // the content, never to the stroke.
  // Content box = the object's GEOMETRY box (the blue fill). For rect/ellipse
  // flagged `__outwardStroke` the stroke is drawn fully OUTSIDE this box and
  // the object uses a CENTRED origin, so the content box is simply centred on
  // left/top and is fully independent of strokeWidth. For other (centred-
  // stroke) objects we derive it from left/top minus the origin offset using
  // the GEOMETRY dimensions only — never the stroke.
  const contentBox = (o: any) => {
    const geoW = (o.width || 0) * (o.scaleX || 1)
    const geoH = (o.height || 0) * (o.scaleY || 1)
    if (o.__outwardStroke) {
      return {
        left: (o.left || 0) - geoW / 2,
        top: (o.top || 0) - geoH / 2,
        width: geoW,
        height: geoH,
      }
    }
    const ox = o.originX === 'center' ? geoW / 2 : o.originX === 'right' ? geoW : 0
    const oy = o.originY === 'center' ? geoH / 2 : o.originY === 'right' ? geoH : 0
    return {
      left: (o.left || 0) - ox,
      top: (o.top || 0) - oy,
      width: geoW,
      height: geoH,
    }
  }
  // World-space position of a 9-grid reference point, ROTATION-AWARE.
  // `contentBox` above ignores `angle`, so its corners track the UNROTATED
  // box — wrong for a rotated object. Here we take the object's centre and add
  // the reference point's local offset (across the geometry, in the object's
  // own unrotated frame) rotated by the object angle. So e.g. the "top-left"
  // pick lands on the actual (rotated) physical top-left corner, not the
  // unrotated one sitting at a fixed offset from the centre. `rp` defaults to
  // the live `refPoint`; callers bound once at load pass `refPointRef.current`.
  const refWorldXY = (o: any, rp: RefPoint = refPoint): { x: number; y: number } => {
    const c = o.getCenterPoint()
    const geoW = (o.width || 0) * (o.scaleX || 1)
    const geoH = (o.height || 0) * (o.scaleY || 1)
    const f = REF_FRACTION[rp]
    // local offset from centre in the object's unrotated frame (geoW already
    // carries the scaleX/scaleY sign, so flips are handled automatically).
    const lx = (f.fx - 0.5) * geoW
    const ly = (f.fy - 0.5) * geoH
    const ang = ((o.angle || 0) * Math.PI) / 180
    const cos = Math.cos(ang)
    const sin = Math.sin(ang)
    return { x: c.x + (lx * cos - ly * sin), y: c.y + (lx * sin + ly * cos) }
  }
  const setContentLeft = (val: number, snap = true) => {
    const fc = fcRef.current
    const o = editedTarget()
    if (!fc || !o) return
    // Translate the object so the ACTIVE reference point (rotation-aware) lands
    // on `val` (page-relative). Translating only X keeps the reference point's
    // Y fixed — correct for both rotated and unrotated objects.
    const targetX = fromPageX(val)
    const cur = refWorldXY(o)
    let dx = targetX - cur.x
    // Snap-to-grid: quantise the rotated reference point to a grid intersection
    // rather than the centre. Skipped when `snap` is false (e.g. the Properties
    // X input, where direct numeric/scroll entry must land on the exact typed
    // value, not a grid node).
    if (snap && snapToGridRef.current && gridSizeRef.current > 0) {
      const g = gridSizeRef.current
      const snappedX = Math.round(targetX / g) * g
      dx = snappedX - cur.x
    }
    o.set({ left: (o.left || 0) + dx })
    o.setCoords()
    o.setCoords()
    fc.renderAll()
    if (editPathObjRef.current) positionHandles(editPathObjRef.current)
    bump()
    scheduleSave()
  }
  const setContentTop = (val: number, snap = true) => {
    const fc = fcRef.current
    const o = editedTarget()
    if (!fc || !o) return
    // Translate the object so the ACTIVE reference point (rotation-aware) lands
    // on `val` (page-relative). Translating only Y keeps the reference point's
    // X fixed.
    const targetY = fromPageY(val)
    const cur = refWorldXY(o)
    let dy = targetY - cur.y
    if (snap && snapToGridRef.current && gridSizeRef.current > 0) {
      const g = gridSizeRef.current
      const snappedY = Math.round(targetY / g) * g
      dy = snappedY - cur.y
    }
    o.set({ top: (o.top || 0) + dy })
    o.setCoords()
    o.setCoords()
    fc.renderAll()
    if (editPathObjRef.current) positionHandles(editPathObjRef.current)
    bump()
    scheduleSave()
  }
  // ── Reference point (Properties ▸ Position, vector-editor-style) ───────────
  // The reference point is a rotation-aware world point (see `refWorldXY`):
  // setting X/Y translates the object so that point lands on the typed value.
  /** Page-space coordinate of the active reference point of `o`. */
  const refPageXY = (o: any) => {
    const p = refWorldXY(o)
    return { x: toPageX(p.x), y: toPageY(p.y) }
  }
  const setRefX = (val: number, snap = true) => {
    setContentLeft(val, snap)
  }
  const setRefY = (val: number, snap = true) => {
    setContentTop(val, snap)
  }
  /**
   * Run a size edit, then translate the object so the reference point ends up
   * exactly where it started — vector editors anchor resizes to it. Comparing
   * the content box before/after keeps this correct for BOTH resize paths
   * (scale-based objects and geometry-baking shapes, which pin their origin
   * and would otherwise grow symmetrically around it).
   */
  const withRefAnchor = (resize: () => void) => {
    const fc = fcRef.current
    const o = editedTarget()
    if (!fc || !o) { resize(); return }
    // Anchor the resize to the active 9-grid reference point. Use the
    // rotation-aware world position so the chosen corner/edge stays put even
    // when the object is rotated.
    const before = refWorldXY(o)
    resize()
    const after = refWorldXY(o)
    const dx = before.x - after.x
    const dy = before.y - after.y
    if (!dx && !dy) return
    o.set({ left: (o.left || 0) + dx, top: (o.top || 0) + dy })
    o.setCoords()
    fc.renderAll()
    if (editPathObjRef.current) positionHandles(editPathObjRef.current)
    bump()
    scheduleSave()
  }
  // Reorder layers via the Outliner drag-and-drop. `from`/`to` are display
  // indices (top of list = top layer). The page border owns _objects[0], so
  // user objects are re-inserted starting at index 1.
  const reorder = (fromDisplay: number, toDisplay: number) => {
    const fc = fcRef.current
    if (!fc || fromDisplay === toDisplay) return
    const displayed = canvasObjects().slice().reverse() // top-first
    const [moved] = displayed.splice(fromDisplay, 1)
    displayed.splice(toDisplay, 0, moved)
    const bottomFirst = displayed.slice().reverse()
    bottomFirst.forEach((o) => fc.remove(o))
    fc.insertAt(1, ...bottomFirst)
    fc.renderAll()
    pushHist()
    bump()
    scheduleSave()
  }

  // ---- Outliner folders (grouping containers) ------------------------------
  // A folder IS a Fabric Group (empty or containing children); sub-layers
  // inside move/scale/rotate together on the canvas. Unlike a *normal* group,
  // a folder is an ORGANISATIONAL container: its children stay individually
  // selectable (subTargetCheck: true) so picking one object in a folder does
  // NOT select the others. Regular groups keep subTargetCheck: false and
  // select as a unit. Folders are flagged with `isFolder`.
  const isDescendantOf = (obj: FabricObject, maybeAncestor: FabricObject): boolean => {
    let p = (obj as unknown as { group?: FabricObject }).group
    while (p) {
      if (p === maybeAncestor) return true
      p = (p as unknown as { group?: FabricObject }).group
    }
    return false
  }
  const newFolder = () => {
    const fc = fcRef.current
    if (!fc) return
    const base = t('canvas.folder')
    let n = 1
    const taken = new Set(
      canvasObjects()
        .filter((o) => (o as unknown as { isFolder?: boolean }).isFolder)
        .map((o) => (o as { name?: string }).name)
    )
    while (taken.has(`${base} ${n}`)) n++
    const name = `${base} ${n}`
    const folder = new Group([], {
      // Folders are individually-selectable containers: a click on one child
      // selects only that child, never the whole folder.
      subTargetCheck: true,
      interactive: true,
      objectCaching: false,
      name,
    } as any)
    ;(folder as unknown as { isFolder: boolean }).isFolder = true
    fc.add(folder)
    fc.setActiveObject(folder)
    fc.requestRenderAll()
    pushHist()
    bump()
    scheduleSave()
    return folder
  }
  // Reparent `dragged` into `folder` (or out to the canvas top level when
  // `folder` is null). Fabric's group enter/exit logic preserves each object's
  // absolute canvas position, so reparenting never moves anything visually.
  const reparent = (dragged: FabricObject, folder: FabricObject | null): boolean => {
    const fc = fcRef.current
    if (!fc || dragged === folder) return false
    const parent = (dragged as unknown as { group?: FabricObject }).group
    if (folder) {
      // Nesting guard: can't drop a folder into itself or its own descendant.
      if (dragged === folder || isDescendantOf(dragged, folder)) return false
      if (parent === folder) return false // already inside this folder
      if (!parent) fc.remove(dragged) // detach from canvas before nesting
      ;(folder as unknown as Group).add(dragged)
    } else {
      if (!parent) return false // already a top-level object
      ;(parent as unknown as Group).remove(dragged) // exitGroup keeps position
      fc.add(dragged)
    }
    fc.requestRenderAll()
    pushHist()
    bump()
    scheduleSave()
    return true
  }

  // Right-click a canvas object to open a contextual menu (Group/Ungroup,
  // layer order, duplicate, delete).
  const onContextMenu = (e: React.MouseEvent) => {
    const fc = fcRef.current
    if (!fc) return
    e.preventDefault()
    const finder = fc as unknown as { findTarget: (ev: Event) => FabricObject | null }
    const t = finder.findTarget(e.nativeEvent)
    const cur = fc.getActiveObject()
    // Preserve a multi-selection: when two (or more) paths are already grouped
    // in an ActiveSelection, right-clicking one of them must NOT retarget to a
    // single object (otherwise the "Join paths" action would lose its pair).
    // Only retarget when nothing / a single object is active and the hit is new.
    if (t && (!cur || cur.type !== 'activeselection')) {
      // Isolation mode (#655): never let a right-click select a non-isolated
      // object — keep the isolated group active.
      if (isoGroupRef.current) {
        const g = isoGroupRef.current
        const belongs = t === g || getGroupObjects(g).includes(t as FabricObject)
        if (!belongs) return
      }
      fc.setActiveObject(t)
      fc.renderAll()
      bump()
    }
    if (!fc.getActiveObject()) {
      setMenu(null)
      return
    }
    setMenu({ x: e.clientX, y: e.clientY })
  }

  // ---- Right panel content -------------------------------------------------
  const sel = fcRef.current?.getActiveObject() ?? null
  // Text-like objects that get the text section in the Properties panel.
  // `textbox` is included alongside `i-text` / `text` so a fixed-width text box
  // gets the same font / alignment / formatting controls.
  const isText = sel?.type === 'i-text' || sel?.type === 'text' || sel?.type === 'textbox'
  const isMulti = sel?.type === 'activeselection'
  // Active rich-text format flags for the selected text object (for button highlight).
  const tf = isText ? textFormatState(sel) : null
  // Format-toolbar buttons: glyph + keyboard-shortcut shown in the hover label.
  const FMT_BUTTONS = [
    { kind: 'bold' as TextFormatKind, glyph: 'B', kbd: 'Ctrl/⌘+B', titleKey: 'canvas.fmtBold', glyphStyle: { fontWeight: 'bold' } },
    { kind: 'italic' as TextFormatKind, glyph: 'I', kbd: 'Ctrl/⌘+I', titleKey: 'canvas.fmtItalic', glyphStyle: { fontStyle: 'italic' } },
    { kind: 'underline' as TextFormatKind, glyph: 'U', kbd: 'Ctrl/⌘+U', titleKey: 'canvas.fmtUnderline', glyphStyle: { textDecoration: 'underline' } },
    { kind: 'superscript' as TextFormatKind, glyph: 'x²', kbd: 'Ctrl/⌘+Shift+=', titleKey: 'canvas.fmtSuperscript', glyphStyle: { fontSize: 11, lineHeight: 1 } },
    { kind: 'subscript' as TextFormatKind, glyph: 'x₂', kbd: 'Ctrl/⌘+=', titleKey: 'canvas.fmtSubscript', glyphStyle: { fontSize: 11, lineHeight: 1 } },
  ]
  // Two open paths selected (for the "Join paths" action).
  const joinPair = getJoinablePair()
  // Two closed paths selected → boolean (Pathfinder) operations become available.
  const booleanPair = getBooleanPair()
  // Aggregated common properties for a multi-selection (ActiveSelection). Each
  // helper returns the shared value ONLY when every selected object agrees,
  // otherwise undefined — so the panel shows an empty/mixed field rather than a
  // misleading number. Editing any of them calls setProp, which now fans the
  // change out to every member of the selection.
  const multiObjs = isMulti ? ((sel as unknown as ActiveSelection).getObjects() as FabricObject[]) : []
  const aggVal = (key: string): unknown => {
    if (multiObjs.length === 0) return undefined
    const vals = multiObjs.map((o) => (o as any)[key])
    return vals.every((v) => v === vals[0]) ? vals[0] : undefined
  }
  const aggLineStyle = multiObjs.length
    ? multiObjs.every((o) => lineStyleOf(o) === lineStyleOf(multiObjs[0]))
      ? lineStyleOf(multiObjs[0])
      : 'solid'
    : 'solid'

  // ── Multi-selection geometry (整体包围盒) ────────────────────────────────────
  // Fabric only bakes an ActiveSelection's group transform into its members on
  // deselect (_exitGroup). Since we serialize members (not the group), geometry
  // edits MUST be written onto the members to be persisted. These helpers apply
  // an ABSOLUTE (scene-space) transform to every member by composing it in the
  // member's group-local frame, so the result stays correct even if the
  // selection already carries a group transform from a prior edit.
  const rotationRef = useRef(0)
  // Keep the tracked rotation in sync with a hand-done canvas rotation.
  useEffect(() => {
    if (isMulti && sel) rotationRef.current = (sel.angle as number) ?? 0
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, (sel as ActiveSelection | null)?.angle, isMulti])
  // Axis-aligned bounding box of the whole selection in SCENE coords, derived
  // from the members' own (group-aware) corners so it stays correct mid-edit.
  const multiBBox = (): { left: number; top: number; width: number; height: number } => {
    if (multiObjs.length === 0) return { left: 0, top: 0, width: 0, height: 0 }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const o of multiObjs) {
      const c = (o as any).getCoords() as { x: number; y: number }[]
      for (const p of c) {
        if (p.x < minX) minX = p.x
        if (p.y < minY) minY = p.y
        if (p.x > maxX) maxX = p.x
        if (p.y > maxY) maxY = p.y
      }
    }
    return { left: minX, top: minY, width: maxX - minX, height: maxY - minY }
  }
  // World-space position of the active 9-grid reference point inside the
  // selection's AABB — mirrors the single-object `refWorldXY`, but operates on
  // the multi-selection bounding box so X/Y follows whichever of the 9 points
  // the user picked (top-left by default, matching the pre-widget behaviour).
  const multiRefWorldXY = (rp: RefPoint = refPoint): { x: number; y: number } => {
    const b = multiBBox()
    const f = REF_FRACTION[rp]
    return { x: b.left + f.fx * b.width, y: b.top + f.fy * b.height }
  }
  // Apply an absolute (scene-space) transform matrix to every member.
  const applyAbsToSelection = (T: TMat2D) => {
    const fc = fcRef.current
    const selObj = fc?.getActiveObject() as any
    if (!fc || !selObj || selObj.type !== 'activeselection') return
    const gMatrix = selObj.calcTransformMatrix() as TMat2D
    const members = selObj.getObjects() as FabricObject[]
    for (const o of members) {
      const currentAbs = (o as any).calcTransformMatrix() as TMat2D
      const newAbs = fabric.util.multiplyTransformMatrices(T, currentAbs)
      const local = fabric.util.multiplyTransformMatrices(fabric.util.invertTransform(gMatrix), newAbs)
      fabric.util.applyTransformToObject(o, local)
      o.setCoords()
    }
    fc.renderAll()
    if (editPathObjRef.current) positionHandles(editPathObjRef.current)
    bump()
    scheduleSave()
  }
  // Move the selection so the ACTIVE reference point (9-grid pick) lands on the
  // given PAGE coordinates. With the default refPoint 'tl' this is identical to
  // the old top-left behaviour; other picks translate so that point lands where
  // typed (consistent with the single-object Position fields).
  const multiSetPos = (pageX: number, pageY: number) => {
    const cur = multiRefWorldXY()
    const dx = fromPageX(pageX) - cur.x
    const dy = fromPageY(pageY) - cur.y
    applyAbsToSelection([1, 0, 0, 1, dx, dy])
  }
  // Scale the selection to the given PAGE dimensions, pivoting about the active
  // 9-grid reference point so (like pro vector editors) the picked corner/edge stays
  // pinned while everything else grows/shrinks around it.
  const multiSetSize = (pageW: number, pageH: number) => {
    const b = multiBBox()
    const sx = b.width ? pageW / b.width : 1
    const sy = b.height ? pageH / b.height : 1
    const P = multiRefWorldXY()
    const T = fabric.util.multiplyTransformMatrices(
      [1, 0, 0, 1, P.x, P.y],
      fabric.util.multiplyTransformMatrices([sx, 0, 0, sy, 0, 0], [1, 0, 0, 1, -P.x, -P.y]),
    )
    applyAbsToSelection(T)
  }
  // Rotate the selection to an absolute angle (deg), about its bbox centre.
  const multiSetAngle = (deg: number) => {
    const dDeg = deg - rotationRef.current
    const rad = (dDeg * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    const b = multiBBox()
    const cx = b.left + b.width / 2
    const cy = b.top + b.height / 2
    const T = fabric.util.multiplyTransformMatrices(
      [1, 0, 0, 1, cx, cy],
      fabric.util.multiplyTransformMatrices([cos, sin, -sin, cos, 0, 0], [1, 0, 0, 1, -cx, -cy]),
    )
    applyAbsToSelection(T)
    rotationRef.current = deg
  }

  // Flatten top-level objects into a display list, expanding Groups to show
  // their children indented underneath.
  const topObjs = canvasObjects().slice().reverse() // top layer first
  const flattenOutliner = (objs: FabricObject[], depth: number): { obj: FabricObject; depth: number }[] => {
    const items: { obj: FabricObject; depth: number }[] = []
    for (const o of objs) {
      items.push({ obj: o, depth })
      if (o.type === 'group' && !collapsedFolders.has(o)) {
        const children = ((o as Group)._objects ?? []) as FabricObject[]
        items.push(...flattenOutliner(children.slice().reverse(), depth + 1))
      }
    }
    return items
  }
  const displayedObjs = flattenOutliner(topObjs, 0)
  // Map a FabricObject to its currently-displayed Outliner row index. Uses
  // live refs (canvasObjects + collapsedFoldersRef) so it stays correct even
  // when called from the once-registered keydown listener (which closes over the
  // first-render scope). Mirrors flattenOutliner's top-layer-first traversal.
  const findDisplayedIndex = (target: FabricObject): number => {
    const objs = canvasObjects().slice().reverse()
    let idx = -1
    let found = -1
    const walk = (list: FabricObject[], _depth: number) => {
      for (const o of list) {
        idx++
        if (o === target) { found = idx; return }
        if (o.type === 'group' && !collapsedFoldersRef.current.has(o)) {
          const children = ((o as Group)._objects ?? []) as FabricObject[]
          walk(children.slice().reverse(), _depth + 1)
        }
      }
    }
    walk(objs, 0)
    return found
  }
  // Open the batch-rename dialog. Callers should ensure 2+ rows are selected.
  const openBatchRename = () => {
    if (outlinerSelRef.current.length < 2) return
    setBatchName('')
    setBatchSuffix(false)
    setBatchRenameOpen(true)
  }
  // Apply the batch rename to every selected Outliner object, then clear it.
  const applyBatchRename = () => {
    const list = outlinerSelRef.current
    if (list.length === 0) { setBatchRenameOpen(false); return }
    const base = batchName.trim()
    list.forEach((s, i) => renameObj(s.obj, batchSuffix ? `${base}${i + 1}` : base))
    setBatchRenameOpen(false)
    clearOutlinerSel()
  }
  // Wheel-on-number-input is handled entirely by the <WheelNumber> component
  // itself (a non-passive native listener on each input that adjusts the value
  // in BOTH directions and prevents the panel from scrolling). The old
  // panel-level wheel handler was removed to avoid double-handling that could
  // make the value stick to a single direction.
  const propsBodyRef = useRef<HTMLDivElement | null>(null)

  const outliner = (
    <div
      className="panel-section"
      onContextMenu={(e) => {
        e.preventDefault()
        closeMenu()
        closeMoveMenu()
        setOutlinerMenu({ x: e.clientX, y: e.clientY })
      }}
    >
      <div
        className="panel-section-head"
        style={{ display: 'flex', alignItems: 'center' }}
      >
        {t('canvas.outliner')}
        <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 2 }}>
          <button
            className="explorer-actionbtn"
            style={{ width: 24, height: 24 }}
            title={t('canvas.newFolder')}
            onClick={() => newFolder()}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
              <line x1="12" y1="10" x2="12" y2="16" />
              <line x1="9" y1="13" x2="15" y2="13" />
            </svg>
          </button>
          {isoGroup && (
            <button
              className="mini-btn"
              style={{ fontSize: 10, padding: '2px 6px' }}
              title={t('canvas.exitIsolation')}
              onClick={() => exitIsolation()}
            >
              {t('canvas.exitIsolation')}
            </button>
          )}
        </span>
      </div>
      <div className="panel-section-body scroll">
        {displayedObjs.length === 0 && (
          <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>{t('canvas.noObjects')}</div>
        )}
        {displayedObjs.map(({ obj: o, depth }, idx) => {
          const editing = editObj?.idx === idx
          // A folder is an organisational container: clicking one of its
          // children should select ONLY that child (folders are individually
          // selectable). A *regular* group, by contrast, selects as a unit, so
          // clicking a child in a real group still selects the whole group.
          const parent = (o as any).group as FabricObject | undefined
          const clickTarget =
            depth > 0
              ? parent && (parent as unknown as { isFolder?: boolean }).isFolder
                ? o
                : (parent ?? o)
              : o
          return (
          <div
            key={idx}
            className={`layer-row${sel === clickTarget ? ' active' : ''}${outlinerSel.some((s) => s.obj === o) ? ' selected' : ''}`}
            style={{ paddingLeft: 8 + depth * 16 }}
            draggable={!editing}
            onDragStart={(e) => {
              dragIdxRef.current = idx
              e.dataTransfer.effectAllowed = 'move'
            }}
            onDragOver={(e) => e.preventDefault()}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              closeMenu()
              closeMoveMenu()
              setOutlinerMenu({ x: e.clientX, y: e.clientY, target: { o, idx } })
            }}
            onDrop={(e) => {
              e.preventDefault()
              const fromIdx = dragIdxRef.current
              dragIdxRef.current = null
              if (fromIdx === null) return
              const fromItem = displayedObjs[fromIdx]
              const toItem = displayedObjs[idx]
              if (!fromItem || !toItem) return
              const dragged = fromItem.obj
              const target = toItem.obj
              if (dragged === target) return
              // Drop onto a folder/group → nest the dragged object inside it
              // (supports arbitrary nesting; Fabric keeps positions intact).
              if (target.type === 'group') {
                reparent(dragged, target)
                return
              }
              // Drop onto a plain top-level object: if the dragged object is
              // nested, pull it out to the top level; otherwise reorder.
              if (dragged.group) {
                reparent(dragged, null)
                return
              }
              const fromTop = topObjs.indexOf(dragged)
              const toTop = topObjs.indexOf(target)
              if (fromTop < 0 || toTop < 0) return
              reorder(fromTop, toTop)
            }}
            onClick={(e) => {
              // Ctrl/Cmd+click toggles a row into/out of the Outliner
              // multi-selection (React-state based, NOT Fabric ActiveSelection,
              // to avoid detaching folder children). Plain click selects the
              // object on the canvas and clears any multi-selection.
              if (e.ctrlKey || e.metaKey) {
                e.stopPropagation()
                setOutlinerSel((prev) => {
                  const exists = prev.find((p) => p.obj === o)
                  return exists
                    ? prev.filter((p) => p.obj !== o)
                    : [...prev, { obj: o, idx }]
                })
              } else {
                clearOutlinerSel()
                selectObj(clickTarget)
              }
            }}
          >
            {editing ? (
              <input
                className="layer-rename"
                autoFocus
                value={editObj?.val ?? ''}
                onChange={(e) => setEditObj({ idx, val: e.target.value })}
                onClick={(e) => e.stopPropagation()}
                onBlur={() => {
                  if (editObj) renameObj(o, editObj.val.trim())
                  setEditObj(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    renameObj(o, editObj?.val.trim() ?? '')
                    setEditObj(null)
                  } else if (e.key === 'Escape') {
                    setEditObj(null)
                  }
                }}
              />
            ) : (
              <span
                className="layer-name"
                title={t('canvas.dblClickRename')}
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  setEditObj({ idx, val: objLabel(o) })
                }}
                style={{ display: 'flex', alignItems: 'center', gap: 4 }}
              >
                {(o as unknown as { isFolder?: boolean }).isFolder ? (
                  <Folder size={13} style={{ flexShrink: 0, opacity: 0.8 }} />
                ) : null}
                {objLabel(o)}
              </span>
            )}
            {o.type === 'group' ? (
              <button
                type="button"
                className="icon-btn"
                title={collapsedFolders.has(o) ? t('canvas.expandFolder') : t('canvas.collapseFolder')}
                onClick={(e) => {
                  e.stopPropagation()
                  toggleFolderCollapse(o)
                }}
              >
                {collapsedFolders.has(o) ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              </button>
            ) : (
              <span style={{ width: 14, flexShrink: 0 }} />
            )}
            <span className="drag-handle" title={t('canvas.dragToReorder')}>
              <GripVertical size={14} />
            </span>
            <button
              type="button"
              className="icon-btn"
              title={o.visible === false ? t('canvas.hidden') : t('canvas.visible')}
              onClick={(e) => {
                e.stopPropagation()
                toggleVis(o)
              }}
            >
              {o.visible === false ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
            <button
              type="button"
              className="icon-btn"
              title={o.selectable === false ? t('canvas.locked') : t('canvas.unlocked')}
              onClick={(e) => {
                e.stopPropagation()
                toggleLock(o)
              }}
            >
              {o.selectable === false ? <Lock size={14} /> : <Unlock size={14} />}
            </button>
            <button
              type="button"
              className="icon-btn"
              title={t('canvas.delete')}
              onClick={(e) => {
                e.stopPropagation()
                removeObj(o)
              }}
            >
              <X size={14} />
            </button>
          </div>
          )
        })}
      </div>
    </div>
  )

  // ---- Anchor-selection state for the Properties panel (direct mode) ----
  // The selected-anchor key is GLOBAL (`${editId}:${ci}:${pi}`), so its owner
  // path may be ANY edited path (not just the primary) in a cross-path session.
  // Direct mode keeps no Fabric active object (only vertices are selectable),
  // so this must NOT depend on `sel` — an anchor being selected is enough.
  const anchorKey =
    toolRef.current === 'direct' && selectedAnchorRef.current && !isMulti
      ? selectedAnchorRef.current
      : null
  const anchorParsed = anchorKey ? parseKey(anchorKey) : null
  const anchorOwner = anchorParsed?.p ?? null
  const anchorCi = anchorParsed?.ci ?? -1
  const anchorPi = anchorParsed?.pi ?? -1
  const anchorWorldPos =
    anchorOwner
      ? worldOfVertex(anchorOwner, anchorCi, anchorPi)
      : { x: 0, y: 0 }
  const anchorWX = Math.round(anchorWorldPos.x * 100) / 100
  const anchorWY = Math.round(anchorWorldPos.y * 100) / 100
  const anchorType =
    anchorOwner
      ? anchorTypeOf(anchorOwner, anchorCi, anchorPi)
      : 'corner'
  const anchorTypeLabel =
    anchorType === 'smooth' ? t('canvas.anchorSmooth')
      : anchorType === 'symmetric' ? t('canvas.anchorSymmetric')
        : anchorType === 'bezier' ? t('canvas.anchorBezier')
          : t('canvas.anchorCorner')
  const ANCHOR_TYPES = ['corner', 'smooth', 'symmetric'] as const
  const anchorTypeBtn = (tp: typeof ANCHOR_TYPES[number]) =>
    tp === 'corner' ? t('canvas.anchorCorner')
      : tp === 'smooth' ? t('canvas.anchorSmooth')
        : t('canvas.anchorSymmetric')
  // Glyph icons for the anchor-type switcher (currentColor adapts to active state).
  // The outer button is the rounded square; inside we only show the type glyph:
  // corner = sharp peak · smooth = curved arc · symmetric = equal L/R handles.
  const ANCHOR_ICON_PROPS = {
    width: 17, height: 17, viewBox: '0 0 24 24',
    fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
    strokeLinecap: 'round', strokeLinejoin: 'round',
  } as const
  const anchorTypeIcon = (tp: typeof ANCHOR_TYPES[number]) => {
    if (tp === 'corner') {
      return (
        <svg {...ANCHOR_ICON_PROPS}>
          <path d="M5 19 L12 5 L19 19" />
          <circle cx="12" cy="5" r="2.1" fill="currentColor" stroke="none" />
        </svg>
      )
    }
    if (tp === 'smooth') {
      return (
        <svg {...ANCHOR_ICON_PROPS}>
          <path d="M4 17 Q12 5 20 17" />
          <circle cx="12" cy="11" r="2.1" fill="currentColor" stroke="none" />
        </svg>
      )
    }
    return (
      <svg {...ANCHOR_ICON_PROPS}>
        <line x1="4" y1="12" x2="20" y2="12" />
        <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
        <circle cx="4" cy="12" r="1.7" fill="currentColor" stroke="none" />
        <circle cx="20" cy="12" r="1.7" fill="currentColor" stroke="none" />
      </svg>
    )
  }

  // Anchor (vertex) properties — shown in direct-select mode whenever an anchor
  // is selected, even though direct mode keeps NO Fabric active object (only
  // vertices are selectable there). Rendered outside the `sel` gate below.
  const anchorPanel = anchorKey ? (
    <>
      <label className="panel-label">{t('canvas.position')}</label>
      <div style={{ display: 'flex', gap: 6, maxWidth: 160 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>X</div>
          <WheelNumber
            data-prop="anchorX"
            value={toPageX(anchorWX)}
            precision={coordPrecision}
            onChange={(v) => {
              const p = anchorOwner
              if (p) { setAnchorWorldPos(p, anchorCi, anchorPi, fromPageX(v), anchorWY, false); scheduleSave(); bump() }
            }}
            style={{ width: '100%' }}
          />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>Y</div>
          <WheelNumber
            data-prop="anchorY"
            value={toPageY(anchorWY)}
            precision={coordPrecision}
            onChange={(v) => {
              const p = anchorOwner
              if (p) { setAnchorWorldPos(p, anchorCi, anchorPi, anchorWX, fromPageY(v), false); scheduleSave(); bump() }
            }}
            style={{ width: '100%' }}
          />
        </div>
      </div>
      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginTop: 8 }}>
        {t('canvas.anchor')}
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 4 }}>
        {t('canvas.anchorType')}:{' '}
        <b style={{ color: 'var(--text-primary)' }}>{anchorTypeLabel}</b>
      </div>
      <div
        style={{
          display: 'flex',
          gap: 4,
          marginTop: 6,
        }}
      >
        {ANCHOR_TYPES.map((tp) => {
          const active = anchorType === tp
          return (
            <button
              key={tp}
              className="mini-btn"
              style={{
                flex: '0 0 auto',
                width: 30,
                height: 30,
                padding: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 7,
                ...(active
                  ? { background: 'var(--accent,#3b82f6)', color: '#fff', borderColor: 'var(--accent,#3b82f6)' }
                  : {}),
              }}
              title={anchorTypeBtn(tp)}
              aria-label={anchorTypeBtn(tp)}
              onClick={() => {
                const p = anchorOwner
                if (p) { convertAnchor(p, anchorCi, anchorPi, tp, false); scheduleSave(); bump() }
              }}
            >
              {anchorTypeIcon(tp)}
            </button>
          )
        })}
      </div>
    </>
  ) : null

  const properties = (
    <div className="panel-section"
      // Capture the object being edited on focus, clear on blur. Setters
      // resolve their target through `editedTarget()` which reads this ref,
      // so a value committed on blur always lands on the object that was
      // active when the edit began — even if the panel has already re-rendered
      // for a different object (because that handler also calls
      // `editedTarget()`, which still returns the captured object).
      onFocusCapture={() => { editTargetRef.current = fcRef.current?.getActiveObject() ?? null }}
      onBlur={() => { editTargetRef.current = null }}
    >
      <div className="panel-section-head">{t('canvas.properties')}</div>
      <div className="panel-section-body scroll" ref={propsBodyRef}>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginTop: 8 }}>
          {t('canvas.selectedObject')}
        </div>
        {/* Direct mode has no Fabric active object by design (only vertices are
            selectable) — don't claim "no selection" while a session is active. */}
        {!sel && !(toolRef.current === 'direct' && editPathObjRef.current) && (
          <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>{t('canvas.noSelection')}</div>
        )}
        {isMulti && (
          <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>
            {t('canvas.multiSelect').replace('{n}', String((sel as ActiveSelection).getObjects().length))}
          </div>
        )}
        {sel && !isMulti && (
          <>
            {(sel as LinkedImage).linked && (sel as LinkedImage).sourceDocId && (
              <div
                style={{
                  border: '1px solid var(--accent,#3b82f6)',
                  borderRadius: 6,
                  padding: 6,
                  marginTop: 4,
                  background: 'var(--accent-soft,rgba(59,130,246,0.08))',
                }}
              >
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--accent,#3b82f6)', marginBottom: 4 }}>
                  {t('canvas.linked')} · {(sel as LinkedImage).sourceType}
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button className="mini-btn" onClick={() => openSourceDoc(sel as LinkedImage)}>
                    {t('canvas.openSource')}
                  </button>
                  <button className="mini-btn" onClick={() => refreshLinkedNow(sel as LinkedImage)}>
                    {t('canvas.updateNow')}
                  </button>
                  {(sel as LinkedImage).sourceType === 'sketcher' &&
                    (sel as unknown as { type?: string }).type === 'group' && (
                      <button
                        className="mini-btn"
                        title={t('canvas.convertToVector')}
                        onClick={() => convertToVector(sel as LinkedImage)}
                      >
                        {t('canvas.convertToVector')}
                      </button>
                    )}
                  <button className="mini-btn" onClick={() => unlinkObj(sel as LinkedImage)}>
                    {t('canvas.unlink')}
                  </button>
                </div>
              </div>
            )}
            {!anchorKey && (
              <>
                {/* Position label + the 9-point reference widget: X/Y below
                    describe THIS point of the object, and W/H keep it fixed. */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, maxWidth: 160, marginTop: 6 }}>
                  <label className="panel-label" style={{ marginTop: 0 }}>{t('canvas.position')}</label>
                  <RefPointPicker value={refPoint} onChange={setRefPoint} title={t('canvas.refPoint')} />
                </div>
                <div style={{ display: 'flex', gap: 6, maxWidth: 160 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>X</div>
                    <WheelNumber
                      data-prop="left"
                      value={refPageXY(sel).x}
                      precision={coordPrecision}
                      onChange={(v) => setRefX(v, false)}
                      style={{ width: '100%' }}
                    />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>Y</div>
                    <WheelNumber
                      data-prop="top"
                      value={refPageXY(sel).y}
                      precision={coordPrecision}
                      onChange={(v) => setRefY(v, false)}
                      style={{ width: '100%' }}
                    />
                  </div>
                </div>
                <label className="panel-label">{t('canvas.size')}</label>
                <div style={{ display: 'flex', gap: 6, maxWidth: 160 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>W</div>
                    <WheelNumber
                      data-prop="scaledW"
                      value={(sel.width || 0) * (sel.scaleX || 1)}
                      precision={coordPrecision}
                      onChange={(v) => {
                        if (aspectLock) {
                          const baseW = (sel.width || 0) * (sel.scaleX || 1)
                          const baseH = (sel.height || 0) * (sel.scaleY || 1)
                          const ratio = baseH && baseW ? baseH / baseW : 1
                          withRefAnchor(() => { setScaledW(v); setScaledH(v * ratio) })
                        } else {
                          withRefAnchor(() => setScaledW(v))
                        }
                      }}
                      style={{ width: '100%' }}
                    />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>H</div>
                    <WheelNumber
                      data-prop="scaledH"
                      value={(sel.height || 0) * (sel.scaleY || 1)}
                      precision={coordPrecision}
                      onChange={(v) => {
                        if (aspectLock) {
                          const baseW = (sel.width || 0) * (sel.scaleX || 1)
                          const baseH = (sel.height || 0) * (sel.scaleY || 1)
                          const ratio = baseW && baseH ? baseW / baseH : 1
                          withRefAnchor(() => { setScaledH(v); setScaledW(v * ratio) })
                        } else {
                          withRefAnchor(() => setScaledH(v))
                        }
                      }}
                      style={{ width: '100%' }}
                    />
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    title={t('canvas.aspectLock')}
                    onClick={() => setAspectLock_(!aspectLock)}
                    style={{ alignSelf: 'flex-end', marginBottom: 2, color: aspectLock ? 'var(--accent,#3b82f6)' : undefined }}
                  >
                    {aspectLock ? <Lock size={14} /> : <Unlock size={14} />}
                  </button>
                </div>
                <label className="panel-label">{t('canvas.angle')}</label>
                <WheelNumber
                  data-prop="angle"
                  value={sel.angle ?? 0}
                  onChange={(v) => setProp('angle', v)}
                />
                <label className="panel-label">{t('canvas.opacity')}</label>
                <WheelNumber
                  data-prop="opacity"
                  min={0}
                  max={100}
                  value={(sel.opacity ?? 1) * 100}
                  onChange={(v) => setProp('opacity', Math.max(0, Math.min(100, v)) / 100)}
                />
              </>
            )}
            <ColorField label={t('canvas.fill')} value={String(sel.fill ?? '')} onChange={(v) => setProp('fill', v)} />
            <ColorField label={t('canvas.stroke')} value={String(sel.stroke ?? '')} onChange={(v) => setProp('stroke', v)} />
            <label className="panel-label">{t('canvas.strokeWidth')}</label>
            <WheelNumber
              data-prop="strokeWidth"
              min={0}
              value={sel.strokeWidth ?? 0}
              onChange={(v) => setProp('strokeWidth', Math.max(0, v))}
            />
            <label className="panel-label">{t('canvas.lineStyle')}</label>
            <select value={lineStyleOf(sel)} onChange={(e) => setLineStyle(e.target.value)} style={SELECT_STYLE}>
              <option value="solid">{t('canvas.lineStyleSolid')}</option>
              <option value="dashed">{t('canvas.lineStyleDashed')}</option>
              <option value="dotted">{t('canvas.lineStyleDotted')}</option>
            </select>
            {sel.type === 'path' ? (
              <>
                <label className="panel-label">{t('canvas.lineCap')}</label>
                <select value={(sel as any).strokeLineCap || 'butt'} onChange={(e) => setProp('strokeLineCap', e.target.value)} style={SELECT_STYLE}>
                  <option value="butt">{t('canvas.lineCapButt')}</option>
                  <option value="round">{t('canvas.lineCapRound')}</option>
                  <option value="square">{t('canvas.lineCapSquare')}</option>
                </select>
                <label className="panel-label">{t('canvas.arrows')}</label>
                <label className="panel-label">{t('canvas.arrowType')}</label>
                <select value={(sel as any).arrowType || 'triangle'} onChange={(e) => setProp('arrowType', e.target.value)} style={SELECT_STYLE}>
                  {ARROW_TYPES.map((tp) => (
                    <option key={tp} value={tp}>{t('canvas.arrow.' + tp)}</option>
                  ))}
                </select>
                <label className="panel-label">{t('canvas.arrowSizeStart')}</label>
                <WheelNumber min={0} value={(sel as any).startArrowSize ?? 0} onChange={(v) => setProp('startArrowSize', Math.max(0, v))} />
                <label className="panel-label">{t('canvas.arrowSizeEnd')}</label>
                <WheelNumber min={0} value={(sel as any).endArrowSize ?? 0} onChange={(v) => setProp('endArrowSize', Math.max(0, v))} />
              </>
            ) : null}
            {(sel as { name?: string }).name === 'rect' || (sel as { name?: string }).name === 'polygon' || (sel as { name?: string }).name === 'star' || sel.type === 'image' ? (
              <>
                <label className="panel-label">{t('canvas.cornerRadius')}</label>
                <WheelNumber
                  min={0}
                  value={getCornerR(sel as FabricObject)}
                  onChange={(v) => {
                    setCornerR(sel as FabricObject, Math.max(0, v))
                    fcRef.current?.renderAll()
                    bump()
                    scheduleSave()
                  }}
                />
              </>
            ) : null}
            {sel?.type === 'image' && (
              <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                <button className="mini-btn" style={{ flex: 1 }} onClick={enterCrop}>
                  {t('canvas.cropImage')}
                </button>
                <button
                  className="mini-btn"
                  style={{ flex: 1 }}
                  onClick={() => {
                    resetCropToOriginal(sel as LinkedImage)
                    fcRef.current?.renderAll()
                    scheduleSave()
                    bump()
                  }}
                >
                  {t('canvas.resetCrop')}
                </button>
              </div>
            )}
            {!anchorKey && (
              <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                <button className="mini-btn" style={{ flex: 1 }} onClick={() => flip('h')}>
                  {t('canvas.flipH')}
                </button>
                <button className="mini-btn" style={{ flex: 1 }} onClick={() => flip('v')}>
                  {t('canvas.flipV')}
                </button>
              </div>
            )}
            {isText && (
              <>
                <label className="panel-label">Text</label>
                <input
                  type="text"
                  value={String((sel as IText).text ?? '')}
                  onChange={(e) => setProp('text', e.target.value)}
                />
                <label className="panel-label">{t('canvas.fontFamily')}</label>
                <select
                  value={(sel as IText).fontFamily || 'Arial'}
                  onChange={(e) => setProp('fontFamily', e.target.value)}
                  style={SELECT_STYLE}
                >
                  {TEXT_FONTS.map((f) => (
                    <option key={f.value} value={f.value}>{f.label}</option>
                  ))}
                  {(sel as IText).fontFamily && !TEXT_FONTS.some((f) => f.value === (sel as IText).fontFamily) && (
                    <option value={(sel as IText).fontFamily}>{(sel as IText).fontFamily}</option>
                  )}
                </select>
                <label className="panel-label">{t('canvas.fontSize')}</label>
                <ClearableNumber
                  value={Math.round((sel as IText).fontSize ?? 28)}
                  onChange={(v) => setProp('fontSize', v)}
                />
                {/* Paragraph alignment. Works on every text object (i-text,
                    textbox) and, via setProp, on each member of a multi-select. */}
                <label className="panel-label">{t('canvas.textAlign')}</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  {([
                    ['left', 'canvas.alignLeft', 'Ctrl/⌘+L', AlignLeft],
                    ['center', 'canvas.alignHCenter', 'Ctrl/⌘+E', AlignCenter],
                    ['right', 'canvas.alignRight', 'Ctrl/⌘+R', AlignRight],
                  ] as const).map(([value, titleKey, kbd, Icon]) => (
                    <button
                      key={value}
                      type="button"
                      className={`mini-btn${(((sel as IText).textAlign ?? 'left') === value) ? ' active' : ''}`}
                      title={`${t(titleKey)}  ${kbd}`}
                      style={{ flex: 1, padding: '3px 0', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setProp('textAlign', value)}
                    >
                      <Icon size={14} />
                    </button>
                  ))}
                </div>
                <label className="panel-label">{t('canvas.textFormat')}</label>
                <div className="fmt-row" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {FMT_BUTTONS.map((b) => (
                    <button
                      key={b.kind}
                      type="button"
                      className={`mini-btn${tf?.[b.kind] ? ' active' : ''}`}
                      title={`${t(b.titleKey)}  ${b.kbd}`}
                      style={b.glyphStyle}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => applyTextFormat(b.kind)}
                    >
                      {b.glyph}
                    </button>
                  ))}
                </div>
              </>
            )}
            {sel && (sel as any).name === 'latex' && (
              <LatexEditor obj={sel} onRerender={renderLatexImage} t={t} focusSignal={latexFocusTick} />
            )}
          </>
        )}
        {anchorPanel}
        {sel && isMulti && (() => {
          const bbox = multiBBox()
          const refPt = multiRefWorldXY()
          const x0 = toPageX(refPt.x)
          const y0 = toPageY(refPt.y)
          const whRatio = bbox.height && bbox.width ? bbox.height / bbox.width : 1
          const hwRatio = bbox.width && bbox.height ? bbox.width / bbox.height : 1
          return (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, maxWidth: 200, marginTop: 6 }}>
              <label className="panel-label" style={{ marginTop: 0 }}>{t('canvas.position')}</label>
              <RefPointPicker value={refPoint} onChange={setRefPoint} title={t('canvas.refPoint')} />
            </div>
            <div style={{ display: 'flex', gap: 6, maxWidth: 160 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>X</div>
                <WheelNumber data-prop="multiLeft" value={x0} precision={coordPrecision} onChange={(v) => multiSetPos(v, y0)} style={{ width: '100%' }} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>Y</div>
                <WheelNumber data-prop="multiTop" value={y0} precision={coordPrecision} onChange={(v) => multiSetPos(x0, v)} style={{ width: '100%' }} />
              </div>
            </div>
            <label className="panel-label">{t('canvas.size')}</label>
            <div style={{ display: 'flex', gap: 6, maxWidth: 160 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>W</div>
                <WheelNumber
                  data-prop="multiW"
                  value={bbox.width}
                  precision={coordPrecision}
                  onChange={(v) => multiSetSize(Math.max(1, v), aspectLock ? Math.max(1, v * whRatio) : bbox.height)}
                  style={{ width: '100%' }}
                />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>H</div>
                <WheelNumber
                  data-prop="multiH"
                  value={bbox.height}
                  precision={coordPrecision}
                  onChange={(v) => multiSetSize(aspectLock ? Math.max(1, v * hwRatio) : bbox.width, Math.max(1, v))}
                  style={{ width: '100%' }}
                />
              </div>
              <button
                type="button"
                className="icon-btn"
                title={t('canvas.aspectLock')}
                onClick={() => setAspectLock_(!aspectLock)}
                style={{ alignSelf: 'flex-end', marginBottom: 2, color: aspectLock ? 'var(--accent,#3b82f6)' : undefined }}
              >
                {aspectLock ? <Lock size={14} /> : <Unlock size={14} />}
              </button>
            </div>
            <label className="panel-label">{t('canvas.angle')}</label>
            <WheelNumber data-prop="multiAngle" value={rotationRef.current} onChange={(v) => multiSetAngle(v)} />
            <ColorField label={t('canvas.fill')} value={String(aggVal('fill') ?? '')} mixed={aggVal('fill') === undefined} onChange={(v) => setProp('fill', v)} />
            <ColorField label={t('canvas.stroke')} value={String(aggVal('stroke') ?? '')} mixed={aggVal('stroke') === undefined} onChange={(v) => setProp('stroke', v)} />
            <label className="panel-label">{t('canvas.strokeWidth')}</label>
            <WheelNumber min={0} value={aggVal('strokeWidth') === undefined ? NaN : Number(aggVal('strokeWidth'))} placeholder="" onChange={(v) => setProp('strokeWidth', Math.max(0, v))} />
            <label className="panel-label">{t('canvas.opacity')}</label>
            <WheelNumber
              min={0}
              max={100}
              value={aggVal('opacity') === undefined ? NaN : Number(aggVal('opacity')) * 100}
              placeholder=""
              onChange={(v) => setProp('opacity', Math.max(0, Math.min(100, v)) / 100)}
            />
            <label className="panel-label">{t('canvas.lineStyle')}</label>
            <select value={aggLineStyle} onChange={(e) => setLineStyle(e.target.value)} style={SELECT_STYLE}>
              <option value="solid">{t('canvas.lineStyleSolid')}</option>
              <option value="dashed">{t('canvas.lineStyleDashed')}</option>
              <option value="dotted">{t('canvas.lineStyleDotted')}</option>
            </select>
          </>
          )
        })()}
      </div>
    </div>
  )

  // Unified "Add" tool (Shift+A / toolbar button): a popover menu listing every
  // primitive (rect / ellipse / arrow / polygon / star / line / arc / text).
  // Selecting one drops the object at the current cursor (grid-snapped if on).
  // `addMenuStyle` selects the menu's appearance:
  //   - 'icon'  : the toolbar button keeps the original graphics-only grid.
  //   - 'text'  : Shift+A opens a text list with each item's shortcut key shown
  //              (the key letter is underlined inline in the English name).
  const [addMenuOpen, setAddMenuOpen] = useState(false)
  const [addMenuPos, setAddMenuPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [addMenuAnchor, setAddMenuAnchor] = useState<HTMLElement | null>(null)
  const [addMenuStyle, setAddMenuStyle] = useState<'icon' | 'text'>('icon')
  // Remembers the last primitive picked from the Add menu so a plain left-click
  // on the Add button re-uses it (right-click opens the full palette instead).
  const [lastAddKind, setLastAddKind] = useState<AddKind>('rect')
  // Mirror of addMenuOpen/Style for the keydown handler (runs in a [] effect and
  // would otherwise close over a stale value).
  const addMenuOpenRef = useRef(false)
  const addMenuStyleRef = useRef<'icon' | 'text'>('icon')
  useEffect(() => {
    addMenuOpenRef.current = addMenuOpen
    addMenuStyleRef.current = addMenuStyle
  }, [addMenuOpen, addMenuStyle])
  // Document / page settings (page size, editor view toggles) live in a
  // popover opened from a button at the bottom status bar of the canvas — they
  // are not per-object properties, so they don't belong in the right-hand
  // Properties panel.
  const [pageSettingsOpen, setPageSettingsOpen] = useState(false)
  // Page settings popover is split into tabs so the document-level options
  // don't all stack into one tall, scroll-heavy panel.
  const [pageTab, setPageTab] = useState<'grid' | 'page'>('grid')
  const toolbox = (
    <>
      <ToolButton
        icon={<MousePointer2 size={18} />}
        title={`${t('canvas.select')}（V）`}
        active={tool === 'select'}
        onClick={() => applyTool('select')}
      />
      <ToolButton
        icon={<Hand size={18} />}
        title={`${t('canvas.pan')}（H）`}
        active={tool === 'pan'}
        onClick={() => applyTool('pan')}
      />
      {!isPhoneWeb && (
        <ToolButton
          icon={<MousePointerSquareDashed size={18} />}
          title={`${t('canvas.directSelect')}（A）`}
          active={tool === 'direct'}
          onClick={() => applyTool('direct')}
        />
      )}
      <ToolButton
        icon={<Pipette size={18} />}
        title={`${t('canvas.eyedropper')}（I）`}
        active={tool === 'eyedropper'}
        onClick={() => applyTool('eyedropper')}
      />
      <ToolButton
        icon={<Pen size={18} />}
        title={`${t('canvas.pen')}（P）`}
        active={tool === 'pen'}
        onClick={() => applyTool('pen')}
      />
      <ToolButton
        icon={<Spline size={18} />}
        title={`${t('canvas.curvature')}（S）`}
        active={tool === 'curvature'}
        onClick={() => applyTool('curvature')}
      />
      <span ref={addBtnRef}>
      <ToolButton
        icon={<Shapes size={18} />}
        title={`${t('canvas.addTool')}（Shift+A）`}
        active={addMenuOpen}
        flyout
        // Left-click: re-use the last primitive picked from the Add menu.
        // useCursorStart=false so the placement starts at the next canvas click
        // (avoids a stale pre-seeded start left over from a prior menu open).
        onClick={() => beginAdd(lastAddKind, false)}
        // Right-click: expand the sub-level palette to pick a primitive.
        // clientX/Y come from the real contextmenu event on desktop AND from
        // the long-press stub on touch, so the menu always anchors at the
        // summon point (touch has no mousemove to seed mouseClientRef).
        onContextMenu={(e) => {
          e.preventDefault()
          mouseClientRef.current = { x: e.clientX, y: e.clientY }
          openAddMenu('icon', addBtnRef.current)
        }}
      />
      </span>
      <ToolButton
        icon={<FileImage size={18} />}
        title={t('canvas.placeImage')}
        active={false}
        onClick={() => placeImageInputRef.current?.click()}
      />
      <ToolButton
        icon={<Scissors size={18} />}
        title={`${t('canvas.cutTool')}（C）`}
        active={tool === 'cut'}
        onClick={() => applyTool('cut')}
      />
      <div style={{ height: 1, background: 'var(--border-tertiary)', margin: '3px 2px' }} />
    </>
  )

  // Document / page settings popover — opened from a button in the bottom
  // status bar of the canvas. Keeps page-size and editor-view controls out of
  // the per-object Properties panel.
  const pageSettingsPanel = (
    <div
      style={{
        width: 248,
        padding: 12,
        background: 'var(--bg-primary)',
        border: '0.5px solid var(--border-tertiary)',
        borderRadius: 10,
        boxShadow: '0 6px 22px rgba(0,0,0,0.22)',
        fontSize: 12,
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* Tab bar — groups the document-level settings into 2 pages so the
          popover stays compact instead of one long scroll. */}
      <div style={{ display: 'flex', gap: 4, marginBottom: 10 }}>
        {(['grid', 'page'] as const).map((k) => (
          <button
            key={k}
            type="button"
            className={`mini-btn${pageTab === k ? ' active' : ''}`}
            style={{ flex: 1, padding: '4px 2px' }}
            onClick={() => setPageTab(k)}
          >
            {t(k === 'grid' ? 'canvas.grid' : 'canvas.page')}
          </button>
        ))}
      </div>

      {pageTab === 'grid' && (
        <>
          <label className="panel-check">
            <input type="checkbox" checked={gridVisible} onChange={(e) => setGridVisible(e.target.checked)} />
            {t('canvas.grid')}
          </label>
          <label className="panel-check">
            <input type="checkbox" checked={snapToGrid} onChange={(e) => setSnapToGrid(e.target.checked)} />
            {t('canvas.snapToGrid')}
          </label>
          <label className="panel-check">
            <input
              type="checkbox"
              checked={smartGuides}
              onChange={(e) => setSmartGuides(e.target.checked)}
            />
            {t('canvas.smartGuides')}
          </label>
          {/* Grid spacing — controls how far apart the grid lines are drawn (and
              the quantisation step for Snap to grid). */}
          <div style={{ display: 'flex', gap: 6, marginTop: 6, alignItems: 'center' }}>
            <label className="panel-label">{t('canvas.grid')}</label>
            <ClearableNumber
              min={2}
              step={1}
              value={gridSize}
              onChange={(v) => setGridSize(Math.round(v))}
              style={{ width: 64 }}
            />
            <span className="panel-label">px</span>
          </div>
          {/* Arrow-key nudge distance for the selected object (Shift = 10×). */}
          <div style={{ display: 'flex', gap: 6, marginTop: 6, alignItems: 'center' }}>
            <label className="panel-label">{t('canvas.nudge')}</label>
            <ClearableNumber
              min={1}
              step={1}
              value={arrowStep}
              onChange={(v) => setArrowStep(Math.round(v))}
              style={{ width: 64 }}
            />
            <span className="panel-label">px</span>
          </div>
        </>
      )}

      {pageTab === 'page' && (
        <>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 4 }}>
            {t('canvas.page')}
          </div>
          <ColorField
            label={t('canvas.pageBackground')}
            value={pageColor}
            onChange={applyPageColor}
            allowTransparent={false}
          />

          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', marginTop: 10, marginBottom: 4 }}>
            {t('canvas.pageSize')}
          </div>
          <label className="panel-label">{t('canvas.journalPreset')}</label>
          <select
            value={
              allPresets.find((p) => {
                const { w, h } = presetToPx(p, exportDpi)
                return Math.abs(w - pageWpx) < 2 && Math.abs(h - pageHpx) < 2
              })?.id ?? ''
            }
            onChange={(e) => {
              const p = allPresets.find((x) => x.id === e.target.value)
              if (p) {
                const { w, h } = presetToPx(p, exportDpi)
                applyPageSize(w, h)
              }
            }}
            style={{ maxWidth: 220 }}
          >
            <option value="">{t('canvas.custom')}</option>
            {allPresets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <button className="mini-btn" style={{ marginTop: 6 }} onClick={saveCurrentAsPreset}>
            {t('canvas.savePreset')}
          </button>
          {/* Unit selector — now includes px for direct pixel entry. */}
          <div style={{ display: 'flex', gap: 6, marginTop: 6, alignItems: 'center' }}>
            <label className="panel-label">{t('canvas.unit')}</label>
            <select value={unit} onChange={(e) => setUnit(e.target.value as PageUnit)} style={{ width: 60 }}>
              <option value="px">px</option>
              <option value="cm">cm</option>
              <option value="mm">mm</option>
            </select>
          </div>
          {/* DPI moved to its own row at the front of the numeric controls,
              visually separated from the W/H numbers below. */}
          <div style={{ display: 'flex', gap: 6, marginTop: 6, alignItems: 'center' }}>
            <label className="panel-label">{t('canvas.dpi')}</label>
            <select value={String(exportDpi)} onChange={(e) => {
              const newDpi = Number(e.target.value)
              const mmW = pxToUnit(pageWpx, exportDpi, 'mm')
              const mmH = pxToUnit(pageHpx, exportDpi, 'mm')
              setExportDpi(newDpi)
              applyPageSize(mmToPx(mmW, newDpi), mmToPx(mmH, newDpi))
            }} style={{ width: 64 }}>
              <option value="150">150</option>
              <option value="300">300</option>
              <option value="600">600</option>
            </select>
          </div>
          {/* Coordinate decimal places — how many digits the W/H/X/Y inputs in the
              object panel show. Default 1 so fractional coordinates are visible. */}
          <div style={{ display: 'flex', gap: 6, marginTop: 6, alignItems: 'center' }}>
            <label className="panel-label">{t('canvas.coordPrecision')}</label>
            <select value={String(coordPrecision)} onChange={(e) => setCoordPrecision(Number(e.target.value))} style={{ width: 64 }}>
              <option value="0">0</option>
              <option value="1">1</option>
              <option value="2">2</option>
              <option value="3">3</option>
            </select>
          </div>
          {/* W and H each on its own row, with the active unit shown as a suffix. */}
          <div style={{ display: 'flex', gap: 6, marginTop: 6, alignItems: 'center' }}>
            <label className="panel-label" style={{ width: 16 }}>W</label>
            <ClearableNumber
              value={Number(pxToUnit(pageWpx, exportDpi, unit).toFixed(2))}
              onChange={(v) => applyPageSize(unitToPx(v, exportDpi, unit), pageHpx)}
              style={{ flex: 1, minWidth: 0 }}
            />
            <span className="panel-label">{unit}</span>
          </div>
          <div style={{ display: 'flex', gap: 6, marginTop: 6, alignItems: 'center' }}>
            <label className="panel-label" style={{ width: 16 }}>H</label>
            <ClearableNumber
              value={Number(pxToUnit(pageHpx, exportDpi, unit).toFixed(2))}
              onChange={(v) => applyPageSize(pageWpx, unitToPx(v, exportDpi, unit))}
              style={{ flex: 1, minWidth: 0 }}
            />
            <span className="panel-label">{unit}</span>
          </div>
          <label className="panel-check" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              checked={pageTransparent}
              onChange={(e) => {
                const v = e.target.checked
                pageTransparentRef.current = v
                setPageTransparent(v)
                const meta = fcRef.current?.getObjects().find((o) => (o as { name?: string }).name === '__pageMeta')
                if (meta) meta.set({ pageTransparent: v })
                scheduleSave()
              }}
            />
            {t('canvas.transparentExport')}
          </label>
        </>
      )}
    </div>
  )

  const toolbar = (
    <>
      <span className="module-label">Canvas</span>
      <button type="button" className="icon-btn" onClick={copySel} title={t('canvas.duplicateShortcut')}>
        <Copy size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={pasteClipboard} title={t('canvas.pasteShortcut')} disabled={!hasClip}>
        <Clipboard size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={cutSel} title={t('canvas.cutShortcut')}>
        <Scissors size={16} />
      </button>
      <span style={{ opacity: 0.4 }}>|</span>
      <button type="button" className="icon-btn" onClick={() => distribute('h')} title={`${t('canvas.distributeH')} (${formatShortcut({ mod: true, alt: true, key: 'H' })})`}>
        <AlignHorizontalSpaceBetween size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => distribute('v')} title={`${t('canvas.distributeV')} (${formatShortcut({ mod: true, alt: true, key: 'V' })})`}>
        <AlignVerticalSpaceBetween size={16} />
      </button>
      <span style={{ opacity: 0.4 }}>|</span>
      <button type="button" className="icon-btn" onClick={() => align('left')} title={`${t('canvas.alignLeft')} (${formatShortcut({ mod: true, shift: true, key: 'L' })})`}>
        <AlignHorizontalJustifyStart size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => align('hcenter')} title={`${t('canvas.alignHCenter')} (${formatShortcut({ mod: true, shift: true, key: 'M' })})`}>
        <AlignHorizontalJustifyCenter size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => align('right')} title={`${t('canvas.alignRight')} (${formatShortcut({ mod: true, shift: true, key: 'R' })})`}>
        <AlignHorizontalJustifyEnd size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => align('top')} title={`${t('canvas.alignTop')} (${formatShortcut({ mod: true, shift: true, key: 'T' })})`}>
        <AlignVerticalJustifyStart size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => align('vcenter')} title={`${t('canvas.alignVCenter')} (${formatShortcut({ mod: true, shift: true, key: 'C' })})`}>
        <AlignVerticalJustifyCenter size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => align('bottom')} title={`${t('canvas.alignBottom')} (${formatShortcut({ mod: true, shift: true, key: 'B' })})`}>
        <AlignVerticalJustifyEnd size={16} />
      </button>
      <span style={{ opacity: 0.4 }}>|</span>
      <button type="button" className="icon-btn" onClick={groupSel} title={t('canvas.groupShortcut')}>
        <GroupIcon size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={ungroup} title={t('canvas.ungroupShortcut')}>
        <Ungroup size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => flip('h')} title={`${t('canvas.flipHorizontal')} (${formatShortcut({ mod: true, shift: true, key: 'H' })})`}>
        <FlipHorizontal2 size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => flip('v')} title={`${t('canvas.flipVertical')} (${formatShortcut({ mod: true, shift: true, key: 'V' })})`}>
        <FlipVertical2 size={16} />
      </button>
      <span style={{ opacity: 0.4 }}>|</span>
      <button type="button" className="icon-btn" onClick={undoCanvas} title={t('canvas.undoShortcut')}>
        <Undo2 size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={redoCanvas} title={t('canvas.redoShortcut')}>
        <Redo2 size={16} />
      </button>
      <div className="fill" />
      <ExportButton
        title={t('canvas.export')}
        items={[
          { key: 'png', label: 'PNG' },
          ...(IS_WEB_BUILD ? [] : [{ key: 'svg', label: 'SVG' }]),
          { key: 'pdf', label: 'PDF' },
          ...(IS_WEB_BUILD ? [] : [{ key: 'eps', label: 'EPS' }]),
          ...(IS_WEB_BUILD ? [] : [{ key: 'tiff', label: 'TIFF' }]),
          { key: 'ppt', label: '→ PPT' },
          { key: 'articler', label: '→ Articler' },
        ]}
        onSelect={(k) => {
          if (k === 'ppt') void exportFigurePptx()
          else if (k === 'articler') exportFigureArticler()
          else exportVec(k as VectorFormat, exportDpi)
        }}
      />
    </>
  )

  return (
    <ViewerFrame toolbar={toolbar} toolbox={toolbox} panel={<PanelSplit top={outliner} bottom={properties} />} region="canvas">
      <div
        tabIndex={0}
        ref={workspaceRef}
        onKeyDown={onKeyDown}
        onContextMenu={onContextMenu}
        style={{ height: '100%', display: 'flex', flexDirection: 'column', outline: 'none', background: 'var(--canvas-surface, #e5e5e5)', position: 'relative' }}
      >
        {/* Live cursor coordinate read-out, pinned to the top-left of the
            workspace. Values are artboard-relative (page top-left = 0,0). */}
        <span ref={coordRef} className="coord-readout">
          X —  Y —
        </span>
        {cropMode && cropRef.current && (() => {
          const fc = fcRef.current
          const c = cropRef.current!
          const win = getCropWindow(c.obj)
          const zoom = fc ? fc.getZoom() : 1
          const sx = c.obj.scaleX || 1
          const sy = c.obj.scaleY || 1
          // Window centre in scene coords → viewport (canvas) coords.
          // getCenterPoint() already accounts for originX/Y (any anchor), and
          // the crop window centre is that plus win·scale.
          const cpt = c.obj.getCenterPoint()
          const sceneCx = cpt.x + win.left * sx
          const sceneCy = cpt.y + win.top * sy
          const pt = fc
            ? fabric.util.transformPoint(new Point(sceneCx, sceneCy), fc.viewportTransform)
            : new Point(sceneCx, sceneCy)
          const wpx = win.width * Math.abs(sx) * zoom
          const hpx = win.height * Math.abs(sy) * zoom
          const canvasEl = fc ? fc.lowerCanvasEl : null
          const rootEl = workspaceRef.current
          let ox = 0, oy = 0
          if (canvasEl && rootEl) {
            const cr = canvasEl.getBoundingClientRect()
            const rr = rootEl.getBoundingClientRect()
            ox = cr.left - rr.left
            oy = cr.top - rr.top
          }
          const left = pt.x + ox - wpx / 2
          const top = pt.y + oy - hpx / 2
          const HS = 14
          const handles: { id: string; x: number; y: number; cursor: string }[] = [
            { id: 'tl', x: 0, y: 0, cursor: 'nwse-resize' },
            { id: 'tr', x: wpx, y: 0, cursor: 'nesw-resize' },
            { id: 'bl', x: 0, y: hpx, cursor: 'nesw-resize' },
            { id: 'br', x: wpx, y: hpx, cursor: 'nwse-resize' },
            { id: 'ml', x: 0, y: hpx / 2, cursor: 'ew-resize' },
            { id: 'mr', x: wpx, y: hpx / 2, cursor: 'ew-resize' },
            { id: 'mt', x: wpx / 2, y: 0, cursor: 'ns-resize' },
            { id: 'mb', x: wpx / 2, y: hpx, cursor: 'ns-resize' },
          ]
          return (
            <div style={{ position: 'absolute', left: 0, top: 0, zIndex: 90 }}>
              {/* Floating action bar pinned BELOW the crop frame, centred on it. */}
              <div
                style={{
                  position: 'absolute', left: left + wpx / 2, top: top + hpx + 10, zIndex: 2,
                  transform: 'translateX(-50%)', display: 'flex', gap: 8,
                  alignItems: 'center', padding: '6px 10px', background: 'rgba(255,255,255,0.97)',
                  border: '0.5px solid var(--border-tertiary)', borderRadius: 8,
                  boxShadow: '0 2px 12px rgba(0,0,0,0.18)', fontSize: 13, whiteSpace: 'nowrap',
                }}
              >
                <span style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap', paddingRight: 8 }}>{t('canvas.cropHint')}</span>
                {/* Act on mousedown, not click — the crop overlay sits above the
                    canvas and a click could be swallowed by the drag listeners. */}
                <button
                  className="mini-btn"
                  style={{ padding: '6px 16px', fontSize: 13 }}
                  onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); resetCrop() }}
                >{t('canvas.resetCrop')}</button>
                <button
                  className="mini-btn"
                  style={{ padding: '6px 16px', fontSize: 13 }}
                  onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); exitCrop(false) }}
                >{t('canvas.cropCancel')}</button>
                <button
                  className="mini-btn"
                  style={{ padding: '6px 16px', fontSize: 13, background: 'var(--accent,#3b82f6)', color: '#fff', borderColor: 'transparent' }}
                  onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); exitCrop(true) }}
                >
                  {t('canvas.cropFinish')}
                </button>
              </div>
              {/* Crop frame: dims everything outside, drag inside to pan. */}
              <div
                onMouseDown={(e) => cropOnMouseDown(e, null)}
                style={{
                  position: 'absolute', left, top, width: wpx, height: hpx, cursor: 'move',
                  boxShadow: '0 0 0 3000px rgba(0,0,0,0.45)', border: '1.5px solid #fff',
                  outline: '1px solid rgba(0,0,0,0.5)', touchAction: 'none',
                }}
              >
                {handles.map((h) => (
                  <div
                    key={h.id}
                    onMouseDown={(e) => cropOnMouseDown(e, h.id)}
                    style={{
                      position: 'absolute', left: h.x - HS / 2, top: h.y - HS / 2, width: HS, height: HS,
                      cursor: h.cursor, background: '#fff', border: '1.5px solid #2563eb',
                      borderRadius: 3, boxSizing: 'border-box', touchAction: 'none',
                    }}
                  />
                ))}
              </div>
            </div>
          )
        })()}
        {pageSettingsOpen && (
          <>
            <div
              style={{ position: 'fixed', inset: 0, zIndex: 49 }}
              onMouseDown={() => setPageSettingsOpen(false)}
              onContextMenu={(e) => {
                e.preventDefault()
                setPageSettingsOpen(false)
              }}
            />
            {/* Popover opens upward from the Page button in the bottom status bar. */}
            <div style={{ position: 'absolute', bottom: 34, left: 6, zIndex: 50 }}>
              {pageSettingsPanel}
            </div>
          </>
        )}
        {tableDialogOpen && (
          <>
            {/* Click-away backdrop closes the table dialog. */}
            <div
              style={{ position: 'fixed', inset: 0, zIndex: 49, background: 'rgba(0,0,0,0.25)' }}
              onMouseDown={() => setTableDialogOpen(false)}
              onContextMenu={(e) => {
                e.preventDefault()
                setTableDialogOpen(false)
              }}
            />
            <div
              style={{
                position: 'fixed',
                left: '50%',
                top: '50%',
                transform: 'translate(-50%, -50%)',
                zIndex: 50,
                width: 280,
                padding: 16,
                background: 'var(--bg-primary)',
                border: '0.5px solid var(--border-tertiary)',
                borderRadius: 10,
                boxShadow: '0 8px 30px rgba(0,0,0,0.3)',
                fontSize: 12,
              }}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 12, color: 'var(--text-primary)' }}>
                {t('canvas.insertTable')}
              </div>
              <div style={{ display: 'flex', gap: 16, marginBottom: 16 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
                  <span className="panel-label">{t('canvas.tableRows')}</span>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={tableRows}
                    onChange={(e) =>
                      setTableRows(Math.max(1, Math.min(50, parseInt(e.target.value || '1', 10) || 1)))
                    }
                    style={{
                      width: '100%',
                      padding: '6px 8px',
                      borderRadius: 6,
                      border: '0.5px solid var(--border-tertiary)',
                      background: 'var(--bg-secondary)',
                      color: 'var(--text-primary)',
                      fontSize: 13,
                      fontFamily: 'inherit',
                    }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
                  <span className="panel-label">{t('canvas.tableCols')}</span>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={tableCols}
                    onChange={(e) =>
                      setTableCols(Math.max(1, Math.min(50, parseInt(e.target.value || '1', 10) || 1)))
                    }
                    style={{
                      width: '100%',
                      padding: '6px 8px',
                      borderRadius: 6,
                      border: '0.5px solid var(--border-tertiary)',
                      background: 'var(--bg-secondary)',
                      color: 'var(--text-primary)',
                      fontSize: 13,
                      fontFamily: 'inherit',
                    }}
                  />
                </label>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  onClick={() => setTableDialogOpen(false)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 6,
                    border: '0.5px solid var(--border-tertiary)',
                    background: 'transparent',
                    color: 'var(--text-secondary)',
                    fontSize: 13,
                    fontFamily: 'inherit',
                    cursor: 'pointer',
                  }}
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const fc = fcRef.current
                    let pt = tablePlacePtRef.current
                    if (!pt && fc) {
                      // Fallback: centre of the current viewport (scene coords).
                      const vpt = fc.viewportTransform ?? [1, 0, 0, 1, 0, 0]
                      const z = vpt[0] || 1
                      pt = { x: (-vpt[4] + (fc.getWidth() || 0) / 2) / z, y: (-vpt[5] + (fc.getHeight() || 0) / 2) / z }
                    }
                    insertTable(tableRows, tableCols, pt ?? { x: 0, y: 0 })
                    setTableDialogOpen(false)
                  }}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 6,
                    border: 'none',
                    background: 'var(--accent, #2563eb)',
                    color: '#fff',
                    fontSize: 13,
                    fontFamily: 'inherit',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {t('canvas.insertTable')}
                </button>
              </div>
            </div>
          </>
        )}
        {addMenuOpen && (
          <PortalFlyout
            mode={addMenuAnchor ? 'anchor-right' : 'cursor'}
            anchor={addMenuAnchor}
            cursor={addMenuPos}
            onClose={() => setAddMenuOpen(false)}
          >
            {addMenuStyle === 'text' ? (
              // Text list (Shift+A): each row shows the name with the shortcut
              // key underlined inline (English), plus a <kbd> badge.
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                  padding: 4,
                  minWidth: 168,
                  background: 'var(--bg-primary)',
                  border: '0.5px solid var(--border-tertiary)',
                  borderRadius: 8,
                  boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
                }}
              >
                {addItems.map((it) => (
                  <button
                    key={it.kind}
                    type="button"
                    onClick={() => {
                      setAddMenuOpen(false)
                      if (it.kind === 'table') { openTableDialog(); return }
                      if (it.kind === 'text' || it.kind === 'formula') {
                        // Arm placement; the NEXT canvas click chooses the
                        // position (Shift+A no longer drops at the menu cursor).
                        beginAdd(it.kind, true)
                        return
                      }
                      setLastAddKind(it.kind)
                      beginAdd(it.kind, true)
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '6px 8px',
                      background: 'transparent',
                      border: 'none',
                      borderRadius: 6,
                      cursor: 'pointer',
                      color: 'var(--text-primary)',
                      fontSize: 13,
                      fontFamily: 'inherit',
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-hover)' }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {it.icon}
                      <span>{renderAddLabel(it)}</span>
                    </span>
                    <kbd
                      style={{
                        fontFamily: 'inherit',
                        fontSize: 11,
                        padding: '1px 5px',
                        border: '0.5px solid var(--border-tertiary)',
                        borderRadius: 4,
                        background: 'var(--bg-secondary)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      {it.key}
                    </kbd>
                  </button>
                ))}
              </div>
            ) : (
              // Graphics grid (toolbar button): keep the original icon-only menu.
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2, 1fr)',
                  gap: 4,
                  padding: 6,
                  background: 'var(--bg-primary)',
                  border: '0.5px solid var(--border-tertiary)',
                  borderRadius: 8,
                  boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
                }}
              >
                {addItems.map((it) => (
                  <ToolButton
                    key={it.kind}
                    icon={it.icon}
                    title={it.title}
                    onClick={() => {
                      setAddMenuOpen(false)
                      if (it.kind === 'table') { openTableDialog(); return }
                      if (it.kind === 'text' || it.kind === 'formula') {
                        // Arm placement; the NEXT canvas click chooses the
                        // position (Shift+A no longer drops at the menu cursor).
                        beginAdd(it.kind, true)
                        return
                      }
                      setLastAddKind(it.kind)
                      beginAdd(it.kind, false)
                    }}
                  />
                ))}
              </div>
            )}
          </PortalFlyout>
        )}
        <div
          ref={scrollRef}
          style={{
            flex: 1,
            minHeight: 0,
            overflow: 'hidden',
            position: 'relative',
            // Gray "workspace" behind the page. Matches the Fabric pasteboard
            // (`--canvas-surface` mirrors pasteboardColor), so any transient gap
            // before the element is resized is invisible instead of showing a
            // white strip. Darker than the page rect so the user's page reads as
            // a distinct surface on top.
            // The canvas element is sized exactly to this container (see
            // resizeToWorkspace), and all navigation is done via the Fabric
            // viewport transform (wheel/drag/custom scrollbars). `overflow:hidden`
            // (not `auto`) is essential: `auto` would let a LARGER-than-viewport
            // page make the canvas overflow and spawn NATIVE scrollbars that
            // overlap the custom thin scrollbars at the corner.
            background: 'var(--canvas-surface, #e5e5e5)',
          }}
        >
          <canvas
            ref={elRef}
            style={{
              display: 'block',
              outline: 'none',
              background: 'transparent',
            }}
          />
          {ready && (
            <CanvasScrollbars
              fcRef={fcRef}
              docId={docId}
              scheduleSave={scheduleSave}
            />
          )}
        </div>
        {ready && (
          <div
            style={{
              flex: '0 0 auto',
              height: 28,
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              padding: '0 8px',
              fontSize: 12,
              color: 'var(--text-tertiary)',
              background: 'var(--bg-secondary)',
              borderTop: '0.5px solid var(--border-tertiary)',
            }}
          >
            {/* Page / document settings — opens a popover (upward) with page
                size and grid/guide toggles. These are
                document-level, not per-object properties. */}
            <button
              title={t('canvas.pageSettings')}
              onClick={() => setPageSettingsOpen((v) => !v)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                height: 20,
                padding: '0 8px',
                fontSize: 12,
                fontWeight: 600,
                color: pageSettingsOpen ? 'var(--accent)' : 'var(--text-secondary)',
                background: pageSettingsOpen ? 'var(--bg-primary)' : 'transparent',
                border: `0.5px solid ${pageSettingsOpen ? 'var(--accent)' : 'var(--border-tertiary)'}`,
                borderRadius: 6,
                cursor: 'pointer',
              }}
            >
              <FileText size={14} />
              {t('canvas.page')}
            </button>
            <ExtraInfoButton width={360}>
              {/* Inherited info chunks — one block per figure exported to this
                  canvas from another viewer. Editable / deletable as a whole. */}
              <CanvasNoteChunksPanel docId={docId} onSelectFigures={selectChunkFigures} />
              <div className="panel-label" style={{ marginBottom: 4 }}>{t('canvas.imageNote')}</div>
              <textarea
                value={docNote}
                placeholder={t('canvas.imageNotePlaceholder')}
                onChange={(e) => setDocNote(docId, e.target.value)}
                rows={6}
                style={{
                  width: '100%',
                  resize: 'none',
                  overflowY: 'auto',
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: '0.5px solid var(--border-tertiary)',
                  background: 'var(--bg-secondary)',
                  color: 'var(--text-primary)',
                  fontSize: 12,
                  fontFamily: 'inherit',
                  boxSizing: 'border-box',
                }}
              />
              <div style={{ marginTop: 6, color: 'var(--text-tertiary)', fontSize: 11, lineHeight: 1.4 }}>
                {t('graph.pageNoteHint')}
              </div>
            </ExtraInfoButton>
            <div className="fill" />
            {/* Zoom controls — vector-editor-style. Wheel zooms toward the cursor;
                +/- zoom about the viewport centre, the % button resets to 100%. */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button className="icon-btn" title={t('canvas.zoomOut')} onClick={() => zoomAtCenter(1 / 1.25)}>
                <ZoomOut size={15} />
              </button>
              <button
                className="icon-btn"
                title={t('canvas.resetZoom')}
                style={{ minWidth: 52, fontVariantNumeric: 'tabular-nums' }}
                onClick={resetZoom}
              >
                {zoomPct}%
              </button>
              <button className="icon-btn" title={t('canvas.zoomIn')} onClick={() => zoomAtCenter(1.25)}>
                <ZoomIn size={15} />
              </button>
              <button className="icon-btn" title={t('canvas.fit')} onClick={fitToContent}>
                <Maximize2 size={15} />
              </button>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, marginLeft: 4 }}>
                <input
                  ref={gotoXRef}
                  className="coord-input"
                  type="number"
                  placeholder="X"
                  title={t('canvas.goToCoordinate')}
                  style={{ width: 72, height: 24, padding: '0 6px', fontVariantNumeric: 'tabular-nums' }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') goToCoordinate(Number(gotoXRef.current?.value || 0), Number(gotoYRef.current?.value || 0))
                  }}
                />
                <input
                  ref={gotoYRef}
                  className="coord-input"
                  type="number"
                  placeholder="Y"
                  style={{ width: 72, height: 24, padding: '0 6px', fontVariantNumeric: 'tabular-nums' }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') goToCoordinate(Number(gotoXRef.current?.value || 0), Number(gotoYRef.current?.value || 0))
                  }}
                />
                <button
                  className="icon-btn"
                  title={t('canvas.goToCoordinate')}
                  onClick={() => goToCoordinate(Number(gotoXRef.current?.value || 0), Number(gotoYRef.current?.value || 0))}
                >
                  <Crosshair size={15} />
                </button>
              </span>
            </div>
          </div>
        )}
      </div>
      <input
        ref={placeImageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/jpg,image/webp,image/gif,image/svg+xml,.svg"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) placeImage(f)
          e.target.value = ''
        }}
      />
      {menu && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 9998 }}
            onMouseDown={closeMenu}
            onContextMenu={(e) => {
              e.preventDefault()
              closeMenu()
            }}
          />
          <div className="ctx-menu" style={{ left: menu.x, top: menu.y }}>
            <button className="ctx-item" onClick={() => { selectAll(); closeMenu() }}>
              {t('canvas.selectAll')}
            </button>
            {sel && isMulti && (
              <button className="ctx-item" onClick={() => { groupSel(); closeMenu() }}>
                {t('canvas.group')}
              </button>
            )}
            {sel && sel.type === 'group' && (
              <button className="ctx-item" onClick={() => { ungroup(); closeMenu() }}>
                {t('canvas.ungroup')}
              </button>
            )}
            <button className="ctx-item" onClick={() => { flip('h'); closeMenu() }}>
              {t('canvas.flipHorizontal')}
            </button>
            <button className="ctx-item" onClick={() => { flip('v'); closeMenu() }}>
              {t('canvas.flipVertical')}
            </button>
            {sel && sel.type === 'image' && (
              <>
                <button className="ctx-item" onClick={() => { enterCrop(); closeMenu() }}>
                  {t('canvas.cropImage')}
                </button>
                <button
                  className="ctx-item"
                  onClick={() => {
                    resetCropToOriginal(sel as LinkedImage)
                    fcRef.current?.renderAll()
                    scheduleSave()
                    bump()
                    closeMenu()
                  }}
                >
                  {t('canvas.resetCrop')}
                </button>
              </>
            )}
            {sel && isMulti && (
              <>
                <button className="ctx-item" onClick={() => { distribute('h'); closeMenu() }}>
                  {t('canvas.distributeH')}
                </button>
                <button className="ctx-item" onClick={() => { distribute('v'); closeMenu() }}>
                  {t('canvas.distributeV')}
                </button>
              </>
            )}
            {joinPair && (
              <button className="ctx-item" onClick={() => { joinTwoSelectedPaths(); closeMenu() }}>
                {t('canvas.joinPaths')}
              </button>
            )}
            {booleanPair && (
              <>
                <div className="ctx-sep" />
                <div className="ctx-label" style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-tertiary)', padding: '4px 10px 2px' }}>{t('canvas.boolean')}</div>
                <button className="ctx-item" onClick={() => { applyBoolean('unite'); closeMenu() }}>
                  {t('canvas.unite')}
                </button>
                <button className="ctx-item" onClick={() => { applyBoolean('subtract'); closeMenu() }}>
                  {t('canvas.subtract')}
                </button>
                <button className="ctx-item" onClick={() => { applyBoolean('intersect'); closeMenu() }}>
                  {t('canvas.intersect')}
                </button>
                <button className="ctx-item" onClick={() => { applyBoolean('exclude'); closeMenu() }}>
                  {t('canvas.exclude')}
                </button>
              </>
            )}
            <button className="ctx-item" onClick={() => { layer('top'); closeMenu() }}>
              {t('canvas.bringToFront')}
            </button>
            <button className="ctx-item" onClick={() => { layer('bottom'); closeMenu() }}>
              {t('canvas.sendToBack')}
            </button>
            <button className="ctx-item" onClick={() => { layer('up'); closeMenu() }}>
              {t('canvas.bringForward')}
            </button>
            <button className="ctx-item" onClick={() => { layer('down'); closeMenu() }}>
              {t('canvas.sendBackward')}
            </button>
            <div className="ctx-sep" />
            <button className="ctx-item" onClick={() => { copySel(); closeMenu() }}>
              {t('canvas.duplicate')}
            </button>
            <button className="ctx-item" onClick={() => { cutSel(); closeMenu() }}>
              {t('canvas.cut')}
            </button>
            <button className="ctx-item" onClick={() => { delSel(); closeMenu() }}>
              {t('canvas.delete')}
            </button>
          </div>
        </>
      )}
      {outlinerMenu && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 9998 }}
            onMouseDown={closeOutlinerMenu}
            onContextMenu={(e) => {
              e.preventDefault()
              closeOutlinerMenu()
            }}
          />
          <div className="ctx-menu" style={{ left: outlinerMenu.x, top: outlinerMenu.y }}>
            {ctxRow(
              t('canvas.newFolder'),
              undefined,
              () => {
                closeOutlinerMenu()
                newFolder()
              },
              newFolderIcon,
            )}
            {/* Add Shape (空白处右键也可用): 打开与左侧工具箱 Add 工具相同的
                图形选择面板；选一种图形后需在画布上点起点、再点终点才落图
                （beginAdd(kind,false) 的两段式放置），与 Shift+A 行为一致。
                菜单锚定在右键点击处。 */}
            {ctxRow(
              t('canvas.addTool'),
              undefined,
              () => {
                mouseClientRef.current = { x: outlinerMenu!.x, y: outlinerMenu!.y }
                closeOutlinerMenu()
                openAddMenu('icon')
              },
              <Shapes size={14} />,
            )}
            {outlinerMenu.target && (
              <>
                <div className="ctx-sep" />
                {ctxRow(t('canvas.rename'), undefined, () => {
                  const { o, idx } = outlinerMenu!.target!
                  closeOutlinerMenu()
                  setEditObj({ idx, val: objLabel(o) })
                })}
                {/* "Move" opens a submenu of reparent targets: every
                    folder/group, plus a "Background" entry to leave all
                    folders. The actual move reuses `reparent`, which preserves
                    absolute position. */}
                {ctxRow(t('canvas.move'), 'M', () => {
                  const m = outlinerMenu!
                  closeOutlinerMenu()
                  setMoveMenu({ x: m.x, y: m.y, source: m.target!.o })
                })}
                {ctxRow(t('canvas.copy'), 'Cmd/Ctrl+C', () => {
                  const { o } = outlinerMenu!.target!
                  closeOutlinerMenu()
                  selectObj(o)
                  copyToClipboard()
                })}
                {ctxRow(t('canvas.paste'), 'Cmd/Ctrl+V', () => {
                  closeOutlinerMenu()
                  pasteClipboard()
                })}
                {ctxRow(t('canvas.copyPaste'), 'Shift+D', () => {
                  const { o } = outlinerMenu!.target!
                  closeOutlinerMenu()
                  selectObj(o)
                  copySel()
                })}
                {ctxRow(t('canvas.delete'), 'X', () => {
                  const { o } = outlinerMenu!.target!
                  closeOutlinerMenu()
                  removeObj(o)
                })}
                {/* Batch rename: when 2+ Outliner rows are selected (e.g. the
                    right-clicked row is part of a multi-selection), offer to
                    rename all of them at once via the batch-rename dialog. */}
                {outlinerSel.length >= 2 && (
                  <>
                    <div className="ctx-sep" />
                    {ctxRow(t('canvas.batchRename'), 'Ctrl/⌘+F2', () => {
                      closeOutlinerMenu()
                      openBatchRename()
                    })}
                  </>
                )}
              </>
            )}
          </div>
        </>
      )}
      {batchRenameOpen && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 9998, background: 'rgba(0,0,0,0.25)' }}
            onMouseDown={() => setBatchRenameOpen(false)}
            onContextMenu={(e) => { e.preventDefault(); setBatchRenameOpen(false) }}
          />
          <div
            className="ctx-menu"
            style={{ left: '50%', top: '38%', transform: 'translate(-50%, -50%)', minWidth: 260, zIndex: 9999 }}
          >
            <div
              className="ctx-label"
              style={{ fontSize: 11, fontWeight: 700, padding: '6px 10px 4px' }}
            >
              {t('canvas.batchRename')}
            </div>
            <div style={{ padding: '4px 10px 10px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <input
                className="layer-rename"
                autoFocus
                value={batchName}
                placeholder={t('explorer.batchRenameBase')}
                onChange={(e) => setBatchName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') applyBatchRename()
                  else if (e.key === 'Escape') setBatchRenameOpen(false)
                }}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={batchSuffix}
                  onChange={(e) => setBatchSuffix(e.target.checked)}
                />
                {t('canvas.addIndexSuffix')}
              </label>
              <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                <button className="mini-btn" style={{ flex: 1 }} onClick={() => setBatchRenameOpen(false)}>
                  {t('common.cancel')}
                </button>
                <button className="mini-btn primary" style={{ flex: 1 }} onClick={applyBatchRename}>
                  {t('explorer.batchRenameApply')}
                </button>
              </div>
            </div>
          </div>
        </>
      )}
      {moveMenu && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 9998 }}
            onMouseDown={closeMoveMenu}
            onContextMenu={(e) => {
              e.preventDefault()
              closeMoveMenu()
            }}
          />
          <div className="ctx-menu" style={{ left: moveMenu.x, top: moveMenu.y }}>
            <div
              className="ctx-label"
              style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-tertiary)', padding: '4px 10px 2px' }}
            >
              {t('canvas.moveTo')}
            </div>
            {(() => {
              const targets = collectReparentTargets(moveMenu.source)
              if (targets.length === 0) {
                return (
                  <div className="ctx-item" style={{ opacity: 0.5, cursor: 'default' }}>
                    {t('canvas.noMoveTargets')}
                  </div>
                )
              }
              return targets.map((tg) => (
                <button
                  key={(tg as unknown as { id?: string }).id ?? (tg as { name?: string }).name ?? String(tg)}
                  className="ctx-item"
                  onClick={() => {
                    reparent(moveMenu.source, tg)
                    closeMoveMenu()
                  }}
                >
                  {objLabel(tg)}
                </button>
              ))
            })()}
            <div className="ctx-sep" />
            {ctxRow(t('canvas.moveToBackground'), undefined, () => {
              reparent(moveMenu.source, null)
              closeMoveMenu()
            })}
            {ctxRow(t('canvas.newFolder'), undefined, () => {
              // Create a fresh folder and drop the selected object straight into
              // it. reparent() preserves the object's absolute position, so it
              // doesn't jump; then re-select it so behaviour matches the other
              // "move to target" entries (the source stays selected).
              const folder = newFolder()
              if (folder) {
                reparent(moveMenu.source, folder)
                selectObj(moveMenu.source)
              }
              closeMoveMenu()
            }, newFolderIcon)}
          </div>
        </>
      )}
      {/* Export modal + toast portal. Canvas itself only ever notify()s (crop
          rotate hint, image load errors, chunk select hints) — without this
          portal every one of those toasts silently no-opped. */}
      <CanvasExportUI />
    </ViewerFrame>
  )
}
