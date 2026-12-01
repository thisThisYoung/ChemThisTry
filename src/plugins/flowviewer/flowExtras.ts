/**
 * flowExtras — pure helpers for the Flow editor's advanced features.
 *
 * Kept separate from FlowViewer.tsx so the heavy (and mostly self-contained)
 * logic for the template library and .drawio XML round-tripping lives in one
 * place. These functions operate on plain FlowNode / FlowEdge
 * arrays and never touch React state, so they are trivial to reason about and
 * test.
 *
 * Cross-import note: we import only *types* (erased at compile time) and the
 * `styleEdge` factory from FlowViewer, so there is no runtime circular
 * dependency.
 */
import type { FlowNode, FlowEdge, FlowModel, FlowNodeData, ShapeKind } from './FlowViewer'
import { styleEdge } from './FlowViewer'

// --- local mirrors of FlowViewer's palette constants ----------------------
const DEFAULT_FILL = '#f8fafc'
const DEFAULT_STROKE = '#334155'
const STROKE_W = 2

// ===========================================================================
// 2) Template library — built-in example diagrams.
// ===========================================================================

type IdGen = (prefix: string) => string

function mkTpl(
  newId: IdGen,
  shape: ShapeKind,
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  extra?: Partial<FlowNodeData>,
): FlowNode {
  return {
    id: newId('n'),
    type: 'shape',
    position: { x, y },
    width: w,
    height: h,
    data: {
      shape,
      label,
      fill: DEFAULT_FILL,
      stroke: DEFAULT_STROKE,
      strokeWidth: STROKE_W,
      fontSize: 13,
      bold: false,
      italic: false,
      textColor: '#1e293b',
      width: w,
      height: h,
      ...extra,
    },
    style: { width: w, height: h },
  } as FlowNode
}

function edgeTpl(
  newId: IdGen,
  source: string,
  target: string,
  sourceHandle: string,
  targetHandle: string,
  label = '',
): FlowEdge {
  const e: FlowEdge = {
    id: newId('e'),
    source,
    sourceHandle,
    target,
    targetHandle,
    type: 'default',
    data: { label, pathType: 'smoothstep' },
  }
  return styleEdge(e)
}

export interface FlowTemplateDef {
  id: string
  /** i18n key for the menu label. */
  key: string
  build: (newId: IdGen) => { nodes: FlowNode[]; edges: FlowEdge[] }
}

export const FLOW_TEMPLATES: FlowTemplateDef[] = [
  {
    id: 'flow',
    key: 'flow.tpl.flow',
    build: (newId) => {
      const start = mkTpl(newId, 'ellipse', -60, -160, 112, 74, 'Start')
      const p1 = mkTpl(newId, 'rect', -60, -40, 120, 60, 'Process')
      const dec = mkTpl(newId, 'diamond', -62, 60, 124, 84, 'Decision?')
      const p2 = mkTpl(newId, 'rect', -60, 180, 120, 60, 'Process 2')
      const end = mkTpl(newId, 'ellipse', -60, 290, 112, 74, 'End')
      const nodes = [start, p1, dec, p2, end]
      const edges = [
        edgeTpl(newId, start.id, p1.id, 'bottom', 'top'),
        edgeTpl(newId, p1.id, dec.id, 'bottom', 'top'),
        edgeTpl(newId, dec.id, p2.id, 'bottom', 'top', 'Yes'),
        edgeTpl(newId, dec.id, p1.id, 'left', 'left', 'No'),
        edgeTpl(newId, p2.id, end.id, 'bottom', 'top'),
      ]
      return { nodes, edges }
    },
  },
  {
    id: 'org',
    key: 'flow.tpl.org',
    build: (newId) => {
      const ceo = mkTpl(newId, 'roundedRect', -70, -120, 140, 56, 'CEO')
      const nodes: FlowNode[] = [ceo]
      const edges: FlowEdge[] = []
      const positions = [-160, 0, 160]
      for (let i = 0; i < 3; i++) {
        const m = mkTpl(newId, 'rect', positions[i] - 60, 0, 120, 52, `Manager ${i + 1}`)
        nodes.push(m)
        edges.push(edgeTpl(newId, ceo.id, m.id, 'bottom', 'top'))
        const e = mkTpl(newId, 'rect', positions[i] - 60, 100, 120, 44, `Staff`)
        nodes.push(e)
        edges.push(edgeTpl(newId, m.id, e.id, 'bottom', 'top'))
      }
      return { nodes, edges }
    },
  },
  {
    id: 'network',
    key: 'flow.tpl.network',
    build: (newId) => {
      const cloud = mkTpl(newId, 'ellipse', -70, -130, 140, 74, 'Cloud')
      const router = mkTpl(newId, 'cylinder', -46, -20, 92, 96, 'Router')
      const nodes: FlowNode[] = [cloud, router]
      const edges: FlowEdge[] = []
      const positions = [-150, 0, 150]
      for (let i = 0; i < 3; i++) {
        const pc = mkTpl(newId, 'rect', positions[i] - 56, 120, 112, 56, `PC ${i + 1}`)
        nodes.push(pc)
        edges.push(edgeTpl(newId, router.id, pc.id, 'bottom', 'top'))
      }
      edges.push(edgeTpl(newId, cloud.id, router.id, 'bottom', 'top'))
      return { nodes, edges }
    },
  },
]

// ===========================================================================
// 3) .drawio (mxGraphModel) XML interchange.
// ===========================================================================

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function shapeStyle(shape: ShapeKind, d: FlowNodeData): string {
  let base = ''
  switch (shape) {
    case 'roundedRect':
      base = 'rounded=1;'
      break
    case 'ellipse':
      base = 'ellipse;'
      break
    case 'diamond':
      base = 'rhombus;'
      break
    case 'parallelogram':
      base = 'parallelogram;'
      break
    case 'hexagon':
      base = 'hexagon;'
      break
    case 'cylinder':
      base = 'shape=cylinder3;'
      break
    case 'text':
      base = 'text;html=1;'
      break
    case 'container':
      base = 'swimlane;startSize=24;'
      break
    case 'image':
      base = `shape=image;html=1;image=${d.image || ''};`
      break
    case 'richtext':
      base = 'ctt=richtext;whiteSpace=wrap;html=1;'
      break
    case 'table':
      base = 'ctt=table;whiteSpace=wrap;html=1;'
      break
    default:
      base = ''
  }
  const fontStyle =
    (d.bold ? 1 : 0) + (d.italic ? 2 : 0)
  const style = [
    base,
    'whiteSpace=wrap;html=1;',
    `fillColor=${d.fill || '#ffffff'};`,
    `strokeColor=${d.stroke || '#000000'};`,
    `strokeWidth=${d.strokeWidth || 2};`,
    `fontSize=${d.fontSize || 13};`,
    `fontColor=${d.textColor || '#000000'};`,
    fontStyle ? `fontStyle=${fontStyle};` : '',
  ].join('')
  return style
}

function edgeStyle(e: FlowEdge): string {
  const d = (e.data ?? {}) as FlowNodeData & { pathType?: string; dashed?: boolean; arrow?: boolean; startArrow?: boolean; stroke?: string; strokeWidth?: number; label?: string }
  const pathType = (d.pathType as string) ?? 'smoothstep'
  let edgeStylePart = 'edgeStyle=orthogonalEdgeStyle;rounded=1;'
  if (pathType === 'smooth') edgeStylePart = 'edgeStyle=none;curved=1;'
  else if (pathType === 'straight') edgeStylePart = 'edgeStyle=none;'
  else if (pathType === 'step') edgeStylePart = 'edgeStyle=orthogonalEdgeStyle;rounded=0;'
  const parts = [
    edgeStylePart,
    `endArrow=${d.arrow !== false ? 'classic' : 'none'};`,
    d.startArrow ? 'startArrow=classic;' : '',
    'html=1;',
    d.dashed ? 'dashed=1;' : '',
    `strokeColor=${d.stroke || '#000000'};`,
    `strokeWidth=${d.strokeWidth || 2};`,
  ]
  return parts.join('')
}

export function flowToDrawio(model: FlowModel): string {
  const cells: string[] = []
  cells.push('<mxCell id="0" />')
  cells.push('<mxCell id="1" parent="0" />')
  for (const n of model.nodes) {
    const d = n.data
    const style = shapeStyle(d.shape, d)
    const label = d.shape === 'richtext' ? d.richText || '' : d.label || ''
    cells.push(
      `<mxCell id="${n.id}" value="${escapeXml(label)}" style="${escapeXml(style)}" vertex="1" parent="1">` +
        `<mxGeometry x="${n.position.x}" y="${n.position.y}" width="${d.width}" height="${d.height}" as="geometry"/>` +
        `</mxCell>`,
    )
  }
  for (const e of model.edges) {
    const d = (e.data ?? {}) as FlowNodeData
    const style = edgeStyle(e)
    const pts = (d.points ?? []) as { x: number; y: number }[]
    const pointsXml = pts.length
      ? `<Array as="points">${pts.map((p) => `<mxPoint x="${p.x}" y="${p.y}"/>`).join('')}</Array>`
      : ''
    cells.push(
      `<mxCell id="${e.id}" value="${escapeXml(d.label || '')}" style="${escapeXml(style)}" edge="1" parent="1" source="${e.source}" target="${e.target}">` +
        `<mxGeometry relative="1" as="geometry">${pointsXml}</mxGeometry>` +
        `</mxCell>`,
    )
  }
  return (
    `<mxGraphModel dx="800" dy="600" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="850" pageHeight="1100" math="0" shadow="0">` +
    `<root>${cells.join('')}</root></mxGraphModel>`
  )
}

function parseStyle(s: string): { shape: ShapeKind; data: Partial<FlowNodeData> } {
  const has = (t: string) => s.includes(t)
  let shape: ShapeKind = 'rect'
  if (has('ellipse')) shape = 'ellipse'
  else if (has('rhombus')) shape = 'diamond'
  else if (has('rounded=1') || has('rounded=1;')) shape = 'roundedRect'
  else if (has('parallelogram')) shape = 'parallelogram'
  else if (has('hexagon')) shape = 'hexagon'
  else if (has('shape=cylinder') || has('cylinder3')) shape = 'cylinder'
  else if (has('text;') || has('text;html')) shape = 'text'
  else if (has('swimlane')) shape = 'container'
  else if (has('shape=image')) shape = 'image'
  else if (has('ctt=richtext')) shape = 'richtext'
  else if (has('ctt=table')) shape = 'table'

  const get = (key: string): string | null => {
    const m = s.match(new RegExp(`${key}=([^;]+)`))
    return m ? m[1] : null
  }
  const data: Partial<FlowNodeData> = {}
  const fill = get('fillColor')
  if (fill) data.fill = fill
  const stroke = get('strokeColor')
  if (stroke) data.stroke = stroke
  const sw = get('strokeWidth')
  if (sw) data.strokeWidth = Number(sw) || 2
  const fs = get('fontSize')
  if (fs) data.fontSize = Number(fs) || 13
  const fc = get('fontColor')
  if (fc) data.textColor = fc
  const fst = get('fontStyle')
  if (fst) {
    const v = Number(fst) || 0
    data.bold = (v & 1) === 1
    data.italic = (v & 2) === 2
  }
  if (has('dashed=1')) data.dashed = true
  const img = get('image')
  if (img && shape === 'image') (data as Partial<FlowNodeData> & { image?: string }).image = img
  return { shape, data }
}

function parseEdgeStyle(s: string): Partial<FlowNodeData> {
  const has = (t: string) => s.includes(t)
  const data: Partial<FlowNodeData> = {}
  data.pathType = has('curved=1')
    ? 'smooth'
    : has('edgeStyle=none') && !has('curved')
      ? 'straight'
      : has('rounded=0')
        ? 'step'
        : 'smoothstep'
  if (has('dashed=1')) data.dashed = true
  data.arrow = !has('endArrow=none')
  data.startArrow = has('startArrow=classic')
  const sc = s.match(/strokeColor=([^;]+)/)
  if (sc) data.stroke = sc[1]
  const sw = s.match(/strokeWidth=([^;]+)/)
  if (sw) data.strokeWidth = Number(sw[1]) || 2
  return data
}

export function drawioToFlow(xml: string, newId: IdGen): FlowModel {
  const parser = new DOMParser()
  const doc = parser.parseFromString(xml, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length > 0) {
    return { nodes: [], edges: [] }
  }
  const cells = Array.from(doc.getElementsByTagName('mxCell'))
  const idMap = new Map<string, string>() // original drawio id -> new id
  const nodes: FlowNode[] = []
  const edges: FlowEdge[] = []
  for (const c of cells) {
    if (c.getAttribute('vertex') === '1') {
      const origId = c.getAttribute('id') || ''
      const nid = newId('n')
      idMap.set(origId, nid)
      const geo = c.getElementsByTagName('mxGeometry')[0]
      const x = Number(geo?.getAttribute('x') || 0)
      const y = Number(geo?.getAttribute('y') || 0)
      const w = Number(geo?.getAttribute('width') || 120)
      const h = Number(geo?.getAttribute('height') || 60)
      const style = c.getAttribute('style') || ''
      const { shape, data } = parseStyle(style)
      const label = c.getAttribute('value') || ''
      const node: FlowNode = {
        id: nid,
        type: 'shape',
        position: { x, y },
        width: w,
        height: h,
        data: {
          shape,
          label: shape === 'richtext' ? '' : label,
          fill: data.fill ?? DEFAULT_FILL,
          stroke: data.stroke ?? DEFAULT_STROKE,
          strokeWidth: data.strokeWidth ?? STROKE_W,
          fontSize: data.fontSize ?? 13,
          bold: data.bold ?? false,
          italic: data.italic ?? false,
          textColor: data.textColor ?? '#1e293b',
          width: w,
          height: h,
          ...(data.image ? { image: data.image } : {}),
          ...(shape === 'richtext' ? { richText: label } : {}),
        },
        style: { width: w, height: h },
      }
      nodes.push(node)
    }
  }
  for (const c of cells) {
    if (c.getAttribute('edge') === '1') {
      const sOrig = c.getAttribute('source') || ''
      const tOrig = c.getAttribute('target') || ''
      const source = idMap.get(sOrig)
      const target = idMap.get(tOrig)
      if (!source || !target) continue
      const style = c.getAttribute('style') || ''
      const edata = parseEdgeStyle(style)
      const label = c.getAttribute('value') || ''
      const geo = c.getElementsByTagName('mxGeometry')[0]
      const arr = geo?.getElementsByTagName('Array')[0]
      const points: { x: number; y: number }[] = []
      if (arr) {
        for (const pt of Array.from(arr.getElementsByTagName('mxPoint'))) {
          points.push({ x: Number(pt.getAttribute('x') || 0), y: Number(pt.getAttribute('y') || 0) })
        }
      }
      const e: FlowEdge = {
        id: newId('e'),
        source,
        target,
        type: 'default',
        data: { label, ...edata, points: points.length ? points : undefined },
      }
      edges.push(styleEdge(e))
    }
  }
  return { nodes, edges }
}

// ===========================================================================
// 4) Generic text download (used by .drawio export).
// ===========================================================================

export function downloadText(filename: string, text: string, mime: string) {
  const blob = new Blob([text], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
