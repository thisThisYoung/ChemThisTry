/** Built-in document types. `flowviewer` is the Flow plugin's runtime type
 *  (legacy `.ctt` values `diagram` / `drawer` / `flow` migrate to it on load). */
export type DocType = 'sheet' | 'graph' | 'sketch' | 'molecule' | 'canvas' | 'article' | 'flowviewer'

/**
 * Any document type: built-in types + new string types registered by plugins.
 * Uses `(string & {})` instead of bare `string` so it still compares with literals.
 */
export type AnyDocType = DocType | (string & {})

/** A folder in the Project Explorer tree. Folders nest arbitrarily (a folder's
 *  parent is `parentId`, or null for a top-level folder). `childOrder` holds the
 *  ordered ids of the folder's children — both sub-folder ids and doc ids — so
 *  display order is explicit and stable across reloads. */
export interface ProjectFolder {
  id: string
  name: string
  parentId: string | null
  childOrder: string[]
}

/** How the Project Explorer orders documents (and folders' children). */
export type ExplorerSortKey = 'manual' | 'name' | 'type' | 'created'
export type ExplorerSortDir = 'asc' | 'desc'
export interface ExplorerSort {
  key: ExplorerSortKey
  dir: ExplorerSortDir
}

export interface ProjectDoc {
  id: string
  type: AnyDocType
  name: string
  modified: boolean
  /** Epoch-ms creation timestamp. Used for the "created" sort key and audit. */
  createdAt: number
  /** Folder this document lives in; null = project root. */
  folderId: string | null
  /** Only present on `graph` docs created from the DataViewer Plot Console. */
  binding?: GraphBinding
  /** Persisted full plot configuration for `graph` docs (titles, log scales,
   *  curve-fit overlays, layer visibility). Written back by GraphViewer so the
   *  figure is restored exactly when the project is reloaded. */
  plotConfig?: PlotConfig
  /** Persisted molecule (MOLfile V2000) for `sketch` docs, so the drawing survives tab switches. */
  structure?: string
  /** Full-fidelity Ketcher JSON (KET) for `sketch` docs. The V2000 MOL in
   *  `structure` cannot represent text annotations / simple objects (arrows,
   *  rectangles), so this parallel copy is what the Sketcher actually reloads.
   *  `structure` is kept for the Canvas "linked figure" redraw (RDKit only
   *  parses MOL) and as a portable chemistry interchange format. */
  structureKet?: string
  /** Ketcher viewport state (zoom + scroll offset JSON) for `sketch` docs. Persists alongside structure. */
  sketcherView?: string
  /** Persisted Sketcher settings-panel object (full Ketcher options schema) for
   *  `sketch` docs. Restored on `.ctt` reload so the user's drawing preferences
   *  survive a project save/open. Mirrors the global localStorage key. */
  sketcherSettings?: Record<string, unknown>
  /** Persisted Sketcher drawing-style mode for `sketch` docs. Drives the
   *  `default` vs `acs1996` chemical-style rendering and is restored on reload. */
  sketcherStyle?: 'default' | 'acs1996'
  /** Persisted Fabric canvas JSON for `canvas` docs (objects only; the page border is excluded). */
  content?: string
  /** Persisted 3D scene for `molecule` docs: canonical .mlcl envelope (structure + view). */
  molecule?: MoleculeDoc
  /** Persisted React Flow diagram model for `flow` docs, stored as a JSON
   *  string `{ "nodes": [...], "edges": [...] }` (Node/Edge objects from
   *  @xyflow/react). Legacy draw.io (diagrams.net) XML is no longer produced;
   *  if an old .ctt still carries `<mxGraphModel` XML it is treated as empty. */
  flow?: string
  /** Free-form auxiliary declaration for the document (image caption /
   *  figure note, source provenance, etc.). Surfaced in the viewer's
   *  "附加信息" (Extra Info) popover rather than cluttering the main UI. */
  note?: string
  /** Raw Markdown source for `article` docs — the single source of truth for
   *  the document's prose. Both editor modes (Obsidian-style source live
   *  preview, and Word-style page WYSIWYG) read/write this same string, so the
   *  two views can never diverge. Page geometry lives separately in
   *  `articleLayout`, because Markdown cannot express physical page layout. */
  mdText?: string
  /** Page geometry for `article` docs (page size, margins, header/footer
   *  templates, manual page-break preference). Persisted separately from
   *  `mdText` so the prose stays a clean, portable Markdown string. */
  articleLayout?: ArticleLayout
  /** Inherited "附加信息" blocks for `canvas` docs: one chunk per figure
   *  exported to this canvas from another viewer (GraphViewer / Sketcher /
   *  Moleculer / FlowViewer). Each block carries the source figure's 附加信息
   *  text and data snapshot and can be edited / deleted / used to re-select
   *  its figures on the canvas as a whole. See CanvasNoteChunk below. */
  noteChunks?: CanvasNoteChunk[]
}

/** One block of inherited "附加信息" (Extra Info) on a `canvas` document. Every
 *  figure exported to the canvas from another viewer lands as exactly ONE
 *  chunk, so N imported figures produce N independently editable / deletable
 *  blocks instead of one merged text blob. `note` is the source figure's
 *  附加信息 text (image caption / declaration); `data` is its data snapshot
 *  (chart data TSV, SMILES list, molecule source, flow abstraction). Legacy
 *  canvases only have the free-form `note` string — chunks are optional and
 *  always additive. */
export interface CanvasNoteChunk {
  id: string
  /** Which viewer produced the exported figure. 'manual' = typed by hand. */
  kind: 'graph' | 'sketch' | 'molecule' | 'flow' | 'manual'
  /** Source document the figure came from (absent for anonymous exports). */
  sourceDocId?: string
  /** Display name of the source document, snapshotted at export time. */
  sourceDocName?: string
  /** 附加信息 text inherited from the source figure (image caption / note). */
  note: string
  /** Data snapshot inherited from the source figure (TSV / SMILES / source / text abstract). */
  data?: string
  /** Epoch-ms timestamps (creation and last in-place content update). */
  createdAt: number
  updatedAt: number
  /** Set when the user edits the note text by hand — the note then stops
   *  following the source document on sync (#1373); the data snapshot keeps
   *  syncing. Cleared only when the chunk is re-created. */
  noteEdited?: boolean
}

/** Page geometry for `article` docs. Kept separate from `mdText` (the prose
 *  source of truth) because Markdown has no notion of physical page layout. */
export interface ArticleLayout {
  /** Physical page size preset. */
  pageSize: 'A4' | 'Letter'
  /** Page margins in millimetres (top/right/bottom/left). */
  margins: { top: number; right: number; bottom: number; left: number }
  /** Optional header template; supports {{title}}, {{page}}, {{date}}. */
  headerTpl?: string
  /** Optional footer template; supports {{title}}, {{page}}, {{date}}. */
  footerTpl?: string
  /** Whether `---` horizontal rules in the source force a page break. */
  pageBreakOnHr: boolean
  /** Number of equal-width text columns per page (Word-style; default 1). */
  columns?: 1 | 2 | 3
}

/** One atom's per-atom override (set via the Moleculer Outliner). */
export interface AtomOverride {
  color?: string
  scale?: number
  visible?: boolean
}

/**
 * Full view state for a molecule — serialized into the `.mlcl` format and
 * stored inside ProjectDoc.molecule.view so the 3D scene is restored exactly
 * when the tab is re-opened or the project is reloaded.
 */
export interface MoleculeView {
  style: 'ballstick' | 'sphere' | 'stick' | 'line' | 'cartoon' | 'ribbon'
  atomScale: number
  bondRadius: number
  colorScheme: 'cpk' | 'uniform' | 'chain'
  uniformColor: string
  showUnitCell: boolean
  showAxes: boolean
  spin: boolean
  spinSpeed: number
  bgColor: string
  showAtoms: boolean
  showBonds: boolean
  showPolyhedra: boolean
  showBoundaryAtoms: boolean
  showAtomLabels: boolean
  showAtomIndices: boolean
  cellLineWidth: number
  bondVis: Record<string, boolean>
  /** Per-polyhedron-centre visibility (serial → false hides that polyhedron). */
  polyVis?: Record<number, boolean>
  atomOverrides: Record<number, AtomOverride>
  surface: 'none' | 'sas' | 'ses' | 'vdw'
  surfaceOpacity: number
  /** Rendering style (outline), distinct from the molecular representation in
   *  `style`. */
  renderStyle: 'standard' | 'outline'
  /** Edge-outline color, used when `renderStyle` is `outline`. */
  outlineColor: string
  /** Edge-outline width (3Dmol outline `width` param; default 0.1). */
  outlineWidth: number
  selected: number[]
  /** Display-time supercell replication (a×b×c), default [1,1,1]. */
  supercell?: [number, number, number]
  /** Fractional-coordinate display range [xmin,xmax,ymin,ymax,zmin,zmax]. */
  boundary?: [number, number, number, number, number, number]
  /** Display-only cutoff planes (hkl + distance from origin). */
  cutoffPlanes?: Array<{
    h: number
    k: number
    l: number
    distance: number
    unit: 'd' | 'A'
    sym: boolean
  }>
  /** ORTEP thermal ellipsoids from CIF anisotropic displacement parameters. */
  showThermalEllipsoids?: boolean
  /** Ellipsoid probability contour (0.3 / 0.5 / 0.9). */
  ellipsoidProbability?: number
  /** Scale factor for the on-screen coordinate-axes compass (default 2.0). */
  axesScale?: number
  /** Opaque camera state from 3Dmol.getView(). Survives tab switches + reload. */
  camera?: number[]
  /** Active frame of a multi-frame document (0-based). Omitted for single
   *  structures; restored after a multi-frame model finishes loading. */
  frame?: number
  selectedBonds: string[]
  measurements: Array<{
    id: number
    type: 'select' | 'distance' | 'angle' | 'dihedral' | 'addH' | 'deleteAtom' | 'fragment'
    atoms: Array<{ serial: number; x: number; y: number; z: number; elem: string }>
    value: number
  }>
}

/**
 * A "broken" (truncated) axis segment. When both `from` and `to` are finite
 * numbers with `from < to`, the axis is folded: the numeric interval
 * (from, to) is collapsed to zero width and everything above `to` is shifted
 * down by `(to - from)`. A break marker (double-slash parallelogram) is drawn
 * at the fold boundary. If either bound is missing/invalid, no break applies.
 */
export interface AxisBreak {
  from: number
  to: number
}

/**
 * Independent settings for the RIGHT Y axis in a dual-axis plot. Mirrors the
 * left-axis flat fields (yLabel / yLog / yMin / yMax / yBreak / yTickAnchor /
 * yTickStep) so the two axes can be configured separately. Absent → the right
 * axis falls back to sensible defaults (no title, linear, auto-range, no break,
 * auto ticks) and reads its series from the columns assigned via `yAxisSide`.
 */
export interface YAxisSettings {
  /** Right-axis title (轴标题). Empty / undefined → derived from series labels. */
  label?: string
  /** Logarithmic right Y axis (requires all right-axis values > 0). */
  log?: boolean
  /** Manual right-axis extents. Empty / undefined → auto-fit to right data. */
  min?: number
  max?: number
  /** Broken-axis segment on the right Y. Active only when from & to are valid. */
  break?: AxisBreak
  /** Tick anchor (a guaranteed tick value) + spacing on the right Y axis.
   *  Same semantics as the left-axis tick controls. */
  tickAnchor?: number
  tickStep?: number
}

/** Explicit bond using 1-based positions into the structure's atom list. */
export type ExplicitBond = { i: number; j: number; order?: number }

/** Structure portion of an .mlcl scene: a standard structure format + optional explicit bonds. */
export interface MlclMolecule {
  text: string
  format: string
  bonds?: ExplicitBond[]
}

/** Canonical .mlcl document — also the on-disk shape of `doc.molecule`. */
export interface MlclDoc {
  format: 'mlcl'
  version: 1
  molecule: MlclMolecule
  view?: MoleculeView
}

/** Legacy flat shape kept only for backwards compatibility with old .ctt files / callers. */
export interface LegacyMoleculeDoc {
  text: string
  format: string
  view?: MoleculeView
  bonds?: ExplicitBond[]
}

export type MoleculePayload = MlclDoc | LegacyMoleculeDoc
/** Canonical alias used by ProjectDoc.molecule. */
export type MoleculeDoc = MlclDoc

/** Describes how a GraphViewer is bound to a dataset (set by the Plot Console). */
export interface GraphBinding {
  datasetId: string
  xCol: string
  yCols: string[]
  chartType: 'scatter' | 'line' | 'scatter-line' | 'step' | 'bar' | 'stacked-bar' | 'area' | 'stacked-area' | 'histogram' | 'errorbar' | 'scatter3d' | 'surface' | 'box' | 'heatmap' | 'pie' | 'funnel' | 'bubble' | 'bar-cat' | 'grouped-bar' | 'radar'
  /** 2D vs 3D plot. Absent → '2d' (legacy data). */
  dimension?: '2d' | '3d'
  /** Z-axis column id, only used when dimension === '3d'. */
  zCol?: string
  /** Per-Y-column axis assignment for dual-axis plots. Absent → left axis. */
  yAxisSide?: Record<string, 'left' | 'right'>
  /** Independent settings for the RIGHT Y axis (title / log / range / break /
   *  ticks). Absent → defaults. The left axis keeps using the flat y* fields. */
  yAxisR?: YAxisSettings
  /** Per-Y-column error-bar column mapping (yColId → errorColId). Absent → none. */
  errorCols?: Record<string, string>
  /** X-axis error-bar column (symmetric ± error on every X data point).
   *  Absent → no X error bars. Rendered for point-like 2D series. */
  xErrorCol?: string
  /** Per-Y-column "point style by label" mapping (yColId → labelColId). When
   *  set, each data point's marker colour/shape follows the label column's
   *  cell value (one style per distinct label, first-seen order). Absent →
   *  uniform series style. */
  labelCols?: Record<string, string>
  /** Per-Y-column dataset override for multi-sheet graphs. yColId → datasetId.
   *  Absent → all Y columns sourced from the primary dataset. */
  seriesDatasets?: Record<string, string>
  /** Logarithmic X / Y axis (requires all plotted values > 0). */
  xLog?: boolean
  yLog?: boolean
  /** Logarithmic Z axis (3D plots only). Requires all Z values > 0. */
  zLog?: boolean
  /** Manual axis extents. Empty / undefined → auto-fit to data. */
  xMin?: number
  xMax?: number
  yMin?: number
  yMax?: number
  /** Z-axis extents (3D plots only). Empty / undefined → auto-fit to data. */
  zMin?: number
  zMax?: number
  /** Which of the four box axes to draw (top/bottom/left/right). See PlotConfig.axes. */
  axes?: { top?: boolean; bottom?: boolean; left?: boolean; right?: boolean }
  /** Broken-axis segment on X / Y. Active only when both from & to are valid. */
  xBreak?: AxisBreak
  yBreak?: AxisBreak
  /** Tick anchor (a guaranteed tick value) + spacing on X. Ticks are drawn at
   *  exactly `anchor ± k·step` (both directions) within [xMin, xMax]; the
   *  explicit xMin/xMax range is always preserved. When xMin is empty the lower
   *  bound snaps DOWN to the nearest anchor-grid tick so the anchor is shown.
   *  Step still applies while an X break is active — only the ticks inside the
   *  truncated gap are hidden. */
  xTickAnchor?: number
  xTickStep?: number
  /** Tick anchor + spacing on the left Y axis. Same semantics as X. */
  yTickAnchor?: number
  yTickStep?: number
  /** Tick-label rotation angle (degrees, -90…90) for the X / Y (left) axis.
   *  Absent → keep the chart-type default (e.g. a categorical-bar / box /
   *  histogram X axis auto-rotates to 45° when there are many categories). */
  xLabelRotate?: number
  yLabelRotate?: number
  /** Saved 3D camera angle (echarts-gl grid3D). Survives tab switches + project reload. */
  viewControl?: { alpha: number; beta: number; distance: number }
  /** Saved 2D dataZoom slider range. Survives tab switches + project reload. */
  dataZoom?: Array<{ start: number; end: number }>
  /** Nonlinear curve-fit overlay produced by the Python sidecar (scipy). */
  fitOverlay?: FitOverlay | null
  /** Stack position of the fit overlay: number of series rendered BELOW it
   *  (0 = bottom of the layer stack, yCols.length = top). Drives z-order. */
  fitOrder?: number
}

/**
 * Result of a nonlinear curve fit, persisted with the graph so the fitted
 * curve overlay survives reloads and is re-rendered from data.
 */
export interface FitOverlay {
  id: string
  model: string
  name: string
  equation: string
  params: Record<string, number>
  errors: Record<string, number>
  /** Names of parameters held fixed during the fit (excluded from optimisation). */
  fixedParams?: string[]
  r2: number
  n: number
  /** Dense X samples spanning the data range (for a smooth fitted curve). */
  x: number[]
  /** Fitted Y values aligned with `x`. */
  y: number[]
}

/** Structured curve-fit result returned by the Python sidecar (scipy). */
/**
 * A single anchor point of a spectral baseline, in DATA space (chart-axis
 * coordinates, not pixels).
 */
export interface BaselinePoint {
  x: number
  y: number
}

/**
 * Spectral baseline model. See `BaselineOverlay`.
 * - `linear`     straight line through the first & last anchor (extrapolated
 *                beyond the segment so it spans the whole series).
 * - `poly`       least-squares polynomial of order `polyOrder` (default 2).
 * - `spline`     natural cubic spline through all anchors.
 * - `rubberband` automatic background = lower convex hull of the spectrum
 *                between the first & last anchor (Avantage/CasaXPS "rubber band").
 * - `shirley`    automatic XPS Shirley iterative background between the first &
 *                last anchor.
 */
export type BaselineModel = 'linear' | 'poly' | 'spline' | 'rubberband' | 'shirley'

/**
 * Spectral baseline overlay (XPS / Avantage-style). A curve fit through a set
 * of anchor points in DATA space, drawn as a dashed line over its source
 * series and (optionally) subtracted from it to produce a corrected series.
 *
 * For `linear`/`poly`/`spline` the anchors ARE the curve. For `rubberband`/
 * `shirley` only the first & last anchor bound the region; the curve itself is
 * computed from the source spectrum. Stored in data coordinates (not chart
 * pixel space) so the line tracks the axes under zoom / pan / dataZoom.
 *
 * v1 stored a bare `linear` line via legacy `x0/y0/x1/y1`; these are kept as
 * optional fields and migrated to `points` at load (see normalizeBaseline in
 * graphRender.ts) so previously saved linear baselines keep working.
 */
export interface BaselineOverlay {
  id: string
  /** Y-column id the baseline is drawn over and (optionally) subtracted from. */
  seriesId: string
  /** Baseline model (see `BaselineModel`). */
  model: BaselineModel
  /** Anchor points in DATA space. Defines the curve for linear/poly/spline;
   *  bounds the region for rubberband/shirley. */
  points: BaselinePoint[]
  /** Polynomial order for `model: 'poly'` (>=1). Default 2. */
  polyOrder?: number
  /** Line color of the baseline overlay. */
  color: string
  /** Layer visibility (Outliner "隐藏" writes false). Absent → shown. */
  visible?: boolean
  /** Layer lock (Outliner "锁定" writes true). */
  locked?: boolean
  /** When true, a corrected series (raw − baseline) is added to the plot. */
  subtracted?: boolean
  /** Legacy v1 anchors — migrated to `points` at load; do not rely on directly. */
  x0?: number
  y0?: number
  x1?: number
  y1?: number
}

/**
 * Spectral derivative overlay (discrete finite-difference dy/dx of a single
 * data series). Renders a derivative curve overlaid on the chart, aligned to
 * the source series' X axis. The curve is computed on the fly from the source
 * column (see `computeDeriv` in lib/graphRender), so no sampled points are
 * stored here — only the parameters needed to recompute it.
 *
 * - `order`  1 = first derivative (dy/dx), 2 = second derivative.
 * - `smoothWindow` optional odd moving-average window (≥3) applied to the Y
 *   column before differencing, to suppress noise. `0`/`undefined` = none.
 */
export interface DerivOverlay {
  id: string
  /** Y-column id the derivative is computed from. */
  seriesId: string
  /** Derivative order: 1 = first derivative, 2 = second derivative. */
  order: 1 | 2
  /** Optional smoothing window (odd ≥3) applied before differencing. 0/undefined = none. */
  smoothWindow?: number
  /** Line color of the derivative overlay. */
  color: string
  /** Layer visibility (Outliner "隐藏" writes false). Absent → shown. */
  visible?: boolean
  /** Layer lock (Outliner "锁定" writes true). */
  locked?: boolean
}

/**
 * Tangent-line overlay. Draws a straight line y = y0 + slope·(x − x0) through
 * the tangent point (x0, y0) on a single data series, where the local slope is
 * the first derivative at x0 (computed live from the source column via
 * `computeTangent` in lib/graphRender — so the line is NOT stored, only the
 * parameters needed to recompute it). Unlike baselines/derivs, the tangent is
 * anchored at a user-chosen data-X (`x`), not the whole curve.
 */
export interface TangentOverlay {
  id: string
  /** Y-column id the tangent is drawn over. */
  seriesId: string
  /** X position (data space) of the tangent point. */
  x: number
  /** Line color of the tangent overlay. */
  color: string
  /** Layer visibility (Outliner "隐藏" writes false). Absent → shown. */
  visible?: boolean
  /** Layer lock (Outliner "锁定" writes true). */
  locked?: boolean
}

export interface FitResult {
  model: string
  name: string
  equation: string
  params: Record<string, number>
  errors: Record<string, number>
  fixedParams?: string[]
  r2: number
  n: number
  x: number[]
  y: number[]
}

/**
 * A full, serialisable snapshot of a graph's plot configuration. Captured at
 * export time so the Canvas can re-render the figure (via lib/graphRender)
 * when the source dataset changes — without depending on the GraphViewer's
 * local UI state. Also persisted back onto the graph doc (ProjectDoc.plotConfig)
 * so titles, log scales and curve fits survive a project reload.
 */
/** Marker shapes available for a data series. `none` hides the point marker. */
export type MarkerShape =
  | 'circle' | 'square' | 'roundRect' | 'triangle' | 'diamond'
  | 'pin' | 'arrow'
  | 'emptyCircle' | 'emptySquare' | 'emptyTriangle' | 'emptyDiamond'
  | 'none'
/** Line dash style for a series. */
export type LineType = 'solid' | 'dashed' | 'dotted'

/**
 * Chart types that make sense *per series* (they all share the same X/Y axes).
 * Whole-graph types (pie, heatmap, box, funnel, bubble, histogram, surface,
 * scatter3d) are not allowed here — they are handled at the graph level.
 */
export type SeriesChartType =
  | 'scatter' | 'line' | 'scatter-line' | 'step'
  | 'bar' | 'stacked-bar' | 'area' | 'stacked-area' | 'errorbar'

/** Label list for the per-series "Type" dropdown in the UI. */
export const SERIES_CHART_TYPES: { value: SeriesChartType; label: string }[] = [
  { value: 'scatter', label: 'Scatter' },
  { value: 'line', label: 'Line' },
  { value: 'scatter-line', label: 'Scatter+Line' },
  { value: 'step', label: 'Step' },
  { value: 'bar', label: 'Bar' },
  { value: 'stacked-bar', label: 'Stacked Bar' },
  { value: 'area', label: 'Area' },
  { value: 'stacked-area', label: 'Stacked Area' },
  { value: 'errorbar', label: 'Error Bar' },
]

/** Per-series appearance overrides, keyed by Y-column id. Unset fields fall
 *  back to the default palette / defaults at render time. */
export interface SeriesStyle {
  color?: string
  marker?: MarkerShape
  markerSize?: number
  /** Whether to draw point markers. Falls back to chart-type default. */
  showMarker?: boolean
  lineType?: LineType
  lineWidth?: number
  /** Smooth (spline) the line instead of straight segments. */
  smooth?: boolean
  /**
   * Vertical-axis offset (in the series' own Y-axis data units) applied to every
   * data point of this series. Shifts the series up/down relative to its Y axis
   * without touching the axis range, the data, or other series. 0 / undefined = no offset.
   */
  yOffset?: number
  /**
   * Override the chart type for THIS series only (e.g. graph is Line but this
   * one is a Bar). Falls back to the graph's global `chartType` when unset.
   * Only in-axis 2D types are valid.
   */
  chartType?: SeriesChartType
  /** Display name override for the series (Outliner rename). Falls back to the column name. */
  name?: string
}

/** Per-graph options for statistical chart types (box / histogram / bar-cat). */
export interface StatOptions {
  /** Fixed bin count (only used when binMethod === 'fixed'). */
  bins?: number
  /** Histogram binning strategy. */
  binMethod?: 'sturges' | 'scott' | 'fd' | 'fixed'
  /** Overlay a normal-density curve on the histogram (scaled to counts). */
  norm?: boolean
  /** Box plot: mark each group's mean. */
  showMean?: boolean
  /** Box plot: draw individual outliers beyond the 1.5·IQR whiskers. */
  outliers?: boolean
  /** Categorical bar: which error bar to draw on the mean. */
  errorType?: 'sd' | 'se' | 'none'
}

/** Per-graph bar-chart visual options (geometry / appearance / numeric labels).
 *  Applies to bar / stacked-bar / bar-cat / grouped-bar. Unset fields fall back
 *  to the scientific defaults at render time (best-fit width, blue fill, no
 *  labels). Mirrors `StatOptions` — a single optional sub-object on PlotConfig. */
export interface BarOptions {
  /** Explicit bar width (px). Absent → ECharts best-fit. */
  width?: number
  /** Max bar width (px or a percentage string like '60%'). Absent → per-type default. */
  maxWidth?: number | string
  /** Min bar width (px). Absent → ECharts default. */
  minWidth?: number | string
  /** Gap between category slots, as a percentage string (e.g. '20%'). */
  categoryGap?: string
  /** Gap between side-by-side bars within a category (grouped), e.g. '30%'. */
  gap?: string
  /** Bar corner radius (px). */
  borderRadius?: number
  /** Bar border color. */
  borderColor?: string
  /** Bar border width (px). */
  borderWidth?: number
  /** Bar fill opacity (0–1). */
  opacity?: number
  /** Draw a light background track behind each bar. */
  showBackground?: boolean
  /** Background track color (only when showBackground is set). */
  background?: string
  /** Draw the numeric value label on each bar. */
  labelShow?: boolean
  /** Label position relative to the bar. */
  labelPosition?: 'top' | 'inside' | 'bottom' | 'left' | 'right'
  /** Label rotation (deg). */
  labelRotate?: number
  /** Label decimal precision. <0 or undefined → full precision. */
  labelPrecision?: number
  /** Label text color. */
  labelColor?: string
  /** Label font size (px). */
  labelFontSize?: number
  /** Render bars horizontally (swap the X/Y axis roles). */
  horizontal?: boolean
}

/**
 * Reusable visual theme for a graph. Captured by plot templates (GV-11) so a
 * saved style can re-apply fonts, colors and palette in one click. All fields
 * are optional — when absent the renderer falls back to the scientific default
 * (black axes, light-grey grid, the standard 5-color palette, white background).
 */
export interface PlotTheme {
  /** Base font family for axis labels, legend and title. */
  fontFamily?: string
  /** Base font size (px) for axis labels / legend. */
  fontSize?: number
  /** Title font size (px). */
  titleFontSize?: number
  /** Axis label (x/y/z axis name) font size (px). */
  axisLabelFontSize?: number
  /** Title text color. */
  titleColor?: string
  /** Axis line / tick / label color. */
  axisColor?: string
  /** Grid line color. */
  gridColor?: string
  /** Plot background color (white by default; dark themes set a dark color). */
  backgroundColor?: string
  /** Series color palette, applied in order (wraps around). */
  palette?: string[]
}

/** Shape kinds available in the GraphViewer "add shape" tool (mirrors the
 *  core geometry + text set from the Canvas viewer). Arrows/lines store their
 *  second endpoint as (x + w, y + h); rect/ellipse/text use (x, y) as the
 *  top-left of the bounding box. All coordinates are in chart pixel space
 *  (0..plotWidth, 0..plotHeight) so they scale with the chart's zoom. */
export type GvShapeType = 'rect' | 'ellipse' | 'arrow' | 'line' | 'text'

/** Per-character rich-text style for GraphViewer text shapes. Mirrors the way
 *  Canvas/Fabric stores `setSelectionStyles` per glyph: each entry describes the
 *  style of one character and is applied independently so a formatting toggle can
 *  affect only a selection or the text after the caret — never the whole label.
 *  `super`/`sub` are boolean flags; the actual smaller font size (`base * 0.6`)
 *  and baseline shift are computed at render time, so cancelling a super/sub
 *  perfectly restores the original size and repeated toggles never shrink it. */
export type GvCharStyle = {
  fontWeight?: string
  fontStyle?: string
  underline?: boolean
  super?: boolean
  sub?: boolean
}

export interface GvShape {
  id: string
  type: GvShapeType
  /** Top-left X of the bounding box, or the start X for line/arrow (chart px). */
  x: number
  /** Top-left Y of the bounding box, or the start Y for line/arrow (chart px). */
  y: number
  /** Width, or the X delta (dx) for line/arrow (chart px). */
  w: number
  /** Height, or the Y delta (dy) for line/arrow (chart px). */
  h: number
  /** Fill color for rect/ellipse (and text color). Ignored for line/arrow. */
  fill: string
  /** Stroke / outline color (also the line/arrow color and text color). */
  stroke: string
  /** Stroke width in chart px. */
  strokeWidth: number
  /** Text content (text shape only). */
  text?: string
  /** Font size in chart px (text shape only). */
  fontSize?: number
  /** Font weight for text shapes: 'bold' | 'normal' (mirrors Canvas). */
  fontWeight?: string
  /** Font style for text shapes: 'italic' | 'normal' (mirrors Canvas). */
  fontStyle?: string
  /** Horizontal alignment of the text inside the shape's box (text shapes only).
   *  The box spans `x … x + w`, so centre/right visibly move the label — same
   *  semantics as Canvas/Fabric `textAlign` on a fixed-width Textbox.
   *  Absent → 'left'. */
  align?: 'left' | 'center' | 'right'
  /** Underline flag for text shapes (mirrors Canvas). */
  underline?: boolean
  /** Baseline shift for text shapes: < -1 = superscript, > 1 = subscript,
   *  otherwise normal. Mirrors Canvas's deltaY convention. Legacy field — new
   *  code drives super/sub through `charStyles` / the `super` / `sub` flags. */
  deltaY?: number
  /** Per-character style runs, one entry per character of `text`. When present,
   *  the renderer splits the text into runs and applies each glyph's style
   *  independently. Absent ⇒ the whole-object fields below are the uniform style.
   *  Mirrors Canvas/Fabric per-glyph `setSelectionStyles`. */
  charStyles?: GvCharStyle[]
  /** Whole-object super/subscript flag (used as the default style for characters
   *  that have no entry in `charStyles`, and for the labels on freshly created
   *  text shapes). Toggling this only flips a boolean — it never rewrites the
   *  stored font size, so cancelling restores the original size. */
  super?: boolean
  sub?: boolean
  /** Rotation in degrees, clockwise (screen coords). 0 = upright. */
  angle?: number
  /** Opacity 0..1 (1 = fully opaque). */
  opacity?: number
  /** Stroke dash pattern (line style). */
  dash?: 'solid' | 'dashed' | 'dotted'
  /** Stroke line cap (end-cap style) for line/arrow/text strokes. */
  lineCap?: 'butt' | 'round' | 'square'
  /** Arrowhead type (line/arrow only). Mirrors Canvas ARROW_TYPES. */
  arrowType?: string
  /** Arrowhead size at the start endpoint (line/arrow only). 0 = none. */
  arrowStart?: number
  /** Arrowhead size at the end endpoint (line/arrow only). 0 = none. */
  arrowEnd?: number
  /** Corner radius in chart px (rect only). */
  cornerRadius?: number
  /** Layer visibility. `undefined` / `true` = shown, `false` = hidden
   *  (the Outliner "隐藏" toggle writes `false`; ShapeOverlay skips it). */
  visible?: boolean
  /** Layer lock. `true` = locked (not selectable / draggable / resizable from
   *  the canvas; the Outliner still toggles it). */
  locked?: boolean
}

export interface PlotConfig {
  datasetId: string
  xCol: string
  yCols: string[]
  /** Per-Y-column dataset override (yColId → datasetId). When absent, all
   *  Y columns come from `datasetId`. Enables multi-sheet merged graphs. */
  seriesDatasets?: Record<string, string>
  chartType: 'scatter' | 'line' | 'scatter-line' | 'step' | 'bar' | 'stacked-bar' | 'area' | 'stacked-area' | 'histogram' | 'errorbar' | 'scatter3d' | 'surface' | 'box' | 'heatmap' | 'pie' | 'funnel' | 'bubble' | 'bar-cat' | 'grouped-bar' | 'radar'
  /** 2D vs 3D plot. Absent → '2d'. */
  dimension?: '2d' | '3d'
  /** Z-axis column id, only used when dimension === '3d'. */
  zCol?: string
  yAxisSide?: Record<string, 'left' | 'right'>
  /** Independent settings for the RIGHT Y axis (title / log / range / break /
   *  ticks). Absent → defaults. The left axis keeps using the flat y* fields. */
  yAxisR?: YAxisSettings
  /** Per-Y-column error-bar column mapping (yColId → errorColId). Absent → none. */
  errorCols?: Record<string, string>
  /** X-axis error-bar column (symmetric ± error on every X data point).
   *  Absent → no X error bars. Rendered for point-like 2D series. */
  xErrorCol?: string
  /** Per-Y-column "point style by label" mapping (yColId → labelColId). When
   *  set, each data point's marker colour/shape follows the label column's
   *  cell value (one style per distinct label, first-seen order). Absent →
   *  uniform series style. */
  labelCols?: Record<string, string>
  /** Per-series appearance overrides, keyed by Y-column id. Absent → defaults. */
  seriesStyles?: Record<string, SeriesStyle>
  title: string
  /**
   * Whether to draw the chart title. When false, no title is shown even if
   * `title` is non-empty. Absent → treated as TRUE only when `title` is set
   * (legacy graphs that saved a custom title keep showing it); new graphs
   * therefore start with the title hidden by default.
   */
  showTitle?: boolean
  xLabel: string
  yLabel: string
  /** Z-axis label (3D plots only). */
  zLabel?: string
  legend: boolean
  grid: boolean
  /** Whether to draw the X-axis (vertical) grid lines. Absent → falls back to `grid`. */
  gridX?: boolean
  /** Whether to draw the Y-axis (horizontal) grid lines. Absent → falls back to `grid`. */
  gridY?: boolean
  /** Per-layer visibility, keyed like `s:<colId>` and `fit`. */
  layerVis: Record<string, boolean>
  /** Logarithmic X / Y axis (requires all plotted values > 0). */
  xLog?: boolean
  yLog?: boolean
  /** Logarithmic Z axis (3D plots only). Requires all Z values > 0. */
  zLog?: boolean
  /** Manual axis extents. Empty / undefined → auto-fit to data. */
  xMin?: number
  xMax?: number
  yMin?: number
  yMax?: number
  /** Z-axis extents (3D plots only). Empty / undefined → auto-fit to data. */
  zMin?: number
  zMax?: number
  /** Which of the four box axes to draw (top/bottom/left/right). See PlotConfig.axes. */
  axes?: { top?: boolean; bottom?: boolean; left?: boolean; right?: boolean }
  /** Broken-axis segment on X / Y. Active only when both from & to are valid
   *  finite numbers with from < to. Ignored on log axes and non-rectangular
   *  chart types. */
  xBreak?: AxisBreak
  yBreak?: AxisBreak
  /** Tick anchor (a guaranteed tick value) + spacing on X. Ticks are drawn at
   *  exactly `anchor ± k·step` (both directions) within [xMin, xMax]; the
   *  explicit xMin/xMax range is always preserved. When xMin is empty the lower
   *  bound snaps DOWN to the nearest anchor-grid tick so the anchor is shown.
   *  Step still applies while an X break is active — only the ticks inside the
   *  truncated gap are hidden. */
  xTickAnchor?: number
  xTickStep?: number
  /** Tick anchor + spacing on the left Y axis. Same semantics as X. */
  yTickAnchor?: number
  yTickStep?: number
  /** Tick-label rotation angle (degrees, -90…90) for the X / Y (left) axis.
   *  Absent → keep the chart-type default (e.g. a categorical-bar / box /
   *  histogram X axis auto-rotates to 45° when there are many categories). */
  xLabelRotate?: number
  yLabelRotate?: number
  /** Saved 3D camera angle (echarts-gl grid3D). Survives tab switches + project reload. */
  viewControl?: { alpha: number; beta: number; distance: number }
  /** Saved 2D dataZoom slider range. Survives tab switches + project reload. */
  dataZoom?: Array<{ start: number; end: number }>
  /** Nonlinear curve-fit overlay produced by the Python sidecar (scipy). */
  fitOverlay?: FitOverlay | null
  /** Stack position of the fit overlay: number of series rendered BELOW it
   *  (0 = bottom of the layer stack, yCols.length = top). Drives z-order. */
  fitOrder?: number
  /** Spectral baseline overlays (XPS / Avantage-style). Each is a straight
   *  line in DATA space, drawn as a dashed overlay over its source series and
   *  optionally subtracted from it to produce a corrected series. */
  baselines?: BaselineOverlay[]
  /** Spectral derivative overlays (finite-difference dy/dx of a single series).
   *  Each is a line series computed from its source Y column, drawn overlaid on
   *  the chart. Unlike baselines, nothing is subtracted — it is purely a view. */
  derivs?: DerivOverlay[]
  /** Tangent-line overlays (straight line through the tangent point on a single
   *  series). Each is computed live from its source Y column + an anchor X (see
   *  `computeTangent` in lib/graphRender), so nothing is stored except the
   *  parameters (series / x / color) needed to recompute it. Purely a view. */
  tangents?: TangentOverlay[]
  /** Options for statistical chart types (box / histogram / bar-cat). */
  stat?: StatOptions
  /** Bar-chart visual options (geometry / appearance / numeric labels).
   *  Applies to bar / stacked-bar / bar-cat / grouped-bar. */
  bar?: BarOptions
  /** Output dimensions (px) for export and live chart container. */
  plotWidth?: number
  plotHeight?: number
  /** Plot area offset (px) from canvas top‑left corner. */
  plotLeft?: number
  plotTop?: number
  /** Plot area dimensions (px). */
  plotAreaW?: number
  plotAreaH?: number
  /** Legend offset (px) from canvas top‑left corner. */
  legendLeft?: number
  legendTop?: number
  /** Legend AREA size (user #1359): the legend BLOCK's max width / height.
   *  ECharts' legend.width/height are maxWidth/maxHeight — the real box is
   *  sized by its content. Width caps the horizontal wrap width, height caps
   *  a vertical stack. Absent → auto (content-sized). NOT the marker box:
   *  the icon box is a fixed 14×14 square so legend shapes mirror the chart. */
  legendW?: number
  legendH?: number
  /** Legend entry name → visible (#1364). Mirrors ECharts' legend.selected.
   *  For labelCols category legends a `false` entry REMOVES that category's
   *  points at build time (the entries are empty proxy series — without the
   *  filter, clicking grays the entry but hides no data). Session-scoped:
   *  not persisted in plotConfig. */
  legendSelected?: Record<string, boolean>
  /** Stack the legend vertically (one series per line) instead of the default
   *  horizontal layout that only wraps to a new line when it overflows width. */
  legendVertical?: boolean
  /** Export the chart (and any canvas-linked copy) with a transparent
   *  background instead of the default white. Persisted with the graph. */
  transparent?: boolean
  /** Data note / description (数据说明) carried from the source data sheet.
   *  Rendered as a bottom-centred caption on the chart and included in exports
   *  as the figure caption. Empty → no caption. */
  caption?: string
  /** Reusable visual theme (fonts / colors / palette). Set by plot templates
   *  (GV-11). Absent → scientific defaults. */
  theme?: PlotTheme
  /** Annotation shapes drawn on top of the chart (GraphViewer "add shape"
   *  tool). Stored in chart pixel space; rendered as an SVG overlay. */
  shapes?: GvShape[]
}

export interface WorkspaceTab {
  id: string
  docId: string
  type: AnyDocType
  title: string
}

export interface PaneNode {
  id: string
  tabs: WorkspaceTab[]
  activeTabId: string | null
  /** Flex-grow weight used by the horizontal split layout; defaults to 1. */
  size?: number
  split?: {
    direction: 'row' | 'col'
    children: PaneNode[]
  }
}

export type ThemeMode = 'light' | 'dark' | 'system'

export const DOC_META: Record<DocType, { label: string; icon: string }> = {
  sheet: { label: 'Sheet', icon: 'table' },
  graph: { label: 'Graph', icon: 'line-chart' },
  sketch: { label: 'Sketch', icon: 'hexagon' },
  molecule: { label: 'Molecule', icon: 'box' },
  canvas: { label: 'Canvas', icon: 'layers' },
  article: { label: 'Article', icon: 'article' },
  flowviewer: { label: 'Flow', icon: 'workflow' },
}

// ── Auto-updater status (shared between main process and renderer) ──────────
// The main process (electron/update.ts) emits these via the 'update:status'
// IPC channel; the renderer store (src/store/updateStore.ts) consumes them.
export type UpdateStatusPayload =
  | { type: 'checking' }
  | { type: 'up-to-date'; version: string }
  | {
      type: 'available'
      version: string
      notes?: string
      /** Whether this build can install in place. False on unsigned macOS /
       *  DEB-packaged Linux, where the user must download manually. */
      canAutoInstall: boolean
      /** GitHub release tag URL for manual download. */
      releaseUrl: string
    }
  | { type: 'progress'; percent: number; bytesPerSecond?: number; transferred?: number; total?: number }
  | { type: 'downloaded'; version: string; canAutoInstall: boolean; releaseUrl: string }
  | { type: 'error'; message: string }
