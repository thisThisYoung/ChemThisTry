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
          const result = await runTool(name, payload.args ?? {})
          window.electron!.ipcRenderer.send('agent:invoke-result', reqId, result)
          return
        }
        if (kind === 'python') {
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
