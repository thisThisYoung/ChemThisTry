/**
 * ChemThisTry plugin system — public type definitions
 *
 * These types are used by both:
 *   1. The host (src/plugins/*) internally;
 *   2. third-party plugin authors via import (see the ./api.d.ts entry point).
 *
 * Design principles:
 *   - Plugins run inside the **renderer process**, with direct access to React /
 *     zustand stores / the DOM.
 *   - Every extension point is a "registry": a plugin calls api.registerX(...)
 *     to contribute a capability, and the host reads the registry at the
 *     relevant UI / command dispatch sites.
 *   - The main-process native menu is injected dynamically via the "Plugins"
 *     section (contributions are pushed by the renderer process).
 */
import type { ComponentType } from 'react'

/** Built-in document / viewer types. */
export type DocType = 'sheet' | 'graph' | 'sketch' | 'molecule' | 'canvas'

/**
 * Any document type: built-in types + new string types a plugin may register.
 * Uses `(string & {})` instead of a bare `string` so it can still be compared
 * against literals and avoids accidentally assigning any string where a strict
 * literal is expected.
 */
export type AnyDocType = DocType | (string & {})

/* ------------------------------------------------------------------ */
/*  Commands                                                            */
/* ------------------------------------------------------------------ */

export interface CommandDef {
  /** Globally unique command id, e.g. 'my-plugin:do-thing' */
  id: string
  /** Name shown in the command palette / logs */
  title: string
  /** The runnable body; may be sync or async */
  run: (args?: unknown) => void | Promise<void>
  /** Whether to show in the Cmd/Ctrl+Shift+P command palette. Defaults to false. */
  palette?: boolean
  /** Command palette category name (e.g. 'Plugins'). Only used when palette is true. */
  category?: string
  /** Accelerator for recording purposes (e.g. 'CmdOrCtrl+Shift+E'). Readable by native menu items. */
  accelerator?: string
}

/* ------------------------------------------------------------------ */
/*  Menu contributions (native menu Plugins section)                    */
/* ------------------------------------------------------------------ */

export type MenuName = 'File' | 'Edit' | 'View' | 'Window' | 'Help' | (string & {})

export interface MenuItemDef {
  /** Target menu name. Currently everything enters the native menu's "Plugins" section. */
  menu: MenuName
  label: string
  /** Associated command id; the host runs runCommand(commandId) when clicked. */
  commandId: string
  accelerator?: string
  /** Whether to insert a separator before this item (reserved). */
  separatorBefore?: boolean
}

/* ------------------------------------------------------------------ */
/*  Viewers (new document type → React component)                       */
/* ------------------------------------------------------------------ */

export interface ViewerDef {
  type: AnyDocType
  label: string
  /** lucide icon name (string), used for the document list / tab. */
  icon?: string
  /** A React component receiving { docId }; may be a direct component or a React.lazy result. */
  component: ComponentType<{ docId: string }>
}

/* ------------------------------------------------------------------ */
/*  Export formats                                                      */
/* ------------------------------------------------------------------ */

export interface ExportFormatContext {
  /** Source data: an SVG string when kind==='vector'; atom / unit-cell objects when kind==='structure'. */
  source: unknown
  baseName: string
}

export interface ExportFormatDef {
  kind: 'vector' | 'structure'
  id: string
  label: string
  extensions: string[]
  /**
   * Run the export, returning { base64, filename } that the host can save.
   * The host is responsible for showing the save dialog / download.
   */
  exporter: (ctx: ExportFormatContext) => Promise<{ base64: string; filename: string }>
}

/* ------------------------------------------------------------------ */
/*  Host API (argument passed to plugin activate)                       */
/* ------------------------------------------------------------------ */

export interface PluginStores {
  project: typeof import('../store/projectStore').useProjectStore
  workspace: typeof import('../store/workspaceStore').useWorkspaceStore
  dataset: typeof import('../store/datasetStore').useDatasetStore
  history: typeof import('../store/historyStore').history
}

export interface PluginAPI {
  registerCommand: (def: CommandDef) => void
  addMenuItem: (def: MenuItemDef) => void
  registerViewer: (def: ViewerDef) => void
  registerExportFormat: (def: ExportFormatDef) => void
  /** Programmatically run a registered command. */
  runCommand: (id: string, args?: unknown) => Promise<void>
  /** zustand store singletons for reading/writing data (use .getState() / .setState()). */
  stores: PluginStores
  /** Typed event bus ('data:updated' | 'project:file-changed' | 'theme'). */
  eventBus: typeof import('../lib/eventBus').eventBus
  /** IPC primitives, matching window.electron.ipcRenderer. */
  ipc: {
    send: (channel: string, ...args: unknown[]) => void
    invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
    on: (channel: string, listener: (...args: unknown[]) => void) => () => void
  }
  /** Write a line to the console panel (falls back to console.log on failure). */
  log: (msg: string) => void
  /** Read-only access to the registries (for host internals; plugins usually use register*). */
  registry: {
    commands: Map<string, CommandDef>
    menuItems: MenuItemDef[]
    viewers: Map<string, ViewerDef>
    exportFormats: Map<string, ExportFormatDef>
  }
}

/* ------------------------------------------------------------------ */
/*  Plugin manifest                                                     */
/* ------------------------------------------------------------------ */

export interface PluginManifest {
  id: string
  name: string
  version?: string
  description?: string
  /** Activate the plugin, receiving the host API. May return a Promise. */
  activate: (api: PluginAPI) => void | Promise<void>
  /** Unload hook (optional). */
  deactivate?: () => void | Promise<void>
}
