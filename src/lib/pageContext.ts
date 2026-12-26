// Collect the "current page" (the document visible in the active workspace
// pane) as conversation context for the in-app agent: a screenshot of the
// viewer plus a concise text summary of the document's data.
//
// This powers the Preferences > AI toggle "Include current page as context"
// (default OFF). When enabled, `agentChat.send` calls `collectPageContext`
// and appends the result to every user turn so the model can see what the
// user is looking at.

import { useProjectStore, materializePlotConfig } from '../store/projectStore'
import { useDatasetStore } from '../store/datasetStore'
import { captureViewerThumb } from './docThumb'
import { readMoleculeFields } from './mlcl'
import type { ProjectDoc } from '../types'

/** How many data rows / columns we inline for a sheet or graph dataset so the
 *  context stays bounded (it is sent on every turn). */
const MAX_ROWS = 30
const MAX_COLS = 12
const MAX_STRUCT_CHARS = 2000

function describeDataset(docId: string): string {
  const ds = useDatasetStore.getState().datasets[docId]
  if (!ds) return '(dataset not found)'
  const cols = ds.columns.slice(0, MAX_COLS)
  const rowCount = ds.columns.reduce((m, c) => Math.max(m, c.values.length), 0)
  const lines: string[] = []
  lines.push(
    `Columns (${ds.columns.length}): ` +
      cols
        .map((c) => {
          let s = c.name
          if (c.unit) s += ` [${c.unit}]`
          if (c.label) s += ` "${c.label}"`
          return s
        })
        .join(', '),
  )
  if (rowCount > 0) {
    const n = Math.min(rowCount, MAX_ROWS)
    lines.push(`Data (showing ${n}/${rowCount} rows):`)
    for (let r = 0; r < n; r++) {
      lines.push(cols.map((c) => (c.values[r] === undefined ? '' : String(c.values[r]))).join('\t'))
    }
  }
  return lines.join('\n')
}

function describeGraph(doc: ProjectDoc): string {
  const pc = materializePlotConfig(doc)
  const lines: string[] = []
  if (pc.title) lines.push(`Title: ${pc.title}`)
  lines.push(`Chart type: ${pc.chartType}`)
  if (pc.xLabel) lines.push(`X axis: ${pc.xLabel}`)
  if (pc.yLabel) lines.push(`Y axis: ${pc.yLabel}`)
  const dsId = doc.binding?.datasetId
  const ds = dsId ? useDatasetStore.getState().datasets[dsId] : undefined
  const yCols = doc.binding?.yCols ?? []
  lines.push(
    'Series (Y): ' +
      yCols
        .map((id) => {
          const col = ds?.columns.find((c) => c.id === id)
          return col ? col.name : id
        })
        .join(', '),
  )
  if (ds) lines.push('Underlying data:\n' + describeDataset(dsId!))
  return lines.join('\n')
}

function describeActiveDoc(docId: string, type: string): string {
  const doc = useProjectStore.getState().docs[docId]
  if (!doc) return '(current document not found in project)'
  const header = `Document: "${doc.name}" (type: ${type})`
  switch (type) {
    case 'sheet':
      return `${header}\n${describeDataset(docId)}`
    case 'graph':
      return `${header}\n${describeGraph(doc)}`
    case 'sketch':
      return `${header}\nMOLfile (truncated):\n${(doc.structure ?? '(no structure)').slice(0, MAX_STRUCT_CHARS)}`
    case 'molecule': {
      const m = readMoleculeFields(doc.molecule)
      const txt = m?.text ? m.text.slice(0, MAX_STRUCT_CHARS) : '(no molecule text)'
      return `${header}\nFormat: ${m?.format ?? '?'}\n${txt}`
    }
    case 'canvas': {
      let objCount = 0
      try {
        const c = JSON.parse(doc.content || '{}')
        objCount = c.objects?.length ?? 0
      } catch {
        /* ignore */
      }
      return `${header}\nCanvas objects: ${objCount}`
    }
    case 'flow':
    case 'flowviewer': {
      let nodes = 0
      let edges = 0
      try {
        const f = JSON.parse(doc.flow || '{}')
        nodes = f.nodes?.length ?? 0
        edges = f.edges?.length ?? 0
      } catch {
        /* ignore */
      }
      return `${header}\nFlow nodes: ${nodes}, edges: ${edges}`
    }
    default:
      return header
  }
}

export interface PageContext {
  text: string
  images: string[]
}

/**
 * Find the active workspace pane's content element (tagged by Pane.tsx with
 * `data-active-pane-content`), screenshot it, and summarise its document data.
 * Returns null when there is no active document (e.g. the console is focused
 * with no viewer open), so callers can no-op safely.
 */
export async function collectPageContext(): Promise<PageContext | null> {
  const el = document.querySelector('[data-active-pane-content="true"]') as HTMLElement | null
  if (!el) return null
  const docId = el.getAttribute('data-doc-id')
  const type = el.getAttribute('data-doc-type')
  if (!docId || !type) return null

  const images: string[] = []
  try {
    const shot = await captureViewerThumb(el, type, docId)
    if (shot) images.push(shot)
  } catch {
    /* screenshot is best-effort; continue with data text only */
  }

  const text = `[Current page context]\n${describeActiveDoc(docId, type)}`
  return { text, images }
}
