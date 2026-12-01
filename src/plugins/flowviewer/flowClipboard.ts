import type { Node, Edge } from '@xyflow/react'

export interface FlowClipboardData {
  nodes: Node[]
  edges: Edge[]
}

// Module-level singleton (NOT a component ref). The Flow editor is mounted once
// per document (docId); a component-level useRef clipboard is wiped on every
// document switch, so copy/paste could never cross documents. Keeping the
// payload here lets a copy made in one document be pasted into any other.
let clipboard: FlowClipboardData | null = null

export const flowClipboard = {
  get: (): FlowClipboardData | null => clipboard,
  set: (data: FlowClipboardData | null) => {
    clipboard = data
  },
  has: () => clipboard != null && clipboard.nodes.length > 0,
}
