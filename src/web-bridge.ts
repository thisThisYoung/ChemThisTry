/**
 * Web bridge — a drop-in stand-in for Electron's `window.electron.ipcRenderer`.
 *
 * The renderer never imports `electron` directly; it only ever calls
 * `window.electron.ipcRenderer.{send,invoke,on}`. In the desktop app those go
 * to the main process; in the browser this module supplies a byte-compatible
 * implementation so the SAME renderer code runs unchanged on the web.
 *
 * Channel routing summary (see docs/DEPLOY.md for the full map):
 *   • chem:ping                → probe backend /api/health for capabilities
 *   • molecule:optimize3d      → POST /api/optimize3d   (RDKit 3D embed+MMFF)
 *   • chem:molToSvg            → POST /api/molToSvg     (RDKit 2D depiction)
 *   • molecule:exportStruct    → POST /api/exportStruct (ASE structure write)
 *   • chem:fit                 → POST /api/fit          (scipy curve_fit)
 *   • chem:convertVector       → POST /api/convertVector(cairosvg EPS/PDF/PNG)
 *   • project:save/load/...    → browser localStorage (IndexedDB-ready)
 *   • export:saveFile          → browser download
 *   • molecule:openFile / plugin:openFile → <input type=file> picker
 *   • menu:action / app:* / theme:changed → in-browser event bus + shortcuts
 *
 * All chemistry/science work is delegated to the FastAPI backend (server/),
 * which reuses the exact same RDKit / cairosvg / scipy / ASE code paths as the
 * desktop sidecar. The frontend is therefore feature-complete on the web, with
 * graceful degradation when the backend is unreachable.
 */

type Listener = (...args: unknown[]) => void

// Runtime-configurable backend base URL. Precedence (high → low):
//   1. localStorage('ctt-api-base') — set via the in-app Settings panel, lets a
//      device (e.g. a HarmonyOS tablet) point at a user-deployed FastAPI backend
//      without a rebuild.
//   2. import.meta.env.VITE_API_BASE — baked at build time (same for all users
//      of a given build).
// On the desktop app the backend lives in the Python sidecar, so this stays
// empty and the bridge is never used for chemistry calls.
const API_BASE_ENV: string =
  (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/+$/, '') ?? ''

const LS_API_BASE_KEY = 'ctt-api-base'
let runtimeApiBase: string | null = null

/** Resolve the effective backend base URL, accounting for runtime overrides. */
export function resolveApiBase(): string {
  if (runtimeApiBase === null) {
    try {
      const stored = localStorage.getItem(LS_API_BASE_KEY)
      runtimeApiBase = stored ? stored.replace(/\/+$/, '') : ''
    } catch {
      runtimeApiBase = ''
    }
  }
  return runtimeApiBase || API_BASE_ENV || ''
}

/** Override the backend base URL at runtime (empty string → revert to build default). */
export function setApiBase(base: string): void {
  const cleaned = base.trim().replace(/\/+$/, '')
  runtimeApiBase = cleaned
  try {
    if (cleaned) localStorage.setItem(LS_API_BASE_KEY, cleaned)
    else localStorage.removeItem(LS_API_BASE_KEY)
  } catch {
    /* storage unavailable — keep the in-memory override regardless */
  }
}

// ── Internal event bus (implements on/send for the web) ──────────────────────
const listeners = new Map<string, Set<Listener>>()

function emit(channel: string, args: unknown[]): void {
  const set = listeners.get(channel)
  if (!set) return
  for (const l of [...set]) {
    try {
      l(...args)
    } catch (err) {
      console.error(`[web-bridge] listener error on "${channel}"`, err)
    }
  }
}

function on(channel: string, listener: Listener): () => void {
  if (!listeners.has(channel)) listeners.set(channel, new Set())
  listeners.get(channel)!.add(listener)
  return () => {
    listeners.get(channel)?.delete(listener)
  }
}

// Tracks the latest "has unsaved changes" decision from the renderer's
// before-close handler, used by the browser beforeunload guard below.
let confirmCloseHasUnsaved = false

function send(channel: string, ...args: unknown[]): void {
  // In Electron `send` targets the main process. On the web there is no main
  // process, so most sends are no-ops — except the one meaningful round-trip:
  // the renderer computes unsaved state and reports it back via
  // 'app:confirm-close', which we capture to drive the unload prompt.
  if (channel === 'app:confirm-close') {
    confirmCloseHasUnsaved = !!args[0]
    return
  }
  emit(channel, args)
}

// ── Backend HTTP helpers ─────────────────────────────────────────────────────
async function apiPost<T = unknown>(path: string, body: unknown, timeoutMs = 30000): Promise<T> {
  const base = resolveApiBase()
  if (!base) {
    throw new Error(
      'No backend service configured. Open Settings → General → Backend service URL and point it at your FastAPI server (server/) to enable 3D structure export, 3D optimization, SVG structure rendering and vector conversion.',
    )
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    if (!res.ok) throw new Error(`Backend ${path} → HTTP ${res.status}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(timer)
  }
}

async function apiGet<T = unknown>(path: string, timeoutMs = 4000): Promise<T> {
  const base = resolveApiBase()
  if (!base) {
    throw new Error(
      'No backend service configured. Open Settings → General → Backend service URL and point it at your FastAPI server (server/) to enable backend-dependent features.',
    )
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(base + path, { signal: ctrl.signal })
    if (!res.ok) throw new Error(`Backend ${path} → HTTP ${res.status}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(timer)
  }
}

// ── localStorage-backed project store (replaces SQLite on the web) ───────────
const PROJECTS_PREFIX = 'chemthis.project:'
const RECENT_KEY = 'chemthis.recentProjects'
const RECENT_MAX = 50

interface RecentEntry {
  name: string
  path: string
  time: number
}
interface ApiError {
  ok: false
  error: string
}

function readRecent(): RecentEntry[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') as RecentEntry[]
  } catch {
    return []
  }
}

function pushRecent(name: string, path: string): void {
  const all = readRecent().filter((r) => r.path !== path)
  all.unshift({ name, path, time: Date.now() })
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(all.slice(0, RECENT_MAX)))
  } catch {
    /* storage full / disabled — non-fatal */
  }
}

function saveProjectWeb(data: Record<string, unknown>): string {
  const name = (typeof data.projectName === 'string' && data.projectName) || 'Untitled'
  const key = `${PROJECTS_PREFIX}${Date.now()}`
  try {
    localStorage.setItem(key, JSON.stringify(data))
    pushRecent(name, key)
  } catch (err) {
    throw new Error('Web project save failed (localStorage unavailable or full): ' + String(err))
  }
  return key
}

function loadProjectWeb(): { path: string; data: unknown } | { path: string; error: string } | null {
  const first = readRecent()[0]
  if (!first) return null
  return loadProjectPathWeb(first.path)
}

function loadProjectPathWeb(filePath: string): { path: string; data: unknown } | { path: string; error: string } {
  try {
    const raw = localStorage.getItem(filePath)
    if (!raw) return { path: filePath, error: 'Project not found in this browser' }
    return { path: filePath, data: JSON.parse(raw) }
  } catch (err) {
    return { path: filePath, error: String(err) }
  }
}

function listProjectsWeb(): { items: { name: string; path: string; isDir: boolean; mtime?: number }[] } {
  const items: { name: string; path: string; isDir: boolean; mtime?: number }[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (!k || !k.startsWith(PROJECTS_PREFIX)) continue
    try {
      const data = JSON.parse(localStorage.getItem(k) || '{}')
      const mtime = Number(k.slice(PROJECTS_PREFIX.length)) || 0
      items.push({ name: (data.projectName as string) || 'Untitled', path: k, isDir: false, mtime })
    } catch {
      /* skip unreadable entry */
    }
  }
  items.sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0))
  return { items }
}

function deleteProjectWeb(filePath: string): { ok: boolean } {
  localStorage.removeItem(filePath)
  const all = readRecent().filter((r) => r.path !== filePath)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(all))
  } catch {
    /* ignore */
  }
  return { ok: true }
}

// ── Browser file download / open helpers ─────────────────────────────────────
function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

// UTF-8 safe encode — the inverse of base64ToBytes, used to forward the
// `{ defaultName, content }` shape (used by the desktop sidecar) to saveFileWeb,
// which expects base64.
function contentToBase64(content: string): string {
  const bytes = new TextEncoder().encode(content)
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

async function saveFileWeb(payload: { defaultName: string; base64: string }): Promise<string | null> {
  // On HarmonyOS the web build runs inside ArkWeb, which does NOT perform the
  // usual browser download of a Blob URL — the file simply never lands on disk.
  // When running inside the HarmonyOS app, Index.ets injects a native bridge as
  // `window.cttNative` (via javaScriptProxy) that shows a system Document picker
  // and writes the bytes to a user-chosen, visible location. Use it whenever it
  // is present.
  const native = (window as unknown as {
    cttNative?: { saveFile?: (p: { defaultName: string; base64: string }) => Promise<string | null> }
  }).cttNative
  if (native?.saveFile) {
    try {
      const savedPath = await native.saveFile(payload)
      if (savedPath) return savedPath
      // User cancelled the picker, or the bridge failed without throwing — fall
      // through to the browser download below so the export is not silently lost.
    } catch (err) {
      console.error('[web-bridge] native saveFile failed, falling back to download', err)
    }
  }
  // Browser / Electron-without-native fallback: standard Blob download.
  try {
    const bytes = base64ToBytes(payload.base64)
    const blob = new Blob([bytes as BlobPart])
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = payload.defaultName || 'figure'
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return payload.defaultName || 'figure'
  } catch (err) {
    console.error('[web-bridge] saveFile failed', err)
    return null
  }
}

function pickTextFile(accept: string): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.onchange = () => {
      const file = input.files?.[0]
      if (!file) {
        resolve(null)
        return
      }
      const reader = new FileReader()
      reader.onload = () => resolve({ name: file.name, text: String(reader.result ?? '') })
      reader.onerror = () => resolve(null)
      reader.readAsText(file)
    }
    input.click()
  })
}

function detectStructureFormat(name: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith('.cif')) return 'cif'
  if (lower.endsWith('.xyz')) return 'xyz'
  if (lower.endsWith('.mol') || lower.endsWith('.mol2')) return 'mol'
  if (lower.endsWith('.sdf')) return 'sdf'
  if (lower.endsWith('.pqr')) return 'pqr'
  if (lower.endsWith('.mlcl')) return 'mlcl'
  if (lower.endsWith('.vasp') || lower.endsWith('.poscar') || lower.endsWith('.contcar') || lower.endsWith('.vesta'))
    return 'poscar'
  return 'pdb'
}

// ── The single invoke dispatcher ─────────────────────────────────────────────
async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  switch (channel) {
    case 'chem:ping': {
      try {
        const h = await apiGet<{
          ok: boolean
          python?: string
          rdkit?: boolean
          cairosvg?: boolean
          scipy?: boolean
          ase?: boolean
        }>('/api/health')
        return {
          ok: true,
          python: h.python ?? 'backend',
          rdkit: !!h.rdkit,
          cairosvg: !!h.cairosvg,
          scipy: !!h.scipy,
          ase: !!h.ase,
        }
      } catch {
        // Backend unreachable: report no capabilities so the UI degrades
        // gracefully (e.g. EPS export disabled) instead of throwing.
        return { ok: false, python: false, rdkit: false, cairosvg: false, scipy: false, ase: false, error: 'backend unreachable' }
      }
    }

    case 'molecule:optimize3d': {
      const molfile = String(args[0] ?? '')
      if (!molfile.trim()) return { ok: false, error: 'empty molfile' } as ApiError
      return apiPost<{ ok: true; sdf: string; xyz: string } | ApiError>('/api/optimize3d', { molfile })
    }

    case 'chem:molToSvg': {
      const { molfile, size } = (args[0] ?? {}) as { molfile: string; size?: number }
      return apiPost<{ ok: true; svg: string } | ApiError>('/api/molToSvg', {
        molfile,
        size: size ?? 400,
      })
    }

    case 'molecule:exportStruct': {
      const payload = args[0] as Record<string, unknown>
      return apiPost<{ ok: true; text: string } | ApiError>('/api/exportStruct', payload)
    }

    case 'chem:fit': {
      const payload = args[0]
      // Backend returns the FitResult object directly (not the sidecar's
      // {ok,data:jsonString} envelope), matching what the renderer expects.
      return apiPost<Record<string, unknown>>('/api/fit', payload)
    }

    case 'chem:convertVector': {
      const { svg, format, dpi } = (args[0] ?? {}) as { svg: string; format: string; dpi?: number }
      return apiPost<{ ok: true; base64: string } | ApiError>('/api/convertVector', {
        svg,
        format,
        dpi: dpi ?? 300,
      })
    }

    case 'project:save':
      return saveProjectWeb(args[0] as Record<string, unknown>)

    case 'project:load':
      return loadProjectWeb()

    case 'project:load-path':
      return loadProjectPathWeb(String(args[0]))

    case 'project:list-files':
      return listProjectsWeb()

    case 'project:choose-dir':
      return null

    case 'project:delete-file':
      return deleteProjectWeb(String(args[0]))

    case 'export:saveFile':
      return saveFileWeb(args[0] as { defaultName: string; base64: string })

    case 'molecule:saveFile': {
      // Desktop sends { defaultName, content }; reuse the same web save path
      // (HarmonyOS native Document picker when present, otherwise Blob download).
      const { defaultName, content } = (args[0] ?? {}) as { defaultName?: string; content?: string }
      return saveFileWeb({
        defaultName: defaultName ?? 'molecule',
        base64: contentToBase64(content ?? ''),
      })
    }

    case 'molecule:openFile': {
      const r = await pickTextFile('.mlcl,.cif,.pdb,.xyz,.mol,.mol2,.sdf,.vesta,.vasp,.poscar,.contcar')
      if (!r) return null
      return { path: r.name, text: r.text, format: detectStructureFormat(r.name) }
    }

    case 'plugin:openFile': {
      const r = await pickTextFile('.js,.mjs')
      if (!r) return null
      return { path: r.name, text: r.text }
    }

    case 'plugin:readFile':
      // Web build does not persist plugin files by path; signal "not found"
      // so the plugin loader skips re-installing gracefully.
      return null

    default:
      // Anything we don't explicitly support is a genuine gap (e.g. native
      // file browser dialogs). Report it clearly rather than silently failing.
      console.warn(`[web-bridge] unsupported channel: ${channel}`)
      throw new Error(
        `The '${channel}' operation is not supported in the web version. Use the desktop app for full native features.`,
      )
  }
}

// ── Browser lifecycle + shortcut parity ──────────────────────────────────────
function setupLifecycleAndShortcuts(): void {
  // Mirror the Electron unsaved-changes guard: when the user tries to leave the
  // page, fire the renderer's 'app:before-close' listener (which computes
  // hasUnsaved and calls send('app:confirm-close', hasUnsaved) synchronously),
  // then prompt if anything is unsaved.
  window.addEventListener('beforeunload', (e) => {
    confirmCloseHasUnsaved = false
    emit('app:before-close', [])
    if (confirmCloseHasUnsaved) {
      e.preventDefault()
      e.returnValue = ''
    }
  })

  // Restore the native-menu accelerators that Electron provides for free:
  // Ctrl/Cmd+S = save, Ctrl/Cmd+Shift+S = save as, Ctrl/Cmd+O = open. These
  // dispatch the same 'menu:action' events the desktop menu sends, so the
  // existing installMenuBridge handler does the right thing. Undo/redo and
  // close-tab remain handled by the renderer's own keydown routing.
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey
    if (!mod) return
    const key = e.key.toLowerCase()
    let action: string | null = null
    if (key === 's') action = e.shiftKey ? 'saveAs' : 'save'
    else if (key === 'o') action = 'open'
    else if (key === 'i') action = 'import-file'
    if (action) {
      e.preventDefault()
      emit('menu:action', [action])
    }
  })
}

/** Install the web bridge. No-op if a real Electron runtime is already present. */
export function installWebBridge(): void {
  const w = window as unknown as { electron?: unknown }
  if (w.electron) return // desktop preload already provides the real bridge

  ;(window as unknown as { electron: { ipcRenderer: { send: typeof send; invoke: typeof invoke; on: typeof on } } }).electron = {
    ipcRenderer: { send, invoke, on },
  }

  // Some libraries probe `process`/`global` at module-eval time. Electron's
  // preload fakes these; mirror the minimal shape so browser loads match.
  const gw = window as unknown as { process?: { versions: Record<string, string>; platform: string } }
  if (!gw.process) gw.process = { versions: {}, platform: 'browser' }

  setupLifecycleAndShortcuts()
  // Marker used by the PWA bootstrap to detect the web (browser) runtime.
  // The Electron desktop build provides `window.electron` via its preload too,
  // so we cannot rely on that alone to distinguish the two — this explicit flag
  // lets initPwa() enable the manifest + service worker only on the web.
  ;(window as unknown as { __CTT_IS_WEB__?: boolean }).__CTT_IS_WEB__ = true
  console.info('[ChemThisTry] web bridge installed (Electron runtime absent).')
}
