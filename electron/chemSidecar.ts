/**
 * RDKit chemistry sidecar manager (Electron main process).
 *
 * Spawns the Python helper `chem_sidecar.py` as a long-lived child process and
 * talks to it over a newline-delimited JSON line protocol on stdin/stdout:
 *
 *   request : {"id": "<str>", "molfile": "<V2000 molfile>"}
 *   response: {"id": "<str>", "ok": true,  "sdf": "...", "xyz": "..."}
 *           or {"id": "<str>", "ok": false, "error": "<msg>"}
 *
 * The Python side uses the FULL native RDKit (EmbedMolecule + MMFF/UFF), which
 * the in-browser RDKit.js MinimalLib cannot do. See electron/chem_sidecar.py.
 */
import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { app } from 'electron'
import type { FitResult } from '../src/types'

export interface OptimizeResult {
  sdf: string
  xyz: string
}

export interface SidecarCaps {
  ok: boolean
  python?: string
  rdkit?: boolean
  cairosvg?: boolean
  scipy?: boolean
  pydfig?: boolean
  error?: string
}

/** Raw JSON message from the sidecar (fields depend on the command). */
interface SidecarMessage {
  id: string
  ok: boolean
  error?: string | null
  sdf?: string
  xyz?: string
  data?: string
  svg?: string
  text?: string
  python?: string
  rdkit?: boolean
  cairosvg?: boolean
  scipy?: boolean
  pydfig?: boolean
  payload?: Record<string, unknown> | null
  points?: Array<Record<string, unknown>>
  errors?: string[]
  warnings?: string[]
}

let proc: ChildProcessWithoutNullStreams | null = null
let procPromise: Promise<ChildProcessWithoutNullStreams> | null = null
const pending = new Map<
  string,
  { resolve: (r: SidecarMessage) => void; reject: (e: Error) => void }
>()
let seq = 0
let lastStderr = ''

/**
 * Resolve the Python interpreter to use for the sidecar.
 *
 * In dev, Electron's `process.resourcesPath` points at the Electron *dist*
 * directory, where NO bundled python exists — so we must NOT blindly return
 * that path (it would ENOENT). Instead we try, in order, the first candidate
 * that actually resolves to a runnable executable:
 *   1. $CHEMTHIS_PYTHON        — explicit override for dev / custom venvs
 *   2. the local sidecar venv where this project installs rdkit
 *   3. a python bundled inside the packaged app's resources (only if present)
 *   4. a system python resolved from the OS PATH as a last resort
 *
 * NOTE: the interpreter name differs by platform. On Windows the command is
 * `python` (or the `py` launcher); `python3` is NOT on PATH by default and a
 * venv's executable lives at `Scripts\python.exe`, not `bin/python3`. A bare
 * `spawn('python')` on Windows fails with ENOENT / exit 9009 when the command
 * is a `.bat`/`.cmd` shim, an App Execution Alias, or simply absent from PATH.
 * We therefore resolve candidates to real executables (see `which`) and, on
 * Windows, always launch through `cmd.exe` (see `start`).
 */
function isBareCommand(c: string): boolean {
  // A candidate with no directory separator is resolved via the OS PATH
  // (e.g. `python`, `py`, `python3`) and cannot be checked with existsSync.
  return !c.includes('/') && !c.includes('\\')
}

/**
 * Resolve a candidate to a runnable executable.
 *  - Full paths: return as-is when they exist on disk.
 *  - Bare commands: search the system PATH. On Windows we prefer a real `.exe`
 *    because `CreateProcess` cannot launch `.bat`/`.cmd` shims directly (that
 *    is what produced the original ENOENT / 9009 on Windows).
 * Returns null when nothing runnable is found.
 */
function which(candidate: string): string | null {
  if (!isBareCommand(candidate)) {
    return existsSync(candidate) ? candidate : null
  }
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('where.exe', [candidate], {
        encoding: 'utf8',
        windowsHide: true,
      })
      const hits = out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
      // Prefer a genuine .exe; fall back to whatever `where` reported.
      const exe = hits.find((h) => h.toLowerCase().endsWith('.exe')) ?? hits[0]
      return exe ?? null
    }
    const out = execFileSync('sh', ['-c', `command -v ${JSON.stringify(candidate)}`], {
      encoding: 'utf8',
      windowsHide: true,
    })
    const hit = out.split(/\r?\n/)[0]?.trim()
    return hit || null
  } catch {
    return null
  }
}

function pythonExecutable(): string {
  const isWin = process.platform === 'win32'
  const candidates: string[] = []
  if (process.env.CHEMTHIS_PYTHON) candidates.push(process.env.CHEMTHIS_PYTHON)

  const venvRel = isWin
    ? join('.chemthistry', 'python', 'envs', 'rdkit_sidecar', 'Scripts', 'python.exe')
    : join('.chemthistry', 'python', 'envs', 'rdkit_sidecar', 'bin', 'python3')
  candidates.push(join(homedir(), venvRel))

  if (process.resourcesPath) {
    candidates.push(
      isWin
        ? join(process.resourcesPath, 'python', 'python.exe')
        : join(process.resourcesPath, 'python', 'bin', 'python3'),
    )
  }

  // System fallback, in priority order for the platform.
  if (isWin) {
    candidates.push('py') // Python launcher — present if Python was ever installed
    candidates.push('python') // standard python.org / Microsoft Store install
    candidates.push('python3') // only if the user added it to PATH manually
  } else {
    candidates.push('python3')
    // Some distros (e.g. Arch) only expose Python 3 as `python`, not `python3`.
    candidates.push('python')
  }

  for (const c of candidates) {
    const resolved = which(c)
    if (resolved) return resolved
  }
  // Nothing resolvable on disk: return a best-effort PATH command so the spawn
  // error (if it ultimately fails) is at least meaningful to the user.
  return isWin ? 'python' : 'python3'
}

/** Wrap a path/command in double quotes so cmd.exe treats it as a single arg. */
function quoteCmd(s: string): string {
  return `"${s}"`
}

/**
 * Absolute path to the sidecar script. Order matters:
 *   1. next to the built main process (out/main/chem_sidecar.py in dev/preview)
 *   2. the packaged extraResource copy (resources/chem_sidecar.py) — required
 *      in production because a .py living inside app.asar cannot be spawned by
 *      an external Python interpreter; electron-builder copies it out via the
 *      `extraResources` entry in electron-builder.js.
 *   3. the raw source under <app root>/electron/ (dev fallback)
 */
function scriptPath(): string {
  // In production, never look inside app.asar — Python cannot read asar
  // archives. Always use the extraResource copy in Resources/.
  if (app.isPackaged) {
    const res = join(process.resourcesPath!, 'chem_sidecar.py')
    if (existsSync(res)) return res
    throw new Error(`Sidecar not found at ${res}`)
  }
  const here = join(__dirname, 'chem_sidecar.py')
  if (existsSync(here)) return here
  if (process.resourcesPath) {
    const res = join(process.resourcesPath, 'chem_sidecar.py')
    if (existsSync(res)) return res
  }
  return join(app.getAppPath(), 'electron', 'chem_sidecar.py')
}

function start(): Promise<ChildProcessWithoutNullStreams> {
  if (proc && !proc.killed) return Promise.resolve(proc)
  if (procPromise) return procPromise

  procPromise = new Promise((resolve, reject) => {
    let p: ChildProcessWithoutNullStreams

    // cairosvg (used for EPS/PDF/PNG/TIFF export) needs libcairo at runtime.
    // On macOS the homebrew cairo dylib is not on the default dyld search path,
    // so we extend DYLD_LIBRARY_PATH; on Linux we extend LD_LIBRARY_PATH. This
    // is the minimal, proven fix that lets the spawned Python find libcairo.
    const sidecarEnv = { ...process.env }
    if (process.platform === 'darwin') {
      const dirs = ['/opt/homebrew/lib', '/usr/local/lib', '/usr/lib']
      sidecarEnv.DYLD_LIBRARY_PATH = [
        ...new Set([
          ...(sidecarEnv.DYLD_LIBRARY_PATH ? sidecarEnv.DYLD_LIBRARY_PATH.split(':') : []),
          ...dirs,
        ]),
      ].join(':')
    } else {
      const dirs = ['/usr/lib', '/usr/local/lib', '/opt/homebrew/lib']
      sidecarEnv.LD_LIBRARY_PATH = [
        ...new Set([
          ...(sidecarEnv.LD_LIBRARY_PATH ? sidecarEnv.LD_LIBRARY_PATH.split(':') : []),
          ...dirs,
        ]),
      ].join(':')
    }

    try {
      const exe = pythonExecutable()
      const script = scriptPath()
      if (process.platform === 'win32') {
        // Always launch through cmd.exe on Windows. CreateProcess cannot run
        // `.bat`/`.cmd` shims, App Execution Aliases, or bare PATH commands
        // reliably, and a direct `spawn('python')` fails with ENOENT / 9009.
        // Quoting exe + script keeps paths containing spaces safe.
        const cmd = `${quoteCmd(exe)} ${quoteCmd(script)}`
        p = spawn(cmd, [], {
          stdio: ['pipe', 'pipe', 'pipe'],
          env: sidecarEnv,
          windowsHide: true,
          shell: true,
        })
      } else {
        p = spawn(exe, [script], {
          stdio: ['pipe', 'pipe', 'pipe'],
          env: sidecarEnv,
          windowsHide: true,
        })
      }
    } catch (e) {
      procPromise = null
      reject(e as Error)
      return
    }
    lastStderr = ''

    p.on('error', (err) => {
      procPromise = null
      proc = null
      reject(err)
    })

    p.on('exit', (code) => {
      proc = null
      procPromise = null
      const msg = lastStderr
        ? `RDKit sidecar exited abnormally (code ${code}): ${lastStderr.slice(-600)}`
        : `RDKit sidecar exited (code ${code})`
      for (const [, pr] of pending) pr.reject(new Error(msg))
      pending.clear()
    })

    let buf = ''
    p.stdout!.on('data', (chunk: Buffer) => {
      buf += chunk.toString()
      let idx: number
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx)
        buf = buf.slice(idx + 1)
        if (!line.trim()) continue
        try {
          const msg = JSON.parse(line) as SidecarMessage
          const pr = pending.get(msg.id)
          if (!pr) continue
          pending.delete(msg.id)
          if (msg.ok) pr.resolve(msg)
          else pr.reject(new Error(msg.error || 'sidecar request failed'))
        } catch {
          // ignore malformed/non-JSON output lines
        }
      }
    })

    p.stderr!.on('data', (chunk: Buffer) => {
      lastStderr += chunk.toString()
    })

    p.on('spawn', () => {
      proc = p
      resolve(p)
    })
  })
  return procPromise
}

/**
 * Send one request to the sidecar and await its (JSON) response. Handles
 * spawn, id correlation and a per-request timeout. Throws if the sidecar
 * cannot start (Python/deps missing) or does not answer in time.
 */
async function request(
  payload: Record<string, unknown>,
  timeoutMs = 30000
): Promise<SidecarMessage> {
  const p = await start()
  const id = `r${seq++}`
  return new Promise<SidecarMessage>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`Python sidecar response timed out (${Math.round(timeoutMs / 1000)}s)`))
    }, timeoutMs)
    pending.set(id, {
      resolve: (r) => {
        clearTimeout(timer)
        resolve(r)
      },
      reject: (e) => {
        clearTimeout(timer)
        reject(e)
      },
    })
    if (!p.stdin || p.killed) {
      pending.delete(id)
      clearTimeout(timer)
      reject(new Error('Python sidecar is not running'))
      return
    }
    p.stdin.write(JSON.stringify({ id, ...payload }) + '\n')
  })
}

/**
 * Send a MOL file to the sidecar and await a minimized 3D structure.
 * Throws if the sidecar cannot start (Python/rdkit missing) or times out.
 */
export async function optimize3d(molfile: string): Promise<OptimizeResult> {
  const msg = await request({ cmd: 'optimize', molfile })
  return { sdf: msg.sdf ?? '', xyz: msg.xyz ?? '' }
}

/**
 * Convert an SVG string to pdf/eps/png via the sidecar (cairosvg). Returns the
 * result as base64. Throws with a friendly message if cairosvg is unavailable.
 */
export async function convertVector(
  svg: string,
  format: 'pdf' | 'eps' | 'png' | 'tiff',
  dpi = 300
): Promise<string> {
  const msg = await request({ cmd: 'convert', svg, format, dpi }, 45000)
  if (!msg.data) throw new Error('Vector conversion returned no data')
  return msg.data
}

/**
 * Depict a 2D MOL structure as an SVG string via the sidecar (native RDKit).
 * Used by the Canvas linkage feature to redraw a linked Sketcher figure when
 * its source structure changes. Returns the raw SVG markup (not base64).
 */
export async function molToSvg(molfile: string, size = 400): Promise<string> {
  const msg = await request({ cmd: 'molToSvg', molfile, size }, 30000)
  if (!msg.svg) throw new Error('Structure depiction returned no data')
  return msg.svg
}

/**
 * Fit a nonlinear model to (x, y) data via the sidecar (scipy curve_fit).
 * Returns the fitted parameters, their errors, R², and a dense (x, y) curve.
 * Throws a friendly error if scipy is unavailable or the fit fails.
 */
export async function fitCurve(payload: {
  x: number[]
  y: number[]
  model: string
  p0?: number[]
  custom?: string
  name?: string
  fix?: Record<string, number>
  bounds?: Record<string, [number, number]>
}): Promise<FitResult> {
  const msg = await request(
    { cmd: 'fit', ...payload },
    30000
  )
  if (!msg.data) throw new Error('Curve fitting returned no data')
  return JSON.parse(msg.data) as FitResult
}

/**
 * Write an atomic structure to a text format using the Python sidecar's ASE
 * backend. `atoms` is a flat list of [element, x, y, z] (Cartesian Å); `cell`
 * is the 6-parameter unit cell (a, b, c, α, β, γ) or null; `pbc` a 3-tuple of
 * booleans. Returns the formatted structure text (PDB / CIF / XYZ / extXYZ /
 * POSCAR / GEN / CFG, …). Throws a friendly error if ASE is unavailable.
 */
export async function exportStruct(payload: {
  format: string
  atoms: [string, number, number, number][]
  cell?: number[] | null
  pbc?: boolean[]
}): Promise<string> {
  const msg = await request({ cmd: 'exportStruct', ...payload }, 30000)
  if (msg.text == null) throw new Error('Structure export returned no data')
  return msg.text
}

/**
 * Embed a dFIG payload into SVG text or PNG/PDF base64 via pydfig.
 * `body` is the figure payload (figure_type, curves, axes, caption, provenance).
 */
export async function embedDfig(
  body: Record<string, unknown> & { carrier: 'svg' | 'png' | 'pdf'; svg?: string; data?: string }
): Promise<{ svg?: string; data?: string }> {
  const msg = await request({ cmd: 'embedDfig', ...body }, 30000)
  if (body.carrier === 'svg') {
    if (!msg.svg) throw new Error('dFIG embed returned no SVG')
    return { svg: msg.svg }
  }
  if (!msg.data) throw new Error('dFIG embed returned no data')
  return { data: msg.data }
}

/** Read a dFIG payload embedded in a figure file (SVG / PNG / PDF / .dfigz). */
export async function decodeDfig(body: { data: string; name: string }): Promise<{
  payload: Record<string, unknown> | null
  points: Array<Record<string, unknown>>
  errors: string[]
  warnings: string[]
}> {
  const msg = await request({ cmd: 'decodeDfig', ...body }, 30000)
  return {
    payload: (msg.payload as Record<string, unknown> | null) ?? null,
    points: (msg.points as Array<Record<string, unknown>>) ?? [],
    errors: (msg.errors as string[]) ?? [],
    warnings: (msg.warnings as string[]) ?? [],
  }
}

/** Probe the sidecar for available capabilities (rdkit / cairosvg / scipy / pydfig / python). */
export async function pingSidecar(): Promise<SidecarCaps> {
  try {
    const msg = await request({ cmd: 'ping' }, 8000)
    return {
      ok: true,
      python: msg.python,
      rdkit: !!msg.rdkit,
      cairosvg: !!msg.cairosvg,
      scipy: !!msg.scipy,
      pydfig: !!msg.pydfig,
    }
  } catch (err) {
    return { ok: false, error: (err as Error)?.message ?? String(err) }
  }
}
