import { Table2, LineChart, Hexagon, Box, Layers, Workflow, File, FileText, type LucideIcon } from 'lucide-react'
import type { DocType } from '../types'

// Single source of truth for the per-document-type icon.
// Used by the MenuBar / Command Palette quick-create bar, the Welcome page,
// and the Project Explorer tree, so the same glyph always represents the same
// document type (sheet uses Table2 to match the menu bar).
const MAP: Record<string, LucideIcon> = {
  sheet: Table2,
  graph: LineChart,
  sketch: Hexagon,
  molecule: Box,
  canvas: Layers,
  // First-party built-in Flow plugin (Draw.io / diagrams.net).
  flow: Workflow,
  // Runtime doc type is `flowviewer` (plugin id). Map it to the same Workflow
  // glyph so the explorer tree shows the correct icon (not the generic File).
  flowviewer: Workflow,
  // First-party Articler plugin (Markdown article editor).
  article: FileText,
}

export const DOC_TYPE_ICON = MAP

// Look up the icon for an (possibly plugin-provided) document type, falling
// back to a generic file icon for unknown types.
export function docTypeIcon(type: string): LucideIcon {
  return MAP[type as DocType] ?? File
}
