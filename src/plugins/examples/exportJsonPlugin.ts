/**
 * Example plugin: Export Sheet as JSON
 *
 * Demonstrates three plugin API entry points:
 *   - registerCommand  : register an executable command
 *   - addMenuItem      : contribute an item to the upper native menu's "Plugins" section
 *   - palette: true    : make the command appear in the Cmd/Ctrl+Shift+P command palette
 *
 * Function: export the currently active Sheet's data as a JSON file (browser download).
 * A real plugin could instead write to disk, call IPC, render a custom viewer, etc.
 */
import type { PluginAPI, PluginManifest } from '../types'

function exportSheetAsJson(api: PluginAPI): void {
  const ws = api.stores.workspace.getState()
  const pane = ws.panes.find((p) => p.id === ws.activePaneId) ?? ws.panes[0]
  const tab = pane?.tabs.find((t) => t.id === pane.activeTabId)
  if (!tab) {
    api.log('No document is open')
    return
  }
  const doc = api.stores.project.getState().docs[tab.docId]
  if (!doc) return
  if (doc.type !== 'sheet') {
    api.log('The example plugin only supports Sheet-type documents')
    return
  }
  const ds = api.stores.dataset.getState().datasets[doc.id]
  if (!ds) {
    api.log('This Sheet has no associated data')
    return
  }
  const payload = {
    name: doc.name,
    columns: ds.columns.map((c) => ({
      name: c.name,
      unit: c.unit,
      label: c.label,
      values: c.values,
    })),
  }
  const json = JSON.stringify(payload, null, 2)
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${doc.name}.json`
  a.click()
  URL.revokeObjectURL(url)
  api.log(`Exported "${doc.name}" as JSON`)
}

/**
 * Activate the example plugin. Returns its manifest so the host can manage the lifecycle.
 */
export function activateExamplePlugin(api: PluginAPI): PluginManifest {
  const manifest: PluginManifest = {
    id: 'example.export-json',
    name: 'Export Sheet as JSON',
    version: '1.0.0',
    description: 'Demo plugin: exports the active Sheet data as a JSON file.',
    activate(a) {
      a.registerCommand({
        id: 'example:exportJson',
        title: 'Export Active Sheet as JSON',
        palette: true,
        category: 'Plugins',
        run: () => exportSheetAsJson(a),
      })
      a.addMenuItem({
        menu: 'File',
        label: 'Export Sheet as JSON (Plugin)',
        commandId: 'example:exportJson',
        separatorBefore: true,
      })
    },
    deactivate() {
      // Commands / menu items persist for the renderer's lifetime; a real
      // plugin can clean up here.
    },
  }
  manifest.activate(api)
  return manifest
}
