/**
 * Shared Pyodide singleton — the ONE Python runtime for the whole renderer.
 *
 * The Console panel terminal and the external Agent bridge (`run_python`)
 * both execute code here, so the ~200 MB interpreter + scientific stack is
 * loaded at most once per session. All execution is serialised by callers
 * (the agent server queues requests; the terminal is user-driven).
 *
 * Boot sequence (identical to the original ConsolePanel loader):
 *   1. bundled local copy via the privileged `cttpy://` protocol (offline)
 *   2. CDN mirrors fallback (fastly → gcore → jsdelivr)
 * Then: numpy / scipy / pandas / matplotlib preload + the `graph()` helper
 * bootstrap that pushes DataFrames straight into a GraphViewer.
 */

// Chart types accepted by a GraphViewer binding/plotConfig.
export const VALID_CHART_TYPES = [
  'scatter', 'line', 'scatter-line', 'step', 'bar', 'stacked-bar', 'grouped-bar',
  'area', 'stacked-area', 'histogram', 'errorbar', 'scatter3d', 'surface', 'box',
  'heatmap', 'pie', 'funnel', 'bubble', 'bar-cat',
]

export const PY_BOOTSTRAP = `
import js, json

def graph(df=None, *args, title='', xlabel='', ylabel='', kind='line', x=None, **kwargs):
    """Send data to ChemThisTry's GraphViewer and open a chart.

    graph(y)                 index vs y
    graph(x, y)              x vs y
    graph(x, y1, y2, ...)    x vs several y-series
    graph(df)                all numeric columns vs row index
    graph(df, x='col')       named column as x, others as y
    """
    def to_list(a):
        try:
            return list(a.tolist())
        except Exception:
            return list(a)

    columns = []
    xcol = None
    ycols = []

    if df is not None:
        import pandas as pd
        if not isinstance(df, pd.DataFrame):
            raise TypeError('df= must be a pandas DataFrame')
        cols = list(df.columns)
        xname = x if (x is not None and isinstance(x, str)) else None
        if xname is not None:
            columns.append({'name': xname, 'type': 'number', 'values': to_list(df[xname])})
            ycols = [str(c) for c in cols if c != xname]
            for c in cols:
                if c != xname:
                    columns.append({'name': str(c), 'type': 'number', 'values': to_list(df[c])})
        else:
            columns.append({'name': 'index', 'type': 'number', 'values': list(range(len(df)))})
            ycols = [str(c) for c in cols]
            for c in cols:
                columns.append({'name': str(c), 'type': 'number', 'values': to_list(df[c])})
        xcol = xname if xname is not None else 'index'
    else:
        if len(args) == 0:
            raise ValueError('graph() needs at least one array, or pass df=')
        arrs = [to_list(a) for a in args]
        if len(args) == 1:
            columns.append({'name': 'index', 'type': 'number', 'values': list(range(len(arrs[0])))})
            columns.append({'name': 'Y', 'type': 'number', 'values': arrs[0]})
            xcol = 'index'
            ycols = ['Y']
        else:
            columns.append({'name': 'X', 'type': 'number', 'values': arrs[0]})
            xcol = 'X'
            for i, a in enumerate(arrs[1:], start=1):
                columns.append({'name': 'Y%d' % i, 'type': 'number', 'values': a})
                ycols.append('Y%d' % i)

    payload = {
        'name': 'Python Graph',
        'columns': columns,
        'xCol': xcol,
        'yCols': ycols,
        'chartType': kind,
        'title': title,
        'xLabel': xlabel,
        'yLabel': ylabel,
    }
    js.window.__cttPushDataset(json.dumps(payload))

ctt_graph = graph
`

import { useProjectStore } from '../store/projectStore'
import { useWorkspaceStore } from '../store/workspaceStore'

type Pyodide = {
  globals: { set: (k: string, v: unknown) => void }
  setStdout: (opts: { batched: (msg: string) => void }) => void
  setStderr?: (opts: { batched: (msg: string) => void }) => void
  runPythonAsync: (code: string) => Promise<unknown>
  loadPackage: (names: string[]) => Promise<void>
}

/** Minimal shape callers hold on to (e.g. the Console panel UI). */
export type PyodideLike = Pyodide

type LogFn = (msg: string) => void

let pyodide: Pyodide | null = null
let bootPromise: Promise<Pyodide> | null = null

/** Resolve once the interpreter + scientific stack + graph() bootstrap are up.
 *  Concurrent callers share the single in-flight boot. */
export function ensurePyodide(onLog?: LogFn): Promise<Pyodide> {
  if (pyodide) return Promise.resolve(pyodide)
  if (!bootPromise) bootPromise = boot(onLog)
  return bootPromise
}

/** The live instance, or null while booting / failed. */
export function getPyodideIfReady(): Pyodide | null {
  return pyodide
}

function loadLoaderScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = src
    s.onload = () => resolve()
    s.onerror = () => reject(new Error('load failed'))
    document.head.appendChild(s)
  })
}

async function boot(onLog?: LogFn): Promise<Pyodide> {
  const log = (m: string) => onLog?.(m)
  log('[Python] Loading Pyodide (local, offline)…')
  const LOCAL_PY = 'cttpy://app/'
  let indexURL = ''
  let loadPy = (window as unknown as { loadPyodide?: unknown }).loadPyodide as
    | ((opts: Record<string, unknown>) => Promise<Pyodide>)
    | undefined

  if (!loadPy) {
    // 1) Bundled local copy — instant + fully offline. The loader is fetched
    //    over the privileged scheme and inlined (fetch() on a custom scheme
    //    is the reliable Electron path).
    try {
      const res = await fetch(LOCAL_PY + 'pyodide.js')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const code = await res.text()
      const s = document.createElement('script')
      s.textContent = code
      document.head.appendChild(s)
      loadPy = (window as unknown as { loadPyodide?: unknown }).loadPyodide as typeof loadPy
      if (loadPy) indexURL = LOCAL_PY
    } catch {
      log('[Python] Local copy unavailable, falling back to CDN…')
    }
  } else {
    indexURL = LOCAL_PY
  }

  // 2) CDN mirrors fallback if the local copy is missing (e.g. the copy step
  //    was skipped). Keeps things working, just not offline.
  if (!loadPy) {
    const MIRRORS = [
      'https://fastly.jsdelivr.net/pyodide/v0.27.5/full/',
      'https://gcore.jsdelivr.net/pyodide/v0.27.5/full/',
      'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/',
    ]
    for (const base of MIRRORS) {
      try {
        await loadLoaderScript(base + 'pyodide.js')
        loadPy = (window as unknown as { loadPyodide?: unknown }).loadPyodide as typeof loadPy
        indexURL = base
        if (loadPy) break
      } catch {
        // try next mirror
      }
    }
    if (!loadPy) {
      bootPromise = null
      throw new Error('Pyodide unavailable — local copy missing and all CDN mirrors unreachable. Run `npm run fetch-pyodide`.')
    }
  }

  const instance = await loadPy({
    indexURL,
    stdout: (msg: string) => log(msg.replace(/\n$/, '')),
    stderr: (msg: string) => log(`[stderr] ${msg.replace(/\n$/, '')}`),
  })
  pyodide = instance

  // Preload the scientific stack explicitly from the local cttpy:// copy.
  // Relying on Pyodide's automatic import→loadPackage hook is fragile: when
  // it fails to fetch a wheel it raises a bare "No module named 'pandas'".
  // Installing up-front is deterministic.
  try {
    log('[Python] Installing packages (numpy, scipy, pandas, matplotlib)…')
    await instance.loadPackage(['numpy', 'scipy', 'pandas', 'matplotlib'])
    log('[Python] Packages installed.')
  } catch (pkgErr: unknown) {
    log(`[Python] Package install failed: ${pkgErr instanceof Error ? pkgErr.message : String(pkgErr)}`)
  }
  // Inject the `graph()` / `ctt_graph()` helper: pushes numpy arrays / pandas
  // DataFrames straight into a GraphViewer (via window.__cttPushDataset).
  await instance.runPythonAsync(PY_BOOTSTRAP)
  log('[Python] Ready. numpy, scipy, pandas available (import as needed).')
  return instance
}

export interface PythonRunResult {
  ok: boolean
  /** Captured stdout lines of this run. */
  output: string[]
  /** REPL-style expression value repr, when primitive. */
  result: string | null
  /** Matplotlib figures rendered this run, as base64 PNGs (figures closed). */
  figures: string[]
  /** Cleaned Python traceback on failure. */
  error?: string
}

const FIGURE_CAPTURE = `
import sys, io, base64
_figs = []
# Only capture if matplotlib was actually imported this session — avoids
# forcing Pyodide to download the package on every unrelated command.
if 'matplotlib.pyplot' in sys.modules:
    import matplotlib.pyplot as plt
    for _n in plt.get_fignums():
        _fig = plt.figure(_n)
        _buf = io.BytesIO()
        _fig.savefig(_buf, format='png', dpi=110, bbox_inches='tight')
        _figs.append(base64.b64encode(_buf.getvalue()).decode('ascii'))
    plt.close('all')
_figs
`

/** Run Python code on the shared instance and capture everything the caller
 *  (terminal UI or agent) needs. stdout is redirected per-run and restored
 *  to `onLog` afterwards, so concurrent UI/agent runs don't interleave logs. */
export async function runPython(code: string, opts?: { onLog?: LogFn }): Promise<PythonRunResult> {
  const py = await ensurePyodide(opts?.onLog)
  const output: string[] = []
  // Expose the app's live objects so code can reach the canvas / project /
  // workspace stores from `_ctt_sandbox` (same contract as the Console panel).
  py.globals.set('_ctt_sandbox', {
    canvas: (window as unknown as { __canvas?: unknown }).__canvas,
    project: useProjectStore.getState(),
    workspace: useWorkspaceStore.getState(),
  })
  py.setStdout({ batched: (msg: string) => output.push(msg.replace(/\n$/, '')) })
  try {
    const result = await py.runPythonAsync(code)
    let resultStr: string | null = null
    if (result !== undefined && result !== null) {
      const isProxy = typeof result === 'object' && typeof (result as { toJs?: unknown }).toJs === 'function'
      if (!isProxy) {
        const s = typeof (result as { toString?: unknown }).toString === 'function' ? String(result) : String(result)
        if (s !== 'undefined') resultStr = s
      } else if (typeof (result as { destroy?: unknown }).destroy === 'function') {
        ;(result as { destroy: () => void }).destroy()
      }
    }
    // Capture matplotlib figures (best-effort — never breaks the run).
    const figures: string[] = []
    try {
      const figsPy = await py.runPythonAsync(FIGURE_CAPTURE)
      const f = figsPy as { toJs?: () => IterableLike; destroy?: () => void }
      const list = f?.toJs ? Array.from<string>(f.toJs() as IterableLike) : (Array.isArray(figsPy) ? (figsPy as string[]) : [])
      if (f?.destroy) f.destroy()
      figures.push(...list)
    } catch {
      /* figure capture is optional */
    }
    return { ok: true, output, result: resultStr, figures }
  } catch (e: unknown) {
    let msg = String(e)
    if (msg.includes('PythonError')) {
      const m = msg.match(/^PythonError: Traceback[\s\S]*?^\s*(?:\w+Error: .+)$/m)
      if (m) msg = m[0]
    }
    return { ok: false, output, result: null, figures: [], error: msg }
  } finally {
    py.setStdout({ batched: (msg: string) => opts?.onLog?.(msg.replace(/\n$/, '')) })
  }
}

type IterableLike = Iterable<string>
