/// <reference types="vite/client" />

import type { PluginAPI } from './plugins/types'

export {}

declare module '*.css'
declare module 'ketcher-react/dist/index.css'
declare module 'font-face-observer'
declare module '*.svg?inline' {
  const src: string
  export default src
}
declare module '*.svg?raw' {
  const src: string
  export default src
}

declare global {
  interface Window {
    electron?: {
      ipcRenderer: {
        send: (channel: string, ...args: unknown[]) => void
        invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
        on: <T extends unknown[] = unknown[]>(channel: string, listener: (...args: T) => void) => () => void
      }
    }
    /** Stable plugin host API entry point (see src/plugins). */
    ChemThisTry?: PluginAPI
  }

  // Web build: base URL of the FastAPI backend (e.g. "" for same-origin proxy,
  // or "https://api.example.com" when frontend/backend are on separate hosts).
  interface ImportMetaEnv {
    readonly VITE_API_BASE?: string
  }

  // Build target flag: `true` for the standalone web build (browser +
  // Capacitor/iOS app, compiled by vite.web.config.ts) and `false` for the
  // Electron desktop app. Used to trim features that only make sense (or only
  // work) on the desktop build, e.g. SVG/EPS/TIFF vector export.
  const __CTT_WEB__: boolean
}
