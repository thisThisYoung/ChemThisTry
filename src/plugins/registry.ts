/**
 * Plugin registry (centralized extension-point storage).
 *
 * Four registries:
 *   - commandRegistry : id → command (menu / command palette / programmatic call)
 *   - menuContribs    : contributions for the native menu "Plugins" section (plain data)
 *   - viewerRegistry  : docType → viewer component
 *   - exportFormatRegistry : id → export format
 *
 * The host reads these registries at the relevant sites (Pane routing,
 * menuActions dispatch, CommandPalette list, vectorExport / Moleculer format
 * list).
 */
import { DOC_META } from '../types'
import type {
  AnyDocType,
  CommandDef,
  ExportFormatDef,
  MenuItemDef,
  ViewerDef,
} from './types'

export const commandRegistry = new Map<string, CommandDef>()
export const menuContribs: MenuItemDef[] = []
export const viewerRegistry = new Map<string, ViewerDef>()
export const exportFormatRegistry = new Map<string, ExportFormatDef>()

/**
 * Owner tracking: each register* call run while a plugin is activating stamps
 * the new entry with that plugin's id. `removeByOwner()` then cleanly removes
 * everything a (now disabled / uninstalled) plugin contributed, so the UI,
 * command palette, native menu and viewers stop reflecting it.
 */
let currentOwner = ''
const ownerOfCommand = new Map<string, string>()
const ownerOfMenu = new Map<string, string>()
const ownerOfViewer = new Map<string, string>()
const ownerOfExport = new Map<string, string>()

/** Set the active plugin id; subsequent register* calls are tagged with it. */
export function setCurrentOwner(id: string): void {
  currentOwner = id
}
/** Clear the active plugin id (call after a plugin's activate() returns). */
export function clearCurrentOwner(): void {
  currentOwner = ''
}

export function registerCommand(def: CommandDef): void {
  commandRegistry.set(def.id, def)
  if (currentOwner) ownerOfCommand.set(def.id, currentOwner)
}

export function addMenuItem(def: MenuItemDef): void {
  // Idempotent: skip if an identical contribution (same menu + label + command)
  // already exists. This guards against double-activation (e.g. React 18
  // StrictMode invoking loadPlugins() twice in dev), which would otherwise
  // push duplicate entries into the native menu's Plugins section.
  const exists = menuContribs.some(
    (m) => m.commandId === def.commandId && m.menu === def.menu && m.label === def.label,
  )
  if (exists) return
  menuContribs.push(def)
  if (currentOwner) ownerOfMenu.set(def.commandId, currentOwner)
}

export function registerViewer(def: ViewerDef): void {
  const key = String(def.type)
  viewerRegistry.set(key, def)
  if (currentOwner) ownerOfViewer.set(key, currentOwner)
}

export function registerExportFormat(def: ExportFormatDef): void {
  exportFormatRegistry.set(def.id, def)
  if (currentOwner) ownerOfExport.set(def.id, currentOwner)
}

/**
 * Remove every entry owned by `owner` from all four registries (used when a
 * plugin is disabled or uninstalled). Also splices the matching menu contribs
 * out of the `menuContribs` array.
 */
export function removeByOwner(owner: string): void {
  for (const [k, o] of ownerOfCommand) {
    if (o === owner) {
      commandRegistry.delete(k)
      ownerOfCommand.delete(k)
    }
  }
  for (const [k, o] of ownerOfMenu) {
    if (o === owner) {
      const i = menuContribs.findIndex((c) => c.commandId === k)
      if (i >= 0) menuContribs.splice(i, 1)
      ownerOfMenu.delete(k)
    }
  }
  for (const [k, o] of ownerOfViewer) {
    if (o === owner) {
      viewerRegistry.delete(k)
      ownerOfViewer.delete(k)
    }
  }
  for (const [k, o] of ownerOfExport) {
    if (o === owner) {
      exportFormatRegistry.delete(k)
      ownerOfExport.delete(k)
    }
  }
}

/**
 * Run a registered command. Called by menuActions (native menu fallback branch),
 * CommandPalette (command palette items), and plugins themselves (api.runCommand).
 */
export async function runCommand(id: string, args?: unknown): Promise<void> {
  const cmd = commandRegistry.get(id)
  if (!cmd) {
    console.warn(`[plugin] unregistered command: ${id}`)
    return
  }
  try {
    await cmd.run(args)
  } catch (e) {
    console.error(`[plugin] command execution failed ${id}:`, e)
  }
}

/** Get the viewer for a document type (plugin-registered takes priority over built-in). */
export function getViewer(type: AnyDocType): ViewerDef | undefined {
  const key = String(type)
  // Backward-compat safety net: legacy `.ctt` files may still carry the old
  // `flow` doc type (renamed → `flowviewer`).
  if (key === 'flow') return viewerRegistry.get('flowviewer')
  return viewerRegistry.get(key)
}

/** Get display metadata (label/icon) for a document type; plugin takes priority, falling back to built-in DOC_META. */
export function getDocMeta(type: string): { label: string; icon: string } {
  // Backward-compat safety net: legacy `flow` doc type (renamed → `flowviewer`).
  const key = type === 'flow' ? 'flowviewer' : type
  const v = viewerRegistry.get(key)
  if (v) return { label: v.label, icon: v.icon ?? 'box' }
  const builtin = (DOC_META as Record<string, { label: string; icon: string }>)[type]
  if (builtin) return builtin
  return { label: type, icon: 'box' }
}

/**
 * The list of document types the "New" UI should offer. Built-in types come
 * from DOC_META; any document-type viewer registered by a plugin (e.g. the
 * built-in Flow plugin, or a third-party one) is appended. This is the
 * single source of truth for the Welcome page, Command Palette and native
 * menu "New" submenu, so adding a plugin document type automatically gives it
 * a New entry everywhere.
 */
export function getCreatableDocTypes(): { type: string; label: string; icon: string }[] {
  const builtins = (Object.entries(DOC_META) as [string, { label: string; icon: string }][]).map(
    ([type, m]) => ({ type, label: m.label, icon: m.icon }),
  )
  const plugins = Array.from(viewerRegistry.values()).map((v) => ({
    type: String(v.type),
    label: v.label,
    icon: v.icon ?? 'box',
  }))
  const seen = new Set(builtins.map((b) => b.type))
  const merged = [...builtins]
  for (const p of plugins) {
    if (!seen.has(p.type)) {
      merged.push(p)
      seen.add(p.type)
    }
  }
  return merged
}
