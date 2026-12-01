// Per-viewer action overrides, keyed by document id. A viewer that owns a
// *local* undo/redo stack (Sketcher → Ketcher, Canvas → Fabric) registers its
// handlers here so the global shortcut dispatcher can route Undo/Redo to the
// viewer under the mouse instead of always hitting project-wide history.
export interface ViewerActions {
  undo?: () => void
  redo?: () => void
}

const registry = new Map<string, ViewerActions>()

export const viewerActions = {
  register(id: string, actions: ViewerActions) {
    registry.set(id, { ...(registry.get(id) ?? {}), ...actions })
  },
  unregister(id: string) {
    registry.delete(id)
  },
  get(id: string | null): ViewerActions | undefined {
    return id ? registry.get(id) : undefined
  },
}
