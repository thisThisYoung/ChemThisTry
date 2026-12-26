# chemthis-mcp

MCP server for [ChemThisTry](https://github.com/thisThisYoung/ChemThisTry) — lets MCP-capable AI agents (WorkBuddy, Claude Desktop, …) read and edit an **open ChemThisTry desktop project**: sheets, graphs, chemical structures, canvas drawings, articles and flows, plus run Python in the app's scientific runtime.

## How it works

This package is a thin **stdio proxy**. It speaks MCP to the agent and forwards tool calls over loopback HTTP to the running ChemThisTry desktop app, which publishes a token-protected discovery file while its agent bridge is enabled.

```
agent ⇄ (MCP stdio) ⇄ chemthis-mcp ⇄ (127.0.0.1 HTTP) ⇄ ChemThisTry app
```

## Setup

1. In ChemThisTry: **Edit → Preferences → General → "Allow external agents to connect (MCP)"** (off by default). Optional: enable **read-only mode** right below it.
2. Add to your agent's MCP config:

```json
{
  "command": "npx",
  "args": ["-y", "chemthis-mcp"]
}
```

or with a local clone of the repository:

```json
{
  "command": "node",
  "args": ["/path/to/ChemThisTry/mcp/stdio.mjs"]
}
```

3. The app must be running while the agent works; otherwise the proxy returns a clear "not reachable" error.

## Tools

The proxy exposes the app's full tool set (about 26 tools, read + write): create/edit sheets, create graphs, fit curves, add structures from SMILES/MOL, create canvas/article/flow documents, export documents, and `run_python` — the app's shared Pyodide runtime with numpy / scipy / pandas / matplotlib, including a `graph()` helper that turns a DataFrame into a ChemThisTry chart.

In the app's read-only mode, only read-shaped tools are allowed; `run_python` is rejected.

## Security

- Nothing is exposed until the user enables the bridge in Preferences.
- Loopback only (`127.0.0.1`), random port, Bearer token, discovery file readable by the current user only.
- Every agent edit marks the document unsaved — the app prompts to save on close, so agent edits are never silently lost.

## License

Apache-2.0 — same as ChemThisTry.

---

# Part 2 — Offline headless server (works without the app)

# ChemThisTry MCP Server

> **适用 App 版本：v0.1.5（2026-09）。** 本 MCP 服务器自身版本为 `1.0.0`（见 `chemthistry-mcp.mjs` 的 `SERVER_VERSION`，为独立版本轨道，不随 App 版本变化）。

A [Model Context Protocol](https://modelcontextprotocol.io) server that lets any
MCP-capable AI client (Claude Desktop, Cline, Continue, Cursor, custom agents, …)
read and edit ChemThisTry project files (`.ctt`) — create projects, add data
sheets, plot graphs, and export data — **without the app running**.

It operates directly on the `.ctt` SQLite format, so files it writes open
natively in ChemThisTry, and files the app saves can be read back here.

## Requirements

- **Node.js ≥ 22.5** (recommended). The server uses the built-in `node:sqlite`
  module, so there are **no native dependencies to compile** and no
  architecture-mismatch problems.
- On older Node it falls back to the app's bundled `better-sqlite3`
  (run `npm install` in the project first).

No extra packages are needed — the server is a single self-contained `.mjs`.

> **原生模块与交叉编译：** 默认走内置 `node:sqlite`，零原生依赖、无架构不匹配问题。仅当 Node < 22.5 回退到 `better-sqlite3` 时，才需要项目已 `npm install` 编译好的原生二进制；该二进制**不可跨平台交叉编译**，在 Windows / Linux 上必须于本机重编（与桌面端构建约束一致，见 DEPLOY.md §11）。

## Running

```bash
# from the project root
npm run mcp          # start the server on stdio
npm run mcp:test     # run the smoke test (covers all 15 tools, incl. canvas round-trip)
```

The server speaks JSON-RPC 2.0 over stdio (newline-delimited), the MCP stdio
convention.

## Client configuration

### Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "chemthistry": {
      "command": "node",
      "args": ["/absolute/path/to/ChemThisTry/mcp/chemthistry-mcp.mjs"]
    }
  }
}
```

### Cline / Continue / Cursor

Point the client at the same command/args; consult your client's MCP settings
UI. The server name is `chemthistry`.

## Tools

| Tool | Purpose |
| --- | --- |
| `list_projects` | List `.ctt` files in a directory (name, path, size, mtime). |
| `read_project` | Summarize a project: documents (id/type/name) + datasets (columns, row count). Document `type` is one of the five built-ins (`sheet`, `graph`, `sketch`, `molecule`, `canvas`) or the plugin type `flowviewer` (diagrams/flow). Legacy files may carry `flow`/`drawer`/`diagram`, which the app migrates to `flowviewer` on open (this server returns the stored value as-is). |
| `read_sheet` | Read a sheet's columns and cell values. |
| `create_project` | Create a new empty `.ctt` file. |
| `add_sheet` | Add a data sheet with columns of values. |
| `add_graph` | Add a graph bound to a sheet (X column, Y columns, chart type). |
| `export_sheet_csv` | Return a sheet as CSV text. |
| `add_sketch` | Add a 2D chemical structure (Sketch) document from a MOLfile V2000 (or Ketcher-parseable) structure string. |
| `read_sketch` | Read a Sketch document's MOLfile structure and optional viewport. |
| `add_molecule` | Add a 3D molecular structure (Molecule) document from raw structure text + format (cif / xyz / mol / pdb / sdf / …), stored as a canonical `.mlcl` envelope. |
| `read_molecule` | Read a Molecule document's structure text, format, view and explicit bonds. |
| `add_flow` | Add a Flow diagram (FlowViewer) document from a React Flow model `{ nodes, edges }`. |
| `read_flow` | Read a Flow diagram document's React Flow model. |
| `add_canvas` | Add a Canvas (Fabric.js) document. Optional `content` is a Fabric JSON object/string; omit it for an empty canvas. |
| `read_canvas` | Read a Canvas document: its Fabric JSON `content` string and the parsed object count. |

Sheets and columns are referenced by **human-readable name** (or id), so an agent
can drive the server naturally. Documents of any type are referenced by
**human-readable name** (or id) in the read tools.

### Document types

The server can write and read all six document types:

- **Data**: `sheet` (data grid) + `graph` (plot bound to a sheet).
- **Structures**: `sketch` (2D structure, stores a MOLfile in `structure`),
  `molecule` (3D scene, stores canonical `.mlcl` `{ format: 'mlcl', version: 1, molecule: { text, format, bonds? }, view? }` in `molecule`; legacy flat docs are migrated on read).
- **Diagrams / canvas**: `flowviewer` (React Flow model in `flow`), `canvas`
  (Fabric JSON in `content`, read via `read_canvas` / created via `add_canvas`).

For `add_flow`, provide a React Flow model where each node has `id`,
`position {x,y}`, `data { shape, label }` and uses type `shape`; each edge has
`id`, `source`, `target` and optional `data { label, stroke, strokeWidth, dashed, arrow }`.

For `add_canvas`, `content` is the raw output of `fabric.Canvas#toJSON()` — a
Fabric JSON object (or its JSON string). It stores `content` verbatim; the app
renders it on open. Omit `content` to create an empty canvas.

### Chart types

`add_graph` accepts: `scatter`, `line`, `scatter-line`, `step`, `bar`,
`stacked-bar`, `area`, `stacked-area`, `histogram`, `errorbar`, `scatter3d`,
`surface`, `box`, `heatmap`, `pie`, `funnel`, `bubble`, `bar-cat`.
Defaults to `line`.

## Example session

```
create_project { file: "/Users/me/kinetics.ctt", projectName: "Kinetics" }
add_sheet      { file: "/Users/me/kinetics.ctt", name: "Run 1",
                 columns: [
                   { name: "Time", unit: "s", values: [0,1,2,3,4] },
                   { name: "Signal", unit: "a.u.", values: [0.1,2.4,4.7,7.1,9.6] }
                 ] }
add_graph      { file: "/Users/me/kinetics.ctt", sheet: "Run 1",
                 xColumn: "Time", yColumns: ["Signal"], chartType: "scatter-line" }
add_sketch     { file: "/Users/me/kinetics.ctt", name: "Catalyst",
                 structure: "ChemThisTry\n\n  0  0  0  0  0  0  0  0  0  0999 V2000\n..." }
add_molecule   { file: "/Users/me/kinetics.ctt", name: "Cluster",
                 text: "3\n\nC 0 0 0\nO 1.2 0 0\nH -0.5 0.9 0\n", format: "xyz" }
add_flow       { file: "/Users/me/kinetics.ctt", name: "Workflow",
                 flow: { "nodes": [ {"id":"n1","position":{"x":0,"y":0},
                                    "data":{"shape":"rect","label":"Start"}} ],
                         "edges": [ {"id":"e1","source":"n1","target":"n2"} ] } }
```

Opening `kinetics.ctt` in ChemThisTry then shows the sheet and the plotted graph.

## Design notes

- **File-based, not a live bridge.** This server edits `.ctt` files on disk. It
  does not attach to a running ChemThisTry instance. (A live in-app agent is
  available separately via the built-in AI Chat "Agent mode" — see
  `docs/AGENT_GUIDE.md`.)
- **Schema** mirrors `electron/projectDb.ts`:
  `meta(key,value)` / `docs(id,ord,json)` / `datasets(id,ord,json)` / `panes(ord,json)`.
  New projects are written with one default (empty) pane so the workspace renders
  correctly on open.
- **Safety.** The server only touches files whose paths are passed explicitly in
  tool arguments. `create_project` refuses to overwrite unless `overwrite: true`.
- **Naming.** Document names are stored verbatim by this server. Note that when the
  generated `.ctt` is later opened in the app, names are sanitized (illegal
  filename characters stripped; `:` → `-`), so prefer safe names to keep them
  stable across round-trips.
