import { create } from 'zustand'
import { useProjectStore } from './projectStore'
import { useDatasetStore } from './datasetStore'
import { useWorkspaceStore } from './workspaceStore'

export interface HistorySnapshot {
  docs: Record<string, unknown>
  datasets: Record<string, unknown>
}

const LIMIT = 100

// Suspended during bulk operations (app seed, project load) so they don't
// land on the undo stack.
let historyEnabled = true
// Set while a snapshot is being applied (undo/redo). Mutations triggered as a
// *reaction* to that apply (e.g. Moleculer reloading its model from the
// restored molecule) must NOT push a new history entry, or every undo would
// immediately enqueue a no-op redo step.
let isApplying = false
export function setHistoryEnabled(v: boolean) {
  historyEnabled = v
}

function capture(): HistorySnapshot {
  return {
    docs: structuredClone(useProjectStore.getState().docs),
    datasets: structuredClone(useDatasetStore.getState().datasets),
  }
}

function apply(snap: HistorySnapshot) {
  isApplying = true
  useProjectStore.setState({ docs: structuredClone(snap.docs) as never })
  useDatasetStore.setState({ datasets: structuredClone(snap.datasets) as never })
  // Undo/Redo restores `docs` directly (bypassing removeDoc), so close tabs
  // that point to documents which no longer exist in the restored snapshot,
  // and reopen them if Redo brings the document back.
  useWorkspaceStore.getState().pruneMissingTabs()
  useWorkspaceStore.getState().restoreMissingTabs()
  isApplying = false
}

// Coalescing window: mutations that belong to ONE user gesture are merged into
// a single undo step. A gesture is defined by burst timing — consecutive pushes
// closer than GESTURE_GAP_MS (e.g. the many `change` events of one drag) stay
// merged, while a pause longer than that (e.g. releasing a drag, then starting
// a different edit) closes the current gesture and opens a fresh undo step.
// Previously a fixed 250ms idle window merged *separate* gestures that happened
// to fall within it, so undo skipped intermediate steps and discarded redo.
const GESTURE_GAP_MS = 50
let coalescing = false
let pendingBefore: HistorySnapshot | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let lastPushAt = 0

function flush() {
  if (pendingBefore) {
    useHistoryStore.setState((s) => ({
      past: [...s.past, pendingBefore as HistorySnapshot].slice(-LIMIT),
      future: [],
    }))
  }
  coalescing = false
  pendingBefore = null
  timer = null
}

export const useHistoryStore = create<{
  past: HistorySnapshot[]
  future: HistorySnapshot[]
  push: () => void
  undo: () => void
  redo: () => void
  canUndo: () => boolean
  canRedo: () => boolean
}>((set, get) => ({
  past: [],
  future: [],

  push: () => {
    if (!historyEnabled || isApplying) return
    useWorkspaceStore.getState().clearPrunedTabs()
    const now = Date.now()
    const newGesture = !coalescing || now - lastPushAt > GESTURE_GAP_MS
    if (newGesture) {
      // Close the previous gesture as its own undo step before starting fresh.
      if (timer) {
        clearTimeout(timer)
        flush()
      }
      coalescing = true
      pendingBefore = capture()
    }
    lastPushAt = now
    if (timer) clearTimeout(timer)
    timer = setTimeout(flush, 250)
  },

  undo: () => {
    if (timer) {
      clearTimeout(timer)
      flush()
    }
    const { past } = get()
    if (past.length === 0) return
    const cur = capture()
    const prev = past[past.length - 1]
    set({ past: past.slice(0, -1), future: [cur, ...get().future].slice(0, LIMIT) })
    apply(prev)
  },

  redo: () => {
    if (timer) {
      clearTimeout(timer)
      flush()
    }
    const { future } = get()
    if (future.length === 0) return
    const cur = capture()
    const nxt = future[0]
    set({ past: [...get().past, cur].slice(-LIMIT), future: future.slice(1) })
    apply(nxt)
  },

  canUndo: () => get().past.length > 0,
  canRedo: () => get().future.length > 0,
}))

/** Convenience helper for non-React call sites. */
export const history = {
  push: () => useHistoryStore.getState().push(),
  undo: () => useHistoryStore.getState().undo(),
  redo: () => useHistoryStore.getState().redo(),
}
