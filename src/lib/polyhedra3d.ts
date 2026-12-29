/**
 * Small, dependency-free 3D convex hull for coordination polyhedra.
 *
 * For a set of ligand positions around a central atom we want the *faces* of
 * the polyhedron (so it can be drawn as a translucent solid), not just its
 * edges. Typical ligand counts are 3–16, so enumerating every triple of points
 * and keeping the support planes is both simple and robust (no quickhull
 * degeneracy handling needed).
 */

export type V3 = readonly [number, number, number]

export interface PolyhedronMesh {
  /** Vertices in 3Dmol `addCustom({ vertexArr, faceArr })` format. */
  vertexArr: Array<{ x: number; y: number; z: number }>
  /** Flat list of triangle indices (multiples of three), wound outward. */
  faceArr: number[]
  /** Unique polygon boundary edges as index pairs into `vertexArr`. */
  edges: Array<[number, number]>
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s]
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const len = (a: V3): number => Math.sqrt(dot(a, a))
const unit = (a: V3): V3 => {
  const l = len(a)
  return l > 1e-12 ? scale(a, 1 / l) : [0, 0, 1]
}

/**
 * Build the convex hull of `points`. Returns an empty mesh when fewer than
 * three non-coincident points are supplied.
 */
export function convexHullMesh(points: V3[]): PolyhedronMesh {
  const empty: PolyhedronMesh = { vertexArr: [], faceArr: [], edges: [] }
  const seen: V3[] = []
  for (const p of points) {
    if (!p.every(Number.isFinite)) continue
    if (!seen.some((q) => len(sub(p, q)) < 1e-5)) seen.push([p[0], p[1], p[2]])
  }
  const n = seen.length
  if (n < 3) return empty

  // Tolerance scales with the size of the ligand cage.
  const span = Math.max(...seen.map((p) => len(p)))
  const eps = Math.max(1e-5, span * 1e-5)

  // Group triples that define the same support plane; the coplanar point set
  // is the polygon face (handles square/hexagonal faces without splitting).
  const faces = new Map<string, { indices: number[]; normal: V3 }>()
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      for (let k = j + 1; k < n; k++) {
        const normal = cross(sub(seen[j], seen[i]), sub(seen[k], seen[i]))
        if (len(normal) < eps * eps) continue // collinear
        let pos = false
        let neg = false
        const onPlane: number[] = []
        for (let m = 0; m < n; m++) {
          const d = dot(normal, sub(seen[m], seen[i]))
          if (d > eps) pos = true
          else if (d < -eps) neg = true
          if (Math.abs(d) <= eps) onPlane.push(m)
        }
        // A support plane has all points on one side. Skip interior planes.
        if (pos && neg) continue
        if (onPlane.length < 3) continue
        const key = onPlane.join(',')
        if (faces.has(key)) continue
        const outward = neg ? scale(normal, -1) : normal
        faces.set(key, { indices: onPlane, normal: unit(outward) })
      }
    }
  }
  if (faces.size === 0) return empty

  const faceArr: number[] = []
  const edgeSet = new Set<string>()
  const edges: Array<[number, number]> = []
  for (const face of faces.values()) {
    const c: V3 = scale(
      face.indices.reduce((acc, idx) => add(acc, seen[idx]), [0, 0, 0] as V3),
      1 / face.indices.length,
    )
    // Build an orthonormal basis in the face plane and sort vertices around it.
    const u = unit(sub(seen[face.indices[0]], c))
    const v = unit(cross(face.normal, u))
    const ring = face.indices.slice().sort((a, b) => {
      const da = sub(seen[a], c)
      const db = sub(seen[b], c)
      return Math.atan2(dot(da, v), dot(da, u)) - Math.atan2(dot(db, v), dot(db, u))
    })
    for (let i = 1; i < ring.length - 1; i++) {
      let a = ring[0], b = ring[i], d = ring[i + 1]
      const triNormal = cross(sub(seen[b], seen[a]), sub(seen[d], seen[a]))
      if (dot(triNormal, face.normal) < 0) [b, d] = [d, b]
      faceArr.push(a, b, d)
    }
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      const key = a < b ? `${a}-${b}` : `${b}-${a}`
      if (!edgeSet.has(key)) {
        edgeSet.add(key)
        edges.push([a, b])
      }
    }
  }

  return {
    vertexArr: seen.map((p) => ({ x: p[0], y: p[1], z: p[2] })),
    faceArr,
    edges,
  }
}
