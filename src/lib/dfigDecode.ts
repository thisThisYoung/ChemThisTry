/**
 * dFIG payload decoding + "open as" routing for the File ▸ Extract Data
 * command. The sidecar (pydfig) returns a raw payload dict; this module turns
 * it into a small list of typed items so the preview dialog can offer one
 * "Open as…" action per logical piece — a figure may carry curves, a crystal
 * structure and experimental context at the same time.
 */
import { canvasPanels, panelLabel } from './dfigPanels'
import type { ProjectDoc } from '../types'
import { useProjectStore } from '../store/projectStore'
import { useDatasetStore } from '../store/datasetStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { setPendingSketchImport } from './sketcherDrop'

export interface DfigDecodeResult {
  payload: Record<string, any> | null
  points: Array<Record<string, unknown>>
  errors: string[]
  warnings: string[]
}

export type DfigItemKind = 'graph' | 'molecule' | 'sketch' | 'article'

export interface DfigItem {
  id: string
  kind: DfigItemKind
  panel?: string
  title?: string
  /** Serialised payload slice needed to open this item. */
  data: Record<string, any>
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v))
const short = (s: unknown, n = 60): string => (typeof s === 'string' ? (s.length > n ? s.slice(0, n) + '…' : s) : '')
let seq = 0
const localId = (prefix: string): string => `${prefix}_${Date.now().toString(36)}_${(seq++).toString(36)}`

/** Convert a decoded dFIG payload into previewable items. */
export function classifyDfig(result: DfigDecodeResult): DfigItem[] {
  const p = result.payload
  if (!p) return []
  const items = classifyRecord(p)
  const panels = p.panels && typeof p.panels === 'object'
    ? Object.entries(p.panels).map(([key, child], i) => ({
        label: Array.isArray(p.panels) ? panelLabel(i + 1) : key, child,
      }))
    : canvasPanels(p).map(({ child }, i) => ({ label: panelLabel(i + 1), child }))
  for (const { label, child } of panels) {
    if (!child || typeof child !== 'object') continue
    for (const item of classifyRecord(child)) {
      items.push({ ...item, id: label + ':' + item.id, panel: label, title: short((child as Record<string, unknown>).caption) })
    }
  }
  return items
}

function classifyRecord(p: Record<string, any>): DfigItem[] {
  const items: DfigItem[] = []
  const caption = short(p.caption) || p.figure_type || 'Figure'

  // 1. Curves / points / spectrum → Graph
  const curves = Array.isArray(p.curves)
    ? p.curves.filter((c: any) => Array.isArray(c?.x) && Array.isArray(c?.y) && c.x.length && c.y.length)
    : []
  const points = Array.isArray(p.points)
    ? p.points.filter((pt: any) => pt && Number.isFinite(num(pt.x)) && Number.isFinite(num(pt.y)))
    : []
  if (curves.length || points.length) {
    items.push({
      id: 'graph',
      kind: 'graph',
      data: { curves, points, caption, axes: p.axes ?? {}, chart: p.figure_type,
        units: p.units, source: p.chemthistry },
    })
  }

  // 2. Structure block → Moleculer (3D) or Sketcher (2D)
  const st = p.structure
  if (st && typeof st.format === 'string' && typeof st.content === 'string' && st.content) {
    const fmt = st.format.toLowerCase()
    const sketchFormats = ['smiles', 'ket', 'mol', 'sdf', 'cml', 'rxn', 'inchi']
    items.push({
      id: 'structure',
      kind: sketchFormats.includes(fmt) ? 'sketch' : 'molecule',
      data: { format: fmt, content: st.content, formula: p.formula ?? (fmt === 'formula' ? st.content.trim() : undefined), display: p.chemthistry?.display },
    })
  }
  if (typeof p.smiles === 'string' && p.smiles.trim()) {
    items.push({
      id: 'smiles',
      kind: 'sketch',
      data: { format: 'smiles', content: p.smiles, formula: p.formula },
    })
  }

  // 3. Context blocks (conditions / composition / sample / instrument …) → Article
  const CONTEXT_KEYS = ['conditions', 'composition', 'sample', 'instrument', 'processing', 'uncertainty', 'references', 'annotations', 'units']
  const context: Record<string, any> = {}
  for (const k of CONTEXT_KEYS) {
    const v = p[k]
    if (v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0)) context[k] = v
  }
  const contextKeys = Object.keys(context)
  if (contextKeys.length) {
    items.push({
      id: 'context',
      kind: 'article',
      data: { context, caption },
    })
  }
  return items
}

/** Prefer explicit axis metadata, then the corresponding source column. */
export function graphAxis(item: DfigItem, axis: 'x' | 'y', index = 0) {
  const { axes, curves, source, units } = item.data
  const curve = curves[index]
  const doc = source?.document
  const columnId = axis === 'x' ? doc?.plotConfig?.xCol ?? doc?.binding?.xCol : curve?.yCol
  const cols = source?.datasets?.[curve?.datasetId]?.columns
  const col = columnId && Array.isArray(cols) ? cols.find(c => c?.id === columnId) : undefined
  const meta = axes[axis]
  const label = (typeof meta === 'string' ? meta : meta?.label) || col?.label || col?.name || (axis === 'y' && curve?.label)
  const unit = meta?.unit || col?.unit || units?.[axis]
  return {
    label: typeof label === 'string' ? label : axis.toUpperCase(),
    unit: typeof unit === 'string' ? unit : '',
  }
}

/** Open one classified item as a first-party document. Returns the new doc. */
export function openDfigItem(item: DfigItem, sourceName: string): ProjectDoc | null {
  const p = useProjectStore.getState()
  const w = useWorkspaceStore.getState()
  const ds = useDatasetStore.getState()
  const base = (item.panel ? item.panel + ' - ' : '') + (sourceName.replace(/\.[^.]+$/, '').slice(0, 40) || 'Figure')

  if (item.kind === 'graph') {
    const curves = (item.data.curves as Array<{ x: number[]; y: number[]; label?: string }>) ?? []
    const points = (item.data.points as Array<{ x: number; y: number; label?: string }>) ?? []
    // Build a dataset with X + one Y column per curve (or a single Y for
    // point clouds), aligned by index — exactly what addGraphFromSheet binds.
    const n = curves.length
      ? Math.max(...curves.map((c) => Math.min(c.x.length, c.y.length)))
      : points.length
    const xs: number[] = []
    const ys: number[][] = curves.length ? curves.map(() => []) : [[]]
    for (let i = 0; i < n; i++) {
      xs.push(curves.length ? num(curves[0].x[i]) : num(points[i].x))
      if (curves.length) curves.forEach((c, ci) => ys[ci].push(num(c.y[i])))
      else ys[0].push(num(points[i].y))
    }
    const dsId = localId('data')
    const xColId = localId('col')
    const yColIds = ys.map(() => localId('col'))
    const columns: any[] = [
      { id: xColId, name: 'X', type: 'number', ...graphAxis(item, 'x'), values: xs },
      ...yColIds.map((cid, i) => ({
        id: cid,
        name: ys.length > 1 ? `Y${i + 1}` : 'Y',
        type: 'number',
        unit: graphAxis(item, 'y', i).unit,
        label: curves[i]?.label || graphAxis(item, 'y', i).label,
        values: ys[i],
      })),
    ]
    useDatasetStore.setState({ datasets: { ...ds.datasets, [dsId]: { id: dsId, name: base, columns } as any } })
    const chart = item.data.chart
    const doc = p.addGraphFromSheet(dsId, xColId, yColIds,
      chart === 'bar' || chart === 'scatter' || chart === 'step' || chart === 'area' || chart === 'scatter-line' ? chart : 'line')
    w.openDoc(doc)
    p.requestSelectDoc(doc.id)
    return doc
  }

  if (item.kind === 'molecule') {
    const fmt = String(item.data.format ?? 'xyz')
    const doc = p.addDoc('molecule', `Molecule - ${base}`)
    p.setMolecule(doc.id, { text: String(item.data.content ?? ''), format: fmt })
    w.openDoc(doc)
    p.requestSelectDoc(doc.id)
    return doc
  }

  if (item.kind === 'sketch') {
    const doc = p.addDoc('sketch', `Sketch - ${base}`)
    w.openDoc(doc)
    p.requestSelectDoc(doc.id)
    setPendingSketchImport({
      docId: doc.id,
      content: String(item.data.content ?? ''),
      fileName: `${base}.${item.data.format ?? 'smi'}`,
    })
    return doc
  }

  if (item.kind === 'article') {
    const doc = p.addDoc('article', `Figure data - ${base}`)
    const context = (item.data.context as Record<string, any>) ?? {}
    const body = Object.entries(context)
      .map(([k, v]) => `## ${k}\n\n\`\`\`json\n${JSON.stringify(v, null, 2)}\n\`\`\``)
      .join('\n\n')
    p.setArticleText(doc.id, `# ${String(item.data.caption ?? base)}\n\n${body || '(no context blocks)'}`)
    w.openDoc(doc)
    p.requestSelectDoc(doc.id)
    return doc
  }
  return null
}
