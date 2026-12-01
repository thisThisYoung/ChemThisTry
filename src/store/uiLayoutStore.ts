/**
 * Durable UI layout sizing (cross-session) for the four resizable chrome
 * regions: the left Project Explorer (width), the bottom Console/Terminal
 * panel (height), each viewer's right Outliner panel (width), and the
 * horizontal split *inside* the Console between Terminal/AI (left) and the
 * Operation History widget (right).
 *
 * Values are held in a zustand store and mirrored to localStorage under
 * `chemthis.uiLayout` so they survive app restarts. During a drag the setters
 * update the in-memory value only (for smooth rendering); `commit()` writes
 * the snapshot to localStorage once, on drag end, to avoid thrashing storage.
 */

import { create } from 'zustand'

export interface UiLayoutState {
  projectExplorerWidth: number
  consoleHeight: number
  outlinerWidth: number
  /** Fraction of the console width given to the Terminal/AI column (0–1). */
  consoleSplitRatio: number
  /** Live update during drag — does NOT persist. */
  setProjectExplorerWidth: (w: number) => void
  setConsoleHeight: (h: number) => void
  setOutlinerWidth: (w: number) => void
  setConsoleSplitRatio: (r: number) => void
  /** Persist the current values to localStorage. Call on drag end. */
  commit: () => void
}

const KEY = 'chemthis.uiLayout'

const DEFAULTS = {
  projectExplorerWidth: 240,
  consoleHeight: 220,
  // 260: the DataViewer plot console's axis rows are six-column mini tables
  // (name | divider | side-btn | divider | err | divider | label, min total
  // ~197px after paddings); 220 left no redistribution slack and the label
  // column got clipped instead of hugging the panel edge (#1329d).
  outlinerWidth: 260,
  consoleSplitRatio: 0.75,
}

/** [min, max] clamp ranges. Sizes in px; consoleSplitRatio is a 0–1 fraction. */
const RANGES = {
  projectExplorerWidth: [160, 480] as [number, number],
  consoleHeight: [80, 600] as [number, number],
  outlinerWidth: [160, 480] as [number, number],
  consoleSplitRatio: [0.3, 0.9] as [number, number],
}

function clamp(value: number, range: [number, number]): number {
  const [min, max] = range
  if (Number.isNaN(value)) return min
  return Math.min(max, Math.max(min, Math.round(value)))
}

/** Like `clamp` but WITHOUT rounding — for fractional ratios (0–1) where
 *  `Math.round` would snap the value to an integer and break smooth drag. */
function clampNum(value: number, range: [number, number]): number {
  const [min, max] = range
  if (Number.isNaN(value)) return min
  return Math.min(max, Math.max(min, value))
}

function load(): {
  projectExplorerWidth: number
  consoleHeight: number
  outlinerWidth: number
  consoleSplitRatio: number
} {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const p = JSON.parse(raw) as Partial<Record<keyof typeof DEFAULTS, number>>
      return {
        projectExplorerWidth: clamp(p.projectExplorerWidth ?? DEFAULTS.projectExplorerWidth, RANGES.projectExplorerWidth),
        consoleHeight: clamp(p.consoleHeight ?? DEFAULTS.consoleHeight, RANGES.consoleHeight),
        outlinerWidth: clamp(p.outlinerWidth ?? DEFAULTS.outlinerWidth, RANGES.outlinerWidth),
        consoleSplitRatio: clampNum(p.consoleSplitRatio ?? DEFAULTS.consoleSplitRatio, RANGES.consoleSplitRatio),
      }
    }
  } catch {
    /* ignore corrupt / unavailable storage */
  }
  return { ...DEFAULTS }
}

function persist(s: {
  projectExplorerWidth: number
  consoleHeight: number
  outlinerWidth: number
  consoleSplitRatio: number
}): void {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        projectExplorerWidth: s.projectExplorerWidth,
        consoleHeight: s.consoleHeight,
        outlinerWidth: s.outlinerWidth,
        consoleSplitRatio: s.consoleSplitRatio,
      }),
    )
  } catch {
    /* ignore */
  }
}

const initial = load()

export const useUiLayoutStore = create<UiLayoutState>((set, get) => ({
  ...initial,
  setProjectExplorerWidth: (w) =>
    set({ projectExplorerWidth: clamp(w, RANGES.projectExplorerWidth) }),
  setConsoleHeight: (h) => set({ consoleHeight: clamp(h, RANGES.consoleHeight) }),
  setOutlinerWidth: (w) => set({ outlinerWidth: clamp(w, RANGES.outlinerWidth) }),
  setConsoleSplitRatio: (r) =>
    set({ consoleSplitRatio: clampNum(r, RANGES.consoleSplitRatio) }),
  commit: () => {
    const { projectExplorerWidth, consoleHeight, outlinerWidth, consoleSplitRatio } = get()
    persist({ projectExplorerWidth, consoleHeight, outlinerWidth, consoleSplitRatio })
  },
}))
