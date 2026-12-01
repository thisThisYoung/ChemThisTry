// Bridge for OS drag-and-drop of chemical-structure files (`.cdx .cdxml .smi
// .smiles .rxn .inchi .ket .cml`) routed from the global drop handler in
// App.tsx into the Sketcher component (which owns the live Ketcher instance).
//
// App.tsx has no Ketcher instance, so it cannot call setMolecule directly.
// Instead it parses the dropped file into a raw `content` string and hands it
// off here. The Sketcher picks it up two ways:
//   1. On init (`handleInit`): reads `getPendingSketchImport(docId)` so a file
//      dropped onto a *fresh* Sketcher tab loads as its initial structure.
//   2. On a live drop: `subscribeSketchImport` fires while the Sketcher is
//      already mounted (active tab), pushing the content into the live instance.
//
// The buffer is StrictMode-safe: `handleInit` may run twice (Ketcher re-inits
// under StrictMode), but `clearPendingSketchImport` only fires inside the
// `.then` that first passes the `aliveRef` guard — so the discarded first mount
// never clears it and the real second mount still finds it.

export interface PendingSketchImport {
  docId: string
  content: string
  fileName: string
}

let pending: PendingSketchImport | null = null
const listeners = new Set<(p: PendingSketchImport) => void>()

/** Set the pending import AND notify any already-mounted Sketcher listeners. */
export function setPendingSketchImport(p: PendingSketchImport): void {
  pending = p
  listeners.forEach((l) => {
    try {
      l(p)
    } catch {
      /* a bad listener must not break the drop */
    }
  })
}

/** Read (without consuming) the pending import for a given doc, if any. */
export function getPendingSketchImport(docId: string): PendingSketchImport | null {
  return pending && pending.docId === docId ? pending : null
}

/** Consume the pending import for a given doc (no-op if it's a different doc). */
export function clearPendingSketchImport(docId: string): void {
  if (pending && pending.docId === docId) pending = null
}

/** Subscribe to live drops. Returns an unsubscribe function. */
export function subscribeSketchImport(listener: (p: PendingSketchImport) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
