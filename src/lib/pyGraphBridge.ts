/**
 * Python → GraphViewer bridge.
 *
 * Installs `window.__cttPushDataset`, the JS callback invoked by the `graph()`
 * helper injected into Pyodide (see pythonBridge.ts PY_BOOTSTRAP): it takes a
 * JSON payload describing columns + which are x / y, builds a Sheet (dataset)
 * plus a Graph document and opens it.
 *
 * Extracted from ConsolePanel so the helper works whether or not the Console
 * panel is mounted — the external Agent bridge installs it at startup too
 * (idempotent), so `run_python` can create graphs without any UI open.
 */

import { useDatasetStore } from '../store/datasetStore'
import { useProjectStore } from '../store/projectStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { VALID_CHART_TYPES } from './pythonBridge'
import type { PlotConfig } from '../types'

type PushPayload = {
  name?: string
  columns: { name: string; values: unknown[] }[]
  xCol: string
  yCols: string[]
  chartType?: string
  title?: string
  xLabel?: string
  yLabel?: string
}

function pushDataset(jsonStr: string, log?: (msg: string) => void): void {
  try {
    const p = JSON.parse(jsonStr) as PushPayload
    const dsApi = useDatasetStore.getState()
    const projApi = useProjectStore.getState()
    // 1) Create a Sheet — its id doubles as the dataset id.
    const sheet = projApi.addDoc('sheet', p.name || 'Python Graph')
    const dsId = sheet.id
    // 2) Populate via CSV import (numeric auto-detection handled there).
    const cols = p.columns || []
    if (cols.length === 0) {
      log?.('[Graph] No columns to plot.')
      return
    }
    const nRows = cols.reduce((m, c) => Math.max(m, (c.values || []).length), 0)
    const esc = (v: unknown) => {
      if (v === undefined || v === null || (typeof v === 'number' && Number.isNaN(v))) return ''
      const s = typeof v === 'number' ? String(v) : String(v)
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const header = cols.map((c) => esc(c.name)).join(',')
    const rows: string[] = []
    for (let r = 0; r < nRows; r++) {
      rows.push(cols.map((c) => esc((c.values || [])[r])).join(','))
    }
    dsApi.importCSV(dsId, `${header}\n${rows.join('\n')}`)
    // 3) Map column names → ids (importCSV assigns fresh ids).
    const dataset = dsApi.getDataset(dsId)
    if (!dataset) {
      log?.('[Graph] Dataset not found after import.')
      return
    }
    const nameToId: Record<string, string> = {}
    dataset.columns.forEach((c) => { nameToId[c.name] = c.id })
    const xId = nameToId[p.xCol]
    const yIds = (p.yCols || []).map((n) => nameToId[n]).filter(Boolean)
    if (!xId || yIds.length === 0) {
      log?.('[Graph] Could not map x / y columns to the imported data.')
      return
    }
    const chartType = VALID_CHART_TYPES.includes(p.chartType ?? '') ? (p.chartType as PlotConfig['chartType']) : 'line'
    // 4) Create the graph bound to this dataset and configure it.
    const graph = projApi.addGraphFromSheet(dsId, xId, yIds, chartType, undefined, undefined, '2d', undefined, undefined)
    const cfg: PlotConfig = {
      datasetId: dsId,
      xCol: xId,
      yCols: yIds,
      chartType,
      dimension: '2d',
      title: p.title || '',
      xLabel: p.xLabel || '',
      yLabel: p.yLabel || '',
      legend: true,
      grid: true,
      layerVis: {},
    }
    projApi.setGraphPlot(graph.id, cfg)
    useWorkspaceStore.getState().openDoc(graph)
    projApi.requestSelectDoc(graph.id)
    log?.(`[Graph] Created "${graph.name}" — ${cols.length} cols, ${nRows} rows.`)
  } catch (e: unknown) {
    log?.(`[Graph] Failed: ${e instanceof Error ? e.message : String(e)}`)
  }
}

declare global {
  interface Window {
    __cttPushDataset?: ((jsonStr: string) => void) | null
  }
}

let installed = false

/** Install the bridge once. Safe to call repeatedly (App init, Console mount). */
export function installPyGraphBridge(): void {
  if (installed) return
  installed = true
  window.__cttPushDataset = (jsonStr: string) => pushDataset(jsonStr)
}
