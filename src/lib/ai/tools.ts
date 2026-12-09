/**
 * AI agent tool layer.
 *
 * Defines the OpenAI-compatible function-calling schemas (`TOOL_SCHEMAS`) and a
 * single dispatcher (`runTool`) that executes each tool against the running app.
 *
 * Every handler operates through the same public state the UI uses — the zustand
 * stores (`useProjectStore` / `useDatasetStore` / `useWorkspaceStore`), the
 * plugin command registry (`runCommand`) and the Python sidecar over IPC — so an
 * agent can drive ChemThisTry exactly as a user would, without any new IPC
 * surface or main-process changes.
 *
 * The tools are intentionally coarse-grained and name-addressable (sheets and
 * columns are referenced by human-readable name, not internal id) because that
 * is what a language model can reliably produce.
 */

import { useProjectStore, materializePlotConfig } from '../../store/projectStore'
import { useDatasetStore, type Column } from '../../store/datasetStore'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { commandRegistry, runCommand } from '../../plugins/registry'
import { describe } from '../stats'
import { fitCurveIpc } from '../chemFit'
import { renderGraphToSVGString } from '../../lib/graphRender'
import { svgToPngDataUrl, svgToPdfBytesClient } from '../../lib/vectorExport'
import { sanitizeDocName } from '../sanitize'
import { molToSvg } from '../../lib/rdkitUtils'
import { embedGraphPdfBase64, embedGraphPngDataUrl, embedGraphSvg } from '../dfigEmbed'
import { isTouchWeb } from '../../lib/webExport'
import type { ArticleLayout, GraphBinding, MoleculeView, PlotConfig } from '../../types'

// ---------------------------------------------------------------------------
// OpenAI function-calling tool schema type
// ---------------------------------------------------------------------------

export interface AiToolSchema {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: {
      type: 'object'
      properties: Record<string, unknown>
      required?: string[]
    }
  }
}

export interface ToolResult {
  ok: boolean
  /** Human/agent-readable result payload (serialized back to the model). */
  [key: string]: unknown
}

const CHART_TYPES: GraphBinding['chartType'][] = [
  'scatter', 'line', 'scatter-line', 'step', 'bar', 'stacked-bar', 'grouped-bar',
  'area', 'stacked-area', 'histogram', 'errorbar', 'scatter3d', 'surface', 'box',
  'heatmap', 'pie', 'funnel', 'bubble', 'bar-cat',
]

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Find a sheet doc by id first, then by (case-insensitive) name. */
function resolveSheet(ref: string): { id: string; name: string } | null {
  const docs = useProjectStore.getState().docs
  const byId = docs[ref]
  if (byId && byId.type === 'sheet') return { id: byId.id, name: byId.name }
  const lower = ref.trim().toLowerCase()
  const match = Object.values(docs).find(
    (d) => d.type === 'sheet' && d.name.toLowerCase() === lower,
  )
  return match ? { id: match.id, name: match.name } : null
}

/** Resolve a column reference (id or case-insensitive name) within a dataset. */
function resolveColumn(datasetId: string, ref: string): Column | null {
  const ds = useDatasetStore.getState().getDataset(datasetId)
  if (!ds) return null
  const byId = ds.columns.find((c) => c.id === ref)
  if (byId) return byId
  const lower = ref.trim().toLowerCase()
  return ds.columns.find((c) => c.name.toLowerCase() === lower) ?? null
}

/** Resolve any document by id first, then by (case-insensitive) name, filtered
 *  to a specific doc type ('sketch' / 'molecule' / …). */
function resolveDoc(type: string, ref: string): { id: string; name: string } | null {
  const docs = useProjectStore.getState().docs
  const byId = docs[ref]
  if (byId && byId.type === type) return { id: byId.id, name: byId.name }
  const lower = ref.trim().toLowerCase()
  const match = Object.values(docs).find(
    (d) => d.type === type && d.name.toLowerCase() === lower,
  )
  return match ? { id: match.id, name: match.name } : null
}

/** Resolve any document (any type) by id first, then by (case-insensitive)
 *  name. Used by management tools that are not type-specific. */
function resolveAnyDoc(ref: string): { id: string; name: string; type: string } | null {
  const docs = useProjectStore.getState().docs
  const byId = docs[ref]
  if (byId) return { id: byId.id, name: byId.name, type: byId.type }
  const lower = ref.trim().toLowerCase()
  const match = Object.values(docs).find((d) => d.name.toLowerCase() === lower)
  return match ? { id: match.id, name: match.name, type: match.type } : null
}

/** Build a TSV block from named columns and import it into a dataset. */
function fillDataset(
  datasetId: string,
  columns: { name: string; unit?: string; values: (number | string)[] }[],
): void {
  const hasUnits = columns.some((c) => c.unit && c.unit.trim() !== '')
  const nRows = Math.max(0, ...columns.map((c) => c.values.length))
  const cell = (v: number | string | undefined) =>
    v === undefined || v === null || (typeof v === 'number' && Number.isNaN(v)) ? '' : String(v)
  const lines: string[] = []
  lines.push(columns.map((c) => c.name).join('\t'))
  if (hasUnits) lines.push(columns.map((c) => c.unit ?? '').join('\t'))
  for (let r = 0; r < nRows; r++) lines.push(columns.map((c) => cell(c.values[r])).join('\t'))
  useDatasetStore.getState().importText(datasetId, lines.join('\n'), {
    delimiter: '\t',
    skipRows: 0,
    titleRow: 1,
    unitRow: hasUnits ? 2 : null,
    labelRow: null,
  })
}

// ---------------------------------------------------------------------------
// Export helpers (export_document tool)
// ---------------------------------------------------------------------------

function utf8ToB64(s: string): string {
  return bytesToB64(new TextEncoder().encode(s))
}
function bytesToB64(bytes: Uint8Array): string {
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(bin)
}
function b64ToBytes(b64: string): Uint8Array {
  let s = String(b64).replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  while (s.length % 4) s += '='
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Save exported bytes through the native save dialog (desktop) or a browser
 *  download (web/mobile). Returns the saved file path on desktop, else null. */
async function saveExportedFile(base64: string, format: string, baseName: string): Promise<string | null> {
  const w = window as unknown as {
    electron?: { ipcRenderer?: { invoke: (c: string, ...a: unknown[]) => Promise<unknown> } }
  }
  if (w.electron?.ipcRenderer && !isTouchWeb()) {
    try {
      const res = (await w.electron.ipcRenderer.invoke('export:saveFile', {
        defaultName: `${baseName}.${format}`,
        base64,
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      })) as string | null
      if (typeof res === 'string' && res) return res
    } catch {
      /* IPC / saveFile unavailable → fall through to web download */
    }
  }
  if (typeof document !== 'undefined') {
    const mime =
      format === 'csv' ? 'text/csv'
        : format === 'svg' ? 'image/svg+xml'
          : format === 'png' ? 'image/png'
            : 'application/pdf'
    const blob = new Blob([b64ToBytes(base64) as unknown as BlobPart], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${baseName}.${format}`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return null
}

/** Rasterise / vectorise an SVG string into the requested binary format,
 *  reusing the app's own export pipeline (sidecar for PDF when available,
 *  client-side jsPDF + canvg otherwise). Returns base64 + a data URL. */
async function svgToFormat(
  svg: string,
  format: 'svg' | 'png' | 'pdf',
): Promise<{ base64: string; dataUrl: string }> {
  if (format === 'svg') {
    const base64 = utf8ToB64(svg)
    return { base64, dataUrl: `data:image/svg+xml;base64,${base64}` }
  }
  if (format === 'png') {
    const dataUrl = await svgToPngDataUrl(svg, 3)
    return { base64: dataUrl.split(',')[1] ?? '', dataUrl }
  }
  // pdf
  const w = window as unknown as {
    electron?: { ipcRenderer?: { invoke: (c: string, ...a: unknown[]) => Promise<unknown> } }
  }
  if (w.electron?.ipcRenderer) {
    try {
      const res = (await w.electron.ipcRenderer.invoke('chem:convertVector', {
        svg,
        format: 'pdf',
        dpi: 300,
      })) as { ok: true; base64: string } | { ok: false; error: string } | null
      if (res && res.ok) {
        return { base64: res.base64, dataUrl: `data:application/pdf;base64,${res.base64}` }
      }
    } catch {
      /* sidecar unreachable → client-side renderer */
    }
  }
  const bytes = await svgToPdfBytesClient(svg)
  const base64 = bytesToB64(bytes)
  return { base64, dataUrl: `data:application/pdf;base64,${base64}` }
}

/** Render a Canvas document's stored Fabric JSON to an SVG string headlessly
 *  (no live viewer required) by loading it into an offscreen StaticCanvas. */
async function renderCanvasToSvg(content: string): Promise<string> {
  const fabric = await import('fabric')
  const el = document.createElement('canvas')
  const fc = new fabric.StaticCanvas(el, { renderOnAddRemove: false, enableRetinaScaling: false })
  try {
    await fc.loadFromJSON(content)
    return fc.toSVG()
  } finally {
    fc.dispose()
  }
}

// ---------------------------------------------------------------------------
// Tool schemas (exposed to the model)
// ---------------------------------------------------------------------------

export const TOOL_SCHEMAS: AiToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'list_documents',
      description:
        'List every document currently in the open project (sheets, graphs, sketches, 3D molecules, canvases, articles, flows). Returns id, type and name for each. Call this first to discover what exists before referencing a document.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_sheet_data',
      description:
        'Read the columns and cell values of a data sheet. Reference the sheet by its name or id. Returns each column name, unit, type and its values.',
      parameters: {
        type: 'object',
        properties: {
          sheet: { type: 'string', description: 'Sheet name or id.' },
          maxRows: { type: 'number', description: 'Optional cap on returned rows (default 200).' },
        },
        required: ['sheet'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_sheet',
      description:
        'Create a new data sheet, optionally pre-filled with columns of data. Each column has a name, optional unit, and an array of values (numbers or strings). Returns the new sheet id and name.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Optional sheet name (auto-numbered if omitted).' },
          columns: {
            type: 'array',
            description: 'Columns to populate. Omit to create an empty sheet.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                unit: { type: 'string' },
                values: {
                  type: 'array',
                  items: { type: ['number', 'string'] },
                },
              },
              required: ['name', 'values'],
            },
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_column',
      description:
        'Append a new column of values to an existing sheet. The value count should match the sheet row count; extra rows are added automatically.',
      parameters: {
        type: 'object',
        properties: {
          sheet: { type: 'string', description: 'Sheet name or id.' },
          name: { type: 'string' },
          unit: { type: 'string' },
          values: { type: 'array', items: { type: ['number', 'string'] } },
        },
        required: ['sheet', 'name', 'values'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_formula_column',
      description:
        'Add a derived (formula) column to a sheet. The expression references other columns by name, e.g. "2*Time + Signal" or "log(Y)". Returns an error message if the expression cannot be evaluated.',
      parameters: {
        type: 'object',
        properties: {
          sheet: { type: 'string', description: 'Sheet name or id.' },
          name: { type: 'string', description: 'Name for the new column.' },
          expr: { type: 'string', description: 'Formula expression, referencing columns by name.' },
        },
        required: ['sheet', 'expr'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'describe_column',
      description:
        'Compute descriptive statistics (n, mean, sd, se, min, max, median, sum) for a numeric column of a sheet.',
      parameters: {
        type: 'object',
        properties: {
          sheet: { type: 'string', description: 'Sheet name or id.' },
          column: { type: 'string', description: 'Column name or id.' },
        },
        required: ['sheet', 'column'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_graph',
      description:
        'Create a graph from a sheet and open it. Choose the X column and one or more Y columns by name, plus a chart type. Returns the new graph id.',
      parameters: {
        type: 'object',
        properties: {
          sheet: { type: 'string', description: 'Source sheet name or id.' },
          xColumn: { type: 'string', description: 'X-axis column name or id.' },
          yColumns: {
            type: 'array',
            items: { type: 'string' },
            description: 'One or more Y-axis column names or ids.',
          },
          chartType: {
            type: 'string',
            enum: CHART_TYPES,
            description: 'Chart type. Defaults to "line".',
          },
          title: { type: 'string', description: 'Chart title text (optional).' },
          showTitle: { type: 'boolean', description: 'Whether to display the chart title. Defaults to true when a title is set.' },
          xLabel: { type: 'string', description: 'X-axis title (optional).' },
          yLabel: { type: 'string', description: 'Y-axis (left) title (optional).' },
          zLabel: { type: 'string', description: 'Z-axis title, for 3D charts (optional).' },
          yAxisSide: {
            type: 'object',
            description: 'Dual Y-axis assignment. A map of Y-column name/id → "left" or "right". Columns mapped to "right" plot on the secondary (right) Y axis.',
            additionalProperties: { type: 'string', enum: ['left', 'right'] },
          },
          rightYLabel: { type: 'string', description: 'Title for the secondary (right) Y axis. Only meaningful when at least one Y column is assigned to "right".' },
          errorCols: {
            type: 'object',
            description: 'Error-bar columns. A map of Y-column name/id → error-column name/id. The error column holds ± uncertainty values for that Y series.',
            additionalProperties: { type: 'string' },
          },
        },
        required: ['sheet', 'xColumn', 'yColumns'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_graph_config',
      description:
        'Read the full plot configuration of an existing graph (by id or name): title, axis labels, legend/grid flags, log axes, axis ranges, dual-axis assignment, error-bar mapping, and all series styles. Returns the effective PlotConfig (baselined from the data binding when the graph has not been opened in the viewer yet).',
      parameters: {
        type: 'object',
        properties: {
          graph: { type: 'string', description: 'Graph id or name.' },
        },
        required: ['graph'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_graph_options',
      description:
        'Update plot options of an existing graph (by id or name). Any subset of options can be changed; unspecified fields are preserved. Supports titles, legend/grid, log axes, axis ranges, dual-axis assignment (yAxisSide), error-bar mapping (errorCols), and the right-axis title (rightYLabel). Per-series style fields (color, line width, marker) use the same keys as get_graph_config.',
      parameters: {
        type: 'object',
        properties: {
          graph: { type: 'string', description: 'Graph id or name.' },
          options: {
            type: 'object',
            description: 'Plot options to merge into the graph. Fields: title, showTitle, xLabel, yLabel, zLabel, legend, grid, gridX, gridY, xLog, yLog, zLog, xMin, xMax, yMin, yMax, yAxisSide, errorCols, yAxisR, rightYLabel.',
            properties: {
              title: { type: 'string' },
              showTitle: { type: 'boolean' },
              xLabel: { type: 'string' },
              yLabel: { type: 'string' },
              zLabel: { type: 'string' },
              legend: { type: 'boolean' },
              grid: { type: 'boolean' },
              gridX: { type: 'boolean' },
              gridY: { type: 'boolean' },
              xLog: { type: 'boolean' },
              yLog: { type: 'boolean' },
              zLog: { type: 'boolean' },
              xMin: { type: 'number' },
              xMax: { type: 'number' },
              yMin: { type: 'number' },
              yMax: { type: 'number' },
              yAxisSide: {
                type: 'object',
                description: 'Map of Y-column name/id → "left" or "right".',
                additionalProperties: { type: 'string', enum: ['left', 'right'] },
              },
              errorCols: {
                type: 'object',
                description: 'Map of Y-column name/id → error-column name/id.',
                additionalProperties: { type: 'string' },
              },
              yAxisR: {
                type: 'object',
                description: 'Secondary (right) Y-axis settings: { label, log, min, max }.',
                properties: {
                  label: { type: 'string' },
                  log: { type: 'boolean' },
                  min: { type: 'number' },
                  max: { type: 'number' },
                },
              },
              rightYLabel: { type: 'string', description: 'Convenience: set the right-axis title.' },
            },
          },
        },
        required: ['graph', 'options'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fit_curve',
      description:
        'Fit a model to two columns (X, Y) of a sheet using the Python sidecar (scipy). Built-in models include "linear", "exponential", "gaussian", "power", "logistic"; or pass model="custom" with a custom expression. Returns fitted parameters and R².',
      parameters: {
        type: 'object',
        properties: {
          sheet: { type: 'string', description: 'Sheet name or id.' },
          xColumn: { type: 'string', description: 'X column name or id.' },
          yColumn: { type: 'string', description: 'Y column name or id.' },
          model: { type: 'string', description: 'Model name, e.g. "linear", "exponential", "gaussian", or "custom".' },
          custom: { type: 'string', description: 'Custom model expression (only when model="custom"), e.g. "a*x + b".' },
        },
        required: ['sheet', 'xColumn', 'yColumn', 'model'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_document',
      description: 'Open an existing document (by id or name) as an active tab in the workspace.',
      parameters: {
        type: 'object',
        properties: {
          document: { type: 'string', description: 'Document id or name.' },
        },
        required: ['document'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_commands',
      description:
        'List all registered application commands (id + title) that can be executed with run_command. Includes both built-in and plugin-contributed commands.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description:
        'Execute a registered application command by id (see list_commands). Optionally pass arguments. Use for actions not covered by the dedicated tools.',
      parameters: {
        type: 'object',
        properties: {
          commandId: { type: 'string' },
          args: { type: 'object', description: 'Optional arguments passed to the command.' },
        },
        required: ['commandId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_canvas',
      description:
        'Create a new Canvas (free-form drawing / annotation board, powered by Fabric.js) in the open project and open it as an active tab. Optionally seed it with Fabric JSON content (the output of fabric.Canvas#toJSON(), as an object or a JSON string). Returns the new canvas id and name.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Optional canvas name (auto-numbered if omitted).' },
          content: {
            type: ['object', 'string'],
            description: 'Optional Fabric JSON content (object or JSON string). Omit to create an empty canvas.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_canvas',
      description:
        'Read a Canvas document by id or name. Returns the Fabric JSON content string and the number of objects it contains, so the agent can inspect or re-create its drawing programmatically.',
      parameters: {
        type: 'object',
        properties: {
          canvas: { type: 'string', description: 'Canvas name or id.' },
        },
        required: ['canvas'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_sketch',
      description:
        'Create a new 2D chemical structure (Sketch / structure editor) document in the open project and open it as an active tab. Provide a MOLfile V2000 (or other Ketcher-parseable) structure string. Returns the new sketch id and name.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Optional sketch name (auto-numbered if omitted).' },
          structure: {
            type: 'string',
            description: 'MOLfile V2000 (or Ketcher-compatible) structure text. Required.',
          },
          view: {
            type: 'string',
            description: 'Optional Ketcher viewport state JSON (zoom + scroll offset).',
          },
        },
        required: ['structure'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_sketch',
      description:
        'Read a Sketch (structure editor) document by id or name. Returns its MOLfile structure text, the Ketcher (KET) structure if present, and the optional viewport view.',
      parameters: {
        type: 'object',
        properties: {
          sketch: { type: 'string', description: 'Sketch name or id.' },
        },
        required: ['sketch'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_molecule',
      description:
        'Create a new 3D molecular structure (Molecule) document in the open project and open it as an active tab. Provide the raw structure text and its format (e.g. cif, xyz, mol, pdb, sdf, mlcl). Returns the new molecule id and name.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Optional molecule name (auto-numbered if omitted).' },
          text: { type: 'string', description: 'Raw structure text (CIF / XYZ / MOL / PDB / SDF / …). Required.' },
          format: {
            type: 'string',
            description: "Structure format understood by 3Dmol: cif | xyz | mol | pdb | sdf | mlcl (default 'mol').",
          },
          view: { type: 'object', description: 'Optional MoleculeView state object (style, camera, etc.).' },
          bonds: {
            type: 'array',
            description: 'Optional explicit bonds [{ i, j, order? }] using 1-based atom indices.',
          },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_molecule',
      description:
        'Read a Molecule (3D viewer) document by id or name. Returns its structure text, format, optional view and explicit bonds.',
      parameters: {
        type: 'object',
        properties: {
          molecule: { type: 'string', description: 'Molecule name or id.' },
        },
        required: ['molecule'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_article',
      description:
        'Create a new Article (Markdown scientific document) in the open project and open it as an active tab. Optionally seed the Markdown source and page layout. Returns the new article id and name.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Optional article name (auto-numbered if omitted).' },
          markdown: { type: 'string', description: 'Optional Markdown source. Omit for an empty article.' },
          layout: {
            type: 'object',
            description: 'Optional page layout: { pageSize: "A4"|"Letter", margins: {top,right,bottom,left} in mm, pageBreakOnHr?: boolean }.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_article',
      description:
        'Read an Article document by id or name. Returns its Markdown source (mdText) and page layout.',
      parameters: {
        type: 'object',
        properties: {
          article: { type: 'string', description: 'Article name or id.' },
        },
        required: ['article'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_flow',
      description:
        'Create a new Flow (flowviewer) diagram in the open project and open it as an active tab. Optionally seed a React Flow model { nodes, edges } as an object or JSON string. Returns the new flow id and name.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Optional flow name (auto-numbered if omitted).' },
          flow: {
            type: ['object', 'string'],
            description: 'Optional React Flow model { nodes, edges } (object or JSON string). Omit for an empty diagram.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_flow',
      description:
        'Read a Flow (flowviewer) document by id or name. Returns the React Flow JSON string and the node and edge counts.',
      parameters: {
        type: 'object',
        properties: {
          flow: { type: 'string', description: 'Flow name or id.' },
        },
        required: ['flow'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rename_document',
      description:
        'Rename an existing document (any type: sheet, graph, sketch, molecule, canvas, article, flowviewer). Reference it by id or name and supply the new display name. For a sheet its underlying dataset is renamed too so graphs stay in sync. Illegal name characters are stripped.',
      parameters: {
        type: 'object',
        properties: {
          document: { type: 'string', description: 'Document id or name to rename.' },
          newName: { type: 'string', description: 'New display name.' },
        },
        required: ['document', 'newName'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_document',
      description:
        'Delete a document by id or name. For a sheet this also deletes its dataset and any graphs bound to that sheet (matching the app\'s normal delete behaviour). This cannot be undone by the agent afterwards, so confirm with the user first.',
      parameters: {
        type: 'object',
        properties: {
          document: { type: 'string', description: 'Document id or name to delete.' },
        },
        required: ['document'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_cells',
      description:
        'Write a column of values into an existing sheet, starting at an optional 0-based row (default 0). The column is referenced by name or id. Extra rows are added automatically and the whole write is a single undo step. Returns the number of rows written.',
      parameters: {
        type: 'object',
        properties: {
          sheet: { type: 'string', description: 'Sheet name or id.' },
          column: { type: 'string', description: 'Column name or id to write into.' },
          values: {
            type: 'array',
            description: 'Values to write, top-to-bottom, starting at startRow.',
            items: { type: ['number', 'string'] },
          },
          startRow: { type: 'number', description: '0-based row index to start writing at (default 0).' },
        },
        required: ['sheet', 'column', 'values'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'export_document',
      description:
        'Export a document to a file in the requested format and save it (native save dialog on desktop, download on web). Returns the saved file path on desktop and an inline data URL / CSV text for the agent to use. Supported: sheet → CSV; graph → SVG/PNG/PDF; canvas → SVG/PNG/PDF; sketch → SVG/PNG/PDF. 3D molecules cannot be rasterised headlessly — open the Molecule viewer and use its in-app export. Note: for graphs the headless render does not include the live annotation layer (ShapeOverlay).',
      parameters: {
        type: 'object',
        properties: {
          document: { type: 'string', description: 'Document id or name to export.' },
          format: {
            type: 'string',
            enum: ['csv', 'svg', 'png', 'pdf'],
            description: 'Output format. Default depends on document type: sheet → csv, graph/canvas/sketch → png.',
          },
        },
        required: ['document'],
      },
    },
  },
]

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

type Args = Record<string, unknown>

export async function runTool(name: string, args: Args): Promise<ToolResult> {
  try {
    switch (name) {
      case 'list_documents': {
        const docs = Object.values(useProjectStore.getState().docs).map((d) => ({
          id: d.id,
          type: d.type,
          name: d.name,
        }))
        return { ok: true, documents: docs, count: docs.length }
      }

      case 'get_sheet_data': {
        const sheet = resolveSheet(String(args.sheet ?? ''))
        if (!sheet) return { ok: false, error: `Sheet not found: ${String(args.sheet)}` }
        const ds = useDatasetStore.getState().getDataset(sheet.id)
        if (!ds) return { ok: false, error: 'Dataset not found for sheet' }
        const maxRows = typeof args.maxRows === 'number' ? args.maxRows : 200
        const columns = ds.columns.map((c) => ({
          name: c.name,
          unit: c.unit ?? '',
          type: c.type,
          derived: c.derivedExpr ? c.derivedExpr : undefined,
          values: c.values.slice(0, maxRows),
        }))
        const rowCount = useDatasetStore.getState().rowCount(sheet.id)
        return { ok: true, sheetId: sheet.id, sheetName: sheet.name, rowCount, columns }
      }

      case 'create_sheet': {
        const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined
        const doc = useProjectStore.getState().addDoc('sheet', name)
        const cols = Array.isArray(args.columns) ? (args.columns as Array<{ name: string; unit?: string; values: (number | string)[] }>) : []
        if (cols.length > 0) {
          fillDataset(doc.id, cols.map((c) => ({
            name: String(c.name),
            unit: c.unit ? String(c.unit) : undefined,
            values: Array.isArray(c.values) ? c.values : [],
          })))
        }
        useWorkspaceStore.getState().openDoc(useProjectStore.getState().docs[doc.id])
        return { ok: true, sheetId: doc.id, sheetName: doc.name }
      }

      case 'add_column': {
        const sheet = resolveSheet(String(args.sheet ?? ''))
        if (!sheet) return { ok: false, error: `Sheet not found: ${String(args.sheet)}` }
        const values = Array.isArray(args.values) ? (args.values as (number | string)[]) : []
        const store = useDatasetStore.getState()
        const ds = store.getDataset(sheet.id)
        if (!ds) return { ok: false, error: 'Dataset not found' }
        // Ensure enough rows exist, then create the column and fill it.
        const needRows = values.length - store.rowCount(sheet.id)
        if (needRows > 0) store.addRows(sheet.id, needRows)
        const isNumeric = values.every((v) => v === '' || typeof v === 'number' || !Number.isNaN(Number(v)))
        store.addColumn(sheet.id, String(args.name ?? 'Col'), isNumeric ? 'number' : 'text')
        const fresh = store.getDataset(sheet.id)!
        const col = fresh.columns[fresh.columns.length - 1]
        values.forEach((v, i) => store.setCell(sheet.id, col.id, i, isNumeric ? Number(v) : v))
        if (typeof args.unit === 'string' && args.unit) store.setColumnMeta(sheet.id, col.id, { unit: args.unit })
        return { ok: true, sheetId: sheet.id, columnName: col.name }
      }

      case 'add_formula_column': {
        const sheet = resolveSheet(String(args.sheet ?? ''))
        if (!sheet) return { ok: false, error: `Sheet not found: ${String(args.sheet)}` }
        const res = useDatasetStore.getState().addFormulaColumn(
          sheet.id,
          typeof args.name === 'string' ? args.name : undefined,
          String(args.expr ?? ''),
        )
        return res.ok ? { ok: true, sheetId: sheet.id } : { ok: false, error: res.error }
      }

      case 'describe_column': {
        const sheet = resolveSheet(String(args.sheet ?? ''))
        if (!sheet) return { ok: false, error: `Sheet not found: ${String(args.sheet)}` }
        const col = resolveColumn(sheet.id, String(args.column ?? ''))
        if (!col) return { ok: false, error: `Column not found: ${String(args.column)}` }
        const nums = col.values.map((v) => (typeof v === 'number' ? v : Number(v)))
        const stats = describe(nums)
        return { ok: true, column: col.name, stats }
      }

      case 'create_graph': {
        const sheet = resolveSheet(String(args.sheet ?? ''))
        if (!sheet) return { ok: false, error: `Sheet not found: ${String(args.sheet)}` }
        const xCol = resolveColumn(sheet.id, String(args.xColumn ?? ''))
        if (!xCol) return { ok: false, error: `X column not found: ${String(args.xColumn)}` }
        const yRefs = Array.isArray(args.yColumns) ? (args.yColumns as string[]) : []
        const yCols: string[] = []
        for (const ref of yRefs) {
          const c = resolveColumn(sheet.id, String(ref))
          if (!c) return { ok: false, error: `Y column not found: ${String(ref)}` }
          yCols.push(c.id)
        }
        if (yCols.length === 0) return { ok: false, error: 'At least one Y column is required' }
        let chartType = (typeof args.chartType === 'string' ? args.chartType : 'line') as GraphBinding['chartType']
        if (!CHART_TYPES.includes(chartType)) chartType = 'line'

        // Resolve optional per-Y-column options (dual-axis side, error bars),
        // keyed by the SAME column names the model passed in yColumns so it does
        // not need to know internal ids.
        const yColIds = new Set(yCols)
        const yNameToId = new Map<string, string>()
        useDatasetStore.getState().getDataset(sheet.id)?.columns.forEach((c) => yNameToId.set(c.name.toLowerCase(), c.id))
        const resolveYKey = (ref: string): string | null => {
          if (yColIds.has(ref)) return ref
          const id = yNameToId.get(ref.trim().toLowerCase())
          return id && yColIds.has(id) ? id : null
        }

        const yAxisSide: Record<string, 'left' | 'right'> = {}
        if (args.yAxisSide && typeof args.yAxisSide === 'object') {
          for (const [key, val] of Object.entries(args.yAxisSide as Record<string, unknown>)) {
            const yId = resolveYKey(key)
            if (!yId) return { ok: false, error: `Y column not found for yAxisSide key: ${key}` }
            yAxisSide[yId] = val === 'right' ? 'right' : 'left'
          }
        }
        const errorCols: Record<string, string> = {}
        if (args.errorCols && typeof args.errorCols === 'object') {
          for (const [key, val] of Object.entries(args.errorCols as Record<string, unknown>)) {
            const yId = resolveYKey(key)
            if (!yId) return { ok: false, error: `Y column not found for errorCols key: ${key}` }
            const errCol = resolveColumn(sheet.id, String(val))
            if (!errCol) return { ok: false, error: `Error column not found: ${String(val)}` }
            errorCols[yId] = errCol.id
          }
        }

        const doc = useProjectStore.getState().addGraphFromSheet(
          sheet.id, xCol.id, yCols, chartType,
          Object.keys(yAxisSide).length ? yAxisSide : undefined,
          Object.keys(errorCols).length ? errorCols : undefined,
        )

        // Apply optional cosmetic options (title / axis labels / right-axis title)
        // by baselining from the binding and merging into plotConfig.
        const titlePatch: Partial<PlotConfig> = {}
        if (typeof args.title === 'string') titlePatch.title = args.title
        if (args.showTitle === true) titlePatch.showTitle = true
        if (args.showTitle === false) titlePatch.showTitle = false
        if (typeof args.xLabel === 'string') titlePatch.xLabel = args.xLabel
        if (typeof args.yLabel === 'string') titlePatch.yLabel = args.yLabel
        if (typeof args.zLabel === 'string') titlePatch.zLabel = args.zLabel
        if (typeof args.rightYLabel === 'string') {
          const cur = materializePlotConfig(doc)
          titlePatch.yAxisR = { ...(cur.yAxisR ?? {}), label: args.rightYLabel }
        }
        if (Object.keys(titlePatch).length > 0) {
          const cur = materializePlotConfig(doc)
          useProjectStore.getState().setGraphPlot(doc.id, { ...cur, ...titlePatch } as PlotConfig)
        }

        useWorkspaceStore.getState().openDoc(useProjectStore.getState().docs[doc.id])
        return { ok: true, graphId: doc.id, graphName: doc.name }
      }

      case 'get_graph_config': {
        const ref = String(args.graph ?? '')
        const hit = resolveDoc('graph', ref)
        if (!hit) return { ok: false, error: `Graph not found: ${ref}` }
        const doc = useProjectStore.getState().docs[hit.id]
        const plotConfig = materializePlotConfig(doc)
        return { ok: true, graphId: doc.id, graphName: doc.name, plotConfig }
      }

      case 'set_graph_options': {
        const ref = String(args.graph ?? '')
        const hit = resolveDoc('graph', ref)
        if (!hit) return { ok: false, error: `Graph not found: ${ref}` }
        const doc = useProjectStore.getState().docs[hit.id]
        const opts = (args.options && typeof args.options === 'object' ? args.options : {}) as Record<string, unknown>

        // Build a name→id map for the graph's dataset so per-Y-column options
        // (yAxisSide / errorCols) can be passed by column name as well as id.
        const ds = useDatasetStore.getState().getDataset(doc.binding?.datasetId ?? '')
        const nameToId = new Map<string, string>()
        ds?.columns.forEach((c) => nameToId.set(c.name.toLowerCase(), c.id))
        const resolveCol = (ref: string): string | null => {
          if (ds?.columns.some((c) => c.id === ref)) return ref
          return nameToId.get(ref.trim().toLowerCase()) ?? null
        }
        const remapColKeys = (obj: Record<string, unknown> | undefined): Record<string, string> | undefined => {
          if (!obj) return undefined
          const out: Record<string, string> = {}
          for (const [k, v] of Object.entries(obj)) {
            const id = resolveCol(k)
            if (!id) return undefined
            out[id] = resolveCol(String(v)) ?? String(v)
          }
          return out
        }

        const cur = materializePlotConfig(doc)
        const merged: Record<string, unknown> = { ...(cur as unknown as Record<string, unknown>) }
        const directKeys = [
          'title', 'showTitle', 'xLabel', 'yLabel', 'zLabel', 'legend', 'grid', 'gridX', 'gridY',
          'xLog', 'yLog', 'zLog', 'xMin', 'xMax', 'yMin', 'yMax', 'yAxisR',
        ]
        for (const k of directKeys) {
          if (opts[k] !== undefined) merged[k] = opts[k]
        }
        const remappedYAxisSide = remapColKeys(opts.yAxisSide as Record<string, unknown> | undefined)
        if (remappedYAxisSide) merged.yAxisSide = remappedYAxisSide
        const remappedErrorCols = remapColKeys(opts.errorCols as Record<string, unknown> | undefined)
        if (remappedErrorCols) merged.errorCols = remappedErrorCols
        if (typeof opts.rightYLabel === 'string') {
          merged.yAxisR = { ...(cur.yAxisR ?? {}), label: opts.rightYLabel }
        }
        useProjectStore.getState().setGraphPlot(doc.id, merged as unknown as PlotConfig)
        return { ok: true, graphId: doc.id, graphName: doc.name }
      }

      case 'fit_curve': {
        const sheet = resolveSheet(String(args.sheet ?? ''))
        if (!sheet) return { ok: false, error: `Sheet not found: ${String(args.sheet)}` }
        const xCol = resolveColumn(sheet.id, String(args.xColumn ?? ''))
        const yCol = resolveColumn(sheet.id, String(args.yColumn ?? ''))
        if (!xCol || !yCol) return { ok: false, error: 'X or Y column not found' }
        const toNum = (v: number | string) => (typeof v === 'number' ? v : Number(v))
        const n = Math.min(xCol.values.length, yCol.values.length)
        const x: number[] = []
        const y: number[] = []
        for (let i = 0; i < n; i++) {
          const xv = toNum(xCol.values[i])
          const yv = toNum(yCol.values[i])
          if (Number.isFinite(xv) && Number.isFinite(yv)) { x.push(xv); y.push(yv) }
        }
        if (x.length < 2) return { ok: false, error: 'Not enough finite data points to fit' }
        const model = String(args.model ?? 'linear')
        const result = await fitCurveIpc({
          x, y, model,
          custom: typeof args.custom === 'string' ? args.custom : undefined,
        })
        return { ok: true, fit: result }
      }

      case 'open_document': {
        const ref = String(args.document ?? '')
        const docs = useProjectStore.getState().docs
        const doc = docs[ref] ?? Object.values(docs).find((d) => d.name.toLowerCase() === ref.trim().toLowerCase())
        if (!doc) return { ok: false, error: `Document not found: ${ref}` }
        useWorkspaceStore.getState().openDoc(doc)
        return { ok: true, opened: doc.id, name: doc.name }
      }

      case 'list_commands': {
        const commands = Array.from(commandRegistry.values()).map((c) => ({ id: c.id, title: c.title }))
        return { ok: true, commands }
      }

      case 'run_command': {
        const id = String(args.commandId ?? '')
        if (!commandRegistry.has(id)) return { ok: false, error: `Unknown command: ${id}` }
        await runCommand(id, args.args)
        return { ok: true, ran: id }
      }

      case 'add_canvas': {
        const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined
        const doc = useProjectStore.getState().addDoc('canvas', name)
        if (args.content != null) {
          const content = typeof args.content === 'string' ? args.content : JSON.stringify(args.content)
          useProjectStore.getState().setCanvasContent(doc.id, content)
        }
        useWorkspaceStore.getState().openDoc(useProjectStore.getState().docs[doc.id])
        return { ok: true, canvasId: doc.id, canvasName: doc.name }
      }

      case 'read_canvas': {
        const ref = String(args.canvas ?? '')
        const docs = useProjectStore.getState().docs
        const doc = docs[ref] ?? Object.values(docs).find(
          (d) => d.type === 'canvas' && d.name.toLowerCase() === ref.trim().toLowerCase(),
        )
        if (!doc || doc.type !== 'canvas') return { ok: false, error: `Canvas not found: ${ref}` }
        const content = doc.content ?? ''
        let objectCount = 0
        try {
          const parsed = JSON.parse(content) as { objects?: unknown[] }
          objectCount = Array.isArray(parsed.objects) ? parsed.objects.length : 0
        } catch { /* empty / non-JSON content -> 0 objects */ }
        return { ok: true, canvasId: doc.id, canvasName: doc.name, content, objectCount }
      }

      case 'add_sketch': {
        const structure = String(args.structure ?? '')
        if (!structure.trim()) return { ok: false, error: 'structure (MOLfile) is required' }
        const doc = useProjectStore.getState().addDoc('sketch', typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined)
        useProjectStore.getState().setStructure(doc.id, structure)
        if (typeof args.view === 'string' && args.view.trim()) {
          useProjectStore.getState().setSketcherView(doc.id, args.view)
        }
        useWorkspaceStore.getState().openDoc(useProjectStore.getState().docs[doc.id])
        return { ok: true, sketchId: doc.id, sketchName: doc.name }
      }

      case 'read_sketch': {
        const ref = String(args.sketch ?? '')
        const hit = resolveDoc('sketch', ref)
        if (!hit) return { ok: false, error: `Sketch not found: ${ref}` }
        const doc = useProjectStore.getState().docs[hit.id]
        return {
          ok: true,
          sketchId: doc.id,
          sketchName: doc.name,
          structure: doc.structure ?? '',
          structureKet: doc.structureKet ?? '',
          view: doc.sketcherView ?? null,
        }
      }

      case 'add_molecule': {
        const text = String(args.text ?? '')
        if (!text.trim()) return { ok: false, error: 'text (structure) is required' }
        const format = typeof args.format === 'string' && args.format.trim() ? args.format.trim() : 'mol'
        const doc = useProjectStore.getState().addDoc('molecule', typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined)
        const payload: { text: string; format: string; view?: MoleculeView; bonds?: { i: number; j: number; order?: number }[] } = { text, format }
        if (args.view != null && typeof args.view === 'object') payload.view = args.view as MoleculeView
        if (Array.isArray(args.bonds)) payload.bonds = args.bonds as { i: number; j: number; order?: number }[]
        // skipHistory: addDoc already pushed the pre-add snapshot, so this is a
        // single undo step for the whole "create + fill molecule" gesture.
        useProjectStore.getState().setMolecule(doc.id, payload, true)
        useWorkspaceStore.getState().openDoc(useProjectStore.getState().docs[doc.id])
        return { ok: true, moleculeId: doc.id, moleculeName: doc.name, format }
      }

      case 'read_molecule': {
        const ref = String(args.molecule ?? '')
        const hit = resolveDoc('molecule', ref)
        if (!hit) return { ok: false, error: `Molecule not found: ${ref}` }
        const doc = useProjectStore.getState().docs[hit.id]
        const m = (doc.molecule ?? {}) as { text?: string; format?: string; view?: unknown; bonds?: unknown }
        return {
          ok: true,
          moleculeId: doc.id,
          moleculeName: doc.name,
          text: m.text ?? '',
          format: m.format ?? '',
          view: m.view ?? null,
          bonds: m.bonds ?? null,
        }
      }

      case 'add_article': {
        const doc = useProjectStore.getState().addDoc(
          'article',
          typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined,
        )
        if (typeof args.markdown === 'string') {
          useProjectStore.getState().setArticleText(doc.id, args.markdown)
        }
        if (args.layout != null && typeof args.layout === 'object') {
          const layout = args.layout as ArticleLayout
          useProjectStore.getState().setArticleLayout(doc.id, {
            pageSize: layout.pageSize === 'Letter' ? 'Letter' : 'A4',
            margins: {
              top: Number(layout.margins?.top ?? 25),
              right: Number(layout.margins?.right ?? 20),
              bottom: Number(layout.margins?.bottom ?? 25),
              left: Number(layout.margins?.left ?? 20),
            },
            pageBreakOnHr: layout.pageBreakOnHr !== false,
            headerTpl: layout.headerTpl,
            footerTpl: layout.footerTpl,
            columns: layout.columns,
          })
        }
        useWorkspaceStore.getState().openDoc(useProjectStore.getState().docs[doc.id])
        return { ok: true, articleId: doc.id, articleName: doc.name }
      }

      case 'read_article': {
        const ref = String(args.article ?? '')
        const hit = resolveDoc('article', ref)
        if (!hit) return { ok: false, error: `Article not found: ${ref}` }
        const doc = useProjectStore.getState().docs[hit.id]
        return {
          ok: true,
          articleId: doc.id,
          articleName: doc.name,
          markdown: doc.mdText ?? '',
          layout: doc.articleLayout ?? null,
        }
      }

      case 'add_flow': {
        const doc = useProjectStore.getState().addDoc(
          'flowviewer',
          typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined,
        )
        const model = args.flow == null
          ? '{"nodes":[],"edges":[]}'
          : typeof args.flow === 'string'
            ? args.flow
            : JSON.stringify(args.flow)
        useProjectStore.getState().setFlow(doc.id, model)
        useWorkspaceStore.getState().openDoc(useProjectStore.getState().docs[doc.id])
        return { ok: true, flowId: doc.id, flowName: doc.name }
      }

      case 'read_flow': {
        const ref = String(args.flow ?? '')
        const hit = resolveDoc('flowviewer', ref)
        if (!hit) return { ok: false, error: `Flow not found: ${ref}` }
        const doc = useProjectStore.getState().docs[hit.id]
        const flow = doc.flow ?? ''
        let nodeCount = 0
        let edgeCount = 0
        try {
          const parsed = JSON.parse(flow) as { nodes?: unknown[]; edges?: unknown[] }
          nodeCount = Array.isArray(parsed.nodes) ? parsed.nodes.length : 0
          edgeCount = Array.isArray(parsed.edges) ? parsed.edges.length : 0
        } catch { /* non-JSON flow -> 0 */ }
        return { ok: true, flowId: doc.id, flowName: doc.name, flow, nodeCount, edgeCount }
      }

      case 'rename_document': {
        const ref = String(args.document ?? '')
        const hit = resolveAnyDoc(ref)
        if (!hit) return { ok: false, error: `Document not found: ${ref}` }
        const clean = sanitizeDocName(String(args.newName ?? ''))
        if (!clean) return { ok: false, error: 'newName is required and must contain valid characters' }
        useProjectStore.getState().renameDoc(hit.id, clean)
        // Keep a sheet's 1:1 dataset name in sync so graphs referencing it stay consistent.
        if (hit.type === 'sheet') useDatasetStore.getState().renameDataset(hit.id, clean)
        return { ok: true, documentId: hit.id, type: hit.type, oldName: hit.name, newName: clean }
      }

      case 'delete_document': {
        const ref = String(args.document ?? '')
        const hit = resolveAnyDoc(ref)
        if (!hit) return { ok: false, error: `Document not found: ${ref}` }
        useProjectStore.getState().removeDoc(hit.id)
        return { ok: true, deletedId: hit.id, name: hit.name, type: hit.type }
      }

      case 'update_cells': {
        const sheet = resolveSheet(String(args.sheet ?? ''))
        if (!sheet) return { ok: false, error: `Sheet not found: ${String(args.sheet)}` }
        const col = resolveColumn(sheet.id, String(args.column ?? ''))
        if (!col) return { ok: false, error: `Column not found: ${String(args.column)}` }
        const values = Array.isArray(args.values) ? (args.values as (number | string)[]) : []
        if (values.length === 0) return { ok: false, error: 'values must be a non-empty array' }
        const startRow = typeof args.startRow === 'number' && args.startRow >= 0 ? Math.floor(args.startRow) : 0
        const cells = values.map((v, i) => ({ row: startRow + i, col: col.id, value: v }))
        useDatasetStore.getState().fillCells(sheet.id, cells)
        return { ok: true, sheetId: sheet.id, columnName: col.name, startRow, rowsWritten: values.length }
      }

      case 'export_document': {
        const ref = String(args.document ?? '')
        const hit = resolveAnyDoc(ref)
        if (!hit) return { ok: false, error: `Document not found: ${ref}` }
        const doc = useProjectStore.getState().docs[hit.id]
        const fmtRaw = typeof args.format === 'string' ? String(args.format).toLowerCase() : ''
        const defaultFmt: Record<string, string> = {
          sheet: 'csv', graph: 'png', canvas: 'png', sketch: 'png', molecule: 'png', flow: 'svg',
        }
        const format = fmtRaw || defaultFmt[doc.type] || 'png'
        const baseName = sanitizeDocName(doc.name) || doc.type

        // ── Sheet → CSV ──────────────────────────────────────────────
        if (doc.type === 'sheet') {
          if (format !== 'csv') {
            return { ok: false, error: 'Sheets can only be exported as CSV. Use format:"csv".' }
          }
          const csv = useDatasetStore.getState().exportCSV(doc.id)
          if (!csv) return { ok: false, error: 'Sheet has no data to export' }
          const base64 = utf8ToB64(csv)
          const savedPath = await saveExportedFile(base64, 'csv', baseName)
          const ds = useDatasetStore.getState().getDataset(doc.id)
          return {
            ok: true,
            documentId: doc.id,
            type: doc.type,
            format: 'csv',
            savedPath,
            csv,
            rowCount: useDatasetStore.getState().rowCount(doc.id),
            columnCount: ds?.columns.length ?? 0,
          }
        }

        // ── Molecule → not headless (WebGL) ─────────────────────────
        if (doc.type === 'molecule') {
          return {
            ok: false,
            error:
              '3D molecule raster export requires the live 3D viewer (WebGL). Open the document (open_document) and use the in-app export. Text-structure export (cif / xyz / …) is available from the Moleculer viewer.',
          }
        }

        // ── Graph / Sketch / Canvas → SVG / PNG / PDF ───────────────
        let svg: string | null = null
        let graphCfg: PlotConfig | null = null
        if (doc.type === 'graph') {
          const pc = materializePlotConfig(doc)
          const cfg: PlotConfig = { ...pc, datasetId: doc.binding?.datasetId ?? pc.datasetId }
          if (!cfg.datasetId) return { ok: false, error: 'Graph has no bound dataset' }
          graphCfg = cfg
          svg = await renderGraphToSVGString(cfg, cfg.plotWidth, cfg.plotHeight)
          if (svg && format === 'svg') svg = await embedGraphSvg(svg, cfg)
        } else if (doc.type === 'sketch') {
          const structure = doc.structure ?? ''
          if (!structure.trim()) return { ok: false, error: 'Sketch has no structure to export' }
          try {
            svg = await molToSvg(structure, 600)
          } catch (e) {
            return {
              ok: false,
              error: `Sketch depiction failed (requires the RDKit sidecar in the desktop build): ${e instanceof Error ? e.message : String(e)}`,
            }
          }
        } else if (doc.type === 'canvas') {
          const content = doc.content ?? ''
          if (!content.trim()) return { ok: false, error: 'Canvas is empty' }
          try {
            svg = await renderCanvasToSvg(content)
          } catch (e) {
            return { ok: false, error: `Canvas SVG render failed: ${e instanceof Error ? e.message : String(e)}` }
          }
        } else {
          return { ok: false, error: `Export is not supported for document type "${doc.type}".` }
        }

        if (!svg) return { ok: false, error: `Could not render "${doc.name}" to SVG` }
        if (format !== 'svg' && format !== 'png' && format !== 'pdf') {
          return { ok: false, error: `Format "${format}" is not supported for ${doc.type}. Use svg, png or pdf.` }
        }
        let { base64, dataUrl } = await svgToFormat(svg, format as 'svg' | 'png' | 'pdf')
        if (graphCfg && format === 'png') {
          dataUrl = await embedGraphPngDataUrl(dataUrl, graphCfg)
          base64 = dataUrl.split(',')[1] ?? base64
        } else if (graphCfg && format === 'pdf') {
          base64 = await embedGraphPdfBase64(base64, graphCfg)
          dataUrl = `data:application/pdf;base64,${base64}`
        }
        const savedPath = await saveExportedFile(base64, format, baseName)
        return { ok: true, documentId: doc.id, type: doc.type, format, savedPath, dataUrl }
      }

      default:
        return { ok: false, error: `Unknown tool: ${name}` }
    }
  } catch (e: unknown) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** Short human label for a tool call, used in the chat activity trace. */
export function describeToolCall(name: string, args: Args): string {
  switch (name) {
    case 'create_sheet': return `Creating sheet ${args.name ? `"${args.name}"` : ''}`.trim()
    case 'get_sheet_data': return `Reading sheet "${args.sheet}"`
    case 'add_column': return `Adding column "${args.name}" to "${args.sheet}"`
    case 'add_formula_column': return `Adding formula column to "${args.sheet}"`
    case 'describe_column': return `Computing statistics for "${args.column}"`
    case 'create_graph': return `Creating ${args.chartType ?? 'line'} graph from "${args.sheet}"`
    case 'get_graph_config': return `Reading config of "${args.graph}"`
    case 'set_graph_options': return `Updating options of "${args.graph}"`
    case 'fit_curve': return `Fitting ${args.model} model on "${args.sheet}"`
    case 'open_document': return `Opening "${args.document}"`
    case 'list_documents': return 'Listing documents'
    case 'list_commands': return 'Listing commands'
    case 'run_command': return `Running command "${args.commandId}"`
    case 'add_canvas': return `Creating canvas ${args.name ? `"${args.name}"` : ''}`.trim()
    case 'read_canvas': return `Reading canvas "${args.canvas}"`
    case 'add_sketch': return `Creating sketch ${args.name ? `"${args.name}"` : ''}`.trim()
    case 'read_sketch': return `Reading sketch "${args.sketch}"`
    case 'add_molecule': return `Creating molecule ${args.name ? `"${args.name}"` : ''}`.trim()
    case 'read_molecule': return `Reading molecule "${args.molecule}"`
    case 'add_article': return `Creating article ${args.name ? `"${args.name}"` : ''}`.trim()
    case 'read_article': return `Reading article "${args.article}"`
    case 'add_flow': return `Creating flow ${args.name ? `"${args.name}"` : ''}`.trim()
    case 'read_flow': return `Reading flow "${args.flow}"`
    case 'rename_document': return `Renaming "${args.document}" to "${args.newName}"`
    case 'delete_document': return `Deleting "${args.document}"`
    case 'update_cells': return `Writing ${Array.isArray(args.values) ? (args.values as unknown[]).length : 0} cells into "${args.column}" of "${args.sheet}"`
    case 'export_document': return `Exporting "${args.document}"${typeof args.format === 'string' ? ` as ${args.format}` : ''}`
    default: return `Calling ${name}`
  }
}
