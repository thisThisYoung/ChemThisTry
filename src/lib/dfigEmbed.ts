/**
 * Embed a graph's exact series data into an exported figure via the Python
 * sidecar's pydfig (dFIG 2.0). SVG gets a <metadata> block, PNG a dDat chunk,
 * PDF an incremental-update payload. If the sidecar or pydfig is missing the
 * original bytes are returned and the export still succeeds.
 */
import type { PlotConfig } from '../types'
import { useDatasetStore } from '../store/datasetStore'

interface DfigCurve {
  x: number[]
  y: number[]
  label: string
}

function finitePair(x: unknown, y: unknown): [number, number] | null {
  const xn = typeof x === 'number' ? x : Number(x)
  const yn = typeof y === 'number' ? y : Number(y)
  if (!Number.isFinite(xn) || !Number.isFinite(yn)) return null
  return [xn, yn]
}

export function figureTypeForChart(chartType: string): string {
  if (chartType.includes('bar') || chartType === 'histogram') return 'bar'
  if (chartType.includes('scatter') || chartType === 'bubble' || chartType === 'errorbar') return 'scatter'
  return 'line'
}

/** Payload fields the sidecar passes to pydfig.build_payload. */
export function graphDfigBody(pc: PlotConfig): Record<string, unknown> {
  const datasets = useDatasetStore.getState().datasets
  const curves: DfigCurve[] = []
  for (const yId of pc.yCols ?? []) {
    const dsId = pc.seriesDatasets?.[yId] ?? pc.datasetId
    const ds = datasets[dsId]
    const xCol = ds?.columns.find((c) => c.id === pc.xCol)
    const yCol = ds?.columns.find((c) => c.id === yId)
    const n = Math.max(xCol?.values.length ?? 0, yCol?.values.length ?? 0)
    const xs: number[] = []
    const ys: number[] = []
    for (let i = 0; i < n; i++) {
      const pair = finitePair(xCol?.values[i], yCol?.values[i])
      if (!pair) continue
      xs.push(pair[0])
      ys.push(pair[1])
    }
    curves.push({ x: xs, y: ys, label: yCol?.label || yCol?.name || yId })
  }
  return {
    figure_type: figureTypeForChart(pc.chartType),
    caption: pc.title ?? '',
    axes: {
      x: { label: pc.xLabel ?? '' },
      y: { label: pc.yLabel ?? '' },
    },
    curves,
    provenance: { tool: 'ChemThisTry', module: 'GraphViewer', chartType: pc.chartType },
  }
}

async function callSidecar(
  pc: PlotConfig,
  carrier: 'svg' | 'png' | 'pdf',
  extra: Record<string, unknown>,
): Promise<{ svg?: string; data?: string } | null> {
  const ipc = window.electron?.ipcRenderer
  if (!ipc) return null
  try {
    const res = (await ipc.invoke('chem:embedDfig', {
      ...graphDfigBody(pc),
      carrier,
      ...extra,
    })) as { ok?: boolean; svg?: string; data?: string }
    if (!res?.ok) return null
    return res
  } catch {
    return null
  }
}

/** Return the SVG with a dFIG <metadata> block, or the original string. */
export async function embedGraphSvg(svg: string, pc: PlotConfig): Promise<string> {
  const res = await callSidecar(pc, 'svg', { svg })
  return typeof res?.svg === 'string' && res.svg.includes('<metadata>') ? res.svg : svg
}

/** Return a PNG data URL whose bytes carry a dDat chunk, or the original URL. */
export async function embedGraphPngDataUrl(dataUrl: string, pc: PlotConfig): Promise<string> {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) return dataUrl
  const res = await callSidecar(pc, 'png', { data: dataUrl.slice(comma + 1) })
  if (typeof res?.data !== 'string' || !res.data) return dataUrl
  return `data:image/png;base64,${res.data}`
}

/** Return PDF base64 with a dFIG incremental update, or the original base64. */
export async function embedGraphPdfBase64(b64: string, pc: PlotConfig): Promise<string> {
  const res = await callSidecar(pc, 'pdf', { data: b64 })
  return typeof res?.data === 'string' && res.data ? res.data : b64
}
