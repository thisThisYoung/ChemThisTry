import { create } from 'zustand'
import type { PaneNode, ProjectDoc, WorkspaceTab } from '../types'
import { useProjectStore } from './projectStore'

let counter = 0
const uid = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${(counter++).toString(36)}`
// Tabs removed by Undo when their document disappears from the restored docs
// snapshot. Remembered so Redo can restore the exact tab in its original pane;
// cleared whenever a new edit is pushed to the history stack.
let prunedTabs: Array<{ paneId: string; index: number; tab: WorkspaceTab }> = []

export function makePane(): PaneNode {
  return { id: uid('pane'), tabs: [], activeTabId: null }
}

/** Flatten every open tab across all panes in stable document order. */
function flattenTabs(panes: PaneNode[]): { paneId: string; tabId: string }[] {
  const order: { paneId: string; tabId: string }[] = []
  for (const p of panes) for (const t of p.tabs) order.push({ paneId: p.id, tabId: t.id })
  return order
}

interface WorkspaceState {
  panes: PaneNode[]
  activePaneId: string
  /** Per-doc viewer viewport (zoom/pan, dataZoom, center…) persisted with the
   *  project so a File→Open restores each viewer's on-screen position. */
  viewports: Record<string, unknown>
  openDoc: (doc: ProjectDoc) => void
  closeTab: (paneId: string, tabId: string) => void
  closeDoc: (docId: string) => void
  /** Drop tabs whose document no longer exists (used after Undo/Redo restores
   *  a docs snapshot that predates the document's creation). */
  pruneMissingTabs: () => void
  /** Re-open tabs pruned by Undo once their document reappears (Redo). */
  restoreMissingTabs: () => void
  clearPrunedTabs: () => void
  setActivePane: (paneId: string) => void
  setActiveTab: (paneId: string, tabId: string) => void
  splitPane: () => void
  closePane: (paneId: string) => void
  setPaneSize: (paneId: string, size: number) => void
  /** Record the live viewport for a doc (called by Canvas/GraphViewer on pan/
   *  zoom so it survives a project save + reopen). */
  setViewport: (docId: string, vp: unknown) => void
  /** Cycle to the next open tab across all panes (used by Shift+Tab). */
  cycleNextTab: () => void
  /** Win+Tab-style document switcher. Shift+Tab opens it; Tab/arrow keys move
   *  the selection while Shift is held; releasing Shift commits and navigates.
   *  Items include every project document: open tabs first, then closed docs. */
  switcherOpen: boolean
  switcherIndex: number
  switcherItems: { docId: string; paneId?: string; tabId?: string }[]
  buildSwitcherItems: () => { docId: string; paneId?: string; tabId?: string }[]
  openSwitcher: () => void
  moveSwitcher: (dir: number) => void
  commitSwitcher: () => void
  cancelSwitcher: () => void
  /** Per-doc viewer preview (data URL) for the switcher cards. Transient (not
   *  persisted); refreshed while a doc is the active tab (see Pane.tsx). */
  thumbnails: Record<string, string>
  setThumbnail: (docId: string, url: string) => void
  /** On-demand capture request: when set to a non-null docId, the Pane that has
   *  this doc as active will fire a one-shot thumbnail capture. Used by the
   *  Win+Tab switcher pre-capture cycle to avoid continuous polling. */
  captureRequestFor: string | null
  requestCaptureFor: (docId: string) => void
  clearCaptureRequest: () => void
  moveTab: (from: { paneId: string; tabId: string }, toPaneId: string) => void
  reorderTab: (paneId: string, fromTabId: string, toTabId: string) => void
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  panes: [makePane()],
  activePaneId: '',
  viewports: {},
  // Win+Tab-style switcher: closed until Shift+Tab is pressed.
  switcherOpen: false,
  switcherIndex: 0,
  switcherItems: [],
  // Per-doc preview thumbnails (transient; not part of the saved project).
  thumbnails: {},
  captureRequestFor: null,

  openDoc: (doc) => {
    const state = get()
    const targetPaneId = state.activePaneId || state.panes[0].id
    set((s) => ({
      panes: s.panes.map((p) => {
        if (p.id !== targetPaneId) return p
        const existing = p.tabs.find((t) => t.docId === doc.id)
        if (existing) {
          return { ...p, activeTabId: existing.id }
        }
        const tab: WorkspaceTab = {
          id: uid('tab'),
          docId: doc.id,
          type: doc.type,
          title: doc.name,
        }
        return { ...p, tabs: [...p.tabs, tab], activeTabId: tab.id }
      }),
    }))
  },

  closeTab: (paneId, tabId) =>
    set((s) => ({
      panes: s.panes
        .map((p) => {
          if (p.id !== paneId) return p
          const idx = p.tabs.findIndex((t) => t.id === tabId)
          const tabs = p.tabs.filter((t) => t.id !== tabId)
          let activeTabId = p.activeTabId
          if (p.activeTabId === tabId) {
            const fallback = tabs[idx] ?? tabs[idx - 1] ?? null
            activeTabId = fallback ? fallback.id : null
          }
          return { ...p, tabs, activeTabId }
        })
        .filter((p) => p.tabs.length > 0 || p.id === s.panes[0].id),
    })),

  // Close every tab that references a given document (used when a doc is deleted).
  closeDoc: (docId) =>
    set((s) => ({
      panes: s.panes
        .map((p) => {
          if (!p.tabs.some((t) => t.docId === docId)) return p
          const tabs = p.tabs.filter((t) => t.docId !== docId)
          const removedActive = p.activeTabId && !tabs.some((t) => t.id === p.activeTabId)
          const activeTabId = removedActive ? (tabs[tabs.length - 1]?.id ?? null) : p.activeTabId
          return { ...p, tabs, activeTabId }
        })
        .filter((p) => p.tabs.length > 0 || p.id === s.panes[0].id),
    })),

  pruneMissingTabs: () =>
    set((s) => {
      const docs = useProjectStore.getState().docs
      const panes = s.panes.map((p) => {
        const tabs: WorkspaceTab[] = []
        p.tabs.forEach((t, idx) => {
          if (docs[t.docId]) tabs.push(t)
          else prunedTabs.push({ paneId: p.id, index: idx, tab: t })
        })
        if (tabs.length === p.tabs.length) return p
        const activeTabId = tabs.some((t) => t.id === p.activeTabId)
          ? p.activeTabId
          : (tabs[tabs.length - 1]?.id ?? null)
        return { ...p, tabs, activeTabId }
      })
      return {
        panes: panes.filter((p) => p.tabs.length > 0 || p.id === s.panes[0].id),
        activePaneId: panes.some((p) => p.id === s.activePaneId)
          ? s.activePaneId
          : (panes[0]?.id ?? s.activePaneId),
      }
    }),

  restoreMissingTabs: () =>
    set((s) => {
      if (prunedTabs.length === 0) return {}
      const docs = useProjectStore.getState().docs
      const remaining: typeof prunedTabs = []
      let panes = s.panes
      for (const rec of prunedTabs) {
        if (!docs[rec.tab.docId] || panes.some((p) => p.tabs.some((t) => t.docId === rec.tab.docId))) {
          remaining.push(rec)
          continue
        }
        panes = panes.map((p) => {
          if (p.id !== rec.paneId) return p
          const tabs = [...p.tabs]
          tabs.splice(Math.min(rec.index, tabs.length), 0, rec.tab)
          return { ...p, tabs, activeTabId: p.activeTabId ?? rec.tab.id }
        })
      }
      prunedTabs = remaining
      return { panes }
    }),

  clearPrunedTabs: () => { prunedTabs = [] },

  setActivePane: (paneId) => set({ activePaneId: paneId }),
  setActiveTab: (paneId, tabId) =>
    set((s) => ({
      panes: s.panes.map((p) => (p.id === paneId ? { ...p, activeTabId: tabId } : p)),
    })),

  splitPane: () =>
    set((s) => {
      const newPane = makePane()
      return { panes: [...s.panes, newPane], activePaneId: newPane.id }
    }),

  // Remove a split pane. Always keep at least one pane open; if the closed
  // pane was active, fall back to the first remaining pane.
  closePane: (paneId) =>
    set((s) => {
      if (s.panes.length <= 1) return {}
      const panes = s.panes.filter((p) => p.id !== paneId)
      const activePaneId = s.activePaneId === paneId ? panes[0].id : s.activePaneId
      return { panes, activePaneId }
    }),

  setPaneSize: (paneId, size) =>
    set((s) => ({
      panes: s.panes.map((p) => (p.id === paneId ? { ...p, size } : p)),
    })),

  setViewport: (docId, vp) =>
    set((s) => ({ viewports: { ...s.viewports, [docId]: vp } })),

  // Store a preview thumbnail for a doc. Called by Pane.tsx on a debounce while
  // the doc is the active tab; the switcher reads these for every open doc.
  setThumbnail: (docId, url) =>
    set((s) => ({ thumbnails: { ...s.thumbnails, [docId]: url } })),
  requestCaptureFor: (docId) => set({ captureRequestFor: docId }),
  clearCaptureRequest: () => set({ captureRequestFor: null }),

  // Shift+Tab cycles through every open tab in document order across all
  // panes, wrapping from the last tab back to the first. No-op when there are
  // no open tabs.
  cycleNextTab: () => {
    const s = get()
    const order: { paneId: string; tabId: string }[] = []
    for (const p of s.panes) for (const t of p.tabs) order.push({ paneId: p.id, tabId: t.id })
    if (order.length === 0) return
    const active = s.panes.find((p) => p.id === s.activePaneId)
    const activeTabId = active?.activeTabId ?? null
    const curIdx = order.findIndex((o) => o.paneId === s.activePaneId && o.tabId === activeTabId)
    const next = order[(curIdx + 1) % order.length]
    set({
      activePaneId: next.paneId,
      panes: s.panes.map((p) => (p.id === next.paneId ? { ...p, activeTabId: next.tabId } : p)),
    })
  },

  // Build the switcher item list: open tabs first (preserving pane/tab order),
  // then any project document that is not currently open as a tab.
  buildSwitcherItems: () => {
    const s = get()
    const docs = useProjectStore.getState().docs
    const items: { docId: string; paneId?: string; tabId?: string }[] = []
    const seen = new Set<string>()
    for (const p of s.panes) {
      for (const t of p.tabs) {
        items.push({ docId: t.docId, paneId: p.id, tabId: t.id })
        seen.add(t.docId)
      }
    }
    for (const doc of Object.values(docs)) {
      if (!seen.has(doc.id)) {
        items.push({ docId: doc.id })
      }
    }
    return items
  },

  // Win+Tab-style switcher. Opening it seeds the selection on the document
  // *after* the current one (so the first Shift+Tab already previews where you
  // would land); while Shift is held, repeated Tab presses call moveSwitcher()
  // to walk the previews; releasing Shift (handled in App.tsx) calls
  // commitSwitcher() to actually navigate. No-op with no project documents.
  openSwitcher: () => {
    const s = get()
    const items = s.buildSwitcherItems()
    if (items.length === 0) return
    const active = s.panes.find((p) => p.id === s.activePaneId)
    const activeTabId = active?.activeTabId ?? null
    const curIdx = items.findIndex(
      (i) => i.paneId === s.activePaneId && i.tabId === activeTabId,
    )
    const startIdx = curIdx >= 0 ? (curIdx + 1) % items.length : 0
    set({ switcherOpen: true, switcherIndex: startIdx, switcherItems: items })
  },

  // Walk the preview selection while Shift is held. Wraps around both ends.
  moveSwitcher: (dir) => {
    const s = get()
    if (!s.switcherOpen || s.switcherItems.length === 0) return
    const next = (s.switcherIndex + dir + s.switcherItems.length) % s.switcherItems.length
    set({ switcherIndex: next })
  },

  // Releasing Shift lands on the previewed document: switch to its tab if it is
  // already open, otherwise open it in the active pane and then switch to it.
  commitSwitcher: () => {
    const s = get()
    if (!s.switcherOpen) return
    const sel = s.switcherItems[s.switcherIndex]
    if (sel && sel.docId) {
      const { paneId, tabId } = sel
      if (paneId && tabId) {
        set({
          activePaneId: paneId,
          panes: s.panes.map((p) =>
            p.id === paneId ? { ...p, activeTabId: tabId } : p,
          ),
        })
      } else {
        const doc = useProjectStore.getState().docs[sel.docId]
        const targetPaneId = s.activePaneId || s.panes[0]?.id
        if (doc && targetPaneId) {
          set((state) => {
            const pane = state.panes.find((p) => p.id === targetPaneId)
            if (!pane) return {}
            const existing = pane.tabs.find((t) => t.docId === doc.id)
            if (existing) {
              return {
                activePaneId: targetPaneId,
                panes: state.panes.map((p) =>
                  p.id === targetPaneId ? { ...p, activeTabId: existing.id } : p,
                ),
              }
            }
            const tab: WorkspaceTab = {
              id: uid('tab'),
              docId: doc.id,
              type: doc.type,
              title: doc.name,
            }
            return {
              activePaneId: targetPaneId,
              panes: state.panes.map((p) =>
                p.id === targetPaneId
                  ? { ...p, tabs: [...p.tabs, tab], activeTabId: tab.id }
                  : p,
              ),
            }
          })
        }
      }
    }
    set({ switcherOpen: false, switcherIndex: 0, switcherItems: [] })
  },

  // Esc (or any cancel trigger) just closes the overlay without navigating.
  cancelSwitcher: () => set({ switcherOpen: false, switcherIndex: 0, switcherItems: [] }),

  moveTab: (from, toPaneId) =>
    set((s) => {
      const srcPane = s.panes.find((p) => p.id === from.paneId)
      const tab = srcPane?.tabs.find((t) => t.id === from.tabId)
      if (!tab) return {}
      return {
        panes: s.panes.map((p) => {
          if (p.id === from.paneId)
            return {
              ...p,
              tabs: p.tabs.filter((t) => t.id !== from.tabId),
              activeTabId: p.activeTabId === from.tabId ? null : p.activeTabId,
            }
          if (p.id === toPaneId)
            return { ...p, tabs: [...p.tabs, tab], activeTabId: tab.id }
          return p
        }),
      }
    }),

  // Reorder tabs within a single pane by moving `fromTabId` to the slot
  // currently occupied by `toTabId`. Used by the horizontal tab bar's drag
  // handle so users can rearrange tab order by dragging.
  reorderTab: (paneId, fromTabId, toTabId) =>
    set((s) => ({
      panes: s.panes.map((p) => {
        if (p.id !== paneId) return p
        const tabs = [...p.tabs]
        const fromIdx = tabs.findIndex((t) => t.id === fromTabId)
        const toIdx = tabs.findIndex((t) => t.id === toTabId)
        if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return p
        const [moved] = tabs.splice(fromIdx, 1)
        tabs.splice(toIdx, 0, moved)
        return { ...p, tabs }
      }),
    })),
}))
