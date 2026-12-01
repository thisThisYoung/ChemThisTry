/**
 * ChemThisTry Plugin Author Type Entry.
 *
 * In your third-party plugin:
 *
 *   import type { PluginAPI, PluginManifest } from 'chemthistry/plugin-api'
 *
 *   const plugin: PluginManifest = {
 *     id: 'my-plugin',
 *     name: 'My Plugin',
 *     activate(api: PluginAPI) {
 *       api.registerCommand({
 *         id: 'my-plugin:hello',
 *         title: 'Say Hello',
 *         palette: true,            // appears in the Cmd/Ctrl+Shift+P command palette
 *         run: () => api.log('hello'),
 *       })
 *       api.addMenuItem({ menu: 'File', label: 'Say Hello', commandId: 'my-plugin:hello' })
 *     },
 *   }
 *
 * Available extension points:
 *   - registerCommand / runCommand     Commands (menus, palette, programmatic)
 *   - addMenuItem                      Native menu "Plugins" section items
 *   - registerViewer                   New document types → React components
 *   - registerExportFormat             New export formats (vector / structure)
 *   - stores / eventBus / ipc / log    Data and capability access
 */
export type {
  PluginAPI,
  PluginManifest,
  PluginStores,
  CommandDef,
  MenuItemDef,
  MenuName,
  ViewerDef,
  ExportFormatDef,
  ExportFormatContext,
  DocType,
  AnyDocType,
} from './types'
