import { create } from 'zustand'

// Tracks which viewer (document) the mouse pointer is currently over. This is
// the "Blender-style" focus model: keyboard shortcuts (undo/redo, …) act on the
// panel under the cursor, not on the last keyboard-focused element.
interface FocusState {
  activeViewer: string | null
  setActiveViewer: (id: string | null) => void
}

export const useFocusStore = create<FocusState>((set) => ({
  activeViewer: null,
  setActiveViewer: (id) => set({ activeViewer: id }),
}))
