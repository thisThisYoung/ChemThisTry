// Verify buildRelGraph derives wiki-link edges from article mdText, and that
// the pre-existing binding / canvas-link edges still work.
import { buildRelGraph } from '/tmp/relgraph.mjs'

let pass = 0, fail = 0
const check = (n, c) => { if (c) { pass++; console.log('  PASS', n) } else { fail++; console.log('  FAIL', n) } }

const docs = {
  A: { id: 'A', type: 'article', name: 'A Note', mdText: 'see [[B Note]] and [[C Note]] and [[A Note]] and [[Ghost]]' },
  B: { id: 'B', type: 'article', name: 'B Note', mdText: '' },
  C: { id: 'C', type: 'article', name: 'C Note', mdText: '' },
  S: { id: 'S', type: 'sheet', name: 'Data' },
  G: { id: 'G', type: 'graph', name: 'Graph', binding: { datasetId: 'S' } },
  CV: { id: 'CV', type: 'canvas', name: 'Canvas', content: JSON.stringify({ objects: [{ linked: true, sourceDocId: 'B', sourceType: 'sketcher' }] }) },
}

const { nodes, edges } = buildRelGraph(docs)
check('6 nodes', nodes.length === 6)
const wl = edges.filter((e) => e.kind === 'wikilink')
check('2 wikilink edges (B,C; self + ghost dropped)', wl.length === 2)
check('A->B wikilink', wl.some((e) => e.source === 'A' && e.target === 'B'))
check('A->C wikilink', wl.some((e) => e.source === 'A' && e.target === 'C'))
check('no A->A self edge', !wl.some((e) => e.source === 'A' && e.target === 'A'))
check('no Ghost edge', !edges.some((e) => e.target === 'Ghost'))
check('graph->sheet binding survives', edges.some((e) => e.kind === 'binding' && e.source === 'G' && e.target === 'S'))
check('canvas->sketch link survives', edges.some((e) => e.kind === 'canvas-link' && e.source === 'CV' && e.target === 'B'))

// case-insensitive resolution (matches WikiLink.resolveTarget)
const docs2 = {
  X: { id: 'X', type: 'article', name: 'X', mdText: '[[lower]]' },
  Y: { id: 'Y', type: 'article', name: 'Lower', mdText: '' },
}
const r2 = buildRelGraph(docs2)
check('case-insensitive wiki resolve', r2.edges.some((e) => e.source === 'X' && e.target === 'Y'))

console.log(`\nRESULT: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
