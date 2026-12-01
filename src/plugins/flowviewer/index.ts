/**
 * Built-in Flow plugin (first-party, always present).
 *
 * Registers a new document type `flowviewer` whose viewer is a self-built
 * React Flow diagram editor (@xyflow/react). Because the plugin host routes
 * Pane rendering through `getViewer(type)` *before* the built-in switch, a
 * `flowviewer` doc is rendered by this viewer exactly like the five built-in
 * doc types — it is a
 * peer module, has a New entry (driven by getCreatableDocTypes), appears as a
 * node in the relationship graph, and can be imported into a Canvas.
 *
 * The diagram model is persisted as a JSON string `{nodes, edges}` on
 * `doc.flow`; Undo/Redo is wired into the global history store.
 */
import type { PluginAPI, PluginManifest } from '../types'
import FlowViewer from './FlowViewer'

export function activateFlowPlugin(api: PluginAPI): PluginManifest {
  const manifest: PluginManifest = {
    id: 'flowviewer',
    name: 'FlowViewer',
    version: '1.0.0',
    description:
      'Built-in React Flow diagram editor (shapes, connectors, text, SVG export), integrated as a first-party document type.',
    activate(a) {
      a.registerViewer({
        type: 'flowviewer',
        label: 'Flow',
        icon: 'workflow',
        component: FlowViewer,
      })
    },
    deactivate() {
      // Viewer contributions are cleared by removeByOwner() in the host.
    },
  }
  manifest.activate(api)
  return manifest
}
