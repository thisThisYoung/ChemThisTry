import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { Terminal, Bot, ChevronDown, Send, Square, Trash2, History, ImagePlus } from 'lucide-react'
import { useFocusStore } from '../../store/focusStore'
import { useConsoleStore } from '../../store/consoleStore'
import { agentChat, type ChatMessage, readImageFile } from '../../lib/agentChat'
import { useHistoryStore } from '../../store/historyStore'
import { useProjectStore } from '../../store/projectStore'
import { useDatasetStore } from '../../store/datasetStore'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useT } from '../../i18n'
import type { PlotConfig } from '../../types'
import { useUiLayoutStore } from '../../store/uiLayoutStore'
import { useResizeDrag } from '../../lib/useResizeDrag'
import { useResponsiveStore } from '../../store/responsiveStore'
import { getHuaweiAccount, huaweiLogin, isHarmonyPlatform, type HuaweiAccountInfo } from '../../lib/huaweiAccount'

const BOTTOM_THRESHOLD = 48

// Chart types accepted by a GraphViewer binding/plotConfig.
const VALID_CHART_TYPES = [
  'scatter', 'line', 'scatter-line', 'step', 'bar', 'stacked-bar', 'grouped-bar',
  'area', 'stacked-area', 'histogram', 'errorbar', 'scatter3d', 'surface', 'box',
  'heatmap', 'pie', 'funnel', 'bubble', 'bar-cat',
]

// The terminal IS the Python REPL now — there is no separate Python tab.
type TabName = 'terminal' | 'agent' | 'history'

// Python bootstrap injected once Pyodide is ready. Defines `graph()` /
// `ctt_graph()` so users can push numpy arrays / pandas DataFrames straight
// into a ChemThisTry GraphViewer. The helper serialises the data to JSON and
// calls the JS global `__cttPushDataset`, which builds a Sheet + Graph.
const PY_BOOTSTRAP = `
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

// ---------- Tab style helper ----------

function tabStyle(active: boolean): React.CSSProperties {
  return {
    display: 'flex', alignItems: 'center', gap: 4,
    padding: '2px 8px', fontSize: 12, border: 'none',
    borderRadius: 'var(--radius-sm)', cursor: 'pointer',
    background: active ? 'var(--bg-tertiary)' : 'transparent',
    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
  }
}

// =========================================================================

export default function ConsolePanel() {
  const t = useT()
  const isMobile = useResponsiveStore((s) => s.isMobile)
  const isWeb = useResponsiveStore((s) => s.isWeb)
  const [mode, setMode] = useState<TabName>('terminal')
  const log = useConsoleStore((s) => s.lines)
  const past = useHistoryStore((s) => s.past)
  const future = useHistoryStore((s) => s.future)

  // ---- Input state (per-tab) --------------------------------------------
  const [termInput, setTermInput] = useState('')
  const [chatInput, setChatInput] = useState('')

  // ---- Agent state ----------------------------------------------------
  const [aiMessages, setAiMessages] = useState<readonly ChatMessage[]>([])
  const [streaming, setStreaming] = useState(false)
  // Images staged for the next message (downsampled data URLs).
  const [pendingImages, setPendingImages] = useState<string[]>([])
  // HUAWEI ID real-name verification state (HarmonyOS only). null = not yet
  // verified; on non-HarmonyOS builds this stays null and gating is skipped.
  const [huaweiAccount, setHuaweiAccount] = useState<HuaweiAccountInfo | null>(null)

  // ---- Refs ------------------------------------------------------------
  const scrollRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const termInputRef = useRef<HTMLTextAreaElement>(null)

  // ---- Resizable Console height (persisted) ------------------------------
  const consoleHeight = useUiLayoutStore((s) => s.consoleHeight)
  const setConsoleHeight = useUiLayoutStore((s) => s.setConsoleHeight)
  const commitLayout = useUiLayoutStore((s) => s.commit)
  const consoleStartRef = useRef(consoleHeight)
  const onConsoleResizeDown = useResizeDrag({
    axis: 'y',
    onStart: () => { consoleStartRef.current = useUiLayoutStore.getState().consoleHeight },
    onDelta: (d) => setConsoleHeight(consoleStartRef.current - d),
    onEnd: () => commitLayout(),
  })

  // ---- Resizable Console inner split (Terminal/AI ↔ History, persisted) --
  const consoleSplitRatio = useUiLayoutStore((s) => s.consoleSplitRatio)
  const setConsoleSplitRatio = useUiLayoutStore((s) => s.setConsoleSplitRatio)
  const splitContainerRef = useRef<HTMLDivElement>(null)
  const splitStartRef = useRef({ ratio: 0.75, width: 1 })
  const onSplitResizeDown = useResizeDrag({
    axis: 'x',
    onStart: () => {
      splitStartRef.current = {
        ratio: useUiLayoutStore.getState().consoleSplitRatio,
        width: splitContainerRef.current?.clientWidth || 1,
      }
    },
    onDelta: (d) => {
      const w = splitStartRef.current.width
      const next = splitStartRef.current.ratio + d / w
      setConsoleSplitRatio(Math.min(0.9, Math.max(0.3, next)))
    },
    onEnd: () => commitLayout(),
  })

  // Auto-focus on tab switch
  useEffect(() => {
    if (mode === 'terminal') termInputRef.current?.focus()
  }, [mode])

  // ========================================================================
  //  Terminal (Python via Pyodide)
  // ========================================================================

  const [pyReady, setPyReady] = useState(false)
  const [pyLoading, setPyLoading] = useState(false)
  const pyodideRef = useRef<any>(null)

  const bootPyodide = useCallback(async () => {
    if (pyodideRef.current || pyLoading) return
    setPyLoading(true)
    // Pyodide's Emscripten loader picks Node-vs-browser with the PRIMARY check:
    //   ENVIRONMENT_IS_NODE = typeof process=="object"
    //     && typeof process.versions=="object"
    //     && typeof process.versions.node=="string"
    // Under our isolated config the renderer must NOT see a real Node `process`
    // (that would make versions.node a string → Node mode → `require is not
    // defined`). The preload (electron/preload.ts) therefore bridges a FAKE
    // `process` whose `versions` is `{}`, so ENVIRONMENT_IS_NODE is false and
    // Pyodide loads in browser mode (fetching the wasm via the cttpy://
    // protocol instead of `require`).  Nothing needs patching here at runtime —
    // and the bridged object is read-only anyway, so any attempt to mutate it
    // (e.g. set process.browser) would be silently swallowed.
    const t0 = performance.now()
    useConsoleStore.getState().log('[Python] Loading Pyodide (local, offline)…')
    try {
      // Local, offline copy served by the in-app `cttpy://` protocol (dev:
      // public/pyodide, packaged app: resources/pyodide). No network needed.
      const LOCAL_PY = 'cttpy://app/'
      let indexURL = ''
      let loadPy: any = (window as any).loadPyodide

      if (!loadPy) {
        // 1) Try the bundled local copy first — instant + fully offline.
        //    Fetch the loader via the `cttpy://` protocol and inline it: the
        //    fetch() API on a custom scheme is the reliable Electron path
        //    (more so than a <script src="cttpy://…"> sub-resource request).
        try {
          const res = await fetch(LOCAL_PY + 'pyodide.js')
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const code = await res.text()
          const s = document.createElement('script')
          s.textContent = code
          document.head.appendChild(s)
          loadPy = (window as any).loadPyodide
          if (loadPy) indexURL = LOCAL_PY
        } catch {
          useConsoleStore.getState().log('[Python] Local copy unavailable, falling back to CDN…')
          // fall through to CDN mirrors
        }
      } else {
        indexURL = LOCAL_PY
      }

      // 2) Fallback to CDN mirrors if the local copy is missing (e.g. someone
      //    skipped the copy step). Keeps things working, just not offline.
      if (!loadPy) {
        const MIRRORS = [
          'https://fastly.jsdelivr.net/pyodide/v0.27.5/full/',
          'https://gcore.jsdelivr.net/pyodide/v0.27.5/full/',
          'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/',
        ]
        for (const base of MIRRORS) {
          try {
            await new Promise<void>((resolve, reject) => {
              const s = document.createElement('script')
              s.src = base + 'pyodide.js'
              s.onload = () => resolve()
              s.onerror = () => reject(new Error('load failed'))
              document.head.appendChild(s)
            })
            indexURL = base
            loadPy = (window as any).loadPyodide
            if (loadPy) break
          } catch {
            // try next mirror
          }
        }
        if (!loadPy) {
          throw new Error('Pyodide unavailable — local copy missing and all CDN mirrors unreachable. Run `npm run fetch-pyodide`.')
        }
      }

      const pyodide = await loadPy({
        indexURL,
        stdout: (msg: string) => { useConsoleStore.getState().log(msg.replace(/\n$/, '')) },
        stderr: (msg: string) => { useConsoleStore.getState().log(`[stderr] ${msg.replace(/\n$/, '')}`) },
      })
      pyodideRef.current = pyodide
      // Preload the scientific stack explicitly from the local cttpy:// copy.
      // Relying on Pyodide's automatic import→loadPackage hook is fragile here:
      // when it fails to fetch/install a wheel it can raise a plain
      // "No module named 'pandas'" with no hint. Installing up-front is
      // deterministic, and any failure now surfaces a clear message.
      try {
        useConsoleStore.getState().log('[Python] Installing packages (numpy, scipy, pandas, matplotlib)…')
        await pyodide.loadPackage(['numpy', 'scipy', 'pandas', 'matplotlib'])
        useConsoleStore.getState().log('[Python] Packages installed.')
      } catch (pkgErr) {
        useConsoleStore.getState().log(
          `[Python] Package install failed: ${pkgErr instanceof Error ? pkgErr.message : String(pkgErr)}`,
        )
      }
      // Inject the `graph()` / `ctt_graph()` helper so users can push numpy
      // arrays / pandas DataFrames straight into a GraphViewer.
      await pyodide.runPythonAsync(PY_BOOTSTRAP)
      const secs = ((performance.now() - t0) / 1000).toFixed(1)
      useConsoleStore.getState().log(`[Python] Ready in ${secs}s. numpy, scipy, pandas available (import as needed).`)
      setPyReady(true)
    } catch (e: unknown) {
      useConsoleStore.getState().log(`[Python] Failed to load: ${e instanceof Error ? e.message : String(e)}`)
      // TEMP DIAGNOSTIC: surface the full error to DevTools / terminal.
      console.error('[Python] bootPyodide failed:', e)
    } finally {
      setPyLoading(false)
    }
  }, [pyLoading])

  // Preload Pyodide in the BACKGROUND as soon as the console mounts, instead of
  // waiting until the user first clicks the terminal tab. The ~12 MB download
  // then overlaps with the user's other work, so the terminal is usually ready
  // by the time they switch to it.
  useEffect(() => {
    const id = window.setTimeout(() => { bootPyodide() }, 1200)
    return () => window.clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Register the Python → GraphViewer bridge. Called from the `graph()` helper
  // injected into Pyodide: it sends a JSON payload describing columns + which
  // are x / y, and we build a Sheet (dataset) + Graph and open it.
  useEffect(() => {
    const pushDataset = (jsonStr: string) => {
      try {
        const p = JSON.parse(jsonStr) as {
          name?: string
          columns: { name: string; values: unknown[] }[]
          xCol: string
          yCols: string[]
          chartType?: string
          title?: string
          xLabel?: string
          yLabel?: string
        }
        const dsApi = useDatasetStore.getState()
        const projApi = useProjectStore.getState()
        // 1) Create a Sheet — its id doubles as the dataset id.
        const sheet = projApi.addDoc('sheet', p.name || 'Python Graph')
        const dsId = sheet.id
        // 2) Populate via CSV import (numeric auto-detection handled there).
        const cols = p.columns || []
        if (cols.length === 0) {
          useConsoleStore.getState().log('[Graph] No columns to plot.')
          return
        }
        const nRows = cols.reduce((m, c) => Math.max(m, (c.values || []).length), 0)
        const esc = (v: unknown) => {
          if (v === undefined || v === null || (typeof v === 'number' && Number.isNaN(v))) return ''
          const s = typeof v === 'number' ? String(v) : String(v)
          return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
        }
        const header = cols.map((c) => esc(c.name)).join(',')
        const rows: string[] = []
        for (let r = 0; r < nRows; r++) {
          rows.push(cols.map((c) => esc((c.values || [])[r])).join(','))
        }
        dsApi.importCSV(dsId, `${header}\n${rows.join('\n')}`)
        // 3) Map column names → ids (importCSV assigns fresh ids).
        const dataset = dsApi.getDataset(dsId)
        if (!dataset) {
          useConsoleStore.getState().log('[Graph] Dataset not found after import.')
          return
        }
        const nameToId: Record<string, string> = {}
        dataset.columns.forEach((c) => { nameToId[c.name] = c.id })
        const xId = nameToId[p.xCol]
        const yIds = (p.yCols || []).map((n) => nameToId[n]).filter(Boolean)
        if (!xId || yIds.length === 0) {
          useConsoleStore.getState().log('[Graph] Could not map x / y columns to the imported data.')
          return
        }
        const chartType = VALID_CHART_TYPES.includes(p.chartType ?? '') ? (p.chartType as PlotConfig['chartType']) : 'line'
        // 4) Create the graph bound to this dataset and configure it.
        const graph = projApi.addGraphFromSheet(dsId, xId, yIds, chartType, undefined, undefined, '2d', undefined, undefined)
        const cfg: PlotConfig = {
          datasetId: dsId,
          xCol: xId,
          yCols: yIds,
          chartType,
          dimension: '2d',
          title: p.title || '',
          xLabel: p.xLabel || '',
          yLabel: p.yLabel || '',
          legend: true,
          grid: true,
          layerVis: {},
        }
        projApi.setGraphPlot(graph.id, cfg)
        useWorkspaceStore.getState().openDoc(graph)
        projApi.requestSelectDoc(graph.id)
        useConsoleStore.getState().log(`[Graph] Created "${graph.name}" — ${cols.length} cols, ${nRows} rows.`)
      } catch (e: unknown) {
        useConsoleStore.getState().log(`[Graph] Failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    ;(window as any).__cttPushDataset = pushDataset
    return () => { (window as any).__cttPushDataset = null }
  }, [])

  const [termHistIdx, setTermHistIdx] = useState(-1)
  const termHistRef = useRef<string[]>([])
  if (termHistRef.current.length === 0) {
    try { termHistRef.current = JSON.parse(localStorage.getItem('ctt-terminal-history') ?? '[]') } catch {}
  }
  const termHist = termHistRef.current

  const runTerminal = async () => {
    const code = termInput.trim()
    if (!code || !pyReady) return
    termHist.push(code)
    if (termHist.length > 200) termHist.shift()
    localStorage.setItem('ctt-terminal-history', JSON.stringify(termHist))
    setTermHistIdx(-1)
    useConsoleStore.getState().log(`>>> ${code}`)
    setTermInput('')
    try {
      // Expose the app's live objects to Python before each run so users can
      // reach the canvas / project from `_ctt_sandbox`.
      const py = pyodideRef.current
      py.globals.set(
        '_ctt_sandbox',
        {
          canvas: (window as any).__canvas,
          project: useProjectStore.getState(),
          workspace: useWorkspaceStore.getState(),
        },
      )
      // Redirect stdout for this run
      const output: string[] = []
      py.setStdout({ batched: (msg: string) => { output.push(msg.replace(/\n$/, '')) } })
      const result = await py.runPythonAsync(code)
      output.forEach((l) => useConsoleStore.getState().log(l))
      // Echo the expression value (REPL-style), if any. Python objects come
      // back as PyProxies (e.g. plt.plot returns a list of Line2D) — echoing
      // their repr is noisy and they leak if not destroyed, so skip those.
      if (result !== undefined && result !== null) {
        const isProxy = typeof result === 'object' && typeof (result as any).toJs === 'function'
        if (!isProxy) {
          const s = typeof result?.toString === 'function' ? result.toString() : String(result)
          if (s !== 'undefined') useConsoleStore.getState().log(s)
        } else if (typeof (result as any).destroy === 'function') {
          ;(result as any).destroy()
        }
      }
      // Auto-capture any open matplotlib figures and drop them into the active
      // Canvas as images. We read base64 PNGs back into JS, then push each one
      // via the global the Canvas registers. Figures are closed afterwards so
      // each run shows only what was produced in that run.
      try {
        const figsPy = await py.runPythonAsync(`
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
`)
        const figs: string[] = figsPy?.toJs ? Array.from(figsPy.toJs()) : (Array.isArray(figsPy) ? figsPy : [])
        if (figsPy?.destroy) figsPy.destroy()
        if (figs.length) {
          const addImg = (window as any).__cttAddCanvasImage
          const canvas = (window as any).__canvas
          if (typeof addImg === 'function' && canvas) {
            for (const b64 of figs) {
              addImg(`data:image/png;base64,${b64}`)
            }
            useConsoleStore.getState().log(`[Canvas] Added ${figs.length} figure(s) to canvas.`)
          } else {
            useConsoleStore.getState().log('[Canvas] Figures ready, but no Canvas document is open (use + → Canvas to place them).')
          }
        }
      } catch (capErr: unknown) {
        // Figure capture is best-effort; never break the REPL on failure.
        useConsoleStore.getState().log(`[Canvas] figure capture skipped: ${capErr instanceof Error ? capErr.message : String(capErr)}`)
      }
      // Restore default stdout to console panel
      py.setStdout({
        batched: (msg: string) => { useConsoleStore.getState().log(msg.replace(/\n$/, '')) },
      })
    } catch (e: unknown) {
      // Restore stdout on error too
      const py = pyodideRef.current
      if (py) {
        py.setStdout({
          batched: (msg: string) => { useConsoleStore.getState().log(msg.replace(/\n$/, '')) },
        })
      }
      let msg = String(e)
      // Clean Pyodide traceback for readability
      if (msg.includes('PythonError')) {
        const m = msg.match(/^PythonError: Traceback[\s\S]*?^\s*(?:\w+Error: .+)$/m)
        if (m) msg = m[0]
      }
      useConsoleStore.getState().log(`[Error] ${msg}`)
    }
  }

  // ========================================================================
  //  Agent
  // ========================================================================

  useEffect(() => {
    const sync = () => setAiMessages([...agentChat.messages])
    agentChat.onMessagesChanged = sync
    sync()
    return () => { agentChat.onMessagesChanged = null }
  }, [mode])

  // On HarmonyOS, check the current HUAWEI ID login state when entering the AI
  // tab so the real-name gate reflects reality without prompting.
  useEffect(() => {
    if (mode !== 'agent') return
    getHuaweiAccount().then(setHuaweiAccount)
  }, [mode])

  useEffect(() => {
    const last = aiMessages[aiMessages.length - 1]
    setStreaming(!!last?.streaming)
  }, [aiMessages])

  const sendChat = useCallback(async () => {
    const text = chatInput.trim()
    if ((!text && pendingImages.length === 0) || streaming) return
    // Real-name gate (HarmonyOS): require a signed-in HUAWEI ID before any AI
    // generation, per Huawei AppGallery review requirements. On non-HarmonyOS
    // builds isHarmonyPlatform() is false, so this is skipped.
    if (isHarmonyPlatform()) {
      let acc = huaweiAccount
      if (!acc) acc = await huaweiLogin()
      setHuaweiAccount(acc)
      if (!acc) return // user cancelled or login failed -> do not send
    }
    const imgs = pendingImages
    setChatInput('')
    setPendingImages([])
    await agentChat.send(text, imgs)
    setTimeout(() => inputRef.current?.focus(), 50)
  }, [chatInput, streaming, pendingImages, huaweiAccount])

  const loginHuawei = useCallback(async () => {
    const acc = await huaweiLogin()
    setHuaweiAccount(acc)
  }, [])

  const stopChat = () => agentChat.abort()
  const clearChat = () => agentChat.clear()

  const fileInputRef = useRef<HTMLInputElement>(null)
  const handleImageSelect = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    e.target.value = '' // reset so the same file can be re-picked
    for (const f of files) {
      try {
        const dataUrl = await readImageFile(f)
        setPendingImages((prev) => [...prev, dataUrl])
      } catch { /* skip unreadable images */ }
    }
  }, [])
  const removePendingImage = useCallback((i: number) => {
    setPendingImages((prev) => prev.filter((_, idx) => idx !== i))
  }, [])

  // ========================================================================
  //  Scroll helpers
  // ========================================================================

  useEffect(() => {
    const el = scrollRef.current
    if (el && followRef.current) el.scrollTop = el.scrollHeight
  }, [log, aiMessages])

  // Focus-aware Select All (Cmd/Ctrl+A routed by App.tsx while the cursor sits
  // over the Terminal): select the entire terminal output via the native
  // Selection API. The output is a plain <div> (not an xterm instance), so we
  // select its node contents rather than calling an xterm selectAll().
  useEffect(() => {
    const onSelectAll = () => {
      const el = scrollRef.current
      if (!el) return
      const selection = window.getSelection()
      if (!selection) return
      const range = document.createRange()
      range.selectNodeContents(el)
      selection.removeAllRanges()
      selection.addRange(range)
    }
    window.addEventListener('ctt:select-all-console', onSelectAll)
    return () => window.removeEventListener('ctt:select-all-console', onSelectAll)
  }, [])

  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_THRESHOLD
    setAtBottom(followRef.current)
  }

  const scrollToBottom = () => {
    const el = scrollRef.current
    if (el) { el.scrollTop = el.scrollHeight; followRef.current = true; setAtBottom(true) }
  }

  // ========================================================================
  //  History tab helpers
  // ========================================================================

  const formatTime = (ts: number) => {
    const d = new Date(ts)
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }

  // ========================================================================
  //  Shared history navigation helper
  // ========================================================================

  const historyKeyHandler = (
    e: React.KeyboardEvent,
    history: string[],
    idx: number,
    setIdx: (v: number) => void,
    setInput: (v: string) => void,
    run: () => void,
  ) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      run()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (history.length > 0) {
        const next = idx === -1 ? history.length - 1 : Math.max(0, idx - 1)
        setIdx(next)
        setInput(history[next])
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (idx >= 0) {
        const next = idx + 1
        if (next >= history.length) { setIdx(-1); setInput('') }
        else { setIdx(next); setInput(history[next]) }
      }
    }
  }

  // ========================================================================
  //  Render
  // ========================================================================

  const tabs: { id: TabName; icon: ReactElement; label: string }[] = [
    { id: 'terminal', icon: <Terminal size={13} />, label: t('console.terminal') },
    ...(isHarmonyPlatform() || isWeb ? [] : [{ id: 'agent' as TabName, icon: <Bot size={13} />, label: t('console.agent') }]),
    { id: 'history', icon: <History size={13} />, label: t('console.history') },
  ]

  // Extracted content blocks so the desktop two-column layout (History on the
  // left, Terminal/AI on the right) and the mobile stacked layout can reuse
  // them without duplicating the markup.
  const historyBlock = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4 }}>
      <div>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 4 }}>
          ▼ {t('console.undoStack')} ({past.length})
        </div>
        {past.length === 0 ? (
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', paddingLeft: 8 }}>{t('console.empty')}</div>
        ) : (
          past.slice().reverse().map((snap, i) => {
            const idx = past.length - 1 - i
            const docCount = Object.keys(snap.docs ?? {}).length
            const dsCount = Object.keys(snap.datasets ?? {}).length
            return (
              <div key={idx} style={{
                display: 'flex', alignItems: 'center', gap: 6, padding: '2px 8px', fontSize: 11,
                color: i === 0 ? 'var(--text-primary)' : 'var(--text-secondary)',
                borderLeft: i === 0 ? '2px solid var(--accent)' : '2px solid transparent',
              }}>
                <span style={{ minWidth: 18, color: 'var(--text-tertiary)' }}>#{idx + 1}</span>
                <span>{docCount} doc{docCount !== 1 ? 's' : ''}</span>
                <span style={{ color: 'var(--text-tertiary)' }}>·</span>
                <span>{dsCount} dataset{dsCount !== 1 ? 's' : ''}</span>
              </div>
            )
          })
        )}
      </div>
      <div>
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 4 }}>
          ▲ {t('console.redoStack')} ({future.length})
        </div>
        {future.length === 0 ? (
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', paddingLeft: 8 }}>{t('console.empty')}</div>
        ) : (
          future.map((snap, i) => {
            const docCount = Object.keys(snap.docs ?? {}).length
            const dsCount = Object.keys(snap.datasets ?? {}).length
            return (
              <div key={i} style={{
                display: 'flex', alignItems: 'center', gap: 6, padding: '2px 8px', fontSize: 11,
                color: 'var(--text-secondary)',
              }}>
                <span style={{ minWidth: 18, color: 'var(--text-tertiary)' }}>#{i + 1}</span>
                <span>{docCount} doc{docCount !== 1 ? 's' : ''}</span>
                <span style={{ color: 'var(--text-tertiary)' }}>·</span>
                <span>{dsCount} dataset{dsCount !== 1 ? 's' : ''}</span>
              </div>
            )
          })
        )}
      </div>
    </div>
  )

  const terminalBlock = !pyReady ? (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center',
      height: '100%', color: 'var(--text-tertiary)', flexDirection: 'column', gap: 6 }}>
      <Terminal size={24} strokeWidth={1} />
      <span style={{ fontSize: 12 }}>{pyLoading ? 'Loading Python…' : 'Python not loaded yet'}</span>
      {!pyLoading && (
        <button onClick={bootPyodide} style={{
          padding: '4px 12px', fontSize: 11, border: '0.5px solid var(--border-tertiary)',
          borderRadius: 'var(--radius-sm)', background: 'var(--bg-tertiary)',
          color: 'var(--text-primary)', cursor: 'pointer',
        }}>
          Start Python
        </button>
      )}
    </div>
  ) : (
    log.map((line, i) => (
      <div key={i} style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{line}</div>
    ))
  )

  const aiBlock = aiMessages.length === 0 ? (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%',
      color: 'var(--text-tertiary)', flexDirection: 'column', gap: 6 }}>
      <Bot size={24} strokeWidth={1} />
      <span style={{ fontSize: 12 }}>{t('console.aiEmpty')}</span>
    </div>
  ) : (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 }}>
      {aiMessages.map((msg) => (
        <div key={msg.id} style={{ display: 'flex', flexDirection: 'column',
          alignItems: msg.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: '100%' }}>
          <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginBottom: 2 }}>
            {msg.role === 'user' ? t('console.you') : t('console.assistant')}
            {' · '}{formatTime(msg.timestamp)}
          </div>
          <div style={{
            padding: '6px 10px', borderRadius: 'var(--radius-sm)', maxWidth: '85%',
            fontSize: 12, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            background: msg.error ? 'var(--bg-danger, rgba(239,68,68,0.1))'
              : msg.role === 'user' ? 'var(--accent)' : 'var(--bg-tertiary)',
            color: msg.error ? 'var(--danger, #ef4444)'
              : msg.role === 'user' ? '#fff' : 'var(--text-primary)',
            border: msg.error ? '0.5px solid var(--danger, #ef4444)' : undefined,
          }}>
            {msg.images && msg.images.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: msg.content ? 4 : 0 }}>
                {msg.images.map((src, i) => (
                  <img key={i} src={src} alt="" style={{ maxWidth: 110, maxHeight: 110, borderRadius: 4, display: 'block' }} />
                ))}
              </div>
            )}
            {msg.error || msg.content || (msg.streaming && (
              <span style={{ display: 'inline-block' }}>
                <span className="ai-cursor-blink">▌</span>
              </span>
            ))}
          </div>
          {msg.role === 'assistant' && !msg.error && (
            <div style={{ fontSize: 9, marginTop: 3, color: 'var(--text-tertiary)',
              border: '0.5px solid var(--border-tertiary)', borderRadius: 3,
              padding: '1px 6px', alignSelf: 'flex-start', opacity: 0.85 }}>
              {t('console.aiGenerated')}
            </div>
          )}
        </div>
      ))}
    </div>
  )

  const renderScrollBtn = (bottom: number) =>
    !atBottom && (
      <button onClick={scrollToBottom} title={t('console.scrollBottom')}
        style={{ position: 'absolute', right: 18, bottom, zIndex: 2,
          display: 'flex', alignItems: 'center', gap: 3, padding: '2px 8px', fontSize: 11,
          background: 'var(--bg-tertiary)', border: '0.5px solid var(--border-tertiary)',
          borderRadius: 'var(--radius-sm)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
        <ChevronDown size={12} /> {t('console.new')}
      </button>
    )

  // Tabs row — shared by mobile (rendered as the full-width top bar of the
  // stacked panel) and desktop (rendered INSIDE the Terminal/AI column so it
  // doesn't span over the History widget as dead space).
  const tabsRow = (
    <div className="flex" style={{ alignItems: 'center', gap: 4, padding: '4px 8px' }}>
      {(isMobile ? tabs : tabs.filter((t) => t.id !== 'history')).map((tab) => (
        <button key={tab.id} onClick={() => setMode(tab.id)} style={tabStyle(mode === tab.id)}>
          {tab.icon} {tab.label}
        </button>
      ))}
      {mode === 'agent' && aiMessages.length > 0 && (
        <button onClick={clearChat} title={t('console.clearChat')}
          style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 3,
            padding: '2px 6px', fontSize: 11, border: 'none', background: 'transparent',
            color: 'var(--text-tertiary)', cursor: 'pointer' }}>
          <Trash2 size={12} />
        </button>
      )}
    </div>
  )

  return (
    <div
      data-region="console"
      onMouseEnter={() => useFocusStore.getState().setActiveViewer(null)}
      style={{
        height: isMobile ? '100%' : consoleHeight,
        flexShrink: isMobile ? 1 : 0,
        minHeight: isMobile ? undefined : 0,
        borderTop: isMobile ? 'none' : '0.5px solid var(--border-tertiary)',
        background: 'var(--bg-secondary)', display: 'flex',
        flexDirection: 'column', position: 'relative',
      }}
    >
      {!isMobile && (
        <div
          className="resize-handle top"
          onMouseDown={onConsoleResizeDown}
          title={t('viewer.dragToResize')}
        />
      )}
      {/* Tab bar is rendered inside each branch (mobile: top of stacked
          panel; desktop: top of the Terminal/AI column) so it doesn't
          span full console width and create dead space above History. */}
      {isMobile ? (
        <>
          {tabsRow}
          {/* Mobile: single stacked panel (original behaviour). */}
          <div ref={scrollRef} onScroll={handleScroll} className="scroll fill"
            style={{ padding: '4px 10px',
              fontFamily: mode === 'terminal' ? 'var(--font-mono)' : 'inherit',
              fontSize: 12, position: 'relative' }}>
            {mode === 'terminal' ? terminalBlock : mode === 'history' ? historyBlock : aiBlock}
          </div>
          {renderScrollBtn(mode === 'agent' || mode === 'terminal' ? 56 : 46)}
          {mode === 'agent' && !isHarmonyPlatform() && !isWeb ? (
            <div style={{ padding: '4px 8px', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {isHarmonyPlatform() && !huaweiAccount && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px',
                  fontSize: 11, color: 'var(--text-secondary)', background: 'var(--bg-tertiary)',
                  borderRadius: 'var(--radius-sm)', flexWrap: 'wrap' }}>
                  <span style={{ flex: 1 }}>{t('console.huaweiLoginRequired')}</span>
                  <button onClick={loginHuawei}
                    style={{ padding: '3px 10px', fontSize: 11, borderRadius: 'var(--radius-sm)',
                      border: '0.5px solid var(--accent)', background: 'var(--accent)', color: '#fff', cursor: 'pointer' }}>
                    {t('console.loginHuawei')}
                  </button>
                </div>
              )}
              {isHarmonyPlatform() && huaweiAccount && (
                <div style={{ fontSize: 10, color: 'var(--text-tertiary)', padding: '0 2px' }}>
                  {t('console.aiVerified')}
                </div>
              )}
              {pendingImages.length > 0 && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {pendingImages.map((src, i) => (
                    <div key={i} style={{ position: 'relative' }}>
                      <img src={src} alt="" style={{ width: 40, height: 40, objectFit: 'cover',
                        borderRadius: 'var(--radius-sm)', border: '0.5px solid var(--border-tertiary)' }} />
                      <button onClick={() => removePendingImage(i)} title={t('console.removeImage')}
                        style={{ position: 'absolute', top: -5, right: -5, width: 15, height: 15,
                          borderRadius: '50%', padding: 0, lineHeight: 1, fontSize: 10,
                          background: 'var(--bg-tertiary)', border: '0.5px solid var(--border-tertiary)',
                          color: 'var(--text-secondary)', cursor: 'pointer',
                          display: 'flex', alignItems: 'center', justifyContent: 'center' }}>×</button>
                    </div>
                  ))}
                </div>
              )}
              <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
                <button onClick={() => fileInputRef.current?.click()} title={t('console.attachImage')}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 32, height: 28,
                    flexShrink: 0, border: '0.5px solid var(--border-tertiary)', borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-primary)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                  <ImagePlus size={14} />
                </button>
                <input ref={fileInputRef} type="file" accept="image/*" multiple
                  style={{ display: 'none' }} onChange={handleImageSelect} />
                <textarea ref={inputRef} className="fill"
                  value={chatInput} onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat() } }}
                  placeholder={t('console.aiPlaceholder')} rows={1}
                  style={{ resize: 'none', minHeight: 28, maxHeight: 80, fontSize: 12, padding: '4px 8px',
                    border: '0.5px solid var(--border-tertiary)', borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-primary)', color: 'var(--text-primary)',
                    fontFamily: 'inherit', outline: 'none', lineHeight: 1.4 }} />
                {streaming ? (
                  <button onClick={stopChat} title={t('console.stop')}
                    style={{ display: 'flex', alignItems: 'center', gap: 3, padding: '4px 10px', fontSize: 12,
                      border: '0.5px solid var(--danger, #ef4444)', borderRadius: 'var(--radius-sm)',
                      background: 'transparent', color: 'var(--danger, #ef4444)', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    <Square size={12} /> {t('console.stop')}
                  </button>
                ) : (
                  <button onClick={sendChat}
                    disabled={(!chatInput.trim() && pendingImages.length === 0) || streaming}
                    title={t('console.send')}
                    style={{ display: 'flex', alignItems: 'center', gap: 3, padding: '4px 10px', fontSize: 12, border: 'none',
                      borderRadius: 'var(--radius-sm)',
                      background: (chatInput.trim() || pendingImages.length > 0) ? 'var(--accent)' : 'var(--bg-tertiary)',
                      color: (chatInput.trim() || pendingImages.length > 0) ? '#fff' : 'var(--text-tertiary)',
                      cursor: (chatInput.trim() || pendingImages.length > 0) ? 'pointer' : 'default', whiteSpace: 'nowrap' }}>
                    <Send size={12} /> {t('console.send')}
                  </button>
                )}
              </div>
            </div>
          ) : mode === 'terminal' ? (
            <div style={{ padding: '4px 8px', display: 'flex', gap: 6 }}>
              <textarea
                ref={termInputRef}
                className="fill"
                value={termInput}
                onChange={(e) => setTermInput(e.target.value)}
                onKeyDown={(e) => historyKeyHandler(e, termHist, termHistIdx, setTermHistIdx, setTermInput, runTerminal)}
                placeholder={pyReady ? '>>> Python code here' : 'Loading Python…'}
                rows={1}
                style={{
                  resize: 'none', minHeight: 28, maxHeight: 80, fontSize: 12, padding: '4px 8px',
                  border: '0.5px solid var(--border-tertiary)', borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-primary)', color: 'var(--text-primary)',
                  fontFamily: 'var(--font-mono)', outline: 'none', lineHeight: 1.4,
                }}
              />
              <button onClick={runTerminal} disabled={!pyReady}
                style={{ padding: '0 12px', fontSize: 12, border: 'none',
                  borderRadius: 'var(--radius-sm)', whiteSpace: 'nowrap',
                  background: pyReady ? 'var(--accent)' : 'var(--bg-tertiary)',
                  color: pyReady ? '#fff' : 'var(--text-tertiary)',
                  cursor: pyReady ? 'pointer' : 'default' }}>
                {t('console.run')}
              </button>
            </div>
          ) : null}
        </>
      ) : (
        <>
          {/* Desktop: two columns — Terminal/AI (left, resizable width) +
              Operation History (right, independent widget). Drag the divider
              between them to resize; split is persisted. */}
          <div ref={splitContainerRef} className="fill" style={{ display: 'flex', flex: 1, minHeight: 0 }}>
            {/* Operation History — independent widget on the right (resizable
                fraction = 1 - consoleSplitRatio), never a tab inside the terminal
                area. */}
            <div style={{ flex: `${1 - consoleSplitRatio} 1 0`, minWidth: 0, display: 'flex', flexDirection: 'column', order: 3 }}>
              <div style={{ padding: '5px 10px', fontSize: 11, fontWeight: 600,
                color: 'var(--text-secondary)', borderBottom: '0.5px solid var(--border-tertiary)' }}>
                {t('console.history')}
              </div>
              <div className="scroll fill" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '4px 10px' }}>
                {historyBlock}
              </div>
            </div>
            {/* Drag handle — resizes the Terminal/AI ↔ History split. Must sit
                between them (order: 2); Terminal is order:1, History order:3.
                Styling (flex/order/cursor/hover) lives in .split-handle. */}
            <div onMouseDown={onSplitResizeDown} title={t('console.resizeSplit')}
              className="split-handle">
              <div style={{ width: 1, background: 'var(--border-tertiary)' }} />
            </div>
            {/* Terminal / Agent — left (resizable fraction = consoleSplitRatio),
                tabbed Terminal|Agent. */}
            <div style={{ flex: `${consoleSplitRatio} 1 0`, minWidth: 0, display: 'flex', flexDirection: 'column', position: 'relative', order: 1 }}>
              {tabsRow}
              <div ref={scrollRef} onScroll={handleScroll} className="scroll fill"
                style={{ padding: '4px 10px',
                  fontFamily: mode === 'terminal' ? 'var(--font-mono)' : 'inherit',
                  fontSize: 12, position: 'relative' }}>
                {mode === 'terminal' ? terminalBlock : aiBlock}
              </div>
              {renderScrollBtn(56)}
              {mode === 'agent' && !isHarmonyPlatform() && !isWeb ? (
                <div style={{ padding: '4px 8px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {isHarmonyPlatform() && !huaweiAccount && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px',
                      fontSize: 11, color: 'var(--text-secondary)', background: 'var(--bg-tertiary)',
                      borderRadius: 'var(--radius-sm)', flexWrap: 'wrap' }}>
                      <span style={{ flex: 1 }}>{t('console.huaweiLoginRequired')}</span>
                      <button onClick={loginHuawei}
                        style={{ padding: '3px 10px', fontSize: 11, borderRadius: 'var(--radius-sm)',
                          border: '0.5px solid var(--accent)', background: 'var(--accent)', color: '#fff', cursor: 'pointer' }}>
                        {t('console.loginHuawei')}
                      </button>
                    </div>
                  )}
                  {isHarmonyPlatform() && huaweiAccount && (
                    <div style={{ fontSize: 10, color: 'var(--text-tertiary)', padding: '0 2px' }}>
                      {t('console.aiVerified')}
                    </div>
                  )}
                  {pendingImages.length > 0 && (
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      {pendingImages.map((src, i) => (
                        <div key={i} style={{ position: 'relative' }}>
                          <img src={src} alt="" style={{ width: 40, height: 40, objectFit: 'cover',
                            borderRadius: 'var(--radius-sm)', border: '0.5px solid var(--border-tertiary)' }} />
                          <button onClick={() => removePendingImage(i)} title={t('console.removeImage')}
                            style={{ position: 'absolute', top: -5, right: -5, width: 15, height: 15,
                              borderRadius: '50%', padding: 0, lineHeight: 1, fontSize: 10,
                              background: 'var(--bg-tertiary)', border: '0.5px solid var(--border-tertiary)',
                              color: 'var(--text-secondary)', cursor: 'pointer',
                              display: 'flex', alignItems: 'center', justifyContent: 'center' }}>×</button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
                    <button onClick={() => fileInputRef.current?.click()} title={t('console.attachImage')}
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 32, height: 28,
                        flexShrink: 0, border: '0.5px solid var(--border-tertiary)', borderRadius: 'var(--radius-sm)',
                        background: 'var(--bg-primary)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                      <ImagePlus size={14} />
                    </button>
                    <input ref={fileInputRef} type="file" accept="image/*" multiple
                      style={{ display: 'none' }} onChange={handleImageSelect} />
                    <textarea ref={inputRef} className="fill"
                      value={chatInput} onChange={(e) => setChatInput(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat() } }}
                      placeholder={t('console.aiPlaceholder')} rows={1}
                      style={{ resize: 'none', minHeight: 28, maxHeight: 80, fontSize: 12, padding: '4px 8px',
                        border: '0.5px solid var(--border-tertiary)', borderRadius: 'var(--radius-sm)',
                        background: 'var(--bg-primary)', color: 'var(--text-primary)',
                        fontFamily: 'inherit', outline: 'none', lineHeight: 1.4 }} />
                    {streaming ? (
                      <button onClick={stopChat} title={t('console.stop')}
                        style={{ display: 'flex', alignItems: 'center', gap: 3, padding: '4px 10px', fontSize: 12,
                          border: '0.5px solid var(--danger, #ef4444)', borderRadius: 'var(--radius-sm)',
                          background: 'transparent', color: 'var(--danger, #ef4444)', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                        <Square size={12} /> {t('console.stop')}
                      </button>
                    ) : (
                      <button onClick={sendChat}
                        disabled={(!chatInput.trim() && pendingImages.length === 0) || streaming}
                        title={t('console.send')}
                        style={{ display: 'flex', alignItems: 'center', gap: 3, padding: '4px 10px', fontSize: 12, border: 'none',
                          borderRadius: 'var(--radius-sm)',
                          background: (chatInput.trim() || pendingImages.length > 0) ? 'var(--accent)' : 'var(--bg-tertiary)',
                          color: (chatInput.trim() || pendingImages.length > 0) ? '#fff' : 'var(--text-tertiary)',
                          cursor: (chatInput.trim() || pendingImages.length > 0) ? 'pointer' : 'default', whiteSpace: 'nowrap' }}>
                        <Send size={12} /> {t('console.send')}
                      </button>
                    )}
                  </div>
                </div>
              ) : mode === 'terminal' ? (
                <div style={{ padding: '4px 8px', display: 'flex', gap: 6 }}>
                  <textarea
                    ref={termInputRef}
                    className="fill"
                    value={termInput}
                    onChange={(e) => setTermInput(e.target.value)}
                    onKeyDown={(e) => historyKeyHandler(e, termHist, termHistIdx, setTermHistIdx, setTermInput, runTerminal)}
                    placeholder={pyReady ? '>>> Python code here' : 'Loading Python…'}
                    rows={1}
                    style={{
                      resize: 'none', minHeight: 28, maxHeight: 80, fontSize: 12, padding: '4px 8px',
                      border: '0.5px solid var(--border-tertiary)', borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg-primary)', color: 'var(--text-primary)',
                      fontFamily: 'var(--font-mono)', outline: 'none', lineHeight: 1.4,
                    }}
                  />
                  <button onClick={runTerminal} disabled={!pyReady}
                    style={{ padding: '0 12px', fontSize: 12, border: 'none',
                      borderRadius: 'var(--radius-sm)', whiteSpace: 'nowrap',
                      background: pyReady ? 'var(--accent)' : 'var(--bg-tertiary)',
                      color: pyReady ? '#fff' : 'var(--text-tertiary)',
                      cursor: pyReady ? 'pointer' : 'default' }}>
                    {t('console.run')}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
