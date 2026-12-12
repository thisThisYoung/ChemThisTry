/**
 * Lightweight user preferences stored in localStorage.
 *
 * Unlike the in-memory UI state in preferencesStore (open/tab), these are
 * durable cross-session values. The pattern mirrors src/lib/agentChat.ts:
 * a single JSON blob read/written through safe helpers with a sane default.
 */

import type { GraphBinding } from '../types'

/** Mouse navigation styles for the 3D Moleculer (3Dmol) viewer. */
export type MoleculerControlScheme = 'blender' | '3dsmax' | 'vesta'

/** Options shown in the Preferences → Moleculer controls dropdown. */
export const MOLECULER_CONTROL_SCHEMES: { id: MoleculerControlScheme; labelKey: string }[] = [
  { id: 'blender', labelKey: 'moleculer.controlScheme.blender' },
  { id: '3dsmax', labelKey: 'moleculer.controlScheme.3dsmax' },
  { id: 'vesta', labelKey: 'moleculer.controlScheme.vesta' },
]

/** Fired whenever saveUserPrefs() writes, so listeners (e.g. the Moleculer
 *  viewer) can re-read the control scheme and apply it live. */
export const PREFS_CHANGED_EVENT = 'chemthis:prefs-changed'

/** Default export format offered first in the export dialogs. */
export type ExportFormat = 'png' | 'svg' | 'pdf' | 'eps' | 'tiff'

/** Defaults applied when an export is started and the user hasn't changed them. */
export interface ExportDefaults {
  format: ExportFormat
  /** Raster resolution in dots per inch (PNG/TIFF). */
  dpi: number
  /** Drop the (usually white) background so the figure sits on a transparent canvas. */
  transparent: boolean
  /** Embed fonts inside vector formats (PDF/EPS) for portable typography. */
  embedFonts: boolean
  /** Extra page margin in millimetres (PDF/EPS). */
  marginMm: number
}

/** Defaults applied to newly created graphs (chart type, fonts, legend, grid). */
export interface GraphDefaults {
  chartType: GraphBinding['chartType']
  /** Font size for axis tick labels, in points. */
  axisFontSize: number
  axisFontFamily: string
  /** Font size for axis titles / data labels, in points. */
  labelFontSize: number
  showLegend: boolean
  showGrid: boolean
  /** Named color palette applied to new series. */
  palette: string
}

export interface UserPrefs {
  /** When true, destructive actions (e.g. deleting a project item) skip the confirm dialog. */
  skipDeleteConfirm: boolean
  /** Mouse navigation style for the 3D Moleculer viewer. Defaults to Blender. */
  moleculerControlScheme: MoleculerControlScheme
  /** Export dialog starting values. */
  exportDefaults: ExportDefaults
  /** New-graph starting values. */
  graphDefaults: GraphDefaults
  /** External Agent bridge (MCP): allow local agent software (WorkBuddy, …)
   *  to drive the app through the loopback HTTP server in the main process.
   *  Off by default — enabling binds 127.0.0.1 and publishes a tokened
   *  discovery file (see electron/agentServer.ts). */
  agentBridge: boolean
  /** Agent read-only mode: only read-shaped tools are allowed (list/get/
   *  describe/read/open); everything that mutates the project — and the
   *  arbitrary-code run_python — is rejected with a clear error. */
  agentReadOnly: boolean
}

const KEY = 'chemthis.userPrefs'

export const DEFAULT_EXPORT_DEFAULTS: ExportDefaults = {
  format: 'png',
  dpi: 300,
  transparent: false,
  embedFonts: true,
  marginMm: 0,
}

export const DEFAULT_GRAPH_DEFAULTS: GraphDefaults = {
  chartType: 'line',
  axisFontSize: 12,
  axisFontFamily: 'sans-serif',
  labelFontSize: 12,
  showLegend: true,
  showGrid: true,
  palette: 'default',
}

const DEFAULTS: UserPrefs = {
  skipDeleteConfirm: false,
  moleculerControlScheme: 'blender',
  exportDefaults: { ...DEFAULT_EXPORT_DEFAULTS },
  graphDefaults: { ...DEFAULT_GRAPH_DEFAULTS },
  agentBridge: false,
  agentReadOnly: false,
}

function isValidScheme(s: unknown): s is MoleculerControlScheme {
  return s === 'blender' || s === '3dsmax' || s === 'vesta'
}

function loadPrefs(): UserPrefs {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserPrefs>
      const scheme = parsed.moleculerControlScheme
      return {
        skipDeleteConfirm: !!parsed.skipDeleteConfirm,
        moleculerControlScheme: isValidScheme(scheme) ? scheme : 'blender',
        // Shallow-merge the nested objects so newly added fields get their
        // defaults even when an older saved blob lacks them.
        exportDefaults: { ...DEFAULT_EXPORT_DEFAULTS, ...(parsed.exportDefaults || {}) },
        graphDefaults: { ...DEFAULT_GRAPH_DEFAULTS, ...(parsed.graphDefaults || {}) },
        agentBridge: !!parsed.agentBridge,
        agentReadOnly: !!parsed.agentReadOnly,
      }
    }
  } catch {
    /* ignore corrupt / unavailable storage */
  }
  return {
    skipDeleteConfirm: DEFAULTS.skipDeleteConfirm,
    moleculerControlScheme: DEFAULTS.moleculerControlScheme,
    exportDefaults: { ...DEFAULT_EXPORT_DEFAULTS },
    graphDefaults: { ...DEFAULT_GRAPH_DEFAULTS },
    agentBridge: DEFAULTS.agentBridge,
    agentReadOnly: DEFAULTS.agentReadOnly,
  }
}

export function getUserPrefs(): UserPrefs {
  return loadPrefs()
}

export function saveUserPrefs(p: UserPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p))
    window.dispatchEvent(new Event(PREFS_CHANGED_EVENT))
  } catch {
    /* ignore */
  }
}

/** Which top-level section of the preferences can be reset independently. */
export type PrefSection = 'general' | 'graph' | 'export'

/**
 * Reset one section (or the whole preferences blob) back to its defaults.
 * Returns the new preferences object. Other sections are preserved when a
 * single section is named.
 */
export function resetUserPrefs(section?: PrefSection): UserPrefs {
  const current = loadPrefs()
  const next: UserPrefs =
    section === 'export'
      ? { ...current, exportDefaults: { ...DEFAULT_EXPORT_DEFAULTS } }
      : section === 'graph'
      ? { ...current, graphDefaults: { ...DEFAULT_GRAPH_DEFAULTS } }
      : section === 'general'
      ? {
          ...current,
          skipDeleteConfirm: DEFAULTS.skipDeleteConfirm,
          moleculerControlScheme: DEFAULTS.moleculerControlScheme,
        }
      : {
          ...DEFAULTS,
          exportDefaults: { ...DEFAULT_EXPORT_DEFAULTS },
          graphDefaults: { ...DEFAULT_GRAPH_DEFAULTS },
        }
  saveUserPrefs(next)
  return next
}
