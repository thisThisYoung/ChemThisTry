/**
 * FlowViewer — first-party built-in React Flow diagram editor (@xyflow/react).
 *
 * This replaces the old Draw.io (diagrams.net) iframe embed. The diagram model
 * is a small JSON document persisted on `doc.flow` as `{ "nodes": [...],
 * "edges": [...] }` (Node/Edge objects from @xyflow/react). Undo/Redo is wired
 * into the global history store (history.push on every meaningful gesture,
 * 250ms coalescing window), and Export (incl. → Canvas) emits a clean,
 * dependency-free SVG built from the model.
 *
 * Why a self-built editor instead of the Draw.io iframe:
 *   - No multi-megabyte iframe reload on every new Flow doc (instant open).
 *   - No global CSS / overlay pollution from the embedded editor.
 *   - One consistent tech stack (React) across all viewers.
 *   - Full control over the export SVG (clean markup the Canvas can re-import).
 *
 * Feature set:
 *   - Canvas (pan/zoom/grid/minimap/controls) with snap-to-grid.
 *   - Left shape toolbox: rectangle / rounded box / ellipse / diamond /
 *     parallelogram / hexagon / cylinder / text (drag or click to add).
 *   - Connect by dragging handles; double-click to edit text; delete; clear.
 *   - Per-node style panel (fill / border / border width / font size / bold /
 *     italic / text color).
 *   - Per-edge style panel (label / color / width / dashed / arrow / path:
 *     smooth | smoothstep | step).
 *   - Global shortcuts: Cmd/Ctrl+Z undo, +Shift+Z / +Y redo, +D duplicate,
 *     +C / +V copy / paste (cross-document; new ids assigned on paste).
 *   - Clean SVG export with faithful node + edge styling.
 */
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  Fragment,
} from 'react'
import type {
  CSSProperties,
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from 'react'
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  Handle,
  Position,
  NodeResizer,
  ConnectionMode,
  PanOnScrollMode,
  MarkerType,
  applyNodeChanges,
  applyEdgeChanges,
  addEdge,
  useReactFlow,
  BaseEdge,
  getSmoothStepPath,
  type Node,
  type Edge,
  type NodeProps,
  type EdgeProps,
  type NodeChange,
  type EdgeChange,
  type Connection,
  EdgeLabelRenderer,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useProjectStore } from '../../store/projectStore'
import ViewerFrame, { ViewerStatusBar, ExtraInfoButton } from '../../components/workspace/ViewerFrame'
import { PanelSplit } from '../../components/workspace/PanelSplit'
import { useCanvasExportStore, CanvasExportUI } from '../../lib/canvasExport'
import { requestArticlerInsert } from '../../lib/articlerExport'
import { exportVector, svgToPngDataUrl, insertIntoPowerPoint, type VectorFormat } from '../../lib/vectorExport'
import { IS_WEB_BUILD } from '../../lib/webExport'
import { formatShortcut } from '../../lib/shortcut'
import { history } from '../../store/historyStore'
import { flowClipboard } from './flowClipboard'
import { useT } from '../../i18n'
import { ExportButton } from '../../components/common/ExportButton'
import { ColorField } from '../../components/common/ColorField'
import {
  FLOW_TEMPLATES,
  flowToDrawio,
  drawioToFlow,
  downloadText,
} from './flowExtras'
import {
  X,
  GripVertical,
  Eye,
  EyeOff,
  Lock,
  Unlock,
  Copy,
  Clipboard,
  Scissors,
  Trash2,
  Eraser,
  AlignHorizontalSpaceBetween,
  AlignVerticalSpaceBetween,
  AlignHorizontalJustifyStart,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignVerticalJustifyStart,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  Group as GroupIcon,
  Ungroup,
  Plus,
  Spline,
  Search,
  FileUp,
  FileDown,
  LayoutTemplate,
  Box,
  FileText,
  FlipHorizontal2,
  FlipVertical2,
} from 'lucide-react'

// ---------------------------------------------------------------------------
// Model types
// ---------------------------------------------------------------------------

export type ShapeKind =
  | 'rect'
  | 'roundedRect'
  | 'ellipse'
  | 'diamond'
  | 'parallelogram'
  | 'hexagon'
  | 'cylinder'
  | 'text'
  | 'container'
  | 'image'
  | 'richtext'
  | 'table'

export type FlowPathType = 'straight' | 'smooth' | 'smoothstep' | 'step'

/** A cardinal side of a node (used for connection handles). */
export type Side = 'top' | 'right' | 'bottom' | 'left'

/** Connector anchor definitions sitting exactly ON the node perimeter: 8
 *  cardinal points (corners + edge midpoints) plus 8 quarter points (1/4 & 3/4
 *  of each edge). Drag any of them to start a connector; the endpoint follows
 *  the cursor and drops onto a node (or onto blank canvas → a new connected
 *  node, draw.io-style). */
function connectAnchorDefs(w: number, h: number) {
  return [
    { key: 'tl', x: 0, y: 0 },
    { key: 't', x: w / 2, y: 0 },
    { key: 'tr', x: w, y: 0 },
    { key: 'r', x: w, y: h / 2 },
    { key: 'br', x: w, y: h },
    { key: 'b', x: w / 2, y: h },
    { key: 'bl', x: 0, y: h },
    { key: 'l', x: 0, y: h / 2 },
    { key: 'tq1', x: w / 4, y: 0 },
    { key: 'tq2', x: (3 * w) / 4, y: 0 },
    { key: 'rq1', x: w, y: h / 4 },
    { key: 'rq2', x: w, y: (3 * h) / 4 },
    { key: 'bq1', x: w / 4, y: h },
    { key: 'bq2', x: (3 * w) / 4, y: h },
    { key: 'lq1', x: 0, y: h / 4 },
    { key: 'lq2', x: 0, y: (3 * h) / 4 },
  ]
}

/** Quick-create arrow buttons that float OUTSIDE the node (just beyond each of
 *  the four edges). Clicking one opens a shape menu to spawn a connected node
 *  in that direction (draw.io-style). */
function connectArrowDefs(w: number, h: number) {
  const OUT = 18
  return [
    { key: 'top', dir: 'top' as Side, x: w / 2, y: -OUT },
    { key: 'right', dir: 'right' as Side, x: w + OUT, y: h / 2 },
    { key: 'bottom', dir: 'bottom' as Side, x: w / 2, y: h + OUT },
    { key: 'left', dir: 'left' as Side, x: -OUT, y: h / 2 },
  ]
}

export type FlowEdgeData = {
  label?: string
  /** Where the edge label sits along the connector: start / middle / end. */
  labelPos?: 'start' | 'middle' | 'end'
  stroke?: string
  strokeWidth?: number
  dashed?: boolean
  /** End arrow (default true). Kept as `arrow` for backward compatibility. */
  arrow?: boolean
  /** Start arrow (default false). */
  startArrow?: boolean
  pathType?: FlowPathType
  /** Flow-space waypoints (manual routing) — empty/absent = auto path. */
  points?: { x: number; y: number }[]
} & Record<string, unknown>

/**
 * Node data. The `& Record<string, unknown>` keeps it assignable to React
 * Flow's `Node<T extends Record<string, unknown>>` constraint.
 */
export type FlowNodeData = {
  shape: ShapeKind
  label: string
  fill: string
  stroke: string
  strokeWidth: number
  fontSize: number
  bold: boolean
  italic: boolean
  textColor: string
  width: number
  height: number
  /** Group id (Group / Ungroup). Nodes sharing a group move/select together. */
  group?: string
  /** Layer id this node belongs to (Layers panel). */
  layer?: string
  /** Per-node visibility (Outliner eye toggle). */
  hidden?: boolean
  /** Per-node lock (Outliner lock toggle — not selectable/draggable on canvas). */
  locked?: boolean
  /** Custom connection points (relative to the node's top-left). Drawn as
   *  draggable/connectable handles; a connector can start or end on any of
   *  them, not just the four perimeter edges. */
  connectPoints?: { id: string; x: number; y: number }[]
  /** Embedded image (data URL) — turns the node into an image object. */
  image?: string
  /** Rich-text HTML content (contentEditable node). */
  richText?: string
  /** Table object: rows × cols grid of cell text. */
  table?: { rows: number; cols: number; cells: string[][] }
  /** Marks this node as a container (its children move with it). */
  container?: boolean
  /** Parent container id (node follows the container's drag). */
  parent?: string
  /** Container header height (title band). */
  headerHeight?: number
  /** Mirror flags toggled by Cmd/Ctrl+Shift+H (horizontal) / +Shift+V (vertical). */
  flippedH?: boolean
  flippedV?: boolean
} & Record<string, unknown>

export type FlowNode = Node<FlowNodeData, 'shape'>
export type FlowEdge = Edge<FlowEdgeData>

/** A named, toggleable layer (visibility + lock). */
export interface FlowLayer {
  id: string
  name: string
  visible: boolean
  locked: boolean
}

export interface FlowModel {
  nodes: FlowNode[]
  edges: FlowEdge[]
  layers?: FlowLayer[]
}

const DEFAULT_LAYER_ID = 'L1'
function defaultLayers(): FlowLayer[] {
  return [{ id: DEFAULT_LAYER_ID, name: 'Layer 1', visible: true, locked: false }]
}


const SHAPE_MIME = 'application/ctt-flow-shape'
const DEFAULT_FILL = '#f8fafc'
const DEFAULT_STROKE = '#334155'
const STROKE_W = 2

const DEFAULT_SIZE: Record<ShapeKind, { width: number; height: number }> = {
  rect: { width: 120, height: 60 },
  roundedRect: { width: 120, height: 60 },
  ellipse: { width: 112, height: 74 },
  diamond: { width: 124, height: 84 },
  parallelogram: { width: 132, height: 60 },
  hexagon: { width: 132, height: 70 },
  cylinder: { width: 92, height: 96 },
  text: { width: 120, height: 32 },
  container: { width: 240, height: 160 },
  image: { width: 160, height: 120 },
  richtext: { width: 180, height: 90 },
  table: { width: 220, height: 140 },
}

const DEFAULT_LABEL: Record<ShapeKind, string> = {
  rect: 'Process',
  roundedRect: 'Process',
  ellipse: 'Start / End',
  diamond: 'Decision',
  parallelogram: 'Input / Output',
  hexagon: 'Prepare',
  cylinder: 'Database',
  text: 'Label',
  container: 'Container',
  image: '',
  richtext: 'Rich text',
  table: '',
}

// ---------------------------------------------------------------------------
// Style presets (themes) — one-click whole-diagram color schemes.
// ---------------------------------------------------------------------------
export type FlowPreset = {
  id: string
  node: Pick<
    FlowNodeData,
    'fill' | 'stroke' | 'strokeWidth' | 'fontSize' | 'bold' | 'italic' | 'textColor'
  >
  edge: Pick<
    FlowEdgeData,
    'stroke' | 'strokeWidth' | 'dashed' | 'arrow' | 'startArrow' | 'pathType'
  >
}

export const FLOW_PRESETS: FlowPreset[] = [
  {
    id: 'classic',
    node: { fill: '#f8fafc', stroke: '#334155', strokeWidth: 2, fontSize: 13, bold: false, italic: false, textColor: '#1e293b' },
    edge: { stroke: '#334155', strokeWidth: 2, dashed: false, arrow: true, startArrow: false, pathType: 'smoothstep' },
  },
  {
    id: 'ocean',
    node: { fill: '#eff6ff', stroke: '#2563eb', strokeWidth: 2, fontSize: 13, bold: false, italic: false, textColor: '#1e3a8a' },
    edge: { stroke: '#2563eb', strokeWidth: 2, dashed: false, arrow: true, startArrow: false, pathType: 'smoothstep' },
  },
  {
    id: 'sunset',
    node: { fill: '#fff7ed', stroke: '#ea580c', strokeWidth: 2, fontSize: 13, bold: false, italic: false, textColor: '#7c2d12' },
    edge: { stroke: '#ea580c', strokeWidth: 2, dashed: false, arrow: true, startArrow: false, pathType: 'smoothstep' },
  },
  {
    id: 'forest',
    node: { fill: '#f0fdf4', stroke: '#16a34a', strokeWidth: 2, fontSize: 13, bold: false, italic: false, textColor: '#14532d' },
    edge: { stroke: '#16a34a', strokeWidth: 2, dashed: false, arrow: true, startArrow: false, pathType: 'smoothstep' },
  },
  {
    id: 'mono',
    node: { fill: '#1e293b', stroke: '#0f172a', strokeWidth: 2, fontSize: 13, bold: false, italic: false, textColor: '#f8fafc' },
    edge: { stroke: '#94a3b8', strokeWidth: 2, dashed: false, arrow: true, startArrow: false, pathType: 'smoothstep' },
  },
  {
    id: 'pastel',
    node: { fill: '#f5f3ff', stroke: '#7c3aed', strokeWidth: 2, fontSize: 13, bold: false, italic: false, textColor: '#4c1d95' },
    edge: { stroke: '#7c3aed', strokeWidth: 2, dashed: false, arrow: true, startArrow: false, pathType: 'smoothstep' },
  },
]

// ---------------------------------------------------------------------------
// Smart Guides — intelligent alignment snapping while dragging.
// When a node is dragged near another shape's edge or center, we nudge it into
// exact alignment and draw a temporary guide line through the aligned axis.
// ---------------------------------------------------------------------------

/** A temporary guide line in flow coordinates. `axis: 'x'` is a vertical line
 *  at constant `flow` (x); `axis: 'y'` is a horizontal line at constant `flow`.
 *  `min`/`max` are the extent along the OTHER axis. */
export type FlowGuide = {
  axis: 'x' | 'y'
  flow: number
  min: number
  max: number
}

type SnapBox = {
  left: number
  top: number
  right: number
  bottom: number
  cx: number
  cy: number
}

/** How close (in screen pixels) a dragged edge/center must be to a target
 *  line before we snap to it. Converted to flow units via the live zoom. */
const SMART_GUIDE_THRESHOLD = 6

function boxFromPos(pos: { x: number; y: number }, w: number, h: number): SnapBox {
  return {
    left: pos.x,
    top: pos.y,
    right: pos.x + w,
    bottom: pos.y + h,
    cx: pos.x + w / 2,
    cy: pos.y + h / 2,
  }
}

function nodeDims(n: FlowNode): { w: number; h: number } {
  const w = (n.width as number) ?? n.measured?.width ?? (n.data?.width as number) ?? DEFAULT_SIZE.rect.width
  const h = (n.height as number) ?? n.measured?.height ?? (n.data?.height as number) ?? DEFAULT_SIZE.rect.height
  return { w, h }
}

function unionBox(boxes: SnapBox[]): SnapBox {
  if (boxes.length === 0) return { left: 0, top: 0, right: 0, bottom: 0, cx: 0, cy: 0 }
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const b of boxes) {
    left = Math.min(left, b.left)
    top = Math.min(top, b.top)
    right = Math.max(right, b.right)
    bottom = Math.max(bottom, b.bottom)
  }
  return { left, top, right, bottom, cx: (left + right) / 2, cy: (top + bottom) / 2 }
}

/** Compute the snapping offset + guide lines for a set of dragged boxes
 *  against candidate target boxes. `threshold` is in flow-coordinate units.
 *  Snapping is computed as a single (dx, dy) offset applied to every dragged
 *  box so multi-selection drags move as one. */
export function computeSmartSnap(
  dragged: SnapBox[],
  targets: SnapBox[],
  threshold: number,
): { dx: number; dy: number; guides: FlowGuide[] } {
  const dUnion = unionBox(dragged)
  const xLines = (b: SnapBox) => [b.left, b.cx, b.right]
  const yLines = (b: SnapBox) => [b.top, b.cy, b.bottom]

  let bestX: { offset: number; line: number; boxD: SnapBox; boxT: SnapBox } | null = null
  let bestY: { offset: number; line: number; boxD: SnapBox; boxT: SnapBox } | null = null

  for (const T of targets) {
    for (const dLine of xLines(dUnion)) {
      for (const tLine of xLines(T)) {
        const off = tLine - dLine
        if (Math.abs(off) <= threshold && (!bestX || Math.abs(off) < Math.abs(bestX.offset))) {
          bestX = { offset: off, line: tLine, boxD: dUnion, boxT: T }
        }
      }
    }
    for (const dLine of yLines(dUnion)) {
      for (const tLine of yLines(T)) {
        const off = tLine - dLine
        if (Math.abs(off) <= threshold && (!bestY || Math.abs(off) < Math.abs(bestY.offset))) {
          bestY = { offset: off, line: tLine, boxD: dUnion, boxT: T }
        }
      }
    }
  }

  const dx = bestX ? bestX.offset : 0
  const dy = bestY ? bestY.offset : 0
  const guides: FlowGuide[] = []
  if (bestX) {
    guides.push({
      axis: 'x',
      flow: bestX.line,
      min: Math.min(bestX.boxD.top, bestX.boxT.top),
      max: Math.max(bestX.boxD.bottom, bestX.boxT.bottom),
    })
  }
  if (bestY) {
    guides.push({
      axis: 'y',
      flow: bestY.line,
      min: Math.min(bestY.boxD.left, bestY.boxT.left),
      max: Math.max(bestY.boxD.right, bestY.boxT.right),
    })
  }
  return { dx, dy, guides }
}

const ALL_SHAPES: ShapeKind[] = [
  'rect',
  'roundedRect',
  'ellipse',
  'diamond',
  'parallelogram',
  'hexagon',
  'cylinder',
  'text',
  'container',
  'image',
  'richtext',
  'table',
]

// ---------------------------------------------------------------------------
// Serialization helpers
// ---------------------------------------------------------------------------

/** Parse the persisted `doc.flow` string. Legacy draw.io XML (<mxGraphModel)
 *  is no longer supported and yields an empty diagram. */
function parseFlow(raw?: string): FlowModel {
  if (!raw) return { nodes: [], edges: [], layers: defaultLayers() }
  if (raw.trim().startsWith('<')) return { nodes: [], edges: [], layers: defaultLayers() } // old draw.io XML
  try {
    const obj = JSON.parse(raw) as Partial<FlowModel>
    const layers = Array.isArray(obj.layers) && obj.layers.length ? (obj.layers as FlowLayer[]) : defaultLayers()
    const nodes = (Array.isArray(obj.nodes) ? (obj.nodes as FlowNode[]) : []).map((n) => {
      const w = n.data?.width ?? (n.width as number) ?? DEFAULT_SIZE.rect.width
      const h = n.data?.height ?? (n.height as number) ?? DEFAULT_SIZE.rect.height
      return {
        ...n,
        width: n.width ?? w,
        height: n.height ?? h,
        style: { ...(n.style as CSSProperties | undefined), width: w, height: h },
        data: { ...n.data, width: w, height: h, layer: (n.data?.layer as string) || DEFAULT_LAYER_ID },
      }
    })
    const edges = Array.isArray(obj.edges) ? (obj.edges as FlowEdge[]) : []
    return { nodes, edges, layers }
  } catch {
    return { nodes: [], edges: [], layers: defaultLayers() }
  }
}

/** Derive the visual fields (type/style/label/marker) of an edge from its
 *  `data`, so React Flow renders the right path shape, color, dash and arrow. */
export function styleEdge(e: FlowEdge): FlowEdge {
  const d = (e.data ?? {}) as FlowEdgeData
  const stroke = d.stroke ?? DEFAULT_STROKE
  const strokeWidth = d.strokeWidth ?? 2
  // All connectors render through our WaypointEdge so they share a wide,
  // easy-to-click hit-area and a consistent selected (orange) highlight.
  const edgeType = 'cttWaypoint'
  const style: CSSProperties = {
    stroke,
    strokeWidth,
    strokeDasharray: d.dashed ? '6 4' : undefined,
    // Round joins stop a thick `step` connector from growing mitre spikes at
    // its 90° bends. Caps stay square so dashed patterns keep their rhythm.
    strokeLinejoin: 'round',
  }
  const endArrow = d.arrow !== false
  const startArrow = d.startArrow === true
  const markerEnd = endArrow
    ? { type: MarkerType.ArrowClosed, color: stroke, width: 18, height: 18 }
    : undefined
  const markerStart = startArrow
    ? { type: MarkerType.ArrowClosed, color: stroke, width: 18, height: 18 }
    : undefined
  return { ...e, type: edgeType, style, label: d.label || undefined, markerEnd, markerStart }
}

/** Re-apply edge styling right after parsing (so loaded/persisted edges keep
 *  their visuals even if the raw `style`/`markerEnd` fields were stripped). */
function postProcess(model: FlowModel): FlowModel {
  return { nodes: model.nodes, edges: model.edges.map((e) => styleEdge(e)) }
}

/** Inner SVG markup for a single shape (no outer <svg>), shared by the live
 *  node renderer and the standalone SVG exporter. */
function shapeInnerSvg(
  shape: ShapeKind,
  w: number,
  h: number,
  fill: string,
  stroke: string,
  strokeWidth: number,
): string {
  const sw = strokeWidth
  const inset = sw / 2
  const W = w - sw
  const H = h - sw
  switch (shape) {
    case 'rect':
      return `<rect x="${inset}" y="${inset}" width="${W}" height="${H}" rx="3" ry="3" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`
    case 'roundedRect':
      return `<rect x="${inset}" y="${inset}" width="${W}" height="${H}" rx="16" ry="16" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`
    case 'ellipse':
      return `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2 - inset}" ry="${h / 2 - inset}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`
    case 'diamond': {
      const pts = `${w / 2},${inset} ${w - inset},${h / 2} ${w / 2},${h - inset} ${inset},${h / 2}`
      return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`
    }
    case 'parallelogram': {
      const o = Math.round(h * 0.22)
      const pts = `${o},${inset} ${w - inset},${inset} ${w - o},${h - inset} ${inset},${h - inset}`
      return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`
    }
    case 'hexagon': {
      const o = Math.round(w * 0.16)
      const pts = `${o},${inset} ${w - o},${inset} ${w - inset},${h / 2} ${w - o},${h - inset} ${o},${h - inset} ${inset},${h / 2}`
      return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`
    }
    case 'cylinder': {
      const rx = w / 2 - inset
      const ry = Math.max(5, Math.round(h * 0.16))
      // Vertical inset so the cap ellipses + their stroke stay inside the
      // viewBox (the old code let the caps touch y=0 / y=h, clipping the 1px
      // stroke at the top and bottom — most visible in the small toolbox icon).
      const vi = ry + inset + 1
      const topY = vi
      const botY = h - vi
      // Body: front (up-bulging) top rim arc, right side, front (down-bulging)
      // bottom rim arc, left side. NOTE the bottom arc must use sweep-flag 1 so
      // it bulges DOWN like the top — sweep-flag 0 would cave the base upward.
      const body = `M ${inset},${topY} A ${rx},${ry} 0 0 0 ${w - inset},${topY} L ${w - inset},${botY} A ${rx},${ry} 0 0 1 ${inset},${botY} Z`
      const top = `<ellipse cx="${w / 2}" cy="${topY}" rx="${rx}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`
      return `<path d="${body}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>${top}`
    }
    case 'container': {
      // A rounded rectangle body plus a header band (title bar) at the top.
      const hh = Math.min(28, h * 0.28)
      const body = `<rect x="${inset}" y="${inset}" width="${W}" height="${H}" rx="8" ry="8" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`
      const header = `<path d="M ${inset},${hh} L ${w - inset},${hh}" stroke="${stroke}" stroke-width="${sw}"/>`
      const titleBg = `<rect x="${inset}" y="${inset}" width="${W}" height="${hh - inset}" rx="8" ry="8" fill="${stroke}" opacity="0.12"/>`
      return body + titleBg + header
    }
    default:
      return ''
  }
}

/**
 * Render raw SVG markup inside a <g> WITHOUT React reconciliation.
 *
 * Using `dangerouslySetInnerHTML` on an SVG element is unsafe under React 18
 * StrictMode (which double-invokes mount/unmount): React ends up trying to
 * removeChild a DOM node it does not own, throwing
 * "removeChild is not a child of this node". Injecting the markup via a ref
 * keeps React out of the subtree entirely, so it is StrictMode-safe and never
 * crashes. The browser parses the string in the SVG namespace (same as React's
 * internal setter), so rect/path/polygon/ellipse all render correctly.
 */
function SvgInnerG({ html }: { html: string }) {
  const ref = useRef<SVGGElement>(null)
  useLayoutEffect(() => {
    if (ref.current) ref.current.innerHTML = html
  }, [html])
  return <g ref={ref} />
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** Convert a rich-text HTML fragment to plain text (newlines per block). */
function htmlToText(html: string): string {
  if (!html) return ''
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(div|p|li|h[1-6])>/gi, '\n')
  const stripped = withBreaks.replace(/<[^>]+>/g, '')
  return stripped
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
}

/** Render a table node as an SVG grid (rects + centered cell text). */
function renderTableSvg(n: FlowNode, sw: number, textColor: string): string {
  const t = n.data.table as { rows: number; cols: number; cells: string[][] }
  const w = n.data.width
  const h = n.data.height
  const cw = w / t.cols
  const ch = h / t.rows
  const x0 = n.position.x
  const y0 = n.position.y
  const parts: string[] = []
  for (let r = 0; r < t.rows; r++) {
    for (let c = 0; c < t.cols; c++) {
      const cx = x0 + c * cw
      const cy = y0 + r * ch
      parts.push(
        `<rect x="${cx.toFixed(2)}" y="${cy.toFixed(2)}" width="${cw.toFixed(2)}" height="${ch.toFixed(2)}" fill="#ffffff" stroke="#334155" stroke-width="${sw}"/>`,
      )
      const cell = t.cells?.[r]?.[c] ?? ''
      if (cell) {
        const tx = (cx + cw / 2).toFixed(2)
        const ty = (cy + ch / 2).toFixed(2)
        parts.push(
          `<text x="${tx}" y="${ty}" text-anchor="middle" dominant-baseline="middle" font-family="sans-serif" font-size="12" fill="${textColor}">${escapeXml(cell)}</text>`,
        )
      }
    }
  }
  return parts.join('')
}

/** World-space coordinate of a node handle, used by the SVG exporter. */
function handlePoint(n: FlowNode, hid?: string | null): { x: number; y: number } {
  const { width: w, height: h } = n.data
  const x = n.position.x
  const y = n.position.y
  if (hid && hid.startsWith('cp_')) {
    const pid = hid.slice(3)
    const pts = (n.data.connectPoints ?? []) as { id: string; x: number; y: number }[]
    const p = pts.find((pt) => pt.id === pid)
    if (p) return { x: x + p.x, y: y + p.y }
  }
  switch (hid) {
    case 'top':
      return { x: x + w / 2, y }
    case 'bottom':
      return { x: x + w / 2, y: y + h }
    case 'left':
      return { x, y: y + h / 2 }
    case 'right':
      return { x: x + w, y: y + h / 2 }
    // Corner anchors — sit exactly on the node's four corners.
    case 'tl':
      return { x, y }
    case 'tr':
      return { x: x + w, y }
    case 'br':
      return { x: x + w, y: y + h }
    case 'bl':
      return { x, y: y + h }
    default:
      return { x: x + w, y: y + h / 2 }
  }
}

/** Which perimeter side to treat a handle as, for connector curve geometry.
 *  Custom points resolve to their nearest side from their relative position. */
function handleSide(n: FlowNode, hid?: string | null): Position {
  if (hid && hid.startsWith('cp_')) {
    const pid = hid.slice(3)
    const pts = (n.data.connectPoints ?? []) as { id: string; x: number; y: number }[]
    const p = pts.find((pt) => pt.id === pid)
    if (p) {
      const w = n.data.width
      const h = n.data.height
      const dl = p.x
      const dr = w - p.x
      const dt = p.y
      const db = h - p.y
      const m = Math.min(dl, dr, dt, db)
      if (m === dl) return Position.Left
      if (m === dr) return Position.Right
      if (m === dt) return Position.Top
      return Position.Bottom
    }
  }
  return posFromHandle(hid)
}

/** Pick the nearest of 8 perimeter anchors (4 edge midpoints + 4 corners)
 *  for point `p`. Used when dragging a connector's start/end onto a node so it
 *  can snap to all 8 points around the node, not just top/right/bottom/left.
 *  The 45° angular sectors give each anchor an equal wedge. */
function nearestSideOf(node: Node, p: { x: number; y: number }): string {
  const d = node.data as unknown as FlowNodeData
  const w = d.width ?? 100
  const h = d.height ?? 60
  const cx = node.position.x + w / 2
  const cy = node.position.y + h / 2
  const dx = p.x - cx
  const dy = p.y - cy
  if (dx === 0 && dy === 0) return 'top'
  // Angle in degrees: 0 = right, 90 = down, 180 = left, 270 = up (screen y-down).
  const a = (Math.atan2(dy, dx) * 180) / Math.PI
  const ang = (a + 360) % 360
  // 8 equal 45° sectors, starting at right and going clockwise.
  const order = ['right', 'br', 'bottom', 'bl', 'left', 'tl', 'top', 'tr']
  const idx = Math.round(ang / 45) % 8
  return order[idx]
}

/** Map a handle id to a React Flow Position (for path geometry). Corners fall
 *  back to their nearest edge (top corners → Top, bottom corners → Bottom);
 *  connector curves through a corner use the diagonal direction from
 *  `handleDir` instead, so this only governs the orthogonal smoothstep path. */
function posFromHandle(hid?: string | null): Position {
  switch (hid) {
    case 'top':
      return Position.Top
    case 'bottom':
      return Position.Bottom
    case 'left':
      return Position.Left
    case 'right':
      return Position.Right
    case 'tl':
    case 'tr':
      return Position.Top
    case 'br':
    case 'bl':
      return Position.Bottom
    default:
      return Position.Right
  }
}

/** Unit exit direction for any handle id: sides axis-aligned, corners
 *  diagonal (45°). Used for connector curve tangents and arrowheads so a
 *  corner connector leaves the corner at 45°, like draw.io. */
function handleDir(hid?: string | null): { x: number; y: number } {
  switch (hid) {
    case 'top':
      return { x: 0, y: -1 }
    case 'bottom':
      return { x: 0, y: 1 }
    case 'left':
      return { x: -1, y: 0 }
    case 'right':
      return { x: 1, y: 0 }
    case 'tl':
      return norm(-1, -1)
    case 'tr':
      return norm(1, -1)
    case 'br':
      return norm(1, 1)
    case 'bl':
      return norm(-1, 1)
    default:
      return { x: 1, y: 0 }
  }
}
function norm(x: number, y: number): { x: number; y: number } {
  const l = Math.hypot(x, y) || 1
  return { x: x / l, y: y / l }
}

/** Outward unit normal for a React Flow Position (used for orthogonal
 *  arrowheads so a corner endpoint still points along an axis, not 45°). */
function posOutward(pos: Position): { x: number; y: number } {
  switch (pos) {
    case Position.Top:
      return { x: 0, y: -1 }
    case Position.Bottom:
      return { x: 0, y: 1 }
    case Position.Left:
      return { x: -1, y: 0 }
    default:
      return { x: 1, y: 0 } // Right
  }
}

/** Mirror of React Flow's internal control-point offset: a gentle midpoint
 *  control when the target sits on the exit side, a bulging offset otherwise. */
function controlOffset(distance: number, c: number): number {
  return distance >= 0 ? 0.5 * distance : c * 25 * Math.sqrt(-distance)
}

/** Cubic bezier with arbitrary exit directions (handles diagonal corners).
 *  Reproduces React Flow's `getBezierPath` control-point math for the four
 *  sides and generalizes it to a direction vector so corner anchors can leave
 *  the node at 45°. Returns the path plus a label anchor (centroid of the
 *  control polygon). */
function bezierWithDir(
  sp: { x: number; y: number },
  sd: { x: number; y: number },
  tp: { x: number; y: number },
  td: { x: number; y: number },
  c = 0.25,
  lane = 0,
): { d: string; lx: number; ly: number } {
  const L = Math.hypot(tp.x - sp.x, tp.y - sp.y)
  // Minimum outward bow so a chord perpendicular to the handle normal (e.g.
  // top→top on side-by-side nodes, where the projection g1 is ~0 and the curve
  // would otherwise collapse to a straight line hugging the node edge) still
  // arcs away from the node instead of lying flat on its edge.
  const bow = c * L
  const g1 = (tp.x - sp.x) * sd.x + (tp.y - sp.y) * sd.y
  const o1 = Math.max(controlOffset(g1, c), bow)
  const g2 = (sp.x - tp.x) * td.x + (sp.y - tp.y) * td.y
  const o2 = Math.max(controlOffset(g2, c), bow)
  // Lane sway: push both control points perpendicular to the chord so
  // coincident connectors bow apart instead of overlapping pixel-for-pixel.
  const sway = lanePerp(sp, tp, lane)
  const c1x = sp.x + sd.x * o1 + sway.x
  const c1y = sp.y + sd.y * o1 + sway.y
  const c2x = tp.x + td.x * o2 + sway.x
  const c2y = tp.y + td.y * o2 + sway.y
  const d = `M ${sp.x.toFixed(2)},${sp.y.toFixed(2)} C ${c1x.toFixed(2)},${c1y.toFixed(2)} ${c2x.toFixed(2)},${c2y.toFixed(2)} ${tp.x.toFixed(2)},${tp.y.toFixed(2)}`
  return { d, lx: (sp.x + c1x + c2x + tp.x) / 4, ly: (sp.y + c1y + c2y + tp.y) / 4 }
}

/** Perpendicular displacement of magnitude `2 * lane` relative to the chord
 *  sp→tp (a cubic's midpoint only reaches ~3/4 of its control offset, so the
 *  doubling makes the visible gap match `lane`). */
function lanePerp(sp: RPt, tp: RPt, lane: number): RPt {
  if (!lane) return { x: 0, y: 0 }
  const L = Math.hypot(tp.x - sp.x, tp.y - sp.y)
  if (L < 1e-6) return { x: 0, y: 0 }
  return { x: (-(tp.y - sp.y) / L) * lane * 2, y: ((tp.x - sp.x) / L) * lane * 2 }
}

/** Straight connector, bowed sideways when it shares a lane with another one. */
function straightPathD(sp: RPt, tp: RPt, lane: number): string {
  if (!lane) return `M ${sp.x.toFixed(2)},${sp.y.toFixed(2)} L ${tp.x.toFixed(2)},${tp.y.toFixed(2)}`
  const sway = lanePerp(sp, tp, lane)
  const qx = (sp.x + tp.x) / 2 + sway.x
  const qy = (sp.y + tp.y) / 2 + sway.y
  return `M ${sp.x.toFixed(2)},${sp.y.toFixed(2)} Q ${qx.toFixed(2)},${qy.toFixed(2)} ${tp.x.toFixed(2)},${tp.y.toFixed(2)}`
}

// ---------------------------------------------------------------------------
// Orthogonal obstacle-avoiding connector routing
// ---------------------------------------------------------------------------
const ROUTE_MARGIN = 14
/** Two handles are treated as "aligned" (and thus connected with a single
 *  straight segment) when their perpendicular offset is below this many px.
 *  Above it the connector bends into a clean orthogonal elbow instead of
 *  forcing a long detour around the node pair. */
const ALIGN_EPS = 6
// Curved connectors route their avoidance path with extra clearance so the
// rounded corners never clip a node, and we render it as a rounded-orthogonal
// path (orthoPathD) rather than a Catmull-Rom spline — a spline through the
// unevenly-spaced avoidance polyline (tiny 14px stub + long channel runs)
// overshoots into ugly curls at the node exit, and can cut back into a node.
const CURVE_MARGIN_EXTRA = 12
const CURVE_ROUND = 16
/** Corner radius of a `smoothstep` connector. ONE constant shared by the live
 *  React Flow renderer and the SVG exporter — they used to disagree (8 on
 *  screen vs 12 in the export), so an exported diagram never matched what the
 *  editor showed. */
const ORTHO_ROUND = 10
/** Lateral separation between connectors that would otherwise be drawn exactly
 *  on top of each other (same node pair + same handles). */
const PARALLEL_GAP = 16

type RBox = { x: number; y: number; w: number; h: number }
type RPt = { x: number; y: number }

// ---------------------------------------------------------------------------
// Connector routing caches + re-route notifications
//
// Routing a connector is expensive: obstacle collision tests are O(segments ×
// nodes) and the fallback is an A* over a coarse grid. Three mechanisms keep
// that off the hot path:
//   1. `nodeBoxIndex` — the obstacle list + a geometry signature are computed
//      ONCE per nodes-array identity instead of once per edge.
//   2. `routeCache` — a routed path is reused whenever the geometry signature,
//      endpoints, handles, path type and lane offset are unchanged (so
//      selecting an edge, editing a label or re-rendering the panel never
//      re-runs A*).
//   3. `nodesDragging` — while a node is being dragged every connector falls
//      back to a cheap direct path (no collision tests, no A*); the epoch bump
//      on drag stop re-routes them all exactly once.
// The epoch also fixes a long-standing staleness bug: React Flow only
// re-renders an edge when its OWN endpoints move, so a connector used to keep
// its old detour after the obstacle node it was avoiding had been moved away.
// ---------------------------------------------------------------------------

type BoxEntry = { id: string; box: RBox }

let boxIndexKey: unknown = null
let boxIndexVal: { entries: BoxEntry[]; sig: string } = { entries: [], sig: '' }

/** Obstacle boxes + geometry signature for a nodes array, memoized on the
 *  array identity. Hidden nodes are skipped — an invisible shape must not
 *  deflect a connector. */
function nodeBoxIndex(nodes: FlowNode[]): { entries: BoxEntry[]; sig: string } {
  if (boxIndexKey === nodes) return boxIndexVal
  const entries: BoxEntry[] = []
  const parts: string[] = []
  for (const n of nodes) {
    if (n.hidden) continue
    const box = nodeBox(n)
    if (!box) continue
    entries.push({ id: n.id, box })
    parts.push(`${n.id}:${Math.round(box.x)},${Math.round(box.y)},${box.w},${box.h}`)
  }
  boxIndexKey = nodes
  boxIndexVal = { entries, sig: parts.join(';') }
  return boxIndexVal
}

const routeCache = new Map<string, { d: string; path: RPt[] | null }>()
const ROUTE_CACHE_MAX = 800

function cachedRoute(
  key: string,
  compute: () => { d: string; path?: RPt[] | null },
): { d: string; path: RPt[] | null } {
  const hit = routeCache.get(key)
  if (hit) return hit
  const { d, path = null } = compute()
  const val = { d, path: path ?? null }
  if (routeCache.size >= ROUTE_CACHE_MAX) routeCache.clear()
  routeCache.set(key, val)
  return val
}

let routeEpoch = 0
let nodesDragging = false
const routeEpochSubs = new Set<() => void>()

function subscribeRouteEpoch(cb: () => void): () => void {
  routeEpochSubs.add(cb)
  return () => {
    routeEpochSubs.delete(cb)
  }
}
function getRouteEpoch(): number {
  return routeEpoch
}
/** Re-render (and therefore re-route) every mounted connector. Called when the
 *  node layout changed in a way React Flow does not push down to the edges:
 *  drag stop, resize end, node added / removed. */
function bumpRouteEpoch(): void {
  routeEpoch += 1
  for (const cb of routeEpochSubs) cb()
}
function setNodesDragging(v: boolean): void {
  if (nodesDragging === v) return
  nodesDragging = v
  bumpRouteEpoch()
}

/** Identity of a connector's visual "lane": two connectors sharing it are drawn
 *  exactly on top of each other. Direction-independent, so A→B and B→A on the
 *  same handles land in the same lane group. */
function laneKey(e: Edge): string {
  const a = `${e.source}#${e.sourceHandle ?? ''}`
  const b = `${e.target}#${e.targetHandle ?? ''}`
  return a < b ? `${a}|${b}` : `${b}|${a}`
}

let laneMapKey: unknown = null
let laneMapVal: Map<string, number> = new Map()

/** Symmetric lateral offsets that fan coincident connectors apart
 *  (…, -gap, 0, +gap, … around the shared centre line). Memoized on the edges
 *  array identity. Manually routed connectors (with waypoints) are excluded —
 *  the user already placed them. */
function laneOffsets(edges: Edge[]): Map<string, number> {
  if (laneMapKey === edges) return laneMapVal
  const groups = new Map<string, string[]>()
  for (const e of edges) {
    const pts = (e.data?.points ?? []) as unknown[]
    if (pts.length > 0) continue
    const k = laneKey(e)
    const g = groups.get(k)
    if (g) g.push(e.id)
    else groups.set(k, [e.id])
  }
  const map = new Map<string, number>()
  for (const ids of groups.values()) {
    if (ids.length < 2) continue
    for (let i = 0; i < ids.length; i++) {
      map.set(ids[i], (i - (ids.length - 1) / 2) * PARALLEL_GAP)
    }
  }
  laneMapKey = edges
  laneMapVal = map
  return map
}

/** Lateral spread (flow units) between connectors that share the SAME node
 *  handle, so a cluster of edges meeting one side of a node fans out into a tidy
 *  bus instead of overlapping into a single pixel-thick line. */
const PORT_SPREAD = 12

/** Unit tangent (the direction to slide) along the node edge at handle `hid`.
 *  Anchors on the left/right edges slide vertically; everything else (top,
 *  bottom, corners and quarter points) slides horizontally. Sliding each
 *  co-located connector along its own edge keeps every endpoint ON the node
 *  perimeter while separating the connectors. */
function handleTangent(hid?: string | null): { x: number; y: number } {
  switch (hid) {
    case 'left':
    case 'right':
    case 'lq1':
    case 'lq2':
    case 'rq1':
    case 'rq2':
      return { x: 0, y: 1 }
    default:
      return { x: 1, y: 0 }
  }
}

/** Half the length of the node edge a handle sits on, minus a small margin, so
 *  a spread cluster never slides off the node. Returns a huge number when the
 *  node is unknown (no clamping). */
function nodeHalf(node: Node | undefined, hid?: string | null): number {
  if (!node) return 1e9
  const d = node.data as unknown as FlowNodeData
  const w = d.width ?? 100
  const h = d.height ?? 60
  const vertical =
    hid === 'left' || hid === 'right' || hid === 'lq1' || hid === 'lq2' || hid === 'rq1' || hid === 'rq2'
  return (vertical ? h : w) / 2 - 6
}

/** Symmetric lateral offsets that fan connectors sharing a single node handle
 *  apart (…, -gap, 0, +gap, … around that handle's centre). Unlike `laneOffsets`
 *  (which only separates an EXACT node-pair match), this separates ANY edges
 *  that land on the same handle — so a hub node receiving many incoming
 *  connectors no longer draws them all on top of each other. Memoized on the
 *  edges array identity. Manually routed connectors (with waypoints) are
 *  excluded — the user already placed them. */
function portSpread(edges: Edge[]): { source: Map<string, number>; target: Map<string, number> } {
  if (portKey === edges) return portVal
  const push = (m: Map<string, string[]>, k: string, id: string) => {
    const g = m.get(k)
    if (g) g.push(id)
    else m.set(k, [id])
  }
  const sg = new Map<string, string[]>()
  const tg = new Map<string, string[]>()
  for (const e of edges) {
    if (((e.data?.points ?? []) as unknown[]).length > 0) continue
    push(sg, `${e.source}#${e.sourceHandle ?? ''}`, e.id)
    push(tg, `${e.target}#${e.targetHandle ?? ''}`, e.id)
  }
  const source = new Map<string, number>()
  const target = new Map<string, number>()
  for (const ids of sg.values()) {
    if (ids.length < 2) continue
    for (let i = 0; i < ids.length; i++) source.set(ids[i], (i - (ids.length - 1) / 2) * PORT_SPREAD)
  }
  for (const ids of tg.values()) {
    if (ids.length < 2) continue
    for (let i = 0; i < ids.length; i++) target.set(ids[i], (i - (ids.length - 1) / 2) * PORT_SPREAD)
  }
  portKey = edges
  portVal = { source, target }
  return portVal
}

let portKey: unknown = null
let portVal: { source: Map<string, number>; target: Map<string, number> } = {
  source: new Map(),
  target: new Map(),
}

/** Bounding box of a node (uses measured width/height), or null if unmeasured. */
function nodeBox(n: FlowNode): RBox | null {
  const d = n.data
  const w = d.width ?? 0
  const h = d.height ?? 0
  if (!w || !h) return null
  return { x: n.position.x, y: n.position.y, w, h }
}

function pointInRect(p: RPt, r: RBox): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h
}

function segSeg(a: RPt, b: RPt, c: RPt, d: RPt): boolean {
  const cross = (o: RPt, p: RPt, q: RPt) =>
    (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x)
  const d1 = cross(c, d, a)
  const d2 = cross(c, d, b)
  const d3 = cross(a, b, c)
  const d4 = cross(a, b, d)
  return (
    ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
  )
}

/** True if any segment of the polyline crosses/enters any rect. */
function polylineHits(pts: RPt[], rects: RBox[]): boolean {
  return polylineHitsCore(pts, rects, false)
}

/** Like `polylineHits`, but the first/last vertices are treated as connector
 *  handle anchor points sitting ON a node edge, so touching a rect exactly at
 *  those endpoints does NOT count as a hit — only entering the rect's INTERIOR
 *  (via a crossing segment or an intermediate vertex) does. Used to detect a
 *  connector cutting through its own source/target node without false-positiving
 *  on the handle's own node. */
function polylineHitsBody(pts: RPt[], rects: RBox[]): boolean {
  return polylineHitsCore(pts, rects, true)
}

function polylineHitsCore(pts: RPt[], rects: RBox[], excludeEndpoints: boolean): boolean {
  for (const r of rects) {
    for (let i = 1; i < pts.length; i++) {
      const isEndpointVtx = excludeEndpoints && (i === 1 || i === pts.length - 1)
      if (!isEndpointVtx && (pointInRect(pts[i - 1], r) || pointInRect(pts[i], r))) return true
      const c1 = { x: r.x, y: r.y }
      const c2 = { x: r.x + r.w, y: r.y }
      const c3 = { x: r.x + r.w, y: r.y + r.h }
      const c4 = { x: r.x, y: r.y + r.h }
      if (
        segSeg(pts[i - 1], pts[i], c1, c2) ||
        segSeg(pts[i - 1], pts[i], c2, c3) ||
        segSeg(pts[i - 1], pts[i], c3, c4) ||
        segSeg(pts[i - 1], pts[i], c4, c1)
      )
        return true
    }
  }
  return false
}

/** Minimal binary min-heap keyed by f-score (value = flat node index). */
class MinHeap {
  private a: { k: number; v: number }[] = []
  get size(): number {
    return this.a.length
  }
  push(k: number, v: number): void {
    const a = this.a
    a.push({ k, v })
    let i = a.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (a[p].k <= a[i].k) break
      const tmp = a[p]
      a[p] = a[i]
      a[i] = tmp
      i = p
    }
  }
  pop(): number {
    const a = this.a
    const top = a[0].v
    const last = a.pop()!
    if (a.length) {
      a[0] = last
      let i = 0
      const n = a.length
      for (;;) {
        const l = 2 * i + 1
        const r = 2 * i + 2
        let s = i
        if (l < n && a[l].k < a[s].k) s = l
        if (r < n && a[r].k < a[s].k) s = r
        if (s === i) break
        const tmp = a[s]
        a[s] = a[i]
        a[i] = tmp
        i = s
      }
    }
    return top
  }
}

/** Shared coarse grid basis for A* routing. Snapping handle-exit points onto
 *  this same grid keeps the orthogonal lead-in segments axis-aligned (no
 *  sub-cell zig-zag that would otherwise round into a visible kink). */
function gridBasis(a0: RPt, a1: RPt, obstacles: RBox[]) {
  let minX = Math.min(a0.x, a1.x)
  let minY = Math.min(a0.y, a1.y)
  let maxX = Math.max(a0.x, a1.x)
  let maxY = Math.max(a0.y, a1.y)
  for (const o of obstacles) {
    minX = Math.min(minX, o.x)
    minY = Math.min(minY, o.y)
    maxX = Math.max(maxX, o.x + o.w)
    maxY = Math.max(maxY, o.y + o.h)
  }
  const pad = 24
  minX -= pad
  minY -= pad
  maxX += pad
  maxY += pad
  const cell = 12
  const snapX = (x: number) => minX + Math.round((x - minX) / cell) * cell
  const snapY = (y: number) => minY + Math.round((y - minY) / cell) * cell
  return { minX, minY, maxX, maxY, cell, snapX, snapY }
}

/** A* over a coarse grid (orthogonal moves only, turn penalty so the result
 *  prefers long straight runs). `obstacles` are ALREADY inflated by ROUTE_MARGIN.
 *  Returns world-space grid-cell centers from a0 to a1, or null if the capped
 *  grid cannot hold a route. */
function aStarRoute(a0: RPt, a1: RPt, obstacles: RBox[]): RPt[] | null {
  const { minX, minY, maxX, maxY, cell } = gridBasis(a0, a1, obstacles)
  const cols = Math.max(1, Math.ceil((maxX - minX) / cell))
  const rows = Math.max(1, Math.ceil((maxY - minY) / cell))
  if (cols > 260 || rows > 260) return null
  const N = cols * rows
  const blocked = new Uint8Array(N)
  const idx = (c: number, r: number) => r * cols + c
  const toWorld = (c: number, r: number): RPt => ({ x: minX + c * cell, y: minY + r * cell })
  const clampc = (c: number) => Math.max(0, Math.min(cols - 1, c))
  const clampr = (r: number) => Math.max(0, Math.min(rows - 1, r))
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const w = toWorld(c, r)
      for (const o of obstacles) {
        if (w.x >= o.x && w.x <= o.x + o.w && w.y >= o.y && w.y <= o.y + o.h) {
          blocked[idx(c, r)] = 1
          break
        }
      }
    }
  }
  const sc = clampc(Math.round((a0.x - minX) / cell))
  const sr = clampr(Math.round((a0.y - minY) / cell))
  const ec = clampc(Math.round((a1.x - minX) / cell))
  const er = clampr(Math.round((a1.y - minY) / cell))
  blocked[idx(sc, sr)] = 0
  blocked[idx(ec, er)] = 0

  const DIRS = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ]
  const TURN = 6
  const g = new Float64Array(N).fill(Infinity)
  const came = new Int32Array(N).fill(-1)
  const dirOf = new Int8Array(N).fill(-1)
  const closed = new Uint8Array(N)
  const heap = new MinHeap()
  const h = (c: number, r: number) => Math.abs(c - ec) + Math.abs(r - er)
  const sK = idx(sc, sr)
  g[sK] = 0
  heap.push(h(sc, sr), sK)
  let found = -1
  let guard = N * 8
  while (heap.size && guard-- > 0) {
    const cur = heap.pop()
    if (closed[cur]) continue
    closed[cur] = 1
    const cc = cur % cols
    const cr = (cur - cc) / cols
    if (cc === ec && cr === er) {
      found = cur
      break
    }
    const pd = dirOf[cur]
    for (let di = 0; di < 4; di++) {
      const nc = cc + DIRS[di][0]
      const nr = cr + DIRS[di][1]
      if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue
      const ni = idx(nc, nr)
      if (blocked[ni] || closed[ni]) continue
      const turn = pd !== -1 && pd !== di ? TURN : 0
      const ng = g[cur] + 1 + turn
      if (ng < g[ni]) {
        g[ni] = ng
        came[ni] = cur
        dirOf[ni] = di
        heap.push(ng + h(nc, nr), ni)
      }
    }
  }
  if (found === -1) return null
  const cells: RPt[] = []
  let k = found
  while (k !== -1) {
    const c = k % cols
    const r = (k - c) / cols
    cells.push(toWorld(c, r))
    k = came[k]
  }
  cells.reverse()
  return cells
}

/** Drop intermediate points collinear with their neighbours, keeping only the
 *  turning corners of an axis-aligned polyline. Consecutive duplicate points
 *  are removed first. */
function simplifyOrtho(pts: RPt[]): RPt[] {
  if (pts.length <= 2) return pts
  const dedup: RPt[] = [pts[0]]
  for (let i = 1; i < pts.length; i++) {
    const last = dedup[dedup.length - 1]
    if (pts[i].x !== last.x || pts[i].y !== last.y) dedup.push(pts[i])
  }
  if (dedup.length <= 2) return dedup
  const out: RPt[] = [dedup[0]]
  for (let i = 1; i < dedup.length - 1; i++) {
    const a = out[out.length - 1]
    const b = dedup[i]
    const c = dedup[i + 1]
    const d1x = Math.sign(b.x - a.x)
    const d1y = Math.sign(b.y - a.y)
    const d2x = Math.sign(c.x - b.x)
    const d2y = Math.sign(c.y - b.y)
    if (d1x !== d2x || d1y !== d2y) out.push(b)
  }
  out.push(dedup[dedup.length - 1])
  return out
}

/** SVG path from turning points. `round > 0` rounds corners (smoothstep look);
 *  otherwise sharp 90° steps.
 *
 *  Uses a symmetric circular-arc approximation so corners never look lopsided
 *  even when adjacent segments have very different lengths. */
function orthoPathD(pts: RPt[], round: number): string {
  if (pts.length === 0) return ''
  if (pts.length === 1) return `M ${pts[0].x.toFixed(2)},${pts[0].y.toFixed(2)}`
  if (round <= 0) {
    let d = `M ${pts[0].x.toFixed(2)},${pts[0].y.toFixed(2)}`
    for (let i = 1; i < pts.length; i++) d += ` L ${pts[i].x.toFixed(2)},${pts[i].y.toFixed(2)}`
    return d
  }
  // For a clean 90° circular corner we use the standard approximation:
  //   kappa = 4/3 * tan(π/8) ≈ 0.552285
  // The control points sit kappa*R away from the corner along each axis.
  const K = (4 / 3) * Math.tan(Math.PI / 8) // ≈ 0.552285
  let d = `M ${pts[0].x.toFixed(2)},${pts[0].y.toFixed(2)}`
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i]
    const a = pts[i - 1]
    const b = pts[i + 1]
    const lenA = Math.hypot(p.x - a.x, p.y - a.y)
    const lenB = Math.hypot(b.x - p.x, b.y - p.y)
    // Symmetric radius — use the shorter side so the corner is never lopsided.
    const r = Math.min(round, lenA / 2, lenB / 2)
    if (r < 0.5) {
      // Segment too short to round — just draw sharp.
      d += ` L ${p.x.toFixed(2)},${p.y.toFixed(2)}`
      continue
    }
    // Direction unit vectors along the two edges meeting at the corner.
    const v1x = (a.x - p.x) / lenA  // back along incoming edge (P -> A)
    const v1y = (a.y - p.y) / lenA
    const v2x = (b.x - p.x) / lenB  // forward along outgoing edge (P -> B)
    const v2y = (b.y - p.y) / lenB
    // Tangent points where the straight edges meet the rounded arc.
    const t1x = p.x + v1x * r
    const t1y = p.y + v1y * r
    const t2x = p.x + v2x * r
    const t2y = p.y + v2y * r
    // Cubic-bezier control points for a true circular-arc approximation.
    // For a circle of radius r the control points sit K*r from each tangent
    // point, parallel to the edge direction (this keeps the curve tangent to
    // both straight segments — C1 smooth — and bulging correctly toward the
    // corner, never lopsided).
    const c1x = t1x - v1x * K * r
    const c1y = t1y - v1y * K * r
    const c2x = t2x - v2x * K * r
    const c2y = t2y - v2y * K * r
    d += ` L ${t1x.toFixed(2)},${t1y.toFixed(2)}`
    d += ` C ${c1x.toFixed(2)},${c1y.toFixed(2)} ${c2x.toFixed(2)},${c2y.toFixed(2)} ${t2x.toFixed(2)},${t2y.toFixed(2)}`
  }
  const last = pts[pts.length - 1]
  d += ` L ${last.x.toFixed(2)},${last.y.toFixed(2)}`
  return d
}

/** Orthogonal connector points that always route AROUND the OUTSIDE of the two
 *  endpoint nodes (draw.io-style) — even when nothing blocks the direct path.
 *  `thirdParty` are the bounding boxes of every OTHER node; `sourceBox` /
 *  `targetBox` are the endpoint node boxes, so the connector hugs their union
 *  outline instead of cutting through the gap between them.
 *
 *  Routing: leave the source along its handle axis, swing out into a free-space
 *  channel just outside the union outline (right/left for a vertical stack,
 *  top/bottom for a horizontal one), run along that channel, then swing back
 *  into the target. If a third-party node blocks both channels (or the two
 *  endpoints force a conflicting side exit) we fall back to A* around every
 *  node. Returns points from `sp` to `tp`. */
function routeOrthogonal(
  sp: RPt,
  sourcePos: Position,
  tp: RPt,
  targetPos: Position,
  thirdParty: RBox[],
  sourceBox: RBox | null,
  targetBox: RBox | null,
  lane = 0,
): RPt[] | null {
  // Without both endpoint boxes we can't build the outline loop → fall back to
  // a plain 1-bend orthogonal path.
  if (!sourceBox || !targetBox) {
    const vertical = sourcePos === Position.Top || sourcePos === Position.Bottom
    const mid: RPt = vertical ? { x: sp.x, y: tp.y } : { x: tp.x, y: sp.y }
    return simplifyOrtho([sp, mid, tp])
  }
  // Delegate to the general MINIMAL orthogonal router, which covers EVERY
  // relative-geometry case with the fewest segments:
  //   - facing & aligned        → 1 straight segment
  //   - facing & offset         → 1 elbow (out → across → in)
  //   - facing but overlapped/blocked → side corridor (around the node pair)
  //   - same-direction (top→top, left→left, …) → corridor Z (2 bends)
  //   - mixed axis (top→side)   → 1 elbow / L bend (3 segments)
  // Only when even those are blocked does it escalate to the full
  // obstacle-avoiding A* (`routeAvoidPolyline`). This replaces the old
  // facing-only branch that dumped every non-facing pair onto a heavy 5-segment
  // union-outline loop (the bug the user reported for top→top / side→top / and
  // the A-bottom→B-top overlap cases).
  return orthoMinimal(sp, sourcePos, tp, targetPos, thirdParty, sourceBox, targetBox, lane)
}

/** The cheap orthogonal Z between two handles: leave along each handle's
 *  outward normal, meet on the shared mid line (shifted by `lane` so
 *  coincident connectors don't overlap). No collision tests — used as the
 *  direct fast path by `routeOrthogonal` and as the live preview while a node
 *  is being dragged. */
function orthoDirect(sp: RPt, sourcePos: Position, tp: RPt, targetPos: Position, lane = 0): RPt[] {
  const m = ROUTE_MARGIN
  const outS = posOutward(sourcePos)
  const outT = posOutward(targetPos)
  const a0: RPt = { x: sp.x + outS.x * m, y: sp.y + outS.y * m }
  const a1: RPt = { x: tp.x + outT.x * m, y: tp.y + outT.y * m }
  const vertical = sourcePos === Position.Top || sourcePos === Position.Bottom
  if (vertical) {
    const midX = (a0.x + a1.x) / 2 + lane
    return simplifyOrtho([sp, a0, { x: midX, y: a0.y }, { x: midX, y: a1.y }, a1, tp])
  }
  const midY = (a0.y + a1.y) / 2 + lane
  return simplifyOrtho([sp, a0, { x: a0.x, y: midY }, { x: a1.x, y: midY }, a1, tp])
}

/** Minimal orthogonal connector for two FACING handles (bottom↔top or
 *  left↔right). No margin stubs, no detour — just the fewest segments that keep
 *  perpendicular entry/exit:
 *   - aligned (perpendicular offset < ALIGN_EPS): ONE straight segment.
 *   - offset: a single elbow (3 segments: out → across → in), the bend sitting
 *     midway on the shared axis. This is the clean draw.io / React-Flow default
 *     look, and it collapses to a straight line automatically when aligned.
 *  Non-facing pairs (e.g. bottom→bottom) are NOT handled here — the caller
 *  falls back to obstacle-avoidance for those. */
function orthoElbow(sp: RPt, sourcePos: Position, tp: RPt, targetPos: Position): RPt[] {
  const vertical = sourcePos === Position.Top || sourcePos === Position.Bottom
  if (vertical) {
    if (Math.abs(sp.x - tp.x) < ALIGN_EPS) return [sp, tp]
    const midY = (sp.y + tp.y) / 2
    return [sp, { x: sp.x, y: midY }, { x: tp.x, y: midY }, tp]
  }
  if (Math.abs(sp.y - tp.y) < ALIGN_EPS) return [sp, tp]
  const midX = (sp.x + tp.x) / 2
  return [sp, { x: midX, y: sp.y }, { x: midX, y: tp.y }, tp]
}

/** Direct orthogonal Z routed through a single side channel (right/left/top/bottom
 *  of the source+target union). Produces a clean S-curve that BENDS AROUND the
 *  node pair — not the mid-X channel that the old `orthoDirect` used (which
 *  cut diagonally across the gap and produced the visible "going up / left
 *  / down / right again" snake when target was left-and-below source). Used
 *  as the unblocked fast path by `routeOrthogonal`. */
function orthoSideChannel(
  sp: RPt,
  sourcePos: Position,
  tp: RPt,
  targetPos: Position,
  channel: 'right' | 'left' | 'top' | 'bottom',
  sBox: RBox,
  tBox: RBox,
  lane = 0,
): RPt[] {
  const m = ROUTE_MARGIN
  const outS = posOutward(sourcePos)
  const outT = posOutward(targetPos)
  const a0: RPt = { x: sp.x + outS.x * m, y: sp.y + outS.y * m }
  const a1: RPt = { x: tp.x + outT.x * m, y: tp.y + outT.y * m }
  const ux = Math.min(sBox.x, tBox.x)
  const uy = Math.min(sBox.y, tBox.y)
  const uw = Math.max(sBox.x + sBox.w, tBox.x + tBox.w) - ux
  const uh = Math.max(sBox.y + sBox.h, tBox.y + tBox.h) - uy
  let cand: RPt[]
  if (channel === 'right') {
    const cx = ux + uw + m + lane
    cand = [sp, a0, { x: cx, y: a0.y }, { x: cx, y: a1.y }, a1, tp]
  } else if (channel === 'left') {
    const cx = ux - m - lane
    cand = [sp, a0, { x: cx, y: a0.y }, { x: cx, y: a1.y }, a1, tp]
  } else if (channel === 'bottom') {
    const cy = uy + uh + m + lane
    cand = [sp, a0, { x: a0.x, y: cy }, { x: a1.x, y: cy }, a1, tp]
  } else {
    const cy = uy - m - lane
    cand = [sp, a0, { x: a0.x, y: cy }, { x: a1.x, y: cy }, a1, tp]
  }
  return simplifyOrtho(cand)
}

/** Which side of the (source+target) union to swing a facing connector around
 *  when the clean minimal elbow is blocked (e.g. A above B but B's top is higher
 *  than A's bottom → the nodes overlap vertically). Vertical facing pairs swing
 *  left/right of the pair; horizontal facing pairs swing above/below. */
function chooseChannel(
  sBox: RBox,
  tBox: RBox,
  sPos: Position,
  tPos: Position,
): 'right' | 'left' | 'top' | 'bottom' {
  const sCx = sBox.x + sBox.w / 2
  const tCx = tBox.x + tBox.w / 2
  const sCy = sBox.y + sBox.h / 2
  const tCy = tBox.y + tBox.h / 2
  const dx = tCx - sCx
  const dy = tCy - sCy
  const verticalFacing =
    (sPos === Position.Top || sPos === Position.Bottom) &&
    (tPos === Position.Top || tPos === Position.Bottom)
  if (verticalFacing) return dx >= 0 ? 'right' : 'left'
  return dy >= 0 ? 'bottom' : 'top'
}

/** General MINIMAL orthogonal connector for ANY two handles — the single entry
 *  point that the orthogonal router delegates to after the no-box guard. It
 *  produces the fewest possible segments for the given relative geometry and
 *  only escalates to the full obstacle-avoiding A* (`routeAvoidPolyline`) when
 *  nothing simpler fits:
 *
 *    facing & aligned            → 1 straight segment
 *    facing & offset             → 1 elbow (out → across → in)
 *    facing but overlapped/blocked → side corridor (2 bends, around the pair)
 *    same-direction (top→top, left→left, …) → corridor Z (2 bends)
 *    mixed axis (top→side, left→top, …)    → 1 elbow / L bend (3 segments)
 *
 * `clean` rejects any candidate that cuts through a node (source, target, or a
 * third party) — so the "A bottom→B top where B's top is above A's bottom"
 * overlap case correctly skips the straight/elbow and routes around the side. */
function orthoMinimal(
  sp: RPt,
  sourcePos: Position,
  tp: RPt,
  targetPos: Position,
  thirdParty: RBox[],
  sourceBox: RBox,
  targetBox: RBox,
  lane = 0,
): RPt[] | null {
  const m = ROUTE_MARGIN
  const outS = posOutward(sourcePos)
  const outT = posOutward(targetPos)
  const a0: RPt = { x: sp.x + outS.x * m, y: sp.y + outS.y * m }
  const a1: RPt = { x: tp.x + outT.x * m, y: tp.y + outT.y * m }

  const clean = (pts: RPt[]): boolean => {
    const simp = simplifyOrtho(pts)
    if (polylineHits(simp, thirdParty)) return false
    if (polylineHitsBody(simp, [sourceBox])) return false
    if (polylineHitsBody(simp, [targetBox])) return false
    return true
  }

  const sV = sourcePos === Position.Top || sourcePos === Position.Bottom
  const tV = targetPos === Position.Top || targetPos === Position.Bottom
  const facing =
    (sourcePos === Position.Bottom && targetPos === Position.Top) ||
    (sourcePos === Position.Top && targetPos === Position.Bottom) ||
    (sourcePos === Position.Left && targetPos === Position.Right) ||
    (sourcePos === Position.Right && targetPos === Position.Left)

  if (facing) {
    // Clean minimal elbow first (straight when aligned, else 1 elbow).
    const dc = orthoElbow(sp, sourcePos, tp, targetPos)
    if (clean(dc)) return dc
    // Facing but the elbow would cut a node (e.g. vertical overlap) → wrap
    // around the side of the union instead of cutting through.
    const side = orthoSideChannel(
      sp,
      sourcePos,
      tp,
      targetPos,
      chooseChannel(sourceBox, targetBox, sourcePos, targetPos),
      sourceBox,
      targetBox,
      lane,
    )
    if (clean(side)) return side
  } else if (sV === tV) {
    // Both exits on the SAME axis but NOT facing (top→top, bottom→bottom,
    // left→left, right→right): a corridor route. Straight when the cross-axis
    // is aligned; otherwise out of each node, across at a free corridor, in.
    if (sV) {
      if (Math.abs(sp.x - tp.x) < ALIGN_EPS) return [sp, tp]
      const cy =
        sourcePos === Position.Top && targetPos === Position.Top
          ? Math.min(a0.y, a1.y) - m
          : Math.max(a0.y, a1.y) + m
      const cand = [sp, a0, { x: a0.x, y: cy }, { x: a1.x, y: cy }, a1, tp]
      if (clean(cand)) return simplifyOrtho(cand)
    } else {
      if (Math.abs(sp.y - tp.y) < ALIGN_EPS) return [sp, tp]
      const cx =
        sourcePos === Position.Left && targetPos === Position.Left
          ? Math.min(a0.x, a1.x) - m
          : Math.max(a0.x, a1.x) + m
      const cand = [sp, a0, { x: cx, y: a0.y }, { x: cx, y: a1.y }, a1, tp]
      if (clean(cand)) return simplifyOrtho(cand)
    }
  } else {
    // Mixed axes (one vertical exit, one horizontal exit) → single-bend L.
    // The corner keeps each handle's adjacent segment on its own axis so the
    // connector leaves/enters the nodes perpendicular to their edges.
    const corner: RPt = sV ? { x: a0.x, y: a1.y } : { x: a1.x, y: a0.y }
    const cand = [sp, a0, corner, a1, tp]
    if (clean(cand)) return simplifyOrtho(cand)
    // Backup corner (handy when one direction is locally blocked).
    const corner2: RPt = sV ? { x: a1.x, y: a0.y } : { x: a0.x, y: a1.y }
    const cand2 = [sp, a0, corner2, a1, tp]
    if (clean(cand2)) return simplifyOrtho(cand2)
  }

  // Nothing minimal fit → full obstacle avoidance (union-outline loop or A*).
  return routeAvoidPolyline(sp, sourcePos, tp, targetPos, thirdParty, sourceBox, targetBox, lane)
}

/** Obstacle-avoiding polyline (union-outline side channel, or A* around every
 *  node) — WITHOUT the direct fast-path. Shared by the orthogonal router (when
 *  the direct Z is blocked) and the curved router (when the direct bezier is
 *  blocked). Returns axis-aligned waypoints, or null if no route fits. */
function routeAvoidPolyline(
  sp: RPt,
  sourcePos: Position,
  tp: RPt,
  targetPos: Position,
  thirdParty: RBox[],
  sourceBox: RBox | null,
  targetBox: RBox | null,
  margin: number = ROUTE_MARGIN,
): RPt[] | null {
  const m = margin
  const outS = posOutward(sourcePos)
  const outT = posOutward(targetPos)
  const a0: RPt = { x: sp.x + outS.x * m, y: sp.y + outS.y * m }
  const a1: RPt = { x: tp.x + outT.x * m, y: tp.y + outT.y * m }
  // Without both endpoint boxes we can't build the outline loop → fall back to
  // a plain 1-bend orthogonal path.
  if (!sourceBox || !targetBox) {
    const vertical = sourcePos === Position.Top || sourcePos === Position.Bottom
    const mid: RPt = vertical ? { x: sp.x, y: tp.y } : { x: tp.x, y: sp.y }
    return simplifyOrtho([sp, mid, tp])
  }
  // Union outline of the two endpoints. The connector loops around this.
  const ux = Math.min(sourceBox.x, targetBox.x)
  const uy = Math.min(sourceBox.y, targetBox.y)
  const uw = Math.max(sourceBox.x + sourceBox.w, targetBox.x + targetBox.w) - ux
  const uh = Math.max(sourceBox.y + sourceBox.h, targetBox.y + targetBox.h) - uy
  const sCx = sourceBox.x + sourceBox.w / 2
  const sCy = sourceBox.y + sourceBox.h / 2
  const tCx = targetBox.x + targetBox.w / 2
  const tCy = targetBox.y + targetBox.h / 2
  const dx = tCx - sCx
  const dy = tCy - sCy
  const verticalSep = Math.abs(dy) >= Math.abs(dx)
  // Pick the channel side(s) consistent with the exit/entry directions so the
  // outward stub never has to cross a node. A left-exit paired with a
  // right-entry (or vice-versa) cannot be satisfied by a single side channel
  // without cutting through a node → leave `sides` empty and let A* handle it.
  let sides: ('right' | 'left' | 'top' | 'bottom')[] = []
  if (verticalSep) {
    const conflict = (outS.x > 0 && outT.x < 0) || (outS.x < 0 && outT.x > 0)
    if (!conflict) {
      if (outS.x > 0) sides = ['right', 'left']
      else if (outS.x < 0) sides = ['left', 'right']
      else sides = ['right', 'left']
    }
  } else {
    const conflict = (outS.y > 0 && outT.y < 0) || (outS.y < 0 && outT.y > 0)
    if (!conflict) {
      if (outS.y > 0) sides = ['bottom', 'top']
      else if (outS.y < 0) sides = ['top', 'bottom']
      else sides = ['bottom', 'top']
    }
  }
  for (const side of sides) {
    let cand: RPt[]
    if (side === 'right') {
      const cx = ux + uw + m
      cand = [sp, a0, { x: cx, y: a0.y }, { x: cx, y: a1.y }, a1, tp]
    } else if (side === 'left') {
      const lx = ux - m
      cand = [sp, a0, { x: lx, y: a0.y }, { x: lx, y: a1.y }, a1, tp]
    } else if (side === 'bottom') {
      const cy = uy + uh + m
      cand = [sp, a0, { x: a0.x, y: cy }, { x: a1.x, y: cy }, a1, tp]
    } else {
      const tyv = uy - m
      cand = [sp, a0, { x: a0.x, y: tyv }, { x: a1.x, y: tyv }, a1, tp]
    }
    cand = simplifyOrtho(cand)
    const hitThird = polylineHits(cand, thirdParty)
    const hitSrc = polylineHitsBody(cand, [sourceBox])
    const hitTgt = polylineHitsBody(cand, [targetBox])
    if (!hitThird && !hitSrc && !hitTgt) return cand
  }
  // No clear side channel → A* around every node (source, target, third-party).
  const allBoxes: RBox[] = [...thirdParty, sourceBox, targetBox]
  const obs = allBoxes.map((b) => ({ x: b.x - m, y: b.y - m, w: b.w + 2 * m, h: b.h + 2 * m }))
  const cells = aStarRoute(a0, a1, obs)
  if (!cells || cells.length === 0) {
    const vertical = sourcePos === Position.Top || sourcePos === Position.Bottom
    const mid: RPt = vertical ? { x: sp.x, y: tp.y } : { x: tp.x, y: sp.y }
    return simplifyOrtho([sp, mid, tp])
  }
  const horizExit = outS.x !== 0
  const horizEnter = outT.x !== 0
  // Snap the exit/entry stubs onto the SAME coarse grid the A* path lives on,
  // but ONLY along the handle's exit axis — the cross-axis coordinate stays
  // pinned to the handle position so the connector still enters/leaves the
  // node perfectly perpendicular to its edge. Pinning both axes would snap the
  // stub off the handle and create a diagonal segment at the node; pinning one
  // axis removes the sub-cell zig-zag (e.g. a0 sitting a few px off the first
  // grid cell) that otherwise rounds into a visible kink.
  const gb = gridBasis(a0, a1, obs)
  const sa0: RPt = horizExit
    ? { x: gb.snapX(a0.x), y: sp.y }
    : { x: sp.x, y: gb.snapY(a0.y) }
  const sa1: RPt = horizEnter
    ? { x: gb.snapX(a1.x), y: tp.y }
    : { x: tp.x, y: gb.snapY(a1.y) }
  const c0 = cells[0]
  const cN = cells[cells.length - 1]
  const corner0: RPt = horizExit ? { x: c0.x, y: sa0.y } : { x: sa0.x, y: c0.y }
  const cornerN: RPt = horizEnter ? { x: sa1.x, y: cN.y } : { x: cN.x, y: sa1.y }
  const pts: RPt[] = [sp, sa0, corner0, ...cells, cornerN, sa1, tp]
  return simplifyOrtho(pts)
}

/** Sample the same cubic bezier that `bezierWithDir` draws, into `n+1` points,
 *  so the curved connector can be collision-tested against node boxes. */
function bezierPathPoints(
  sp: RPt,
  sd: { x: number; y: number },
  tp: RPt,
  td: { x: number; y: number },
  n: number,
  lane = 0,
): RPt[] {
  const c = 0.25
  const L = Math.hypot(tp.x - sp.x, tp.y - sp.y)
  const bow = c * L
  const g1 = (tp.x - sp.x) * sd.x + (tp.y - sp.y) * sd.y
  const o1 = Math.max(controlOffset(g1, c), bow)
  const g2 = (sp.x - tp.x) * td.x + (sp.y - tp.y) * td.y
  const o2 = Math.max(controlOffset(g2, c), bow)
  const sway = lanePerp(sp, tp, lane)
  const c1x = sp.x + sd.x * o1 + sway.x
  const c1y = sp.y + sd.y * o1 + sway.y
  const c2x = tp.x + td.x * o2 + sway.x
  const c2y = tp.y + td.y * o2 + sway.y
  const out: RPt[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const u = 1 - t
    const b0 = u * u * u
    const b1 = 3 * u * u * t
    const b2 = 3 * u * t * t
    const b3 = t * t * t
    out.push({
      x: b0 * sp.x + b1 * c1x + b2 * c2x + b3 * tp.x,
      y: b0 * sp.y + b1 * c1y + b2 * c2y + b3 * tp.y,
    })
  }
  return out
}

/** Curved (smooth) connector that ALSO avoids nodes — just like the orthogonal
 *  router. When the direct bezier is clear of every node it is used as-is
 *  (current behavior, with corner endpoints leaving at 45°). When it is
 *  blocked, the connector follows the same obstacle-avoiding polyline but
 *  rendered as a smooth spline through its waypoints, so it bends around
 *  obstacles while staying curved. `startDir`/`endDir` are the outward handle
 *  normals, used to orient arrowheads. */
function routeSmooth(
  sp: RPt,
  sourceHandle: string | null | undefined,
  tp: RPt,
  targetHandle: string | null | undefined,
  sourcePos: Position,
  targetPos: Position,
  thirdParty: RBox[],
  sourceBox: RBox | null,
  targetBox: RBox | null,
  lane = 0,
): { d: string; lx: number; ly: number; startDir: { x: number; y: number }; endDir: { x: number; y: number } } {
  const sd = handleDir(sourceHandle)
  const td = handleDir(targetHandle)
  const direct = bezierWithDir(sp, sd, tp, td, 0.25, lane)
  // Clear of every node → use the straight bezier (unchanged appearance).
  const samples = bezierPathPoints(sp, sd, tp, td, 24, lane)
  const hitThird = polylineHits(samples, thirdParty)
  const hitSrc = sourceBox ? polylineHitsBody(samples, [sourceBox]) : false
  const hitTgt = targetBox ? polylineHitsBody(samples, [targetBox]) : false
  if (!hitThird && !hitSrc && !hitTgt) {
    return { d: direct.d, lx: direct.lx, ly: direct.ly, startDir: sd, endDir: td }
  }
  // Blocked → route around and smooth the avoidance polyline into a curve.
  if (!sourceBox || !targetBox) {
    return { d: direct.d, lx: direct.lx, ly: direct.ly, startDir: sd, endDir: td }
  }
  const poly = routeAvoidPolyline(sp, sourcePos, tp, targetPos, thirdParty, sourceBox, targetBox, ROUTE_MARGIN + CURVE_MARGIN_EXTRA)
  if (!poly) {
    return { d: direct.d, lx: direct.lx, ly: direct.ly, startDir: sd, endDir: td }
  }
  // Render the avoidance polyline as a rounded-orthogonal path (same clean
  // circular-arc corners as the orthogonal router) instead of a Catmull-Rom
  // spline — the spline curls at the node exit and can cut into a node. The
  // extra margin above keeps the rounded corners clear of every node.
  const d = orthoPathD(poly, CURVE_ROUND)
  const mid = polylineMidpoint(poly)
  return {
    d,
    lx: mid.x,
    ly: mid.y,
    startDir: posOutward(sourcePos),
    endDir: posOutward(targetPos),
  }
}

/** Midpoint (by arc length) of a polyline — used to place waypoint-edge labels. */
function polylineMidpoint(pts: { x: number; y: number }[]): { x: number; y: number } {
  if (pts.length === 0) return { x: 0, y: 0 }
  if (pts.length === 1) return pts[0]
  let total = 0
  const segLen: number[] = []
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    segLen.push(l)
    total += l
  }
  let target = total / 2
  for (let i = 0; i < segLen.length; i++) {
    if (target <= segLen[i] || i === segLen.length - 1) {
      const r = segLen[i] === 0 ? 0 : target / segLen[i]
      return {
        x: pts[i].x + (pts[i + 1].x - pts[i].x) * r,
        y: pts[i].y + (pts[i + 1].y - pts[i].y) * r,
      }
    }
    target -= segLen[i]
  }
  return pts[Math.floor(pts.length / 2)]
}

/** Point at fraction `t` (0..1, by arc length) along an actual SVG path string
 *  `d` (bezier / rounded-orthogonal / straight — any path). This lets the
 *  waypoint "+" bubble sit EXACTLY on the rendered connector instead of on the
 *  straight source→target chord, which is off the curve whenever the connector
 *  is not a straight line. Returns the arithmetic midpoint of the chord as a
 *  safe fallback when no DOM is available (e.g. headless / SSR). */
const pathPointCache = new Map<string, RPt>()
const PATH_POINT_CACHE_MAX = 600

function pathPointAtFraction(d: string, t: number): { x: number; y: number } {
  // Measuring means creating an off-screen <path>, laying it out and reading
  // getTotalLength/getPointAtLength — far too heavy to redo on every render of
  // every selected connector, so results are memoized on (d, t).
  const ck = `${t}|${d}`
  const hit = pathPointCache.get(ck)
  if (hit) return hit
  const val = measurePathPoint(d, t)
  if (pathPointCache.size >= PATH_POINT_CACHE_MAX) pathPointCache.clear()
  pathPointCache.set(ck, val)
  return val
}

function measurePathPoint(d: string, t: number): { x: number; y: number } {
  if (typeof document === 'undefined' || !document.body) {
    const nums = (d.match(/-?\d*\.?\d+/g) ?? []).map(Number)
    if (nums.length >= 4) {
      const xs = nums.filter((_, i) => i % 2 === 0)
      const ys = nums.filter((_, i) => i % 2 === 1)
      return { x: (xs[0] + xs[xs.length - 1]) / 2, y: (ys[0] + ys[ys.length - 1]) / 2 }
    }
    return { x: 0, y: 0 }
  }
  try {
    const svgNS = 'http://www.w3.org/2000/svg'
    let svg = document.getElementById('__ctt_path_measure') as SVGSVGElement | null
    if (!svg) {
      svg = document.createElementNS(svgNS, 'svg') as SVGSVGElement
      svg.setAttribute('id', '__ctt_path_measure')
      svg.setAttribute('width', '0')
      svg.setAttribute('height', '0')
      svg.style.position = 'absolute'
      svg.style.left = '-9999px'
      svg.style.top = '-9999px'
      svg.style.visibility = 'hidden'
      svg.style.pointerEvents = 'none'
      document.body.appendChild(svg)
    }
    const el = document.createElementNS(svgNS, 'path') as SVGPathElement
    el.setAttribute('d', d)
    svg.appendChild(el)
    const len = el.getTotalLength()
    const pt = len > 0 ? el.getPointAtLength(len * Math.max(0, Math.min(1, t))) : { x: 0, y: 0 }
    svg.removeChild(el)
    return { x: pt.x, y: pt.y }
  } catch {
    const nums = (d.match(/-?\d*\.?\d+/g) ?? []).map(Number)
    if (nums.length >= 4) {
      const xs = nums.filter((_, i) => i % 2 === 0)
      const ys = nums.filter((_, i) => i % 2 === 1)
      return { x: (xs[0] + xs[xs.length - 1]) / 2, y: (ys[0] + ys[ys.length - 1]) / 2 }
    }
    return { x: 0, y: 0 }
  }
}

/** Filled triangle arrowhead drawn as a real <path> so Fabric's SVG loader
 *  (which ignores <marker>) still renders it on the canvas. `tip` is the edge's
 *  endpoint on the target node; the triangle points in the travel direction
 *  INTO the node (opposite the handle's outward normal). */
function arrowHeadPath(
  tip: { x: number; y: number },
  dir: { x: number; y: number },
  color: string,
): string {
  // `dir` is the outward unit normal from the node center to the handle; the
  // connector travels INTO the node, i.e. along -dir.
  const dx = -dir.x, dy = -dir.y
  const L = 9, hw = 4
  const bcx = tip.x - dx * L, bcy = tip.y - dy * L
  const px = -dy, py = dx // perpendicular
  const c1x = bcx + px * hw, c1y = bcy + py * hw
  const c2x = bcx - px * hw, c2y = bcy - py * hw
  return `<path d="M ${tip.x.toFixed(2)},${tip.y.toFixed(2)} L ${c1x.toFixed(2)},${c1y.toFixed(2)} L ${c2x.toFixed(2)},${c2y.toFixed(2)} Z" fill="${color}" stroke="${color}" stroke-width="1" stroke-linejoin="round"/>`
}

/** Shortest distance from point `p` to segment a–b (for waypoint insertion). */
function distToSegment(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y)
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/** Build a clean, standalone SVG string from the model.
 *  - Default (file/SVG/PNG export): arrowheads use SVG <marker>s (browsers
 *    render them natively).
 *  - `forCanvas: true`: arrowheads are emitted as real filled <path> triangles,
 *    because Fabric's SVG loader silently DROPS <marker> elements and the canvas
 *    import would otherwise lose every arrowhead. */
function flowToSvg(model: FlowModel, opts?: { forCanvas?: boolean }): string {
  const forCanvas = opts?.forCanvas === true
  const pad = 24
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const n of model.nodes) {
    minX = Math.min(minX, n.position.x)
    minY = Math.min(minY, n.position.y)
    maxX = Math.max(maxX, n.position.x + n.data.width)
    maxY = Math.max(maxY, n.position.y + n.data.height)
  }
  if (!Number.isFinite(minX)) {
    minX = 0
    minY = 0
    maxX = 200
    maxY = 120
  }
  const x0 = minX - pad
  const y0 = minY - pad
  const W = maxX - minX + pad * 2
  const H = maxY - minY + pad * 2
  const out: string[] = []
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="${x0} ${y0} ${W} ${H}">`,
  )

  // NOTE: arrowheads are emitted as real filled <path> triangles below (one per
  // edge) rather than SVG <marker>s. Fabric's SVG loader silently DROPS
  // <marker> elements, so the canvas import would otherwise lose every
  // arrowhead. The triangle is computed from the target handle side so it
  // points into the node just like the live React-Flow renderer.
  // For file/SVG export (opened in browsers) we still emit <marker>s, which
  // native renderers handle fine — so keep them in that mode.
  const edgeColors = Array.from(
    new Set(model.edges.map((e) => ((e.data ?? {}) as FlowEdgeData).stroke ?? DEFAULT_STROKE)),
  )
  if (!forCanvas) {
    const defs = edgeColors
      .map(
        (c, i) =>
          `<marker id="cttArr${i}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${c}"/></marker>`,
      )
      .join('')
    out.push(`<defs>${defs}</defs>`)
  }
  // White page background: keep it for file/SVG/PNG export (so the figure is
  // not transparent when opened elsewhere), but DROP it when importing to the
  // canvas (forCanvas) so the diagram lands with a transparent background and
  // can sit on top of existing canvas content.
  if (!forCanvas) {
    out.push(`<rect x="${x0}" y="${y0}" width="${W}" height="${H}" fill="#ffffff"/>`)
  }

  // Edges first (under nodes).
  // All node boxes, used for orthogonal obstacle-avoiding routing.
  const nodeBoxes = model.nodes
    .map((n) => {
      const box = nodeBox(n)
      return box ? { id: n.id, box } : null
    })
    .filter((x): x is { id: string; box: RBox } => x !== null)
  // Same lane fan-out as the live renderer, so coincident connectors stay
  // separated in the exported figure instead of collapsing into one line.
  const lanes = laneOffsets(model.edges)
  // Same handle fan-out as the live renderer, so a cluster of connectors meeting
  // one node side spreads into a tidy bus in the export too.
  const ports = portSpread(model.edges)
  for (const e of model.edges) {
    const s = model.nodes.find((n) => n.id === e.source)
    const t = model.nodes.find((n) => n.id === e.target)
    if (!s || !t) continue
    const d = (e.data ?? {}) as FlowEdgeData
    const stroke = d.stroke ?? DEFAULT_STROKE
    const sw = d.strokeWidth ?? 2
    const dashed = d.dashed
    const arrow = d.arrow !== false
    const startArrow = d.startArrow === true
    const pathType = d.pathType ?? 'smoothstep'
    const lane = lanes.get(e.id) ?? 0
    const sTan = handleTangent(e.sourceHandle)
    const tTan = handleTangent(e.targetHandle)
    const sClamp = Math.max(-nodeHalf(s, e.sourceHandle), Math.min(nodeHalf(s, e.sourceHandle), ports.source.get(e.id) ?? 0))
    const tClamp = Math.max(-nodeHalf(t, e.targetHandle), Math.min(nodeHalf(t, e.targetHandle), ports.target.get(e.id) ?? 0))
    const sp = {
      x: handlePoint(s, e.sourceHandle).x + sTan.x * sClamp,
      y: handlePoint(s, e.sourceHandle).y + sTan.y * sClamp,
    }
    const tp = {
      x: handlePoint(t, e.targetHandle).x + tTan.x * tClamp,
      y: handlePoint(t, e.targetHandle).y + tTan.y * tClamp,
    }
    const sourcePos = handleSide(s, e.sourceHandle)
    const targetPos = handleSide(t, e.targetHandle)
    let dPath = ''
    let lx = (sp.x + tp.x) / 2
    let ly = (sp.y + tp.y) / 2
    // Outward handle normals for arrowheads; overridden by the curved router
    // when it routes around an obstacle (the connector then enters along an
    // axis, not a 45° corner direction).
    let endDir: { x: number; y: number } = posOutward(targetPos)
    let startDir: { x: number; y: number } = posOutward(sourcePos)
    const pts = (d.points ?? []) as { x: number; y: number }[]
    if (pts.length > 0) {
      // Manual waypoints: polyline through source -> points -> target.
      const anchors = [sp, ...pts, tp]
      let path = `M ${anchors[0].x},${anchors[0].y}`
      for (let i = 1; i < anchors.length; i++) path += ` L ${anchors[i].x},${anchors[i].y}`
      dPath = path
      const mid = polylineMidpoint(anchors)
      lx = mid.x
      ly = mid.y
    } else if (pathType === 'straight') {
      dPath = straightPathD(sp, tp, lane)
    } else if (pathType === 'smooth') {
      // Curved connector — also avoids nodes. When the direct bezier is clear
      // it is used as-is (corner endpoints leave at 45°, draw.io-style); when
      // blocked it follows the obstacle-avoiding route, smoothed into a curve.
      const sBox = nodeBox(s)
      const tBox = nodeBox(t)
      const obstacles = nodeBoxes
        .filter((b) => b.id !== e.source && b.id !== e.target)
        .map((b) => b.box)
      const r = routeSmooth(sp, e.sourceHandle, tp, e.targetHandle, sourcePos, targetPos, obstacles, sBox, tBox, lane)
      dPath = r.d
      lx = r.lx
      ly = r.ly
      endDir = r.endDir
      startDir = r.startDir
    } else {
      // Orthogonal (smoothstep / step): route around every node — including
      // the source/target themselves — when the straight 1-bend path would
      // cut through one.
      const sBox = nodeBox(s)
      const tBox = nodeBox(t)
      const obstacles = nodeBoxes
        .filter((b) => b.id !== e.source && b.id !== e.target)
        .map((b) => b.box)
      const routed = routeOrthogonal(sp, sourcePos, tp, targetPos, obstacles, sBox, tBox, lane)
      if (routed) {
        dPath = orthoPathD(routed, pathType === 'step' ? 0 : ORTHO_ROUND)
        const mid = polylineMidpoint(routed)
        lx = mid.x
        ly = mid.y
      } else {
        const r = getSmoothStepPath({
          sourceX: sp.x,
          sourceY: sp.y,
          sourcePosition: sourcePos,
          targetX: tp.x,
          targetY: tp.y,
          targetPosition: targetPos,
          borderRadius: pathType === 'step' ? 0 : ORTHO_ROUND,
        })
        dPath = r[0]
        lx = r[1]
        ly = r[2]
      }
    }
    const ci = Math.max(0, edgeColors.indexOf(stroke))
    const markerEndAttr = !forCanvas && arrow ? `marker-end="url(#cttArr${ci})"` : ''
    const markerStartAttr = !forCanvas && startArrow ? `marker-start="url(#cttArr${ci})"` : ''
    const dash = dashed ? ' stroke-dasharray="6 4"' : ''
    out.push(
      `<path d="${dPath}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"${dash} ${markerEndAttr}${markerStartAttr}/>`,
    )
    if (forCanvas && arrow) {
      out.push(arrowHeadPath(tp, endDir, stroke))
    }
    if (forCanvas && startArrow) {
      out.push(arrowHeadPath(sp, startDir, stroke))
    }
    if (d.label) {
      // Honor the label position (start / middle / end) along the connector,
      // measured on the REAL emitted path so the exported label sits exactly
      // where the editor shows it (the old anchor-walk used the straight
      // source→target chord and drifted off every curved / routed connector).
      const labelPos = d.labelPos ?? 'middle'
      const lp = pathPointAtFraction(
        dPath,
        labelPos === 'start' ? 0.15 : labelPos === 'end' ? 0.85 : 0.5,
      )
      let lpx = lp.x
      let lpy = lp.y
      if (!Number.isFinite(lpx) || !Number.isFinite(lpy) || (lpx === 0 && lpy === 0)) {
        lpx = lx
        lpy = ly
      }
      const lines = d.label.split('\n')
      const fs = 12
      const lh = Math.round(fs * 1.3)
      const startY = lpy - ((lines.length - 1) * lh) / 2
      // White halo underlay first, then the colored label on top — Fabric does
      // not support paint-order, so draw the halo as a separate white text.
      // One <text> element per line (x/y on the element itself, NOT on a
      // <tspan>) keeps multi-line labels correctly placed when imported onto
      // the canvas; the browser renders them identically.
      // Fabric (forCanvas import) ignores `dominant-baseline` and treats the
      // SVG `y` as the TEXT BASELINE, so a label whose center should sit at Y
      // actually renders ~0.35*fs ABOVE Y. Shift the text down by 0.35*fs so
      // it lands centered on the node in the canvas. For file/browser export
      // (not forCanvas) browsers DO honor dominant-baseline, so emit it there
      // instead and keep y unchanged.
      const dy = forCanvas ? fs * 0.35 : 0
      const dbAttr = forCanvas ? '' : ' dominant-baseline="middle"'
      for (let i = 0; i < lines.length; i++) {
        const ty = (startY + i * lh + dy).toFixed(2)
        const tx = lpx.toFixed(2)
        const t = escapeXml(lines[i])
        out.push(
          `<text x="${tx}" y="${ty}" text-anchor="middle"${dbAttr} font-family="sans-serif" font-size="${fs}" fill="#ffffff" stroke="#ffffff" stroke-width="3.4" stroke-linejoin="round">${t}</text>`,
          `<text x="${tx}" y="${ty}" text-anchor="middle"${dbAttr} font-family="sans-serif" font-size="${fs}" fill="${stroke}">${t}</text>`,
        )
      }
    }
  }

  // Nodes.
  for (const n of model.nodes) {
    const { shape, label, fill, stroke, width, height } = n.data
    const strokeWidth = n.data.strokeWidth ?? STROKE_W
    const fontSize = n.data.fontSize ?? 13
    const fontWeight = n.data.bold ? 700 : 400
    const fontStyle = n.data.italic ? 'italic' : 'normal'
    const textColor = n.data.textColor ?? '#1e293b'
    if (shape === 'image' && n.data.image) {
      out.push(
        `<image href="${n.data.image}" x="${n.position.x}" y="${n.position.y}" width="${width}" height="${height}" preserveAspectRatio="none"/>`,
      )
      continue
    }
    if (shape === 'table' && n.data.table) {
      out.push(renderTableSvg(n, strokeWidth, textColor))
      continue
    }
    if (shape !== 'text' && shape !== 'richtext') {
      out.push(
        `<g transform="translate(${n.position.x},${n.position.y})">${shapeInnerSvg(shape, width, height, fill, stroke, strokeWidth)}</g>`,
      )
    }
    // Text content: a normal shape's label, a container's header title, or a
    // rich-text node's HTML (stripped to plain text for export).
    const textSrc = shape === 'richtext' ? (n.data.richText ?? '') : label
    if (textSrc) {
      const isContainerTitle = shape === 'container'
      const cx = n.position.x + width / 2
      let cy = n.position.y + height / 2
      if (isContainerTitle) cy = n.position.y + Math.min(14, height * 0.14)
      const lines = (shape === 'richtext' ? htmlToText(textSrc) : textSrc).split('\n')
      const lh = Math.round(fontSize * 1.25)
      const startY = cy - ((lines.length - 1) * lh) / 2
      // One <text> element per line. Fabric's SVG loader ignores per-line
      // x/y on <tspan> (it concatenates every tspan into a single line) and
      // also ignores x/y when they are only on the <tspan>. Putting x/y on
      // the <text> element AND emitting one element per line keeps the label
      // correctly centered over the node on canvas import, and renders
      // identically when the file is opened in a browser.
      // Same Fabric baseline fix as edge labels: forCanvas shifts text down
      // by 0.35*fontSize (Fabric ignores dominant-baseline); browser export
      // emits dominant-baseline="middle" instead.
      const dy = forCanvas ? fontSize * 0.35 : 0
      const dbAttr = forCanvas ? '' : ' dominant-baseline="middle"'
      for (let i = 0; i < lines.length; i++) {
        const y = (startY + i * lh + dy).toFixed(2)
        const t = escapeXml(lines[i])
        out.push(
          `<text x="${cx.toFixed(2)}" y="${y}" text-anchor="middle"${dbAttr} font-family="sans-serif" font-size="${fontSize}" font-weight="${fontWeight}" font-style="${fontStyle}" fill="#ffffff" stroke="#ffffff" stroke-width="${(fontSize * 0.26).toFixed(2)}" stroke-linejoin="round">${t}</text>`,
          `<text x="${cx.toFixed(2)}" y="${y}" text-anchor="middle"${dbAttr} font-family="sans-serif" font-size="${fontSize}" font-weight="${fontWeight}" font-style="${fontStyle}" fill="${textColor}">${t}</text>`,
        )
      }
    }
  }
  out.push('</svg>')
  return out.join('')
}

// ---------------------------------------------------------------------------
// Editing context (shared with custom node)
// ---------------------------------------------------------------------------

interface FlowCtxValue {
  editingId: string | null
  startEdit: (id: string) => void
  commitLabel: (id: string, label: string) => void
  /** Begin a drag-to-connect from one of a node's perimeter anchors. */
  beginConnect: (sourceId: string, clientX: number, clientY: number) => void
  /** Open the quick-create shape menu for a node's outer arrow (draw.io-style). */
  openConnectMenu: (nodeId: string, dir: Side, clientX: number, clientY: number) => void
  /** Sync a node's data width/height after a canvas resize (the resizer itself
      owns the node box / position via onNodesChange). */
  resizeNode: (id: string, width: number, height: number) => void
  /** Push a history snapshot (call at the start of a resize drag). */
  pushHistory: () => void
  /** Commit rich-text HTML content for a node. */
  commitRichText: (id: string, html: string) => void
  /** Commit a single table cell's text. */
  commitTableCell: (id: string, r: number, c: number, text: string) => void
  /** Move a custom connection point (relative to its node's top-left). */
  moveConnectPoint: (nodeId: string, pid: string, x: number, y: number) => void
}

const FlowCtx = createContext<FlowCtxValue | null>(null)
function useFlowCtx(): FlowCtxValue {
  const ctx = useContext(FlowCtx)
  if (!ctx) throw new Error('ShapeNode must be rendered inside FlowEditor')
  return ctx
}

// ---------------------------------------------------------------------------
// Custom node
// ---------------------------------------------------------------------------

const nodeTypes = { shape: ShapeNode }

// Local mirror of Canvas' `WheelNumber`: a numeric input whose wheel gesture
// changes the value AND is swallowed (preventDefault + stopPropagation) so it
// never scrolls the surrounding panel / page. React Flow's right panel is a
// scroll container, and a bare <input type="number"> lets the wheel bubble up
// and move the whole page — this fixes that, matching the app-wide convention.
// Uses type="text" + inputMode="decimal" (not type="number") so the native
// browser wheel-to-increment never fires and we fully own the gesture.
function FlowWheelNumber({
  value,
  step = 1,
  min,
  max,
  onChange,
  className,
  style,
  ...rest
}: {
  value: number
  step?: number
  min?: number
  max?: number
  onChange: (v: number) => void
  className?: string
  style?: CSSProperties
  'data-prop'?: string
}) {
  const cbRef = useRef(onChange)
  cbRef.current = onChange
  const optsRef = useRef({ step, min, max })
  optsRef.current = { step, min, max }
  const valueRef = useRef(value)
  valueRef.current = value
  const cleanupRef = useRef<(() => void) | null>(null)
  // True while the user is actively typing in this field — lets us refresh the
  // display on wheel/arrow/parent changes while focused without clobbering an
  // in-progress keystroke.
  const typingRef = useRef(false)

  const apply = useCallback((rawDir: number) => {
    const { step, min, max } = optsRef.current
    const dir = rawDir >= 0 ? step : -step
    let next = (valueRef.current || 0) + dir
    if (min != null) next = Math.max(min, next)
    if (max != null) next = Math.min(max, next)
    cbRef.current(next)
  }, [])

  // Native listener via callback ref — bound to the live DOM node so HMR /
  // re-render never leaves a detached listener silently dead.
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
        const d = e.deltaY !== 0 ? e.deltaY : e.deltaX
        // Scroll-up (deltaY<0) shrinks the value. `ctt-invert-wheel`
        // (Preferences ▸ General) flips it if the OS feels inverted.
        let dir = d < 0 ? -1 : 1
        try {
          if (localStorage.getItem('ctt-invert-wheel') === '1') dir = -dir
        } catch {}
        apply(dir)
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

  const display = Number.isFinite(value) ? String(Math.round(value * 100) / 100) : ''
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [text, setText] = useState<string>(display)
  // Keep a local draft so the field can be CLEARED, but ALSO refresh on wheel /
  // arrow / parent changes while focused — unless the change is from this
  // field's own typing. (Skipping only-when-unfocused made wheeled values
  // invisible until the field lost focus.)
  useEffect(() => {
    if (inputRef.current !== document.activeElement || !typingRef.current) setText(display)
  }, [display])
  return (
    <input
      ref={setRef}
      type="text"
      inputMode="decimal"
      value={text}
      onChange={(e) => {
        const raw = e.target.value.replace(/[^\d.\-]/g, '')
        // Always reflect the keystroke locally so the field CAN be cleared;
        // only valid numbers (and intermediate '-' / '.') are pushed up.
        typingRef.current = true
        setText(raw)
        if (raw === '' || raw === '-' || raw === '.') return
        const v = Number(raw)
        if (Number.isFinite(v)) cbRef.current(v)
      }}
      onBlur={() => {
        typingRef.current = false
        const n = Number(text)
        // Empty / incomplete: restore previous valid value (no forced 0).
        if (text === '' || !Number.isFinite(n)) {
          setText(display)
          return
        }
        let final = n
        if (min != null) final = Math.max(min, final)
        if (max != null) final = Math.min(max, final)
        cbRef.current(final)
        setText(String(Math.round(final * 100) / 100))
      }}
      className={className}
      style={style}
      {...rest}
    />
  )
}

// The seven basic geometric shapes a node can take. Special node kinds
// (text / container / image / richtext / table) are created from the toolbar
// with bespoke behaviour and are intentionally NOT part of this picker.
const SHAPE_OPTIONS: ShapeKind[] = [
  'rect',
  'roundedRect',
  'ellipse',
  'diamond',
  'parallelogram',
  'hexagon',
  'cylinder',
]

// Compact shape picker for the Properties panel — clicking a swatch swaps the
// selected node's `data.shape`. Previews reuse the real `shapeInnerSvg` so the
// glyphs match the canvas exactly; the active swatch is tinted with the node's
// own fill/stroke so it reads as "this is your shape".
function ShapePicker({
  value,
  fill,
  stroke,
  onChange,
}: {
  value: ShapeKind
  fill: string
  stroke: string
  onChange: (s: ShapeKind) => void
}) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
      {SHAPE_OPTIONS.map((s) => {
        const active = s === value
        const inner = shapeInnerSvg(s, 32, 26, active ? fill : '#94a3b8', active ? stroke : '#94a3b8', 1.5)
        return (
          <button
            key={s}
            type="button"
            title={s}
            onClick={() => onChange(s)}
            style={{
              width: 40,
              height: 32,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 6,
              border: active ? '1.5px solid #6366f1' : '1px solid var(--border-tertiary)',
              background: active ? 'rgba(99,102,241,0.12)' : 'transparent',
              cursor: 'pointer',
              padding: 0,
            }}
          >
            <svg width={32} height={26} viewBox="0 0 32 26">
              <SvgInnerG html={inner} />
            </svg>
          </button>
        )
      })}
    </div>
  )
}

// Custom edge that routes through manual waypoints (drawn by dragging the
// small dots). Without waypoints it still draws a plain source→target line,
// so every edge can share this type.
// `memo` keeps a connector from re-rendering (and re-routing) when React Flow
// hands it identical props — e.g. while a node it is NOT attached to is being
// dragged, or when a sibling edge is selected.
const edgeTypes = { cttWaypoint: memo(WaypointEdge) }

function WaypointEdge({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  data,
  sourcePosition,
  targetPosition,
  sourceHandleId,
  targetHandleId,
  markerEnd,
  markerStart,
  style,
  selected,
}: EdgeProps<FlowEdge>) {
  const rf = useReactFlow()
  const t = useT()
  const pts = (data?.points ?? []) as { x: number; y: number }[]
  // Re-render marker: bumped on node drag stop / resize end / node add+remove,
  // so a connector re-routes when the obstacles around it changed (React Flow
  // only pushes updates for the edge's OWN endpoints).
  useSyncExternalStore(subscribeRouteEpoch, getRouteEpoch, getRouteEpoch)

  // Lateral offset that fans this connector apart from any sibling drawn on the
  // exact same lane (same node pair + same handles).
  const lane = laneOffsets(rf.getEdges()).get(id) ?? 0

  // Fan-out: nudge the endpoint along its node edge when other connectors share
  // the same handle, so a cluster meeting one side of a node spreads into a tidy
  // bus instead of overlapping into one line. Clamped to the node edge so it
  // never slides off, and included in the geoKey so the cached path stays valid.
  const port = portSpread(rf.getEdges())
  const sTan = handleTangent(sourceHandleId)
  const tTan = handleTangent(targetHandleId)
  const sHalf = nodeHalf(rf.getNode(source), sourceHandleId)
  const tHalf = nodeHalf(rf.getNode(target), targetHandleId)
  const sClamp = Math.max(-sHalf, Math.min(sHalf, port.source.get(id) ?? 0))
  const tClamp = Math.max(-tHalf, Math.min(tHalf, port.target.get(id) ?? 0))
  const sp = { x: sourceX + sTan.x * sClamp, y: sourceY + sTan.y * sClamp }
  const tp = { x: targetX + tTan.x * tClamp, y: targetY + tTan.y * tClamp }

  const midAnchors = [sp, ...pts, tp]

  // Geometry: manual waypoints route ORTHOGONALLY (each pair joined by an L:
  // horizontal then vertical) so the path stays horizontal/vertical even after
  // a bend is dragged — it never collapses into diagonal segments. Without
  // waypoints, honor the chosen pathType (bezier / rounded-orthogonal / sharp).
  //
  // The whole computation is memoized in `routeCache` on a signature of every
  // input that can change the path, so re-renders that only touch selection /
  // labels / styling never re-run the obstacle tests or the A* fallback.
  const pathType = (data?.pathType as FlowPathType) ?? 'smoothstep'
  // While a node is dragged every connector uses its cheap direct path, so the
  // obstacle list / route signature is unnecessary on those frames — skip the
  // (per-frame) node-box index rebuild to keep dragging smooth.
  const { entries: boxEntries, sig: nodesSig } = nodesDragging
    ? { entries: [] as BoxEntry[], sig: '' }
    : nodeBoxIndex(rf.getNodes() as FlowNode[])
  const geoKey =
    `${id}|${pathType}|${lane}|${Math.round(sClamp)}>${Math.round(tClamp)}|${source}>${target}|${sourceHandleId ?? ''}>${targetHandleId ?? ''}` +
    `|${sourcePosition}${targetPosition}|${Math.round(sourceX)},${Math.round(sourceY)}` +
    `,${Math.round(targetX)},${Math.round(targetY)}` +
    `|${pts.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).join(' ')}` +
    // While dragging we deliberately route WITHOUT obstacle avoidance, so the
    // node signature must not take part in the cache key (it changes on every
    // frame and would thrash the cache).
    (nodesDragging ? '|drag' : `|${nodesSig}`)
  const routed = cachedRoute(geoKey, () => {
    if (pts.length > 0) {
      // Manual waypoints: draw orthogonal L-segments through each anchor
      // (a → (b.x,a.y) → b). Round the corners with the SAME ORTHO_ROUND radius
      // used by the auto-routed path, so adding / dragging a waypoint does NOT
      // flip the corners from rounded (smoothstep) to sharp 90°. Only 'step'
      // keeps hard corners (borderRadius 0).
      const corners: RPt[] = [midAnchors[0]]
      for (let i = 1; i < midAnchors.length; i++) {
        const a = midAnchors[i - 1]
        const b = midAnchors[i]
        corners.push({ x: b.x, y: a.y }, b)
      }
      return { d: orthoPathD(corners, pathType === 'step' ? 0 : ORTHO_ROUND), path: corners }
    }
    if (pathType === 'straight') {
      return { d: straightPathD(sp, tp, lane) }
    }
    // While a node is being dragged, skip the obstacle tests entirely and draw
    // the cheap direct path — routing every connector through collision tests
    // (and possibly A*) on each mousemove frame is what made dragging in a
    // busy diagram stutter. Drag stop bumps the epoch and re-routes properly.
    if (nodesDragging) {
      if (pathType === 'smooth') {
        return { d: bezierWithDir(sp, handleDir(sourceHandleId), tp, handleDir(targetHandleId), 0.25, lane).d }
      }
      const quickFacing =
        (sourcePosition === Position.Bottom && targetPosition === Position.Top) ||
        (sourcePosition === Position.Top && targetPosition === Position.Bottom) ||
        (sourcePosition === Position.Left && targetPosition === Position.Right) ||
        (sourcePosition === Position.Right && targetPosition === Position.Left)
      const quick = quickFacing
        ? orthoElbow(sp, sourcePosition, tp, targetPosition)
        : orthoDirect(sp, sourcePosition, tp, targetPosition, lane)
      return { d: orthoPathD(quick, pathType === 'step' ? 0 : ORTHO_ROUND), path: quick }
    }
    // Obstacle list for routing — shared by the curved and orthogonal modes.
    const obstacles: RBox[] = []
    let sourceBox: RBox | null = null
    let targetBox: RBox | null = null
    for (const b of boxEntries) {
      if (b.id === source) sourceBox = b.box
      else if (b.id === target) targetBox = b.box
      else obstacles.push(b.box)
    }
    if (pathType === 'smooth') {
      // Curved connector — also avoids nodes. When the direct bezier is clear
      // it is used as-is (corner endpoints leave at 45°, draw.io-style); when
      // blocked it follows the obstacle-avoiding route, smoothed into a curve.
      const r = routeSmooth(
        sp,
        sourceHandleId,
        tp,
        targetHandleId,
        sourcePosition,
        targetPosition,
        obstacles,
        sourceBox,
        targetBox,
        lane,
      )
      return { d: r.d }
    }
    // Orthogonal (smoothstep / step): route around every node — including
    // the source/target themselves — when the straight 1-bend path would
    // cut through one. Always yield the elbow polyline so the segment
    // handles (one "+" per polyline segment) can be placed on the actual
    // rendered path.
    const route = routeOrthogonal(
      sp,
      sourcePosition,
      tp,
      targetPosition,
      obstacles,
      sourceBox,
      targetBox,
      lane,
    )
    if (route) {
      return { d: orthoPathD(route, pathType === 'step' ? 0 : ORTHO_ROUND), path: route }
    }
    const [sd] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: pathType === 'step' ? 0 : ORTHO_ROUND,
    })
    return { d: sd }
  })
  const d = routed.d
  const routedPath = routed.path
  // Edge-label placement: start / middle / end measured along the REAL path.
  // The old code walked the straight source→target chord, which floats off the
  // line for every curved, laned or obstacle-avoiding connector.
  const labelPos = (data?.labelPos as 'start' | 'middle' | 'end') ?? 'middle'
  const labelPt = data?.label
    ? pathPointAtFraction(d, labelPos === 'start' ? 0.15 : labelPos === 'end' ? 0.85 : 0.5)
    : { x: 0, y: 0 }

  // Selection is shown via editable anchor handles (rendered below when
  // `selected`), not by recoloring the line. Forward the marker as-is — React
  // Flow converts the marker def to a `url(#…)` string before reaching here.
  const effStyle = style
  const effMarker = typeof markerEnd === 'string' ? markerEnd : undefined
  const effMarkerStart = typeof markerStart === 'string' ? markerStart : undefined
  // Segment-midpoint "+" bubbles — click to insert a waypoint there
  // (draw.io-style). When manual waypoints exist, show one bubble per logical
  // anchor segment (the existing source/points/target elbows). When NONE
  // exist yet but the auto-routed path is an orthogonal polyline (smoothstep
  // / step), show one bubble per REAL polyline segment — every elbow of the
  // S-curve gets its own control handle so the user can immediately refine
  // the bend that's already drawn, instead of having to insert one then drag
  // it. Curved / straight paths keep the single arc-length midpoint (the
  // bubble would otherwise spawn at virtual elbows that don't exist on the
  // rendered line).
  const segmentMidpoints = (() => {
    if (!selected) return [] as { x: number; y: number; segIndex: number }[]
    if (pts.length > 0) {
      // Manual waypoints: the connector is drawn as orthogonal L-segments
      // (a → (b.x,a.y) → b). Place each "+" on the actual L-sub-path so it
      // always sits on the connector, not on the straight chord between the
      // two anchors (which skips the elbow and floats off the line).
      return midAnchors.slice(0, -1).map((a, i) => {
        const b = midAnchors[i + 1]
        const sub = `M ${a.x},${a.y} L ${b.x},${a.y} L ${b.x},${b.y}`
        const m = pathPointAtFraction(sub, 0.5)
        return { x: m.x, y: m.y, segIndex: i }
      })
    }
    // No manual waypoints: prefer the elbow polyline returned by the router
    // (one "+" per actual segment of the S/Z curve), fall back to a single
    // arc-length midpoint for curved / straight paths where no discrete
    // elbows exist.
    if (
      routedPath &&
      routedPath.length >= 2 &&
      pathType !== 'smooth' &&
      pathType !== 'straight'
    ) {
      // Skip degenerate segments (zero-length, axis-aligned collinear folds):
      // a 3-vertex S should still produce 2 clean midpoints, not 4.
      const out: { x: number; y: number; segIndex: number }[] = []
      for (let i = 0; i < routedPath.length - 1; i++) {
        const a = routedPath[i]
        const b = routedPath[i + 1]
        if (a.x === b.x && a.y === b.y) continue
        out.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, segIndex: out.length })
      }
      if (out.length > 1) return out
    }
    const m = pathPointAtFraction(d, 0.5)
    return [{ x: m.x, y: m.y, segIndex: 0 }]
  })()

  // Draggable handles at the AUTO-ROUTED BEND vertices — shown only when there
  // are no manual waypoints yet. They let the user MOVE the existing bend (the
  // draw.io "drag the waypoint square" gesture) instead of only being able to
  // ADD one via the "+" bubble. Dragging promotes the auto elbow into a manual
  // waypoint set that preserves the current shape, then moves the dragged
  // vertex. Meaningful only for orthogonal auto routes (smoothstep/step), which
  // is exactly where a visible bend exists; curved/straight paths keep just the
  // single "+" midpoint bubble.
  const vertexHandles = (() => {
    if (!selected) return [] as { x: number; y: number; idx: number }[]
    if (pts.length > 0) return []
    if (
      routedPath &&
      routedPath.length >= 3 &&
      pathType !== 'smooth' &&
      pathType !== 'straight'
    ) {
      const out: { x: number; y: number; idx: number }[] = []
      for (let i = 1; i < routedPath.length - 1; i++) {
        out.push({ x: routedPath[i].x, y: routedPath[i].y, idx: out.length })
      }
      return out
    }
    return []
  })()

  // Insert a new waypoint at a segment midpoint (the draw.io "+" bubble).
  const insertWaypoint = (segIndex: number, m: { x: number; y: number }) => {
    history.push()
    rf.setEdges((eds) =>
      eds.map((edge) => {
        if (edge.id !== id) return edge
        const pts2 = [...((edge.data?.points as { x: number; y: number }[]) ?? [])]
        const at = pts2.length > 0 ? segIndex : 0
        pts2.splice(at, 0, { x: m.x, y: m.y })
        return { ...edge, data: { ...(edge.data ?? {}), points: pts2 } }
      }),
    )
  }

  // Delete an existing waypoint via right-click (draw.io-style symmetry —
  // the "+" bubble only ADDS, so this is the matching subtract path on canvas).
  const deleteWaypoint = (i: number) => {
    history.push()
    rf.setEdges((eds) =>
      eds.map((edge) => {
        if (edge.id !== id) return edge
        const pts2 = ((edge.data?.points as { x: number; y: number }[]) ?? []).filter(
          (_, idx) => idx !== i,
        )
        return { ...edge, data: { ...(edge.data ?? {}), points: pts2 } }
      }),
    )
  }

  const startWaypointDrag = (e: ReactMouseEvent, i: number) => {
    e.stopPropagation()
    e.preventDefault()
    history.push()
    const onMove = (ev: globalThis.MouseEvent) => {
      const p = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY })
      rf.setEdges((eds) =>
        eds.map((edge) => {
          if (edge.id !== id) return edge
          const np = [...((edge.data?.points as { x: number; y: number }[]) ?? [])]
          np[i] = { x: p.x, y: p.y }
          return { ...edge, data: { ...(edge.data ?? {}), points: np } }
        }),
      )
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // Drag an auto-routed bend vertex (the squares computed in `vertexHandles`)
  // to MOVE the line, exactly like draw.io lets you grab an elbow. Because the
  // path was auto-generated, there is no manual waypoint set yet — so the first
  // drag promotes the full current routed polyline into manual waypoints
  // (preserving the shape), then moves just the grabbed interior vertex. After
  // this the path is manual and re-routes no longer clobber the user's edit.
  const startAutoVertexDrag = (e: ReactMouseEvent, vidx: number) => {
    e.stopPropagation()
    e.preventDefault()
    history.push()
    const interior = (routedPath ?? []).slice(1, -1)
    const onMove = (ev: globalThis.MouseEvent) => {
      const p = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY })
      rf.setEdges((eds) =>
        eds.map((edge) => {
          if (edge.id !== id) return edge
          const np = interior.map((q, i) => (i === vidx ? { x: p.x, y: p.y } : q))
          return { ...edge, data: { ...(edge.data ?? {}), points: np } }
        }),
      )
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // Drag a connector's start (or end) point to re-attach it — onto the node
  // under the cursor (nearest side), or onto a different side of the original
  // node when dragged over empty canvas (draw.io-style endpoint editing).
  const startEndpointDrag = (e: ReactMouseEvent, which: 'source' | 'target') => {
    e.stopPropagation()
    e.preventDefault()
    history.push()
    const onMove = (ev: globalThis.MouseEvent) => {
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null
      const nodeEl = el?.closest('[data-id]') as HTMLElement | null
      const nodeId = nodeEl?.getAttribute('data-id') ?? undefined
      const p = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY })
      rf.setEdges((eds) =>
        eds.map((edge) => {
          if (edge.id !== id) return edge
          const curNodeId = which === 'source' ? edge.source : edge.target
          const node = rf.getNodes().find((n) => n.id === (nodeId ?? curNodeId))
          if (!node) return edge
          const side = nearestSideOf(node, p)
          const updated =
            which === 'source'
              ? { ...edge, source: node.id, sourceHandle: side }
              : { ...edge, target: node.id, targetHandle: side }
          return styleEdge(updated)
        }),
      )
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  return (
    <>
      {/* BaseEdge renders the visible path AND a wide invisible interaction
          path (interactionWidth) so the whole line band is clickable → the
          connector becomes selectable, then deletable via Delete/Backspace. */}
      <BaseEdge id={id} path={d} markerEnd={effMarker} markerStart={effMarkerStart} style={effStyle} interactionWidth={24} />
      <EdgeLabelRenderer>
        {data?.label ? (
          <div
            className="rf-edge-label nodrag nopan"
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelPt.x}px, ${labelPt.y}px)`,
              pointerEvents: 'all',
              fontSize: 12,
              lineHeight: 1.3,
              color: (style?.stroke as string) ?? DEFAULT_STROKE,
              background: '#fff',
              padding: '2px 6px',
              borderRadius: 4,
              border: '1px solid var(--border-tertiary)',
              maxWidth: 180,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              textAlign: 'center',
              boxShadow: '0 1px 2px rgba(15,23,42,0.08)',
            }}
          >
            {data.label}
          </div>
        ) : null}
        {selected && (
          <>
            {/* Existing waypoint dots — drag to move, right-click to delete. */}
            {pts.map((p, i) => (
              <div
                key={i}
                className="rf-waypoint nodrag nopan"
                title={t('flow.deleteWaypoint')}
                onMouseDown={(e) => startWaypointDrag(e, i)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  deleteWaypoint(i)
                }}
                style={{
                  position: 'absolute',
                  transform: `translate(-50%, -50%) translate(${p.x}px, ${p.y}px)`,
                  width: 11,
                  height: 11,
                }}
              />
            ))}
            {/* "+" bubbles at each segment midpoint — click to insert a waypoint
                (draw.io-style add path, symmetric with the right-click delete). */}
            {segmentMidpoints.map((m, i) => (
              <div
                key={`add-${i}`}
                className="rf-waypoint-add nodrag nopan"
                title={t('flow.addWaypoint')}
                onMouseDown={(e) => {
                  e.stopPropagation()
                  e.preventDefault()
                  insertWaypoint(m.segIndex, m)
                }}
                style={{
                  position: 'absolute',
                  transform: `translate(-50%, -50%) translate(${m.x}px, ${m.y}px)`,
                  width: 16,
                  height: 16,
                }}
              >
                <span className="rf-waypoint-plus">+</span>
              </div>
            ))}
            {/* Auto-routed bend vertices — drag to MOVE the line (draw.io-style
                elbow grip). Only shown when there are no manual waypoints yet,
                i.e. the path is still auto-generated. The first drag promotes
                the current routed polyline into manual waypoints and then moves
                the grabbed interior vertex (see startAutoVertexDrag). */}
            {vertexHandles.map((v, i) => (
              <div
                key={`vh-${i}`}
                className="rf-vertex-handle nodrag nopan"
                title={t('flow.dragVertex')}
                onMouseDown={(e) => startAutoVertexDrag(e, v.idx)}
                style={{
                  position: 'absolute',
                  transform: `translate(-50%, -50%) translate(${v.x}px, ${v.y}px)`,
                  width: 11,
                  height: 11,
                }}
              />
            ))}
            {/* Start / end points are draggable to re-attach the connector. They
                sit on the (fan-out-offset) endpoints so they line up with the
                visible connector line. */}
            <div
              className="rf-endpoint nodrag nopan"
              onMouseDown={(e) => startEndpointDrag(e, 'source')}
              style={{
                position: 'absolute',
                transform: `translate(-50%, -50%) translate(${sp.x}px, ${sp.y}px)`,
                width: 12,
                height: 12,
              }}
            />
            <div
              className="rf-endpoint nodrag nopan"
              onMouseDown={(e) => startEndpointDrag(e, 'target')}
              style={{
                position: 'absolute',
                transform: `translate(-50%, -50%) translate(${tp.x}px, ${tp.y}px)`,
                width: 12,
                height: 12,
              }}
            />
          </>
        )}
      </EdgeLabelRenderer>
    </>
  )
}

function ShapeNode({ id, data, selected }: NodeProps<FlowNode>) {
  const { shape, label, fill, stroke, width, height } = data
  const strokeWidth = data.strokeWidth ?? STROKE_W
  const fontSize = data.fontSize ?? 13
  const bold = data.bold ?? false
  const italic = data.italic ?? false
  const textColor = data.textColor ?? '#1e293b'
  const { editingId, startEdit, commitLabel, beginConnect, openConnectMenu, resizeNode, pushHistory, commitRichText, commitTableCell, moveConnectPoint } = useFlowCtx()
  const t = useT()
  const rf = useReactFlow()
  const editing = editingId === id
  const inputRef = useRef<HTMLInputElement>(null)
  const richRef = useRef<HTMLDivElement>(null)
  // Keep the contentEditable rich-text div's DOM in sync with data.richText
  // WITHOUT dangerouslySetInnerHTML. That pattern makes React reconcile a node
  // the browser also mutates on every keystroke, which can throw
  // "removeChild is not a child of this node". Setting innerHTML via a ref when
  // the div is NOT being edited avoids the conflict entirely.
  useLayoutEffect(() => {
    const el = richRef.current
    if (el && document.activeElement !== el) el.innerHTML = data.richText ?? ''
  }, [data.richText])
  const [hover, setHover] = useState(false)
  // Grace timer: the quick-create arrows float OUTSIDE the node, so moving the
  // cursor from the node onto an arrow crosses a few px of "dead space". Without
  // a grace period the node's onMouseLeave would unmount the arrows before they
  // can be clicked. The arrows also cancel the timer on their own enter.
  const hideTimer = useRef<number | null>(null)
  const cancelHide = useCallback(() => {
    if (hideTimer.current != null) {
      window.clearTimeout(hideTimer.current)
      hideTimer.current = null
    }
  }, [])
  const showNow = useCallback(() => {
    cancelHide()
    setHover(true)
  }, [cancelHide])
  const scheduleHide = useCallback(() => {
    cancelHide()
    hideTimer.current = window.setTimeout(() => setHover(false), 200)
  }, [cancelHide])
  useEffect(() => () => cancelHide(), [cancelHide])
  // Connect anchors only show on hover of an UNSELECTED node — when selected,
  // the NodeResizer handles (8 resize anchors) take over instead.
  const showConnect = hover && !selected
  // Custom connection points (relative to the node's top-left).
  const connectPoints = (data.connectPoints ?? []) as { id: string; x: number; y: number }[]
  const sideForPoint = (p: { x: number; y: number }) => {
    const dl = p.x
    const dr = width - p.x
    const dt = p.y
    const db = height - p.y
    const m = Math.min(dl, dr, dt, db)
    if (m === dl) return Position.Left
    if (m === dr) return Position.Right
    if (m === dt) return Position.Top
    return Position.Bottom
  }
  const startPointMove = (pid: string) => (e: ReactMouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    pushHistory()
    const onMove = (ev: globalThis.MouseEvent) => {
      const p = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY })
      const node = rf.getNode(id)
      const ox = node ? node.position.x : 0
      const oy = node ? node.position.y : 0
      moveConnectPoint(id, pid, p.x - ox, p.y - oy)
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  useEffect(() => {
    if (editing) inputRef.current?.focus()
  }, [editing])

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        overflow: 'visible',
        transform: `scale(${data.flippedH ? -1 : 1}, ${data.flippedV ? -1 : 1})`,
        transformOrigin: 'center center',
      }}
      onMouseEnter={showNow}
      onMouseLeave={scheduleHide}
    >
      {shape !== 'text' && shape !== 'image' && shape !== 'richtext' && shape !== 'table' && (
          <svg
            width={width}
            height={height}
            style={{ position: 'absolute', inset: 0, overflow: 'visible', pointerEvents: 'none' }}
          >
            <SvgInnerG html={shapeInnerSvg(shape, width, height, fill, stroke, strokeWidth)} />
          </svg>
        )}

      {shape === 'image' && data.image && (
        <img
          src={data.image}
          draggable={false}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'fill', pointerEvents: 'none' }}
        />
      )}

      {shape === 'richtext' && (
        <div
          ref={richRef}
          className="rf-richtext nodrag nopan"
          contentEditable
          suppressContentEditableWarning
          onBlur={(e) => commitRichText(id, e.currentTarget.innerHTML)}
          style={{ position: 'absolute', inset: 0, padding: 6, fontSize, color: textColor, fontFamily: 'sans-serif', overflow: 'hidden', pointerEvents: 'all', background: 'transparent' }}
        />
      )}

      {shape === 'table' && data.table && (
        <table
          className="rf-table nodrag nopan"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', pointerEvents: 'all' }}
        >
          <tbody>
            {data.table.cells.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td
                    key={c}
                    style={{ border: `${strokeWidth}px solid ${stroke}`, padding: 2, fontSize: 12, color: textColor, textAlign: 'center', verticalAlign: 'middle' }}
                  >
                    <div
                      contentEditable
                      suppressContentEditableWarning
                      onBlur={(e) => commitTableCell(id, r, c, e.currentTarget.textContent ?? '')}
                      style={{ outline: 'none', minHeight: '100%', cursor: 'text' }}
                    >
                      {cell}
                    </div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}

        {shape !== 'image' && shape !== 'richtext' && shape !== 'table' && (editing ? (
          <input
            ref={inputRef}
            className="nodrag nopan rf-edit"
            defaultValue={label}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', textAlign: 'center', border: 'none', background: 'transparent', fontSize, color: textColor, outline: '2px solid #6366f1' }}
            onBlur={(e) => commitLabel(id, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                commitLabel(id, (e.target as HTMLInputElement).value)
              } else if (e.key === 'Escape') {
                commitLabel(id, label)
              }
            }}
          />
        ) : (
          <div
            className="rf-label"
            style={{
              position: 'absolute',
              inset: shape === 'container' ? `0 0 ${Math.max(0, height - (data.headerHeight ?? 24))}px 0` : 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              textAlign: 'center',
              padding: 4,
              fontSize,
              color: textColor,
              fontFamily: 'sans-serif',
              whiteSpace: 'pre-wrap',
              fontWeight: selected ? 700 : bold ? 700 : 400,
              fontStyle: italic ? 'italic' : 'normal',
            }}
            onDoubleClick={(e) => {
              e.stopPropagation()
              startEdit(id)
            }}
          >
            {label || (shape === 'text' ? ' Text ' : '')}
          </div>
        ))}

      {/* Quick-create arrows — float OUTSIDE the node on hover (draw.io-style).
          Clicking one opens a shape menu to spawn a connected node in that
          direction. Shown on hover whether selected or not (they sit outside,
          clear of the resize handles). */}
      {hover &&
        connectArrowDefs(width, height).map((a) => {
          const rot = a.dir === 'top' ? 0 : a.dir === 'right' ? 90 : a.dir === 'bottom' ? 180 : 270
          return (
            <button
              key={a.key}
              type="button"
              className="rf-quick-arrow nodrag nopan"
              title={t('flow.quickCreate')}
              style={{ left: a.x, top: a.y }}
              onMouseEnter={showNow}
              onMouseLeave={scheduleHide}
              onPointerDown={(e) => {
                e.stopPropagation()
                openConnectMenu(id, a.dir, e.clientX, e.clientY)
              }}
            >
              <svg viewBox="0 0 12 12" width="12" height="12" style={{ transform: `rotate(${rot}deg)` }}>
                <path d="M6 1 L11 9 L6 6.6 L1 9 Z" fill="#fff" />
              </svg>
            </button>
          )
        })}

      {/* Custom connection points: a connectable Handle (ring) plus a small
          draggable dot to reposition it. Grabbing the centre dot moves the
          point; grabbing the surrounding ring starts a connector. */}
      {connectPoints.map((p) => (
        <Fragment key={p.id}>
          <Handle
            id={`cp_${p.id}`}
            type="source"
            position={sideForPoint(p)}
            className="rf-cp-handle nodrag nopan"
            style={{ left: p.x, top: p.y, transform: 'translate(-50%, -50%)', width: 14, height: 14, background: 'transparent', border: '2px solid #6366f1' }}
          />
          <div
            className="rf-cp-dot nodrag nopan"
            title={t('flow.dragConnectPoint')}
            style={{ left: p.x, top: p.y, transform: 'translate(-50%, -50%)' }}
            onMouseDown={startPointMove(p.id)}
          />
        </Fragment>
      ))}

      {/* Connect anchors — visible when the node is hovered but NOT selected.
          16 points sit exactly ON the node perimeter (8 cardinal + 8 quarter
          points on the edges). Drag any of them to start a connector; the
          endpoint follows the cursor and drops onto a node (or onto blank
          canvas → a new connected node, draw.io-style). */}
      {showConnect &&
        connectAnchorDefs(width, height).map((a) => (
          <div
            key={a.key}
            className="rf-connect-anchor nodrag nopan"
            title={t('flow.dragToConnect')}
            style={{ left: a.x, top: a.y }}
            onMouseDown={(e) => {
              e.stopPropagation()
              e.preventDefault()
              beginConnect(id, e.clientX, e.clientY)
            }}
          />
        ))}

      {/* Resize handles (visible when selected). */}
      {selected && (
        <NodeResizer
          isVisible
          minWidth={20}
          minHeight={20}
          onResizeStart={() => pushHistory()}
          onResize={(_, p) => resizeNode(id, Math.round(p.width), Math.round(p.height))}
        />
      )}

      {/* Connection handles on all four sides + four corners (Loose mode lets
          any act as source or target). Corners sit exactly on the node's
          corners so a connector can attach to all 8 perimeter points. */}
      <Handle id="top" type="source" position={Position.Top} className="rf-handle" />
      <Handle id="right" type="source" position={Position.Right} className="rf-handle" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="rf-handle" />
      <Handle id="left" type="source" position={Position.Left} className="rf-handle" />
      <Handle id="tl" type="source" position={Position.Top} className="rf-handle" style={{ left: 0, top: 0, transform: 'translate(-50%, -50%)' }} />
      <Handle id="tr" type="source" position={Position.Top} className="rf-handle" style={{ left: '100%', top: 0, transform: 'translate(-50%, -50%)' }} />
      <Handle id="br" type="source" position={Position.Bottom} className="rf-handle" style={{ left: '100%', top: '100%', transform: 'translate(-50%, -50%)' }} />
      <Handle id="bl" type="source" position={Position.Bottom} className="rf-handle" style={{ left: 0, top: '100%', transform: 'translate(-50%, -50%)' }} />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Editors
// ---------------------------------------------------------------------------

let idCounter = 0
function newId(prefix: string): string {
  idCounter += 1
  return `${prefix}_${Date.now().toString(36)}_${idCounter}`
}

function makeNode(id: string, shape: ShapeKind, pos: { x: number; y: number }): FlowNode {
  const size = DEFAULT_SIZE[shape]
  return {
    id,
    type: 'shape',
    position: pos,
    width: size.width,
    height: size.height,
    data: {
      shape,
      label: DEFAULT_LABEL[shape],
      fill: DEFAULT_FILL,
      stroke: DEFAULT_STROKE,
      strokeWidth: STROKE_W,
      fontSize: 13,
      bold: false,
      italic: false,
      textColor: '#1e293b',
      width: size.width,
      height: size.height,
    },
    style: { width: size.width, height: size.height },
  }
}

/** Build a fresh connector edge between two nodes (or a node + a not-yet-created
 *  id). Defaults to an orthogonal path so connectors are H/V polylines, not
 *  bezier curves. `styleEdge` re-derives the React Flow edge type from pathType. */
function makeEdge(
  source: string,
  sourceHandle: string,
  target: string,
  targetHandle: string,
  pathType: FlowPathType = 'smoothstep',
): FlowEdge {
  const data: FlowEdgeData = {
    label: '',
    stroke: DEFAULT_STROKE,
    strokeWidth: 2,
    dashed: false,
    arrow: true,
    pathType,
  }
  return {
    id: newId('e'),
    source,
    sourceHandle,
    target,
    targetHandle,
    type: 'default',
    data,
    style: { stroke: DEFAULT_STROKE, strokeWidth: 2 },
    label: '',
    markerEnd: { type: MarkerType.ArrowClosed, color: DEFAULT_STROKE, width: 18, height: 18 },
  }
}

function FlowEditor({ docId }: { docId: string }) {
  const t = useT()
  const setFlow = useProjectStore((s) => s.setFlow)
  const flow = useProjectStore((s) => s.docs[docId]?.flow)
  const theme = useProjectStore((s) => s.theme)
  const rf = useReactFlow()

  const initialFlow = useMemo(() => useProjectStore.getState().docs[docId]?.flow, [docId])
  const initModel = useMemo(() => postProcess(parseFlow(initialFlow)), [initialFlow])
  const [nodes, setNodes] = useState<FlowNode[]>(initModel.nodes)
  const [edges, setEdges] = useState<FlowEdge[]>(initModel.edges)
  const [layers, setLayers] = useState<FlowLayer[]>(initModel.layers ?? defaultLayers())
  const [editingId, setEditingId] = useState<string | null>(null)
  // Live zoom level for the bottom status bar (kept in sync via ReactFlow onMove).
  const [zoom, setZoom] = useState(1)
  // Top-left cursor coordinate read-out (flow-space), pinned over the canvas.
  const coordRef = useRef<HTMLSpanElement | null>(null)
  const [snap, setSnap] = useState(true)
  // Smart Guides: snap a dragged node to other shapes' edges/centers and show
  // temporary alignment lines. Mirrors draw.io's magnetic alignment helpers.
  const [smartSnap, setSmartSnap] = useState(true)
  // Grid visibility + spacing, and arrow-key nudge step. Mirrors Canvas's Page
  // popover so both viewers expose the same grid / snap / guide / nudge controls.
  const [gridVisible, setGridVisible] = useState(true)
  const [gridSize, setGridSize] = useState(20)
  const [arrowStep, setArrowStep] = useState(1)
  // Bottom status-bar "Page" popover (holds the snap / smart-guides toggles).
  const [pageMenuOpen, setPageMenuOpen] = useState(false)
  const [guides, setGuides] = useState<FlowGuide[]>([])
  // Whether the shared (cross-document) clipboard holds a copy (drives Paste button).
  const [hasClip, setHasClip] = useState(flowClipboard.has())
  // Rich-text foreground colour (uncontrolled by document content; just a
  // starting swatch that tracks the last colour applied via execCommand).
  const [rtColor, setRtColor] = useState('#000000')
  // In-progress drag-to-connect: screen coords (relative to the canvas wrap)
  // of the start anchor and the live cursor, used to draw the preview polyline.
  const [pending, setPending] = useState<{
    sourceId: string
    startScreen: { x: number; y: number }
    curScreen: { x: number; y: number }
  } | null>(null)
  // Quick-create shape menu (opened by clicking a node's outer arrow).
  const [connectMenu, setConnectMenu] = useState<{
    nodeId: string
    dir: Side
    clientX: number
    clientY: number
  } | null>(null)

  const flowRef = useRef<string>(
    JSON.stringify({ nodes: initModel.nodes, edges: initModel.edges, layers: initModel.layers ?? defaultLayers() }),
  )
  const wrapRef = useRef<HTMLDivElement>(null)
  const firstPersist = useRef(true)
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes
  const edgesRef = useRef(edges)
  edgesRef.current = edges

  // Persist local changes to the store (no history here — handlers push it).
  // The first run is skipped so a brand-new empty doc isn't flagged dirty.
  useEffect(() => {
    const str = JSON.stringify({ nodes, edges, layers })
    flowRef.current = str
    if (firstPersist.current) {
      firstPersist.current = false
      return
    }
    setFlow(docId, str)
  }, [nodes, edges, layers, docId, setFlow])

  // Re-sync from the store when it changes externally (undo / redo / load).
  useEffect(() => {
    if (flow == null) return
    if (flow === flowRef.current) return
    const parsed = postProcess(parseFlow(flow))
    flowRef.current = flow
    setNodes(parsed.nodes)
    setEdges(parsed.edges)
    if (parsed.layers) setLayers(parsed.layers)
  }, [flow])

  // Keep the Paste button in sync with the shared clipboard across document
  // switches (a copy made in document A must enable Paste in document B).
  useEffect(() => {
    setHasClip(flowClipboard.has())
  }, [docId])

  // ---- Editing (text) ---------------------------------------------------
  const startEdit = useCallback((id: string) => setEditingId(id), [])
  const commitLabel = useCallback(
    (id: string, label: string) => {
      history.push()
      setNodes((nds) => nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, label } } : n)))
      setEditingId(null)
    },
    [],
  )

  // ---- Change handlers --------------------------------------------------
  const onNodesChange = useCallback(
    (changes: NodeChange<FlowNode>[]) => {
      const meaningful = changes.some((c) => c.type !== 'select' && c.type !== 'dimensions')
      if (meaningful) history.push()

      // Smart Guides — when React Flow reports a drag (position changes carry a
      // `dragging` flag), snap the dragged node(s) to nearby shapes' edges /
      // centers and surface temporary guide lines. We mutate the position
      // changes here so the FINAL committed (drag-stop) position is also
      // snapped, not just the live preview.
      let nextChanges = changes
      // Position changes that carry a `dragging` flag (i.e. an active drag, not
      // a discrete snap/undo). Computed once so both Smart Guides and the
      // container-child ripple can use it.
      const posChanges = changes.filter(
        (c) => c.type === 'position' && (c as { dragging?: unknown }).dragging !== undefined,
      ) as Array<NodeChange<FlowNode> & { type: 'position'; id: string; position?: { x: number; y: number }; dragging?: boolean | null }>
      if (smartSnap) {
        if (posChanges.length > 0) {
          const draggedIds = new Set(posChanges.map((c) => c.id))
          const draggedBoxes: SnapBox[] = []
          for (const c of posChanges) {
            const pos = c.position
            if (!pos) continue
            const n = nodesRef.current.find((x) => x.id === c.id)
            const { w, h } = nodeDims(n ?? ({ data: {} } as FlowNode))
            draggedBoxes.push(boxFromPos(pos, w, h))
          }
          if (draggedBoxes.length > 0) {
            const targets: SnapBox[] = []
            for (const n of nodesRef.current) {
              if (draggedIds.has(n.id)) continue
              if (n.data.hidden || n.data.locked) continue
              const { w, h } = nodeDims(n)
              targets.push(boxFromPos(n.position, w, h))
            }
            const threshold = SMART_GUIDE_THRESHOLD / zoom
            const { dx, dy, guides: g } = computeSmartSnap(draggedBoxes, targets, threshold)
            if (dx !== 0 || dy !== 0) {
              nextChanges = changes.map((c) => {
                if (
                  c.type === 'position' &&
                  (c as { dragging?: unknown }).dragging !== undefined &&
                  (c as { position?: unknown }).position
                ) {
                  const p = (c as { position: { x: number; y: number } }).position
                  return { ...c, position: { x: p.x + dx, y: p.y + dy } }
                }
                return c
              })
            }
            // Guide lines are only shown while actively dragging; the final
            // (dragging:false) commit clears them.
            const stillDragging = posChanges.some((c) => c.dragging === true)
            setGuides(stillDragging ? g : [])
          }
        }
      }

      // Container ripple: when a container node is dragged, its child nodes
      // (data.parent === container id) follow by the same delta. Children that
      // are themselves in the drag set are skipped to avoid double-moving.
      const movedIds = new Set(posChanges.map((c) => c.id))
      const childDeltas: { cid: string; dx: number; dy: number }[] = []
      for (const c of posChanges) {
        if (c.type !== 'position' || !c.position) continue
        const n = nodesRef.current.find((x) => x.id === c.id)
        if (n?.data.container) {
          childDeltas.push({ cid: c.id, dx: c.position.x - n.position.x, dy: c.position.y - n.position.y })
        }
      }
      if (childDeltas.length > 0) {
        const extra: NodeChange<FlowNode>[] = []
        for (const d of childDeltas) {
          for (const child of nodesRef.current) {
            if (child.data.parent === d.cid && !movedIds.has(child.id)) {
              extra.push({
                type: 'position',
                id: child.id,
                position: { x: child.position.x + d.dx, y: child.position.y + d.dy },
                dragging: true,
              } as NodeChange<FlowNode>)
            }
          }
        }
        if (extra.length) nextChanges = [...nextChanges, ...extra]
      }

      setNodes((nds) => applyNodeChanges(nextChanges, nds))
    },
    [smartSnap, zoom],
  )

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    const meaningful = changes.some((c) => c.type !== 'select')
    if (meaningful) history.push()
    setEdges((eds) => applyEdgeChanges(changes, eds))
  }, [])

  const onConnect = useCallback((c: Connection) => {
    if (!c.source || !c.target) return
    history.push()
    // Respect the exact handles the user grabbed. When a handle is missing
    // (e.g. the connection was dropped onto a node body rather than a specific
    // anchor), fall back to geometry-based sides so the connector leaves/enters
    // the nearest faces of the two nodes instead of looping around them.
    let s = (c.sourceHandle as string) ?? ''
    let t = (c.targetHandle as string) ?? ''
    if (!s || !t) {
      const src = nodesRef.current.find((n) => n.id === c.source)
      const tgt = nodesRef.current.find((n) => n.id === c.target)
      if (src && tgt) {
        const sc = { x: src.position.x + (src.data?.width ?? 100) / 2, y: src.position.y + (src.data?.height ?? 60) / 2 }
        const tc = { x: tgt.position.x + (tgt.data?.width ?? 100) / 2, y: tgt.position.y + (tgt.data?.height ?? 60) / 2 }
        const pick = pickHandles(sc, tc)
        if (!s) s = pick.s
        if (!t) t = pick.t
      } else {
        if (!s) s = 'right'
        if (!t) t = 'left'
      }
    }
    setEdges((eds) => addEdge(styleEdge(makeEdge(c.source!, s, c.target!, t)), eds))
  }, [])

  const deleteSelected = useCallback(() => {
    const selNodes = rf.getNodes().filter((n) => n.selected)
    const selEdges = rf.getEdges().filter((e) => e.selected)
    if (selNodes.length === 0 && selEdges.length === 0) return
    void rf.deleteElements({ nodes: selNodes, edges: selEdges })
  }, [rf])

  // Global "delete selected" shortcut — App.tsx dispatches this CustomEvent on
  // X. History is recorded by the onNodesChange/onEdgesChange handlers that
  // deleteElements triggers.
  useEffect(() => {
    const onDelete = () => deleteSelected()
    window.addEventListener('ctt:delete-selected', onDelete)
    return () => window.removeEventListener('ctt:delete-selected', onDelete)
  }, [deleteSelected])

  const clearAll = useCallback(() => {
    if (nodes.length === 0 && edges.length === 0) return
    history.push()
    setNodes([])
    setEdges([])
  }, [nodes.length, edges.length])

  // Delete a single node (and its connected edges) from the Outliner row,
  // mirroring Canvas's per-row delete button.
  const deleteNodeById = useCallback(
    (id: string) => {
      history.push()
      const connected = edgesRef.current.filter((e) => e.source === id || e.target === id)
      const children = nodesRef.current.filter((n) => n.data.parent === id)
      void rf.deleteElements({
        nodes: [{ id } as never, ...children.map((c) => ({ id: c.id } as never))],
        edges: connected,
      })
    },
    [rf, history],
  )

  // Patch a node's data by id (with undo snapshot) — used by the Outliner
  // visibility / lock / rename toggles. Mirrors Canvas's per-object edits.
  const patchNode = useCallback((id: string, patch: Partial<FlowNodeData>) => {
    history.push()
    setNodes((nds) => nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)))
  }, [])

  const toggleNodeHidden = useCallback(
    (id: string) => {
      const n = nodesRef.current.find((x) => x.id === id)
      if (n) patchNode(id, { hidden: !n.data.hidden })
    },
    [patchNode],
  )

  const toggleNodeLocked = useCallback(
    (id: string) => {
      const n = nodesRef.current.find((x) => x.id === id)
      if (n) patchNode(id, { locked: !n.data.locked })
    },
    [patchNode],
  )

  // Reorder nodes in the Outliner (drag handle) — changes z-order on canvas,
  // matching Canvas's "drag to reorder layers" behaviour.
  const reorderNodes = useCallback((from: number, to: number) => {
    if (from === to || from < 0 || to < 0) return
    history.push()
    setNodes((nds) => {
      const next = nds.slice()
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
  }, [])

  // Outliner inline rename state.
  const [editId, setEditId] = useState<string | null>(null)
  const [editVal, setEditVal] = useState('')
  const dragIdxRef = useRef<number | null>(null)

  // ---- Add shapes -------------------------------------------------------
  const addShapeAt = useCallback((shape: ShapeKind, pos: { x: number; y: number }) => {
    history.push()
    const id = newId('n')
    const size = DEFAULT_SIZE[shape]
    setNodes((nds) => [
      ...nds,
      makeNode(id, shape, { x: pos.x - size.width / 2, y: pos.y - size.height / 2 }),
    ])
  }, [])

  const onDrop = useCallback(
    (e: ReactDragEvent) => {
      e.preventDefault()
      const shape = e.dataTransfer.getData(SHAPE_MIME) as ShapeKind
      if (!shape) return
      const pos = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY })
      addShapeAt(shape, pos)
    },
    [rf, addShapeAt],
  )

  const addAtCenter = useCallback(
    (shape: ShapeKind) => {
      const wrap = wrapRef.current
      if (!wrap) return
      const r = wrap.getBoundingClientRect()
      const pos = rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
      addShapeAt(shape, pos)
    },
    [rf, addShapeAt],
  )

  // ---- Advanced features ------------------------------------------------
  // (a) Containers.
  const addContainer = useCallback(() => {
    history.push()
    const id = newId('n')
    const size = DEFAULT_SIZE.container
    const wrap = wrapRef.current
    const r = wrap?.getBoundingClientRect()
    const p = r ? rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 }) : { x: 0, y: 0 }
    setNodes((nds) => [
      ...nds.map((n) => ({ ...n, selected: false })),
      {
        id,
        type: 'shape',
        position: { x: p.x - size.width / 2, y: p.y - size.height / 2 },
        width: size.width,
        height: size.height,
        data: { shape: 'container', label: DEFAULT_LABEL.container, fill: '#f1f5f9', stroke: '#475569', strokeWidth: STROKE_W, fontSize: 13, bold: true, italic: false, textColor: '#1e293b', width: size.width, height: size.height, container: true, headerHeight: 24 },
        style: { width: size.width, height: size.height },
      } as FlowNode,
    ])
  }, [rf, history])

  const moveConnectPoint = useCallback((nodeId: string, pid: string, x: number, y: number) => {
    setNodes((nds) => nds.map((n) => {
      if (n.id !== nodeId) return n
      const pts = ((n.data.connectPoints ?? []) as { id: string; x: number; y: number }[]).map((p) => (p.id === pid ? { ...p, x: Math.round(x), y: Math.round(y) } : p))
      return { ...n, data: { ...n.data, connectPoints: pts } }
    }))
  }, [])

  // (e) Rich-text / table commit (called from ShapeNode contentEditable).
  const commitRichText = useCallback((id: string, html: string) => {
    history.push()
    setNodes((nds) => nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, richText: html } } : n)))
  }, [])
  const commitTableCell = useCallback((id: string, r: number, c: number, text: string) => {
    history.push()
    setNodes((nds) => nds.map((n) => {
      if (n.id !== id || !n.data.table) return n
      const table = JSON.parse(JSON.stringify(n.data.table)) as { rows: number; cols: number; cells: string[][] }
      if (table.cells[r]) table.cells[r][c] = text
      return { ...n, data: { ...n.data, table } }
    }))
  }, [])

  const updateTableSize = useCallback((id: string, dRows: number, dCols: number) => {
    history.push()
    setNodes((nds) => nds.map((n) => {
      if (n.id !== id || !n.data.table) return n
      const t0 = JSON.parse(JSON.stringify(n.data.table)) as { rows: number; cols: number; cells: string[][] }
      const rows = Math.max(1, t0.rows + dRows)
      const cols = Math.max(1, t0.cols + dCols)
      const cells: string[][] = Array.from({ length: rows }, (_, r) =>
        Array.from({ length: cols }, (_, c) => t0.cells[r]?.[c] ?? ''),
      )
      return { ...n, data: { ...n.data, table: { rows, cols, cells } } }
    }))
  }, [])

  // (f) Template library.
  const [tplMenu, setTplMenu] = useState<{ x: number; y: number } | null>(null)
  const insertTemplate = useCallback(
    (defId: string) => {
      const def = FLOW_TEMPLATES.find((d) => d.id === defId)
      if (!def) return
      history.push()
      const { nodes: tn, edges: te } = def.build(newId)
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      tn.forEach((n) => { minX = Math.min(minX, n.position.x); minY = Math.min(minY, n.position.y); maxX = Math.max(maxX, n.position.x + n.data.width); maxY = Math.max(maxY, n.position.y + n.data.height) })
      const cx = (minX + maxX) / 2
      const cy = (minY + maxY) / 2
      const wrap = wrapRef.current
      const target = wrap ? rf.screenToFlowPosition({ x: wrap.clientWidth / 2, y: wrap.clientHeight / 2 }) : { x: 0, y: 0 }
      const dx = target.x - cx
      const dy = target.y - cy
      setNodes((nds) => [...nds.map((n) => ({ ...n, selected: false })), ...tn.map((n) => ({ ...n, position: { x: n.position.x + dx, y: n.position.y + dy } }))])
      setEdges((eds) => [...eds.map((e) => ({ ...e, selected: false })), ...te])
      setTplMenu(null)
    },
    [rf, history],
  )

  // (g) .drawio import / export.
  const fileDrawioRef = useRef<HTMLInputElement>(null)
  const importDrawioFile = useCallback(
    (file: File) => {
      const reader = new FileReader()
      reader.onload = () => {
        const xml = String(reader.result ?? '')
        const { nodes: n, edges: e } = drawioToFlow(xml, newId)
        history.push()
        setNodes(n)
        setEdges(e)
      }
      reader.readAsText(file)
    },
    [history],
  )
  const exportDrawioFile = useCallback(() => {
    const model: FlowModel = { nodes: nodesRef.current, edges: edgesRef.current }
    const xml = flowToDrawio(model)
    downloadText(`flow_${docId.slice(-4)}.drawio`, xml, 'application/xml')
  }, [docId])

  // ---- Selection-driven style panel ------------------------------------
  const selectedNodes = nodes.filter((n) => n.selected)
  const selectedEdges = edges.filter((e) => e.selected)
  const selNode = selectedNodes.length === 1 ? selectedNodes[0] : null
  const selEdge = selectedEdges.length === 1 ? selectedEdges[0] : null

  const updateNode = useCallback(
    (patch: Partial<FlowNodeData>) => {
      if (!selNode) return
      history.push()
      setNodes((nds) =>
        nds.map((n) => (n.id === selNode.id ? { ...n, data: { ...n.data, ...patch } } : n)),
      )
    },
    [selNode],
  )

  // Update the selected node's canvas position (X / Y). Distinct from
  // `updateNode`, which patches `data` — position lives on the node itself.
  const setNodePosition = useCallback(
    (pos: { x?: number; y?: number }) => {
      if (!selNode) return
      history.push()
      setNodes((nds) =>
        nds.map((n) =>
          n.id === selNode.id
            ? { ...n, position: { x: pos.x ?? n.position.x, y: pos.y ?? n.position.y } }
            : n,
        ),
      )
    },
    [selNode],
  )

  // Sync a node's data width/height after a canvas resize. The NodeResizer owns
  // the node box + position (applied via onNodesChange); we only keep `data`
  // (which drives the SVG) in sync. History is pushed once by the caller.
  const resizeNode = useCallback((id: string, width: number, height: number) => {
    setNodes((nds) =>
      nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, width, height } } : n)),
    )
  }, [])

  const updateEdge = useCallback(
    (patch: Partial<FlowEdgeData>) => {
      if (!selEdge) return
      history.push()
      setEdges((eds) =>
        eds.map((e) => {
          if (e.id !== selEdge.id) return e
          const data = { ...(e.data ?? {}), ...patch } as FlowEdgeData
          return styleEdge({ ...e, data })
        }),
      )
    },
    [selEdge],
  )

  // Apply a whole-diagram style preset: every node gets the preset's node
  // palette, every edge gets its connector palette. A single history entry
  // covers both node + edge rewrites so undo restores the entire prior look.
  const applyPreset = useCallback(
    (p: FlowPreset) => {
      history.push()
      setNodes((nds) => nds.map((n) => ({ ...n, data: { ...n.data, ...p.node } })))
      setEdges((eds) =>
        eds.map((e) => {
          const data = { ...(e.data ?? {}), ...p.edge } as FlowEdgeData
          return styleEdge({ ...e, data })
        }),
      )
    },
    [history],
  )

  // ---- Clipboard (copy / paste / duplicate) ----------------------------
  // Uses the shared, cross-document flowClipboard singleton (see flowClipboard.ts)
  // instead of a component ref, so a copy made in one document can be pasted
  // into any other document.
  const copySelection = useCallback(() => {
    const selN = nodesRef.current.filter((n) => n.selected)
    const selE = edgesRef.current.filter((e) => e.selected)
    if (selN.length === 0 && selE.length === 0) return
    flowClipboard.set({ nodes: selN, edges: selE })
    setHasClip(flowClipboard.has())
  }, [])

  // Build new (re-id'd) nodes/edges positioned at the current viewport center.
  // Shared by the plain paste and the front/back layer-aware variants.
  const buildPastePayload = (): { newNodes: FlowNode[]; newEdges: FlowEdge[] } | null => {
    const clip = flowClipboard.get()
    if (!clip || clip.nodes.length === 0) return null
    // Paste at the current viewport center so a copy made in ANOTHER document
    // lands visibly in this one. Falls back to the first node's origin if the
    // canvas wrap isn't measured yet.
    let tx = clip.nodes[0].position.x
    let ty = clip.nodes[0].position.y
    if (wrapRef.current) {
      const c = rf.screenToFlowPosition({
        x: wrapRef.current.clientWidth / 2,
        y: wrapRef.current.clientHeight / 2,
      })
      tx = c.x
      ty = c.y
    }
    // Shift every node so the clipboard's bounding-box center maps to (tx, ty).
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    clip.nodes.forEach((n) => {
      minX = Math.min(minX, n.position.x); maxX = Math.max(maxX, n.position.x)
      minY = Math.min(minY, n.position.y); maxY = Math.max(maxY, n.position.y)
    })
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    const dx = tx - cx
    const dy = ty - cy
    const idMap = new Map<string, string>()
    const newNodes = clip.nodes.map((n) => {
      const nid = newId('n')
      idMap.set(n.id, nid)
      const parentId = n.data.parent as string | undefined
      const parent = parentId ? idMap.get(parentId) : undefined
      return {
        ...n,
        id: nid,
        selected: true,
        position: { x: n.position.x + dx, y: n.position.y + dy },
        data: { ...n.data, ...(parent ? { parent } : {}) },
      } as FlowNode
    })
    const newEdges = clip.edges
      .filter((e) => idMap.has(e.source) && idMap.has(e.target))
      .map((e) => {
        const ne: FlowEdge = {
          ...e,
          id: newId('e'),
          source: idMap.get(e.source) as string,
          target: idMap.get(e.target) as string,
          selected: true,
          data: { ...(e.data ?? {}) } as FlowEdgeData,
        }
        return styleEdge(ne)
      })
    return { newNodes, newEdges }
  }

  const pasteSelection = useCallback(() => {
    history.push()
    const payload = buildPastePayload()
    if (!payload) return
    const { newNodes, newEdges } = payload
    setNodes((nds) => (nds.map((n) => ({ ...n, selected: false })) as FlowNode[]).concat(newNodes))
    setEdges((eds) => (eds.map((e) => ({ ...e, selected: false })) as FlowEdge[]).concat(newEdges))
    // Keep Paste enabled (clipboard persists) so the same copy can be pasted
    // repeatedly — incl. into multiple documents.
    setHasClip(flowClipboard.has())
  }, [rf])

  // Paste above/below the active node's layer (the classic vector-editor
  // "Paste in Front / Paste in Back"). `front` → just above the selection, `back` → just below.
  // No selection → front = top of stack, back = bottom.
  const pasteSelectionAt = useCallback((pos: 'front' | 'back') => {
    history.push()
    const payload = buildPastePayload()
    if (!payload) return
    const { newNodes, newEdges } = payload
    setNodes((nds) => {
      const reset = nds.map((n) => ({ ...n, selected: false })) as FlowNode[]
      const sels = nds.filter((n) => n.selected)
      let at: number
      if (sels.length) {
        const idxs = sels.map((s) => nds.indexOf(s))
        at = pos === 'front' ? Math.max(...idxs) + 1 : Math.min(...idxs)
      } else {
        at = pos === 'front' ? reset.length : 0
      }
      reset.splice(at, 0, ...newNodes)
      return reset
    })
    setEdges((eds) => (eds.map((e) => ({ ...e, selected: false })) as FlowEdge[]).concat(newEdges))
    setHasClip(flowClipboard.has())
  }, [rf])

  const duplicateSelection = useCallback(() => {
    copySelection()
    pasteSelection()
  }, [copySelection, pasteSelection])

  // ---- Align / Distribute (draw.io-style Arrange) -----------------------
  type AlignKind = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom'
  const alignNodes = useCallback((kind: AlignKind) => {
    const sel = nodesRef.current.filter((n) => n.selected)
    if (sel.length < 2) return
    history.push()
    const minX = Math.min(...sel.map((n) => n.position.x))
    const maxX = Math.max(...sel.map((n) => n.position.x + n.data.width))
    const minY = Math.min(...sel.map((n) => n.position.y))
    const maxY = Math.max(...sel.map((n) => n.position.y + n.data.height))
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    setNodes((nds) =>
      nds.map((n) => {
        if (!n.selected) return n
        const w = n.data.width
        const h = n.data.height
        let x = n.position.x
        let y = n.position.y
        if (kind === 'left') x = minX
        else if (kind === 'right') x = maxX - w
        else if (kind === 'hcenter') x = cx - w / 2
        else if (kind === 'top') y = minY
        else if (kind === 'bottom') y = maxY - h
        else if (kind === 'vcenter') y = cy - h / 2
        return { ...n, position: { x, y } }
      }),
    )
  }, [])

  // ---- Distribute selected nodes by EQUAL GAP (spacing) ------------------
  // The first node's near edge and the last node's far edge stay fixed; the
  // gaps between adjacent nodes become equal. (Previously this spaced centers
  // implicitly and, due to an off-by-one, also moved the first node by its own
  // width/height — now both ends are anchored and gaps are truly equal.)
  const distributeNodes = useCallback((axis: 'h' | 'v') => {
    const sel = nodesRef.current.filter((n) => n.selected)
    if (sel.length < 3) return
    history.push()
    const sorted = [...sel].sort((a, b) =>
      axis === 'h' ? a.position.x - b.position.x : a.position.y - b.position.y,
    )
    const sizeOf = (n: FlowNode) => (axis === 'h' ? n.data.width : n.data.height)
    const L0 = axis === 'h' ? sorted[0].position.x : sorted[0].position.y
    const Rlast =
      axis === 'h'
        ? sorted[sorted.length - 1].position.x + sorted[sorted.length - 1].data.width
        : sorted[sorted.length - 1].position.y + sorted[sorted.length - 1].data.height
    let W = 0
    sorted.forEach((n) => { W += sizeOf(n) })
    const gap = (Rlast - L0 - W) / (sorted.length - 1)
    if (!isFinite(gap) || gap < 0) return
    const idxOf = new Map(sorted.map((s, i) => [s.id, i]))
    let cursor = L0
    const posOf = new Map<string, number>()
    sorted.forEach((n) => {
      posOf.set(n.id, cursor)
      cursor = cursor + sizeOf(n) + gap
    })
    setNodes((nds) =>
      nds.map((n) => {
        const p = posOf.get(n.id)
        if (p == null) return n
        return axis === 'h'
          ? { ...n, position: { x: p, y: n.position.y } }
          : { ...n, position: { x: n.position.x, y: p } }
      }),
    )
  }, [])

  // ---- Flip selected nodes (mirror) --------------------------------------
  const flipNodes = useCallback((axis: 'h' | 'v') => {
    const sel = nodesRef.current.filter((n) => n.selected)
    if (sel.length === 0) return
    history.push()
    setNodes((nds) =>
      nds.map((n) =>
        n.selected
          ? {
              ...n,
              data: {
                ...n.data,
                flippedH: axis === 'h' ? !n.data.flippedH : n.data.flippedH,
                flippedV: axis === 'v' ? !n.data.flippedV : n.data.flippedV,
              },
            }
          : n,
      ),
    )
  }, [])

  // ---- Group / Ungroup --------------------------------------------------
  const selectGroup = useCallback((gid?: string) => {
    if (!gid) return
    setNodes((nds) => nds.map((n) => ({ ...n, selected: n.data.group === gid })))
    setEdges((eds) => eds.map((e) => ({ ...e, selected: false })))
  }, [])

  const groupSelection = useCallback(() => {
    const sel = nodesRef.current.filter((n) => n.selected)
    if (sel.length < 2) return
    history.push()
    const gid = newId('g')
    setNodes((nds) => nds.map((n) => (n.selected ? { ...n, data: { ...n.data, group: gid } } : n)))
  }, [])

  const ungroupSelection = useCallback(() => {
    const sel = nodesRef.current.filter((n) => n.selected && n.data.group)
    if (sel.length === 0) return
    history.push()
    setNodes((nds) =>
      nds.map((n) => (n.selected ? { ...n, data: { ...n.data, group: undefined } } : n)),
    )
  }, [])

  // ---- Drag-to-connect (perimeter anchors → node, or → blank = new node) ----
  // Pick source/target handles from the relative position of the two centres.
  const pickHandles = (sc: { x: number; y: number }, tc: { x: number; y: number }) => {
    const dx = tc.x - sc.x
    const dy = tc.y - sc.y
    if (Math.abs(dx) >= Math.abs(dy)) {
      return dx > 0
        ? ({ s: 'right', t: 'left' } as const)
        : ({ s: 'left', t: 'right' } as const)
    }
    return dy > 0
      ? ({ s: 'bottom', t: 'top' } as const)
      : ({ s: 'top', t: 'bottom' } as const)
  }

  // Connect two existing nodes with an orthogonal edge.
  const connectNodes = useCallback((sourceId: string, targetId: string) => {
    if (sourceId === targetId) return
    const src = nodesRef.current.find((n) => n.id === sourceId)
    const tgt = nodesRef.current.find((n) => n.id === targetId)
    if (!src || !tgt) return
    history.push()
    const sw = src.data.width ?? 100
    const sh = src.data.height ?? 60
    const tw = tgt.data.width ?? 100
    const th = tgt.data.height ?? 60
    const sc = { x: src.position.x + sw / 2, y: src.position.y + sh / 2 }
    const tc = { x: tgt.position.x + tw / 2, y: tgt.position.y + th / 2 }
    const { s, t } = pickHandles(sc, tc)
    setEdges((eds) => addEdge(styleEdge(makeEdge(sourceId, s, targetId, t)), eds))
  }, [history])

  // Connect the source to a brand-new node dropped at the given flow point
  // (draw.io-style: releasing on blank canvas spawns a connected shape).
  const connectToPoint = useCallback((sourceId: string, point: { x: number; y: number }) => {
    const src = nodesRef.current.find((n) => n.id === sourceId)
    if (!src) return
    history.push()
    const shape: ShapeKind = 'rect'
    const size = DEFAULT_SIZE[shape]
    const pos = { x: point.x - size.width / 2, y: point.y - size.height / 2 }
    const id = newId('n')
    const node = makeNode(id, shape, pos)
    const sw = src.data.width ?? 100
    const sh = src.data.height ?? 60
    const sc = { x: src.position.x + sw / 2, y: src.position.y + sh / 2 }
    const { s, t } = pickHandles(sc, point)
    setNodes((nds) => [...nds.map((n) => ({ ...n, selected: false })), { ...node, selected: true }])
    setEdges((eds) => [...eds.map((e) => ({ ...e, selected: false })), styleEdge(makeEdge(sourceId, s, id, t))])
  }, [history])

  // Begin a drag-to-connect from a perimeter anchor: track the cursor, draw a
  // preview polyline, and on release either attach to the node under the cursor
  // or drop a new connected node at that point.
  const beginConnect = useCallback(
    (sourceId: string, clientX: number, clientY: number) => {
      const wrap = wrapRef.current
      if (!wrap) return
      const rect = wrap.getBoundingClientRect()
      const startScreen = { x: clientX - rect.left, y: clientY - rect.top }
      setPending({ sourceId, startScreen, curScreen: startScreen })
      let moved = false
      const onMove = (ev: globalThis.MouseEvent) => {
        if (!moved && Math.hypot(ev.clientX - clientX, ev.clientY - clientY) > 3) moved = true
        const rr = wrapRef.current?.getBoundingClientRect()
        if (!rr) return
        const cur = { x: ev.clientX - rr.left, y: ev.clientY - rr.top }
        setPending((p) => (p ? { ...p, curScreen: cur } : p))
      }
      const onUp = (ev: globalThis.MouseEvent) => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        setPending(null)
        // A bare click (no drag) just cancels — don't spawn a node.
        if (!moved) return
        const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null
        const nodeEl = el?.closest('[data-id]') as HTMLElement | null
        const targetId = nodeEl?.getAttribute('data-id') ?? undefined
        const flow = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY })
        if (targetId && targetId !== sourceId) connectNodes(sourceId, targetId)
        else if (!targetId) connectToPoint(sourceId, flow)
        // Dropping back onto the source node itself: no-op.
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [rf, connectNodes, connectToPoint],
  )

  // Open the quick-create menu for a node's outer arrow (draw.io-style).
  const openConnectMenu = useCallback(
    (nodeId: string, dir: Side, clientX: number, clientY: number) => {
      setConnectMenu({ nodeId, dir, clientX, clientY })
    },
    [],
  )

  // Spawn a new node in the arrow's direction, connected to the source node.
  const addConnected = useCallback(
    (nodeId: string, dir: Side, shape: ShapeKind) => {
      const src = nodesRef.current.find((n) => n.id === nodeId)
      if (!src) return
      history.push()
      const sw = src.data.width ?? 100
      const sh = src.data.height ?? 60
      const size = DEFAULT_SIZE[shape]
      const gap = 36
      const off =
        dir === 'top'
          ? { x: 0, y: -(sh / 2 + gap + size.height / 2) }
          : dir === 'bottom'
            ? { x: 0, y: sh / 2 + gap + size.height / 2 }
            : dir === 'left'
              ? { x: -(sw / 2 + gap + size.width / 2), y: 0 }
              : { x: sw / 2 + gap + size.width / 2, y: 0 }
      const pos = {
        x: src.position.x + sw / 2 + off.x - size.width / 2,
        y: src.position.y + sh / 2 + off.y - size.height / 2,
      }
      const id = newId('n')
      const node = makeNode(id, shape, pos)
      const opp: Side = dir === 'top' ? 'bottom' : dir === 'bottom' ? 'top' : dir === 'left' ? 'right' : 'left'
      setNodes((nds) => [...nds.map((n) => ({ ...n, selected: false })), { ...node, selected: true }])
      setEdges((eds) => [
        ...eds.map((e) => ({ ...e, selected: false })),
        styleEdge(makeEdge(nodeId, dir, id, opp)),
      ])
      setConnectMenu(null)
    },
    [history],
  )

  // Arrow keys behave draw.io-style:
  //   • exactly one node selected → spawn a NEW connected node in the arrow
  //     direction (and select it, so you can keep chaining with another press)
  //   • multiple nodes selected  → nudge them all by the configured step
  //     (Shift = 10×). React Flow's built-in nudge is disabled, so this is the
  //     single source of truth. Declared after addConnected (below) because it
  //   calls it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const diffs: Record<string, [number, number, Side]> = {
        ArrowLeft: [-1, 0, 'left'],
        ArrowRight: [1, 0, 'right'],
        ArrowUp: [0, -1, 'top'],
        ArrowDown: [0, 1, 'bottom'],
      }
      const entry = diffs[e.key]
      if (!entry) return
      const tgt = e.target as HTMLElement | null
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return
      const selected = rf.getNodes().filter((n) => n.selected)
      if (selected.length === 0) return
      e.preventDefault()
      if (selected.length === 1) {
        const src = selected[0]
        const shape = (src.data.shape as ShapeKind) ?? 'rect'
        addConnected(src.id, entry[2], shape)
        return
      }
      const step = arrowStep * (e.shiftKey ? 10 : 1)
      const dx = entry[0] * step
      const dy = entry[1] * step
      setNodes((nds) => nds.map((n) => (n.selected ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n)))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [arrowStep, rf, setNodes, addConnected])

  // Close the quick-create menu on Escape.
  useEffect(() => {
    if (!connectMenu) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setConnectMenu(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [connectMenu])

  // ---- Edge waypoints (double-click to insert) --------------------------
  const addWaypoint = useCallback((edgeId: string, x: number, y: number) => {
    const edge = edgesRef.current.find((e) => e.id === edgeId)
    if (!edge) return
    const s = nodesRef.current.find((n) => n.id === edge.source)
    const t = nodesRef.current.find((n) => n.id === edge.target)
    if (!s || !t) return
    history.push()
    const sp = handlePoint(s, edge.sourceHandle)
    const tp = handlePoint(t, edge.targetHandle)
    const existing = (edge.data?.points as { x: number; y: number }[]) ?? []
    const anchors = [sp, ...existing, tp]
    let best = 0
    let bestDist = Infinity
    for (let i = 0; i < anchors.length - 1; i++) {
      const d = distToSegment({ x, y }, anchors[i], anchors[i + 1])
      if (d < bestDist) {
        bestDist = d
        best = i
      }
    }
    const np = [...existing]
    np.splice(best, 0, { x, y })
    setEdges((eds) =>
      eds.map((e) => (e.id === edgeId ? styleEdge({ ...e, data: { ...(e.data ?? {}), points: np } }) : e)),
    )
  }, [])

  // Update a single waypoint's coordinates from the Properties panel.
  const updateWaypoint = useCallback((edgeId: string, index: number, x: number, y: number) => {
    history.push()
    setEdges((eds) =>
      eds.map((e) => {
        if (e.id !== edgeId) return e
        const pts = [...((e.data?.points as { x: number; y: number }[]) ?? [])]
        if (index < 0 || index >= pts.length) return e
        pts[index] = { x, y }
        return styleEdge({ ...e, data: { ...(e.data ?? {}), points: pts } })
      }),
    )
  }, [])

  // Remove a waypoint from the connector.
  const deleteWaypoint = useCallback((edgeId: string, index: number) => {
    history.push()
    setEdges((eds) =>
      eds.map((e) => {
        if (e.id !== edgeId) return e
        const pts = [...((e.data?.points as { x: number; y: number }[]) ?? [])]
        if (index < 0 || index >= pts.length) return e
        pts.splice(index, 1)
        return styleEdge({ ...e, data: { ...(e.data ?? {}), points: pts } })
      }),
    )
  }, [])

  // Append a new waypoint at the midpoint of the connector (between its two
  // current endpoints / anchors).
  const addWaypointMid = useCallback((edgeId: string) => {
    const edge = edgesRef.current.find((e) => e.id === edgeId)
    if (!edge) return
    const s = nodesRef.current.find((n) => n.id === edge.source)
    const t = nodesRef.current.find((n) => n.id === edge.target)
    if (!s || !t) return
    history.push()
    const sp = handlePoint(s, edge.sourceHandle)
    const tp = handlePoint(t, edge.targetHandle)
    const existing = (edge.data?.points as { x: number; y: number }[]) ?? []
    const anchors = [sp, ...existing, tp]
    const mid = polylineMidpoint(anchors)
    const np = [...existing, { x: Math.round(mid.x), y: Math.round(mid.y) }]
    setEdges((eds) =>
      eds.map((e) => (e.id === edgeId ? styleEdge({ ...e, data: { ...(e.data ?? {}), points: np } }) : e)),
    )
  }, [])

  // ---- Derived display nodes/edges (layer visibility + lock) ------------
  const layerMap = useMemo(() => new Map(layers.map((l) => [l.id, l])), [layers])
  const displayNodes = useMemo(
    () =>
      nodes.map((n) => {
        const ly = layerMap.get(n.data.layer ?? DEFAULT_LAYER_ID)
        const hidden = !!n.data.hidden || (ly ? !ly.visible : false)
        const locked = !!n.data.locked || (ly ? ly.locked : false)
        return { ...n, hidden, selectable: !locked, draggable: !locked }
      }),
    [nodes, layerMap],
  )
  const hiddenIds = useMemo(
    () => new Set(displayNodes.filter((n) => n.hidden).map((n) => n.id)),
    [displayNodes],
  )
  const displayEdges = useMemo(
    () =>
      edges.map((e) => ({
        ...e,
        hidden: hiddenIds.has(e.source) || hiddenIds.has(e.target),
      })),
    [edges, hiddenIds],
  )

  const ctxValue = useMemo<FlowCtxValue>(
    () => ({ editingId, startEdit, commitLabel, beginConnect, openConnectMenu, resizeNode, pushHistory: () => history.push(), commitRichText, commitTableCell, moveConnectPoint }),
    [editingId, startEdit, commitLabel, beginConnect, openConnectMenu, resizeNode, commitRichText, commitTableCell, moveConnectPoint],
  )

  // ---- Global shortcuts -------------------------------------------------
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if (!mod) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      )
        return
      const key = e.key.toLowerCase()
      // Alignment via Cmd/Ctrl+Shift + letter (vector-editor mnemonics):
      // L/R/T/B = left/right/top/bottom, M = horizontal-center, C = vertical-center.
      // Other Shift+letter combos (e.g. Shift+Z for redo) fall through below.
      if (e.shiftKey) {
        switch (key) {
          case 'l': e.preventDefault(); alignNodes('left'); return
          case 'r': e.preventDefault(); alignNodes('right'); return
          case 't': e.preventDefault(); alignNodes('top'); return
          case 'b': e.preventDefault(); alignNodes('bottom'); return
          case 'm': e.preventDefault(); alignNodes('hcenter'); return
          case 'c': e.preventDefault(); alignNodes('vcenter'); return
          // Flip (Cmd/Ctrl+Shift+H = horizontal, +Shift+V = vertical).
          case 'h': e.preventDefault(); flipNodes('h'); return
          case 'v': e.preventDefault(); flipNodes('v'); return
          // Vertical-distribute alias (kept for parity with the Canvas).
          case 'j': e.preventDefault(); distributeNodes('v'); return
        }
      }
      // Distribute selection: Cmd/Ctrl+Alt+H = horizontal, +Alt+V = vertical.
      if (e.altKey) {
        switch (key) {
          case 'h': e.preventDefault(); distributeNodes('h'); return
          case 'v': e.preventDefault(); distributeNodes('v'); return
        }
      }
      if (key === 'z') {
        e.preventDefault()
        if (e.shiftKey) history.redo()
        else history.undo()
      } else if (key === 'y') {
        e.preventDefault()
        history.redo()
      } else if (key === 'd') {
        e.preventDefault()
        duplicateSelection()
      } else if (key === 'c' && !e.shiftKey) {
        copySelection()
      } else if (key === 'v' && !e.shiftKey) {
        e.preventDefault()
        pasteSelection()
      } else if (key === 'f' && !e.shiftKey) {
        // Paste in FRONT of the active node (one layer up).
        e.preventDefault()
        pasteSelectionAt('front')
      } else if (key === 'b' && !e.shiftKey) {
        // Paste in BACK of the active node (one layer down). Guarded so
        // Cmd/Ctrl+Shift+B still means "bottom align".
        e.preventDefault()
        pasteSelectionAt('back')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [duplicateSelection, copySelection, pasteSelection, pasteSelectionAt, alignNodes, flipNodes, distributeNodes])

  // Focus-aware Select All (Cmd/Ctrl+A routed by App.tsx while the cursor sits
  // over the Outliner): select every object (node) in the diagram.
  useEffect(() => {
    const onSelectAll = () => {
      setNodes((nds) => nds.map((n) => ({ ...n, selected: true })))
      setEdges((eds) => eds.map((e) => ({ ...e, selected: false })))
    }
    window.addEventListener('ctt:select-all-outliner', onSelectAll)
    return () => window.removeEventListener('ctt:select-all-outliner', onSelectAll)
  }, [setNodes, setEdges])

  // Focus-aware Select All (Cmd/Ctrl+A routed by App.tsx while the cursor sits
  // over the FlowViewer work area): select every node and every edge.
  useEffect(() => {
    const onSelectAll = () => {
      setNodes((nds) => nds.map((n) => ({ ...n, selected: true })))
      setEdges((eds) => eds.map((e) => ({ ...e, selected: true })))
    }
    window.addEventListener('ctt:select-all-flowviewer', onSelectAll)
    return () => window.removeEventListener('ctt:select-all-flowviewer', onSelectAll)
  }, [setNodes, setEdges])

  // ---- Export to Canvas -------------------------------------------------
  const insertToCanvas = useCallback(() => {
    const hidden = new Set(displayNodes.filter((n) => n.hidden).map((n) => n.id))
    const model: FlowModel = { nodes: nodes.filter((n) => !hidden.has(n.id)), edges }
    const svg = flowToSvg(model, { forCanvas: true })
    useCanvasExportStore.getState().open('flow', svg, {
      sourceDocId: docId,
      sourceType: 'flow',
      linked: true,
      // Inherit the diagram's plain-text abstraction as the target canvas
      // 附加信息 chunk's data snapshot (same content the popover shows).
      data: flowAbstractText(nodes, edges, t) || undefined,
    })
  }, [nodes, edges, displayNodes, docId, t])

  // Mirrors the right-side Export dropdown used by Canvas / Graph / Moleculer /
  // Sketcher: file formats (PNG/SVG/PDF/EPS) plus "→ Canvas".
  const doExportFlow = useCallback(
    (fmt: VectorFormat | 'canvas' | 'ppt' | 'articler') => {
      const hidden = new Set(displayNodes.filter((n) => n.hidden).map((n) => n.id))
      const model: FlowModel = { nodes: nodes.filter((n) => !hidden.has(n.id)), edges }
      const svg = flowToSvg(model)
      const base = `flow_${docId.slice(-4)}`
      if (fmt === 'articler') {
        // Embedded as a vector SVG data URL; the helper routes it to the
        // active article tab or the selection modal. The DOCX export
        // rasterises it in a prepass at export time.
        void requestArticlerInsert(svg, docId)
        return
      }
      if (fmt === 'ppt') {
        void (async () => {
          const png = await svgToPngDataUrl(svg, 3)
          if (!png) { useCanvasExportStore.getState().notify('Flow is empty'); return }
          await insertIntoPowerPoint(png)
        })()
        return
      }
      if (fmt === 'canvas') {
        insertToCanvas()
        return
      }
      void exportVector(svg, base, fmt, { dpi: 300 })
    },
    [nodes, edges, displayNodes, docId, insertToCanvas],
  )

  // ---- Style panel content ---------------------------------------------
  // NOTE: the panel *container* (background / border / width / scroll) is now
  // provided by ViewerFrame's `.viewer-panel` so it matches Canvas / Graph /
  // Moleculer. Here we only lay out the inner content.
  const panelStyle: CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
  }
  const headStyle: CSSProperties = {
    fontSize: 11,
    fontWeight: 700,
    color: 'var(--text-primary)',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  }
  const fieldStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    fontSize: 12,
    color: 'var(--text-secondary)',
  }
  const inputBase: CSSProperties = {
    height: 24,
    fontSize: 12,
    borderRadius: 5,
    border: '0.5px solid var(--border-tertiary)',
    background: '#fff',
    color: 'var(--text-secondary)',
    padding: '0 6px',
  }

  const nodePanel = selNode && (
    <div style={panelStyle}>
      <div style={headStyle}>{t('flow.style.node')}</div>

      {/* Shape — pick the node's geometry from the seven basic kinds. Placed
          first because shape is a fundamental attribute; the swatch previews
          use the node's own fill/stroke so the active one is obvious. */}
      <div style={{ ...headStyle, fontSize: 10, color: 'var(--text-tertiary)', marginTop: 4 }}>
        {t('flow.style.shape')}
      </div>
      <ShapePicker
        value={(selNode.data.shape as ShapeKind) ?? 'rect'}
        fill={selNode.data.fill}
        stroke={selNode.data.stroke}
        onChange={(s) => updateNode({ shape: s })}
      />

      {/* Geometry: Position (X / Y) + Size (W / H), compact two-row layout
          matching Canvas's Properties panel. */}
      <div style={{ ...headStyle, fontSize: 10, color: 'var(--text-tertiary)', marginTop: 4 }}>
        {t('flow.geometry')}
      </div>
      <label className="panel-label">{t('flow.position')}</label>
      <div style={{ display: 'flex', gap: 4, maxWidth: 150 }}>
        <FlowWheelNumber
          value={selNode.position.x}
          onChange={(v) => setNodePosition({ x: v })}
          style={{ ...inputBase, flex: 1, minWidth: 0 }}
        />
        <span style={{ lineHeight: '24px', color: 'var(--text-tertiary)' }}>×</span>
        <FlowWheelNumber
          value={selNode.position.y}
          onChange={(v) => setNodePosition({ y: v })}
          style={{ ...inputBase, flex: 1, minWidth: 0 }}
        />
      </div>
      <label className="panel-label">{t('flow.size')}</label>
      <div style={{ display: 'flex', gap: 4, maxWidth: 150 }}>
        <FlowWheelNumber
          min={8}
          value={selNode.data.width ?? 0}
          onChange={(v) => updateNode({ width: Math.max(8, v) })}
          style={{ ...inputBase, flex: 1, minWidth: 0 }}
        />
        <span style={{ lineHeight: '24px', color: 'var(--text-tertiary)' }}>×</span>
        <FlowWheelNumber
          min={8}
          value={selNode.data.height ?? 0}
          onChange={(v) => updateNode({ height: Math.max(8, v) })}
          style={{ ...inputBase, flex: 1, minWidth: 0 }}
        />
      </div>

      {/* Visual style — a clearly-grouped "节点样式" block so the user can
          always find where to restyle a node. */}
      <div style={{ ...headStyle, fontSize: 10, color: 'var(--text-tertiary)', marginTop: 6 }}>
        {t('flow.style.nodeStyle')}
      </div>
      <label style={fieldStyle}>
        <span>{t('flow.style.fill')}</span>
        <ColorField
          value={selNode.data.fill}
          onChange={(v) => updateNode({ fill: v })}
          allowTransparent={false}
        />
      </label>
      <label style={fieldStyle}>
        <span>{t('flow.style.stroke')}</span>
        <ColorField
          value={selNode.data.stroke}
          onChange={(v) => updateNode({ stroke: v })}
          allowTransparent={false}
        />
      </label>
      <label style={fieldStyle}>
        <span>{t('flow.style.strokeWidth')}</span>
        <FlowWheelNumber
          min={0.5}
          max={12}
          step={0.5}
          value={selNode.data.strokeWidth ?? STROKE_W}
          onChange={(v) => updateNode({ strokeWidth: v })}
          style={{ ...inputBase, width: 64 }}
        />
      </label>
      <label style={fieldStyle}>
        <span>{t('flow.style.fontSize')}</span>
        <FlowWheelNumber
          min={8}
          max={48}
          step={1}
          value={selNode.data.fontSize ?? 13}
          onChange={(v) => updateNode({ fontSize: v })}
          style={{ ...inputBase, width: 64 }}
        />
      </label>
      <label style={{ ...fieldStyle, justifyContent: 'flex-start', gap: 8 }}>
        <input
          type="checkbox"
          checked={selNode.data.bold ?? false}
          onChange={(e) => updateNode({ bold: e.target.checked })}
        />
        <span>{t('flow.style.bold')}</span>
      </label>
      <label style={{ ...fieldStyle, justifyContent: 'flex-start', gap: 8 }}>
        <input
          type="checkbox"
          checked={selNode.data.italic ?? false}
          onChange={(e) => updateNode({ italic: e.target.checked })}
        />
        <span>{t('flow.style.italic')}</span>
      </label>
      <label style={fieldStyle}>
        <span>{t('flow.style.textColor')}</span>
        <ColorField
          value={selNode.data.textColor ?? '#1e293b'}
          onChange={(v) => updateNode({ textColor: v })}
          allowTransparent={false}
        />
      </label>

      {/* Rich-text formatting (only when a rich-text node is selected). */}
      {selNode.data.shape === 'richtext' && (
        <>
          <div style={{ ...headStyle, fontSize: 10, color: 'var(--text-tertiary)', marginTop: 4 }}>
            {t('flow.richTextFormat')}
          </div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-ghost" style={{ flex: 1 }} onMouseDown={(e) => e.preventDefault()} onClick={() => document.execCommand('bold')}>
              B
            </button>
            <button type="button" className="btn btn-ghost" style={{ flex: 1, fontStyle: 'italic' }} onMouseDown={(e) => e.preventDefault()} onClick={() => document.execCommand('italic')}>
              I
            </button>
            <label
              className="btn btn-ghost"
              style={{ flex: 1, display: 'inline-flex', alignItems: 'center', gap: 4 }}
              onMouseDown={(e) => e.preventDefault()}
            >
              {/* Uncontrolled hex entry for the rich-text foreground colour. */}
              <ColorField
                value={rtColor}
                onChange={(v) => {
                  setRtColor(v)
                  document.execCommand('foreColor', false, v)
                }}
                allowTransparent={false}
              />
            </label>
          </div>
        </>
      )}

      {/* Table row / column controls. */}
      {selNode.data.shape === 'table' && selNode.data.table && (
        <>
          <div style={{ ...headStyle, fontSize: 10, color: 'var(--text-tertiary)', marginTop: 4 }}>
            {t('flow.table')}
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            <button type="button" className="btn btn-ghost" style={{ flex: 1 }} onClick={() => updateTableSize(selNode.id, 1, 0)}>
              +{t('flow.tableRow')}
            </button>
            <button type="button" className="btn btn-ghost" style={{ flex: 1 }} onClick={() => updateTableSize(selNode.id, -1, 0)}>
              −{t('flow.tableRow')}
            </button>
            <button type="button" className="btn btn-ghost" style={{ flex: 1 }} onClick={() => updateTableSize(selNode.id, 0, 1)}>
              +{t('flow.tableCol')}
            </button>
            <button type="button" className="btn btn-ghost" style={{ flex: 1 }} onClick={() => updateTableSize(selNode.id, 0, -1)}>
              −{t('flow.tableCol')}
            </button>
          </div>
        </>
      )}
    </div>
  )

  const edgePanel = selEdge && (
    <div style={panelStyle}>
      <div style={headStyle}>{t('flow.style.edge')}</div>
      <label style={{ ...fieldStyle, alignItems: 'center' }}>
        <span>{t('flow.style.label')}</span>
        <input
          type="text"
          value={(selEdge.data?.label as string) ?? ''}
          onChange={(e) => updateEdge({ label: e.target.value })}
          style={{ ...inputBase, width: 120 }}
        />
      </label>
      <label style={{ ...fieldStyle, alignItems: 'center' }}>
        <span>{t('flow.style.labelPos')}</span>
        <div style={{ display: 'flex', gap: 4 }}>
          {(['start', 'middle', 'end'] as const).map((p) => (
            <button
              key={p}
              type="button"
              className="btn btn-ghost"
              style={{
                flex: 1,
                padding: '3px 0',
                fontSize: 11,
                color: (selEdge.data?.labelPos ?? 'middle') === p ? 'var(--accent)' : undefined,
                borderColor:
                  (selEdge.data?.labelPos ?? 'middle') === p ? 'var(--accent)' : undefined,
              }}
              onClick={() => updateEdge({ labelPos: p })}
            >
              {t(`flow.label.${p}`)}
            </button>
          ))}
        </div>
      </label>
      <label style={fieldStyle}>
        <span>{t('flow.style.stroke')}</span>
        <ColorField
          value={selEdge.data?.stroke ?? DEFAULT_STROKE}
          onChange={(v) => updateEdge({ stroke: v })}
          allowTransparent={false}
        />
      </label>
      <label style={fieldStyle}>
        <span>{t('flow.style.strokeWidth')}</span>
        <FlowWheelNumber
          min={0.5}
          max={12}
          step={0.5}
          value={selEdge.data?.strokeWidth ?? 2}
          onChange={(v) => updateEdge({ strokeWidth: v })}
          style={{ ...inputBase, width: 64 }}
        />
      </label>
      <label style={{ ...fieldStyle, justifyContent: 'flex-start', gap: 8 }}>
        <input
          type="checkbox"
          checked={selEdge.data?.dashed ?? false}
          onChange={(e) => updateEdge({ dashed: e.target.checked })}
        />
        <span>{t('flow.style.dashed')}</span>
      </label>
      <label style={{ ...fieldStyle, justifyContent: 'flex-start', gap: 8 }}>
        <input
          type="checkbox"
          checked={selEdge.data?.arrow !== false}
          onChange={(e) => updateEdge({ arrow: e.target.checked })}
        />
        <span>{t('flow.style.arrow')}</span>
      </label>
      <label style={{ ...fieldStyle, justifyContent: 'flex-start', gap: 8 }}>
        <input
          type="checkbox"
          checked={selEdge.data?.startArrow === true}
          onChange={(e) => updateEdge({ startArrow: e.target.checked })}
        />
        <span>{t('flow.style.startArrow')}</span>
      </label>
      <label style={fieldStyle}>
        <span>{t('flow.style.path')}</span>
        <select
          value={selEdge.data?.pathType ?? 'smoothstep'}
          onChange={(e) => updateEdge({ pathType: e.target.value as FlowPathType })}
          style={{ ...inputBase, width: 110 }}
        >
          <option value="straight">{t('flow.line.straight')}</option>
          <option value="smooth">{t('flow.line.curved')}</option>
          <option value="smoothstep">{t('flow.line.orthogonal')}</option>
          <option value="step">{t('flow.line.step')}</option>
        </select>
      </label>

      {/* Anchors / waypoints — each editable (X / Y), removable, plus an
          "add at midpoint" button. Mirrors the editable path anchors you'd
          expect from a vector tool. */}
      <div style={{ ...headStyle, fontSize: 10, color: 'var(--text-tertiary)', marginTop: 4 }}>
        {t('flow.anchors')}
      </div>
      {(selEdge.data?.points as { x: number; y: number }[] | undefined)?.map((p, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)', width: 16, flexShrink: 0 }}>{i + 1}</span>
          <FlowWheelNumber
            value={p.x}
            onChange={(v) => updateWaypoint(selEdge.id, i, v, p.y)}
            style={{ ...inputBase, flex: 1, minWidth: 0 }}
          />
          <span style={{ lineHeight: '24px', color: 'var(--text-tertiary)' }}>×</span>
          <FlowWheelNumber
            value={p.y}
            onChange={(v) => updateWaypoint(selEdge.id, i, p.x, v)}
            style={{ ...inputBase, flex: 1, minWidth: 0 }}
          />
          <button
            type="button"
            className="icon-btn"
            title={t('flow.deleteAnchor')}
            onClick={() => deleteWaypoint(selEdge.id, i)}
            style={{ flexShrink: 0 }}
          >
            <Trash2 size={14} />
          </button>
        </div>
      ))}
      <button
        type="button"
        className="btn btn-ghost"
        style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 4 }}
        onClick={() => addWaypointMid(selEdge.id)}
      >
        <Plus size={14} /> {t('flow.addAnchor')}
      </button>
    </div>
  )

  const emptyPanel = !selNode && !selEdge && (
    <div style={{ ...panelStyle, color: 'var(--text-tertiary)', fontSize: 11.5, lineHeight: 1.6 }}>
      {t('flow.styleHint')}
    </div>
  )

  // ---- Chrome slots (unified with Canvas / Graph / Moleculer via ViewerFrame) ----
  // Keyboard-shortcut hints shown in the toolbar button titles (mirrors the
  // Canvas viewer, where action titles carry their shortcut). Source of truth
  // for these keys is the shortcuts panel (PreferencesModal → flow group):
  // copy = Ctrl/⌘+C, paste = Ctrl/⌘+V, cut = Ctrl/⌘+X, delete = Delete/Backspace.
  const FLOW_SHORTCUT: Record<string, string> = {
    copy: formatShortcut({ mod: true, key: 'C' }),
    paste: formatShortcut({ mod: true, key: 'V' }),
    cut: formatShortcut({ mod: true, key: 'X' }),
    delete: 'Delete/Backspace',
    alignLeft: formatShortcut({ mod: true, shift: true, key: 'L' }),
    alignHCenter: formatShortcut({ mod: true, shift: true, key: 'M' }),
    alignRight: formatShortcut({ mod: true, shift: true, key: 'R' }),
    alignTop: formatShortcut({ mod: true, shift: true, key: 'T' }),
    alignVCenter: formatShortcut({ mod: true, shift: true, key: 'C' }),
    alignBottom: formatShortcut({ mod: true, shift: true, key: 'B' }),
    distributeH: formatShortcut({ mod: true, alt: true, key: 'H' }),
    distributeV: formatShortcut({ mod: true, alt: true, key: 'V' }),
    flipH: formatShortcut({ mod: true, shift: true, key: 'H' }),
    flipV: formatShortcut({ mod: true, shift: true, key: 'V' }),
  }

  const toolbar: ReactNode = (
    <>
      <span className="module-label">{t('flow.title')}</span>

      {/* Snap-to-grid + Smart guides moved into the status-bar "Page" popover
          (see the ViewerStatusBar `left` slot below). */}
      {/* Edit group: copy / paste / cut (mirrors Canvas toolbar). */}
      <button type="button" className="icon-btn" onClick={copySelection} title={`${t('flow.copy')}(${FLOW_SHORTCUT.copy})`}>
        <Copy size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={pasteSelection} title={`${t('flow.paste')}(${FLOW_SHORTCUT.paste})`} disabled={!hasClip}>
        <Clipboard size={16} />
      </button>
      <button
        type="button"
        className="icon-btn"
        onClick={() => {
          copySelection()
          deleteSelected()
        }}
        title={`${t('flow.cut')}(${FLOW_SHORTCUT.cut})`}
        disabled={!hasClip}
      >
        <Scissors size={16} />
      </button>
      <span style={{ opacity: 0.4 }}>|</span>

      {/* Distribute group. */}
      <button type="button" className="icon-btn" onClick={() => distributeNodes('h')} title={`${t('flow.distributeH')}(${FLOW_SHORTCUT.distributeH})`}>
        <AlignHorizontalSpaceBetween size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => distributeNodes('v')} title={`${t('flow.distributeV')}(${FLOW_SHORTCUT.distributeV})`}>
        <AlignVerticalSpaceBetween size={16} />
      </button>
      <span style={{ opacity: 0.4 }}>|</span>

      {/* Align group (6 buttons, mirrors Canvas exactly). */}
      <button type="button" className="icon-btn" onClick={() => alignNodes('left')} title={`${t('flow.alignLeft')}(${FLOW_SHORTCUT.alignLeft})`}>
        <AlignHorizontalJustifyStart size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => alignNodes('hcenter')} title={`${t('flow.alignHCenter')}(${FLOW_SHORTCUT.alignHCenter})`}>
        <AlignHorizontalJustifyCenter size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => alignNodes('right')} title={`${t('flow.alignRight')}(${FLOW_SHORTCUT.alignRight})`}>
        <AlignHorizontalJustifyEnd size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => alignNodes('top')} title={`${t('flow.alignTop')}(${FLOW_SHORTCUT.alignTop})`}>
        <AlignVerticalJustifyStart size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => alignNodes('vcenter')} title={`${t('flow.alignVCenter')}(${FLOW_SHORTCUT.alignVCenter})`}>
        <AlignVerticalJustifyCenter size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => alignNodes('bottom')} title={`${t('flow.alignBottom')}(${FLOW_SHORTCUT.alignBottom})`}>
        <AlignVerticalJustifyEnd size={16} />
      </button>
      <span style={{ opacity: 0.4 }}>|</span>

      {/* Group / ungroup. */}
      <button type="button" className="icon-btn" onClick={groupSelection} title={t('flow.group')}>
        <GroupIcon size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={ungroupSelection} title={t('flow.ungroup')}>
        <Ungroup size={16} />
      </button>
      {/* Flip group (mirrors Canvas; mirrors the Cmd/Ctrl+Shift+H/V shortcuts). */}
      <button type="button" className="icon-btn" onClick={() => flipNodes('h')} title={`${t('canvas.flipHorizontal')}(${FLOW_SHORTCUT.flipH})`}>
        <FlipHorizontal2 size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => flipNodes('v')} title={`${t('canvas.flipVertical')}(${FLOW_SHORTCUT.flipV})`}>
        <FlipVertical2 size={16} />
      </button>
      <span style={{ opacity: 0.4 }}>|</span>

      {/* Container. */}
      <button type="button" className="icon-btn" onClick={() => addContainer()} title={t('flow.container')}>
        <Box size={16} />
      </button>
      {/* Template library. */}
      <button
        type="button"
        className="icon-btn"
        onClick={(e) => setTplMenu({ x: e.clientX, y: e.clientY })}
        title={t('flow.templates')}
      >
        <LayoutTemplate size={16} />
      </button>
      {/* .drawio import / export. */}
      <button type="button" className="icon-btn" onClick={() => fileDrawioRef.current?.click()} title={t('flow.importDrawio')}>
        <FileUp size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => exportDrawioFile()} title={t('flow.exportDrawio')}>
        <FileDown size={16} />
      </button>
      <span style={{ opacity: 0.4 }}>|</span>

      <div className="fill" />

      {/* Flow-specific actions kept on the right side. */}
      <button type="button" className="icon-btn" onClick={deleteSelected} title={`${t('flow.delete')}(${FLOW_SHORTCUT.delete})`}>
        <Trash2 size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={clearAll} title={t('flow.clear')}>
        <Eraser size={16} />
      </button>
      <ExportButton
        title={t('flow.export')}
        items={[
          { key: 'png', label: 'PNG' },
          ...(IS_WEB_BUILD ? [] : [{ key: 'svg', label: 'SVG' }]),
          { key: 'pdf', label: 'PDF' },
          ...(IS_WEB_BUILD ? [] : [{ key: 'eps', label: 'EPS' }]),
          { key: 'ppt', label: '→ PPT' },
          { key: 'canvas', label: '→ Canvas' },
          { key: 'articler', label: '→ Articler' },
        ]}
        onSelect={(k) => doExportFlow(k as VectorFormat | 'canvas' | 'ppt' | 'articler')}
      />
    </>
  )

  // Left shape toolbox — rendered as the standard ViewerFrame icon rail
  // (`.tool-btn` buttons, matching Canvas / Graph viewer toolboxes). Each shape
  // is draggable onto the canvas and also click-to-add at center.
  const toolbox: ReactNode = (
    <>
      {ALL_SHAPES.filter(
        (s) => s !== 'image' && s !== 'richtext' && s !== 'table',
      ).map((shape) => {
        // Advanced node type (container) needs dedicated setup, so it is
        // click-only and routes to its own handler rather than the generic
        // shape factory. (image / rich text / table are exposed via the
        // toolbar instead of the left toolbox.)
        const advanced = shape === 'container' ? () => addContainer() : null
        return (
          <button
            type="button"
            key={shape}
            className="tool-btn"
            title={t(`flow.shape.${shape}`)}
            draggable={!advanced}
            onDragStart={
              advanced
                ? undefined
                : (e) => {
                    e.dataTransfer.setData(SHAPE_MIME, shape)
                    e.dataTransfer.effectAllowed = 'copy'
                  }
            }
            onClick={advanced ? advanced : () => addAtCenter(shape)}
          >
            <ShapePreview shape={shape} />
          </button>
        )
      })}
    </>
  )

  // Outliner: list of shapes (nodes) in the diagram — click a row to select it.
  // Mirrors the Canvas / Graph Outliner (top of the right panel).
  const selectNode = (id: string) => {
    setNodes((nds) => nds.map((n) => ({ ...n, selected: n.id === id })))
    setEdges((eds) => eds.map((e) => ({ ...e, selected: false })))
  }
  const selectEdge = (id: string) => {
    setNodes((nds) => nds.map((n) => ({ ...n, selected: false })))
    setEdges((eds) => eds.map((e) => ({ ...e, selected: e.id === id })))
  }
  const deleteEdgeById = (id: string) => {
    history.push()
    setEdges((eds) => eds.filter((e) => e.id !== id))
  }
  // Human-readable label for a connector in the Outliner: source → target.
  const connName = (e: FlowEdge) => {
    const name = (n?: FlowNode): string => {
      const d = n?.data as FlowNodeData | undefined
      return (d?.label && d.label.trim()) || (d ? t(`flow.shape.${d.shape}`) : '?')
    }
    return `${name(nodes.find((n) => n.id === e.source))} → ${name(nodes.find((n) => n.id === e.target))}`
  }

  const outliner: ReactNode = (
    <div className="panel-section" data-region="outliner">
      <div className="panel-section-head">{t('flow.outliner')}</div>
      <div className="panel-section-body scroll">
        {nodes.length === 0 ? (
          <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>{t('flow.noShapes')}</div>
        ) : (
          nodes.map((n, idx) => {
            const d = n.data as FlowNodeData
            const label = (d.label && d.label.trim()) || t(`flow.shape.${d.shape}`)
            const editing = editId === n.id
            return (
              <div
                key={n.id}
                className={`layer-row${n.selected ? ' active' : ''}`}
                draggable={!editing}
                onDragStart={(e) => {
                  dragIdxRef.current = idx
                  e.dataTransfer.effectAllowed = 'move'
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  const from = dragIdxRef.current
                  dragIdxRef.current = null
                  if (from === null) return
                  reorderNodes(from, idx)
                }}
                onClick={() => selectNode(n.id)}
              >
                <span className="drag-handle" title={t('flow.dragToReorder')}>
                  <GripVertical size={14} />
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  title={d.hidden ? t('flow.hidden') : t('flow.visible')}
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleNodeHidden(n.id)
                  }}
                >
                  {d.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title={d.locked ? t('flow.locked') : t('flow.unlocked')}
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleNodeLocked(n.id)
                  }}
                >
                  {d.locked ? <Lock size={14} /> : <Unlock size={14} />}
                </button>
                {editing ? (
                  <input
                    className="layer-rename"
                    autoFocus
                    value={editVal}
                    onChange={(e) => setEditVal(e.target.value)}
                    onClick={(e) => e.stopPropagation()}
                    onBlur={() => {
                      if (editId) patchNode(editId, { label: editVal.trim() })
                      setEditId(null)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        if (editId) patchNode(editId, { label: editVal.trim() })
                        setEditId(null)
                      } else if (e.key === 'Escape') {
                        setEditId(null)
                      }
                    }}
                  />
                ) : (
                  <span
                    className="layer-name"
                    title={t('flow.dblClickRename')}
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      setEditId(n.id)
                      setEditVal(label)
                    }}
                  >
                    {label}
                  </span>
                )}
                <button
                  type="button"
                  className="icon-btn"
                  title={t('flow.delete')}
                  onClick={(e) => {
                    e.stopPropagation()
                    deleteNodeById(n.id)
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            )
          })
        )}
        {edges.length > 0 && (
          <>
            <div className="layer-subhead">{t('flow.connectors')}</div>
            {edges.map((e) => (
              <div
                key={e.id}
                className={`layer-row${e.selected ? ' active' : ''}`}
                onClick={() => selectEdge(e.id)}
              >
                <span className="layer-icon">
                  <Spline size={14} />
                </span>
                <span className="layer-name" title={t('flow.selectConnector')}>
                  {connName(e)}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  title={t('flow.delete')}
                  onClick={(ev) => {
                    ev.stopPropagation()
                    deleteEdgeById(e.id)
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  )

  // Theme presets — one-click whole-diagram color schemes. Always visible
  // (independent of selection) so the user can re-skin at any time.
  const themePanel = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={headStyle}>{t('flow.theme')}</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        {FLOW_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            title={t(`flow.preset.${p.id}`)}
            onClick={() => applyPreset(p)}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
              padding: 6,
              borderRadius: 6,
              border: '1px solid var(--border-tertiary)',
              background: 'var(--panel-bg, #fff)',
              cursor: 'pointer',
            }}
          >
            <div
              style={{
                height: 22,
                borderRadius: 4,
                background: p.node.fill,
                border: `2px solid ${p.node.stroke}`,
              }}
            />
            <div style={{ height: 3, margin: '0 4px', background: p.edge.stroke, borderRadius: 2 }} />
            <div style={{ fontSize: 10, color: 'var(--text-secondary)', textAlign: 'center' }}>
              {t(`flow.preset.${p.id}`)}
            </div>
          </button>
        ))}
      </div>
    </div>
  )

  // Properties: the existing node/edge style panels, wrapped in a standard
  // `panel-section` so the right panel reads Outliner (top) + Properties (bottom)
  // exactly like Canvas / Graph.
  const propsBodyRef = useRef<HTMLDivElement>(null)
  // Safety net: a native non-passive wheel listener on the panel body so that
  // scrolling over ANY form control (text / color / select — not just the
  // numeric FlowWheelNumber boxes, which already swallow the gesture) never
  // scrolls the surrounding panel / page. FlowWheelNumber stops propagation at
  // the input itself, so it never reaches this guard.
  useEffect(() => {
    const node = propsBodyRef.current
    if (!node) return
    const onWheel = (e: WheelEvent) => {
      const tgt = e.target as HTMLElement | null
      if (tgt && tgt.closest('input, select, textarea, button')) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => node.removeEventListener('wheel', onWheel)
  }, [])
  const properties: ReactNode = (
    <div className="panel-section">
      <div className="panel-section-head">{t('flow.properties')}</div>
      <div className="panel-section-body" ref={propsBodyRef}>
        {nodePanel}
        {edgePanel}
        {emptyPanel}
      </div>
    </div>
  )

  const panel: ReactNode = <PanelSplit top={outliner} bottom={properties} />

  // Live cursor coordinate read-out (top-left), updated on every mouse move.
  const onCoordMove = (e: ReactMouseEvent) => {
    const el = coordRef.current
    if (!el) return
    const p = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    el.textContent = `X ${Math.round(p.x)}  Y ${Math.round(p.y)}`
  }

  return (
    <FlowCtx.Provider value={ctxValue}>
      <ViewerFrame toolbar={toolbar} toolbox={toolbox} panel={panel} region="flowviewer">
        <div
          ref={wrapRef}
          style={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative', background: 'var(--canvas-bg, #fff)' }}
          onDrop={onDrop}
          onDragOver={(e) => e.preventDefault()}
          onMouseMove={onCoordMove}
        >
          {/* Live cursor coordinate read-out, pinned top-left — matches Canvas / Graph. */}
          <span ref={coordRef} className="coord-readout">
            X —  Y —
          </span>

          {/* Smart Guides overlay — temporary magenta lines drawn through the
              aligned edge/center of the dragged node and the snapped shape. */}
          {guides.length > 0 &&
            wrapRef.current &&
            (() => {
              const rect = wrapRef.current.getBoundingClientRect()
              return (
                <svg
                  style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 20, overflow: 'visible' }}
                >
                  {guides.map((g, i) => {
                    let x1: number, y1: number, x2: number, y2: number
                    if (g.axis === 'x') {
                      const a = rf.flowToScreenPosition({ x: g.flow, y: g.min })
                      const b = rf.flowToScreenPosition({ x: g.flow, y: g.max })
                      x1 = a.x - rect.left
                      y1 = a.y - rect.top
                      x2 = b.x - rect.left
                      y2 = b.y - rect.top
                    } else {
                      const a = rf.flowToScreenPosition({ x: g.min, y: g.flow })
                      const b = rf.flowToScreenPosition({ x: g.max, y: g.flow })
                      x1 = a.x - rect.left
                      y1 = a.y - rect.top
                      x2 = b.x - rect.left
                      y2 = b.y - rect.top
                    }
                    return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} className="rf-smart-guide" />
                  })}
                </svg>
              )
            })()}

          {/* Live drag-to-connect preview: an orthogonal polyline from the
              start anchor to the cursor, plus a dot at the cursor. */}
          {pending && wrapRef.current && (() => {
            const s = pending.startScreen
            const e = pending.curScreen
            // Smooth S-curve preview that mirrors the editor's rounded default
            // edge (bezier along the dominant axis) instead of a sharp 2-bend
            // polyline, so the in-progress connector reads the same as the
            // committed one.
            const dx = e.x - s.x
            const dy = e.y - s.y
            const horizontal = Math.abs(dx) >= Math.abs(dy)
            const c1x = horizontal ? s.x + dx * 0.5 : s.x
            const c1y = horizontal ? s.y : s.y + dy * 0.5
            const c2x = horizontal ? s.x + dx * 0.5 : e.x
            const c2y = horizontal ? e.y : s.y + dy * 0.5
            const d = `M ${s.x},${s.y} C ${c1x},${c1y} ${c2x},${c2y} ${e.x},${e.y}`
            return (
              <svg
                style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 18, overflow: 'visible' }}
              >
                <path d={d} className="rf-pending-path" />
                <circle cx={e.x} cy={e.y} r={4} className="rf-pending-dot" />
              </svg>
            )
          })()}

          {/* Quick-create shape menu (opened from a node's outer arrow). */}
          {connectMenu && (
            <>
              <div
                style={{ position: 'fixed', inset: 0, zIndex: 40 }}
                onMouseDown={() => setConnectMenu(null)}
              />
              <div
                className="rf-quick-menu"
                style={{ position: 'fixed', left: connectMenu.clientX, top: connectMenu.clientY, zIndex: 41 }}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="rf-quick-menu-title">{t('flow.quickCreate')}</div>
                <div className="rf-quick-menu-grid">
                  {/* 'table' omitted: a DataViewer sheet is not a meaningful
                      flowchart node (mirrors the filter on the left toolbox
                      above). */}
                  {ALL_SHAPES.filter((s) => s !== 'table').map((s) => (
                    <button
                      key={s}
                      type="button"
                      className="rf-quick-menu-item"
                      onClick={() => addConnected(connectMenu.nodeId, connectMenu.dir, s)}
                    >
                      {t(`flow.shape.${s}`)}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* Hidden file input for .drawio import. */}
          <input
            ref={fileDrawioRef}
            type="file"
            accept=".drawio,.xml,application/xml,text/xml"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) importDrawioFile(file)
              e.target.value = ''
            }}
          />

          {/* Template library menu. */}
          {tplMenu && (
            <>
              <div style={{ position: 'fixed', inset: 0, zIndex: 40 }} onMouseDown={() => setTplMenu(null)} />
              <div
                className="rf-quick-menu"
                style={{ position: 'fixed', left: tplMenu.x, top: tplMenu.y, zIndex: 41 }}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="rf-quick-menu-title">{t('flow.templates')}</div>
                <div className="rf-quick-menu-grid">
                  {FLOW_TEMPLATES.map((tp) => (
                    <button key={tp.id} type="button" className="rf-quick-menu-item" onClick={() => insertTemplate(tp.id)}>
                      {t(tp.key)}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          <ReactFlow
            nodes={displayNodes}
            edges={displayEdges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeDoubleClick={(_, node) => startEdit(node.id)}
            onNodeClick={(_, node) => {
              const g = (node.data as FlowNodeData).group
              if (g) selectGroup(g)
            }}
            onNodeDragStart={(_, node) => {
              const g = (node.data as FlowNodeData).group
              if (g) selectGroup(g)
            }}
            onEdgeDoubleClick={(e, edge) => {
              const p = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY })
              addWaypoint(edge.id, p.x, p.y)
            }}
            onMove={(_, vp) => setZoom(vp.zoom)}
            connectionMode={ConnectionMode.Loose}
            deleteKeyCode={['Delete', 'Backspace']}
            snapToGrid={snap}
            snapGrid={[gridSize, gridSize]}
            fitView
            fitViewOptions={{ padding: 0.25 }}
            proOptions={{ hideAttribution: true }}
            disableKeyboardA11y
            style={{ width: '100%', height: '100%' }}
            // Wheel / two-finger trackpad scroll PANS the canvas (both axes via
            // PanOnScrollMode.Free) instead of zooming. Zoom is still available
            // through trackpad pinch and the bottom status-bar zoom buttons.
            panOnScroll
            panOnScrollMode={PanOnScrollMode.Free}
            zoomOnScroll={false}
            zoomOnPinch
            panOnScrollSpeed={1}
          >
            {gridVisible && (
              <Background
                variant={BackgroundVariant.Dots}
                gap={gridSize}
                size={1}
                color={theme === 'dark' ? '#3a3f4b' : '#cbd5e1'}
              />
            )}
          </ReactFlow>
        </div>

        {/* Bottom status bar — zoom cluster (replaces the floating Controls) plus
            shape / connector counts. Same position + styling as Canvas / Graph. */}
        <ViewerStatusBar
          left={
            <>
              <div style={{ position: 'relative', display: 'inline-flex' }}>
                <button
                  title={t('flow.page')}
                  onClick={() => setPageMenuOpen((v) => !v)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    height: 20,
                    padding: '0 8px',
                    fontSize: 12,
                    fontWeight: 600,
                    color: pageMenuOpen || snap || smartSnap ? 'var(--accent)' : 'var(--text-secondary)',
                    background: pageMenuOpen ? 'var(--bg-primary)' : 'transparent',
                    border: `0.5px solid ${pageMenuOpen ? 'var(--accent)' : 'var(--border-tertiary)'}`,
                    borderRadius: 6,
                    cursor: 'pointer',
                  }}
                >
                  <FileText size={14} />
                  {t('flow.page')}
                </button>
                {pageMenuOpen && (
                  <>
                    <div
                      style={{ position: 'fixed', inset: 0, zIndex: 49 }}
                      onMouseDown={() => setPageMenuOpen(false)}
                    />
                    <div
                      style={{
                        position: 'absolute',
                        bottom: 'calc(100% + 6px)',
                        left: 0,
                        zIndex: 50,
                        minWidth: 224,
                        maxHeight: '72vh',
                        overflowY: 'auto',
                        padding: 6,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                        background: 'var(--bg-primary)',
                        border: '0.5px solid var(--border-tertiary)',
                        borderRadius: 8,
                        boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
                      }}
                    >
                      <label className="panel-check">
                        <input type="checkbox" checked={gridVisible} onChange={(e) => setGridVisible(e.target.checked)} />
                        {t('flow.grid')}
                      </label>
                      <label className="panel-check">
                        <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} />
                        {t('flow.snap')}
                      </label>
                      <label className="panel-check">
                        <input type="checkbox" checked={smartSnap} onChange={(e) => setSmartSnap(e.target.checked)} />
                        {t('flow.smartGuides')}
                      </label>
                      <div style={{ display: 'flex', gap: 6, marginTop: 4, alignItems: 'center' }}>
                        <label className="panel-label">{t('flow.grid')}</label>
                        <FlowWheelNumber
                          min={2}
                          step={1}
                          value={gridSize}
                          onChange={(v) => setGridSize(Math.max(2, Math.round(v) || 20))}
                          style={{ width: 64 }}
                        />
                        <span className="panel-label">px</span>
                      </div>
                      <div style={{ display: 'flex', gap: 6, marginTop: 4, alignItems: 'center' }}>
                        <label className="panel-label">{t('flow.nudge')}</label>
                        <FlowWheelNumber
                          min={1}
                          step={1}
                          value={arrowStep}
                          onChange={(v) => setArrowStep(Math.max(1, Math.round(v) || 1))}
                          style={{ width: 64 }}
                        />
                        <span className="panel-label">px</span>
                      </div>
                      <div style={{ height: 1, background: 'var(--border-tertiary)', margin: '4px 2px' }} />
                      {themePanel}
                    </div>
                  </>
                )}
              </div>
              <ExtraInfoButton width={420}>
                <FlowText nodes={nodes} edges={edges} />
              </ExtraInfoButton>
              <span style={{ color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {nodes.length} {t('flow.shapes')} · {edges.length} {t('flow.connectors')}
              </span>
            </>
          }
          zoomPct={Math.round(zoom * 100)}
          onZoomOut={() => rf.zoomOut()}
          onZoomIn={() => rf.zoomIn()}
          onReset={() => rf.zoomTo(1)}
          onFit={() => rf.fitView({ padding: 0.25 })}
        />

        <CanvasExportUI />
      </ViewerFrame>
    </FlowCtx.Provider>
  )
}

/**
 * Plain-text abstraction of the diagram: one line per node (label + shape) and
 * one per connector (source → target, with its label). Shared by the Extra
 * Info popover (FlowText) and the Export-to-Canvas payload, where it lands as
 * the target canvas 附加信息 chunk's data snapshot.
 */
function flowAbstractText(
  nodes: FlowNode[],
  edges: FlowEdge[],
  t: (k: string) => string,
): string {
  const labelOf = (id: string) => nodes.find((n) => n.id === id)?.data?.label || id
  const lines: string[] = []
  nodes.forEach((n, i) => {
    const label = n.data?.label || ''
    const shape = n.data?.shape || ''
    lines.push(`${t('flow.node')} ${i + 1}: ${label}${shape ? ` [${shape}]` : ''}`)
  })
  edges.forEach((e, i) => {
    const l = e.data?.label ? ` (${e.data.label})` : ''
    lines.push(`${t('flow.edge')} ${i + 1}: ${labelOf(e.source)} → ${labelOf(e.target)}${l}`)
  })
  return lines.join('\n')
}

/**
 * "附加信息" panel for the Flow viewer: a plain-text abstraction of the diagram.
 * Lists every node (with its label + shape) and every connector (source → target,
 * with its label), so the structure can be skimmed / copied as text.
 */
function FlowText({ nodes, edges }: { nodes: FlowNode[]; edges: FlowEdge[] }) {
  const t = useT()
  const text = flowAbstractText(nodes, edges, t)
  const copy = () => {
    if (text && navigator.clipboard?.writeText) navigator.clipboard.writeText(text).catch(() => {})
  }
  return (
    <div>
      <div className="panel-label" style={{ marginBottom: 6 }}>{t('flow.abstractTitle')}</div>
      {nodes.length === 0 ? (
        <div style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>{t('flow.emptyFlow')}</div>
      ) : (
        <>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
            <button type="button" className="mini-btn" title={t('dataviewer.copy')} onClick={copy}>
              {t('dataviewer.copy')}
            </button>
          </div>
          <pre
            style={{
              margin: 0,
              padding: '8px',
              borderRadius: 6,
              border: '0.5px solid var(--border-tertiary)',
              background: 'var(--bg-secondary)',
              color: 'var(--text-primary)',
              fontSize: 11,
              lineHeight: 1.5,
              maxHeight: 320,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontFamily: 'monospace',
            }}
          >
            {text}
          </pre>
        </>
      )}
    </div>
  )
}

/** Tiny shape preview used in the toolbox. */
function ShapePreview({ shape }: { shape: ShapeKind }) {
  const w = 30
  const h = 20
  if (shape === 'text') {
    return (
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: w,
          height: h,
          border: '1.5px solid #64748b',
          borderRadius: 3,
          fontSize: 10,
          fontWeight: 600,
          color: '#334155',
          letterSpacing: 0.2,
        }}
      >
        Text
      </span>
    )
  }
  if (shape === 'image') {
    return (
      <svg viewBox="0 0 30 20" width={w} height={h} style={{ flex: '0 0 auto' }}>
        <rect x="2" y="2" width="26" height="16" rx="2" fill="#e2e8f0" stroke="#64748b" strokeWidth="1.5" />
        <circle cx="9" cy="8" r="2.2" fill="#fbbf24" />
        <path d="M4 16 L12 9 L17 14 L21 11 L26 16 Z" fill="#94a3b8" />
      </svg>
    )
  }
  if (shape === 'richtext') {
    return (
      <svg viewBox="0 0 30 20" width={w} height={h} style={{ flex: '0 0 auto' }}>
        <rect x="2" y="2" width="26" height="16" rx="2" fill="#f8fafc" stroke="#64748b" strokeWidth="1.5" />
        <line x1="6" y1="7" x2="24" y2="7" stroke="#475569" strokeWidth="1.4" />
        <line x1="6" y1="11" x2="20" y2="11" stroke="#94a3b8" strokeWidth="1.4" />
        <line x1="6" y1="15" x2="22" y2="15" stroke="#94a3b8" strokeWidth="1.4" />
      </svg>
    )
  }
  if (shape === 'table') {
    return (
      <svg viewBox="0 0 30 20" width={w} height={h} style={{ flex: '0 0 auto' }}>
        <rect x="2" y="2" width="26" height="16" rx="2" fill="#fff" stroke="#334155" strokeWidth="1.5" />
        <line x1="15" y1="2" x2="15" y2="18" stroke="#334155" strokeWidth="1" />
        <line x1="2" y1="10" x2="28" y2="10" stroke="#334155" strokeWidth="1" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 30 20" width={w} height={h} style={{ flex: '0 0 auto' }}>
      <SvgInnerG html={shapeInnerSvg(shape, w, h, DEFAULT_FILL, DEFAULT_STROKE, 2)} />
    </svg>
  )
}

export default function FlowViewer({ docId }: { docId: string }) {
  return (
    <ReactFlowProvider>
      <FlowEditor docId={docId} />
    </ReactFlowProvider>
  )
}
