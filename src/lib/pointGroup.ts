/**
 * Molecular point-group symmetry detection.
 *
 * Algorithm:
 * 1. Shift to center of mass
 * 2. Compute inertia tensor → principal axes
 * 3. Check for symmetry elements (rotation axes, mirror planes, inversion)
 * 4. Classify into point group based on detected elements
 *
 * Tolerance: ~0.15 Å for position matching, ~5° for angular checks.
 * For an MVP, covers common groups: C1, Cs, Ci, C2, C2v, C2h, C3v, D2h,
 * D3h, Td, Oh, C∞v, D∞h.
 */

export interface Atom3D {
  elem: string
  x: number
  y: number
  z: number
}

export interface SymmetryResult {
  pointGroup: string
  /** Human-readable description */
  description: string
  /** Detected symmetry elements */
  elements: string[]
  /** Principal moments of inertia (Ix, Iy, Iz) */
  inertiaAxes: [number, number, number]
  /** Inertia tensor eigenvectors (row-major 3×3) */
  inertiaVectors: [number, number, number][]
}

// Atomic masses (most common isotopes)
const MASSES: Record<string, number> = {
  H: 1.008, He: 4.003, Li: 6.941, Be: 9.012, B: 10.811, C: 12.011,
  N: 14.007, O: 15.999, F: 18.998, Ne: 20.180, Na: 22.990, Mg: 24.305,
  Al: 26.982, Si: 28.086, P: 30.974, S: 32.065, Cl: 35.453, Ar: 39.948,
  K: 39.098, Ca: 40.078, Sc: 44.956, Ti: 47.867, V: 50.942, Cr: 51.996,
  Mn: 54.938, Fe: 55.845, Co: 58.933, Ni: 58.693, Cu: 63.546, Zn: 65.380,
  Br: 79.904, Ag: 107.868, I: 126.904, Pt: 195.084, Au: 196.967, Hg: 200.590,
  Pb: 207.200,
}

const TOL_A = 0.15       // Ångström position tolerance

function getMass(elem: string): number {
  const upper = elem.charAt(0).toUpperCase() + elem.slice(1).toLowerCase()
  return MASSES[upper] ?? 20.0 // default ~Ca mass
}

// ---- Linear algebra helpers ----

function dot3(a: number[], b: number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}


// Proper cross product
function cross(a: number[], b: number[]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1],
          a[2] * b[0] - a[0] * b[2],
          a[0] * b[1] - a[1] * b[0]]
}

function norm3(v: number[]): number {
  return Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
}

function normalize3(v: number[]): [number, number, number] {
  const n = norm3(v) || 1
  return [v[0] / n, v[1] / n, v[2] / n]
}

function sub3(a: number[], b: number[]): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}




// Mat3 × vec3

// ---- Inertia tensor ----

interface CoMResult {
  com: [number, number, number]
  positions: [number, number, number][]  // shifted to COM
  masses: number[]
}

function computeCoM(atoms: Atom3D[]): CoMResult {
  const positions: [number, number, number][] = []
  const masses: number[] = []
  let totalMass = 0
  let cx = 0, cy = 0, cz = 0
  for (const a of atoms) {
    const m = getMass(a.elem)
    cx += a.x * m; cy += a.y * m; cz += a.z * m
    totalMass += m
  }
  cx /= totalMass; cy /= totalMass; cz /= totalMass
  for (const a of atoms) {
    const m = getMass(a.elem)
    positions.push([a.x - cx, a.y - cy, a.z - cz])
    masses.push(m)
  }
  return { com: [cx, cy, cz], positions, masses }
}

function inertiaTensor(com: CoMResult): number[][] {
  let Ixx = 0, Iyy = 0, Izz = 0, Ixy = 0, Ixz = 0, Iyz = 0
  for (let i = 0; i < com.positions.length; i++) {
    const [x, y, z] = com.positions[i]
    const m = com.masses[i]
    Ixx += m * (y * y + z * z)
    Iyy += m * (x * x + z * z)
    Izz += m * (x * x + y * y)
    Ixy += m * x * y
    Ixz += m * x * z
    Iyz += m * y * z
  }
  return [[Ixx, -Ixy, -Ixz], [-Ixy, Iyy, -Iyz], [-Ixz, -Iyz, Izz]]
}

// Jacobi eigenvalue algorithm for 3×3 real symmetric matrix
function jacobiEigen(m: number[][]): { evals: number[]; evecs: number[][] } {
  let a = m.map((r) => [...r])
  let v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  const EPS = 1e-12
  for (let iter = 0; iter < 50; iter++) {
    // Find largest off-diagonal
    let max = Math.abs(a[0][1])
    let p = 0, q = 1
    if (Math.abs(a[0][2]) > max) { max = Math.abs(a[0][2]); p = 0; q = 2 }
    if (Math.abs(a[1][2]) > max) { max = Math.abs(a[1][2]); p = 1; q = 2 }
    if (max < EPS) break

    const theta = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p])
    const c = Math.cos(theta), s = Math.sin(theta)

    // Rotate a
    const app = a[p][p]; const aqq = a[q][q]; const apq = a[p][q]
    a[p][p] = c * c * app - 2 * c * s * apq + s * s * aqq
    a[q][q] = s * s * app + 2 * c * s * apq + c * c * aqq
    a[p][q] = 0
    a[q][p] = 0

    for (let i = 0; i < 3; i++) {
      if (i === p || i === q) continue
      const aip = a[i][p]; const aiq = a[i][q]
      a[i][p] = c * aip - s * aiq
      a[p][i] = a[i][p]
      a[i][q] = s * aip + c * aiq
      a[q][i] = a[i][q]
    }

    // Rotate eigenvectors
    for (let i = 0; i < 3; i++) {
      const vip = v[i][p]; const viq = v[i][q]
      v[i][p] = c * vip - s * viq
      v[i][q] = s * vip + c * viq
    }
  }
  return { evals: [a[0][0], a[1][1], a[2][2]], evecs: v }
}

// ---- Symmetry element detection ----

function hasInversionCenter(com: CoMResult): boolean {
  for (let i = 0; i < com.positions.length; i++) {
    const [x, y, z] = com.positions[i]
    // Check if there's an atom at (-x, -y, -z)
    let found = false
    for (let j = 0; j < com.positions.length; j++) {
      const dx = x + com.positions[j][0]
      const dy = y + com.positions[j][1]
      const dz = z + com.positions[j][2]
      if (Math.sqrt(dx * dx + dy * dy + dz * dz) < TOL_A) { found = true; break }
    }
    if (!found) return false
  }
  return true
}

/** Check for a mirror plane perpendicular to `normal` through origin */
function hasMirrorPlane(com: CoMResult, normal: number[]): boolean {
  const n = normalize3(normal)
  for (const pos of com.positions) {
    // Reflection: r' = r - 2(r·n)n
    const d = dot3(pos, n)
    const r: [number, number, number] = [pos[0] - 2 * d * n[0], pos[1] - 2 * d * n[1], pos[2] - 2 * d * n[2]]
    let found = false
    for (const q of com.positions) {
      if (norm3(sub3(r, q)) < TOL_A) { found = true; break }
    }
    if (!found) return false
  }
  return true
}

/** Check for an n-fold rotation axis along `axis` through origin */
function hasCnAxis(com: CoMResult, axis: number[], n: number): boolean {
  const a = normalize3(axis)
  const angle = (2 * Math.PI) / n
  const cosA = Math.cos(angle)
  const sinA = Math.sin(angle)

  // Rodrigues rotation formula
  const rotate = (v: number[]): [number, number, number] => {
    // v_rot = v cosθ + (a × v) sinθ + a(a · v)(1 - cosθ)
    const dot = dot3(v, a)
    const crossV = cross(a, v)
    return [
      v[0] * cosA + crossV[0] * sinA + a[0] * dot * (1 - cosA),
      v[1] * cosA + crossV[1] * sinA + a[1] * dot * (1 - cosA),
      v[2] * cosA + crossV[2] * sinA + a[2] * dot * (1 - cosA),
    ]
  }

  for (const pos of com.positions) {
    const rot = rotate(pos)
    let found = false
    for (const q of com.positions) {
      if (norm3(sub3(rot, q)) < TOL_A) { found = true; break }
    }
    if (!found) return false
  }
  return true
}

// ---- Point group classification ----

function countAtoms(atoms: Atom3D[]): number {
  return atoms.length
}

export function detectPointGroup(atoms: Atom3D[]): SymmetryResult {
  const n = countAtoms(atoms)
  if (n === 0) return { pointGroup: 'C1', description: 'No atoms', elements: [], inertiaAxes: [0, 0, 0], inertiaVectors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }
  if (n === 1) return { pointGroup: 'Kh', description: 'Single atom — spherical symmetry', elements: ['∞ rotation axes', '∞ mirror planes', 'i (inversion center)'], inertiaAxes: [0, 0, 0], inertiaVectors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }
  if (n === 2) {
    return { pointGroup: 'D∞h', description: 'Diatomic — linear centrosymmetric', elements: ['C∞ axis', '∞ C2 axes', 'σh mirror plane', 'i (inversion center)', '∞ σv planes'], inertiaAxes: [0, 0, 0], inertiaVectors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }
  }

  const com = computeCoM(atoms)
  const I = inertiaTensor(com)
  const { evals, evecs } = jacobiEigen(I)

  // Sort eigenvectors by eigenvalue
  const axes = [0, 1, 2].sort((a, b) => evals[a] - evals[b])
  const vecs = axes.map((i) => [evecs[0][i], evecs[1][i], evecs[2][i]] as [number, number, number])

  // Classify molecule shape from moments of inertia
  const Ia = evals[axes[0]], Ib = evals[axes[1]], Ic = evals[axes[2]]
  const tolI = 0.01 * Math.max(Ia, Ib, Ic, 1)

  const isLinear = Ia < tolI
  const isSymmetricTop = Math.abs(Ia - Ib) < tolI && Math.abs(Ib - Ic) > tolI && Ia > tolI
  const isSphericalTop = Math.abs(Ia - Ib) < tolI && Math.abs(Ib - Ic) < tolI && Ia > tolI
  const isAsymmetricTop = Math.abs(Ia - Ib) > tolI && Math.abs(Ib - Ic) > tolI

  // Detect symmetry elements
  const hasCi = hasInversionCenter(com)
  const hasC2z = hasCnAxis(com, vecs[2], 2)  // C2 along principal axis
  const hasC2x = hasCnAxis(com, vecs[0], 2)
  const hasC2y = hasCnAxis(com, vecs[1], 2)
  const hasC3z = hasCnAxis(com, vecs[2], 3)
  const hasC4z = hasCnAxis(com, vecs[2], 4)
  const hasC6z = hasCnAxis(com, vecs[2], 6)

  // Mirror planes
  const hasSigmaxy = hasMirrorPlane(com, vecs[2])   // σh (perpendicular to principal axis)
  const hasSigmaxz = hasMirrorPlane(com, vecs[1])   // σv plane containing principal axis
  const hasSigmayz = hasMirrorPlane(com, vecs[0])

  const elements: string[] = []
  let pg = 'C1'
  let desc = 'Asymmetric — no symmetry elements'

  // Classification logic tree
  if (isLinear) {
    if (hasCi || (hasSigmaxy && hasC2x)) {
      pg = 'D∞h'; desc = 'Linear centrosymmetric'
      elements.push('C∞ axis', '∞ C2 axes', 'σh plane', 'i (inversion center)', '∞ σv planes')
    } else {
      pg = 'C∞v'; desc = 'Linear without inversion center'
      elements.push('C∞ axis', '∞ σv planes')
    }
  } else if (isSphericalTop) {
    if (hasC3z && hasCi) {
      pg = 'Oh'; desc = 'Octahedral'
      elements.push('3 C4 axes', '4 C3 axes', '6 C2 axes', 'i (inversion center)', '9 σ planes')
    } else if (hasC3z) {
      pg = 'Td'; desc = 'Tetrahedral'
      elements.push('4 C3 axes', '3 C2 axes', '6 σd planes')
    } else if (hasCi) {
      pg = 'Th'; desc = 'Tetrahedral with inversion center'
      elements.push('4 C3 axes', '3 C2 axes', 'i (inversion center)')
    } else {
      pg = 'T'; desc = 'Chiral tetrahedral'
      elements.push('4 C3 axes', '3 C2 axes')
    }
  } else if (isSymmetricTop) {
    const dihedralX = hasC2x || (hasC3z && hasC2x)
    if (hasC6z) {
      pg = 'D6h'; desc = 'Hexagonal bipyramidal'
      elements.push('C6 axis', '6 C2 axes', 'σh plane', 'i (inversion center)')
    } else if (hasC4z) {
      if (dihedralX) {
        pg = hasSigmaxy ? 'D4h' : 'D4'
        desc = hasSigmaxy ? 'Square bipyramidal' : 'Chiral square'
        elements.push('C4 axis', '4 C2 axes')
        if (hasSigmaxy) elements.push('σh plane', 'i (inversion center)')
      } else if (hasSigmaxy) {
        pg = 'C4h'; desc = 'Square centrosymmetric'
        elements.push('C4 axis', 'σh plane', 'i (inversion center)')
      } else if (hasSigmaxz || hasSigmayz) {
        pg = 'C4v'; desc = 'Square pyramidal'
        elements.push('C4 axis', '4 σv planes')
      } else {
        pg = 'C4'; desc = 'Cyclic with C4 axis'
        elements.push('C4 axis')
      }
    } else if (hasC3z) {
      if (dihedralX) {
        pg = hasSigmaxy ? 'D3h' : 'D3'
        desc = hasSigmaxy ? 'Trigonal bipyramidal' : 'Chiral trigonal prismatic'
        elements.push('C3 axis', '3 C2 axes')
        if (hasSigmaxy) elements.push('σh plane')
      } else if (hasSigmaxz || hasSigmayz) {
        pg = 'C3v'; desc = 'Trigonal pyramidal'
        elements.push('C3 axis', '3 σv planes')
      } else if (hasSigmaxy) {
        pg = 'C3h'; desc = 'Trigonal planar with σh'
        elements.push('C3 axis', 'σh plane')
      } else {
        pg = 'C3'; desc = 'Cyclic with C3 axis'
        elements.push('C3 axis')
      }
    } else if (hasC2z && dihedralX) {
      pg = hasSigmaxy ? 'D2h' : 'D2'
      desc = hasSigmaxy ? 'Rectangular bipyramidal' : 'Chiral rectangular'
      elements.push('C2 axis (z)')
      if (hasC2x) elements.push('C2 axis (x)')
      if (hasC2y) elements.push('C2 axis (y)')
      if (hasSigmaxy) elements.push('σh plane', 'i (inversion center)')
    } else if (hasC2z) {
      if (hasSigmaxy) { pg = 'C2h'; desc = 'Planar centrosymmetric'; elements.push('C2 axis', 'σh plane', 'i') }
      else if (hasSigmaxz || hasSigmayz) { pg = 'C2v'; desc = 'Bent / V-shaped'; elements.push('C2 axis', '2 σv planes') }
      else { pg = 'C2'; desc = 'Cyclic with C2 axis'; elements.push('C2 axis') }
    } else if (hasSigmaxy) {
      pg = 'Cs'; desc = 'Planar — only mirror plane'; elements.push('σh plane (horizontal mirror)')
    } else if (hasCi) {
      pg = 'Ci'; desc = 'Centrosymmetric'; elements.push('i (inversion center)')
    }
  } else if (isAsymmetricTop) {
    // Lower symmetry: check from most symmetric to least
    if (hasC2z && hasC2x && hasC2y) {
      if (hasSigmaxy) { pg = 'D2h'; desc = 'Asymmetric bipyramidal'; elements.push('3 C2 axes', 'σh plane', 'i') }
      else { pg = 'D2'; desc = 'Chiral with 3 C2 axes'; elements.push('3 C2 axes') }
    } else if (hasC2z) {
      if (hasSigmaxy) { pg = 'C2h'; desc = 'Planar with C2'; elements.push('C2 axis', 'σh plane', 'i') }
      else if (hasSigmaxz || hasSigmayz) { pg = 'C2v'; desc = 'Bent'; elements.push('C2 axis', '2 σv planes') }
      else { pg = 'C2'; desc = 'Chiral with C2'; elements.push('C2 axis') }
    } else if (hasSigmaxy || hasSigmaxz || hasSigmayz) {
      pg = 'Cs'; desc = 'Planar — mirror symmetry only'; elements.push('σ plane')
    } else if (hasCi) {
      pg = 'Ci'; desc = 'Centrosymmetric — inversion only'; elements.push('i (inversion center)')
    }
  }

  return {
    pointGroup: pg,
    description: desc,
    elements,
    inertiaAxes: [Ia, Ib, Ic],
    inertiaVectors: vecs,
  }
}
