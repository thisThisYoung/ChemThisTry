// Pure (framework-free) curve-fit payload construction.
//
// This lives outside the React component so it can be unit-tested without a
// DOM. The single most important invariant is documented below: the sidecar
// requires `p0` to be a *full-order* array — one entry per parameter name, in
// `names` order — and then selects the free-parameter indices itself. A shrunk
// array of only the typed free params would misalign and crash the backend with
// an IndexError, so we always emit the full length and fill blank free slots
// with a heuristic guess.

export interface ParamCtl {
  value: string
  fixed: boolean
  bnd: boolean
  lo: string
  hi: string
}

export const EMPTY_CTL: ParamCtl = { value: '', fixed: false, bnd: false, lo: '', hi: '' }

// Heuristic initial-guess values, mirroring the sidecar's _default_p0 so the
// user gets sensible starting values without hand-tuning each parameter.
export function heuristicGuesses(
  xmin: number,
  xmax: number,
  ymin: number,
  ymax: number,
): Record<string, number> {
  const xspan = (xmax - xmin) || 1
  const xmid = (xmin + xmax) / 2
  const yspan = (ymax - ymin) || 1
  return {
    A: yspan,
    A1: yspan / 2,
    A2: yspan / 2,
    a: yspan / xspan,
    b: ymin,
    c: 1,
    d: 1,
    k: 1,
    k1: 1,
    k2: -1,
    x0: xmid,
    x1: xmin + xspan / 3,
    x2: xmin + (2 * xspan) / 3,
    sigma: xspan / 4 || 1,
    s1: xspan / 6 || 1,
    s2: xspan / 6 || 1,
    gamma: xspan / 4 || 1,
    w: (2 * Math.PI) / xspan,
    phi: 0,
    L: ymax,
    Vmax: ymax,
    Kh: xmid,
    n: 1,
  }
}

export interface BuildFitPayloadOpts {
  model: string
  names: string[]
  x: number[]
  y: number[]
  paramCtl: Record<string, ParamCtl>
  isCustom: boolean
  custom?: string
  customN?: number
}

export interface FitPayload {
  model: string
  x: number[]
  y: number[]
  custom?: string
  name: string
  p0?: number[]
  fix?: Record<string, number>
  bounds?: Record<string, [number, number]>
}

export function buildFitPayload(o: BuildFitPayloadOpts): FitPayload {
  const xv = o.x
  const yv = o.y
  const xmin = Math.min(...xv)
  const xmax = Math.max(...xv)
  const ymin = Math.min(...yv)
  const ymax = Math.max(...yv)
  const h = heuristicGuesses(xmin, xmax, ymin, ymax)

  const fix: Record<string, number> = {}
  const bounds: Record<string, [number, number]> = {}
  const p0: number[] = []
  let anyTyped = false

  for (const nm of o.names) {
    const c = o.paramCtl[nm] ?? EMPTY_CTL
    if (c.fixed) {
      if (c.value.trim() !== '') fix[nm] = Number(c.value)
      // Alignment slot for the fixed param — ignored by the backend, but it
      // must exist so the free params keep their correct indices.
      p0.push(c.value.trim() !== '' ? Number(c.value) : (h[nm] ?? 1))
    } else {
      let v = h[nm] ?? 1
      if (c.value.trim() !== '') {
        v = Number(c.value)
        anyTyped = true
      }
      p0.push(v)
      if (c.bnd && c.lo.trim() !== '' && c.hi.trim() !== '') {
        bounds[nm] = [Number(c.lo), Number(c.hi)]
      }
    }
  }

  const payload: FitPayload = {
    model: o.model,
    x: xv,
    y: yv,
    custom: o.isCustom ? o.custom : undefined,
    name: `${o.model} fit`,
  }
  // Send p0 when the user typed any guess (preset) or always for custom (the
  // sidecar needs its length to know the parameter count). Otherwise omit it
  // and let the sidecar compute its own default initial guesses.
  if (o.isCustom || anyTyped) payload.p0 = p0
  if (Object.keys(fix).length) payload.fix = fix
  if (Object.keys(bounds).length) payload.bounds = bounds
  return payload
}
