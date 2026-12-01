/**
 * Built-in Articler plugin (first-party, always present).
 *
 * Registers a new document type `article` whose viewer is a Markdown article
 * editor with two modes:
 *   - Page mode   : Word-style WYSIWYG (real measured pagination lands in a
 *                   later task; this P0 shell renders a stopgap paper preview).
 *   - Source mode : Obsidian-style Markdown live preview (the full CodeMirror 6
 *                   engine lands in a later task; this P0 shell uses a bound
 *                   textarea so the document is already editable + persisted).
 *
 * Because the plugin host routes Pane rendering through `getViewer(type)`
 * *before* the built-in switch, an `article` doc is rendered by this viewer
 * exactly like the five built-in doc types — it is a peer module, has a New
 * entry (driven by getCreatableDocTypes), and persists its content in
 * `doc.mdText` (embedded in the .ctt project).
 */
import type { PluginAPI, PluginManifest } from '../types'
import Articler from './Articler'
import { getCurrentLanguage, translateFor } from '../../i18n'

export function activateArticlerPlugin(api: PluginAPI): PluginManifest {
  const manifest: PluginManifest = {
    id: 'articler',
    name: 'Articler',
    version: '1.0.0',
    description:
      'Built-in Markdown article editor (page + source modes), integrated as a first-party document type.',
    activate(a) {
      a.registerViewer({
        type: 'article',
        label: translateFor(getCurrentLanguage(), 'menubar.article'),
        icon: 'article',
        component: Articler,
      })
    },
    deactivate() {
      // Viewer contributions are cleared by removeByOwner() in the host.
    },
  }
  manifest.activate(api)
  return manifest
}
