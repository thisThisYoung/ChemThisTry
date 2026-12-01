/**
 * Tracks whether a modal (documentation, preferences, …) is currently open.
 *
 * Why this exists: Cmd/Ctrl+W is bound to "Close Tab" both as a native-menu
 * accelerator (main process → `menu:action` IPC) and as a renderer-side
 * keydown fallback. When a modal is open we want that shortcut to dismiss the
 * modal, not the tab behind it. Both close paths consult this flag and, if a
 * modal is open, close the modal instead of the tab.
 */
type ModalId = 'help' | 'preferences' | null

let active: ModalId = null
// Set the moment a modal is dismissed via Cmd/Ctrl+W, so a trailing
// native-menu `close-tab` invocation (which arrives a tick later on some
// platforms) is swallowed instead of also closing the tab behind the modal.
let lastModalCloseByShortcut = 0

export function setActiveModal(id: ModalId): void {
  active = id
}

export function getActiveModal(): ModalId {
  return active
}

export function markModalClosedByShortcut(): void {
  lastModalCloseByShortcut = Date.now()
}

/** True for a short window after a modal was closed via the shortcut. */
export function shortcutRecentlyClosedModal(): boolean {
  return Date.now() - lastModalCloseByShortcut < 400
}
