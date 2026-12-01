/**
 * State for the Preferences UI.
 * - open: whether the "Preferences" modal is shown.
 * - tab: the currently displayed sub-page (general / plugins).
 * Opened by the native menu's Preferences item (menuActions 'preferences').
 */
import { create } from 'zustand'

export type PrefTab = 'general' | 'plugins' | 'ai' | 'graph' | 'export' | 'shortcuts' | 'about'

interface PreferencesState {
  open: boolean
  tab: PrefTab
  setOpen: (v: boolean) => void
  toggle: () => void
  setTab: (t: PrefTab) => void
}

export const usePreferencesStore = create<PreferencesState>((set) => ({
  open: false,
  tab: 'general',
  setOpen: (v) => set({ open: v }),
  toggle: () => set((s) => ({ open: !s.open })),
  setTab: (t) => set({ tab: t }),
}))
