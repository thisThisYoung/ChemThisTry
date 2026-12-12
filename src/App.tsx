import { useEffect, useState } from 'react'
import ErrorBoundary from './components/ErrorBoundary'
import { I18nProvider } from './i18n'
import MainLayout from './components/layout/MainLayout'
import { useProjectStore } from './store/projectStore'
import { useDatasetStore } from './store/datasetStore'
import { setPendingDropFiles } from './lib/pendingDropImport'
import { useWorkspaceStore } from './store/workspaceStore'
import { useConsoleStore } from './store/consoleStore'
import { useUpdateStore } from './store/updateStore'
import { setHistoryEnabled } from './store/historyStore'
import { installMenuBridge } from './lib/menuActions'
import { initAgentBridge } from './lib/agentBridge'
import { installRegionTracking } from './store/regionStore'
import { getActiveModal, markModalClosedByShortcut } from './lib/modalState'
import { useHelpStore } from './store/helpStore'
import { usePreferencesStore } from './store/preferencesStore'
import { preloadViewers } from './lib/preloadViewers'
import { installPluginHost, loadPlugins } from './plugins'
import { saveProject } from './lib/projectIO'
import { useCanvasExportStore } from './lib/canvasExport'
import { ArticlerExportUI } from './lib/articlerExport'
import { extractVestaStructure } from './components/moleculer/symmetry'
import { setPendingSketchImport } from './lib/sketcherDrop'
import { sanitizeDocName } from './lib/sanitize'
import StartScreen from './components/StartScreen'
import StartWizard from './components/StartWizard'
import UpdateNotifier from './components/UpdateNotifier'
import TabSwitcher from './components/layout/TabSwitcher'
import { useStartStore } from './lib/startStore'
import { getStartupInfo, takeOpenPath } from './lib/startProjects'
import { openProjectByPath } from './lib/projectIO'
import { getRegionUnderPointer } from './store/regionStore'
import { dispatchFocusSelectAll } from './lib/selectAll'
import DeleteConfirmPopup from './components/common/DeleteConfirmPopup'
import type { UpdateStatusPayload } from './types'

export default function App() {
  const theme = useProjectStore((s) => s.theme)
  const setTheme = useProjectStore((s) => s.setTheme)
  // Drives the full-window "drop to open" highlight while OS files hover.
  const [dropActive, setDropActive] = useState(false)

  // Install the plugin host API + load plugins as early as possible, so that
  // plugin-contributed menu items / commands are ready before the UI renders
  // and before installMenuBridge(). loadPlugins() also pushes menu contribs
  // to the main process to build the native "Plugins" menu section.
  useEffect(() => {
    installPluginHost()
    void loadPlugins()
  }, [])

  useEffect(() => {
    setTheme(theme)
  }, [theme, setTheme])

  // Bridge native application-menu commands (File / Edit / View …) to the
  // store actions. The listener is detached on unmount.
  useEffect(() => installMenuBridge(), [])

  // Track which layout region (canvas / Project Explorer / Relation Graph) the
  // keyboard focus is in, so global shortcuts like Shift+A can branch on it.
  useEffect(() => installRegionTracking(), [])

  // Auto-updater: relay main-process 'update:status' events into the store,
  // enable the UI on the desktop build, and trigger the first (manual) check
  // so the listener is guaranteed ready before any event is emitted (avoids a
  // lost-event race on a fast machine at launch).
  useEffect(() => {
    const isWeb = !!(window as unknown as { __CTT_IS_WEB__?: boolean }).__CTT_IS_WEB__
    if (isWeb || !window.electron) {
      useUpdateStore.getState().setEnabled(false)
      return
    }
    useUpdateStore.getState().setEnabled(true)
    const handle = window.electron.ipcRenderer.on('update:status', (payload) => {
      useUpdateStore.getState().applyStatus(payload as UpdateStatusPayload)
    })
    useUpdateStore.getState().check()
    return () => handle()
  }, [])

  // Renderer-side fallback for Cmd/Ctrl+W. The native menu owns this shortcut
  // (Close Tab), but if a key event ever reaches the page (e.g. focus inside
  // an editor iframe edge case), we still close the active tab here instead
  // of letting the OS close the whole window. Closing with no active tab is a
  // no-op, so the app never quits via this key.
  useEffect(() => {
    // True when the key event originates from a typing surface, where a global
    // shortcut must NOT fire (e.g. Shift+Tab / X would otherwise break input).
    const isTypingTarget = (t: EventTarget | null): boolean => {
      const el = t as HTMLElement | null
      if (!el) return false
      return (
        el.tagName === 'INPUT' ||
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' ||
        el.isContentEditable === true
      )
    }

    const onKey = (e: KeyboardEvent) => {
      // Shift+Tab cycles to the next open tab across all panes. It must not
      // fire while typing in an input/textarea/select (where Tab navigates),
      // and it must not be combined with Ctrl/Meta (that is the OS/app switch).
      // Shift+Tab opens / advances the Win+Tab-style document switcher. The
      // first press previews the next document; holding Shift and pressing Tab
      // again walks the previews; releasing Shift (handled in onKeyUp) commits
      // and navigates. It must not fire while typing in an input/textarea/select
      // (where Tab navigates between fields).
      if (e.key === 'Tab' && e.shiftKey && !e.ctrlKey && !e.metaKey) {
        // Don't hijack Shift+Tab while the user is typing in a real text field
        // (search boxes, the SMILES input, preferences, …). BUT do intercept it
        // when focus sits inside Ketcher: Ketcher binds rectangle selection to
        // Shift+Tab by default, which collides with the document switcher.
        const tgt = e.target as HTMLElement | null
        const inKetcher =
          !!tgt &&
          typeof tgt.closest === 'function' &&
          !!tgt.closest('[data-testid^="ketcher"], .ketcher, .ketcher-editor')
        if (isTypingTarget(e.target) && !inKetcher) return
        e.preventDefault()
        // stopImmediatePropagation (not just stopPropagation): Ketcher's keydown
        // listener lives on `document` (bubble phase) and the Sketcher also
        // listens on `window` (capture). stopPropagation alone only blocks
        // descendant nodes, not other same-node listeners; we must veto every
        // remaining listener so Ketcher's rectangle-selection tool never fires.
        e.stopImmediatePropagation()
        const ws = useWorkspaceStore.getState()
        if (!ws.switcherOpen) ws.openSwitcher()
        else ws.moveSwitcher(1)
        return
      }

      // While the switcher is open and Shift is held, arrow keys move the
      // preview selection in addition to Tab. Right/Down goes forward,
      // Left/Up goes backward (wraps around both ends via moveSwitcher).
      if (
        useWorkspaceStore.getState().switcherOpen &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp')
      ) {
        e.preventDefault()
        e.stopImmediatePropagation()
        const ws = useWorkspaceStore.getState()
        const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1
        ws.moveSwitcher(dir)
        return
      }

      // Esc cancels the switcher overlay without navigating anywhere.
      if (e.key === 'Escape') {
        const ws = useWorkspaceStore.getState()
        if (ws.switcherOpen) {
          e.preventDefault()
          ws.cancelSwitcher()
        }
        return
      }

      // Global "delete selection" shortcut: X with no modifier, not while
      // typing and not while a modal is open. Route by cursor region so the
      // correct viewer receives the event.
      if (!e.ctrlKey && !e.metaKey && (e.key === 'x' || e.key === 'X')) {
        if (isTypingTarget(e.target)) return
        if (getActiveModal()) return
        e.preventDefault()
        const region = getRegionUnderPointer()
        if (region === 'projectExplorer') {
          window.dispatchEvent(new CustomEvent('ctt:delete-explorer-selected'))
        } else if (region === 'dataviewer') {
          window.dispatchEvent(new CustomEvent('ctt:delete-dataviewer-selected'))
        } else {
          window.dispatchEvent(new CustomEvent('ctt:delete-selected'))
        }
        return
      }

      // Focus-aware "Select All": Cmd/Ctrl+A routes by the panel under the
      // cursor. Inside the Project Explorer / Relationship Graph it selects all
      // documents, in the DataViewer all cells, in the Outliner all objects, in
      // the Console all terminal output. Elsewhere it is a no-op (native
      // behavior, e.g. a focused text field keeps its own select-all).
      if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
        dispatchFocusSelectAll(e)
        return
      }

      if ((e.metaKey || e.ctrlKey) && (e.key === 'w' || e.key === 'W')) {
        // If a modal (documentation, preferences, …) is open, Cmd/Ctrl+W
        // should dismiss it, not the tab behind it.
        const modal = getActiveModal()
        if (modal) {
          e.preventDefault()
          e.stopPropagation()
          if (modal === 'help') useHelpStore.getState().setOpen(false)
          else if (modal === 'preferences') usePreferencesStore.getState().setOpen(false)
          markModalClosedByShortcut()
          return
        }
        const ws = useWorkspaceStore.getState()
        const pane = ws.panes.find((p) => p.id === ws.activePaneId) ?? ws.panes[0]
        if (!pane) return
        const tab = pane.tabs.find((t) => t.id === pane.activeTabId)
        if (tab) {
          e.preventDefault()
          // Capture-phase: stop the key from reaching Ketcher's own handlers,
          // so closing a Sketcher tab never leaves a torn-down editor reacting
          // to the keystroke.
          e.stopPropagation()
          ws.closeTab(pane.id, tab.id)
        }
      }
    }
    // Releasing Shift commits the Win+Tab-style switcher and navigates to the
    // currently previewed document.
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        const ws = useWorkspaceStore.getState()
        if (ws.switcherOpen) ws.commitSwitcher()
      }
    }

    // Capture phase so we run before Ketcher's in-editor keydown listeners.
    window.addEventListener('keydown', onKey, { capture: true })
    window.addEventListener('keyup', onKeyUp, { capture: true })
    return () => {
      window.removeEventListener('keydown', onKey, { capture: true } as EventListenerOptions)
      window.removeEventListener('keyup', onKeyUp, { capture: true } as EventListenerOptions)
    }
  }, [])

  // Warm the heavy viewer chunks (Ketcher ~28 MB, ECharts ~3.7 MB) during idle
  // time after first paint, so opening a Sketch/Graph tab is instant rather
  // than blocking on a 28 MB download+parse. Safe to call once; the preloader
  // self-guards against duplicate runs.
  useEffect(() => {
    preloadViewers()
  }, [])

  // Cold-start bootstrap. On the desktop build, show the welcome screen
  // (recent projects + new-file wizards) unless the app was launched directly
  // into a file the OS handed us (double-click / file association). On the web
  // build there is no welcome screen — keep the original seeded demo so the
  // page always opens with something to look at.
  //
  // HarmonyOS is a desktop-class device (tablet / 2in1 / PC) and must behave
  // like the desktop build, NOT the browser web build: it shows the welcome
  // screen instead of auto-loading the seeded demo. It runs the very same web
  // build inside ArkWeb, so it carries the `window.__CTT_IS_WEB__` marker too —
  // we distinguish it via the native save bridge `window.cttNative` that
  // Index.ets injects through javaScriptProxy.
  //
  // NOTE: the web build installs a fake `window.electron` (see web-bridge.ts)
  // so the renderer's IPC calls work unchanged in the browser. That means we
  // must NOT use `if (window.electron)` to detect the desktop build — it is
  // truthy on the web too. The real web marker is `window.__CTT_IS_WEB__`
  // (set by installWebBridge). Using it also avoids calling the unsupported
  // `app:startup-info` channel on the web build.
  useEffect(() => {
    const init = async () => {
      const w = window as unknown as {
        __CTT_IS_WEB__?: boolean
        cttNative?: { saveFile?: unknown }
      }
      // HarmonyOS: desktop-class device running the web build. Detected via the
      // native save bridge injected by Index.ets (javaScriptProxy → window.cttNative).
      const isHarmony = !!(w.cttNative && typeof w.cttNative.saveFile === 'function')
      // Web build = browser (NOT HarmonyOS, which is reclassified above).
      const isWeb = !!w.__CTT_IS_WEB__ && !isHarmony
      if (isHarmony) {
        // No OS file-handoff on HarmonyOS — always show the welcome screen.
        useStartStore.getState().show()
      } else if (!isWeb && window.electron) {
        const { openedFile } = await getStartupInfo()
        if (openedFile) {
          // The OS handed us a `.ctt` (double-click / argv). Pull it now that
          // the renderer is mounted — this is race-free (no reliance on a
          // pushed event) and the load dismisses the welcome screen on success.
          const path = await takeOpenPath()
          if (path) {
            const outcome = await openProjectByPath(path)
            // If the handoff open failed/cancelled, fall back to the welcome
            // screen so the user isn't left staring at a blank workspace.
            if (outcome.status !== 'loaded') useStartStore.getState().show()
          } else {
            useStartStore.getState().show()
          }
        } else {
          useStartStore.getState().show()
        }
      } else {
        const ds = useDatasetStore.getState()
        const docs = useProjectStore.getState().docs
        if (Object.keys(ds.datasets).length === 0 && Object.keys(docs).length === 0) {
          setHistoryEnabled(false)
          const doc = useProjectStore.getState().addDoc('sheet', 'Kinetics Example')
          ds.seedKinetics(doc.id)
          useWorkspaceStore.getState().openDoc(doc)
          setHistoryEnabled(true)
        }
      }
    }
    void init()
  }, [])

  // Unsaved-changes guard: intercept window close, check modified docs,
  // show native dialog. The main process sends 'app:before-close' and
  // expects a reply on 'app:confirm-close' with { hasUnsaved }.
  useEffect(() => {
    // External Agent bridge (MCP over the main-process loopback server).
    // Registers the 'agent:invoke' listener and syncs the persisted opt-in;
    // no-op outside Electron.
    initAgentBridge()
    if (!window.electron) return
    const handle = window.electron.ipcRenderer.on('app:before-close', () => {
      const p = useProjectStore.getState()
      // Doc-content changes flip doc.modified; explorer-structure changes
      // (folders / ordering / sort) flip projectStore.structureDirty. Both
      // must gate the close dialog or folder edits are silently dropped.
      const hasUnsaved =
        Object.values(p.docs).some((d) => d.modified) || p.structureDirty
      window.electron!.ipcRenderer.send('app:confirm-close', hasUnsaved)
    })
    const saveHandle = window.electron.ipcRenderer.on('app:save-project', () => {
      saveProject()
    })
    return () => {
      handle()
      saveHandle()
    }
  }, [])

  // ── Global OS-file drag-and-drop ─────────────────────────────────────────
  // Drag a file from the OS file manager onto the window to open it. We read
  // the dropped File's text entirely in the renderer via the standard File
  // API (no IPC, no path whitelist involved) — the drag gesture itself is the
  // user's explicit consent to open that specific file, equivalent to picking
  // it in a native open dialog. Routes by extension:
  //   • molecule:  .cif .pdb .xyz .mol .mol2 .sdf .pqr .mlcl
  //                .vesta .vasp .poscar .contcar  (crystal-structure formats)
  //   • data:      .csv .tsv .tab .txt .dat .prn
  //   • image:     .png .jpg .jpeg .gif .bmp .webp .svg .tif .tiff
  //                → opened in a new Canvas as a picture
  // Internal UI drags (layer reorder, project-explorer reorder) set their own
  // dataTransfer and carry no `Files`, so the `hasFiles` guard leaves them to
  // their own handlers.
  useEffect(() => {
    const MOLECULE_EXTS = ['.cif', '.pdb', '.xyz', '.mol', '.mol2', '.sdf', '.pqr', '.mlcl', '.vesta', '.vasp', '.poscar', '.contcar', '.gjf']
    const DATA_EXTS = ['.csv', '.tsv', '.tab', '.txt', '.dat', '.prn']
    const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.svg', '.tif', '.tiff']
    // Chemical-structure sketches: chemistry-drawing formats (.cdx/.cdxml), SMILES (.smi/.smiles),
    // reaction (.rxn), InChI (.inchi), Ketcher (.ket) and CML (.cml). These are
    // opened in the Sketcher (2D structure editor) — mirroring its Import dialog.
    const SKETCHER_EXTS = ['.cdx', '.cdxml', '.smi', '.smiles', '.rxn', '.inchi', '.ket', '.cml']
    const hasFiles = (e: DragEvent) =>
      !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')

    // A bare "POSCAR" / "CONTCAR" file has no extension, but is still a valid
    // VASP structure — detect it by base name as well.
    const moleculeFormat = (lower: string, base: string): string => {
      if (lower.endsWith('.cif')) return 'cif'
      if (lower.endsWith('.xyz')) return 'xyz'
      if (lower.endsWith('.mol') || lower.endsWith('.mol2')) return 'mol'
      if (lower.endsWith('.sdf')) return 'sdf'
      if (lower.endsWith('.pqr')) return 'pqr'
      if (lower.endsWith('.mlcl')) return 'mlcl'
      if (lower.endsWith('.gjf')) return 'gjf'
      if (lower.endsWith('.vesta')) return 'vesta'
      if (lower.endsWith('.vasp') || lower.endsWith('.poscar') || lower.endsWith('.contcar')) return 'poscar'
      if (base === 'poscar' || base === 'contcar') return 'poscar'
      return 'pdb'
    }
    const isMoleculeFile = (lower: string): boolean => {
      if (MOLECULE_EXTS.some((ext) => lower.endsWith(ext))) return true
      const base = lower.replace(/\.[^.]+$/, '')
      return base === 'poscar' || base === 'contcar'
    }

    const openDroppedFiles = async (files: File[]) => {
      const p = useProjectStore.getState()
      const w = useWorkspaceStore.getState()
      // Data files (.csv/.tsv/…) are collected and routed to DataViewer's
      // import dialog after the loop (see routeDataFiles).
      const dataFiles: File[] = []
      for (const file of files) {
        const name = file.name
        const lower = name.toLowerCase()
        const base = lower.replace(/\.[^.]+$/, '')

        // Images: read as a data URL directly in the renderer (the drag
        // gesture is the user's explicit consent to open this file) and open
        // it in a Canvas via the existing export-queue mechanism. If the user
        // is currently focused on a Canvas, the picture is dropped INTO that
        // canvas; otherwise a fresh Canvas is created for it.
        if (IMAGE_EXTS.some((ext) => lower.endsWith(ext))) {
          try {
            // SVG is imported as vectors (kind 'svg') so Fabric's native SVG
            // parser handles viewBox/sizing; other images are read straight
            // through FileReader as a data URL.
            const isSvg = lower.endsWith('.svg')
            const payload = isSvg
              ? await file.text()
              : await new Promise<string>((resolve, reject) => {
                  const reader = new FileReader()
                  reader.onload = () => resolve(reader.result as string)
                  reader.onerror = () => reject(reader.error)
                  reader.readAsDataURL(file)
                })
            // Is the active tab a Canvas? If so, import into it.
            const activePane = w.panes.find((pn) => pn.id === w.activePaneId)
            const activeTab = activePane?.tabs.find((t) => t.id === activePane!.activeTabId)
            const activeDoc = activeTab ? p.docs[activeTab.docId] : undefined
            const exportStore = useCanvasExportStore.getState()
            exportStore.open(isSvg ? 'svg' : 'plot', payload)
            if (activeDoc && activeDoc.type === 'canvas') {
              exportStore.selectCanvas(activeDoc.id)
            } else {
              exportStore.createAndSelect()
            }
          } catch {
            useConsoleStore.getState().log(`[Drop] Failed to read image: ${name}`)
          }
          continue
        }

        // Chemical-structure sketches: .cdx / SMILES / RXN / InChI / KET / CML.
        // Routed into the Sketcher (2D structure editor). If the user is focused
        // on a Sketcher tab, the structure is imported into that doc; otherwise a
        // fresh Sketcher doc is created for it.
        if (SKETCHER_EXTS.some((ext) => lower.endsWith(ext))) {
          try {
            const isCdx = lower.endsWith('.cdx')
            // Binary .cdx: read as a DataURL and strip the "data:…;base64,"
            // prefix to bare base64 — the exact form Ketcher's Open dialog expects.
            let content: string
            if (isCdx) {
              const dataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader()
                reader.onload = () => resolve(reader.result as string)
                reader.onerror = () => reject(reader.error)
                reader.readAsDataURL(file)
              })
              content = dataUrl.slice(dataUrl.indexOf(',') + 1)
            } else {
              content = await file.text()
            }
            if (!content) continue
            const activePane = w.panes.find((pn) => pn.id === w.activePaneId)
            const activeTab = activePane?.tabs.find((t) => t.id === activePane!.activeTabId)
            const activeDoc = activeTab ? p.docs[activeTab.docId] : undefined
            let targetDoc = activeDoc && activeDoc.type === 'sketch' ? activeDoc : null
            if (!targetDoc) {
              targetDoc = p.addDoc('sketch', sanitizeDocName(`Sketch - ${name}`))
              w.openDoc(targetDoc)
            }
            p.requestSelectDoc(targetDoc.id)
            setPendingSketchImport({ docId: targetDoc.id, content, fileName: name })
            useConsoleStore.getState().log(`[Drop] Routed ${name} to Sketcher`)
          } catch {
            useConsoleStore.getState().log(`[Drop] Failed to read structure file: ${name}`)
          }
          continue
        }

        let format: string = moleculeFormat(lower, base)
        let text: string

        // .vesta is a ZIP archive (binary) — unzip and extract the embedded
        // POSCAR/CIF structure, then load that (format overrides to 'poscar'/'cif').
        let bonds: Array<{ i: number; j: number; order?: number }> | undefined
        if (format === 'vesta') {
          const buf = new Uint8Array(await file.arrayBuffer())
          const ex = extractVestaStructure(buf)
          if (!ex) {
            useConsoleStore.getState().log(`[Drop] Could not extract a structure from crystal-structure file: ${name}`)
            continue
          }
          text = ex.text
          format = ex.format
          bonds = ex.bonds
        } else {
          text = await file.text()
          if (!text) continue
        }

        if (isMoleculeFile(lower)) {
          const doc = p.addDoc('molecule', sanitizeDocName(`Molecule - ${name}`))
          p.setMolecule(doc.id, { text, format, bonds })
          w.openDoc(doc)
          p.requestSelectDoc(doc.id)
          continue
        }
        if (DATA_EXTS.some((ext) => lower.endsWith(ext))) {
          dataFiles.push(file)
          continue
        }
        // Markdown articles (.md / .markdown): imported into the Articler
        // editor as a new `article` doc. The raw Markdown is stored in
        // `doc.mdText` (embedded in the .ctt project), exactly like any other
        // first-party document type.
        if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
          const text = await file.text()
          const base = name.replace(/\.(md|markdown)$/i, '')
          const doc = p.addDoc('article', sanitizeDocName(base))
          p.setArticleText(doc.id, text)
          w.openDoc(doc)
          p.requestSelectDoc(doc.id)
          useConsoleStore.getState().log(`[Drop] Imported ${name} as Article`)
          continue
        }
        useConsoleStore.getState().log(`[Drop] Unsupported file type skipped: ${name}`)
      }

      // Data files: open DataViewer's import dialog (preview + delimiter
      // settings) instead of silently importing. The dialog lives inside
      // DataViewer, which is only mounted on a sheet tab — if the active tab
      // is not a sheet, create a target sheet named after the first file (a
      // single dropped file then imports straight into it; several files go
      // through the batch path and this mount sheet is cleaned up after).
      if (dataFiles.length > 0) {
        const activePane = w.panes.find((pn) => pn.id === w.activePaneId)
        const activeTab = activePane?.tabs.find((t) => t.id === activePane!.activeTabId)
        const activeDoc = activeTab ? p.docs[activeTab.docId] : undefined
        let tempDocId: string | undefined
        if (!activeDoc || activeDoc.type !== 'sheet') {
          const doc = p.addDoc('sheet', sanitizeDocName(`Data - ${dataFiles[0].name}`))
          w.openDoc(doc)
          p.requestSelectDoc(doc.id)
          tempDocId = doc.id
        }
        setPendingDropFiles(dataFiles, tempDocId)
        useConsoleStore.getState().log(`[Drop] Routed ${dataFiles.length} data file(s) to the import dialog`)
      }
    }

    let dragDepth = 0
    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      dragDepth++
      setDropActive(true)
    }
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    }
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      dragDepth = Math.max(0, dragDepth - 1)
      if (dragDepth === 0) setDropActive(false)
    }
    const onDrop = async (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      dragDepth = 0
      setDropActive(false)
      const files = e.dataTransfer?.files
      if (!files || files.length === 0) return
      await openDroppedFiles(Array.from(files))
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  return (
    <ErrorBoundary label="ChemThisTry">
      <I18nProvider>
        <MainLayout />
        {/* StartScreen (and its wizard) call useT(), so they must live inside
            the I18nProvider — otherwise a cold-start screen throws
            "useI18n must be used within an <I18nProvider>". */}
        <StartScreen />
        {/* New-Project wizard: mounted independently of the cold-start screen
            so it can be opened mid-session from the File menu (File ▸ New
            Project…). It renders nothing until its `open` flag is set. */}
        <StartWizard
          open={useStartStore((s) => s.wizardOpen)}
          onClose={() => useStartStore.getState().closeWizard()}
        />
        <UpdateNotifier />
        {/* Win+Tab-style document switcher overlay (Shift+Tab). Renders nothing
            unless the switcher is open. */}
        <TabSwitcher />
        <DeleteConfirmPopup />
        {/* "→ Article" export modal + toast (GraphViewer / Sketcher /
            Moleculer / Canvas / FlowViewer figure insertion). Renders nothing
            until a viewer calls requestArticlerInsert(). */}
        <ArticlerExportUI />
      </I18nProvider>
      {dropActive && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'var(--bg-overlay, rgba(0,0,0,0.35))',
            border: '3px dashed var(--accent)',
            color: 'var(--text)',
            fontSize: 18,
            fontWeight: 600,
            pointerEvents: 'none',
            letterSpacing: 0.5,
          }}
        >
          Drop to open file
        </div>
      )}
    </ErrorBoundary>
  )
}
