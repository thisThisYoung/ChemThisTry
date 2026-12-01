/**
 * Cross-component controller for the DataViewer cell-editor "pointing" mode.
 *
 * When the user edits a formula (typing `=`), pointing mode turns on
 * automatically (like Excel): the grid's capture-phase mouse handlers (in
 * DataViewer) take over and let the user drag-select a cell range, then inject
 * the resulting A1 reference (e.g. `A1:B5`) at the editor's caret. Non-formula
 * edits keep pointing off, so clicking cells navigates normally.
 *
 * The editor (GridCells `TexCellEditor`) registers an imperative `handle` so the
 * DataViewer handlers can push the picked range back into the input without
 * prop-drilling. A module-level `active` flag lets the capture-phase handlers
 * know whether to treat a cell mousedown as "start a range" instead of normal
 * grid navigation.
 */

export interface FormulaEditorHandle {
  /** Insert an A1 reference (e.g. `A1` or `A1:B5`) at the current caret. */
  insertRange: (a1: string) => void
  /** Restore focus + caret to the editor input. */
  refocus: () => void
}

let active = false
let handle: FormulaEditorHandle | null = null
const listeners = new Set<() => void>()

function emit(): void {
  listeners.forEach((l) => l())
}

/** Subscribe to pointing-mode state changes (for re-rendering the 🎯 button). */
export function formulaPointingSubscribe(l: () => void): () => void {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export function isFormulaPointing(): boolean {
  return active
}

/** Registered by the active cell editor on mount; cleared on unmount. */
export function setFormulaPointingHandle(h: FormulaEditorHandle | null): void {
  handle = h
}

export function getFormulaPointingHandle(): FormulaEditorHandle | null {
  return handle
}

export function startFormulaPointing(): void {
  active = true
  emit()
}

export function stopFormulaPointing(): void {
  active = false
  emit()
}
