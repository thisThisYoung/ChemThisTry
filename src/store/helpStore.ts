import { create } from 'zustand'

interface HelpState {
  open: boolean
  setOpen: (v: boolean) => void
}

export const useHelpStore = create<HelpState>((set) => ({
  open: false,
  setOpen: (v) => set({ open: v }),
}))
