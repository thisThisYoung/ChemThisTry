import { useProjectStore } from '../store/projectStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { usePreferencesStore } from '../store/preferencesStore'
import { history } from '../store/historyStore'
import { useFocusStore } from '../store/focusStore'
import { viewerActions } from './viewerActions'
import { saveProject, openProject } from './projectIO'
import { useHelpStore } from '../store/helpStore'
import { getActiveModal, markModalClosedByShortcut, shortcutRecentlyClosedModal } from './modalState'
import { useStartStore } from './startStore'
import { runCommand } from '../plugins/registry'
import { dispatchSelectAllForActiveViewer } from './selectAll'
import { sanitizeDocName } from './sanitize'
import { importOsFiles, IMPORT_ACCEPT } from './importFiles'
import { useDfigExtractStore } from './dfigExtract'
import type { DfigDecodeResult } from './dfigDecode'

let installed = false

/**
 * Open a transient <input type="file"> picker (web / HarmonyOS fallback for
 * the native open dialog) and resolve with the picked File objects. Accepts
 * every format the import router understands.
 */
function pickFilesViaInput(accept = IMPORT_ACCEPT): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.accept = accept
    input.style.display = 'none'
    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? [])
      input.remove()
      resolve(files)
    })
    // Cancel (no 'change' event fired): resolve empty when the input goes
    // away without a selection — listen for the window regaining focus.
    const onFocus = (): void => {
      setTimeout(() => {
        if (!input.files || input.files.length === 0) {
          input.remove()
          window.removeEventListener('focus', onFocus)
          resolve([])
        }
      }, 400)
      window.removeEventListener('focus', onFocus)
    }
    window.addEventListener('focus', onFocus)
    document.body.appendChild(input)
    input.click()
  })
}

/**
 * Listen for native-menu commands forwarded from the main process and
 * dispatch them to the appropriate store actions. Returns a cleanup that
 * detaches the listener. Idempotent so React StrictMode's double-invoke in
 * dev is harmless.
 */
/**
 * Dispatch a single menu action to the appropriate store / command handler.
 *
 * This is the single source of truth for "what does action X do". It is used
 * both by the Electron native-menu bridge (see `installMenuBridge`) and by the
 * renderer-side dropdown menu (`WebMenuBar`) so desktop and web/HarmonyOS share
 * identical behavior. Actions that inherently require a native host guard
 * themselves and simply no-op when `window.electron` is unavailable — callers
 * on web/HarmonyOS should also omit those items from the menu (see `WebMenuBar`).
 */
export function dispatchMenuAction(action: string): void {
  const project = useProjectStore.getState()
  const workspace = useWorkspaceStore.getState()

  // Any `new:<type>` action (built-in OR a plugin-registered document type such
  // as the first-party Flow plugin) creates a document of that type.
  if (action.startsWith('new:')) {
    const type = action.slice(4)
    const doc = project.addDoc(type)
    workspace.openDoc(doc)
    project.requestSelectDoc(doc.id)
    return
  }

  switch (action) {
    case 'open':
      void openProject()
      break
    case 'import-file': {
      // File ▸ Import… (Cmd/Ctrl+I): one picker for every supported format.
      // The picked file(s) run through the SAME extension router as
      // drag-and-drop (importOsFiles), so the owning module is chosen
      // automatically — no manual type selection needed.
      void (async () => {
        const isWeb = (window as unknown as { __CTT_IS_WEB__?: boolean }).__CTT_IS_WEB__ === true
        try {
          if (isWeb || !window.electron) {
            // Web / HarmonyOS: a hidden <input type="file"> picker (the web
            // bridge's invoke() cannot open native dialogs). Same File list
            // then goes through the shared router.
            const picked = await pickFilesViaInput()
            if (picked.length > 0) await importOsFiles(picked)
            return
          }
          const res = (await window.electron.ipcRenderer.invoke('file:pickForImport')) as
            | Array<{ path: string; name: string; base64: string }>
            | null
          if (!res || res.length === 0) return
          const files = res.map((r) => {
            const bin = atob(r.base64)
            const bytes = new Uint8Array(bin.length)
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
            return new File([bytes], r.name)
          })
          await importOsFiles(files)
        } catch (e) {
          console.error('[menu] import-file failed', e)
        }
      })()
      break
    }
    case 'extract-data': {
      // File ▸ Extract Data: pick a figure file, ask the sidecar to decode its
      // dFIG payload, then show the preview list with per-item "open as".
      void (async () => {
        const isWeb = (window as unknown as { __CTT_IS_WEB__?: boolean }).__CTT_IS_WEB__ === true
        try {
          let name = 'figure'
          let base64: string | null = null
          if (isWeb || !window.electron) {
            // Web/HarmonyOS: hidden <input> picker (no native dialogs). Read
            // the first file as base64 and hand it to the same IPC-shaped
            // payload — the web bridge forwards chem:decodeDfig to the
            // backend when available.
            const files = await pickFilesViaInput('.svg,.png,.pdf,.dfigz')
            const file = files[0]
            if (!file) return
            name = file.name
            base64 = await new Promise<string | null>((resolve) => {
              const reader = new FileReader()
              reader.onload = () => {
                const url = String(reader.result)
                resolve(url.includes(',') ? url.slice(url.indexOf(',') + 1) : null)
              }
              reader.onerror = () => resolve(null)
              reader.readAsDataURL(file)
            })
          } else {
            const electron = window.electron
            if (!electron) return
            const picked = (await electron.ipcRenderer.invoke('file:pickForExtract')) as { name: string; base64: string } | null
            if (!picked) return
            name = picked.name
            base64 = picked.base64
          }
          if (!base64) return
          const electron = window.electron
          if (!electron) return
          const res = (await electron.ipcRenderer.invoke('chem:decodeDfig', { data: base64, name })) as
            | ({ ok: true } & DfigDecodeResult)
            | { ok: false; error: string }
          if (!res?.ok) {
            console.error('[menu] extract-data failed', (res as any)?.error)
            return
          }
          const { payload, points, errors, warnings } = res as { ok: true } & DfigDecodeResult
          if (!payload) {
            // No embedded data — show the dialog with an explicit empty state.
            useDfigExtractStore.getState().show({ payload: null, points: [], errors: [], warnings: [] }, name)
            return
          }
          useDfigExtractStore.getState().show({ payload, points, errors, warnings }, name)
        } catch (e) {
          console.error('[menu] extract-data failed', e)
        }
      })()
      break
    }
    case 'save':
      void saveProject(false)
      break
    case 'saveAs':
      void saveProject(true)
      break
    case 'undo': {
      // Same Blender-style routing as the Cmd/Ctrl+Z shortcut (MenuBar): a
      // viewer with its own undo stack (Sketcher → Ketcher, Canvas → Fabric)
      // handles it locally; everything else hits project-wide history.
      const actions = viewerActions.get(useFocusStore.getState().activeViewer)
      if (actions?.undo) actions.undo()
      else history.undo()
      break
    }
    case 'redo': {
      const actions = viewerActions.get(useFocusStore.getState().activeViewer)
      if (actions?.redo) actions.redo()
      else history.redo()
      break
    }
    case 'toggle-theme': {
      const t = project.theme
      project.setTheme(t === 'dark' ? 'light' : t === 'light' ? 'dark' : 'dark')
      break
    }
    case 'split-pane':
      workspace.splitPane()
      break
    case 'close-tab': {
      // If a modal is open, Cmd/Ctrl+W (this command's accelerator) should
      // dismiss the modal, not the tab behind it.
      const modal = getActiveModal()
      if (modal) {
        if (modal === 'help') useHelpStore.getState().setOpen(false)
        else if (modal === 'preferences') usePreferencesStore.getState().setOpen(false)
        markModalClosedByShortcut()
        break
      }
      // Swallow a close-tab that trails a modal we just dismissed via the
      // shortcut (native-menu invocations can arrive a tick later).
      if (shortcutRecentlyClosedModal()) break
      // Close the currently active tab (the visible "page"). If no tab is
      // active, do nothing — never fall through to closing the window.
      const pane = workspace.panes.find((p) => p.id === workspace.activePaneId) ?? workspace.panes[0]
      if (!pane) break
      const tab = pane.tabs.find((t) => t.id === pane.activeTabId)
      if (tab) workspace.closeTab(pane.id, tab.id)
      break
    }
    case 'preferences':
      // Open the Preferences modal (plugin management lives there).
      usePreferencesStore.getState().setOpen(true)
      break
    case 'selectAll':
      // Focus-aware Select All, routed by the active document's type (the
      // cursor is on the menu bar, so cursor-position routing can't apply).
      dispatchSelectAllForActiveViewer()
      break
    case 'help:show':
      useHelpStore.getState().setOpen(true)
      break
    case 'new-project':
      // Open the New-Project wizard (mounted globally in App so it works
      // mid-session, not just on the cold-start screen).
      useStartStore.getState().openWizard()
      break
    default:
      // Unmatched built-in command → dispatch to the plugin command registry.
      void runCommand(action)
      break
  }
}

/**
 * Listen for native-menu commands forwarded from the main process and dispatch
 * them via `dispatchMenuAction`. Returns a cleanup that detaches the listener.
 * Idempotent so React StrictMode's double-invoke in dev is harmless. Only
 * installed in the Electron desktop app (no-op when `window.electron` is absent,
 * e.g. the web / HarmonyOS builds which use `WebMenuBar` instead).
 */
export function installMenuBridge(): () => void {
  if (installed || !window.electron) return () => {}
  installed = true

  const off = window.electron.ipcRenderer.on('menu:action', (...args: unknown[]) => {
    dispatchMenuAction(String(args[0]))
  })

  return () => {
    off()
    installed = false
  }
}
