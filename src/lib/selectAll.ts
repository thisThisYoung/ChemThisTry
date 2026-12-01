// Focus-aware "Select All" (Cmd/Ctrl+A) router.
//
// The behavior of Cmd/Ctrl+A varies by which panel currently holds the cursor:
//   • Project Explorer (and the nested Relationship Graph) → select all docs
//   • DataViewer (table)                                  → select all cells
//     (header bands ── Title/Unit/Label ── plus data cells)
//   • Outliner (FlowViewer)                              → select all objects
//   • Console / Terminal                                 → select all output
//   • Sketcher                                           → select all atoms/bonds
//   • Moleculer                                          → select all atoms/bonds
//   • Canvas (Fabric)                                    → select all canvas objects
//   • FlowViewer (work area)                             → select all nodes/edges
//   • anywhere else                                      → invalid (no-op)
//
// Resolution uses the cursor position via getRegionUnderPointer() (the same
// cursor-position routing already used by the X-delete and Shift+A shortcuts),
// so "where the mouse is" decides the target rather than the last-clicked node.
// For 'none' targets we intentionally do NOT preventDefault, leaving the
// browser's native behavior intact (e.g. a focused text field keeps its own
// select-all, and panels we don't handle simply do nothing special).

import { getRegionUnderPointer, type Region } from '../store/regionStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useProjectStore } from '../store/projectStore'

export type SelectAllTarget =
  | 'explorer'
  | 'dataviewer'
  | 'outliner'
  | 'console'
  | 'sketcher'
  | 'moleculer'
  | 'canvas'
  | 'flowviewer'
  | 'none'

// Map a coarse region to the panel whose select-all we own. relGraph is nested
// inside projectExplorer and has no selection state of its own, so it reuses
// the Explorer's "select all documents" action. The four canvas-type views
// each get their own region + event so a split screen (e.g. Fabric Canvas
// beside FlowViewer) never cross-fires Cmd+A between them.
const REGION_TO_TARGET: Partial<Record<Region, SelectAllTarget>> = {
  projectExplorer: 'explorer',
  relGraph: 'explorer',
  dataviewer: 'dataviewer',
  outliner: 'outliner',
  console: 'console',
  sketcher: 'sketcher',
  moleculer: 'moleculer',
  canvas: 'canvas',
  flowviewer: 'flowviewer',
}

export function getSelectAllTarget(): SelectAllTarget {
  const region = getRegionUnderPointer()
  return REGION_TO_TARGET[region] ?? 'none'
}

// True when the key event originates from a typing surface, where a global
// shortcut must NOT override the field's own text selection.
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

// Panels that may contain a dedicated text input/editor (search box, formula
// field, node label editor, etc.). When the cursor is *inside* such a field we
// skip the global handler so the native Ctrl+A selects the field's text
// instead of every object in the canvas. Every other surface within the panel
// still triggers the panel-wide select-all.
const TYPING_EXEMPT: ReadonlySet<SelectAllTarget> = new Set<SelectAllTarget>([
  'dataviewer',
  'canvas',
  'flowviewer',
  'sketcher',
  'moleculer',
])

// Dispatch the right per-panel select-all event. Pass the keydown event so we
// can veto the browser's page-wide selection for the panels we handle.
export function dispatchFocusSelectAll(e?: KeyboardEvent): void {
  const target = getSelectAllTarget()
  if (target === 'none') return // not a panel we own → leave native behavior
  // Typing-surface exemption: while a text field inside one of these views holds
  // focus, let the native Ctrl+A select that field's text instead of the whole
  // panel. We skip entirely (no preventDefault, no stopPropagation) so the
  // editor keeps its in-field selection and any conflicting native handler is
  // untouched.
  if (target && TYPING_EXEMPT.has(target) && e && isTypingTarget(e.target)) return
  if (e) e.preventDefault()
  // DataViewer only: AG Grid binds its own range "select all" to Ctrl+A, so we
  // block the keydown from reaching it (capture-phase stopPropagation) and let
  // only our handler run. Other panels have no conflicting native handler.
  if (target === 'dataviewer' && e) e.stopPropagation()
  switch (target) {
    case 'explorer':
      window.dispatchEvent(new CustomEvent('ctt:select-all-explorer'))
      break
    case 'dataviewer':
      window.dispatchEvent(new CustomEvent('ctt:select-all-dataviewer'))
      break
    case 'outliner':
      window.dispatchEvent(new CustomEvent('ctt:select-all-outliner'))
      break
    case 'console':
      window.dispatchEvent(new CustomEvent('ctt:select-all-console'))
      break
    case 'sketcher':
      window.dispatchEvent(new CustomEvent('ctt:select-all-sketcher'))
      break
    case 'moleculer':
      window.dispatchEvent(new CustomEvent('ctt:select-all-moleculer'))
      break
    case 'canvas':
      window.dispatchEvent(new CustomEvent('ctt:select-all-canvas'))
      break
    case 'flowviewer':
      window.dispatchEvent(new CustomEvent('ctt:select-all-flowviewer'))
      break
  }
}

// Menu-driven Select All (Edit ▸ Select All, WebMenuBar "Select All"): the
// cursor is over the menu bar, not a panel, so cursor-based routing would
// resolve to 'none'. Instead route by the active document's type and dispatch
// the matching panel event for the viewers that define a Select All.
export function dispatchSelectAllForActiveViewer(): void {
  const ws = useWorkspaceStore.getState()
  const pane = ws.panes.find((p) => p.id === ws.activePaneId) ?? ws.panes[0]
  const tab = pane?.tabs.find((t) => t.id === pane.activeTabId)
  if (!tab) return
  const doc = useProjectStore.getState().docs[tab.docId]
  if (!doc) return
  switch (doc.type) {
    case 'sheet':
      window.dispatchEvent(new CustomEvent('ctt:select-all-dataviewer'))
      break
    case 'canvas':
      window.dispatchEvent(new CustomEvent('ctt:select-all-canvas'))
      break
    case 'flowviewer':
    case 'flow':
      window.dispatchEvent(new CustomEvent('ctt:select-all-flowviewer'))
      break
    case 'sketch':
      window.dispatchEvent(new CustomEvent('ctt:select-all-sketcher'))
      break
    case 'molecule':
      window.dispatchEvent(new CustomEvent('ctt:select-all-moleculer'))
      break
    default:
      break
  }
}
