/**
 * Graph plot style templates — save / load / manage reusable plot configurations.
 *
 * Templates capture style only (colors, markers, lines, layout, axis settings),
 * NOT dataset bindings (columns, data, fit results). Stored in localStorage.
 */
import type { PlotConfig, SeriesStyle, PlotTheme, AxisBreak } from '../types'

// ---- compact serializable subset (no data bindings) ----

export interface PlotTemplate {
  id: string          // unique name, used as key
  name: string
  chartType: PlotConfig['chartType']
  dimension: '2d' | '3d'
  seriesStyles: Record<string, SeriesStyle>       // keyed by generic "series-0","series-1"...
  title: string
  showTitle: boolean
  xLabel: string
  yLabel: string
  zLabel: string
  legend: boolean
  legendVertical?: boolean
  grid: boolean
  xLog: boolean
  yLog: boolean
  zLog: boolean
  plotWidth: number
  plotHeight: number
  plotLeft: number
  plotTop: number
  plotAreaW: number
  plotAreaH: number
  legendLeft: number
  legendTop: number
  /** Manual axis extents (undefined → auto-fit to data). */
  xMin?: number
  xMax?: number
  yMin?: number
  yMax?: number
  zMin?: number
  zMax?: number
  /** Broken-axis segments (undefined → no break). */
  xBreak?: AxisBreak
  yBreak?: AxisBreak
  /** Custom tick start (first tick value) + spacing between ticks. */
  xTickAnchor?: number
  xTickStep?: number
  yTickAnchor?: number
  yTickStep?: number
  /** Tick-label rotation angle (degrees) for the X / Y axis. Absent → default. */
  xLabelRotate?: number
  yLabelRotate?: number
  /** Reusable visual theme (fonts / colors / palette). Set by built-in presets. */
  theme: PlotTheme
  createdAt: number
  /** True for the read-only built-in presets (cannot be deleted). */
  builtin?: boolean
}

const STORAGE_KEY = 'chemthis.plotTemplates'

// ---- CRUD ----

export function listTemplates(): PlotTemplate[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    return JSON.parse(raw) as PlotTemplate[]
  } catch { return [] }
}

export function getTemplate(id: string): PlotTemplate | null {
  return listTemplates().find((t) => t.id === id) ?? null
}

export function saveTemplate(name: string, cfg: PlotConfig): PlotTemplate[] {
  const all = listTemplates()
  // Check for duplicate name
  const existingIdx = all.findIndex((t) => t.id === name)
  const tpl: PlotTemplate = {
    id: name,
    name,
    chartType: cfg.chartType,
    dimension: cfg.dimension ?? '2d',
    seriesStyles: { ...cfg.seriesStyles ?? {} },
    title: cfg.title,
    showTitle: cfg.showTitle ?? true,
    xLabel: cfg.xLabel,
    yLabel: cfg.yLabel,
    zLabel: cfg.zLabel ?? '',
    legend: cfg.legend,
    legendVertical: cfg.legendVertical ?? false,
    grid: cfg.grid,
    xLog: cfg.xLog ?? false,
    yLog: cfg.yLog ?? false,
    zLog: cfg.zLog ?? false,
    plotWidth: cfg.plotWidth ?? 640,
    plotHeight: cfg.plotHeight ?? 420,
    plotLeft: cfg.plotLeft ?? 80,
    plotTop: cfg.plotTop ?? 60,
    plotAreaW: cfg.plotAreaW ?? 520,
    plotAreaH: cfg.plotAreaH ?? 320,
    legendLeft: cfg.legendLeft ?? 10,
    legendTop: cfg.legendTop ?? 10,
    xMin: cfg.xMin,
    xMax: cfg.xMax,
    yMin: cfg.yMin,
    yMax: cfg.yMax,
    zMin: cfg.zMin,
    zMax: cfg.zMax,
    xBreak: cfg.xBreak,
    yBreak: cfg.yBreak,
    xTickAnchor: cfg.xTickAnchor,
    xTickStep: cfg.xTickStep,
    yTickAnchor: cfg.yTickAnchor,
    yTickStep: cfg.yTickStep,
    xLabelRotate: cfg.xLabelRotate,
    yLabelRotate: cfg.yLabelRotate,
    theme: cfg.theme ?? {},
    createdAt: Date.now(),
  }
  if (existingIdx >= 0) {
    all[existingIdx] = tpl
  } else {
    all.push(tpl)
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all))
  return all
}

export function deleteTemplate(id: string): PlotTemplate[] {
  const all = listTemplates().filter((t) => t.id !== id)
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all))
  return all
}

/**
 * Apply a template to a PlotConfig. Returns a new config with the template's
 * style merged in, preserving data bindings (datasetId, xCol, yCols, etc.).
 *
 * When `themeOnly` is true (used by the read-only built-in presets) only the
 * visual theme is applied — chart type, titles, labels and layout are left
 * untouched so a "Dark" / "Journal" preset can restyle any existing graph.
 */
export function applyTemplate(tpl: PlotTemplate, cfg: PlotConfig, themeOnly = false): PlotConfig {
  const theme = { ...(tpl.theme ?? {}) }
  if (themeOnly) {
    return { ...cfg, theme }
  }
  return {
    ...cfg,
    chartType: tpl.chartType,
    dimension: tpl.dimension,
    seriesStyles: { ...tpl.seriesStyles },
    title: tpl.title,
    showTitle: tpl.showTitle,
    xLabel: tpl.xLabel,
    yLabel: tpl.yLabel,
    zLabel: tpl.zLabel || undefined,
    legend: tpl.legend,
    legendVertical: tpl.legendVertical,
    grid: tpl.grid,
    xLog: tpl.xLog,
    yLog: tpl.yLog,
    zLog: tpl.zLog || undefined,
    plotWidth: tpl.plotWidth,
    plotHeight: tpl.plotHeight,
    plotLeft: tpl.plotLeft,
    plotTop: tpl.plotTop,
    plotAreaW: tpl.plotAreaW,
    plotAreaH: tpl.plotAreaH,
    legendLeft: tpl.legendLeft,
    legendTop: tpl.legendTop,
    xMin: tpl.xMin,
    xMax: tpl.xMax,
    yMin: tpl.yMin,
    yMax: tpl.yMax,
    zMin: tpl.zMin,
    zMax: tpl.zMax,
    xBreak: tpl.xBreak,
    yBreak: tpl.yBreak,
    xTickAnchor: tpl.xTickAnchor,
    xTickStep: tpl.xTickStep,
    yTickAnchor: tpl.yTickAnchor,
    yTickStep: tpl.yTickStep,
    xLabelRotate: tpl.xLabelRotate,
    yLabelRotate: tpl.yLabelRotate,
    theme,
  }
}

/** Built-in, read-only scientific style presets. They carry a `theme` only
 *  (chart type / data bindings are NOT imposed); applying one via
 *  `applyTemplate(tpl, cfg, true)` restyles the current graph in place. */
export const BUILTIN_TEMPLATES: PlotTemplate[] = [
  {
    id: 'builtin:academic',
    name: '学术期刊',
    chartType: 'line',
    dimension: '2d',
    seriesStyles: {},
    title: '',
    showTitle: false,
    xLabel: '', yLabel: '', zLabel: '',
    legend: true, grid: true,
    xLog: false, yLog: false, zLog: false,
    plotWidth: 640, plotHeight: 420, plotLeft: 80, plotTop: 60, plotAreaW: 520, plotAreaH: 320,
    legendLeft: 10, legendTop: 10,
    builtin: true,
    theme: {
      fontFamily: "'Times New Roman', Times, serif",
      fontSize: 11,
      titleFontSize: 14,
      titleColor: '#000000',
      axisColor: '#000000',
      gridColor: '#CCCCCC',
      backgroundColor: '#FFFFFF',
      palette: ['#1f77b4', '#d62728', '#2ca02c', '#ff7f0e', '#9467bd', '#8c564b'],
    },
    createdAt: 0,
  },
  {
    id: 'builtin:bw',
    name: '黑白打印',
    chartType: 'line',
    dimension: '2d',
    seriesStyles: {},
    title: '',
    showTitle: false,
    xLabel: '', yLabel: '', zLabel: '',
    legend: true, grid: true,
    xLog: false, yLog: false, zLog: false,
    plotWidth: 640, plotHeight: 420, plotLeft: 80, plotTop: 60, plotAreaW: 520, plotAreaH: 320,
    legendLeft: 10, legendTop: 10,
    builtin: true,
    theme: {
      fontFamily: 'Arial, Helvetica, sans-serif',
      fontSize: 11,
      titleFontSize: 13,
      titleColor: '#000000',
      axisColor: '#000000',
      gridColor: '#DDDDDD',
      backgroundColor: '#FFFFFF',
      palette: ['#000000', '#555555', '#888888', '#BBBBBB', '#333333', '#777777'],
    },
    createdAt: 0,
  },
  {
    id: 'builtin:colorful',
    name: '彩色展示',
    chartType: 'line',
    dimension: '2d',
    seriesStyles: {},
    title: '',
    showTitle: false,
    xLabel: '', yLabel: '', zLabel: '',
    legend: true, grid: true,
    xLog: false, yLog: false, zLog: false,
    plotWidth: 640, plotHeight: 420, plotLeft: 80, plotTop: 60, plotAreaW: 520, plotAreaH: 320,
    legendLeft: 10, legendTop: 10,
    builtin: true,
    theme: {
      fontFamily: 'Arial, "Helvetica Neue", Helvetica, sans-serif',
      fontSize: 12,
      titleFontSize: 14,
      titleColor: '#10243e',
      axisColor: '#10243e',
      gridColor: '#E8E8E8',
      backgroundColor: '#FFFFFF',
      palette: ['#E60000', '#0061FF', '#00A651', '#F2A900', '#93509C', '#00B0B9'],
    },
    createdAt: 0,
  },
  {
    id: 'builtin:dark',
    name: '暗色',
    chartType: 'line',
    dimension: '2d',
    seriesStyles: {},
    title: '',
    showTitle: false,
    xLabel: '', yLabel: '', zLabel: '',
    legend: true, grid: true,
    xLog: false, yLog: false, zLog: false,
    plotWidth: 640, plotHeight: 420, plotLeft: 80, plotTop: 60, plotAreaW: 520, plotAreaH: 320,
    legendLeft: 10, legendTop: 10,
    builtin: true,
    theme: {
      fontFamily: 'Arial, "Helvetica Neue", Helvetica, sans-serif',
      fontSize: 12,
      titleFontSize: 14,
      titleColor: '#F5F5F5',
      axisColor: '#E0E0E0',
      gridColor: '#444444',
      backgroundColor: '#1e1e1e',
      palette: ['#ff6b6b', '#4dd2ff', '#7bed9f', '#ffd166', '#c792ea', '#ff9f7f'],
    },
    createdAt: 0,
  },
]
