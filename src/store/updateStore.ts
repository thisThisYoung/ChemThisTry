import { create } from 'zustand'
import type { UpdateStatusPayload } from '../types'

/**
 * Mirror of the main-process update state. The main process (electron/update.ts)
 * pushes `UpdateStatusPayload` events over the 'update:status' channel; the
 * App component funnels them into `applyStatus`. The UI (About tab + the
 * UpdateNotifier toast) reads `state` to render.
 *
 * On the web build `enabled` stays false and no IPC is sent, so the update UI
 * is hidden and the "Check for Updates" action is a no-op.
 */
export type UpdateState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date'; version: string }
  | { kind: 'available'; version: string; notes?: string; canAutoInstall: boolean; releaseUrl: string }
  | { kind: 'downloading'; percent: number }
  | { kind: 'downloaded'; version: string; canAutoInstall: boolean; releaseUrl: string }
  | { kind: 'error'; message: string }

interface UpdateStore {
  /** False on the web build (no real Electron runtime). */
  enabled: boolean
  state: UpdateState
  lastChecked: number | null
  setEnabled: (v: boolean) => void
  applyStatus: (p: UpdateStatusPayload) => void
  check: () => void
  download: () => void
  install: () => void
  openReleasePage: (url?: string) => void
  dismiss: () => void
}

export const useUpdateStore = create<UpdateStore>((set, get) => ({
  enabled: false,
  state: { kind: 'idle' },
  lastChecked: null,

  setEnabled: (v) => set({ enabled: v }),

  applyStatus: (p) => {
    switch (p.type) {
      case 'checking':
        set({ state: { kind: 'checking' }, lastChecked: Date.now() })
        break
      case 'up-to-date':
        set({ state: { kind: 'up-to-date', version: p.version }, lastChecked: Date.now() })
        break
      case 'available':
        set({
          state: {
            kind: 'available',
            version: p.version,
            notes: p.notes,
            canAutoInstall: p.canAutoInstall,
            releaseUrl: p.releaseUrl,
          },
          lastChecked: Date.now(),
        })
        break
      case 'progress':
        set({ state: { kind: 'downloading', percent: p.percent } })
        break
      case 'downloaded':
        set({
          state: { kind: 'downloaded', version: p.version, canAutoInstall: p.canAutoInstall, releaseUrl: p.releaseUrl },
          lastChecked: Date.now(),
        })
        break
      case 'error':
        set({ state: { kind: 'error', message: p.message }, lastChecked: Date.now() })
        break
    }
  },

  check: () => {
    if (!get().enabled) return
    window.electron?.ipcRenderer.send('app:check-updates')
  },

  download: () => {
    if (!get().enabled) return
    window.electron?.ipcRenderer.send('app:download-update')
  },

  install: () => {
    if (!get().enabled) return
    window.electron?.ipcRenderer.send('app:quit-install')
  },

  openReleasePage: (url?: string) => {
    const s = get().state as { releaseUrl?: string }
    const target = url ?? s.releaseUrl
    if (!target) return
    window.electron?.ipcRenderer.send('app:open-release', target)
  },

  dismiss: () => set({ state: { kind: 'idle' } }),
}))
