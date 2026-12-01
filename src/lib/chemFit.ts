import type { FitResult } from '../types'

export interface FitRequest {
  x: number[]
  y: number[]
  model: string
  p0?: number[]
  custom?: string
  name?: string
  /** Parameters to hold fixed (name → value); excluded from optimisation. */
  fix?: Record<string, number>
  /** Per-parameter bounds (name → [min, max]). */
  bounds?: Record<string, [number, number]>
}

/**
 * Invoke the Python sidecar's nonlinear curve-fit command (`chem:fit` IPC),
 * which runs scipy's `curve_fit` in the main process. Rejects with a friendly
 * message when the sidecar / scipy is unavailable or the fit fails.
 */
export async function fitCurveIpc(payload: FitRequest): Promise<FitResult> {
  if (!window.electron) {
    throw new Error('Curve fitting via the sidecar is not supported in this environment (use the Electron desktop app)')
  }
  return (await window.electron.ipcRenderer.invoke('chem:fit', payload)) as FitResult
}
