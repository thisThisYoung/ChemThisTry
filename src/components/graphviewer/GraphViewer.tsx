import { useEffect, useMemo, useRef, useState, useCallback, type ReactNode, type CSSProperties } from 'react'
import * as echarts from 'echarts'
import 'echarts-gl'
import { useDatasetStore, type Dataset } from '../../store/datasetStore'
import { useProjectStore } from '../../store/projectStore'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { eventBus } from '../../lib/eventBus'
import { useCanvasExport } from '../../lib/canvasExport'
import { requestArticlerInsert } from '../../lib/articlerExport'
import { buildGraphOption, leastSquares, renderGraphToSVGString, renderGraphToPngDataURL, placeLegendLatexImages, PALETTE, mergeMultiSheet, normalizeBaseline, autoBaselineAnchors, snapSeriesPoint } from '../../lib/graphRender'
import { exportVector, exportRasterToPdf, saveBase64, insertIntoPowerPoint, type VectorFormat } from '../../lib/vectorExport'
import { IS_WEB_BUILD } from '../../lib/webExport'
import type { PlotConfig, FitOverlay, SeriesStyle, AxisBreak, PlotTheme, BarOptions, YAxisSettings, GvShape, GvShapeType, GvCharStyle, BaselineOverlay, BaselineModel, BaselinePoint, DerivOverlay, TangentOverlay } from '../../types'
import { SERIES_CHART_TYPES } from '../../types'
import { Select as GvSelect, type SelectOption } from '../common/Select'
import { useNameModeStore } from '../../store/nameModeStore'
import { fitCurveIpc } from '../../lib/chemFit'
import { embedGraphPdfBase64, embedGraphPngDataUrl, embedGraphSvg } from '../../lib/dfigEmbed'
import { buildFitPayload, heuristicGuesses, EMPTY_CTL, type ParamCtl } from '../../lib/fitPayload'
import { buildLayerOrder } from '../../lib/layerOrder'
import ViewerFrame, { ToolButton, ViewerStatusBar, ExtraInfoButton } from '../workspace/ViewerFrame'
import { PanelSplit } from '../workspace/PanelSplit'
import { useT } from '../../i18n'
import { ExportButton } from '../common/ExportButton'
import { ClearableNumber } from '../common/ClearableNumber'
import { ColorField } from '../common/ColorField'
import {
  Eye,
  EyeOff,
  GripVertical,
  Lock,
  Unlock,
  X,
  Pencil,
  RotateCcw,
  Maximize2,
  Save,
  Palette,
  FileText,
  Shapes,
  Square,
  Circle,
  ArrowRight,
  Minus,
  Type,
  SlidersHorizontal,
  BarChart3,
  Pipette,
  ZoomIn,
  // Text-shape alignment (left / centre / right) — same glyphs the Canvas
  // viewer's text panel uses.
  AlignLeft,
  AlignCenter,
  AlignRight,
  List,
  ChevronRight,
} from 'lucide-react'
import ShapeOverlay from './ShapeOverlay'
import { BaselineAnchorsOverlay } from './BaselineAnchorsOverlay'
import { LegendOverlay } from './LegendOverlay'
import {
  GvTextFormatKind,
  ensureCharStyles,
  applyToggle,
  defaultCharStyle,
  rangeHasStyle,
  styleFlag,
  spliceCharStyles,
} from './gvTextStyle'
import { PortalFlyout } from '../workspace/PortalFlyout'
import { listTemplates, saveTemplate, deleteTemplate, applyTemplate, BUILTIN_TEMPLATES } from '../../lib/plotTemplates'
import { useResponsiveStore } from '../../store/responsiveStore'

interface LayerRow {
  key: string
  name: string
  /** What kind of layer this row represents — drives the row icon, the
   *  selection target, and which operations are offered. */
  kind: 'axis' | 'series' | 'fit' | 'shape' | 'baseline' | 'deriv' | 'tangent' | 'legend'
  /** Present only for `shape` rows, so the row can show the right icon. */
  shapeType?: GvShapeType
  /** Resolved visibility / lock for this row, so the row renders uniformly
   *  regardless of where the flag is stored (layerVis map vs. shape object). */
  hidden?: boolean
  locked?: boolean
}

/**
 * Build an AxisBreak from the two input strings. Returns undefined unless BOTH
 * `from` and `to` parse to finite numbers with from < to — so an axis is only
 * truncated when the user has filled in a valid range for both boxes.
 */
function parseBreak(fromStr: string, toStr: string): AxisBreak | undefined {
  if (!fromStr.trim() || !toStr.trim()) return undefined
  const from = Number(fromStr)
  const to = Number(toStr)
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return undefined
  return { from, to }
}

/** Build the independent right-Y axis settings object from the right-axis UI
 *  state, omitting any field left empty so a sparse object stays backward
 *  compatible. Returns undefined when every right-axis control is empty.
 *  min/max accept the raw UI strings OR ready numbers (#1367 axis pin). */
function buildRightAxisSettings(s: {
  label: string
  log: boolean
  min: string | number | undefined
  max: string | number | undefined
  breakFrom: string
  breakTo: string
  tickAnchor: string
  tickStep: string
}): YAxisSettings | undefined {
  const label = s.label.trim()
  const num = (v: string | number | undefined): number | undefined => {
    if (v == null) return undefined
    if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
    return v.trim() ? Number(v) : undefined
  }
  const min = num(s.min)
  const max = num(s.max)
  const brk = parseBreak(s.breakFrom, s.breakTo)
  const tickAnchor = s.tickAnchor.trim() ? Number(s.tickAnchor) : undefined
  const tickStep = s.tickStep.trim() ? Number(s.tickStep) : undefined
  if (!label && !s.log && min === undefined && max === undefined && !brk && tickAnchor === undefined && tickStep === undefined) {
    return undefined
  }
  return {
    ...(label ? { label } : {}),
    ...(s.log ? { log: true } : {}),
    ...(Number.isFinite(min) ? { min } : {}),
    ...(Number.isFinite(max) ? { max } : {}),
    ...(brk ? { break: brk } : {}),
    ...(Number.isFinite(tickAnchor) ? { tickAnchor } : {}),
    ...(Number.isFinite(tickStep) ? { tickStep } : {}),
  }
}

type ChartType = 'scatter' | 'line' | 'scatter-line' | 'step' | 'bar' | 'stacked-bar' | 'area' | 'stacked-area' | 'histogram' | 'errorbar' | 'scatter3d' | 'surface' | 'box' | 'heatmap' | 'pie' | 'funnel' | 'bubble' | 'bar-cat' | 'grouped-bar' | 'radar'
const CHART_2D: ChartType[] = ['scatter', 'line', 'scatter-line', 'step', 'bar', 'stacked-bar', 'grouped-bar', 'area', 'stacked-area', 'histogram', 'errorbar', 'box', 'bar-cat', 'pie', 'funnel', 'bubble', 'radar']

const CHART_3D: ChartType[] = ['scatter3d', 'surface', 'heatmap']

/** Curve-fitting icon: bold scattered data points with a smooth fitted curve —
 *  reads as "fit a model to data" rather than the generic upward-trend arrow. */
function FitCurveIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* xy axes */}
      <path d="M4 3 L4 20 L22 20" strokeWidth={1.2} />
      {/* fitted line (linear fit) — same weight as axes */}
      <path d="M5 17 L21 6" strokeWidth={1.2} />
      {/* scattered data points being fitted (small solid dots, well off the line, trend kept) */}
      <g fill="currentColor" stroke="none">
        <circle cx="7" cy="18" r="1.5" />
        <circle cx="10" cy="11" r="1.5" />
        <circle cx="13" cy="15" r="1.5" />
        <circle cx="16" cy="7" r="1.5" />
        <circle cx="19.5" cy="10" r="1.5" />
      </g>
    </svg>
  )
}

/** Spectral-baseline icon: a flat baseline (straight line) with two anchor
 *  dots at its ends, under a small sample peak — reads as "draw a baseline
 *  under the spectrum" (Avantage / MestReNova style). Deliberately distinct
 *  from FitCurveIcon, which shows scattered points + a slanted fit line. */
function BaselineIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* sample peak hint — the spectrum the baseline is drawn beneath */}
      <path d="M3 15 L8 8 L12 12 L16 6 L21 15" opacity={0.55} />
      {/* baseline straight line */}
      <line x1="3" y1="18" x2="21" y2="18" />
      {/* the two anchor points (the two clicks that define the baseline) */}
      <g fill="currentColor" stroke="none">
        <circle cx="3" cy="18" r="1.8" />
        <circle cx="21" cy="18" r="1.8" />
      </g>
    </svg>
  )
}

/** Derivative (finite-difference) overlay icon: a small "d/dx" mark — a slope
 *  step (rising line) with a tiny differential balloon d above it, reading as
 *  "compute the derivative of this series". Distinct from BaselineIcon (flat
 *  line under a peak) so the two tools are visually separable in the toolbar. */
function DerivIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      {/* slashed differential operator: d (top-left) ⁄ dx (bottom-right) */}
      <text
        x="7"
        y="8.5"
        textAnchor="middle"
        dominantBaseline="central"
        fontSize="11"
        fontStyle="normal"
        fontFamily="Georgia, 'Times New Roman', serif"
        fill="currentColor"
      >
        d
      </text>
      <line x1="6" y1="19" x2="18" y2="7.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <text
        x="16.5"
        y="16.5"
        textAnchor="middle"
        dominantBaseline="central"
        fontSize="11"
        fontFamily="Georgia, 'Times New Roman', serif"
        fill="currentColor"
      >
        <tspan fontStyle="normal">d</tspan><tspan fontStyle="italic">x</tspan>
      </text>
    </svg>
  )
}

/** Tangent-line overlay icon: a straight line touching a small curve with a
 *  contact dot, reading as "draw a tangent to this series". Distinct from
 *  DerivIcon (the d/dx differential operator) and BaselineIcon (flat line
 *  under a peak) so the three spectral tools are visually separable. */
function TangentIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      {/* quarter-circle arc, point-reflected about the icon center (12,12):
          center is now (3,3), radius 18, from (21,3) down to (3,21). It hugs
          the top edge then sweeps down the left edge — a convex 90° arc. */}
      <path
        d="M21 3 A 18 18 0 0 1 3 21"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        fill="none"
      />
      {/* tangent line, also point-reflected then extended toward the edges.
          It touches the arc at its midpoint (15.73, 15.73) where the radius
          runs along (0.707, 0.707); the tangent is perpendicular, slope = -1.
          The line y = 31.46 - x passes through the contact point and runs
          from near the bottom edge to near the right edge, so it reads long
          and clearly tangent rather than a short crossing segment. */}
      <line x1="8" y1="23.5" x2="23.5" y2="8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

// Curve-fit model catalogue. Param-name ORDER must match electron/chem_sidecar.py
// MODELS exactly (the sidecar reports fitted values in this order).
interface FitModelDef {
  label: string
  params: string[]
  equation: string
  custom?: boolean
}
const FIT_MODELS: Record<string, FitModelDef> = {
  linear: { label: 'Linear (y = ax + b)', params: ['a', 'b'], equation: 'y = a·x + b' },
  poly2: { label: 'Polynomial (2)', params: ['a', 'b', 'c'], equation: 'y = a·x² + b·x + c' },
  poly3: { label: 'Polynomial (3)', params: ['a', 'b', 'c', 'd'], equation: 'y = a·x³ + b·x² + c·x + d' },
  exp: { label: 'Exponential', params: ['A', 'k'], equation: 'y = A·e^(k·x)' },
  exp2: { label: 'Double Exponential', params: ['A1', 'k1', 'A2', 'k2'], equation: 'y = A₁·e^(k₁·x) + A₂·e^(k₂·x)' },
  gaussian: { label: 'Gaussian', params: ['A', 'x0', 'sigma'], equation: 'y = A·e^(−(x−x₀)²/(2σ²))' },
  lorentz: { label: 'Lorentzian', params: ['A', 'x0', 'gamma'], equation: 'y = A / (1 + ((x−x₀)/γ)²)' },
  power: { label: 'Power Law', params: ['A', 'k'], equation: 'y = A·x^k' },
  log: { label: 'Logarithmic', params: ['a', 'b'], equation: 'y = a + b·ln(x)' },
  sigmoid: { label: 'Sigmoid', params: ['L', 'x0', 'k'], equation: 'y = L / (1 + e^(−k·(x−x₀)))' },
  voigt: { label: 'Voigt', params: ['A', 'x0', 'sigma', 'gamma'], equation: 'y = A·Voigt(x−x₀; σ, γ)' },
  damped: { label: 'Damped Oscillation', params: ['A', 'w', 'phi', 'k'], equation: 'y = A·e^(−k·x)·cos(ω·x + φ)' },
  rational: { label: 'Rational (1/1)', params: ['a', 'b', 'c', 'd'], equation: 'y = (a·x + b)/(c·x + d)' },
  gauss2: { label: 'Double Gaussian', params: ['A1', 'x1', 's1', 'A2', 'x2', 's2'], equation: 'y = A₁·e^(−(x−x₁)²/(2σ₁²)) + A₂·e^(−(x−x₂)²/(2σ₂²))' },
  hill: { label: 'Hill', params: ['Vmax', 'Kh', 'n'], equation: 'y = V_max·x^n / (K_h^n + x^n)' },
  custom: { label: 'Custom Expression', params: [], equation: '', custom: true },
}

// Example expressions for the custom-model mode (filled into the expression box).
const CUSTOM_EXAMPLES: { label: string; expr: string; n: number }[] = [
  { label: 'Exponential decay  A·e^(−k·x)', expr: 'p0*np.exp(-p1*x)', n: 2 },
  { label: 'Sine  a + b·sin(c·x)', expr: 'p0 + p1*np.sin(p2*x)', n: 3 },
  { label: 'Rational  p0/(1 + p1·x)', expr: 'p0/(1 + p1*x)', n: 2 },
  { label: 'Michaelis–Menten  V·x/(K + x)', expr: 'p0*x/(p1 + x)', n: 2 },
  { label: 'Gaussian  A·e^(−(x−μ)²/2σ²)', expr: 'p0*np.exp(-((x-p1)**2)/(2*p2**2))', n: 3 },
]

// Persist page-level zoom (CSS scale) and scroll position per graph document.
const PAGE_ZOOM_KEY = (id: string) => `ctt-graph-pagezoom-${id}`
const PAGE_SCROLL_KEY = (id: string) => `ctt-graph-scroll-${id}`

/** Recolor every data series from a theme palette, keeping each series' other
 *  style props (marker, width, dash...). Used when applying a built-in theme
 *  preset so the whole chart — not just fonts/background — restyles. */
function recolorSeriesByPalette(
  ss: Record<string, SeriesStyle> | undefined,
  ids: string[],
  palette: string[] | undefined,
): Record<string, SeriesStyle> {
  if (!palette || palette.length === 0) return ss ?? {}
  const out: Record<string, SeriesStyle> = {}
  ids.forEach((id, i) => {
    out[id] = { ...(ss?.[id] ?? {}), color: palette[i % palette.length] }
  })
  return out
}

// ── GraphViewer shape property panel helpers (aligned with the Canvas viewer) ──
const GV_SELECT_STYLE: CSSProperties = {
  width: '100%',
  fontSize: 12,
  padding: '3px 6px',
  border: '0.5px solid var(--border-tertiary)',
  borderRadius: 3,
  background: 'var(--bg-secondary)',
  color: 'var(--text-primary)',
}

type GvRefPoint = 'nw' | 'n' | 'ne' | 'w' | 'center' | 'e' | 'sw' | 's' | 'se'
const GV_REF_POINTS: GvRefPoint[] = ['nw', 'n', 'ne', 'w', 'center', 'e', 'sw', 's', 'se']
const GV_REF_POINT_LABEL: Record<GvRefPoint, string> = {
  nw: '左上', n: '上中', ne: '右上', w: '左中', center: '中心', e: '右中', sw: '左下', s: '下中', se: '右下',
}

// ---- GraphViewer 文本格式（对齐 Canvas 的 B / I / U / 上标 / 下标） ----
export type { GvTextFormatKind } from './gvTextStyle'
export const GV_FMT_BUTTONS: { kind: GvTextFormatKind; glyph: string; titleKey: string; kbd: string; glyphStyle?: CSSProperties }[] = [
  { kind: 'bold', glyph: 'B', titleKey: 'canvas.fmtBold', kbd: 'Ctrl/⌘+B', glyphStyle: { fontWeight: 'bold' } },
  { kind: 'italic', glyph: 'I', titleKey: 'canvas.fmtItalic', kbd: 'Ctrl/⌘+I', glyphStyle: { fontStyle: 'italic' } },
  { kind: 'underline', glyph: 'U', titleKey: 'canvas.fmtUnderline', kbd: 'Ctrl/⌘+U', glyphStyle: { textDecoration: 'underline' } },
  { kind: 'superscript', glyph: 'x²', titleKey: 'canvas.fmtSuperscript', kbd: 'Ctrl/⌘+Shift+=', glyphStyle: { fontSize: 11, lineHeight: 1 } },
  { kind: 'subscript', glyph: 'x₂', titleKey: 'canvas.fmtSubscript', kbd: 'Ctrl/⌘+=', glyphStyle: { fontSize: 11, lineHeight: 1 } },
]

/** Axis-aligned bounding box (abs w/h) of a shape. */
function gvBBox(s: GvShape) {
  if (s.type === 'line' || s.type === 'arrow') {
    return {
      x: Math.min(s.x, s.x + s.w),
      y: Math.min(s.y, s.y + s.h),
      w: Math.abs(s.w),
      h: Math.abs(s.h),
    }
  }
  return { x: s.x, y: s.y, w: s.w, h: s.h }
}

/** Reference-point coordinate (the X/Y shown for the chosen ref corner). */
function refXY(ref: GvRefPoint, s: GvShape) {
  const b = gvBBox(s)
  const vTop = ref[0] === 'n'
  const vBot = ref[0] === 's'
  const hLeft = ref[1] === 'w'
  const hRight = ref[1] === 'e'
  const x = hLeft ? b.x : hRight ? b.x + b.w : b.x + b.w / 2
  const y = vTop ? b.y : vBot ? b.y + b.h : b.y + b.h / 2
  return { x, y }
}

/** Back-compute x/y (preserving line direction) from a new ref coordinate. */
function setRefXY(ref: GvRefPoint, s: GvShape, rx: number, ry: number): { x: number; y: number } {
  const b = gvBBox(s)
  const vTop = ref[0] === 'n'
  const vBot = ref[0] === 's'
  const hLeft = ref[1] === 'w'
  const hRight = ref[1] === 'e'
  let bx: number
  let by: number
  if (hLeft) bx = rx
  else if (hRight) bx = rx - b.w
  else bx = rx - b.w / 2
  if (vTop) by = ry
  else if (vBot) by = ry - b.h
  else by = ry - b.h / 2
  const sx = s.w < 0 ? -1 : 1
  const sy = s.h < 0 ? -1 : 1
  return { x: sx < 0 ? bx + b.w : bx, y: sy < 0 ? by + b.h : by }
}

function GvRefPointPicker({
  value,
  onChange,
  title,
}: {
  value: GvRefPoint
  onChange: (v: GvRefPoint) => void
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
      {GV_REF_POINTS.map((p) => {
        const active = p === value
        return (
          <button
            key={p}
            type="button"
            aria-label={GV_REF_POINT_LABEL[p]}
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

/** Column display name for the global name-mode band (#1366): 'title' =
 *  标题行 (short name), 'label' = 标签行 (descriptive label), falling back to
 *  the other band when the chosen one is empty. Same semantics as
 *  DataViewer's colNameTextByMode — the properties panel's error-bar rows and
 *  label-column pickers follow the plot console's name-mode toggle. */
const gvColNameByMode = (
  c: { name: string; label?: string },
  mode: 'label' | 'title',
): string => (mode === 'title' ? (c.name || c.label || '') : (c.label || c.name || ''))

export default function GraphViewer({ docId }: { docId: string }) {
  const t = useT()
  const datasets = useDatasetStore((s) => s.datasets)
  const doc = useProjectStore((s) => s.docs[docId])
  const datasetList = useMemo(() => Object.values(datasets), [datasets])
  const ref = useRef<HTMLDivElement>(null)
  const chartRef = useRef<echarts.ECharts | null>(null)
  const coordRef = useRef<HTMLDivElement | null>(null)
  const initialRenderRef = useRef(true)
  const renderRafRef = useRef(0)
  const propsRef = useRef<HTMLDivElement>(null)
  const docIdRef = useRef(docId)
  docIdRef.current = docId
  // Tracks the last plotConfig we wrote back to the store. The load effect
  // (below) uses it to distinguish our own live edits from EXTERNAL changes
  // (Paste Style, undo/redo) so it only re-seeds local state for the latter.
  const lastWrittenPc = useRef<PlotConfig | null>(null)
  // Set by the load effect when it re-seeds local state from an EXTERNAL
  // plotConfig change (Paste Style / undo / redo). The render effect runs later
  // in the same commit and would otherwise immediately write local state back
  // into the store, clobbering the very change we just adopted. Consuming this
  // flag makes the render effect re-draw the chart but skip the write-back.
  const externalReSeed = useRef(false)

  // Wheel handler on the properties scroll container: hovering a NUMBER input
  // (ClearableNumber, tagged data-ctt-number) and scrolling steps its value and
  // suppresses panel scrolling. Text inputs (title, template name…) are left
  // alone so the panel scrolls normally and their text is never turned into a
  // number. Prefers the input's own `__cttStep` (correct step/min/max) and
  // falls back to bumping the value directly + dispatching React's `input`
  // event (works even if ClearableNumber is stale). ClearableNumber's own wheel
  // listener calls stopPropagation, so this never double-steps.
  useEffect(() => {
    const el = propsRef.current
    if (!el) return
    const handler = (e: WheelEvent) => {
      const t = e.target as HTMLElement | null
      if (!t || t.tagName !== 'INPUT') return
      const input = t as HTMLInputElement
      const step = (input as unknown as { __cttStep?: (dir: number) => void }).__cttStep
      // Only numeric fields respond to the wheel — text fields scroll normally.
      if (!step && input.dataset.cttNumber !== 'true') return
      e.preventDefault()
      e.stopPropagation()
      if (e.ctrlKey || e.metaKey) return // let pinch-zoom / cmd-wheel pass through
      const d = e.deltaY !== 0 ? e.deltaY : e.deltaX
      let dir = d < 0 ? -1 : 1
      try { if (localStorage.getItem('ctt-invert-wheel') === '1') dir = -dir } catch {}
      if (step) {
        step(dir)
        return
      }
      // Fallback: nudge the numeric value and push it up through React.
      const cur = Number(input.value)
      const base = Number.isFinite(cur) ? cur : 0
      const next = base + dir * 1
      const proto = Object.getPrototypeOf(input) as HTMLInputElement
      const desc = Object.getOwnPropertyDescriptor(proto, 'value')
      if (desc && desc.set) {
        desc.set.call(input, String(next))
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
    }
    el.addEventListener('wheel', handler)
    return () => el.removeEventListener('wheel', handler)
  })

  const [datasetId, setDatasetId] = useState('')
  const [xId, setXId] = useState('')
  const [yIds, setYIds] = useState<string[]>([])
  // Mirror of yIds for the chart click handler (registered once per chart
  // instance, so its closure must read the latest value without re-binding).
  const yIdsRef = useRef(yIds)
  yIdsRef.current = yIds
  const [chartType, setChartType] = useState<ChartType>('scatter')
  // Bar family chart types that expose the Bar visual-options panel.
  const isBar = chartType === 'bar' || chartType === 'stacked-bar' || chartType === 'bar-cat' || chartType === 'grouped-bar'
  const [dimension, setDimension] = useState<'2d' | '3d'>('2d')
  const [zId, setZId] = useState('')
  const [yAxisSide, setYAxisSide] = useState<Record<string, 'left' | 'right'>>({})
  const [errCols, setErrCols] = useState<Record<string, string>>({})
  // Global column-name display mode (#1366): the plot console's 标签行/标题行
  // toggle is a SYSTEM state (nameModeStore) — the properties panel's
  // error-bar rows and label-column pickers must list the SAME band. Atomic
  // selectors ONLY (an object-literal selector breaks useSyncExternalStore
  // snapshot stability — see #1359's Maximum-update-depth incident).
  const yNameMode = useNameModeStore((s) => s.y)
  // Per-series label (category) column (#1365): editable in the series panel,
  // overriding the value seeded from plotConfig's bindingExtras. State (not
  // just the ref) so panel edits re-render; the render effect writes it back
  // to plotConfig like every other panel state.
  const [labelColsUi, setLabelColsUi] = useState<Record<string, string>>({})
  const [seriesStyles, setSeriesStyles] = useState<Record<string, SeriesStyle>>({})
  // Bar-chart visual options (geometry / appearance / labels). Only used when
  // chartType is a bar family; unset fields fall back to render-time defaults.
  const [bar, setBar] = useState<BarOptions>({})
  const [bump, setBump] = useState(0)

  // ── Right-click context menu (copy/paste style, select all) + series selection ──
  // `gvCtx` holds the open menu's viewport position + which area was clicked
  // ('graph' = on the plot, 'blank' = empty canvas area). `selectedSeries` is the
  // set of Outliner layer keys (s:<colId>) currently selected — "Select All"
  // fills it with every series so palette recolour can target a subset.
  const [gvCtx, setGvCtx] = useState<{ x: number; y: number; area: 'graph' | 'blank' } | null>(null)
  const [selectedSeries, setSelectedSeries] = useState<Set<string>>(new Set())
  // Annotation shapes (GraphViewer "add shape" tool). Mirrors the Canvas viewer's
  // core geometry + text set. Persisted in plotConfig.shapes.
  const [shapes, setShapes] = useState<GvShape[]>([])
  // Spectral baseline overlays (XPS / Avantage-style). Each is a straight line
  // in DATA space; drawn as a dashed overlay and optionally subtracted from its
  // source series. Selection + visibility/lock live on the object (like shapes),
  // not in the layerVis/layerLock maps.
  const [baselines, setBaselines] = useState<BaselineOverlay[]>([])
  const [selectedBaselineId, setSelectedBaselineId] = useState<string | null>(null)
  // Derivative (finite-difference) overlays. Each is computed live at render
  // time from its source series (see computeDeriv in lib/graphRender) — only the
  // parameters (series / order / smooth) are persisted in plotConfig.derivs.
  // Selection + visibility/lock live on the object, like baselines / shapes.
  const [derivs, setDerivs] = useState<DerivOverlay[]>([])
  const [selectedDerivId, setSelectedDerivId] = useState<string | null>(null)
  // Tangent-line overlays. Each is computed live at render time from its source
  // series + an anchor X (see computeTangent in lib/graphRender) — only the
  // parameters (series / x / color) are persisted in plotConfig.tangents.
  // Selection + visibility/lock live on the object, like derivs / baselines.
  const [tangents, setTangents] = useState<TangentOverlay[]>([])
  const [selectedTangentId, setSelectedTangentId] = useState<string | null>(null)
  // Mirror so the chart click handler (registered once per dimension) always sees
  // the current selected tangent when in edit-pick mode.
  const selectedTangentIdRef = useRef<string | null>(null)
  selectedTangentIdRef.current = selectedTangentId
  const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null)
  // 9-grid reference point for the shape "位置" editor (view-only; the shape
  // always stores top-left x/y, so switching the ref just re-bases the X/Y readout).
  const [shapeRefPoint, setShapeRefPoint] = useState<GvRefPoint>('nw')
  useEffect(() => { setShapeRefPoint('nw') }, [selectedShapeId])
  // Context-sensitive inspector target for the right-hand properties panel:
  // 'axis' = 坐标轴系统, 'seriesGroup' = 图表系列 overview, 'series' = a single
  // series, 'shape' = an annotation shape. Driven by Outliner / canvas selection.
  const [inspector, setInspector] = useState<'axis' | 'legend' | 'seriesGroup' | 'series' | 'shape' | 'baseline' | 'deriv' | 'tangent'>('axis')
  const [pendingShape, setPendingShape] = useState<GvShapeType | null>(null)
  // Inline text editor: the id of the text shape currently being edited in place
  // (replaces the old window.prompt). Lifted here so the property-panel format
  // buttons can read the live selection/caret from `inlineEditRef` and apply a
  // style to only the selection or the text after the caret — mirroring Canvas.
  const [editingTextId, setEditingTextId] = useState<string | null>(null)
  // Ref to the contentEditable overlay so the host's format buttons can read the
  // live selection/caret and so we can rebuild/restore its DOM on model changes.
  const inlineEditRef = useRef<HTMLDivElement>(null)
  // Pending typing style — Canvas's `_pendingTextStyle`. When the caret is
  // collapsed and a format is toggled, we DON'T mutate existing text; instead we
  // stash the target style here so only the characters the user types NEXT carry
  // it (mirroring Canvas). A range selection or ending the edit clears it.
  const [pendingStyle, setPendingStyle] = useState<GvCharStyle | null>(null)
  const pendingStyleRef = useRef<GvCharStyle | null>(null)
  const clearPendingStyle = useCallback(() => {
    pendingStyleRef.current = null
    setPendingStyle(null)
  }, [])
  // Stable wrapper so entering/leaving inline edit always resets the pending style.
  const handleEditingChange = useCallback((id: string | null) => {
    setEditingTextId(id)
    pendingStyleRef.current = null
    setPendingStyle(null)
  }, [])
  // Persistent mirror of the inline editor's selection/caret. Canvas keeps the
  // selection on the Fabric object (o.selectionStart/End) so it survives blur;
  // we mirror that here so a format click (which can blur/unmount the overlay)
  // still formats the exact range the user had selected instead of falling back
  // to the whole label.
  const editSelRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 })
  // Mirror of `pendingShape` for use inside long-lived event handlers (the chart
  // setup effect closes over a stale value otherwise).
  const pendingShapeRef = useRef<GvShapeType | null>(null)
  pendingShapeRef.current = pendingShape
  const [addMenuOpen, setAddMenuOpen] = useState(false)
  // Right-click "添加图形 ▸" submenu open state (gap #1: align GraphViewer
  // right-click with the Canvas viewer's shape submenu).
  const [addSubmenuOpen, setAddSubmenuOpen] = useState(false)
  // Cursor position + anchor for the add-shape popup. Shift+A (and any
  // pointer-summoned gesture) opens it at the mouse via PortalFlyout's
  // 'cursor' mode — mirroring the Canvas viewer's "open add palette at the
  // pointer" behaviour, which works whether the cursor is over the plot or
  // the Outliner. The toolbox Shapes button keeps 'anchor-right' mode.
  const [addMenuPos, setAddMenuPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [addMenuAnchor, setAddMenuAnchor] = useState<HTMLElement | null>(null)
  const mousePosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  const clipboardStyle = useProjectStore((s) => s.clipboardStyle)
  const seriesKeys = useMemo(() => yIds.map((id) => `s:${id}`), [yIds])
  const selectAllSeries = useCallback(() => setSelectedSeries(new Set(seriesKeys)), [seriesKeys])
  // Palette recolour targets only the selected series when a selection exists,
  // otherwise every series (preserving the original "recolour all" behaviour).
  const recolorIds = selectedSeries.size > 0 ? yIds.filter((id) => selectedSeries.has(`s:${id}`)) : yIds
  // Close the context menu on any outside click.
  useEffect(() => {
    if (!gvCtx) return
    const close = () => setGvCtx(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [gvCtx])
  const { requestExport, notify, modal } = useCanvasExport()
  const setNote = useDatasetStore((s) => s.setNote)
  // "Page" button (status-bar): edits the underlying data sheet's data note
  // (数据说明), which is carried into the exported image as its caption.
  const [pageOpen, setPageOpen] = useState(false)
  const [noteDraft, setNoteDraft] = useState(datasets[datasetId]?.note ?? '')
  useEffect(() => { setNoteDraft(datasets[datasetId]?.note ?? '') }, [datasets, datasetId])
  // Persist the note on every keystroke so switching away from the doc (which
  // unmounts this GraphViewer via <GraphViewer key={docId}>) never loses edits
  // that were still sitting in the textarea. The store write is cheap; the
  // project file (.ctt) is still saved on demand via the normal Save action.
  const noteDraftRef = useRef(noteDraft)
  noteDraftRef.current = noteDraft
  useEffect(() => {
    const id = datasetId
    return () => {
      // Flush on unmount (switching docs / closing the tab): if the textarea
      // never blurred, push the latest draft into the store so it survives.
      const ds = useDatasetStore.getState().datasets[id]
      if (ds && ds.note !== noteDraftRef.current) {
        setNote(id, noteDraftRef.current)
      }
    }
  }, [datasetId, setNote])

  // Plot properties (driven by the Properties panel)
  const [title, setTitle] = useState('')
  const [showTitle, setShowTitle] = useState(false)
  const [xLabel, setXLabel] = useState('')
  const [yLabel, setYLabel] = useState('')
  const [xLabelRotate, setXLabelRotate] = useState('')
  const [yLabelRotate, setYLabelRotate] = useState('')
  const [legend, setLegend] = useState(true)
  const [legendVertical, setLegendVertical] = useState(false)
  const [grid, setGrid] = useState(true)
  const [gridX, setGridX] = useState(true)
  const [gridY, setGridY] = useState(true)
  const [xLog, setXLog] = useState(false)
  const [yLog, setYLog] = useState(false)
  const [zLabel, setZLabel] = useState('')
  const [zLog, setZLog] = useState(false)
  // Manual axis extents (empty string → auto-fit to data).
  const [xMin, setXMin] = useState('')
  const [xMax, setXMax] = useState('')
  const [yMin, setYMin] = useState('')
  const [yMax, setYMax] = useState('')
  const [zMin, setZMin] = useState('')
  const [zMax, setZMax] = useState('')
  // Broken-axis segments (empty → no break). A break activates only when BOTH
  // from and to are filled with valid numbers (from < to).
  const [xBreakFrom, setXBreakFrom] = useState('')
  const [xBreakTo, setXBreakTo] = useState('')
  const [yBreakFrom, setYBreakFrom] = useState('')
  const [yBreakTo, setYBreakTo] = useState('')
  // Tick start (first tick value) + spacing between ticks. Empty → auto.
  const [xTickAnchor, setXTickAnchor] = useState('')
  const [xTickStep, setXTickStep] = useState('')
  const [yTickAnchor, setYTickAnchor] = useState('')
  const [yTickStep, setYTickStep] = useState('')
  // Independent RIGHT-Y axis settings (title / log / range / break / ticks) —
  // only relevant when at least one Y column is assigned to the right axis.
  const [ryLabel, setRyLabel] = useState('')
  const [ryLog, setRyLog] = useState(false)
  const [ryMin, setRyMin] = useState('')
  const [ryMax, setRyMax] = useState('')
  const [ryBreakFrom, setRyBreakFrom] = useState('')
  const [ryBreakTo, setRyBreakTo] = useState('')
  const [ryTickAnchor, setRyTickAnchor] = useState('')
  const [ryTickStep, setRyTickStep] = useState('')
  const [fitOverlay, setFitOverlay] = useState<FitOverlay | null>(null)
  // Stack position of the fit overlay: count of series rendered BELOW it
  // (0 = bottom, yIds.length = top). Lets the Outliner reorder the fit curve.
  const [fitOrder, setFitOrder] = useState(0)
  const [transparentExport, setTransparentExport] = useState(false)
  const [exportDpi, setExportDpi] = useState(300)
  const [plotW, setPlotW] = useState(728)
  const [plotH, setPlotH] = useState(600)
  const [plotLeft, setPlotLeft] = useState(64)
  const [plotTop, setPlotTop] = useState(44)
  const [plotAreaW, setPlotAreaW] = useState(600)
  const [plotAreaH, setPlotAreaH] = useState(480)
  // null = auto (#1367): the legend then defaults INSIDE the axes rectangle
  // (grid top-left, layout box capped to the grid size — see graphRender).
  const [legendLeft, setLegendLeft] = useState<number | null>(null)
  const [legendTop, setLegendTop] = useState<number | null>(null)
  // 图例区尺寸 (#1359): the legend BLOCK's max width / height (ECharts
  // `legend.width/height` are maxWidth/maxHeight — the real box is sized by
  // its content). Width caps the horizontal wrap width; height caps the
  // vertical stack. Empty string = auto (unset), the historical behaviour.
  // NOTE: this is the legend AREA size, NOT the marker (icon) box — the
  // icon box is fixed 14×14 square so legend shapes mirror the chart.
  const [legendW, setLegendW] = useState('')
  const [legendH, setLegendH] = useState('')
  // Legend-as-object interaction (#1353): selected state + a render tick that
  // LegendOverlay watches to re-measure the legend's bounding box after each
  // chart re-render.
  const [legendSelected, setLegendSelected] = useState(false)
  // Legend-click selection map (#1364): ECharts fires legendselectchanged
  // whenever a legend entry is clicked. Mirroring `selected` here lets the
  // next option rebuild (1) replay the gray "off" entries via legend.selected
  // and (2) — for labelCols CATEGORY entries, which are empty proxy series —
  // actually drop the hidden categories' points at build time. Without (2),
  // a click just grays the entry and hides no data. Session-scoped on purpose.
  const [legendSel, setLegendSel] = useState<Record<string, boolean>>({})
  // Axis pin for legend-toggle comparisons (#1367): when the FIRST entry is
  // toggled off we capture the CURRENT axis extents, and every rebuild while
  // any entry stays off re-uses them — hiding a category must not rescale
  // the axes (the comparison stays meaningful). Released once everything is
  // visible again. Values are only APPLIED when no axis break is active
  // (pinned extents are axis-space; break folds the axes — the two don't mix).
  const axisPinRef = useRef<{ x: [number, number] | null; y: [number, number][] }>({ x: null, y: [] })
  const [legendRenderTick, setLegendRenderTick] = useState(0)
  const [theme, setTheme] = useState<PlotTheme>({})
  // Template state
  const [tplName, setTplName] = useState('')
  const [tplList, setTplList] = useState(listTemplates)
  const [activeTplId, setActiveTplId] = useState('')
  const [savingOpen, setSavingOpen] = useState(false)
  const [zoom, setZoom] = useState(() => {
    try { const v = parseFloat(localStorage.getItem(PAGE_ZOOM_KEY(docId)) ?? ''); if (v > 0) return v } catch {}
    return 1
  })
  // Persist page-level zoom whenever the user changes it (Ctrl+wheel / buttons).
  useEffect(() => {
    localStorage.setItem(PAGE_ZOOM_KEY(docId), String(zoom))
  }, [zoom, docId])
  // On phone-web the fixed 728×600 plot at zoom 1 overflows the narrow viewport,
  // so only the top-left corner is visible and you must scroll. Auto-fit to the
  // window once on mount (and whenever the plot dimensions change) so the whole
  // plot is visible by default. Manual zoom afterward is preserved — this effect
  // does NOT re-run on plain zoom changes.
  const isPhoneWeb = useResponsiveStore((s) => s.isPhoneWeb)
  useEffect(() => {
    if (!isPhoneWeb) return
    const id = requestAnimationFrame(() => fitToWindow())
    return () => cancelAnimationFrame(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPhoneWeb, plotW, plotH])
  // Scroll container that holds the (scaled) plot — used to compute fit-to-window.
  const scrollWrapRef = useRef<HTMLDivElement | null>(null)
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout>>()

  // Persist & restore scroll position.
  const saveScroll = useCallback(() => {
    const w = scrollWrapRef.current
    if (!w) return
    localStorage.setItem(PAGE_SCROLL_KEY(docId), JSON.stringify({ t: w.scrollTop, l: w.scrollLeft }))
  }, [docId])

  useEffect(() => {
    const w = scrollWrapRef.current
    if (!w) return
    // Restore saved scroll position on mount
    try {
      const s = JSON.parse(localStorage.getItem(PAGE_SCROLL_KEY(docId)) ?? '{}')
      if (s.t != null) w.scrollTop = s.t
      if (s.l != null) w.scrollLeft = s.l
    } catch {}
    const onScroll = () => {
      clearTimeout(scrollTimerRef.current)
      scrollTimerRef.current = setTimeout(saveScroll, 200)
    }
    w.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      w.removeEventListener('scroll', onScroll)
      clearTimeout(scrollTimerRef.current)
      saveScroll()
    }
  }, [docId, saveScroll])
  const fitToWindow = () => {
    const wrap = scrollWrapRef.current
    if (!wrap) return
    const cw = wrap.clientWidth - 16
    const ch = wrap.clientHeight - 16
    if (cw <= 0 || ch <= 0) return
    setZoom(Math.max(0.1, Math.min(5, Math.min(cw / plotW, ch / plotH))))
  }

  // Curve-fit dialog state
  const [fitOpen, setFitOpen] = useState(false)
  const [fitModel, setFitModel] = useState('linear')
  const [fitXId, setFitXId] = useState('')
  const [fitYId, setFitYId] = useState('')
  const [fitCustom, setFitCustom] = useState('')
  // Per-parameter controls for nonlinear / custom fits (fix value + bounds).
  const [paramCtl, setParamCtl] = useState<Record<string, ParamCtl>>({})
  const [customN, setCustomN] = useState(3)
  const updateCtl = (nm: string, patch: Partial<ParamCtl>) =>
    setParamCtl((s) => ({ ...s, [nm]: { ...EMPTY_CTL, ...s[nm], ...patch } }))
  // Reset per-parameter controls whenever the model changes.
  useEffect(() => { setParamCtl({}) }, [fitModel])
  const [fitBusy, setFitBusy] = useState(false)
  const [fitMsg, setFitMsg] = useState('')
  // Linear fit controls
  const [fitFixSlope, setFitFixSlope] = useState(false)
  const [fitFixSlopeVal, setFitFixSlopeVal] = useState('1')
  const [fitFixIntercept, setFitFixIntercept] = useState(false)
  const [fitFixInterceptVal, setFitFixInterceptVal] = useState('0')
  const [fitXMin, setFitXMin] = useState('')
  const [fitXMax, setFitXMax] = useState('')

  // Baseline creation dialog state — mirrors the Fit dialog flow: click the
  // baseline tool → configure model / anchors / range in a modal → create the
  // overlay with auto-detected anchors (no two-click canvas placement).
  const [baselineOpen, setBaselineOpen] = useState(false)
  const [blModel, setBlModel] = useState<BaselineModel>('linear')
  const [blPolyOrder, setBlPolyOrder] = useState(2)
  const [blAnchorCount, setBlAnchorCount] = useState(4)
  const [blXMin, setBlXMin] = useState('')
  const [blXMax, setBlXMax] = useState('')
  const [blSeriesId, setBlSeriesId] = useState('')
  const [blSubtract, setBlSubtract] = useState(false)

  // Derivative creation dialog state — picks a source series, the derivative
  // order (1st / 2nd), and an optional odd smoothing window. Mirrors the
  // baseline/fit flow: one toolbar click → configure → create overlay.
  const [derivOpen, setDerivOpen] = useState(false)
  const [derivSeriesId, setDerivSeriesId] = useState('')
  const [derivOrder, setDerivOrder] = useState<1 | 2>(1)
  const [derivSmooth, setDerivSmooth] = useState(0)
  const [derivColor, setDerivColor] = useState('#cc0000')

  // Tangent creation dialog state — picks a source series and the X position of
  // the tangent point, plus a line color. Mirrors the deriv/baseline/fit flow:
  // one toolbar click → configure → create overlay (no canvas placement).
  const [tangentPicking, setTangentPicking] = useState(false)
  const tangentPickingRef = useRef(false)
  tangentPickingRef.current = tangentPicking
  // Tangent "edit point" mode — when a tangent is selected, the user clicks a
  // point on a data series in the plot and that point becomes the new tangent
  // point (X + series), instead of typing the X in the inspector number field.
  const [tangentEditPicking, setTangentEditPicking] = useState(false)
  const tangentEditPickingRef = useRef(false)
  tangentEditPickingRef.current = tangentEditPicking

  // Magnifier mode — toggles the hidden toolbox dataZoom "select" feature so a
  // drag-rubber-band enlarges the selected rectangular region (independent X/Y
  // ranges). Mutually exclusive with the tangent-pick mode.
  const [magnifierMode, setMagnifierMode] = useState(false)
  const magnifierModeRef = useRef(false)
  magnifierModeRef.current = magnifierMode
  // Holds the rubber-band DOM overlay while the magnifier drag is in progress
  // (component-level so the toolbar toggle can clear it on exit).
  const magBandRef = useRef<HTMLDivElement | null>(null)

  // Outliner state
  const [layerVis, setLayerVis] = useState<Record<string, boolean>>({})
  const [layerLock, setLayerLock] = useState<Record<string, boolean>>({})
  const [activeLayer, setActiveLayer] = useState('')
  // Inline rename + drag-reorder transient state
  const [editId, setEditId] = useState('')
  const [editVal, setEditVal] = useState('')
  const dragKeyRef = useRef<string>('')

  // Seed from the doc's persisted plot config (preferred), else its binding
  // (set by the DataViewer Plot Console), else the first dataset. Seeded once;
  // later data edits must not reset the configuration.
  const seeded = useRef(false)
  // Console-bound extras (DataViewer Plot Console fields with no dedicated
  // GraphViewer editing UI yet): X error-bar column + per-Y label columns.
  // GraphViewer rebuilds PlotConfig from individual state on every edit — any
  // field not carried through state would be silently stripped — so these are
  // kept in a ref, seeded from plotConfig/binding and spread into both cfg
  // builders (currentPlotConfig + the render write-back).
  const bindingExtrasRef = useRef<{ xErrorCol?: string; labelCols?: Record<string, string> }>({})
  useEffect(() => {
    const pc = doc?.plotConfig
    // Re-seed local state only on mount, or when plotConfig changed from an
    // EXTERNAL source (Paste Style, undo/redo). Our own edits are written back
    // through the render effect below (which updates `lastWrittenPc`), so they
    // must NOT re-seed and clobber in-progress editing.
    if (seeded.current && pc === lastWrittenPc.current) return
    // Guard passed => this is a real external change (or the first seed).
    const seededJustNow = true
    if (pc && datasets[pc.datasetId]) {
      setDatasetId(pc.datasetId)
      setXId(pc.xCol)
      setYIds(pc.yCols)
      setChartType(pc.chartType)
      if (pc.dimension) setDimension(pc.dimension)
      if (pc.zCol) setZId(pc.zCol)
      if (pc.yAxisSide) setYAxisSide(pc.yAxisSide)
      if (pc.errorCols) setErrCols(pc.errorCols)
      setLabelColsUi(pc.labelCols ?? {})
      bindingExtrasRef.current = { xErrorCol: pc.xErrorCol, labelCols: pc.labelCols }
      setTitle(pc.title)
      setShowTitle(pc.showTitle ?? pc.title.trim() !== '')
      setXLabel(pc.xLabel)
      setYLabel(pc.yLabel)
      setXLabelRotate(pc.xLabelRotate != null ? String(pc.xLabelRotate) : '')
      setYLabelRotate(pc.yLabelRotate != null ? String(pc.yLabelRotate) : '')
      setZLabel(pc.zLabel ?? '')
      setLegend(pc.legend)
      setLegendVertical(pc.legendVertical ?? false)
      setGrid(pc.grid)
      // Per-axis grid flags default to the legacy single `grid` value when a
      // saved plot config doesn't carry them (older .ctt files).
      setGridX(pc.gridX ?? pc.grid)
      setGridY(pc.gridY ?? pc.grid)
      setTransparentExport(!!pc.transparent)
      setXLog(!!pc.xLog)
      setYLog(!!pc.yLog)
      setZLog(!!pc.zLog)
      if (Number.isFinite(pc.xMin)) setXMin(String(pc.xMin))
      if (Number.isFinite(pc.xMax)) setXMax(String(pc.xMax))
      if (Number.isFinite(pc.yMin)) setYMin(String(pc.yMin))
      if (Number.isFinite(pc.yMax)) setYMax(String(pc.yMax))
      if (Number.isFinite(pc.zMin)) setZMin(String(pc.zMin))
      if (Number.isFinite(pc.zMax)) setZMax(String(pc.zMax))
      if (pc.xBreak && Number.isFinite(pc.xBreak.from)) setXBreakFrom(String(pc.xBreak.from))
      if (pc.xBreak && Number.isFinite(pc.xBreak.to)) setXBreakTo(String(pc.xBreak.to))
      if (pc.yBreak && Number.isFinite(pc.yBreak.from)) setYBreakFrom(String(pc.yBreak.from))
      if (pc.yBreak && Number.isFinite(pc.yBreak.to)) setYBreakTo(String(pc.yBreak.to))
      if (Number.isFinite(pc.xTickAnchor)) setXTickAnchor(String(pc.xTickAnchor))
      if (Number.isFinite(pc.xTickStep)) setXTickStep(String(pc.xTickStep))
      if (Number.isFinite(pc.yTickAnchor)) setYTickAnchor(String(pc.yTickAnchor))
      if (Number.isFinite(pc.yTickStep)) setYTickStep(String(pc.yTickStep))
      // Independent right-Y axis settings.
      const ry = pc.yAxisR
      if (ry) {
        if (ry.label != null) setRyLabel(ry.label)
        setRyLog(!!ry.log)
        if (Number.isFinite(ry.min)) setRyMin(String(ry.min))
        if (Number.isFinite(ry.max)) setRyMax(String(ry.max))
        if (ry.break && Number.isFinite(ry.break.from)) setRyBreakFrom(String(ry.break.from))
        if (ry.break && Number.isFinite(ry.break.to)) setRyBreakTo(String(ry.break.to))
        if (Number.isFinite(ry.tickAnchor)) setRyTickAnchor(String(ry.tickAnchor))
        if (Number.isFinite(ry.tickStep)) setRyTickStep(String(ry.tickStep))
      }
      setFitOverlay(pc.fitOverlay ?? null)
      setFitOrder(pc.fitOrder != null ? pc.fitOrder : pc.fitOverlay ? pc.yCols.length : 0)
      if (pc.plotWidth) setPlotW(pc.plotWidth)
      if (pc.plotHeight) setPlotH(pc.plotHeight)
      if (pc.plotLeft) setPlotLeft(pc.plotLeft)
      if (pc.plotTop) setPlotTop(pc.plotTop)
      if (pc.plotAreaW) setPlotAreaW(pc.plotAreaW)
      if (pc.plotAreaH) setPlotAreaH(pc.plotAreaH)
      if (pc.legendLeft != null) setLegendLeft(pc.legendLeft)
      else setLegendLeft(null)
      if (pc.legendTop != null) setLegendTop(pc.legendTop)
      else setLegendTop(null)
      setLegendW(pc.legendW != null ? String(pc.legendW) : '')
      setLegendH(pc.legendH != null ? String(pc.legendH) : '')
      // Seed the layer visibility map from the saved plotConfig — the Outliner
      // eye toggles (series / fit / axis / legend) live there. Also migrate the
      // legacy `legend:false` flag into layerVis['legend'] (user #1359), so
      // legend visibility persists across reloads.
      setLayerVis({ ...(pc.layerVis || {}), ...(pc.legend === false ? { legend: false } : {}) })
      if (pc.seriesStyles) setSeriesStyles(pc.seriesStyles)
      if (pc.bar) setBar(pc.bar)
      if (pc.theme) setTheme(pc.theme)
      setShapes(pc.shapes ? pc.shapes.map((s) => ({ ...s })) : [])
      setBaselines(pc.baselines ? pc.baselines.map((b) => normalizeBaseline(b)) : [])
      setDerivs(pc.derivs ? pc.derivs.map((d) => ({ ...d })) : [])
      setTangents(pc.tangents ? pc.tangents.map((t) => ({ ...t })) : [])
      setSelectedShapeId(null)
      setSelectedBaselineId(null)
      setSelectedDerivId(null)
      setSelectedTangentId(null)
      setActiveTplId('')
    } else {
      const b = doc?.binding
      if (b && datasets[b.datasetId]) {
        setDatasetId(b.datasetId)
        setXId(b.xCol)
        setYIds(b.yCols)
        setChartType(b.chartType)
        if (b.dimension) setDimension(b.dimension)
        if (b.zCol) setZId(b.zCol)
        if (b.yAxisSide) setYAxisSide(b.yAxisSide)
        if (b.errorCols) setErrCols(b.errorCols)
        setLabelColsUi(b.labelCols ?? {})
        bindingExtrasRef.current = { xErrorCol: b.xErrorCol, labelCols: b.labelCols }
        const ryb = b.yAxisR
        if (ryb) {
          if (ryb.label != null) setRyLabel(ryb.label)
          setRyLog(!!ryb.log)
          if (Number.isFinite(ryb.min)) setRyMin(String(ryb.min))
          if (Number.isFinite(ryb.max)) setRyMax(String(ryb.max))
          if (ryb.break && Number.isFinite(ryb.break.from)) setRyBreakFrom(String(ryb.break.from))
          if (ryb.break && Number.isFinite(ryb.break.to)) setRyBreakTo(String(ryb.break.to))
          if (Number.isFinite(ryb.tickAnchor)) setRyTickAnchor(String(ryb.tickAnchor))
          if (Number.isFinite(ryb.tickStep)) setRyTickStep(String(ryb.tickStep))
        }
      } else if (datasetList.length) {
        bindingExtrasRef.current = {}
        const ds = datasetList[0]
        const nums = ds.columns.filter((c) => c.type === 'number')
        setDatasetId(ds.id)
        setXId(nums[0]?.id ?? ds.columns[0]?.id ?? '')
        setYIds(nums[1] ? [nums[1].id] : nums[0] ? [nums[0].id] : [])
      }
    }
    seeded.current = true
    lastWrittenPc.current = pc ?? null
    // Tell the render effect (which runs after this one in the same commit)
    // that the state it is about to observe came from the store, not from the
    // user editing — so it must not write it back.
    if (seededJustNow) externalReSeed.current = true
  }, [doc, datasets, datasetList])

  // Re-plot when the underlying dataset changes from the DataViewer.
  useEffect(() => {
    const handler = (e: { sheetId: string }) => {
      if (e.sheetId === datasetId) setBump((b) => b + 1)
    }
    eventBus.on('data:updated', handler)
    return () => eventBus.off('data:updated', handler)
  }, [datasetId])

  // Cmd/Ctrl+E → quick PNG export
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'e') {
        e.preventDefault()
        doExport('png')
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [exportDpi])

  // Init / dispose the chart instance.
  useEffect(() => {
    if (!ref.current) return
    // Use the SVG renderer for 2D charts so KaTeX-rasterized math images (which
    // sit as `graphic.image` overlays and inside legend `rich` blocks, often
    // rotated for axis names) render RELIABLY. The default canvas renderer
    // silently misplaces rotated images and shows legend rich blocks as raw
    // `{key}` text when the image fails to paint onto a 2D canvas context. 3D
    // requires echarts-gl which is canvas-only.
    const chart = echarts.init(ref.current, undefined, {
      renderer: dimension === '3d' ? 'canvas' : 'svg',
      devicePixelRatio: window.devicePixelRatio || 2,
    })
    chartRef.current = chart
    const onResize = () => chart.resize()
    window.addEventListener('resize', onResize)

    // Live coordinate read-out — same pill style as Canvas / Moleculer.
    // Listen on the DOM in capture phase so we fire before echarts/zrender
    // processes the event (zrender may stop propagation otherwise).
    const onCoordMove = (e: MouseEvent) => {
      const el = coordRef.current
      const dom = ref.current
      if (!el || !dom) return
      const rect = dom.getBoundingClientRect()
      const px = e.clientX - rect.left
      const py = e.clientY - rect.top
      try {
        const inside = (chart as any).containPixel?.('grid', [px, py]) ?? true
        if (inside) {
          const gp = chart.convertFromPixel({ xAxisIndex: 0, yAxisIndex: 0 }, [px, py]) as number[] | undefined
          if (gp && gp.length >= 2 && Number.isFinite(gp[0]) && Number.isFinite(gp[1])) {
            el.textContent = `X ${gp[0].toFixed(3)}  Y ${gp[1].toFixed(3)}`
            return
          }
        }
      } catch { /* convert may fail near edges or on 3D charts — show pixel coords */ }
      el.textContent = `X ${Math.round(px)}  Y ${Math.round(py)}`
    }
    const onCoordOut = () => {
      const el = coordRef.current
      if (el) el.textContent = 'X —  Y —'
    }

    const dom = ref.current!
    dom.addEventListener('mousemove', onCoordMove, true)
    dom.addEventListener('mouseleave', onCoordOut)
    // Ctrl/Cmd + wheel (or trackpad pinch, which also reports ctrlKey=true) →
    // zoom the chart PAGE via CSS scale. Listen on `window` in the capture phase
    // so it works anywhere over the GraphViewer main view (even on the grey
    // margin outside the plot), not just when the cursor is on the canvas.
    // We only intercept when the wheel target is inside the scroll wrapper; over
    // other panels (Outliner/Properties) the wheel scrolls those normally.
    const wrap = scrollWrapRef.current
    const onWheel = (e: WheelEvent) => {
      if (!wrap || !wrap.contains(e.target as Node)) return
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        e.stopPropagation()
        // Proportional, gentle zoom: smaller step so it isn't over-sensitive.
        const factor = Math.exp(-e.deltaY * 0.0015)
        setZoom((z) => Math.max(0.1, Math.min(5, Math.round(z * factor * 100) / 100)))
      }
    }
    window.addEventListener('wheel', onWheel, { capture: true, passive: false })

    // Magnifier (rubber-band) box-select → write the chosen data rectangle back
    // as the axis min/max so the range is *specified* (pinned), not just a zoom
    // window.
    //
    // We deliberately do NOT use ECharts' `brush` component/events. Across
    // versions the brushSelected/brushEnd payload shape (areas vs batch, whether
    // coordRange is populated) is undocumented and unreliable — that ambiguity is
    // exactly why the earlier brush-based attempts silently wrote nothing. Instead
    // we capture the drag ourselves via ZRender mouse events, draw the rubber band
    // with a plain DOM overlay, and convert the two corner pixels to data values
    // with `convertFromPixel`. This is fully deterministic and version-independent.
    const zr = chart.getZr()
    let magDragging = false
    let magStart: [number, number] | null = null
    let magLast: [number, number] = [0, 0]

    const magPixelOf = (e: any): [number, number] => {
      // Runtime VERIFIED: on the zrender event delivered to
      // zr.on('mouseup'/'mousedown'), `e.zrX/zrY` and `e.button` are UNDEFINED.
      // `e.offsetX/offsetY` ARE present and are chart-container-relative pixels,
      // which is exactly what convertFromPixel expects. So use offsetX/offsetY
      // as the primary source (zrX/zrY kept only as a secondary fallback).
      const x = typeof e?.offsetX === 'number' ? e.offsetX : (typeof e?.zrX === 'number' ? e.zrX : 0)
      const y = typeof e?.offsetY === 'number' ? e.offsetY : (typeof e?.zrY === 'number' ? e.zrY : 0)
      return [x, y]
    }
    const magEnsureBand = (): HTMLDivElement => {
      const root = chart.getDom()
      if (getComputedStyle(root).position === 'static') root.style.position = 'relative'
      if (!magBandRef.current) {
        const el = document.createElement('div')
        el.style.position = 'absolute'
        el.style.pointerEvents = 'none'
        el.style.zIndex = '20'
        el.style.border = '1px solid rgba(120,170,255,0.7)'
        el.style.background = 'rgba(120,170,255,0.15)'
        root.appendChild(el)
        magBandRef.current = el
      }
      return magBandRef.current
    }
    const magClearBand = () => {
      if (magBandRef.current) { magBandRef.current.remove(); magBandRef.current = null }
    }
    const magMoveBand = (s: [number, number], p: [number, number]) => {
      if (!magBandRef.current) return
      const x = Math.min(s[0], p[0])
      const y = Math.min(s[1], p[1])
      magBandRef.current.style.left = `${x}px`
      magBandRef.current.style.top = `${y}px`
      magBandRef.current.style.width = `${Math.abs(p[0] - s[0])}px`
      magBandRef.current.style.height = `${Math.abs(p[1] - s[1])}px`
    }

    // Convert the two corner pixels of a rubber-band box into the pinned axis
    // min/max and write them back to the document plotConfig.
    const applyMagRange = (s: [number, number], en: [number, number]) => {
      const inst = chart
      if (!inst || inst.isDisposed()) return
      let xr: [number, number] | null = null
      let yr: [number, number] | null = null
      try {
        const x0 = inst.convertFromPixel({ xAxisIndex: 0 }, s[0]) as number
        const x1 = inst.convertFromPixel({ xAxisIndex: 0 }, en[0]) as number
        if (Number.isFinite(x0) && Number.isFinite(x1)) xr = [Math.min(x0, x1), Math.max(x0, x1)]
        const y0 = inst.convertFromPixel({ yAxisIndex: 0 }, s[1]) as number
        const y1 = inst.convertFromPixel({ yAxisIndex: 0 }, en[1]) as number
        if (Number.isFinite(y0) && Number.isFinite(y1)) yr = [Math.min(y0, y1), Math.max(y0, y1)]
      } catch { /* not a cartesian axis we can read */ }
      if (!xr || !yr) return
      // Axis types via the PUBLIC getOption() API. The previous
      // `chart.getModel().getComponentsByType('xAxis')` call is NOT available on
      // this echarts instance (runtime: "m.getComponentsByType is not a function")
      // and threw before anything was written — that was the real "no zoom" bug.
      const opt = inst.getOption() as any
      const xAxesOpt = Array.isArray(opt.xAxis) ? opt.xAxis : (opt.xAxis ? [opt.xAxis] : [])
      const yAxesOpt = Array.isArray(opt.yAxis) ? opt.yAxis : (opt.yAxis ? [opt.yAxis] : [])
      if (!xAxesOpt.length || !yAxesOpt.length) return
      const xAxisType = xAxesOpt[0]?.type
      const yAxisType = yAxesOpt[0]?.type
      const patch: Record<string, unknown> = {}
      if (xAxisType === 'value') { patch.xMin = xr[0]; patch.xMax = xr[1] }
      if (yAxisType === 'value') { patch.yMin = yr[0]; patch.yMax = yr[1] }
      // Right Y axis (dual-axis charts): reuse the box's pixel-Y edges.
      if (yAxesOpt.length > 1 && yAxesOpt[1]?.type === 'value') {
        let rvals: [number, number] | null = null
        try {
          const ry0 = inst.convertFromPixel({ yAxisIndex: 1 }, s[1]) as number
          const ry1 = inst.convertFromPixel({ yAxisIndex: 1 }, en[1]) as number
          if (Number.isFinite(ry0) && Number.isFinite(ry1)) rvals = [Math.min(ry0, ry1), Math.max(ry0, ry1)]
        } catch { /* no right axis conversion */ }
        if (rvals) {
          const cur = useProjectStore.getState().docs[docIdRef.current]?.plotConfig as any
          const ryc = cur?.yAxisR
          patch.yAxisR = ryc ? { ...ryc, min: rvals[0], max: rvals[1] } : { min: rvals[0], max: rvals[1] }
        }
      }
      const id = docIdRef.current
      const cur = useProjectStore.getState().docs[id]?.plotConfig as any
      // Pin the axis range; reset the dataZoom window to the whole pinned range.
      useWorkspaceStore.getState().setViewport(id, { xStart: 0, xEnd: 100, yStart: 0, yEnd: 100, start: 0, end: 100 })
      useProjectStore.getState().setGraphPlot(id, { ...cur, ...patch })
    }

    const onMagDown = (e: any) => {
      if (!magnifierModeRef.current) return
      if (e && typeof e.button === 'number' && e.button !== 0) return
      magDragging = true
      magStart = magPixelOf(e)
      magLast = magStart
      const band = magEnsureBand()
      band.style.left = `${magStart[0]}px`
      band.style.top = `${magStart[1]}px`
      band.style.width = '0px'
      band.style.height = '0px'
    }
    const onMagMove = (e: any) => {
      if (!magDragging || !magStart) return
      magLast = magPixelOf(e)
      magMoveBand(magStart, magLast)
    }
    const onMagUp = (e: any) => {
      if (!magDragging || !magStart) return
      magDragging = false
      const end = magPixelOf(e)
      magClearBand()
      const s = magStart
      magStart = null
      // A near-zero box is a click, not a selection — ignore it.
      if (Math.abs(end[0] - s[0]) < 4 && Math.abs(end[1] - s[1]) < 4) return
      applyMagRange(s, end)
    }
    // Released outside the chart canvas: apply using the last over-canvas position.
    const onMagWinUp = () => {
      if (!magDragging || !magStart) return
      magDragging = false
      magClearBand()
      const s = magStart
      magStart = null
      applyMagRange(s, magLast)
    }

    const onDataZoom = (e?: any) => {
      try {
        const opt = chart.getOption() as any
        const vp: Record<string, unknown> = {}
        const dz = opt?.dataZoom
        // Read by stable id (see graphRender) so the toolbox magnifier feature's
        // auto-injected `select` dataZoom components don't shift the indices.
        const arr = Array.isArray(dz) ? dz : dz ? [dz] : []
        const xz = arr.find((d: any) => d && d.id === 'gv-x')
        const yz = arr.find((d: any) => d && d.id === 'gv-y')
        if (xz) {
          vp.xStart = xz.start
          vp.xEnd = xz.end
          vp.start = xz.start
          vp.end = xz.end
        }
        if (yz) {
          vp.yStart = yz.start
          vp.yEnd = yz.end
        }
        const geo = opt?.geo?.[0]
        if (geo?.center) vp.center = geo.center
        if (geo?.zoom != null) vp.geoZoom = geo.zoom
        useWorkspaceStore.getState().setViewport(docIdRef.current, vp)
      } catch { /* option not ready yet */ }
    }
    chart.on('datazoom', onDataZoom)
    // Self-contained magnifier: capture the drag via ZRender + a window mouseup.
    zr.on('mousedown', onMagDown)
    zr.on('mousemove', onMagMove)
    zr.on('mouseup', onMagUp)
    window.addEventListener('mouseup', onMagWinUp)

    // Canvas-aligned selection: clicking a data series or an axis in the plot
    // switches the right-hand properties panel to that object (mirrors Canvas
    // object selection). Series are identified via the `s:<yId>` id we stamp on
    // every ECharts series in graphRender; axes only emit click events once
    // `triggerEvent: true` is set on them (also in graphRender).
    const onPlotClick = (params: any) => {
      // While the magnifier is active a drag-select shouldn't also trigger
      // series/axis selection in the properties panel.
      if (magnifierModeRef.current) return
      // Tangent "pick" mode: the user clicked Add tangent, then clicks a point on
      // a data series in the plot — create the tangent there and leave pick mode.
      if (tangentPickingRef.current) {
        const sid = params?.seriesId
        const yId = typeof sid === 'string' && sid.startsWith('s:') ? sid.slice(2) : null
        const v = params?.value
        const xv = Array.isArray(v) ? v[0] : (typeof v === 'number' ? v : undefined)
        if (yId && yIdsRef.current.includes(yId) && Number.isFinite(xv)) {
          createTangentRef.current(yId, xv)
          setTangentPicking(false)
          tangentPickingRef.current = false
        }
        return
      }
      // Tangent "edit point" mode: a tangent is selected and the user clicked a
      // point on a data series — move that tangent's contact point to the clicked
      // (series, X). Leaving the point on the same series just re-anchors X;
      // clicking a different series also re-homes the tangent onto it.
      if (tangentEditPickingRef.current) {
        const sid = params?.seriesId
        const yId = typeof sid === 'string' && sid.startsWith('s:') ? sid.slice(2) : null
        const v = params?.value
        const xv = Array.isArray(v) ? v[0] : (typeof v === 'number' ? v : undefined)
        if (yId && yIdsRef.current.includes(yId) && Number.isFinite(xv) && selectedTangentIdRef.current) {
          editTangentPointRef.current(yId, xv)
          setTangentEditPicking(false)
          tangentEditPickingRef.current = false
        }
        return
      }
      const ct = params?.componentType
      if (ct === 'xAxis' || ct === 'yAxis') {
        setInspector('axis')
        setSelectedSeries(new Set())
        setActiveLayer('')
        setSelectedShapeId(null)
        setLegendSelected(false)
      } else if (ct === 'series') {
        const sid = params?.seriesId
        const yId = typeof sid === 'string' && sid.startsWith('s:') ? sid.slice(2) : null
        if (yId && yIdsRef.current.includes(yId)) {
          const k = `s:${yId}`
          setSelectedSeries(new Set([k]))
          setActiveLayer(k)
          setInspector('series')
          setSelectedShapeId(null)
          setLegendSelected(false)
        }
      } else {
        // Clicked inside the plot but on neither a series nor an axis (blank grid
        // area, legend, etc.). The shape overlay is pointer-transparent when idle
        // so these hits land here — drop the series selection so it doesn't stick.
        setSelectedSeries(new Set())
        setActiveLayer('')
      }
    }
    chart.on('click', onPlotClick)

    // Legend clicks (#1364): mirror the selected map so re-renders replay the
    // toggled state — and labelCols category entries genuinely hide their
    // points (build-time filtering in graphRender's legendSelected path).
    const onLegendSelectChanged = (p: { selected: Record<string, boolean> }) => {
      // #1367: capture axis extents BEFORE the first filtered rebuild (the
      // chart still shows the pre-toggle range at this point). Uses ECharts'
      // internal model — wrapped, degrades to unpinned behaviour if the
      // internals ever move. Released when every entry is visible again.
      try {
        const anyOff = Object.values(p.selected).some((v) => v === false)
        if (!anyOff) {
          axisPinRef.current = { x: null, y: [] }
        } else if (axisPinRef.current.x === null) {
          const ecModel = (chart as any).getModel()
          const xAx = ecModel.getComponent('xAxis', 0)
          const xExt = xAx?.axis?.scale?.getExtent?.() as [number, number] | undefined
          const yExts: [number, number][] = []
          for (let i = 0; i < 2; i++) {
            try {
              const yAx = ecModel.getComponent('yAxis', i)
              const e = yAx?.axis?.scale?.getExtent?.() as [number, number] | undefined
              if (e && Number.isFinite(e[0]) && Number.isFinite(e[1])) yExts.push([e[0], e[1]])
            } catch { /* no second y axis */ }
          }
          if (xExt && Number.isFinite(xExt[0]) && Number.isFinite(xExt[1])) {
            axisPinRef.current = { x: [xExt[0], xExt[1]], y: yExts }
          }
        }
      } catch { /* degrade gracefully */ }
      setLegendSel({ ...p.selected })
    }
    chart.on('legendselectchanged', onLegendSelectChanged)

    // Canvas-aligned deselection: clearing a selected series when the user clicks
    // anywhere in the plot that isn't a series/axis. We must listen in the CAPTURE
    // phase on the chart-area wrapper — ECharts calls stopPropagation() on the
    // canvas during the bubble phase, which would otherwise swallow a bubble-phase
    // handler (React's onPointerDown included). The capture-phase clear runs first;
    // ECharts' own `click` (onPlotClick) runs afterwards and re-selects the series
    // if one was actually hit, so a genuine series click still selects correctly.
    const areaEl = scrollWrapRef.current
    const onAreaDownCapture = (e: PointerEvent) => {
      if (e.button !== 0) return // left-button only
      if (pendingShapeRef.current) return // placing a shape — don't steal focus
      setSelectedSeries(new Set())
      setActiveLayer('')
    }
    if (areaEl) areaEl.addEventListener('pointerdown', onAreaDownCapture, true)

    return () => {
      window.removeEventListener('resize', onResize)
      dom.removeEventListener('mousemove', onCoordMove, true)
      dom.removeEventListener('mouseleave', onCoordOut)
      window.removeEventListener('wheel', onWheel, { capture: true, passive: false } as EventListenerOptions)
      chart.off('datazoom', onDataZoom)
      chart.off('click', onPlotClick)
      zr.off('mousedown', onMagDown)
      zr.off('mousemove', onMagMove)
      zr.off('mouseup', onMagUp)
      window.removeEventListener('mouseup', onMagWinUp)
      magClearBand()
      if (areaEl) areaEl.removeEventListener('pointerdown', onAreaDownCapture, true)
      chart.dispose()
      chartRef.current = null
    }
  }, [dimension])

  // Resize chart when output dimensions change – force DOM size + echarts resize
  useEffect(() => {
    const el = ref.current
    const chart = chartRef.current
    if (!el || !chart) return
    el.style.width = `${plotW}px`
    el.style.height = `${plotH}px`
    chart.resize()
  }, [plotW, plotH])

  // Snapshot the full plot config so a figure can be re-rendered from data.
  const currentPlotConfig = (): PlotConfig => ({
    datasetId: doc?.binding?.datasetId ?? datasetId,
    xCol: xId,
    yCols: yIds,
    chartType,
    dimension,
    zCol: (dimension === '3d' || chartType === 'heatmap') ? zId : undefined,
    yAxisSide,
    errorCols: errCols,
    ...bindingExtrasRef.current,
    // Panel-editable label (category) column (#1365) — overrides the ref-seeded
    // bindingExtras value.
    labelCols: Object.keys(labelColsUi).length > 0 ? labelColsUi : undefined,
    seriesStyles,
    title,
    showTitle,
    xLabel,
    yLabel,
    xLabelRotate: xLabelRotate.trim() ? Number(xLabelRotate) : undefined,
    yLabelRotate: yLabelRotate.trim() ? Number(yLabelRotate) : undefined,
    zLabel: (dimension === '3d') ? zLabel : undefined,
    legend,
    legendVertical,
    grid,
    gridX,
    gridY,
    layerVis,
    xLog,
    yLog,
      zLog: (dimension === '3d') ? zLog : undefined,
      bar: bar,
      xMin: xMin.trim() ? Number(xMin) : undefined,
      xMax: xMax.trim() ? Number(xMax) : undefined,
    yMin: yMin.trim() ? Number(yMin) : undefined,
    yMax: yMax.trim() ? Number(yMax) : undefined,
    zMin: zMin.trim() ? Number(zMin) : undefined,
    zMax: zMax.trim() ? Number(zMax) : undefined,
    xBreak: parseBreak(xBreakFrom, xBreakTo),
    yBreak: parseBreak(yBreakFrom, yBreakTo),
    xTickAnchor: xTickAnchor.trim() ? Number(xTickAnchor) : undefined,
    xTickStep: xTickStep.trim() ? Number(xTickStep) : undefined,
    yTickAnchor: yTickAnchor.trim() ? Number(yTickAnchor) : undefined,
    yTickStep: yTickStep.trim() ? Number(yTickStep) : undefined,
    yAxisR: buildRightAxisSettings({ label: ryLabel, log: ryLog, min: ryMin, max: ryMax, breakFrom: ryBreakFrom, breakTo: ryBreakTo, tickAnchor: ryTickAnchor, tickStep: ryTickStep }),
    fitOverlay,
    fitOrder: fitOverlay ? Math.max(0, Math.min(fitOrder, yIds.length)) : undefined,
    baselines: baselines.length ? baselines : undefined,
    derivs: derivs.length ? derivs : undefined,
    tangents: tangents.length ? tangents : undefined,
    plotWidth: plotW,
    plotHeight: plotH,
    plotLeft,
    plotTop,
    plotAreaW,
    plotAreaH,
    legendLeft: legendLeft ?? undefined,
    legendTop: legendTop ?? undefined,
    transparent: transparentExport,
    caption: dataset?.note ?? '',
    theme,
  })

  // Changing any theme parameter detaches the current template association, so the
  // dropdown falls back to showing "自定义". Selecting a template does NOT call this —
  // setActiveTplId is set directly in the dropdown handler after applying the template.
  const markCustom = () => setActiveTplId((p) => (p ? '' : p))
  const confirmSave = () => {
    const name = tplName.trim()
    if (!name) return
    saveTemplate(name, currentPlotConfig())
    setTplList(listTemplates())
    setActiveTplId(name)
    setTplName('')
    setSavingOpen(false)
  }

  const doExport = async (fmt: VectorFormat | 'canvas' | 'ppt' | 'articler', dpi = exportDpi) => {
   try {
    const chart = chartRef.current
    if (!chart) { notify('Generate the chart first'); return }
    const pc = currentPlotConfig()
    // Real on-screen chart size (CSS px) — used as the export canvas size so the
    // exported figure matches what the user sees in the viewer, instead of the
    // fixed `plotWidth/plotHeight` template defaults.
    const cw = chart.getWidth()
    const ch = chart.getHeight()
    const bg = transparentExport ? 'transparent' : '#ffffff'
    const base = `graph_${(doc?.name ?? datasetId).replace(/\s+/g, '_')}`
    if (fmt === 'ppt') {
      const png = dimension === '3d'
        ? chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: bg })
        : await renderGraphToPngDataURL(pc, dpi, bg, cw, ch, shapes)
      if (!png) { notify('Chart is empty'); return }
      await insertIntoPowerPoint(png)
      return
    }
    if (fmt === 'canvas') {
      // The image caption must NOT be baked into the canvas figure: on a canvas
      // the caption belongs to the document's "附加信息" (note) field, not to the
      // picture itself. So we render the figure from a caption-less copy of the
      // config and hand the text to the canvas via ExportMeta.note.
      const captionText = (dataset?.note ?? '').trim()
      const pcCanvas: PlotConfig = captionText ? { ...pc, caption: '' } : pc
      const captionNote = captionText || undefined
      // 2D charts have a true vector (SVG) form — export that so the figure
      // lands on the canvas as an EDITABLE vector group (like Sketcher/Flow),
      // at original size. 3D plots are WebGL-rendered and have no SVG vector
      // form, so they stay raster PNG (matching the file PNG/PDF export).
      // NOTE: the linkage payload keeps the ORIGINAL config object (`pc`) so the
      // canvas-side reference comparison (docs[graphId].plotConfig ===
      // object.graphMeta) stays meaningful — otherwise every unrelated store
      // change looks like a style change and redraws every linked figure.
      // The canvas strips the caption itself whenever it renders.
      if (dimension === '3d') {
        const png = chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: bg })
        if (!png) { notify('Chart is empty'); return }
        requestExport('graph', png, { sourceDocId: docId, sourceType: 'graph', linked: true, meta: pc, note: captionNote, data: chartDataText || undefined })
        return
      }
      const svgStr = await renderGraphToSVGString(pcCanvas, cw, ch, shapes)
      if (!svgStr) { notify('Chart is empty'); return }
      const patchedSvg = transparentExport
        ? svgStr
            .replace(/<rect[^>]*fill="#FFFFFF"[^>]*\/>/i, '')
            .replace(/<rect[^>]*fill="white"[^>]*\/>/i, '')
        : svgStr
      requestExport('graph', patchedSvg, { sourceDocId: docId, sourceType: 'graph', linked: true, meta: pc, note: captionNote, data: chartDataText || undefined })
      return
    }
    if (fmt === 'articler') {
      // Articles embed figures as markdown images; prefer the true vector SVG
      // form (same pipeline as the SVG file export — crisp at any zoom, the
      // DOCX export rasterises it later). 3D plots are WebGL-rendered and
      // have no SVG form, so they stay raster PNG.
      if (dimension === '3d') {
        const png = chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: bg })
        if (!png) { notify('Chart is empty'); return }
        void requestArticlerInsert(png, docId)
        return
      }
      const svgStr = await renderGraphToSVGString({ ...pc, caption: '' }, cw, ch, shapes)
      if (!svgStr) { notify('Chart is empty'); return }
      const patchedSvg = transparentExport
        ? svgStr
            .replace(/<rect[^>]*fill="#FFFFFF"[^>]*\/>/i, '')
            .replace(/<rect[^>]*fill="white"[^>]*\/>/i, '')
        : svgStr
      void requestArticlerInsert(patchedSvg, docId)
      return
    }
    if (dimension === '3d') {
      if (fmt === 'svg' || fmt === 'eps') {
        notify('The 3D plot is rendered with WebGL and has no SVG vector form; choose PNG or PDF'); return
      }
      const pr = Math.max(2, Math.round(dpi / 100))
      const png = await embedGraphPngDataUrl(
        chart.getDataURL({ type: 'png', pixelRatio: pr, backgroundColor: bg }),
        pc,
      )
      if (fmt === 'png') {
        const a = document.createElement('a')
        a.href = png; a.download = `${base}.png`; a.click()
      } else {
        void exportRasterToPdf(png, `${base}.pdf`, (b64) => embedGraphPdfBase64(b64, pc))
      }
      return
    }
    // 2D PNG / PDF: rebuild a fresh ECharts instance from the current plot
    // config (now including seriesStyles) so the exported raster matches the
    // on-screen styling. The SVG renderer + canvg/svg2pdf rasteriser silently
    // loses axis-label / title text on some platforms, so raster export keeps
    // it clean. SVG / EPS stay vector (exportVector).
    if (fmt === 'png' || fmt === 'pdf') {
      const pngRaw = await renderGraphToPngDataURL(pc, dpi, bg, cw, ch, shapes)
      if (!pngRaw) { notify('Chart is empty'); return }
      const png = await embedGraphPngDataUrl(pngRaw, pc)
      if (fmt === 'png') void saveBase64(png.split(',')[1], 'png', base)
      else void exportRasterToPdf(png, base, (b64) => embedGraphPdfBase64(b64, pc))
      return
    }
    const svgStr = await renderGraphToSVGString({ ...pc, caption: '' }, cw, ch, shapes)
    if (!svgStr) { notify('Cannot export 2D SVG'); return }
    const patchedSvg = transparentExport
      ? svgStr.replace(/<rect[^>]*fill="#FFFFFF"[^>]*\/>/i, '').replace(/<rect[^>]*fill="white"[^>]*\/>/i, '')
      : svgStr
    exportVector(await embedGraphSvg(patchedSvg, pc), base, fmt, { dpi })
   } catch (e) {
     console.error('Graph export failed', e)
     notify('Export failed')
   }
  }

  const runFit = async () => {
    const ds = useDatasetStore.getState().datasets[datasetId]
    if (!ds) { setFitMsg('No data sheet selected'); return }
    const xraw = ds.columns.find((c) => c.id === fitXId)?.values ?? []
    const yraw = ds.columns.find((c) => c.id === fitYId)?.values ?? []
    const yCol = ds.columns.find((c) => c.id === fitYId)
    const yName = yCol?.label || (yCol?.name ?? 'y')

    setFitBusy(true)
    setFitMsg(t('graph.fittingBusy'))
    try {
      let overlay: FitOverlay
      if (fitModel === 'linear') {
        // --- Local linear fit (supports fix-slope, fix-intercept, X-range) ---
        const fixS = fitFixSlope ? Number(fitFixSlopeVal) : undefined
        const fixI = fitFixIntercept ? Number(fitFixInterceptVal) : undefined
        const xmn = fitXMin.trim() ? Number(fitXMin) : undefined
        const xmx = fitXMax.trim() ? Number(fitXMax) : undefined
        const result = leastSquares(xraw.map(Number), yraw.map(Number), {
          fixSlope: Number.isFinite(fixS) ? fixS : undefined,
          fixIntercept: Number.isFinite(fixI) ? fixI : undefined,
          xMin: Number.isFinite(xmn) ? xmn : undefined,
          xMax: Number.isFinite(xmx) ? xmx : undefined,
        })
        if (!result) { setFitMsg('Not enough data (need ≥2 finite points)'); setFitBusy(false); return }
        const eq = `y = ${result.slope.toFixed(4)}x + ${result.intercept.toFixed(4)}`
        // Build dense X samples for the overlay line
        const dx: number[] = []
        xraw.filter((_, i) => {
          const x = Number(xraw[i])
          const y = Number(yraw[i])
          const inRange = Number.isFinite(x) && Number.isFinite(y) &&
            (xmn == null || x >= xmn) && (xmx == null || x <= xmx)
          if (inRange) dx.push(x)
          return inRange
        })
        const xSorted = dx.sort((a, b) => a - b)
        overlay = {
          id: `fit_${Date.now().toString(36)}`,
          model: 'linear',
          name: `${yName} ~ linear`,
          equation: eq,
          params: { slope: result.slope, intercept: result.intercept },
          errors: {},
          r2: result.r2,
          n: dx.length,
          x: xSorted,
          y: xSorted.map((xv) => result.slope * xv + result.intercept),
        }
        setFitMsg(`R² = ${result.r2.toFixed(4)} · ${eq}`)
      } else {
        // --- Nonlinear fit (Python sidecar, supports fix + bounds per param) ---
        const xv: number[] = []
        const yv: number[] = []
        for (let i = 0; i < xraw.length; i++) {
          const a = Number(xraw[i]), b = Number(yraw[i])
          if (Number.isFinite(a) && Number.isFinite(b)) { xv.push(a); yv.push(b) }
        }
        if (xv.length < 2) { setFitMsg('Not enough data (need ≥2 finite points)'); setFitBusy(false); return }

        const isCustom = fitModel === 'custom'
        const names: string[] = isCustom
          ? Array.from({ length: customN }, (_, i) => `p${i}`)
          : (FIT_MODELS[fitModel]?.params ?? [])

        // Build the fit payload (full-order p0 + fix + bounds). The construction
        // lives in buildFitPayload so it can be unit-tested independently of React.
        const payload: any = buildFitPayload({
          model: fitModel,
          names,
          x: xv,
          y: yv,
          paramCtl,
          isCustom,
          custom: fitCustom,
          customN,
        })

        const res = await fitCurveIpc(payload)
        overlay = {
          id: `fit_${Date.now().toString(36)}`,
          model: res.model,
          name: `${yName} ~ ${fitModel}`,
          equation: res.equation,
          params: res.params,
          errors: res.errors,
          fixedParams: res.fixedParams,
          r2: res.r2,
          n: res.n,
          x: res.x,
          y: res.y,
        }
        const fixedNote = res.fixedParams?.length ? ` · fixed: ${res.fixedParams.join(', ')}` : ''
        setFitMsg(`R² = ${res.r2.toFixed(4)} · ${res.equation}${fixedNote}`)
      }
      setFitOverlay(overlay)
      // A freshly created fit sits on top of the stack by default.
      setFitOrder(yIds.length)
    } catch (e: unknown) {
      setFitMsg('Fit failed: ' + ((e as Error)?.message ?? String(e)))
    } finally {
      setFitBusy(false)
    }
  }

  // Heuristic initial-guess filler: mirrors the sidecar's _default_p0 so the
  // user gets sensible starting values without hand-tuning each parameter.
  const guessP0 = () => {
    const ds = useDatasetStore.getState().datasets[datasetId]
    if (!ds) return
    const xs = (ds.columns.find((c) => c.id === fitXId)?.values ?? []).map(Number).filter(Number.isFinite)
    const ys = (ds.columns.find((c) => c.id === fitYId)?.values ?? []).map(Number).filter(Number.isFinite)
    if (xs.length < 2) { setFitMsg('Select valid X / Y columns before guessing initial values'); return }
    const xmin = Math.min(...xs), xmax = Math.max(...xs)
    const ymin = Math.min(...ys), ymax = Math.max(...ys)
    const g = heuristicGuesses(xmin, xmax, ymin, ymax)
    const names = fitModel === 'custom'
      ? Array.from({ length: customN }, (_, i) => `p${i}`)
      : (FIT_MODELS[fitModel]?.params ?? [])
    setParamCtl((s) => {
      const next: Record<string, ParamCtl> = { ...s }
      for (const nm of names) {
        if (next[nm]?.fixed) continue
        const v = g[nm] ?? 1
        const settled = Math.round(v * 1000) / 1000
        next[nm] = {
          value: String(settled),
          fixed: false,
          bnd: next[nm]?.bnd ?? false,
          lo: next[nm]?.lo ?? '',
          hi: next[nm]?.hi ?? '',
        }
      }
      return next
    })
    setFitMsg('Heuristic initial values filled in; adjustable.')
  }

  const dataset: Dataset | undefined = datasets[datasetId]

  // Read-only TSV preview of the underlying data bound to this chart, shown in
  // the "Extra Info" popover (in addition to the image caption).
  const chartDataText = useMemo(() => {
    if (!dataset) return ''
    // Only emit the columns actually plotted in the chart: the X axis plus the
    // currently-visible Y series, plus the Z column (3D / heatmap) and any error
    // columns. Series hidden via the eye toggle in the Outliner are excluded, so
    // the "chart data" matches what is drawn — not the whole linked data sheet.
    const visibleY = yIds.filter((id) => layerVis[`s:${id}`] !== false)
    const wanted: string[] = []
    const seen = new Set<string>()
    const pushId = (id?: string) => {
      if (id && !seen.has(id) && dataset.columns.some((c) => c.id === id)) {
        seen.add(id)
        wanted.push(id)
      }
    }
    pushId(xId)
    visibleY.forEach(pushId)
    if (dimension === '3d' || chartType === 'heatmap') pushId(zId)
    Object.values(errCols).forEach(pushId)
    const cols = wanted.map((id) => dataset.columns.find((c) => c.id === id)!).filter(Boolean)
    if (!cols.length) return ''
    // Three-band header, mirroring the DataViewer's Title / Unit / Label header
    // rows. A preview that carried only the title row looked like the unit and
    // label rows were missing entirely.
    const lines = [
      cols.map((c) => c.name).join('\t'),
      cols.map((c) => c.unit ?? '').join('\t'),
      cols.map((c) => c.label ?? '').join('\t'),
    ]
    // Respect the chosen X-axis range: the preview is documented as "matches
    // what is drawn", and rows outside [xMin, xMax] are not drawn. Only filter
    // VALUE X columns — for a CATEGORY X axis, xMin/xMax mean 1-based row
    // indices, not values.
    const xColObj = dataset.columns.find((c) => c.id === xId)
    const xIsValue = (xColObj?.type ?? 'number') === 'number'
    const xLoRaw = xIsValue && xMin.trim() ? Number(xMin) : NaN
    const xHiRaw = xIsValue && xMax.trim() ? Number(xMax) : NaN
    const xLo = Number.isFinite(xLoRaw) ? xLoRaw : undefined
    const xHi = Number.isFinite(xHiRaw) ? xHiRaw : undefined
    const xIdx = cols.findIndex((c) => c.id === xId)
    const rowCount = cols.reduce((m, c) => Math.max(m, c.values.length), 0)
    for (let r = 0; r < rowCount; r++) {
      if (xIdx >= 0 && (xLo !== undefined || xHi !== undefined)) {
        const xv = Number(cols[xIdx].values[r])
        if (!Number.isFinite(xv)) continue
        if (xLo !== undefined && xv < xLo) continue
        if (xHi !== undefined && xv > xHi) continue
      }
      lines.push(cols.map((c) => String(c.values[r] ?? '')).join('\t'))
    }
    return lines.join('\n')
  }, [dataset, xId, yIds, zId, errCols, dimension, chartType, layerVis, xMin, xMax])


  useEffect(() => {
    // Consume the external re-seed flag ONCE, at the top, before any early
    // return. Clearing it here (rather than next to the write-back below)
    // guarantees it can never leak into a later, unrelated run and silently
    // swallow a genuine user edit.
    const skipWriteBack = externalReSeed.current
    externalReSeed.current = false
    cancelAnimationFrame(renderRafRef.current)
    renderRafRef.current = requestAnimationFrame(async () => {
    const chart = chartRef.current
    if (!chart || !dataset) return
    // #1367 axis pin values (captured in the legendselectchanged handler).
    // Applied only while some legend entry is OFF and no axis break folds
    // the axes; user-set explicit ranges always win (checked in the cfg).
    const legendHasOff = Object.keys(legendSel).some((k) => legendSel[k] === false)
    const pinRaw = legendHasOff ? axisPinRef.current : null
    const pinOk = !!pinRaw && pinRaw.x !== null && !xBreakFrom.trim() && !xBreakTo.trim() && !yBreakFrom.trim() && !yBreakTo.trim()
    const pinX = pinOk ? pinRaw!.x! : null
    const pinY0 = pinOk && pinRaw!.y[0] ? pinRaw!.y[0] : null
    const pinY1 = pinOk && pinRaw!.y[1] ? pinRaw!.y[1] : null
    // On an external re-seed (Paste Style / undo / redo) the load effect has
    // just re-seeded local state, but those setState calls may not have flushed
    // in THIS commit yet. Render directly from the store's plotConfig so the
    // pasted style appears immediately. The write-back is skipped in that case
    // (local state could be stale) — the re-seed will trigger a second render
    // that draws from local state and writes back normally.
    const storePc = useProjectStore.getState().docs[docId]?.plotConfig
    const plotConfig: PlotConfig = skipWriteBack && storePc
      ? (storePc as PlotConfig)
      : {
      datasetId,
      xCol: xId,
      yCols: yIds,
      chartType,
      dimension,
      zCol: (dimension === '3d' || chartType === 'heatmap') ? zId : undefined,
      yAxisSide,
      errorCols: errCols,
      ...bindingExtrasRef.current,
      // Panel-editable label (category) column (#1365) — overrides the
      // ref-seeded bindingExtras value.
      labelCols: Object.keys(labelColsUi).length > 0 ? labelColsUi : undefined,
      seriesStyles,
      title,
      xLabel,
      yLabel,
      xLabelRotate: xLabelRotate.trim() ? Number(xLabelRotate) : undefined,
      yLabelRotate: yLabelRotate.trim() ? Number(yLabelRotate) : undefined,
      zLabel: (dimension === '3d') ? zLabel : undefined,
      legend,
      legendVertical,
      // Legend-click replay + category point filtering (#1364).
      legendSelected: Object.keys(legendSel).length > 0 ? legendSel : undefined,
      grid,
      gridX,
      gridY,
      layerVis,
      bar: bar,
      xLog,
      yLog,
      zLog: (dimension === '3d') ? zLog : undefined,
      // #1367 axis pin: while legend entries are toggled OFF, the axes hold
      // the extent captured before the first toggle (see legendselectchanged)
      // — hiding categories must not rescale the view. User-set explicit
      // ranges always win; skipped when a break folds the axes.
      xMin: xMin.trim() ? Number(xMin) : (pinX ? pinX[0] : undefined),
      xMax: xMax.trim() ? Number(xMax) : (pinX ? pinX[1] : undefined),
      yMin: yMin.trim() ? Number(yMin) : (pinY0 ? pinY0[0] : undefined),
      yMax: yMax.trim() ? Number(yMax) : (pinY0 ? pinY0[1] : undefined),
      zMin: zMin.trim() ? Number(zMin) : undefined,
      zMax: zMax.trim() ? Number(zMax) : undefined,
      xBreak: parseBreak(xBreakFrom, xBreakTo),
      yBreak: parseBreak(yBreakFrom, yBreakTo),
      xTickAnchor: xTickAnchor.trim() ? Number(xTickAnchor) : undefined,
      xTickStep: xTickStep.trim() ? Number(xTickStep) : undefined,
      yTickAnchor: yTickAnchor.trim() ? Number(yTickAnchor) : undefined,
      yTickStep: yTickStep.trim() ? Number(yTickStep) : undefined,
      // Right-Y axis pin (#1367): same legend-toggle freeze as the left axis.
      // Strings kept verbatim — buildRightAxisSettings parses them itself.
      yAxisR: buildRightAxisSettings({ label: ryLabel, log: ryLog, min: ryMin.trim() ? ryMin : (pinY1 ? pinY1[0] : undefined), max: ryMax.trim() ? ryMax : (pinY1 ? pinY1[1] : undefined), breakFrom: ryBreakFrom, breakTo: ryBreakTo, tickAnchor: ryTickAnchor, tickStep: ryTickStep }),
      fitOverlay,
      plotWidth: plotW,
      plotHeight: plotH,
      plotLeft,
      plotTop,
      plotAreaW,
      plotAreaH,
      legendLeft: legendLeft ?? undefined,
      legendTop: legendTop ?? undefined,
      legendW: legendW.trim() ? Number(legendW) : undefined,
      legendH: legendH.trim() ? Number(legendH) : undefined,
      transparent: transparentExport,
      theme,
      shapes,
      baselines: baselines.length ? baselines : undefined,
      derivs: derivs.length ? derivs : undefined,
      tangents: tangents.length ? tangents : undefined,
    }
    const dim = plotConfig.dimension
    const initial = initialRenderRef.current
    // Merge multi-sheet data
    const mergedDs = plotConfig.seriesDatasets
      ? mergeMultiSheet(dataset, plotConfig, useDatasetStore.getState().datasets)
      : dataset
    const option = await buildGraphOption(mergedDs, plotConfig)
    if (!chart || chart.isDisposed()) return
    chart.setOption(option, dim === '3d' ? {} : { notMerge: true })
    // Overlay rasterized math images for any LaTeX legend entries at their
    // legend-item positions. Must run AFTER setOption (legend layout known)
    // and uses renderer-independent `graphic.image` (the rich-text
    // `backgroundColor.image` trick is broken in both renderers).
    if (dim !== '3d') {
      await placeLegendLatexImages(chart, option)
      if (Array.isArray((option as any).graphic) && (option as any).graphic.length) {
        chart.setOption({ graphic: (option as any).graphic }, { lazyUpdate: false })
      }
    }
    // Restore the persisted zoom/pan for this doc (saved on every dataZoom).
    // X and Y are stored as independent percentage ranges (xStart/xEnd,
    // yStart/yEnd) because the magnifier drives two separate dataZoom
    // components; the legacy single start/end is honoured as a fallback.
    const savedVP = useWorkspaceStore.getState().viewports[docId] as
      | {
          start?: number
          end?: number
          xStart?: number
          xEnd?: number
          yStart?: number
          yEnd?: number
          center?: number[]
          geoZoom?: number
        }
      | undefined
    if (savedVP && dim !== '3d') {
      const xOk = savedVP.xStart != null && savedVP.xEnd != null
      const yOk = savedVP.yStart != null && savedVP.yEnd != null
      if (xOk && yOk) {
        chart.dispatchAction({ type: 'dataZoom', dataZoomId: 'gv-x', start: savedVP.xStart, end: savedVP.xEnd })
        chart.dispatchAction({ type: 'dataZoom', dataZoomId: 'gv-y', start: savedVP.yStart, end: savedVP.yEnd })
      } else if (savedVP.start != null && savedVP.end != null) {
        // Legacy single-range viewport: apply to both axes.
        chart.dispatchAction({ type: 'dataZoom', start: savedVP.start, end: savedVP.end })
      }
      if (savedVP.center || savedVP.geoZoom != null) {
        try {
          chart.setOption({ geo: [{ center: savedVP.center, zoom: savedVP.geoZoom }] })
        } catch { /* not a geo/map chart */ }
      }
      // Keep the magnifier cursor + disabled inside dataZoom if the mode is
      // still active (setOption can reset interaction state).
      if (magnifierModeRef.current) {
        const dom = chart.getDom()
        dom.style.cursor = 'crosshair'
        chart.setOption(
          { dataZoom: [ { id: 'gv-x', disabled: true }, { id: 'gv-y', disabled: true } ] },
          { lazyUpdate: true },
        )
      }
    }
    if (initial) initialRenderRef.current = false
    // Only write back on a genuine local edit. On an external re-seed we keep
    // the store's plotConfig untouched (it already holds the pasted style); the
    // subsequent local-state-triggered render will write back if anything moved.
    if (!skipWriteBack) {
      useProjectStore.getState().setGraphPlot(docId, plotConfig)
    }
    lastWrittenPc.current = plotConfig
    // Re-measure the legend bounding box for the select/drag overlay (#1353).
    setLegendRenderTick((t) => t + 1)
    })
    return () => cancelAnimationFrame(renderRafRef.current)
  }, [dataset, xId, yIds, chartType, dimension, zId, title, xLabel, yLabel, xLabelRotate, yLabelRotate, zLabel, legend, legendVertical, grid, gridX, gridY, layerVis, bump, xLog, yLog, zLog, xMin, xMax, yMin, yMax, zMin, zMax, xBreakFrom, xBreakTo, yBreakFrom, yBreakTo, xTickAnchor, xTickStep, yTickAnchor, yTickStep, ryLabel, ryLog, ryMin, ryMax, ryBreakFrom, ryBreakTo, ryTickAnchor, ryTickStep, fitOverlay, fitOrder, seriesStyles, yAxisSide, errCols, docId, plotW, plotH, plotLeft, plotTop, plotAreaW, plotAreaH, legendLeft, legendTop, legendW, legendH, legendSel, labelColsUi, transparentExport, bar, baselines, derivs, tangents, theme])

  const seriesLayers: LayerRow[] = yIds.map((yId) => {
    const col = dataset?.columns.find((c) => c.id === yId)
    return {
      key: `s:${yId}`,
      name: col?.label || (col?.name ?? yId),
      kind: 'series' as const,
      hidden: layerVis[`s:${yId}`] === false,
      locked: !!layerLock[`s:${yId}`],
    }
  })
  // Unified layer list (top-of-stack first, like a Photoshop palette). The
  // annotation SHAPES sit on top (they are an SVG overlay above the ECharts
  // canvas), then the data series + the fit overlay (spliced in at its
  // configured stack position), and finally the AXIS SYSTEM at the very bottom.
  // Every entry is the SAME kind of layer — the Outliner manages them uniformly
  // (select / show-hide / lock / reorder / delete), which is the whole point of
  // a single palette: you can't manage layers you've split into three groups.
  // Shapes are listed FRONTMOST-FIRST: the canvas overlay paints `shapes` in
  // array order (the LAST element is the top of the stack / frontmost), so we
  // reverse here so the newest, top-of-canvas shape is row 0 — matching the
  // "栈顶在上" (top-of-stack first) palette convention. reorderLayers' `sh:`
  // branch operates on real array indices via findIndex+splice, so the
  // relative above/below placement stays correct under this display reversal.
  const shapesLayers: LayerRow[] = shapes.slice().reverse().map((s) => ({
    key: `sh:${s.id}`,
    name: s.type === 'text' && s.text ? s.text : t(`graph.shape.${s.type}` as const),
    kind: 'shape' as const,
    shapeType: s.type,
    hidden: s.visible === false,
    locked: !!s.locked,
  }))
  const orderKeys = buildLayerOrder(yIds, fitOrder, !!fitOverlay)
  const seriesFitLayers: LayerRow[] = orderKeys.map((k) =>
    k === 'fitnl'
      ? { key: 'fitnl', name: fitOverlay?.name ?? 'Fit', kind: 'fit' as const, hidden: layerVis['fitnl'] === false, locked: !!layerLock['fitnl'] }
      : seriesLayers.find((s) => s.key === k)!,
  )
  const axisLayer: LayerRow = {
    key: 'axis',
    name: t('graph.axisSystem'),
    kind: 'axis',
    hidden: layerVis['axis'] === false,
    locked: !!layerLock['axis'],
  }
  // The LEGEND is its own object in the palette (user #1359): independent of
  // the axis system, visibility toggles via the layerVis map (same storage the
  // eye button writes), and it CANNOT be deleted or reordered — the row
  // mirrors the axis row's fixed-column treatment.
  const legendLayer: LayerRow = {
    key: 'legend',
    name: t('graph.legend'),
    kind: 'legend',
    hidden: layerVis['legend'] === false,
    locked: false,
  }
  // Spectral baseline overlays. Like shapes they are frontmost-first (last
  // array element = top of stack), so reverse the stored order for the palette.
  const baselinesLayers: LayerRow[] = baselines.slice().reverse().map((b) => ({
    key: `b:${b.id}`,
    name: `Baseline ${b.seriesId}`,
    kind: 'baseline' as const,
    hidden: b.visible === false,
    locked: !!b.locked,
  }))
  // Derivative overlays — also frontmost-first (last array element = top of
  // stack), so reverse the stored order for the palette, like baselines.
  const derivsLayers: LayerRow[] = derivs.slice().reverse().map((d) => ({
    key: `d:${d.id}`,
    name: `d${d.order}/dx ${d.seriesId}`,
    kind: 'deriv' as const,
    hidden: d.visible === false,
    locked: !!d.locked,
  }))
  // Tangent overlays — also frontmost-first (last array element = top of
  // stack), so reverse the stored order for the palette, like baselines/derivs.
  const tangentsLayers: LayerRow[] = tangents.slice().reverse().map((t) => ({
    key: `t:${t.id}`,
    name: `Tangent ${t.seriesId} @ x=${Number.isFinite(t.x) ? t.x.toFixed(2) : '?'}`,
    kind: 'tangent' as const,
    hidden: t.visible === false,
    locked: !!t.locked,
  }))
  const allLayers: LayerRow[] = [...shapesLayers, ...baselinesLayers, ...derivsLayers, ...tangentsLayers, ...seriesFitLayers, legendLayer, axisLayer]

  // Shape-layer visibility / lock are stored on the shape object itself (so they
  // persist with plotConfig.shapes), not in the layerVis/layerLock maps.
  const toggleShapeVis = (id: string) =>
    commitShapes(shapes.map((s) => (s.id === id ? { ...s, visible: s.visible === false } : s)))
  const toggleShapeLock = (id: string) =>
    commitShapes(shapes.map((s) => (s.id === id ? { ...s, locked: !s.locked } : s)))
  // Baseline visibility / lock also live on the overlay object (like shapes),
  // so toggling them mutates the baseline and re-commits to the plotConfig.
  const toggleBaselineVis = (id: string) =>
    commitBaselines(baselines.map((b) => (b.id === id ? { ...b, visible: b.visible === false } : b)))
  const toggleBaselineLock = (id: string) =>
    commitBaselines(baselines.map((b) => (b.id === id ? { ...b, locked: !b.locked } : b)))
  // Derivative visibility / lock live on the overlay object (like shapes /
  // baselines), so toggling them mutates the overlay and re-commits to plotConfig.
  const toggleDerivVis = (id: string) =>
    commitDerivs(derivs.map((d) => (d.id === id ? { ...d, visible: d.visible === false } : d)))
  const toggleDerivLock = (id: string) =>
    commitDerivs(derivs.map((d) => (d.id === id ? { ...d, locked: !d.locked } : d)))
  // Tangent visibility / lock live on the overlay object (like derivs / baselines).
  const toggleTangentVis = (id: string) =>
    commitTangents(tangents.map((t) => (t.id === id ? { ...t, visible: t.visible === false } : t)))
  const toggleTangentLock = (id: string) =>
    commitTangents(tangents.map((t) => (t.id === id ? { ...t, locked: !t.locked } : t)))
  const toggleVis = (key: string) => {
    if (key.startsWith('sh:')) return toggleShapeVis(key.slice(3))
    if (key.startsWith('b:')) return toggleBaselineVis(key.slice(2))
    if (key.startsWith('d:')) return toggleDerivVis(key.slice(2))
    if (key.startsWith('t:')) return toggleTangentVis(key.slice(2))
    setLayerVis((v) => ({ ...v, [key]: v[key] === false }))
  }
  const toggleLock = (key: string) => {
    if (key.startsWith('sh:')) return toggleShapeLock(key.slice(3))
    if (key.startsWith('b:')) return toggleBaselineLock(key.slice(2))
    if (key.startsWith('d:')) return toggleDerivLock(key.slice(2))
    if (key.startsWith('t:')) return toggleTangentLock(key.slice(2))
    setLayerLock((v) => ({ ...v, [key]: !v[key] }))
  }
  // Reorder a layer to another layer's position in the unified palette
  // (top-of-stack first). Shapes reorder among themselves; series + the fit
  // overlay reorder together via buildLayerOrder so they stay in sync
  // (see src/lib/layerOrder.ts). The axis row is the fixed bottom and never
  // draggable (its handlers are disabled), so it is excluded here.
  const reorderLayers = (fromKey: string, toKey: string) => {
    if (!fromKey || fromKey === toKey) return
    if (fromKey.startsWith('sh:') && toKey.startsWith('sh:')) {
      const fromId = fromKey.slice(3)
      const toId = toKey.slice(3)
      const fi = shapes.findIndex((s) => s.id === fromId)
      const ti = shapes.findIndex((s) => s.id === toId)
      if (fi < 0 || ti < 0) return
      const next = [...shapes]
      const [moved] = next.splice(fi, 1)
      next.splice(ti, 0, moved)
      commitShapes(next)
      return
    }
    if (fromKey.startsWith('sh:') || toKey.startsWith('sh:') || toKey === 'axis' || toKey === 'legend' || fromKey === 'legend') return
    const order = buildLayerOrder(yIds, fitOrder, !!fitOverlay)
    const from = order.indexOf(fromKey)
    const to = order.indexOf(toKey)
    if (from < 0 || to < 0) return
    const next = [...order]
    next.splice(from, 1)
    next.splice(to, 0, fromKey)
    const ny = next.filter((k) => k.startsWith('s:')).map((k) => k.slice(2))
    const fitIdx = next.indexOf('fitnl')
    setYIds(ny)
    if (fitOverlay) setFitOrder(Math.max(0, Math.min(fitIdx, ny.length)))
  }
  const renameLayer = (key: string, value: string) => {
    const name = value.trim()
    if (key.startsWith('s:')) {
      setSeriesStyle(key.slice(2), { name: name || undefined })
    } else if (key === 'fit' || key === 'fitnl') {
      if (fitOverlay) setFitOverlay({ ...fitOverlay, name: name || 'Fit' })
    }
    // Shapes & the axis system derive their names from content/type, so they
    // are not explicitly renamed from the palette.
    setEditId('')
    setEditVal('')
  }
  // Double-clicking a series/fit layer name jumps the workspace to the
  // DataViewer of the bound source dataset (every series shares that dataset).
  const jumpToSource = (layerKey: string) => {
    const dsId = doc?.binding?.datasetId ?? datasetId
    if (!dsId) return
    const srcDoc = useProjectStore.getState().docs[dsId]
    if (srcDoc) useWorkspaceStore.getState().openDoc(srcDoc)
  }
  const setErrCol = (id: string, errId: string) =>
    setErrCols((e) => ({ ...e, [id]: errId }))
  const setSeriesStyle = (yId: string, patch: Partial<SeriesStyle>) =>
    setSeriesStyles((s) => ({ ...s, [yId]: { ...s[yId], ...patch } }))
  const setBarOpt = (patch: Partial<BarOptions>) =>
    setBar((b) => ({ ...b, ...patch }))
  const removeLayer = (key: string) => {
    if (key.startsWith('sh:')) { removeShape(key.slice(3)); return }
    if (key.startsWith('b:')) { removeBaseline(key.slice(2)); return }
    if (key.startsWith('d:')) { removeDeriv(key.slice(2)); return }
    if (key.startsWith('t:')) { removeTangent(key.slice(2)); return }
    if (key === 'fit' || key === 'fitnl') { setFitOverlay(null); return }
    if (!key.startsWith('s:')) return
    const yId = key.slice(2)
    const idx = yIds.indexOf(yId)
    setYIds((prev) => prev.filter((id) => id !== yId))
    // If the removed series was below the fit, the fit drops one position.
    if (idx >= 0 && idx < fitOrder) setFitOrder((f) => Math.max(0, f - 1))
  }

  const chartLabels: Record<string, string> = {
    scatter: t('chart.scatter'), line: t('chart.line'), 'scatter-line': t('chart.scatterLine'),
    step: t('chart.step'), bar: t('chart.bar'), area: t('chart.area'),
    'stacked-bar': t('chart.stackedBar'), 'grouped-bar': t('chart.groupedBar'), 'stacked-area': t('chart.stackedArea'),
    histogram: t('chart.histogram'), errorbar: t('chart.errorBar'), box: t('chart.box'), 'bar-cat': t('chart.barCat'),
    pie: t('chart.pie'), funnel: t('chart.funnel'), bubble: t('chart.bubble'), radar: t('chart.radar'),
    scatter3d: t('chart.scatter3d'), surface: t('chart.surface'), heatmap: t('chart.heatmap'),
  }
  const chartOpts: { value: string; label: string; group: string }[] = [
    ...['scatter', 'line', 'scatter-line', 'step', 'bar', 'area'].map((v) => ({ value: v, label: chartLabels[v], group: t('chart.group.basic') })),
    ...['stacked-bar', 'grouped-bar', 'stacked-area'].map((v) => ({ value: v, label: chartLabels[v], group: t('chart.group.stacked') })),
    ...['histogram', 'errorbar', 'box', 'bar-cat'].map((v) => ({ value: v, label: chartLabels[v], group: t('chart.group.distribution') })),
    ...['pie', 'funnel', 'radar'].map((v) => ({ value: v, label: chartLabels[v], group: t('chart.group.composition') })),
    ...['bubble'].map((v) => ({ value: v, label: chartLabels[v], group: t('chart.group.relations') })),
    ...['scatter3d', 'surface', 'heatmap'].map((v) => ({ value: v, label: chartLabels[v], group: t('chart.group.threeD') })),
  ]

  const toolbar: ReactNode = (
    <>
      <span className="module-label">GraphViewer</span>
      <label style={{ fontSize: 12 }}>{t('graph.type')}</label>
      <GvSelect
        value={chartType}
        options={chartOpts}
        minWidth={150}
        title={t('graph.type')}
        onChange={(v) => {
          const tt = v as ChartType
          setChartType(tt)
          if (CHART_3D.includes(tt as any)) {
            setDimension('3d')
            // Auto-select a Z column if none is set
            if (!zId) {
              const nums = (dataset?.columns ?? []).filter((c) => c.type === 'number')
              const zCol = nums.find((c) => c.id !== xId && !yIds.includes(c.id))
              if (zCol) setZId(zCol.id)
            }
          } else if (CHART_2D.includes(tt as any)) setDimension('2d')
        }}
      />
      <div className="fill" />
      <button
        type="button"
        className={`icon-btn${transparentExport ? ' active' : ''}`}
        onClick={() => setTransparentExport((v) => !v)}
        title={transparentExport ? t('graph.bgTransparent') : t('graph.bgWhite')}
        aria-label={transparentExport ? t('graph.bgTransparent') : t('graph.bgWhite')}
      >
        <Square size={16} />
      </button>
      <span style={{ opacity: 0.4 }}>|</span>
      <GvSelect
        value={String(exportDpi)}
        options={[
          { value: '150', label: '150' },
          { value: '300', label: '300' },
          { value: '600', label: '600' },
        ]}
        minWidth={64}
        title={t('graph.dpi')}
        onChange={(v) => setExportDpi(Number(v))}
      />
      <ExportButton
        title={t('graph.export')}
        items={[
          { key: 'png', label: 'PNG' },
          ...(IS_WEB_BUILD ? [] : [{ key: 'svg', label: 'SVG' }]),
          { key: 'pdf', label: 'PDF' },
          ...(IS_WEB_BUILD ? [] : [{ key: 'eps', label: 'EPS' }]),
          ...(IS_WEB_BUILD ? [] : [{ key: 'tiff', label: 'TIFF' }]),
          { key: 'ppt', label: '→ PPT' },
          { key: 'canvas', label: '→ Canvas' },
          { key: 'articler', label: '→ Articler' },
        ]}
        onSelect={(k) => doExport(k as any, exportDpi)}
      />
    </>
  )

  // Shape menu entries (icon + i18n key), mirroring the Canvas viewer's
  // core geometry + text set. Declared before `toolbox` (which uses it).
  const SHAPE_ITEMS: Array<{ type: GvShapeType; icon: typeof Square; labelKey: string }> = [
    { type: 'rect', icon: Square, labelKey: 'graph.shape.rect' },
    { type: 'ellipse', icon: Circle, labelKey: 'graph.shape.ellipse' },
    { type: 'arrow', icon: ArrowRight, labelKey: 'graph.shape.arrow' },
    { type: 'line', icon: Minus, labelKey: 'graph.shape.line' },
    { type: 'text', icon: Type, labelKey: 'graph.shape.text' },
  ]

  // "添加图形 ▸" right-click submenu (gap #1). Reuses the shared `.ctx-item-wrap`
  // / `.ctx-submenu` / `.ctx-chevron` CSS already used by the Project Explorer.
  // Picking an entry arms placement mode on the chart (same as the toolbar flyout).
  const renderAddShapeSubmenu = () => (
    <div
      className="ctx-item-wrap"
      onMouseEnter={() => setAddSubmenuOpen(true)}
      onMouseLeave={() => setAddSubmenuOpen(false)}
    >
      <button className="ctx-item" onClick={() => setAddSubmenuOpen((o) => !o)}>
        <span className="ctx-label">{t('graph.addShape')}</span>
        <span className="ctx-trail">
          <span className="ctx-chevron"><ChevronRight size={12} /></span>
        </span>
      </button>
      {addSubmenuOpen && (
        <div className="ctx-submenu">
          {SHAPE_ITEMS.map((it) => (
            <button
              key={it.type}
              className="ctx-item"
              onClick={() => {
                setGvCtx(null)
                setAddSubmenuOpen(false)
                setPendingShape(it.type)
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <it.icon size={16} />
                <span>{t(it.labelKey)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )

  // Anchor element for the Add-shape flyout (PortalFlyout pins to its right).
  const shapesBtnRef = useRef<HTMLDivElement>(null)

  const toolbox: ReactNode = (
    <>
      <ToolButton
        icon={<RotateCcw size={18} />}
        title={t('graph.resetZoom')}
        onClick={() => {
          const chart = chartRef.current
          if (chart) chart.dispatchAction({ type: 'restore' })
        }}
      />
      <ToolButton
        icon={<Maximize2 size={18} />}
        title={t('graph.fitToData')}
        onClick={() => {
          // Reset manual axis extents so echarts auto-scales to the data.
          setXMin('')
          setXMax('')
          setYMin('')
          setYMax('')
          setZMin('')
          setZMax('')
          // Reset the data zoom slider as well.
          const chart = chartRef.current
          if (chart) {
            chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 })
          }
        }}
      />
      {/* Add shape — opens a popover mirroring the Canvas viewer's core
          geometry + text set. Picking an item arms placement mode; the next
          click on the chart drops the shape (see ShapeOverlay). */}
      <div ref={shapesBtnRef} style={{ position: 'relative' }}>
        <ToolButton
          icon={<Shapes size={18} />}
          title={t('graph.addShape')}
          active={addMenuOpen || !!pendingShape}
          flyout
          onClick={() => {
            setAddMenuAnchor(shapesBtnRef.current)
            setAddMenuOpen((o) => !o)
            setPendingShape(null)
          }}
          onContextMenu={(e) => {
            e.preventDefault()
            setAddMenuAnchor(shapesBtnRef.current)
            setAddMenuOpen(true)
          }}
        />
        {addMenuOpen && (
          <PortalFlyout
            open={addMenuOpen}
            mode={addMenuAnchor ? 'anchor-right' : 'cursor'}
            anchor={addMenuAnchor}
            cursor={addMenuPos}
            onClose={() => {
              setAddMenuOpen(false)
              setAddMenuAnchor(null)
            }}
          >
            <div
              style={{
                background: 'var(--bg-primary, #fff)',
                border: '1px solid var(--border-tertiary, #ddd)',
                borderRadius: 8,
                boxShadow: '0 4px 16px rgba(0,0,0,0.14)',
                padding: 4,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
                minWidth: 132,
              }}
            >
              {SHAPE_ITEMS.map((it) => (
                <button
                  key={it.type}
                  type="button"
                  className="gv-add-item"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '6px 10px',
                    fontSize: 13,
                    color: 'var(--text-primary, #222)',
                    background: 'transparent',
                    border: 'none',
                    borderRadius: 6,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                  onClick={() => {
                    setPendingShape(it.type)
                    setAddMenuOpen(false)
                  }}
                >
                  <it.icon size={16} />
                  {t(it.labelKey)}
                </button>
              ))}
            </div>
          </PortalFlyout>
        )}
      </div>
      <ToolButton
        icon={<FitCurveIcon size={18} />}
        title={dimension === '3d' ? t('graph.fit2dOnly') : t('graph.fitHint')}
        active={!!fitOverlay}
        disabled={dimension === '3d'}
        onClick={() => {
          setFitModel('linear')
          setFitXId(xId)
          setFitYId(yIds[0] ?? '')
          setFitMsg('')
          setFitOpen(true)
        }}
      />
      {/* Add spectral baseline — opens a config dialog (model / anchors / range),
          then creates the overlay with auto-detected anchors. Mirrors the Fit tool:
          one click on the toolbar, no two-point canvas placement. */}
      <ToolButton
        icon={<BaselineIcon size={18} />}
        title={t('graph.addBaseline')}
        active={baselineOpen}
        disabled={dimension === '3d' || yIds.length === 0}
        onClick={() => {
          const initSeries = yIds.find((yId) => layerVis[`s:${yId}`] !== false) ?? yIds[0] ?? ''
          setBlSeriesId(initSeries)
          const xColObj = dataset?.columns.find((c) => c.id === xId)
          const xValsRaw = (xColObj?.values ?? []).map(Number)
          const xFinite = xValsRaw.filter((v) => Number.isFinite(v))
          if (xFinite.length) {
            setBlXMin(String(Math.min(...xFinite)))
            setBlXMax(String(Math.max(...xFinite)))
          } else {
            setBlXMin('')
            setBlXMax('')
          }
          setBlModel('linear')
          setBlPolyOrder(2)
          setBlAnchorCount(4)
          setBlSubtract(false)
          setBaselineOpen(true)
        }}
      />
      {/* Add a derivative overlay (finite difference dy/dx) — opens a config
          dialog (source series / order / smoothing), then creates the overlay.
          Like the Fit / Baseline tools: one click, no canvas placement. */}
      <ToolButton
        icon={<DerivIcon size={18} />}
        title={t('graph.addDeriv')}
        active={derivOpen}
        disabled={dimension === '3d' || yIds.length === 0}
        onClick={() => {
          const initSeries = yIds.find((yId) => layerVis[`s:${yId}`] !== false) ?? yIds[0] ?? ''
          setDerivSeriesId(initSeries)
          setDerivOrder(1)
          setDerivSmooth(0)
          setDerivColor('#cc0000')
          setDerivOpen(true)
        }}
      />
      {/* Add a tangent overlay (straight line through the tangent point on a
          series) — opens a config dialog (source series / tangent X / color),
          then creates the overlay. Like the deriv/baseline tools: one click,
          no canvas placement. */}
      <ToolButton
        icon={<TangentIcon size={18} />}
        title={t('graph.addTangent')}
        active={tangentPicking}
        disabled={dimension === '3d' || yIds.length === 0}
        onClick={() => {
          const next = !tangentPicking
          setTangentPicking(next)
          tangentPickingRef.current = next
          // Magnifier and tangent-pick are mutually exclusive plot modes.
          if (next && magnifierMode) {
            setMagnifierMode(false)
            magnifierModeRef.current = false
            const chart = chartRef.current
            if (chart) {
              const dom = chart.getDom()
              dom.style.cursor = ''
              if (magBandRef.current) { magBandRef.current.remove(); magBandRef.current = null }
              chart.setOption(
                { dataZoom: [ { id: 'gv-x', disabled: false }, { id: 'gv-y', disabled: false } ] },
                { lazyUpdate: true },
              )
            }
          }
        }}
      />
      {/* Magnifier — rubber-band select a region to enlarge it (independent X/Y
          zoom ranges via the hidden toolbox dataZoom feature). Toggling on arms
          the select cursor; toggling off disables it. */}
      <ToolButton
        icon={<ZoomIn size={18} />}
        title={t('graph.magnifier')}
        active={magnifierMode}
        disabled={dimension === '3d'}
        onClick={() => {
          const chart = chartRef.current
          const next = !magnifierMode
          setMagnifierMode(next)
          magnifierModeRef.current = next
          // Leaving tangent-pick when entering magnifier keeps the modes clean.
          if (next && tangentPicking) {
            setTangentPicking(false)
            tangentPickingRef.current = false
          }
          if (chart) {
            const dom = chart.getDom()
            if (next) {
              // Rubber-band magnifier: crosshair cursor + disable inside dataZoom
              // so a box-drag selects a region instead of panning the axes.
              dom.style.cursor = 'crosshair'
              chart.setOption(
                { dataZoom: [ { id: 'gv-x', disabled: true }, { id: 'gv-y', disabled: true } ] },
                { lazyUpdate: true },
              )
            } else {
              dom.style.cursor = ''
              if (magBandRef.current) { magBandRef.current.remove(); magBandRef.current = null }
              chart.setOption(
                { dataZoom: [ { id: 'gv-x', disabled: false }, { id: 'gv-y', disabled: false } ] },
                { lazyUpdate: true },
              )
            }
          }
        }}
      />
    </>
  )

  /** Persist a new shapes array into the document's plotConfig (one history
   *  entry per call — called on placement / drag-end / scale-end / text-edit,
   *  never on every animation frame). */
  const commitShapes = useCallback(
    (next: GvShape[]) => {
      setShapes(next)
      const cur = useProjectStore.getState().docs[docId]?.plotConfig
      if (cur) {
        const updated = { ...cur, shapes: next }
        // Stamp this exact object as our own write so the plotConfig load effect
        // (which re-runs whenever the store changes) recognizes it via its
        // `pc === lastWrittenPc.current` guard and skips re-seeding. Otherwise it
        // would reset `selectedShapeId` to null on every drag/scale/placement and
        // the selection would vanish the instant the pointer is released.
        lastWrittenPc.current = updated
        useProjectStore.getState().setGraphPlot(docId, updated)
      }
    },
    [docId],
  )

  const deleteSelectedShape = useCallback(() => {
    if (!selectedShapeId) return
    commitShapes(shapes.filter((s) => s.id !== selectedShapeId))
    setSelectedShapeId(null)
  }, [selectedShapeId, shapes, commitShapes])

  /** Persist a new baselines array into the document's plotConfig (same pattern
   *  as commitShapes — one history entry per call, stamped so the load effect
   *  skips re-seeding). */
  const commitBaselines = useCallback(
    (next: BaselineOverlay[]) => {
      setBaselines(next)
      const cur = useProjectStore.getState().docs[docId]?.plotConfig
      if (cur) {
        const updated = { ...cur, baselines: next.length ? next : undefined }
        lastWrittenPc.current = updated
        useProjectStore.getState().setGraphPlot(docId, updated)
      }
    },
    [docId],
  )

  // Commit the dragged anchor set on drag end (one history entry). The live
  // handle preview is kept in local overlay state, so we avoid touching the
  // store per move — setGraphPlot records one undo step per call.
  const commitBaselinePoints = useCallback(
    (id: string, points: BaselinePoint[]) => {
      // Snapping every dragged anchor to the nearest REAL spectrum point so
      // baseline anchors always sit on actual data (never free-floating
      // coordinates). Auto-detected anchors are already real points, so this
      // is idempotent for them.
      const bl = baselines.find((b) => b.id === id)
      const seriesId = bl?.seriesId ?? ''
      const xColObj = dataset?.columns.find((c) => c.id === xId)
      const yColObj = seriesId ? dataset?.columns.find((c) => c.id === seriesId) : undefined
      const xVals = (xColObj?.values ?? []).map(Number)
      const yVals = (yColObj?.values ?? []).map(Number)
      const snapped = points
        .map((p) => snapSeriesPoint(xVals, yVals, p.x))
        .sort((a, c) => a.x - c.x)
      // Drop consecutive anchors that collapsed onto the same data x — a
      // duplicate-x would divide-by-zero in the cubic spline fitter.
      const dedup: BaselinePoint[] = []
      for (const p of snapped) {
        const last = dedup[dedup.length - 1]
        if (!last || Math.abs(last.x - p.x) > 1e-9) dedup.push(p)
      }
      const out = dedup.length >= 2 ? dedup : snapped
      commitBaselines(baselines.map((b) => (b.id === id ? { ...b, points: out } : b)))
    },
    [baselines, commitBaselines, dataset, xId],
  )

  const removeBaseline = useCallback(
    (id: string) => {
      commitBaselines(baselines.filter((b) => b.id !== id))
      if (selectedBaselineId === id) setSelectedBaselineId(null)
    },
    [baselines, selectedBaselineId, commitBaselines],
  )

  const deleteSelectedBaseline = useCallback(() => {
    if (!selectedBaselineId) return
    removeBaseline(selectedBaselineId)
  }, [selectedBaselineId, removeBaseline])

  /** Persist a new derivs array into the document's plotConfig (same pattern as
   *  commitBaselines — one history entry per call, stamped so the load effect
   *  skips re-seeding). */
  const commitDerivs = useCallback(
    (next: DerivOverlay[]) => {
      setDerivs(next)
      const cur = useProjectStore.getState().docs[docId]?.plotConfig
      if (cur) {
        const updated = { ...cur, derivs: next.length ? next : undefined }
        lastWrittenPc.current = updated
        useProjectStore.getState().setGraphPlot(docId, updated)
      }
    },
    [docId],
  )

  const removeDeriv = useCallback(
    (id: string) => {
      commitDerivs(derivs.filter((d) => d.id !== id))
      if (selectedDerivId === id) setSelectedDerivId(null)
    },
    [derivs, selectedDerivId, commitDerivs],
  )

  const deleteSelectedDeriv = useCallback(() => {
    if (!selectedDerivId) return
    removeDeriv(selectedDerivId)
  }, [selectedDerivId, removeDeriv])

  // Create a derivative overlay from the dialog config. The samples are computed
  // live at render time from the source series via computeDeriv, so only the
  // parameters (series / order / smooth / color) are stored here. After commit
  // the new overlay is selected and its Inspector opens.
  const createDeriv = useCallback(() => {
    const seriesId =
      derivSeriesId || (yIds.find((yId) => layerVis[`s:${yId}`] !== false) ?? yIds[0] ?? '')
    if (!seriesId) return
    const id = `dv-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`
    const order = derivOrder === 2 ? 2 : 1
    const smooth = Number.isFinite(derivSmooth)
      ? Math.max(0, Math.min(15, Math.round(derivSmooth)))
      : 0
    const newDeriv: DerivOverlay = {
      id,
      seriesId,
      order,
      // Only store an explicit smoothing window when it is an odd value >= 3.
      smoothWindow: smooth >= 3 && smooth % 2 === 1 ? smooth : undefined,
      color: derivColor || '#cc0000',
      visible: true,
      locked: false,
    }
    commitDerivs([...derivs, newDeriv])
    setDerivOpen(false)
    setSelectedDerivId(id)
    setInspector('deriv')
  }, [derivSeriesId, yIds, layerVis, derivOrder, derivSmooth, derivColor, derivs, commitDerivs])

  /** Persist a new tangents array into the document's plotConfig (same pattern
   *  as commitDerivs — one history entry per call, stamped so the load effect
   *  skips re-seeding). */
  const commitTangents = useCallback(
    (next: TangentOverlay[]) => {
      setTangents(next)
      const cur = useProjectStore.getState().docs[docId]?.plotConfig
      if (cur) {
        const updated = { ...cur, tangents: next.length ? next : undefined }
        lastWrittenPc.current = updated
        useProjectStore.getState().setGraphPlot(docId, updated)
      }
    },
    [docId],
  )

  const removeTangent = useCallback(
    (id: string) => {
      commitTangents(tangents.filter((t) => t.id !== id))
      if (selectedTangentId === id) setSelectedTangentId(null)
      if (selectedTangentId === id) {
        setTangentEditPicking(false)
        tangentEditPickingRef.current = false
      }
    },
    [tangents, selectedTangentId, commitTangents],
  )

  const deleteSelectedTangent = useCallback(() => {
    if (!selectedTangentId) return
    removeTangent(selectedTangentId)
  }, [selectedTangentId, removeTangent])

  // Create a tangent overlay from the dialog config. The line is computed live
  // at render time from the source series + the chosen X via computeTangent, so
  // only the parameters (series / x / color) are stored here. After commit the
  // new overlay is selected and its Inspector opens.
  // Create a tangent overlay by clicking a point on a data series in the plot.
  // The line is computed live at render time from the source series + the chosen
  // X via computeTangent, so only the parameters (series / x / color) are stored.
  // After commit the new overlay is selected and its Inspector opens.
  const createTangent = useCallback(
    (seriesId: string, x: number) => {
      if (!seriesId) return
      const id = `tg-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`
      const newTangent: TangentOverlay = {
        id,
        seriesId,
        x,
        color: '#cc6600',
        visible: true,
        locked: false,
      }
      commitTangents([...tangents, newTangent])
      setSelectedTangentId(id)
      setInspector('tangent')
    },
    [tangents, commitTangents],
  )
  // Mirror so the chart click handler (registered once per dimension) always calls
  // the latest createTangent (whose closure carries the current tangents array).
  const createTangentRef = useRef(createTangent)
  createTangentRef.current = createTangent

  // Re-anchor the currently selected tangent's contact point to a clicked
  // (series, X). The line is recomputed live at render time from these params,
  // so we only patch seriesId + x on the existing overlay.
  const editTangentPoint = useCallback(
    (seriesId: string, x: number) => {
      const id = selectedTangentIdRef.current
      if (!id || !seriesId || !Number.isFinite(x)) return
      commitTangents(
        tangents.map((t) => (t.id === id ? { ...t, seriesId, x } : t)),
      )
    },
    [tangents, commitTangents],
  )
  // Mirror so the chart click handler (registered once per dimension) always calls
  // the latest editTangentPoint (whose closure carries the current tangents array).
  const editTangentPointRef = useRef(editTangentPoint)
  editTangentPointRef.current = editTangentPoint

  // Create a baseline from the dialog config. Anchors are auto-detected across
  // the chosen x-range (lowest spectrum point per segment for linear/poly/
  // spline); rubberband/shirley only need the two range endpoints. After commit
  // the new overlay is selected, its Inspector opens, and the on-canvas anchor
  // handles become draggable — no two-click canvas placement.
  const createBaseline = useCallback(() => {
    const seriesId =
      blSeriesId || (yIds.find((yId) => layerVis[`s:${yId}`] !== false) ?? yIds[0] ?? '')
    if (!seriesId) return
    const xColObj = dataset?.columns.find((c) => c.id === xId)
    const xVals = (xColObj?.values ?? []).map(Number)
    const yColObj = dataset?.columns.find((c) => c.id === seriesId)
    const yVals = (yColObj?.values ?? []).map(Number)
    const xFinite = xVals.filter((v) => Number.isFinite(v))
    const defLo = xFinite.length ? Math.min(...xFinite) : 0
    const defHi = xFinite.length ? Math.max(...xFinite) : 1
    let xa = blXMin !== '' && Number.isFinite(Number(blXMin)) ? Number(blXMin) : defLo
    let xb = blXMax !== '' && Number.isFinite(Number(blXMax)) ? Number(blXMax) : defHi
    if (xb < xa) [xa, xb] = [xb, xa]

    const id = `bl-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`
    let points: BaselinePoint[]
    if (blModel === 'rubberband' || blModel === 'shirley') {
      // Two endpoints bound the region. Both must sit on REAL spectrum points,
      // so snap xa / xb to the nearest sampled x — the handles then land on the
      // actual curve (y from the data), while the background is computed from data.
      points = [snapSeriesPoint(xVals, yVals, xa), snapSeriesPoint(xVals, yVals, xb)]
    } else {
      const count =
        blModel === 'linear'
          ? 2
          : blModel === 'poly'
            // Poly needs ≥order+1 points to fit; more anchors give a better
            // least-squares fit, so honor the dialog count above that floor.
            ? Math.max(blPolyOrder + 1, blAnchorCount)
            : blAnchorCount
      const anchors = autoBaselineAnchors(xVals, yVals, xa, xb, count)
      points = anchors.length >= 2 ? anchors : [
        snapSeriesPoint(xVals, yVals, xa),
        snapSeriesPoint(xVals, yVals, xb),
      ]
    }
    const newBl: BaselineOverlay = {
      id,
      seriesId,
      model: blModel,
      points,
      polyOrder: blModel === 'poly' ? blPolyOrder : undefined,
      color: '#888888',
      visible: true,
      subtracted: blSubtract,
    }
    commitBaselines([...baselines, newBl])
    setBaselineOpen(false)
    setSelectedBaselineId(id)
    setInspector('baseline')
  }, [blSeriesId, yIds, layerVis, dataset, xId, blModel, blPolyOrder, blAnchorCount, blXMin, blXMax, blSubtract, baselines, commitBaselines])


  // Remove a specific shape by id (used by the Outliner delete button).
  const removeShape = useCallback(
    (id: string) => {
      commitShapes(shapes.filter((s) => s.id !== id))
      if (selectedShapeId === id) setSelectedShapeId(null)
    },
    [shapes, selectedShapeId, commitShapes],
  )

  // ---- 文本格式切换（对齐 Canvas 的 B / I / U / 上标 / 下标） ----
  // 作用于当前选中的文本图形；属性面板的格式按钮与键盘快捷键共用同一逻辑。
  // 与 Canvas 一致：编辑中且有选区 → 仅选区；编辑中光标折叠 → 光标之后的文本。
  // 仅选中（未进入编辑）→ 立即格式化整段文本（即「选中的对象」整体），用户可随时
  // 双击进入编辑、拖选子范围再点格式按钮，只改子范围（满足「不是整个文本的样式」）。
  // 上标/下标用布尔标志 + 渲染时 base*0.6，绝不改写存储字号，因此取消即还原、反复切换不会缩小。
  const gvToggleTextFormat = useCallback(
    (kind: GvTextFormatKind) => {
      if (!selectedShapeId) return
      const sh = shapes.find((s) => s.id === selectedShapeId)
      if (!sh || sh.type !== 'text') return
      const editing = editingTextIdRef.current === sh.id
      const text = sh.text ?? ''
      const styles = ensureCharStyles(sh)
      // Faithful port of Canvas's `textRange(o)`: decide the target [start, end)
      // from the persistent selection mirror (editSelRef) — NOT the live, focus-
      // dependent DOM input. This is exactly how Canvas reads o.selectionStart/
      // selectionEnd off the Fabric object, which survives blur:
      //  - editing with a non-empty selection  → that selection only
      //  - editing with a collapsed caret       → caret .. end (text after the cursor)
      //  - not editing (just the object selected) → the whole label, by design
      const sel = editSelRef.current
      const len = text.length
      const firstStyle = styles[Math.min(sel.start, styles.length - 1)] ?? defaultCharStyle(sh)
      if (editing && sel.end > sel.start) {
        // Editing with a non-empty selection → format ONLY that selection,
        // uniformly (a mixed selection becomes uniform — Fabric setSelectionStyles).
        const start = sel.start
        const end = sel.end
        const target = applyToggle(firstStyle, kind)
        const next = styles.map((st, i) => (i >= start && i < end ? { ...target } : st))
        commitShapes(shapes.map((s) => (s.id === sh.id ? { ...s, charStyles: next } : s)))
      } else if (editing) {
        // Collapsed caret while editing → Canvas's `_pendingTextStyle`: stash the
        // toggled style so ONLY the characters the user types NEXT carry it. Existing
        // text is left untouched (previously this formatted "text after the caret").
        // Multiple toggles combine (bold then italic → both), matching Canvas.
        const base = pendingStyleRef.current ?? firstStyle
        const target = applyToggle(base, kind)
        pendingStyleRef.current = target
        setPendingStyle(target)
      } else {
        // Not editing (just the object selected) → format the whole label, by design.
        const target = applyToggle(firstStyle, kind)
        const next = styles.map((st, i) => (i >= 0 && i < len ? { ...target } : st))
        commitShapes(shapes.map((s) => (s.id === sh.id ? { ...s, charStyles: next } : s)))
      }
    },
    [selectedShapeId, shapes, commitShapes],
  )

  // Persist a text edit coming from the inline editor: the changed text plus the
  // re-aligned per-character style array (so formatting survives typing/paste/delete).
  const onInlineTextChange = useCallback(
    (id: string, text: string, charStyles: GvCharStyle[]) => {
      commitShapes(shapes.map((s) => (s.id === id ? { ...s, text, charStyles } : s)))
    },
    [shapes, commitShapes],
  )

  // Refs to the latest state so the capture-phase keydown listener (registered
  // once) always reads fresh values — mirrors Canvas's applyTextFormatRef.
  const gvToggleTextFormatRef = useRef<(kind: GvTextFormatKind) => void>(() => {})
  gvToggleTextFormatRef.current = gvToggleTextFormat
  const selectedShapeIdRef = useRef(selectedShapeId)
  selectedShapeIdRef.current = selectedShapeId
  const shapesRef = useRef(shapes)
  shapesRef.current = shapes
  const editingTextIdRef = useRef(editingTextId)
  editingTextIdRef.current = editingTextId

  // Set the horizontal alignment of the selected text shape. Shared by the
  // properties-panel buttons and the Ctrl/Cmd+L / E / R shortcuts below.
  // Reads through refs so the once-registered capture-phase listener always acts
  // on the current selection.
  const gvSetShapeAlign = useCallback(
    (align: 'left' | 'center' | 'right') => {
      const id = selectedShapeIdRef.current
      if (!id) return
      const sh = shapesRef.current.find((s) => s.id === id)
      if (!sh || sh.type !== 'text') return
      if ((sh.align ?? 'left') === align) return
      commitShapes(shapesRef.current.map((s) => (s.id === id ? { ...s, align } : s)))
    },
    [commitShapes],
  )
  const gvSetShapeAlignRef = useRef(gvSetShapeAlign)
  gvSetShapeAlignRef.current = gvSetShapeAlign

  // Capture-phase listener for rich-text shortcuts (Ctrl/Cmd + B/I/U/=/Shift+= and
  // the L/E/R alignment set), aligned with the Canvas viewer. Registered once; fires
  // BEFORE other handlers so it works even while the inline text editor (a
  // contentEditable overlay) has focus.
  //   Ctrl/Cmd+B        → bold
  //   Ctrl/Cmd+I        → italic
  //   Ctrl/Cmd+U        → underline
  //   Ctrl/Cmd+=        → subscript
  //   Ctrl/Cmd+Shift+=  → superscript   (= is Shift on many layouts, so '+' also accepted)
  //   Ctrl/Cmd+L / E / R → align the text shape left / centre / right
  useEffect(() => {
    const onTextStyleKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (!mod) return
      const k = e.key.toLowerCase()
      const sh = shapesRef.current.find((s) => s.id === selectedShapeIdRef.current)
      if (!sh || sh.type !== 'text') return
      // Text alignment (Word / PowerPoint convention): Cmd/Ctrl+L = left,
      // Cmd/Ctrl+E = centre, Cmd/Ctrl+R = right.
      //
      // Handled in the CAPTURE phase (this listener) so it wins over the
      // viewer's bubble-phase Cmd/Ctrl+E = "export PNG" binding — Ctrl+E is only
      // intercepted when a text shape is selected or being edited, which is the
      // `sh` guard right above. stopPropagation keeps the exporter from also
      // firing on the same keystroke.
      if (!e.shiftKey && !e.altKey && (k === 'l' || k === 'e' || k === 'r')) {
        e.preventDefault()
        e.stopPropagation()
        gvSetShapeAlignRef.current(k === 'l' ? 'left' : k === 'e' ? 'center' : 'right')
        return
      }
      let kind: GvTextFormatKind | null = null
      if (!e.shiftKey && k === 'b') kind = 'bold'
      else if (!e.shiftKey && k === 'i') kind = 'italic'
      else if (!e.shiftKey && k === 'u') kind = 'underline'
      else if (e.shiftKey && (k === '+' || k === '=')) kind = 'superscript'
      else if (!e.shiftKey && k === '=') kind = 'subscript'
      if (!kind) return
      e.preventDefault()
      e.stopPropagation()
      gvToggleTextFormatRef.current(kind)
    }
    window.addEventListener('keydown', onTextStyleKey, true)
    return () => window.removeEventListener('keydown', onTextStyleKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Delete / Backspace removes the selected shape; Escape clears selection.
  useEffect(() => {
    if (!selectedShapeId) return
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      const tag = el?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || el?.isContentEditable) return
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        deleteSelectedShape()
      } else if (e.key === 'Escape') {
        setSelectedShapeId(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedShapeId, deleteSelectedShape])

  // Shift+A opens the "add shape" popup at the cursor (gap #3 refined: align
  // with the Canvas viewer, which summons the add palette at the pointer and
  // works whether the cursor is over the plot or the Outliner). Always
  // registered — independent of any selection.
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      mousePosRef.current = { x: e.clientX, y: e.clientY }
    }
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      const tag = el?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || el?.isContentEditable) return
      if (e.shiftKey && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault()
        setAddMenuPos({ ...mousePosRef.current })
        setAddMenuAnchor(null)
        setAddMenuOpen(true)
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  // Resolve the effective inspector target so the panel stays in sync even when
  // the selection was changed from the canvas (not the Outliner).
  const singleYId = selectedSeries.size === 1
    ? ([...selectedSeries][0].startsWith('s:') ? [...selectedSeries][0].slice(2) : null)
    : null
  const effInspector: 'axis' | 'legend' | 'seriesGroup' | 'series' | 'shape' | 'baseline' | 'deriv' | 'tangent' =
    inspector === 'shape' && !selectedShapeId ? 'axis'
    : inspector === 'series' && !singleYId ? 'seriesGroup'
    : inspector
  // Series scope for the properties panel: a single series when one is selected,
  // otherwise every Y column (the group overview).
  const seriesScope = effInspector === 'series' && singleYId ? [singleYId] : yIds
  const inspectorLabel = (k: typeof effInspector) =>
    k === 'axis' ? t('graph.axisSystem')
    : k === 'legend' ? t('graph.legend')
    : k === 'seriesGroup' ? t('graph.seriesGroup')
    : k === 'series' ? t('graph.series')
    : k === 'shape' ? t('graph.shapeProps')
    : k === 'baseline' ? t('graph.baselineProps')
    : k === 'deriv' ? t('graph.derivProps')
    : t('graph.tangentProps')

  const outliner: ReactNode = (
    <div className="panel-section">
      <div className="panel-section-head">{t('graph.outliner')}</div>
      <div className="panel-section-body scroll">
        {/* UNIFIED layer palette (Photoshop-style, top-of-stack first). The axis
            system, chart series, the fit curve, and annotation shapes are ALL
            the same kind of layer and are managed uniformly — you cannot manage
            layers you have split into three separate groups. Order is: shapes
            (top, SVG overlay) → series + fit → axis system (fixed bottom). */}
        {allLayers.map((layer) => {
          const isAxis = layer.kind === 'axis'
          const isLegend = layer.kind === 'legend'
          const isShape = layer.kind === 'shape'
          const locked = !!layer.locked
          const hidden = !!layer.hidden
          const Icon = isShape
            ? (SHAPE_ITEMS.find((it) => it.type === layer.shapeType)?.icon ?? Square)
            : layer.kind === 'fit'
              ? FitCurveIcon
              : layer.kind === 'baseline'
                ? BaselineIcon
              : layer.kind === 'deriv'
                ? DerivIcon
                : layer.kind === 'tangent'
                  ? TangentIcon
                  : isLegend
                    ? List
                    : isAxis
                      ? SlidersHorizontal
                      : BarChart3
          const shapeId = isShape ? layer.key.slice(3) : null
          const baselineId = layer.kind === 'baseline' ? layer.key.slice(2) : null
          const derivId = layer.kind === 'deriv' ? layer.key.slice(2) : null
          const tangentId = layer.kind === 'tangent' ? layer.key.slice(2) : null
          const selected = isAxis
            ? effInspector === 'axis'
            : isLegend
              ? legendSelected
              : isShape
              ? selectedShapeId === shapeId
              : layer.kind === 'baseline'
                ? selectedBaselineId === baselineId
                : layer.kind === 'deriv'
                  ? selectedDerivId === derivId
                  : layer.kind === 'tangent'
                    ? selectedTangentId === tangentId
                    : activeLayer === layer.key || selectedSeries.has(layer.key)
          const displayName =
            layer.kind === 'series'
              ? (seriesStyles[layer.key.slice(2)]?.name ?? layer.name)
              : layer.name
          const showRename = layer.kind === 'series' || layer.kind === 'fit'
          const showSwatch = layer.kind === 'series'
          const dragEnabled = !isAxis && !isLegend && !locked && editId !== layer.key
          return (
            <div
              key={layer.key}
              className={`layer-row${selected ? ' selected' : ''}${activeLayer === layer.key ? ' active' : ''}`}
              draggable={dragEnabled}
              onDragStart={(e) => {
                dragKeyRef.current = layer.key
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                reorderLayers(dragKeyRef.current, layer.key)
              }}
              onClick={(e) => {
                if (isAxis) {
                  setInspector('axis')
                  setSelectedSeries(new Set())
                  setActiveLayer('')
                  setSelectedShapeId(null)
                  setLegendSelected(false)
                } else if (isLegend) {
                  // Selecting the legend object: opens the LEGEND inspector
                  // (its own property section — 图例位置/图例区尺寸/垂直堆叠)
                  // and highlights the overlay frame on the canvas
                  // (LegendOverlay drives the dashed border).
                  setLegendSelected(true)
                  setInspector('legend')
                  setSelectedSeries(new Set())
                  setActiveLayer('')
                  setSelectedShapeId(null)
                } else if (isShape) {
                  setSelectedShapeId(shapeId)
                  setPendingShape(null)
                  setSelectedSeries(new Set())
                  setActiveLayer('')
                  setInspector('shape')
                  setLegendSelected(false)
                } else if (layer.kind === 'baseline' && baselineId) {
                  setSelectedBaselineId(baselineId)
                  setSelectedSeries(new Set())
                  setActiveLayer('')
                  setSelectedShapeId(null)
                  setInspector('baseline')
                  setLegendSelected(false)
                } else if (layer.kind === 'deriv' && derivId) {
                  setSelectedDerivId(derivId)
                  setSelectedSeries(new Set())
                  setActiveLayer('')
                  setSelectedShapeId(null)
                  setSelectedBaselineId(null)
                  setInspector('deriv')
                  setLegendSelected(false)
                } else if (layer.kind === 'tangent' && tangentId) {
                  setSelectedTangentId(tangentId)
                  setSelectedSeries(new Set())
                  setActiveLayer('')
                  setSelectedShapeId(null)
                  setSelectedBaselineId(null)
                  setSelectedDerivId(null)
                  setInspector('tangent')
                  setLegendSelected(false)
                } else if (e.ctrlKey || e.metaKey) {
                  setSelectedSeries((prev) => {
                    const n = new Set(prev)
                    if (n.has(layer.key)) n.delete(layer.key)
                    else n.add(layer.key)
                    return n
                  })
                  setInspector('seriesGroup')
                  setLegendSelected(false)
                } else {
                  setActiveLayer(layer.key)
                  setSelectedSeries(new Set([layer.key]))
                  setInspector('series')
                  setSelectedShapeId(null)
                  setLegendSelected(false)
                }
              }}
            >
              {dragEnabled ? (
                <span className="drag-handle" title={t('graph.dragToReorder')} style={{ cursor: 'grab' }}>
                  <GripVertical size={14} />
                </span>
              ) : (
                // Axis rows are not draggable — reserve the column so the icons
                // stay aligned with the draggable rows above/below.
                <span className="drag-handle" style={{ visibility: 'hidden' }}><GripVertical size={14} /></span>
              )}
              <button
                type="button"
                className="icon-btn"
                title={hidden ? t('graph.hidden') : t('graph.visible')}
                onClick={(e) => {
                  e.stopPropagation()
                  toggleVis(layer.key)
                }}
              >
                {hidden ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
              {!isAxis && !isLegend && (
                <button
                  type="button"
                  className="icon-btn"
                  title={locked ? t('graph.locked') : t('graph.unlocked')}
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleLock(layer.key)
                  }}
                >
                  {locked ? <Lock size={14} /> : <Unlock size={14} />}
                </button>
              )}
              {editId === layer.key ? (
                <input
                  className="layer-rename"
                  autoFocus
                  value={editVal}
                  onChange={(e) => setEditVal(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={() => renameLayer(layer.key, editVal)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') renameLayer(layer.key, editVal)
                    else if (e.key === 'Escape') {
                      setEditId('')
                      setEditVal('')
                    }
                  }}
                />
              ) : (
                <span
                  className="layer-name"
                  title={showRename ? t('graph.openSource') : undefined}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    if (showRename) jumpToSource(layer.key)
                  }}
                >
                  {displayName}
                </span>
              )}
              {editId !== layer.key && showRename && (
                <button
                  type="button"
                  className="icon-btn"
                  title={t('graph.rename')}
                  onClick={(e) => {
                    e.stopPropagation()
                    setEditId(layer.key)
                    setEditVal(displayName)
                  }}
                >
                  <Pencil size={14} />
                </button>
              )}
              {showSwatch && (
                <span
                  className="layer-swatch"
                  style={{ background: seriesStyles[layer.key.slice(2)]?.color ?? PALETTE[yIds.indexOf(layer.key.slice(2)) % PALETTE.length] }}
                  title={t('graph.seriesColor')}
                />
              )}
              {!showSwatch && layer.kind === 'baseline' && baselineId && (
                <span
                  className="layer-swatch"
                  style={{ background: baselines.find((b) => b.id === baselineId)?.color ?? '#888' }}
                  title={t('graph.baselineColor')}
                />
              )}
              {!isAxis && !isLegend && (
                <button
                  type="button"
                  className="icon-btn"
                  title={t('graph.remove')}
                  disabled={locked}
                  onClick={(e) => {
                    e.stopPropagation()
                    removeLayer(layer.key)
                  }}
                >
                  <X size={14} />
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )

  // A right-Y axis is present only when a Y column is explicitly assigned to
  // the right side and we're not in 3D. Drives the conditional "右" rows that
  // now appear inside each property group below (title / log / range / break /
  // ticks) rather than in a separate right-axis section.
  const showRightAxis = yIds.some((id) => yAxisSide[id] === 'right') && dimension !== '3d'

  // Axis markers: in 3D keep the X / Y / Z naming; in 2D the Y axis is the
  // (primary/left) axis so it reads 下 / 左. Computed here (outside the
  // dimension-narrowed blocks below) so the comparison stays valid.
  const axisXMarker = dimension === '3d' ? t('graph.axisX') : t('graph.axisBottom')
  const axisYMarker = dimension === '3d' ? t('graph.axisY') : t('graph.axisLeft')

  const properties: ReactNode = (
    <div className="panel-section">
      <div className="panel-section-head">
        {t('graph.properties')}
        <span style={{ marginLeft: 6, fontSize: 11, color: 'var(--text-tertiary)', fontWeight: 400 }}>{inspectorLabel(effInspector)}</span>
      </div>
      <div ref={propsRef} className="panel-section-body scroll">
        {effInspector === 'axis' && (
        <>
        <label className="panel-label">{t('graph.position')}</label>
        <div style={{ display: 'flex', gap: 4, maxWidth: 150 }}>
          <ClearableNumber
            value={plotLeft}
            onChange={(v) => setPlotLeft(v)}
            style={{ flex: 1, minWidth: 0 }}
            min={0}
          />
          <span style={{ lineHeight: '24px', color: '#999' }}>×</span>
          <ClearableNumber
            value={plotTop}
            onChange={(v) => setPlotTop(v)}
            style={{ flex: 1, minWidth: 0 }}
            min={0}
          />
        </div>
        <label className="panel-label">{t('graph.plotSize')}</label>
        <div style={{ display: 'flex', gap: 4, maxWidth: 150 }}>
          <ClearableNumber
            value={plotAreaW}
            onChange={(v) => setPlotAreaW(v)}
            style={{ flex: 1, minWidth: 0 }}
            min={50}
          />
          <span style={{ lineHeight: '24px', color: '#999' }}>×</span>
          <ClearableNumber
            value={plotAreaH}
            onChange={(v) => setPlotAreaH(v)}
            style={{ flex: 1, minWidth: 0 }}
            min={50}
          />
        </div>

        {/* Legend properties (position / area size / stacking) moved OUT of
            the axis system into the dedicated 'legend' inspector below
            (#1359 round 2) — the legend is its own object now. */}

        {/* ── Axis label (title): grouped X / 左 / 右 / Z ── */}
        <label className="panel-label" style={{ marginTop: 8, borderTop: '0.5px solid var(--border-tertiary)', paddingTop: 8 }}>{t('graph.axisLabel')}</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
          <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{axisXMarker}</span>
          <input value={xLabel} onChange={(e) => setXLabel(e.target.value)} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
          <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{axisYMarker}</span>
          <input value={yLabel} onChange={(e) => setYLabel(e.target.value)} />
        </div>
        {showRightAxis && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
            <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{t('graph.axisRight')}</span>
            <input value={ryLabel} onChange={(e) => setRyLabel(e.target.value)} placeholder={t('graph.rightAxis')} />
          </div>
        )}
        {dimension === '3d' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
            <span style={{ width: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>Z</span>
            <input value={zLabel} onChange={(e) => setZLabel(e.target.value)} />
          </div>
        )}

        {/* ── Axis tick-label rotation (degrees) ── */}
        <label className="panel-label" style={{ marginTop: 8, borderTop: '0.5px solid var(--border-tertiary)', paddingTop: 8 }}>{t('graph.axisLabelRotate')}</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
          <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{axisXMarker}</span>
          <ClearableNumber
            placeholder="0"
            value={xLabelRotate !== '' ? Number(xLabelRotate) : ''}
            onChange={(v) => setXLabelRotate(String(v))}
            onEmpty={() => setXLabelRotate('')}
            allowEmpty
            min={-90}
            max={90}
            style={{ flex: 1, minWidth: 0 }}
          />
          <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{axisYMarker}</span>
          <ClearableNumber
            placeholder="0"
            value={yLabelRotate !== '' ? Number(yLabelRotate) : ''}
            onChange={(v) => setYLabelRotate(String(v))}
            onEmpty={() => setYLabelRotate('')}
            allowEmpty
            min={-90}
            max={90}
            style={{ flex: 1, minWidth: 0 }}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 12px' }}>
          <label className="panel-check">
            <input type="checkbox" checked={gridX} onChange={(e) => setGridX(e.target.checked)} />
            {t('graph.showGridX')}
          </label>
          <label className="panel-check">
            <input type="checkbox" checked={gridY} onChange={(e) => setGridY(e.target.checked)} />
            {t('graph.showGridY')}
          </label>
        </div>

        {/* ── Log axis: grouped X / 左 / 右 / Z ── */}
        <label className="panel-label" style={{ marginTop: 8, borderTop: '0.5px solid var(--border-tertiary)', paddingTop: 8 }}>{t('graph.logAxis')}</label>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 12px' }}>
          <label className="panel-check">
            <input type="checkbox" checked={xLog} onChange={(e) => setXLog(e.target.checked)} />
            <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{axisXMarker}</span>
          </label>
          <label className="panel-check">
            <input type="checkbox" checked={yLog} onChange={(e) => setYLog(e.target.checked)} />
            <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{axisYMarker}</span>
          </label>
          {showRightAxis && (
            <label className="panel-check">
              <input type="checkbox" checked={ryLog} onChange={(e) => setRyLog(e.target.checked)} />
              <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{t('graph.axisRight')}</span>
            </label>
          )}
          {dimension === '3d' && (
            <label className="panel-check">
              <input type="checkbox" checked={zLog} onChange={(e) => setZLog(e.target.checked)} />
              <span style={{ width: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>Z</span>
            </label>
          )}
        </div>

        {/* ── Axis range: grouped X / 左 / 右 / Z ── */}
        <label className="panel-label" style={{ marginTop: 8, borderTop: '0.5px solid var(--border-tertiary)', paddingTop: 8 }}>{t('graph.axisRange')}</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
          <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{axisXMarker}</span>
          <ClearableNumber
            placeholder={t('common.min')}
            value={xMin ? Number(xMin) : ''}
            onChange={(v) => setXMin(String(v))}
            allowEmpty
            onEmpty={() => setXMin('')}
            style={{ flex: 1, minWidth: 0 }}
          />
          <ClearableNumber
            placeholder={t('common.max')}
            value={xMax ? Number(xMax) : ''}
            onChange={(v) => setXMax(String(v))}
            allowEmpty
            onEmpty={() => setXMax('')}
            style={{ flex: 1, minWidth: 0 }}
          />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
          <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{axisYMarker}</span>
          <ClearableNumber
            placeholder={t('common.min')}
            value={yMin ? Number(yMin) : ''}
            onChange={(v) => setYMin(String(v))}
            allowEmpty
            onEmpty={() => setYMin('')}
            style={{ flex: 1, minWidth: 0 }}
          />
          <ClearableNumber
            placeholder={t('common.max')}
            value={yMax ? Number(yMax) : ''}
            onChange={(v) => setYMax(String(v))}
            allowEmpty
            onEmpty={() => setYMax('')}
            style={{ flex: 1, minWidth: 0 }}
          />
        </div>
        {showRightAxis && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
            <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{t('graph.axisRight')}</span>
            <ClearableNumber
              placeholder={t('common.min')}
              value={ryMin ? Number(ryMin) : ''}
              onChange={(v) => setRyMin(String(v))}
              allowEmpty
              onEmpty={() => setRyMin('')}
              style={{ flex: 1, minWidth: 0 }}
            />
            <ClearableNumber
              placeholder={t('common.max')}
              value={ryMax ? Number(ryMax) : ''}
              onChange={(v) => setRyMax(String(v))}
              allowEmpty
              onEmpty={() => setRyMax('')}
              style={{ flex: 1, minWidth: 0 }}
            />
          </div>
        )}
        {dimension === '3d' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>Z</span>
            <ClearableNumber
              placeholder={t('common.min')}
              value={zMin ? Number(zMin) : ''}
              onChange={(v) => setZMin(String(v))}
              allowEmpty
              onEmpty={() => setZMin('')}
              style={{ flex: 1, minWidth: 0 }}
            />
            <ClearableNumber
              placeholder={t('common.max')}
              value={zMax ? Number(zMax) : ''}
              onChange={(v) => setZMax(String(v))}
              allowEmpty
              onEmpty={() => setZMax('')}
              style={{ flex: 1, minWidth: 0 }}
            />
          </div>
        )}

        {/* ── Axis break (truncate between `from` and `to`); not for 3D ── */}
        {dimension !== '3d' && (
          <>
            <label className="panel-label" style={{ marginTop: 8, borderTop: '0.5px solid var(--border-tertiary)', paddingTop: 8 }}>{t('graph.axisBreak')}</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
              <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{axisXMarker}</span>
              <ClearableNumber
                placeholder={t('graph.breakFrom')}
                value={xBreakFrom ? Number(xBreakFrom) : ''}
                onChange={(v) => setXBreakFrom(String(v))}
                allowEmpty
                onEmpty={() => setXBreakFrom('')}
                style={{ flex: 1, minWidth: 0 }}
              />
              <ClearableNumber
                placeholder={t('graph.breakTo')}
                value={xBreakTo ? Number(xBreakTo) : ''}
                onChange={(v) => setXBreakTo(String(v))}
                allowEmpty
                onEmpty={() => setXBreakTo('')}
                style={{ flex: 1, minWidth: 0 }}
              />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
              <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{axisYMarker}</span>
              <ClearableNumber
                placeholder={t('graph.breakFrom')}
                value={yBreakFrom ? Number(yBreakFrom) : ''}
                onChange={(v) => setYBreakFrom(String(v))}
                allowEmpty
                onEmpty={() => setYBreakFrom('')}
                style={{ flex: 1, minWidth: 0 }}
              />
              <ClearableNumber
                placeholder={t('graph.breakTo')}
                value={yBreakTo ? Number(yBreakTo) : ''}
                onChange={(v) => setYBreakTo(String(v))}
                allowEmpty
                onEmpty={() => setYBreakTo('')}
                style={{ flex: 1, minWidth: 0 }}
              />
            </div>
            {showRightAxis && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{t('graph.axisRight')}</span>
                <ClearableNumber
                  placeholder={t('graph.breakFrom')}
                  value={ryBreakFrom ? Number(ryBreakFrom) : ''}
                  onChange={(v) => setRyBreakFrom(String(v))}
                  allowEmpty
                  onEmpty={() => setRyBreakFrom('')}
                  style={{ flex: 1, minWidth: 0 }}
                />
                <ClearableNumber
                  placeholder={t('graph.breakTo')}
                  value={ryBreakTo ? Number(ryBreakTo) : ''}
                  onChange={(v) => setRyBreakTo(String(v))}
                  allowEmpty
                  onEmpty={() => setRyBreakTo('')}
                  style={{ flex: 1, minWidth: 0 }}
                />
              </div>
            )}
          </>
        )}

        {/* ── Axis ticks: anchor + step; not for 3D ── */}
        {dimension !== '3d' && (
          <>
            <label className="panel-label" style={{ marginTop: 8, borderTop: '0.5px solid var(--border-tertiary)', paddingTop: 8 }}>{t('graph.ticks')}</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
              <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{axisXMarker}</span>
              <ClearableNumber
                placeholder={t('graph.tickAnchor')}
                value={xTickAnchor ? Number(xTickAnchor) : ''}
                onChange={(v) => setXTickAnchor(String(v))}
                allowEmpty
                onEmpty={() => setXTickAnchor('')}
                style={{ flex: 1, minWidth: 0 }}
              />
              <ClearableNumber
                placeholder={t('graph.tickStep')}
                value={xTickStep ? Number(xTickStep) : ''}
                onChange={(v) => setXTickStep(String(v))}
                allowEmpty
                onEmpty={() => setXTickStep('')}
                style={{ flex: 1, minWidth: 0 }}
              />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
              <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{axisYMarker}</span>
              <ClearableNumber
                placeholder={t('graph.tickAnchor')}
                value={yTickAnchor ? Number(yTickAnchor) : ''}
                onChange={(v) => setYTickAnchor(String(v))}
                allowEmpty
                onEmpty={() => setYTickAnchor('')}
                style={{ flex: 1, minWidth: 0 }}
              />
              <ClearableNumber
                placeholder={t('graph.tickStep')}
                value={yTickStep ? Number(yTickStep) : ''}
                onChange={(v) => setYTickStep(String(v))}
                allowEmpty
                onEmpty={() => setYTickStep('')}
                style={{ flex: 1, minWidth: 0 }}
              />
            </div>
            {showRightAxis && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span style={{ flex: '0 0 auto', minWidth: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>{t('graph.axisRight')}</span>
                <ClearableNumber
                  placeholder={t('graph.tickAnchor')}
                  value={ryTickAnchor ? Number(ryTickAnchor) : ''}
                  onChange={(v) => setRyTickAnchor(String(v))}
                  allowEmpty
                  onEmpty={() => setRyTickAnchor('')}
                  style={{ flex: 1, minWidth: 0 }}
                />
                <ClearableNumber
                  placeholder={t('graph.tickStep')}
                  value={ryTickStep ? Number(ryTickStep) : ''}
                  onChange={(v) => setRyTickStep(String(v))}
                  allowEmpty
                  onEmpty={() => setRyTickStep('')}
                  style={{ flex: 1, minWidth: 0 }}
                />
              </div>
            )}
          </>
        )}
        </>
        )}


        {/* ── Bar visual options (geometry / appearance / numeric labels) ──
            Only shown for bar-family chart types. Unset fields keep the
            render-time scientific defaults. */}
        {(effInspector === 'seriesGroup' || effInspector === 'series') && isBar && (
          <>
            <div style={{ borderTop: '0.5px solid var(--border-tertiary)', margin: '8px 0 4px' }} />
            <div className="panel-label" style={{ fontWeight: 600 }}>{t('graph.barSection')}</div>
            <div style={{ color: 'var(--text-tertiary)', fontSize: 11, marginBottom: 4 }}>{t('graph.barHint')}</div>

            {/* Geometry */}
            <label className="panel-label">{t('graph.barWidth')}</label>
            <ClearableNumber
              value={bar.width ?? ''}
              onChange={(v) => setBarOpt({ width: v })}
              allowEmpty
              onEmpty={() => setBarOpt({ width: undefined })}
              min={1}
              placeholder={t('graph.barWidthHint')}
              style={{ width: '100%' }}
            />
            <label className="panel-label" style={{ marginTop: 4 }}>{t('graph.barBorderRadius')}</label>
            <ClearableNumber
              value={bar.borderRadius ?? ''}
              onChange={(v) => setBarOpt({ borderRadius: v })}
              allowEmpty
              onEmpty={() => setBarOpt({ borderRadius: undefined })}
              min={0}
              placeholder="0"
              style={{ width: '100%' }}
            />

            {/* Appearance */}
            <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <label className="panel-label">{t('graph.barBorderColor')}</label>
                <ColorField
                  value={bar.borderColor ?? '#000000'}
                  onChange={(v) => setBarOpt({ borderColor: v })}
                  allowTransparent={false}
                />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <label className="panel-label">{t('graph.barBorderWidth')}</label>
                <ClearableNumber
                  value={bar.borderWidth ?? ''}
                  onChange={(v) => setBarOpt({ borderWidth: v })}
                  allowEmpty
                  onEmpty={() => setBarOpt({ borderWidth: undefined })}
                  min={0}
                  placeholder="0"
                  style={{ width: '100%' }}
                />
              </div>
            </div>
            <label className="panel-label" style={{ marginTop: 4 }}>{t('graph.barOpacity')}</label>
            <ClearableNumber
              value={bar.opacity == null ? '' : Math.round(bar.opacity * 100)}
              onChange={(v) => setBarOpt({ opacity: v / 100 })}
              allowEmpty
              onEmpty={() => setBarOpt({ opacity: undefined })}
              min={0}
              max={100}
              step={5}
              placeholder="100"
              style={{ width: '100%' }}
            />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 12px', marginTop: 6 }}>
              <label className="panel-check">
                <input type="checkbox" checked={!!bar.showBackground} onChange={(e) => setBarOpt({ showBackground: e.target.checked })} />
                {t('graph.barBackground')}
              </label>
              <label className="panel-check">
                <input type="checkbox" checked={!!bar.horizontal} onChange={(e) => setBarOpt({ horizontal: e.target.checked })} />
                {t('graph.barHorizontal')}
              </label>
            </div>
            {bar.showBackground && (
              <div style={{ marginTop: 4 }}>
                <label className="panel-label">{t('graph.barBgColor')}</label>
                <ColorField
                  value={bar.background ?? '#eeeeee'}
                  onChange={(v) => setBarOpt({ background: v })}
                  allowTransparent={false}
                />
              </div>
            )}

            {/* Numeric labels */}
            <div style={{ borderTop: '0.5px solid var(--border-tertiary)', margin: '8px 0 4px' }} />
            <label className="panel-check" style={{ marginBottom: 4 }}>
              <input type="checkbox" checked={!!bar.labelShow} onChange={(e) => setBarOpt({ labelShow: e.target.checked })} />
              {t('graph.barLabelShow')}
            </label>
            {bar.labelShow && (
              <>
                <div style={{ display: 'flex', gap: 4 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <label className="panel-label">{t('graph.barLabelPosition')}</label>
                    <GvSelect
                      value={bar.labelPosition ?? 'top'}
                      onChange={(v) => setBarOpt({ labelPosition: v as BarOptions['labelPosition'] })}
                      options={[
                        { value: 'top', label: t('graph.barLabelPos.top') },
                        { value: 'inside', label: t('graph.barLabelPos.inside') },
                        { value: 'bottom', label: t('graph.barLabelPos.bottom') },
                        { value: 'left', label: t('graph.barLabelPos.left') },
                        { value: 'right', label: t('graph.barLabelPos.right') },
                      ]}
                      style={{ width: '100%' }}
                    />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <label className="panel-label">{t('graph.barLabelRotate')}</label>
                    <ClearableNumber
                      value={bar.labelRotate ?? ''}
                      onChange={(v) => setBarOpt({ labelRotate: v })}
                      allowEmpty
                      onEmpty={() => setBarOpt({ labelRotate: undefined })}
                      placeholder="0"
                      style={{ width: '100%' }}
                    />
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <label className="panel-label">{t('graph.barLabelPrecision')}</label>
                    <ClearableNumber
                      value={bar.labelPrecision ?? ''}
                      onChange={(v) => setBarOpt({ labelPrecision: v })}
                      allowEmpty
                      onEmpty={() => setBarOpt({ labelPrecision: undefined })}
                      min={-1}
                      placeholder="auto"
                      style={{ width: '100%' }}
                    />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <label className="panel-label">{t('graph.barLabelFontSize')}</label>
                    <ClearableNumber
                      value={bar.labelFontSize ?? ''}
                      onChange={(v) => setBarOpt({ labelFontSize: v })}
                      allowEmpty
                      onEmpty={() => setBarOpt({ labelFontSize: undefined })}
                      min={6}
                      placeholder="12"
                      style={{ width: '100%' }}
                    />
                  </div>
                </div>
                <label className="panel-label" style={{ marginTop: 4 }}>{t('graph.barLabelColor')}</label>
                <ColorField
                  value={bar.labelColor ?? '#000000'}
                  onChange={(v) => setBarOpt({ labelColor: v })}
                  allowTransparent={false}
                />
              </>
            )}
          </>
        )}

        {/* ── Theme (GV-11): fonts / colors / palette ── */}
        {effInspector === 'axis' && (
        <>
        <div style={{ borderTop: '0.5px solid var(--border-tertiary)', margin: '8px 0 4px' }} />
        <label className="panel-label" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <Palette size={13} /> {t('graph.theme')}
        </label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <GvSelect
            value={theme.fontFamily ?? ''}
            options={[
              { value: '', label: t('graph.fontDefault') },
              { value: 'Arial, "Helvetica Neue", Helvetica, sans-serif', label: 'Arial' },
              { value: "'Times New Roman', Times, serif", label: 'Times New Roman' },
              { value: "'Helvetica Neue', Helvetica, sans-serif", label: 'Helvetica' },
              { value: "'Courier New', monospace", label: 'Courier New' },
              { value: 'Georgia, serif', label: 'Georgia' },
            ]}
            onChange={(v) => { setTheme((tt) => ({ ...tt, fontFamily: v || undefined })); markCustom() }}
          />
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
              {t('graph.fontSize')}
              <ClearableNumber min={8} max={32} value={theme.fontSize ?? ''} eagerClamp={false}
                placeholder="18"
                onChange={(v) => { setTheme((t) => ({ ...t, fontSize: v })); markCustom() }}
                style={{ width: 48, fontSize: 12, padding: '2px 4px' }}
              />
            </label>
            <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
              {t('graph.titleSize')}
              <ClearableNumber min={8} max={40} value={theme.titleFontSize ?? ''} eagerClamp={false}
                placeholder="24"
                onChange={(v) => { setTheme((t) => ({ ...t, titleFontSize: v })); markCustom() }}
                style={{ width: 48, fontSize: 12, padding: '2px 4px' }}
              />
            </label>
            <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
              {t('graph.axisLabelSize')}
              <ClearableNumber min={8} max={40} value={theme.axisLabelFontSize ?? ''} eagerClamp={false}
                placeholder="22"
                onChange={(v) => { setTheme((t) => ({ ...t, axisLabelFontSize: v })); markCustom() }}
                style={{ width: 48, fontSize: 12, padding: '2px 4px' }}
              />
            </label>
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
              {t('graph.titleColor')}
              <ColorField
                value={theme.titleColor ?? '#000000'}
                onChange={(v) => { setTheme((t) => ({ ...t, titleColor: v })); markCustom() }}
                allowTransparent={false}
              />
            </label>
            <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
              {t('graph.axisColor')}
              <ColorField
                value={theme.axisColor ?? '#000000'}
                onChange={(v) => { setTheme((t) => ({ ...t, axisColor: v })); markCustom() }}
                allowTransparent={false}
              />
            </label>
            <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
              {t('graph.gridColor')}
              <ColorField
                value={theme.gridColor ?? '#E8E8E8'}
                onChange={(v) => { setTheme((t) => ({ ...t, gridColor: v })); markCustom() }}
                allowTransparent={false}
              />
            </label>
          </div>

          {/* ── 模板 (nested sub-group under Theme) ── */}
          <div style={{ borderTop: '0.5px solid var(--border-tertiary)', marginTop: 8, paddingTop: 4, paddingLeft: 6 }}>
            <label className="panel-label" style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4, fontSize: 11, color: 'var(--text-secondary)' }}>
              {t('graph.templates')}
            </label>
            <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <GvSelect
                value={activeTplId}
                style={{ flex: 1, minWidth: 0 }}
                options={[
                  { value: '', label: t('graph.tplCustom') },
                  ...BUILTIN_TEMPLATES.map((tmpl) => ({ value: tmpl.id, label: tmpl.name, group: t('graph.tplBuiltin') })),
                  ...tplList.map((tmpl) => ({ value: tmpl.id, label: tmpl.name, group: t('graph.tplMine') })),
                ]}
                onChange={(v) => {
                  if (!v) { setActiveTplId(''); return }
                  const allTpls = [...BUILTIN_TEMPLATES, ...listTemplates()]
                  const tpl = allTpls.find((x) => x.id === v)
                  if (!tpl) return
                  setActiveTplId(v)
                  const newCfg = applyTemplate(tpl, currentPlotConfig(), !!tpl.builtin)
                  setTheme(newCfg.theme ?? {})
                  if (tpl.builtin) {
                    const pal = newCfg.theme?.palette
                    if (pal && pal.length) setSeriesStyles((prev) => recolorSeriesByPalette(prev, recolorIds, pal))
                    return
                  }
                  setChartType(newCfg.chartType)
                  setDimension(newCfg.dimension ?? '2d')
                  setSeriesStyles(newCfg.seriesStyles ?? {})
                  setTitle(newCfg.title)
                  setShowTitle(newCfg.showTitle ?? true)
                  setXLabel(newCfg.xLabel)
                  setYLabel(newCfg.yLabel)
                  setXLabelRotate(newCfg.xLabelRotate != null ? String(newCfg.xLabelRotate) : '')
                  setYLabelRotate(newCfg.yLabelRotate != null ? String(newCfg.yLabelRotate) : '')
                  setZLabel(newCfg.zLabel ?? '')
                  setLegend(newCfg.legend)
                  setLegendVertical(newCfg.legendVertical ?? false)
                  setGrid(newCfg.grid)
                  setGridX(newCfg.gridX ?? newCfg.grid)
                  setGridY(newCfg.gridY ?? newCfg.grid)
                  setXLog(newCfg.xLog ?? false)
                  setYLog(newCfg.yLog ?? false)
                  setZLog(newCfg.zLog ?? false)
                  setPlotW(newCfg.plotWidth ?? 728)
                  setPlotH(newCfg.plotHeight ?? 600)
                  setPlotLeft(newCfg.plotLeft ?? 64)
                  setPlotTop(newCfg.plotTop ?? 44)
                  setPlotAreaW(newCfg.plotAreaW ?? 600)
                  setPlotAreaH(newCfg.plotAreaH ?? 480)
                  setLegendLeft(newCfg.legendLeft ?? null)
                  setLegendTop(newCfg.legendTop ?? null)
                  setLegendW(newCfg.legendW != null ? String(newCfg.legendW) : '')
                  setLegendH(newCfg.legendH != null ? String(newCfg.legendH) : '')
                  setXMin(newCfg.xMin != null ? String(newCfg.xMin) : '')
                  setXMax(newCfg.xMax != null ? String(newCfg.xMax) : '')
                  setYMin(newCfg.yMin != null ? String(newCfg.yMin) : '')
                  setYMax(newCfg.yMax != null ? String(newCfg.yMax) : '')
                  setZMin(newCfg.zMin != null ? String(newCfg.zMin) : '')
                  setZMax(newCfg.zMax != null ? String(newCfg.zMax) : '')
                  setXBreakFrom(newCfg.xBreak?.from != null ? String(newCfg.xBreak.from) : '')
                  setXBreakTo(newCfg.xBreak?.to != null ? String(newCfg.xBreak.to) : '')
                  setYBreakFrom(newCfg.yBreak?.from != null ? String(newCfg.yBreak.from) : '')
                  setYBreakTo(newCfg.yBreak?.to != null ? String(newCfg.yBreak.to) : '')
                  setXTickAnchor(newCfg.xTickAnchor != null ? String(newCfg.xTickAnchor) : '')
                  setXTickStep(newCfg.xTickStep != null ? String(newCfg.xTickStep) : '')
                  setYTickAnchor(newCfg.yTickAnchor != null ? String(newCfg.yTickAnchor) : '')
                  setYTickStep(newCfg.yTickStep != null ? String(newCfg.yTickStep) : '')
                  const ryT = newCfg.yAxisR
                  setRyLabel(ryT?.label ?? '')
                  setRyLog(!!ryT?.log)
                  setRyMin(ryT?.min != null ? String(ryT.min) : '')
                  setRyMax(ryT?.max != null ? String(ryT.max) : '')
                  setRyBreakFrom(ryT?.break?.from != null ? String(ryT.break.from) : '')
                  setRyBreakTo(ryT?.break?.to != null ? String(ryT.break.to) : '')
                  setRyTickAnchor(ryT?.tickAnchor != null ? String(ryT.tickAnchor) : '')
                  setRyTickStep(ryT?.tickStep != null ? String(ryT.tickStep) : '')
                }}
              />
              <button
                type="button"
                className="panel-btn"
                onClick={() => setSavingOpen((s) => !s)}
                style={{ fontSize: 12, padding: '3px 8px', whiteSpace: 'nowrap', flexShrink: 0 }}
                title={t('graph.tplSave')}
              >
                <Save size={12} />
              </button>
              {activeTplId && !BUILTIN_TEMPLATES.some((tt) => tt.id === activeTplId) && (
                <button
                  type="button"
                  onClick={() => { deleteTemplate(activeTplId); setTplList(listTemplates()); setActiveTplId('') }}
                  title={t('common.delete')}
                  style={{ border: 'none', background: 'transparent', color: 'var(--text-tertiary)', cursor: 'pointer', padding: '0 2px', fontSize: 12, flexShrink: 0 }}
                >
                  <X size={12} />
                </button>
              )}
            </div>
            {savingOpen && (
              <div style={{ display: 'flex', gap: 4, marginTop: 4, alignItems: 'center' }}>
                <input
                  className="fill"
                  value={tplName}
                  autoFocus
                  onChange={(e) => setTplName(e.target.value)}
                  placeholder={t('graph.tplNamePlaceholder')}
                  style={{ flex: 1, fontSize: 12, padding: '3px 6px', minWidth: 0 }}
                  onKeyDown={(e) => { if (e.key === 'Enter') confirmSave() }}
                />
                <button
                  type="button"
                  className="panel-btn"
                  disabled={!tplName.trim()}
                  onClick={confirmSave}
                  style={{ fontSize: 12, padding: '3px 8px', whiteSpace: 'nowrap', flexShrink: 0 }}
                >✓</button>
                <button
                  type="button"
                  className="panel-btn"
                  onClick={() => { setSavingOpen(false); setTplName('') }}
                  style={{ fontSize: 12, padding: '3px 8px', whiteSpace: 'nowrap', flexShrink: 0 }}
                >✕</button>
              </div>
            )}
          </div>
        </div>

        </>)}

        {/* ── LEGEND inspector (#1359 round 2): the legend is its own object,
            so its properties live in their own section — position, AREA size
            (NOT marker size), vertical stacking, visibility. Opened by
            clicking the 图例 row in the Outliner or the dashed frame on the
            canvas. */}
        {effInspector === 'legend' && (
        <>
        <label className="panel-label">{t('graph.legendPos')}</label>
        <div style={{ display: 'flex', gap: 4, maxWidth: 150 }}>
          {/* Empty = auto (#1367): the legend then sits inside the axes
              rectangle. Dragging the legend on the canvas writes explicit
              values here. */}
          <ClearableNumber
            placeholder={t('graph.auto')}
            value={legendLeft ?? ''}
            onChange={(v) => setLegendLeft(v)}
            onEmpty={() => setLegendLeft(null)}
            allowEmpty
            eagerClamp={false}
            style={{ flex: 1, minWidth: 0 }}
          />
          <span style={{ lineHeight: '24px', color: '#999' }}>×</span>
          <ClearableNumber
            placeholder={t('graph.auto')}
            value={legendTop ?? ''}
            onChange={(v) => setLegendTop(v)}
            onEmpty={() => setLegendTop(null)}
            allowEmpty
            eagerClamp={false}
            style={{ flex: 1, minWidth: 0 }}
          />
        </div>

        {/* The legend BLOCK's max width / height — this is the legend AREA
            size, NOT the marker (icon) box. Width caps the horizontal wrap
            width; height caps a vertical stack. Empty = auto (content-sized,
            the historical behaviour). */}
        <label className="panel-label">{t('graph.legendArea')}</label>
        <div style={{ display: 'flex', gap: 4, maxWidth: 150 }}>
          <ClearableNumber
            placeholder={t('graph.auto')}
            value={legendW !== '' ? Number(legendW) : ''}
            onChange={(v) => setLegendW(v !== '' ? String(Math.max(20, Math.round(v))) : '')}
            onEmpty={() => setLegendW('')}
            allowEmpty
            min={20}
            // eagerClamp=false: typing "300" starts with "3" < min 20 — eager
            // clamping would rewrite it to "20" and the next digits append
            // ("2000"). Clamp defers to blur (already re-clamped in onChange).
            eagerClamp={false}
            style={{ flex: 1, minWidth: 0 }}
          />
          <span style={{ lineHeight: '24px', color: '#999' }}>×</span>
          <ClearableNumber
            placeholder={t('graph.auto')}
            value={legendH !== '' ? Number(legendH) : ''}
            onChange={(v) => setLegendH(v !== '' ? String(Math.max(20, Math.round(v))) : '')}
            onEmpty={() => setLegendH('')}
            allowEmpty
            min={20}
            eagerClamp={false}
            style={{ flex: 1, minWidth: 0 }}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 12px', marginTop: 8 }}>
          <label className="panel-check">
            {/* Mirrors and drives the Outliner 图例 row's eye toggle —
                cfg.legend stays for old saved configs. */}
            <input
              type="checkbox"
              checked={legend && layerVis['legend'] !== false}
              onChange={(e) => {
                const on = e.target.checked
                if (!on && legend) setLegend(false) // 保险：关掉时同步旧 flag
                if (on) setLegend(true)
                setLayerVis((v) => ({ ...v, legend: on }))
              }}
            />
            {t('graph.showLegend')}
          </label>
          <label className="panel-check">
            <input type="checkbox" checked={legendVertical} onChange={(e) => setLegendVertical(e.target.checked)} />
            {t('graph.legendVertical')}
          </label>
        </div>
        </>)}

        {chartType === 'heatmap' && (
          <>
            <label className="panel-label">{t('graph.zValueCol')}</label>
            <GvSelect
              value={zId}
              style={{ width: '100%' }}
              options={[
                { value: '', label: t('graph.select') },
                ...(dataset?.columns ?? []).filter((c) => c.type === 'number' && c.id !== xId).map((c) => ({ value: c.id, label: c.name })),
              ]}
              onChange={setZId}
            />
          </>
        )}

        {(effInspector === 'seriesGroup' || effInspector === 'series') && (
          <>

        <label className="panel-label">{t('graph.errorBars')}</label>
        {yIds.length === 0 && (
          <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>{t('graph.selectYFirst')}</div>
        )}
        {yIds.map((yId) => {
          const yCol = dataset?.columns.find((c) => c.id === yId)
          // Follows the global 标签行/标题行 name-mode (#1366).
          const yName = yCol ? gvColNameByMode(yCol, yNameMode) : yId
          const opts = (dataset?.columns ?? []).filter((c) => c.type === 'number' && c.id !== yId)
          return (
            <div key={yId} className="err-row">
              <span className="err-row-name" title={yName}>{yName}</span>
              <GvSelect
                value={errCols[yId] ?? ''}
                style={{ flex: 1, minWidth: 0 }}
                // Filterable (#1368) — type to narrow long column lists.
                filterable
                filterPlaceholder={t('select.filterPlaceholder')}
                filterNoMatch={t('select.filterNoMatch')}
                options={[
                  { value: '', label: t('dataviewer.none') },
                  ...opts.map((o) => ({ value: o.id, label: t('dataviewer.errAs').replace('{name}', gvColNameByMode(o, yNameMode)) })),
                ]}
                onChange={(v) => setErrCol(yId, v)}
              />
            </div>
          )
        })}

        <label className="panel-label" style={{ marginTop: 10 }}>{t('graph.seriesAppearance')}</label>
        {yIds.length === 0 && (
          <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>{t('graph.selectYFirst')}</div>
        )}
        {seriesScope.map((yId) => {
          const yCol = dataset?.columns.find((c) => c.id === yId)
          const yName = yCol?.label || (yCol?.name ?? yId)
          const st = seriesStyles[yId] ?? {}
          // Effective per-series chart type (override wins over the graph
          // default). Marker / line / smoothing controls only apply to the
          // line family — a bar has no markers or connecting line, so those
          // controls were dead on bar series (user bug #1332). The graph
          // default may ALSO be one of the dedicated bar builders
          // ('bar-cat' / 'grouped-bar') which SERIES_CHART_TYPES doesn't list —
          // those hid nothing and every line control leaked back onto bar
          // series (user bug #1334). Match the full bar family.
          const effT: string = st.chartType && SERIES_CHART_TYPES.some((x) => x.value === st.chartType)
            ? st.chartType
            : (chartType as string)
          const barEff = effT === 'bar' || effT === 'stacked-bar' || effT === 'bar-cat' || effT === 'grouped-bar'
          return (
            <div key={yId} className="series-style-block">
              <div className="series-style-head">
                <ColorField
                  value={st.color ?? PALETTE[yIds.indexOf(yId) % PALETTE.length]}
                  onChange={(v) => setSeriesStyle(yId, { color: v })}
                  allowTransparent={false}
                />
                <span className="series-style-name" title={yName}>{yName}</span>
              </div>
              {/* Label (category) column per series (#1365): re-bindable here,
                  same mapping the plot console writes at creation time. Any
                  other column qualifies — text or numeric. Empty = none. */}
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, marginTop: 4 }}>
                <span>{t('graph.labelColumn')}</span>
                <GvSelect
                  value={labelColsUi[yId] ?? ''}
                  style={{ flex: 1, minWidth: 0 }}
                  title={t('dataviewer.labelCol')}
                  // Filterable (#1368) — type to narrow long column lists.
                  filterable
                  filterPlaceholder={t('select.filterPlaceholder')}
                  filterNoMatch={t('select.filterNoMatch')}
                  options={[
                    { value: '', label: t('dataviewer.errorNone') },
                    // Column names follow the global name-mode band (#1366).
                    ...(dataset?.columns ?? [])
                      .filter((c) => c.id !== yId)
                      .map((o) => ({ value: o.id, label: gvColNameByMode(o, yNameMode) })),
                  ]}
                  onChange={(v) => {
                    setLabelColsUi((m) => {
                      const n = { ...m }
                      if (v) n[yId] = v
                      else delete n[yId]
                      return n
                    })
                  }}
                />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, marginTop: 4 }}>
                <span>{t('graph.typeLabel')}</span>
                <GvSelect
                  value={st.chartType ?? chartType}
                  style={{ flex: 1, minWidth: 0 }}
                  title={t('graph.overrideHint')}
                  options={SERIES_CHART_TYPES.map((tt) => ({ value: tt.value, label: chartLabels[tt.value] ?? tt.label }))}
                  onChange={(v) =>
                    setSeriesStyle(yId, {
                      chartType: v === chartType ? undefined : (v as any),
                    })
                  }
                />
              </label>
              <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>
                {t('graph.typeFallback')}
              </div>
              {!barEff && (
              <div className="series-style-grid">
                <label>
                  <span>{t('graph.marker')}</span>
                  <GvSelect
                    value={st.marker ?? 'circle'}
                    options={[
                      { value: 'circle', label: t('graph.marker.circle') },
                      { value: 'square', label: t('graph.marker.square') },
                      { value: 'roundRect', label: t('graph.marker.roundRect') },
                      { value: 'triangle', label: t('graph.marker.triangle') },
                      { value: 'diamond', label: t('graph.marker.diamond') },
                      { value: 'pin', label: t('graph.marker.pin') },
                      { value: 'arrow', label: t('graph.marker.arrow') },
                      { value: 'emptyCircle', label: t('graph.marker.emptyCircle') },
                      { value: 'emptySquare', label: t('graph.marker.emptySquare') },
                      { value: 'emptyTriangle', label: t('graph.marker.emptyTriangle') },
                      { value: 'emptyDiamond', label: t('graph.marker.emptyDiamond') },
                      { value: 'none', label: t('graph.marker.none') },
                    ]}
                    onChange={(v) => setSeriesStyle(yId, { marker: v as any })}
                  />
                </label>
                <label>
                  <span>{t('graph.size')}</span>
                  <ClearableNumber
                    min={1}
                    max={40}
                    value={st.markerSize ?? 6}
                    onChange={(v) => setSeriesStyle(yId, { markerSize: v })}
                  />
                </label>
                <label>
                  <span>{t('graph.line')}</span>
                  <GvSelect
                    value={st.lineType ?? 'solid'}
                    options={[
                      { value: 'solid', label: t('graph.line.solid') },
                      { value: 'dashed', label: t('graph.line.dashed') },
                      { value: 'dotted', label: t('graph.line.dotted') },
                    ]}
                    onChange={(v) => setSeriesStyle(yId, { lineType: v as any })}
                  />
                </label>
                <label>
                  <span>{t('graph.width')}</span>
                  <ClearableNumber
                    min={0.5}
                    max={10}
                    step={0.5}
                    value={st.lineWidth ?? 2}
                    onChange={(v) => setSeriesStyle(yId, { lineWidth: v })}
                  />
                </label>
                <label>
                  <span>{t('graph.yOffset')}</span>
                  <ClearableNumber
                    allowEmpty
                    value={st.yOffset ?? 0}
                    onEmpty={() => setSeriesStyle(yId, { yOffset: undefined })}
                    onChange={(v) => setSeriesStyle(yId, { yOffset: v })}
                  />
                </label>
              </div>
              )}
              {barEff && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, marginTop: 4 }}>
                  <span>{t('graph.yOffset')}</span>
                  <ClearableNumber
                    allowEmpty
                    value={st.yOffset ?? 0}
                    onEmpty={() => setSeriesStyle(yId, { yOffset: undefined })}
                    onChange={(v) => setSeriesStyle(yId, { yOffset: v })}
                  />
                </label>
              )}
              <div style={{ display: 'flex', gap: 10, marginTop: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                  <span>{t('graph.axis')}</span>
                  <GvSelect
                    value={yAxisSide[yId] ?? 'left'}
                    options={[
                      { value: 'left', label: t('graph.axis.left') },
                      { value: 'right', label: t('graph.axis.right') },
                    ]}
                    onChange={(v) => setYAxisSide((s) => ({ ...s, [yId]: v as 'left' | 'right' }))}
                  />
                </label>
                {!barEff && (
                <label className="panel-check" style={{ margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={st.smooth ?? false}
                    onChange={(e) => setSeriesStyle(yId, { smooth: e.target.checked })}
                  />
                  {t('graph.smooth')}
                </label>
                )}
              </div>
              {!barEff && (
              <label className="panel-check" style={{ marginTop: 4 }}>
                <input
                  type="checkbox"
                  checked={st.showMarker ?? true}
                  onChange={(e) => setSeriesStyle(yId, { showMarker: e.target.checked })}
                />
                {t('graph.showMarkers')}
              </label>
              )}
            </div>
          )
        })}

        </>)}

        {effInspector === 'baseline' && (() => {
          const bl = baselines.find((b) => b.id === selectedBaselineId)
          if (!bl) return null
          const patch = (p: Partial<BaselineOverlay>) =>
            commitBaselines(baselines.map((b) => (b.id === bl.id ? { ...b, ...p } : b)))
          return (
            <>
              <label className="panel-label" style={{ marginTop: 8, borderTop: '0.5px solid var(--border-tertiary)', paddingTop: 8 }}>{t('graph.baselineProps')}</label>

              {/* Source series the baseline is drawn over / subtracted from */}
              <label className="panel-label">{t('graph.baselineSeries')}</label>
              <select value={bl.seriesId} onChange={(e) => patch({ seriesId: e.target.value })} style={GV_SELECT_STYLE}>
                {yIds.map((yId) => {
                  const col = dataset?.columns.find((c) => c.id === yId)
                  return <option key={yId} value={yId}>{col?.label || (col?.name ?? yId)}</option>
                })}
              </select>

              {/* Baseline model */}
              <label className="panel-label">{t('graph.baselineModel')}</label>
              <select
                value={bl.model}
                onChange={(e) => patch({ model: e.target.value as BaselineModel })}
                style={GV_SELECT_STYLE}
              >
                <option value="linear">{t('graph.baselineLinear')}</option>
                <option value="poly">{t('graph.baselinePoly')}</option>
                <option value="spline">{t('graph.baselineSpline')}</option>
                <option value="rubberband">{t('graph.baselineRubberband')}</option>
                <option value="shirley">{t('graph.baselineShirley')}</option>
              </select>

              {/* Polynomial order — only relevant for the poly model */}
              {bl.model === 'poly' && (
                <>
                  <label className="panel-label">{t('graph.baselinePolyOrder')}</label>
                  <ClearableNumber
                    value={bl.polyOrder ?? 2}
                    min={1}
                    max={12}
                    step={1}
                    onChange={(v) => patch({ polyOrder: Math.max(1, Math.min(12, Math.round(v))) })}
                    style={{ width: '100%' }}
                  />
                </>
              )}

              {/* Auto anchor detection — picks the lowest spectrum point per
                  segment so a poly / spline / linear baseline tracks the real
                  data bottom. Hidden for rubberband / shirley (already auto). */}
              {(bl.model === 'linear' || bl.model === 'poly' || bl.model === 'spline') && (() => {
                const autoCount =
                  bl.model === 'linear' ? 2
                  : bl.model === 'poly' ? Math.max(3, Math.min(8, (bl.polyOrder ?? 2) + 1))
                  : 5
                const onAuto = () => {
                  const xColObj = dataset?.columns.find((c) => c.id === xId)
                  const xVals = (xColObj?.values ?? []).map(Number)
                  const yColObj = dataset?.columns.find((c) => c.id === bl.seriesId)
                  const yVals = (yColObj?.values ?? []).map(Number)
                  const cur =
                    bl.points && bl.points.length >= 2 ? bl.points
                    : bl.x0 != null && bl.x1 != null ? [{ x: bl.x0, y: bl.y0 ?? 0 }, { x: bl.x1, y: bl.y1 ?? 0 }]
                    : []
                  if (cur.length < 2) return
                  const xa = cur[0].x
                  const xb = cur[cur.length - 1].x
                  const anchors = autoBaselineAnchors(xVals, yVals, xa, xb, autoCount)
                  if (anchors.length >= 2) patch({ points: anchors })
                }
                return (
                  <button className="btn-small" style={{ marginTop: 8 }} onClick={onAuto} title={t('graph.baselineAuto')}>
                    {t('graph.baselineAuto')}
                  </button>
                )
              })()}

              {/* Anchor points in DATA-space coordinates (match the chart axes).
                  rubberband / shirley use exactly two endpoints (left & right);
                  other models may carry an arbitrary anchor set (min 2). */}
              <label className="panel-label">
                {bl.model === 'rubberband' || bl.model === 'shirley'
                  ? t('graph.baselineRange')
                  : t('graph.baselinePoints')}
              </label>
              {(() => {
                const fixedTwo = bl.model === 'rubberband' || bl.model === 'shirley'
                const rawPts: { x: number; y: number }[] =
                  bl.points && bl.points.length >= 2
                    ? bl.points
                    : bl.x0 != null && bl.x1 != null
                      ? [
                          { x: bl.x0, y: bl.y0 ?? 0 },
                          { x: bl.x1, y: bl.y1 ?? 0 },
                        ]
                      : []
                const setPt = (i: number, key: 'x' | 'y', val: number) => {
                  const next = rawPts.map((p, idx) => (idx === i ? { ...p, [key]: val } : p))
                  patch({ points: next })
                }
                if (fixedTwo) {
                  const a = rawPts[0]
                  const b = rawPts[rawPts.length - 1]
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>x₀</div>
                          <ClearableNumber value={a.x} onChange={(v) => setPt(0, 'x', v)} style={{ width: '100%' }} />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>y₀</div>
                          <ClearableNumber value={a.y} onChange={(v) => setPt(0, 'y', v)} style={{ width: '100%' }} />
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>x₁</div>
                          <ClearableNumber value={b.x} onChange={(v) => setPt(rawPts.length - 1, 'x', v)} style={{ width: '100%' }} />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>y₁</div>
                          <ClearableNumber value={b.y} onChange={(v) => setPt(rawPts.length - 1, 'y', v)} style={{ width: '100%' }} />
                        </div>
                      </div>
                    </div>
                  )
                }
                return (
                  <>
                    {rawPts.map((p, i) => (
                      <div key={i} style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 4 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>{`x${i}`}</div>
                          <ClearableNumber value={p.x} onChange={(v) => setPt(i, 'x', v)} style={{ width: '100%' }} />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>{`y${i}`}</div>
                          <ClearableNumber value={p.y} onChange={(v) => setPt(i, 'y', v)} style={{ width: '100%' }} />
                        </div>
                        {rawPts.length > 2 && (
                          <button
                            className="btn-icon"
                            title={t('graph.removePoint')}
                            onClick={() => patch({ points: rawPts.filter((_, idx) => idx !== i) })}
                            style={{ flex: '0 0 auto', padding: '2px 6px', lineHeight: 1 }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      className="btn-small"
                      style={{ marginTop: 4 }}
                      onClick={() => {
                        const last = rawPts[rawPts.length - 1]
                        patch({ points: [...rawPts, { x: last.x + 1, y: last.y }] })
                      }}
                    >
                      {t('graph.addPoint')}
                    </button>
                  </>
                )
              })()}

              {/* Subtracted: plot the corrected series (raw − baseline). */}
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
                <input type="checkbox" checked={!!bl.subtracted} onChange={(e) => patch({ subtracted: e.target.checked })} />
                <span>{t('graph.baselineSubtract')}</span>
              </label>

              {/* Color */}
              <ColorField label={t('graph.baselineColor')} value={bl.color} onChange={(v) => patch({ color: v })} />

              {/* Visibility */}
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
                <input type="checkbox" checked={bl.visible !== false} onChange={(e) => patch({ visible: e.target.checked })} />
                <span>{t('graph.visible')}</span>
              </label>

              <button className="btn-danger" style={{ marginTop: 12 }} onClick={() => deleteSelectedBaseline()}>
                {t('graph.deleteBaseline')}
              </button>
            </>
          )
        })()}

        {effInspector === 'deriv' && (() => {
          const dv = derivs.find((d) => d.id === selectedDerivId)
          if (!dv) return null
          const patch = (p: Partial<DerivOverlay>) =>
            commitDerivs(derivs.map((d) => (d.id === dv.id ? { ...d, ...p } : d)))
          return (
            <>
              <label className="panel-label" style={{ marginTop: 8, borderTop: '0.5px solid var(--border-tertiary)', paddingTop: 8 }}>{t('graph.derivProps')}</label>

              {/* Source series the derivative is computed from */}
              <label className="panel-label">{t('graph.derivSeries')}</label>
              <select value={dv.seriesId} onChange={(e) => patch({ seriesId: e.target.value })} style={GV_SELECT_STYLE}>
                {yIds.map((yId) => {
                  const col = dataset?.columns.find((c) => c.id === yId)
                  return <option key={yId} value={yId}>{col?.label || (col?.name ?? yId)}</option>
                })}
              </select>

              {/* Derivative order: 1st (dy/dx) or 2nd (d²y/dx²) */}
              <label className="panel-label">{t('graph.derivOrder')}</label>
              <select
                value={dv.order}
                onChange={(e) => patch({ order: (e.target.value === '2' ? 2 : 1) as 1 | 2 })}
                style={GV_SELECT_STYLE}
              >
                <option value={1}>{t('graph.derivOrder1')}</option>
                <option value={2}>{t('graph.derivOrder2')}</option>
              </select>

              {/* Smoothing window — an odd integer >= 3; 0 / 1 = no smoothing */}
              <label className="panel-label">{t('graph.derivSmooth')}</label>
              <ClearableNumber
                value={dv.smoothWindow ?? 0}
                min={0}
                max={15}
                step={2}
                onChange={(v) => {
                  const w = Math.max(0, Math.min(15, Math.round(v)))
                  // Only store an explicit window when odd and >= 3.
                  patch({ smoothWindow: w >= 3 && w % 2 === 1 ? w : undefined })
                }}
                style={{ width: '100%' }}
              />
              <div className="fit-hint">{t('graph.derivSmoothHint')}</div>

              {/* Color */}
              <ColorField label={t('graph.derivColor')} value={dv.color} onChange={(v) => patch({ color: v })} />

              {/* Visibility */}
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
                <input type="checkbox" checked={dv.visible !== false} onChange={(e) => patch({ visible: e.target.checked })} />
                <span>{t('graph.visible')}</span>
              </label>

              <button className="btn-danger" style={{ marginTop: 12 }} onClick={() => deleteSelectedDeriv()}>
                {t('graph.deleteDeriv')}
              </button>
            </>
          )
        })()}

        {effInspector === 'tangent' && (() => {
          const tg = tangents.find((t) => t.id === selectedTangentId)
          if (!tg) return null
          const patch = (p: Partial<TangentOverlay>) =>
            commitTangents(tangents.map((t) => (t.id === tg.id ? { ...t, ...p } : t)))
          return (
            <>
              <label className="panel-label" style={{ marginTop: 8, borderTop: '0.5px solid var(--border-tertiary)', paddingTop: 8 }}>{t('graph.tangentProps')}</label>

              {/* Source series the tangent is drawn over */}
              <label className="panel-label">{t('graph.tangentSeries')}</label>
              <select value={tg.seriesId} onChange={(e) => patch({ seriesId: e.target.value })} style={GV_SELECT_STYLE}>
                {yIds.map((yId) => {
                  const col = dataset?.columns.find((c) => c.id === yId)
                  return <option key={yId} value={yId}>{col?.label || (col?.name ?? yId)}</option>
                })}
              </select>

              {/* Tangent X — the data-X of the tangent point. Defaults to the
                  series midpoint; editable here to fine-tune the contact point.
                  The dropper button re-anchors the tangent by clicking a data
                  point on the plot (mirrors the tangent creation pick flow) and
                  is aligned with the X input on the same row. */}
              <label className="panel-label">{t('graph.tangentX')}</label>
              <div style={{ display: 'flex', alignItems: 'stretch', gap: 8 }}>
                <ClearableNumber
                  value={tg.x}
                  onChange={(v) => patch({ x: Number.isFinite(v) ? v : 0 })}
                  style={{ flex: 1, minWidth: 0 }}
                />
                <button
                  type="button"
                  title={t('graph.pickTangentPoint')}
                  aria-label={t('graph.pickTangentPoint')}
                  onClick={() => {
                    const next = !tangentEditPicking
                    setTangentEditPicking(next)
                    tangentEditPickingRef.current = next
                  }}
                  style={{
                    flex: '0 0 auto',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '0 8px',
                    border: '0.5px solid var(--border-secondary)',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-primary)',
                    color: 'var(--text-primary)',
                    cursor: 'pointer',
                    ...(tangentEditPicking
                      ? {
                          borderColor: 'var(--accent)',
                          color: 'var(--accent)',
                          background: 'var(--accent-soft, rgba(40,184,148,0.12))',
                        }
                      : {}),
                  }}
                >
                  <Pipette size={18} />
                </button>
              </div>
              <div className="fit-hint">{t('graph.tangentXHint')}</div>
              {tangentEditPicking && (
                <div className="fit-hint" style={{ color: 'var(--accent)' }}>
                  {t('graph.pickTangentPointHint')}
                </div>
              )}

              {/* Color */}
              <ColorField label={t('graph.tangentColor')} value={tg.color} onChange={(v) => patch({ color: v })} />

              {/* Visibility */}
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
                <input type="checkbox" checked={tg.visible !== false} onChange={(e) => patch({ visible: e.target.checked })} />
                <span>{t('graph.visible')}</span>
              </label>

              <button className="btn-danger" style={{ marginTop: 12 }} onClick={() => deleteSelectedTangent()}>
                {t('graph.deleteTangent')}
              </button>
            </>
          )
        })()}

        {effInspector === 'shape' && (
          <>
            {(() => {
              const sh = shapes.find((s) => s.id === selectedShapeId)
              if (!sh) return null
              const patch = (p: Partial<GvShape>) =>
                commitShapes(shapes.map((s) => (s.id === sh.id ? { ...s, ...p } : s)))
              const isLine = sh.type === 'line' || sh.type === 'arrow'
              const ref = refXY(shapeRefPoint, sh)
              const GV_ARROW_TYPES = ['triangle', 'triangleOpen', 'stealth', 'diamond', 'circle', 'circleOpen', 'reverseV', 'sharp'] as const
              // ---- GraphViewer 文本格式工具栏：对齐 Canvas 的 B / I / U / 上标 / 下标 ----
              // 按钮高亮状态从当前选中文本图形派生；点击调用组件级 gvToggleTextFormat
              // （与键盘快捷键共用同一逻辑）。
              const text = sh.text ?? ''
              // Highlight reflects the current selection / caret context (mirrors
              // Canvas): when editing with a selection, the flag is on only if the
              // whole selection has it; a collapsed caret looks at the char there;
              // otherwise the whole object's effective style is used.
              const editing = editingTextId === sh.id
              let hs = 0
              let he = text.length
              // Highlight tracks the persistent selection mirror (editSelRef), the
              // same source gvToggleTextFormat uses — so it stays correct even if
              // focus briefly leaves the overlay when a panel button is clicked.
              if (editing) {
                const a = editSelRef.current.start
                const b = editSelRef.current.end
                if (a !== b) {
                  hs = Math.min(a, b)
                  he = Math.max(a, b)
                } else {
                  hs = a
                  he = Math.min(a + 1, text.length)
                }
              }
              // When the caret is collapsed and a pending typing style is active, the
              // highlight reflects that pending style (what the next chars will get),
              // mirroring Canvas's pending-style indicator on a collapsed i-text caret.
              const effPending =
                editing && editSelRef.current.start === editSelRef.current.end ? pendingStyle : null
              const textFmtOn: Record<GvTextFormatKind, boolean> = {
                bold: effPending ? styleFlag(effPending, 'bold') : rangeHasStyle(sh, hs, he, 'bold'),
                italic: effPending ? styleFlag(effPending, 'italic') : rangeHasStyle(sh, hs, he, 'italic'),
                underline: effPending ? styleFlag(effPending, 'underline') : rangeHasStyle(sh, hs, he, 'underline'),
                superscript: effPending ? styleFlag(effPending, 'superscript') : rangeHasStyle(sh, hs, he, 'superscript'),
                subscript: effPending ? styleFlag(effPending, 'subscript') : rangeHasStyle(sh, hs, he, 'subscript'),
              }
              return (
                <>
                  <label className="panel-label" style={{ marginTop: 8, borderTop: '0.5px solid var(--border-tertiary)', paddingTop: 8 }}>{t('graph.shapeProps')}</label>

                  {/* 位置：9 宫格参考点 + X / Y（对齐 Canvas） */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, maxWidth: 176, marginTop: 4 }}>
                    <label className="panel-label" style={{ marginTop: 0 }}>{t('canvas.position')}</label>
                    <GvRefPointPicker value={shapeRefPoint} onChange={setShapeRefPoint} title={t('canvas.refPoint')} />
                  </div>
                  <div style={{ display: 'flex', gap: 6, maxWidth: 176 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>X</div>
                      <ClearableNumber value={Math.round(ref.x)} onChange={(v) => patch({ ...setRefXY(shapeRefPoint, sh, Math.round(v), ref.y) })} style={{ width: '100%' }} />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>Y</div>
                      <ClearableNumber value={Math.round(ref.y)} onChange={(v) => patch({ ...setRefXY(shapeRefPoint, sh, ref.x, Math.round(v)) })} style={{ width: '100%' }} />
                    </div>
                  </div>

                  {/* 尺寸：W / H */}
                  <label className="panel-label">{t('canvas.size')}</label>
                  <div style={{ display: 'flex', gap: 6, maxWidth: 176 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>W</div>
                      <ClearableNumber value={Math.round(isLine ? sh.w : Math.abs(sh.w))} onChange={(v) => patch({ w: isLine ? Math.round(v) : Math.round(Math.abs(v)) })} style={{ width: '100%' }} />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 1 }}>H</div>
                      <ClearableNumber value={Math.round(isLine ? sh.h : Math.abs(sh.h))} onChange={(v) => patch({ h: isLine ? Math.round(v) : Math.round(Math.abs(v)) })} style={{ width: '100%' }} />
                    </div>
                  </div>

                  {/* 角度 */}
                  <label className="panel-label">{t('canvas.angle')}</label>
                  <ClearableNumber value={sh.angle ?? 0} onChange={(v) => patch({ angle: v })} style={{ width: '100%' }} />

                  {/* 不透明度 */}
                  <label className="panel-label">{t('canvas.opacity')}</label>
                  <ClearableNumber min={0} max={100} value={Math.round((sh.opacity ?? 1) * 100)} onChange={(v) => patch({ opacity: Math.max(0, Math.min(100, v)) / 100 })} style={{ width: '100%' }} />

                  {/* 填充 / 描边（对齐 Canvas：使用 ColorField，支持透明） */}
                  <ColorField label={t('graph.shape.fill')} value={String(sh.fill ?? '')} onChange={(v) => patch({ fill: v })} />
                  <ColorField label={t('graph.shape.stroke')} value={String(sh.stroke ?? '')} onChange={(v) => patch({ stroke: v })} />

                  {/* 线宽 */}
                  <label className="panel-label">{t('graph.shape.strokeWidth')}</label>
                  <ClearableNumber min={0} max={40} step={0.5} value={sh.strokeWidth} onChange={(v) => patch({ strokeWidth: v })} style={{ width: '100%' }} />

                  {/* 线型 */}
                  <label className="panel-label">{t('canvas.lineStyle')}</label>
                  <select value={sh.dash ?? 'solid'} onChange={(e) => patch({ dash: e.target.value as GvShape['dash'] })} style={GV_SELECT_STYLE}>
                    <option value="solid">{t('canvas.lineStyleSolid')}</option>
                    <option value="dashed">{t('canvas.lineStyleDashed')}</option>
                    <option value="dotted">{t('canvas.lineStyleDotted')}</option>
                  </select>

                  {/* 端点样式（line / arrow） */}
                  {isLine && (
                    <>
                      <label className="panel-label">{t('canvas.lineCap')}</label>
                      <select value={sh.lineCap ?? 'butt'} onChange={(e) => patch({ lineCap: e.target.value as GvShape['lineCap'] })} style={GV_SELECT_STYLE}>
                        <option value="butt">{t('canvas.lineCapButt')}</option>
                        <option value="round">{t('canvas.lineCapRound')}</option>
                        <option value="square">{t('canvas.lineCapSquare')}</option>
                      </select>
                    </>
                  )}

                  {/* 箭头（line / arrow） */}
                  {isLine && (
                    <>
                      <label className="panel-label">{t('canvas.arrowType')}</label>
                      <select value={sh.arrowType ?? 'triangle'} onChange={(e) => patch({ arrowType: e.target.value })} style={GV_SELECT_STYLE}>
                        {GV_ARROW_TYPES.map((tp) => (
                          <option key={tp} value={tp}>{t('canvas.arrow.' + tp)}</option>
                        ))}
                      </select>
                      <label className="panel-label">{t('canvas.arrowSizeStart')}</label>
                      <ClearableNumber min={0} value={sh.arrowStart ?? 0} onChange={(v) => patch({ arrowStart: v })} style={{ width: '100%' }} />
                      <label className="panel-label">{t('canvas.arrowSizeEnd')}</label>
                      <ClearableNumber min={0} value={sh.arrowEnd ?? 0} onChange={(v) => patch({ arrowEnd: v })} style={{ width: '100%' }} />
                    </>
                  )}

                  {/* 圆角半径（rect） */}
                  {sh.type === 'rect' && (
                    <>
                      <label className="panel-label">{t('canvas.cornerRadius')}</label>
                      <ClearableNumber min={0} value={sh.cornerRadius ?? 0} onChange={(v) => patch({ cornerRadius: v })} style={{ width: '100%' }} />
                    </>
                  )}

                  {/* 文本属性 */}
                  {sh.type === 'text' && (
                    <>
                      <label className="panel-label" style={{ marginTop: 4 }}>{t('graph.shape.text')}</label>
                      <input
                        value={sh.text ?? ''}
                        onChange={(e) => {
                          const next = e.target.value
                          const nextStyles = spliceCharStyles(ensureCharStyles(sh), sh.text ?? '', next)
                          patch({ text: next, charStyles: nextStyles })
                        }}
                        style={{ width: '100%' }}
                      />
                      <label className="panel-label" style={{ marginTop: 4 }}>{t('graph.shape.fontSize')}</label>
                      <ClearableNumber min={6} max={120} value={sh.fontSize ?? 12} onChange={(v) => patch({ fontSize: v })} style={{ width: '100%' }} />
                      {/* 文本对齐：左 / 中 / 右（在形状框内对齐，与 Canvas 文本一致）。
                          快捷键 Ctrl/⌘+L / E / R 由 capture 阶段的 onTextStyleKey 处理。 */}
                      <label className="panel-label" style={{ marginTop: 4 }}>{t('canvas.textAlign')}</label>
                      <div style={{ display: 'flex', gap: 6 }}>
                        {([
                          ['left', 'canvas.alignLeft', 'Ctrl/⌘+L', AlignLeft],
                          ['center', 'canvas.alignHCenter', 'Ctrl/⌘+E', AlignCenter],
                          ['right', 'canvas.alignRight', 'Ctrl/⌘+R', AlignRight],
                        ] as const).map(([value, titleKey, kbd, Icon]) => (
                          <button
                            key={value}
                            type="button"
                            className={`mini-btn${(sh.align ?? 'left') === value ? ' active' : ''}`}
                            title={`${t(titleKey)}  ${kbd}`}
                            style={{ flex: 1, padding: '3px 0', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => patch({ align: value })}
                          >
                            <Icon size={14} />
                          </button>
                        ))}
                      </div>
                      {/* 文本格式工具栏：加粗 / 斜体 / 下划线 / 上标 / 下标（对齐 Canvas） */}
                      <label className="panel-label" style={{ marginTop: 4 }}>{t('canvas.textFormat')}</label>
                      <div className="fmt-row" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {GV_FMT_BUTTONS.map((b) => (
                          <button
                            key={b.kind}
                            type="button"
                            className={`mini-btn${textFmtOn[b.kind] ? ' active' : ''}`}
                            title={`${t(b.titleKey)}  ${b.kbd}`}
                            style={b.glyphStyle}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => gvToggleTextFormat(b.kind)}
                          >
                            {b.glyph}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </>
              )
            })()}
          </>
        )}
      </div>
    </div>
  )

  const datasetInfo = dataset
    ? t('graph.dataInfo')
        .replace('{name}', dataset.name)
        .replace('{cols}', String(dataset.columns.length))
        .replace('{xcol}', dataset.columns.find((c) => c.id === xId)?.name ?? '—')
    : t('graph.empty')

  // Parameter names for the currently-selected (nonlinear / custom) model.
  const fitParamNames: string[] =
    fitModel === 'custom'
      ? Array.from({ length: customN }, (_, i) => `p${i}`)
      : (FIT_MODELS[fitModel]?.params ?? [])

  return (
    <ViewerFrame toolbar={toolbar} toolbox={toolbox} panel={<PanelSplit top={outliner} bottom={properties} />}>
      <div
        ref={scrollWrapRef}
        className="fill"
        style={{ overflow: 'auto', display: 'flex', alignItems: 'flex-start', justifyContent: 'flex-start', minHeight: 0, background: 'var(--canvas-surface, #f5f5f5)', position: 'relative' }}
          onContextMenu={(e) => {
            // The plot div below stops propagation, so reaching here means the
            // empty canvas area was right-clicked → blank-area menu (Select All + Paste Style).
            e.preventDefault()
            setAddSubmenuOpen(false)
            setGvCtx({ x: e.clientX, y: e.clientY, area: 'blank' })
          }}
      >
        {/* Wrapper carries the plot size + zoom transform; the chart and the
            shape overlay stack inside it. The overlay is pointer-transparent
            when idle so echarts stays fully interactive (tooltips / zoom). */}
        <div
          style={{ width: plotW, height: plotH, flexShrink: 0, position: 'relative', transform: `scale(${zoom})`, transformOrigin: 'top left' }}
          onPointerDown={() => {
            // Click on empty chart area (passes through the transparent overlay)
            // clears both the shape and the series selection. The legend
            // selection is cleared here too (a mousedown ON the legend is
            // handled at the zr level inside LegendOverlay and re-selects it).
            if (!pendingShape) {
              setSelectedShapeId(null)
              setSelectedSeries(new Set())
              setLegendSelected(false)
            }
          }}
        >
          <div
            ref={ref}
            style={{ width: '100%', height: '100%' }}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setAddSubmenuOpen(false)
              setGvCtx({ x: e.clientX, y: e.clientY, area: 'graph' })
            }}
          />
          <ShapeOverlay
            shapes={shapes}
            plotW={plotW}
            plotH={plotH}
            zoom={zoom}
            selectedId={selectedShapeId}
            pendingType={pendingShape}
            onChange={commitShapes}
            editingId={editingTextId}
            onEditingChange={handleEditingChange}
            inlineEditRef={inlineEditRef}
            editSelRef={editSelRef}
            pendingStyleRef={pendingStyleRef}
            onClearPending={clearPendingStyle}
            onInlineTextChange={onInlineTextChange}
            onSelect={(id) => {
              setSelectedShapeId(id)
              // Selecting a shape (or clicking one while a series is selected) must
              // cancel the series selection and switch the right-hand properties
              // panel to the shape inspector — mirrors Canvas object selection.
              setSelectedSeries(new Set())
              if (id) setInspector('shape')
            }}
            onPlaced={() => setPendingShape(null)}
          />
          {/* Draggable anchor handles for the selected baseline — only mounted
              when a baseline is selected so idle charts stay fully interactive. */}
          {selectedBaselineId && baselines.find((b) => b.id === selectedBaselineId) && (() => {
            const sel = baselines.find((b) => b.id === selectedBaselineId)!
            if (sel.visible === false) return null
            return (
              <BaselineAnchorsOverlay
                baseline={sel}
                plotW={plotW}
                plotH={plotH}
                zoom={zoom}
                chartRef={chartRef}
                locked={sel.locked}
                onCommit={(pts) => commitBaselinePoints(sel.id, pts)}
              />
            )
          })()}
          {/* Legend-as-object overlay (#1353): dashed selection frame +
              zr-level drag. Purely visual — interaction hooks the chart's
              zr events so legend click-to-toggle keeps working. */}
          <LegendOverlay
            chartRef={chartRef}
            plotW={plotW}
            plotH={plotH}
            zoom={zoom}
            enabled={legend && layerVis['legend'] !== false}
            renderTick={legendRenderTick}
            selected={legendSelected}
            onSelect={() => {
              setLegendSelected(true)
              setInspector('legend') // canvas click opens the legend inspector too
            }}
            onDeselect={() => setLegendSelected(false)}
            onMove={(l, tt) => {
              setLegendLeft(l)
              setLegendTop(tt)
            }}
          />
        </div>
        {/* Live coordinate read-out at the cursor — shared `.coord-readout`
            pill so it matches the Canvas and Moleculer viewers.
            2D: data coordinates via convertFromPixel; 3D: canvas pixel coords. */}
        <div ref={coordRef} className="coord-readout">X —  Y —</div>
      </div>
      {/* GraphViewer right-click menu: copy/paste style + select all. The plot
          div and the scroll container each raise `gvCtx` with the clicked area
          ('graph' = on the plot, 'blank' = empty canvas). */}
      {gvCtx && (
        <div
          className="ctx-menu"
          style={{ left: gvCtx.x, top: gvCtx.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {gvCtx.area === 'graph' && (
            <>
              {renderAddShapeSubmenu()}
              <button className="ctx-item" onClick={() => { setGvCtx(null); useProjectStore.getState().copyStyle(docId) }}>
                {t('graph.copyStyle')}
              </button>
              <button
                className="ctx-item"
                disabled={!clipboardStyle}
                onClick={() => { setGvCtx(null); useProjectStore.getState().pasteStyle(docId) }}
              >
                {t('graph.pasteStyle')}
              </button>
              <div className="ctx-sep" />
              <button className="ctx-item" onClick={() => { setGvCtx(null); selectAllSeries() }}>
                {t('graph.selectAll')}
              </button>
            </>
          )}
          {gvCtx.area === 'blank' && (
            <>
              {renderAddShapeSubmenu()}
              <button className="ctx-item" onClick={() => { setGvCtx(null); selectAllSeries() }}>
                {t('graph.selectAll')}
              </button>
              <button
                className="ctx-item"
                disabled={!clipboardStyle}
                onClick={() => { setGvCtx(null); useProjectStore.getState().pasteStyle(docId) }}
              >
                {t('graph.pasteStyle')}
              </button>
            </>
          )}
        </div>
      )}
      {/* Bottom status bar — same position (inside main, between toolbox and
          panel) and styling as the Canvas viewer. Dataset info on the left,
          zoom controls on the right. */}
      <ViewerStatusBar
        left={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <div style={{ position: 'relative', flex: '0 0 auto' }}>
              <button
                type="button"
                title={t('dataviewer.page')}
                onClick={() => setPageOpen((v) => !v)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 20,
                  padding: '0 8px',
                  fontSize: 12,
                  fontWeight: 600,
                  color: pageOpen ? 'var(--accent)' : 'var(--text-secondary)',
                  background: pageOpen ? 'var(--bg-primary)' : 'transparent',
                  border: `0.5px solid ${pageOpen ? 'var(--accent)' : 'var(--border-tertiary)'}`,
                  borderRadius: 6,
                  cursor: 'pointer',
                }}
              >
                <FileText size={14} />
                {t('dataviewer.page')}
              </button>
              {pageOpen && (
                <>
                  <div
                    style={{ position: 'fixed', inset: 0, zIndex: 49 }}
                    onMouseDown={() => setPageOpen(false)}
                    onContextMenu={(e) => { e.preventDefault(); setPageOpen(false) }}
                  />
                  <div
                    style={{
                      position: 'absolute',
                      bottom: 'calc(100% + 6px)',
                      left: 0,
                      zIndex: 50,
                      width: 300,
                      padding: 12,
                      background: 'var(--bg-primary)',
                      border: '0.5px solid var(--border-tertiary)',
                      borderRadius: 10,
                      boxShadow: '0 6px 22px rgba(0,0,0,0.22)',
                      fontSize: 12,
                    }}
                    onMouseDown={(e) => e.stopPropagation()}
                  >
                    <div className="panel-label">{t('graph.canvasSize')}</div>
                    <div style={{ display: 'flex', gap: 4, maxWidth: 150 }}>
                      <ClearableNumber
                        value={plotW}
                        onChange={(v) => setPlotW(v)}
                        style={{ flex: 1, minWidth: 0 }}
                        min={200}
                        max={4000}
                      />
                      <span style={{ lineHeight: '24px', color: '#999' }}>×</span>
                      <ClearableNumber
                        value={plotH}
                        onChange={(v) => setPlotH(v)}
                        style={{ flex: 1, minWidth: 0 }}
                        min={150}
                        max={3000}
                      />
                    </div>
                    <div className="panel-label" style={{ marginTop: 8 }}>{t('graph.title')}</div>
                    <label className="panel-check" style={{ marginTop: 0, marginBottom: 4 }}>
                      <input
                        type="checkbox"
                        checked={showTitle}
                        onChange={(e) => setShowTitle(e.target.checked)}
                      />
                      {t('graph.showTitle')}
                    </label>
                    <input
                      value={title}
                      placeholder={dataset?.name ?? ''}
                      onChange={(e) => {
                        const v = e.target.value
                        setTitle(v)
                        if (v.trim()) setShowTitle(true)
                      }}
                    />
                  </div>
                </>
              )}
            </div>
            <ExtraInfoButton width={440}>
              <div className="panel-label" style={{ marginBottom: 4 }}>{t('graph.pageNote')}</div>
              <textarea
                value={noteDraft}
                placeholder={t('graph.pageNotePlaceholder')}
                onChange={(e) => {
                  const v = e.target.value
                  setNoteDraft(v)
                  if (dataset) setNote(dataset.id, v)
                }}
                onBlur={() => dataset && setNote(dataset.id, noteDraft)}
                rows={5}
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
              <div className="panel-label" style={{ marginBottom: 4, marginTop: 12, borderTop: '0.5px solid var(--border-tertiary)', paddingTop: 8 }}>{t('graph.chartData')}</div>
              <pre
                style={{
                  margin: 0,
                  maxHeight: 240,
                  overflow: 'auto',
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: '0.5px solid var(--border-tertiary)',
                  background: 'var(--bg-secondary)',
                  color: 'var(--text-primary)',
                  fontSize: 11,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                  whiteSpace: 'pre',
                  boxSizing: 'border-box',
                }}
              >{chartDataText}</pre>
            </ExtraInfoButton>
            <span style={{ flex: '1 1 auto', minWidth: 0, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{datasetInfo}</span>
          </div>
        }
        zoomPct={Math.round(zoom * 100)}
        onZoomOut={() => setZoom((z) => Math.max(0.1, z - 0.1))}
        onZoomIn={() => setZoom((z) => Math.min(5, z + 0.1))}
        onReset={() => setZoom(1)}
        onFit={fitToWindow}
      />
      {modal}
      {fitOpen && (
        <div className="fit-backdrop" onClick={() => setFitOpen(false)}>
          <div className="fit-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="fit-head">{t('graph.fitting')}</div>

            {/* --- Model selector --- */}
            <div className="fit-field">
              <label className="fit-label">{t('graph.model')}</label>
              <GvSelect
                value={fitModel}
                style={{ width: '100%' }}
                options={Object.entries(FIT_MODELS).map(([v, m]) => ({ value: v, label: m.label }))}
                onChange={setFitModel}
              />
            </div>

            {/* --- Linear controls --- */}
            {fitModel === 'linear' && (
              <div className="fit-section">
                <div className="fit-section-title">{t('graph.linearOptions')}</div>
                <label className="panel-check" style={{ marginBottom: 6 }}>
                  <input type="checkbox" checked={fitFixSlope} onChange={(e) => setFitFixSlope(e.target.checked)} />
                  {t('graph.fixSlope')}
                </label>
                {fitFixSlope && (
                  <input
                    className="fit-field"
                    value={fitFixSlopeVal}
                    onChange={(e) => setFitFixSlopeVal(e.target.value)}
                    placeholder={t('common.slopeValue')}
                  />
                )}
                <label className="panel-check" style={{ margin: '8px 0 6px' }}>
                  <input type="checkbox" checked={fitFixIntercept} onChange={(e) => setFitFixIntercept(e.target.checked)} />
                  {t('graph.fixIntercept')}
                </label>
                {fitFixIntercept && (
                  <input
                    className="fit-field"
                    value={fitFixInterceptVal}
                    onChange={(e) => setFitFixInterceptVal(e.target.value)}
                    placeholder={t('common.interceptValue')}
                  />
                )}
                <div className="fit-row" style={{ marginTop: 8 }}>
                  <label className="fit-label" style={{ margin: 0, flex: '0 0 auto' }}>{t('graph.xRange')}</label>
                  <input
                    style={{ flex: 1, minWidth: 0 }}
                    value={fitXMin}
                    onChange={(e) => setFitXMin(e.target.value)}
                    placeholder={t('common.min')}
                  />
                  <span style={{ color: 'var(--text-tertiary)' }}>–</span>
                  <input
                    style={{ flex: 1, minWidth: 0 }}
                    value={fitXMax}
                    onChange={(e) => setFitXMax(e.target.value)}
                    placeholder={t('common.max')}
                  />
                </div>
              </div>
            )}

            {/* --- Per-parameter controls (nonlinear & custom) --- */}
            {fitModel !== 'linear' && (
              <div className="fit-section">
                <div className="fit-section-title">
                  {fitModel === 'custom' ? t('graph.customExpr') : t('graph.params').replace('{n}', String(fitParamNames.length))}
                </div>

                {fitModel === 'custom' && (
                  <>
                    <div className="fit-field">
                      <label className="fit-label">{t('graph.expression')}</label>
                      <input
                        value={fitCustom}
                        onChange={(e) => setFitCustom(e.target.value)}
                        placeholder="p0*np.exp(-p1*x)"
                      />
                      <div className="fit-hint">{t('graph.exprHint')}</div>
                    </div>
                    <div className="fit-row" style={{ marginTop: 6 }}>
                      <label className="fit-label" style={{ margin: 0, flex: '0 0 auto' }}>{t('graph.example')}</label>
                      <GvSelect
                        value=""
                        style={{ flex: 1, minWidth: 0 }}
                        options={[
                          { value: '', label: t('graph.choose') },
                          ...CUSTOM_EXAMPLES.map((ex) => ({ value: ex.expr, label: ex.label })),
                        ]}
                        onChange={(v) => {
                          const ex = CUSTOM_EXAMPLES.find((x) => x.expr === v)
                          if (ex) { setFitCustom(ex.expr); setCustomN(ex.n); setParamCtl({}) }
                        }}
                      />
                    </div>
                    <div className="fit-row" style={{ marginTop: 6 }}>
                      <label className="fit-label" style={{ margin: 0, flex: '0 0 auto' }}>{t('graph.paramCount')}</label>
                      <ClearableNumber
                        style={{ width: 56 }}
                        min={1} max={8}
                        value={customN}
                        onChange={(v) => {
                          setCustomN(v); setParamCtl({})
                        }}
                      />
                    </div>
                  </>
                )}

                <div className="fit-param-list">
                  {fitParamNames.map((nm) => {
                    const c = paramCtl[nm] ?? { value: '', fixed: false, bnd: false, lo: '', hi: '' }
                    return (
                      <div className="fit-param-row" key={nm}>
                        <span className="fit-param-name">{nm}</span>
                        <input
                          className="fit-param-val"
                          value={c.value}
                          placeholder={c.fixed ? t('common.fixedValue') : t('common.initGuess')}
                          onChange={(e) => updateCtl(nm, { value: e.target.value })}
                        />
                        <label className="fit-param-chk">
                          <input type="checkbox" checked={c.fixed} onChange={(e) => updateCtl(nm, { fixed: e.target.checked })} />
                          {t('graph.fix')}
                        </label>
                        <label className="fit-param-chk">
                          <input type="checkbox" checked={c.bnd} onChange={(e) => updateCtl(nm, { bnd: e.target.checked })} />
                          bnd
                        </label>
                        {c.bnd && (
                          <span className="fit-param-bounds">
                            <input placeholder={t('common.min')} value={c.lo} onChange={(e) => updateCtl(nm, { lo: e.target.value })} />
                            <input placeholder={t('common.max')} value={c.hi} onChange={(e) => updateCtl(nm, { hi: e.target.value })} />
                          </span>
                        )}
                      </div>
                    )
                  })}
                </div>

                <button type="button" className="fit-guess" onClick={guessP0}>
                  {t('graph.guessInit')}
                </button>
              </div>
            )}

            {/* --- Common controls --- */}
            <div className="fit-row" style={{ marginTop: 14 }}>
              <label className="fit-field">
                <span className="fit-label">{t('graph.xCol')}</span>
                <GvSelect
                  value={fitXId}
                  style={{ width: '100%' }}
                  options={(dataset?.columns ?? []).filter((c) => c.type === 'number').map((c) => ({ value: c.id, label: c.name }))}
                  onChange={setFitXId}
                />
              </label>
              <label className="fit-field">
                <span className="fit-label">{t('graph.yCol')}</span>
                <GvSelect
                  value={fitYId}
                  style={{ width: '100%' }}
                  options={(dataset?.columns ?? []).filter((c) => c.type === 'number').map((c) => ({ value: c.id, label: c.name }))}
                  onChange={setFitYId}
                />
              </label>
            </div>

            {/* --- Buttons --- */}
            <div className="fit-actions">
              <button type="button" onClick={() => setFitOpen(false)}>{t('graph.close')}</button>
              {fitOverlay && (
                <button type="button" onClick={() => setFitOverlay(null)}>
                  {t('graph.clearFit')}
                </button>
              )}
              <button type="button" className="btn-primary" disabled={fitBusy} onClick={runFit}>
                {fitBusy ? t('graph.fittingBusy') : t('graph.compute')}
              </button>
            </div>

            {/* --- Results --- */}
            {fitMsg && (
              <div className="fit-result">{fitMsg}</div>
            )}
            {fitOverlay && (
              <div className="fit-result">
                <div className="eq">{fitOverlay.equation}</div>
                <div className="meta">R² = {fitOverlay.r2.toFixed(4)} · n = {fitOverlay.n}</div>
                {Object.keys(fitOverlay.params).length > 0 && (
                  <div className="params">
                    {Object.entries(fitOverlay.params).map(([k, v]) =>
                      `${k} = ${v.toFixed(4)}${fitOverlay.errors[k] != null ? ` ± ${fitOverlay.errors[k].toFixed(4)}` : ''}`
                    ).join('    ')}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Baseline creation dialog — mirrors the Fit dialog: configure the model
          and anchors, then create the overlay in one step (no canvas clicks). */}
      {baselineOpen && (
        <div className="fit-backdrop" onClick={() => setBaselineOpen(false)}>
          <div className="fit-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="fit-head">{t('graph.addBaseline')}</div>

            {/* Source series the baseline is drawn over / subtracted from */}
            <div className="fit-field">
              <label className="fit-label">{t('graph.baselineSeries')}</label>
              <GvSelect
                value={blSeriesId}
                style={{ width: '100%' }}
                options={yIds.map((yId) => {
                  const col = dataset?.columns.find((c) => c.id === yId)
                  return { value: yId, label: col?.label || (col?.name ?? yId) }
                })}
                onChange={setBlSeriesId}
              />
            </div>

            {/* Baseline model */}
            <div className="fit-field">
              <label className="fit-label">{t('graph.baselineModel')}</label>
              <GvSelect
                value={blModel}
                style={{ width: '100%' }}
                options={[
                  { value: 'linear', label: t('graph.baselineLinear') },
                  { value: 'poly', label: t('graph.baselinePoly') },
                  { value: 'spline', label: t('graph.baselineSpline') },
                  { value: 'rubberband', label: t('graph.baselineRubberband') },
                  { value: 'shirley', label: t('graph.baselineShirley') },
                ]}
                onChange={(v) => {
                  const m = v as BaselineModel
                  setBlModel(m)
                  if (m === 'poly' && blAnchorCount < blPolyOrder + 1) setBlAnchorCount(blPolyOrder + 1)
                }}
              />
            </div>

            {/* Polynomial order — poly model only */}
            {blModel === 'poly' && (
              <div className="fit-field">
                <label className="fit-label">{t('graph.baselinePolyOrder')}</label>
                <ClearableNumber
                  value={blPolyOrder}
                  min={1}
                  max={12}
                  step={1}
                  onChange={(v) => {
                  const o = Math.max(1, Math.min(12, Math.round(v)))
                  setBlPolyOrder(o)
                  if (blAnchorCount < o + 1) setBlAnchorCount(o + 1)
                }}
                  style={{ width: '100%' }}
                />
              </div>
            )}

            {/* Anchor count — poly/spline only (linear is a straight line through
                its two endpoints, so a count is meaningless there). For poly the
                floor is polyOrder+1 (the fit needs ≥order+1 points). */}
            {blModel === 'poly' || blModel === 'spline' ? (
              <div className="fit-field">
                <label className="fit-label">{t('graph.baselineAnchorCount')}</label>
                <ClearableNumber
                  value={blAnchorCount}
                  min={blModel === 'poly' ? blPolyOrder + 1 : 2}
                  max={20}
                  step={1}
                  // Defer clamping to blur: the floor (2 / polyOrder+1) is above a
                  // leading "1", so eager clamping would snap "1" (first keystroke
                  // of "10"/"15") straight to the floor and you could never type a
                  // 1-prefixed count. Typed digits show verbatim; parent + create
                  // still clamp on commit.
                  eagerClamp={false}
                  onChange={(v) =>
                    setBlAnchorCount(
                      Math.max(
                        blModel === 'poly' ? blPolyOrder + 1 : 2,
                        Math.min(20, Math.round(v)),
                      ),
                    )
                  }
                  style={{ width: '100%' }}
                />
                <div className="fit-hint">{t('graph.baselineAutoHint')}</div>
              </div>
            ) : null}

            {/* X range — defaults to the full data span of the source series */}
            <div className="fit-row" style={{ marginTop: 8 }}>
              <label className="fit-label" style={{ margin: 0, flex: '0 0 auto' }}>{t('graph.xRange')}</label>
              <input
                style={{ flex: 1, minWidth: 0 }}
                value={blXMin}
                onChange={(e) => setBlXMin(e.target.value)}
                placeholder={t('common.min')}
              />
              <span style={{ color: 'var(--text-tertiary)' }}>–</span>
              <input
                style={{ flex: 1, minWidth: 0 }}
                value={blXMax}
                onChange={(e) => setBlXMax(e.target.value)}
                placeholder={t('common.max')}
              />
            </div>

            {/* Subtract the baseline (produce a corrected series) */}
            <label className="panel-check" style={{ marginTop: 10 }}>
              <input type="checkbox" checked={blSubtract} onChange={(e) => setBlSubtract(e.target.checked)} />
              {t('graph.baselineSubtract')}
            </label>

            {/* Buttons */}
            <div className="fit-actions">
              <button type="button" onClick={() => setBaselineOpen(false)}>{t('graph.close')}</button>
              <button type="button" className="btn-primary" onClick={createBaseline}>
                {t('graph.baselineCreate')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Derivative creation dialog — mirrors the Baseline dialog: pick a source
          series, order (1st / 2nd), and optional smoothing, then create the
          overlay in one step (no canvas clicks). */}
      {derivOpen && (
        <div className="fit-backdrop" onClick={() => setDerivOpen(false)}>
          <div className="fit-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="fit-head">{t('graph.addDeriv')}</div>

            {/* Source series the derivative is computed from */}
            <div className="fit-field">
              <label className="fit-label">{t('graph.derivSeries')}</label>
              <GvSelect
                value={derivSeriesId}
                style={{ width: '100%' }}
                options={yIds.map((yId) => {
                  const col = dataset?.columns.find((c) => c.id === yId)
                  return { value: yId, label: col?.label || (col?.name ?? yId) }
                })}
                onChange={setDerivSeriesId}
              />
            </div>

            {/* Derivative order: 1st (dy/dx) or 2nd (d²y/dx²) */}
            <div className="fit-field">
              <label className="fit-label">{t('graph.derivOrder')}</label>
              <GvSelect
                value={String(derivOrder)}
                style={{ width: '100%' }}
                options={[
                  { value: '1', label: t('graph.derivOrder1') },
                  { value: '2', label: t('graph.derivOrder2') },
                ]}
                onChange={(v) => setDerivOrder((v === '2' ? 2 : 1) as 1 | 2)}
              />
            </div>

            {/* Smoothing window — an odd integer >= 3; 0 / 1 = no smoothing */}
            <div className="fit-field">
              <label className="fit-label">{t('graph.derivSmooth')}</label>
              <ClearableNumber
                value={derivSmooth}
                min={0}
                max={15}
                step={2}
                onChange={(v) => setDerivSmooth(Math.max(0, Math.min(15, Math.round(v))))}
                style={{ width: '100%' }}
              />
              <div className="fit-hint">{t('graph.derivSmoothHint')}</div>
            </div>

            {/* Color */}
            <div className="fit-field">
              <label className="fit-label">{t('graph.derivColor')}</label>
              <ColorField label={t('graph.derivColor')} value={derivColor} onChange={setDerivColor} />
            </div>

            {/* Buttons */}
            <div className="fit-actions">
              <button type="button" onClick={() => setDerivOpen(false)}>{t('graph.close')}</button>
              <button type="button" className="btn-primary" onClick={createDeriv}>
                {t('graph.derivCreate')}
              </button>
            </div>
          </div>
        </div>
      )}

    </ViewerFrame>
  )
}
