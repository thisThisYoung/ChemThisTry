/**
 * Crystallographic coordination numbers and neighbour geometry.
 *
 * The 3D scene only contains a finite display range of periodic images, so
 * counting `atom.bonds.length` truncates the coordination sphere at the edge
 * of that range (FCC Cu shows CN 3 at a corner and CN 8 at a face centre
 * instead of the true CN 12). This module reconstructs the infinite crystal
 * from the unit-cell motif plus integer lattice translations, so both the
 * Outliner's "CN N" label and the drawn coordination polyhedron describe the
 * real coordination environment, independent of the display boundary.
 */
import { cartToFrac, cellToVectors, isValidCell, type CellParams } from './symmetry'

export interface CoordinationRule {
  a: string
  b: string
  min: number
  max: number
  enabled: boolean
}

interface MotifAtom {
  key: string
  elem: string
  fx: number
  fy: number
  fz: number
}

export interface PeriodicCoordination {
  /** 3Dmol atom serial → true coordination number. */
  cnBySerial: Map<number, number>
  /** 3Dmol atom serial → neighbour Cartesian positions (relative to that atom). */
  neighborsBySerial: Map<number, Array<[number, number, number]>>
}

const canon = (elem: string): string => {
  const e = (elem || 'X').trim()
  return e.charAt(0).toUpperCase() + e.slice(1).toLowerCase()
}
const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`)
// Wrap into [0,1) and snap values within 1e-4 of the next cell boundary to 0,
// so a periodic image at frac 0.9999999999 shares the motif key of frac 0.
const wrap01 = (v: number): number => {
  const w = ((v % 1) + 1) % 1
  const r = Math.round(w * 10000) / 10000
  return r >= 1 ? 0 : r
}
const dot = (u: [number, number, number], v: [number, number, number]): number =>
  u[0] * v[0] + u[1] * v[1] + u[2] * v[2]
const norm = (v: [number, number, number]): number => Math.sqrt(Math.max(0, dot(v, v)))

/**
 * Compute periodic coordination for every atom in `atoms`.
 * Returns null when the cell is invalid or no bonding information exists.
 */
export function computePeriodicCoordination(
  atoms: any[],
  cell: CellParams | null | undefined,
  rules: CoordinationRule[],
): PeriodicCoordination | null {
  if (!atoms?.length || !cell || !isValidCell(cell)) return null
  const c = cell
  const [va, vb, vc] = cellToVectors(c)

  // Learn the actual bonded distance range per element pair from the finite
  // model's bonds. 3Dmol's parsers assign bonds for many pairs (e.g. Ca–O)
  // that are absent from the user-editable bond rules; deriving the cutoff
  // from observed bonds keeps those pairs working. Falls back to the bond
  // search rules when a pair has no observed bond in the displayed range.
  const pairStats = new Map<string, { min: number; max: number }>()
  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i]
    for (const bi of (a?.bonds || []) as number[]) {
      if (bi <= i) continue
      const b = atoms[bi]
      if (!b || !Number.isFinite(a.x) || !Number.isFinite(b.x)) continue
      const d = norm([a.x - b.x, a.y - b.y, a.z - b.z])
      if (d < 0.4) continue
      const key = pairKey(canon(a.elem), canon(b.elem))
      const st = pairStats.get(key)
      if (st) {
        if (d < st.min) st.min = d
        if (d > st.max) st.max = d
      } else pairStats.set(key, { min: d, max: d })
    }
  }
  const enabledRules = rules.filter((r) => r.enabled)
  const accepts = (ea: string, eb: string, d: number): boolean => {
    const st = pairStats.get(pairKey(ea, eb))
    if (st) return d >= Math.max(0.4, st.min * 0.8) && d <= st.max * 1.12 + 0.05
    const r = enabledRules.find((rule) => {
      const ra = canon(rule.a), rb = canon(rule.b)
      return (ra === ea && rb === eb) || (ra === eb && rb === ea) ||
        (ra === '*' && rb === eb) || (rb === '*' && ra === ea) ||
        (ra === '*' && rb === '*')
    })
    return !!r && d >= r.min && d <= r.max
  }
  if (pairStats.size === 0 && enabledRules.length === 0) return null

  // Reduce every atom in the displayed supercell to a unique unit-cell motif
  // by wrapping its fractional coordinates into [0,1). Positional duplicates
  // (periodic images) collapse to one entry, so lattice translations below
  // never double-count neighbours.
  const motif: MotifAtom[] = []
  const seen = new Set<string>()
  const keyOf = (a: any): string => {
    const f = cartToFrac([a.x ?? 0, a.y ?? 0, a.z ?? 0], c)
    const fx = wrap01(f[0]), fy = wrap01(f[1]), fz = wrap01(f[2])
    return `${canon(a.elem)}|${fx.toFixed(4)}|${fy.toFixed(4)}|${fz.toFixed(4)}`
  }
  for (const a of atoms) {
    const key = keyOf(a)
    if (seen.has(key)) continue
    seen.add(key)
    const f = cartToFrac([a.x ?? 0, a.y ?? 0, a.z ?? 0], c)
    motif.push({ key, elem: canon(a.elem), fx: wrap01(f[0]), fy: wrap01(f[1]), fz: wrap01(f[2]) })
  }
  if (motif.length === 0) return null

  // Enough lattice translations in each direction to cover the widest cutoff.
  const maxCut = Math.max(
    0,
    ...[...pairStats.values()].map((s) => s.max * 1.12 + 0.05),
    ...enabledRules.map((r) => r.max),
  )
  const lens = [norm(va), norm(vb), norm(vc)]
  const span = lens.map((L) => (L > 1e-6 ? Math.min(2, Math.max(1, Math.ceil(maxCut / L) + 1)) : 1))
  const offsets: Array<[number, number, number]> = []
  for (let i = -span[0]; i <= span[0]; i++)
    for (let j = -span[1]; j <= span[1]; j++)
      for (let k = -span[2]; k <= span[2]; k++) offsets.push([i, j, k])

  const dispsByKey = new Map<string, Array<[number, number, number]>>()
  const cnByKey = new Map<string, number>()
  for (const m of motif) {
    const disps: Array<[number, number, number]> = []
    const seenDisp = new Set<string>()
    for (const n of motif) {
      for (const [tx, ty, tz] of offsets) {
        if (m.key === n.key && tx === 0 && ty === 0 && tz === 0) continue
        const dx = n.fx - m.fx + tx
        const dy = n.fy - m.fy + ty
        const dz = n.fz - m.fz + tz
        const disp: [number, number, number] = [
          dx * va[0] + dy * vb[0] + dz * vc[0],
          dx * va[1] + dy * vb[1] + dz * vc[1],
          dx * va[2] + dy * vb[2] + dz * vc[2],
        ]
        const d = norm(disp)
        if (d < 0.4 || !accepts(m.elem, n.elem, d)) continue
        const dkey = `${disp[0].toFixed(3)},${disp[1].toFixed(3)},${disp[2].toFixed(3)}`
        if (seenDisp.has(dkey)) continue
        seenDisp.add(dkey)
        disps.push(disp)
      }
    }
    dispsByKey.set(m.key, disps)
    cnByKey.set(m.key, disps.length)
  }

  const cnBySerial = new Map<number, number>()
  const neighborsBySerial = new Map<number, Array<[number, number, number]>>()
  for (const a of atoms) {
    const key = keyOf(a)
    const disps = dispsByKey.get(key)
    const cn = cnByKey.get(key)
    if (!disps || cn == null) continue
    cnBySerial.set(a.serial as number, cn)
    neighborsBySerial.set(
      a.serial as number,
      disps.map((d) => [(a.x ?? 0) + d[0], (a.y ?? 0) + d[1], (a.z ?? 0) + d[2]]),
    )
  }
  return { cnBySerial, neighborsBySerial }
}
