/**
 * Plain-text abstraction of a Flow diagram: one line per node (label + shape)
 * and one per connector (source → target, with its label). Shared by:
 *   - FlowViewer's "Extra Info" popover (FlowText), and
 *   - the Export-to-Canvas payload + the canvas-side 附加信息 chunk sync
 *     (#1373), which rebuilds the abstraction when the source flow doc changes.
 * Lives in a leaf lib so Canvas can import it without pulling in the whole
 * FlowViewer plugin / @xyflow/react.
 */
export interface FlowNodeLite {
  id?: string
  data?: { label?: string; shape?: string }
}
export interface FlowEdgeLite {
  source?: string
  target?: string
  data?: { label?: string }
}

export function flowAbstractText(
  nodes: FlowNodeLite[],
  edges: FlowEdgeLite[],
  t: (k: string) => string,
): string {
  const labelOf = (id?: string) => nodes.find((n) => n.id === id)?.data?.label || id || ''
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

/** Parse a persisted flow doc model (`{nodes, edges}` JSON string) tolerantly. */
export function parseFlowLite(raw?: string | null): { nodes: FlowNodeLite[]; edges: FlowEdgeLite[] } {
  try {
    const m = JSON.parse(raw ?? '')
    return {
      nodes: Array.isArray(m?.nodes) ? m.nodes : [],
      edges: Array.isArray(m?.edges) ? m.edges : [],
    }
  } catch {
    return { nodes: [], edges: [] }
  }
}
