/**
 * Plugin host: exposes the stable plugin API on window.ChemThisTry and provides
 * the loadPlugins() bootstrap hook (leaving room for auto-scanning third-party
 * plugins from a directory).
 *
 * Load timing: installPluginHost() + loadPlugins() are called in App's earliest
 * useEffect, before MainLayout's first render and installMenuBridge, so that
 * menu items / command palette entries contributed by plugins are ready when
 * the UI appears.
 *
 * Runtime management (used by Preferences ▸ Plugins):
 *   - getPlugins()        list loaded plugins and their enabled state
 *   - setPluginEnabled()  enable / disable (disabling clears its registry
 *                         contributions and rebuilds the native menu)
 *   - installPluginFromPath()  dynamically import and register a plugin from file text
 *   - uninstallPlugin()   disable and remove
 * The enabled state and installed plugin paths are persisted to localStorage and
 * auto-reloaded after restart.
 */
import { eventBus } from '../lib/eventBus'
import { useConsoleStore } from '../store/consoleStore'
import { useProjectStore } from '../store/projectStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useDatasetStore } from '../store/datasetStore'
import { history } from '../store/historyStore'
import {
  commandRegistry,
  menuContribs,
  viewerRegistry,
  exportFormatRegistry,
  registerCommand,
  addMenuItem,
  registerViewer,
  registerExportFormat,
  runCommand,
  setCurrentOwner,
  clearCurrentOwner,
  removeByOwner,
  getCreatableDocTypes,
} from './registry'
import type { PluginAPI, PluginManifest } from './types'
import { activateExamplePlugin } from './examples/exportJsonPlugin'
import { activateFlowPlugin } from './flowviewer'
import { activateActionTrackerPlugin } from './actiontracker'
import { activateArticlerPlugin } from './articler'
import { pushNativeMenuLabels } from '../lib/nativeMenuLabels'
import { getCurrentLanguage, translateFor } from '../i18n'

/** Build a plugin host API instance (shares the module-level registry singleton). */
function makeApi(): PluginAPI {
  const ipc = window.electron?.ipcRenderer
  return {
    registerCommand,
    addMenuItem,
    registerViewer,
    registerExportFormat,
    runCommand,
    stores: {
      project: useProjectStore,
      workspace: useWorkspaceStore,
      dataset: useDatasetStore,
      history,
    },
    eventBus,
    ipc: {
      send: (c, ...a) => ipc?.send(c, ...a),
      invoke: (c, ...a) =>
        ipc ? ipc.invoke(c, ...a) : Promise.reject(new Error('Electron IPC unavailable')),
      on: (c, l) => (ipc ? ipc.on(c, l) : () => {}),
    },
    log: (msg) => {
      try {
        useConsoleStore.getState().log(msg)
      } catch {
        console.log(msg)
      }
    },
    registry: {
      commands: commandRegistry,
      menuItems: menuContribs,
      viewers: viewerRegistry,
      exportFormats: exportFormatRegistry,
    },
  }
}

let hostInstalled = false
/** Ensure loadPlugins() runs only once per app lifetime (e.g. StrictMode double-invoke). */
let pluginsLoaded = false

/** Set window.ChemThisTry as the stable plugin API entry point (idempotent). */
export function installPluginHost(): void {
  if (hostInstalled) return
  hostInstalled = true
  window.ChemThisTry = makeApi()
}

/* -------------------------------------------------------------------------- */
/*  Runtime plugin management (install / enable / disable / uninstall) + persist */
/* -------------------------------------------------------------------------- */

const ENABLED_KEY = 'chemthis.pluginEnabled'
const INSTALLED_KEY = 'chemthis.installedPlugins'

function loadEnabled(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(ENABLED_KEY) || '{}') as Record<string, boolean>
  } catch {
    return {}
  }
}
function saveEnabled(): void {
  try {
    localStorage.setItem(ENABLED_KEY, JSON.stringify(enabledMap))
  } catch {
    /* ignore quota / unavailable */
  }
}
function loadInstalledPaths(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(INSTALLED_KEY) || '{}') as Record<string, string>
  } catch {
    return {}
  }
}
function saveInstalledPaths(): void {
  try {
    localStorage.setItem(INSTALLED_KEY, JSON.stringify(installedPaths))
  } catch {
    /* ignore */
  }
}

/** id → whether enabled (defaults to enabled when absent). */
const enabledMap: Record<string, boolean> = loadEnabled()
/** id → plugin file path (used to reload after restart). */
const installedPaths: Record<string, string> = loadInstalledPaths()

const loadedPlugins: PluginManifest[] = []

export interface PluginInfo {
  id: string
  name: string
  version?: string
  description?: string
  enabled: boolean
  builtin: boolean
}

/** List the currently loaded plugins and their enabled state (for Preferences ▸ Plugins). */
export function getPlugins(): PluginInfo[] {
  return loadedPlugins.map((p) => ({
    id: p.id,
    name: p.name,
    version: p.version,
    description: p.description,
    enabled: enabledMap[p.id] ?? true,
    builtin: p.id === 'example' || p.id === 'flowviewer' || p.id === 'actiontracker',
  }))
}

/**
 * Enable / disable a plugin. On disable, call its deactivate() and clear all its
 * contributions across the registries (commands / menu items / viewers / export
 * formats), then rebuild the native menu. On enable, re-activate and stamp
 * the owner flag.
 */
export function setPluginEnabled(id: string, enabled: boolean): void {
  const p = loadedPlugins.find((x) => x.id === id)
  if (!p) return
  if (enabled) {
    if (!enabledMap[id]) {
      if (window.ChemThisTry) {
        try {
          setCurrentOwner(id)
          const r = p.activate(window.ChemThisTry)
          if (r && typeof (r as Promise<unknown>).then === 'function') void r
        } catch (e) {
          console.error('[plugin] enable failed', id, e)
        } finally {
          clearCurrentOwner()
        }
      }
      enabledMap[id] = true
      saveEnabled()
    }
  } else {
    try {
      p.deactivate?.()
    } catch (e) {
      console.error('[plugin] disable failed', id, e)
    }
    removeByOwner(id)
    enabledMap[id] = false
    saveEnabled()
  }
  rebuildNativeMenus()
}

/** Register a loaded plugin into the list, activate it as needed, and persist its path. */
async function registerLoadedPlugin(manifest: PluginManifest, path?: string): Promise<void> {
  if (!loadedPlugins.some((p) => p.id === manifest.id)) {
    loadedPlugins.push(manifest)
  }
  if (path) installedPaths[manifest.id] = path
  saveInstalledPaths()

  if (enabledMap[manifest.id] !== false && window.ChemThisTry) {
    try {
      setCurrentOwner(manifest.id)
      const r = manifest.activate(window.ChemThisTry)
      if (r && typeof (r as Promise<unknown>).then === 'function') await r
    } catch (e) {
      console.error('[plugin] activation failed', manifest.id, e)
    } finally {
      clearCurrentOwner()
    }
    enabledMap[manifest.id] = true
    saveEnabled()
  }
  rebuildNativeMenus()
}

/**
 * Dynamically import and register from a plugin module's text (.js/.mjs).
 * Supports two shapes:
 *   - default export of a PluginManifest (with id / name / activate)
 *   - named export of activate (+ optional id / name); when missing, derived
 *     from the file name
 */
export async function installPluginFromPath(
  path: string,
  text: string,
): Promise<PluginManifest | null> {
  const blob = new Blob([text], { type: 'text/javascript' })
  const url = URL.createObjectURL(blob)
  try {
    const mod = await import(/* @vite-ignore */ url)
    const manifest = normalizeManifest(mod, path)
    if (!manifest) return null
    await registerLoadedPlugin(manifest, path)
    return manifest
  } catch (e) {
    console.error('[plugin] install failed', path, e)
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
}

function normalizeManifest(mod: unknown, path: string): PluginManifest | null {
  const m = mod as { default?: PluginManifest; activate?: PluginManifest['activate']; id?: string; name?: string; version?: string; description?: string; deactivate?: PluginManifest['deactivate'] }
  const def = m?.default
  if (def && typeof def.activate === 'function' && def.id && def.name) {
    return def
  }
  if (typeof m?.activate === 'function') {
    const base = path.split(/[\\/]/).pop()?.replace(/\.(js|mjs)$/i, '') ?? 'plugin'
    return {
      id: typeof m.id === 'string' ? m.id : `plugin:${base}`,
      name: typeof m.name === 'string' ? m.name : base,
      version: m.version,
      description: m.description,
      activate: m.activate as PluginManifest['activate'],
      deactivate: m.deactivate,
    }
  }
  return null
}

/** Disable and remove an installed plugin (the built-in example cannot be uninstalled). */
export function uninstallPlugin(id: string): void {
  setPluginEnabled(id, false)
  const i = loadedPlugins.findIndex((p) => p.id === id)
  if (i >= 0) loadedPlugins.splice(i, 1)
  delete installedPaths[id]
  saveInstalledPaths()
  rebuildNativeMenus()
}

/** At startup, silently read back and re-import plugins by their installed paths (persisted across sessions). */
async function reinstallFromPath(path: string): Promise<void> {
  if (!window.electron) return
  const res = (await window.electron.ipcRenderer.invoke('plugin:readFile', path)) as
    | { text?: string }
    | null
  if (!res?.text) return
  await installPluginFromPath(path, res.text)
}

/**
 * Load all plugins. Currently:
 *   1. Activate the built-in example plugin (demonstrating command / menu /
 *      command-palette integration); owner is marked 'example'.
 *   2. Re-import previously "installed" third-party plugin files by their
 *      persisted paths.
 *   3. Apply each plugin's persisted enabled state.
 * After loading, push the menu contributions to the main-process native menu.
 */
export async function loadPlugins(): Promise<void> {
  // Set the flag synchronously so React 18 StrictMode's double-invoke only truly activates once.
  if (pluginsLoaded) return
  pluginsLoaded = true

  const api = window.ChemThisTry
  if (!api) {
    console.warn('[plugin] host not installed, skipping loadPlugins')
    return
  }

  // 1) Built-in example plugin (owner = 'example' so it can be disabled)
  try {
    setCurrentOwner('example')
    const manifest = await activateExamplePlugin(api)
    clearCurrentOwner()
    if (manifest && !loadedPlugins.some((p) => p.id === manifest.id)) {
      loadedPlugins.push(manifest)
    }
  } catch (e) {
    clearCurrentOwner()
    console.error('[plugin] example plugin load failed', e)
  }
  // Apply the example plugin's persisted enabled state
  if (enabledMap['example'] === false) setPluginEnabled('example', false)

  // 1b) Built-in Flow plugin (owner = 'flowviewer' so it can be disabled)
  try {
    setCurrentOwner('flowviewer')
    const manifest = activateFlowPlugin(api)
    clearCurrentOwner()
    if (manifest && !loadedPlugins.some((p) => p.id === manifest.id)) {
      loadedPlugins.push(manifest)
    }
  } catch (e) {
    clearCurrentOwner()
    console.error('[plugin] flow plugin load failed', e)
  }
  if (enabledMap['flowviewer'] === false) setPluginEnabled('flowviewer', false)

  // 1c) Built-in ActionTracker plugin (owner = 'actiontracker' so it can be
  // disabled). Contributes no document type — it mounts its own floating HUD
  // instead, since an activity read-out must stay visible while the user works
  // in any document.
  try {
    setCurrentOwner('actiontracker')
    const manifest = activateActionTrackerPlugin(api)
    clearCurrentOwner()
    if (manifest && !loadedPlugins.some((p) => p.id === manifest.id)) {
      loadedPlugins.push(manifest)
    }
  } catch (e) {
    clearCurrentOwner()
    console.error('[plugin] action tracker plugin load failed', e)
  }
  if (enabledMap['actiontracker'] === false) setPluginEnabled('actiontracker', false)

  // 1d) Built-in Articler plugin (owner = 'articler' so it can be disabled).
  // Registers the `article` document type (Markdown article editor with page
  // and source modes). Like the other built-ins it is always present.
  try {
    setCurrentOwner('articler')
    const manifest = activateArticlerPlugin(api)
    clearCurrentOwner()
    if (manifest && !loadedPlugins.some((p) => p.id === manifest.id)) {
      loadedPlugins.push(manifest)
    }
  } catch (e) {
    clearCurrentOwner()
    console.error('[plugin] articler plugin load failed', e)
  }
  if (enabledMap['articler'] === false) setPluginEnabled('articler', false)

  // 2) Re-import previously installed plugin files
  for (const [id, p] of Object.entries(installedPaths)) {
    if (id === 'example') continue
    try {
      await reinstallFromPath(p)
    } catch (e) {
      console.error(`[plugin] reload installed plugin failed ${id}`, e)
    }
  }

  // 3) Push the menu contributions to the main process, rebuilding the native menu's Plugins section
  rebuildNativeMenus()

  // Notify renderer surfaces (e.g. the MenuBar quick-create bar) that plugin
  // doc types are now registered, so they re-read getCreatableDocTypes().
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('chemthis:plugins-ready'))
  }
}

/** Unload all loaded plugins (calling each one's deactivate). */
export function unloadPlugins(): void {
  for (const p of loadedPlugins) {
    try {
      p.deactivate?.()
    } catch (e) {
      console.error(`[plugin] plugin ${p.id} unload failed`, e)
    }
  }
  loadedPlugins.length = 0
}

/**
 * Push the plugin-registered menu items to the main process, rebuilding the
 * native menu's Plugins section. The main process listens for 'menu:contribs'
 * and then calls rebuildAppMenu().
 *
 * The native menu's own chrome (File / Edit / View … titles and items) and the
 * File ▸ New document-type labels are localised here too: main builds the menu
 * but cannot read the renderer's UI language, so it relies on the label record
 * we send over 'menu:labels'. Re-sending on every rebuild means a plugin
 * reload can never leave the menu stuck in a previous language. The labels
 * resolve through `getCurrentLanguage()`, which mirrors the active language
 * from module init, so this is correct even if it runs before the I18n
 * provider's first effect.
 */
export function rebuildNativeMenus(): void {
  if (!window.electron) return
  pushNativeMenuLabels((k) => translateFor(getCurrentLanguage(), k))
  window.electron.ipcRenderer.send(
    'menu:contribs',
    menuContribs.map((c) => ({
      menu: c.menu,
      label: c.label,
      commandId: c.commandId,
      accelerator: c.accelerator,
      separatorBefore: c.separatorBefore,
    })),
  )
  // Also push the registry-driven "New" document-type list so the native
  // File ▸ New submenu includes plugin doc types (e.g. Flow). Labels are
  // resolved through the same i18n keys the renderer's WebMenuBar uses
  // (`menubar.<type>`), falling back to the registry's English label.
  window.electron.ipcRenderer.send(
    'menu:doc-types',
    getCreatableDocTypes().map((d) => ({
      type: d.type,
      label: localisedDocTypeLabel(d.type, d.label),
    })),
  )
}

/** Localised File ▸ New label for a document type, with English fallback. */
function localisedDocTypeLabel(type: string, fallback: string): string {
  const key = `menubar.${type === 'flowviewer' ? 'flow' : type}`
  const lbl = translateFor(getCurrentLanguage(), key)
  return lbl === key ? fallback : lbl
}
