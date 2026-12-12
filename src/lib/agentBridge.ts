/**
 * Renderer-side Agent bridge.
 *
 * Pairs with electron/agentServer.ts: the main process receives an HTTP
 * request from the local MCP stdio proxy, forwards it here as
 * `agent:invoke (reqId, kind, payload)`, and we execute against the live
 * stores / shared Pyodide, replying on `agent:invoke-result`.
 *
 * Kinds:
 *   'tools'  → the TOOL_SCHEMAS list (OpenAI function format; the MCP proxy
 *              maps it to MCP inputSchema)
 *   'tool'   → { name, args } → runTool() — the same 26 tools the in-app AI
 *              chat uses (read + write, dirty-flag guarded)
 *   'python' → { code } → shared Pyodide run (stdout + result + figures)
 *
 * Also installs the Python→Graph bridge at startup so `graph()` works even
 * when the Console panel has never mounted, and syncs the persisted
 * `agentBridge` preference to the main process on boot.
 */

import { runTool, TOOL_SCHEMAS } from './ai/tools'
import { runPython } from './pythonBridge'
import { installPyGraphBridge } from './pyGraphBridge'
import { getUserPrefs } from './userPrefs'

/**
 * Tools permitted in read-only mode. Everything else (create_/add_/update_/
 * set_/rename_/delete_/fit_curve/run_command/export_document) mutates project
 * state or pops dialogs, and run_python is arbitrary code — all rejected.
 * The list is checked fresh on every call so the Preferences toggle applies
 * immediately.
 */
const READONLY_TOOLS = new Set([
  'list_documents',
  'get_sheet_data',
  'describe_column',
  'get_graph_config',
  'open_document',
  'list_commands',
  'read_canvas',
  'read_sketch',
  'read_molecule',
  'read_article',
  'read_flow',
])

const READONLY_ERROR =
  'Agent read-only mode is enabled (Preferences → General). This tool modifies ' +
  'the project and was rejected. Only read-shaped tools are allowed.'

interface InvokePayload {
  name?: string
  args?: Record<string, unknown>
  code?: string
}

let initialized = false

export function initAgentBridge(): void {
  if (initialized || !window.electron) return
  initialized = true

  installPyGraphBridge()

  window.electron.ipcRenderer.on('agent:invoke', (reqId: string, kind: string, payload: InvokePayload) => {
    void (async () => {
      try {
        if (kind === 'tools') {
          window.electron!.ipcRenderer.send('agent:invoke-result', reqId, {
            ok: true,
            tools: TOOL_SCHEMAS,
          })
          return
        }
        if (kind === 'tool') {
          const name = typeof payload.name === 'string' ? payload.name : ''
          if (!name) throw new Error('missing tool name')
          if (getUserPrefs().agentReadOnly && !READONLY_TOOLS.has(name)) {
            window.electron!.ipcRenderer.send('agent:invoke-result', reqId, {
              ok: false,
              error: READONLY_ERROR,
            })
            return
          }
          const result = await runTool(name, payload.args ?? {})
          window.electron!.ipcRenderer.send('agent:invoke-result', reqId, result)
          return
        }
        if (kind === 'python') {
          if (getUserPrefs().agentReadOnly) {
            window.electron!.ipcRenderer.send('agent:invoke-result', reqId, {
              ok: false,
              error: READONLY_ERROR + ' run_python is arbitrary code, so it is always blocked in read-only mode.',
            })
            return
          }
          const code = typeof payload.code === 'string' ? payload.code : ''
          if (!code.trim()) throw new Error('missing python code')
          const result = await runPython(code)
          window.electron!.ipcRenderer.send('agent:invoke-result', reqId, result)
          return
        }
        throw new Error(`unknown agent invoke kind: ${kind}`)
      } catch (err) {
        window.electron!.ipcRenderer.send('agent:invoke-result', reqId, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    })()
  })

  // Sync the persisted opt-in to the main process. When CTT_AGENT_FORCE=1 the
  // main-process handler ignores a disable so a dev/e2e forced server is not
  // torn down by the boot-time sync of a stale "false" preference.
  void window.electron.ipcRenderer.invoke('agent:set-enabled', getUserPrefs().agentBridge)
}
