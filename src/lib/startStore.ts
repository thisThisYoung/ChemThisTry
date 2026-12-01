import { create } from 'zustand'

interface StartState {
  /** Whether the cold-start welcome screen is visible. */
  visible: boolean
  setVisible: (v: boolean) => void
  show: () => void
  hide: () => void
  /** Whether the New-Project wizard is open. Unlike `visible` (cold-start
   *  only), the wizard can be summoned mid-session from the File menu, so its
   *  open state lives here and is mounted independently in `App`. */
  wizardOpen: boolean
  openWizard: () => void
  closeWizard: () => void
}

/** Tracks whether the welcome / start screen overlay is showing. The renderer
 *  sets `visible` on cold start (when no project was opened at launch) and
 *  clears it once the user picks a project to open or create. */
export const useStartStore = create<StartState>((set) => ({
  visible: false,
  setVisible: (v) => set({ visible: v }),
  show: () => set({ visible: true }),
  hide: () => set({ visible: false }),
  wizardOpen: false,
  openWizard: () => set({ wizardOpen: true }),
  closeWizard: () => set({ wizardOpen: false }),
}))
