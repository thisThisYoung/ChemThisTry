/**
 * Agent bridge — local HTTP server in the Electron main process.
 *
 * Lets external agent software (WorkBuddy, Claude, …) drive ChemThisTry
 * through an MCP stdio proxy (see mcp/stdio.mjs). The proxy speaks MCP over
 * stdio to the agent and forwards tool calls here over HTTP:
 *
 *   agent → stdio proxy → http://127.0.0.1:<port> (this file) → IPC → renderer
 *                                                          → runTool / python
 *
 * Security model:
 *   • Disabled by default; the user opts in via Preferences → General.
 *   • Binds to 127.0.0.1 only, on a random port.
 *   • Every request must carry `Authorization: Bearer <token>`; the token is
 *     a random 32-byte hex value generated per server start.
 *   • Port + token are published in a 0600 discovery file (~/.chemthis/
 *     agent.json by default, CTT_AGENT_FILE overrides) so only local processes
 *     running as the same user can find them.
 *   • Requests are serialised — the renderer's stores and the shared Pyodide
 *     instance are single-threaded; interleaved writes could interleave
 *     history entries.
 *
 * Test hooks: CTT_AGENT_FORCE=1 starts the server at app launch without the
 * Preferences opt-in (dev/e2e only); CTT_AGENT_FILE overrides the discovery
 * file path.
 */

import { app, BrowserWindow, ipcMain } from 'electron'
import * as http from 'http'
import * as crypto from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

interface DiscoveryInfo {
  app: 'ChemThisTry'
  port: number
  token: string
  pid: number
  startedAt: number
}

let server: http.Server | null = null
let port = 0
let token = ''
/** Serialise all forwarded calls: stores + Pyodide are single-threaded. */
let chain: Promise<unknown> = Promise.resolve()

const MAX_BODY = 10 * 1024 * 1024
const TOOL_TIMEOUT_MS = 120_000
const PYTHON_TIMEOUT_MS = 600_000

function discoveryFile(): string {
  return process.env.CTT_AGENT_FILE || path.join(os.homedir(), '.chemthis', 'agent.json')
}

function writeDiscovery(): void {
  const info: DiscoveryInfo = {
    app: 'ChemThisTry',
    port,
    token,
    pid: process.pid,
    startedAt: Date.now(),
  }
  const file = discoveryFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(info, null, 2), { mode: 0o600 })
}

function removeDiscovery(): void {
  try {
    fs.rmSync(discoveryFile(), { force: true })
  } catch {
    /* best-effort */
  }
}

/** Constant-time token comparison. */
function tokenOk(presented: string | undefined): boolean {
  if (!presented || !token) return false
  const a = Buffer.from(presented)
  const b = Buffer.from(token)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/** Forward a call to the renderer and wait for its reply. The renderer
 *  registers 'agent:invoke' via src/lib/agentBridge.ts at startup. */
function forwardToRenderer<T = unknown>(
  kind: string,
  payload: unknown,
  timeoutMs: number,
): Promise<T> {
  const win = BrowserWindow.getAllWindows()[0]
  if (!win || win.isDestroyed()) return Promise.reject(new Error('ChemThisTry window is not available'))
  const reqId = crypto.randomUUID()
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(reqId)
      reject(new Error(`agent call timed out after ${timeoutMs / 1000}s`))
    }, timeoutMs)
    pending.set(reqId, { resolve: (v: unknown) => { clearTimeout(timer); resolve(v as T) } })
    win.webContents.send('agent:invoke', reqId, kind, payload)
  })
}

const pending = new Map<string, { resolve: (v: unknown) => void }>()

ipcMain.on('agent:invoke-result', (_e, reqId: string, payload: unknown) => {
  const p = pending.get(reqId)
  if (p) {
    pending.delete(reqId)
    p.resolve(payload)
  }
})

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
  })
  res.end(text)
}

function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
  const url = (req.url || '/').split('?')[0]
  if (!tokenOk(req.headers.authorization?.replace(/^Bearer\s+/i, ''))) {
    json(res, 401, { ok: false, error: 'unauthorized' })
    return
  }

  const route = async () => {
    if (req.method === 'GET' && url === '/health') {
      json(res, 200, { ok: true, app: 'ChemThisTry', version: app.getVersion() })
      return
    }
    if (req.method === 'GET' && url === '/tools') {
      const out = await forwardToRenderer<{ ok: boolean; tools?: unknown; error?: string }>(
        'tools', null, TOOL_TIMEOUT_MS)
      json(res, out.ok ? 200 : 500, out)
      return
    }
    if (req.method === 'POST' && (url === '/tool' || url === '/python')) {
      let body: { name?: string; args?: unknown; code?: string } = {}
      try {
        body = JSON.parse(await readBody(req))
      } catch {
        json(res, 400, { ok: false, error: 'invalid JSON body' })
        return
      }
      const kind = url === '/python' ? 'python' : 'tool'
      const payload = kind === 'python' ? { code: body.code ?? '' } : { name: body.name, args: body.args ?? {} }
      if (kind === 'tool' && typeof body.name !== 'string') {
        json(res, 400, { ok: false, error: 'missing tool name' })
        return
      }
      const out = await forwardToRenderer<{ ok: boolean; error?: string }>(
        kind, payload, kind === 'python' ? PYTHON_TIMEOUT_MS : TOOL_TIMEOUT_MS)
      json(res, out.ok ? 200 : 400, out)
      return
    }
    json(res, 404, { ok: false, error: `no route ${req.method} ${url}` })
  }

  // Serialise: each request joins the chain so store mutations and Pyodide
  // runs never interleave.
  chain = chain
    .then(route)
    .catch((err: unknown) => {
      json(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
    })
}

export function isAgentServerRunning(): boolean {
  return server !== null
}

export async function startAgentServer(): Promise<{ port: number; file: string }> {
  if (server) return { port, file: discoveryFile() }
  token = crypto.randomBytes(32).toString('hex')
  await new Promise<void>((resolve, reject) => {
    server = http.createServer(handleRequest)
    server.on('error', reject)
    // Port 0 → random free port; loopback only.
    server.listen(0, '127.0.0.1', () => {
      const addr = server?.address()
      port = typeof addr === 'object' && addr ? addr.port : 0
      resolve()
    })
  })
  writeDiscovery()
  return { port, file: discoveryFile() }
}

export function stopAgentServer(): void {
  if (!server) return
  const s = server
  server = null
  port = 0
  token = ''
  removeDiscovery()
  for (const [, p] of pending) p.resolve({ ok: false, error: 'Agent bridge stopped' })
  pending.clear()
  try {
    s.close()
  } catch {
    /* ignore */
  }
}

/** IPC surface used by the renderer (Preferences toggle) and app lifecycle. */
export function registerAgentIpc(): void {
  ipcMain.handle('agent:set-enabled', async (_e, enabled: boolean) => {
    try {
      if (enabled) {
        const { port: p, file } = await startAgentServer()
        return { ok: true, port: p, file }
      }
      // In force mode the e2e/dev server stays up regardless of the stored
      // preference (the renderer syncs it on every boot).
      if (isAgentForced()) {
        return { ok: true, running: isAgentServerRunning(), forced: true }
      }
      stopAgentServer()
      return { ok: true, running: false }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('agent:status', async () => ({
    ok: true,
    running: isAgentServerRunning(),
    port,
    file: isAgentServerRunning() ? discoveryFile() : null,
  }))
}

/** CTT_AGENT_FORCE=1 → start at launch regardless of the Preferences opt-in
 *  (dev / e2e only; documented in the work log). While forced, the renderer's
 *  boot-time `agent:set-enabled(false)` sync must NOT tear the server down. */
export function isAgentForced(): boolean {
  return process.env.CTT_AGENT_FORCE === '1'
}

export function maybeForceStartAgentServer(): void {
  if (isAgentForced()) {
    void startAgentServer().catch((err) => {
      console.error('[agent] forced start failed:', err)
    })
  }
}
