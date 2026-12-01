import { create } from 'zustand'

interface ConsoleState {
  lines: string[]
  log: (msg: string) => void
}

export const useConsoleStore = create<ConsoleState>((set) => ({
  lines: ['> ChemThisTry console ready.'],
  log: (msg: string) =>
    set((s) => ({
      lines: [...s.lines, `[${new Date().toLocaleTimeString()}] ${msg}`],
    })),
}))
