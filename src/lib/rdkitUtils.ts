import { embedMolfileOffline } from './embed3d'

/**
 * RDKit 2D → 3D conversion.
 *
 * IMPORTANT: the in-browser `@rdkit/rdkit` WASM is MinimalLib — a 2D-only
 * build that does NOT expose EmbedMolecule / MMFFOptimizeMolecule /
 * UFFOptimizeMolecule (verified: those symbols are absent from the bundle).
 * Real 3D embedding + force-field minimization therefore runs in a native
 * Python RDKit sidecar (see electron/chemSidecar.py), spawned by the Electron
 * main process and reached from the renderer via the `molecule:optimize3d`
 * IPC channel. This replaced the old heuristic-Z + hand-rolled force field
 * that exploded flat geometries to ~20 Å.
 *
 * Neither the sidecar nor the FastAPI backend exists on an offline HarmonyOS
 * device, so when the backend call fails we fall back to the pure-TypeScript
 * embedder in `./embed3d` (see that module for the quality trade-off).
 */

/**
 * Delegate 3D embedding + MMFF/UFF minimization to the RDKit Python sidecar.
 * Returns the optimized structure as both an SDF and an XYZ block; both
 * include explicit hydrogens. Falls back to the offline TypeScript embedder
 * whenever the backend is unreachable, so Sketcher → Moleculer still works
 * with no sidecar / no server.
 */
export async function optimize3D(molfile: string): Promise<{ sdf: string; xyz: string }> {
  const w = window as unknown as {
    electron?: { ipcRenderer?: { invoke: (c: string, ...a: unknown[]) => Promise<unknown> } }
  }
  if (!w.electron?.ipcRenderer) {
    return embedMolfileOffline(molfile)
  }
  try {
    const res = (await w.electron.ipcRenderer.invoke('molecule:optimize3d', molfile)) as
      | { ok: true; sdf: string; xyz: string }
      | { ok: false; error: string }
      | null
    if (!res || !res.ok) {
      throw new Error(res?.error || 'RDKit sidecar optimization failed')
    }
    return { sdf: res.sdf, xyz: res.xyz }
  } catch (e) {
    // Backend unreachable / not configured (offline HarmonyOS, desktop sidecar
    // not running, web build with no API base) → embed locally instead of
    // failing the whole export.
    console.warn('[rdkitUtils] backend 3D embedding unavailable, using offline embedder:', e)
    return embedMolfileOffline(molfile)
  }
}

/** Convert a 2D Ketcher MOL file to a minimized 3D SDF string. */
export async function molfileToSdf(molfile: string): Promise<string> {
  const { sdf } = await optimize3D(molfile)
  return sdf
}

/** Convert a 2D Ketcher MOL file to a minimized 3D XYZ string. */
export async function molfileToXyz(molfile: string): Promise<string> {
  const { xyz } = await optimize3D(molfile)
  return xyz
}

/**
 * Depict a 2D MOL structure as an SVG string, using the native RDKit drawer
 * running in the Python sidecar (the in-browser RDKit.js MinimalLib has no
 * 2D depiction). Used by the Canvas linkage feature to redraw a linked
 * Sketcher figure when its source structure changes.
 */
export async function molToSvg(molfile: string, size = 400): Promise<string> {
  const w = window as unknown as {
    electron?: { ipcRenderer?: { invoke: (c: string, ...a: unknown[]) => Promise<unknown> } }
  }
  if (!w.electron?.ipcRenderer) {
    throw new Error('Electron API unavailable; cannot call the RDKit sidecar')
  }
  const res = (await w.electron.ipcRenderer.invoke('chem:molToSvg', { molfile, size })) as
    | { ok: true; svg: string }
    | { ok: false; error: string }
    | null
  if (!res || !res.ok) {
    throw new Error(res?.error || 'RDKit sidecar structure depiction failed')
  }
  return res.svg
}

/**
 * Export the currently displayed 3D structure to a text format (PDB / CIF /
 * XYZ / extended XYZ / POSCAR-VASP / GEN / CFG …) via the Python sidecar's ASE
 * backend. `atoms` is a flat list of [element, x, y, z] (Cartesian Å); `cell`
 * is the 6-parameter unit cell or null; `pbc` a 3-tuple of booleans.
 */
export async function exportStructure(payload: {
  format: string
  atoms: [string, number, number, number][]
  cell?: number[] | null
  pbc?: boolean[]
}): Promise<string> {
  const w = window as unknown as {
    electron?: { ipcRenderer?: { invoke: (c: string, ...a: unknown[]) => Promise<unknown> } }
  }
  if (!w.electron?.ipcRenderer) {
    throw new Error('Electron API unavailable; cannot call the sidecar to export structure')
  }
  const res = (await w.electron.ipcRenderer.invoke('molecule:exportStruct', payload)) as
    | { ok: true; text: string }
    | { ok: false; error: string }
    | null
  if (!res || !res.ok) {
    throw new Error(res?.error || 'Structure export failed')
  }
  return res.text
}
