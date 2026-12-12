#!/usr/bin/env node
/**
 * chemthis-mcp — MCP stdio proxy for ChemThisTry.
 *
 * Agent software (WorkBuddy, Claude, …) launches this as an MCP stdio
 * server; it forwards tool calls over loopback HTTP to the running
 * ChemThisTry desktop app (see electron/agentServer.ts).
 *
 * WorkBuddy mcp.json config:
 *   {
 *     "command": "node",
 *     "args": ["/path/to/ChemThisTry/mcp/stdio.mjs"]
 *   }
 *
 * Discovery: the app publishes ~/.chemthis/agent.json (0600) with
 * { port, token } while the Agent bridge is enabled (Preferences → General).
 * If the file is missing or the app is unreachable we surface a clear error
 * instead of silently failing.
 *
 * Tools:
 *   • everything the app reports on GET /tools — the same 26 tools the
 *     in-app AI chat uses (sheets, graphs, sketcher, canvas, articles, flow,
 *     molecules; read + write)
 *   • `run_python` — executes code in the app's shared Pyodide runtime
 *     (numpy / scipy / pandas / matplotlib), returns stdout + figures.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const DISCOVERY_FILE =
  process.env.CTT_AGENT_FILE || path.join(os.homedir(), '.chemthis', 'agent.json')

function readDiscovery() {
  try {
    const raw = fs.readFileSync(DISCOVERY_FILE, 'utf8')
    const info = JSON.parse(raw)
    if (typeof info.port === 'number' && typeof info.token === 'string') return info
    return null
  } catch {
    return null
  }
}

const NOT_RUNNING =
  'ChemThisTry is not reachable. Make sure the desktop app is running and ' +
  'the Agent bridge is enabled (ChemThisTry → Preferences → General → ' +
  '"Allow external agents to connect (MCP)"), then retry.'

async function api(route, { method = 'GET', body } = {}) {
  const info = readDiscovery()
  if (!info) {
    throw new Error(NOT_RUNNING)
  }
  let res
  try {
    res = await fetch(`http://127.0.0.1:${info.port}${route}`, {
      method,
      headers: {
        Authorization: `Bearer ${info.token}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    // Discovery file exists but the app is gone (stale file after a crash).
    throw new Error(NOT_RUNNING)
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok && data?.error) {
    throw new Error(String(data.error))
  }
  return data
}

function toMcpTool(fn) {
  // The app speaks the OpenAI function-calling format; map to MCP.
  return {
    name: fn.function.name,
    description: fn.function.description,
    inputSchema: fn.function.parameters ?? { type: 'object', properties: {} },
  }
}

const RUN_PYTHON_TOOL = {
  name: 'run_python',
  description:
    'Execute Python code inside ChemThisTry (Pyodide: numpy, scipy, pandas, ' +
    'matplotlib preloaded). Returns captured stdout, the expression value and ' +
    'any matplotlib figures as base64 PNGs. The `graph()` helper pushes a ' +
    'DataFrame/array straight into a ChemThisTry chart; `_ctt_sandbox` exposes ' +
    'live project/workspace objects.',
  inputSchema: {
    type: 'object',
    properties: {
      code: { type: 'string', description: 'Python source code to execute.' },
    },
    required: ['code'],
  },
}

const server = new Server(
  { name: 'chemthis-mcp', version: '0.1.0' },
  { capabilities: { tools: {} } },
)

server.setRequestHandler(ListToolsRequestSchema, async () => {
  let appTools = []
  try {
    const out = await api('/tools')
    if (Array.isArray(out?.tools)) appTools = out.tools.map(toMcpTool)
  } catch (err) {
    // Surface reachability problems early but still offer run_python so the
    // agent can describe what is wrong.
    if (!String(err?.message || '').startsWith('ChemThisTry is not reachable')) throw err
  }
  return { tools: [...appTools, RUN_PYTHON_TOOL] }
})

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params
  try {
    let result
    if (name === 'run_python') {
      result = await api('/python', { method: 'POST', body: { code: String(args.code ?? '') } })
    } else {
      result = await api('/tool', { method: 'POST', body: { name, args } })
    }
    const text = JSON.stringify(result, null, 2)
    return {
      content: [
        {
          type: 'text',
          text: result?.figures?.length
            ? `${text}\n\n(result includes ${result.figures.length} base64 PNG figure(s) under "figures")`
            : text,
        },
      ],
      isError: result?.ok === false,
    }
  } catch (err) {
    return {
      content: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
      isError: true,
    }
  }
})

const transport = new StdioServerTransport()
await server.connect(transport)
// Keep the process alive; stderr is safe for diagnostics (stdout is the protocol).
console.error('[chemthis-mcp] stdio proxy ready; discovery file:', DISCOVERY_FILE)
