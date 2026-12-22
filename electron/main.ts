import { app, BrowserWindow, ipcMain, nativeTheme, dialog, Menu, protocol, net, shell } from 'electron'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { optimize3d, convertVector, pingSidecar, fitCurve, exportStruct, molToSvg, embedDfig, decodeDfig } from './chemSidecar'
import { writeProject, readProject, type ProjectData } from './projectDb'
import { insertPngIntoSlide } from './pptInsert'
import { setupAutoUpdater, registerUpdateIpc } from './update'
import { registerAgentIpc, maybeForceStartAgentServer, stopAgentServer } from './agentServer'
// Dev-only escape hatch for sandboxed/CI shells (e.g. some remote or
// containerized dev environments) where Electron's GPU process cannot
// initialize — it crashes with "GPU process isn't usable. Goodbye." and the
// whole app aborts. Setting CTT_NO_SANDBOX=1 disables the sandbox and the GPU
// process (software rendering fallback) so the app still launches. No effect
// in normal dev or production, where the env var is unset.
if (process.env.CTT_NO_SANDBOX === '1') {
  app.commandLine.appendSwitch('no-sandbox')
  app.commandLine.appendSwitch('disable-gpu')
}

// Local, offline Pyodide is served to the renderer through this privileged
// custom scheme. A normal file:// fetch of the .wasm / .zip is blocked in
// packaged apps, so we remap `cttpy://app/*` to the on-disk Pyodide folder and
// let Chromium stream the bytes. `registerSchemesAsPrivileged` MUST run before
// the app is ready.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'cttpy',
    privileges: {
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
])

// Single instance lock
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
}

let mainWindow: BrowserWindow | null = null

/** A `.ctt` path the OS asked us to open before the renderer was ready
 *  (e.g. macOS `open-file` firing before `app.ready`, or a file dropped on
 *  the dock while the app was launching). Flushed to the renderer once the
 *  window exists and has finished loading. */
let pendingOpenPath: string | null = null

/** Set once the user has confirmed a close/quit, so subsequent `close` and
 *  `before-quit` events no longer block. Module-scoped so the `before-quit`
 *  handler (registered at the bottom of this file) can read it. */
let closeConfirmed = false
/** Whether the active close is part of an app quit (Cmd+Q / Quit menu). */
let isQuitting = false

/** Path of the `.ctt` the current project was last saved to or opened from.
 *  When set, a normal "Save" overwrites it directly instead of re-prompting
 *  for a location. Cleared when the project becomes unsaved-to-anywhere. */
let currentProjectPath: string | null = null

/** Set when the app was launched by the OS directly opening a `.ctt` file
 *  (double-click / dock-drop / startup argv). When true, the renderer should
 *  NOT show the cold-start welcome screen, since a project is already coming. */
let launchedWithFile = false

/** Plugin-contributed native menu items, pushed by the renderer after plugins load. */
interface PluginMenuContrib {
  menu: string
  label: string
  commandId: string
  accelerator?: string
  separatorBefore?: boolean
}
let pluginMenuContribs: PluginMenuContrib[] = []

/**
 * Localised native-menu labels, pushed by the renderer over 'menu:labels'
 * (see `src/lib/nativeMenuLabels.ts`). The application menu is built here in
 * the main process, which cannot read the user's UI language — that lives in
 * the renderer's localStorage. Electron's own `role:` labels follow the *OS*
 * locale, so without this push the whole bar stayed English regardless of the
 * language chosen in Preferences.
 *
 * Main therefore never hardcodes a language: every visible string goes through
 * `L(key, englishFallback)`, which prefers the renderer-supplied translation
 * and falls back to the English literal (so the menu is complete and sensible
 * before the renderer boots, and stays so if the IPC never arrives).
 */
let menuLabels: Record<string, string> = {}

/** Resolve a menu label: renderer translation → English fallback literal. */
function L(key: string, fallback: string): string {
  const v = menuLabels[key]
  return typeof v === 'string' && v.trim().length > 0 ? v : fallback
}

/**
 * i18n key for a document type's File ▸ New label. Built-in types map straight
 * onto `menubar.<type>`; the Flow viewer's doc type is spelled `flowviewer`
 * internally but keeps the shorter `menubar.flow` key (matching WebMenuBar).
 * Unknown (third-party) types simply miss in `menuLabels`, so `L()` falls back
 * to whatever label the renderer pushed — the plugin's own name.
 */
function docTypeMenuKey(type: string): string {
  return `menubar.${type === 'flowviewer' ? 'flow' : type}`
}

// Document types offered under File ▸ New. Defaults to the five built-ins; the
// renderer replaces this with the full registry-driven list (including the
// built-in Diagram plugin) once plugins have loaded, via 'menu:doc-types'.
let creatableDocTypes: { type: string; label: string }[] = [
  { type: 'sheet', label: 'Sheet' },
  { type: 'graph', label: 'Graph' },
  { type: 'sketch', label: 'Sketch' },
  { type: 'molecule', label: 'Molecule' },
  { type: 'canvas', label: 'Canvas' },
]

// ── File-path IPC allowlist ─────────────────────────────────────────────
// With nodeIntegration OFF, the file-path IPC handlers below are the ONLY
// filesystem access the renderer has. A successful XSS in the page could call
// them with arbitrary paths, so every path must resolve inside a
// user-approved root (seeded by native dialogs) or, for plugins, match a
// previously-chosen exact path. The sets are persisted to userData so
// "open recent" / plugin reload keep working across app restarts — only
// paths the user explicitly picked via a dialog ever enter the trust store.
function trustFilePath() {
  return path.join(app.getPath('userData'), 'trusted-paths.json')
}
let trustedRoots = new Set<string>()
let trustedPluginPaths = new Set<string>()

function loadTrust() {
  try {
    const raw = readFileSync(trustFilePath(), 'utf-8')
    const j = JSON.parse(raw) as { roots?: string[]; plugins?: string[] }
    if (Array.isArray(j.roots)) trustedRoots = new Set(j.roots)
    if (Array.isArray(j.plugins)) trustedPluginPaths = new Set(j.plugins)
  } catch {
    /* no trust file yet — start empty */
  }
}
function saveTrust() {
  try {
    writeFileSync(trustFilePath(), JSON.stringify({ roots: [...trustedRoots], plugins: [...trustedPluginPaths] }))
  } catch {
    /* best-effort */
  }
}
/** True iff `target` resolves to `root` or a descendant of it (blocks `../`). */
function resolveWithin(root: string, target: string): boolean {
  const r = path.resolve(root)
  const t = path.resolve(target)
  return t === r || t.startsWith(r + path.sep)
}
function isTrustedPath(p: string): boolean {
  return [...trustedRoots].some((r) => resolveWithin(r, p))
}
/** Record a user-approved directory (derived from a file/dir the user picked). */
function trustDirOf(p: string) {
  try {
    trustedRoots.add(path.dirname(path.resolve(p)))
    saveTrust()
  } catch {
    /* best-effort */
  }
}
/** Record a user-approved plugin file path (exact match required on read). */
function trustPlugin(p: string) {
  try {
    trustedPluginPaths.add(path.resolve(p))
    saveTrust()
  } catch {
    /* best-effort */
  }
}

/** Relay a native-menu command to the renderer, which owns the stores. */
function sendAction(action: string) {
  mainWindow?.webContents.send('menu:action', action)
}

function showAbout() {
  dialog.showMessageBox({
    type: 'info',
    title: L('appmenu.about', 'About ChemThisTry'),
    message: 'ChemThisTry',
    detail:
      L('appmenu.tagline', 'All-in-One Scientific Visualization Workstation') +
      '\n' +
      L('appmenu.version', 'Version') +
      ' ' +
      app.getVersion(),
  })
}

/** Open a `.ctt` project that the OS handed us (double-click / drag-to-dock /
 *  `second-instance` argv). The user explicitly chose this file, so we trust
 *  its directory for subsequent reads (mirroring the native Open dialog) and
 *  then ask the renderer to load it via the `project:open-path` IPC. If the
 *  renderer isn't ready yet, the path is queued in `pendingOpenPath`. */
function openCttAtPath(p: string) {
  if (!p.toLowerCase().endsWith('.ctt')) return
  trustDirOf(p)
  if (mainWindow && mainWindow.webContents) {
    if (mainWindow.webContents.isLoading()) {
      // Wait until the renderer can actually receive the IPC.
      mainWindow.webContents.once('did-finish-load', () => {
        mainWindow?.webContents.send('project:open-path', p)
      })
    } else {
      mainWindow.webContents.send('project:open-path', p)
    }
  } else {
    pendingOpenPath = p
  }
}

function buildAppMenu(): Menu {
  const isMac = process.platform === 'darwin'
  const template: Electron.MenuItemConstructorOptions[] = []

  // On macOS the first menu is the app menu (About / Services / Quit …).
  // `role:` items keep their native behaviour; supplying an explicit `label`
  // overrides Electron's OS-locale string with the in-app language.
  if (isMac) {
    template.push({
      label: 'ChemThisTry',
      submenu: [
        { role: 'about', label: L('appmenu.about', 'About ChemThisTry') },
        { type: 'separator' },
        { role: 'services', label: L('appmenu.services', 'Services') },
        { type: 'separator' },
        { role: 'hide', label: L('appmenu.hide', 'Hide ChemThisTry') },
        { role: 'hideOthers', label: L('appmenu.hideOthers', 'Hide Others') },
        { role: 'unhide', label: L('appmenu.unhide', 'Show All') },
        { type: 'separator' },
        { role: 'quit', label: L('appmenu.quit', 'Quit ChemThisTry') },
      ],
    })
  }

  const fileSub: Electron.MenuItemConstructorOptions[] = [
    {
      // Top-level "New Project…" — distinct from the "New ▸ …" submenu (which
      // creates a single document of a given type). Opens the project wizard.
      label: L('appmenu.newProject', 'New Project…'),
      click: () => sendAction('new-project'),
    },
    { type: 'separator' },
    {
      label: L('appmenu.new', 'New'),
      submenu: creatableDocTypes.map((d) => ({
        // Resolve through i18n (falling back to the label the renderer pushed)
        // so the New submenu follows a language change immediately.
        label: L(docTypeMenuKey(d.type), d.label),
        click: () => sendAction(`new:${d.type}`),
      })),
    },
    { type: 'separator' },
    {
      label: L('menubar.openProject', 'Open Project…'),
      accelerator: 'CmdOrCtrl+O',
      click: () => sendAction('open'),
    },
    // Generic Import… : one native dialog covering every supported format;
    // the renderer routes the picked file(s) by extension to the owning
    // module (Sketcher / Moleculer / DataViewer / Canvas / Articler) — the
    // exact same routing drag-and-drop uses (src/lib/importFiles.ts).
    {
      label: L('menubar.import', 'Import…'),
      accelerator: 'CmdOrCtrl+I',
      click: () => sendAction('import-file'),
    },
    // Extract Data reads a dFIG payload hidden in a figure and lets the user
    // open each embedded piece (curves / structures / context) as a document.
    {
      label: L('menubar.extractData', 'Extract Data'),
      accelerator: 'CmdOrCtrl+Shift+I',
      click: () => sendAction('extract-data'),
    },
    { type: 'separator' },
    { label: L('menubar.saveProject', 'Save'), accelerator: 'CmdOrCtrl+S', click: () => sendAction('save') },
    {
      label: L('appmenu.saveAs', 'Save As…'),
      accelerator: 'CmdOrCtrl+Shift+S',
      click: () => sendAction('saveAs'),
    },
    { type: 'separator' },
    // Close the active tab/page. Registered with Cmd/Ctrl+W as a global
    // shortcut. IMPORTANT: on macOS we must NOT use role:'close' for the
    // window-close item — Electron auto-binds Cmd+W to role:'close' and an
    // empty accelerator cannot undo that, so Cmd+W would close the whole
    // window. We keep Cmd+W exclusively for Close Tab below.
    {
      label: L('appmenu.closeTab', 'Close Tab'),
      accelerator: 'CmdOrCtrl+W',
      click: () => sendAction('close-tab'),
    },
    { type: 'separator' },
    // On macOS the app menu already has About/Quit, so the File menu just ends
    // here (a trailing separator is hidden by the OS). On other platforms we
    // keep an Exit item.
    isMac ? { type: 'separator' } : { label: L('appmenu.exit', 'Exit'), role: 'quit' },
  ]
  template.push({ label: L('appmenu.file', 'File'), submenu: fileSub })

  // NOTE: Undo/Redo intentionally have NO accelerator here. The Canvas viewer
  // keeps its own independent undo history and intercepts Ctrl/Cmd+Z via
  // stopPropagation; a native accelerator would steal the key event from the
  // page and break in-canvas undo. The renderer's global keydown still handles
  // Ctrl/Cmd+Z for the document-wide history.
  const editSub: Electron.MenuItemConstructorOptions[] = [
    { label: L('menubar.undo', 'Undo'), click: () => sendAction('undo') },
    { label: L('menubar.redo', 'Redo'), click: () => sendAction('redo') },
    { type: 'separator' },
    { role: 'cut', label: L('appmenu.cut', 'Cut') },
    { role: 'copy', label: L('appmenu.copy', 'Copy') },
    { role: 'paste', label: L('appmenu.paste', 'Paste') },
    { role: 'delete', label: L('appmenu.delete', 'Delete') },
    { type: 'separator' },
    { role: 'selectAll', label: L('appmenu.selectAll', 'Select All') },
    // Application preferences (plugin management lives here). Cmd/Ctrl+, is
    // the conventional shortcut; the renderer opens the Preferences modal.
    { type: 'separator' },
    {
      label: L('appmenu.preferences', 'Preferences'),
      accelerator: 'CmdOrCtrl+,',
      click: () => sendAction('preferences'),
    },
  ]
  template.push({ label: L('appmenu.edit', 'Edit'), submenu: editSub })

  const viewSub: Electron.MenuItemConstructorOptions[] = [
    { label: L('menubar.toggleTheme', 'Toggle Theme'), click: () => sendAction('toggle-theme') },
    {
      label: L('menubar.splitPane', 'Split Pane'),
      accelerator: 'CmdOrCtrl+\\',
      click: () => sendAction('split-pane'),
    },
    { type: 'separator' },
    // `role: 'reload'` defaults to Cmd/Ctrl+R, which would be swallowed by the
    // app menu before the renderer ever saw it — and the canvas uses
    // Cmd/Ctrl+R for "align text right" (with Cmd/Ctrl+L / E for left /
    // centre). Move reload to the conventional hard-reload combination so the
    // editor keeps both the reload escape hatch and the text-alignment keys.
    { role: 'reload', label: L('appmenu.reload', 'Reload'), accelerator: 'CmdOrCtrl+Shift+R' },
    { role: 'toggleDevTools', label: L('appmenu.devTools', 'Toggle Developer Tools') },
    { type: 'separator' },
    { role: 'resetZoom', label: L('appmenu.resetZoom', 'Reset Zoom') },
    { role: 'zoomIn', label: L('appmenu.zoomIn', 'Zoom In'), accelerator: 'CmdOrCtrl+=' },
    { role: 'zoomOut', label: L('appmenu.zoomOut', 'Zoom Out'), accelerator: 'CmdOrCtrl+-' },
    { type: 'separator' },
    { role: 'togglefullscreen', label: L('appmenu.fullScreen', 'Toggle Full Screen') },
  ]
  template.push({ label: L('appmenu.view', 'View'), submenu: viewSub })

  const windowSub: Electron.MenuItemConstructorOptions[] = [
    { role: 'minimize', label: L('appmenu.minimize', 'Minimize') },
    // The standard "maximize" toggle:
    //  - macOS: role 'zoom' (the green-traffic-light maximize)
    //  - Win/Linux: no standard role, so do it explicitly.
    ...(isMac
      ? [{ label: L('appmenu.zoomWindow', 'Zoom'), role: 'zoom' as const }]
      : [
          {
            label: L('appmenu.maximize', 'Maximize'),
            click: () => mainWindow?.maximize(),
          },
        ]),
    // After Minimize, the window goes to the dock (macOS) / taskbar (Win).
    // There is no stock menu role that un-minimizes it, so provide an explicit
    // "Restore" that brings the window back and focuses it. This is the
    // counterpart to Minimize the user expected.
    {
      label: L('appmenu.restoreWindow', 'Restore Window'),
      click: () => {
        mainWindow?.restore()
        mainWindow?.show()
        mainWindow?.focus()
      },
    },
    ...(isMac
      ? [
          { type: 'separator' as const },
          // Custom (non-role) item so it does NOT auto-bind Cmd+W — that key is
          // reserved for Close Tab in the File menu.
          {
            label: L('appmenu.closeWindow', 'Close Window'),
            click: () => mainWindow?.close(),
          },
          { type: 'separator' as const },
          {
            label: L('appmenu.bringAllFront', 'Bring All to Front'),
            role: 'front' as const,
          },
        ]
      : [
          { type: 'separator' as const },
          { role: 'close' as const, label: L('appmenu.close', 'Close') },
        ]),
  ]
  template.push({ label: L('appmenu.window', 'Window'), submenu: windowSub })

  const helpSub: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? []
      : [{ label: L('appmenu.about', 'About ChemThisTry'), click: () => showAbout() }]),
    {
      label: L('appmenu.documentation', 'Documentation'),
      accelerator: 'F1',
      click: () => sendAction('help:show'),
    },
  ]
  template.push({ label: L('appmenu.help', 'Help'), submenu: helpSub })

  // Plugin-contributed items live under a dedicated "Plugins" section. Items
  // are pushed by the renderer (after plugins load) via the 'menu:contribs'
  // IPC channel; each click relays the command id back to the renderer, which
  // runs it through runCommand().
  if (pluginMenuContribs.length > 0) {
    const pluginSub: Electron.MenuItemConstructorOptions[] = []
    for (const c of pluginMenuContribs) {
      if (c.separatorBefore) pluginSub.push({ type: 'separator' })
      pluginSub.push({
        label: c.label,
        accelerator: c.accelerator as Electron.Accelerator | undefined,
        click: () => sendAction(c.commandId),
      })
    }
    template.push({ label: L('appmenu.plugins', 'Plugins'), submenu: pluginSub })
  }

  return Menu.buildFromTemplate(template)
}

function createWindow() {
  const isMac = process.platform === 'darwin'
  // Reset quit/close flags for this window instance. (Module-scoped so the
  // `before-quit` handler can read them; reset here so a re-created window —
  // e.g. after the app is re-activated with no windows open — starts fresh.)
  closeConfirmed = false
  isQuitting = false
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    titleBarStyle: isMac ? 'hidden' : 'default',
    // On macOS use a vibrancy material so the top bar can be translucent
    // (the renderer paints it with a transparent background). The window
    // background stays transparent so vibrancy shows through.
    backgroundColor: isMac ? '#00000000' : '#ffffff',
    vibrancy: isMac ? 'sidebar' : undefined,
    icon: path.join(__dirname, '../../build/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      // Security hardening (2026-07-14): isolate the renderer from Node and
      // expose only a minimal, contextBridge-mediated API from preload.ts.
      // With nodeIntegration off, the file-path IPC handlers below MUST be
      // path-whitelisted (see trustedRoots / trustedPluginPaths).
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  // TEMP DIAGNOSTIC (Pyodide debug): relay renderer console + crashes to the
  // terminal so the user can paste the real error. Remove after fix.
  mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    console.log(`[renderer:${level}] ${message}${sourceId ? ` (${sourceId}:${line})` : ''}`)
  })
  mainWindow.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL) => {
    console.log(`[did-fail-load] ${errorCode} ${errorDescription} ${validatedURL}`)
  })

  // Load renderer: dev server in dev, built file in production
  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  // Fullscreen state is observed by the renderer so the custom title bar
  // (MenuBar.tsx) can collapse its left padding to 0 when the OS traffic-light
  // gutter disappears. Bridge via IPC: invoke for the initial state, then
  // push on every transition. Renderer subscribes via window.electron.ipcRenderer.
  ipcMain.handle('window:is-fullscreen', () => !!mainWindow?.isFullScreen())
  const pushFs = (b: boolean) => {
    mainWindow?.webContents.send('window:fullscreen-changed', b)
  }
  mainWindow.on('enter-full-screen', () => pushFs(true))
  mainWindow.on('leave-full-screen', () => pushFs(false))

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // Intercept window close to warn about unsaved changes.
  // Sends 'app:before-close' to the renderer; renderer replies with
  // 'app:confirm-close' { hasUnsaved: boolean }. `closeConfirmed` /
  // `isQuitting` are module-scoped (declared above) so the `before-quit`
  // handler can read them.
  mainWindow.on('close', (event) => {
    if (closeConfirmed || !mainWindow) return
    event.preventDefault()
    mainWindow.webContents.send('app:before-close')
  })

  // Handle renderer's close confirmation response. When the close was part of
  // an app quit (Cmd+Q), re-invoke `app.quit()` to resume the quit that we
  // paused in `before-quit`; otherwise just close the window.
  ipcMain.on('app:confirm-close', async (_event, hasUnsaved: boolean) => {
    if (!mainWindow) return
    const finish = () => {
      closeConfirmed = true
      if (isQuitting) {
        // Resume the quit sequence we paused in `before-quit`.
        app.quit()
      } else {
        mainWindow?.close()
      }
    }
    if (!hasUnsaved) {
      finish()
      return
    }
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Unsaved Changes',
      message: 'You have unsaved changes. Save before quitting?',
      detail: 'Unsaved changes will be lost if you quit without saving.',
      buttons: ['Save', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    })
    if (response === 0) {
      // Save, then close/quit.
      mainWindow.webContents.send('app:save-project')
      finish()
    } else if (response === 1) {
      // Don't Save
      finish()
    }
    // Cancel → do nothing (quit stays paused, window stays open).
    // Reset the quit flag so a later normal window-close behaves normally.
    isQuitting = false
  })
}

app.whenReady().then(() => {
  // Restore the persisted path-allowlist before any IPC handler can fire.
  loadTrust()

  // Serve the local Pyodide distribution (offline Python) to the renderer.
  // `cttpy://app/<file>` → <pyodideDir>/<file>, where pyodideDir is the copied
  // dist in `public/pyodide` during dev and `process.resourcesPath/pyodide`
  // (from extraResources) in the packaged app. Chromium's file:// fetch sets
  // the correct Content-Type (e.g. application/wasm), so instantiateStreaming
  // works over the remapped scheme.
  const isDev = !!process.env.ELECTRON_RENDERER_URL
  const pyodideDir = isDev
    ? path.join(app.getAppPath(), 'pyodide-dist')
    : path.join(process.resourcesPath, 'pyodide')
  protocol.handle('cttpy', async (request) => {
    try {
      const reqPath = new URL(request.url).pathname
      // Strip a leading slash and prevent path traversal.
      const rel = path
        .normalize(reqPath)
        .replace(/^(\.\.[/\\])+/, '')
        .replace(/^[/\\]+/, '')
      const abs = path.join(pyodideDir, rel)
      if (!abs.startsWith(pyodideDir)) {
        return new Response('Forbidden', { status: 403 })
      }
      // The renderer runs at http://localhost:5173 in dev (and file:// when
      // packaged), so fetching cttpy:// is CROSS-ORIGIN. net.fetch of a file://
      // URL returns a Response with no CORS headers, which Chromium then blocks.
      // Re-emit the body/stream with permissive CORS headers while preserving
      // the file's Content-Type (e.g. application/wasm for instantiateStreaming).
      const res = await net.fetch('file://' + abs)
      const headers = new Headers(res.headers)
      headers.set('Access-Control-Allow-Origin', '*')
      headers.set('Cross-Origin-Resource-Policy', 'cross-origin')
      return new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers,
      })
    } catch {
      return new Response('Not Found', { status: 404 })
    }
  })

  // Plugins push their native-menu contributions here after loading. We store
  // them and rebuild the application menu so the "Plugins" section appears.
  ipcMain.on('menu:contribs', (_e, contribs: PluginMenuContrib[]) => {
    pluginMenuContribs = Array.isArray(contribs) ? contribs : []
    if (mainWindow) Menu.setApplicationMenu(buildAppMenu())
  })

  // The renderer pushes the resolved menu labels for the active UI language
  // here (see `src/lib/nativeMenuLabels.ts`). The menu is built in this
  // process, which cannot read the renderer's language, and Electron's own
  // `role:` labels follow the OS locale — so without this the bar would stay
  // English forever. Store the record and rebuild so the change is live.
  ipcMain.on('menu:labels', (_e, labels: Record<string, string>) => {
    menuLabels = labels && typeof labels === 'object' ? labels : {}
    if (mainWindow) Menu.setApplicationMenu(buildAppMenu())
  })

  // The renderer pushes the registry-driven list of creatable document types
  // (built-in + plugin doc types such as Diagram). We adopt it into the File ▸
  // New submenu so a new plugin document type automatically gets a New entry.
  // Labels arrive already localised by the renderer.
  ipcMain.on('menu:doc-types', (_e, list: { type: string; label: string }[]) => {
    if (Array.isArray(list) && list.length > 0) creatableDocTypes = list
    if (mainWindow) Menu.setApplicationMenu(buildAppMenu())
  })

  // Forward theme changes to native window
  ipcMain.on('theme:changed', (_e, theme: 'light' | 'dark' | 'system') => {
    if (!mainWindow) return
    const isDark =
      theme === 'dark' ||
      (theme === 'system' &&
        nativeTheme.shouldUseDarkColors)
    nativeTheme.themeSource = theme
    // Keep the window background transparent on macOS so vibrancy (set at
    // creation) survives theme switches; only set an opaque color elsewhere.
    if (process.platform !== 'darwin') {
      mainWindow?.setBackgroundColor(isDark ? '#1e1e1e' : '#ffffff')
    }
  })

  // Save a Moleculer scene as a .mlcl file (JSON envelope: structure + view).
  ipcMain.handle('molecule:saveFile', async (_e, payload: { defaultName: string; content: string }) => {
    if (!mainWindow) return null
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: payload.defaultName || 'molecule.mlcl',
      filters: [{ name: 'ChemThisTry Molecule', extensions: ['mlcl'] }],
    })
    if (canceled || !filePath) return null
    await fs.writeFile(filePath, payload.content, 'utf-8')
    return filePath
  })

  // Real 3D embedding + MMFF/UFF minimization via the native Python RDKit
  // sidecar (the in-browser RDKit.js MinimalLib cannot do this). Returns the
  // optimized structure as SDF + XYZ, or { ok:false, error } on failure.
  ipcMain.handle(
    'molecule:optimize3d',
    async (_e, molfile: string): Promise<{ ok: true; sdf: string; xyz: string } | { ok: false; error: string }> => {
      if (typeof molfile !== 'string' || !molfile.trim()) {
        return { ok: false, error: 'empty molfile' }
      }
      try {
        const r = await optimize3d(molfile)
        return { ok: true, sdf: r.sdf, xyz: r.xyz }
      } catch (err) {
        return { ok: false, error: (err as Error)?.message ?? String(err) }
      }
    }
  )

  // Persist the whole project to a .ctt file (SQLite database). The renderer
  // sends the structured project object; the DB layer writes a normalized
  // schema (meta / docs / datasets / panes) — see electron/projectDb.ts.
  ipcMain.handle('project:save', async (_e, data: ProjectData, saveAs?: boolean) => {
    if (!mainWindow) return null
    // A normal save (not "Save As") with a known .ctt path overwrites that
    // file directly — no save dialog. Only prompt when there's no path yet
    // (fresh project) or the file vanished, or the user asked for "Save As".
    if (!saveAs && currentProjectPath && existsSync(currentProjectPath)) {
      writeProject(currentProjectPath, data)
      return currentProjectPath
    }
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: currentProjectPath ? path.basename(currentProjectPath) : 'project.ctt',
      filters: [{ name: 'ChemThisTry Project', extensions: ['ctt'] }],
    })
    if (canceled || !filePath) return null
    writeProject(filePath, data)
    trustDirOf(filePath)
    currentProjectPath = filePath
    return filePath
  })

  // Load a .ctt project (SQLite) — or a legacy JSON envelope / .json file —
  // and return the reconstructed project object.
  ipcMain.handle('project:load', async () => {
    if (!mainWindow) return null
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'ChemThisTry Project', extensions: ['ctt', 'json'] }],
    })
    if (canceled || filePaths.length === 0) return null
    try {
      const data = readProject(filePaths[0])
      trustDirOf(filePaths[0])
      currentProjectPath = filePaths[0]
      return { path: filePaths[0], data }
    } catch (err) {
      return { path: filePaths[0], error: (err as Error)?.message ?? String(err) }
    }
  })

  // Generic Import… file picker: one native dialog covering every format the
  // renderer's extension router (src/lib/importFiles.ts) understands. The
  // picked file's bytes come back as base64 (binary-safe: images, .cdx and
  // .vesta are binary) plus its name — the renderer rebuilds a File object
  // and runs it through the same router as drag-and-drop. No per-module
  // dialogs, no manual type choice needed.
  ipcMain.handle('file:pickForImport', async () => {
    if (!mainWindow) return null
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'All Supported', extensions: ['cif', 'pdb', 'xyz', 'mol', 'mol2', 'sdf', 'pqr', 'mlcl', 'gjf', 'vesta', 'vasp', 'poscar', 'contcar', 'cdx', 'cdxml', 'smi', 'smiles', 'rxn', 'inchi', 'ket', 'cml', 'csv', 'tsv', 'tab', 'txt', 'dat', 'prn', 'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'tif', 'tiff', 'md', 'markdown'] },
        { name: 'Molecule / Crystal', extensions: ['cif', 'pdb', 'xyz', 'mol', 'mol2', 'sdf', 'pqr', 'mlcl', 'gjf', 'vesta', 'vasp', 'poscar', 'contcar'] },
        { name: 'Structure Sketch', extensions: ['cdx', 'cdxml', 'smi', 'smiles', 'rxn', 'inchi', 'ket', 'cml'] },
        { name: 'Data', extensions: ['csv', 'tsv', 'tab', 'txt', 'dat', 'prn'] },
        { name: 'Image', extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'tif', 'tiff'] },
        { name: 'Article', extensions: ['md', 'markdown'] },
        { name: 'All', extensions: ['*'] },
      ],
    })
    if (canceled || filePaths.length === 0) return null
    const picked: Array<{ path: string; name: string; base64: string }> = []
    for (const p of filePaths) {
      try {
        const buf = await fs.readFile(p)
        picked.push({ path: p, name: path.basename(p), base64: buf.toString('base64') })
      } catch (err) {
        console.error('[import] failed to read', p, err)
      }
    }
    return picked
  })

  // Pick a figure file for File ▸ Extract Data. Only dFIG-capable containers
  // are listed; bytes come back as base64 for the sidecar decoder.
  ipcMain.handle('file:pickForExtract', async () => {
    if (!mainWindow) return null
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [
        { name: 'dFIG Figures', extensions: ['svg', 'png', 'pdf', 'dfigz'] },
        { name: 'All', extensions: ['*'] },
      ],
    })
    if (canceled || filePaths.length === 0) return null
    const buf = await fs.readFile(filePaths[0])
    return { name: path.basename(filePaths[0]), base64: buf.toString('base64') }
  })

  // Generic "save exported figure" writer. The renderer passes base64 so the
  // channel is binary-safe for PDF/EPS as well as text SVG. `filters` lets the
  // caller drive the native save dialog's file-type list.
  ipcMain.handle(
    'export:saveFile',
    async (
      _e,
      payload: { defaultName: string; base64: string; filters?: { name: string; extensions: string[] }[] }
    ) => {
      if (!mainWindow) return null
      const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
        defaultPath: payload.defaultName || 'figure',
        filters: payload.filters ?? [{ name: 'All Files', extensions: ['*'] }],
      })
      if (canceled || !filePath) return null
      await fs.writeFile(filePath, Buffer.from(payload.base64, 'base64'))
      return filePath
    }
  )

  // Render the Articler print HTML (#1113 PDF export) in a hidden
  // BrowserWindow and return `printToPDF` bytes as base64. The document is
  // fully self-contained (KaTeX fonts inlined, see articler/export/pdfFonts),
  // so no asset URLs or network access are involved. Page geometry (size,
  // margins, optional header/footer templates) arrives from the renderer's
  // ArticleLayout; Chromium's print engine owns pagination. The RESULT goes
  // back through the shared `export:saveFile` channel so the native save
  // dialog / filters UX is identical to every other export in the app.
  ipcMain.handle(
    'export:printToPdf',
    async (
      _e,
      payload: {
        html: string
        pageSize?: 'A4' | 'Letter'
        marginsIn?: { top: number; right: number; bottom: number; left: number }
        headerTemplate?: string
        footerTemplate?: string
      }
    ): Promise<{ ok: true; base64: string } | { ok: false; error: string }> => {
      let win: BrowserWindow | null = null
      const tmp = path.join(
        app.getPath('temp'),
        `ctt-print-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.html`,
      )
      try {
        await fs.writeFile(tmp, payload?.html ?? '', 'utf8')
        win = new BrowserWindow({
          show: false,
          webPreferences: {
            // The print document needs no scripting (KaTeX is pre-rendered).
            javascript: false,
            contextIsolation: true,
            nodeIntegration: false,
          },
        })
        await win.loadFile(tmp)
        const buf = await win.webContents.printToPDF({
          printBackground: true,
          pageSize: payload.pageSize === 'Letter' ? 'Letter' : 'A4',
          margins: payload.marginsIn ?? { top: 0.79, bottom: 0.79, left: 0.75, right: 0.75 },
          ...(payload.headerTemplate || payload.footerTemplate
            ? {
                displayHeaderFooter: true,
                headerTemplate: payload.headerTemplate ?? '<div></div>',
                footerTemplate: payload.footerTemplate ?? '<div></div>',
              }
            : {}),
        })
        return { ok: true, base64: buf.toString('base64') }
      } catch (err) {
        return { ok: false, error: (err as Error)?.message ?? String(err) }
      } finally {
        try {
          win?.destroy()
        } catch {
          /* already gone */
        }
        try {
          await fs.unlink(tmp)
        } catch {
          /* best-effort cleanup */
        }
      }
    }
  )

  // Drop the given PNG into the ACTIVE SLIDE of an already-running PowerPoint
  // (or WPS). Never creates a deck and never launches the app: when no supported
  // process is running the image is put on the clipboard so the user can paste.
  // See electron/pptInsert.ts for the platform scripts.
  ipcMain.handle(
    'ppt:insert',
    async (_e, payload: { base64: string }): Promise<{ ok: boolean; mode: string; message: string }> => {
      const base64 = payload?.base64 ?? ''
      const res = await insertPngIntoSlide(base64)
      return { ok: res.ok, mode: res.mode, message: res.message }
    }
  )

  // Convert an SVG string to a high-fidelity vector format (pdf / eps / png)
  // via the Python sidecar (cairosvg). Returns base64 bytes or an error.
  ipcMain.handle(
    'chem:convertVector',
    async (
      _e,
      payload: { svg: string; format: 'pdf' | 'eps' | 'png' | 'tiff'; dpi?: number }
    ): Promise<{ ok: true; base64: string } | { ok: false; error: string }> => {
      try {
        const base64 = await convertVector(payload.svg, payload.format, payload.dpi ?? 300)
        return { ok: true, base64 }
      } catch (err) {
        return { ok: false, error: (err as Error)?.message ?? String(err) }
      }
    }
  )

  // Depict a 2D MOL structure as SVG via the Python sidecar (native RDKit).
  // Used by the Canvas linkage feature to redraw a linked Sketcher figure.
  ipcMain.handle(
    'chem:molToSvg',
    async (
      _e,
      payload: { molfile: string; size?: number }
    ): Promise<{ ok: true; svg: string } | { ok: false; error: string }> => {
      try {
        const svg = await molToSvg(payload.molfile, payload.size ?? 400)
        return { ok: true, svg }
      } catch (err) {
        return { ok: false, error: (err as Error)?.message ?? String(err) }
      }
    }
  )

  // Embed exact graph data into an exported SVG / PNG / PDF via pydfig.
  ipcMain.handle(
    'chem:embedDfig',
    async (
      _e,
      payload: { carrier: 'svg' | 'png' | 'pdf'; svg?: string; data?: string; [key: string]: unknown }
    ): Promise<{ ok: true; svg?: string; data?: string } | { ok: false; error: string }> => {
      try {
        const embedded = await embedDfig(payload as { carrier: 'svg' | 'png' | 'pdf'; svg?: string; data?: string })
        return { ok: true, ...embedded }
      } catch (err) {
        return { ok: false, error: (err as Error)?.message ?? String(err) }
      }
    }
  )

  // Extract a dFIG payload hidden in an exported figure (SVG / PNG / PDF).
  // The renderer sends the picked file as base64; the sidecar auto-detects
  // the container and returns the payload + validation notes.
  ipcMain.handle(
    'chem:decodeDfig',
    async (_e, payload: { data: string; name: string }) => {
      try {
        return { ok: true, ...(await decodeDfig(payload)) }
      } catch (err) {
        return { ok: false, error: (err as Error)?.message ?? String(err) }
      }
    }
  )

  // Lightweight sidecar health check: reports whether Python + rdkit + cairosvg
  // are available, so the UI can enable/disable features accordingly.
  ipcMain.handle('chem:ping', async () => {
    try {
      return await pingSidecar()
    } catch (err) {
      return { ok: false, error: (err as Error)?.message ?? String(err) }
    }
  })

  // Nonlinear curve fitting via the Python sidecar (scipy curve_fit). The
  // payload is forwarded verbatim; errors propagate to the renderer.
  ipcMain.handle(
    'chem:fit',
    async (
      _e,
      payload: { x: number[]; y: number[]; model: string; p0?: number[]; custom?: string; name?: string; fix?: Record<string, number>; bounds?: Record<string, [number, number]> }
    ): Promise<import('../src/types').FitResult> => {
      return await fitCurve(payload)
    }
  )

  // Structural format export (PDB / CIF / XYZ / extXYZ / POSCAR / GEN / CFG …)
  // via the Python sidecar's ASE backend. The renderer supplies the live model's
  // atoms (+ unit cell for crystals); the sidecar writes the requested format.
  ipcMain.handle(
    'molecule:exportStruct',
    async (
      _e,
      payload: { format: string; atoms: [string, number, number, number][]; cell?: number[] | null; pbc?: boolean[] }
    ): Promise<{ ok: true; text: string } | { ok: false; error: string }> => {
      try {
        const text = await exportStruct(payload)
        return { ok: true, text }
      } catch (err) {
        return { ok: false, error: (err as Error)?.message ?? String(err) }
      }
    }
  )

  // Pick a plugin module file (.js / .mjs) via the native open dialog and
  // return both its path and text, so the renderer can import it in-session.
  ipcMain.handle('plugin:openFile', async () => {
    if (!mainWindow) return null
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [
        { name: 'Plugin Module', extensions: ['js', 'mjs'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    })
    if (canceled || filePaths.length === 0) return null
    try {
      const text = await fs.readFile(filePaths[0], 'utf-8')
      trustPlugin(filePaths[0])
      return { path: filePaths[0], text }
    } catch (err) {
      return { error: (err as Error)?.message ?? String(err) }
    }
  })

  // Silently read a previously-installed plugin file by path (used on startup
  // to re-load installed plugins across sessions).
  ipcMain.handle('plugin:readFile', async (_e, pluginPath: string) => {
    // Only allow paths the user previously chose via the open dialog
    // (persisted in trustedPluginPaths). Blocks arbitrary file reads.
    if (!trustedPluginPaths.has(path.resolve(pluginPath))) return null
    try {
      const text = await fs.readFile(pluginPath, 'utf-8')
      return { text }
    } catch {
      return null
    }
  })

  // ── Project File Browser ──────────────────────────────────────────────
  // List .ctt files and subdirectories in the working directory.
  ipcMain.handle('project:list-files', async (_e, dirPath: string) => {
    if (!isTrustedPath(dirPath)) return { error: 'access denied' }
    try {
      const entries = await fs.readdir(dirPath, { withFileTypes: true })
      const items: { name: string; path: string; isDir: boolean; size?: number; mtime?: number }[] = []
      for (const e of entries) {
        if (e.name.startsWith('.')) continue
        const full = path.join(dirPath, e.name)
        if (e.isDirectory()) {
          items.push({ name: e.name, path: full, isDir: true })
        } else if (e.isFile() && e.name.endsWith('.ctt')) {
          const stat = await fs.stat(full)
          items.push({ name: e.name, path: full, isDir: false, size: stat.size, mtime: stat.mtimeMs })
        }
      }
      // Directories first, then files, both alphabetical
      items.sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
        return a.name.localeCompare(b.name)
      })
      return { items }
    } catch {
      return { error: 'Unable to read directory' }
    }
  })

  // Pick a working directory via native dialog.
  ipcMain.handle('project:choose-dir', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory'],
      title: 'Choose Working Directory',
    })
    if (canceled || filePaths.length === 0) return null
    trustDirOf(filePaths[0])
    return { path: filePaths[0] }
  })

  // Delete a file from the working directory.
  ipcMain.handle('project:delete-file', async (_e, filePath: string) => {
    if (!isTrustedPath(filePath)) return { ok: false }
    try { await fs.unlink(filePath); return { ok: true } }
    catch { return { ok: false } }
  })

  // Load a project from a specific file path (used by the file browser and
  // the welcome screen's "Open recent" list).
  ipcMain.handle('project:load-path', async (_e, filePath: string) => {
    // The user explicitly picked this path (recent list or browser), so trust
    // its directory for subsequent reads — mirroring a native Open dialog.
    trustDirOf(filePath)
    if (!isTrustedPath(filePath)) return { path: filePath, error: 'access denied' }
    try {
      const data = readProject(filePath)
      currentProjectPath = filePath
      return { path: filePath, data }
    } catch (err) {
      return { path: filePath, error: String(err) }
    }
  })

  // Report whether the app launched directly into an opened file. The renderer
  // uses this to decide whether to show the cold-start welcome screen.
  ipcMain.handle('app:startup-info', async () => ({ openedFile: launchedWithFile }))

  // Hand the queued OS-opened `.ctt` path to the renderer on request. The
  // renderer *pulls* this once it has mounted (race-free), rather than the
  // main process pushing a `project:open-path` event that could arrive before
  // the renderer's listener is ready. Returns null when there is no pending
  // path (normal launch / already consumed).
  ipcMain.handle('app:take-open-path', async () => {
    const p = pendingOpenPath
    pendingOpenPath = null
    return p ?? null
  })

  // Clear the remembered save path (used when creating a brand-new project so
  // the first Save prompts for a location rather than overwriting a previous
  // file).
  ipcMain.handle('project:clear-path', async () => {
    currentProjectPath = null
    return { ok: true }
  })

  createWindow()
  // Agent bridge: register the Preferences-driven IPC (agent:set-enabled /
  // agent:status). CTT_AGENT_FORCE=1 starts the local HTTP server immediately
  // without the opt-in — dev/e2e only.
  registerAgentIpc()
  maybeForceStartAgentServer()
  // Auto-updater: register the renderer-driven IPC handlers and wire
  // electron-updater events to the 'update:status' channel. The renderer
  // triggers the first check once its listener is ready (avoids a lost-event
  // race on a fast machine).
  registerUpdateIpc()
  if (mainWindow) setupAutoUpdater(mainWindow)
  // Install the native application menu (File / Edit / View / Window / Help).
  // The menu lives in the main process; item clicks are forwarded to the
  // renderer via the 'menu:action' IPC channel, which dispatches to stores.
  Menu.setApplicationMenu(buildAppMenu())

  // Flush any `.ctt` path the OS asked us to open before the window existed
  // (e.g. a file dropped on the dock while launching). We only *mark* the
  // launch as file-opened here; the actual load is pulled by the renderer via
  // `app:take-open-path` once it has mounted (see App.tsx), which avoids a
  // push/event race. `pendingOpenPath` is left set so the renderer can consume
  // it.
  if (pendingOpenPath) {
    launchedWithFile = true
  }
  // On Linux / Windows the file path may arrive as a startup argv argument
  // when no other instance is running (the OS opens the app to host the file).
  // macOS routes this through the `open-file` event instead. Queue it for the
  // renderer to pull.
  if (process.platform !== 'darwin') {
    const argFile = process.argv.find((a) => a.toLowerCase().endsWith('.ctt'))
    if (argFile) {
      launchedWithFile = true
      pendingOpenPath = argFile
    }
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Remove the agent discovery file so stdio proxies see "not running" right
// after the app quits (also runs on the darwin path — will-quit precedes
// window-all-closed handling).
app.on('will-quit', () => {
  stopAgentServer()
})

// macOS quit guard. `app.quit()` (Cmd+Q / Quit menu) fires `before-quit`
// BEFORE the window `close` event. If we blocked the `close` event instead,
// the in-flight quit would be silently aborted and the app would survive in
// the dock. So we pause the quit HERE, ask the renderer about unsaved
// changes, and resume with `app.quit()` once confirmed. `before-quit`'s
// preventDefault is the documented, resumable way to defer a quit.
app.on('before-quit', (event) => {
  if (closeConfirmed) return
  isQuitting = true
  event.preventDefault()
  // Ask the renderer whether there are unsaved changes. It will reply on
  // 'app:confirm-close', which calls `app.quit()` again to resume.
  mainWindow?.webContents.send('app:before-close')
})

app.on('second-instance', (_event, argv) => {
  // Windows/Linux: when the user double-clicks a `.ctt` while the app is
  // already running, the OS launches a second process that hands the path to
  // us here via argv (the single-instance lock forwards it).
  const argFile = argv.find((a) => a.toLowerCase().endsWith('.ctt'))
  if (argFile) {
    if (mainWindow && mainWindow.webContents && !mainWindow.webContents.isLoading()) {
      openCttAtPath(argFile)
    } else {
      pendingOpenPath = argFile
    }
  }
  mainWindow?.show()
  mainWindow?.focus()
})

// macOS: double-clicking a `.ctt` (or dropping it on the dock/icon) fires
// `open-file` — possibly BEFORE `app.ready`. `preventDefault()` is required
// so macOS doesn't try to open the file itself. The path is queued via
// `openCttAtPath` until the renderer window exists.
app.on('open-file', (event, filePath) => {
  event.preventDefault()
  // When the app is already running and ready, `openCttAtPath` delivers the
  // path immediately; mark it as a launched-with-file so `app:startup-info`
  // (and any cold-start logic) stays consistent with a real file open.
  if (app.isReady()) launchedWithFile = true
  openCttAtPath(filePath)
})
