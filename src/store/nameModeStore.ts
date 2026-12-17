import { create } from 'zustand'

/**
 * Global plot-console column-name display mode (#1321) — shared across ALL
 * DataViewer instances and persisted across sessions (user request: toggling
 * 标签行/标题行 in one plot console must flip every other open console too).
 * Stored in localStorage under `chemthis.plotNameMode`; a plain zustand store
 * (not the UserPrefs blob) because every DataViewer subscribes here and must
 * re-render live when another instance toggles.
 */

export type NameMode = 'label' | 'title'

const KEY = 'chemthis.plotNameMode'

function load(): { x: NameMode; y: NameMode } {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const p = JSON.parse(raw) as Partial<{ x: NameMode; y: NameMode }>
      return {
        x: p.x === 'title' ? 'title' : 'label',
        y: p.y === 'title' ? 'title' : 'label',
      }
    }
  } catch {
    /* ignore corrupt / unavailable storage */
  }
  return { x: 'label', y: 'label' }
}

interface NameModeState {
  x: NameMode
  y: NameMode
  toggle: (axis: 'x' | 'y') => void
}

export const useNameModeStore = create<NameModeState>((set, get) => ({
  ...load(),
  toggle: (axis) => {
    const cur = get()
    // Write only the data fields — spreading `cur` would drag the `toggle`
    // function into the set() patch and the persisted JSON object.
    const next = { x: cur.x, y: cur.y, [axis]: cur[axis] === 'label' ? ('title' as const) : ('label' as const) } as { x: NameMode; y: NameMode }
    try {
      localStorage.setItem(KEY, JSON.stringify(next))
    } catch {
      /* ignore */
    }
    set(next)
  },
}))
