import mitt from 'mitt'

/**
 * Cross-component event bus. Typed wrapper around mitt.
 * Mirrors the event contract defined in the PRD (Section 5.4).
 */
export type AppEvents = {
  'data:updated': { sheetId: string; colIds: string[] }
  'project:file-changed': void
  theme: 'light' | 'dark'
}

export const eventBus = mitt<AppEvents>()
