// Boolean path operations (a Pathfinder-style toolset) backed by Paper.js,
// which performs true Bézier boolean maths and is already a (transitive)
// dependency via ketcher — no new package required.
//
// Each operand is supplied as an SVG path `d` string expressed in WORLD
// coordinates (the caller flattens any object transform first). The result is
// also a world-coordinate `d` string, ready to be turned into a Fabric Path.
import paper from 'paper'

export type BooleanOp = 'unite' | 'subtract' | 'intersect' | 'exclude'

// A single detached-canvas PaperScope, reused for every operation so we never
// accumulate projects/views. Paper only needs geometry here, not rendering, so
// a canvas that is never attached to the DOM is sufficient.
let scope: any = null
function getScope(): any {
  if (!scope) {
    scope = new (paper as any).PaperScope()
    const canvas =
      typeof document !== 'undefined' ? document.createElement('canvas') : null
    if (canvas) scope.setup(canvas)
    else scope.setup(new (paper as any).Size(1, 1))
  }
  return scope
}

// Run a boolean operation on two world-space path strings. Returns the combined
// `d` string, or null when the operation yields nothing (e.g. subtract with no
// overlap). Compound results (holes / disjoint regions) become multiple
// subpaths concatenated together, which Fabric renders correctly under its
// default nonzero fill rule because Paper emits hole rings with opposite winding.
export function booleanPaths(
  op: BooleanOp,
  dA: string,
  dB: string,
): string | null {
  const s = getScope()
  s.activate()
  let a: any = null
  let b: any = null
  let result: any = null
  try {
    a = new (paper as any).Path(dA)
    b = new (paper as any).Path(dB)
    switch (op) {
      case 'unite':
        result = a.unite(b)
        break
      case 'subtract':
        result = a.subtract(b)
        break
      case 'intersect':
        result = a.intersect(b)
        break
      case 'exclude':
        result = a.exclude(b)
        break
    }
  } catch {
    if (a) a.remove()
    if (b) b.remove()
    return null
  }
  if (a) a.remove()
  if (b) b.remove()
  if (!result) return null
  let out: string | null = null
  try {
    if (result.className === 'CompoundPath') {
      out = (result.children as any[]).map((c) => c.pathData).join(' ')
    } else {
      out = result.pathData
    }
  } finally {
    result.remove()
  }
  if (!out || !out.trim()) return null
  return out
}
