#!/usr/bin/env node
/**
 * ChemThisTry MCP server (stdio).
 *
 * Exposes ChemThisTry project files (.ctt) to any Model Context Protocol client
 * (Claude Desktop, Cline, Continue, custom agents, …) so an AI can create and
 * edit projects — add data sheets, plot graphs, read/export data — without the
 * app running.
 *
 * Design notes
 * ------------
 * - Zero new runtime dependencies: reuses `better-sqlite3` already vendored in
 *   the app's node_modules. No @modelcontextprotocol/sdk, no zod, no express.
 * - Operates directly on the `.ctt` SQLite schema defined by electron/projectDb.ts:
 *       meta(key, value) / docs(id, ord, json) / datasets(id, ord, json) / panes(ord, json)
 *   Files written here open natively in the app; files written by the app are
 *   read here.
 * - Transport: newline-delimited JSON-RPC 2.0 over stdio (the MCP stdio
 *   convention). One JSON object per line, no embedded newlines.
 *
 * Run:  node mcp/chemthistry-mcp.mjs
 * (see mcp/README.md for client configuration examples)
 */

import { createRequire } from 'node:module'
import { existsSync, renameSync, writeFileSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve, extname } from 'node:path'

const require = createRequire(import.meta.url)
const __dirname = dirname(fileURLToPath(import.meta.url))

const SERVER_NAME = 'chemthistry-mcp'
const SERVER_VERSION = '1.1.0'
const PROTOCOL_VERSION = '2024-11-05'

/**
 * SQLite backend selection.
 *
 * Prefer Node's built-in `node:sqlite` (zero native deps, no architecture
 * mismatch — the app's vendored better-sqlite3 binary may be built for a
 * different ABI/arch than the Node running this server). Fall back to
 * better-sqlite3 for older Node versions that lack `node:sqlite`.
 *
 * Both backends are driven through the same minimal surface: a constructor,
 * `.exec(sql)`, `.prepare(sql)` → { run, get, all }, and `.close()`.
 */
let openDb
try {
  const { DatabaseSync } = require('node:sqlite')
  openDb = (path, readonly) =>
    readonly ? new DatabaseSync(path, { readOnly: true }) : new DatabaseSync(path)
} catch {
  let Database
  try {
    Database = require('better-sqlite3')
  } catch {
    try {
      Database = require(resolve(__dirname, '..', 'node_modules', 'better-sqlite3'))
    } catch {
      process.stderr.write(
        'FATAL: no SQLite backend. Use Node >= 22.5 (built-in node:sqlite) or run `npm install` for better-sqlite3.\n',
      )
      process.exit(1)
    }
  }
  openDb = (path, readonly) =>
    new Database(path, readonly ? { readonly: true, fileMustExist: true } : undefined)
}

// ---------------------------------------------------------------------------
// .ctt read / write (mirrors electron/projectDb.ts)
// ---------------------------------------------------------------------------

const SQLITE_MAGIC = 'SQLite format 3\0'
let _uidCounter = 0
const uid = (prefix) => `${prefix}_${Date.now().toString(36)}_${(_uidCounter++).toString(36)}`

function isSqliteFile(filePath) {
  if (!existsSync(filePath)) return false
  try {
    return readFileSync(filePath).subarray(0, 16).toString('binary') === SQLITE_MAGIC
  } catch {
    return false
  }
}

/** Read a .ctt (SQLite, or legacy JSON) into a plain project object. */
function readProject(filePath) {
  if (extname(filePath).toLowerCase() !== '.ctt') throw new Error('Expected a .ctt project')
  if (!existsSync(filePath)) throw new Error(`File not found: ${filePath}`)
  if (!isSqliteFile(filePath)) {
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8'))
    if (!parsed?.docs || typeof parsed.docs !== 'object' || Array.isArray(parsed.docs)) throw new Error('Invalid .ctt project')
    return {
      ...parsed,
      version: Number(parsed.version ?? 1),
      projectName: parsed.projectName ?? 'Untitled',
      theme: parsed.theme ?? 'system',
      docs: parsed.docs ?? {},
      datasets: parsed.datasets ?? {},
      panes: parsed.panes ?? [],
      activePaneId: parsed.activePaneId ?? '',
    }
  }
  const db = openDb(filePath, true)
  try {
    const meta = new Map()
    for (const r of db.prepare('SELECT key, value FROM meta').all()) meta.set(r.key, r.value)
    const docs = {}
    for (const r of db.prepare('SELECT id, json FROM docs ORDER BY ord').all()) docs[r.id] = JSON.parse(r.json)
    const datasets = {}
    for (const r of db.prepare('SELECT id, json FROM datasets ORDER BY ord').all()) datasets[r.id] = JSON.parse(r.json)
    const panes = db.prepare('SELECT json FROM panes ORDER BY ord').all().map((r) => JSON.parse(r.json))
    return {
      version: Number(meta.get('version') ?? 1),
      projectName: meta.get('projectName') ?? 'Untitled',
      theme: meta.get('theme') ?? 'system',
      activePaneId: meta.get('activePaneId') ?? '',
      docs,
      datasets,
      panes,
    }
  } finally {
    db.close()
  }
}

// All add_* operations insert exactly one document. Preserve other tables,
// attachments and metadata instead of deleting and rebuilding the project.
function appendDocument(filePath, data, id) {
  if (extname(filePath).toLowerCase() !== '.ctt') throw new Error('Expected a .ctt project')
  if (!isSqliteFile(filePath)) {
    const temp = filePath + '.' + uid('tmp')
    writeFileSync(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
    renameSync(temp, filePath)
    return
  }
  const db = openDb(filePath, false)
  try {
    db.exec('BEGIN IMMEDIATE')
    for (const table of ['docs', 'datasets']) {
      if (!Object.hasOwn(data[table], id)) continue
      db.prepare('INSERT INTO ' + table + ' (id, ord, json) SELECT ?, COALESCE(MAX(ord), -1)+1, ? FROM ' + table)
        .run(id, JSON.stringify(data[table][id]))
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

function writeProject(filePath, data) {
  if (['-wal', '-shm', '-journal'].some(ext => existsSync(filePath + ext))) {
    throw new Error('Project has SQLite side files. Close it first or choose a new path.')
  }
  const temp = filePath + '.' + uid('new')
  writeFileSync(temp, '', { flag: 'wx', mode: 0o600 })
  const db = openDb(temp, false)
  try {
    db.exec('PRAGMA journal_mode = WAL')
    db.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE docs (id TEXT PRIMARY KEY, ord INTEGER, json TEXT);
      CREATE TABLE datasets (id TEXT PRIMARY KEY, ord INTEGER, json TEXT);
      CREATE TABLE panes (ord INTEGER PRIMARY KEY, json TEXT);
    `)
    const setMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
    const insDoc = db.prepare('INSERT INTO docs (id, ord, json) VALUES (?, ?, ?)')
    const insDs = db.prepare('INSERT INTO datasets (id, ord, json) VALUES (?, ?, ?)')
    const insPane = db.prepare('INSERT INTO panes (ord, json) VALUES (?, ?)')

    db.exec('BEGIN')
    try {
      setMeta.run('version', String(data.version ?? 1))
      setMeta.run('projectName', data.projectName ?? 'Untitled')
      setMeta.run('theme', data.theme ?? 'system')
      setMeta.run('activePaneId', data.activePaneId ?? '')
      Object.entries(data.docs ?? {}).forEach(([id, doc], i) => insDoc.run(id, i, JSON.stringify(doc)))
      Object.entries(data.datasets ?? {}).forEach(([id, ds], i) => insDs.run(id, i, JSON.stringify(ds)))
      ;(data.panes ?? []).forEach((pane, i) => insPane.run(i, JSON.stringify(pane)))
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
    // Collapse the WAL into the main file so the .ctt is a single, portable file.
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    db.exec('PRAGMA journal_mode = DELETE')
  } finally {
    db.close()
  }
  renameSync(temp, filePath)
}

// ---------------------------------------------------------------------------
// Domain helpers (sheets, columns, graphs) — mirror the app's data model
// ---------------------------------------------------------------------------

function emptyProject(name) {
  const paneId = uid('pane')
  return {
    version: 1,
    projectName: name || 'Untitled',
    theme: 'system',
    docs: {},
    datasets: {},
    // One default (empty) pane so the workspace renders correctly on open.
    panes: [{ id: paneId, tabs: [], activeTabId: null }],
    activePaneId: paneId,
  }
}

function makeColumn(name, values, unit) {
  const vals = Array.isArray(values) ? values : []
  const isNumeric = vals.every((v) => v === '' || v === null || typeof v === 'number' || !Number.isNaN(Number(v)))
  const coerced = vals.map((v) =>
    isNumeric ? (v === '' || v === null ? NaN : Number(v)) : String(v),
  )
  return {
    id: uid('col'),
    name: String(name),
    type: isNumeric ? 'number' : 'text',
    unit: unit ? String(unit) : '',
    label: '',
    values: coerced,
    valuesIsLatex: coerced.map(() => false),
  }
}

/** Find a sheet doc by id or (case-insensitive) name; returns {docId,datasetId}. */
function resolveSheet(project, ref) {
  const byId = project.docs[ref]
  if (byId && byId.type === 'sheet') return { docId: byId.id, name: byId.name }
  const lower = String(ref).trim().toLowerCase()
  const match = Object.values(project.docs).find((d) => d.type === 'sheet' && String(d.name).toLowerCase() === lower)
  return match ? { docId: match.id, name: match.name } : null
}

function resolveColumn(dataset, ref) {
  if (!dataset) return null
  const byId = dataset.columns.find((c) => c.id === ref)
  if (byId) return byId
  const lower = String(ref).trim().toLowerCase()
  return dataset.columns.find((c) => String(c.name).toLowerCase() === lower) ?? null
}

const CHART_TYPES = [
  'scatter', 'line', 'scatter-line', 'step', 'bar', 'stacked-bar', 'area',
  'stacked-area', 'histogram', 'errorbar', 'scatter3d', 'surface', 'box',
  'heatmap', 'pie', 'funnel', 'bubble', 'bar-cat',
]

/**
 * Find a document by id or (case-insensitive) name, optionally restricted to a
 * doc type. Returns the raw doc object or null.
 */
function resolveDoc(project, ref, type) {
  const byId = project.docs[ref]
  if (byId && (!type || byId.type === type)) return byId
  const lower = String(ref).trim().toLowerCase()
  const match = Object.values(project.docs).find(
    (d) => (!type || d.type === type) && String(d.name).toLowerCase() === lower,
  )
  return match ?? null
}

/**
 * Normalize a React Flow model argument (object or JSON string) into a plain
 * object with at least `nodes` (array). Lightly fills defaults so AI-authored
 * diagrams render: each node gets `type: 'shape'` (the app's single custom
 * node type) and a `position` if missing; node shape kind lives in
 * `data.shape` (rect / ellipse / diamond / …).
 */
/** Normalize legacy flat molecule docs and canonical .mlcl envelopes alike. */
function normalizeMlclDoc(input) {
  if (!input || typeof input !== 'object') return null
  const isMlcl = input.format === 'mlcl' && input.molecule && typeof input.molecule.text === 'string'
  const molSrc = isMlcl ? input.molecule : input
  if (typeof molSrc.text !== 'string') return null
  const molecule = { text: molSrc.text, format: molSrc.format || 'xyz' }
  if (Array.isArray(molSrc.bonds) && molSrc.bonds.length) molecule.bonds = molSrc.bonds.map((b) => ({ ...b }))
  const out = { format: 'mlcl', version: 1, molecule }
  if (input.view) out.view = input.view
  return out
}

function readMoleculeFields(input) {
  const doc = normalizeMlclDoc(input)
  if (!doc) return null
  return {
    text: doc.molecule.text,
    format: doc.molecule.format,
    ...(doc.molecule.bonds?.length ? { bonds: doc.molecule.bonds } : {}),
    ...(doc.view ? { view: doc.view } : {}),
  }
}

function normalizeFlow(flow) {
  let obj
  if (typeof flow === 'string') {
    try { obj = JSON.parse(flow) } catch { throw new Error('flow must be a JSON object or a JSON string') }
  } else if (flow && typeof flow === 'object' && !Array.isArray(flow)) {
    obj = flow
  } else {
    throw new Error('flow must be a JSON object or a JSON string')
  }
  if (!obj || !Array.isArray(obj.nodes)) throw new Error('flow.nodes must be an array')
  if (!Array.isArray(obj.edges)) obj.edges = []
  obj.nodes = obj.nodes.map((n) => ({
    ...n,
    type: n.type || 'shape',
    position: n.position && typeof n.position === 'object' ? n.position : { x: 0, y: 0 },
  }))
  return obj
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

const TOOLS = [
  {
    name: 'list_projects',
    description: 'List ChemThisTry project files (.ctt) in a directory. Returns file name, absolute path, size and modified time.',
    inputSchema: {
      type: 'object',
      properties: { directory: { type: 'string', description: 'Absolute directory path to scan.' } },
      required: ['directory'],
    },
  },
  {
    name: 'read_project',
    description: 'Open a .ctt file and return a summary: project name, and every document (id, type, name) plus each dataset (columns and row count).',
    inputSchema: {
      type: 'object',
      properties: { file: { type: 'string', description: 'Absolute path to a .ctt file.' } },
      required: ['file'],
    },
  },
  {
    name: 'read_sheet',
    description: 'Read the columns and values of one data sheet in a .ctt file. Reference the sheet by name or id.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string' },
        sheet: { type: 'string', description: 'Sheet name or id.' },
        maxRows: { type: 'number', description: 'Optional cap on returned rows (default 500).' },
      },
      required: ['file', 'sheet'],
    },
  },
  {
    name: 'create_project',
    description: 'Create a new, empty .ctt project file at the given path. Fails if the file already exists unless overwrite is true.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Absolute path for the new .ctt file.' },
        projectName: { type: 'string' },
        overwrite: { type: 'boolean', description: 'Overwrite if the file exists (default false).' },
      },
      required: ['file'],
    },
  },
  {
    name: 'add_sheet',
    description: 'Add a data sheet (with columns of values) to an existing .ctt file. Each column has name, optional unit, and an array of values. Returns the new sheet id.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string' },
        name: { type: 'string', description: 'Sheet name (auto-numbered if omitted).' },
        columns: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              unit: { type: 'string' },
              values: { type: 'array', items: { type: ['number', 'string'] } },
            },
            required: ['name', 'values'],
          },
        },
      },
      required: ['file', 'columns'],
    },
  },
  {
    name: 'add_graph',
    description: 'Add a graph bound to a sheet in a .ctt file. Choose the X column and one or more Y columns by name, and a chart type. Returns the new graph id.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string' },
        sheet: { type: 'string', description: 'Source sheet name or id.' },
        xColumn: { type: 'string' },
        yColumns: { type: 'array', items: { type: 'string' } },
        chartType: { type: 'string', enum: CHART_TYPES, description: 'Defaults to "line".' },
      },
      required: ['file', 'sheet', 'xColumn', 'yColumns'],
    },
  },
  {
    name: 'export_sheet_csv',
    description: 'Return the CSV text of a sheet in a .ctt file (header row + data rows).',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string' },
        sheet: { type: 'string', description: 'Sheet name or id.' },
      },
      required: ['file', 'sheet'],
    },
  },
  {
    name: 'add_sketch',
    description: 'Add a 2D chemical structure (Sketch) document to a .ctt file. Provide a MOLfile V2000 (or other Ketcher-parseable) structure string. Returns the new doc id and name.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Absolute path to a .ctt file.' },
        name: { type: 'string', description: 'Sketch name (auto-numbered like "Sketch 1" if omitted).' },
        structure: { type: 'string', description: 'MOLfile V2000 (or Ketcher-compatible) structure text. Required.' },
        view: { type: 'string', description: 'Optional Ketcher viewport state JSON (zoom + scroll offset).' },
      },
      required: ['file', 'structure'],
    },
  },
  {
    name: 'read_sketch',
    description: 'Read a Sketch document from a .ctt file: its MOLfile structure string and optional viewport view.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string' },
        sketch: { type: 'string', description: 'Sketch doc name or id.' },
      },
      required: ['file', 'sketch'],
    },
  },
  {
    name: 'add_molecule',
    description: "Add a 3D molecular structure (Molecule) document to a .ctt file. Provide the raw structure text and its format (e.g. cif, xyz, mol, pdb, sdf, mlcl). Returns the new doc id and name.",
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string' },
        name: { type: 'string' },
        text: { type: 'string', description: 'Raw structure text (CIF / XYZ / MOL / PDB / SDF / …). Required.' },
        format: { type: 'string', description: "Structure format understood by 3Dmol: cif | xyz | mol | pdb | sdf | mlcl (default 'mol')." },
        view: { type: 'object', description: 'Optional MoleculeView state object (style, camera, etc.).' },
        bonds: { type: 'array', description: 'Optional explicit bonds [{ i, j, order? }] using 1-based atom indices.' },
      },
      required: ['file', 'text'],
    },
  },
  {
    name: 'read_molecule',
    description: 'Read a Molecule document from a .ctt file: its structure text, format, optional view and explicit bonds.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string' },
        molecule: { type: 'string', description: 'Molecule doc name or id.' },
      },
      required: ['file', 'molecule'],
    },
  },
  {
    name: 'add_article',
    description: 'Append a Markdown article to a closed .ctt project.',
    inputSchema: { type: 'object', properties: {
      file: { type: 'string' }, name: { type: 'string' }, mdText: { type: 'string' },
    }, required: ['file', 'mdText'] },
  },
  {
    name: 'read_article',
    description: 'Read Markdown by article ID or name.',
    inputSchema: { type: 'object', properties: {
      file: { type: 'string' }, article: { type: 'string' },
    }, required: ['file', 'article'] },
  },
  {
    name: 'add_flow',
    description: "Add a Flow diagram (FlowViewer) document to a .ctt file. Provide a React Flow model: { nodes: [...], edges: [...] }. Each node needs id, position {x,y}, data { shape, label }, and uses type 'shape' (the app's single custom node type); edges need id, source, target, and optional data { label, stroke, strokeWidth, dashed, arrow }. Stored as the document's flow JSON. Returns the new doc id and node/edge counts.",
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string' },
        name: { type: 'string' },
        flow: { description: 'React Flow model as a JSON object { nodes, edges, layers? } or a JSON string.' },
      },
      required: ['file', 'flow'],
    },
  },
  {
    name: 'read_flow',
    description: 'Read a Flow diagram document from a .ctt file: the parsed React Flow model { nodes, edges, layers }.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string' },
        flow: { type: 'string', description: 'Flow doc name or id.' },
      },
      required: ['file', 'flow'],
    },
  },
  {
    name: 'add_canvas',
    description: "Add a Canvas (Fabric.js) document to a .ctt file. The canvas content is a Fabric JSON object/string (the output of fabric.Canvas#toJSON). If content is omitted an empty canvas is created. Returns the new doc id and name.",
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Absolute path to a .ctt file.' },
        name: { type: 'string', description: 'Canvas name (auto-numbered like "Canvas 1" if omitted).' },
        content: { description: 'Optional Fabric JSON as an object or a JSON string. If given, it is stored verbatim as the canvas content.' },
      },
      required: ['file'],
    },
  },
  {
    name: 'read_canvas',
    description: 'Read a Canvas document from a .ctt file: its Fabric JSON content string (or empty if the canvas was never edited) and the object count parsed from it.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string' },
        canvas: { type: 'string', description: 'Canvas doc name or id.' },
      },
      required: ['file', 'canvas'],
    },
  },
]

// ---------------------------------------------------------------------------
// Tool handlers
// ---------------------------------------------------------------------------

const handlers = {
  list_projects(args) {
    const dir = String(args.directory ?? '')
    if (!dir || !existsSync(dir)) throw new Error(`Directory not found: ${dir}`)
    const files = readdirSync(dir)
      .filter((f) => extname(f).toLowerCase() === '.ctt')
      .map((f) => {
        const p = join(dir, f)
        const st = statSync(p)
        return { name: f, path: p, size: st.size, modified: st.mtime.toISOString() }
      })
    return { count: files.length, projects: files }
  },

  read_project(args) {
    const project = readProject(String(args.file))
    const documents = Object.values(project.docs).map((d) => ({ id: d.id, type: d.type, name: d.name }))
    const datasets = Object.values(project.datasets).map((ds) => ({
      id: ds.id,
      name: ds.name,
      columns: ds.columns.map((c) => c.name),
      rowCount: ds.columns.length ? Math.max(...ds.columns.map((c) => c.values.length)) : 0,
    }))
    return { projectName: project.projectName, documents, datasets }
  },

  read_sheet(args) {
    const project = readProject(String(args.file))
    const sheet = resolveSheet(project, args.sheet)
    if (!sheet) throw new Error(`Sheet not found: ${args.sheet}`)
    const ds = project.datasets[sheet.docId]
    if (!ds) throw new Error('Dataset not found for sheet')
    const maxRows = typeof args.maxRows === 'number' ? args.maxRows : 500
    return {
      sheetId: sheet.docId,
      sheetName: sheet.name,
      rowCount: ds.columns.length ? Math.max(...ds.columns.map((c) => c.values.length)) : 0,
      columns: ds.columns.map((c) => ({
        name: c.name,
        unit: c.unit ?? '',
        type: c.type,
        values: c.values.slice(0, maxRows),
      })),
    }
  },

  create_project(args) {
    const file = String(args.file)
    if (extname(file).toLowerCase() !== '.ctt') throw new Error('File must have a .ctt extension')
    if (existsSync(file) && args.overwrite !== true) throw new Error('File already exists (set overwrite=true to replace)')
    const project = emptyProject(args.projectName)
    writeProject(file, project)
    return { ok: true, file, projectName: project.projectName }
  },

  add_sheet(args) {
    const file = String(args.file)
    const project = readProject(file)
    const cols = Array.isArray(args.columns) ? args.columns : []
    if (cols.length === 0) throw new Error('At least one column is required')
    const existing = Object.values(project.docs).filter((d) => d.type === 'sheet').length
    const id = uid('sheet')
    const name = (args.name && String(args.name).trim()) || `Sheet ${existing + 1}`
    const columns = cols.map((c) => makeColumn(c.name, c.values, c.unit))
    project.docs[id] = { id, type: 'sheet', name, modified: false }
    project.datasets[id] = { id, name, columns }
    appendDocument(file, project, id)
    const rowCount = columns.length ? Math.max(...columns.map((c) => c.values.length)) : 0
    return { ok: true, sheetId: id, sheetName: name, rowCount, columns: columns.map((c) => c.name) }
  },

  add_graph(args) {
    const file = String(args.file)
    const project = readProject(file)
    const sheet = resolveSheet(project, args.sheet)
    if (!sheet) throw new Error(`Sheet not found: ${args.sheet}`)
    const ds = project.datasets[sheet.docId]
    const xCol = resolveColumn(ds, args.xColumn)
    if (!xCol) throw new Error(`X column not found: ${args.xColumn}`)
    const yRefs = Array.isArray(args.yColumns) ? args.yColumns : []
    const yCols = []
    for (const ref of yRefs) {
      const c = resolveColumn(ds, ref)
      if (!c) throw new Error(`Y column not found: ${ref}`)
      yCols.push(c.id)
    }
    if (yCols.length === 0) throw new Error('At least one Y column is required')
    let chartType = args.chartType && CHART_TYPES.includes(args.chartType) ? args.chartType : 'line'
    const existing = Object.values(project.docs).filter((d) => d.type === 'graph').length
    const id = uid('graph')
    const name = `Graph ${existing + 1}: ${sheet.name}`
    project.docs[id] = {
      id, type: 'graph', name, modified: false,
      binding: { datasetId: sheet.docId, xCol: xCol.id, yCols, chartType },
    }
    appendDocument(file, project, id)
    return { ok: true, graphId: id, graphName: name, chartType }
  },

  export_sheet_csv(args) {
    const project = readProject(String(args.file))
    const sheet = resolveSheet(project, args.sheet)
    if (!sheet) throw new Error(`Sheet not found: ${args.sheet}`)
    const ds = project.datasets[sheet.docId]
    if (!ds) throw new Error('Dataset not found for sheet')
    const n = ds.columns.length ? Math.max(...ds.columns.map((c) => c.values.length)) : 0
    const esc = (v) => {
      const s = v === undefined || v === null || (typeof v === 'number' && Number.isNaN(v)) ? '' : String(v)
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const head = ds.columns.map((c) => esc(c.name)).join(',')
    const body = Array.from({ length: n }, (_, r) => ds.columns.map((c) => esc(c.values[r])).join(',')).join('\n')
    return { csv: `${head}\n${body}` }
  },

  add_sketch(args) {
    const file = String(args.file)
    const project = readProject(file)
    if (!String(args.structure ?? '').trim()) throw new Error('structure (MOLfile) is required')
    const existing = Object.values(project.docs).filter((d) => d.type === 'sketch').length
    const id = uid('sketch')
    const name = (args.name && String(args.name).trim()) || `Sketch ${existing + 1}`
    const doc = { id, type: 'sketch', name, modified: false, structure: String(args.structure) }
    if (args.view != null) doc.sketcherView = String(args.view)
    project.docs[id] = doc
    appendDocument(file, project, id)
    return { ok: true, sketchId: id, sketchName: name }
  },

  read_sketch(args) {
    const project = readProject(String(args.file))
    const doc = resolveDoc(project, args.sketch, 'sketch')
    if (!doc) throw new Error(`Sketch not found: ${args.sketch}`)
    return { id: doc.id, name: doc.name, structure: doc.structure ?? '', view: doc.sketcherView ?? null }
  },

  add_molecule(args) {
    const file = String(args.file)
    const project = readProject(file)
    if (!String(args.text ?? '').trim()) throw new Error('text (structure) is required')
    const existing = Object.values(project.docs).filter((d) => d.type === 'molecule').length
    const id = uid('mol')
    const name = (args.name && String(args.name).trim()) || `Molecule ${existing + 1}`
    const payload = {
      text: String(args.text),
      format: (args.format && String(args.format).trim()) || 'mol',
      ...(args.view != null && typeof args.view === 'object' ? { view: args.view } : {}),
      ...(Array.isArray(args.bonds) ? { bonds: args.bonds } : {}),
    }
    const molecule = normalizeMlclDoc(payload)
    project.docs[id] = { id, type: 'molecule', name, modified: false, molecule }
    appendDocument(file, project, id)
    return { ok: true, moleculeId: id, moleculeName: name, format: molecule.molecule.format }
  },

  read_molecule(args) {
    const project = readProject(String(args.file))
    const doc = resolveDoc(project, args.molecule, 'molecule')
    if (!doc) throw new Error(`Molecule not found: ${args.molecule}`)
    const m = readMoleculeFields(doc.molecule)
    return {
      id: doc.id,
      name: doc.name,
      text: m?.text ?? '',
      format: m?.format ?? '',
      view: m?.view ?? null,
      bonds: m?.bonds ?? null,
    }
  },

  add_article(args) {
    const file = String(args.file)
    const project = readProject(file)
    if (typeof args.mdText !== 'string') throw new Error('Expected mdText')
    const id = uid('article')
    const name = String(args.name || '').trim() || 'Article ' + (Object.values(project.docs).filter(d => d.type === 'article').length + 1)
    project.docs[id] = { id, name, type: 'article', modified: false, mdText: args.mdText }
    appendDocument(file, project, id)
    return { ok: true, articleId: id, name }
  },

  read_article(args) {
    const doc = resolveDoc(readProject(String(args.file)), args.article, 'article')
    if (!doc) throw new Error('Article not found')
    return { id: doc.id, name: doc.name, mdText: doc.mdText ?? '' }
  },

  add_flow(args) {
    const file = String(args.file)
    const project = readProject(file)
    const model = normalizeFlow(args.flow)
    const existing = Object.values(project.docs).filter((d) => d.type === 'flowviewer').length
    const id = uid('flow')
    const name = (args.name && String(args.name).trim()) || `FlowViewer ${existing + 1}`
    project.docs[id] = { id, type: 'flowviewer', name, modified: false, flow: JSON.stringify(model) }
    appendDocument(file, project, id)
    return { ok: true, flowId: id, flowName: name, nodeCount: model.nodes.length, edgeCount: model.edges.length }
  },

  read_flow(args) {
    const project = readProject(String(args.file))
    const doc = resolveDoc(project, args.flow, 'flowviewer')
    if (!doc) throw new Error(`Flow not found: ${args.flow}`)
    let model
    try { model = JSON.parse(doc.flow ?? '{}') } catch { model = {} }
    return {
      id: doc.id,
      name: doc.name,
      model: {
        nodes: model.nodes ?? [],
        edges: model.edges ?? [],
        layers: model.layers ?? null,
      },
    }
  },

  add_canvas(args) {
    const file = String(args.file)
    const project = readProject(file)
    let content = ''
    if (args.content != null) {
      if (typeof args.content === 'string') {
        // Validate that it is parseable Fabric JSON.
        try { JSON.parse(args.content) } catch { throw new Error('content must be a valid Fabric JSON string') }
        content = args.content
      } else if (typeof args.content === 'object' && !Array.isArray(args.content)) {
        content = JSON.stringify(args.content)
      } else {
        throw new Error('content must be a JSON object or a JSON string')
      }
    }
    const existing = Object.values(project.docs).filter((d) => d.type === 'canvas').length
    const id = uid('canvas')
    const name = (args.name && String(args.name).trim()) || `Canvas ${existing + 1}`
    const doc = { id, type: 'canvas', name, modified: false }
    if (content) doc.content = content
    project.docs[id] = doc
    appendDocument(file, project, id)
    return { ok: true, canvasId: id, canvasName: name, hasContent: Boolean(content) }
  },

  read_canvas(args) {
    const project = readProject(String(args.file))
    const doc = resolveDoc(project, args.canvas, 'canvas')
    if (!doc) throw new Error(`Canvas not found: ${args.canvas}`)
    let content = ''
    let objectCount = 0
    if (doc.content) {
      content = String(doc.content)
      try {
        const parsed = JSON.parse(content)
        objectCount = Array.isArray(parsed.objects) ? parsed.objects.length : 0
      } catch { /* non-JSON content: return as-is, objectCount stays 0 */ }
    }
    return { id: doc.id, name: doc.name, objectCount, content }
  },
}

// ---------------------------------------------------------------------------
// JSON-RPC / MCP transport (newline-delimited over stdio)
// ---------------------------------------------------------------------------

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

function handleMessage(msg) {
  const { id, method, params } = msg

  // Notifications (no id) — acknowledge silently.
  if (id === undefined || id === null) return

  switch (method) {
    case 'initialize':
      reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      })
      return

    case 'ping':
      reply(id, {})
      return

    case 'tools/list':
      reply(id, { tools: TOOLS })
      return

    case 'tools/call': {
      const name = params?.name
      const args = params?.arguments ?? {}
      const handler = handlers[name]
      if (!Object.hasOwn(handlers, name)) {
        reply(id, { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true })
        return
      }
      try {
        const result = handler(args)
        reply(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] })
      } catch (e) {
        reply(id, {
          content: [{ type: 'text', text: `Error: ${e instanceof Error ? e.message : String(e)}` }],
          isError: true,
        })
      }
      return
    }

    default:
      replyError(id, -32601, `Method not found: ${method}`)
  }
}

// Single-call adapter for agents with shell access but no MCP client.
if (process.argv[2] === '--call') {
  try {
    const name = process.argv[3]
    if (name === 'tools/list') console.log(JSON.stringify(TOOLS))
    else {
      if (!Object.hasOwn(handlers, name)) throw new Error('Unknown tool')
      const args = JSON.parse(process.argv[4] ?? readFileSync(0, 'utf8'))
      console.log(JSON.stringify(handlers[name](args)))
    }
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
} else startStdio()

function startStdio() {
  // Read newline-delimited JSON messages from stdin.
  let buffer = ''
  process.stdin.setEncoding('utf-8')
  process.stdin.on('data', (chunk) => {
    buffer += chunk
    let nl
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue // ignore malformed lines
      }
      try {
        handleMessage(msg)
      } catch (e) {
        if (msg && msg.id !== undefined) replyError(msg.id, -32603, e instanceof Error ? e.message : String(e))
      }
    }
  })

  process.stdin.on('end', () => process.exit(0))

  process.stderr.write(`${SERVER_NAME} v${SERVER_VERSION} ready (stdio)\n`)
}
