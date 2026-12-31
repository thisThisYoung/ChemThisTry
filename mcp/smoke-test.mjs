#!/usr/bin/env node
/**
 * Smoke test for the ChemThisTry MCP server.
 *
 * Spawns the server, drives it over stdio with a scripted JSON-RPC session, and
 * asserts the responses. Also verifies that the .ctt it writes is re-openable
 * (round-trip). Exits non-zero on any failure.
 *
 * Run:  node mcp/smoke-test.mjs
 */

import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync, rmSync, readFileSync, writeFileSync } from 'node:fs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SERVER = join(__dirname, 'chemthistry-mcp.mjs')
const TEST_FILE = join(tmpdir(), `chemthis-mcp-smoke-${Date.now()}.ctt`)

let passed = 0
let failed = 0
function assert(cond, label) {
  if (cond) { passed++; console.log(`  \u2713 ${label}`) }
  else { failed++; console.error(`  \u2717 ${label}`) }
}

// --- minimal JSON-RPC-over-stdio client -----------------------------------
const proc = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'inherit'] })
let buf = ''
const pending = new Map()
proc.stdout.setEncoding('utf-8')
proc.stdout.on('data', (chunk) => {
  buf += chunk
  let nl
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim()
    buf = buf.slice(nl + 1)
    if (!line) continue
    const msg = JSON.parse(line)
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  }
})

let nextId = 1
function call(method, params) {
  const id = nextId++
  return new Promise((res) => {
    pending.set(id, res)
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
}
/** Parse the text content of a tools/call result. Error results carry plain text. */
function toolResult(resp) {
  const text = resp.result?.content?.[0]?.text ?? '{}'
  const isError = !!resp.result?.isError
  if (isError) return { isError, data: text }
  return { isError, data: JSON.parse(text) }
}

async function main() {
  console.log('ChemThisTry MCP smoke test\n')

  // 1. initialize
  const init = await call('initialize', {})
  assert(init.result?.serverInfo?.name === 'chemthistry-mcp', 'initialize returns serverInfo')
  assert(!!init.result?.capabilities?.tools, 'advertises tools capability')

  // 2. tools/list
  const list = await call('tools/list', {})
  const names = (list.result?.tools ?? []).map((t) => t.name)
  const expected = ['list_projects', 'read_project', 'read_sheet', 'create_project', 'add_sheet', 'add_graph', 'export_sheet_csv', 'add_sketch', 'read_sketch', 'add_molecule', 'read_molecule', 'add_flow', 'read_flow', 'add_canvas', 'read_canvas', 'add_article', 'read_article']
  assert(expected.every((n) => names.includes(n)), `tools/list has all ${expected.length} tools (${names.length} total)`)

  // 3. create_project
  const created = toolResult(await call('tools/call', { name: 'create_project', arguments: { file: TEST_FILE, projectName: 'Smoke Test', overwrite: true } }))
  assert(!created.isError && created.data.ok, 'create_project succeeds')
  assert(existsSync(TEST_FILE), 'project file written to disk')

  // 4. add_sheet
  const sheet = toolResult(await call('tools/call', { name: 'add_sheet', arguments: {
    file: TEST_FILE,
    name: 'Kinetics',
    columns: [
      { name: 'Time', unit: 's', values: [0, 1, 2, 3, 4] },
      { name: 'Signal', unit: 'a.u.', values: [0.1, 2.4, 4.7, 7.1, 9.6] },
    ],
  } }))
  assert(!sheet.isError && sheet.data.ok, 'add_sheet succeeds')
  assert(sheet.data.rowCount === 5, `sheet has 5 rows (got ${sheet.data.rowCount})`)
  const sheetId = sheet.data.sheetId

  // 5. add_graph (by column name)
  const graph = toolResult(await call('tools/call', { name: 'add_graph', arguments: {
    file: TEST_FILE, sheet: 'Kinetics', xColumn: 'Time', yColumns: ['Signal'], chartType: 'scatter-line',
  } }))
  assert(!graph.isError && graph.data.ok, 'add_graph succeeds')
  assert(graph.data.chartType === 'scatter-line', 'graph chartType preserved')

  // 6. read_project (round-trip)
  const proj = toolResult(await call('tools/call', { name: 'read_project', arguments: { file: TEST_FILE } }))
  assert(proj.data.projectName === 'Smoke Test', 'read_project returns project name')
  assert(proj.data.documents.length === 2, `project has 2 documents (got ${proj.data.documents?.length})`)
  assert(proj.data.datasets.some((d) => d.id === sheetId && d.rowCount === 5), 'dataset round-trips with 5 rows')

  // 7. read_sheet
  const rs = toolResult(await call('tools/call', { name: 'read_sheet', arguments: { file: TEST_FILE, sheet: 'Kinetics' } }))
  assert(rs.data.columns.length === 2 && rs.data.columns[0].name === 'Time', 'read_sheet returns columns')
  assert(rs.data.columns[0].values[2] === 2, 'cell values are correct')

  // 8. export_sheet_csv
  const csv = toolResult(await call('tools/call', { name: 'export_sheet_csv', arguments: { file: TEST_FILE, sheet: 'Kinetics' } }))
  assert(/^Time,Signal/.test(csv.data.csv), 'export_sheet_csv header correct')
  assert(csv.data.csv.split('\n').length === 6, 'CSV has header + 5 rows')

  // 8b. add_sketch + read_sketch (round-trip)
  const MOL = 'ChemThisTry\n\n  0  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0\nM  END'
  const sketch = toolResult(await call('tools/call', { name: 'add_sketch', arguments: { file: TEST_FILE, name: 'Benzene', structure: MOL } }))
  assert(!sketch.isError && sketch.data.ok, 'add_sketch succeeds')
  const rsk = toolResult(await call('tools/call', { name: 'read_sketch', arguments: { file: TEST_FILE, sketch: 'Benzene' } }))
  assert(rsk.data.structure.includes('V2000'), 'read_sketch returns the MOLfile structure')

  // 8c. add_molecule + read_molecule (round-trip)
  const XYZ = '3\n\nC    0.0 0.0 0.0\nO    1.2 0.0 0.0\nH   -0.5 0.9 0.0\n'
  const mol = toolResult(await call('tools/call', { name: 'add_molecule', arguments: { file: TEST_FILE, name: 'Water', text: XYZ, format: 'xyz' } }))
  assert(!mol.isError && mol.data.ok, 'add_molecule succeeds')
  assert(mol.data.format === 'xyz', 'molecule format preserved')
  const rmol = toolResult(await call('tools/call', { name: 'read_molecule', arguments: { file: TEST_FILE, molecule: 'Water' } }))
  assert(rmol.data.text.includes('O'), 'read_molecule returns the structure text')

  // 8d. add_flow + read_flow (round-trip)
  const flowModel = {
    nodes: [
      { id: 'n1', position: { x: 0, y: 0 }, data: { shape: 'rect', label: 'Start' } },
      { id: 'n2', position: { x: 200, y: 0 }, data: { shape: 'ellipse', label: 'End' } },
    ],
    edges: [{ id: 'e1', source: 'n1', target: 'n2', data: { label: 'next' } }],
  }
  const flow = toolResult(await call('tools/call', { name: 'add_flow', arguments: { file: TEST_FILE, name: 'Pipeline', flow: flowModel } }))
  assert(!flow.isError && flow.data.ok, 'add_flow succeeds')
  assert(flow.data.nodeCount === 2 && flow.data.edgeCount === 1, 'flow node/edge counts correct')
  const rflow = toolResult(await call('tools/call', { name: 'read_flow', arguments: { file: TEST_FILE, flow: 'Pipeline' } }))
  assert(rflow.data.model.nodes.length === 2 && rflow.data.model.edges.length === 1, 'read_flow returns the model')

  // 8f. add_canvas + read_canvas (round-trip)
  const fabricJson = {
    version: '5.3.0',
    objects: [
      { type: 'rect', left: 10, top: 10, width: 80, height: 40, fill: 'red' },
      { type: 'circle', left: 120, top: 10, radius: 25, fill: 'blue' },
    ],
    background: '#ffffff',
  }
  const canvas = toolResult(await call('tools/call', { name: 'add_canvas', arguments: { file: TEST_FILE, name: 'Logo', content: fabricJson } }))
  assert(!canvas.isError && canvas.data.ok, 'add_canvas succeeds')
  assert(canvas.data.hasContent === true, 'add_canvas records hasContent=true')
  const rcanvas = toolResult(await call('tools/call', { name: 'read_canvas', arguments: { file: TEST_FILE, canvas: 'Logo' } }))
  assert(rcanvas.data.objectCount === 2, `read_canvas parses 2 objects (got ${rcanvas.data.objectCount})`)
  assert(rcanvas.data.content.includes('"rect"'), 'read_canvas returns the Fabric JSON content')

  // 8g. add_canvas with no content (empty canvas)
  const emptyCanvas = toolResult(await call('tools/call', { name: 'add_canvas', arguments: { file: TEST_FILE, name: 'Empty' } }))
  assert(!emptyCanvas.isError && emptyCanvas.data.ok && emptyCanvas.data.hasContent === false, 'add_canvas with no content creates an empty canvas')

  // 8h. final project summary round-trip
  const proj2 = toolResult(await call('tools/call', { name: 'read_project', arguments: { file: TEST_FILE } }))
  assert(proj2.data.documents.length === 7, `project now has 7 documents (got ${proj2.data.documents?.length})`)
  const types = proj2.data.documents.map((d) => d.type).sort()
  assert(types.includes('sketch') && types.includes('molecule') && types.includes('flowviewer') && types.includes('canvas'), 'project lists sketch/molecule/flowviewer/canvas types')

  const legacy = TEST_FILE + '.legacy.ctt'
  try {
    writeFileSync(legacy, JSON.stringify({ docs: {}, figures: { sample: 'image-data' }, folders: ['A'] }))
    const added = toolResult(await call('tools/call', { name: 'add_article', arguments: {
      file: legacy, mdText: '![图](attachment:sample)',
    } }))
    const saved = JSON.parse(readFileSync(legacy, 'utf8'))
    assert(added.data.ok && saved.figures.sample === 'image-data' && saved.folders[0] === 'A',
      'legacy attachments and folders survive edits')
  } finally {
    rmSync(legacy, { force: true })
  }

  // 9. error path
  const err = toolResult(await call('tools/call', { name: 'read_sheet', arguments: { file: TEST_FILE, sheet: 'DoesNotExist' } }))
  const article = toolResult(await call('tools/call', { name: 'add_article', arguments: {
    file: TEST_FILE, name: 'Notes', mdText: '# 光谱数据',
  } }))
  assert(article.data.ok, 'add_article succeeds')
  const notes = toolResult(await call('tools/call', { name: 'read_article', arguments: {
    file: TEST_FILE, article: article.data.articleId,
  } }))
  assert(notes.data.mdText === '# 光谱数据', 'article Markdown round-trips')
  assert(err.isError, 'missing sheet returns isError')

  // cleanup
  if (existsSync(TEST_FILE)) rmSync(TEST_FILE)
  proc.stdin.end()

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((e) => {
  console.error('Smoke test crashed:', e)
  try { if (existsSync(TEST_FILE)) rmSync(TEST_FILE) } catch { /* ignore */ }
  proc.kill()
  process.exit(1)
})
