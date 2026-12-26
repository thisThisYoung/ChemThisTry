import * as echarts from 'echarts'
import 'echarts-gl'
import { useDatasetStore } from '../store/datasetStore'
import type { Dataset } from '../store/datasetStore'
import type { PlotConfig, FitOverlay, SeriesStyle, SeriesChartType, BarOptions, YAxisSettings, AxisBreak, BaselineOverlay, BaselinePoint, BaselineModel, GvShape, MarkerShape } from '../types'
import { SERIES_CHART_TYPES } from '../types'
import { describe, fiveNum, normalPdf, binData } from './stats'
// Reuse the project's proven LaTeX→PNG rasterizer (also used by the Canvas
// text tool). It rasterizes KaTeX's HTML to a bitmap via html2canvas, which is
// the ONLY format the ECharts *canvas* renderer can display as a graphic image
// (an SVG data-URL with <foreignObject> is silently dropped by Chromium's
// canvas drawImage, so a self-contained-SVG approach does NOT work on screen).
// `toKatex` here mirrors the one in latex.ts (handles `$...$`/`$$...$$`).
import { latexToImage, latexToPng, toKatex } from './latex'
// Annotation shapes (rect / ellipse / text / line / arrow drawn with the
// GraphViewer "shape tools") live on an independent <svg> overlay on screen,
// so none of the ECharts-based export paths contain them. We serialise them to
// an SVG fragment in the chart's own coordinate space and inject that before
// `</svg>` so all four export formats (PNG / SVG / PDF / TIFF) gain them for
// free. See `shapeSerialize.ts` for the pixel-faithful single source of truth.
import { renderShapesToSvg } from '../components/graphviewer/shapeSerialize'

/** Display name for a column in chart legends: prefer the descriptive `label`
 *  (when present) over the short `name` (title), matching the Plot Console.
 *  User-typed SeriesStyle.name overrides always win (checked at call sites). */
const colDisplayName = (c?: { name: string; label?: string } | null): string =>
  c?.label || c?.name || ''

/** Map our per-series marker vocabulary to an ECharts `symbol`. Names that are
 *  already ECharts symbols (circle / roundRect / triangle / diamond / pin /
 *  arrow / emptyCircle / emptyTriangle / emptyDiamond) pass through verbatim;
 *  `square` → `rect` and `emptySquare` → `emptyRect` rename only. Hollow
 *  markers render as outlined shapes with a transparent fill (user ask #1336:
 *  the marker dropdown used to offer just 4 solid shapes). */
export function markerSymbolOf(marker?: MarkerShape): string {
  switch (marker) {
    case undefined:
    case null:
      return 'circle'
    case 'none':
      return 'none'
    case 'square':
      return 'rect'
    case 'emptySquare':
      return 'emptyRect'
    default:
      return marker
  }
}

/* ── Legend icon mapping (#1352) ────────────────────────────────────────────
 * ECharts' legend accepts only a fixed icon vocabulary (circle / rect /
 * roundRect / triangle / diamond / pin / arrow / none). The hollow marker
 * symbols (`emptyCircle` / `emptyRect` / `emptyTriangle` / `emptyDiamond`)
 * are NOT in that vocabulary — an `icon: 'emptyRect'` legend entry silently
 * falls back to the default block, so the legend no longer mirrors the
 * chart's markers. For those we emit `path://` SVG donut paths (outer
 * contour wound one way, inner contour the other → non-zero fill rule
 * leaves a ring), which ECharts stretches to fill the (square) legend icon
 * box and fills with the series/category colour — visually the same
 * outlined marker the chart draws. Solid symbols pass through verbatim.
 */
export function legendIconOf(symbol?: string): string {
  switch (symbol) {
    case 'emptyCircle':
      return 'path://M2,50 A48,48 0 1 1 98,50 A48,48 0 1 1 2,50 Z M30,50 A20,20 0 1 0 70,50 A20,20 0 1 0 30,50 Z'
    case 'emptyRect':
    case 'emptySquare':
      return 'path://M2,2 H98 V98 H2 Z M25,25 V75 H75 V25 Z'
    case 'emptyTriangle':
      return 'path://M50,4 L96,90 L4,90 Z M50,30 L28,78 L72,78 Z'
    case 'emptyDiamond':
      return 'path://M50,2 L98,50 L50,98 L2,50 Z M50,28 L28,50 L50,72 L72,50 Z'
    case 'none':
    case '':
    case undefined:
      return 'rect'
    default:
      return symbol
  }
}

/* ------------------------------------------------------------------ */
/*  Bar-chart visual options helper (Task #876).                        */
/*  Mirrors the `stat` helper pattern: a single `BarOptions` sub-object */
/*  on PlotConfig drives geometry / appearance / numeric labels for    */
/*  bar, stacked-bar, bar-cat and grouped-bar. Unset fields fall back   */
/*  to the scientific defaults applied at the call sites.               */
/* ------------------------------------------------------------------ */

/** Bar geometry props: width / max-width / min-width / category gap / series
 *  gap. Returns an object spread into each bar series (only the fields the
 *  user actually set). */
export function barGeomProps(bar?: BarOptions): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (bar?.width != null && Number.isFinite(bar.width)) out.barWidth = bar.width
  if (bar?.maxWidth != null) out.barMaxWidth = bar.maxWidth
  if (bar?.minWidth != null) out.barMinWidth = bar.minWidth
  if (bar?.categoryGap != null) out.barCategoryGap = bar.categoryGap
  if (bar?.gap != null) out.barGap = bar.gap
  return out
}

/** Extra `itemStyle` entries layered on top of the existing fill color:
 *  border color / width / opacity / corner radius. */
export function barItemStyleExtra(bar?: BarOptions): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  // ECharts draws a bar border ONLY when BOTH `borderWidth` AND `borderColor`
  // are present — a lone `borderWidth` (no color) renders nothing, because the
  // border color defaults to the bar fill. So whenever the user sets a width
  // we default the color to black (matching the color picker's `#000000`
  // placeholder) so adjusting width alone is actually visible.
  const hasBorderW = bar?.borderWidth != null && Number.isFinite(bar.borderWidth)
  if (hasBorderW) out.borderWidth = bar!.borderWidth
  if (bar?.borderColor != null) out.borderColor = bar.borderColor
  else if (hasBorderW) out.borderColor = '#000000'
  if (bar?.opacity != null && Number.isFinite(bar.opacity)) out.opacity = Math.min(Math.max(bar.opacity, 0), 1)
  if (bar?.borderRadius != null && Number.isFinite(bar.borderRadius)) out.borderRadius = bar.borderRadius
  return out
}

/** Distinct error-bar stroke derived from the series colour: shift lightness
 *  AWAY from the fill (darken light colours, lighten dark ones) so the caps
 *  stay visible where they cross the bar fill. Same-colour error bars used to
 *  vanish against their own bar — only the half above the bar was readable
 *  (user bug #1333). Non-hex colours fall back to a neutral dark grey that
 *  reads against every palette fill. */
export function errorBarColor(color: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec((color ?? '').trim())
  if (!m) return '#333333'
  const n = parseInt(m[1], 16)
  const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255
  // Darken mid/light fills by 45%; lighten very dark fills by 45% toward white.
  const t = lum > 0.45 ? 0.45 : -0.45
  const mix = (c: number) => Math.round(t > 0 ? c * (1 - t) : c + (255 - c) * -t)
  return '#' + rgb.map((c) => mix(c).toString(16).padStart(2, '0')).join('')
}

/** Bar background (the faint track behind each column). Active only when the
 *  user explicitly asks for it. */
export function barBgProps(bar?: BarOptions): Record<string, unknown> {
  if (!bar?.showBackground) return {}
  return {
    showBackground: true,
    backgroundStyle: { color: bar.background ?? '#eef2f7' },
  }
}

/** Numeric label config (`label` block) for a bar series. Returns an empty
 *  object when labels are OFF so the default (no label) is preserved.
 *  `defaultColor` (usually the theme axis colour) replaces ECharts' implicit
 *  "inherit the series fill" label colour, which made red labels vanish on
 *  red bars. */
export function barLabelCfg(bar?: BarOptions, defaultColor?: string): Record<string, unknown> {
  if (!bar?.labelShow) return {}
  const fmt = makeBarLabelFormatter(bar)
  const out: Record<string, any> = {
    show: true,
    position: bar.labelPosition ?? 'top',
    rotate: bar.labelRotate ?? 0,
    formatter: (p: any) => fmt(p?.value != null && Array.isArray(p.value) ? p.value[1] : p?.value),
  }
  out.color = bar.labelColor ?? defaultColor ?? '#000000'
  if (bar.labelFontSize != null && Number.isFinite(bar.labelFontSize)) {
    out.fontSize = bar.labelFontSize
  }
  return out
}

/** Shared numeric formatter for bar value labels (precision / auto-compact). */
function makeBarLabelFormatter(bar: BarOptions): (v: any) => string {
  return (v: any) => {
    const n = typeof v === 'number' ? v : Number(v)
    if (!Number.isFinite(n)) return ''
    if (bar.labelPrecision != null && Number.isFinite(bar.labelPrecision)) {
      return n.toFixed(bar.labelPrecision)
    }
    // Compact auto precision: trim trailing zeros, keep a sane number of digits.
    const abs = Math.abs(n)
    const d = abs !== 0 && abs < 1 ? Math.min(4, Math.max(2, Math.ceil(-Math.log10(abs)))) : 3
    return parseFloat(n.toFixed(d)).toString()
  }
}

/**
 * Numeric value labels for bar series, drawn as a dedicated invisible-scatter
 * OVERLAY instead of the bar series' own `label`.
 *
 * Why: the bar series' label shares the bar's z-order, and the error-bar
 * overlay is a separate custom series pushed AFTER the bar — it draws ON TOP
 * of the label, so the cap line physically crossed the label text (user bug
 * #1331). The overlay series gets a z ABOVE the error bars, and its anchor
 * point sits at the error-bar TOP CAP (y + err), so the label floats just
 * above the cap instead of colliding with it.
 *
 * `pts` are [x, anchorY] coordinates in the same space the bar/err series use
 * (already folded / category coords); `vals` are the human-facing numbers the
 * labels print (raw plotted values, NOT folded coordinates), aligned by index.
 */
export function makeBarLabelOverlay(
  bar: BarOptions | undefined,
  pts: Array<[number | string, number | string | null]>,
  vals: number[],
  opts: { horizontal?: boolean; color?: string; yAxisIndex?: number; z?: number } = {},
): Record<string, any> | null {
  if (!bar?.labelShow) return null
  const fmt = makeBarLabelFormatter(bar)
  const data: Record<string, any>[] = []
  // `vals` is indexed by the ORIGINAL pts index; keep the mapping so the
  // formatter can translate the overlay's (filtered) dataIndex back to it.
  // Horizontal bars keep [value, category] coords (mirroring the error-bar
  // series), so the NUMERIC coordinate sits at index 0 there.
  const valIdx = opts.horizontal ? 0 : 1
  const kept: number[] = []
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]
    if (!p || p[valIdx] == null || !Number.isFinite(p[valIdx])) continue
    kept.push(i)
    data.push({ value: p })
  }
  if (data.length === 0) return null
  const label: Record<string, any> = {
    show: true,
    position: opts.horizontal ? 'right' : 'top',
    distance: 4,
    rotate: bar.labelRotate ?? 0,
    formatter: (p: any) => fmt(vals?.[kept[p?.dataIndex]]),
    color: bar.labelColor ?? opts.color ?? '#000000',
  }
  if (bar.labelFontSize != null && Number.isFinite(bar.labelFontSize)) {
    label.fontSize = bar.labelFontSize
  }
  return {
    type: 'scatter',
    data,
    // symbolSize 0 alone hides the anchor marker — do NOT add itemStyle
    // opacity 0 here: it also hides the LABEL (measured: a symbolSize-0
    // scatter renders its label fine, but opacity-0 kills the text too).
    symbolSize: 0,
    silent: true,
    tooltip: { show: false },
    noLegend: true,
    yAxisIndex: opts.yAxisIndex ?? 0,
    label,
    z: opts.z ?? 30,
  }
}

/** Convenience: merge geometry + style + background into a bar series object.
 *  Horizontal mode is handled by the callers (axis swap); this only sets the
 *  series-level props. `opts.skipLabel` leaves the label to the dedicated
 *  overlay series (makeBarLabelOverlay) so it draws above the error bars. */
export function applyBarOptions(
  series: Record<string, any>,
  bar?: BarOptions,
  opts?: { skipLabel?: boolean; labelColor?: string },
): void {
  Object.assign(series, barGeomProps(bar), barBgProps(bar))
  series.itemStyle = { ...series.itemStyle, ...barItemStyleExtra(bar) }
  if (bar?.labelShow && !opts?.skipLabel) series.label = barLabelCfg(bar, opts?.labelColor)
}

/** Parsed form of a width/gap value: either a fraction of the band (from a
 *  `'60%'` string) or an absolute pixel count (from a number). */
interface PxOrFrac { frac?: number; px?: number }
function parsePct(v: string | number | undefined): PxOrFrac | null {
  if (v == null) return null
  if (typeof v === 'number') return { px: v }
  const m = /^([\d.]+)\s*%$/.exec(String(v).trim())
  if (m) return { frac: parseFloat(m[1]) / 100 }
  const n = parseFloat(String(v))
  return Number.isFinite(n) ? { px: n } : null
}

/** Layout the error-bar offset needs to sit on the actual bar, not an assumed
 *  `0.8 * band`. Derives the per-bar width and the centre-to-centre step from
 *  the SAME `BarOptions` ECharts uses to draw the bars, so the error caps track
 *  `barWidth` / `barMaxWidth` / `barCategoryGap` / `barGap` 1:1.
 *
 *  ECharts groups N side-by-side bars inside a band of width `B`:
 *    available = B · (1 − categoryGap)
 *    barGap is a fraction of the bar WIDTH (g), so with gap px = g·w:
 *      N·w + (N−1)·g·w = available  ⇒  w = available / (N + g·(N−1))
 *    step between adjacent bar centres = w·(1 + g). */
export interface ErrorBarLayout {
  /** `null` means "use ECharts' dynamic default" (`Math.max(35 - n*4, 15)%`,
   *  where `n` is the side-by-side slot count). A number is an explicit
   *  fraction of the band. */
  catGapFrac: number | null
  barGapFrac: number
  barWidthPx: number | null
  barMaxWFrac: number | null
  barMaxWPx: number | null
  barMinWFrac: number | null
  barMinWPx: number | null
}
export function barErrorLayout(bar?: BarOptions, defMaxWidth?: string | number): ErrorBarLayout {
  // ECharts default barGap is '20%' (NOT 30%) and barCategoryGap is dynamic
  // (see barGrid.js: `Math.max(35 - columnCount*4, 15)%`).
  const catGap = bar?.categoryGap ? (parsePct(bar.categoryGap)?.frac ?? null) : null
  const gap = bar?.gap ? (parsePct(bar.gap)?.frac ?? 0.2) : 0.2
  const maxW = parsePct(bar?.maxWidth ?? defMaxWidth)
  const minW = bar?.minWidth ? parsePct(bar.minWidth) : null
  return {
    catGapFrac: catGap,
    barGapFrac: gap,
    barWidthPx: bar?.width ?? null,
    barMaxWFrac: maxW?.frac ?? null,
    barMaxWPx: maxW?.px ?? null,
    barMinWFrac: minW?.frac ?? null,
    barMinWPx: minW?.px ?? null,
  }
}

/** Resolve the per-bar pixel width and centre-to-centre step for `n` side-by-side
 *  bars given the category band width `band` (px) and the parsed layout.
 *
 *  Mirrors ECharts' own `doCalBarWidthAndOffset` exactly, so the error caps land
 *  on the same pixels ECharts uses for the bars:
 *    categoryGap = (catGapFrac ?? dynamic) · band
 *    autoWidth   = (band − categoryGap) / (n + barGap·(n−1))
 *    then each explicit barWidth / barMaxWidth / barMinWidth clips `w`, and
 *    step (centre-to-centre) = w · (1 + barGap). */
function errorBarStep(band: number, n: number, layout?: ErrorBarLayout): number {
  // ECharts dynamic default for barCategoryGap: smaller groups get a larger
  // categorical gap so the bars don't get too thin.
  const catGap = layout?.catGapFrac != null ? layout.catGapFrac : Math.max(35 - n * 4, 15) / 100
  const bg = layout?.barGapFrac != null ? layout.barGapFrac : 0.2
  const categoryGap = catGap * band
  // ECharts clips the final width by barMaxWidth (fraction of band or px) and
  // floors it by barMinWidth — in that order, minWidth winning.
  const clip = (w: number): number => {
    if (layout?.barMaxWFrac != null) w = Math.min(w, band * layout.barMaxWFrac)
    if (layout?.barMaxWPx != null) w = Math.min(w, layout.barMaxWPx)
    if (layout?.barMinWFrac != null) w = Math.max(w, band * layout.barMinWFrac)
    if (layout?.barMinWPx != null) w = Math.max(w, layout.barMinWPx)
    return w
  }
  let w: number
  if (layout?.barWidthPx != null) {
    // Explicit barWidth: ECharts does NOT restrict the width to the band
    // (barGrid.js "#6312, do not restrict width") — a wide bar overflows its
    // slot and the group spreads by the EXPLICIT width (still capped by
    // barMaxWidth). Clipping the offset step back to the auto width used to
    // shrink the centre-to-centre distance, squeezing the caps toward the band
    // centre and off their own wide bar (user bug #1335).
    w = clip(layout.barWidthPx)
  } else {
    w = Math.max((band - categoryGap) / (n + bg * (n - 1)), 0)
    w = clip(w)
  }
  return w * (1 + bg)
}

/**
 * Build a series / axis display name carrying LaTeX intent.
 *
 * DataViewer now auto-detects LaTeX from `$...$` / `$$...$$` delimiters in the
 * raw text, so `col.label` / `col.name` may ALREADY contain delimiters — in
 * that case we return the text verbatim (do not double-wrap). The legacy
 * per-column `nameIsLatex` / `labelIsLatex` flags are kept only as a fallback
 * for data authored under the old manual toggle: a flagged field without
 * delimiters is wrapped in `$...$` here so the chart rasterizer still sees it.
 */
function colNameForAxis(
  col?: { name: string; label?: string; nameIsLatex?: boolean; labelIsLatex?: boolean } | null,
): string {
  if (!col) return ''
  const label = col.label ?? ''
  const name = col.name ?? ''
  // Text already carries delimiters → it is LaTeX; pass through unchanged.
  if (label && /[$]/.test(label)) return label
  if (name && /[$]/.test(name)) return name
  // Legacy fallback: flagged column without delimiters.
  if (col.labelIsLatex && label) return `$${label}$`
  if (col.nameIsLatex && name) return `$${name}$`
  return colDisplayName(col)
}

/**
 * Axis-title name for a column: prefers the short **column title** (`col.name`)
 * over the descriptive column label (`col.label`). Axis titles should read the
 * column title by default (per user requirement), whereas legends / series
 * names keep the descriptive label via `colDisplayName` / `colNameForAxis`.
 * LaTeX intent (delimiters or legacy flags) is preserved, mirroring
 * `colNameForAxis`.
 */
function colTitleForAxis(
  col?: { name: string; label?: string; nameIsLatex?: boolean; labelIsLatex?: boolean } | null,
): string {
  if (!col) return ''
  const name = col.name ?? ''
  const label = col.label ?? ''
  // LaTeX intent wins regardless of which field carries it.
  if (name && /[$]/.test(name)) return name
  if (label && /[$]/.test(label)) return label
  if (col.nameIsLatex && name) return `$${name}$`
  if (col.labelIsLatex && label) return `$${label}$`
  return name || label || ''
}

/**
 * Merge columns from multiple datasets into a single virtual Dataset for
 * multi-sheet plotting. Aligned by X values using the primary dataset's X
 * column as the key. Y columns from other datasets are injected into the
 * primary dataset's columns/values, aligned by matching X values.
 *
 * Missing values are filled with NaN (echarts treats them as breaks/gaps).
 * Column IDs are preserved so SeriesStyle lookups still work.
 */
export function mergeMultiSheet(
  primary: Dataset,
  cfg: PlotConfig,
  allDatasets: Record<string, Dataset>,
): Dataset {
  const { seriesDatasets, errorCols } = cfg
  if (!seriesDatasets || Object.keys(seriesDatasets).length === 0) return primary

  const xCol = primary.columns.find((c) => c.id === cfg.xCol)
  if (!xCol) return primary

  const primaryLen = xCol.values.length

  // Align a column from `otherDs` onto the primary's X axis by matching X
  // values. Returns a values array the same length as the primary X, filled
  // with NaN where no match exists. Used for both the Y column and its error
  // column so a cross-dataset series and its error bar stay aligned to the same
  // points (error bars never span datasets).
  const alignByX = (otherDs: Dataset, otherColId: string): (number | string)[] | null => {
    const otherCol = otherDs.columns.find((c) => c.id === otherColId)
    const otherXCol = otherDs.columns.find((c) => c.id === cfg.xCol)
    if (!otherCol || !otherXCol) return null
    const lut = new Map<number | string, number | string>()
    const n = Math.min(otherXCol.values.length, otherCol.values.length)
    for (let i = 0; i < n; i++) {
      const xv = otherXCol.values[i]
      const yv = otherCol.values[i]
      if (xv != null && yv != null) lut.set(xv, yv)
    }
    const aligned: (number | string)[] = new Array(primaryLen).fill(NaN)
    for (let i = 0; i < primaryLen; i++) {
      const xv = xCol.values[i]
      if (xv != null && lut.has(xv)) aligned[i] = lut.get(xv)!
    }
    return aligned
  }

  const extraCols: Dataset['columns'] = []

  for (const yColId of cfg.yCols) {
    const dsId = seriesDatasets[yColId]
    if (!dsId || dsId === primary.id) continue
    const otherDs = allDatasets[dsId]
    if (!otherDs) continue

    const yAligned = alignByX(otherDs, yColId)
    if (yAligned) {
      const otherCol = otherDs.columns.find((c) => c.id === yColId)!
      extraCols.push({ ...otherCol, id: otherCol.id, values: yAligned })
    }

    // Error-bar column for this series: align it from the SAME (cross-dataset)
    // source so it stays within the series' own dataset, not the primary.
    const errColId = errorCols?.[yColId]
    if (errColId) {
      const eAligned = alignByX(otherDs, errColId)
      if (eAligned) {
        const otherErr = otherDs.columns.find((c) => c.id === errColId)!
        extraCols.push({ ...otherErr, id: otherErr.id, values: eAligned })
      }
    }
  }

  if (extraCols.length === 0) return primary

  // Merge: filter out duplicates (columns from primary that match extra column IDs)
  const existingIds = new Set(primary.columns.map((c) => c.id))
  const newCols = extraCols.filter((ec) => !existingIds.has(ec.id))

  return {
    ...primary,
    columns: [...primary.columns, ...newCols],
  }
}

/** Options for customising the linear least-squares fit. */
export interface LeastSquaresOpts {
  /** Fix the slope to this value; only the intercept is fitted. */
  fixSlope?: number
  /** Fix the intercept to this value; only the slope is fitted. */
  fixIntercept?: number
  /** Restrict data to this X range (inclusive). */
  xMin?: number
  /** Restrict data to this X range (inclusive). */
  xMax?: number
}

/** Least-squares linear fit with optional fixed parameters and X range. */
export function leastSquares(
  _xs: number[],
  _ys: number[],
  opts?: LeastSquaresOpts
): { slope: number; intercept: number; r2: number } | null {
  // Drop rows where either coordinate is missing / non-finite. Empty cells are
  // stored as NaN, and `Number('')`/`Number(undefined)` can also yield 0/NaN —
  // without this guard a single bad row poisons every summation and the whole
  // fit collapses to NaN.
  const finiteIdx: number[] = []
  for (let i = 0; i < _xs.length; i++) {
    if (Number.isFinite(_xs[i]) && Number.isFinite(_ys[i])) finiteIdx.push(i)
  }
  if (finiteIdx.length < 2) return null

  // Apply X-range filter (on the finite subset).
  const xmn = opts?.xMin ?? -Infinity
  const xmx = opts?.xMax ?? Infinity
  const idxs = opts?.xMin != null || opts?.xMax != null
    ? finiteIdx.filter((i) => _xs[i] >= xmn && _xs[i] <= xmx)
    : finiteIdx
  if (idxs.length < 2) return null

  const xs = idxs.map((i) => _xs[i])
  const ys = idxs.map((i) => _ys[i])
  const n = xs.length

  let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0
  for (let i = 0; i < n; i++) {
    sx += xs[i]
    sy += ys[i]
    sxx += xs[i] * xs[i]
    sxy += xs[i] * ys[i]
    syy += ys[i] * ys[i]
  }

  let slope: number, intercept: number

  if (opts?.fixSlope != null && opts?.fixIntercept != null) {
    slope = opts.fixSlope
    intercept = opts.fixIntercept
  } else if (opts?.fixSlope != null) {
    slope = opts.fixSlope
    intercept = (sy - slope * sx) / n
  } else if (opts?.fixIntercept != null) {
    intercept = opts.fixIntercept
    slope = sxx === 0 ? 0 : sxy / sxx  // sxy is Σ(x·y), sx·intercept subtracted
    // Recompute properly: Σ(x·(y-b)) / Σ(x²)  where sxy is Σ(x·y)
    slope = 0
    for (let i = 0; i < n; i++) {
      slope += xs[i] * (ys[i] - intercept)
    }
    slope = sxx === 0 ? 0 : slope / sxx
  } else {
    const denom = n * sxx - sx * sx
    if (denom === 0) return null
    slope = (n * sxy - sx * sy) / denom
    intercept = (sy - slope * sx) / n
  }

  const meanY = sy / n
  let ssTot = 0, ssRes = 0
  for (let i = 0; i < n; i++) {
    const pred = slope * xs[i] + intercept
    ssRes += (ys[i] - pred) ** 2
    ssTot += (ys[i] - meanY) ** 2
  }
  const r2 = ssTot === 0 ? 1 : 1 - ssRes / ssTot
  return { slope, intercept, r2 }
}

/** ECharts custom-series renderer for error bars (vertical line + end caps). */
/**
 * ECharts custom-series renderer for error bars (vertical line + end caps).
 *
 * When there are MULTIPLE Y series on a category axis, ECharts lays the bars
 * out as a GROUP inside each category band — each series' bar is offset left/
 * right of the band centre. A naive error series keyed only on the category
 * name would therefore land in the GAP between the grouped bars. To keep the
 * error bar centred on ITS OWN bar we shift it by the series' slot offset.
 *
 * `totalSeries` = number of visible Y series sharing the band; `api.value(3)`
 * carries this error bar's 0-based slot index (`k`). The offset comes from
 * `layout` (built from the SAME BarOptions that draw the bars) via
 * `errorBarStep`, so the cap tracks `barWidth` / `barMaxWidth` /
 * `barCategoryGap` / `barGap` instead of a hardcoded 0.8 — previously the caps
 * froze at a fixed position and ignored any bar-width change.
 */
export function makeErrorRenderer(totalSeries: number, layout?: ErrorBarLayout) {
  return (_params: unknown, api: any) => {
    const xVal = api.value(0)
    const yVal = api.value(1) as number
    const err = api.value(2) as number
    const k = (api.value(3) as number) ?? 0
    const base = api.coord([xVal, yVal])
    const xPx = base[0] as number
    const yHigh = api.coord([xVal, yVal + err])[1] as number
    const yLow = api.coord([xVal, yVal - err])[1] as number
    let dx = 0
    if (totalSeries > 1) {
      // Band width in pixels: for a category axis `api.size([1,0])` is exactly
      // one band; for a value/log axis it is px-per-unit (proxy for grouped
      // spacing). `errorBarStep` turns that band + the real BarOptions layout
      // into the centre-to-centre step between adjacent grouped bars.
      const sz = api.size([1, 0])
      const band = Array.isArray(sz) ? (sz[0] as number) : (typeof sz === 'number' ? sz : 0)
      if (Number.isFinite(band) && band > 0) {
        const step = errorBarStep(band, totalSeries, layout)
        // Centred group: slot k sits at (k - (N-1)/2) · step from the band centre.
        dx = (k - (totalSeries - 1) / 2) * step
      }
    }
    const cx = xPx + dx
    const hw = 4
    const color = ((api.visual('color') as string) ?? '#000000') as string
    return {
      type: 'group',
      children: [
        { type: 'line', shape: { x1: cx, y1: yHigh, x2: cx, y2: yLow }, style: { stroke: color, lineWidth: 1 } },
        { type: 'line', shape: { x1: cx - hw, y1: yHigh, x2: cx + hw, y2: yHigh }, style: { stroke: color, lineWidth: 1 } },
        { type: 'line', shape: { x1: cx - hw, y1: yLow, x2: cx + hw, y2: yLow }, style: { stroke: color, lineWidth: 1 } },
      ],
    } as any
  }
}

/** Single-series convenience wrapper (kept for legacy callers). */
export function renderErrorItem(_params: unknown, api: any) {
  return makeErrorRenderer(1)(_params, api)
}

/**
 * ECharts custom-series renderer for HORIZONTAL (X-axis) error bars:
 * horizontal line through the point + vertical end caps. Data items are
 * [x, y, err]; `api.coord` maps both ends through the (possibly log / broken)
 * X scale, exactly like the vertical renderer mirrors the Y scale. No
 * grouped-slot offset is needed — multiple series' X error bars sit at their
 * own Y heights, so they never collide.
 */
export function makeXErrorRenderer() {
  return (_params: unknown, api: any) => {
    const xVal = api.value(0)
    const yVal = api.value(1) as number
    const err = (api.value(2) as number) ?? 0
    const base = api.coord([xVal, yVal])
    const yPx = base[1] as number
    const xHigh = api.coord([xVal + err, yVal])[0] as number
    const xLow = api.coord([xVal - err, yVal])[0] as number
    const vh = 4
    const color = ((api.visual('color') as string) ?? '#000000') as string
    return {
      type: 'group',
      children: [
        { type: 'line', shape: { x1: xLow, y1: yPx, x2: xHigh, y2: yPx }, style: { stroke: color, lineWidth: 1 } },
        { type: 'line', shape: { x1: xLow, y1: yPx - vh, x2: xLow, y2: yPx + vh }, style: { stroke: color, lineWidth: 1 } },
        { type: 'line', shape: { x1: xHigh, y1: yPx - vh, x2: xHigh, y2: yPx + vh }, style: { stroke: color, lineWidth: 1 } },
      ],
    } as any
  }
}

/**
 * Categorical point styles for "point style by label column" (labelCols).
 * Distinct label values (first-seen order) cycle through this colour list and
 * marker-shape list, so a scatter whose points carry a category column (e.g.
 * catalyst, sample site) renders one colour + shape per category without
 * splitting the series (legend / fit / error-bar bindings stay intact).
 *
 * Aligned with matplotlib (#1368): colours are the tab10 default cycle, and
 * the marker set mirrors matplotlib's marker vocabulary (o s ^ v < > D d p h
 * P X *) — shapes ECharts lacks natively are supplied as path:// outlines
 * (they scale to symbolSize like any symbol and flow through legendIconOf
 * verbatim).
 */
export const CATEGORY_COLORS = [
  '#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd',
  '#8c564b', '#e377c2', '#7f7f7f', '#bcbd22', '#17becf',
]
// Matplotlib char → ECharts symbol:
//   o→circle  s→rect  ^→triangle  D→diamond；v/<>/d/p/h/P/X/* → path://
//
// IMPORTANT (#1369): ECharts STRETCHES a path:// symbol's bounding box to
// symbolSize × symbolSize (probe-verified: a 4×10 path rendered as a full
// square diamond — identical to the native one). Every path below therefore
// carries two DEGENERATE zero-area anchor subpaths (`M0,0L0,0 M10,10L10,10`)
// that pin the bounding box to exactly 10×10, so the stretch becomes a
// uniform scale and the shape's proportions survive. Legend icons go through
// the same strings, so chart and legend finally agree.
const PATH_BOX_ANCHORS = 'M0,0L0,0M10,10L10,10'
export const CATEGORY_SYMBOLS = [
  'circle',            // o
  'rect',              // s
  'triangle',          // ^
  `path://M0,0L10,0L5,10Z${PATH_BOX_ANCHORS}`,                                          // v  down triangle
  `path://M10,0L10,10L0,5Z${PATH_BOX_ANCHORS}`,                                         // <  left triangle
  `path://M0,0L10,5L0,10Z${PATH_BOX_ANCHORS}`,                                          // >  right triangle
  'diamond',           // D
  `path://M5,0L7,5L5,10L3,5Z${PATH_BOX_ANCHORS}`,                                       // d  thin diamond
  `path://M5,0L9.76,3.45L7.94,9.05L2.06,9.05L0.24,3.45Z${PATH_BOX_ANCHORS}`,            // p  pentagon
  `path://M5,0L9.33,2.5L9.33,7.5L5,10L0.67,7.5L0.67,2.5Z${PATH_BOX_ANCHORS}`,           // h  hexagon
  `path://M3.5,0H6.5V3.5H10V6.5H6.5V10H3.5V6.5H0V3.5H3.5Z${PATH_BOX_ANCHORS}`,          // P  filled plus
  `path://M0.6,2.2L2.2,0.6L5,3.4L7.8,0.6L9.4,2.2L6.6,5L9.4,7.8L7.8,9.4L5,6.6L2.2,9.4L0.6,7.8L3.4,5Z${PATH_BOX_ANCHORS}`, // X filled x
  `path://M5,0L6.18,3.38L9.76,3.45L6.9,5.62L7.94,9.05L5,7L2.06,9.05L3.1,5.62L0.24,3.45L3.82,3.38Z${PATH_BOX_ANCHORS}`,  // * star
] as const

export const PALETTE = ['#E60000', '#0061FF', '#00A651', '#F2A900', '#93509C']

// ── Title / theme helpers (GV-11 templates + LaTeX titles) ──

const LATEX_TITLE_RE = /\$[^$]+\$/

/**
 * Render a LaTeX source string to a data-URL for an ECharts `graphic.image`.
 * By default it returns a TRUE VECTOR SVG data-URL (MathJax tex→svg), which the
 * 2D (SVG) renderer paints natively and which survives SVG export as a crisp
 * vector. Pass `asPng=true` ONLY for the 3D (canvas) renderer, which cannot
 * paint an SVG data-URL — Chromium's canvas `drawImage` silently drops it — so
 * we rasterize to PNG on demand. Returns null (→ caller falls back to plain
 * text) only when rendering is genuinely unavailable.
 */
async function rasterizeMath(
  tex: string,
  color: string,
  fontSize: number,
  displayMode = true,
  rotateRad = 0,
  asPng = false,
): Promise<{ dataURL: string; w: number; h: number } | null> {
  const r = await latexToImage(tex, color, fontSize, displayMode, rotateRad)
  if (!r) return null
  if (asPng) {
    // The 3D (canvas) renderer cannot paint an SVG data-URL — Chromium's
    // canvas `drawImage` silently drops it — so rasterize to PNG instead. The
    // 2D (SVG) renderer and the Canvas tool use the vector `dataURL` directly.
    const png = await latexToPng(r)
    if (!png) return null
    return { dataURL: png, w: r.w, h: r.h }
  }
  return { dataURL: r.dataURL, w: r.w, h: r.h }
}

/**
 * Build the ECharts title block for a graph. When the (effective) title text
 * contains a `$...$` math expression it is rendered with MathJax tex→svg as a
 * TRUE VECTOR SVG data-URL, placed as a centered `graphic` image — this
 * survives PNG / SVG export as a crisp vector (ECharts `title.text` cannot
 * render LaTeX, and a DOM overlay would be dropped on export). The 3D (canvas)
 * renderer needs a PNG instead, handled by `rasterizeMath(..., asPng=true)`.
 * Plain titles (and any render failure) fall back to the normal `title.text`
 * option, styled by the active theme.
 */
export async function buildTitleBlock(
  cfg: PlotConfig,
  fallback: string,
): Promise<{ title: any; graphic?: any }> {
  const theme = cfg.theme
  const showTitle = cfg.showTitle ?? (cfg.title?.trim() !== '')
  const raw = showTitle ? (cfg.title?.trim() || fallback) : ''
  const titleColor = theme?.titleColor ?? '#000000'
  const titleFontSize = theme?.titleFontSize ?? 24
  if (raw && LATEX_TITLE_RE.test(raw)) {
    const tex = toKatex(raw)
    // Title math must survive BOTH renderers: the 2D (SVG) charts paint the
    // vector SVG data-URL natively; the 3D (canvas) chart needs a PNG because
    // canvas `drawImage` drops SVG. `asPng` only kicks in for 3D.
    const is3d = cfg.dimension === '3d'
    const r = await rasterizeMath(tex, titleColor, titleFontSize, true, 0, is3d)
    if (r && Number.isFinite(r.w) && Number.isFinite(r.h) && r.w > 0 && r.h > 0) {
      // Compute an explicit pixel-left for the centered title image rather
      // than relying on the `graphic` `left:'center'` keyword, which is
      // honoured inconsistently between the canvas and SVG renderers (it
      // landed at the top-RIGHT under canvas). `cfg.plotWidth` is the chart
      // pixel width, so centering is deterministic and renderer-independent.
      const centerX = Number.isFinite(cfg.plotWidth as number) ? (cfg.plotWidth as number) / 2 : 728 / 2
      const left = Math.round(centerX - r.w / 2)
      return {
        title: { text: '', left: 'center', top: 6 },
        graphic: {
          type: 'image',
          left,
          top: 6,
          z: 100,
          style: { image: r.dataURL, width: r.w, height: r.h },
        },
      }
    }
    // rasterization unavailable → show the formula source as plain text
    return {
      title: {
        text: tex,
        left: 'center',
        top: 8,
        textStyle: { color: titleColor, fontSize: titleFontSize, fontWeight: 'normal' },
      },
    }
  }
  return {
    title: {
      text: raw,
      left: 'center',
      top: 8,
      textStyle: { color: titleColor, fontSize: titleFontSize, fontWeight: 'normal' },
    },
  }
}

/**
 * Render a `$...$`-containing axis name (X/Y) to a TRUE VECTOR SVG data-URL
 * (MathJax tex→svg) and return a `graphic` element positioned at the axis-name
 * slot; the caller should set the axis `name` to '' (or a plain-text fallback)
 * to avoid a duplicate. Axis names cannot use rich text / HTML in ECharts, so
 * rendering to a `graphic` image is the only way to show real math while still
 * surviving PNG/SVG export as a vector. Only invoked for 2D charts (the 3D
 * path skips axis-name LaTeX because `grid3D` has no reliable pixel geometry).
 */
interface AxisNameRes {
  name: string
  graphic?: any
}
async function latexAxisName(
  raw: string,
  axis: 'x' | 'y',
  geo: { left: number; top: number; w: number; h: number },
  color: string,
  fontSize: number,
): Promise<AxisNameRes> {
  if (!raw || !LATEX_TITLE_RE.test(raw)) return { name: raw }
  if (typeof document === 'undefined') return { name: raw.replace(/\$/g, '') }
  // Guard against non-finite grid geometry: a `graphic.image` with a NaN
  // `left`/`top` makes ECharts emit an invalid SVG transform matrix
  // (`matrix(0,1,-1,0,NaN,NaN)`) that throws and breaks the whole chart. If the
  // geometry isn't usable we fall back to plain (de-`$`'d) text instead of
  // crashing — the LaTeX raster is a nice-to-have, never worth a white screen.
  if (![geo.left, geo.top, geo.w, geo.h].every((v) => Number.isFinite(v))) {
    return { name: raw.replace(/\$/g, '') }
  }
  const tex = toKatex(raw)
  // Y-axis labels are vertical: pre-rotate the raster instead of using
  // ECharts' SVG `rotation`/`origin` (which produces `matrix(0,1,-1,0,NaN,NaN)`).
  const rotateRad = axis === 'y' ? -Math.PI / 2 : 0
  const r = await rasterizeMath(tex, color, fontSize, false, rotateRad)
  if (!r || !Number.isFinite(r.w) || !Number.isFinite(r.h) || r.w <= 0 || r.h <= 0) {
    return { name: raw.replace(/\$/g, '') }
  }
  if (axis === 'x') {
    const cx = geo.left + geo.w / 2
    const cy = geo.top + geo.h + 30 // below the x axis, mirroring nameGap
    return {
      name: '',
      graphic: {
        type: 'image',
        left: cx - r.w / 2,
        top: cy,
        z: 99,
        silent: true,
        style: { image: r.dataURL, width: r.w, height: r.h },
      },
    }
  }
  // y axis: vertical label, centered on the axis. NOTE: we pre-rotate the
  // rasterized image instead of using ECharts' `rotation`/`origin:'center'`
  // on `graphic.image` — under the SVG renderer that combination makes ECharts
  // read the element's bounding box to compute the rotation center, which is
  // unavailable at paint time and yields `matrix(0,1,-1,0,NaN,NaN)`, crashing
  // the whole chart (issue: 轴标题 LaTeX 不显示).
  const cx = geo.left - 46
  const cy = geo.top + geo.h / 2
  return {
    name: '',
    graphic: {
      type: 'image',
      left: cx - r.w / 2,
      top: cy - r.h / 2,
      z: 99,
      silent: true,
      style: { image: r.dataURL, width: r.w, height: r.h },
    },
  }
}

/**
 * Draw all four classic frame edges (top / right / bottom / left) as 1px
 * `graphic` lines. `grid.borderWidth` does NOT render the grid box in ECharts 5
 * (verified via SSR), and axis `axisLine` rendering is inconsistent between the
 * canvas and SVG renderers — so we draw every edge explicitly with `line`
 * graphics (vertical `rect` shapes also fail to render, hence `line`). Geometry
 * matches the cfg-derived grid box used by the main cartesian builder.
 */
/**
 * Sort category labels for a bar/column X axis so that numeric labels are
 * ordered by their numeric value (not lexicographically — avoids the "10" < "2"
 * bug) while non-numeric labels keep their first-seen order and trail the
 * numeric ones. Labels remain the original strings (axis shows text, not
 * numbers-as-numbers).
 */
function orderCategories(cats: string[]): string[] {
  const num: { k: string; v: number }[] = []
  const txt: string[] = []
  for (const k of cats) {
    const n = Number(k)
    if (k.trim() !== '' && Number.isFinite(n)) num.push({ k, v: n })
    else txt.push(k)
  }
  num.sort((a, b) => a.v - b.v)
  return [...num.map((x) => x.k), ...txt]
}

/**
 * True when the X (independent) column of a dataset contains at least one
 * non-numeric cell. Used to force bar charts with a text X column onto the
 * categorical builder (X position = category index, axis label = raw text)
 * instead of the generic value-axis builder, which would drop text cells.
 */
function hasTextX(dataset: Dataset, cfg: PlotConfig): boolean {
  const col = dataset.columns.find((c) => c.id === cfg.xCol)
  if (!col) return false
  return col.values.some((v) => !Number.isFinite(Number(v)))
}

/**
 * Convert a single raw cell value to a category-axis STRING key, or `null`
 * when the cell holds no meaningful category. Empty / missing / nullish /
 * NaN/±∞ values are dropped — they represent phantom rows the user did not
 * actually fill in, not a user-meaningful category.
 *
 * Why this exists: dataset creation/typing quirks can leave literal JS `NaN`
 * numbers in a column (default number cells from `createDataset`, `addRows`
 * padding, or text-typed-into-number-col coercion). `String(NaN) === "NaN"`
 * would otherwise leak that phantom row onto the rendered xAxis as a "NaN"
 * tick, surprising users who typed only N rows and see N+1 categories. This
 * guard drops it at the source so all downstream category lookups
 * (catOrder, group maps, pie/funnel/heatmap axis sets, etc.) stay in sync.
 *
 * Pass the returned key straight to ECharts `xAxis.data`; `null` is skipped.
 */
function categoryKey(v: unknown): string | null {
  if (v == null) return null
  if (typeof v === 'number' && !Number.isFinite(v)) return null
  const s = String(v).trim()
  return s === '' ? null : s
}

/**
 * Bulk form of `categoryKey`: turn a column's raw values into a list of unique
 * category strings in first-seen order, dropping nullish / NaN / empty cells.
 * Used by builders whose category axis is assembled independently of any Y
 * column (heatmap x/y axes, etc.).
 */
function categoryKeys(values: readonly unknown[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const v of values) {
    const k = categoryKey(v)
    if (k == null || seen.has(k)) continue
    seen.add(k); out.push(k)
  }
  return out
}

function edgeFrameGraphics(left: number, top: number, w: number, h: number, color: string): any[] {
  const line = (x1: number, y1: number, x2: number, y2: number) => ({
    type: 'line' as const,
    shape: { x1, y1, x2, y2 },
    style: { stroke: color, lineWidth: 1 },
    silent: true,
    z: 100,
  })
  return [
    line(left, top, left + w, top), // top
    line(left + w, top, left + w, top + h), // right
    line(left, top + h, left + w, top + h), // bottom
    line(left, top, left, top + h), // left
  ]
}

/**
 * Prepare any series-name (legend entry) containing `$...$` math for raster
 * rendering. ECharts legend cannot show LaTeX natively, and the rich-text
 * `backgroundColor.image` trick is UNRELIABLE in BOTH renderers (the canvas
 * renderer mis-paints it and leaks the literal `{key}` text; the SVG renderer
 * drops the image entirely — see the SVG-export patch below for the same
 * finding). So instead we:
 *   (1) HIDE the raw LaTeX text for those entries (so no `{lg0}` / `$E=mc^2$`
 *       leak — a clean blank is preferable to broken text), and
 *   (2) stash `{name, tex, color}` into `option.__legendLatex`; the caller
 *       runs `placeLegendLatexImages()` AFTER `setOption` (when the legend
 *       layout is known) to overlay each math image as a positioned
 *       `graphic.image`. This mechanism is identical to the title / axis-name
 *       LaTeX and renders reliably in both renderers — and appears in exports
 *       automatically because the graphics live inside the option.
 * Toggle-on-click keeps working because `legend.data` still lists the real
 * series names.
 */
async function decorateLatexLegend(option: any): Promise<void> {
  const legend = option?.legend
  if (!legend || legend.show === false) return
  const series = Array.isArray(option.series)
    ? option.series
    : option.series
      ? [option.series]
      : []
  if (series.length === 0) return
  // Ensure `legend.data` lists the real series names up front (needed for
  // toggle + so we know the item order when computing positions later).
  // Build it as an ARRAY OF OBJECTS (`{name, icon?}`) so we can later set
  // `icon: 'none'` on LaTeX entries to suppress ECharts' color indicator.
  // If we used bare strings, ECharts would still draw the default color
  // indicator for each item and the formatter alone would not be able to
  // remove it — the user would see a stray colored rect next to the
  // overlaid math image, which was the original "color block on the
  // formula" bug we are fixing here.
  // Names of series that must NOT appear in the legend (error-bar overlays,
  // etc.). Computed once so both the auto-build and the normalize paths below
  // can drop them consistently.
  const excludedNames = new Set(
    series.filter((s: any) => s?.noLegend).map((s: any) => s.name).filter((n: any) => typeof n === 'string'),
  )
  if (!Array.isArray(legend.data) || legend.data.length === 0) {
    legend.data = series
      .filter((s: any) => !s?.noLegend && typeof s?.name === 'string')
      .map((s: any) => ({
        name: s.name,
        // `legendIcon` (set by the label-category legend proxies above) makes
        // the legend marker use the category's actual marker shape instead of
        // ECharts' default roundRect.
        ...(typeof s.legendIcon === 'string' ? { icon: s.legendIcon } : {}),
      }))
  } else {
    // Normalize any pre-existing string entries to `{name}` objects so the
    // icon-suppression pass below can mutate them uniformly. Items that are
    // already objects (set by chart builders) are kept as-is. Drop any entry
    // whose name belongs to a `noLegend` series (error-bar overlays, etc.).
    legend.data = legend.data
      .map((it: any) => (typeof it === 'string' ? { name: it } : it))
      .filter((it: any) => !(it && typeof it.name === 'string' && excludedNames.has(it.name)))
  }
  // Marker color must match the SERIES color (not the text color), so the
  // legend item reads "this series is red → math label is red". We resolve
  // it in this order:
  //   1. `s.itemStyle.color` / `s.lineStyle.color` — explicit per-series color.
  //   2. `option.color[i % len]` — ECharts' default palette, same source that
  //      ECharts itself uses to draw the built-in legend indicator. Falling
  //      back to text color here would render a BLACK marker even when the
  //      series is bright red, which made the legend look "missing its
  //      pattern" — users would see a black square (or no square at all if
  //      the icon-suppression also dropped the native indicator before the
  //      custom one was drawn).
  //   3. `textStyle.color` — last-resort, only used if neither (1) nor (2)
  //      resolves (e.g. callers that built the option without `option.color`).
  const palette: string[] = Array.isArray(option?.color) ? option.color.filter((c: any) => typeof c === 'string') : []
  // Legend text defaults to textStyle.color (typically #000). The formula
  // image is laid in this slot, so it should match the rest of the legend
  // text and be black-ish, NOT the series color. We only use the series
  // color for the marker (the small shape on the left of each legend item).
  const textColor = (option?.textStyle?.color as string) || '#000000'
  // Legend math must be typeset at the SAME size as the plain legend text,
  // otherwise a `$...$` series name renders visibly smaller (or larger) than
  // the plain names sitting next to it in the same legend row.
  //
  // The chart builders style the legend via `legend.textStyle.fontSize`
  // (theme-driven: `cfg.theme.fontSize ?? 18`, or 11 for one chart type), so
  // read that value here. This used to be a hard-coded `11`, which made every
  // LaTeX legend entry noticeably smaller than its neighbours.
  const legendFontSize: number =
    (typeof (legend.textStyle as any)?.fontSize === 'number'
      ? (legend.textStyle as any).fontSize
      : undefined)
    ?? (typeof option?.textStyle?.fontSize === 'number' ? option.textStyle.fontSize : 18)
  const latexEntries: { name: string; tex: string; markerColor: string; textColor: string; symbol: string; type: string; richKey: string; image: { dataURL: string; w: number; h: number } }[] = []
  for (let i = 0; i < series.length; i++) {
    const s: any = series[i]
    const nm = s?.name
    if (typeof nm !== 'string' || !LATEX_TITLE_RE.test(nm)) continue
    // Series names may be a mix of text and `$...$`/`$$...$$` math (e.g.
    // `浓度 ($\mu$M)`). Use `toKatex` so mixed labels render correctly instead
    // of the old single-formula assumption that only stripped one enclosing `$`.
    const explicit = s?.itemStyle?.color ?? s?.lineStyle?.color
    const markerColor = (typeof explicit === 'string' && explicit)
      || palette[i % palette.length]
      || textColor
    // Marker shape must mirror the SERIES symbol, otherwise the legend reads
    // as a flat color block even when the chart is a scatter (round dots) or
    // a step line (square markers). ECharts resolves per-series `symbol`
    // itself; we just propagate it for the custom rasterized-marker we draw
    // in `placeLegendLatexImages`. Default by series type when the series
    // didn't set one (line → no marker, but the legend still shows the
    // series-color block; we pick `rect` as a sensible default for line
    // legends).
    const sType = s?.type
    const rawSym = s?.symbol
    const symbol = (typeof rawSym === 'string' && rawSym && rawSym !== 'none')
      ? rawSym
      : sType === 'scatter' ? 'circle'
      : sType === 'line' ? 'rect'
      : sType === 'bar' ? 'rect'
      : 'rect'
    // Rasterize the formula to a MathJax vector SVG. We do this HERE (before
    // setOption) because the new legend-label mechanism — `legend.textStyle.rich`
    // with `backgroundColor.image` — needs the dataURL up front, so ECharts
    // measures the rich segment's `width`/`height` and reserves the correct
    // item slot during legend layout. The old post-render `graphic.image`
    // overlay approach could not do this and drifted right on the second+
    // LaTeX entry.
    const texStr = toKatex(nm)
    const r = await rasterizeMath(texStr, textColor, legendFontSize, false)
    if (!r) continue
    latexEntries.push({
      name: nm,
      tex: texStr,
      markerColor,
      textColor,
      symbol,
      type: sType || 'line',
      richKey: '__latex_' + i,
      image: { dataURL: r.dataURL, w: r.w, h: r.h },
    })
  }
  if (latexEntries.length === 0) return
  // --- LaTeX label = rich-text background image, with ECharts reserving the
  // correct item width. ---
  //
  // The formula is embedded as `legend.textStyle.rich[key].backgroundColor.image`.
  // ECharts measures the rich segment using its explicit `width`/`height` (NOT
  // the text glyph width — that would be ~3px for our space placeholder) and
  // reserves that much horizontal space for the legend item, so the *next*
  // item starts at the correct x. Previously we set `formatter = () => ''`
  // and overlaid a `graphic.image` whose x was hand-computed via `cursorX` —
  // but ECharts only reserved ~0px for the hidden text, so the second+ LaTeX
  // entry's formula image drifted further right with each preceding entry's
  // formula width. Letting ECharts own the layout via `width`/`height` is the
  // correct, drift-free solution. The text content of the rich segment is a
  // single space, so ECharts doesn't draw any visible glyph — only the
  // background image, which IS the formula.
  const prevTextStyle = legend.textStyle || {}
  const prevRich = (prevTextStyle as any).rich || {}
  const rich: Record<string, any> = { ...prevRich }
  for (const e of latexEntries) {
    rich[e.richKey] = {
      backgroundColor: {
        image: e.image.dataURL,
        width: e.image.w,
        height: e.image.h,
      },
      width: e.image.w,
      height: e.image.h,
      padding: [0, 0, 0, 0],
    }
  }
  legend.textStyle = { ...prevTextStyle, color: textColor, rich }
  // Formatter: LaTeX names render as a rich segment keyed by `richKey`; other
  // names fall through to the previous formatter (or are returned as-is).
  const prevFmt = legend.formatter
  const latexNames = new Set(latexEntries.map((e) => e.name))
  legend.formatter = (name: any) => {
    if (latexNames.has(name)) {
      const e = latexEntries.find((x) => x.name === name)
      if (e) return `{${e.richKey}| }`
      return ' '
    }
    return typeof prevFmt === 'function' ? prevFmt(name) : name
  }
  // Custom-series marker fix. ECharts only draws a native legend marker for
  // standard series types (line/bar/scatter/pie). For the `custom` series type
  // (our error-bar renderer), it draws nothing — the legend entry would read
  // as a formula with no color indicator next to it, breaking the visual
  // rhythm. Fix: force a native colored marker by setting
  // `legend.data[i].icon` + `itemStyle.color`, which ECharts honors for any
  // series type (verified empirically: a `custom` legend item with
  // `{icon:'diamond', itemStyle:{color:'#ff00ff'}}` renders as a magenta
  // diamond). Standard series already draw their own native marker (shape +
  // color from the series), so we leave them alone.
  if (Array.isArray(legend.data)) {
    for (let i = 0; i < legend.data.length; i++) {
      const item = legend.data[i]
      if (typeof item !== 'object' || item == null) continue
      if (!latexNames.has(item.name)) continue
      const e = latexEntries.find((x) => x.name === item.name)
      if (!e) continue
      if (e.type === 'custom') {
        item.icon = legendIconOf(e.symbol)
        item.itemStyle = { ...(item.itemStyle || {}), color: e.markerColor }
      }
    }
  }
  // Lightweight metadata for any post-render consumer. The formula image is
  // no longer overlaid as a `graphic` (ECharts renders it as the legend text
  // itself), but downstream code may still inspect types/symbols.
  option.__legendLatex = latexEntries.map((e) => ({
    name: e.name, markerColor: e.markerColor, symbol: e.symbol, type: e.type, richKey: e.richKey,
  }))
}

/**
 * No-op retained for call-site compatibility.
 *
 * LaTeX legend labels are now rendered natively by ECharts as
 * `legend.textStyle.rich[key].backgroundColor.image` (set up in
 * `decorateLatexLegend` BEFORE `setOption`), and any `custom`-series legend
 * markers are forced via `legend.data[i].icon` + `itemStyle.color` in the
 * same pass. ECharts now owns the full item layout — width, marker slot, and
 * text position — so there is nothing to overlay after `setOption` runs.
 *
 * The previous version of this function hand-computed a `cursorX` from
 * `legend.left/top` + `itemWidth` + `textGap` + formula `r.w` + `itemGap` and
 * pushed a `graphic.image` for each LaTeX entry. That drifted right on the
 * second+ LaTeX entry because ECharts had reserved only ~0px for the
 * formatter-hidden text, while our `cursorX` advanced by the full formula
 * width. The rich-text label + native icon approach eliminates the drift.
 */
export async function placeLegendLatexImages(
  _chart: any,
  _option: any,
): Promise<void> {
  return
}


/**
 * Post-process a built ECharts option: convert any axis `name` containing
 * `$...$` math into a rasterized `graphic` image and clear the plain-text name.
 * Reads geometry from `grid`/`grid3D` and axis color from `textStyle`. Safe
 * no-op for charts without cartesian axes (pie / radar / heatmap / funnel).
 */
async function decorateLatexAxisNames(option: any, cfg?: PlotConfig): Promise<any> {
  // Legend LaTeX entries (series names containing `$...$`) are prepared here
  // (text hidden + metadata stashed); the actual math images are overlaid as
  // `graphic.image` by `placeLegendLatexImages()` AFTER `setOption`, since that
  // needs the resolved legend layout. This applies to EVERY chart type
  // (including pie/radar/heatmap/funnel, which
  // have no cartesian grid), so it runs before the grid check below.
  await decorateLatexLegend(option)
  // ── Legend layout: vertical stack vs horizontal wrap ──────────────────────
  // Honour `cfg.legendVertical`:
  //   • true  → `orient:'vertical'` : each series gets its OWN line
  //             (Signal on line 1, Error on line 2, …), stacked top→down from the
  //             existing `left/top` anchor.
  //   • false (default) → `orient:'horizontal'` : items sit side by side and only
  //             wrap to a new line when they overflow the canvas width. Both modes
  //             use `type:'plain'` (never the single-row scrolling `scroll` type).
  // Injected here — before the grid check — so it covers EVERY chart type
  // (incl. pie/radar/heatmap/funnel, which have no cartesian grid and would
  // otherwise skip this pass).
  if (cfg && option.legend) {
    const applyLegendLayout = (lg: any) => {
      if (lg && typeof lg === 'object') {
        lg.type = 'plain'
        lg.orient = cfg.legendVertical ? 'vertical' : 'horizontal'
      }
    }
    if (Array.isArray(option.legend)) option.legend.forEach(applyLegendLayout)
    else applyLegendLayout(option.legend)
  }
  // Only 2D cartesian charts have a pixel `grid` with reliable geometry for
  // placing the LaTeX image; 3D (grid3D, box-based, often centered) would be
  // mis-positioned, so axis-name LaTeX is skipped there (title LaTeX still
  // applies via buildTitleBlock). Pie/radar/heatmap/funnel have no x/y axes.
  const grid = Array.isArray(option.grid) ? option.grid[0] : option.grid
  if (!grid) return option

  // ── Outliner "坐标轴系统" 显隐 ──
  // When the axis-system layer is toggled off in the unified palette, neutralize
  // EVERY cartesian x/y axis at this final choke point: axis line, ticks,
  // labels, the axis `name`, AND the splitLine grid lines. Several per-chart
  // builders re-enable splitLine AFTER buildAxisEnvironment, so this is the
  // only place that reliably hides the whole axis system at once. (3D charts
  // have no cartesian `grid` and return above, so their axes are out of scope.)
  if (cfg?.layerVis?.['axis'] === false) {
    for (const axKey of ['xAxis', 'yAxis'] as const) {
      const axArr = (option as any)[axKey]
      if (!axArr) continue
      const arr = Array.isArray(axArr) ? axArr : [axArr]
      for (const a of arr) {
        if (!a) continue
        a.axisLine = { ...(a.axisLine ?? {}), show: false }
        a.axisTick = { ...(a.axisTick ?? {}), show: false }
        a.axisLabel = { ...(a.axisLabel ?? {}), show: false }
        a.splitLine = { ...(a.splitLine ?? {}), show: false }
        if (a.name !== undefined) a.name = ''
        if (a.nameTextStyle) a.nameTextStyle = { ...(a.nameTextStyle), show: false }
      }
    }
  }
  const ax = (option?.textStyle?.color as string) ?? '#000000'
  const left = typeof grid.left === 'number' ? grid.left : 64
  const top = typeof grid.top === 'number' ? grid.top : 44
  const w = typeof grid.width === 'number' ? grid.width : 600
  const h = typeof grid.height === 'number' ? grid.height : 400
  const geo = { left, top, w, h }
  // `graphic` may be a single element object (e.g. a title-LaTeX image spread
  // via `...tb`) or an array. Normalize to an array so axis-LaTeX images can be
  // appended without clobbering an existing single-object graphic.
  const existing = option.graphic
  const graphics: any[] = Array.isArray(existing) ? existing : existing ? [existing] : []
  const applyAxis = async (axArr: any, axis: 'x' | 'y'): Promise<void> => {
    if (!Array.isArray(axArr)) return
    for (const a of axArr) {
      if (typeof a?.name !== 'string' || !LATEX_TITLE_RE.test(a.name)) continue
      // Typeset the math axis name at the SAME size the plain name would use.
      // Every chart builder styles axis names via `nameTextStyle.fontSize`
      // (= `axTitleSize(cfg)` = `cfg.theme.axisLabelFontSize ?? 22`), so read
      // the axis's own value. This used to be a hard-coded `12`, which made a
      // `$...$` axis name render ~45% smaller than a plain-text name on the
      // very same axis. NOTE: the fallback repeats `axTitleSize`'s formula
      // inline on purpose — `axTitleSize` is a `const` arrow declared LATER in
      // this module, so referencing it here would hit a TDZ error at call time.
      const nameSize: number =
        typeof a?.nameTextStyle?.fontSize === 'number'
          ? a.nameTextStyle.fontSize
          : (cfg?.theme?.axisLabelFontSize ?? 22)
      const res = await latexAxisName(a.name, axis, geo, ax, nameSize)
      a.name = res.name
      if (res.graphic) graphics.push(res.graphic)
    }
  }
  // The box/histogram/categorical-bar/grouped-bar/bubble builders use a
  // single-object `yAxis`/`xAxis` (not an array). Normalize to arrays so those
  // axes also receive LaTeX rasterization — previously `applyAxis` returned
  // early on non-array axes, so LaTeX axis labels silently never rendered for
  // these five chart types (见 续8: 轴标签须支持 $...$ 公式).
  if (option.xAxis && !Array.isArray(option.xAxis)) option.xAxis = [option.xAxis]
  if (option.yAxis && !Array.isArray(option.yAxis)) option.yAxis = [option.yAxis]
  // ── User-settable axis tick-label rotation ──────────────────────────────
  // Honour an explicit xLabelRotate / yLabelRotate from the plot config. When
  // unset, the chart-type default already baked into each axis's
  // axisLabel.rotate (e.g. a category X auto-rotates past 8 entries) is kept.
  if (cfg) {
    const rotX = typeof cfg.xLabelRotate === 'number' ? cfg.xLabelRotate : undefined
    const rotY = typeof cfg.yLabelRotate === 'number' ? cfg.yLabelRotate : undefined
    const applyRot = (axArr: any, rot?: number, isX?: boolean) => {
      if (!Array.isArray(axArr)) return
      for (const a of axArr) {
        if (!a) continue
        const cur = a.axisLabel?.rotate
        const next = rot !== undefined ? rot : cur
        const label: any = { ...(a.axisLabel ?? {}), rotate: next }
        // The bottom X axis auto-switches axisLabel.align / verticalAlign at
        // the 0° boundary (center/top at 0° → right/middle once rotated), so
        // the label pivots around a *different* anchor across the boundary —
        // that reads as a sudden snap. Pin both to a constant anchor so the
        // label rotates around the same point for every angle, matching the
        // already-smooth left-Y behaviour (Y keeps its attach-to-axis anchor
        // and never switches, so it's left on its default).
        if (isX) {
          label.align = 'center'
          label.verticalAlign = 'top'
        }
        a.axisLabel = label
      }
    }
    if (rotX !== undefined) applyRot(option.xAxis, rotX, true)
    if (rotY !== undefined) applyRot(option.yAxis, rotY, false)
  }
  await applyAxis(option.xAxis, 'x')
  await applyAxis(option.yAxis, 'y')

  // Category-axis tick labels. A `category` axis (e.g. the X axis of a
  // categorical-bar / grouped-bar / box chart) stores its tick labels in
  // `data` as the raw strings of the chosen X column. If those strings contain
  // `$...$` LaTeX, ECharts renders them literally. Rasterize each such label
  // to a PNG and render it through a rich-text image background. Any existing
  // `axisLabel.formatter` (set by the broken-axis / tick-step logic to hide
  // certain categories) is wrapped so hidden labels stay hidden.
  for (const axArr of [option.xAxis, option.yAxis]) {
    if (!axArr) continue
    const arr = Array.isArray(axArr) ? axArr : [axArr]
    for (const a of arr) {
      if (!a || a.type !== 'category' || !Array.isArray(a.data)) continue
      const imgFor: Record<number, string> = {}
      const rich: Record<string, any> = { ...(a.axisLabel?.rich || {}) }
      // Flag-based LaTeX categories come from `col.valuesIsLatex` in the
      // dataset (DataViewer toggles a per-row flag and feeds the raw value
      // straight to KaTeX). The category-X builders attach the set of flagged
      // category names to `xAxis._latexCats` so we can rasterize them here.
      const latexFlag: string[] | undefined = Array.isArray((a as any)._latexCats)
        ? ((a as any)._latexCats as string[])
        : undefined
      for (let i = 0; i < a.data.length; i++) {
        const c = a.data[i]
        if (typeof c !== 'string') continue
        const isDollar = LATEX_TITLE_RE.test(c)
        const isFlagged = latexFlag ? latexFlag.indexOf(c) >= 0 : false
        if (!isDollar && !isFlagged) continue
        // `$...$` may mix math and text — use `toKatex` so non-math segments
        // render as upright text. Flag-based categories are pure formula
        // strings (KaTeX gets the raw value, e.g. `TiO_2`), so hand the value
        // to KaTeX as-is.
        const tex = isDollar ? toKatex(c) : c
        const r = await rasterizeMath(tex, ax, (typeof a.axisLabel?.fontSize === 'number' ? a.axisLabel.fontSize : 11), false)
        if (!r) continue
        const key = `cat${i}`
        rich[key] = { backgroundColor: { image: r.dataURL }, width: r.w, height: r.h }
        imgFor[i] = key
      }
      if (Object.keys(imgFor).length === 0) continue
      const prevFmt = a.axisLabel?.formatter
      a.axisLabel = {
        ...a.axisLabel,
        rich,
        formatter: (value: any, index: number) => {
          const envOut = typeof prevFmt === 'function' ? prevFmt(value, index) : value
          if (envOut === '' || envOut == null) return ''
          const key = imgFor[index]
          return key ? `{${key}|}` : envOut
        },
      }
    }
  }

  option.graphic = graphics
  return option
}

/** Active series palette — theme override wins, else the standard palette. */
export function activePalette(cfg: PlotConfig): string[] {
  return cfg.theme?.palette && cfg.theme.palette.length ? cfg.theme.palette : PALETTE
}
const axColor = (cfg: PlotConfig): string => cfg.theme?.axisColor ?? '#000000'
const gdColor = (cfg: PlotConfig): string => cfg.theme?.gridColor ?? '#E8E8E8'
const fontFam = (cfg: PlotConfig): string =>
  cfg.theme?.fontFamily ?? 'Arial, "Helvetica Neue", Helvetica, sans-serif'
function bgColor(cfg: PlotConfig): string {
  if (cfg.transparent) return 'transparent'
  return cfg.theme?.backgroundColor ?? '#FFFFFF'
}
const axText = (cfg: PlotConfig) => ({ color: axColor(cfg), fontSize: cfg.theme?.fontSize ?? 18 })
const axTitleSize = (cfg: PlotConfig): number => cfg.theme?.axisLabelFontSize ?? 22

/** Broken-axis "fold" transform. See AxisBreak in types. */
export interface AxisFold {
  /** True only when a valid break is active (both bounds finite, from<to, not log). */
  active: boolean
  /** Lower break boundary (real value) === the collapse point. */
  from: number
  /** Width of the collapsed interval (to - from). */
  gap: number
  /** Small visible separation (in axis value units) kept between the two
   *  segments after folding, so x=from and x=to are not drawn at one pixel. */
  gapValue: number
  /** Real value → folded (display) value. */
  fold: (v: number) => number
  /** Folded (display) value → real value. */
  unfold: (d: number) => number
}

/**
 * Build a piecewise-linear fold for an axis break. The interval (from, to) is
 * collapsed and everything above `to` is shifted down, so the two data
 * segments sit next to each other with a small visible gap `gapValue` between
 * them (kept in axis value units so it renders as a fixed pixel separation
 * regardless of zoom). `gapValue=0` collapses fully to zero width (the two
 * segments touch at the break). Inactive (identity) when the break is invalid
 * or the axis is logarithmic.
 */
export function makeAxisFold(
  brk: { from?: number; to?: number } | undefined,
  isLog: boolean,
  gapValue = 0,
): AxisFold {
  const from = brk?.from
  const to = brk?.to
  const active =
    !isLog &&
    !!brk &&
    Number.isFinite(from) &&
    Number.isFinite(to) &&
    (from as number) < (to as number)
  if (!active) {
    return { active: false, from: 0, gap: 0, gapValue: 0, fold: (v) => v, unfold: (d) => d }
  }
  const f = from as number
  const gap = (to as number) - f
  return {
    active: true,
    from: f,
    gap,
    gapValue,
    fold: (v: number) => {
      if (!Number.isFinite(v)) return v
      if (v <= f) return v
      // Above the break: shift down by the real gap, then re-open a small
      // display gap so the two segments are visually separated.
      if (v >= f + gap) return v - gap + gapValue
      return NaN // inside the collapsed gap → hidden (point dropped)
    },
    unfold: (d: number) => {
      if (!Number.isFinite(d)) return d
      if (d <= f) return d
      // Right segment starts at d = f + gapValue (real value = to).
      if (d >= f + gapValue) return d + gap - gapValue
      return f // inside the display gap → clamp to `from`
    },
  }
}

/** Format an axis tick number, trimming binary floating-point dust. */
export function fmtBreakLabel(n: number): string {
  if (!Number.isFinite(n)) return ''
  const r = Math.round(n * 1e9) / 1e9
  return String(r)
}

/**
 * Build an INDEPENDENT right Y axis for a dual-axis plot — its own title, log
 * scale, range, broken-axis (断轴) fold, and anchor+step tick grid — so the left
 * and right Y axes can be configured completely separately (user requirement:
 * 轴标题 / 对数y轴 / y轴范围 / y轴断裂 / y轴刻度 分左右).
 *
 * The RIGHT axis keeps its own scale and is NEVER folded by the left-axis break.
 * When `yAxisR` carries no settings, this still produces a correctly independent
 * right axis that auto-fits its own data (rather than inheriting the left-axis
 * range/log, which was the previous mis-behaviour).
 *
 * Returns the echarts right-yAxis object, the fold transform (so the caller can
 * fold the right-axis series data with it), and the break // markers + custom
 * tick graphics (positioned on the RIGHT edge) to splice into the `graphic`
 * list.
 */
export function buildIndependentRightYAxis(p: {
  rightName: string
  yAxisR: YAxisSettings
  rightDataMin: number
  rightDataMax: number
  gridLeft: number
  gridTop: number
  gridW: number
  gridH: number
  ax: string
  fontSize?: number
  axisLabelFontSize?: number
}): {
  axisObj: Record<string, any>
  fold: AxisFold
  breakMarks: any[]
  customTickGraphics: any[]
} {
  const { rightName, yAxisR, rightDataMin, rightDataMax, gridLeft, gridTop, gridW, gridH, ax, axisLabelFontSize } = p
  const fontSize = p.fontSize ?? 18
  const rLog = !!yAxisR.log
  const rBreak = yAxisR.break
  const rMin = Number.isFinite(yAxisR.min as number) ? (yAxisR.min as number) : undefined
  const rMax = Number.isFinite(yAxisR.max as number) ? (yAxisR.max as number) : undefined
  const rAnchor = Number.isFinite(yAxisR.tickAnchor as number) ? (yAxisR.tickAnchor as number) : undefined
  const rStep = Number.isFinite(yAxisR.tickStep as number) ? (yAxisR.tickStep as number) : undefined

  const BREAK_GAP_PX = 30
  const rGapVal = rBreak && (rBreak.from as number) < (rBreak.to as number) && !rLog
    ? (BREAK_GAP_PX / Math.max(1, gridH)) * Math.max(1e-9, (rBreak.to as number) - (rBreak.from as number))
    : 0
  const rFold = makeAxisFold(rBreak, rLog, rGapVal)

  const rDataMin = Number.isFinite(rightDataMin) ? rightDataMin : 0
  const rDataMax = Number.isFinite(rightDataMax) ? rightDataMax : 1
  const rEffMin = rMin ?? rDataMin
  const rEffMax = rMax ?? rDataMax
  const rFoldMin = rFold.fold(rEffMin)
  const rFoldMax = rFold.fold(rEffMax)

  const anchorMin = (
    anchor: number | undefined,
    step: number | undefined,
    userMin: number | undefined,
    dataMin: number,
  ): number | undefined => {
    if (anchor === undefined) return userMin
    if (userMin !== undefined) return userMin
    if (step === undefined) return undefined
    const k = Math.floor((dataMin - anchor) / step)
    return anchor + k * step
  }
  const customTickValues = (lo: number, hi: number, anchor: number, step: number): number[] => {
    if (!(step > 0) || !Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return []
    const eps = 1e-9
    const kLo = Math.floor((lo - anchor) / step - eps)
    const kHi = Math.ceil((hi - anchor) / step + eps)
    const out: number[] = []
    for (let k = kLo; k <= kHi; k++) {
      const t = anchor + k * step
      if (t >= lo - eps && t <= hi + eps) out.push(t)
    }
    return out
  }

  const useCustomTicks = !rFold.active && !rLog && rAnchor !== undefined && rStep !== undefined && rStep > 0
  const useBreakTicks = rFold.active && !rLog && rAnchor !== undefined && rStep !== undefined && rStep > 0

  const rAxisMin = rFold.active ? rFoldMin : anchorMin(rAnchor, rStep, rMin, rDataMin)
  const rAxisMax = rFold.active ? rFoldMax : rMax

  let rTickLo = rAxisMin ?? 0
  let rTickHi = rAxisMax ?? 0
  let rTickVals: number[] = []
  if (useCustomTicks) {
    const a = rAnchor as number
    const s = rStep as number
    rTickLo = Number.isFinite(rMin) ? (rMin as number) : a + Math.floor((rDataMin - a) / s) * s
    rTickHi = Number.isFinite(rMax) ? (rMax as number) : a + Math.ceil((rDataMax - a) / s) * s
    rTickVals = customTickValues(rTickLo, rTickHi, a, s)
  }

  let rBreakTickFolded: number[] = []
  let rBreakTickReal: number[] = []
  if (useBreakTicks) {
    const a = rAnchor as number
    const s = rStep as number
    const realTicks = customTickValues(rEffMin, rEffMax, a, s)
    for (const t of realTicks) {
      if (t >= rFold.from - 1e-9 && t <= rFold.from + rFold.gap + 1e-9) continue
      const f = rFold.fold(t)
      if (Number.isFinite(f)) { rBreakTickFolded.push(f); rBreakTickReal.push(t) }
    }
  }

  const rx = gridLeft + gridW // right axis line x
  const breakMarks: any[] = []
  if (rFold.active && rFoldMax > rFoldMin) {
    const lowPy = gridTop + gridH - ((rFold.from - rFoldMin) / (rFoldMax - rFoldMin)) * gridH
    const highPy = gridTop + gridH - ((rFold.from + rFold.gapValue - rFoldMin) / (rFoldMax - rFoldMin)) * gridH
    const midPy = (lowPy + highPy) / 2
    for (const dy of [-3, 3]) {
      breakMarks.push({
        type: 'line',
        shape: { x1: rx - 5, y1: midPy + dy + 4, x2: rx + 5, y2: midPy + dy - 4 },
        style: { stroke: ax, lineWidth: 1.2 },
        silent: true, z: AXIS_MARK_Z,
      })
    }
    breakMarks.push({
      type: 'text',
      style: { text: fmtBreakLabel(rFold.from), fill: ax, fontSize, textAlign: 'center', textVerticalAlign: 'middle', x: rx + 18, y: lowPy + 15 },
      silent: true, z: AXIS_MARK_Z,
    })
    breakMarks.push({
      type: 'text',
      style: { text: fmtBreakLabel(rFold.from + rFold.gap), fill: ax, fontSize, textAlign: 'center', textVerticalAlign: 'middle', x: rx + 18, y: highPy - 15 },
      silent: true, z: AXIS_MARK_Z,
    })
  }

  const customTickGraphics: any[] = []
  if (useCustomTicks && rTickHi > rTickLo) {
    const span = rTickHi - rTickLo
    for (const t of rTickVals) {
      const py = gridTop + gridH - ((t - rTickLo) / span) * gridH
      customTickGraphics.push({
        type: 'line',
        shape: { x1: rx, y1: py, x2: rx + 4, y2: py },
        style: { stroke: ax, lineWidth: 1 },
        silent: true, z: AXIS_MARK_Z,
      })
      customTickGraphics.push({
        type: 'text',
        style: { text: fmtBreakLabel(t), fill: ax, fontSize, textAlign: 'left', textVerticalAlign: 'middle', x: rx + 6, y: py },
        silent: true, z: AXIS_MARK_Z,
      })
    }
  } else if (useBreakTicks && rFoldMax > rFoldMin) {
    const span = rFoldMax - rFoldMin
    for (let i = 0; i < rBreakTickFolded.length; i++) {
      const f = rBreakTickFolded[i]
      const real = rBreakTickReal[i]
      const py = gridTop + gridH - ((f - rFoldMin) / span) * gridH
      customTickGraphics.push({
        type: 'line',
        shape: { x1: rx, y1: py, x2: rx + 4, y2: py },
        style: { stroke: ax, lineWidth: 1 },
        silent: true, z: AXIS_MARK_Z,
      })
      customTickGraphics.push({
        type: 'text',
        style: { text: fmtBreakLabel(real), fill: ax, fontSize, textAlign: 'left', textVerticalAlign: 'middle', x: rx + 6, y: py },
        silent: true, z: AXIS_MARK_Z,
      })
    }
  }

  const axisObj: Record<string, any> = {
    nameLocation: 'middle',
    nameGap: 42,
    nameRotate: 90,
    name: rightName,
    position: 'right' as const,
    type: (rLog ? 'log' : 'value') as 'value' | 'log',
    nameTextStyle: { color: ax, fontSize: axisLabelFontSize ?? 22 },
    axisLine: { show: true, onZero: false, lineStyle: { color: ax, width: 1 } },
    axisTick: (useCustomTicks || useBreakTicks)
      ? { show: false }
      : { show: true, inside: true, lineStyle: { color: ax } },
    axisLabel: (useCustomTicks || useBreakTicks)
      ? { show: false }
      : rFold.active
        ? {
            color: ax, fontSize,
            formatter: (v: number) => {
              const rv = rFold.unfold(v)
              if (rv > rFold.from + 1e-9 && rv < rFold.from + rFold.gap - 1e-9) return ''
              if (Math.abs(v - rFold.from) < 1e-9 || Math.abs(v - (rFold.from + rFold.gapValue)) < 1e-9) return ''
              return fmtBreakLabel(rv)
            },
          }
        : { color: ax, fontSize },
    splitLine: { show: false },
    ...(rFold.active
      ? { min: rFoldMin, max: rFoldMax }
      : useCustomTicks
        ? { min: rTickLo, max: rTickHi }
        : {
            ...(Number.isFinite(rMin) ? { min: rMin } : {}),
            ...(Number.isFinite(rMax) ? { max: rMax } : {}),
          }),
  }

  return { axisObj, fold: rFold, breakMarks, customTickGraphics }
}

/**
 * Shared broken-axis / range / tick environment for the "whole-graph" builders
 * (box, bubble, histogram, grouped-bar, categorical-bar). Mirrors exactly the
 * main cartesian builder so those five chart types honour the same axis range,
 * break (断轴), and tick-anchor/step controls from the Plot Console.
 *
 * The caller must:
 *   - pass the numeric data extents of its value axes (Infinity for category axes),
 *   - fold its series data coordinates with the returned xFold / yFold,
 *   - spread `xAxis` / `yAxis` into its axis defs, and
 *   - append `graphics` (break // markers + custom tick grid) to the option.
 */
export interface AxisEnv {
  xFold: AxisFold
  yFold: AxisFold
  xAxis: Record<string, any>
  yAxis: Record<string, any>
  graphics: any[]
  /** For category X axes: indices of categories hidden by an X-axis break. */
  xHiddenIdx?: number[]
}
/**
 * `z` for the `graphic` elements that must stay BELOW the series: the custom
 * tick / axis-break marks, and the grid lines this module draws ITSELF whenever
 * the user pins a tick anchor + step (ECharts' own splitLine follows
 * `splitNumber`, not our anchor, so we draw them to line up with the ticks).
 *
 * It must stay LOW. A `graphic` element with a high `z` sorts ABOVE the series,
 * so the self-drawn grid lines painted ON TOP of the bars — reported by users
 * as "the grid floats above the bar chart" after setting a tick anchor + step.
 * (Measured: with these at `z: 99`, ten full-height X grid lines painted after
 * the bars; at `z: 0`, none did, while the labels and grid stayed put.)
 */
const AXIS_MARK_Z = 0

/**
 * Font size for those axis tick / break marks. It must MATCH the size of the
 * axis labels ECharts draws natively — `buildAxisEnvironment`'s `fontSize`,
 * which every caller passes as `cfg.theme?.fontSize ?? 18`. It used to be a
 * hard-coded `11`, so merely switching on the tick anchor/step made the whole
 * tick label row visibly shrink (the native labels were hidden and replaced by
 * the smaller marks).
 */
function axMarkFontSize(cfg: PlotConfig): number {
  return cfg.theme?.fontSize ?? 18
}

export function buildAxisEnvironment(
  cfg: PlotConfig,
  o: {
    gridLeft: number
    gridTop: number
    gridW: number
    gridH: number
    xDataMin: number
    xDataMax: number
    yDataMin: number
    yDataMax: number
    xIsValue: boolean
    yIsValue: boolean
    ax: string
    fontSize?: number
    /** Category labels for the X axis (when xIsValue === false). Enables X-axis
     *  tick interval + break (hide a contiguous category range) on category axes. */
    xCategories?: string[]
    /** Whether at least one data series will be drawn. When FALSE (every series
     *  hidden via the Outliner), the value axes would otherwise lose their
     *  data-derived range and ECharts stops drawing grid/ticks/labels — so we
     *  pin the auto-range to the full (unfiltered) data extent. Untrue/omitted
     *  preserves the original behaviour (axis auto-fits the visible series). */
    hasVisibleSeries?: boolean
  },
): AxisEnv {
  const { gridLeft, gridTop, gridW, gridH, ax } = o
  const fontSize = o.fontSize ?? 18
  const xLog = !!cfg.xLog
  const yLog = !!cfg.yLog
  const xBreak = cfg.xBreak
  const yBreak = cfg.yBreak
  const xMin = cfg.xMin
  const xMax = cfg.xMax
  const yMin = cfg.yMin
  const yMax = cfg.yMax
  const xTickAnchor = cfg.xTickAnchor
  const xTickStep = cfg.xTickStep
  const yTickAnchor = cfg.yTickAnchor
  const yTickStep = cfg.yTickStep

  const BREAK_GAP_PX = 30
  const xGapVal = o.xIsValue && xBreak && (xBreak.from as number) < (xBreak.to as number) && !xLog
    ? (BREAK_GAP_PX / Math.max(1, gridW)) * Math.max(1e-9, (xBreak.to as number) - (xBreak.from as number))
    : 0
  const yGapVal = o.yIsValue && yBreak && (yBreak.from as number) < (yBreak.to as number) && !yLog
    ? (BREAK_GAP_PX / Math.max(1, gridH)) * Math.max(1e-9, (yBreak.to as number) - (yBreak.from as number))
    : 0
  const xFold = o.xIsValue ? makeAxisFold(xBreak, xLog, xGapVal) : makeAxisFold(undefined, xLog, 0)
  const yFold = o.yIsValue ? makeAxisFold(yBreak, yLog, yGapVal) : makeAxisFold(undefined, yLog, 0)

  const xAxis: Record<string, any> = {}
  const yAxis: Record<string, any> = {}
  const graphics: any[] = []
  const xHiddenIdx: number[] = []

  const anchorMin = (
    anchor: number | undefined,
    step: number | undefined,
    userMin: number | undefined,
    dataMin: number,
  ): number | undefined => {
    if (anchor === undefined) return userMin
    if (userMin !== undefined) return userMin
    if (step === undefined) return undefined
    const k = Math.floor((dataMin - anchor) / step)
    return anchor + k * step
  }
  const customTickValues = (lo: number, hi: number, anchor: number, step: number): number[] => {
    if (!(step > 0) || !Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return []
    const eps = 1e-9
    const kLo = Math.floor((lo - anchor) / step - eps)
    const kHi = Math.ceil((hi - anchor) / step + eps)
    const out: number[] = []
    for (let k = kLo; k <= kHi; k++) {
      const t = anchor + k * step
      if (t >= lo - eps && t <= hi + eps) out.push(t)
    }
    return out
  }

  if (o.xIsValue) {
    const xDataMin = Number.isFinite(o.xDataMin) ? o.xDataMin : (Number.isFinite(xMin as number) ? (xMin as number) : 0)
    const xDataMax = Number.isFinite(o.xDataMax) ? o.xDataMax : (Number.isFinite(xMax as number) ? (xMax as number) : 1)
    const xUserMin = Number.isFinite(xMin) ? (xMin as number) : undefined
    const xUserMax = Number.isFinite(xMax) ? (xMax as number) : undefined
    const xEffMin = xUserMin ?? xDataMin
    const xEffMax = xUserMax ?? xDataMax
    const xFoldMin = xFold.fold(xEffMin)
    const xFoldMax = xFold.fold(xEffMax)
    const stepX = Number.isFinite(xTickStep) ? (xTickStep as number) : undefined
    // No visible series → pin the auto range to the full data extent so the
    // axis decoration (grid/ticks/labels) survives a fully-hidden plot.
    const xAxisMin = xFold.active ? xFoldMin
      : (xUserMin ?? (o.hasVisibleSeries === false ? xDataMin : anchorMin(xTickAnchor, stepX, undefined, xDataMin)))
    const xAxisMax = xFold.active ? xFoldMax
      : (xUserMax ?? (o.hasVisibleSeries === false ? xDataMax : undefined))
    const xInterval = stepX
    const xAnchor = Number.isFinite(xTickAnchor) ? (xTickAnchor as number) : undefined
    const xStep = Number.isFinite(xTickStep) ? (xTickStep as number) : undefined
    const useXCustomTicks = !xFold.active && !xLog && xAnchor !== undefined && xStep !== undefined && xStep > 0
    let xTickLo = xAxisMin ?? 0
    let xTickHi = xAxisMax ?? 0
    let xTickVals: number[] = []
    if (useXCustomTicks) {
      const a = xAnchor as number
      const s = xStep as number
      xTickLo = Number.isFinite(xUserMin) ? (xUserMin as number) : a + Math.floor((xDataMin - a) / s) * s
      xTickHi = Number.isFinite(xUserMax) ? (xUserMax as number) : a + Math.ceil((xDataMax - a) / s) * s
      xTickVals = customTickValues(xTickLo, xTickHi, a, s)
    }
    const useXBreakTicks = xFold.active && !xLog && xAnchor !== undefined && xStep !== undefined && xStep > 0
    let xBreakTickFolded: number[] = []
    let xBreakTickReal: number[] = []
    if (useXBreakTicks) {
      const a = xAnchor as number
      const s = xStep as number
      const realTicks = customTickValues(xEffMin, xEffMax, a, s)
      for (const t of realTicks) {
        if (t >= xFold.from - 1e-9 && t <= xFold.from + xFold.gap + 1e-9) continue
        const f = xFold.fold(t)
        if (Number.isFinite(f)) { xBreakTickFolded.push(f); xBreakTickReal.push(t) }
      }
    }
    if (xFold.active) {
      xAxis.min = xFoldMin
      xAxis.max = xFoldMax
      if (useXBreakTicks) {
        xAxis.axisTick = { show: false }
        xAxis.axisLabel = { show: false }
      } else {
        xAxis.axisTick = { show: true, inside: true, lineStyle: { color: ax } }
        xAxis.axisLabel = {
          color: ax, fontSize,
          formatter: (v: number) => {
            const rv = xFold.unfold(v)
            if (rv > xFold.from + 1e-9 && rv < xFold.from + xFold.gap - 1e-9) return ''
            if (Math.abs(v - xFold.from) < 1e-9 || Math.abs(v - (xFold.from + xFold.gapValue)) < 1e-9) return ''
            return fmtBreakLabel(rv)
          },
        }
      }
    } else if (useXCustomTicks) {
      xAxis.min = xTickLo
      xAxis.max = xTickHi
      xAxis.axisTick = { show: false }
      xAxis.axisLabel = { show: false }
    } else {
      if (Number.isFinite(xAxisMin)) { xAxis.min = xAxisMin }
      if (Number.isFinite(xAxisMax)) xAxis.max = xAxisMax
      // Tick interval (gap between ticks) must be strictly positive. A negative
      // user-entered step is normalized to its absolute value (a sign typo still
      // yields the intended spacing); zero/undefined falls back to auto.
      if (xInterval !== undefined && xInterval !== 0) xAxis.interval = Math.abs(xInterval)
    }
    if (useXCustomTicks && xTickHi > xTickLo) {
      const span = xTickHi - xTickLo
      for (const t of xTickVals) {
        const px = gridLeft + ((t - xTickLo) / span) * gridW
        graphics.push({ type: 'line', shape: { x1: px, y1: gridTop + gridH, x2: px, y2: gridTop + gridH - 5 }, style: { stroke: ax, lineWidth: 1 }, silent: true, z: AXIS_MARK_Z })
        graphics.push({ type: 'text', style: { text: fmtBreakLabel(t), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'center', textVerticalAlign: 'top' }, x: px, y: gridTop + gridH + 6, silent: true, z: AXIS_MARK_Z })
      }
    }
    if (useXBreakTicks && xFoldMax > xFoldMin) {
      const span = xFoldMax - xFoldMin
      for (let i = 0; i < xBreakTickFolded.length; i++) {
        const f = xBreakTickFolded[i]
        const real = xBreakTickReal[i]
        const px = gridLeft + ((f - xFoldMin) / span) * gridW
        graphics.push({ type: 'line', shape: { x1: px, y1: gridTop + gridH, x2: px, y2: gridTop + gridH - 5 }, style: { stroke: ax, lineWidth: 1 }, silent: true, z: AXIS_MARK_Z })
        graphics.push({ type: 'text', style: { text: fmtBreakLabel(real), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'center', textVerticalAlign: 'top' }, x: px, y: gridTop + gridH + 6, silent: true, z: AXIS_MARK_Z })
      }
    }
    if (xFold.active && xFoldMax > xFoldMin) {
      const leftPx = gridLeft + ((xFold.from - xFoldMin) / (xFoldMax - xFoldMin)) * gridW
      const rightPx = gridLeft + ((xFold.from + xFold.gapValue - xFoldMin) / (xFoldMax - xFoldMin)) * gridW
      const midPx = (leftPx + rightPx) / 2
      const by = gridTop + gridH
      for (const dx of [-3, 3]) graphics.push({ type: 'line', shape: { x1: midPx + dx - 4, y1: by + 5, x2: midPx + dx + 4, y2: by - 5 }, style: { stroke: ax, lineWidth: 1.2 }, silent: true, z: AXIS_MARK_Z })
      graphics.push({ type: 'text', style: { text: fmtBreakLabel(xFold.from), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'right', textVerticalAlign: 'middle', x: leftPx - 4, y: by + 15 }, silent: true, z: AXIS_MARK_Z })
      graphics.push({ type: 'text', style: { text: fmtBreakLabel(xFold.from + xFold.gap), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'left', textVerticalAlign: 'middle', x: rightPx + 4, y: by + 15 }, silent: true, z: AXIS_MARK_Z })
    }
  }

  if (o.yIsValue) {
    const yDataMin = Number.isFinite(o.yDataMin) ? o.yDataMin : (Number.isFinite(yMin as number) ? (yMin as number) : 0)
    const yDataMax = Number.isFinite(o.yDataMax) ? o.yDataMax : (Number.isFinite(yMax as number) ? (yMax as number) : 1)
    const yUserMin = Number.isFinite(yMin) ? (yMin as number) : undefined
    const yUserMax = Number.isFinite(yMax) ? (yMax as number) : undefined
    const yEffMin = yUserMin ?? yDataMin
    const yEffMax = yUserMax ?? yDataMax
    const yFoldMin = yFold.fold(yEffMin)
    const yFoldMax = yFold.fold(yEffMax)
    const stepY = Number.isFinite(yTickStep) ? (yTickStep as number) : undefined
    // Same rationale as the X axis: pin to the full data extent when no series
    // is visible so the value axis keeps drawing its grid/ticks/labels.
    const yAxisMin = yFold.active ? yFoldMin
      : (yUserMin ?? (o.hasVisibleSeries === false ? yDataMin : anchorMin(yTickAnchor, stepY, undefined, yDataMin)))
    const yAxisMax = yFold.active ? yFoldMax
      : (yUserMax ?? (o.hasVisibleSeries === false ? yDataMax : undefined))
    const yInterval = stepY
    const yAnchor = Number.isFinite(yTickAnchor) ? (yTickAnchor as number) : undefined
    const yStep = Number.isFinite(yTickStep) ? (yTickStep as number) : undefined
    const useYCustomTicks = !yFold.active && !yLog && yAnchor !== undefined && yStep !== undefined && yStep > 0
    let yTickLo = yAxisMin ?? 0
    let yTickHi = yAxisMax ?? 0
    let yTickVals: number[] = []
    if (useYCustomTicks) {
      const a = yAnchor as number
      const s = yStep as number
      yTickLo = Number.isFinite(yUserMin) ? (yUserMin as number) : a + Math.floor((yDataMin - a) / s) * s
      yTickHi = Number.isFinite(yUserMax) ? (yUserMax as number) : a + Math.ceil((yDataMax - a) / s) * s
      yTickVals = customTickValues(yTickLo, yTickHi, a, s)
    }
    const useYBreakTicks = yFold.active && !yLog && yAnchor !== undefined && yStep !== undefined && yStep > 0
    let yBreakTickFolded: number[] = []
    let yBreakTickReal: number[] = []
    if (useYBreakTicks) {
      const a = yAnchor as number
      const s = yStep as number
      const realTicks = customTickValues(yEffMin, yEffMax, a, s)
      for (const t of realTicks) {
        if (t >= yFold.from - 1e-9 && t <= yFold.from + yFold.gap + 1e-9) continue
        const f = yFold.fold(t)
        if (Number.isFinite(f)) { yBreakTickFolded.push(f); yBreakTickReal.push(t) }
      }
    }
    if (yFold.active) {
      yAxis.min = yFoldMin
      yAxis.max = yFoldMax
      if (useYBreakTicks) {
        yAxis.axisTick = { show: false }
        yAxis.axisLabel = { show: false }
      } else {
        yAxis.axisTick = { show: true, inside: true, lineStyle: { color: ax } }
        yAxis.axisLabel = {
          color: ax, fontSize,
          formatter: (v: number) => {
            const rv = yFold.unfold(v)
            if (rv > yFold.from + 1e-9 && rv < yFold.from + yFold.gap - 1e-9) return ''
            if (Math.abs(v - yFold.from) < 1e-9 || Math.abs(v - (yFold.from + yFold.gapValue)) < 1e-9) return ''
            return fmtBreakLabel(rv)
          },
        }
      }
    } else if (useYCustomTicks) {
      yAxis.min = yTickLo
      yAxis.max = yTickHi
      yAxis.axisTick = { show: false }
      yAxis.axisLabel = { show: false }
    } else {
      if (Number.isFinite(yAxisMin)) { yAxis.min = yAxisMin }
      if (Number.isFinite(yAxisMax)) yAxis.max = yAxisMax
      // Tick interval must be strictly positive. A negative step is normalized to
      // its absolute value; zero/undefined falls back to auto.
      if (yInterval !== undefined && yInterval !== 0) yAxis.interval = Math.abs(yInterval)
    }
    if (useYCustomTicks && yTickHi > yTickLo) {
      const span = yTickHi - yTickLo
      for (const t of yTickVals) {
        const py = gridTop + gridH - ((t - yTickLo) / span) * gridH
        graphics.push({ type: 'line', shape: { x1: gridLeft, y1: py, x2: gridLeft - 5, y2: py }, style: { stroke: ax, lineWidth: 1 }, silent: true, z: AXIS_MARK_Z })
        graphics.push({ type: 'text', style: { text: fmtBreakLabel(t), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'right', textVerticalAlign: 'middle' }, x: gridLeft - 8, y: py, silent: true, z: AXIS_MARK_Z })
      }
    }
    if (useYBreakTicks && yFoldMax > yFoldMin) {
      const span = yFoldMax - yFoldMin
      for (let i = 0; i < yBreakTickFolded.length; i++) {
        const f = yBreakTickFolded[i]
        const real = yBreakTickReal[i]
        const py = gridTop + gridH - ((f - yFoldMin) / span) * gridH
        graphics.push({ type: 'line', shape: { x1: gridLeft, y1: py, x2: gridLeft - 5, y2: py }, style: { stroke: ax, lineWidth: 1 }, silent: true, z: AXIS_MARK_Z })
        graphics.push({ type: 'text', style: { text: fmtBreakLabel(real), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'right', textVerticalAlign: 'middle' }, x: gridLeft - 8, y: py, silent: true, z: AXIS_MARK_Z })
      }
    }
    if (yFold.active && yFoldMax > yFoldMin) {
      const leftPy = gridTop + gridH - ((yFold.from - yFoldMin) / (yFoldMax - yFoldMin)) * gridH
      const rightPy = gridTop + gridH - ((yFold.from + yFold.gapValue - yFoldMin) / (yFoldMax - yFoldMin)) * gridH
      const midPy = (leftPy + rightPy) / 2
      const lx = gridLeft
      for (const dy of [-3, 3]) graphics.push({ type: 'line', shape: { x1: lx - 5, y1: midPy + dy + 4, x2: lx + 5, y2: midPy + dy - 4 }, style: { stroke: ax, lineWidth: 1.2 }, silent: true, z: AXIS_MARK_Z })
      graphics.push({ type: 'text', style: { text: fmtBreakLabel(yFold.from), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'center', textVerticalAlign: 'middle', x: lx - 18, y: leftPy + 15 }, silent: true, z: AXIS_MARK_Z })
      graphics.push({ type: 'text', style: { text: fmtBreakLabel(yFold.from + yFold.gap), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'center', textVerticalAlign: 'middle', x: lx - 18, y: rightPy - 15 }, silent: true, z: AXIS_MARK_Z })
    }
  }

  // Category X axis: support tick interval (anchor + step) and a break that
  // hides a contiguous range of categories (analogous to a value-axis break —
  // ECharts cannot draw a partial-width gap on a category axis, so we keep the
  // category count fixed, null the hidden bars/boxes, hide their labels, and
  // draw a `//` marker at the resulting gap).
  if (!o.xIsValue && o.xCategories && o.xCategories.length) {
    const cats = o.xCategories
    const N = cats.length
    const xTickStep = Number.isFinite(cfg.xTickStep) ? (cfg.xTickStep as number) : undefined
    const xTickAnchor = Number.isFinite(cfg.xTickAnchor) ? (cfg.xTickAnchor as number) : 0
    const hidden = new Set<number>()
    const xBreak = cfg.xBreak
    if (xBreak && Number.isFinite(xBreak.from) && Number.isFinite(xBreak.to)) {
      const fromI = Math.max(0, Math.floor(xBreak.from as number))
      const toI = Math.min(N - 1, Math.floor(xBreak.to as number))
      if (toI >= fromI) for (let i = fromI; i <= toI; i++) hidden.add(i)
    }
    const step = xTickStep && xTickStep > 0 ? xTickStep : 1
    const anchor = Number.isFinite(xTickAnchor) ? xTickAnchor : 0
    const labelVisible = (idx: number) => !hidden.has(idx) && ((idx - anchor) % step) === 0
    xAxis.type = 'category'
    xAxis.axisLabel = {
      color: ax,
      fontSize,
      formatter: (val: any, idx: number) => (labelVisible(idx) ? String(val) : ''),
    }
    xAxis.axisTick = { show: true, lineStyle: { color: ax }, interval: (idx: number) => labelVisible(idx) }
    if (hidden.size > 0) {
      const fromI = Math.min(...hidden)
      const toI = Math.max(...hidden)
      const band = gridW / Math.max(1, N)
      const leftPx = gridLeft + fromI * band
      const rightPx = gridLeft + (toI + 1) * band
      const midPx = (leftPx + rightPx) / 2
      const by = gridTop + gridH
      for (const dx of [-3, 3]) graphics.push({ type: 'line', shape: { x1: midPx + dx - 4, y1: by + 5, x2: midPx + dx + 4, y2: by - 5 }, style: { stroke: ax, lineWidth: 1.2 }, silent: true, z: AXIS_MARK_Z })
    }
    for (const i of hidden) xHiddenIdx.push(i)
  }

  return { xFold, yFold, xAxis, yAxis, graphics, xHiddenIdx }
}

/* ------------------------------------------------------------------ */
/*  Spectral baseline models (Task #1016).                             */
/*  Every baseline is turned into a densely-sampled curve over its     */
/*  anchor x-range ONCE per render (computeBaselineSamples), and both  */
/*  the subtraction step and the dashed overlay interpolate from those  */
/*  samples — so linear / poly / spline / rubberband / shirley all      */
/*  share one code path.                                                */
/* ------------------------------------------------------------------ */

/** A sampled point of a resolved baseline curve. */
interface BaselineSample {
  x: number
  y: number
}

/** Number of samples per baseline curve (resolution of the dashed overlay &
 *  subtraction lookup). 256 is plenty for smooth curves and cheap to build. */
const BASE_N = 256

/** Resolve the effective anchor points, migrating v1 legacy `x0/y0/x1/y1`. */
function resolveBaselinePoints(b: BaselineOverlay): BaselinePoint[] {
  if (b.points && b.points.length >= 2) {
    return b.points
      .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
      .sort((a, c) => a.x - c.x)
  }
  if (b.x0 !== undefined && b.x1 !== undefined) {
    return [
      { x: b.x0, y: b.y0 ?? 0 },
      { x: b.x1, y: b.y1 ?? 0 },
    ].sort((a, c) => a.x - c.x)
  }
  return []
}

/** Y of a straight line through (first anchor)→(last anchor) at data-x. */
function linearBaselineYAt(pts: BaselinePoint[], x: number): number {
  if (pts.length < 2) return NaN
  const a = pts[0]
  const c = pts[pts.length - 1]
  const dx = c.x - a.x
  if (dx === 0) return a.y
  return a.y + ((c.y - a.y) * (x - a.x)) / dx
}

/** Solve A·x = b via Gaussian elimination with partial pivoting. */
function gaussianSolve(A: number[][], b: number[]): number[] | null {
  const n = b.length
  const M = A.map((row, i) => [...row, b[i]])
  for (let col = 0; col < n; col++) {
    let piv = col
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r
    }
    if (Math.abs(M[piv][col]) < 1e-12) return null
    ;[M[col], M[piv]] = [M[piv], M[col]]
    const d = M[col][col]
    for (let j = col; j <= n; j++) M[col][j] /= d
    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const f = M[r][col]
      if (f === 0) continue
      for (let j = col; j <= n; j++) M[r][j] -= f * M[col][j]
    }
  }
  return M.map((row) => row[n])
}

/** Least-squares polynomial fit (order `order`) through points. Falls back to
 *  a straight line when the system is rank-deficient. */
function polyFit(pts: BaselinePoint[], order: number): number[] {
  const n = pts.length
  const m = Math.min(order, n - 1)
  if (m < 1) return [linearBaselineYAt(pts, 0), 0]
  const col = m + 1
  const ATA: number[][] = Array.from({ length: col }, () => new Array(col).fill(0))
  const ATy: number[] = new Array(col).fill(0)
  for (const p of pts) {
    const pows = new Array(col)
    pows[0] = 1
    for (let j = 1; j < col; j++) pows[j] = pows[j - 1] * p.x
    for (let r = 0; r < col; r++) {
      ATy[r] += pows[r] * p.y
      for (let cc = 0; cc < col; cc++) ATA[r][cc] += pows[r] * pows[cc]
    }
  }
  const coef = gaussianSolve(ATA, ATy)
  if (!coef) return [linearBaselineYAt(pts, 0), 0]
  return coef
}

/** Evaluate a polynomial (coef[0] + coef[1]·x + …) at x. */
function evalPoly(coef: number[], x: number): number {
  let y = 0
  let xp = 1
  for (let i = 0; i < coef.length; i++) {
    y += coef[i] * xp
    xp *= x
  }
  return y
}

/** One segment of a natural cubic spline: a + b·dx + c·dx² + d·dx³. */
interface SplineSeg {
  x0: number
  a: number
  b: number
  c: number
  d: number
}

/** Natural cubic spline (M[0]=M[n-1]=0) through points. Empty when <3 points
 *  (caller falls back to a straight line). */
function buildCubicSpline(pts: BaselinePoint[]): SplineSeg[] {
  const n = pts.length
  if (n < 3) return []
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  const h: number[] = []
  for (let i = 0; i < n - 1; i++) h[i] = xs[i + 1] - xs[i]
  const M: number[] = new Array(n).fill(0)
  const size = n - 2
  if (size > 0) {
    const sub: number[] = new Array(size)
    const diag: number[] = new Array(size)
    const sup: number[] = new Array(size)
    const rhs: number[] = new Array(size)
    for (let r = 0; r < size; r++) {
      const k = r + 1
      sub[r] = h[k - 1]
      diag[r] = 2 * (h[k - 1] + h[k])
      sup[r] = h[k]
      rhs[r] = 6 * ((ys[k + 1] - ys[k]) / h[k] - (ys[k] - ys[k - 1]) / h[k - 1])
    }
    // Thomas algorithm for the tridiagonal system.
    const cp: number[] = new Array(size)
    const dp: number[] = new Array(size)
    cp[0] = sup[0] / diag[0]
    dp[0] = rhs[0] / diag[0]
    for (let r = 1; r < size; r++) {
      const mm = diag[r] - sub[r] * cp[r - 1]
      cp[r] = sup[r] / mm
      dp[r] = (rhs[r] - sub[r] * dp[r - 1]) / mm
    }
    M[n - 2] = dp[size - 1]
    for (let r = size - 2; r >= 0; r--) M[r + 1] = dp[r] - cp[r] * M[r + 2]
  }
  const segs: SplineSeg[] = []
  for (let i = 0; i < n - 1; i++) {
    segs.push({
      x0: xs[i],
      a: ys[i],
      b: (ys[i + 1] - ys[i]) / h[i] - (h[i] * (2 * M[i] + M[i + 1])) / 6,
      c: M[i] / 2,
      d: (M[i + 1] - M[i]) / (6 * h[i]),
    })
  }
  return segs
}

/** Evaluate the natural cubic spline at x (segment lookup by x0). */
function evalSpline(segs: SplineSeg[], x: number): number {
  if (segs.length === 0) return NaN
  let s = segs[segs.length - 1]
  for (const seg of segs) {
    if (x >= seg.x0) s = seg
    else break
  }
  const dx = x - s.x0
  return s.a + s.b * dx + s.c * dx * dx + s.d * dx * dx * dx
}

/** Lower convex hull (Andrew monotone chain, left→right). Used by rubberband. */
function lowerConvexHull(pts: BaselinePoint[]): BaselinePoint[] {
  const sorted = [...pts].sort((a, c) => a.x - c.x)
  if (sorted.length < 2) return sorted
  const lower: BaselinePoint[] = []
  for (const p of sorted) {
    while (lower.length >= 2) {
      const a = lower[lower.length - 2]
      const b = lower[lower.length - 1]
      const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)
      if (cross <= 0) lower.pop()
      else break
    }
    lower.push(p)
  }
  return lower
}

/** XPS Shirley iterative background over [left, right] (spectrum points in
 *  range, sorted by x). Returns the background y at each input x. */
function shirleyBackground(
  pts: BaselinePoint[],
  left: BaselinePoint,
  right: BaselinePoint,
): BaselinePoint[] {
  if (pts.length < 2) return pts
  const N = pts.length
  const yL = left.y
  const yR = right.y
  const span = right.x - left.x || 1
  const B = pts.map((p) => yL + (yR - yL) * ((p.x - left.x) / span))
  let prev = B.slice()
  for (let iter = 0; iter < 60; iter++) {
    let total = 0
    for (let i = 0; i < N; i++) total += Math.max(0, pts[i].y - B[i])
    if (total <= 0) break
    const next = new Array(N)
    next[0] = yL
    next[N - 1] = yR
    let cum = 0
    for (let i = N - 1; i >= 0; i--) {
      if (i < N - 1) cum += Math.max(0, pts[i + 1].y - B[i + 1]) * Math.abs(pts[i + 1].x - pts[i].x)
      next[i] = yL + (yR - yL) * (cum / total)
    }
    let diff = 0
    for (let i = 0; i < N; i++) diff += Math.abs(next[i] - B[i])
    prev = next
    B.splice(0, N, ...next)
    if (diff < 1e-7 * (Math.abs(yL) + Math.abs(yR) + 1)) break
  }
  return pts.map((p, i) => ({ x: p.x, y: prev[i] }))
}

/** Spectrum points whose x falls within [xa, xb]. */
function pointsInRange(xVals: number[], yVals: number[], xa: number, xb: number): BaselinePoint[] {
  const out: BaselinePoint[] = []
  for (let i = 0; i < xVals.length; i++) {
    const x = xVals[i]
    const y = yVals[i]
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    if (x < xa - 1e-9 || x > xb + 1e-9) continue
    out.push({ x, y })
  }
  return out.sort((a, c) => a.x - c.x)
}

/**
 * Snap an arbitrary x to the NEAREST real spectrum point, returning that
 * point's exact (x, y). Baseline anchors must sit on actual sampled data
 * rather than free-floating coordinates, so dragging an anchor (or building a
 * rubberband / shirley range from an arbitrary x) always lands on the real
 * curve. Falls back to `{x, y:0}` when no finite sample exists.
 */
export function snapSeriesPoint(
  xVals: number[],
  yVals: number[],
  x: number,
): BaselinePoint {
  let best: BaselinePoint | null = null
  let bd = Infinity
  for (let i = 0; i < xVals.length; i++) {
    const sx = xVals[i]
    const sy = yVals[i]
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue
    const d = Math.abs(sx - x)
    if (d < bd) {
      bd = d
      best = { x: sx, y: sy }
    }
  }
  return best ?? { x, y: 0 }
}

/** Piecewise-linear interpolation over a set of (x-sorted) points. */
function makePWInterp(hull: BaselinePoint[]): (x: number) => number {
  return (x: number) => {
    if (hull.length === 0) return NaN
    if (x <= hull[0].x) return hull[0].y
    if (x >= hull[hull.length - 1].x) return hull[hull.length - 1].y
    let lo = 0
    let hi = hull.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (hull[mid].x <= x) lo = mid
      else hi = mid
    }
    const a = hull[lo]
    const c = hull[hi]
    const t = (x - a.x) / (c.x - a.x || 1)
    return a.y + (c.y - a.y) * t
  }
}

/** Build the sampled baseline curve over its anchor x-range for a model. */
function computeBaselineSamples(
  b: BaselineOverlay,
  xVals: number[],
  yVals: number[],
): BaselineSample[] | null {
  const pts = resolveBaselinePoints(b)
  if (pts.length < 2) return null
  const xa = pts[0].x
  const xb = pts[pts.length - 1].x
  if (xb - xa <= 0) return null
  const samples: BaselineSample[] = []
  const push = (fn: (x: number) => number) => {
    for (let k = 0; k <= BASE_N; k++) {
      const x = xa + (xb - xa) * (k / BASE_N)
      samples.push({ x, y: fn(x) })
    }
  }
  switch (b.model) {
    case 'linear':
      push((x) => linearBaselineYAt(pts, x))
      break
    case 'poly': {
      const coef = polyFit(pts, Math.max(1, b.polyOrder ?? 2))
      push((x) => evalPoly(coef, x))
      break
    }
    case 'spline': {
      const segs = buildCubicSpline(pts)
      push((x) => (segs.length ? evalSpline(segs, x) : linearBaselineYAt(pts, x)))
      break
    }
    case 'rubberband': {
      const sub = pointsInRange(xVals, yVals, xa, xb)
      const interp = makePWInterp(lowerConvexHull(sub))
      push((x) => interp(x))
      break
    }
    case 'shirley': {
      const sub = pointsInRange(xVals, yVals, xa, xb)
      const interp = makePWInterp(shirleyBackground(sub, pts[0], pts[pts.length - 1]))
      push((x) => interp(x))
      break
    }
  }
  return samples
}

/**
 * Discrete finite-difference derivative of a single series. Returns the
 * derivative curve as aligned (x, y) sample pairs — one point per input
 * sample, at each sample's own X (so the derivative tracks the source axis
 * under zoom / pan / dataZoom).
 *
 * Algorithm:
 *  - Keeps only finite (x, y) pairs, sorts by X, and de-dupes equal X (a
 *    zero X-step would otherwise divide-by-zero).
 *  - Optionally smooths the Y column with a centered moving average of width
 *    `smoothWindow` (odd ≥3) BEFORE differencing, to tame noise.
 *  - First derivative uses a central difference in the interior
 *    ((y[i+1]−y[i−1]) / (x[i+1]−x[i−1])) and a one-sided forward/backward
 *    difference at the two endpoints.
 *  - Second derivative re-differences the first-derivative curve the same way.
 *
 * magnitude scale. That is expected for a derivative (units y/x); the overlay
 * is meant to be read as a shape, not an absolute Y value.
 */
export function computeDeriv(
  xVals: number[],
  yVals: number[],
  order: 1 | 2,
  smoothWindow?: number,
): { x: number[]; y: number[] } {
  const pts: { x: number; y: number }[] = []
  for (let i = 0; i < xVals.length; i++) {
    const x = xVals[i]
    const y = yVals[i]
    if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x, y })
  }
  if (pts.length < 2) return { x: [], y: [] }
  pts.sort((a, b) => a.x - b.x)
  // De-dupe equal X (keep the later value), so no zero X-step remains.
  const uniq: { x: number; y: number }[] = []
  for (const p of pts) {
    const last = uniq[uniq.length - 1]
    if (!last || Math.abs(last.x - p.x) > 1e-9) uniq.push({ x: p.x, y: p.y })
    else last.y = p.y
  }
  if (uniq.length < 2) return { x: [], y: [] }

  let xs = uniq.map((p) => p.x)
  let ys = uniq.map((p) => p.y)
  if (smoothWindow && smoothWindow >= 3 && smoothWindow % 2 === 1 && smoothWindow < ys.length) {
    ys = movingAverage(ys, smoothWindow)
  }

  const d1 = difference(xs, ys)
  if (order === 1) return d1
  return difference(d1.x, d1.y)
}

/** Compute the tangent line to a sampled curve (xVals, yVals) at data-x = x0.
 *  Returns the tangent point (x0, y0) and the local slope (first derivative at
 *  x0) so the caller can draw a straight line y = y0 + slope·(x − x0).
 *
 *  - Sorts + de-dupes by X (like computeDeriv) so the spline knots are valid.
 *  - When there are ≥ 3 points, a natural cubic spline (M[0]=M[n-1]=0) is fit to
 *    the data; x0 is clamped into the data X range, y0 = S(x0) and the slope is
 *    the analytic first derivative S'(x0) = b + 2c·dx + 3d·dx². Because the spline
 *    is C² continuous, the vertex-vs-segment bias of a pure secant method vanishes.
 *  - With < 3 points the fit degenerates, so we fall back to exact linear/secant
 *    interpolation (straight line through the two points, or a single point → slope 0).
 *  Returns null when there are fewer than 2 finite samples. */
export function computeTangent(
  xVals: number[],
  yVals: number[],
  x0: number,
): { x0: number; y0: number; slope: number } | null {
  const pts: { x: number; y: number }[] = []
  for (let i = 0; i < xVals.length; i++) {
    const x = xVals[i]
    const y = yVals[i]
    if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x, y })
  }
  if (pts.length < 2) return null
  pts.sort((a, b) => a.x - b.x)
  const uniq: { x: number; y: number }[] = []
  for (const p of pts) {
    const last = uniq[uniq.length - 1]
    if (!last || Math.abs(last.x - p.x) > 1e-9) uniq.push({ x: p.x, y: p.y })
    else last.y = p.y
  }
  if (uniq.length < 2) return null

  const xs = uniq.map((p) => p.x)
  const xMin = xs[0]
  const xMax = xs[xs.length - 1]
  const xc = Number.isFinite(x0) ? Math.min(xMax, Math.max(xMin, x0)) : (xMin + xMax) / 2

  // With ≥ 3 points fit a natural cubic spline and use its analytic derivative.
  if (uniq.length >= 3) {
    const segs = buildCubicSpline(uniq.map((p) => ({ x: p.x, y: p.y })))
    let s = segs[segs.length - 1]
    for (const seg of segs) {
      if (xc >= seg.x0) s = seg
      else break
    }
    const dx = xc - s.x0
    const y0 = s.a + s.b * dx + s.c * dx * dx + s.d * dx * dx * dx
    const slope = s.b + 2 * s.c * dx + 3 * s.d * dx * dx
    return { x0: xc, y0, slope }
  }

  // Degenerate fallback (< 3 points): exact linear interpolation.
  // Locate the bracketing segment [lo, hi=lo+1] with uniq[lo].x <= xc <= uniq[hi].x.
  let lo = 0
  let hi = 0
  if (xc <= xMin) { lo = 0; hi = 1 }
  else if (xc >= xMax) { lo = uniq.length - 2; hi = uniq.length - 1 }
  else {
    lo = 0
    hi = uniq.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (uniq[mid].x <= xc) lo = mid
      else hi = mid
    }
  }
  const a = uniq[lo]
  const b = uniq[hi]

  // Interpolate y0 within the bracket (exact at a vertex).
  const seg = b.x - a.x
  const tt = seg === 0 ? 0 : (xc - a.x) / seg
  const y0 = a.y + (b.y - a.y) * tt

  // Local slope: the secant of the bracketing segment (the true slope of the
  // straight line through the two points). At either X edge it falls back to the
  // one-sided neighbor difference, which is the best finite-data estimate.
  const slope = seg === 0 ? 0 : (b.y - a.y) / seg

  return { x0: xc, y0, slope }
}

/** Centered first difference of (xs, ys): di = (y[i+1]−y[i−1])/(x[i+1]−x[i−1]),
 *  one-sided at the two endpoints. Returns one sample per input X. */
function difference(xs: number[], ys: number[]): { x: number[]; y: number[] } {
  const n = xs.length
  const ox: number[] = new Array(n)
  const oy: number[] = new Array(n)
  for (let i = 0; i < n; i++) {
    let dy: number
    let dx: number
    if (i === 0) {
      dy = ys[1] - ys[0]
      dx = xs[1] - xs[0]
    } else if (i === n - 1) {
      dy = ys[i] - ys[i - 1]
      dx = xs[i] - xs[i - 1]
    } else {
      dy = ys[i + 1] - ys[i - 1]
      dx = xs[i + 1] - xs[i - 1]
    }
    ox[i] = xs[i]
    oy[i] = dx === 0 ? 0 : dy / dx
  }
  return { x: ox, y: oy }
}

/** Centered moving average of width w (odd). Edges use the available window. */
function movingAverage(y: number[], w: number): number[] {
  const half = (w - 1) / 2
  const out = new Array<number>(y.length)
  for (let i = 0; i < y.length; i++) {
    const lo = Math.max(0, i - half)
    const hi = Math.min(y.length - 1, i + half)
    let s = 0
    for (let j = lo; j <= hi; j++) s += y[j]
    out[i] = s / (hi - lo + 1)
  }
  return out
}

/** Interpolate a sampled baseline curve at data-x (clamps outside the range). */
function sampleYAt(samples: BaselineSample[], x: number): number {
  if (samples.length === 0) return NaN
  if (x <= samples[0].x) return samples[0].y
  if (x >= samples[samples.length - 1].x) return samples[samples.length - 1].y
  let lo = 0
  let hi = samples.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (samples[mid].x <= x) lo = mid
    else hi = mid
  }
  const a = samples[lo]
  const c = samples[hi]
  const t = (x - a.x) / (c.x - a.x || 1)
  return a.y + (c.y - a.y) * t
}

/**
 * Migrate a v1 `BaselineOverlay` (bare linear line via `x0/y0/x1/y1`) to the
 * multi-point model, ensuring `points` is populated and `model` defaults to
 * `linear`. Applied at load so legacy saved baselines keep rendering.
 */
export function normalizeBaseline(b: BaselineOverlay): BaselineOverlay {
  const model: BaselineModel = b.model ?? 'linear'
  const pts = resolveBaselinePoints(b)
  return { ...b, model, points: pts }
}

/**
 * Auto-detect baseline anchor points from the spectrum within [xa, xb].
 * The window is divided into `count` equal segments and the LOWEST spectrum
 * point in each segment becomes an anchor — so the resulting poly / spline /
 * polynomial baseline hugs the bottom envelope of the real data rather than an
 * arbitrary guess. The first and last anchors are pinned to the spectrum
 * extremes at xa / xb so the baseline always spans the selected range. Segments
 * with no sample are simply skipped (fewer anchors, still valid). Returns
 * anchors sorted by x.
 */
export function autoBaselineAnchors(
  xVals: number[],
  yVals: number[],
  xa: number,
  xb: number,
  count: number = 4,
): BaselinePoint[] {
  const sub = pointsInRange(xVals, yVals, xa, xb)
  if (sub.length < 2) return sub
  const n = Math.max(2, Math.floor(count))
  const anchors: BaselinePoint[] = [{ x: sub[0].x, y: sub[0].y }]
  for (let s = 1; s < n - 1; s++) {
    const lo = xa + (xb - xa) * (s / n)
    const hi = xa + (xb - xa) * ((s + 1) / n)
    let best: BaselinePoint | null = null
    for (const p of sub) {
      if (p.x < lo - 1e-9 || p.x > hi + 1e-9) continue
      if (!best || p.y < best.y) best = p
    }
    if (best) anchors.push(best)
  }
  anchors.push({ x: sub[sub.length - 1].x, y: sub[sub.length - 1].y })
  return anchors.sort((a, c) => a.x - c.x)
}

/**
 * Numeric view of a raw data column. BLANK cells (empty / whitespace string,
 * null, undefined) map to NaN — an empty cell is NOT a zero data point.
 * `Number('')` is 0, so a blank column used to plot a pile of overlapping
 * (0,0) points: the chart showed a phantom dot at the origin and hovering it
 * produced an axis tooltip with one row PER blank row ("Y 0" x N).
 */
function colNums(values: unknown[]): number[] {
  return values.map((v) => {
    if (v == null) return NaN
    if (typeof v === 'string' && v.trim() === '') return NaN
    return Number(v)
  })
}

/**
 * Build a complete ECharts option from a dataset + a captured plot config.
 * Shared by GraphViewer (live preview) and the Canvas (offscreen re-render of
 * exported graphs when their source data changes).
 */
export async function buildGraphOption(dataset: Dataset, cfg: PlotConfig): Promise<echarts.EChartsCoreOption> {
  if (cfg.chartType === 'box') return decorateLatexAxisNames(await buildBoxOption(dataset, cfg), cfg)
  if (cfg.chartType === 'heatmap') return decorateLatexAxisNames(await buildHeatmapOption(dataset, cfg), cfg)
  if (cfg.chartType === 'pie') return decorateLatexAxisNames(await buildPieOption(dataset, cfg), cfg)
  if (cfg.chartType === 'funnel') return decorateLatexAxisNames(await buildFunnelOption(dataset, cfg), cfg)
  if (cfg.chartType === 'bubble') return decorateLatexAxisNames(await buildBubbleOption(dataset, cfg), cfg)
  if (cfg.chartType === 'histogram') return decorateLatexAxisNames(await buildHistogramOption(dataset, cfg), cfg)
  if (cfg.chartType === 'bar-cat') return decorateLatexAxisNames(await buildCategoricalBarOption(dataset, cfg), cfg)
  if (cfg.chartType === 'grouped-bar') return decorateLatexAxisNames(await buildGroupedBarOption(dataset, cfg), cfg)
  if (cfg.chartType === 'radar') return decorateLatexAxisNames(await buildRadarOption(dataset, cfg), cfg)
  if (cfg.dimension === '3d') return decorateLatexAxisNames(await buildGraphOption3D(dataset, cfg), cfg)

  // A bar chart whose X (independent) column contains text must be drawn as a
  // PLAIN bar with a TEXT X: draw one bar per ROW (raw data), NOT an aggregate.
  // That is the literal meaning of "柱状图" — distinct from "柱状图（分类）"
  // (bar-cat), which collapses rows sharing a category into a single mean±error
  // bar via buildCategoricalBarOption. The generic value-axis path below would
  // coerce text to NaN and drop the bars, so route text-X bar to the raw builder.
  if (cfg.chartType === 'bar' && hasTextX(dataset, cfg)) {
    return decorateLatexAxisNames(await buildRawBarOption(dataset, cfg), cfg)
  }
  // STACKED bar with a TEXT X: stack series WITHIN each category, so it must
  // still aggregate by category → reuse the categorical (mean) builder.
  if (cfg.chartType === 'stacked-bar' && hasTextX(dataset, cfg)) {
    return decorateLatexAxisNames(await buildCategoricalBarOption(dataset, cfg), cfg)
  }

  const {
    xCol,
    yCols,
    chartType,
    yAxisSide,
    yAxisR,
    errorCols,
    xErrorCol,
    labelCols,
    title,
    xLabel,
    yLabel,
    legend,
    grid,
    layerVis,
    xLog,
    yLog,
    xMin,
    xMax,
    yMin,
    yMax,
    axes,
    xBreak,
    yBreak,
    xTickAnchor,
    xTickStep,
    yTickAnchor,
    yTickStep,
    fitOverlay,
    fitOrder,
    baselines,
    derivs,
    tangents,
    seriesStyles,
  } = cfg

  // --- Right-axis / grid geometry (needed before the folds below, because the
  // broken-axis display gap is expressed in axis value units derived from the
  // pixel grid width). ---
  const rightYId = yCols.find((id) => yAxisSide?.[id] === 'right')
  const hasRightAxis = !!rightYId && layerVis[`s:${rightYId}`] !== false
  // User-facing axis toggles. Default: full four-axis box (top + right ON),
  // matching the requested classic frame look (black edges).
  const showRight = axes?.right ?? true
  // ECharts 5.x mis-places a right y-axis whenever BOTH a second xAxis (top)
  // and a second yAxis (right) live in the same grid — it draws the right
  // axis line on top of the left one. The only reliably-working layouts are
  // 1x+2y (bottom xAxis + left/right yAxes) and 2x+1y; 2x+2y is broken.
  // We therefore make the RIGHT axis a real yAxis (so it always renders with
  // its own line + ticks, correctly positioned) and drop the top xAxis, using
  // the always-on grid border (below) for the top edge. This guarantees a
  // visible, correctly-placed right axis — the user's main requirement.
  const wantRightYAxis = showRight || hasRightAxis
  // Right-edge margin: 16px when the right axis is just a frame line (no
  // labels), 60px when a series is bound to it (room for its tick labels),
  // 24px when the right axis is fully disabled.
  const rightMargin = !wantRightYAxis ? 24 : hasRightAxis ? 60 : 16
  // Grid geometry in pixel space — also used to translate the broken-axis
  // display gap into axis value units. Reused for the `grid` box, the top
  // frame line, and the break markers below.
  const gridLeft = cfg.plotLeft ?? 64
  const gridTop = cfg.plotTop ?? 44
  const gridW = cfg.plotAreaW ?? (728 - gridLeft - rightMargin)
  const gridH = cfg.plotAreaH ?? (600 - gridTop - 56)

  // Broken-axis folds. X break folds the shared X for every series; Y break
  // folds only LEFT-axis series (the right axis keeps an independent scale).
  // Log axes ignore breaks. The fold re-opens a small fixed pixel gap between
  // the two segments so x=from and x=to are visually separated, not drawn at
  // the same pixel.
  const BREAK_GAP_PX = 30
  // Convert the 30px gap into axis value units using the break's own bounds
  // (the real interval [from, to] is collapsed, so its folded span equals the
  // gap value — this gives a stable pixel separation independent of zoom).
  const xGapVal = xBreak && xBreak.from < xBreak.to && !xLog
    ? (BREAK_GAP_PX / Math.max(1, gridW)) * Math.max(1e-9, (xBreak.to as number) - (xBreak.from as number))
    : 0
  const yGapVal = yBreak && yBreak.from < yBreak.to && !yLog
    ? (BREAK_GAP_PX / Math.max(1, gridH)) * Math.max(1e-9, (yBreak.to as number) - (yBreak.from as number))
    : 0
  const xFold = makeAxisFold(xBreak, !!xLog, xGapVal)
  const yFold = makeAxisFold(yBreak, !!yLog, yGapVal)
  const xColObj = dataset.columns.find((c) => c.id === xCol)
  const xVals = colNums(xColObj?.values ?? [])

  // Finite data extents — used to give the top/right box axes an explicit
  // numeric range so they actually render. ECharts will not draw an axis line
  // for an axis that has no bound data AND no explicit min/max, so the
  // four-axis box would otherwise be missing its top/right edges.
  let xDataMin = Infinity
  let xDataMax = -Infinity
  for (const v of xVals) {
    if (Number.isFinite(v)) {
      if (v < xDataMin) xDataMin = v
      if (v > xDataMax) xDataMax = v
    }
  }
  if (!Number.isFinite(xDataMin)) { xDataMin = 0; xDataMax = 1 }
  else if (xDataMin === xDataMax) { xDataMin -= 1; xDataMax += 1 }

  let yDataMin = Infinity
  let yDataMax = -Infinity
  for (const yc of yCols) {
    const col = dataset.columns.find((c) => c.id === yc)
    if (!col) continue
    for (const n of colNums(col.values)) {
      if (Number.isFinite(n)) {
        if (n < yDataMin) yDataMin = n
        if (n > yDataMax) yDataMax = n
      }
    }
  }
  if (!Number.isFinite(yDataMin)) { yDataMin = 0; yDataMax = 1 }
  else if (yDataMin === yDataMax) { yDataMin -= 1; yDataMax += 1 }

  // Pre-compute each baseline's sampled curve ONCE per render (≤256 pts each).
  // Subtraction and the dashed overlay both interpolate from these samples, so
  // all five models share a single evaluation path. Source-series Y values are
  // pulled from the column the baseline targets.
  const baselineSamples = new Map<string, BaselineSample[]>()
  if (baselines && baselines.length) {
    const yDataById: Record<string, number[]> = {}
    for (const yc of yCols) {
      const col = dataset.columns.find((c) => c.id === yc)
      yDataById[yc] = col ? colNums(col.values) : []
    }
    for (const b of baselines) {
      const yd = yDataById[b.seriesId]
      if (yd && yd.length) {
        const s = computeBaselineSamples(b, xVals, yd)
        if (s) baselineSamples.set(b.id, s)
      }
    }
  }

  // Independent right-axis data extents — only the columns assigned to the
  // right axis. Used to auto-fit (and to place an optional break / tick grid)
  // the right Y independently of the left axis.
  let rDataMin = Infinity
  let rDataMax = -Infinity
  for (const yc of yCols) {
    if (yAxisSide?.[yc] !== 'right') continue
    const col = dataset.columns.find((c) => c.id === yc)
    if (!col) continue
    for (const n of colNums(col.values)) {
      if (Number.isFinite(n)) {
        if (n < rDataMin) rDataMin = n
        if (n > rDataMax) rDataMax = n
      }
    }
  }
  if (!Number.isFinite(rDataMin)) { rDataMin = 0; rDataMax = 1 }
  else if (rDataMin === rDataMax) { rDataMin -= 1; rDataMax += 1 }

  const series: any[] = []

  // Theme resolution (GV-11): template palette / colors / font override defaults.
  const ax = axColor(cfg)
  const gd = gdColor(cfg)
  const ff = fontFam(cfg)
  const palette = activePalette(cfg)
  const bg = bgColor(cfg)
  const axLbl = { color: ax, fontSize: cfg.theme?.fontSize ?? 18 }

  // Per-axis grid visibility. `gridX` / `gridY` override the legacy single
  // `grid` flag when present, so old .ctt files (grid only) keep working.
  const gx = cfg.gridX ?? grid
  const gy = cfg.gridY ?? grid

  const yAxisCommon = {
    nameLocation: 'middle' as const,
    nameGap: 42,
    nameRotate: 90,
  }
  const axisBase = {
    type: (yLog ? 'log' : 'value') as 'value' | 'log',
    nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
    axisLine: { show: true, lineStyle: { color: ax, width: 1 } },
    axisTick: { show: true, inside: true, lineStyle: { color: ax } },
    axisLabel: { ...axLbl },
    splitLine: { show: gy, lineStyle: { color: gd, width: 1 } },
  }

  const rightYColObj = rightYId ? dataset.columns.find((c) => c.id === rightYId) : undefined

  // Auto-generate Y axis titles. Per user requirement, axis titles default to
  // the COLUMN TITLE (`col.name`) rather than the descriptive column label, and
  // the left/right title defaults to the FIRST checked column on that side.
  // Left title: first Y column assigned to the left axis. Right title: hidden
  // by default; if any Y column is assigned to the right axis, it shows the
  // first right-assigned column's title.
  const leftYId = yCols.find((id) => yAxisSide?.[id] !== 'right')
  const leftYColObj = leftYId ? dataset.columns.find((c) => c.id === leftYId) : undefined
  const hasLeftSeries = !!leftYId
  const leftYName = hasLeftSeries
    ? (yLabel.trim() || (leftYColObj ? (leftYColObj.unit ? `${colTitleForAxis(leftYColObj)} (${leftYColObj.unit})` : colTitleForAxis(leftYColObj)) : 'Y'))
    : ''
  // Right title: an explicit right-axis title (yAxisR.label) wins; otherwise
  // fall back to the shared yLabel, then to the right column's title/unit.
  // Hidden entirely when no right-axis column is present/visible.
  const rightYName = hasRightAxis
    ? ((yAxisR?.label ?? '').trim() || yLabel.trim() || (rightYColObj ? (rightYColObj.unit ? `${colTitleForAxis(rightYColObj)} (${rightYColObj.unit})` : colTitleForAxis(rightYColObj)) : ''))
    : ''

  // Build the independent right-Y axis package (title / log / range / break /
  // ticks) now that rightYName is known, so right-axis series can be folded
  // with its own fold transform inside the series loop.
  const rAxisPkg = hasRightAxis
    ? buildIndependentRightYAxis({
        rightName: rightYName,
        yAxisR: yAxisR ?? {},
        rightDataMin: rDataMin,
        rightDataMax: rDataMax,
        gridLeft,
        gridTop,
        gridW,
        gridH,
        ax,
        fontSize: cfg.theme?.fontSize ?? 18,
        axisLabelFontSize: cfg.theme?.axisLabelFontSize ?? 22,
      })
    : null

  // Error-bar slot assignment must mirror ECharts' bar column layout: each
  // clustered bar series owns one column slot inside the band; stacked bars
  // (shared `stack: 'total'`) share a single column; line/scatter overlays
  // sit at the band CENTRE and occupy NO slot. The old `visBarCount` counted
  // EVERY visible series, so whenever a line overlay was present every error
  // bar shifted left of its bar (误差棒不在柱子正中央).
  const effTypeOf = (yId: string): SeriesChartType => {
    const st = seriesStyles?.[yId]
    return st?.chartType && SERIES_CHART_TYPES.some((t) => t.value === st.chartType)
      ? st.chartType
      : (chartType as SeriesChartType)
  }
  const errSlot = new Map<string, { k: number; n: number }>()
  {
    let colCount = 0
    let stackK = -1
    for (const yId of yCols) {
      if (layerVis[`s:${yId}`] === false) continue
      const t = effTypeOf(yId)
      if (t === 'bar') { errSlot.set(yId, { k: colCount++, n: 0 }) }
      else if (t === 'stacked-bar') {
        if (stackK < 0) stackK = colCount++
        errSlot.set(yId, { k: stackK, n: 0 })
      }
    }
    for (const s of errSlot.values()) s.n = colCount
  }
  // X-axis error-bar column (symmetric ± error on every X data point). The X
  // column is shared by every series, so it resolves once here. Guarded against
  // mapping the X column onto itself (nothing to draw).
  const xErrColObj = xErrorCol
    ? dataset.columns.find((c) => c.id === xErrorCol && c.id !== xCol)
    : undefined
  // Error-bar offset follows the bars' real width (no default cap here — this
  // builder's bar series set no barMaxWidth, so only an explicit user maxWidth applies).
  const errLayout = barErrorLayout(cfg.bar)
  // Cumulative segment tops for STACKED bar series, per source row index —
  // value labels must sit on the segment's cumulative top (not its own raw
  // value, which lands mid-stack under the segment above). Series stack in
  // yCols order, mirroring ECharts' `stack: 'total'` accumulation.
  const stackedTops = new Map<string, (number | null)[] | null>()
  {
    const run: number[] = []
    for (const yId of yCols) {
      const stX = seriesStyles?.[yId]
      const tX: SeriesChartType =
        stX?.chartType && SERIES_CHART_TYPES.some((t) => t.value === stX.chartType)
          ? stX.chartType
          : (chartType as SeriesChartType)
      if (layerVis[`s:${yId}`] === false || tX !== 'stacked-bar') { stackedTops.set(yId, null); continue }
      const yColX = dataset.columns.find((c) => c.id === yId)
      const yvX = yColX ? colNums(yColX.values) : []
      const tops: (number | null)[] = []
      for (let i = 0; i < xVals.length; i++) {
        if (!Number.isFinite(xVals[i]) || !Number.isFinite(yvX[i])) { tops.push(null); continue }
        run[i] = (run[i] ?? 0) + yvX[i] + (stX?.yOffset ?? 0)
        tops.push(run[i])
      }
      stackedTops.set(yId, tops)
    }
  }
  yCols.forEach((yId, order) => {
    const key = `s:${yId}`
    if (layerVis[key] === false) return
    // Bar-column slot for error-bar offsetting; line/scatter overlays have no
    // slot (their error bars stay at the exact point, dx = 0).
    const errSlotOf = errSlot.get(yId)
    const yCol = dataset.columns.find((c) => c.id === yId)
    if (!yCol) return
    const yVals = colNums(yCol.values)
    // "Point style by label" column bound to THIS series (labelCols[yColId]).
    // Each distinct label cell value renders its own colour + marker shape.
    const lblColId = labelCols?.[yId]
    const lblCol = lblColId
      ? dataset.columns.find((c) => c.id === lblColId && c.id !== yId)
      : undefined
    // Legend-click category filtering (#1364). For labelCols charts the legend
    // entries are CATEGORY names bound to empty proxy series — clicking one
    // only grays it out and hides nothing. When cfg.legendSelected marks a
    // category OFF, its points are dropped from the SOURCE arrays below
    // (main loop + error-bar loop), so the series data, line paths, error
    // bars and bar-label overlays all lose that category together and stay
    // index-aligned. Only active when THIS series has a label column bound.
    const hiddenCats: Set<string> = new Set(
      lblCol && cfg.legendSelected
        ? Object.keys(cfg.legendSelected).filter((k) => cfg.legendSelected![k] === false)
        : []
    )
    const axisIdx = yAxisSide?.[yId] === 'right' ? 1 : 0
    const st: SeriesStyle | undefined = seriesStyles?.[yId]
    const yOff = st?.yOffset ?? 0
    const color = st?.color ?? palette[order % palette.length]
    const seriesName = st?.name ?? colNameForAxis(yCol)
    // Optional spectral baseline subtraction (XPS / Avantage-style). When a
    // baseline overlay targets this series with `subtracted` on AND its layer
    // is visible, the plotted Y becomes (raw + yOffset) − baseline(x).
    const subBase = baselines
      ? baselines.find((b) => b.subtracted && b.seriesId === yId && b.visible !== false)
      : undefined
    const subSamples = subBase ? baselineSamples.get(subBase.id) : undefined
    // Per-series chart type: an explicit override wins, otherwise the graph's
    // global chartType applies. Only the in-axis 2D types are valid here; whole-
    // graph types (pie/heatmap/box/...) are handled earlier and never reach this.
    const sType: SeriesChartType =
      st?.chartType && SERIES_CHART_TYPES.some((t) => t.value === st.chartType)
        ? st.chartType
        : (chartType as SeriesChartType)
    // echarts series `type` (area/errorbar/step/stacked-* map to line/bar/scatter).
    const echartsType =
      sType === 'area' ? 'line'
        : sType === 'errorbar' ? 'scatter'
        : sType === 'scatter-line' ? 'line'
        : sType === 'step' ? 'line'
        : sType === 'stacked-bar' ? 'bar'
        : sType === 'stacked-area' ? 'line'
        : sType
    // Map our marker vocabulary to echarts symbols (shared helper).
    const markerSym = markerSymbolOf(st?.marker)
    const showMarker =
      st?.showMarker ?? (echartsType === 'scatter' || sType === 'scatter-line' || sType === 'step')
    const markerSize = st?.markerSize ?? 6
    const lineWidth = st?.lineWidth ?? 2
    const lineType =
      st?.lineType === 'dashed' ? 'dashed'
        : st?.lineType === 'dotted' ? 'dotted'
        : 'solid'

    // Y break folds each series with its OWN axis fold: left-axis series use
    // the left yFold, right-axis series use the independent right rFold.
    const foldY = axisIdx === 0 ? yFold.active : (axisIdx === 1 && !!rAxisPkg && rAxisPkg.fold.active)
    const foldYF = (v: number) => (axisIdx === 0 ? yFold.fold(v) : rAxisPkg!.fold.fold(v))
    // ── Axis-range clipping of the SOURCE points ──────────────────────────
    // ECharts clips line/area series to the grid, but it does NOT clip scatter
    // symbols: a point whose X (or Y) lies outside an explicit axis range is
    // still painted — at a NEGATIVE pixel offset, i.e. physically outside the
    // figure box. (Measured: with xMin/xMax = -0.6/0.7 over data spanning
    // -1..+1, the SVG renderer emits 28 symbol paths whose first coordinate is
    // left of the grid; `series.clip = true` does NOT remove them.)
    //
    // That stray geometry survives EVERY export path. Worst case is GraphViewer
    // → Canvas: the figure is handed over as SVG and Fabric computes the placed
    // group's bounding box from the parsed elements, so the invisible
    // out-of-range points silently widen the figure ("the exported image is
    // wider than the viewer"). Dropping them here is exactly "what is drawn" —
    // they fall outside the range the user picked, so nothing visible is lost.
    const rangeMinX = Number.isFinite(xMin) ? (xMin as number) : undefined
    const rangeMaxX = Number.isFinite(xMax) ? (xMax as number) : undefined
    const rangeMinY = Number.isFinite(yMin) ? (yMin as number) : undefined
    const rangeMaxY = Number.isFinite(yMax) ? (yMax as number) : undefined
    const inAxisRange = (x: number, y: number): boolean => {
      if (rangeMinX !== undefined && x < rangeMinX) return false
      if (rangeMaxX !== undefined && x > rangeMaxX) return false
      if (rangeMinY !== undefined && y < rangeMinY) return false
      if (rangeMaxY !== undefined && y > rangeMaxY) return false
      return true
    }
    const pairs: [number, number][] = []
    // Parallel per-point label values (only when a label column is bound) and
    // X-error bar triplets (only when an X error column is bound).
    const pairLbls: string[] = []
    const xErrTriplets: [number, number, number][] = []
    // Raw plotted Y per pushed point (y + yOffset − baseline) + the source row
    // index — the bar-label overlay prints the human-facing number and aligns
    // with per-row stacked tops by index.
    const pairVals: number[] = []
    const pairIdx: number[] = []
    for (let i = 0; i < xVals.length; i++) {
      if (!Number.isFinite(xVals[i]) || !Number.isFinite(yVals[i])) continue
      // Skip points outside the user's explicit axis range — they would be
      // painted outside the plot box (see above).
      if (!inAxisRange(xVals[i], yVals[i])) continue
      const fx = xFold.fold(xVals[i])
      let rawY = yVals[i] + yOff
      if (subSamples) rawY -= sampleYAt(subSamples, xVals[i])
      const fy = foldY ? foldYF(rawY) : rawY
      // Drop points whose coordinate falls inside a broken interval — they
      // collapse to NaN and must not be plotted (otherwise they pile up on the
      // break boundary).
      if (!Number.isFinite(fx) || !Number.isFinite(fy)) continue
      // Legend-filtered category (#1364): hidden categories contribute no
      // point, no error bar and no bar-label value.
      if (hiddenCats.size > 0 && lblCol) {
        const lv = lblCol.values[i]
        const lk = (lv == null ? '' : String(lv).trim()) || '—'
        if (hiddenCats.has(lk)) continue
      }
      pairs.push([fx, fy])
      pairVals.push(rawY)
      pairIdx.push(i)
      if (lblCol) {
        const v = lblCol.values[i]
        pairLbls.push(v == null ? '' : String(v).trim())
      }
      if (xErrColObj) {
        const ev = Number(xErrColObj.values[i])
        if (Number.isFinite(ev) && ev >= 0) xErrTriplets.push([fx, fy, ev])
      }
    }

    // Determine the error column for this series. New explicit mapping wins;
    // fall back to the legacy convention (errorbar type + yCols[1] as error).
    // We deliberately do NOT auto-pick a column by name (e.g. "Error" / "Std"
    // / "σ") for scatter / scatter-line / errorbar series — that made error
    // bars appear even when the user left the per-series error dropdown empty,
    // which is surprising. Error bars now render only when explicitly mapped
    // via the dropdown (errorCols) or via the explicit errorbar type with a
    // second value column.
    let errCol: Dataset['columns'][number] | undefined
    const mappedErr = errorCols?.[yId]
    if (mappedErr) {
      errCol = dataset.columns.find((c) => c.id === mappedErr)
    } else if (sType === 'errorbar' && order === 0 && yCols.length >= 2) {
      const legacyErr = dataset.columns.find((c) => c.id === yCols[1])
      if (legacyErr) errCol = legacyErr
    }

    const plotType =
      sType === 'errorbar' ? 'scatter'
        : sType === 'scatter-line' ? 'line'
        : sType === 'step' ? 'line'
        : sType === 'stacked-bar' ? 'bar'
        : sType === 'stacked-area' ? 'area'
        : sType
    // Human-facing bar values aligned with the error-bar triplets (filled by
    // the errCol block below; hoisted because the bar branch's label overlay
    // reads it first).
    const errLblVals: number[] = []
    // Error-bar triplets, hoisted ABOVE the plot-type branches so the bar
    // branch's label overlay can anchor at the error-bar top cap. Same filter
    // rules as before: finite x/y, error value coerced to 0 when invalid,
    // 4th element = the bar column slot for the grouped-slot renderer offset.
    const errTriplets: [number, number, number, number][] = []
    if (errCol) {
      for (let i = 0; i < xVals.length; i++) {
        if (!Number.isFinite(xVals[i]) || !Number.isFinite(yVals[i])) continue
        const ev = Number(errCol.values[i])
        // Fold the centre so the bar sits on the folded axis; the ± cap is
        // computed in folded space by renderErrorItem (fine unless the bar
        // straddles the break, which is an unusual placement). Points inside
        // the gap are hidden, not pinned.
        const fx = xFold.fold(xVals[i])
        let ec = yVals[i] + yOff
        if (subSamples) ec -= sampleYAt(subSamples, xVals[i])
        const fy = foldY ? foldYF(ec) : ec
        if (!Number.isFinite(fx) || !Number.isFinite(fy)) continue
        // Legend-filtered category (#1364) — error bars follow their points.
        if (hiddenCats.size > 0 && lblCol) {
          const lv = lblCol.values[i]
          const lk = (lv == null ? '' : String(lv).trim()) || '—'
          if (hiddenCats.has(lk)) continue
        }
        errTriplets.push([fx, fy, Number.isFinite(ev) ? ev : 0, errSlotOf ? errSlotOf.k : 0])
        errLblVals.push(ec)
      }
    }

    // ── "Point style by label" (cfg.labelCols[yColId]) ────────────────────
    // Each distinct label cell value gets its own colour + marker shape
    // (first-seen order, cycling CATEGORY_COLORS / CATEGORY_SYMBOLS), applied
    // per data point via itemStyle/symbol. The series stays ONE series, so the
    // legend, fit overlay, error bars and Outliner bindings are untouched —
    // only the markers change appearance.
    let seriesData: [number, number][] | Record<string, any>[] = pairs
    let forcedShowSymbol: boolean | undefined
    // Category maps hoisted: the legend pass at the end of this series' loop
    // reuses them to emit one legend entry per label-column category.
    let catOrderSeen: string[] | null = null
    let catColor: Map<string, string> | null = null
    let catSym: Map<string, string> | null = null
    if (lblCol && (pairs.length > 0 || hiddenCats.size > 0) && plotType !== 'bar') {
      catOrderSeen = []
      catColor = new Map<string, string>()
      catSym = new Map<string, string>()
      // Enumerate the FULL label column, NOT the (possibly legend-filtered)
      // pairLbls: a hidden category (#1364) must KEEP its legend entry —
      // grayed out via legend.selected and still clickable to restore it.
      // (It may also surface categories with no in-range points, which is
      // correct: the entry describes the column, not the viewport.)
      for (const lv of lblCol.values) {
        const k = (lv == null ? '' : String(lv).trim()) || '—' // blank cells form their own neutral category
        if (!catColor.has(k)) {
          catColor.set(k, CATEGORY_COLORS[catOrderSeen.length % CATEGORY_COLORS.length])
          catSym.set(k, CATEGORY_SYMBOLS[catOrderSeen.length % CATEGORY_SYMBOLS.length])
          catOrderSeen.push(k)
        }
      }
      seriesData = pairs.map((p, i) => {
        const k = pairLbls[i] || '—'
        return { value: p, itemStyle: { color: catColor!.get(k) }, symbol: catSym!.get(k) }
      })
      // The styling IS the points — draw markers even on line types whose
      // default hides them, otherwise the per-point styles would be invisible.
      forcedShowSymbol = true
    }

    if (plotType === 'area') {
      series.push({
        name: seriesName,
        id: key,
        type: 'line',
        data: seriesData,
        symbol: markerSym === 'none' ? 'circle' : markerSym,
        symbolSize: markerSize,
        smooth: st?.smooth ?? false,
        showSymbol: forcedShowSymbol ?? (markerSym === 'none' ? false : showMarker),
        lineStyle: { width: lineWidth, type: lineType },
        areaStyle: { opacity: 0.3 },
        itemStyle: { color },
        yAxisIndex: axisIdx,
        z: order,
        ...(sType === 'stacked-area' ? { stack: 'total' } : {}),
      })
    } else if (plotType === 'bar') {
      const barSeries: Record<string, any> = {
        name: seriesName,
        id: key,
        type: 'bar',
        data: pairs,
        itemStyle: { color },
        yAxisIndex: axisIdx,
        z: order,
        ...(sType === 'stacked-bar' ? { stack: 'total' } : {}),
      }
      // Labels move to the dedicated overlay series (above the error bars).
      applyBarOptions(barSeries, cfg.bar, { skipLabel: true, labelColor: ax })
      series.push(barSeries)

      // ── Numeric label overlay (user bug #1331) ──
      // Anchor each label at the ERROR-BAR TOP CAP when error bars are present
      // (the cap position the renderer draws: centre + err in folded space),
      // otherwise at the bar top. Stacked series anchor at the cumulative
      // segment top. The overlay's z sits ABOVE the error-bar series, so the
      // cap line can never cross the label text again.
      if (cfg.bar?.labelShow) {
        let lblPts: Array<[number | string, number | null]> = []
        let lblVals: number[] = pairVals
        const tops = stackedTops.get(yId) ?? null
        if (errCol && errTriplets.length > 0) {
          // Anchor at the top cap (centre + err, the exact point the renderer
          // coordinates); print the BAR's plotted value via the parallel array
          // captured during triplet construction.
          lblPts = errTriplets.map((t) => [t[0], t[1] + t[2]] as [number | string, number])
          lblVals = errLblVals
        } else if (tops) {
          lblPts = pairIdx.map((rowIdx, k) => {
            const tv = tops[rowIdx]
            return [pairs[k][0], tv == null ? null : (foldY ? foldYF(tv) : tv)] as [number | string, number | null]
          })
          lblVals = pairVals
        } else {
          lblPts = pairs.map((p) => [p[0], p[1]] as [number | string, number])
        }
        const lblOv = makeBarLabelOverlay(cfg.bar, lblPts, lblVals, { color: ax, yAxisIndex: axisIdx, z: order + 20 })
        if (lblOv) series.push(lblOv)
      }
    } else {
      series.push({
        name: seriesName,
        id: key,
        type: echartsType,
        data: seriesData,
        symbol: markerSym === 'none' ? 'circle' : markerSym,
        symbolSize: markerSize,
        smooth: st?.smooth ?? false,
        showSymbol: forcedShowSymbol ?? (markerSym === 'none' ? false : showMarker),
        lineStyle: { width: lineWidth, type: lineType },
        itemStyle: { color },
        yAxisIndex: axisIdx,
        z: order,
        ...(sType === 'step' ? { step: 'middle' as const } : {}),
      })
    }

    // Error bars: vertical line + caps drawn as a custom series on top.
    // (Triplets are built above, before the plot-type branches.)
    if (errCol) {
      // Bar-family error bars get a lightness-shifted stroke so the caps stay
      // readable where they cross the bar fill (user bug #1333); line/scatter
      // overlays keep the series colour (caps don't cross a thin line).
      const errC = plotType === 'bar' ? errorBarColor(color) : color
      series.push({
        name: `${seriesName} ± ${colDisplayName(errCol)}`,
        // Distinct id from the parent data series (which also uses `key`).
        // Reusing `key` here collided with #981's `id: key` on the data
        // series and made ECharts throw "id duplicates" → blank chart.
        id: `err:${key}`,
        type: 'custom',
        clip: true,
        data: errTriplets,
        renderItem: errSlotOf && errSlotOf.n > 1 ? makeErrorRenderer(errSlotOf.n, errLayout) : makeErrorRenderer(1),
        yAxisIndex: axisIdx,
        // Series-level colour too: `api.visual('color')` in the renderer reads
        // it (itemStyle alone proved unreliable → caps silently fell back to
        // the palette's default black).
        color: errC,
        itemStyle: { color: errC },
        lineStyle: { color: errC },
        tooltip: { show: false },
        // Error bars are a visual overlay of their parent series — they must
        // NOT appear as a separate legend entry (user requirement: 误差棒不需要图例).
        noLegend: true,
        z: order,
      })
    }

    // X error bars: horizontal line + caps through each point, drawn like the
    // parent series' colour. Same visibility rules as the Y variant (explicit
    // mapping only, no legend entry). Point-like types only — a bare line
    // without markers gives the caps no anchor to read against.
    const pointLike = sType === 'scatter' || sType === 'errorbar' || sType === 'scatter-line'
    if (xErrColObj && pointLike && xErrTriplets.length > 0) {
      series.push({
        name: `${seriesName} ± ${colDisplayName(xErrColObj)}`,
        id: `xerr:${key}`,
        type: 'custom',
        clip: true,
        data: xErrTriplets,
        renderItem: makeXErrorRenderer(),
        yAxisIndex: axisIdx,
        itemStyle: { color },
        tooltip: { show: false },
        noLegend: true,
        z: order,
      })
    }

    // ── Legend by label-column categories ──────────────────────────────────
    // With "point style by label" active the legend must describe the
    // CATEGORIES (one entry per distinct label value: colour + marker + text),
    // not the Y column title — otherwise the per-point colour/shape mapping is
    // invisible. We keep the real series single (error bars / fit overlays /
    // Outliner bindings stay intact) and instead:
    //   1. mark the main series `noLegend` (existing convention, excluded by
    //      the legend builder), and
    //   2. append one silent EMPTY-data series per category — ECharts renders
    //      nothing for it, but the legend picks up its name + colour + symbol.
    // Toggling a category entry toggles only the empty proxy (no-op), which is
    // the accepted trade-off for not splitting the real series.
    if (catOrderSeen && catOrderSeen.length > 0) {
      const main = series.find((s: any) => s.id === key)
      if (main) (main as any).noLegend = true
      for (const cat of catOrderSeen) {
        series.push({
          name: cat,
          type: 'scatter',
          data: [],
          silent: true,
          legendHoverLink: false,
        itemStyle: { color: catColor!.get(cat) },
        symbol: catSym!.get(cat),
        // `legendIcon` mirrors the category's marker shape in the legend entry
        // (ECharts' default legend icon is a roundRect, which would make every
        // category read as the same block despite the different symbols).
        // Hollow symbols map to path:// ring icons (#1352).
        legendIcon: legendIconOf(catSym!.get(cat)),
          yAxisIndex: axisIdx,
          z: order,
        })
      }
    }
  })

  // Unified curve-fit overlay. Both linear and nonlinear fits come through
  // `fitOverlay` now. Linear → straight dashed line; nonlinear → smooth curve.
  // Its stack position is `fitOrder` (number of series rendered below it); we
  // splice it into the series array at that index and give it a matching `z`,
  // so the Outliner can reorder it above/below individual data series.
  if (fitOverlay && layerVis['fit'] !== false && fitOverlay.x.length > 0) {
    const ov: FitOverlay = fitOverlay
    const isLinear = ov.model === 'linear'
    const insertAt = Math.max(0, Math.min(fitOrder ?? yCols.length, yCols.length))
    // A folded axis bends a straight fit line at the break, so when a break is
    // active we always emit the dense sample points (not just the two linear
    // endpoints) and fold each one; the polyline then follows the fold.
    const breakActive = xFold.active || yFold.active
    series.splice(insertAt, 0, {
      name: ov.name,
      type: 'line',
      showSymbol: false,
      data: (isLinear && !breakActive)
        ? [[ov.x[0], ov.y[0]], [ov.x[ov.x.length - 1], ov.y[ov.y.length - 1]]]
        : ov.x.map((xv, i) => [xFold.fold(xv), yFold.active ? yFold.fold(ov.y[i]) : ov.y[i]]),
      lineStyle: { width: isLinear ? 1.5 : 2, type: 'dashed', color: isLinear ? '#555' : '#222' },
      itemStyle: { color: isLinear ? '#555' : '#222' },
      z: insertAt,
    })
  }

  // Spectral baseline overlays (XPS / Avantage-style). Each baseline is a
  // straight line in DATA space; drawn as a dashed overlay over its source
  // series. The optional `subtracted` correction is already applied inside the
  // series loop above (plotted Y = raw − baseline(x)), so here we only draw
  // the dashed reference line across the visible data range. The curve is the
  // pre-computed `baselineSamples` (one per baseline), so every model draws
  // through the same sampled points used for subtraction.
  if (baselines && baselines.length > 0) {
    for (const b of baselines) {
      if (b.visible === false) continue
      const samples = baselineSamples.get(b.id)
      if (!samples || samples.length === 0) continue
      const data: [number, number][] = []
      for (const s of samples) {
        const fy = yFold.active ? yFold.fold(s.y) : s.y
        const fx = xFold.fold(s.x)
        if (Number.isFinite(fx) && Number.isFinite(fy)) data.push([fx, fy])
      }
      if (!data.length) continue
      series.push({
        name: `Baseline ${b.seriesId}`,
        id: `b:${b.id}`,
        type: 'line',
        showSymbol: false,
        data,
        lineStyle: { width: 1.5, type: 'dashed', color: b.color },
        itemStyle: { color: b.color },
        z: 100,
        tooltip: { show: false },
        noLegend: true,
      })
    }
  }

  // Spectral derivative overlays (finite-difference dy/dx of a single series).
  // Each is a solid line series computed from its source Y column, overlaid on
  // the chart. The derivative is recomputed here (like the fit/baseline samples)
  // so it always reflects the current data; the curve is NOT stored in the
  // overlay. Visibility/lock live on the overlay object (Outliner toggles them),
  // so we skip hidden ones. Magnitude differs from the data (units y/x) — the
  // curve is meant to be read as a shape, so it shares the chart's Y axis.
  if (derivs && derivs.length > 0) {
    const yDataById: Record<string, number[]> = {}
    for (const yc of yCols) {
      const col = dataset.columns.find((c) => c.id === yc)
      yDataById[yc] = col ? colNums(col.values) : []
    }
    for (const d of derivs) {
      if (d.visible === false) continue
      const yd = yDataById[d.seriesId]
      if (!yd || yd.length < 2) continue
      const samples = computeDeriv(xVals, yd, d.order, d.smoothWindow)
      if (!samples || samples.x.length === 0) continue
      const data: [number, number][] = []
      for (let i = 0; i < samples.x.length; i++) {
        const fx = xFold.fold(samples.x[i])
        const fy = yFold.active ? yFold.fold(samples.y[i]) : samples.y[i]
        if (Number.isFinite(fx) && Number.isFinite(fy)) data.push([fx, fy])
      }
      if (!data.length) continue
      series.push({
        name: `d${d.order}/dx ${d.seriesId}`,
        id: `d:${d.id}`,
        type: 'line',
        showSymbol: false,
        data,
        lineStyle: { width: 2, type: 'solid', color: d.color },
        itemStyle: { color: d.color },
        z: 100,
        tooltip: { show: false },
        noLegend: true,
      })
    }
  }

  // Tangent overlays. Each is a straight line y = y0 + slope·(x − x0) through the
  // tangent point on its source series, with the local slope (dy/dx at x0)
  // computed live via computeTangent. Like derivs the curve is recomputed from
  // the source data and NOT stored; only (series / x0 / color) are persisted.
  // The line is drawn across the source series' X range (a textbook tangent),
  // and a marker is drawn at the tangent point. Visibility/lock live on the
  // overlay object (Outliner toggles them), so we skip hidden ones.
  if (tangents && tangents.length > 0) {
    const yDataById: Record<string, number[]> = {}
    for (const yc of yCols) {
      const col = dataset.columns.find((c) => c.id === yc)
      yDataById[yc] = col ? colNums(col.values) : []
    }
    // Source X range (finite only) to span the tangent line across the plot.
    let xLo = Infinity
    let xHi = -Infinity
    for (const v of xVals) {
      if (Number.isFinite(v)) {
        if (v < xLo) xLo = v
        if (v > xHi) xHi = v
      }
    }
    if (xHi > xLo) {
      for (const tg of tangents) {
        if (tg.visible === false) continue
        const yd = yDataById[tg.seriesId]
        if (!yd || yd.length < 2) continue
        const t = computeTangent(xVals, yd, tg.x)
        if (!t || !Number.isFinite(t.slope) || !Number.isFinite(t.y0)) continue
        const yA = t.y0 + t.slope * (xLo - t.x0)
        const yB = t.y0 + t.slope * (xHi - t.x0)
        const ax = xFold.fold(xLo)
        const ay = yFold.active ? yFold.fold(yA) : yA
        const bx = xFold.fold(xHi)
        const by = yFold.active ? yFold.fold(yB) : yB
        const lineData: [number, number][] = []
        if (Number.isFinite(ax) && Number.isFinite(ay)) lineData.push([ax, ay])
        if (Number.isFinite(bx) && Number.isFinite(by)) lineData.push([bx, by])
        if (lineData.length < 2) continue
        series.push({
          name: `Tangent ${tg.seriesId}`,
          id: `t:${tg.id}`,
          type: 'line',
          showSymbol: false,
          data: lineData,
          lineStyle: { width: 2, type: 'solid', color: tg.color },
          itemStyle: { color: tg.color },
          z: AXIS_MARK_Z,
          tooltip: { show: false },
          noLegend: true,
        })
        // Marker at the tangent point.
        const px = xFold.fold(t.x0)
        const py = yFold.active ? yFold.fold(t.y0) : t.y0
        if (Number.isFinite(px) && Number.isFinite(py)) {
          series.push({
            name: `Tangent point ${tg.seriesId}`,
            id: `t:${tg.id}:pt`,
            type: 'scatter',
            data: [[px, py]],
            symbolSize: 7,
            itemStyle: { color: tg.color, borderColor: '#fff', borderWidth: 1 },
            z: 102,
            tooltip: { show: false },
            noLegend: true,
          })
        }
      }
    }
  }

  // Title fallback when none is set: a fit equation (single-Y fit) or the
  // dataset name. The effective title (incl. LaTeX detection) is built by
  // buildTitleBlock at the bottom so it can render `$...$` math as an image.
  const titleFallback =
    (fitOverlay && yCols.length === 1
      ? `${fitOverlay.equation}  ·  R² = ${fitOverlay.r2.toFixed(4)}`
      : dataset.name) ?? ''

  // Broken-axis explicit extents. When a break is active we pin the axis
  // min/max in folded space (so the scale and break-marker pixel math are
  // deterministic). Manual extents are in REAL (data) space — same convention
  // as without a break. The folded axis uses them EXACTLY: the user's min/max
  // win, and the auto case simply folds the data range. No padding is added
  // (user request) so the axis edges sit exactly on the specified bounds.
  const xUserMin = Number.isFinite(xMin) ? (xMin as number) : undefined
  const xUserMax = Number.isFinite(xMax) ? (xMax as number) : undefined
  const xEffMin = xUserMin ?? xDataMin
  const xEffMax = xUserMax ?? xDataMax
  const xFoldMin = xFold.fold(xEffMin)
  const xFoldMax = xFold.fold(xEffMax)
  // Y left (real → folded)
  const yUserMin = Number.isFinite(yMin) ? (yMin as number) : undefined
  const yUserMax = Number.isFinite(yMax) ? (yMax as number) : undefined
  const yEffMin = yUserMin ?? yDataMin
  const yEffMax = yUserMax ?? yDataMax
  const yFoldMin = yFold.fold(yEffMin)
  const yFoldMax = yFold.fold(yEffMax)

  // Effective axis extents + tick step.
  //   tickAnchor — a guaranteed tick; ticks are placed at anchor ± k·step in
  //     BOTH directions. When set (even without a step) the axis begins at the
  //     anchor; with a step the axis min snaps to the nearest tick ≤ the data
  //     so the anchor is always shown and ticks extend left & right from it.
  //   tickStep — spacing between ticks.
  // A break does NOT cancel the step: the step still applies (in folded space),
  // only the ticks that fall inside the truncated gap are hidden (see the
  // axisLabel formatters below).
  const stepX = Number.isFinite(xTickStep) ? (xTickStep as number) : undefined
  const stepY = Number.isFinite(yTickStep) ? (yTickStep as number) : undefined
  const anchorMin = (
    anchor: number | undefined,
    step: number | undefined,
    userMin: number | undefined,
    dataMin: number,
  ): number | undefined => {
    if (anchor === undefined) return userMin
    // An explicit manual min/max must NEVER be overridden by the anchor — the
    // anchor only roots the tick grid (via interval), never the axis range itself.
    if (userMin !== undefined) return userMin
    // Without an interval there is no tick grid to root on the anchor, so the
    // anchor must not influence the axis range — leave it data driven.
    if (step === undefined) return undefined
    // Auto-range mode: snap the data-driven minimum DOWN to the nearest
    // anchor-grid tick so the anchor appears on screen as a tick mark.
    const k = Math.floor((dataMin - anchor) / step)
    return anchor + k * step
  }
  // Tick values rooted on an anchor: every value `anchor + k·step` that falls
  // within [lo, hi]. ECharts' native value-axis ticks always START at `min`, so
  // it cannot place the first tick at an arbitrary anchor — we compute the exact
  // set ourselves and render it as custom graphic ticks (see below) so the axis
  // range [lo, hi] is preserved exactly while ticks sit on the anchor grid.
  const customTickValues = (
    lo: number,
    hi: number,
    anchor: number,
    step: number,
  ): number[] => {
    if (!(step > 0) || !Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return []
    const eps = 1e-9
    const kLo = Math.floor((lo - anchor) / step - eps)
    const kHi = Math.ceil((hi - anchor) / step + eps)
    const out: number[] = []
    for (let k = kLo; k <= kHi; k++) {
      const t = anchor + k * step
      if (t >= lo - eps && t <= hi + eps) out.push(t)
    }
    return out
  }

  // Axes are STRUCTURAL, independent of the data series drawn on them. When
  // every series is hidden (layerVis['s:<id>'] === false for all Y columns) the
  // value axis loses its data-derived range and ECharts stops drawing the
  // grid / ticks / tick labels. So in the pure-auto case (no fold, no explicit
  // manual extent, no anchor+step grid) we pin the range to the FULL (unfiltered)
  // data extent whenever no series is visible — exactly restoring the decoration.
  // When a series IS visible this is a no-op: the branches reduce to the original
  // `anchorMin(...)` / `xUserMax` so behaviour is unchanged.
  const anyVisibleSeries = yCols.some((yId) => layerVis[`s:${yId}`] !== false)
  const xAxisMin = xFold.active ? xFoldMin
    : (xUserMin ?? (anyVisibleSeries ? anchorMin(xTickAnchor, stepX, undefined, xDataMin) : xDataMin))
  const xAxisMax = xFold.active ? xFoldMax
    : (xUserMax ?? (anyVisibleSeries ? undefined : xDataMax))
  const xInterval = stepX // applied even when a break is active (folded space)
  const yAxisMin = yFold.active ? yFoldMin
    : (yUserMin ?? (anyVisibleSeries ? anchorMin(yTickAnchor, stepY, undefined, yDataMin) : yDataMin))
  const yAxisMax = yFold.active ? yFoldMax
    : (yUserMax ?? (anyVisibleSeries ? undefined : yDataMax))
  const yInterval = stepY
  // Custom tick grid (anchor + step) for the X / left-Y axis — only in the
  // simple linear, no-break case. lo/hi are the exact values ECharts will use
  // as min/max, so the pixel mapping lines up perfectly with the data.
  const xAnchor = Number.isFinite(xTickAnchor) ? (xTickAnchor as number) : undefined
  const xStep = Number.isFinite(xTickStep) ? (xTickStep as number) : undefined
  const useXCustomTicks = !xFold.active && !xLog && xAnchor !== undefined && xStep !== undefined && xStep > 0
  let xTickLo = xAxisMin ?? 0
  let xTickHi = xAxisMax ?? 0
  let xTickVals: number[] = []
  if (useXCustomTicks) {
    const a = xAnchor as number
    const s = xStep as number
    xTickLo = Number.isFinite(xUserMin) ? (xUserMin as number) : a + Math.floor((xDataMin - a) / s) * s
    xTickHi = Number.isFinite(xUserMax) ? (xUserMax as number) : a + Math.ceil((xDataMax - a) / s) * s
    xTickVals = customTickValues(xTickLo, xTickHi, a, s)
  }

  const yAnchor = Number.isFinite(yTickAnchor) ? (yTickAnchor as number) : undefined
  const yStep = Number.isFinite(yTickStep) ? (yTickStep as number) : undefined
  const useYCustomTicks = !yFold.active && !yLog && yAnchor !== undefined && yStep !== undefined && yStep > 0
  let yTickLo = yAxisMin ?? 0
  let yTickHi = yAxisMax ?? 0
  let yTickVals: number[] = []
  if (useYCustomTicks) {
    const a = yAnchor as number
    const s = yStep as number
    yTickLo = Number.isFinite(yUserMin) ? (yUserMin as number) : a + Math.floor((yDataMin - a) / s) * s
    yTickHi = Number.isFinite(yUserMax) ? (yUserMax as number) : a + Math.ceil((yDataMax - a) / s) * s
    yTickVals = customTickValues(yTickLo, yTickHi, a, s)
  }

  // Same anchor+step tick grid, but WITH a break active: real tick values are
  // computed on the unbroken axis, then folded into the break space and drawn
  // as graphics. Ticks that fall inside the truncated gap are skipped.
  const useXBreakTicks = xFold.active && !xLog && xAnchor !== undefined && xStep !== undefined && xStep > 0
  let xBreakTickFolded: number[] = []
  let xBreakTickReal: number[] = []
  if (useXBreakTicks) {
    const a = xAnchor as number
    const s = xStep as number
    const realTicks = customTickValues(xEffMin, xEffMax, a, s)
    for (const t of realTicks) {
      if (t >= xFold.from - 1e-9 && t <= xFold.from + xFold.gap + 1e-9) continue
      const f = xFold.fold(t)
      if (Number.isFinite(f)) { xBreakTickFolded.push(f); xBreakTickReal.push(t) }
    }
  }
  const useYBreakTicks = yFold.active && !yLog && yAnchor !== undefined && yStep !== undefined && yStep > 0
  let yBreakTickFolded: number[] = []
  let yBreakTickReal: number[] = []
  if (useYBreakTicks) {
    const a = yAnchor as number
    const s = yStep as number
    const realTicks = customTickValues(yEffMin, yEffMax, a, s)
    for (const t of realTicks) {
      if (t >= yFold.from - 1e-9 && t <= yFold.from + yFold.gap + 1e-9) continue
      const f = yFold.fold(t)
      if (Number.isFinite(f)) { yBreakTickFolded.push(f); yBreakTickReal.push(t) }
    }
  }
  // Left Y-axis effective range — mirrors onto the right Y axis in the default
  // (no right-series) four-axis box.
  const leftYMin = yAxisMin ?? yDataMin
  const leftYMax = yAxisMax ?? yDataMax

  // Grid geometry in pixel space. Reused for both the `grid` box and the
  // hand-drawn top frame line (the `graphic` block below) so the top edge is a
  // guaranteed-visible black line. We can't use a real top xAxis because
  // ECharts 5.x mis-places a right yAxis whenever 2 x-axes + 2 y-axes share a
  // grid (the right axis would jump onto the left). The right axis stays a real
  // yAxis (positions correctly in a 1-xAxis + 2-yAxis layout); the top edge is
  // drawn as an overlay instead of relying on the (often invisible) grid border.

  // Break markers — the conventional double-slash (//) drawn across an axis at
  // the fold boundary. X break → two slashes on the bottom axis; Y break → two
  // slashes on the left axis. Positioned in pixels from the folded extents.
  const breakMarks: any[] = []
  if (xFold.active && xFoldMax > xFoldMin) {
    // The two segments are separated by a small visible gap. `from` sits at the
    // LEFT edge of that gap, `to` at the RIGHT edge — so x=from and x=to are
    // clearly distinct pixels, not drawn on top of each other.
    const leftPx = gridLeft + ((xFold.from - xFoldMin) / (xFoldMax - xFoldMin)) * gridW
    const rightPx = gridLeft + ((xFold.from + xFold.gapValue - xFoldMin) / (xFoldMax - xFoldMin)) * gridW
    const midPx = (leftPx + rightPx) / 2
    const by = gridTop + gridH // bottom axis line
    for (const dx of [-3, 3]) {
      breakMarks.push({
        type: 'line',
        shape: { x1: midPx + dx - 4, y1: by + 5, x2: midPx + dx + 4, y2: by - 5 },
        style: { stroke: ax, lineWidth: 1.2 },
        silent: true, z: AXIS_MARK_Z,
      })
    }
    // `from` on the left segment, `to` on the right segment (the auto tick at
    // these two edges is suppressed by the axisLabel formatter).
    breakMarks.push({
      type: 'text',
      style: { text: fmtBreakLabel(xFold.from), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'right', textVerticalAlign: 'middle', x: leftPx - 4, y: by + 15 },
      silent: true, z: AXIS_MARK_Z,
    })
    breakMarks.push({
      type: 'text',
      style: { text: fmtBreakLabel(xFold.from + xFold.gap), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'left', textVerticalAlign: 'middle', x: rightPx + 4, y: by + 15 },
      silent: true, z: AXIS_MARK_Z,
    })
  }
  if (yFold.active && yFoldMax > yFoldMin) {
    const leftPy = gridTop + gridH - ((yFold.from - yFoldMin) / (yFoldMax - yFoldMin)) * gridH
    const rightPy = gridTop + gridH - ((yFold.from + yFold.gapValue - yFoldMin) / (yFoldMax - yFoldMin)) * gridH
    const midPy = (leftPy + rightPy) / 2
    const lx = gridLeft // left axis line
    for (const dy of [-3, 3]) {
      breakMarks.push({
        type: 'line',
        shape: { x1: lx - 5, y1: midPy + dy + 4, x2: lx + 5, y2: midPy + dy - 4 },
        style: { stroke: ax, lineWidth: 1.2 },
        silent: true, z: AXIS_MARK_Z,
      })
    }
    // `from` on the lower segment (below the break), `to` on the upper segment.
    breakMarks.push({
      type: 'text',
      style: { text: fmtBreakLabel(yFold.from), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'center', textVerticalAlign: 'middle', x: lx - 18, y: leftPy + 15 },
      silent: true, z: AXIS_MARK_Z,
    })
    breakMarks.push({
      type: 'text',
      style: { text: fmtBreakLabel(yFold.from + yFold.gap), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'center', textVerticalAlign: 'middle', x: lx - 18, y: rightPy - 15 },
      silent: true, z: AXIS_MARK_Z,
    })
  }

  // Custom tick marks + labels for the anchor+step grid. ECharts can't offset
  // its first tick to an arbitrary anchor, so we hide the native ticks (above)
  // and draw our own at exactly anchor + k·step, mapped with the same min/max
  // (xTickLo/Hi, yTickLo/Hi) that ECharts uses — so they line up with the data.
  const customTickGraphics: any[] = []
  if (useXCustomTicks && xTickHi > xTickLo) {
    const span = xTickHi - xTickLo
    for (const t of xTickVals) {
      const px = gridLeft + ((t - xTickLo) / span) * gridW
      // Full-height grid line aligned to the custom tick. ECharts' native
      // splitLine ignores axisTick when it's hidden and falls back to even
      // `splitNumber` divisions (which is why the old grid appeared to pass
      // through (0,0)) — so we draw the grid ourselves, matching the ticks.
      if (gx) customTickGraphics.push({
        type: 'line',
        shape: { x1: px, y1: gridTop, x2: px, y2: gridTop + gridH },
        style: { stroke: gd, lineWidth: 1 },
        silent: true, z: AXIS_MARK_Z,
      })
      customTickGraphics.push({
        type: 'line',
        shape: { x1: px, y1: gridTop + gridH, x2: px, y2: gridTop + gridH - 5 },
        style: { stroke: ax, lineWidth: 1 },
        silent: true, z: AXIS_MARK_Z,
      })
      customTickGraphics.push({
        type: 'text',
        style: { text: fmtBreakLabel(t), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'center', textVerticalAlign: 'top' },
        x: px, y: gridTop + gridH + 6,
        silent: true, z: AXIS_MARK_Z,
      })
    }
  }
  if (useYCustomTicks && yTickHi > yTickLo) {
    const span = yTickHi - yTickLo
    for (const t of yTickVals) {
      const py = gridTop + gridH - ((t - yTickLo) / span) * gridH
      // Full-width grid line aligned to the custom tick (see X-axis note above).
      if (gy) customTickGraphics.push({
        type: 'line',
        shape: { x1: gridLeft, y1: py, x2: gridLeft + gridW, y2: py },
        style: { stroke: gd, lineWidth: 1 },
        silent: true, z: AXIS_MARK_Z,
      })
      customTickGraphics.push({
        type: 'line',
        shape: { x1: gridLeft, y1: py, x2: gridLeft - 5, y2: py },
        style: { stroke: ax, lineWidth: 1 },
        silent: true, z: AXIS_MARK_Z,
      })
      customTickGraphics.push({
        type: 'text',
        style: { text: fmtBreakLabel(t), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'right', textVerticalAlign: 'middle' },
        x: gridLeft - 8, y: py,
        silent: true, z: AXIS_MARK_Z,
      })
    }
  }

  // Break-aware custom ticks: a break IS active together with an anchor+step
  // grid. Native ticks can't honour the anchor (ECharts starts every value axis
  // at `min`), so we fold the anchor-grid ticks into the break space and draw
  // them here — mapped with the FOLDED extents (xFoldMin/FoldMax, yFoldMin/
  // FoldMax) so they line up with the (also folded) data/series. Ticks inside
  // the collapsed gap were already excluded when xBreakTickFolded/yBreakTick-
  // Folded were built; the // break markers label the two gap boundaries.
  if (useXBreakTicks && xFoldMax > xFoldMin) {
    const span = xFoldMax - xFoldMin
    for (let i = 0; i < xBreakTickFolded.length; i++) {
      const f = xBreakTickFolded[i]
      const real = xBreakTickReal[i]
      const px = gridLeft + ((f - xFoldMin) / span) * gridW
      customTickGraphics.push({
        type: 'line',
        shape: { x1: px, y1: gridTop + gridH, x2: px, y2: gridTop + gridH - 5 },
        style: { stroke: ax, lineWidth: 1 },
        silent: true, z: AXIS_MARK_Z,
      })
      customTickGraphics.push({
        type: 'text',
        style: { text: fmtBreakLabel(real), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'center', textVerticalAlign: 'top' },
        x: px, y: gridTop + gridH + 6,
        silent: true, z: AXIS_MARK_Z,
      })
    }
  }
  if (useYBreakTicks && yFoldMax > yFoldMin) {
    const span = yFoldMax - yFoldMin
    for (let i = 0; i < yBreakTickFolded.length; i++) {
      const f = yBreakTickFolded[i]
      const real = yBreakTickReal[i]
      const py = gridTop + gridH - ((f - yFoldMin) / span) * gridH
      customTickGraphics.push({
        type: 'line',
        shape: { x1: gridLeft, y1: py, x2: gridLeft - 5, y2: py },
        style: { stroke: ax, lineWidth: 1 },
        silent: true, z: AXIS_MARK_Z,
      })
      customTickGraphics.push({
        type: 'text',
        style: { text: fmtBreakLabel(real), fill: ax, fontSize: axMarkFontSize(cfg), textAlign: 'right', textVerticalAlign: 'middle' },
        x: gridLeft - 8, y: py,
        silent: true, z: AXIS_MARK_Z,
      })
    }
  }

  const tb = await buildTitleBlock(cfg, titleFallback)

  // Bottom-centred data-note caption (数据说明 → figure caption). Rendered as
  // a graphic text element so it survives PNG / SVG / PDF export and sits
  // below the plot area. Empty caption → no element.
  const captionGraphics: any[] = (() => {
    const captionText = (cfg.caption ?? '').trim()
    if (!captionText) return []
    const plotW = Number.isFinite(cfg.plotWidth as number) ? (cfg.plotWidth as number) : 728
    const plotH = Number.isFinite(cfg.plotHeight as number) ? (cfg.plotHeight as number) : 600
    const maxW = Math.max(120, plotW - 40)
    const perLine = Math.max(16, Math.floor(maxW / 7))
    const lines = captionText
      .split('\n')
      .flatMap((ln) =>
        ln.length <= perLine ? [ln] : (ln.match(new RegExp(`.{1,${perLine}}`, 'g')) as string[]),
      )
    const lineH = 14
    const blockH = lines.length * lineH
    const top = Math.max(plotH - blockH - 6, 0)
    return [
      {
        type: 'text',
        left: 'center',
        top,
        z: 100,
        silent: true,
        style: {
          text: lines.join('\n'),
          fill: cfg.theme?.axisColor ?? '#000000',
          fontSize: axMarkFontSize(cfg),
          fontFamily: cfg.theme?.fontFamily ?? 'sans-serif',
          textAlign: 'center',
          textVerticalAlign: 'top',
        },
      },
    ]
  })()

  const option = {
    animation: false,
    backgroundColor: bg,
    textStyle: {
      fontFamily: ff,
      color: ax,
    },
    grid: {
      left: gridLeft,
      top: gridTop,
      width: gridW,
      height: gridH,
      backgroundColor: bg,
      borderColor: ax,
      borderWidth: 1,
    },
    title: tb.title,
    tooltip: { trigger: 'axis' },
    legend: {
      // Legend as an Outliner object (#1359): visibility = the old `legend`
      // flag AND the Outliner's per-layer `layerVis.legend` toggle (undefined
      // / true = visible, false = hidden).
      show: legend && cfg.layerVis?.legend !== false,
      // Auto placement (#1367): the legend defaults INSIDE the axes rectangle
      // (grid top-left corner) and its auto layout box is capped to the grid
      // size, so the entry list wraps instead of spilling past the axes.
      // Explicit legendLeft/legendTop (drag #1353 / panel input) always wins;
      // unset = auto — inside the grid, at the same spot after every rebuild.
      left: cfg.legendLeft ?? gridLeft,
      top: cfg.legendTop ?? gridTop,
      // 图例区尺寸 (#1359): legend.width/height are MAX width/height for the
      // layout box (the real box is content-sized) — width caps the
      // horizontal wrap width, height caps a vertical stack. Unset = auto,
      // capped to the grid rectangle so it can never leave the axes box.
      ...(cfg.legendW != null && cfg.legendW > 0 ? { width: cfg.legendW } : { width: gridW }),
      ...(cfg.legendH != null && cfg.legendH > 0 ? { height: cfg.legendH } : { height: gridH }),
      // Legend-click state replay (#1364): rebuilds would otherwise reset
      // every entry to "on". With the map, grayed entries stay gray across
      // re-renders — and for labelCols category entries the same map drives
      // the point filtering above (the proxies themselves carry no data).
      ...(cfg.legendSelected && Object.keys(cfg.legendSelected).length > 0
        ? { selected: cfg.legendSelected }
        : {}),
      // Legend icon box (#1352): ECharts stretches every icon to fill
      // itemWidth×itemHeight, so the old 18×10 flattened squares/circles into
      // wide blocks that did NOT match the chart's markers. Fixed SQUARE box
      // so the legend shapes always mirror the chart's markers.
      itemWidth: 14,
      itemHeight: 14,
      textStyle: { color: ax, fontSize: cfg.theme?.fontSize ?? 18 },
    },
    xAxis: [
      {
        triggerEvent: true,
        name: xLabel.trim() || (xColObj?.unit ? `${colTitleForAxis(xColObj)} (${xColObj.unit})` : colTitleForAxis(xColObj) ?? 'X'),
        type: (xLog ? 'log' : 'value') as 'value' | 'log',
        nameLocation: 'middle',
        nameGap: 32,
        nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
        // Vertical grid lines are owned by the bottom X axis. Keeping them here
        // (not on the Y axis) guarantees the grid shows even when a right Y axis
        // is active — previously horizontal grid vanished because the splitLine
        // lived on an axis that got splitLine:false for the dual-axis case.
        axisLine: { show: true, onZero: false, lineStyle: { color: ax, width: 1 } },
        axisTick: (useXCustomTicks || useXBreakTicks) ? { show: false } : { show: true, inside: true, lineStyle: { color: ax } },
        // When a custom (anchor+step) tick grid is active, native ticks/labels
        // are hidden and redrawn as graphic overlays at the anchor positions.
        // When broken, tick positions live in folded space → invert for labels.
        // When BOTH a break and an anchor+step grid are active, native ticks are
        // also hidden: the folded anchor grid is redrawn by customTickGraphics
        // below, while the // break markers label the gap boundaries.
        axisLabel: (useXCustomTicks || useXBreakTicks)
          ? { show: false }
          : xFold.active
          ? {
              color: ax, fontSize: (cfg.theme?.fontSize ?? 18),
              // The break leaves a small visible gap. Hide every tick that
              // falls inside the truncated interval (from, to) — both the two
              // edge ticks and any intermediate ticks generated by `interval`
              // when a step is set. The explicit `from`/`to` labels drawn as
              // graphic text flanking the // cover the gap boundaries.
              formatter: (v: number) => {
                const rv = xFold.unfold(v)
                if (rv > xFold.from + 1e-9 && rv < xFold.from + xFold.gap - 1e-9) return ''
                if (Math.abs(v - xFold.from) < 1e-9 || Math.abs(v - (xFold.from + xFold.gapValue)) < 1e-9) return ''
                return fmtBreakLabel(rv)
              },
            }
          : { color: ax, fontSize: (cfg.theme?.fontSize ?? 18) },
        splitLine: { show: gx && !useXCustomTicks, lineStyle: { color: gd, width: 1 } },
        ...(xFold.active
          ? { min: xFoldMin, max: xFoldMax }
          : useXCustomTicks
            ? { min: xTickLo, max: xTickHi }
            : {
                ...(Number.isFinite(xAxisMin) ? { min: xAxisMin } : {}),
                ...(Number.isFinite(xAxisMax) ? { max: xAxisMax } : {}),
                // Tick interval must be strictly positive; a negative step is
                // normalized to its absolute value, zero/undefined falls back to auto.
                ...(xInterval !== undefined && xInterval !== 0 ? { interval: Math.abs(xInterval) } : {}),
              }),
      },
    ],
    yAxis: [
      // Left Y axis
      {
        triggerEvent: true,
        ...axisBase,
        ...yAxisCommon,
        name: leftYName,
        position: 'left' as const,
        axisLine: { show: (axes?.left ?? true) as boolean, onZero: false, lineStyle: { color: ax, width: 1 } },
        axisTick: (useYCustomTicks || useYBreakTicks) ? { show: false } : { show: (axes?.left ?? true) as boolean, inside: true, lineStyle: { color: ax } },
        // Custom (anchor+step) tick grid: hide native ticks/labels, redraw via
        // graphic overlays. When broken, invert folded values for the labels.
        // Break + anchor+step: hide native, redraw folded anchor grid below.
        axisLabel: (useYCustomTicks || useYBreakTicks)
          ? { show: false }
          : yFold.active
          ? {
              color: ax, fontSize: (cfg.theme?.fontSize ?? 18),
              // Same gap-hiding rule as the X axis (see above).
              formatter: (v: number) => {
                const rv = yFold.unfold(v)
                if (rv > yFold.from + 1e-9 && rv < yFold.from + yFold.gap - 1e-9) return ''
                if (Math.abs(v - yFold.from) < 1e-9 || Math.abs(v - (yFold.from + yFold.gapValue)) < 1e-9) return ''
                return fmtBreakLabel(rv)
              },
            }
          : { color: ax, fontSize: (cfg.theme?.fontSize ?? 18) },
        splitLine: { show: gy && !useYCustomTicks, lineStyle: { color: gd, width: 1 } },
        ...(yFold.active
          ? { min: yFoldMin, max: yFoldMax }
          : useYCustomTicks
            ? { min: yTickLo, max: yTickHi }
            : {
                ...(Number.isFinite(yAxisMin) ? { min: yAxisMin } : {}),
                ...(Number.isFinite(yAxisMax) ? { max: yAxisMax } : {}),
                // Tick interval must be strictly positive; a negative step is
                // normalized to its absolute value, zero/undefined falls back to auto.
                ...(yInterval !== undefined && yInterval !== 0 ? { interval: Math.abs(yInterval) } : {}),
              }),
      },
      // Right Y axis — always rendered (four-axis box). Critical: this must
      // live in a 1-xAxis + 2-yAxis grid, because ECharts 5.x mis-places a
      // right y-axis whenever a second (top) xAxis also exists. With only one
      // xAxis, position:'right' is honoured correctly.
      //   - right series bound: use the INDEPENDENT right-Y package
      //     (buildIndependentRightYAxis) so its title / log / range / break /
      //     ticks are fully separate from the left axis;
      //   - default four-axis box (no right series): a plain black frame edge
      //     mirroring the left extent so the box lines up.
      ...(wantRightYAxis
        ? [hasRightAxis
            ? { ...rAxisPkg!.axisObj, triggerEvent: true }
            : {
                ...axisBase,
                ...yAxisCommon,
                name: '',
        triggerEvent: true,
        position: 'right' as const,
                axisLine: { show: true, onZero: false, lineStyle: { color: ax, width: 1 } },
                axisTick: { show: false },
                axisLabel: { show: false },
                splitLine: { show: false },
                ...(yFold.active
                  ? { min: yFoldMin, max: yFoldMax }
                  : { min: leftYMin, max: leftYMax }),
              }]
        : []),
    ],
    series,
    // Top frame line (plain black, no ticks) — overlay, see note on grid
    // geometry above. Mirrors the right-axis treatment (just a line). A real
    // top xAxis can't coexist with the real right yAxis (ECharts 2x+2y
    // mis-placement bug), so the top edge is drawn as a graphic overlay.
    graphic: [
      {
        type: 'rect',
        shape: { x: gridLeft, y: gridTop, width: gridW, height: 1 },
        style: { fill: ax },
        silent: true,
        z: 100,
      },
      ...breakMarks,
      ...(tb.graphic ? [tb.graphic] : []),
      ...customTickGraphics,
      ...(rAxisPkg ? rAxisPkg.breakMarks : []),
      ...(rAxisPkg ? rAxisPkg.customTickGraphics : []),
      ...(captionGraphics ?? []),
    ],
    // Two independent `inside` dataZoom components so the X and Y axes can be
    // zoomed to *different* percentage ranges. This is what makes the rubber-
    // band "magnifier" able to enlarge an arbitrary rectangular region instead
    // of forcing the same percentage onto both axes.
    //   - dataZoom id 'gv-x' drives the X axis only (xAxisIndex:[0]).
    //   - dataZoom id 'gv-y' drives every Y axis (left + right) and no X axis.
    // Both keep zoomOnMouseWheel / moveOnMouseMove so wheel-zoom and drag-pan
    // still work (each axis zooms toward the cursor in its own dimension).
    // Stable ids ('gv-x'/'gv-y') let GraphViewer read/persist the live ranges
    // by id. The rubber-band magnifier (in GraphViewer) captures the drag itself
    // via ZRender mouse events and converts the box corners with convertFromPixel
    // — it does NOT use the ECharts `brush` component, whose event payload shape
    // is version-unreliable. The inside dataZoom here is only for wheel-zoom /
    // drag-pan (and is temporarily disabled while the magnifier is active).
    dataZoom: (() => {
      const mkDz = (
        binding: { id?: string; xAxisIndex?: number[]; yAxisIndex?: number[] },
        s: number,
        e: number,
      ) => ({
        type: 'inside' as const,
        zoomOnMouseWheel: true,
        moveOnMouseMove: true,
        zoomSensitivity: 1.5,
        filterMode: 'none' as const,
        ...binding,
        start: s,
        end: e,
      })
      const yAxisCount = wantRightYAxis ? 2 : 1
      const yIdx = Array.from({ length: yAxisCount }, (_, i) => i)
      const legacy = cfg.dataZoom?.[0]
      const s = legacy?.start ?? 0
      const e = legacy?.end ?? 100
      return [
        mkDz({ id: 'gv-x', xAxisIndex: [0], yAxisIndex: [] }, s, e),
        mkDz({ id: 'gv-y', yAxisIndex: yIdx, xAxisIndex: [] }, s, e),
      ]
    })(),
  }
  return decorateLatexAxisNames(option, cfg)
}

/**
 * Build a radar chart ECharts option.
 *
 * Mapping: the X column supplies the radar indicators (one axis per X value, in
 * data order). Each selected Y column becomes one radar series whose values are
 * the Y readings aligned to the X indicators. This reuses the same X/Y selection
 * as every other 2D chart type, so the Plot Console's axis pickers drive it.
 */
export async function buildRadarOption(dataset: Dataset, cfg: PlotConfig): Promise<echarts.EChartsCoreOption> {
  const { xCol, yCols, chartType, title, xLabel, yLabel, legend, layerVis, seriesStyles, transparent } = cfg
  const xColObj = dataset.columns.find((c) => c.id === xCol)
  const xVals = (xColObj?.values ?? [])

  // Indicators keep the order they appear in the data; duplicate X values are
  // collapsed (radar can't have two axes with the same name).
  const indicators: { name: string; max: number }[] = []
  const xKeyToIdx: Record<string, number> = {}
  xVals.forEach((xv) => {
    const key = String(xv)
    if (xKeyToIdx[key] === undefined) {
      xKeyToIdx[key] = indicators.length
      indicators.push({ name: key, max: 0 })
    }
  })

  const seriesData: any[] = []
  let globalMax = -Infinity

  yCols.forEach((yId, order) => {
    const key = `s:${yId}`
    if (layerVis[key] === false) return
    const yCol = dataset.columns.find((c) => c.id === yId)
    if (!yCol) return
    const yVals = colNums(yCol.values)
    const st = seriesStyles?.[yId]
    const color = st?.color ?? activePalette(cfg)[order % activePalette(cfg).length]
    const seriesName = st?.name ?? colNameForAxis(yCol)
    const values: number[] = new Array(indicators.length).fill(0)
    for (let i = 0; i < xVals.length; i++) {
      const idx = xKeyToIdx[String(xVals[i])]
      const v = Number(yVals[i])
      if (idx === undefined || !Number.isFinite(v)) continue
      values[idx] = v
      if (v > globalMax) globalMax = v
    }
    seriesData.push({
      name: seriesName,
      value: values,
      lineStyle: { color, width: 2 },
      itemStyle: { color },
      areaStyle: { color, opacity: 0.15 },
      symbolSize: 5,
    })
  })

  const indMax = Number.isFinite(globalMax) ? globalMax * 1.1 || 1 : 1
  const radarMax: number = Number.isFinite(cfg.yMax) ? (cfg.yMax as number) : indMax
  indicators.forEach((ind) => (ind.max = radarMax))

  const tb = await buildTitleBlock(cfg, dataset.name)

  return {
    animation: false,
    backgroundColor: bgColor(cfg),
    textStyle: { fontFamily: fontFam(cfg), color: axColor(cfg) },
    ...tb,
    tooltip: { trigger: 'item' },
    legend: {
      show: legend,
      left: cfg.legendLeft ?? 100,
      top: cfg.legendTop ?? 20,
      textStyle: { color: axColor(cfg), fontSize: axMarkFontSize(cfg) },
    },
    radar: {
      center: ['50%', '54%'],
      radius: '66%',
      name: { textStyle: { color: axColor(cfg), fontSize: axMarkFontSize(cfg) } },
      axisLine: { lineStyle: { color: '#B0B0B0' } },
      splitLine: { lineStyle: { color: '#E0E0E0' } },
      splitArea: { show: true, areaStyle: { color: ['#FAFAFA', '#FFFFFF'] } },
      indicator: indicators,
    },
    series: [
      {
        type: 'radar',
        data: seriesData,
      },
    ],
    dataZoom: [{ type: 'inside', zoomOnMouseWheel: true, moveOnMouseMove: true, zoomSensitivity: 1.5 }],
  }
}

/**
 * Build a 3D ECharts option (echarts-gl) from a dataset + plot config.
 * Uses grid3D + xAxis3D/yAxis3D/zAxis3D with a scatter3d or surface series.
 */
export async function buildGraphOption3D(dataset: Dataset, cfg: PlotConfig): Promise<echarts.EChartsCoreOption> {
  const { xCol, yCols, zCol, chartType, title, showTitle, xLabel, yLabel, zLabel, legend, xMin, xMax, yMin, yMax, zMin, zMax, xLog, yLog, zLog, viewControl, plotLeft, plotTop, plotAreaW, plotAreaH, legendLeft, legendTop } = cfg
  const xColObj = dataset.columns.find((c) => c.id === xCol)
  const yColObj = dataset.columns.find((c) => c.id === yCols[0])
  const zColObj = dataset.columns.find((c) => c.id === zCol)
  const xVals = colNums(xColObj?.values ?? [])
  const yVals = colNums(yColObj?.values ?? [])
  const zVals = colNums(zColObj?.values ?? [])
  const yOff3d = cfg.seriesStyles?.[yCols[0]]?.yOffset ?? 0

  const data: [number, number, number][] = []
  for (let i = 0; i < xVals.length; i++) {
    if (
      Number.isFinite(xVals[i]) &&
      Number.isFinite(yVals[i]) &&
      Number.isFinite(zVals[i])
    ) {
      data.push([xVals[i], yVals[i] + yOff3d, zVals[i]])
    }
  }

  const isSurface = chartType === 'surface'
  const c3d = cfg.seriesStyles?.[yCols[0]]?.color ?? '#E60000'
  const series: any[] = [
    {
      type: isSurface ? 'surface' : 'scatter3D',
      data,
      name: colNameForAxis(yColObj) || 'Z',
      ...(isSurface
        ? {
            shading: 'lambert',
            itemStyle: { opacity: 0.9, color: c3d },
            wireframe: { show: true, lineStyle: { color: '#666', width: 1 } },
          }
        : {
            symbolSize: 20,
            itemStyle: { color: c3d, opacity: 1, borderColor: '#fff', borderWidth: 1 },
            emphasis: { itemStyle: { color: '#ff0000', shadowBlur: 10 } },
            label: { show: false },
          }),
    },
  ]

  const ax = axColor(cfg)
  const gd = gdColor(cfg)
  const ff = fontFam(cfg)
  const bg = bgColor(cfg)
  const axisCommon = {
    type: 'value' as const,
    nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
    axisLine: { lineStyle: { color: ax } },
    axisLabel: { color: ax, fontSize: axMarkFontSize(cfg) },
    splitLine: { lineStyle: { color: gd } },
  }

  const tb = await buildTitleBlock(cfg, dataset.name)
  const opt = {
    animation: false,
    backgroundColor: bg,
    textStyle: { fontFamily: ff, color: ax },
    ...tb,
    tooltip: {},
    legend: { show: legend, left: legendLeft ?? 100, top: legendTop ?? 8, textStyle: { color: ax, fontSize: axMarkFontSize(cfg) } },
    grid3D: {
      boxWidth: Math.round((plotAreaW ?? 450) * 0.35),
      boxDepth: Math.round((plotAreaW ?? 450) * 0.35),
      boxHeight: Math.round((plotAreaH ?? 320) * 0.45),
      left: plotLeft ?? 'center',
      top: plotTop ?? 44,
      bottom: 8,
      viewControl: (() => {
        const bx = Math.round((plotAreaW ?? 450) * 0.35)
        const bz = Math.round((plotAreaH ?? 320) * 0.45)
        const autoDist = Math.round(Math.max(bx, bz) * 1.6)
        return viewControl
          ? { projection: 'perspective' as const, distance: viewControl.distance || autoDist, alpha: viewControl.alpha ?? 25, beta: viewControl.beta ?? 40 }
          : { projection: 'perspective' as const, distance: autoDist, alpha: 25, beta: 40 }
      })(),
      axisLine: { lineStyle: { color: ax } },
      axisLabel: { textStyle: { color: ax } },
      axisPointer: { lineStyle: { color: ax } },
      splitLine: { lineStyle: { color: gd } },
      light: {
        main: { intensity: 1.2, shadow: true },
        ambient: { intensity: 0.4 },
      },
    },
    xAxis3D: { ...axisCommon, name: xLabel.trim() || colNameForAxis(xColObj) || 'X', ...(xLog ? { type: 'log' as const } : {}), ...(Number.isFinite(xMin) ? { min: xMin } : {}), ...(Number.isFinite(xMax) ? { max: xMax } : {}) },
    yAxis3D: { ...axisCommon, name: yLabel.trim() || yColObj?.name || 'Y', ...(yLog ? { type: 'log' as const } : {}), ...(Number.isFinite(yMin) ? { min: yMin } : {}), ...(Number.isFinite(yMax) ? { max: yMax } : {}) },
    zAxis3D: { ...axisCommon, name: (zLabel?.trim() || zColObj?.name || 'Z'), ...(zLog ? { type: 'log' as const } : {}), ...(Number.isFinite(zMin) ? { min: zMin } : {}), ...(Number.isFinite(zMax) ? { max: zMax } : {}) },
    series,
  }
  return opt as echarts.EChartsCoreOption
}

/* ------------------------------------------------------------------ */
/*  Boxplot: five-number summary grouped by a categorical X column.    */
/* ------------------------------------------------------------------ */

async function buildBoxOption(d: Dataset, cfg: PlotConfig): Promise<echarts.EChartsCoreOption> {
  const { xCol, yCols, title, xLabel, yLabel, grid, stat, layerVis } = cfg
  const xObj = d.columns.find((c) => c.id === xCol)
  const xVals = (xObj?.values ?? []).map(String)
  const showMean = stat?.showMean !== false
  const showOutliers = !!stat?.outliers
  const pal = activePalette(cfg)
  const ax = axColor(cfg)
  const gd = gdColor(cfg)
  const ff = fontFam(cfg)
  const bg = bgColor(cfg)

  const yDefs = yCols
    .map((id, order) => ({ col: d.columns.find((c) => c.id === id), order }))
    .filter((y): y is { col: Dataset['columns'][number]; order: number } => !!y.col)

  if (yDefs.length === 0) {
    return { title: { text: 'No valid Y column', left: 'center' } } as echarts.EChartsCoreOption
  }

  // Axis geometry + shared range/break/tick environment (mirrors the main
  // cartesian builder). X is a category axis → xIsValue:false. Y is value.
  const gridLeft = cfg.plotLeft ?? 64
  const gridTop = cfg.plotTop ?? 48
  const gridW = cfg.plotAreaW ?? 728 - gridLeft - 24
  const gridH = cfg.plotAreaH ?? 600 - gridTop - 56
  let yDataMin = Infinity
  let yDataMax = -Infinity
  for (const { col } of yDefs) {
    for (const v of col.values.map(Number)) {
      if (!Number.isFinite(v)) continue
      if (v < yDataMin) yDataMin = v
      if (v > yDataMax) yDataMax = v
    }
  }
  if (!Number.isFinite(yDataMin)) { yDataMin = 0; yDataMax = 1 }
  else if (yDataMin === yDataMax) { yDataMin -= 1; yDataMax += 1 }

  // Union of categories (first-seen order) across all Y columns. Computed
  // before `env` so it can be passed as X categories (for tick/break control).
  // Skip nullish/NaN/empty cells via `categoryKey` so default-row padding or
  // text-typed-into-number-col coercions don't show up as "NaN" categories.
  const catOrder: string[] = []
  const catSet = new Set<string>()
  const latexCats: string[] = []
  const rawXVals = xObj?.values ?? []
  for (const { col } of yDefs) {
    const yVals = col.values.map(Number)
    for (let i = 0; i < rawXVals.length; i++) {
      if (!Number.isFinite(yVals[i])) continue
      const k = categoryKey(rawXVals[i])
      if (k == null || catSet.has(k)) continue
      catSet.add(k); catOrder.push(k)
      if (xObj?.valuesIsLatex?.[i]) latexCats.push(k)
    }
  }
  if (catOrder.length === 0) {
    return { title: { text: 'No valid grouped data', left: 'center' } } as echarts.EChartsCoreOption
  }

  const env = buildAxisEnvironment(cfg, {
    gridLeft, gridTop, gridW, gridH,
    xDataMin: Infinity, xDataMax: Infinity,
    yDataMin, yDataMax,
    xIsValue: false, yIsValue: true,
    xCategories: catOrder,
    hasVisibleSeries: yDefs.some((y) => layerVis?.[`s:${y.col.id}`] !== false),
    ax, fontSize: cfg.theme?.fontSize ?? 18,
  })

  // Honor the Outliner's per-series visibility toggles (same keys as the
  // main cartesian builder). A hidden `s:<yId>` drops the box + its mean /
  // outlier sub-series so the eye toggle in the Outliner actually hides it.
  const visYDefs = yDefs.filter((y) => layerVis?.[`s:${y.col.id}`] !== false)
  const hiddenCats = new Set((env.xHiddenIdx ?? []).map((i) => catOrder[i]))

  const groupOf = (col: Dataset['columns'][number]) => {
    const yVals = col.values.map(Number)
    const g = new Map<string, number[]>()
    for (let i = 0; i < rawXVals.length; i++) {
      if (!Number.isFinite(yVals[i])) continue
      const k = categoryKey(rawXVals[i])
      if (k == null) continue
      if (!g.has(k)) g.set(k, [])
      g.get(k)!.push(yVals[i])
    }
    return g
  }

  const series: any[] = []
  for (const { col, order } of visYDefs) {
    const color = pal[order % pal.length]
    const groups = groupOf(col)
    const boxData: (number[] | null)[] = catOrder.map((cat) => {
      const g = groups.get(cat)
      const f = g ? fiveNum(g) : null
      return f ? [f.min, f.q1, f.median, f.q3, f.max].map((v) => env.yFold.fold(v)) : null
    })
    // X-axis break: hide the dropped categories (leave an empty gap + `//` marker).
    for (const i of env.xHiddenIdx ?? []) if (i < boxData.length) boxData[i] = null
    series.push({
      type: 'boxplot',
      name: colNameForAxis(col),
      data: boxData,
      itemStyle: { color: color + '33', borderColor: color, borderWidth: 1.5 },
      boxWidth: ['20%', '55%'],
    })
    if (showMean) {
      const meanData = catOrder
        .map((cat) => {
          const g = groups.get(cat)
          const f = g ? fiveNum(g) : null
          return f ? ([cat, env.yFold.fold(f.mean)] as [string, number]) : null
        })
        .filter((v): v is [string, number] => v !== null && !hiddenCats.has(v[0]))
      series.push({
        type: 'scatter',
        name: `${colDisplayName(col)} mean`,
        data: meanData,
        symbol: 'diamond',
        symbolSize: 9,
        itemStyle: { color },
        z: 10,
      })
    }
    if (showOutliers) {
      const outData: [string, number][] = []
      for (const cat of catOrder) {
        if (hiddenCats.has(cat)) continue
        const g = groups.get(cat)
        if (!g) continue
        const f = fiveNum(g)
        if (!f) continue
        const iqr = f.q3 - f.q1
        const lo = f.q1 - 1.5 * iqr
        const hi = f.q3 + 1.5 * iqr
        for (const v of g) if (v < lo || v > hi) outData.push([cat, env.yFold.fold(v)])
      }
      if (outData.length) {
        series.push({
          type: 'scatter',
          name: `${colDisplayName(col)} outliers`,
          data: outData,
          symbol: 'circle',
          symbolSize: 5,
          itemStyle: { color },
          z: 9,
        })
      }
    }
  }

  const tb = await buildTitleBlock(cfg, d.name)
  return {
    animation: false,
    backgroundColor: bg,
    grid: { left: gridLeft, top: gridTop, width: gridW, height: gridH, backgroundColor: bg, borderColor: ax, borderWidth: 1 },
    ...tb,
    graphic: [...edgeFrameGraphics(gridLeft, gridTop, gridW, gridH, ax), ...(tb.graphic ? [tb.graphic] : []), ...env.graphics],
    tooltip: { trigger: 'item' },
    xAxis: {
      ...env.xAxis,
      type: 'category',
      data: catOrder,
      name: xLabel.trim() || colNameForAxis(xObj) || 'Category',
      nameLocation: 'middle',
      nameGap: 32,
      nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
      axisLabel: { color: ax, fontSize: (cfg.theme?.fontSize ?? 18), rotate: catOrder.length > 8 ? 45 : 0, ...(env.xAxis.axisLabel || {}) },
      axisLine: { lineStyle: { color: ax } },
      splitLine: { show: cfg.gridX ?? grid, lineStyle: { color: gd }, ...(env.xAxis.splitLine || {}) },
      axisTick: { show: true, inside: true, lineStyle: { color: ax }, ...(env.xAxis.axisTick || {}) },
      _latexCats: latexCats,
    },
    yAxis: {
      type: (cfg.yLog ? 'log' : 'value'),
      name: yLabel.trim() || yDefs[0].col.name || 'Value',
      nameLocation: 'middle', nameGap: 42, nameRotate: 90,
      nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
      axisLabel: { color: ax, fontSize: (cfg.theme?.fontSize ?? 18) },
      axisLine: { lineStyle: { color: ax } },
      axisTick: { show: true, inside: true, lineStyle: { color: ax }, ...(env.yAxis.axisTick || {}) },
      splitLine: { show: cfg.gridY ?? grid, lineStyle: { color: gd } },
      ...env.yAxis,
    },
    series,
  } as echarts.EChartsCoreOption
}

/* ------------------------------------------------------------------ */
/*  Heatmap: X × Y category grid, Z = colour intensity.                */
/* ------------------------------------------------------------------ */

async function buildHeatmapOption(d: Dataset, cfg: PlotConfig): Promise<echarts.EChartsCoreOption> {
  const { xCol, yCols, zCol, title, xLabel, yLabel } = cfg
  const ax = axColor(cfg)
  const bg = bgColor(cfg)
  const xObj = d.columns.find((c) => c.id === xCol)
  const yObj = d.columns.find((c) => c.id === yCols[0])
  const zObj = d.columns.find((c) => c.id === zCol)
  if (!zObj) {
    return { title: { text: 'Heatmap requires a Z (value) column', left: 'center' } } as echarts.EChartsCoreOption
  }

  const xVals = (xObj?.values ?? []).map(String)
  const yVals = (yObj?.values ?? []).map(String)
  const zVals = zObj.values.map(Number)

  const xCats = categoryKeys(xObj?.values ?? [])
  const yCats = categoryKeys(yObj?.values ?? [])
  const xi = new Map(xCats.map((v, i) => [v, i]))
  const yi = new Map(yCats.map((v, i) => [v, i]))

  const data: [number, number, number][] = []
  const xRaw = xObj?.values ?? []
  const yRaw = yObj?.values ?? []
  for (let i = 0; i < xRaw.length; i++) {
    const xk = categoryKey(xRaw[i])
    const yk = categoryKey(yRaw[i])
    const xx = xk == null ? undefined : xi.get(xk)
    const yy = yk == null ? undefined : yi.get(yk)
    const zz = zVals[i]
    if (xx !== undefined && yy !== undefined && Number.isFinite(zz)) {
      data.push([xx, yy, zz])
    }
  }

  const zAll = data.map((d) => d[2])
  const zMin = zAll.length > 0 ? Math.min(...zAll) : 0
  const zMax = zAll.length > 0 ? Math.max(...zAll) : 1

  const tb = await buildTitleBlock(cfg, d.name)
  return {
    animation: false,
    backgroundColor: bg,
    grid: { left: 80, right: 24, top: 48, bottom: 72, backgroundColor: bg, borderColor: ax, borderWidth: 1 },
    ...tb,
    tooltip: { position: 'top' },
    xAxis: {
      type: 'category',
      data: xCats,
      name: xLabel.trim() || colNameForAxis(xObj) || 'X',
      nameLocation: 'middle',
      nameGap: 32,
      nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
      axisLabel: { color: ax, fontSize: (cfg.theme?.fontSize ?? 18), rotate: xCats.length > 8 ? 45 : 0 },
      splitArea: { show: true, areaStyle: { color: [bg, bg] } },
    },
    yAxis: {
      type: 'category',
      data: yCats,
      name: yLabel.trim() || yObj?.name || 'Y',
      nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
      axisLabel: { color: ax, fontSize: (cfg.theme?.fontSize ?? 18) },
      splitArea: { show: true, areaStyle: { color: [bg, bg] } },
    },
    visualMap: {
      min: zMin,
      max: zMax,
      calculable: true,
      orient: 'horizontal',
      left: 'center',
      bottom: 8,
      inRange: { color: ['#3b82f6', '#fde047', '#E60000'] },
      textStyle: { color: ax, fontSize: axMarkFontSize(cfg) },
    },
    series: [{
      type: 'heatmap',
      name: colNameForAxis(zObj),
      data,
      label: { show: data.length <= 100, color: '#222', fontSize: 10 },
      emphasis: { itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0,0,0,0.5)' } },
    }],
  } as echarts.EChartsCoreOption
}

/* ------------------------------------------------------------------ */
/*  Pie / donut chart                                                  */
/* ------------------------------------------------------------------ */

async function buildPieOption(d: Dataset, cfg: PlotConfig): Promise<echarts.EChartsCoreOption> {
  const { xCol, yCols, title, legend } = cfg
  const ax = axColor(cfg)
  const bg = bgColor(cfg)
  const pal = activePalette(cfg)
  const xObj = d.columns.find((c) => c.id === xCol)
  const yObj = d.columns.find((c) => c.id === yCols[0])
  if (!yObj) {
    return { title: { text: 'No valid data column', left: 'center' } } as echarts.EChartsCoreOption
  }

  const names = (xObj?.values ?? []).map(String)
  const vals = yObj.values.map(Number)
  const data: { name: string; value: number }[] = []
  const rawX = xObj?.values ?? []
  for (let i = 0; i < rawX.length; i++) {
    if (!Number.isFinite(vals[i])) continue
    const k = categoryKey(rawX[i])
    if (k == null) continue
    data.push({ name: k, value: vals[i] })
  }

  const tb = await buildTitleBlock(cfg, d.name)
  return {
    animation: false,
    backgroundColor: bg,
    color: pal,
    ...tb,
    tooltip: { trigger: 'item' as const },
    legend: {
      show: legend,
      orient: 'vertical' as const,
      left: 8,
      top: 44,
      textStyle: { color: ax, fontSize: axMarkFontSize(cfg) },
    },
    series: [
      {
        type: 'pie' as const,
        radius: ['20%', '60%'],
        center: ['55%', '58%'],
        data,
        label: { formatter: '{b}: {d}%', color: ax, fontSize: axMarkFontSize(cfg) },
        emphasis: {
          itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0,0,0,0.3)' },
        },
      },
    ],
  } as echarts.EChartsCoreOption
}

/* ------------------------------------------------------------------ */
/*  Funnel                                                             */
/* ------------------------------------------------------------------ */

async function buildFunnelOption(d: Dataset, cfg: PlotConfig): Promise<echarts.EChartsCoreOption> {
  const { xCol, yCols, title, legend } = cfg
  const xObj = d.columns.find((c) => c.id === xCol)
  const yObj = d.columns.find((c) => c.id === yCols[0])
  if (!yObj) {
    return { title: { text: 'No valid data column', left: 'center' } } as echarts.EChartsCoreOption
  }

  const names = (xObj?.values ?? []).map(String)
  const vals = yObj.values.map(Number)
  const data: { name: string; value: number }[] = []
  const rawX = xObj?.values ?? []
  for (let i = 0; i < rawX.length; i++) {
    if (!Number.isFinite(vals[i])) continue
    const k = categoryKey(rawX[i])
    if (k == null) continue
    data.push({ name: k, value: vals[i] })
  }

  const tb = await buildTitleBlock(cfg, d.name)
  return {
    animation: false,
    backgroundColor: bgColor(cfg),
    ...tb,
    tooltip: { trigger: 'item' as const },
    legend: {
      show: legend,
      top: 44,
      textStyle: { color: axColor(cfg), fontSize: axMarkFontSize(cfg) },
    },
    series: [
      {
        type: 'funnel' as const,
        left: '10%',
        right: '10%',
        top: 60,
        bottom: 40,
        width: '70%',
        data: data.sort((a, b) => b.value - a.value),
        label: { formatter: '{b}', color: axColor(cfg), fontSize: axMarkFontSize(cfg) },
        itemStyle: { borderColor: '#fff', borderWidth: 1 },
        emphasis: { itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0,0,0,0.3)' } },
      },
    ],
  } as echarts.EChartsCoreOption
}

/* ------------------------------------------------------------------ */
/*  Bubble (scatter with variable symbol size from a third column)      */
/* ------------------------------------------------------------------ */

async function buildBubbleOption(d: Dataset, cfg: PlotConfig): Promise<echarts.EChartsCoreOption> {
  const { xCol, yCols, title, xLabel, yLabel, legend, grid, layerVis } = cfg
  const xObj = d.columns.find((c) => c.id === xCol)
  const yObj = d.columns.find((c) => c.id === yCols[0])
  const sObj = yCols.length > 1 ? d.columns.find((c) => c.id === yCols[1]) : undefined

  const xVals = (xObj?.values ?? []).map(Number)
  const yVals = (yObj?.values ?? []).map(Number)
  const sVals = (sObj?.values ?? []).map(Number)

  // Honor the Outliner eye toggle for the primary Y series. The bubble is a
  // single scatter series driven by yCols[0]; hiding `s:<yCols[0]>` hides it.
  const bubbleHidden = layerVis?.[`s:${yCols[0]}`] === false

  const triples: [number, number, number][] = []
  for (let i = 0; i < xVals.length; i++) {
    if (Number.isFinite(xVals[i]) && Number.isFinite(yVals[i])) {
      const sz = sObj && Number.isFinite(sVals[i]) ? sVals[i] : 10
      triples.push([xVals[i], yVals[i], sz])
    }
  }

  // Scale the bubble sizes so they remain readable.
  const allSizes = triples.map((t) => t[2])
  const minS = allSizes.length > 0 ? Math.min(...allSizes) : 1
  const maxS = allSizes.length > 0 ? Math.max(...allSizes) : 1
  const range = maxS - minS || 1

  const tb = await buildTitleBlock(cfg, d.name)
  const ax = axColor(cfg)
  const gd = gdColor(cfg)
  const bg = bgColor(cfg)
  const gridLeft = cfg.plotLeft ?? 64
  const gridTop = cfg.plotTop ?? 48
  const gridW = cfg.plotAreaW ?? 728 - gridLeft - 24
  const gridH = cfg.plotAreaH ?? 600 - gridTop - 56
  // Axis range/break/tick environment (mirrors the main cartesian builder).
  // Both X and Y are value axes.
  let bxMin = Infinity, bxMax = -Infinity, byMin = Infinity, byMax = -Infinity
  for (const v of xVals) { if (Number.isFinite(v)) { if (v < bxMin) bxMin = v; if (v > bxMax) bxMax = v } }
  for (const v of yVals) { if (Number.isFinite(v)) { if (v < byMin) byMin = v; if (v > byMax) byMax = v } }
  if (!Number.isFinite(bxMin)) { bxMin = 0; bxMax = 1 } else if (bxMin === bxMax) { bxMin -= 1; bxMax += 1 }
  if (!Number.isFinite(byMin)) { byMin = 0; byMax = 1 } else if (byMin === byMax) { byMin -= 1; byMax += 1 }
  const env = buildAxisEnvironment(cfg, {
    gridLeft, gridTop, gridW, gridH,
    xDataMin: bxMin, xDataMax: bxMax, yDataMin: byMin, yDataMax: byMax,
    xIsValue: true, yIsValue: true,
    hasVisibleSeries: !bubbleHidden,
    ax, fontSize: cfg.theme?.fontSize ?? 18,
  })
  const triplesFolded = triples.map(([x, y, s]) => [env.xFold.fold(x), env.yFold.fold(y), s] as [number, number, number])
  return {
    animation: false,
    backgroundColor: bg,
    grid: { left: gridLeft, top: gridTop, width: gridW, height: gridH, backgroundColor: bg, borderColor: ax, borderWidth: 1 },
    ...tb,
    graphic: [...edgeFrameGraphics(gridLeft, gridTop, gridW, gridH, ax), ...(tb.graphic ? [tb.graphic] : []), ...env.graphics],
    tooltip: {
      trigger: 'item',
      formatter: (p: any) => {
        const val = p.data as [number, number, number]
        return `${xObj?.name ?? 'X'}: ${val[0]}<br/>${yObj?.name ?? 'Y'}: ${val[1]}<br/>${sObj?.name ?? 'Size'}: ${val[2]}`
      },
    },
    legend: {
      show: legend,
      top: 44,
      right: 12,
      textStyle: { color: ax, fontSize: axMarkFontSize(cfg) },
    },
    xAxis: {
      type: 'value',
      name: xLabel.trim() || colNameForAxis(xObj) || 'X',
      nameLocation: 'middle', nameGap: 32,
      axisLabel: { color: ax, fontSize: axMarkFontSize(cfg) },
      axisLine: { lineStyle: { color: ax } },
      axisTick: { show: true, inside: true, lineStyle: { color: ax }, ...(env.xAxis.axisTick || {}) },
      splitLine: { show: grid, lineStyle: { color: gd } },
      ...env.xAxis,
    },
    yAxis: {
      type: 'value',
      name: yLabel.trim() || yObj?.name || 'Y',
      nameLocation: 'middle', nameGap: 42, nameRotate: 90,
      axisLabel: { color: ax, fontSize: axMarkFontSize(cfg) },
      axisLine: { lineStyle: { color: ax } },
      axisTick: { show: true, inside: true, lineStyle: { color: ax }, ...(env.yAxis.axisTick || {}) },
      splitLine: { show: grid, lineStyle: { color: gd } },
      ...env.yAxis,
    },
    series: bubbleHidden
      ? []
      : [
        {
          type: 'scatter',
          name: yObj?.name ?? 'Y',
          data: triplesFolded,
          symbolSize: (val: number[]) => 4 + 36 * ((val[2] - minS) / range),
          itemStyle: { color: '#E60000', opacity: 0.7 },
          emphasis: { itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0,0,0,0.5)', opacity: 1 } },
        },
      ],
  } as echarts.EChartsCoreOption
}

/* ------------------------------------------------------------------ */
/*  Histogram (Sturges' rule for bin count, Y column auto-binned)      */
/* ------------------------------------------------------------------ */

async function buildHistogramOption(d: Dataset, cfg: PlotConfig): Promise<echarts.EChartsCoreOption> {
  const { yCols, title, xLabel, yLabel, grid, stat, layerVis } = cfg
  const yObj = d.columns.find((c) => c.id === yCols[0])
  if (!yObj) {
    return { title: { text: 'No valid data column', left: 'center' } } as echarts.EChartsCoreOption
  }

  const vals = yObj.values.map(Number).filter((v) => Number.isFinite(v))
  if (vals.length < 2) {
    return { title: { text: 'Insufficient data (need ≥2 points)', left: 'center' } } as echarts.EChartsCoreOption
  }

  const method = stat?.binMethod ?? 'sturges'
  const { centers, counts, binWidth, n } = binData(vals, stat?.bins, method)
  const ds = describe(vals)
  const norm = stat?.norm !== false && Number.isFinite(ds.sd) && ds.sd > 0

  // Honor the Outliner eye toggle: the histogram is a single series driven by
  // yCols[0]; hiding `s:<yCols[0]>` drops the bars (and the normal-fit overlay).
  const histHidden = layerVis?.[`s:${yCols[0]}`] === false
  // Axis geometry + range/break/tick environment. MUST precede the series loop
  // so the bar / normal-fit coordinates can be folded. X = bin centers, Y = freq.
  const gridLeft = cfg.plotLeft ?? 64
  const gridTop = cfg.plotTop ?? 48
  const gridW = cfg.plotAreaW ?? 728 - gridLeft - 24
  const gridH = cfg.plotAreaH ?? 600 - gridTop - 56
  const axH = axColor(cfg)
  let hxMin = Infinity, hxMax = -Infinity, hyMin = Infinity, hyMax = -Infinity
  for (const c of centers) { if (Number.isFinite(c)) { if (c < hxMin) hxMin = c; if (c > hxMax) hxMax = c } }
  for (const ct of counts) { if (Number.isFinite(ct)) { if (ct < hyMin) hyMin = ct; if (ct > hyMax) hyMax = ct } }
  if (norm) {
    for (const c of centers) {
      const p = normalPdf(c, ds.mean, ds.sd) * n * binWidth
      if (Number.isFinite(p)) { if (p < hyMin) hyMin = p; if (p > hyMax) hyMax = p }
    }
  }
  if (!Number.isFinite(hxMin)) { hxMin = 0; hxMax = 1 } else if (hxMin === hxMax) { hxMin -= 1; hxMax += 1 }
  if (!Number.isFinite(hyMin)) { hyMin = 0; hyMax = 1 } else if (hyMin === hyMax) { hyMin -= 1; hyMax += 1 }
  const env = buildAxisEnvironment(cfg, {
    gridLeft, gridTop, gridW, gridH,
    xDataMin: hxMin, xDataMax: hxMax, yDataMin: hyMin, yDataMax: hyMax,
    xIsValue: true, yIsValue: true,
    hasVisibleSeries: !histHidden,
    ax: axH, fontSize: cfg.theme?.fontSize ?? 18,
  })
  const series: any[] = []
  if (!histHidden) {
    series.push({
      type: 'bar',
      name: yObj.name,
      data: centers.map((c, i) => [env.xFold.fold(c), env.yFold.fold(counts[i])] as [number, number]),
      barMaxWidth: '90%',
      itemStyle: { color: '#3b82f6' },
    })
    if (norm) {
      series.push({
        type: 'line',
        name: 'Normal fit',
        data: centers.map((c) => [env.xFold.fold(c), env.yFold.fold(normalPdf(c, ds.mean, ds.sd) * n * binWidth)] as [number, number]),
        smooth: true,
        showSymbol: false,
        lineStyle: { color: '#E60000', width: 2 },
        itemStyle: { color: '#E60000' },
        z: 5,
      })
    }
  }

  const statLine = `n=${ds.n}, μ=${ds.mean.toFixed(3)}, σ=${ds.sd.toFixed(3)}`

  const tb = await buildTitleBlock(cfg, `Histogram: ${yObj.name}`)
  tb.title.subtext = statLine
  tb.title.subtextStyle = { color: axH, fontSize: axMarkFontSize(cfg) }
  return {
    animation: false,
    backgroundColor: bgColor(cfg),
    grid: { left: gridLeft, top: gridTop, width: gridW, height: gridH, backgroundColor: bgColor(cfg), borderColor: axH, borderWidth: 1 },
    ...tb,
    graphic: [...edgeFrameGraphics(gridLeft, gridTop, gridW, gridH, axH), ...(tb.graphic ? [tb.graphic] : []), ...env.graphics],
    tooltip: { trigger: 'axis' },
    xAxis: {
      type: 'value',
      name: xLabel.trim() || colNameForAxis(yObj) || 'Value',
      nameLocation: 'middle',
      nameGap: 32,
      nameTextStyle: { color: axH, fontSize: axTitleSize(cfg) },
      axisLabel: { color: axH, fontSize: axMarkFontSize(cfg) },
      axisLine: { lineStyle: { color: axH } },
      axisTick: { show: true, inside: true, lineStyle: { color: axH }, ...(env.xAxis.axisTick || {}) },
      splitLine: { show: grid, lineStyle: { color: gdColor(cfg) } },
      ...env.xAxis,
    },
    yAxis: {
      type: 'value',
      name: yLabel.trim() || 'Frequency',
      nameLocation: 'middle', nameGap: 42, nameRotate: 90,
      nameTextStyle: { color: axH, fontSize: axTitleSize(cfg) },
      axisLabel: { color: axH, fontSize: axMarkFontSize(cfg) },
      axisLine: { lineStyle: { color: axH } },
      axisTick: { show: true, inside: true, lineStyle: { color: axH }, ...(env.yAxis.axisTick || {}) },
      splitLine: { show: grid, lineStyle: { color: gdColor(cfg) } },
      ...env.yAxis,
    },
    series,
  } as echarts.EChartsCoreOption
}

/* ------------------------------------------------------------------ */
/*  GROUPED bar (柱状图·分组): X = a category column; the selected Y     */
/*  columns are CLUSTERED by their column TITLE (`col.name`) and         */
/*  STACKED inside a cluster. Example sheet (3 header bands):            */
/*                                                                      */
/*    catalyst | overoxidation | std | C2   | std | C2   | std           */
/*             | mmol g-1 h-1  |     |      |     |      |              */
/*             | CO2           |     | C2H6 |     | C2H4 |              */
/*                                                                      */
/*  → per catalyst two side-by-side columns: cluster `overoxidation`     */
/*    (one segment, CO2) and cluster `C2` (two stacked segments, C2H6 +  */
/*    C2H4). The segment legend uses the column LABEL, so the stack      */
/*    reads C2H6 / C2H4 while the cluster identity comes from the title. */
/*                                                                      */
/*  Error bars come ONLY from the EXPLICIT per-series error mapping      */
/*  (`cfg.errorCols[yColId] → stdColId`, bound in the DataViewer /       */
/*  GraphViewer per-Y "error" dropdown) — never from a repeat-based      */
/*  aggregation (that is what `bar-cat` does). For a stacked cluster the */
/*  cap is drawn at the segment's CUMULATIVE top (its visible top edge), */
/*  the standard convention for stacked bars with per-component σ.       */
/*                                                                      */
/*  A Y column put on the RIGHT axis is not a bar: it renders as a       */
/*  point-line overlay on a secondary value axis with its own error      */
/*  bars. Leaving every column on the left axis therefore yields pure    */
/*  grouped / stacked columns (the default).                             */
/*                                                                      */
/*  Log X is meaningless on an ordinal cluster axis and is ignored here. */
/* ------------------------------------------------------------------ */

async function buildGroupedBarOption(d: Dataset, cfg: PlotConfig): Promise<echarts.EChartsCoreOption> {
  const { xCol, yCols, xLabel, yLabel, grid, layerVis, xMin, xMax, yAxisSide, errorCols, seriesStyles } = cfg
  const xObj = d.columns.find((c) => c.id === xCol)
  const pal = activePalette(cfg)
  const ax = axColor(cfg)
  const gd = gdColor(cfg)
  const ff = fontFam(cfg)
  const bg = bgColor(cfg)

  type YDef = { col: Dataset['columns'][number]; order: number }
  const yDefs: YDef[] = yCols
    .map((id, order) => ({ col: d.columns.find((c) => c.id === id), order }))
    .filter((y): y is YDef => !!y.col)

  if (yDefs.length === 0) {
    return { title: { text: 'No valid Y column', left: 'center' } } as echarts.EChartsCoreOption
  }

  // ── Categories (first-seen order) + the source rows backing each one ──
  const rawXVals = xObj?.values ?? []
  const rowsByCat = new Map<string, number[]>()
  for (let i = 0; i < rawXVals.length; i++) {
    const k = categoryKey(rawXVals[i])
    if (k == null) continue
    if (!rowsByCat.has(k)) rowsByCat.set(k, [])
    rowsByCat.get(k)!.push(i)
  }
  const catOrder: string[] = []
  const catSet = new Set<string>()
  const latexCats: string[] = []
  for (const { col } of yDefs) {
    const yVals = col.values.map(Number)
    for (let i = 0; i < rawXVals.length; i++) {
      if (!Number.isFinite(yVals[i])) continue
      const k = categoryKey(rawXVals[i])
      if (k == null || catSet.has(k)) continue
      catSet.add(k); catOrder.push(k)
      if (xObj?.valuesIsLatex?.[i]) latexCats.push(k)
    }
  }
  if (catOrder.length === 0) {
    return { title: { text: 'No valid grouped data', left: 'center' } } as echarts.EChartsCoreOption
  }
  const nCat = catOrder.length

  /** Value of `col` for one category. A tidy sheet has exactly one row per
   *  category → this is the raw cell (lossless); a repeated category collapses
   *  to its mean so the cluster still renders a single representative column. */
  const meanAt = (col: Dataset['columns'][number] | undefined, rows: number[] | undefined): number | null => {
    if (!col || !rows) return null
    let s = 0
    let n = 0
    for (const i of rows) {
      const v = Number(col.values[i])
      if (Number.isFinite(v)) { s += v; n++ }
    }
    return n > 0 ? s / n : null
  }
  const errColOf = (colId: string) => {
    const eid = errorCols?.[colId]
    return eid ? d.columns.find((c) => c.id === eid) : undefined
  }

  // ── Split the visible series by their EFFECTIVE type ──
  // Each series falls back to a bar (the grouped-bar default) unless the
  // per-series `chartType` override — set in Properties → Series Appearance —
  // picks a different in-axis type. A line-family override (line / scatter /
  // scatter-line / step / area / errorbar) turns the series into a point-line
  // overlay instead of a bar, so the user can e.g. drop a trend line onto a
  // grouped bar chart from the properties panel. Bar-family overrides (bar /
  // stacked-bar) keep the clustered-bar rendering.
  const visYDefs = yDefs.filter((y) => layerVis?.[`s:${y.col.id}`] !== false)
  const isBarSeries = (id: string) => {
    const t = effectiveSeriesType(seriesStyles, id)
    return t === 'bar' || t === 'stacked-bar'
  }
  const barDefs = visYDefs.filter((y) => isBarSeries(y.col.id))
  const lineDefs = visYDefs.filter((y) => !isBarSeries(y.col.id))
  const horizontal = !!cfg.bar?.horizontal
  // A real secondary axis only when BOTH kinds are present. If every column
  // sits on the right axis there would be nothing on the primary axis, so the
  // lines are promoted to the left axis instead of rendering an empty plot.
  // Horizontal bars + dual axis is not a meaningful layout → single axis.
  const useRightAxis = !horizontal && barDefs.length > 0 && lineDefs.length > 0
  const lineAxisIdx = useRightAxis ? 1 : 0
  // Independent right-axis data extents (the line-family overlay columns).
  let rDataMin = Infinity
  let rDataMax = -Infinity
  if (useRightAxis) {
    for (const { col } of lineDefs) {
      for (const cat of catOrder) {
        const v = meanAt(col, rowsByCat.get(cat))
        if (v == null || !Number.isFinite(v)) continue
        if (v < rDataMin) rDataMin = v
        if (v > rDataMax) rDataMax = v
      }
    }
  }
  if (!Number.isFinite(rDataMin)) { rDataMin = 0; rDataMax = 1 }
  else if (rDataMin === rDataMax) { rDataMin -= 1; rDataMax += 1 }

  // ── Cluster the bar columns by TITLE (`col.name`) ──
  type Member = { col: Dataset['columns'][number]; order: number; err?: Dataset['columns'][number] }
  type Cluster = { key: string; members: Member[] }
  const clusters: Cluster[] = []
  const clusterIdx = new Map<string, number>()
  for (const { col, order } of barDefs) {
    // Untitled columns must not all collapse into one cluster → fall back to
    // a per-column key so each still gets its own slot.
    const key = (col.name ?? '').trim() || `#${col.id}`
    let ci = clusterIdx.get(key)
    if (ci === undefined) {
      ci = clusters.length
      clusterIdx.set(key, ci)
      clusters.push({ key, members: [] })
    }
    clusters[ci].members.push({ col, order, err: errColOf(col.id) })
  }

  // Per-cluster value + cumulative-top matrices, indexed [member][category].
  // `tops` is what the stacked segments actually reach on screen and therefore
  // where each segment's error cap belongs. Each member's `yOffset` (系列外观 →
  // 纵坐标偏移) shifts its plotted values, so it is folded in HERE — the bars,
  // the cumulative stack tops and the error-bar anchors all move together.
  const clusterVals: (number | null)[][][] = []
  const clusterTops: (number | null)[][][] = []
  for (const cl of clusters) {
    const vals = cl.members.map((m) => {
      const off = seriesStyles?.[m.col.id]?.yOffset ?? 0
      return catOrder.map((cat) => {
        const v = meanAt(m.col, rowsByCat.get(cat))
        return v == null ? null : v + off
      })
    })
    const tops = cl.members.map(() => new Array<number | null>(nCat).fill(null))
    for (let ci = 0; ci < nCat; ci++) {
      let run = 0
      for (let mi = 0; mi < cl.members.length; mi++) {
        const v = vals[mi][ci]
        if (v == null) continue // a blank segment contributes nothing to the stack
        run += v
        tops[mi][ci] = run
      }
    }
    clusterVals.push(vals)
    clusterTops.push(tops)
  }

  // ── Geometry ──
  const gridLeft = cfg.plotLeft ?? 64
  const gridTop = cfg.plotTop ?? 48
  const rightMargin = useRightAxis ? 60 : 24
  const gridW = cfg.plotAreaW ?? (728 - gridLeft - rightMargin)
  const gridH = cfg.plotAreaH ?? (600 - gridTop - 56)

  // Primary-axis extent: STACK TOTALS (not individual cells) plus the error
  // caps, so tick anchoring / breaks see the real drawn extent.
  let yDataMin = Infinity
  let yDataMax = -Infinity
  const bump = (v: number | null | undefined) => {
    if (v == null || !Number.isFinite(v)) return
    if (v < yDataMin) yDataMin = v
    if (v > yDataMax) yDataMax = v
  }
  for (let g = 0; g < clusters.length; g++) {
    const cl = clusters[g]
    for (let ci = 0; ci < nCat; ci++) {
      for (let mi = 0; mi < cl.members.length; mi++) {
        const top = clusterTops[g][mi][ci]
        if (top == null) continue
        bump(0) // bars are measured from the baseline
        bump(top)
        const e = meanAt(cl.members[mi].err, rowsByCat.get(catOrder[ci]))
        if (e != null && Number.isFinite(e)) { bump(top + Math.abs(e)); bump(top - Math.abs(e)) }
      }
    }
  }
  if (!useRightAxis) {
    for (const { col } of lineDefs) {
      const e = errColOf(col.id)
      for (const cat of catOrder) {
        const rows = rowsByCat.get(cat)
        const v = meanAt(col, rows)
        if (v == null) continue
        const ev = Math.abs(meanAt(e, rows) ?? 0)
        bump(v + ev); bump(v - ev)
      }
    }
  }
  if (!Number.isFinite(yDataMin)) { yDataMin = 0; yDataMax = 1 }
  else if (yDataMin === yDataMax) { yDataMin -= 1; yDataMax += 1 }

  // Independent right-Y axis (title / log / range / break / ticks) for the
  // line-family overlay. Built by the same helper as the generic builder so
  // the two paths stay consistent.
  const rightCol = lineDefs[0]?.col
  const rightName = rightCol
    ? ((cfg.yAxisR?.label ?? '').trim() || (rightCol.unit ? `${colTitleForAxis(rightCol)} (${rightCol.unit})` : colTitleForAxis(rightCol)))
    : ''
  const rAxisPkg2 = useRightAxis
    ? buildIndependentRightYAxis({
        rightName,
        yAxisR: cfg.yAxisR ?? {},
        rightDataMin: rDataMin,
        rightDataMax: rDataMax,
        gridLeft, gridTop, gridW, gridH, ax,
        fontSize: cfg.theme?.fontSize ?? 18,
        axisLabelFontSize: cfg.theme?.axisLabelFontSize ?? 22,
      })
    : null

  const env = buildAxisEnvironment(cfg, {
    gridLeft, gridTop, gridW, gridH,
    xDataMin: Infinity, xDataMax: Infinity,
    yDataMin, yDataMax,
    xIsValue: false, yIsValue: true,
    xCategories: catOrder,
    hasVisibleSeries: yDefs.some((y) => layerVis?.[`s:${y.col.id}`] !== false),
    ax, fontSize: cfg.theme?.fontSize ?? 18,
  })
  const hiddenCats = new Set((env.xHiddenIdx ?? []).map((i) => catOrder[i]))

  // Side-by-side slots inside ONE category band = number of CLUSTERS: every
  // member of a cluster shares a `stack` id, so ECharts gives the whole cluster
  // a single slot. This is what the error renderer needs to offset each cap
  // onto its own column instead of the gap between columns.
  const slotCount = Math.max(1, clusters.length)
  // Error-bar geometry must mirror the bars' actual width, not a fixed 0.8 guess.
  const errLayout = barErrorLayout(cfg.bar, '60%')

  const series: any[] = []

  for (let g = 0; g < clusters.length; g++) {
    const cl = clusters[g]
    const stackId = `gb${g}`
    for (let mi = 0; mi < cl.members.length; mi++) {
      const m = cl.members[mi]
      const st = seriesStyles?.[m.col.id]
      const color = st?.color ?? pal[m.order % pal.length]
      const barData: (number | null)[] = clusterVals[g][mi].map((v) => (v == null ? null : env.yFold.fold(v)))
      // X-axis break: leave an empty gap at the dropped categories.
      for (const i of env.xHiddenIdx ?? []) if (i < barData.length) barData[i] = null
      const bs: Record<string, any> = {
        type: 'bar',
        // Legend / tooltip name prefers the descriptive LABEL (C2H6 / C2H4) so
        // the two same-titled `C2` segments stay distinguishable.
        name: st?.name ?? colNameForAxis(m.col),
        // Always stacked — even a single-member cluster — so the slot count is
        // exactly `clusters.length` regardless of how many members each has.
        stack: stackId,
        data: barData,
        itemStyle: { color },
        yAxisIndex: 0,
        barMaxWidth: '60%',
        z: m.order,
      }
      // Labels move to the dedicated overlay series (above the error bars).
      applyBarOptions(bs, cfg.bar, { skipLabel: true, labelColor: ax })
      series.push(bs)

      // ── Numeric label overlay (user bug #1331): anchored at the error-bar
      // top cap when an error column is bound, else at the segment's
      // cumulative top; z sits above the error-bar series. ──
      if (cfg.bar?.labelShow) {
        const lblPts: Array<[number | string, number | string | null]> = []
        const lblVals: number[] = []
        for (let ci = 0; ci < nCat; ci++) {
          const cat = catOrder[ci]
          if (hiddenCats.has(cat)) continue
          const vRaw = clusterVals[g][mi][ci]
          const top = clusterTops[g][mi][ci]
          if (vRaw == null || top == null) continue
          const topF = env.yFold.fold(top)
          const e = m.err ? meanAt(m.err, rowsByCat.get(cat)) : null
          const hasE = e != null && Number.isFinite(e) && e !== 0
          const anchor = hasE ? topF + (env.yFold.fold(top + Math.abs(e!)) - topF) : topF
          lblPts.push(horizontal ? [anchor, cat] : [cat, anchor])
          lblVals.push(vRaw)
        }
        const lblOv = makeBarLabelOverlay(cfg.bar, lblPts, lblVals, { horizontal, color: ax, z: m.order + 20 })
        if (lblOv) series.push(lblOv)
      }

      // Explicit-σ error bars, anchored at this segment's cumulative top.
      if (m.err) {
        const errData: any[] = []
        for (let ci = 0; ci < nCat; ci++) {
          const cat = catOrder[ci]
          if (hiddenCats.has(cat)) continue
          const top = clusterTops[g][mi][ci]
          if (top == null) continue
          const e = meanAt(m.err, rowsByCat.get(cat))
          if (e == null || !Number.isFinite(e) || e === 0) continue
          // Fold the centre and store the error as a folded delta so the cap
          // lands at the right screen height even with a Y break active.
          const topF = env.yFold.fold(top)
          const errF = env.yFold.fold(top + Math.abs(e)) - topF
          // 4th element = this CLUSTER's 0-based slot, so the renderer shifts
          // the cap onto its own column.
          errData.push(horizontal ? [topF, cat, errF, g] : [cat, topF, errF, g])
        }
        if (errData.length) {
          // Lightness-shifted stroke so the caps stay readable where they
          // cross the bar fill (user bug #1333). Series-level colour feeds
          // `api.visual('color')` in the renderer.
          const errC = errorBarColor(color)
          series.push({
            name: `${colDisplayName(m.col)} ± ${colDisplayName(m.err)}`,
            type: 'custom',
            clip: true,
            data: errData,
            renderItem: makeErrorRenderer(slotCount, errLayout),
            yAxisIndex: 0,
            color: errC,
            itemStyle: { color: errC },
            lineStyle: { color: errC },
            tooltip: { show: false },
            // Error bars are an overlay of their parent series — no legend entry.
            noLegend: true,
            z: m.order + 5,
          })
        }
      }
    }
  }

  // ── Point-line overlay for the line-family series (right-axis columns, or
  //    any left-axis series whose per-series `chartType` override is a
  //    line-family type). Honors the overridden type so a series set to
  //    Line / Scatter / Scatter+Line / Step / Area / Error Bar in the
  //    properties panel actually re-renders as that type. ──
  for (const { col, order } of lineDefs) {
    const st = seriesStyles?.[col.id]
    const color = st?.color ?? pal[order % pal.length]
    const eff = effectiveSeriesType(seriesStyles, col.id)
    const isArea = eff === 'area' || eff === 'stacked-area'
    const isScatter = eff === 'scatter' || eff === 'errorbar'
    const isStep = eff === 'step'
    const echType: 'line' | 'scatter' = isScatter ? 'scatter' : 'line'
    // Align with the generic builder's marker convention (graphRender.ts):
    // `line` / `area` are markerless by default; only `scatter` / `scatter-line`
    // / `step` carry default data-point markers. Overridable per series via
    // `showMarker`, and forced off whenever the marker is set to "none".
    const defaultShowMarker = isScatter || eff === 'scatter-line' || isStep
    const markerSym = markerSymbolOf(st?.marker)
    const lineType =
      st?.lineType === 'dashed' ? 'dashed'
        : st?.lineType === 'dotted' ? 'dotted'
        : 'solid'
    // Only the LEFT axis is folded by a Y break; the right axis is independent
    // and folds with its own rFold transform.
    const foldV = (v: number) => (lineAxisIdx === 0 ? env.yFold.fold(v) : (rAxisPkg2 ? rAxisPkg2.fold.fold(v) : v))
    const pts: (number | null)[] = catOrder.map((cat) => {
      const v = meanAt(col, rowsByCat.get(cat))
      return v == null ? null : foldV(v)
    })
    for (const i of env.xHiddenIdx ?? []) if (i < pts.length) pts[i] = null
    series.push({
      name: st?.name ?? colNameForAxis(col),
      type: echType,
      // `step` only applies to line series; scatter ignores it harmlessly.
      ...(isStep && echType === 'line' ? { step: 'middle' as const } : {}),
      ...(isArea ? { areaStyle: { opacity: 0.3 } } : {}),
      data: pts,
      yAxisIndex: lineAxisIdx,
      symbol: markerSym === 'none' ? 'circle' : markerSym,
      symbolSize: st?.markerSize ?? 7,
      showSymbol: markerSym === 'none' ? false : (st?.showMarker ?? defaultShowMarker),
      smooth: st?.smooth ?? false,
      lineStyle: { width: st?.lineWidth ?? 2, type: lineType, color },
      itemStyle: { color },
      // A blank category must not cut the trend line into disjoint pieces.
      connectNulls: true,
      z: order + 10,
    })
    const eCol = errColOf(col.id)
    if (eCol) {
      const errData: any[] = []
      for (let ci = 0; ci < nCat; ci++) {
        const cat = catOrder[ci]
        if (hiddenCats.has(cat)) continue
        const rows = rowsByCat.get(cat)
        const v = meanAt(col, rows)
        if (v == null) continue
        const e = meanAt(eCol, rows)
        if (e == null || !Number.isFinite(e) || e === 0) continue
        const vF = foldV(v)
        const eF = lineAxisIdx === 0 ? env.yFold.fold(v + Math.abs(e)) - vF : (rAxisPkg2 ? rAxisPkg2.fold.fold(v + Math.abs(e)) - vF : Math.abs(e))
        // A line point sits at the BAND CENTRE, so it needs no slot offset →
        // totalSeries = 1, slot = 0.
        errData.push(horizontal ? [vF, cat, eF, 0] : [cat, vF, eF, 0])
      }
      if (errData.length) {
        series.push({
          name: `${colDisplayName(col)} ± ${colDisplayName(eCol)}`,
          type: 'custom',
          clip: true,
          data: errData,
          renderItem: makeErrorRenderer(1),
          yAxisIndex: lineAxisIdx,
          itemStyle: { color },
          lineStyle: { color },
          tooltip: { show: false },
          noLegend: true,
          z: order + 11,
        })
      }
    }
  }

  const tb = await buildTitleBlock(cfg, d.name)

  // X-range clip: xMin/xMax are 1-based indices into `catOrder`. Guard against
  // an inverted range (min > max), which would blank the axis.
  const rawXMin = (typeof xMin === 'number' && Number.isFinite(xMin)) ? Math.min(Math.max(Math.round(xMin), 1), nCat) : null
  const rawXMax = (typeof xMax === 'number' && Number.isFinite(xMax)) ? Math.min(Math.max(Math.round(xMax), 1), nCat) : null
  const xMinNum = rawXMin == null ? null : (rawXMax == null ? rawXMin : Math.min(rawXMin, rawXMax))
  const xMaxNum = rawXMax == null ? null : (rawXMin == null ? rawXMax : Math.max(rawXMin, rawXMax))

  const catAxis: any = {
    ...env.xAxis,
    type: 'category',
    data: catOrder,
    name: xLabel.trim() || colNameForAxis(xObj) || 'Category',
    nameLocation: 'middle', nameGap: 32,
    nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
    axisLabel: { color: ax, fontSize: (cfg.theme?.fontSize ?? 18), rotate: nCat > 8 ? 45 : 0, ...(env.xAxis.axisLabel || {}) },
    axisLine: { lineStyle: { color: ax } },
    axisTick: { show: true, inside: true, lineStyle: { color: ax }, ...(env.xAxis.axisTick || {}) },
    splitLine: { show: cfg.gridX ?? grid, lineStyle: { color: gd }, ...(env.xAxis.splitLine || {}) },
    ...(xMinNum != null ? { min: catOrder[xMinNum - 1] } : {}),
    ...(xMaxNum != null ? { max: catOrder[xMaxNum - 1] } : {}),
    _latexCats: latexCats,
  }

  // Log Y floor nudge: when the user opted into log Y but the data dips to ≤ 0,
  // lift the axis floor to a small positive value so ECharts can still render.
  let yAxisMin = yDataMin
  if (cfg.yLog && yAxisMin <= 0) {
    const pos = barDefs.flatMap(({ col }) => col.values.map(Number)).filter((v) => Number.isFinite(v) && v > 0)
    yAxisMin = pos.length ? Math.min(...pos) / 2 : 0.1
  }

  const primaryCol = (barDefs[0] ?? lineDefs[0] ?? yDefs[0]).col
  const primaryName = primaryCol.unit
    ? `${colTitleForAxis(primaryCol)} (${primaryCol.unit})`
    : colTitleForAxis(primaryCol)
  const valAxis: any = {
    type: (cfg.yLog ? 'log' : 'value'),
    name: yLabel.trim() || primaryName || 'Value',
    nameLocation: 'middle', nameGap: 42, nameRotate: 90,
    nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
    axisLabel: { color: ax, fontSize: (cfg.theme?.fontSize ?? 18) },
    axisLine: { lineStyle: { color: ax } },
    axisTick: { show: true, inside: true, lineStyle: { color: ax }, ...(env.yAxis.axisTick || {}) },
    splitLine: { show: cfg.gridY ?? grid, lineStyle: { color: gd } },
    ...env.yAxis,
    ...(cfg.yLog && yAxisMin !== yDataMin ? { min: yAxisMin } : {}),
  }
  // Horizontal bars → the value axis becomes X; drop the 90° title rotation.
  if (horizontal) valAxis.nameRotate = 0

  // Secondary value axis for the point-line overlay. Built by the SAME
  // independent-right-Y helper as the generic builder, so its title / log /
  // range / break / ticks are fully separate from the bars' left axis.
  const valAxis2: any = rAxisPkg2 ? rAxisPkg2.axisObj : {
    type: 'value',
    position: 'right',
    name: rightName,
    nameLocation: 'middle', nameGap: 46, nameRotate: 90,
    nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
    axisLabel: { color: ax, fontSize: (cfg.theme?.fontSize ?? 18) },
    axisLine: { show: true, onZero: false, lineStyle: { color: ax, width: 1 } },
    axisTick: { show: true, inside: true, lineStyle: { color: ax } },
    splitLine: { show: false },
  }
  const valAxes = useRightAxis ? [valAxis, valAxis2] : [valAxis]

  return {
    animation: false,
    backgroundColor: bg,
    textStyle: { fontFamily: ff, color: ax },
    grid: { left: gridLeft, top: gridTop, width: gridW, height: gridH, backgroundColor: bg, borderColor: ax, borderWidth: 1 },
    ...tb,
    graphic: [...edgeFrameGraphics(gridLeft, gridTop, gridW, gridH, ax), ...(tb.graphic ? [tb.graphic] : []), ...env.graphics, ...(rAxisPkg2 ? rAxisPkg2.breakMarks : []), ...(rAxisPkg2 ? rAxisPkg2.customTickGraphics : [])],
    tooltip: { trigger: 'axis' },
    legend: { show: cfg.legend !== false, left: cfg.legendLeft ?? 100, top: cfg.legendTop ?? 10, textStyle: { color: ax, fontSize: cfg.theme?.fontSize ?? 18 } },
    xAxis: horizontal ? valAxis : catAxis,
    yAxis: horizontal ? catAxis : valAxes,
    series,
  } as echarts.EChartsCoreOption
}

/* ------------------------------------------------------------------ */
/*  RAW bar: one bar per ROW (no aggregation). This is the plain        */
/*  "柱状图" — every data row becomes a bar, X label = the row's text X  */
/*  value (duplicates preserved as separate bars). Distinct from        */
/*  `buildCategoricalBarOption`, which collapses rows sharing a         */
/*  category into a single mean ± error bar.                            */
/* ------------------------------------------------------------------ */

/** Resolve a Y series' EFFECTIVE chart type: the per-series `chartType`
 *  override (set in Properties → Series Appearance) when it is a valid
 *  `SERIES_CHART_TYPES` entry, otherwise `fallback`. The dedicated bar
 *  builders (raw / categorical / grouped) call this so a per-series
 *  override actually re-renders instead of always drawing a bar. */
function effectiveSeriesType(
  seriesStyles: PlotConfig['seriesStyles'],
  id: string,
  fallback: SeriesChartType = 'bar',
): SeriesChartType {
  const st = seriesStyles?.[id]
  return st?.chartType && SERIES_CHART_TYPES.some((t) => t.value === st.chartType)
    ? st.chartType
    : fallback
}

async function buildRawBarOption(d: Dataset, cfg: PlotConfig): Promise<echarts.EChartsCoreOption> {
  const { xCol, yCols, title, xLabel, yLabel, grid, layerVis, gridX, gridY, yLog, xLog, xMin, xMax, seriesStyles } = cfg
  const xObj = d.columns.find((c) => c.id === xCol)
  const xVals = (xObj?.values ?? []).map(String)
  const pal = activePalette(cfg)
  const ax = axColor(cfg)
  const gd = gdColor(cfg)
  const ff = fontFam(cfg)
  const bg = bgColor(cfg)

  const yDefs = yCols
    .map((id, order) => ({ col: d.columns.find((c) => c.id === id), order }))
    .filter((y): y is { col: Dataset['columns'][number]; order: number } => !!y.col)

  if (yDefs.length === 0) {
    return { title: { text: 'No valid Y column', left: 'center' } } as echarts.EChartsCoreOption
  }

  // Geometry + shared range/break/tick environment (mirrors the categorical
  // builder). X is a category axis (row index 1..N) → xIsValue:false.
  const gridLeft = cfg.plotLeft ?? 64
  const gridTop = cfg.plotTop ?? 48
  const gridW = cfg.plotAreaW ?? 728 - gridLeft - 24
  const gridH = cfg.plotAreaH ?? 600 - gridTop - 56
  let yDataMin = Infinity
  let yDataMax = -Infinity
  for (const { col } of yDefs) {
    for (const v of col.values.map(Number)) {
      if (!Number.isFinite(v)) continue
      if (v < yDataMin) yDataMin = v
      if (v > yDataMax) yDataMax = v
    }
  }
  if (!Number.isFinite(yDataMin)) { yDataMin = 0; yDataMax = 1 }
  else if (yDataMin === yDataMax) { yDataMin -= 1; yDataMax += 1 }
  if (yLog && yDataMin <= 0) {
    const pos = yDefs.flatMap(({ col }) => col.values.map(Number)).filter((v) => Number.isFinite(v) && v > 0)
    yDataMin = pos.length ? Math.min(...pos) / 2 : 0.1
  }

  // Honor per-series visibility toggles from the Outliner (needed before row
  // filtering so a row that only carries data in a HIDDEN series is dropped).
  const visYDefs = yDefs.filter((y) => layerVis?.[`s:${y.col.id}`] !== false)

  // RAW bar: each ROW is its own bar. Category axis = row index, label = the
  // row's text X value. EMPTY ROWS ARE DROPPED so they don't render as blank
  // category slots: a row is kept only when its X label is non-blank AND at
  // least one visible Y series has a finite value in it. Duplicates are
  // preserved as repeated labels at DISTINCT positions, so "Jan, Jan, Jan"
  // yields 3 separate bars (vs the categorical builder collapsing them into 1
  // mean bar).
  const validRows: number[] = []
  for (let i = 0; i < xVals.length; i++) {
    const label = xVals[i] && xVals[i].trim() !== '' ? xVals[i] : ''
    if (!label) continue
    const hasY = visYDefs.some(({ col }) => Number.isFinite(Number(col.values[i])))
    if (!hasY) continue
    validRows.push(i)
  }
  const catOrder: string[] = []
  const latexCats: string[] = []
  for (const i of validRows) {
    const label = xVals[i]
    catOrder.push(label)
    if (xObj?.valuesIsLatex?.[i]) latexCats.push(label)
  }
  if (catOrder.length === 0) {
    return { title: { text: 'No valid data', left: 'center' } } as echarts.EChartsCoreOption
  }

  const env = buildAxisEnvironment(cfg, {
    gridLeft, gridTop, gridW, gridH,
    xDataMin: Infinity, xDataMax: Infinity,
    yDataMin, yDataMax,
    xIsValue: false, yIsValue: true,
    xCategories: catOrder,
    hasVisibleSeries: yDefs.some((y) => layerVis?.[`s:${y.col.id}`] !== false),
    ax, fontSize: cfg.theme?.fontSize ?? 18,
  })

  // X range clip: xMin/xMax are 1-based indices into the (filtered) catOrder.
  const rawXMin = (typeof xMin === 'number' && Number.isFinite(xMin)) ? Math.min(Math.max(Math.round(xMin), 1), catOrder.length) : null
  const rawXMax = (typeof xMax === 'number' && Number.isFinite(xMax)) ? Math.min(Math.max(Math.round(xMax), 1), catOrder.length) : null
  const xMinNum = rawXMin == null ? null : (rawXMax == null ? rawXMin : Math.min(rawXMin, rawXMax))
  const xMaxNum = rawXMax == null ? null : (rawXMin == null ? rawXMax : Math.max(rawXMin, rawXMax))

  const hiddenRows = new Set((env.xHiddenIdx ?? []).filter((i) => i < catOrder.length))
  const horizontal = !!cfg.bar?.horizontal

  const series: any[] = []
  for (const { col, order } of visYDefs) {
    const st = seriesStyles?.[col.id]
    const color = st?.color ?? pal[order % pal.length]
    const eff = effectiveSeriesType(seriesStyles, col.id)
    const isBar = eff === 'bar' || eff === 'stacked-bar'
    // 系列外观 → 纵坐标偏移: shift the plotted values (bars and the line
    // overlay both read barData).
    const yOffRaw = st?.yOffset ?? 0
    // Bar data aligned to validRows (empty rows already dropped), plus the
    // human-facing plotted value per row for the label overlay.
    const barData: (number | null)[] = []
    const rawVals: number[] = []
    validRows.forEach((i) => {
      const n = Number(col.values[i])
      if (!Number.isFinite(n)) { barData.push(null); rawVals.push(NaN); return }
      rawVals.push(n + yOffRaw)
      barData.push(env.yFold.fold(n + yOffRaw))
    })
    // X-axis break: leave an empty gap at the dropped rows.
    for (const i of hiddenRows) if (i < barData.length) barData[i] = null

    if (isBar) {
      const cSeries: Record<string, any> = {
        type: 'bar',
        name: st?.name ?? colNameForAxis(col),
        // Log X → value axis: position each bar at its 1-based column index so the
        // log scale can compress spacing; otherwise a plain category-aligned
        // array. HORIZONTAL swaps value/category roles (value → X, index → Y).
        data: xLog
          ? (horizontal
              ? barData.map((y, vi) => [y, vi + 1] as [number | null, number])
              : barData.map((y, vi) => [vi + 1, y] as [number, number | null]))
          : barData,
        itemStyle: { color },
        ...(xLog ? {} : { barMaxWidth: '60%' }),
      }
      // Labels move to the dedicated overlay series for a readable default
      // colour + z above everything else in this series.
      applyBarOptions(cSeries, cfg.bar, { skipLabel: true, labelColor: ax })
      series.push(cSeries)
      if (cfg.bar?.labelShow) {
        // Category-axis case: x must be the category INDEX for a scatter
        // overlay (ECharts maps index → category), value-axis (log X) case
        // keeps the 1-based column coordinates the bar series uses.
        const pts: Array<[number | string, number | null]> = xLog
          ? (horizontal
              ? barData.map((y, i) => [y, i + 1] as [number | string, number | null])
              : barData.map((y, i) => [i + 1, y] as [number | string, number | null]))
          : barData.map((y, i) => [i, y] as [number | string, number | null])
        const lblOv = makeBarLabelOverlay(cfg.bar, pts, rawVals, { horizontal, color: ax, z: order + 20 })
        if (lblOv) series.push(lblOv)
      }
    } else {
      // Line-family override → point-line / scatter overlay sharing the primary
      // value axis (raw bar has no right-axis concept). Honors the override so
      // the per-series type chosen in Properties actually re-renders.
      const isArea = eff === 'area' || eff === 'stacked-area'
      const isScatter = eff === 'scatter' || eff === 'errorbar'
      const isStep = eff === 'step'
      const echType: 'line' | 'scatter' = isScatter ? 'scatter' : 'line'
      const markerSym = markerSymbolOf(st?.marker)
      const lineType =
        st?.lineType === 'dashed' ? 'dashed'
          : st?.lineType === 'dotted' ? 'dotted'
          : 'solid'
      const defaultShowMarker = isScatter || eff === 'scatter-line' || isStep
      const lineData = xLog
        ? (horizontal
            ? barData.map((y, vi) => [y, vi + 1] as [number | null, number])
            : barData.map((y, vi) => [vi + 1, y] as [number, number | null]))
        : barData
      series.push({
        name: st?.name ?? colNameForAxis(col),
        type: echType,
        ...(isStep && echType === 'line' ? { step: 'middle' as const } : {}),
        ...(isArea ? { areaStyle: { opacity: 0.3 } } : {}),
        data: lineData,
        yAxisIndex: 0,
        symbol: markerSym === 'none' ? 'circle' : markerSym,
        symbolSize: st?.markerSize ?? 7,
        showSymbol: markerSym === 'none' ? false : (st?.showMarker ?? defaultShowMarker),
        smooth: st?.smooth ?? false,
        lineStyle: { width: st?.lineWidth ?? 2, type: lineType, color },
        itemStyle: { color },
        connectNulls: true,
        z: order + 5,
      })
    }
  }

  const tb = await buildTitleBlock(cfg, d.name)

  // catAxis: row-index category axis (label = text X value). xLog → numeric/log
  // over 1..N; otherwise plain category axis. HORIZONTAL swaps axes.
  let catAxis: any
  if (xLog) {
    const positions = catOrder.map((_, i) => i + 1)
    const rich: Record<string, any> = {}
    const posKey: Record<number, string> = {}
    for (let i = 0; i < catOrder.length; i++) {
      const c = catOrder[i]
      const isDollar = LATEX_TITLE_RE.test(c)
      const isFlagged = latexCats.indexOf(c) >= 0
      const tex = isDollar ? toKatex(c) : (isFlagged ? c : null)
      if (!tex) continue
      const r = await rasterizeMath(tex, ax, (cfg.theme?.fontSize ?? 18), false)
      if (!r) continue
      const key = `cat${i}`
      rich[key] = { backgroundColor: { image: r.dataURL }, width: r.w, height: r.h }
      posKey[i] = key
    }
    catAxis = {
      ...env.xAxis,
      type: 'log',
      min: xMinNum ?? 1,
      max: xMaxNum ?? catOrder.length,
      name: xLabel.trim() || colNameForAxis(xObj) || 'Column',
      nameLocation: 'middle',
      nameGap: 32,
      nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
      axisLabel: {
        color: ax,
        fontSize: (cfg.theme?.fontSize ?? 18),
        rich,
        formatter: (value: any) => {
          const i = Math.round(Number(value)) - 1
          if (i < 0 || i >= catOrder.length) return ''
          const k = posKey[i]
          return k ? `{${k}|}` : catOrder[i]
        },
      },
      axisLine: { lineStyle: { color: ax } },
      axisTick: { show: true, inside: true, lineStyle: { color: ax }, ...(env.xAxis.axisTick || {}) },
      splitLine: { show: cfg.gridX ?? grid, lineStyle: { color: gd }, ...(env.xAxis.splitLine || {}) },
      _latexCats: latexCats,
      _latexPos: positions,
    }
  } else {
    catAxis = {
      type: 'category',
      data: catOrder,
      name: xLabel.trim() || colNameForAxis(xObj) || 'Category',
      nameLocation: 'middle',
      nameGap: 32,
      nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
      axisLabel: { color: ax, fontSize: (cfg.theme?.fontSize ?? 18), rotate: catOrder.length > 8 ? 45 : 0, ...(env.xAxis.axisLabel || {}) },
      axisLine: { lineStyle: { color: ax } },
      axisTick: { show: true, inside: true, lineStyle: { color: ax }, ...(env.xAxis.axisTick || {}) },
      splitLine: { show: cfg.gridX ?? grid, lineStyle: { color: gd }, ...(env.xAxis.splitLine || {}) },
      ...(xMinNum != null ? { min: catOrder[xMinNum - 1] } : {}),
      ...(xMaxNum != null ? { max: catOrder[xMaxNum - 1] } : {}),
      _latexCats: latexCats,
    }
  }

  const valAxis: any = {
    type: (yLog ? 'log' : 'value'),
    name: yLabel.trim() || yDefs[0].col.name || 'Value',
    nameLocation: 'middle', nameGap: 42, nameRotate: 90,
    nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
    axisLabel: { color: ax, fontSize: (cfg.theme?.fontSize ?? 18) },
    axisLine: { lineStyle: { color: ax } },
    axisTick: { show: true, inside: true, lineStyle: { color: ax }, ...(env.yAxis.axisTick || {}) },
    splitLine: { show: cfg.gridY ?? grid, lineStyle: { color: gd } },
    ...env.yAxis,
  }
  if (horizontal) valAxis.nameRotate = 0

  return {
    animation: false,
    backgroundColor: bg,
    grid: { left: gridLeft, top: gridTop, width: gridW, height: gridH, backgroundColor: bg, borderColor: ax, borderWidth: 1 },
    ...tb,
    graphic: [...edgeFrameGraphics(gridLeft, gridTop, gridW, gridH, ax), ...(tb.graphic ? [tb.graphic] : []), ...env.graphics],
    tooltip: { trigger: 'axis' },
    legend: { show: cfg.legend !== false, left: cfg.legendLeft ?? 100, top: cfg.legendTop ?? 10, textStyle: { color: ax, fontSize: cfg.theme?.fontSize ?? 18 } },
    xAxis: horizontal ? valAxis : catAxis,
    yAxis: horizontal ? catAxis : valAxis,
    series,
  } as echarts.EChartsCoreOption
}

/* ------------------------------------------------------------------ */
/*  Categorical bar: mean ± error per group (X = category, Y = value). */
/* ------------------------------------------------------------------ */

async function buildCategoricalBarOption(d: Dataset, cfg: PlotConfig): Promise<echarts.EChartsCoreOption> {
  const { xCol, yCols, title, xLabel, yLabel, grid, stat, layerVis, gridX, gridY, yLog, xLog, xMin, xMax, seriesStyles, yAxisR } = cfg
  const xObj = d.columns.find((c) => c.id === xCol)
  const xVals = (xObj?.values ?? []).map(String)
  const errType = stat?.errorType ?? 'sd'
  const pal = activePalette(cfg)
  const ax = axColor(cfg)
  const gd = gdColor(cfg)
  const ff = fontFam(cfg)
  const bg = bgColor(cfg)

  const yDefs = yCols
    .map((id, order) => ({ col: d.columns.find((c) => c.id === id), order }))
    .filter((y): y is { col: Dataset['columns'][number]; order: number } => !!y.col)

  if (yDefs.length === 0) {
    return { title: { text: 'No valid Y column', left: 'center' } } as echarts.EChartsCoreOption
  }

  // Horizontal orientation: swap the category / value axes (category → Y,
  // value → X) so ECharts renders horizontal bars. Log / range toggles keep
  // their SEMANTIC meaning: the value axis (means) is always the one that can
  // be logged (yLog) and the category axis (columns) is the one that can be
  // clipped (xMin/xMax) — only their on-screen role (X vs Y) is swapped.
  const horizontal = !!cfg.bar?.horizontal
  // Split visible series into bar columns vs line-family overlays BEFORE the
  // grid geometry: a real secondary (right) Y axis exists only when BOTH kinds
  // are present on a vertical chart — the line overlay then draws on its own
  // independent right axis instead of being forced onto the bars' left axis
  // (previously `yAxisIndex: 0` was hardcoded and the right axis / its title
  // never rendered). Mirrors the grouped-bar builder.
  const isBarDef = (y: { col: Dataset['columns'][number] }) => {
    const eff = effectiveSeriesType(seriesStyles, y.col.id)
    return eff === 'bar' || eff === 'stacked-bar'
  }
  const visYDefsAll = yDefs.filter((y) => layerVis?.[`s:${y.col.id}`] !== false)
  const visBarDefs = visYDefsAll.filter(isBarDef)
  const visLineDefs = visYDefsAll.filter((y) => !isBarDef(y))
  const useRightAxis = !horizontal && visBarDefs.length > 0 && visLineDefs.length > 0
  const lineAxisIdx = useRightAxis ? 1 : 0
  const rightMargin = useRightAxis ? 60 : 24
  // Axis geometry + shared range/break/tick environment (mirrors the main
  // cartesian builder). X is a category axis → xIsValue:false. Y is value.
  const gridLeft = cfg.plotLeft ?? 64
  const gridTop = cfg.plotTop ?? 48
  const gridW = cfg.plotAreaW ?? (728 - gridLeft - rightMargin)
  const gridH = cfg.plotAreaH ?? (600 - gridTop - 56)
  let yDataMin = Infinity
  let yDataMax = -Infinity
  // Primary (left) axis extent comes from the BAR columns only when a right
  // axis is active — the line overlay's means live on their own scale and
  // must not inflate the bars' tick anchoring.
  const primaryScanDefs = useRightAxis ? visBarDefs : yDefs
  for (const { col } of primaryScanDefs) {
    for (const v of col.values.map(Number)) {
      if (!Number.isFinite(v)) continue
      if (v < yDataMin) yDataMin = v
      if (v > yDataMax) yDataMax = v
    }
  }
  if (!Number.isFinite(yDataMin)) { yDataMin = 0; yDataMax = 1 }
  else if (yDataMin === yDataMax) { yDataMin -= 1; yDataMax += 1 }
  // Log Y cannot span zero/negative values. The categorical builder has no way
  // to "fix" a zero baseline (that would silently distort the data), so we only
  // nudge the axis FLOOR up to a small positive value when the user opted in to
  // log Y but the data dips to ≤0, letting ECharts render a valid log scale
  // instead of an empty axis. Passed into buildAxisEnvironment below → env
  // derives yAxis.min from this value, so the log floor is honored.
  if (yLog && yDataMin <= 0) {
    const pos = primaryScanDefs.flatMap(({ col }) => col.values.map(Number)).filter((v) => Number.isFinite(v) && v > 0)
    yDataMin = pos.length ? Math.min(...pos) / 2 : 0.1
  }

  // Union of categories (first-seen order) across all Y columns. Computed
  // before `env` so it can be passed as X categories (for tick/break control).
  // Skip nullish/NaN/empty cells via `categoryKey` so default-row padding or
  // text-typed-into-number-col coercions don't show up as "NaN" categories.
  const catOrder: string[] = []
  const catSet = new Set<string>()
  const latexCats: string[] = []
  const rawXVals = xObj?.values ?? []
  for (const { col } of yDefs) {
    const yVals = col.values.map(Number)
    for (let i = 0; i < rawXVals.length; i++) {
      if (!Number.isFinite(yVals[i])) continue
      const k = categoryKey(rawXVals[i])
      if (k == null || catSet.has(k)) continue
      catSet.add(k); catOrder.push(k)
      if (xObj?.valuesIsLatex?.[i]) latexCats.push(k)
    }
  }
  if (catOrder.length === 0) {
    return { title: { text: 'No valid grouped data', left: 'center' } } as echarts.EChartsCoreOption
  }

  const env = buildAxisEnvironment(cfg, {
    gridLeft, gridTop, gridW, gridH,
    xDataMin: Infinity, xDataMax: Infinity,
    yDataMin, yDataMax,
    xIsValue: false, yIsValue: true,
    xCategories: catOrder,
    hasVisibleSeries: yDefs.some((y) => layerVis?.[`s:${y.col.id}`] !== false),
    ax, fontSize: cfg.theme?.fontSize ?? 18,
  })

  // Column positions are the X-axis values for a text/category bar chart: the
  // k-th category sits at column k (1-based). This makes "Log X" and "X range"
  // meaningful — the X axis is an ordinal numeric axis over [1, N], not an
  // opaque category list. `xLog` switches the axis to a numeric/log scale;
  // `xMin`/`xMax` (1-based column numbers) clip the visible range.
  const rawXMin = (typeof xMin === 'number' && Number.isFinite(xMin)) ? Math.min(Math.max(Math.round(xMin), 1), catOrder.length) : null
  const rawXMax = (typeof xMax === 'number' && Number.isFinite(xMax)) ? Math.min(Math.max(Math.round(xMax), 1), catOrder.length) : null
  // Guard against an inverted range (min > max) which would break both the
  // category and the log axis: keep min ≤ max regardless of user input order.
  const xMinNum = rawXMin == null ? null : (rawXMax == null ? rawXMin : Math.min(rawXMin, rawXMax))
  const xMaxNum = rawXMax == null ? null : (rawXMin == null ? rawXMax : Math.max(rawXMin, rawXMax))

  const groupOf = (col: Dataset['columns'][number]) => {
    const yVals = col.values.map(Number)
    const g = new Map<string, number[]>()
    for (let i = 0; i < rawXVals.length; i++) {
      if (!Number.isFinite(yVals[i])) continue
      const k = categoryKey(rawXVals[i])
      if (k == null) continue
      if (!g.has(k)) g.set(k, [])
      g.get(k)!.push(yVals[i])
    }
    return g
  }

  // Honor the Outliner's per-series visibility toggles (visYDefsAll / visBarDefs
  // / visLineDefs were computed above, before the grid geometry).
  const visYDefs = visYDefsAll
  const hiddenCats = new Set((env.xHiddenIdx ?? []).map((i) => catOrder[i]))
  // Error-bar offset must follow the bars' real width (barWidth / maxWidth / gaps).
  // Series carry a default barMaxWidth '60%' EXCEPT on a log X axis — mirror that.
  const errLayout = barErrorLayout(cfg.bar, xLog ? undefined : '60%')

  // ── Independent right-Y axis for the line-family overlay ──
  // Its extent comes from the per-category means of the line columns (same
  // aggregation the line series actually draws).
  const catMean = (col: Dataset['columns'][number], cat: string): number | null => {
    const g = groupOf(col).get(cat)
    const dd = g ? describe(g) : null
    return dd && dd.n > 0 ? dd.mean : null
  }
  let rDataMin = Infinity
  let rDataMax = -Infinity
  if (useRightAxis) {
    for (const { col } of visLineDefs) {
      for (const cat of catOrder) {
        const v = catMean(col, cat)
        if (v == null || !Number.isFinite(v)) continue
        if (v < rDataMin) rDataMin = v
        if (v > rDataMax) rDataMax = v
      }
    }
  }
  if (!Number.isFinite(rDataMin)) { rDataMin = 0; rDataMax = 1 }
  else if (rDataMin === rDataMax) { rDataMin -= 1; rDataMax += 1 }
  const rightCol = visLineDefs[0]?.col
  const rightName = rightCol
    ? ((yAxisR?.label ?? '').trim() || (rightCol.unit ? `${colTitleForAxis(rightCol)} (${rightCol.unit})` : colTitleForAxis(rightCol)))
    : ''
  const rAxisPkg2 = useRightAxis
    ? buildIndependentRightYAxis({
        rightName,
        yAxisR: yAxisR ?? {},
        rightDataMin: rDataMin,
        rightDataMax: rDataMax,
        gridLeft, gridTop, gridW, gridH, ax,
        fontSize: cfg.theme?.fontSize ?? 18,
        axisLabelFontSize: cfg.theme?.axisLabelFontSize ?? 22,
      })
    : null
  // Line overlay fold: folded onto the LEFT axis normally; onto the RIGHT
  // axis's own fold transform when a secondary axis is active.
  const foldV = (v: number) => (lineAxisIdx === 0 ? env.yFold.fold(v) : (rAxisPkg2 ? rAxisPkg2.fold.fold(v) : v))

  const series: any[] = []
  let barSlot = -1 // 0-based COLUMN slot among visible BAR series only
  for (const entry of visYDefs) {
    const { col, order } = entry
    const st = seriesStyles?.[col.id]
    const color = st?.color ?? pal[order % pal.length]
    const eff = effectiveSeriesType(seriesStyles, col.id)
    const isBar = eff === 'bar' || eff === 'stacked-bar'
    // ECharts gives each clustered bar series its own column slot inside the
    // category band; line/scatter overlays sit at the band CENTRE and occupy
    // NO slot. Slot numbering must therefore count only BAR series — the old
    // index among ALL visible series shifted every error bar left whenever a
    // line overlay was present (误差棒不在柱子正中央).
    const vi = isBar ? ++barSlot : -1
    const groups = groupOf(col)
    // 系列外观 → 纵坐标偏移: shift this series' plotted values (bars AND the
    // line overlay both read barData, so the offset moves either rendering).
    const yOffCat = st?.yOffset ?? 0
    // RAW per-category means (+ yOffset); each consumer folds them onto its own
    // axis (bars → left axis fold, line overlay → foldV which follows the right
    // axis when one is active).
    const barData: (number | null)[] = catOrder.map((cat) => {
      const g = groups.get(cat)
      const dd = g ? describe(g) : null
      return dd && dd.n > 0 ? dd.mean + yOffCat : null
    })
    // X-axis break: leave an empty gap at the dropped categories.
    for (const i of env.xHiddenIdx ?? []) if (i < barData.length) barData[i] = null

    if (isBar) {
      const barDataF = barData.map((y) => (y == null ? null : env.yFold.fold(y)))
      const cSeries: Record<string, any> = {
        type: 'bar',
        name: st?.name ?? colNameForAxis(col),
        // Log X → value axis: position each bar at its 1-based column index so the
        // log scale can compress the spacing. Otherwise keep the category-aligned
        // array (standard category axis). In HORIZONTAL mode the value is the X
        // coordinate and the category index is the Y coordinate (roles swapped).
        data: xLog
          ? (horizontal
              ? barDataF.map((y, i) => [y, i + 1] as [number | null, number])
              : barDataF.map((y, i) => [i + 1, y] as [number, number | null]))
          : barDataF,
        itemStyle: { color },
        ...(xLog ? {} : { barMaxWidth: '60%' }),
      }
      // Labels move to the dedicated overlay series (above the error bars).
      applyBarOptions(cSeries, cfg.bar, { skipLabel: true, labelColor: ax })
      series.push(cSeries)

      // ── Numeric label overlay (user bug #1331): anchored at the SD/SE error
      // cap when statistical error bars are drawn, else at the bar top; z
      // above the error-bar custom series so caps never cross the text. ──
      if (cfg.bar?.labelShow) {
        const lblPts: Array<[number | string, number | string | null]> = []
        const lblVals: number[] = []
        for (let ci = 0; ci < catOrder.length; ci++) {
          const cat = catOrder[ci]
          if (hiddenCats.has(cat)) continue
          const g = groups.get(cat)
          const dd = g ? describe(g) : null
          if (!dd || dd.n <= 0 || !Number.isFinite(dd.mean)) continue
          const meanRaw = dd.mean + yOffCat
          const meanF = env.yFold.fold(meanRaw)
          if (!Number.isFinite(meanF)) continue
          let anchor = meanF
          if (errType !== 'none' && dd.n >= 2) {
            const e = errType === 'se' ? dd.se : dd.sd
            if (Number.isFinite(e) && e !== 0) {
              anchor = meanF + (env.yFold.fold(meanRaw + e) - meanF)
            }
          }
          const catCoord: number | string = xLog ? ci + 1 : cat
          lblPts.push(horizontal ? [anchor, catCoord] : [catCoord, anchor])
          lblVals.push(meanRaw)
        }
        const lblOv = makeBarLabelOverlay(cfg.bar, lblPts, lblVals, { horizontal, color: ax, z: order + 20 })
        if (lblOv) series.push(lblOv)
      }
      if (errType !== 'none') {
        const errData: any[] = []
        for (const cat of catOrder) {
          if (hiddenCats.has(cat)) continue
          const g = groups.get(cat)
          const dd = g ? describe(g) : null
          if (!dd || dd.n < 2) continue
          const e = errType === 'se' ? dd.se : dd.sd
          if (!Number.isFinite(e) || !Number.isFinite(dd.mean)) continue
          // Fold the mean and store the error as a folded delta so the custom
          // error-bar renderer (renderErrorItem) draws the band at the right
          // screen height even when a Y break is active. The X coordinate is the
          // category name (category axis) or its 1-based column index (log X); in
          // HORIZONTAL mode value/category are swapped, so the coordinates flip.
          const catCoord: number | string = xLog ? catOrder.indexOf(cat) + 1 : cat
          const meanF = env.yFold.fold(dd.mean)
          const errF = env.yFold.fold(dd.mean + e) - meanF
          // 4th element = this series' 0-based slot among VISIBLE BAR series,
          // so the error renderer can offset the bar onto its own grouped slot.
          errData.push(horizontal ? [meanF, catCoord, errF, vi] : [catCoord, meanF, errF, vi])
        }
        if (errData.length) {
          // Lightness-shifted stroke so the caps stay readable where they
          // cross the bar fill (user bug #1333). Series-level colour feeds
          // `api.visual('color')` in the renderer.
          const errC = errorBarColor(color)
          series.push({
            name: `${colDisplayName(col)} ± ${errType.toUpperCase()}`,
            type: 'custom',
            clip: true,
            data: errData,
            renderItem: makeErrorRenderer(visBarDefs.length, errLayout),
            color: errC,
            itemStyle: { color: errC },
            lineStyle: { color: errC },
            tooltip: { show: false },
            // Error bars are a visual overlay of their parent series — they must
            // NOT appear as a separate legend entry (user requirement: 误差棒不需要图例).
            noLegend: true,
            z: order + 5,
          })
        }
      }
    } else {
      // Line-family override → point-line / scatter overlay sharing the primary
      // value axis. The bar-slot-based error renderer is meaningless for a line
      // overlay, so error bars are skipped here. Honors the per-series type
      // chosen in Properties so it actually re-renders.
      const isArea = eff === 'area' || eff === 'stacked-area'
      const isScatter = eff === 'scatter' || eff === 'errorbar'
      const isStep = eff === 'step'
      const echType: 'line' | 'scatter' = isScatter ? 'scatter' : 'line'
      const markerSym = markerSymbolOf(st?.marker)
      const lineType =
        st?.lineType === 'dashed' ? 'dashed'
          : st?.lineType === 'dotted' ? 'dotted'
          : 'solid'
      const defaultShowMarker = isScatter || eff === 'scatter-line' || isStep
      const lineData = xLog
        ? (horizontal
            ? barData.map((y, i) => [y == null ? null : foldV(y), i + 1] as [number | null, number])
            : barData.map((y, i) => [i + 1, y == null ? null : foldV(y)] as [number, number | null]))
        : barData.map((y) => (y == null ? null : foldV(y)))
      series.push({
        name: st?.name ?? colNameForAxis(col),
        type: echType,
        ...(isStep && echType === 'line' ? { step: 'middle' as const } : {}),
        ...(isArea ? { areaStyle: { opacity: 0.3 } } : {}),
        data: lineData,
        // Line-family overlay rides the independent RIGHT axis when one is
        // active (mixed bar+line vertical chart); otherwise the primary axis.
        yAxisIndex: lineAxisIdx,
        symbol: markerSym === 'none' ? 'circle' : markerSym,
        symbolSize: st?.markerSize ?? 7,
        showSymbol: markerSym === 'none' ? false : (st?.showMarker ?? defaultShowMarker),
        smooth: st?.smooth ?? false,
        lineStyle: { width: st?.lineWidth ?? 2, type: lineType, color },
        itemStyle: { color },
        connectNulls: true,
        z: order + 5,
      })
    }
  }

  const tb = await buildTitleBlock(cfg, d.name)

  // catAxis: the CATEGORY-bearing axis (columns / 1..N ordinal). When "Log X"
  // is ON it becomes a numeric/log axis over the 1-based column index; when OFF
  // it is the standard category axis with X-range (xMin/xMax) clipping. In
  // HORIZONTAL mode this axis is assigned to Y (bars extend along X).
  let catAxis: any
  if (xLog) {
    const positions = catOrder.map((_, i) => i + 1)
    const rich: Record<string, any> = {}
    const posKey: Record<number, string> = {}
    for (let i = 0; i < catOrder.length; i++) {
      const c = catOrder[i]
      const isDollar = LATEX_TITLE_RE.test(c)
      const isFlagged = latexCats.indexOf(c) >= 0
      const tex = isDollar ? toKatex(c) : (isFlagged ? c : null)
      if (!tex) continue
      const r = await rasterizeMath(tex, ax, (cfg.theme?.fontSize ?? 18), false)
      if (!r) continue
      const key = `cat${i}`
      rich[key] = { backgroundColor: { image: r.dataURL }, width: r.w, height: r.h }
      posKey[i] = key
    }
    catAxis = {
      ...env.xAxis,
      type: 'log',
      min: xMinNum ?? 1,
      max: xMaxNum ?? catOrder.length,
      name: xLabel.trim() || colNameForAxis(xObj) || 'Column',
      nameLocation: 'middle',
      nameGap: 32,
      nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
      axisLabel: {
        color: ax,
        fontSize: (cfg.theme?.fontSize ?? 18),
        rich,
        formatter: (value: any) => {
          const i = Math.round(Number(value)) - 1
          if (i < 0 || i >= catOrder.length) return ''
          const k = posKey[i]
          return k ? `{${k}|}` : catOrder[i]
        },
      },
      axisLine: { lineStyle: { color: ax } },
      axisTick: { show: true, inside: true, lineStyle: { color: ax }, ...(env.xAxis.axisTick || {}) },
      splitLine: { show: cfg.gridX ?? grid, lineStyle: { color: gd }, ...(env.xAxis.splitLine || {}) },
      _latexCats: latexCats,
      _latexPos: positions,
    }
  } else {
    catAxis = {
      ...env.xAxis,
      type: 'category',
      data: catOrder,
      name: xLabel.trim() || colNameForAxis(xObj) || 'Category',
      nameLocation: 'middle',
      nameGap: 32,
      nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
      axisLabel: { color: ax, fontSize: (cfg.theme?.fontSize ?? 18), rotate: catOrder.length > 8 ? 45 : 0, ...(env.xAxis.axisLabel || {}) },
      axisLine: { lineStyle: { color: ax } },
      axisTick: { show: true, inside: true, lineStyle: { color: ax }, ...(env.xAxis.axisTick || {}) },
      splitLine: { show: cfg.gridX ?? grid, lineStyle: { color: gd }, ...(env.xAxis.splitLine || {}) },
      ...(xMinNum != null ? { min: catOrder[xMinNum - 1] } : {}),
      ...(xMaxNum != null ? { max: catOrder[xMaxNum - 1] } : {}),
      _latexCats: latexCats,
    }
  }

  // valAxis: the VALUE axis (means). HONORS yLog (log of the mean values). In
  // HORIZONTAL mode this axis is assigned to X (bars extend along X).
  const valAxis: any = {
    // Log Y is honored here (env never sets type:'log' for categorical X).
    type: (yLog ? 'log' : 'value'),
    name: yLabel.trim() || yDefs[0].col.name || 'Mean',
    nameLocation: 'middle', nameGap: 42, nameRotate: 90,
    nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
    axisLabel: { color: ax, fontSize: (cfg.theme?.fontSize ?? 18) },
    axisLine: { lineStyle: { color: ax } },
    axisTick: { show: true, inside: true, lineStyle: { color: ax }, ...(env.yAxis.axisTick || {}) },
    splitLine: { show: cfg.gridY ?? grid, lineStyle: { color: gd } },
    ...env.yAxis,
  }
  // When horizontal the value axis becomes the X axis — drop the 90° rotation
  // so its title reads left-to-right instead of sideways.
  if (horizontal) valAxis.nameRotate = 0

  // Secondary value axis for the line-family overlay. Built by the SAME
  // independent-right-Y helper as grouped-bar / the generic builder, so its
  // title (右轴标题) / log / range / break / ticks are fully separate from
  // the bars' left axis.
  const valAxis2: any = rAxisPkg2 ? rAxisPkg2.axisObj : {
    type: 'value',
    position: 'right',
    name: rightName,
    nameLocation: 'middle', nameGap: 46, nameRotate: 90,
    nameTextStyle: { color: ax, fontSize: axTitleSize(cfg) },
    axisLabel: { color: ax, fontSize: (cfg.theme?.fontSize ?? 18) },
    axisLine: { show: true, onZero: false, lineStyle: { color: ax, width: 1 } },
    axisTick: { show: true, inside: true, lineStyle: { color: ax } },
    splitLine: { show: false },
  }
  const valAxes = useRightAxis ? [valAxis, valAxis2] : [valAxis]

  return {
    animation: false,
    backgroundColor: bg,
    grid: { left: gridLeft, top: gridTop, width: gridW, height: gridH, backgroundColor: bg, borderColor: ax, borderWidth: 1 },
    ...tb,
    graphic: [...edgeFrameGraphics(gridLeft, gridTop, gridW, gridH, ax), ...(tb.graphic ? [tb.graphic] : []), ...env.graphics, ...(rAxisPkg2 ? rAxisPkg2.breakMarks : []), ...(rAxisPkg2 ? rAxisPkg2.customTickGraphics : [])],
    tooltip: { trigger: 'axis' },
    legend: { show: cfg.legend !== false, left: cfg.legendLeft ?? 100, top: cfg.legendTop ?? 10, textStyle: { color: ax, fontSize: cfg.theme?.fontSize ?? 18 } },
    xAxis: horizontal ? valAxis : catAxis,
    yAxis: horizontal ? catAxis : valAxes,
    series,
  } as echarts.EChartsCoreOption
}

/**
 * Render a graph to a PNG data URL using an offscreen ECharts instance.
 * Used by the Canvas to re-draw exported graphs when their source dataset
 * changes, so the figure stays in sync with the data.
 */
export async function renderGraphToDataURL(cfg: PlotConfig): Promise<string> {
  const dataset = useDatasetStore.getState().datasets[cfg.datasetId]
  if (!dataset) return Promise.reject(new Error(`Dataset ${cfg.datasetId} not found`))
  const w = cfg.plotWidth ?? 728
  const h = cfg.plotHeight ?? 600
  const el = document.createElement('div')
  el.style.cssText = `position:absolute;left:-99999px;top:0;width:${w}px;height:${h}px;`
  document.body.appendChild(el)
  // SVG renderer so LaTeX `graphic.image` overlays (title/axis/legend) render
  // reliably; getDataURL rasterizes the SVG to a PNG.
  const chart = echarts.init(el, null, { renderer: 'svg', width: w, height: h })
  const option = await buildGraphOption(dataset, cfg) as Record<string, unknown>
  normalizeFontFamilies(option)
  option.aria = { enabled: false }
  chart.setOption(option as echarts.EChartsCoreOption, { notMerge: true })
  await placeLegendLatexImages(chart, option)
  if (Array.isArray((option as any).graphic) && (option as any).graphic.length) {
    chart.setOption({ graphic: (option as any).graphic } as echarts.EChartsCoreOption, { notMerge: false })
  }
  return new Promise<string>((resolve) => {
    requestAnimationFrame(() => {
      const url = chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: cfg.transparent ? 'transparent' : '#ffffff' })
      chart.dispose()
      if (el.parentNode) el.parentNode.removeChild(el)
      resolve(url)
    })
  })
}

/**
 * Render a 2D graph to a standalone SVG string via ECharts' SVG renderer, for
 * publication-grade vector export (→ PDF/EPS downstream). Returns `null` for
 * 3D plots, which are drawn with WebGL (echarts-gl) and have no SVG form — the
 * caller should fall back to a raster-in-PDF export for those.
 */
/**
 * ECharts writes `fontFamily` straight into the SVG `font-family` attribute,
 * which it quotes with double quotes. If the family list itself contains a
 * double-quoted name (e.g. `"Helvetica Neue"`), the resulting SVG is malformed
 * (`font-family="Arial, "Helvetica Neue", ..."`) and strict XML parsers
 * (cairosvg / libxml2) reject it with "attribute neue has no value". Normalise
 * any double quotes inside font-family values to single quotes so the generated
 * SVG stays well-formed.
 */
function normalizeFontFamilies(node: unknown): void {
  if (Array.isArray(node)) {
    node.forEach(normalizeFontFamilies)
    return
  }
  if (node && typeof node === 'object') {
    for (const key of Object.keys(node)) {
      const val = (node as Record<string, unknown>)[key]
      if (key === 'fontFamily' && typeof val === 'string') {
        ;(node as Record<string, unknown>)[key] = val.replace(/"/g, "'")
      } else {
        normalizeFontFamilies(val)
      }
    }
  }
}

/**
 * Render a 2D graph to a PNG data URL using the CANVAS renderer + ECharts'
 * own `getDataURL()`. This is the same rendering path as the on-screen chart,
 * so axis labels / titles / legends are always present — unlike the SVG
 * renderer + canvg rasterisation path, which silently drops text on some
 * platforms. Used for the PNG export (the most common "save photo" path).
 */
export async function renderGraphToPngDataURL(
  cfg: PlotConfig,
  dpi = 300,
  backgroundColor = '#ffffff',
  width?: number,
  height?: number,
  shapes?: GvShape[],
): Promise<string | null> {
  if (cfg.dimension === '3d') return null
  // Build the EXACT same SVG the (user-confirmed-complete) SVG / TIFF export
  // produces, then rasterise it. Rendering through `renderGraphToSVGString`
  // guarantees the PNG / PDF geometry is pixel-identical to the vector export
  // the user already accepts as "the whole canvas".
  //
  // Why delegate instead of re-rendering our own off-screen chart + calling
  // `chart.getDataURL({ type: 'png' })`? Under the SVG painter zrender's
  // `getDataURL` serialises the root <svg> with a *different* width / height /
  // overflow than `renderToSVGString()` — so the PNG came back as a tiny central
  // crop (axes and axis titles entirely clipped), while the SVG / TIFF path
  // (which uses `renderToSVGString`) was always complete. Reusing the same
  // source removes the discrepancy at its root.
  //
  // Bitmaps must NOT bake the data-note caption into the picture — it belongs
  // to the document's figure metadata, not the image itself.
  const svg = await renderGraphToSVGString({ ...cfg, caption: '' }, width, height, shapes)
  if (!svg) return null
  // pixelRatio ~3 at 300dpi keeps the raster crisp without exploding size.
  const pr = Math.max(1, Math.min(4, dpi / 100))
  // Dynamic import: `vectorExport` pulls in canvg / jsPDF, which must not be
  // dragged into this module's static import graph.
  const { svgToPngDataUrl } = await import('./vectorExport')
  return await svgToPngDataUrl(svg, pr, backgroundColor)
}

export async function renderGraphToSVGString(
  cfg: PlotConfig,
  width?: number,
  height?: number,
  shapes?: GvShape[],
): Promise<string | null> {
  if (cfg.dimension === '3d') return null
  const dataset = useDatasetStore.getState().datasets[cfg.datasetId]
  if (!dataset) return null
  const designW = cfg.plotWidth ?? 728
  const designH = cfg.plotHeight ?? 600
  const w = Math.max(width && width > 0 ? width : designW, designW)
  const h = Math.max(height && height > 0 ? height : designH, designH)
  const el = document.createElement('div')
  el.style.cssText = `position:absolute;left:-99999px;top:0;width:${w}px;height:${h}px;overflow:visible;`
  document.body.appendChild(el)
  // The SVG renderer paints synchronously into the DOM, so no rAF needed.
  const chart = echarts.init(el, null, { renderer: 'svg', width: w, height: h })
  const option = await buildGraphOption(dataset, cfg) as Record<string, unknown>
  normalizeFontFamilies(option)
  // Disable ARIA: zrender does not HTML-escape the generated aria-label, so a
  // data value containing `&`/`>` would yield invalid XML and break export.
  option.aria = { enabled: false }
  // NOTE: previously this block rewrote the grid to `containLabel:true` and
  // dropped the explicit pixel width/height so axis labels would "fit inside"
  // the SVG. That made the exported grid geometry DIVERGE from the on-screen
  // (SVG) render — the legend/title/axis positions are container-relative while
  // the grid box shifted, so the upper region looked wrong after import, and
  // the LaTeX-category-label `convertToPixel` calls were computed against a
  // mismatched grid. We now keep the EXACT same grid option as the on-screen
  // render (buildGraphOption already sizes the grid with label margins inside
  // the w×h box), and instead guard against clipping by forcing the root
  // <svg> to overflow:visible below.

  // ── SVG-specific patch for LaTeX category labels ──────────────────────
  // ECharts' zrender SVG painter silently DROPS rich-text `backgroundColor`
  // images (the canvas renderer paints them via ctx.drawImage; the SVG
  // renderer emits no <image> element and no background fill). The category
  // tick label then appears as raw text (`TiO_2` instead of `TiO₂`). Workaround:
  //   (1) collect the rasterized images from `option._latexCats` + rich,
  //   (2) suppress those category text labels in the formatter (the SVG
  //       wouldn't render them as images anyway),
  //   (3) after rendering, compute pixel positions via `convertToPixel` and
  //       inject <image> elements at the tick-label center positions.
  type LatexEntry = {
    axisIndex: number
    axisKey: 'xAxis' | 'yAxis'
    axisPos: 'top' | 'bottom' | 'left' | 'right'
    categoryName: string
    /** Value passed to `convertToPixel` to locate the label: the category name
     *  for a category axis, or the numeric column position (1-based) for a
     *  value/log axis (e.g. a log X bar chart). */
    coord: string | number
    image: { dataURL: string; w: number; h: number }
    fontSize: number
  }
  const latexEntries: LatexEntry[] = []
  for (const axisKey of ['xAxis', 'yAxis'] as const) {
    const ax = option[axisKey]
    if (!ax) continue
    const arr = Array.isArray(ax) ? ax : [ax]
    arr.forEach((a: any, axisIndex: number) => {
      const cats = a._latexCats as string[] | undefined
      if (!Array.isArray(cats) || cats.length === 0) return
      const rich = a.axisLabel?.rich as Record<string, any> | undefined
      if (!rich) return
      const isCat = a.type === 'category'
      const data = a.data as any[] | undefined
      const pos = a._latexPos as number[] | undefined
      // Category axis needs its `data` string array; a value/log axis (log X bar
      // chart) carries `_latexPos` (numeric column positions) instead.
      if (isCat && !Array.isArray(data)) return
      if (!isCat && !Array.isArray(pos)) return
      const fontSize = typeof a.axisLabel?.fontSize === 'number' ? a.axisLabel.fontSize : 11
      const axisPos = (typeof a.position === 'string'
        ? a.position
        : axisKey === 'xAxis' ? 'bottom' : 'left') as LatexEntry['axisPos']
      for (const name of cats) {
        const idx = isCat ? data!.indexOf(name) : cats.indexOf(name)
        if (idx < 0) continue
        const key = `cat${idx}`
        const r = rich[key]
        const image = r?.backgroundColor?.image
        if (!image) continue
        const coord = isCat ? name : (pos ? pos[idx] : undefined)
        if (coord == null) continue
        latexEntries.push({
          axisIndex,
          axisKey,
          axisPos,
          categoryName: name,
          coord,
          image: { dataURL: image, w: r.width ?? 30, h: r.height ?? 16 },
          fontSize,
        })
      }
    })
  }
  // Suppress LaTeX category text labels in the formatter so the SVG won't
  // emit both the raw text and our injected image (the text underneath is
  // visually masked but still bloats the file).
  if (latexEntries.length > 0) {
    for (const axisKey of ['xAxis', 'yAxis'] as const) {
      const ax = option[axisKey]
      if (!ax) continue
      const arr = Array.isArray(ax) ? ax : [ax]
      for (const a of arr) {
        // Only category axes use this text-suppression pass. Value/log axes
        // (e.g. a log X bar chart) carry their own inline formatter that maps the
        // numeric column position to a rich-image LaTeX label — clobbering it
        // here would drop the subscripts, so leave those untouched.
        if ((a as any).type !== 'category') continue
        const cats = (a as any)._latexCats as string[] | undefined
        if (!Array.isArray(cats) || cats.length === 0) continue
        const origFmt = (a as any).axisLabel?.formatter
        ;(a as any).axisLabel = {
          ...(a as any).axisLabel,
          formatter: (value: any, index: number) => {
            if (typeof value === 'string' && cats.indexOf(value) >= 0) return ''
            if (typeof origFmt === 'function') return origFmt(value, index)
            return value
          },
        }
      }
    }
  }
  // ── End SVG-specific patch ────────────────────────────────────────────

  chart.setOption(option as echarts.EChartsCoreOption, { notMerge: true })

  // Legend LaTeX labels are rendered natively by ECharts via
  // `legend.textStyle.rich[].backgroundColor.image` (set up in
  // `decorateLatexLegend` before setOption), so no post-render overlay is
  // needed — `placeLegendLatexImages` is a no-op retained for symmetry with
  // the on-screen render path.
  await placeLegendLatexImages(chart, option)
  if (Array.isArray((option as any).graphic) && (option as any).graphic.length) {
    chart.setOption({ graphic: (option as any).graphic } as echarts.EChartsCoreOption, { notMerge: false })
  }

  // Compute pixel positions for each LaTeX category, then build <image> XML
  // to inject before `</svg>`. Note: `convertToPixel({xAxisIndex:N}, value)`
  // returns ONLY the axis coord (a single number for xAxis) when no yAxis
  // is specified — we need both axes to get the cartesian [x,y] so the
  // image can be centered on the tick label position. For xAxis-category +
  // yAxis-value the cartesian value is `[categoryName, 0]` (y=0 maps to the
  // axis line); the label is rendered just outside the axis, so we add a
  // fontSize-derived offset to move from the axis line to the label center.
  const imageXmls: string[] = []
  if (latexEntries.length > 0) {
    for (const e of latexEntries) {
      let pixel: [number, number] | null = null
      try {
        const finder =
          e.axisKey === 'xAxis'
            ? { xAxisIndex: e.axisIndex, yAxisIndex: 0 }
            : { xAxisIndex: 0, yAxisIndex: e.axisIndex }
        const val =
          e.axisKey === 'xAxis'
            ? [e.coord, 0]
            : [0, e.coord]
        pixel = chart.convertToPixel(finder as any, val as any) as unknown as [number, number] | null
      } catch {
        /* axis not laid out yet — skip */
      }
      if (!pixel || !Number.isFinite(pixel[0]) || !Number.isFinite(pixel[1])) continue
      const offset = e.fontSize + 4
      let cx = pixel[0]
      let cy = pixel[1]
      if (e.axisKey === 'xAxis') {
        cy = e.axisPos === 'top' ? cy - offset : cy + offset
      } else {
        cx = e.axisPos === 'right' ? cx + offset : cx - offset
      }
      const x = cx - e.image.w / 2
      const y = cy - e.image.h / 2
      const du = e.image.dataURL
      if (du.startsWith('data:image/svg+xml')) {
        // Inline the TRUE VECTOR formula SVG directly (don't reference it via
        // `<image href>` — many pro vector editors like Inkscape
        // can't rasterize a nested SVG data-URI and would show nothing). We
        // scope MathJax' glyph `<defs>` ids with a per-formula prefix to avoid
        // cross-formula `id` collisions when several formulas are inlined.
        const raw = decodeURIComponent(du.slice(du.indexOf(',') + 1))
        const prefix = `f${imageXmls.length}_`
        const scoped = raw
          .replace(/id="([^"]+)"/g, (_m, id) => `id="${prefix}${id}"`)
          .replace(/(href|xlink:href|url\()="#([^"]+)"/g, (_m, p, id) => `${p}="#${prefix}${id}"`)
        imageXmls.push(
          `<g transform="translate(${x.toFixed(2)},${y.toFixed(2)})">${scoped}</g>`,
        )
      } else {
        // PNG fallback (3D / canvas renderer export) — `<image href>` is fine.
        imageXmls.push(
          `<image href="${du}" xlink:href="${du}" x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${e.image.w}" height="${e.image.h}"/>`,
        )
      }
    }
  }

  let svg = (chart as unknown as { renderToSVGString: () => string }).renderToSVGString()
  // Keep the SAME grid geometry as the on-screen (SVG) render so the exported
  // figure is faithful. Axis labels are drawn in the margins inside the w×h box
  // (buildGraphOption reserves label space), so nothing is lost — but force the
  // root <svg> to overflow:visible as cheap insurance against any edge case.
  svg = svg.replace(/<svg([^>]*)>/i, (m: string, attrs: string) => {
    if (/\boverflow\s*=\s*["']/i.test(attrs)) {
      return m.replace(/\boverflow\s*=\s*["']hidden["']/i, 'overflow="visible"')
    }
    return `<svg${attrs} overflow="visible">`
  })
  chart.dispose()
  if (el.parentNode) el.parentNode.removeChild(el)

  // ── Inject annotation shapes (GraphViewer shape tools) ────────────────
  // These are authored in the exact same plotW×plotH coordinate space as the
  // chart SVG (the ECharts container size w×h), so they map 1:1 with no extra
  // scale transform. Combined with the LaTeX <image> overlays below.
  const shapeXmls = renderShapesToSvg(shapes ?? [])
  if (imageXmls.length > 0 || shapeXmls.length > 0) {
    return svg.replace(/<\/svg>\s*$/, `${imageXmls.join('')}${shapeXmls}</svg>`)
  }
  return svg
}
