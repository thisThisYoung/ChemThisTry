/**
 * Offline 2D → 3D structure embedding, implemented in pure TypeScript.
 *
 * Why this module exists
 * ----------------------
 * "Sketcher → Moleculer" needs a real 3D conformer. Until now that required
 * RDKit, reachable only through two *online* paths:
 *   • Electron desktop  → the Python sidecar (electron/chemSidecar.py)
 *   • Web / HarmonyOS   → the FastAPI backend (POST /api/optimize3d)
 * Neither exists on an offline HarmonyOS device, so the export hard-failed with
 * "No backend service configured" and no document was ever created.
 *
 * This module is a self-contained replacement: parse the Ketcher molfile, add
 * explicit hydrogens, generate 3D coordinates with distance geometry, then
 * refine with a small force field. No WASM, no backend, no Python.
 *
 * Quality note: this is a generic embedder, NOT ETKDGv3 + MMFF94. Bond lengths,
 * angles and ring conformations are good enough for visualisation and for the
 * structure export formats, but RDKit remains far better — which is why
 * `rdkitUtils.optimize3D()` still prefers RDKit and only falls back to this.
 */

// ── Public types ────────────────────────────────────────────────────────────

export interface ParsedAtom {
  el: string
  x: number
  y: number
  z: number
  charge: number
}

export interface ParsedBond {
  a: number
  b: number
  /** 1 | 2 | 3 | 1.5 (aromatic) */
  order: number
}

export interface MolGraph {
  atoms: ParsedAtom[]
  bonds: ParsedBond[]
}

// ── Element data ────────────────────────────────────────────────────────────

/**
 * Covalent radii (Å). Chosen so that sums reproduce common bond lengths:
 * C-C 1.52, C-H 1.07, C-O 1.42, C-N 1.47, N-H 1.02, O-H 0.97.
 */
const COVALENT_RADII: Record<string, number> = {
  H: 0.31, B: 0.84, C: 0.76, N: 0.71, O: 0.66, F: 0.57,
  Na: 1.66, Mg: 1.41, Al: 1.21, Si: 1.11, P: 1.07, S: 1.05, Cl: 1.02,
  K: 2.03, Ca: 1.76, Ti: 1.60, Cr: 1.39, Mn: 1.39, Fe: 1.32, Co: 1.26,
  Ni: 1.24, Cu: 1.32, Zn: 1.22, Ga: 1.22, As: 1.19, Se: 1.20, Br: 1.20,
  Mo: 1.54, Ru: 1.46, Rh: 1.42, Pd: 1.39, Ag: 1.45, Cd: 1.44, Sn: 1.39,
  Sb: 1.39, Te: 1.38, I: 1.39, Ba: 2.15, Pt: 1.36, Au: 1.36, Hg: 1.32,
  Pb: 1.46, Bi: 1.48,
}

/** van der Waals radii (Å) — used as the non-bonded contact distance. */
const VDW_RADII: Record<string, number> = {
  H: 1.2, B: 1.92, C: 1.7, N: 1.55, O: 1.52, F: 1.47,
  Na: 2.27, Mg: 1.73, Al: 1.84, Si: 2.1, P: 1.8, S: 1.8, Cl: 1.75,
  K: 2.75, Ca: 2.31, Ti: 2.11, Cr: 2.0, Mn: 2.0, Fe: 2.0, Co: 2.0,
  Ni: 1.97, Cu: 1.96, Zn: 2.01, Ga: 1.87, As: 1.85, Se: 1.9, Br: 1.85,
  Mo: 2.17, Ag: 2.0, Cd: 2.18, Sn: 2.17, I: 1.98, Ba: 2.68, Pt: 2.13,
  Au: 2.14, Pb: 2.02,
}

/** Allowed valences per element (neutral). Used to infer implicit hydrogens. */
const VALENCES: Record<string, number[]> = {
  H: [1], B: [3], C: [4], N: [3], O: [2], F: [1], Ne: [0],
  Na: [1], Mg: [2], Al: [3], Si: [4], P: [3, 5], S: [2, 4, 6], Cl: [1],
  Ar: [0], K: [1], Ca: [2], Ti: [4], Cr: [2, 3, 6], Mn: [2], Fe: [2, 3],
  Co: [2], Ni: [2], Cu: [1, 2], Zn: [2], Ga: [3], As: [3, 5], Se: [2, 4],
  Br: [1], Kr: [0], Mo: [6], Ag: [1], Cd: [2], Sn: [2, 4], Sb: [3, 5],
  Te: [2, 4], I: [1, 3, 5, 7], Xe: [0], Ba: [2], Pt: [2, 4], Au: [1, 3],
  Hg: [1, 2], Pb: [2, 4], Bi: [3, 5],
}

const AROMATIC_ORDER = 1.5

function covalentRadius(el: string): number {
  return COVALENT_RADII[el] ?? 1.5
}

function vdwRadius(el: string): number {
  return VDW_RADII[el] ?? 2.0
}

/** Ideal bond length for a given element pair and bond order. */
function idealBondLength(elA: string, elB: string, order: number): number {
  const base = covalentRadius(elA) + covalentRadius(elB)
  if (order >= 3) return base - 0.32
  if (order >= 2) return base - 0.18
  if (order === AROMATIC_ORDER) return base - 0.13
  return base
}

// ── Molfile parsing (V2000 + V3000) ─────────────────────────────────────────

/** V2000 charge code → formal charge. */
function v2000Charge(code: number): number {
  switch (code) {
    case 1: return 3
    case 2: return 2
    case 3: return 1
    case 4: return 0 // doublet radical
    case 5: return -1
    case 6: return -2
    case 7: return -3
    default: return 0
  }
}

function parseV2000(lines: string[]): MolGraph {
  const counts = lines[3] ?? ''
  const na = parseInt(counts.slice(0, 3), 10) || 0
  const nb = parseInt(counts.slice(3, 6), 10) || 0
  const atoms: ParsedAtom[] = []
  for (let i = 0; i < na; i++) {
    const line = lines[4 + i] ?? ''
    const x = parseFloat(line.slice(0, 10))
    const y = parseFloat(line.slice(10, 20))
    const z = parseFloat(line.slice(20, 30))
    const el = (line.slice(31, 34) || '').trim()
    const chgCode = parseInt(line.slice(36, 39), 10) || 0
    atoms.push({
      el: normalizeElement(el),
      x: Number.isFinite(x) ? x : 0,
      y: Number.isFinite(y) ? y : 0,
      z: Number.isFinite(z) ? z : 0,
      charge: v2000Charge(chgCode),
    })
  }
  const bonds: ParsedBond[] = []
  for (let j = 0; j < nb; j++) {
    const line = lines[4 + na + j] ?? ''
    const a = parseInt(line.slice(0, 3), 10) - 1
    const b = parseInt(line.slice(3, 6), 10) - 1
    const type = parseInt(line.slice(6, 9), 10) || 1
    if (a < 0 || b < 0 || a >= na || b >= na) continue
    bonds.push({ a, b, order: type === 4 ? AROMATIC_ORDER : type })
  }
  return { atoms, bonds }
}

function parseV3000(lines: string[]): MolGraph {
  const atoms: ParsedAtom[] = []
  const bonds: ParsedBond[] = []
  let section = ''
  for (const raw of lines) {
    const line = raw.replace(/-$/, '').trim()
    if (!line.startsWith('M  V30 ')) {
      if (line === 'M  END') break
      continue
    }
    const body = line.slice(7)
    if (body.startsWith('BEGIN ATOM')) { section = 'ATOM'; continue }
    if (body.startsWith('END ATOM')) { section = ''; continue }
    if (body.startsWith('BEGIN BOND')) { section = 'BOND'; continue }
    if (body.startsWith('END BOND')) { section = ''; continue }
    if (body.startsWith('BEGIN CTAB') || body.startsWith('END CTAB')) continue
    if (body.startsWith('COUNTS')) continue
    const parts = body.split(/\s+/)
    if (section === 'ATOM' && parts.length >= 5) {
      const el = normalizeElement(parts[1])
      const x = parseFloat(parts[2])
      const y = parseFloat(parts[3])
      const z = parseFloat(parts[4])
      let charge = 0
      for (const p of parts.slice(5)) {
        if (p.startsWith('CHG=')) charge = parseInt(p.slice(4), 10) || 0
      }
      atoms.push({
        el,
        x: Number.isFinite(x) ? x : 0,
        y: Number.isFinite(y) ? y : 0,
        z: Number.isFinite(z) ? z : 0,
        charge,
      })
    } else if (section === 'BOND' && parts.length >= 4) {
      const type = parseInt(parts[1], 10) || 1
      const a = parseInt(parts[2], 10) - 1
      const b = parseInt(parts[3], 10) - 1
      if (a < 0 || b < 0) continue
      bonds.push({ a, b, order: type === 4 ? AROMATIC_ORDER : type })
    }
  }
  return { atoms, bonds }
}

function normalizeElement(raw: string): string {
  if (!raw) return 'C'
  const s = raw.trim()
  if (s.length === 0) return 'C'
  const cap = s[0].toUpperCase() + (s.length > 1 ? s[1].toLowerCase() : '')
  return cap in COVALENT_RADII ? cap : 'C'
}

/**
 * Parse a MDL molfile (V2000 or V3000) into a heavy-atom graph.
 * Coordinates are the 2D drawing coordinates from Ketcher (z is usually 0).
 */
export function parseMolfile(text: string): MolGraph {
  if (!text || !text.trim()) throw new Error('empty molfile')
  const lines = text.split(/\r\n|\r|\n/)
  const isV3000 = /V3000/.test(lines.slice(0, 6).join('\n'))
  const g = isV3000 ? parseV3000(lines) : parseV2000(lines)
  if (g.atoms.length === 0) throw new Error('molfile contains no atoms')
  return g
}

// ── Explicit hydrogens ──────────────────────────────────────────────────────

function bondOrderSum(idx: number, adj: Array<Array<{ o: number; to: number }>>): number {
  let s = 0
  for (const e of adj[idx]) s += e.o
  return s
}

function adjacency(n: number, bonds: ParsedBond[]): Array<Array<{ o: number; to: number }>> {
  const adj: Array<Array<{ o: number; to: number }>> = []
  for (let i = 0; i < n; i++) adj.push([])
  for (const b of bonds) {
    adj[b.a].push({ o: b.order, to: b.b })
    adj[b.b].push({ o: b.order, to: b.a })
  }
  return adj
}

/**
 * Number of implicit hydrogens for a heavy atom, from its bond-order sum,
 * formal charge and ring environment.
 */
function implicitHCount(el: string, sum: number, charge: number, pyrroleLike: boolean): number {
  if (el === 'H') return 0
  if (charge === 0 && sum === 0) {
    // Isolated neutral atom — give it the default valence worth of H (CH4, H2O…).
    const v = VALENCES[el]
    return v && v.length ? v[0] : 0
  }
  let candidates = VALENCES[el] ?? [4]
  // Charge selects a different valence for the common organic cases. Note that
  // for N+ we must go straight to 4 (not "smallest >= sum"): an N+ with one
  // bond is R-NH3+ and needs THREE hydrogens, whereas neutral N with one bond
  // is R-NH2. Both have bond-order sum 1, so the charge is what disambiguates.
  if (el === 'N' && charge > 0) candidates = [4]
  else if (el === 'O' && charge < 0) candidates = [1, 2]
  else if (el === 'S' && charge < 0) candidates = [1, 2, 4, 6]
  else if (el === 'C' && charge < 0) candidates = [3, 4]
  let chosen = candidates[candidates.length - 1]
  for (const v of candidates) {
    if (v >= sum - 1e-6) { chosen = v; break }
  }
  let h = chosen - sum
  if (pyrroleLike && h < 1) h = 1
  return Math.max(0, Math.round(h))
}

/**
 * Expand implicit hydrogens into explicit H atoms. Returns a new graph where
 * H atoms are appended after the heavy atoms, keeping heavy-atom indices stable.
 */
function addExplicitHydrogens(g: MolGraph): MolGraph {
  const n = g.atoms.length
  const adj = adjacency(n, g.bonds)
  const rings = findRings(n, adj)
  const aromRings = rings.filter(isAromaticRing)
  const pyrroleN = new Set<number>()
  for (const r of aromRings) {
    if (r.length !== 5) continue
    for (const idx of r) if (g.atoms[idx].el === 'N') pyrroleN.add(idx)
  }

  const atoms: ParsedAtom[] = g.atoms.map((a) => ({ ...a }))
  const bonds: ParsedBond[] = g.bonds.map((b) => ({ ...b }))
  for (let i = 0; i < n; i++) {
    const el = atoms[i].el
    const sum = bondOrderSum(i, adj)
    const h = implicitHCount(el, sum, atoms[i].charge, pyrroleN.has(i))
    for (let k = 0; k < h; k++) {
      const hi = atoms.length
      atoms.push({ el: 'H', x: 0, y: 0, z: 0, charge: 0 })
      bonds.push({ a: i, b: hi, order: 1 })
    }
  }
  return { atoms, bonds }
}

// ── Ring perception ─────────────────────────────────────────────────────────

/** Shortest path from `u` to `v` that does not use the direct u–v edge. */
function shortestPathExcluding(
  u: number,
  v: number,
  adj: Array<Array<{ o: number; to: number }>>,
  maxLen: number,
): number[] | null {
  const n = adj.length
  const prev = new Array<number>(n).fill(-2)
  const dist = new Array<number>(n).fill(-1)
  prev[u] = -1
  dist[u] = 0
  const queue: number[] = [u]
  for (let qi = 0; qi < queue.length; qi++) {
    const cur = queue[qi]
    if (dist[cur] >= maxLen) continue
    for (const e of adj[cur]) {
      const nx = e.to
      if (cur === u && nx === v) continue // skip the direct edge
      if (prev[nx] !== -2) continue
      prev[nx] = cur
      dist[nx] = dist[cur] + 1
      if (nx === v) {
        const path: number[] = []
        let p = v
        while (p !== -1) { path.push(p); p = prev[p] }
        return path.reverse()
      }
      queue.push(nx)
    }
  }
  return null
}

/**
 * Smallest set of smallest rings (SSSR-ish): for every bond, remove it and take
 * the shortest path back. Only rings up to 8 atoms are kept.
 */
function findRings(n: number, adj: Array<Array<{ o: number; to: number }>>): number[][] {
  const rings: number[][] = []
  const seen = new Set<string>()
  for (let u = 0; u < n; u++) {
    for (const e of adj[u]) {
      const v = e.to
      if (v <= u) continue
      const path = shortestPathExcluding(u, v, adj, 8)
      if (!path || path.length < 3) continue
      const key = [...path].sort((a, b) => a - b).join(',')
      if (seen.has(key)) continue
      seen.add(key)
      rings.push(path)
    }
  }
  return rings
}

function isAromaticRing(ring: number[]): boolean {
  return ring.length === 5 || ring.length === 6
}

/** Set of atom indices that belong to an all-aromatic (bond-order 1.5) 5/6 ring. */
function aromaticRingMembers(
  n: number,
  adj: Array<Array<{ o: number; to: number }>>,
  rings: number[][],
): Set<number> {
  const s = new Set<number>()
  for (const r of rings) {
    const allAr = r.every((idx, k) => {
      const next = r[(k + 1) % r.length]
      return adj[idx].some((e) => e.to === next && e.o === AROMATIC_ORDER)
    })
    if (allAr && isAromaticRing(r)) for (const idx of r) s.add(idx)
  }
  return s
}

// ── Linear algebra: Jacobi eigendecomposition ───────────────────────────────

interface EigenResult {
  values: number[]
  /** vectors[k][i] is component i of the k-th eigenvector. */
  vectors: number[][]
}

/** Cyclic Jacobi eigendecomposition of a real symmetric matrix. */
function jacobiEigen(input: number[][], maxSweeps = 60): EigenResult {
  const n = input.length
  const a = input.map((row) => row.slice())
  const v: number[][] = []
  for (let i = 0; i < n; i++) {
    const row = new Array<number>(n).fill(0)
    row[i] = 1
    v.push(row)
  }
  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let off = 0
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) off += a[i][j] * a[i][j]
    }
    if (off < 1e-18) break
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p][q]
        if (Math.abs(apq) < 1e-16) continue
        const theta = 0.5 * Math.atan2(2 * apq, a[q][q] - a[p][p])
        const c = Math.cos(theta)
        const s = Math.sin(theta)
        for (let k = 0; k < n; k++) {
          if (k === p || k === q) continue
          const akp = a[k][p]
          const akq = a[k][q]
          const nkp = c * akp - s * akq
          const nkq = s * akp + c * akq
          a[k][p] = nkp
          a[k][q] = nkq
          a[p][k] = nkp
          a[q][k] = nkq
        }
        const app = a[p][p]
        const aqq = a[q][q]
        a[p][p] = c * c * app - 2 * s * c * apq + s * s * aqq
        a[q][q] = s * s * app + 2 * s * c * apq + c * c * aqq
        a[p][q] = 0
        a[q][p] = 0
        for (let k = 0; k < n; k++) {
          const vkp = v[k][p]
          const vkq = v[k][q]
          v[k][p] = c * vkp - s * vkq
          v[k][q] = s * vkp + c * vkq
        }
      }
    }
  }
  const values = new Array<number>(n)
  for (let i = 0; i < n; i++) values[i] = a[i][i]
  return { values, vectors: v }
}

// ── Distance geometry ───────────────────────────────────────────────────────

/** Topological (bond-count) distances, capped at `maxD`. */
function topoDistances(
  n: number,
  adj: Array<Array<{ o: number; to: number }>>,
  maxD: number,
): number[][] {
  const d: number[][] = []
  for (let i = 0; i < n; i++) {
    const row = new Array<number>(n).fill(Infinity)
    row[i] = 0
    let frontier = [i]
    for (let depth = 1; depth <= maxD; depth++) {
      const next: number[] = []
      for (const cur of frontier) {
        for (const e of adj[cur]) {
          if (row[e.to] === Infinity) {
            row[e.to] = depth
            next.push(e.to)
          }
        }
      }
      if (next.length === 0) break
      frontier = next
    }
    d.push(row)
  }
  return d
}

interface Bounds {
  lower: number[][]
  upper: number[][]
}

function buildBounds(
  atoms: ParsedAtom[],
  adj: Array<Array<{ o: number; to: number }>>,
  angleAt: (center: number, a: number, b: number) => number,
): Bounds {
  const n = atoms.length
  const topo = topoDistances(n, adj, 5)
  const lower: number[][] = []
  const upper: number[][] = []
  for (let i = 0; i < n; i++) {
    lower.push(new Array<number>(n).fill(0))
    upper.push(new Array<number>(n).fill(1e4))
  }

  // Direct bonds.
  for (let i = 0; i < n; i++) {
    for (const e of adj[i]) {
      if (e.to <= i) continue
      const r = idealBondLength(atoms[i].el, atoms[e.to].el, e.o)
      lower[i][e.to] = r
      upper[i][e.to] = r
      lower[e.to][i] = r
      upper[e.to][i] = r
    }
  }

  // 1-3 pairs from the ideal angle.
  for (let j = 0; j < n; j++) {
    const nb = adj[j]
    for (let x = 0; x < nb.length; x++) {
      for (let y = x + 1; y < nb.length; y++) {
        const i = nb[x].to
        const k = nb[y].to
        const ri = lower[i][j] || idealBondLength(atoms[i].el, atoms[j].el, nb[x].o)
        const rk = lower[k][j] || idealBondLength(atoms[k].el, atoms[j].el, nb[y].o)
        const theta = angleAt(j, i, k)
        const d = Math.sqrt(
          ri * ri + rk * rk - 2 * ri * rk * Math.cos((theta * Math.PI) / 180),
        )
        lower[i][k] = d
        upper[i][k] = d
        lower[k][i] = d
        upper[k][i] = d
      }
    }
  }

  // 1-4 pairs: sample the torsion angle and take the min/max distance.
  for (let j = 0; j < n; j++) {
    for (const e1 of adj[j]) {
      const k = e1.to
      for (const e2 of adj[k]) {
        const l = e2.to
        if (l === j) continue
        for (const e0 of adj[j]) {
          const i = e0.to
          if (i === k || i === l) continue
          let lo = Infinity
          let hi = -Infinity
          const a = idealBondLength(atoms[i].el, atoms[j].el, e0.o)
          const b = idealBondLength(atoms[j].el, atoms[k].el, e1.o)
          const c = idealBondLength(atoms[k].el, atoms[l].el, e2.o)
          const tj = (angleAt(j, i, k) * Math.PI) / 180
          const tk = (angleAt(k, j, l) * Math.PI) / 180
          for (let s = 0; s < 24; s++) {
            const phi = (s * Math.PI * 2) / 24
            const dx = b - c * Math.cos(tk) - a * Math.cos(tj)
            const dy = c * Math.sin(tk) * Math.cos(phi) - a * Math.sin(tj)
            const dz = c * Math.sin(tk) * Math.sin(phi)
            const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
            if (d < lo) lo = d
            if (d > hi) hi = d
          }
          if (lo < lower[i][l]) lower[i][l] = lo
          if (hi > upper[i][l]) upper[i][l] = hi
          if (lo < lower[l][i]) lower[l][i] = lo
          if (hi > upper[l][i]) upper[l][i] = hi
        }
      }
    }
  }

  // Everything else: van der Waals lower bound, graph-length upper bound.
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (adj[i].some((e) => e.to === j)) continue
      const clash = 0.65 * (vdwRadius(atoms[i].el) + vdwRadius(atoms[j].el))
      if (lower[i][j] < clash) lower[i][j] = clash
      lower[j][i] = lower[i][j]
      const td = topo[i][j]
      if (Number.isFinite(td)) {
        const cap = td * 1.9
        if (upper[i][j] > cap) upper[i][j] = cap
      }
      upper[j][i] = upper[i][j]
    }
  }
  return { lower, upper }
}

/** Triangle-inequality smoothing of the bounds matrix. */
function smoothBounds(b: Bounds, passes = 6): void {
  const { lower, upper } = b
  const n = lower.length
  for (let pass = 0; pass < passes; pass++) {
    let changed = false
    for (let k = 0; k < n; k++) {
      for (let i = 0; i < n; i++) {
        if (i === k) continue
        const uik = upper[i][k]
        const lik = lower[i][k]
        for (let j = i + 1; j < n; j++) {
          if (j === k) continue
          const candU = uik + upper[k][j]
          if (candU < upper[i][j] - 1e-9) {
            upper[i][j] = candU
            upper[j][i] = candU
            changed = true
          }
          const candL1 = lik - upper[k][j]
          if (candL1 > lower[i][j] + 1e-9) {
            lower[i][j] = candL1
            lower[j][i] = candL1
            changed = true
          }
          const candL2 = lower[j][k] - uik
          if (candL2 > lower[i][j] + 1e-9) {
            lower[i][j] = candL2
            lower[j][i] = candL2
            changed = true
          }
        }
      }
    }
    if (!changed) break
  }
}

/** Embed one distance matrix into 3D via the metric matrix + eigendecomposition. */
function embedFromDistances(d: number[][], n: number): Float64Array {
  const pos = new Float64Array(n * 3)
  if (n <= 1) return pos
  if (n === 2) {
    pos[3] = d[0][1]
    return pos
  }
  const m = n - 1
  const gram: number[][] = []
  for (let i = 0; i < m; i++) {
    const row = new Array<number>(m).fill(0)
    gram.push(row)
  }
  for (let i = 1; i < n; i++) {
    for (let j = 1; j < n; j++) {
      gram[i - 1][j - 1] = 0.5 * (d[0][i] * d[0][i] + d[0][j] * d[0][j] - d[i][j] * d[i][j])
    }
  }
  const { values, vectors } = jacobiEigen(gram)
  // Pick the three largest eigenvalues.
  const order = values.map((val, idx) => ({ val, idx })).sort((p, q) => q.val - p.val)
  for (let dim = 0; dim < 3; dim++) {
    const pick = order[dim]
    if (!pick || pick.val <= 1e-9) break
    const scale = Math.sqrt(pick.val)
    const vec = vectors.map((row) => row[pick.idx])
    for (let i = 1; i < n; i++) {
      pos[i * 3 + dim] = scale * vec[i - 1]
    }
  }
  return pos
}

function sampleDistances(b: Bounds, n: number, rng: () => number): number[][] {
  const d: number[][] = []
  for (let i = 0; i < n; i++) {
    const row = new Array<number>(n).fill(0)
    d.push(row)
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let lo = b.lower[i][j]
      let hi = b.upper[i][j]
      if (hi < lo) hi = lo
      const v = lo + (hi - lo) * rng()
      d[i][j] = v
      d[j][i] = v
    }
  }
  return d
}

// Simple deterministic PRNG so repeated embeds of the same molecule are stable.
function makeRng(seed: number): () => number {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 4294967296
  }
}

// ── Force field ─────────────────────────────────────────────────────────────

interface BondTerm { i: number; j: number; r0: number }
interface AngleTerm { i: number; j: number; k: number; th0: number }
interface TorsionTerm { i: number; j: number; k: number; l: number; v: number; n: number }
interface PlaneGroup { atoms: number[]; k: number }
interface LJPair { i: number; j: number; rmin: number; eps: number }

/**
 * Analytic gradient of a dihedral angle, after Blondel & Karplus.
 * With F = pi - pj, G = pj - pk, H = pl - pk, A = F × G, B = H × G:
 *   dφ/dpi = -(|G|/|A|²)·A,  dφ/dpl = (|G|/|B|²)·B, and the two inner atoms
 *   follow from translational invariance (the four gradients sum to zero).
 */
export function dihedralGradient(
  pos: Float64Array,
  i: number, j: number, k: number, l: number,
): { phi: number; gi: Vec3; gj: Vec3; gk: Vec3; gl: Vec3 } | null {
  const i3 = i * 3, j3 = j * 3, k3 = k * 3, l3 = l * 3
  const fx = pos[i3] - pos[j3]
  const fy = pos[i3 + 1] - pos[j3 + 1]
  const fz = pos[i3 + 2] - pos[j3 + 2]
  const gx = pos[j3] - pos[k3]
  const gy = pos[j3 + 1] - pos[k3 + 1]
  const gz = pos[j3 + 2] - pos[k3 + 2]
  const hx = pos[l3] - pos[k3]
  const hy = pos[l3 + 1] - pos[k3 + 1]
  const hz = pos[l3 + 2] - pos[k3 + 2]
  const a = cross(fx, fy, fz, gx, gy, gz)
  const b = cross(hx, hy, hz, gx, gy, gz)
  const g2 = gx * gx + gy * gy + gz * gz
  const a2 = a[0] * a[0] + a[1] * a[1] + a[2] * a[2]
  const b2 = b[0] * b[0] + b[1] * b[1] + b[2] * b[2]
  if (g2 < 1e-12 || a2 < 1e-12 || b2 < 1e-12) return null
  const gl2 = Math.sqrt(g2)
  // The dihedral depends on the positions only through F, G, H, so we work in
  // that space and map back with the chain rule:
  //   dφ/dpi = ∂φ/∂F,  dφ/dpl = ∂φ/∂H,
  //   dφ/dpj = -∂φ/∂F + ∂φ/∂G,   dφ/dpk = -∂φ/∂G - ∂φ/∂H
  // (this construction makes the four gradients sum to zero by construction).
  const dotAB = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] // s
  const cb = cross(a[0], a[1], a[2], b[0], b[1], b[2])
  const sinPart = (cb[0] * gx + cb[1] * gy + cb[2] * gz) / gl2 // c
  const phi = Math.atan2(sinPart, dotAB)
  const denom = a2 * b2 // s² + c² = |A|²|B|²

  // ∂φ/∂F and ∂φ/∂H (both verified against finite differences).
  const sa = gl2 / a2
  const sb = -gl2 / b2
  const gi: Vec3 = [sa * a[0], sa * a[1], sa * a[2]]
  const gl: Vec3 = [sb * b[0], sb * b[1], sb * b[2]]

  // ∂φ/∂G:  ∂s/∂G = B×F + A×H
  //          ∂c/∂G = (B×Ĝ)×F + (H·Ĝ)A − (A·H)Ĝ
  const ghat: Vec3 = [gx / gl2, gy / gl2, gz / gl2]
  const bf = cross(b[0], b[1], b[2], fx, fy, fz)
  const ah = cross(a[0], a[1], a[2], hx, hy, hz)
  const dsdG: Vec3 = [bf[0] + ah[0], bf[1] + ah[1], bf[2] + ah[2]]
  const bg = cross(b[0], b[1], b[2], ghat[0], ghat[1], ghat[2])
  const bgf = cross(bg[0], bg[1], bg[2], fx, fy, fz)
  const dotHGhat = hx * ghat[0] + hy * ghat[1] + hz * ghat[2]
  const dotAH = a[0] * hx + a[1] * hy + a[2] * hz
  const dcdG: Vec3 = [
    bgf[0] + dotHGhat * a[0] - dotAH * ghat[0],
    bgf[1] + dotHGhat * a[1] - dotAH * ghat[1],
    bgf[2] + dotHGhat * a[2] - dotAH * ghat[2],
  ]
  const dphidG: Vec3 = [
    (dotAB * dcdG[0] - sinPart * dsdG[0]) / denom,
    (dotAB * dcdG[1] - sinPart * dsdG[1]) / denom,
    (dotAB * dcdG[2] - sinPart * dsdG[2]) / denom,
  ]

  const gj: Vec3 = [dphidG[0] - gi[0], dphidG[1] - gi[1], dphidG[2] - gi[2]]
  const gk: Vec3 = [-dphidG[0] - gl[0], -dphidG[1] - gl[1], -dphidG[2] - gl[2]]
  return { phi, gi, gj, gk, gl }
}

type Vec3 = [number, number, number]

const K_BOND = 300
const K_ANGLE = 60
const K_PLANE = 40
const EPS_LJ = 0.12

interface ForceField {
  bonds: BondTerm[]
  angles: AngleTerm[]
  torsions: TorsionTerm[]
  planes: PlaneGroup[]
  pairs: LJPair[]
  n: number
}

function cross(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): [number, number, number] {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx]
}

/** Energy and analytic gradient of the whole force field. */
function energyAndGradient(pos: Float64Array, ff: ForceField): { e: number; g: Float64Array } {
  const g = new Float64Array(pos.length)
  let e = 0

  // Bonds.
  for (const t of ff.bonds) {
    const i3 = t.i * 3
    const j3 = t.j * 3
    const dx = pos[j3] - pos[i3]
    const dy = pos[j3 + 1] - pos[i3 + 1]
    const dz = pos[j3 + 2] - pos[i3 + 2]
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-8
    const diff = d - t.r0
    e += 0.5 * K_BOND * diff * diff
    const coef = (K_BOND * diff) / d
    g[i3] -= coef * dx
    g[i3 + 1] -= coef * dy
    g[i3 + 2] -= coef * dz
    g[j3] += coef * dx
    g[j3 + 1] += coef * dy
    g[j3 + 2] += coef * dz
  }

  // Angles.
  for (const t of ff.angles) {
    const i3 = t.i * 3
    const j3 = t.j * 3
    const k3 = t.k * 3
    const ux = pos[i3] - pos[j3]
    const uy = pos[i3 + 1] - pos[j3 + 1]
    const uz = pos[i3 + 2] - pos[j3 + 2]
    const vx = pos[k3] - pos[j3]
    const vy = pos[k3 + 1] - pos[j3 + 1]
    const vz = pos[k3 + 2] - pos[j3 + 2]
    const lu = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1e-8
    const lv = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1e-8
    let cosT = (ux * vx + uy * vy + uz * vz) / (lu * lv)
    if (cosT > 1) cosT = 1
    if (cosT < -1) cosT = -1
    const theta = Math.acos(cosT)
    const sinT = Math.sin(theta)
    if (sinT < 1e-6) continue
    const dE = K_ANGLE * (theta - t.th0)
    e += 0.5 * K_ANGLE * (theta - t.th0) * (theta - t.th0)
    // dE/dcos = -dE/sinT
    const dEdcos = -dE / sinT
    const gu_x = vx / (lu * lv) - (cosT * ux) / (lu * lu)
    const gu_y = vy / (lu * lv) - (cosT * uy) / (lu * lu)
    const gu_z = vz / (lu * lv) - (cosT * uz) / (lu * lu)
    const gv_x = ux / (lu * lv) - (cosT * vx) / (lv * lv)
    const gv_y = uy / (lu * lv) - (cosT * vy) / (lv * lv)
    const gv_z = uz / (lu * lv) - (cosT * vz) / (lv * lv)
    const gi_x = dEdcos * gu_x
    const gi_y = dEdcos * gu_y
    const gi_z = dEdcos * gu_z
    const gk_x = dEdcos * gv_x
    const gk_y = dEdcos * gv_y
    const gk_z = dEdcos * gv_z
    g[i3] += gi_x
    g[i3 + 1] += gi_y
    g[i3 + 2] += gi_z
    g[k3] += gk_x
    g[k3 + 1] += gk_y
    g[k3 + 2] += gk_z
    g[j3] -= gi_x + gk_x
    g[j3 + 1] -= gi_y + gk_y
    g[j3 + 2] -= gi_z + gk_z
  }

  // Torsions. E = v(1 + cos nφ) is minimal for staggered (sp3) arrangements,
  // which is what makes alkanes stagger and lets saturated rings pucker.
  for (const t of ff.torsions) {
    const dg = dihedralGradient(pos, t.i, t.j, t.k, t.l)
    if (!dg || !Number.isFinite(dg.phi)) continue
    const nPhi = t.n * dg.phi
    e += t.v * (1 + Math.cos(nPhi))
    const dEdphi = -t.v * t.n * Math.sin(nPhi)
    const i3 = t.i * 3
    const j3 = t.j * 3
    const k3 = t.k * 3
    const l3 = t.l * 3
    g[i3] += dEdphi * dg.gi[0]
    g[i3 + 1] += dEdphi * dg.gi[1]
    g[i3 + 2] += dEdphi * dg.gi[2]
    g[j3] += dEdphi * dg.gj[0]
    g[j3 + 1] += dEdphi * dg.gj[1]
    g[j3 + 2] += dEdphi * dg.gj[2]
    g[k3] += dEdphi * dg.gk[0]
    g[k3 + 1] += dEdphi * dg.gk[1]
    g[k3 + 2] += dEdphi * dg.gk[2]
    g[l3] += dEdphi * dg.gl[0]
    g[l3 + 1] += dEdphi * dg.gl[1]
    g[l3 + 2] += dEdphi * dg.gl[2]
  }

  // Coplanarity (sp2 centres and aromatic rings).
  for (const grp of ff.planes) {
    const idx = grp.atoms
    if (idx.length < 4) continue
    let cx = 0, cy = 0, cz = 0
    for (const i of idx) {
      cx += pos[i * 3]
      cy += pos[i * 3 + 1]
      cz += pos[i * 3 + 2]
    }
    cx /= idx.length
    cy /= idx.length
    cz /= idx.length
    // Covariance matrix → its smallest eigenvector is the plane normal.
    let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0
    for (const i of idx) {
      const px = pos[i * 3] - cx
      const py = pos[i * 3 + 1] - cy
      const pz = pos[i * 3 + 2] - cz
      xx += px * px
      xy += px * py
      xz += px * pz
      yy += py * py
      yz += py * pz
      zz += pz * pz
    }
    const cov = [
      [xx, xy, xz],
      [xy, yy, yz],
      [xz, yz, zz],
    ]
    const { values, vectors } = jacobiEigen(cov, 30)
    let minIdx = 0
    for (let k = 1; k < 3; k++) if (values[k] < values[minIdx]) minIdx = k
    const nx = vectors[0][minIdx]
    const ny = vectors[1][minIdx]
    const nz = vectors[2][minIdx]
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
    const ux = nx / nl
    const uy = ny / nl
    const uz = nz / nl
    for (const i of idx) {
      const h = ux * (pos[i * 3] - cx) + uy * (pos[i * 3 + 1] - cy) + uz * (pos[i * 3 + 2] - cz)
      e += 0.5 * grp.k * h * h
      const c = grp.k * h
      g[i * 3] += c * ux
      g[i * 3 + 1] += c * uy
      g[i * 3 + 2] += c * uz
    }
  }

  // Non-bonded Lennard-Jones (1-4 and beyond).
  for (const p of ff.pairs) {
    const i3 = p.i * 3
    const j3 = p.j * 3
    const dx = pos[j3] - pos[i3]
    const dy = pos[j3 + 1] - pos[i3 + 1]
    const dz = pos[j3 + 2] - pos[i3 + 2]
    let d = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (d < 0.4) d = 0.4
    const sr = p.rmin / d
    const sr6 = sr * sr * sr * sr * sr * sr
    const sr12 = sr6 * sr6
    e += p.eps * (sr12 - 2 * sr6)
    // dE/dr = eps·12·sr6·(1−sr6)/r, and ∂r/∂p = (p_i − p_j)/r, so the
    // Cartesian gradient picks up a second factor of 1/r.
    const coef = (p.eps * 12 * sr6 * (1 - sr6)) / (d * d)
    g[i3] -= coef * dx
    g[i3 + 1] -= coef * dy
    g[i3 + 2] -= coef * dz
    g[j3] += coef * dx
    g[j3 + 1] += coef * dy
    g[j3 + 2] += coef * dz
  }

  return { e, g }
}

// ── Minimiser ───────────────────────────────────────────────────────────────

/** Polak-Ribière conjugate gradient with a backtracking Armijo line search.
 *  `lockZ` (when given) keeps the listed atom indices pinned to the z = 0 plane
 *  — used to guarantee that aromatic-ring systems stay coplanar instead of
 *  sliding into a puckered local minimum (the soft plane penalty alone lets a
 *  tiny out-of-plane perturbation grow). */
function minimise(
  pos: Float64Array,
  ff: ForceField,
  maxIter: number,
  lockZ?: Set<number>,
): Float64Array {
  const n = pos.length
  let x = Float64Array.from(pos)
  if (lockZ) for (const i of lockZ) x[i * 3 + 2] = 0
  let cur = energyAndGradient(x, ff)
  let d = Float64Array.from(cur.g).map((v) => -v)
  let step = 0.05

  const project = (arr: Float64Array) => {
    if (!lockZ) return
    for (const i of lockZ) arr[i * 3 + 2] = 0
  }

  for (let iter = 0; iter < maxIter; iter++) {
    let slope = 0
    for (let i = 0; i < n; i++) slope += cur.g[i] * d[i]
    if (slope >= 0) {
      d = Float64Array.from(cur.g).map((v) => -v)
      slope = 0
      for (let i = 0; i < n; i++) slope += cur.g[i] * d[i]
      if (slope >= 0) break
    }
    // Backtracking line search.
    let accepted = false
    let trial = step
    for (let ls = 0; ls < 30; ls++) {
      const xn = new Float64Array(n)
      for (let i = 0; i < n; i++) xn[i] = x[i] + trial * d[i]
      project(xn)
      const en = energyAndGradient(xn, ff).e
      if (Number.isFinite(en) && en <= cur.e + 1e-4 * trial * slope) {
        const prevG = cur.g
        x = xn
        project(x)
        cur = energyAndGradient(x, ff)
        // Polak-Ribière beta with automatic restart.
        let num = 0
        let den = 0
        for (let i = 0; i < n; i++) {
          num += cur.g[i] * (cur.g[i] - prevG[i])
          den += prevG[i] * prevG[i]
        }
        const beta = den > 0 ? Math.max(0, num / den) : 0
        for (let i = 0; i < n; i++) d[i] = -cur.g[i] + beta * d[i]
        step = trial * 1.6
        accepted = true
        break
      }
      trial *= 0.5
    }
    if (!accepted) {
      step *= 0.3
      if (step < 1e-10) break
      d = Float64Array.from(cur.g).map((v) => -v)
    }
    let gnorm = 0
    for (let i = 0; i < n; i++) gnorm += cur.g[i] * cur.g[i]
    if (gnorm < 1e-10) break
  }
  return x
}

// ── System assembly ─────────────────────────────────────────────────────────

function connectedComponents(n: number, adj: Array<Array<{ o: number; to: number }>>): number[][] {
  const seen = new Array<boolean>(n).fill(false)
  const comps: number[][] = []
  for (let i = 0; i < n; i++) {
    if (seen[i]) continue
    const comp: number[] = []
    const stack = [i]
    seen[i] = true
    while (stack.length) {
      const cur = stack.pop() as number
      comp.push(cur)
      for (const e of adj[cur]) {
        if (!seen[e.to]) { seen[e.to] = true; stack.push(e.to) }
      }
    }
    comps.push(comp.sort((a, b) => a - b))
  }
  return comps
}

interface AtomEnv {
  aromatic: boolean
  ringSize: number
  hasDouble: boolean
  coord: number
}

function buildAtomEnv(
  n: number,
  adj: Array<Array<{ o: number; to: number }>>,
  rings: number[][],
  aromaticRingMembers: Set<number>,
): AtomEnv[] {
  const env: AtomEnv[] = []
  for (let i = 0; i < n; i++) {
    let ringSize = 0
    for (const r of rings) {
      if (r.includes(i)) { ringSize = r.length; break }
    }
    const hasDouble = adj[i].some((e) => e.o >= 2 || e.o === AROMATIC_ORDER)
    env.push({
      aromatic: aromaticRingMembers.has(i),
      ringSize,
      hasDouble,
      coord: adj[i].length,
    })
  }
  return env
}

function idealAngleDeg(el: string, env: AtomEnv): number {
  if (env.aromatic && env.ringSize >= 5) return (180 * (env.ringSize - 2)) / env.ringSize
  if (env.coord <= 2) {
    if (el === 'O' || el === 'S') return 104.5
    return 180
  }
  if (env.coord === 3) {
    if (env.hasDouble) return 120
    if (el === 'N') return 107
    return 109.47
  }
  return 109.47
}

function buildForceField(
  atoms: ParsedAtom[],
  bonds: ParsedBond[],
  adj: Array<Array<{ o: number; to: number }>>,
  rings: number[][],
): ForceField {
  const n = atoms.length
  const aromaticRingMembers = new Set<number>()
  const planeGroups: number[][] = []
  for (const r of rings) {
    const allAromatic = r.every((idx, k) => {
      const next = r[(k + 1) % r.length]
      return adj[idx].some((e) => e.to === next && e.o === AROMATIC_ORDER)
    })
    if (allAromatic && isAromaticRing(r)) {
      for (const idx of r) aromaticRingMembers.add(idx)
      planeGroups.push(r.slice())
    }
  }
  const env = buildAtomEnv(n, adj, rings, aromaticRingMembers)

  const bondTerms: BondTerm[] = bonds.map((b) => ({
    i: b.a,
    j: b.b,
    r0: idealBondLength(atoms[b.a].el, atoms[b.b].el, b.order),
  }))

  const angleTerms: AngleTerm[] = []
  for (let j = 0; j < n; j++) {
    const nb = adj[j]
    for (let x = 0; x < nb.length; x++) {
      for (let y = x + 1; y < nb.length; y++) {
        angleTerms.push({
          i: nb[x].to,
          j,
          k: nb[y].to,
          th0: (idealAngleDeg(atoms[j].el, env[j]) * Math.PI) / 180,
        })
      }
    }
  }

  // Torsions about single bonds (including H–X ones — those are what stagger a
  // methyl group). Three-fold, minimal in the staggered conformation.
  const torsionTerms: TorsionTerm[] = []
  for (const b of bonds) {
    if (b.order !== 1) continue
    const j = b.a
    const k = b.b
    for (const e1 of adj[j]) {
      const i = e1.to
      if (i === k) continue
      for (const e2 of adj[k]) {
        const l = e2.to
        if (l === j || l === i) continue
        const cc = atoms[j].el === 'C' && atoms[k].el === 'C'
        torsionTerms.push({ i, j, k, l, v: cc ? 1.4 : 0.4, n: 3 })
      }
    }
  }

  // sp2 / aromatic centres: keep the centre and its substituent neighbours planar.
  for (let i = 0; i < n; i++) {
    if (env[i].aromatic || (env[i].hasDouble && env[i].coord === 3)) {
      planeGroups.push([i, ...adj[i].map((e) => e.to)])
    }
  }
  const planes: PlaneGroup[] = planeGroups.map((grp) => ({ atoms: grp, k: K_PLANE }))

  const topo = topoDistances(n, adj, 4)
  const pairs: LJPair[] = []
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const td = topo[i][j]
      if (td < 3) continue // 1-2 and 1-3 pairs are handled by bonds/angles
      const rmin = vdwRadius(atoms[i].el) + vdwRadius(atoms[j].el)
      const scale = td === 3 ? 0.5 : 1
      pairs.push({ i, j, rmin, eps: EPS_LJ * scale })
    }
  }

  return { bonds: bondTerms, angles: angleTerms, torsions: torsionTerms, planes, pairs, n }
}

// ── Public entry point ──────────────────────────────────────────────────────

function fitAngleFn(atoms: ParsedAtom[], env: AtomEnv[]) {
  return (center: number, _a: number, _b: number): number => idealAngleDeg(atoms[center].el, env[center])
}

/**
 * Seed a 3D starting conformation from the structure's 2D drawing coordinates.
 *
 * Aromatic / planar systems are drawn flat (z = 0) in 2D, so using (x, y, 0) as
 * the seed keeps them planar and lets the force field refine inside the correct
 * (flat) basin — instead of letting the distance-geometry embedder start from a
 * random non-planar guess that can get trapped in a puckered local minimum
 * (observed in the wild: benzene embedding non-coplanar on HarmonyOS/Windows).
 *
 * Heavy atoms use their 2D position; explicit hydrogens carry no 2D coords, so
 * they are placed a short random step away from their parent heavy atom so the
 * X–H bond has a direction to relax along.
 *
 * Returns `null` when the heavy atoms have no usable 2D coordinates (caller then
 * falls back to distance-geometry embedding).
 */
function seedFrom2D(
  localAtoms: ParsedAtom[],
  adj: Array<Array<{ o: number; to: number }>>,
  comp: number[],
  heavyCount: number,
  rng: () => number,
): Float64Array | null {
  const n = localAtoms.length
  const start = new Float64Array(n * 3)
  // First pass: place heavy atoms from their 2D drawing coords (z = 0) and
  // accumulate the 2D centroid so hydrogens can be pointed radially outward.
  let has2D = false
  let gx = 0, gy = 0, gh = 0
  for (let k = 0; k < n; k++) {
    const g = comp[k]
    const a = localAtoms[k]
    if (g < heavyCount && (a.x !== 0 || a.y !== 0)) {
      has2D = true
      start[k * 3] = a.x
      start[k * 3 + 1] = a.y
      start[k * 3 + 2] = 0
      gx += a.x; gy += a.y; gh++
    }
  }
  if (!has2D) return null
  gx /= gh; gy /= gh
  // Second pass: hydrogens sit in the SAME plane (z = 0) as their parent,
  // pointed radially away from the 2D centroid. Keeping the whole seed planar
  // is what stops the minimiser from sliding into a puckered (non-coplanar)
  // local minimum — the coplanarity force alone could not always pull it back.
  for (let k = 0; k < n; k++) {
    const g = comp[k]
    if (g < heavyCount) continue
    const parent = adj[k].length ? adj[k][0].to : -1
    const px = parent >= 0 ? start[parent * 3] : gx
    const py = parent >= 0 ? start[parent * 3 + 1] : gy
    let dx = px - gx
    let dy = py - gy
    let l = Math.sqrt(dx * dx + dy * dy)
    if (l < 1e-6) {
      // Fallback: random in-plane direction if degenerate.
      const ang = rng() * Math.PI * 2
      dx = Math.cos(ang); dy = Math.sin(ang); l = 1
    }
    start[k * 3] = px + (dx / l) * 1.0
    start[k * 3 + 1] = py + (dy / l) * 1.0
    start[k * 3 + 2] = 0
  }
  return start
}

function embedFragment(
  atoms: ParsedAtom[],
  bonds: ParsedBond[],
  comp: number[],
  seed: number,
  heavyCount: number,
): { pos: Map<number, [number, number, number]>; energy: number } {
  // Build a local index space for this fragment.
  const localOf = new Map<number, number>()
  comp.forEach((globalIdx, k) => localOf.set(globalIdx, k))
  const localAtoms = comp.map((i) => atoms[i])
  const localBonds: ParsedBond[] = []
  for (const b of bonds) {
    const la = localOf.get(b.a)
    const lb = localOf.get(b.b)
    if (la === undefined || lb === undefined) continue
    localBonds.push({ a: la, b: lb, order: b.order })
  }
  const n = localAtoms.length
  const adj = adjacency(n, localBonds)
  const rings = findRings(n, adj)
  const aromaticMembers = new Set<number>()
  for (const r of rings) {
    const allAr = r.every((idx, k) => {
      const next = r[(k + 1) % r.length]
      return adj[idx].some((e) => e.to === next && e.o === AROMATIC_ORDER)
    })
    if (allAr && isAromaticRing(r)) for (const idx of r) aromaticMembers.add(idx)
  }
  const env = buildAtomEnv(n, adj, rings, aromaticMembers)
  const ff = buildForceField(localAtoms, localBonds, adj, rings)

  let best: Float64Array | null = null
  let bestE = Infinity

  // Seed the FIRST trial from the structure's 2D drawing coordinates (z = 0).
  // Aromatic / planar systems are drawn flat in 2D, so this keeps them planar
  // and lets the force field refine in the correct basin instead of getting
  // trapped in a puckered local minimum (e.g. benzene embedding non-coplanar
  // under HarmonyOS/Windows). The 2D seed is used as the sole starting point
  // when available — a random distance-geometry trial can score a lower raw
  // energy and win the selection, which would discard the planar seed and bring
  // the bug back. Distance geometry is only the fallback when there is no 2D.
  const seed2D = n >= 3 ? seedFrom2D(localAtoms, adj, comp, heavyCount, makeRng(seed)) : null
  const trials = n <= 6 ? 3 : n > 80 ? 3 : 6
  const startTrials: Float64Array[] = []
  if (seed2D) {
    startTrials.push(seed2D)
  } else {
    for (let t = 0; t < trials; t++) {
      const rng = makeRng(seed + (t + 1) * 7919)
      const bounds = buildBounds(localAtoms, adj, fitAngleFn(localAtoms, env))
      smoothBounds(bounds)
      const d = sampleDistances(bounds, n, rng)
      startTrials.push(embedFromDistances(d, n))
    }
  }
  if (n === 1) startTrials.push(new Float64Array(3))
  if (n === 2) {
    const s = new Float64Array(6)
    s[3] = idealBondLength(localAtoms[0].el, localAtoms[1].el, localBonds[0]?.order ?? 1)
    startTrials.push(s)
  }
  for (const start of startTrials) {
    const pre = minimise(start, ff, 120, aromaticMembers)
    const e = energyAndGradient(pre, ff).e
    if (e < bestE) { bestE = e; best = pre }
  }
  const refined = minimise(best ?? new Float64Array(n * 3), ff, 600, aromaticMembers)
  const finalE = energyAndGradient(refined, ff).e

  const pos = new Map<number, [number, number, number]>()
  comp.forEach((globalIdx, k) => {
    pos.set(globalIdx, [refined[k * 3], refined[k * 3 + 1], refined[k * 3 + 2]])
  })
  return { pos, energy: finalE }
}

/**
 * Generate a 3D conformer from a (usually 2D) molfile, completely offline.
 *
 * @param molfile MDL molfile text (V2000 or V3000), as produced by Ketcher.
 * @returns SDF (V2000, with explicit hydrogens) and XYZ text.
 */


export function embedMolfileOffline(molfile: string): { sdf: string; xyz: string } {
  const heavy = parseMolfile(molfile)
  const full = addExplicitHydrogens(heavy)
  const n = full.atoms.length
  if (n === 0) throw new Error('structure has no atoms')

  const adj = adjacency(n, full.bonds)
  const comps = connectedComponents(n, adj)

  // Embed each fragment independently, then lay them out side by side so
  // disconnected fragments (salts, solvates) do not overlap.
  const placed = new Map<number, [number, number, number]>()
  let cursor = 0
  for (let c = 0; c < comps.length; c++) {
    const { pos } = embedFragment(full.atoms, full.bonds, comps[c], 12345 + c * 104729, heavy.atoms.length)
    let minX = Infinity
    let maxX = -Infinity
    for (const [, p] of pos) {
      if (p[0] < minX) minX = p[0]
      if (p[0] > maxX) maxX = p[0]
    }
    const offset = cursor - minX
    for (const [idx, p] of pos) placed.set(idx, [p[0] + offset, p[1], p[2]])
    cursor += (maxX - minX) + 4.5
  }

  // Final relaxation over the whole system.
  const combined = new Float64Array(n * 3)
  for (let i = 0; i < n; i++) {
    const p = placed.get(i)
    if (p) {
      combined[i * 3] = p[0]
      combined[i * 3 + 1] = p[1]
      combined[i * 3 + 2] = p[2]
    }
  }
  const rings = findRings(n, adj)
  const ff = buildForceField(full.atoms, full.bonds, adj, rings)
  const lock = aromaticRingMembers(n, adj, rings)
  const relaxed = minimise(combined, ff, 900, lock)

  const coords: Array<[number, number, number]> = []
  for (let i = 0; i < n; i++) {
    coords.push([relaxed[i * 3], relaxed[i * 3 + 1], relaxed[i * 3 + 2]])
  }

  return {
    sdf: writeSdf(full, coords),
    xyz: writeXyzBlock(full, coords),
  }
}

/**
 * Test seam: build the force field for a molfile and evaluate energy/gradient at
 * arbitrary coordinates. Used by the unit tests to verify the analytic
 * gradients (especially the torsion term) against finite differences.
 * Not part of the runtime feature surface.
 */
export function __debugForceField(molfile: string): {
  n: number
  /** Mutable: zero out term arrays (e.g. `ff.torsions = []`) to test terms in isolation. */
  ff: {
    bonds: unknown[]
    angles: unknown[]
    torsions: unknown[]
    planes: unknown[]
    pairs: unknown[]
    n: number
  }
  evalAt: (pos: Float64Array) => { e: number; g: Float64Array }
} {
  const heavy = parseMolfile(molfile)
  const full = addExplicitHydrogens(heavy)
  const n = full.atoms.length
  const adj = adjacency(n, full.bonds)
  const rings = findRings(n, adj)
  const ff = buildForceField(full.atoms, full.bonds, adj, rings)
  return { n, ff: ff as unknown as { bonds: unknown[]; angles: unknown[]; torsions: unknown[]; planes: unknown[]; pairs: unknown[]; n: number }, evalAt: (pos: Float64Array) => energyAndGradient(pos, ff) }
}

// ── Output writers ──────────────────────────────────────────────────────────

function formatCoord(v: number): string {
  const s = v.toFixed(4)
  return s.padStart(10)
}

function writeSdf(g: MolGraph, coords: Array<[number, number, number]>): string {
  const na = g.atoms.length
  const nb = g.bonds.length
  const lines: string[] = []
  lines.push('ChemThisTry 3D')
  lines.push('  ChemThisTry  3D')
  lines.push('')
  lines.push(
    String(na).padStart(3) + String(nb).padStart(3) + '  0  0  0  0  0  0  0  0999 V2000',
  )
  for (let i = 0; i < na; i++) {
    const a = g.atoms[i]
    const c = coords[i]
    lines.push(
      formatCoord(c[0]) + formatCoord(c[1]) + formatCoord(c[2]) + ' ' +
      a.el.padEnd(3) + ' 0  0  0  0  0  0  0  0  0  0  0  0',
    )
  }
  for (const b of g.bonds) {
    const type = b.order === AROMATIC_ORDER ? 4 : Math.round(b.order)
    lines.push(
      String(b.a + 1).padStart(3) + String(b.b + 1).padStart(3) + String(type).padStart(3) +
      '  0  0  0  0',
    )
  }
  lines.push('M  END')
  lines.push('$$$$')
  return lines.join('\n')
}

function writeXyzBlock(g: MolGraph, coords: Array<[number, number, number]>): string {
  const lines: string[] = []
  lines.push(String(g.atoms.length))
  lines.push('ChemThisTry offline 3D embed')
  for (let i = 0; i < g.atoms.length; i++) {
    const c = coords[i]
    lines.push(
      `${g.atoms[i].el} ${c[0].toFixed(4)} ${c[1].toFixed(4)} ${c[2].toFixed(4)}`,
    )
  }
  return lines.join('\n')
}
