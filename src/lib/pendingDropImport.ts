// Hand-off between the global OS drag-and-drop handler (App.tsx) and the
// DataViewer import dialog. Dropping CSV/TSV/... files must OPEN the import
// dialog (preview + delimiter settings) instead of silently creating a sheet,
// but the dialog lives inside DataViewer which is only mounted while a sheet
// tab is active. App ensures a sheet tab is open, parks the dropped File list
// here, and DataViewer picks it up on mount or on notification and opens its
// dialog pre-filled with those files.
export interface PendingDropImport {
  files: File[]
  /** Sheet created by App solely to host the dialog (no sheet was open). */
  tempDocId?: string
}

let pending: PendingDropImport | null = null
const listeners = new Set<() => void>()

export const setPendingDropFiles = (files: File[], tempDocId?: string): void => {
  pending = { files, tempDocId }
  listeners.forEach((l) => l())
}

/** Read the pending drop without clearing it (call takePendingDropFiles to consume). */
export const peekPendingDropFiles = (): PendingDropImport | null => pending

/** Consume the pending drop (one-shot: clears it). */
export const takePendingDropFiles = (): PendingDropImport | null => {
  const p = pending
  pending = null
  return p
}

export const onPendingDropFiles = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
