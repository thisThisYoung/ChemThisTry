import type { ProjectDoc } from '../types'

export interface RelNode {
  id: string
  name: string
  type: string
}

export interface RelEdge {
  /** id of the document that holds/references the link (the "from" side). */
  source: string
  /** id of the referenced document (the "to" side). */
  target: string
  /** Where the relationship was derived from. */
  kind: 'binding' | 'canvas-link' | 'wikilink' | 'figure-link'
}

export interface RelGraph {
  nodes: RelNode[]
  edges: RelEdge[]
}

// Maps a fabric object's `sourceType` (as stored on linked canvas objects) to
// the corresponding ChemThis document type.
const SOURCE_TYPE_TO_DOC: Record<string, string> = {
  sketcher: 'sketch',
  moleculer: 'molecule',
  graph: 'graph',
  flow: 'flowviewer',
}

/**
 * Derive the document relationship graph from the project docs. Every document
 * becomes a node; edges are derived entirely from existing data (no new fields):
 *
 *  - graph → sheet : the graph's bound dataset id, read from
 *    `GraphBinding.datasetId` (or, as a fallback, `PlotConfig.datasetId`).
 *  - canvas → sketch / molecule / graph : each linked fabric object embedded
 *    in the canvas `content` JSON carries `sourceDocId` + `sourceType`.
 *  - article → article : Obsidian-style wiki links `[[DocName]]` found in the
 *    article's `mdText`, resolved to the article doc whose name matches (the
 *    same contract as WikiLink.resolveTarget in the editor).
 *  - article → graph / sketch / molecule / flow / canvas : figures exported
 *    into the article from a viewer store their source doc id in the image
 *    title slot (`from=<docId>`), resolved to a `figure-link` edge.
 *
 * Fabric JSON is parsed defensively — a malformed `content` string is ignored
 * rather than throwing.
 */
export function buildRelGraph(docs: Record<string, ProjectDoc>): RelGraph {
  const docList = Object.values(docs)
  const nodes: RelNode[] = docList.map((d) => ({ id: d.id, name: d.name, type: d.type }))
  const edges: RelEdge[] = []

  // article docs keyed by lower-cased name, for wiki-link resolution.
  const articleByName = new Map<string, ProjectDoc>()
  for (const d of docList) {
    if (d.type === 'article') articleByName.set(d.name.trim().toLowerCase(), d)
  }

  for (const d of docList) {
    if (d.type === 'graph') {
      const dsId = d.binding?.datasetId ?? d.plotConfig?.datasetId
      if (dsId && docs[dsId]) {
        edges.push({ source: d.id, target: dsId, kind: 'binding' })
      }
    } else if (d.type === 'canvas' && d.content) {
      try {
        const json = JSON.parse(d.content) as {
          objects?: Array<{ linked?: boolean; sourceDocId?: string; sourceType?: string }>
        }
        for (const o of json.objects ?? []) {
          if (
            o.linked &&
            o.sourceDocId &&
            o.sourceType &&
            SOURCE_TYPE_TO_DOC[o.sourceType] &&
            docs[o.sourceDocId]
          ) {
            edges.push({ source: d.id, target: o.sourceDocId, kind: 'canvas-link' })
          }
        }
      } catch {
        // Malformed Fabric JSON — skip this canvas rather than crash the panel.
      }
    } else if (d.type === 'article' && d.mdText) {
      // Obsidian-style wiki links `[[DocName]]` → edges to matching articles.
      const seen = new Set<string>()
      const re = /\[\[([^\]\n]+)\]\]/g
      let m: RegExpExecArray | null
      while ((m = re.exec(d.mdText))) {
        const name = m[1].trim()
        if (!name) continue
        const key = name.toLowerCase()
        if (seen.has(key)) continue
        const hit = articleByName.get(key)
        if (hit && hit.id !== d.id) {
          seen.add(key)
          edges.push({ source: d.id, target: hit.id, kind: 'wikilink' })
        }
      }
      // Figures exported from a viewer (graph / sketch / molecule / flow /
      // canvas) into this article carry their SOURCE document id in the image
      // markdown title slot as `from=<docId>` (see articlerExport and the
      // ArticlerImage node). Each such reference becomes a `figure-link` edge
      // from this article back to the source document, so the graph shows
      // which figures originated where.
      const figSeen = new Set<string>()
      const imgRe = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g
      let im: RegExpExecArray | null
      while ((im = imgRe.exec(d.mdText))) {
        const fm = /(?:^|[\s,;])from=([^\s";]+)/.exec(im[2] || '')
        if (!fm) continue
        const fromId = fm[1]
        if (!fromId || !docs[fromId] || fromId === d.id) continue
        const key = `${d.id}->${fromId}`
        if (figSeen.has(key)) continue
        figSeen.add(key)
        edges.push({ source: d.id, target: fromId, kind: 'figure-link' })
      }
    }
  }

  return { nodes, edges }
}
