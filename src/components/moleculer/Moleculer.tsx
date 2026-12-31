import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type CSSProperties } from 'react'
import ViewerFrame, { ToolButton, ViewerStatusBar, ExtraInfoButton } from '../workspace/ViewerFrame'
import { PortalFlyout } from '../workspace/PortalFlyout'
import { useCanvasExport, moleculerLinkBus } from '../../lib/canvasExport'
import { requestArticlerInsert } from '../../lib/articlerExport'
import { exportRasterToPdf, insertIntoPowerPoint } from '../../lib/vectorExport'
import { isTouchWeb, webShareOrOpen, showInAppPreview } from '../../lib/webExport'
import { useProjectStore } from '../../store/projectStore'
import { useConsoleStore } from '../../store/consoleStore'
import { useResponsiveStore } from '../../store/responsiveStore'
import { parseCif, assignAtomsToSites, computeOrbits, orbitDetails, formatSymop, cartToFrac, cellFromCif, cellToVectors, buildCrystal, applyBoundary, DEFAULT_BOUNDARY, isValidBoundary, applyCutoffPlanes, cutoffHalfSpaces, bestPlaneFromPoints, dSpacing, reciprocalVector, parseVasp, writeVasp, writeXyz, writeExtxyz, writePdb, writeCif, extractVestaStructure, drawUnitCell, isValidCell, cellOfText, replaceCellInText, transformLattice, ellipsoidAxes, ellipsoidGeometry, type CellParams, type BuiltCrystal, type Matrix3, type AnisoU, type BoundaryRange, type CutoffPlane } from './symmetry'
import type { MoleculeView, MlclDoc, ExplicitBond } from '../../types'
import { normalizeMlclDoc, readMoleculeFields, serializeMlcl } from '../../lib/mlcl'
import { optimize3D, exportStructure } from '../../lib/rdkitUtils'
import { exportFormatRegistry } from '../../plugins/registry'
import {
  MousePointer2,
  Ruler,
  Trash2,
  FolderOpen,
  RotateCcw,
  Code,
  Upload,
  Eye,
  Box,
  Grid3x3,
  PencilRuler,
  BoxSelect,
  Waypoints,
  Layers,
  Square,
  Atom,
  Hexagon,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  Compass,
  Settings,
} from 'lucide-react'
import { PeriodicTableModal, RingIcon, FragTemplate, cpk, elementSymbol } from './fragments'
import { AngleIcon, DihedralIcon, AddHIcon, DeleteAtomIcon } from './measureIcons'
import { useT } from '../../i18n'
import { ExportButton } from '../common/ExportButton'
import { ClearableNumber } from '../common/ClearableNumber'
import { ColorField } from '../common/ColorField'
import { detectPointGroup } from '../../lib/pointGroup'
import { convexHullMesh } from '../../lib/polyhedra3d'
import { computePeriodicCoordination, type PeriodicCoordination } from './coordination'
import {
  getUserPrefs,
  PREFS_CHANGED_EVENT,
  type MoleculerControlScheme,
} from '../../lib/userPrefs'

// Minimal inline PDB (ethane) so the viewer renders offline without network.
// Default structure: copper (Cu) FCC unit cell in CIF format. 3Dmol natively
// parses CIF and renders the unit cell with periodic boundary visualization.
// Default structure: face-centred cubic copper (space group Fm-3m, No. 225).
// Only the asymmetric unit (one Cu on the 4a site at the origin) is listed;
// buildCrystal() in symmetry.ts applies the F-lattice centering to generate the
// full cell content by SYMMETRY (→ 4 atoms), then adds boundary periodic images
// for display (→ the classic 14-atom cube). All 14 collapse to a single
// crystallographic site ("Cu"), exactly as a crystal viewer shows FCC Cu.
const DEFAULT_MOL = `data_Cu
_cell_length_a      3.615
_cell_length_b      3.615
_cell_length_c      3.615
_cell_angle_alpha   90
_cell_angle_beta    90
_cell_angle_gamma   90
_symmetry_space_group_name_H-M   'F m -3 m'
loop_
_atom_site_label
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
Cu  0.0  0.0  0.0
`
const DEFAULT_MOL_FORMAT = 'cif'

// Default 3D scene background — follows the theme so the Moleculer viewer isn't a
// glaring white surface in dark mode. We read the *store* theme (not the
// `data-theme` DOM attribute) so the value is correct even on first paint, before
// the attribute-setting effect has run. A document that explicitly sets a custom
// bgColor (via the colour picker) keeps that value; this only affects the default.
function defaultSceneBg(): string {
  return useProjectStore.getState().theme === 'dark' ? '#1a1c22' : '#ffffff'
}

// The two built-in "auto" backgrounds. A saved doc whose bgColor equals one of
// these is treated as "not explicitly customised", so it re-resolves to the
// current theme (prevents a white auto-default persisting in dark mode).
function isAutoBgColor(b: string | undefined): boolean {
  if (!b) return true
  const v = b.toLowerCase()
  return v === '#ffffff' || v === '#1a1c22' || v === '#fff' || v === 'white' || v === 'transparent'
}

// ---- Add-Hydrogen geometry helpers (3Dmol 2.5.5 has no addHydrogens) ----
type V3 = [number, number, number]
// A pre-built ring fragment: atoms (local coords, centred at origin) + bonds [a,b,order].
// `h` = hydrogens to add to that atom once the ring is placed (so saturated rings
// come pre-hydrogenated).
type RingFrag = {
  atoms: { elem: string; x: number; y: number; z: number; h?: number }[]
  bonds: [number, number, number][]
}
const vsub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const vadd = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const vscale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s]
const vdot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const vcross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const vlen = (a: V3) => Math.hypot(a[0], a[1], a[2])
const vunit = (a: V3): V3 => { const l = vlen(a) || 1; return [a[0] / l, a[1] / l, a[2] / l] }

// Fractional coordinate helper: wraps a Cartesian coordinate into [0, 1).
// Atoms lying on the far cell boundary (x ≈ len) are wrapped back to 0 to
// keep all equivalent boundary positions in the same cluster.
const fracOf = (x: number, len: number) => {
  let f = ((x % len) + len) % len / len
  let fr = Math.round(f * 1000) / 1000
  if (fr >= 1) fr = 0
  return fr
}


// Covalent (single-bond) radii in Å. Used to place fragment atoms at
// chemically sensible distances instead of a single fixed offset.
const COVALENT_R: Record<string, number> = {
  H: 0.31, He: 0.28, Li: 1.28, Be: 0.96, B: 0.84, C: 0.76, N: 0.71, O: 0.66,
  F: 0.57, Ne: 0.58, Na: 1.66, Mg: 1.41, Al: 1.21, Si: 1.11, P: 1.07, S: 1.05,
  Cl: 1.02, Ar: 1.06, K: 2.03, Ca: 1.76, Sc: 1.70, Ti: 1.60, V: 1.53, Cr: 1.39,
  Mn: 1.61, Fe: 1.52, Co: 1.50, Ni: 1.24, Cu: 1.32, Zn: 1.22, Ga: 1.22, Ge: 1.20,
  As: 1.19, Se: 1.20, Br: 1.20, Kr: 1.16, Rb: 2.20, Sr: 1.95, Y: 1.90, Zr: 1.75,
  Nb: 1.64, Mo: 1.54, I: 1.39, Xe: 1.40, W: 1.85, Pt: 1.75, Au: 1.66, Hg: 1.55,
  Pb: 1.46, Bi: 1.48,
}
const DEFAULT_R = 0.75
// Single-bond length between two elements = sum of covalent radii.
const bondLength = (a: string, b: string): number => {
  const ra = COVALENT_R[(a || '').toUpperCase()] ?? DEFAULT_R
  const rb = COVALENT_R[(b || '').toUpperCase()] ?? DEFAULT_R
  return ra + rb
}

// rotation mapping unit vector f -> t (Rodrigues' formula)
function rotAlign(f: V3, t: V3): (v: V3) => V3 {
  const ff = vunit(f), tt = vunit(t)
  const c = Math.min(1, Math.max(-1, vdot(ff, tt)))
  const axis = vcross(ff, tt)
  if (vlen(axis) < 1e-6) return (v) => v
  const u = vunit(axis)
  const ang = Math.acos(c)
  const s = Math.sin(ang), co = Math.cos(ang)
  return (v: V3): V3 => {
    const cr = vcross(u, v)
    const d = vdot(u, v)
    return [v[0] * co + cr[0] * s + u[0] * d * (1 - co), v[1] * co + cr[1] * s + u[1] * d * (1 - co), v[2] * co + cr[2] * s + u[2] * d * (1 - co)]
  }
}

// canonical direction set for `total` substituents (tetra/trigonal/linear…)
function canonicalDirs(total: number): V3[] {
  if (total <= 1) return [[0, 0, 1]]
  if (total === 2) return [[0, 0, 1], [0, 0, -1]]
  if (total === 3) {
    const out: V3[] = []
    for (let k = 0; k < 3; k++) { const a = (k * 2 * Math.PI) / 3; out.push([Math.cos(a), Math.sin(a), 0]) }
    return out
  }
  if (total === 4) {
    const t = 1 / Math.sqrt(3)
    return [[-t, -t, -t], [-t, t, t], [t, -t, t], [t, t, -t]] // tetrahedral
  }
  if (total === 5) {
    // trigonal bipyramidal: 3 equatorial + 2 axial
    const out: V3[] = []
    for (let k = 0; k < 3; k++) { const a = (k * 2 * Math.PI) / 3; out.push([Math.cos(a), Math.sin(a), 0]) }
    out.push([0, 0, 1], [0, 0, -1])
    return out
  }
  if (total === 6) {
    // octahedral
    return [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
  }
  // > 6: generic Fibonacci-sphere distribution (never return undefined)
  const out: V3[] = []
  const golden = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < total; i++) {
    const y = total === 1 ? 1 : 1 - (i / (total - 1)) * 2
    const r = Math.sqrt(Math.max(0, 1 - y * y))
    const theta = golden * i
    out.push([Math.cos(theta) * r, y, Math.sin(theta) * r])
  }
  return out
}

// Given existing neighbour directions and #H to add, return H directions.

// distance from point (px,py) to segment (x1,y1)-(x2,y2)
function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number) {
  const dx = x2 - x1, dy = y2 - y1
  const l2 = dx * dx + dy * dy
  if (l2 === 0) return Math.hypot(px - x1, py - y1)
  let t = ((px - x1) * dx + (py - y1) * dy) / l2
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
}
function centroidOf(model: any): V3 {
  const atoms: any[] = model?.atoms || []
  if (!atoms.length) return [0, 0, 0]
  let s: V3 = [0, 0, 0]
  for (const a of atoms) s = vadd(s, [a.x, a.y, a.z])
  return vscale(s, 1 / atoms.length)
}
// Unit vector pointing from the molecule centroid outward through tpos.
function outwardDir(tpos: V3, model: any): V3 {
  const d = vsub(tpos, centroidOf(model))
  return vlen(d) < 1e-6 ? [1, 0, 0] : vunit(d)
}
// A placement point outside the molecule (offset along +x by its span).
function standaloneCenter(model: any, extra = 0): V3 {
  const c = centroidOf(model)
  const atoms: any[] = model?.atoms || []
  let span = 0
  for (const a of atoms) span = Math.max(span, vlen(vsub([a.x, a.y, a.z], c)))
  return vadd(c, [span + extra + 2, 0, 0])
}

type StyleKey = 'ballstick' | 'sphere' | 'stick' | 'line' | 'cartoon' | 'ribbon'
type ColorScheme = 'cpk' | 'uniform' | 'chain'
type SurfaceKey = 'none' | 'sas' | 'ses' | 'vdw'
// True rendering styles (outline), distinct from the molecular representation
// chosen by `StyleKey`. Uses 3Dmol's native `setViewStyle` outline switch.
//   standard → no outline (default 3Dmol look)
//   outline  → black/colored edge outline
// (Ambient-occlusion "realistic" presets were removed — 3Dmol's public API
// drops the AO radius and only honours a fixed strength, so the effect was
// too weak to be useful.)
type RenderStyleKey = 'standard' | 'outline'
type MeasureMode = 'select' | 'distance' | 'angle' | 'dihedral' | 'addH' | 'deleteAtom' | 'fragment'

type AtomPick = { serial: number; x: number; y: number; z: number; elem: string }
type Measurement = {
  id: number
  type: MeasureMode
  atoms: AtomPick[]
  value: number
}

// View state kept in a single ref so the (once-registered) mouse/pick handlers
// and the 3Dmol apply logic always read fresh values without stale closures.
interface AtomSiteInfo {
  siteLabel: string
  wyckoff: string
  wyckoffEstimated: boolean
  multiplicity: number
  siteSymmetryOrder: number
  symop: string
  translation: [number, number, number]
  frac: [number, number, number]
  uiso?: number
  occupancy?: number
  aniso?: AnisoU
}

interface ViewState {
  style: StyleKey
  atomScale: number
  bondRadius: number
  colorScheme: ColorScheme
  uniformColor: string
  showUnitCell: boolean
  showAxes: boolean
  spin: boolean
  spinSpeed: number
  bgColor: string
  showAtoms: boolean
  showBonds: boolean
  showPolyhedra: boolean
  showBoundaryAtoms: boolean
  showAtomLabels: boolean
  showAtomIndices: boolean
  cellLineWidth: number
  bondVis: Record<string, boolean>
  /** Per-polyhedron-centre visibility (serial → false hides that polyhedron). */
  polyVis: Record<number, boolean>
  atomOverrides: Record<number, { color?: string; scale?: number; visible?: boolean }>
  surface: SurfaceKey
  surfaceOpacity: number
  renderStyle: RenderStyleKey
  outlineColor: string
  outlineWidth: number
  /** Display-only fractional boundary range [xmin,xmax,ymin,ymax,zmin,zmax]. */
  boundary: BoundaryRange
  /** Display-only cutoff planes (hkl + distance from origin). */
  cutoffPlanes: CutoffPlane[]
  showThermalEllipsoids: boolean
  ellipsoidProbability: number
  /** Scale of the on-screen coordinate-axes compass (0.6–2.4). */
  axesScale: number
}

/** User-adjustable size of the coordinate-axes compass; 1.0 = original 64px box. */
const DEFAULT_AXES_SCALE = 2.0
const MIN_AXES_SCALE = 0.6
const MAX_AXES_SCALE = 3.0
const clampAxesScale = (s: number): number =>
  Math.max(MIN_AXES_SCALE, Math.min(MAX_AXES_SCALE, Number.isFinite(s) ? s : DEFAULT_AXES_SCALE))

const MEASURE_NEED: Record<MeasureMode, number> = { select: 0, distance: 2, angle: 3, dihedral: 4, addH: 1, deleteAtom: 1, fragment: 0 }

const MEASURE_UNIT: Record<MeasureMode, string> = {
  select: '',
  distance: ' Å',
  angle: '°',
  dihedral: '°',
  addH: '',
  deleteAtom: '',
  fragment: '',
}

// Elements treated as coordination-polyhedra centres by default.
const METALS = new Set([
  'Li','Be','Na','Mg','Al','K','Ca','Sc','Ti','V','Cr','Mn','Fe','Co','Ni','Cu','Zn',
  'Ga','Rb','Sr','Y','Zr','Nb','Mo','Tc','Ru','Rh','Pd','Ag','Cd','In','Sn','Cs','Ba',
  'La','Hf','Ta','W','Re','Os','Ir','Pt','Au','Hg','Tl','Pb','Bi','Ce','Pr','Nd','Sm','Eu','Gd',
])
/** Case-insensitive membership for 3Dmol's element symbols (e.g. "CU"/"Cu"). */
const isPolyCenterMetal = (elem: string): boolean => {
  const e = (elem || '').trim()
  return METALS.has(e) || METALS.has(e.charAt(0).toUpperCase() + e.slice(1).toLowerCase())
}

// Per-atom display colours mirror the palette exported from `fragments` (as
// `cpk`) so the periodic table, the Outliner swatches and the 3D spheres all
// agree on element colours (and none are grey except the approved Carbon).
const cpkColor = cpk

// The colour an atom is actually displayed with, mirroring the styling applied
// to the spheres (per-atom override > uniform scheme > CPK by element). Bonds
// use this so a two-tone bond's halves always match the atoms they connect.
const atomColorOf = (v: ViewState, serial: number, elem: string): string => {
  const ov = v.atomOverrides[serial]
  if (ov && ov.color) return ov.color
  if (v.colorScheme === 'uniform') return v.uniformColor
  return cpkColor(elem)
}

/** Linear RGB blend between two #rrggbb colours (used for polyhedron facets). */
const blendHex = (a: string, b: string, t: number): string => {
  const parse = (s: string): [number, number, number] | null => {
    const m = /^#([0-9a-f]{6})$/i.exec(s.trim())
    if (!m) return null
    const n = parseInt(m[1], 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  const ca = parse(a), cb = parse(b)
  if (!ca || !cb) return a
  return '#' + ca.map((x, i) => Math.round(x * (1 - t) + cb[i] * t).toString(16).padStart(2, '0')).join('')
}

// Elements offered in the "change element" dropdown (common organic / inorganic).
const COMMON_ELEMENTS = [
  'H','C','N','O','F','P','S','Cl','Br','I',
  'B','Si','Na','Mg','Al','K','Ca','Ti','Cr','Mn',
  'Fe','Co','Ni','Cu','Zn','Ga','Ge','As','Se','Sn','Sb','Te','Au','Ag','Pt','Pb',
]

// ---- Ring fragment library (GaussView-like building blocks) -------------
const ringPolygon = (n: number, radius: number, elem = 'C', order = 1, h = 0): RingFrag => {
  const atoms: { elem: string; x: number; y: number; z: number; h?: number }[] = []
  const bonds: [number, number, number][] = []
  for (let i = 0; i < n; i++) {
    const ang = (i * 2 * Math.PI) / n
    atoms.push({ elem, x: radius * Math.cos(ang), y: radius * Math.sin(ang), z: 0, h })
  }
  for (let i = 0; i < n; i++) bonds.push([i, (i + 1) % n, order])
  return { atoms, bonds }
}
const benzeneRing = ringPolygon(6, 1.39, 'C', 1, 1)
for (let i = 0; i < 6; i++) benzeneRing.bonds[i][2] = i % 2 === 0 ? 2 : 1 // Kekulé
const pyridineRing = ringPolygon(6, 1.39, 'C', 1, 1)
pyridineRing.atoms[0].elem = 'N' // N also gets h=1 (3 bonds total)
for (let i = 0; i < 6; i++) pyridineRing.bonds[i][2] = i % 2 === 0 ? 2 : 1
// Saturated ring radii from a typical C–C single bond (1.51–1.54 Å) so that
// assignBonds / our manual wiring produces the intended connectivity.
const RING_LIBRARY: Record<string, RingFrag> = {
  Cyclopropane: ringPolygon(3, 1.51 / (2 * Math.sin(Math.PI / 3)), 'C', 1, 2),
  Cyclobutane: ringPolygon(4, 1.54 / (2 * Math.sin(Math.PI / 4)), 'C', 1, 2),
  Cyclopentane: ringPolygon(5, 1.54 / (2 * Math.sin(Math.PI / 5)), 'C', 1, 2),
  Cyclohexane: ringPolygon(6, 1.54 / (2 * Math.sin(Math.PI / 6)), 'C', 1, 2),
  Benzene: benzeneRing,
  Pyridine: pyridineRing,
  Cycloheptane: ringPolygon(7, 1.54 / (2 * Math.sin(Math.PI / 7)), 'C', 1, 2),
}
// Derive RingIcon props (n-gon sides, aromatic, hetero) from a ring library key.
const ringIconProps = (value: string) => {
  const ring = RING_LIBRARY[value]
  if (!ring) return { n: 6, aromatic: false, hetero: false }
  const n = ring.atoms.length
  const aromatic = ring.bonds.some((b: any) => (b[2] as number) >= 2)
  const hetero = ring.atoms.some((a: any) => (a.elem || 'C') !== 'C')
  return { n, aromatic, hetero }
}

// ---- geometry helpers ----------------------------------------------------
function dist3(a: AtomPick, b: AtomPick) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}
function cross(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }
}
function dot(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
  return a.x * b.x + a.y * b.y + a.z * b.z
}
function computeValue(type: MeasureMode, atoms: AtomPick[]): number {
  if (type === 'distance') return dist3(atoms[0], atoms[1])
  if (type === 'angle') {
    const [a, b, c] = atoms
    const v1 = { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }
    const v2 = { x: c.x - b.x, y: c.y - b.y, z: c.z - b.z }
    const d1 = Math.hypot(v1.x, v1.y, v1.z)
    const d2 = Math.hypot(v2.x, v2.y, v2.z)
    const cos = dot(v1, v2) / (d1 * d2 || 1)
    return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI
  }
  const [p1, p2, p3, p4] = atoms
  const b1 = { x: p1.x - p2.x, y: p1.y - p2.y, z: p1.z - p2.z }
  const b2 = { x: p3.x - p2.x, y: p3.y - p2.y, z: p3.z - p2.z }
  const b3 = { x: p4.x - p3.x, y: p4.y - p3.y, z: p4.z - p3.z }
  const n1 = cross(b1, b2)
  const n2 = cross(b2, b3)
  const m1 = cross(n1, b2)
  const x = dot(n1, n2)
  const y = dot(m1, n2)
  return Math.abs((Math.atan2(y, x) * 180) / Math.PI)
}

function computeFormula(atoms: Array<{ elem?: string }>): string {
  const counts: Record<string, number> = {}
  for (const a of atoms) {
    const e = elementSymbol(a.elem || 'X')
    counts[e] = (counts[e] || 0) + 1
  }
  const order = Object.keys(counts).sort((p, q) => {
    const wp = p === 'C' ? 0 : p === 'H' ? 1 : 2
    const wq = q === 'C' ? 0 : q === 'H' ? 1 : 2
    if (wp !== wq) return wp - wq
    return p.localeCompare(q)
  })
  return order.map((e) => e + (counts[e] > 1 ? counts[e] : '')).join(' ') || '—'
}

/** Relative luminance test for choosing readable label text over a solid background. */
function isLightBg(hex: string): boolean {
  if (!hex || hex === 'transparent') return false
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return false
  const n = parseInt(m[1], 16)
  const r = ((n >> 16) & 255) / 255
  const g = ((n >> 8) & 255) / 255
  const b = (n & 255) / 255
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55
}

/** Canonical right-handed view: X→right, Y→up, Z→out of screen, tilted 25° so
 *  all three axes are visible in the 3D compass instead of Z collapsing to a dot.
 *  q = qY(-12.5°) ⊗ qX(+12.5°). */
const STANDARD_RH_QUAT = (() => {
  const s = Math.sin((12.5 * Math.PI) / 180)
  const c = Math.cos((12.5 * Math.PI) / 180)
  return [c * s, -s * c, s * s, c * c] as const
})()

type Q4 = [number, number, number, number]
type Vec3T = [number, number, number]
const q4Mul = (a: Q4, b: Q4): Q4 => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
]
const v3Unit = (v: Vec3T): Vec3T => {
  const l = Math.hypot(v[0], v[1], v[2])
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1]
}
/** Shortest-arc quaternion rotating unit vector `from` onto unit vector `to`. */
const q4FromTo = (from: Vec3T, to: Vec3T): Q4 => {
  const cx = from[1] * to[2] - from[2] * to[1]
  const cy = from[2] * to[0] - from[0] * to[2]
  const cz = from[0] * to[1] - from[1] * to[0]
  const d = from[0] * to[0] + from[1] * to[1] + from[2] * to[2]
  if (d < -0.999999) {
    const axis: Vec3T = Math.abs(from[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0]
    const o = v3Unit([
      from[1] * axis[2] - from[2] * axis[1],
      from[2] * axis[0] - from[0] * axis[2],
      from[0] * axis[1] - from[1] * axis[0],
    ])
    return [o[0], o[1], o[2], 0]
  }
  const l = Math.hypot(cx, cy, cz, 1 + d)
  return [cx / l, cy / l, cz / l, (1 + d) / l]
}

/** 3Dmol getView() returns 8 (or 10) numbers; reject NaN/incomplete views. */
function isValidCamera(cam: unknown): cam is number[] {
  return Array.isArray(cam)
    && (cam.length === 8 || cam.length === 10)
    && cam.every((x) => typeof x === 'number' && Number.isFinite(x))
}

/** Rotate a 3-vector by a unit quaternion (q * v * q⁻¹). */
function rotateByQuat(
  q: { x: number; y: number; z: number; w: number },
  vx: number, vy: number, vz: number,
): { x: number; y: number; z: number } {
  const ux = q.x, uy = q.y, uz = q.z, uw = q.w
  const cx = uy * vz - uz * vy
  const cy = uz * vx - ux * vz
  const cz = ux * vy - uy * vx
  return {
    x: vx + 2 * (uw * cx + uy * cz - uz * cy),
    y: vy + 2 * (uw * cy + uz * cx - ux * cz),
    z: vz + 2 * (uw * cz + ux * cy - uy * cx),
  }
}

// ---- VESTA-style Orientation dialog helpers -----------------------------
type OrientationMode = 'uvw' | 'hkl'
type Triple3 = [number, number, number]
const orientFmt = (x: number): string => {
  const r = Math.round(x * 1000) / 1000
  return Math.abs(r) < 5e-4 ? '0' : String(r)
}
const orientMatrixFmt = (x: number): string => {
  const r = Math.abs(x) < 5e-7 ? 0 : x
  return (r >= 0 ? '+' : '') + r.toFixed(6)
}
/** Cartesian vector of u*a + v*b + w*c (identity when no periodic cell). */
const orientLatticeVec = (cell: CellParams | null, u: number, v: number, w: number): Triple3 => {
  if (!cell || !isValidCell(cell)) return [u, v, w]
  const [a, b, c] = cellToVectors(cell)
  return [
    u * a[0] + v * b[0] + w * c[0],
    u * a[1] + v * b[1] + w * c[1],
    u * a[2] + v * b[2] + w * c[2],
  ]
}
/** Cartesian vector of h*a* + k*b* + l*c* (identity when no periodic cell). */
const orientRecipVec = (cell: CellParams | null, h: number, k: number, l: number): Triple3 => {
  if (!cell || !isValidCell(cell)) return [h, k, l]
  return reciprocalVector(cell, h, k, l) ?? [h, k, l]
}
/** Cartesian vector → lattice indices (u,v,w). */
const orientToLattice = (cell: CellParams | null, p: Triple3): Triple3 =>
  cell && isValidCell(cell) ? cartToFrac(p, cell) : p
/** Cartesian vector → reciprocal indices (h,k,l) = (p·a, p·b, p·c). */
const orientToRecip = (cell: CellParams | null, p: Triple3): Triple3 => {
  if (!cell || !isValidCell(cell)) return p
  const [a, b, c] = cellToVectors(cell)
  return [
    p[0] * a[0] + p[1] * a[1] + p[2] * a[2],
    p[0] * b[0] + p[1] * b[1] + p[2] * b[2],
    p[0] * c[0] + p[1] * c[1] + p[2] * c[2],
  ]
}
/** Current model→camera quaternion from 3Dmol's rotationGroup or getView(). */
const currentCamQuat = (v: any): Q4 | null => {
  const q = v?.rotationGroup?.quaternion
  if (q && [q.x, q.y, q.z, q.w].every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return [q.x, q.y, q.z, q.w]
  }
  const view = v?.getView?.()
  return isValidCamera(view) ? [view[4], view[5], view[6], view[7]] : null
}
/** 3×3 model→camera rotation matrix (rows) of a getView() quaternion. */
const orientMatrixOf = (q: Q4): Triple3[] => {
  const c1 = rotateByQuat({ x: q[0], y: q[1], z: q[2], w: q[3] }, 1, 0, 0)
  const c2 = rotateByQuat({ x: q[0], y: q[1], z: q[2], w: q[3] }, 0, 1, 0)
  const c3 = rotateByQuat({ x: q[0], y: q[1], z: q[2], w: q[3] }, 0, 0, 1)
  return [
    [c1.x, c2.x, c3.x],
    [c1.y, c2.y, c3.y],
    [c1.z, c2.z, c3.z],
  ]
}
/** Current camera → VESTA projection / upward indices, scaled to dominant 1. */
const currentOrientationIndices = (
  q: Q4 | null,
  cell: CellParams | null,
  mode: OrientationMode,
): { proj: Triple3; up: Triple3 } => {
  let proj: Triple3 = [0, 0, -1]
  let up: Triple3 = [0, 1, 0]
  if (q) {
    const qInv = { x: -q[0], y: -q[1], z: -q[2], w: q[3] }
    const zModel = rotateByQuat(qInv, 0, 0, 1)
    const yModel = rotateByQuat(qInv, 0, 1, 0)
    proj = [-zModel.x, -zModel.y, -zModel.z]
    up = [yModel.x, yModel.y, yModel.z]
  }
  const scale = (p: Triple3): Triple3 => {
    const m = Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]))
    return m > 1e-9 ? [p[0] / m, p[1] / m, p[2] / m] : p
  }
  return {
    proj: scale(mode === 'uvw' ? orientToLattice(cell, proj) : orientToRecip(cell, proj)),
    up: scale(mode === 'uvw' ? orientToRecip(cell, up) : orientToLattice(cell, up)),
  }
}

function detectFormat(name: string): string {
  const n = name.toLowerCase()
  if (n.endsWith('.cif')) return 'cif'
  if (n.endsWith('.xyz')) return 'xyz'
  if (n.endsWith('.mol') || n.endsWith('.mol2')) return 'mol'
  if (n.endsWith('.sdf')) return 'sdf'
  if (n.endsWith('.pqr')) return 'pqr'
  if (n.endsWith('.gjf')) return 'gjf'                    // Gaussian input
  if (n.endsWith('.log') || n.endsWith('.out')) return 'gaussian' // Gaussian output
  // Extension-less VASP files are matched by file NAME (POSCAR/CONTCAR/XDATCAR).
  if (n === 'poscar' || n === 'contcar' || n === 'concar') return 'poscar'
  if (n === 'xdatcar') return 'xdatcar'
  return 'pdb'
}

// Content sniffing for extension-less structure files that name detection
// missed (renamed POSCAR / CONTCAR / XDATCAR / Gaussian outputs).
function sniffMoleculeFormat(text: string): string | null {
  const head = text.slice(0, 3000)
  if (/Standard orientation:|Input orientation:/i.test(head)) return 'gaussian'
  if (/^.*\bgaussian\b.*$/im.test(head)) return 'gaussian'
  if (/Direct configuration/i.test(head)) return 'xdatcar'
  const lines = head.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  // POSCAR / CONTCAR share the shape: comment, scale number, 3×3 lattice.
  if (
    lines.length >= 5 &&
    /^[-+]?\d/.test(lines[1] || '') &&
    lines.slice(2, 5).every((l) => /^[-+0-9.eE\s]+$/.test(l) && l.split(/\s+/).filter(Boolean).length === 3)
  ) {
    return 'poscar'
  }
  return null
}

// Extension → 3Dmol trajectory frame format. These are multi-frame files that
// must be loaded with addModelsAsFrames() (NOT the single-frame addModel()) so
// the viewer exposes getNumFrames()/setFrame()/animate().
const TRAJ_FORMATS: Record<string, string> = {
  '.xtc': 'xtc',
  '.dcd': 'dcd',
  '.trr': 'trr',
  '.gro': 'gro',
  '.nc': 'nc',
}
const isTrajName = (name: string) => {
  const n = name.toLowerCase()
  return Object.keys(TRAJ_FORMATS).some((ext) => n.endsWith(ext))
}
// Flat set of 3Dmol trajectory frame formats (for quick membership tests).
const TRAJ_SET = new Set(Object.values(TRAJ_FORMATS))

// Count frames in a TEXT multi-frame document (distinct from the binary MD
// formats in TRAJ_SET above). These are the structure families in #650 that
// the parser layer previously collapsed to a single frame: multi-MODEL PDB,
// multi-step XYZ and multi-data-block CIF. Returns 1 for a single structure.
const countTextFrames = (text: string, format: string): number => {
  if (format === 'pdb') {
    const models = (text.match(/^\s*MODEL\s/gm) || []).length
    if (models > 1) return models
    const endmdl = (text.match(/^\s*ENDMDL\s/gm) || []).length
    return endmdl > 1 ? endmdl : 1
  }
  if (format === 'xyz') {
    // An XYZ frame is an integer atom-count line, a comment line, then that
    // many coordinate lines. Walk the blocks (rather than trusting a regex
    // over the whole file) so trailing blank lines don't inflate the count.
    const lines = text.split(/\r?\n/)
    let count = 0
    let i = 0
    while (i < lines.length) {
      const m = /^\s*(\d+)\s*$/.exec(lines[i])
      if (!m) { i++; continue }
      const n = parseInt(m[1], 10)
      if (!Number.isFinite(n) || n < 0) { i++; continue }
      i += 2 + n // count line + comment line + n coordinate lines
      count++
    }
    return Math.max(1, count)
  }
  if (format === 'cif') {
    const blocks = (text.match(/^\s*data_\S*/gm) || []).length
    return Math.max(1, blocks)
  }
  if (format === 'sdf') {
    // Multi-molecule SDF: frames are separated by the `$$$$` delimiter line.
    const delims = (text.match(/^\$\$\$\$\s*$/gm) || []).length
    return Math.max(1, delims)
  }
  return 1
}

// ---- Gaussian / VASP output parsers -------------------------------------
// Atomic number → symbol (1..92; enough for routine Gaussian outputs).
const ELEMS = ['', 'H', 'He', 'Li', 'Be', 'B', 'C', 'N', 'O', 'F', 'Ne', 'Na', 'Mg', 'Al', 'Si', 'P', 'S', 'Cl', 'Ar',
  'K', 'Ca', 'Sc', 'Ti', 'V', 'Cr', 'Mn', 'Fe', 'Co', 'Ni', 'Cu', 'Zn', 'Ga', 'Ge', 'As', 'Se', 'Br', 'Kr', 'Rb', 'Sr',
  'Y', 'Zr', 'Nb', 'Mo', 'Tc', 'Ru', 'Rh', 'Pd', 'Ag', 'Cd', 'In', 'Sn', 'Sb', 'Te', 'I', 'Xe', 'Cs', 'Ba', 'La', 'Ce',
  'Pr', 'Nd', 'Pm', 'Sm', 'Eu', 'Gd', 'Tb', 'Dy', 'Ho', 'Er', 'Tm', 'Yb', 'Lu', 'Hf', 'Ta', 'W', 'Re', 'Os', 'Ir', 'Pt',
  'Au', 'Hg', 'Tl', 'Pb', 'Bi', 'Po', 'At', 'Rn', 'Fr', 'Ra', 'Ac', 'Th', 'Pa', 'U']

// Extract every geometry step from a Gaussian .log/.out as an XYZ document.
// Each "Standard orientation" block is one frame → a multi-step optimisation
// becomes a playable trajectory; a single-point run yields one frame.
const parseGaussianLog = (text: string): string[] => {
  const frames: string[] = []
  const lines = text.split(/\r?\n/)
  const collect = (marker: RegExp): boolean => {
    let i = 0
    let found = false
    while (i < lines.length) {
      while (i < lines.length && !marker.test(lines[i])) i++
      if (i >= lines.length) break
      i++
      while (i < lines.length && !/Center\s+Atomic/i.test(lines[i])) i++
      if (i >= lines.length) break
      i++
      // The block has a second header line (Number/Type/X/Y/Z) plus a separator
      // before the data rows — jump straight to the first data row.
      while (i < lines.length && !/^\s*\d+\s+\d+/.test(lines[i])) i++
      const atoms: { elem: string; x: number; y: number; z: number }[] = []
      while (i < lines.length) {
        const t = lines[i].trim()
        if (!t || /^[-=]+\s*$/.test(t)) break
        const m = /^(\d+)\s+(\d+)\s+\d+\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)\s*$/.exec(t)
        if (!m) break
        const znum = parseInt(m[2], 10)
        atoms.push({ elem: ELEMS[znum] || `E${znum}`, x: parseFloat(m[3]), y: parseFloat(m[4]), z: parseFloat(m[5]) })
        i++
      }
      if (atoms.length > 0) {
        found = true
        frames.push(`${atoms.length}\nGaussian frame\n${atoms.map((a) => `${a.elem} ${a.x.toFixed(6)} ${a.y.toFixed(6)} ${a.z.toFixed(6)}`).join('\n')}`)
      }
    }
    return found
  }
  if (!collect(/Standard orientation:/i) && !collect(/Input orientation:/i)) {
    return []
  }
  return frames
}

// Parse a Gaussian .gjf input (cartesian coordinates after the "charge
// multiplicity" line) into a single XYZ document. Z-matrix inputs return null.
const parseGaussianGjf = (text: string): string | null => {
  const atoms: { elem: string; x: number; y: number; z: number }[] = []
  let started = false
  for (const raw of text.split(/\r?\n/)) {
    const t = raw.trim()
    if (/^[-+]?\d+\s+[-+]?\d+\s*$/.test(t)) { started = true; continue }
    if (!started) continue
    if (!t) { if (atoms.length > 0) break; continue }
    if (t.startsWith('#')) break
    const m = /^([A-Za-z]{1,3})\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s+(-?\d+\.?\d*)\s*$/.exec(t)
    if (m) {
      atoms.push({ elem: m[1], x: parseFloat(m[2]), y: parseFloat(m[3]), z: parseFloat(m[4]) })
    } else if (atoms.length > 0) {
      break
    }
  }
  if (atoms.length === 0) return null
  return `${atoms.length}\nGaussian input\n${atoms.map((a) => `${a.elem} ${a.x.toFixed(6)} ${a.y.toFixed(6)} ${a.z.toFixed(6)}`).join('\n')}`
}

// Parse a VASP XDATCAR trajectory: every ionic step is a POSCAR-shaped block
// (title, scale, lattice, species, counts, [Selective dynamics], Direct
// coordinates). Fractional → Cartesian is applied via the (scaled) lattice.
// Returns one XYZ document per frame.
const parseXdatcar = (text: string): string[] => {
  const lines = text.split(/\r?\n/).map((l) => l.trim())
  const frames: string[] = []
  let i = 0
  const skip = () => { while (i < lines.length && lines[i] === '') i++ }
  while (true) {
    skip()
    if (i >= lines.length) break
    const title = lines[i] // may be empty (already skipped) or any label
    i++
    skip()
    if (i >= lines.length) break
    const scaleTok = lines[i].split(/\s+/).map(Number)
    if (scaleTok.length === 0 || scaleTok.some((n) => isNaN(n))) break
    const perVec = scaleTok.length >= 3 ? scaleTok : null
    const scale = perVec ? 1 : scaleTok[0] || 1
    i++
    const readVec = (): number[] => {
      skip()
      const v = lines[i].split(/\s+/).map(Number)
      i++
      return v
    }
    const va0 = readVec(), vb0 = readVec(), vc0 = readVec()
    if (va0.length < 3 || vb0.length < 3 || vc0.length < 3) break
    const va = va0.map((x, k) => x * (perVec ? (perVec[k] ?? 1) : scale))
    const vb = vb0.map((x, k) => x * (perVec ? (perVec[k] ?? 1) : scale))
    const vc = vc0.map((x, k) => x * (perVec ? (perVec[k] ?? 1) : scale))
    skip()
    const tok = lines[i].split(/\s+/)
    let symbols: string[] = []
    let counts: number[] = []
    if (tok.length > 0 && tok.every((t) => /^\d+(\.\d+)?$/.test(t))) {
      counts = tok.map(Number)
      symbols = counts.map((_, k) => `X${k + 1}`)
      i++
    } else {
      symbols = tok
      i++
      skip()
      counts = lines[i].split(/\s+/).map(Number)
      i++
    }
    if (counts.length === 0 || counts.length !== symbols.length) break
    skip()
    if (/selective dynamics/i.test(lines[i] || '')) { i++; skip() }
    const ctype = (lines[i] || 'Direct').charAt(0).toUpperCase()
    i++
    const atoms: { elem: string; x: number; y: number; z: number }[] = []
    let ok = true
    for (let s = 0; s < symbols.length && ok; s++) {
      for (let n = 0; n < (counts[s] || 0); n++) {
        skip()
        if (i >= lines.length) { ok = false; break }
        const p = lines[i].split(/\s+/).map(Number)
        i++
        if (p.length < 3 || p.slice(0, 3).some((v) => isNaN(v))) { ok = false; break }
        let x = p[0], y = p[1], z = p[2]
        if (ctype === 'D') {
          x = va[0] * p[0] + vb[0] * p[1] + vc[0] * p[2]
          y = va[1] * p[0] + vb[1] * p[1] + vc[1] * p[2]
          z = va[2] * p[0] + vb[2] * p[1] + vc[2] * p[2]
        }
        atoms.push({ elem: symbols[s], x, y, z })
      }
    }
    if (!ok || atoms.length === 0) break
    frames.push(`${atoms.length}\n${title || 'XDATCAR frame'}\n${atoms.map((a) => `${a.elem} ${a.x.toFixed(6)} ${a.y.toFixed(6)} ${a.z.toFixed(6)}`).join('\n')}`)
  }
  return frames
}

// Split a multi-data-block CIF into its individual `data_` blocks so each can
// be symmetry-expanded by buildCrystal() and concatenated into a multi-frame
// XYZ document (the only text multi-frame format addModelsAsFrames parses).
const splitCifDataBlocks = (text: string): string[] => {
  const blocks: string[] = []
  const lines = text.split(/\r?\n/)
  let cur: string[] = []
  const flush = () => { if (cur.length) { blocks.push(cur.join('\n')); cur = [] } }
  for (const ln of lines) {
    if (/^\s*data_\S*/.test(ln)) { flush(); cur.push(ln) }
    else cur.push(ln)
  }
  flush()
  return blocks
}

// Extension → 3Dmol volumetric format for charge-density isosurfaces.
// cube / dx / vasp are text; ccp4 / mrc / map are binary (read as a typed
// array and passed to VolumeData.ccp4). Boolean flag marks the binary ones.
const VOL_FORMATS: Record<string, { fmt: string; binary: boolean }> = {
  '.cube': { fmt: 'cube', binary: false },
  '.dx': { fmt: 'dx', binary: false },
  '.vasp': { fmt: 'vasp', binary: false },
  '.chgcar': { fmt: 'vasp', binary: false },
  '.ccp4': { fmt: 'ccp4', binary: true },
  '.mrc': { fmt: 'ccp4', binary: true },
  '.map': { fmt: 'ccp4', binary: true },
}
const volFormatOf = (name: string): { fmt: string; binary: boolean } | null => {
  const n = name.toLowerCase()
  for (const ext of Object.keys(VOL_FORMATS)) {
    if (n.endsWith(ext)) return VOL_FORMATS[ext]
  }
  return null
}

// VESTA-style selection highlight: keep the native CPK colour, bond order and
// two-tone bond colours intact, and mark selection only with thin outline
// geometry (contour rings around atoms, contour rails alongside bonds).
const SELECTION_OUTLINE = '#ff8c00'
// Wider contour so selection is unmistakable at any zoom without becoming a
// filled halo. outlineMaxPixels caps the silhouette expansion in screen pixels.
const SELECTION_OUTLINE_WIDTH = 0.085
const SELECTION_OUTLINE_MAXPX = 6

/** Configure 3Dmol's outline shader for selection proxies only. */
const setupSelectionOutlineMaterial = (v: any) => {
  try {
    v.renderer.enableOutline({
      color: SELECTION_OUTLINE,
      width: SELECTION_OUTLINE_WIDTH,
      pushback: 1.0,
      maxpixels: SELECTION_OUTLINE_MAXPX,
    })
    v.renderer.disableOutline()
  } catch (e) {
    console.warn('[Moleculer] selection outline setup failed', e)
  }
}

type Vec3 = { x: number; y: number; z: number }

// Near-invisible 3D proxy meshes that enable 3Dmol's outline shader pass ONLY
// for selected atoms/bonds: the shader expands each silhouette by a few pixels
// and pushes it behind the object's depth, leaving a crisp tight rim around the
// real CPK sphere / two-tone bond cylinder. As true 3D geometry it stays sharp
// at every zoom level and is included in exported images.
const FRONT_SIDE = 0 // 3Dmol Sides.FrontSide

function outlineSphereMesh(center: Vec3, radius: number, lat = 14, lon = 20) {
  const vertexArr: Vec3[] = []
  const faceArr: number[] = []
  for (let i = 0; i <= lat; i++) {
    const theta = (i / lat) * Math.PI
    const st = Math.sin(theta), ct = Math.cos(theta)
    for (let j = 0; j <= lon; j++) {
      const phi = (j / lon) * Math.PI * 2
      vertexArr.push({
        x: center.x + radius * st * Math.cos(phi),
        y: center.y + radius * st * Math.sin(phi),
        z: center.z + radius * ct,
      })
    }
  }
  const stride = lon + 1
  for (let i = 0; i < lat; i++) {
    for (let j = 0; j < lon; j++) {
      const a = i * stride + j, b = (i + 1) * stride + j
      const c = (i + 1) * stride + j + 1, d = i * stride + j + 1
      faceArr.push(a, b, c, a, c, d)
    }
  }
  return { vertexArr, faceArr }
}

function outlineCylinderMesh(p1: Vec3, p2: Vec3, radius: number, segs = 16) {
  const dir = { x: p2.x - p1.x, y: p2.y - p1.y, z: p2.z - p1.z }
  const len = Math.hypot(dir.x, dir.y, dir.z)
  if (len < 1e-6) return null
  const d = { x: dir.x / len, y: dir.y / len, z: dir.z / len }
  let perp = { x: d.y, y: -d.x, z: 0 }
  if (Math.hypot(perp.x, perp.y, perp.z) < 1e-6) perp = { x: 0, y: -d.z, z: d.y }
  const pl = Math.hypot(perp.x, perp.y, perp.z) || 1
  const u = { x: perp.x / pl, y: perp.y / pl, z: perp.z / pl }
  const w = { x: d.y * u.z - d.z * u.y, y: d.z * u.x - d.x * u.z, z: d.x * u.y - d.y * u.x }
  const vertexArr: Vec3[] = []
  const faceArr: number[] = []
  for (let end = 0; end < 2; end++) {
    const base = end === 0 ? p1 : p2
    for (let j = 0; j <= segs; j++) {
      const phi = (j / segs) * Math.PI * 2
      const cp = Math.cos(phi) * radius, sp = Math.sin(phi) * radius
      vertexArr.push({
        x: base.x + u.x * cp + w.x * sp,
        y: base.y + u.y * cp + w.y * sp,
        z: base.z + u.z * cp + w.z * sp,
      })
    }
  }
  const stride = segs + 1
  for (let j = 0; j < segs; j++) {
    const a = j, d0 = j + 1, b = stride + j, c = stride + j + 1
    // outward winding: (a, d0, c), (a, c, b)
    faceArr.push(a, d0, c, a, c, b)
  }
  return { vertexArr, faceArr }
}

// Build the 3Dmol per-atom style spec from the current UI state.
// NOTE: bonds are drawn by drawBonds() (in rebuildScene) rather than by
// 3Dmol's built-in stick/line, so that individual bonds can be toggled.
function buildStyleSpec(
  s: ViewState,
): Record<string, unknown> {
  const spec: Record<string, unknown> = {}
  // IMPORTANT: hide 3Dmol's built-in stick/line bond rendering.
  // We draw our own cylinder bonds in drawBonds() (rebuildScene) so that
  // individual bonds can be toggled visible and styled per-bond. If we
  // don't hide the defaults here, 3Dmol draws orange/yellow sticks on
  // top of our cylinders → "yellow lines" artifact (follow-up #99).
  spec.stick = { hidden: true }
  spec.line = { hidden: true }
  // Polymer representations. NOTE: 3Dmol 2.5.5 has NO standalone `ribbon`
  // style key — `ribbon` is a *boolean option* of the cartoon spec
  // (CartoonStyleSpec.ribbon = "constant strand width, disregarding
  // secondary structure"). So both cartoon and ribbon are driven through the
  // single `cartoon` key; ribbon simply sets cartoon.ribbon = true. A separate
  // `spec.ribbon = {...}` would be silently ignored by 3Dmol → blank trace.
  // Hidden unless a polymer style is selected, so switching away cleanly
  // removes the trace. Colouring follows the active scheme.
  const polySpec = (): Record<string, unknown> => {
    if (s.colorScheme === 'uniform') return { color: s.uniformColor }
    if (s.colorScheme === 'chain') return { colorscheme: 'chain' }
    return { colorscheme: 'ssPyramid' }
  }
  if (s.style === 'cartoon' || s.style === 'ribbon') {
    const opt: Record<string, unknown> = { ...polySpec() }
    if (s.style === 'ribbon') opt.ribbon = true
    spec.cartoon = opt
  } else {
    spec.cartoon = { hidden: true }
  }
  if (s.style === 'ballstick') {
    spec.sphere = { scale: s.atomScale }
  } else if (s.style === 'sphere') {
    spec.sphere = { scale: Math.max(s.atomScale, 0.9) }
  } else if (s.style === 'stick') {
    // atoms invisible; bonds rendered as cylinders by drawBonds()
    spec.sphere = { hidden: true }
  } else if (s.style === 'line') {
    // Line representation draws only bond lines (no atom spheres).
    spec.sphere = { hidden: true }
  } else if (s.style === 'cartoon' || s.style === 'ribbon') {
    // polymer trace — hide the atomic balls
    spec.sphere = { hidden: true }
  }
  // 3Dmol's drawAtomSphere reads sphere geometry, colour AND visibility
  // from atom.style.sphere — so the "hide all atoms" flag must live
  // *inside* the sphere object, not at the top level.
  if (s.showAtoms === false && spec.sphere) (spec.sphere as Record<string, unknown>).hidden = true
  // Colour is applied per-atom in applyAllStyles (explicit CPK / uniform /
  // override colour nested inside sphere), so it always reflects the current
  // element and updates instantly when an atom's element changes.
  return spec
}

// Signature of the scene-affecting parts of a persisted MoleculeView. Used to
// detect view-only external changes (e.g. Undo/Redo of Boundary or a display
// toggle) without being fooled by `persistView()` refreshing `camera`,
// `selected` or `frame` on every local edit.
function viewSceneSignature(v?: MoleculeView): string {
  if (!v) return ''
  return JSON.stringify({
    boundary: v.boundary ?? (v.supercell
      ? [0, v.supercell[0], 0, v.supercell[1], 0, v.supercell[2]]
      : [...DEFAULT_BOUNDARY]),
    cutoffPlanes: v.cutoffPlanes ?? [], style: v.style,
    atomScale: v.atomScale, bondRadius: v.bondRadius, colorScheme: v.colorScheme,
    uniformColor: v.uniformColor, showUnitCell: v.showUnitCell,
    showAxes: v.showAxes ?? true, axesScale: clampAxesScale(v.axesScale ?? DEFAULT_AXES_SCALE),
    spin: v.spin, spinSpeed: v.spinSpeed, bgColor: v.bgColor, showAtoms: v.showAtoms,
    showBonds: v.showBonds, showPolyhedra: v.showPolyhedra,
    showBoundaryAtoms: v.showBoundaryAtoms, showAtomLabels: v.showAtomLabels,
    showAtomIndices: v.showAtomIndices, cellLineWidth: v.cellLineWidth,
    bondVis: v.bondVis ?? {}, polyVis: v.polyVis ?? {},
    atomOverrides: v.atomOverrides ?? {}, surface: v.surface,
    surfaceOpacity: v.surfaceOpacity, renderStyle: v.renderStyle,
    outlineColor: v.outlineColor, outlineWidth: v.outlineWidth,
    showThermalEllipsoids: v.showThermalEllipsoids,
    ellipsoidProbability: v.ellipsoidProbability,
  })
}

export default function Moleculer({ docId }: { docId: string }) {
  const t = useT()
  const tr = (key: string, vars: Record<string, string | number> = {}) =>
    Object.entries(vars).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), t(key))

  const STYLE_LABELS: Record<StyleKey, string> = {
    ballstick: t('moleculer.style.ballstick'),
    sphere: t('moleculer.style.spacefill'),
    stick: t('moleculer.style.stick'),
    line: t('moleculer.style.line'),
    cartoon: t('moleculer.style.cartoon'),
    ribbon: t('moleculer.style.ribbon'),
  }

  const RENDER_STYLE_LABELS: Record<RenderStyleKey, string> = {
    standard: t('moleculer.renderStyle.standard'),
    outline: t('moleculer.renderStyle.outline'),
  }

  const MEASURE_TITLE: Record<MeasureMode, string> = {
    select: t('moleculer.measure.select'),
    distance: t('moleculer.measure.bondLength'),
    angle: t('moleculer.measure.bondAngle'),
    dihedral: t('moleculer.measure.dihedral'),
    addH: t('moleculer.measure.addH'),
    deleteAtom: t('moleculer.measure.deleteAtom'),
    fragment: t('moleculer.measure.fragment'),
  }

  const hostRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<any>(null)
  // Dedicated transparent 3Dmol viewer for the bottom-left coordinate compass:
  // real 3D cylinder+cone arrows (lit + depth-buffered), not a 2D SVG triad.
  const compassHostRef = useRef<HTMLDivElement>(null)
  const axesViewerRef = useRef<any>(null)
  const savedCamRef = useRef<number[] | undefined>(undefined)
  const fileRef = useRef<HTMLInputElement>(null)
  const modelRef = useRef<any>(null)
  const savedModel = useRef<{ text: string; format: string; bonds?: ExplicitBond[] }>({ text: DEFAULT_MOL, format: DEFAULT_MOL_FORMAT })
  // Explicit bonds use 1-based positions into the source atom list. Structural
  // edits remove/append atoms in modelRef.current.atoms, so capture the old
  // serial-at-position map before the edit and resolve every surviving bond to
  // its new 1-based position afterwards. 3Dmol preserves `serial` on surviving
  // atoms across removeAtoms/addAtoms, so serial is the stable identity.
  const captureBondRemapper = () => {
    const oldAtoms: any[] = [...(modelRef.current?.atoms || [])]
    const oldBonds = savedModel.current.bonds
    return (): ExplicitBond[] | undefined => {
      if (!oldBonds?.length) return undefined
      const newAtoms: any[] = modelRef.current?.atoms || []
      const posBySerial = new Map<number, number>()
      newAtoms.forEach((a, idx) => {
        const s = a.serial as number
        if (!posBySerial.has(s)) posBySerial.set(s, idx + 1)
      })
      const out: ExplicitBond[] = []
      for (const db of oldBonds) {
        const ni = posBySerial.get(oldAtoms[db.i - 1]?.serial as number)
        const nj = posBySerial.get(oldAtoms[db.j - 1]?.serial as number)
        if (ni != null && nj != null) {
          out.push({ i: ni, j: nj, ...(db.order != null ? { order: db.order } : {}) })
        }
      }
      return out.length ? out : undefined
    }
  }
  const atomsRef = useRef<any[]>([])
  const $3dmolRef = useRef<any>(null)
  // Fixed anchor point for clickWorldPoint — saved at model load time so it
  // never changes as fragments are added (preventing coordinate drift).
  const originAnchorRef = useRef<V3>([0, 0, 0])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [ui, setUi] = useState<ViewState>({
    style: 'ballstick',
    atomScale: 0.3,
    bondRadius: 0.12,
    colorScheme: 'cpk',
    uniformColor: '#4f8cf7',
    showUnitCell: true,
    showAxes: true,
    axesScale: DEFAULT_AXES_SCALE,
    spin: false,
    spinSpeed: 1,
    bgColor: defaultSceneBg(),
    showAtoms: true,
    showBonds: true,
    showPolyhedra: false,
    showBoundaryAtoms: true,
    showAtomLabels: false,
    showAtomIndices: false,
    cellLineWidth: 2,
    bondVis: {},
    polyVis: {},
    atomOverrides: {},
    surface: 'none',
    surfaceOpacity: 0.6,
    renderStyle: 'standard',
    outlineColor: '#000000',
    outlineWidth: 0.1,
    boundary: [...DEFAULT_BOUNDARY] as BoundaryRange,
    cutoffPlanes: [],
    showThermalEllipsoids: false,
    ellipsoidProbability: 0.5,
  })
  const viewRef = useRef<ViewState>(ui)
  const setView = (patch: Partial<ViewState>) => {
    viewRef.current = { ...viewRef.current, ...patch }
    setUi((v) => ({ ...v, ...patch }))
  }

  // Theme-aware 3D scene background: when the app theme changes, re-colour the
  // 3Dmol canvas. We only auto-update built-in auto values (#ffffff / #1a1c22 /
  // transparent); a user-picked custom colour is always preserved. This also
  // fixes the first-paint race where the viewer was created before the theme
  // attribute effect ran.
  const theme = useProjectStore((s) => s.theme)
  useEffect(() => {
    const v = viewerRef.current
    if (!v) return
    const cur = (viewRef.current?.bgColor ?? '').toLowerCase()
    if (!isAutoBgColor(cur)) return
    const next = defaultSceneBg()
    setView({ bgColor: next })
    applySceneBackground(v, next)
    v.render()
    // Rebuild the compass with theme-matched arrow/label/origin colours.
    if (viewRef.current?.showAxes) rebuildAxes3D()
  }, [theme])

  const [info, setInfo] = useState<{ formula: string; atoms: number; format: string }>({
    formula: '—',
    atoms: 0,
    format: 'pdb',
  })
  const [measureMode, setMeasureMode] = useState<MeasureMode>('select')
  const [measurements, setMeasurements] = useState<Measurement[]>([])
  const [pendingCount, setPendingCount] = useState(0)
  const [activeAtom, setActiveAtom] = useState<number | null>(null)
  // Properties shows the attributes of whichever single atom is selected.
  const syncActiveAtom = () => {
    const sel = selectedRef.current
    setActiveAtom(sel.size === 1 ? [...sel][0] : null)
  }
  const [symResult, setSymResult] = useState<import('../../lib/pointGroup').SymmetryResult | null>(null)
  const [siteInfo, setSiteInfo] = useState<Map<number, AtomSiteInfo> | null>(null)
  const [anisoCount, setAnisoCount] = useState(0)
  // Relative zoom readout for the bottom status bar. 3Dmol has no absolute zoom
  // percentage, so we track a factor where 100% == the fitted view (zoomTo).
  // Clamp the ACTUAL zoom before calling v.zoom(), so buttons / wheel / pinch
  // stop at 5%–2000% in sync with the readout instead of zooming past the limit.
  const MIN_MOL_ZOOM = 0.05
  const MAX_MOL_ZOOM = 20
  const [molZoom, setMolZoom] = useState(1)
  const molZoomRef = useRef(1)
  const setMolZoomValue = (z: number) => {
    const next = Math.max(MIN_MOL_ZOOM, Math.min(MAX_MOL_ZOOM, z))
    molZoomRef.current = next
    setMolZoom(next)
  }
  const molZoomBy = (factor: number) => {
    const v = viewerRef.current
    if (!v || !Number.isFinite(factor) || factor <= 0) return
    const cur = molZoomRef.current
    const next = Math.max(MIN_MOL_ZOOM, Math.min(MAX_MOL_ZOOM, cur * factor))
    const applied = next / cur
    if (Math.abs(applied - 1) < 1e-9) return
    molZoomRef.current = next
    v.zoom(applied)
    setMolZoom(next)
  }
  const molFit = () => {
    const v = viewerRef.current
    if (!v) return
    v.zoomTo()
    v.render()
    setMolZoomValue(1)
  }
  const [atomsList, setAtomsList] = useState<Array<{ serial: number; elem: string }>>([])
  const [atomGroups, setAtomGroups] = useState<Array<{ elem: string; fx: number; fy: number; fz: number; count: number; serials: number[]; representative: { x: number; y: number; z: number } }>>([])
  const [bondsList, setBondsList] = useState<Array<{ i: number; j: number; order: number; ei: string; ej: string }>>([])
  const bondsListRef = useRef<Array<{ i: number; j: number; order: number; ei: string; ej: string }>>([])
  const [polyCenters, setPolyCenters] = useState<Array<{ serial: number; elem: string; cn: number }>>([])
  // Track original atom serials (pre-unit-cell-expansion) so the boundary-atom
  // toggle can distinguish between asymmetry-unit atoms and their copies by
  // serial number — 3Dmol's model.atoms ordering does not match serial order.
  const origSerialsRef = useRef(new Set<number>())
  // serial → group label ("Cu0", "Fe1", ...) built in computeInfo from atomGroups
  const serialLabelRef = useRef(new Map<number, string>())
  // User-facing atom labels based on 3Dmol's internal serial (Cu0, Cu1 …),
  // shared by the Outliner, Properties, Bonds, Polyhedra and on-screen labels.
  const displayLabelRef = useRef(new Map<number, string>())
  // serial → group index, built ONCE in computeInfo so both the 3D labels and
  // the Outliner atom list use the exact same grouping (1:1 correspondence).
  const serialGiRef = useRef(new Map<number, number>())
  // Cell parameters for the loaded crystal, set by loadModel when we expand a
  // CIF ourselves via buildCrystal(). Mirrors the role of 3Dmol's unreliable
  // getCrystData()/modelData.cryst: preferred by computeInfo for grouping.
  const cellRef = useRef<CellParams | null>(null)
  // Re-serialize the live 3Dmol model after a structural edit (add-H, delete
  // atom, element change, fragment tools). Periodic structures must stay
  // periodic: write P1 CIF with the preserved unit cell instead of collapsing
  // to XYZ (which used to drop the lattice on reload). Non-periodic structures
  // follow the .mlcl convention and use XYZ.
  const serializeEditedModel = (comment: string, bonds?: ExplicitBond[]) => {
    const allAtoms: any[] = modelRef.current?.atoms || []
    const uc = cellRef.current
      ?? (modelRef.current as any)?.getCrystData?.()
      ?? (modelRef.current as any)?.modelData?.cryst
      ?? cellOfText(savedModel.current.text, savedModel.current.format)
      ?? null
    const cell: CellParams | null = uc ? (() => {
      const c: CellParams = {
        a: Number(uc.a), b: Number(uc.b), c: Number(uc.c),
        alpha: Number(uc.alpha ?? 90), beta: Number(uc.beta ?? 90), gamma: Number(uc.gamma ?? 90),
      }
      return isValidCell(c) ? c : null
    })() : null
    if (cell) {
      const atoms: [string, number, number, number][] = allAtoms.map((a: any) => [
        String(a.elem || 'X'), Number(a.x) || 0, Number(a.y) || 0, Number(a.z) || 0,
      ])
      return { text: writeCif(atoms, cell), format: 'cif', bonds }
    }
    const xyzBody = allAtoms
      .map((x: any) => `${(x.elem || 'X').padEnd(2)} ${x.x.toFixed(4)} ${x.y.toFixed(4)} ${x.z.toFixed(4)}`)
      .join('\n')
    return { text: `${allAtoms.length}\n${comment}\n${xyzBody}`, format: 'xyz', bonds }
  }
  const polyCentersRef = useRef<Array<{ serial: number; elem: string; cn: number }>>([])
  // True (periodic-aware) coordination numbers + neighbour positions, computed
  // once per structure in computeInfo and shared by the Outliner CN labels and
  // drawPolyhedra().
  const coordRef = useRef<PeriodicCoordination | null>(null)
  interface BondRule { id: number; a: string; b: string; min: number; max: number; order: number; enabled: boolean }
  const DEFAULT_RULES: BondRule[] = [
    { id: 1, a: 'C', b: 'C', min: 0.5, max: 2.0, order: 1, enabled: true },
    { id: 2, a: 'C', b: 'H', min: 0.5, max: 1.5, order: 1, enabled: true },
    { id: 3, a: 'C', b: 'O', min: 0.5, max: 1.8, order: 1, enabled: true },
    { id: 4, a: 'C', b: 'N', min: 0.5, max: 1.8, order: 1, enabled: true },
    { id: 5, a: 'N', b: 'H', min: 0.5, max: 1.5, order: 1, enabled: true },
    { id: 6, a: 'O', b: 'H', min: 0.5, max: 1.5, order: 1, enabled: true },
    { id: 7, a: 'C', b: 'S', min: 0.5, max: 2.0, order: 1, enabled: true },
    { id: 8, a: 'N', b: 'N', min: 0.5, max: 1.8, order: 1, enabled: true },
    { id: 9, a: 'O', b: 'O', min: 0.5, max: 1.8, order: 1, enabled: true },
    // Metal–metal bonds for crystal structures (CIF / XYZ with no explicit bonds).
    // Ranges cover nearest-neighbour distances in common FCC/BCC/HCP lattices
    // (e.g. Cu 2.56 Å, Fe 2.48 Å, Ni 2.49 Å, Pt 2.77 Å, Au 2.88 Å, Al 2.86 Å).
    // Canonical IUPAC case for display; autoBond matches case-insensitively.
    { id: 20, a: 'Cu', b: 'Cu', min: 2.0, max: 3.2, order: 1, enabled: true },
    { id: 21, a: 'Fe', b: 'Fe', min: 2.0, max: 3.2, order: 1, enabled: true },
    { id: 22, a: 'Ni', b: 'Ni', min: 2.0, max: 3.2, order: 1, enabled: true },
    { id: 23, a: 'Pt', b: 'Pt', min: 2.0, max: 3.5, order: 1, enabled: true },
    { id: 24, a: 'Au', b: 'Au', min: 2.0, max: 3.5, order: 1, enabled: true },
    { id: 25, a: 'Ag', b: 'Ag', min: 2.0, max: 3.5, order: 1, enabled: true },
    { id: 26, a: 'Al', b: 'Al', min: 2.0, max: 3.5, order: 1, enabled: true },
    { id: 27, a: 'Zn', b: 'Zn', min: 2.0, max: 3.5, order: 1, enabled: true },
    { id: 28, a: 'Ti', b: 'Ti', min: 2.0, max: 3.5, order: 1, enabled: true },
    { id: 29, a: 'Co', b: 'Co', min: 2.0, max: 3.2, order: 1, enabled: true },
    { id: 30, a: 'Pd', b: 'Pd', min: 2.0, max: 3.5, order: 1, enabled: true },
    { id: 31, a: 'W', b: 'W', min: 2.0, max: 3.5, order: 1, enabled: true },
    { id: 32, a: 'Mo', b: 'Mo', min: 2.0, max: 3.5, order: 1, enabled: true },
    { id: 33, a: 'Mg', b: 'Mg', min: 2.0, max: 4.0, order: 1, enabled: true },
  ]
  let nextRuleId = 34
  const [bondRules, setBondRules] = useState<BondRule[]>(DEFAULT_RULES)
  const bondRulesRef = useRef<BondRule[]>(DEFAULT_RULES)
  const [selectedRuleId, setSelectedRuleId] = useState<number | null>(null)
  const [bondModalOpen, setBondModalOpen] = useState(false)
  // Status-bar Settings popover (display/style/surface/density settings moved
  // out of the right Properties panel, matching Sketcher's Settings button).
  const [molSettingsOpen, setMolSettingsOpen] = useState(false)
  const [extraInfoOpen, setExtraInfoOpen] = useState(false)
  const [settingsMaxH, setSettingsMaxH] = useState(600)
  const settingsBtnRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!molSettingsOpen || !settingsBtnRef.current) return
    const r = settingsBtnRef.current.getBoundingClientRect()
    const container =
      (settingsBtnRef.current.closest('.viewer-main') as HTMLElement | null) ??
      (settingsBtnRef.current.closest('.viewer-frame') as HTMLElement | null)
    const boundary = Math.max(container ? container.getBoundingClientRect().top : 0, 0)
    setSettingsMaxH(Math.max(220, Math.min(r.top - boundary - 14, 680)))
  }, [molSettingsOpen])
  // Non-modal dismissal: close on any outside mousedown WITHOUT swallowing the
  // event, so a single click on the viewport / Outliner both dismisses Settings
  // and performs its normal action (no modal backdrop blocking interaction).
  useEffect(() => {
    if (!molSettingsOpen) return
    const onDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null
      const wrap = settingsBtnRef.current?.closest('.mol-settings-wrap')
      if (target && wrap?.contains(target)) return
      setMolSettingsOpen(false)
    }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [molSettingsOpen])
  type ArmedFrag = { kind: 'element'; tpl: FragTemplate } | { kind: 'ring'; value: string }
  const [armedFragment, setArmedFragment] = useState<ArmedFrag | null>(null)
  const [fragMenu, setFragMenu] = useState<'ring' | null>(null)
  const fragGroupRef = useRef<HTMLDivElement>(null)
  const [elementModalOpen, setElementModalOpen] = useState(false)
  // Top-toolbar popovers for crystal controls (Unit cell & transform / Boundary).
  const [cellMenuOpen, setCellMenuOpen] = useState(false)
  const [boundaryOpen, setBoundaryOpen] = useState(false)
  const cellBtnRef = useRef<HTMLButtonElement>(null)
  const boundaryBtnRef = useRef<HTMLButtonElement>(null)
  // VESTA-style Orientation dialog state.
  const [orientationOpen, setOrientationOpen] = useState(false)
  const [orientationMode, setOrientationMode] = useState<OrientationMode>('uvw')
  const [orientProj, setOrientProj] = useState<[string, string, string]>(['0', '0', '-1'])
  const [orientUp, setOrientUp] = useState<[string, string, string]>(['0', '1', '0'])
  const [orientCam, setOrientCam] = useState<Q4 | null>(null)
  const [orientAutoUp, setOrientAutoUp] = useState(false)
  const [orientError, setOrientError] = useState('')
  const openOrientationRef = useRef<(() => void) | null>(null)
  // Cmd/Ctrl+B (Bonding), Cmd/Ctrl+Shift+B (Boundary), and
  // Cmd/Ctrl+Shift+O (Orientation) must fire from ANY focus — Console prompt,
  // source editor, rich-text canvas, IME — and beat capture-phase handlers in
  // other modules. Register on window in the CAPTURE phase and match ev.code
  // as well as ev.key (IME can report 'Process').
  useEffect(() => {
    const onModuleShortcut = (ev: KeyboardEvent) => {
      if (!(ev.metaKey || ev.ctrlKey) || ev.altKey) return
      const key = ev.code !== 'Process' ? ev.code : `Key${ev.key.toUpperCase()}`
      if (key === 'KeyB' || ev.key.toLowerCase() === 'b') {
        ev.preventDefault()
        ev.stopImmediatePropagation()
        if (ev.shiftKey) {
          setBoundaryOpen((o) => !o)
          setCellMenuOpen(false)
        } else {
          setBondModalOpen(true)
        }
      } else if (ev.shiftKey && (key === 'KeyO' || ev.key.toLowerCase() === 'o')) {
        ev.preventDefault()
        ev.stopImmediatePropagation()
        window.dispatchEvent(new CustomEvent('moleculer:open-orientation'))
      }
    }
    window.addEventListener('keydown', onModuleShortcut, true)
    return () => window.removeEventListener('keydown', onModuleShortcut, true)
  }, [])
  useEffect(() => {
    const onOpenOrientation = () => openOrientationRef.current?.()
    window.addEventListener('moleculer:open-orientation', onOpenOrientation)
    return () => window.removeEventListener('moleculer:open-orientation', onOpenOrientation)
  }, [])
  const [selectedRing, setSelectedRing] = useState<string | null>(null)
  const [sourceText, setSourceText] = useState('')
  // Extra-info source editor: which format to parse the edited text as.
  // null = follow the currently loaded model's format; an explicit choice overrides it.
  const [srcFormat, setSrcFormat] = useState<string | null>(null)
  // Structured unit-cell inputs shown above the raw source editor when the
  // loaded format actually carries a cell (CIF / POSCAR). Editing these only
  // replaces the 6 cell fields in the source; everything else stays verbatim.
  const [cellInputs, setCellInputs] = useState<CellParams | null>(null)
  const [sourceError, setSourceError] = useState('')
  const [boundaryDraft, setBoundaryDraft] = useState<BoundaryRange>([...DEFAULT_BOUNDARY] as BoundaryRange)
  const [cutoffDraft, setCutoffDraft] = useState<CutoffPlane[]>([])
  const [cutoffSelected, setCutoffSelected] = useState<number | null>(null)
  const [boundaryError, setBoundaryError] = useState('')
  const [matrixDraft, setMatrixDraft] = useState<Matrix3>([[1, 0, 0], [0, 1, 0], [0, 0, 1]])
  useEffect(() => { setBoundaryDraft(ui.boundary) }, [ui.boundary])
  useEffect(() => { setCutoffDraft(ui.cutoffPlanes ?? []) }, [ui.cutoffPlanes])
  useEffect(() => { setCutoffSelected(null) }, [docId])
  // Live cursor coordinate readout. The coordinate system is ALWAYS
  // right-handed (Cartesian X/Y/Z for non-periodic structures, right-handed
  // cell basis a/b/c for periodic ones); the 3D compass below visualises it.
  const [cursorXYZ, setCursorXYZ] = useState<V3 | null>(null)
  const consoleLog = useConsoleStore((s) => s.log)

  // Export dialog state
  type ExportMode = 'fullwindow' | 'specified' | 'molecule'
  const [exportModalOpen, setExportModalOpen] = useState(false)
  const [exportMode, setExportMode] = useState<ExportMode>('fullwindow')
  const [exportWidth, setExportWidth] = useState(800)
  const [exportHeight, setExportHeight] = useState(600)
  // Single source of truth for transparency: the top toolbar button and the
  // Display ▸ Transparent background checkbox both drive ui.bgColor.
  const transparentExport = ui.bgColor === 'transparent'
  // Molecule-Only padding percentage (total, split evenly across all four
  // sides). Adjustable in the export dialog. Default 14 % gives enough room
  // for the visual sphere radius around edge atoms so nothing is clipped.
  const [moleculeMargin, setMoleculeMargin] = useState(0)

  // Structural-format export (PDB / CIF / XYZ / …) via the Python sidecar.
  // `.mlcl` is the odd one out: it serialises the whole ChemThisTry scene
  // (structure + view state + measurements) instead of a bare structure, but
  // it is listed here so scene / structure export share one entry point.
  const STRUCT_FORMATS = [
    { value: 'mlcl', label: 'ChemThisTry scene (.mlcl)', ext: 'mlcl' },
    { value: 'pdb', label: 'PDB (.pdb)', ext: 'pdb' },
    { value: 'cif', label: 'CIF (.cif)', ext: 'cif' },
    { value: 'xyz', label: 'XYZ (.xyz)', ext: 'xyz' },
    { value: 'extxyz', label: 'Extended XYZ (.xyz)', ext: 'xyz' },
    { value: 'vasp', label: 'POSCAR / VASP', ext: 'vasp' },
    { value: 'gen', label: 'GEN / DFTB+ (.gen)', ext: 'gen' },
    { value: 'cfg', label: 'CFG / LAMMPS (.cfg)', ext: 'cfg' },
    // Custom structure formats registered by plugins
    ...Array.from(exportFormatRegistry.values())
      .filter((e) => e.kind === 'structure')
      .map((e) => ({ value: e.id, label: e.label, ext: e.extensions[0] ?? e.id })),
  ]
  const [exportStructOpen, setExportStructOpen] = useState(false)
  const [exportFmt, setExportFmt] = useState<string>('pdb')

  // Refs mirroring measure/selection state for the once-registered handlers.
  const modeRef = useRef<MeasureMode>('select')
  const armedRef = useRef<ArmedFrag | null>(null)
  const pendingRef = useRef<AtomPick[]>([])
  const selectedRef = useRef<Set<number>>(new Set())
  const selectedBondsRef = useRef<Set<string>>(new Set())   // "i-j" keys
  const measurementsRef = useRef<Measurement[]>([])
  const idRef = useRef(1)
  const bgFallbackRef = useRef<string>(defaultSceneBg())
  // 3Dmol's setBackgroundColor(hex, a) also sets scene.fog.color = hex.
  // Passing 0x000000 for a transparent canvas therefore turns the fog black and
  // darkens the whole model. Keep the fog colour aligned with the visible
  // fallback background while clearing the framebuffer with alpha 0, and keep
  // config.backgroundAlpha in sync so resize() does not restore opacity.
  const applySceneBackground = (v: any, c: string) => {
    if (!v) return
    const bg = c === 'transparent' ? (bgFallbackRef.current || defaultSceneBg()) : c
    const alpha = c === 'transparent' ? 0 : 1
    try {
      v.setBackgroundColor(bg, alpha)
      if (v.config) v.config.backgroundAlpha = alpha
    } catch { /* noop */ }
  }

  // ---- Trajectory (multi-frame) state ----------------------------------
  // count: total frames in the loaded trajectory (1 = single structure)
  // current: active frame index; playing: animation running; speed: animate step rate
  const [traj, setTraj] = useState<{ count: number; current: number; playing: boolean; speed: number; loop: boolean }>({
    count: 1, current: 0, playing: false, speed: 1, loop: false,
  })
  // Mirror of `traj` for use inside interval/timeout callbacks, where the
  // closure would otherwise read a stale render's state.
  const trajRef = useRef(traj)
  useEffect(() => { trajRef.current = traj }, [traj])
  // Self-driven playback timer (setTimeout handle; null when paused). We drive
  // playback ourselves instead of 3Dmol's animate() so the frame indicator and
  // custom cylinder bonds stay in sync and the speed control actually changes
  // the cadence (animate() ignores interval/duration).
  const trajTimerRef = useRef<number | null>(null)
  // Frame requested by a restored view (from the persisted MoleculeView),
  // applied once the multi-frame model has finished loading.
  const pendingFrameRef = useRef<number | null>(null)
  useEffect(() => () => {
    if (trajTimerRef.current != null) {
      clearTimeout(trajTimerRef.current)
      clearInterval(trajTimerRef.current)
      trajTimerRef.current = null
    }
  }, [])
  // ---- Charge-density (volumetric) state -------------------------------
  // volParams drives the isosurface appearance; volDataRef holds the raw data
  // (and 3Dmol format) so rebuildScene can re-add it after removeAllShapes().
  const [volParams, setVolParams] = useState<{
    isoval: number; color: string; opacity: number; negIso: boolean; negColor: string
  }>({ isoval: 0.01, color: '#2f7ed8', opacity: 0.85, negIso: true, negColor: '#d62728' })
  const [hasVolume, setHasVolume] = useState(false)
  const volDataRef = useRef<{ data: any; format: string } | null>(null)
  const activeCellRef = useRef<CellParams | null>(null)
  const volShapeRef = useRef<any>(null)
  const volFileRef = useRef<HTMLInputElement | null>(null)
  // Molecular surface (SAS/SES/VDW) is a GLShape cleared by removeAllShapes(),
  // so it must be re-added on every rebuild (same register-then-rebuild
  // pattern as the charge-density isosurface / cartoon / ribbon).
  const surfaceShapeRef = useRef<any>(null)

  const { requestExport, notify, modal } = useCanvasExport()

  // ---- Scene helpers ----------------------------------------------------
  // Draw VESTA-style outline-only highlights: thin contour rings around
  // selected/pending atoms and thin contour rails alongside selected bonds.
  // Nothing tints or covers the atom sphere or the two-tone bond cylinders, so
  // the original element colour, sphere size and bond order remain readable.
  const drawSelectionOverlay = (v: any) => {
    if (!v) return
    const model: any = modelRef.current
    if (!model?.atoms) return
    const bySerial = new Map<number, any>()
    for (const a of model.atoms) bySerial.set(a.serial as number, a)
    const s = viewRef.current
    const gm = typeof v.getModel === 'function' ? v.getModel() : null

    const addHull = (mesh: { vertexArr: Vec3[]; faceArr: number[] } | null) => {
      if (!mesh) return
      try {
        const shape = v.addShape({ color: SELECTION_OUTLINE, opacity: 0.001, side: FRONT_SIDE })
        shape.__cttOutline = true
        shape.addCustom(mesh)
      } catch (e) {
        console.warn('[Moleculer] selection outline failed', e)
      }
    }

    const atomHulls = (serials: number[]) => {
      for (const serial of serials) {
        const a = bySerial.get(serial)
        if (!a || a.style?.sphere?.hidden) continue
        let radius = 0.6 * (s?.atomScale ?? 1)
        try {
          if (gm && typeof gm.getRadiusFromStyle === 'function' && a.style?.sphere) {
            const rr = gm.getRadiusFromStyle(a, a.style.sphere)
            if (Number.isFinite(rr) && rr > 0) radius = rr
          }
        } catch { /* use fallback radius */ }
        const c: Vec3 = { x: a.x as number, y: a.y as number, z: a.z as number }
        // Near-invisible proxy sphere: 3Dmol's outline pass draws only a crisp
        // rim around its silhouette, leaving the real CPK sphere visible.
        addHull(outlineSphereMesh(c, radius))
      }
    }

    atomHulls([...selectedRef.current])
    const pend = pendingRef.current.map((a) => a.serial).filter((x) => !selectedRef.current.has(x))
    if (pend.length) atomHulls(pend)

    // Selected bond outlines: one outline proxy cylinder per bond line, so the
    // silhouette shows a single tight rim on each side (not 4 rails).
    const selBonds = selectedBondsRef.current
    if (selBonds.size && s?.showBonds !== false) {
      const r = s.style === 'line' ? 0.045 : s.bondRadius
      const hullR = r
      const off = r * 2.4
      for (const key of selBonds) {
        const [ia, ib] = key.split('-').map(Number)
        const a1 = bySerial.get(ia)
        const a2 = bySerial.get(ib)
        if (!a1 || !a2) continue
        const p1: Vec3 = { x: a1.x as number, y: a1.y as number, z: a1.z as number }
        const p2: Vec3 = { x: a2.x as number, y: a2.y as number, z: a2.z as number }
        const dir = { x: p2.x - p1.x, y: p2.y - p1.y, z: p2.z - p1.z }
        const len = Math.hypot(dir.x, dir.y, dir.z)
        if (len < 1e-6) continue
        const d = { x: dir.x / len, y: dir.y / len, z: dir.z / len }
        let perp = { x: d.y, y: -d.x, z: 0 }
        if (Math.hypot(perp.x, perp.y, perp.z) < 1e-6) perp = { x: 0, y: -d.z, z: d.y }
        const pl = Math.hypot(perp.x, perp.y, perp.z) || 1
        const u = { x: perp.x / pl, y: perp.y / pl, z: perp.z / pl }
        const bd = bondsListRef.current.find((b) => `${Math.min(b.i, b.j)}-${Math.max(b.i, b.j)}` === key)
        const order = Math.max(1, Math.min(3, bd?.order || 1))
        for (let k = 0; k < order; k++) {
          const shift = (k - (order - 1) / 2) * off
          const q1: Vec3 = { x: p1.x + u.x * shift, y: p1.y + u.y * shift, z: p1.z + u.z * shift }
          const q2: Vec3 = { x: p2.x + u.x * shift, y: p2.y + u.y * shift, z: p2.z + u.z * shift }
          addHull(outlineCylinderMesh(q1, q2, hullR))
        }
      }
    }
  }

  // Refresh only the outline shapes (used by Outliner clicks and mode changes
  // that call applyAllStyles without a full rebuildScene).
  const refreshSelectionOutline = (v: any) => {
    if (!v) return
    for (const lbl of [...(v.labels || [])]) {
      if (lbl?.__cttOutline) { try { v.removeLabel(lbl) } catch { /* ignore */ } }
    }
    const shapes: any[] = v.shapes || []
    for (let i = shapes.length - 1; i >= 0; i--) {
      if (!shapes[i]?.__cttOutline) continue
      try { shapes[i].removegl?.(v.modelGroup) } catch { /* ignore */ }
      shapes.splice(i, 1)
    }
    for (let i = 0; i < shapes.length; i++) if (shapes[i]) shapes[i].shapePosition = i
    drawSelectionOverlay(v)
  }

  // Safely re-render, catching any 3Dmol exception and scheduling a deferred
  // frame as a belt-and-braces refresh after a model mutation. A thrown
  // exception inside render() would otherwise silently freeze the canvas
  // (outliner/console keep updating, but nothing is redrawn).
  const safeRender = (v: any, label: string) => {
    if (!v) return
    try { v.render() } catch (e) { console.error(`[Moleculer] render failed (${label})`, e) }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        try { v.render() } catch (e) { console.error(`[Moleculer] deferred render failed (${label})`, e) }
      })
    }
  }

  // Apply base style + per-atom overrides + selection highlights.
  // Per-atom colour is set *explicitly* (CPK / uniform / override) so that
  // changing an atom's element recolours its sphere on the very next render.
  // Iterating every atom also forces 3Dmol to discard its cached GL object,
  // guaranteeing a full scene rebuild after structural edits (new rings,
  // added H, changed elements, …).
  //
  // IMPORTANT: 3Dmol's drawAtomSphere reads sphere colour/visibility from
  // atom.style.sphere (NOT from the top-level style). A top-level { color }
  // is silently ignored for spheres, and setStyle's Object.assign of a bare
  // scalar string would also mangle the value — so colour, colorscheme and
  // hidden MUST all live *inside* the sphere object.
  const applyAllStyles = (v: any) => {
    if (!v) return
    const s = viewRef.current
    const base = buildStyleSpec(s)
    v.setStyle({}, base)
    // Cartoon/ribbon are coarse polymer traces rendered entirely by 3Dmol's
    // own style engine (colouring handled in buildStyleSpec). Skip the
    // per-atom colour loop so we don't paint overlapping atomic balls on top
    // of the trace. Selection highlights (applyHighlights) still run so chosen
    // residues remain visible.
    if (s.style === 'cartoon' || s.style === 'ribbon') {
      refreshSelectionOutline(v)
      safeRender(v, 'applyAllStyles')
      return
    }
    const matoms: any[] = modelRef.current?.atoms || []
    // Pre-compute stick/line hidden once (avoid recreating objects in loop)
    const hideBond = { hidden: true }
    const origSet = origSerialsRef.current
    // Stick and Line are bond-only representations: no atom spheres at all,
    // including boundary atoms shown by showBoundaryAtoms.
    const noAtomStyle = s.style === 'stick' || s.style === 'line'
    // ORTEP: hide the isotropic ball on sites that carry anisotropic U_ij/β_ij
    // so the thermal ellipsoid drawn in rebuildScene is the sole representation.
    const anisoLabels = new Set<string>()
    if (s.showThermalEllipsoids && savedModel.current.format === 'cif') {
      try {
        for (const site of parseCif(savedModel.current.text).sites) {
          if (site.aniso) anisoLabels.add(site.label)
        }
      } catch { /* ignore malformed CIF */ }
    }
    for (const a of matoms) {
      const serial = a.serial as number
      const ov = s.atomOverrides[serial]
      // CRITICAL: include stick:hidden + line:hidden in EVERY atom-level
      // style so that 3Dmol's built-in bond rendering is suppressed even for
      // this specific atom. Without this, setStyle({serial}, {sphere})
      // replaces atom.style and the global stick:hidden is lost → yellow lines.
      const sphere: any = { ...(base.sphere || {}), stick: hideBond, line: hideBond }
      if (ov?.color) sphere.color = ov.color
      else if (s.colorScheme === 'uniform') sphere.color = s.uniformColor
      else if (s.colorScheme === 'chain') sphere.colorscheme = 'chain'
      else sphere.color = cpkColor(a.elem)
      if (ov?.scale != null) sphere.scale = ov.scale
      // Visibility is a conjunction of every gate — never let one branch
      // `delete sphere.hidden` override an independent hide reason (e.g.
      // showBoundaryAtoms=true used to clear atomOverrides.visible=false on
      // boundary copies, so unchecking a periodic image atom in the Outliner
      // did not hide it in the 3D view).
      const isCopy = origSet.size > 0 && !origSet.has(serial)
      const siteLabel = serialLabelRef.current.get(serial)
      const hidden = noAtomStyle
        || s.showAtoms === false
        || ov?.visible === false
        || (isCopy && !s.showBoundaryAtoms)
        || (anisoLabels.size > 0 && !!siteLabel && anisoLabels.has(siteLabel))
      if (hidden) sphere.hidden = true
      else delete sphere.hidden
      v.setStyle({ serial }, { sphere, stick: hideBond, line: hideBond })
    }
    refreshSelectionOutline(v)
    safeRender(v, 'applyAllStyles')
  }

  // Coordination polyhedra: for each central atom, build the convex hull of
  // its bonded neighbours and render it as a translucent faceted GLShape
  // (VESTA-style), with thin darker edges to delineate the facets. Rebuilt on
  // every scene rebuild because removeAllShapes() clears GLShapes.
  const drawPolyhedra = (v: any) => {
    try {
      const atoms = atomsRef.current
      if (!atoms.length) return
      const s = viewRef.current
      const orig = origSerialsRef.current
      const hideBoundary = s.showBoundaryAtoms === false && orig.size > 0
      const coord = coordRef.current
      // Coordination polyhedra are structural objects: they follow the model's
      // connectivity and Show boundary atoms, NOT atom/bond display toggles or
      // per-atom visibility. Only showPolyhedra and polyVis gate them.
      const isShown = (x: any) =>
        Boolean(x) && (!hideBoundary || orig.has(x.serial as number))
      for (const a of atoms) {
        if (!isShown(a)) continue
        if (s.polyVis?.[a.serial as number] === false) continue
        const elem = (a.elem || '').toUpperCase()
        const isCentral = isPolyCenterMetal(a.elem || '') || (a.bonds && a.bonds.length >= 4)
        if (!isCentral) continue
        // For crystals use the true periodic coordination sphere; for finite
        // molecules fall back to the model's explicit bonds among shown atoms.
        const periodicNbs = coord?.neighborsBySerial.get(a.serial as number)
        const neigh: Array<[number, number, number]> = periodicNbs
          ? periodicNbs
          : (a.bonds || [])
              .map((bi: number) => atoms[bi])
              .filter(isShown)
              .map((b: any) => [b.x as number, b.y as number, b.z as number] as [number, number, number])
        if (neigh.length < 3) continue
        const mesh = convexHullMesh(neigh)
        if (mesh.faceArr.length === 0) continue
        const base = atomColorOf(s, a.serial as number, elem)
        const faceCol = blendHex(base, '#ffffff', 0.28)
        const edgeCol = blendHex(base, '#000000', 0.35)
        const shape = v.addShape({ color: faceCol, opacity: 0.32, side: 2 })
        shape.__cttPolyhedron = true
        shape.addCustom({ vertexArr: mesh.vertexArr, faceArr: mesh.faceArr })
        for (const [i, j] of mesh.edges) {
          v.addCylinder({
            start: mesh.vertexArr[i],
            end: mesh.vertexArr[j],
            color: edgeCol,
            radius: 0.025,
          })
        }
      }
    } catch (e) {
      console.warn('[Moleculer] polyhedra draw failed', e)
    }
  }

  const drawMeasurement = (v: any, m: Measurement) => {
    const col = '#3b82f6'  // professional blue
    const accent = '#60a5fa'
    const r = 0.06
    const labelStyle = (pos: { x: number; y: number; z: number }) => ({
      position: pos,
      backgroundColor: 'rgba(20,30,50,0.85)',
      fontColor: '#e8edff',
      fontSize: 13,
      borderColor: accent,
      borderThickness: 1,
      padding: 2,
      alignment: 'center',
    } as any)
    const mid = (a: AtomPick, b: AtomPick) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 })
    const marker = (p: AtomPick) => {
      v.addSphere({ center: { x: p.x, y: p.y, z: p.z }, radius: 0.12, color: col })
    }
    if (m.type === 'distance') {
      const [a, b] = m.atoms
      marker(a); marker(b)
      v.addCylinder({ start: { x: a.x, y: a.y, z: a.z }, end: { x: b.x, y: b.y, z: b.z }, color: col, radius: r })
      v.addLabel(m.value.toFixed(3) + ' Å', labelStyle(mid(a, b)))
    } else if (m.type === 'angle') {
      const [a, b, c] = m.atoms
      marker(a); marker(b); marker(c)
      v.addArrow({ start: { x: a.x, y: a.y, z: a.z }, end: { x: b.x, y: b.y, z: b.z }, color: col, radius: r })
      v.addArrow({ start: { x: c.x, y: c.y, z: c.z }, end: { x: b.x, y: b.y, z: b.z }, color: col, radius: r })
      v.addLabel(m.value.toFixed(1) + '°', labelStyle({ x: b.x, y: b.y, z: b.z }))
    } else {
      const [a, b, c, d] = m.atoms
      marker(a); marker(b); marker(c); marker(d)
      v.addCylinder({ start: { x: a.x, y: a.y, z: a.z }, end: { x: b.x, y: b.y, z: b.z }, color: col, radius: r })
      v.addArrow({ start: { x: b.x, y: b.y, z: b.z }, end: { x: c.x, y: c.y, z: c.z }, color: col, radius: r })
      v.addCylinder({ start: { x: c.x, y: c.y, z: c.z }, end: { x: d.x, y: d.y, z: d.z }, color: col, radius: r, dashed: true })
      v.addLabel(m.value.toFixed(1) + '°', labelStyle(mid(b, c)))
    }
  }

  // Draw a single bond segment as two halves, each half coloured by its own
  // end atom — the standard chemistry two-tone bond (PyMOL / Jmol style).
  const addTwoToneCyl = (
    v: any,
    p1: { x: number; y: number; z: number },
    p2: { x: number; y: number; z: number },
    c1: string,
    c2: string,
    radius: number
  ) => {
    const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2, z: (p1.z + p2.z) / 2 }
    v.addCylinder({ start: p1, end: mid, color: c1, radius })
    v.addCylinder({ start: mid, end: p2, color: c2, radius })
  }

  // Draw bonds as cylinders so that individual bonds can be toggled visible
  // (3Dmol's built-in stick/line renders all bonds unconditionally). Each bond
  // is two-toned: the half attached to an atom takes that atom's display colour.
  const drawBonds = (v: any) => {
    const s = viewRef.current
    if (s.showBonds === false) return
    // Cartoon/ribbon render the polymer backbone themselves; drawing our own
    // cylinder bonds on top would clutter the trace.
    if (s.style === 'cartoon' || s.style === 'ribbon') return
    const model: any = modelRef.current
    const matoms: any[] = model?.atoms || []
    if (!matoms.length) return
    // Map serial -> atom. 3Dmol's `atom.serial` is the per-parser index: for
    // CIF it equals the 0-based array position; for PDB/MOL2 it follows the file
    // numbering (often 1-based, sometimes sparse). Looking up by serial (rather
    // than assuming serial === arrayIndex+1) makes bond drawing correct for
    // every format and avoids silently skipping bonds whose serial maps off-grid.
    const bySerial = new Map<number, any>()
    for (const a of matoms) bySerial.set(a.serial as number, a)
    const r = s.style === 'line' ? 0.045 : s.bondRadius
    for (const b of bondsListRef.current) {
      const key = b.i < b.j ? `${b.i}-${b.j}` : `${b.j}-${b.i}`
      if (s.bondVis[key] === false) continue
      const a1 = bySerial.get(b.i)
      const a2 = bySerial.get(b.j)
      if (!a1 || !a2) continue
      // Hide bonds that involve boundary (replicated) atoms when toggle is off
      if (!s.showBoundaryAtoms) {
        const orig = origSerialsRef.current
        if (orig.size > 0 && (!orig.has(b.i) || !orig.has(b.j))) continue
      }
      // Selected bonds keep their native two-tone colours and radius;
      // drawSelectionOverlay adds the outline rails after this pass.
      const c1 = atomColorOf(s, b.i, a1.elem)
      const c2 = atomColorOf(s, b.j, a2.elem)
      const br = r
      const p1 = { x: a1.x as number, y: a1.y as number, z: a1.z as number }
      const p2 = { x: a2.x as number, y: a2.y as number, z: a2.z as number }
      const order = b.order || 1
      if (order <= 1) {
        addTwoToneCyl(v, p1, p2, c1, c2, br)
        continue
      }
      // Multiple bonds: split each parallel line into two tone halves.
      const dir = { x: p2.x - p1.x, y: p2.y - p1.y, z: p2.z - p1.z }
      let perp = cross(dir, { x: 0, y: 0, z: 1 })
      if (Math.hypot(perp.x, perp.y, perp.z) < 1e-6) perp = cross(dir, { x: 0, y: 1, z: 0 })
      const plen = Math.hypot(perp.x, perp.y, perp.z) || 1
      perp = { x: perp.x / plen, y: perp.y / plen, z: perp.z / plen }
      const off = br * 2.4
      for (let k = 0; k < order; k++) {
        const shift = (k - (order - 1) / 2) * off
        const q1 = { x: p1.x + perp.x * shift, y: p1.y + perp.y * shift, z: p1.z + perp.z * shift }
        const q2 = { x: p2.x + perp.x * shift, y: p2.y + perp.y * shift, z: p2.z + perp.z * shift }
        addTwoToneCyl(v, q1, q2, c1, c2, br)
      }
    }
  }

  // ORTEP thermal ellipsoids: deform a unit-sphere mesh along the principal
  // axes of the Cartesian displacement tensor U_cart = M·U_frac·Mᵀ for every
  // site carrying _atom_site_aniso_U_ij / beta_ij. Rebuilt on every scene
  // rebuild because removeAllShapes() clears GLShapes.
  const drawThermalEllipsoids = (v: any) => {
    const s = viewRef.current
    const txt = savedModel.current.text
    if (!s.showThermalEllipsoids || savedModel.current.format !== 'cif' || !txt) {
      setAnisoCount(0)
      return
    }
    setAnisoCount(0)
    try {
      const cell = cellFromCif(txt)
      if (!cell) return
      const parsed = parseCif(txt)
      const anisoByLabel = new Map<string, AnisoU>()
      for (const site of parsed.sites) if (site.aniso) anisoByLabel.set(site.label, site.aniso)
      setAnisoCount(anisoByLabel.size)
      if (anisoByLabel.size === 0) return
      const ellCache = new Map<string, ReturnType<typeof ellipsoidAxes>>()
      const matoms: any[] = modelRef.current?.atoms || []
      const orig = origSerialsRef.current
      for (const a of matoms) {
        const serial = a.serial as number
        if (orig.size > 0 && !orig.has(serial) && !s.showBoundaryAtoms) continue
        if (s.atomOverrides[serial]?.visible === false) continue
        const label = serialLabelRef.current.get(serial)
        const aniso = label ? anisoByLabel.get(label) : undefined
        if (!aniso || !label) continue
        let ell = ellCache.get(label)
        if (ell === undefined) {
          ell = ellipsoidAxes(aniso, cell, s.ellipsoidProbability)
          if (ell) ellCache.set(label, ell)
        }
        if (!ell) continue
        const mesh = ellipsoidGeometry(ell, [a.x ?? 0, a.y ?? 0, a.z ?? 0], 12)
        try {
          const shape = v.addShape({ color: atomColorOf(s, serial, (a.elem as string) || 'X'), opacity: 0.82 })
          shape.addCustom({ vertexArr: mesh.vertexArr, faceArr: mesh.faceArr })
        } catch (e) {
          console.warn('[Moleculer] thermal ellipsoid draw failed', e)
        }
      }
    } catch (e) {
      console.warn('[Moleculer] thermal ellipsoids failed', e)
    }
  }

  const rebuildScene = (v: any = viewerRef.current) => {
    if (!v) return
    v.removeAllShapes()
    v.removeAllLabels()
    const s = viewRef.current
    const matAll: any[] = modelRef.current?.atoms || []
    // Labels read the SAME serial→display-label map as the Outliner
    // (displayLabelRef, built once in computeInfo), so each atom's on-screen
    // label and the list row it belongs to always match exactly.
    const orig = origSerialsRef.current
    // Render label canvases at devicePixelRatio so text stays razor-sharp on
    // HiDPI screens, then shrink the sprite quad by 1/dpr to keep the same
    // on-screen size. No filled background and depthTest enabled (inFront:
    // false) so labels read as crisp annotations with proper occlusion.
    const dpr = Math.max(1, Math.min(3, typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1))
    const bgForText = s.bgColor === 'transparent' ? bgFallbackRef.current : s.bgColor
    const labelFontColor = isLightBg(bgForText) ? '#111827' : '#f8fafc'
    for (const a of matAll) {
      const serial = a.serial as number
      // Two independent toggles: "Show atom labels" (element symbol, e.g. "Cu")
      // and "Show atom indices" (3Dmol internal serial, e.g. "0"). Both on
      // yields the exact same display label as the Outliner ("Cu0"). Hidden
      // atom spheres (Stick/Line) must NOT suppress labels: the label is offset
      // to the camera-facing surface before each render (renderer.render hook)
      // and depth-tested against other geometry.
      if (!s.showAtomLabels && !s.showAtomIndices) continue
      if (!orig.has(serial) && !s.showBoundaryAtoms) continue
      if (s.atomOverrides[serial]?.visible === false) continue
      const disp = displayLabelRef.current.get(serial) ?? `${elementSymbol((a.elem as string) || 'X')}${serial}`
      const m = disp.match(/^([A-Za-z]+)(\d+)$/)
      const elemPart = m ? m[1] : disp
      const idxPart = m ? m[2] : String(serial)
      const parts: string[] = []
      if (s.showAtomLabels) parts.push(elemPart)
      if (s.showAtomIndices) parts.push(idxPart)
      const lbl = parts.join('')
      if (!lbl) continue
      const sp = a.style?.sphere
      // getRadiusFromStyle lives on GLModel (not GLViewer). 3Dmol's sphere
      // imposter uses a 1.1× billboard slop, so clear its front surface by
      // 1.15×radius + epsilon; in Stick/Line (no sphere) clear the bond cylinder.
      const model = v.models?.[0] ?? modelRef.current
      const radius = sp && !sp.hidden && typeof model?.getRadiusFromStyle === 'function'
        ? model.getRadiusFromStyle(a, sp) : 0
      const label = v.addLabel(lbl, {
        position: { x: a.x, y: a.y, z: a.z },
        fontSize: Math.round(14 * dpr),
        fontColor: labelFontColor,
        fontOpacity: 1,
        showBackground: false,
        backgroundOpacity: 0,
        inFront: false,
        bold: true,
        alignment: 'center',
      })
      label.sprite.scale.set(1 / dpr, 1 / dpr, 1)
      label.sprite.material.depthWrite = false
      // Anchor for the per-render camera-facing offset (keeps depth-tested
      // labels visible on their own atom from any viewing angle).
      label.__cttLabelBase = { x: a.x, y: a.y, z: a.z }
      label.__cttLabelOffset = radius > 0 ? radius * 1.15 + 0.08 : 0.95
    }
    // Unit-cell box. We draw it ourselves (drawUnitCell) because our CIF path
    // feeds 3Dmol a plain XYZ document that carries no cell metadata, so the
    // native addUnitCell() would draw nothing. Prefer the cell we captured
    // from the CIF (cellRef); fall back to the model's own cell data for the
    // legacy path where buildCrystal() failed and 3Dmol parsed the CIF itself.
    if (s.showUnitCell) {
      let cellForBox: CellParams | null = cellRef.current
      if (!cellForBox) {
        const uc = (modelRef.current as any)?.getCrystData?.() ?? (modelRef.current as any)?.modelData?.cryst ?? null
        if (uc && uc.a > 0) {
          cellForBox = {
            a: uc.a ?? 0, b: uc.b ?? 0, c: uc.c ?? 0,
            alpha: uc.alpha ?? 90, beta: uc.beta ?? 90, gamma: uc.gamma ?? 90,
          }
        }
      }
      drawUnitCell(v, cellForBox, { linewidth: s.cellLineWidth ?? 2 })
    }
    // "Show coordinate axes" is rendered as a fixed-length triad pinned to the
    // bottom-left corner of the viewport (see the .mol-axes overlay). It is
    // screen-fixed, not world-anchored, so it always reads the same way.
    if (s.showPolyhedra) drawPolyhedra(v)
    drawThermalEllipsoids(v)
    for (const m of measurementsRef.current) drawMeasurement(v, m)
    if (s.showBonds !== false) drawBonds(v)
    drawSelectionOverlay(v)
    // Cartoon/ribbon are GLShapes that removeAllShapes() above wipes, so they
    // must be re-added on every rebuild — otherwise switching to a polymer style
    // leaves the canvas blank (the trace shape was cleared but never re-created).
    // Same register-then-rebuild pattern as the charge-density isosurface below.
    if (s.style === 'cartoon' || s.style === 'ribbon') v.setStyle({}, buildStyleSpec(s))
    // Charge-density isosurface is a GLShape, and removeAllShapes() above wipes
    // ALL shapes — so it must be re-added here on every rebuild (the same
    // register-then-rebuild pattern used by polyhedra / measurements). It is
    // added before safeRender so the volumetric render is included in this pass.
    renderVolume(v)
    // Molecular surface (SAS/SES/VDW) is also a GLShape cleared by
    // removeAllShapes() above, so re-add it on every rebuild the same way.
    renderSurface(v)
    safeRender(v, 'rebuildScene')
    // Restore persisted camera if available (deferred from applyMlclView).
    if (isValidCamera(savedCamRef.current)) {
      try { v.setView(savedCamRef.current) } catch {}
    }
    savedCamRef.current = undefined
  }

  const computeInfo = (v: any) => {
    if (!v) return
    const atoms = v.selectedAtoms({})
    atomsRef.current = atoms
    setAtomsList(atoms.map((a: any) => ({ serial: a.serial as number, elem: (a.elem as string) || 'X' })))
    // Use 3Dmol's own internal serial for every user-facing atom label
    // (Cu0, Cu1 …), consistent across Outliner, Properties, Bonds, Polyhedra
    // and on-screen labels.
    {
      const m = new Map<number, string>()
      for (const a of atoms) {
        m.set(a.serial as number, `${elementSymbol((a.elem as string) || 'X')}${a.serial}`)
      }
      displayLabelRef.current = m
    }
    // Visible atoms follow Show boundary atoms: periodic image copies are kept
    // in the model (and restored when re-enabled) but excluded from the
    // Outliner, bond list, polyhedra and Properties atom count.
    const orig = origSerialsRef.current
    const hideBoundary = viewRef.current.showBoundaryAtoms === false && orig.size > 0
    const isShownAtom = (a: any) => !hideBoundary || orig.has(a.serial as number)
    const shown = atoms.filter(isShownAtom)
    const primary = atoms.filter((a: any) => orig.has(a.serial as number))
    // Group atoms by fractional position within the unit cell — crystallographically
    // equivalent positions collapse into a single row with a count. Uses the cell
    // vectors from the model (if available) or estimates from the atom bounding box.
    // Tolerance-based clustering prevents floating-point noise from splitting one
    // equivalent position into multiple groups.
    const matoms4group: any[] = modelRef.current?.atoms || []
    let groups: Array<{ elem: string; fx: number; fy: number; fz: number; count: number; serials: number[]; representative: { x: number; y: number; z: number } }> = []
    // Crystallographic symmetry grouping: when the loaded structure is a CIF that
    // carries space-group symmetry operations, identify every atom by its
    // generating asymmetric-unit SITE (Wyckoff position) rather than by
    // geometric coordinate clustering. All atoms of one site (e.g. Cu 4a)
    // collapse into a single group/label, as crystal viewers show. Falls back
    // to the geometric clustering below when no usable symmetry is present.
    let symGroups: typeof groups | null = null
    let symLbl: Map<number, string> | null = null
    let symGi: Map<number, number> | null = null
    try {
      const fmt = savedModel.current?.format
      const txt = savedModel.current?.text
      if (fmt === 'cif' && txt) {
        const parsed = parseCif(txt)
        if (parsed.sites.length > 0 && parsed.symops.length > 0) {
          const mdl: any = modelRef.current
          const c: any = cellRef.current ?? mdl?.getCrystData?.() ?? mdl?.modelData?.cryst ?? null
          if (c && c.a > 0 && c.b > 0 && c.c > 0) {
            const cell: CellParams = {
              a: c.a, b: c.b, c: c.c,
              alpha: c.alpha ?? 90, beta: c.beta ?? 90, gamma: c.gamma ?? 90,
            }
            // Site assignments must use the BASE cell (not the displayed
            // supercell): space-group operations are expressed in the
            // conventional cell, and integer translations in assignAtomsToSites
            // handle atoms belonging to any replicated blocks.
            const baseCell = cellFromCif(txt) ?? cell
            const asg = assignAtomsToSites(matoms4group, parsed, baseCell)
            // Only trust the symmetry path if it accounts for EVERY atom
            // (otherwise some atoms would be orphaned). Otherwise fall back.
            if (asg.size > 0 && asg.size === matoms4group.length) {
              const details = orbitDetails(parsed)
              const infoMap = new Map<number, AtomSiteInfo>()
              for (const [serial, a] of asg) {
                const d = details.find((x) => x.orbitIndex === a.siteIndex)
                const atom = matoms4group.find((x: any) => x.serial === serial)
                if (!d || !atom) continue
                const f = cartToFrac([atom.x, atom.y, atom.z], baseCell)
                infoMap.set(serial, {
                  siteLabel: d.label,
                  wyckoff: d.wyckoff,
                  wyckoffEstimated: d.wyckoffEstimated,
                  multiplicity: d.multiplicity,
                  siteSymmetryOrder: d.siteSymmetryOrder,
                  symop: formatSymop(parsed.symops[a.symopIndex] ?? parsed.symops[0]),
                  translation: a.translation,
                  frac: [((f[0] % 1) + 1) % 1, ((f[1] % 1) + 1) % 1, ((f[2] % 1) + 1) % 1],
                  uiso: d.uiso,
                  occupancy: d.occupancy,
                  aniso: parsed.sites.find((site) => site.label === d.label)?.aniso,
                })
              }
              setSiteInfo(infoMap.size > 0 ? infoMap : null)
              const bySite = new Map<number, number[]>()
              for (const [serial, a] of asg) {
                if (!bySite.has(a.siteIndex)) bySite.set(a.siteIndex, [])
                bySite.get(a.siteIndex)!.push(serial as number)
              }
              symGroups = []
              symLbl = new Map()
              symGi = new Map()
              // siteIndex in `asg` is already an ORBIT index (symmetry.ts
              // merges symmetry-equivalent seed positions into one Wyckoff
              // site, e.g. the 4 FCC sub-lattice Cu positions → a single "Cu").
              // Build one group per occupied orbit, using its representative
              // seed for label/element/position (one row per site, as in
              // crystallographic viewers).
              const orbits = computeOrbits(parsed)
              const orbitEntries = [...bySite.entries()].sort(
                (a, b) => b[1].length - a[1].length
              )
              for (const [gi, serialsRaw] of orbitEntries) {
                const serials = serialsRaw.slice().sort((x, y) => x - y)
                const repSeed = orbits.orbitRep[gi] ?? 0
                const site = parsed.sites[repSeed]
                const rep = matoms4group.find((a: any) => a.serial === serials[0]) || {
                  x: site.fx * c.a, y: site.fy * c.b, z: site.fz * c.c,
                }
                symGroups!.push({
                  elem: site.element, fx: site.fx, fy: site.fy, fz: site.fz,
                  count: serials.length, serials,
                  representative: { x: rep.x ?? 0, y: rep.y ?? 0, z: rep.z ?? 0 },
                })
                for (const s of serials) { symLbl!.set(s, site.label); symGi!.set(s, gi) }
              }
            }
          }
        }
      }
    } catch (e) {
      console.warn('[Moleculer] symmetry grouping failed, using clustering', e)
    }
    if (!symGroups) setSiteInfo(null)
    let gx = 1, gy = 1, gz = 1
    if (matoms4group.length > 0) {
      const uc2 = cellRef.current ?? (modelRef.current as any)?.getCrystData?.() ?? (modelRef.current as any)?.modelData?.cryst ?? null
      if (uc2) { gx = uc2.a || 1; gy = uc2.b || 1; gz = uc2.c || 1 }
      else {
        let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity, zMin = Infinity, zMax = -Infinity
        for (const a of matoms4group) {
          if (a.x < xMin) xMin = a.x; if (a.x > xMax) xMax = a.x
          if (a.y < yMin) yMin = a.y; if (a.y > yMax) yMax = a.y
          if (a.z < zMin) zMin = a.z; if (a.z > zMax) zMax = a.z
        }
        gx = (xMax - xMin) || 1
        gy = (yMax - yMin) || 1
        gz = (zMax - zMin) || 1
      }
      const EPS = 0.05  // fractional coordinate tolerance for clustering
      const clusters: Array<{ elem: string; fx: number; fy: number; fz: number; reps: { x: number; y: number; z: number }; serials: number[] }> = []
      for (const a of matoms4group) {
        const fx = fracOf(a.x ?? 0, gx)
        const fy = fracOf(a.y ?? 0, gy)
        const fz = fracOf(a.z ?? 0, gz)
        let cluster = clusters.find((c) =>
          c.elem === a.elem &&
          Math.abs(c.fx - fx) <= EPS &&
          Math.abs(c.fy - fy) <= EPS &&
          Math.abs(c.fz - fz) <= EPS
        )
        if (!cluster) {
          cluster = { elem: a.elem, fx, fy, fz, reps: { x: a.x ?? 0, y: a.y ?? 0, z: a.z ?? 0 }, serials: [] }
          clusters.push(cluster)
        }
        cluster.serials.push(a.serial as number)
      }
      // Sort by count descending so the most populated site (corners) becomes Cu0,
      // then by fractional coordinate for deterministic, stable labels.
      clusters.sort((a, b) => {
        const ca = a.serials.length
        const cb = b.serials.length
        if (cb !== ca) return cb - ca
        const da = a.fx + a.fy + a.fz
        const db = b.fx + b.fy + b.fz
        if (db !== da) return da - db
        if (a.fx !== b.fx) return a.fx - b.fx
        if (a.fy !== b.fy) return a.fy - b.fy
        return a.fz - b.fz
      })
      groups = clusters.map((c) => ({
        elem: c.elem,
        fx: c.fx,
        fy: c.fy,
        fz: c.fz,
        count: c.serials.length,
        serials: c.serials.sort((a, b) => a - b),
        representative: c.reps,
      }))
      setAtomGroups(groups)
      // Single source of truth for the label ↔ group mapping. Both the 3D
      // labels (rebuildScene) and the Outliner atom list (the checkbox rows)
      // read ONLY these two maps, so a label on screen and the row it lives
      // under in the list are GUARANTEED to correspond 1:1. No recomputation
      // of the grouping happens anywhere else.
      const lblMap = new Map<number, string>()
      const giMap = new Map<number, number>()
      groups.forEach((g, gi) => {
        const label = `${g.elem}${gi}`
        for (const s of g.serials) {
          lblMap.set(s, label)
          giMap.set(s, gi)
        }
      })
      serialLabelRef.current = lblMap
      serialGiRef.current = giMap
      // Debug: log group membership so label issues can be verified from the console.
      const log = useConsoleStore.getState().log
      log('[Moleculer] Atom groups:')
      groups.forEach((g, gi) => log(`  ${g.elem}${gi}: ${g.count} atoms, frac=(${g.fx.toFixed(3)}, ${g.fy.toFixed(3)}, ${g.fz.toFixed(3)}), serials=[${g.serials.join(', ')}]`))
    }
    // Prefer crystallographic symmetry grouping (one row per Wyckoff site) when it
    // successfully accounted for every atom; otherwise keep the geometric
    // clustering result from above.
    if (symGroups && symGroups.length > 0 && symGi && symGi.size > 0) {
      groups = symGroups
      serialLabelRef.current = symLbl!
      serialGiRef.current = symGi
      setAtomGroups(groups)
      useConsoleStore.getState().log('[Moleculer] Atom groups (crystal symmetry): ' +
        groups.map((g, gi) => `${g.elem}${gi} x${g.count}`).join(', '))
    }
    // Build bond list from model.atoms[].bonds (3Dmol's per-atom bond records).
    // `model.bonds` is not reliably populated, so derive it from the atoms.
    const model: any = modelRef.current
    const matoms: any[] = model?.atoms || []
    const seenB = new Set<string>()
    const bl: any[] = []
    for (let ii = 0; ii < matoms.length; ii++) {
      const a1 = matoms[ii]
      if (!isShownAtom(a1)) continue
      const nbs = a1.bonds || []
      for (let k = 0; k < nbs.length; k++) {
        const bidx = nbs[k] as number
        const key = ii < bidx ? `${ii}-${bidx}` : `${bidx}-${ii}`
        if (seenB.has(key)) continue
        seenB.add(key)
        const a2 = matoms[bidx]
        if (!a2 || !isShownAtom(a2)) continue
        bl.push({
          i: a1.serial as number,
          j: a2.serial as number,
          order: (a1.bondOrder?.[k] as number) || 1,
          ei: (a1.elem as string) || 'X',
          ej: (a2.elem as string) || 'X',
        })
      }
    }
    // Explicit crystal-viewer bonds carried on the molecule doc (1-based source-atom
    // indices into the embedded POSCAR) → 3Dmol serials. These extend/replace
    // autoBond for structures imported from a .vesta file that declared manual
    // BOND entries. The model is built from the same POSCAR in the same order,
    // so embedded index k maps to matoms[k-1].
    const docBonds = savedModel.current.bonds
    if (docBonds && docBonds.length && matoms.length) {
      for (const db of docBonds) {
        const a1 = matoms[db.i - 1]
        const a2 = matoms[db.j - 1]
        if (!a1 || !a2 || !isShownAtom(a1) || !isShownAtom(a2)) continue
        const si = a1.serial as number
        const sj = a2.serial as number
        const key = si < sj ? `${si}-${sj}` : `${sj}-${si}`
        if (seenB.has(key)) continue
        seenB.add(key)
        bl.push({
          i: si,
          j: sj,
          order: db.order || 1,
          ei: (a1.elem as string) || 'X',
          ej: (a2.elem as string) || 'X',
        })
      }
    }
    setBondsList(bl)
    bondsListRef.current = bl
    // True coordination numbers: for periodic structures count bonded neighbours
    // across lattice translations, not just those inside the display range.
    const cellForCoord = cellRef.current
    const coord = cellForCoord && isValidCell(cellForCoord) && !(savedModel.current.bonds?.length)
      ? computePeriodicCoordination(atoms, cellForCoord, bondRulesRef.current)
      : null
    coordRef.current = coord
    const centers = shown
      .filter((a: any) => isPolyCenterMetal(a.elem || '') || (a.bonds && a.bonds.length >= 4))
      .map((a: any) => ({
        serial: a.serial as number,
        elem: (a.elem as string) || 'X',
        cn: coord?.cnBySerial.get(a.serial as number) ?? ((a.bonds?.length as number) || 0),
      }))
    setPolyCenters(centers)
    polyCentersRef.current = centers
    // Formula describes the crystallographic unit cell content, not the
    // display-only boundary/periodic image copies. The displayed atom count
    // follows Show boundary atoms, matching the Outliner row count.
    setInfo({ formula: computeFormula(primary.length ? primary : atoms), atoms: shown.length, format: savedModel.current.format })
    // Log crystal structure info to ChemThisTry console — one call per line
    // so the console panel renders newlines correctly.
    const l = useConsoleStore.getState().log
    const cifText = savedModel.current.text || ''
    const cifGet = (key: string) => { const m = cifText.match(new RegExp(`^_${key}\\s+(.+)$`, 'm')); return m?.[1]?.trim().replace(/'/g, '') }
    const aCif = cifGet('cell_length_a'); const bCif = cifGet('cell_length_b'); const cCif = cifGet('cell_length_c')
    const alCif = cifGet('cell_angle_alpha'); const beCif = cifGet('cell_angle_beta'); const gaCif = cifGet('cell_angle_gamma')
    const sg = cifGet('symmetry_space_group_name_H-M') || ''
    const fmt = (v: string | undefined, fallback: number) => v ? Number(v).toFixed(4) : fallback.toFixed(4)
    l(`[Moleculer] Cell: a=${fmt(aCif, gx)}  b=${fmt(bCif, gy)}  c=${fmt(cCif, gz)}`)
    l(`              α=${Number(alCif || 90).toFixed(2)}°  β=${Number(beCif || 90).toFixed(2)}°  γ=${Number(gaCif || 90).toFixed(2)}°`)
    if (sg) l(`       Space group: ${sg}`)
    l(`       Atoms: ${atoms.length} total  ·  ${groups.length} unique`)
    groups.forEach((g, i) => {
      l(`         ${g.elem}${i} (${g.fx.toFixed(4)}, ${g.fy.toFixed(4)}, ${g.fz.toFixed(4)})  ×${g.count}`)
    })
  }

  const persistView = (skipHistory = false) => {
    const v = viewRef.current
    const view: MoleculeView = {
      style: v.style,
      atomScale: v.atomScale,
      bondRadius: v.bondRadius,
      colorScheme: v.colorScheme,
      uniformColor: v.uniformColor,
      showUnitCell: v.showUnitCell,
      showAxes: v.showAxes ?? true,
      axesScale: clampAxesScale(v.axesScale ?? DEFAULT_AXES_SCALE),
      spin: v.spin,
      spinSpeed: v.spinSpeed,
      bgColor: v.bgColor,
      showAtoms: v.showAtoms,
      showBonds: v.showBonds,
      showPolyhedra: v.showPolyhedra, showBoundaryAtoms: v.showBoundaryAtoms,       showAtomLabels: v.showAtomLabels, showAtomIndices: v.showAtomIndices,
      cellLineWidth: v.cellLineWidth ?? 2,
      bondVis: v.bondVis,
      polyVis: v.polyVis,
      atomOverrides: v.atomOverrides,
      surface: v.surface,
      surfaceOpacity: v.surfaceOpacity,
      renderStyle: v.renderStyle,
      outlineColor: v.outlineColor,
      outlineWidth: v.outlineWidth,
      boundary: v.boundary,
      ...(v.cutoffPlanes?.length ? { cutoffPlanes: v.cutoffPlanes } : {}),
      showThermalEllipsoids: v.showThermalEllipsoids,
      ellipsoidProbability: v.ellipsoidProbability,
      selected: [...selectedRef.current],
      selectedBonds: [...selectedBondsRef.current],
      measurements: measurementsRef.current,
      camera: (() => {
        try {
          const cam = viewerRef.current?.getView?.()
          return isValidCamera(cam) ? cam : undefined
        } catch { return undefined }
      })(),
      frame: traj.count > 1 ? traj.current : undefined,
    }
    const mlcl: MlclDoc = {
      format: 'mlcl',
      version: 1,
      molecule: {
        text: savedModel.current.text,
        format: savedModel.current.format,
        ...(savedModel.current.bonds?.length ? { bonds: savedModel.current.bonds } : {}),
      },
      view,
    }
    useProjectStore.getState().setMolecule(docId, mlcl, skipHistory)
    return mlcl
  }

  // Sliders (`cellLineWidth`, `atomScale`, `bondRadius`, …) fire on every tick
  // while dragging. Persisting on each tick would thrash the store, so they
  // only write back once the gesture ends — spread these props onto them.
  const persistSliderProps = {
    onPointerUp: () => persistView(),
    onKeyUp: () => persistView(),
  }

  // Covalent radii (Å) for auto-bonding by distance. Used when a loaded format
  // (CIF, XYZ) carries no bond records, so 3Dmol leaves `model.atoms[].bonds`
  // empty and neither bonds nor coordination polyhedra can be drawn.

  // Auto-generate bonds for a 3Dmol model using user-defined bond-rules.
  // Each rule defines which element pairs can form a bond, the distance
  // range [min, max] in Å, and the bond order. Only runs when the parser
  // left zero bonds (formats with explicit bonds are trusted).
  const autoBond = (model: any) => {
    const atoms = model?.atoms
    if (!atoms || !atoms.length) return
    // 3Dmol's SDF/MOL parser can return placeholder empty strings on malformed
    // V2000 input. Reject those with a clear error instead of crashing on
    // `a.bonds = []` (which would roll loadModel back to the previous structure).
    if (!atoms.every((a: any) => a && typeof a === 'object' && Number.isFinite(a.x)))
      throw new Error('Invalid atom records in structure')
    if (atoms.some((a: any) => a.bonds && a.bonds.length)) return
    const rules = bondRulesRef.current.filter((r) => r.enabled)
    const n = atoms.length
    for (let i = 0; i < n; i++) {
      const a = atoms[i]
      if (!a.bonds) a.bonds = []
      if (!a.bondOrder) a.bondOrder = []
      const ea = (a.elem || 'X').toUpperCase()
      for (let j = i + 1; j < n; j++) {
        const b = atoms[j]
        const eb = (b.elem || 'X').toUpperCase()
        const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
        if (d < 0.4) continue
        const rule = rules.find((r) => {
          const ra = r.a.toUpperCase(), rb = r.b.toUpperCase()
          return (ra === ea && rb === eb) || (ra === eb && rb === ea) ||
            (ra === '*' && (rb === eb || rb === '*')) ||
            (rb === '*' && (ra === ea || ra === '*'))
        })
        if (rule && d >= rule.min && d <= rule.max) {
          if (!b.bonds) b.bonds = []
          if (!b.bondOrder) b.bondOrder = []
          a.bonds.push(j)
          a.bondOrder.push(rule.order)
          b.bonds.push(i)
          b.bondOrder.push(rule.order)
        }
      }
    }
  }

  const reBond = () => {
    const model: any = modelRef.current
    if (!model) return
    const matoms: any[] = model.atoms || []
    for (const a of matoms) { a.bonds = []; a.bondOrder = [] }
    autoBond(model)
    computeInfo(viewerRef.current)
    rebuildScene()
  }


  // A structure is "flat" (essentially 2D) when the variance of its z
  // coordinates is near zero — i.e. it has no real 3D conformation yet.
  const isModelFlat = (model: any): boolean => {
    const atoms: any[] = model?.atoms
    if (!atoms || atoms.length < 3) return false
    let meanZ = 0
    for (const a of atoms) meanZ += a.z || 0
    meanZ /= atoms.length
    let varZ = 0
    for (const a of atoms) varZ += ((a.z || 0) - meanZ) ** 2
    varZ /= atoms.length
    return varZ <= 2.0
  }

  const loadModel = async (
    text: string,
    format: string,
    skipHistory = false,
    bonds?: Array<{ i: number; j: number; order?: number }>,
    preserveExtras = false,
    keepCamera = false,
  ): Promise<boolean> => {
    const v = viewerRef.current
    if (!v) return false
    const prevSaved = { ...savedModel.current }
    const prevSelection = [...selectedRef.current]
    const prevBondSelection = [...selectedBondsRef.current]
    const prevFrame = trajRef.current.current
    const prevCount = trajRef.current.count
    // Drop any selection from a previously loaded molecule — serials no longer
    // match and a stale selection would otherwise surface 3Dmol's built-in
    // (orange) bond rendering on import (follow-ups #99/#101 "yellow lines").
    selectedRef.current.clear()
    selectedBondsRef.current.clear()
    savedModel.current = { text, format, bonds }
    // A fresh structure replaces the previous molecule: stop any running
    // animation and drop the old charge-density volume (it no longer
    // corresponds to the new geometry). In-source edits (cell / text Apply)
    // preserve the volume, manual bonds and trajectory frame instead.
    if (!preserveExtras) {
      if (viewerRef.current && viewerRef.current.isAnimated?.()) viewerRef.current.stopAnimate()
      setTraj((p) => ({ ...p, count: 1, current: 0, playing: false }))
      if (volDataRef.current) removeVolumeData()
    }
    try {
      v.clear()
      // For CIF we generate the unit-cell contents OURSELVES via buildCrystal()
      // because 3Dmol's classic CIF parser does NOT apply space-group symmetry
      // (it only builds the atoms literally listed in _atom_site) and its
      // getCrystData()/modelData.cryst is unreliable inside the renderer.
      // buildCrystal() applies the symmetry operations to fill ONE conventional
      // cell (the atom count is decided by crystallography, e.g. FCC Cu → 4),
      // plus boundary periodic images for display (→ the 14-atom cube). It
      // returns a ready-to-load XYZ document, so we never rely on 3Dmol's CIF
      // symmetry or getCrystData().
      let built: BuiltCrystal | null = null
      // Gaussian outputs (.log/.out, multi-step optimisation) and VASP XDATCAR
      // are parsed here into XYZ documents (3Dmol's addModelsAsFrames parses
      // text multi-frame input reliably as XYZ). Gaussian .gjf → single frame.
      let gaussFrames: string[] | null = null
      let xdatFrames: string[] | null = null
      if (format === 'gaussian') gaussFrames = parseGaussianLog(text)
      else if (format === 'gjf') { const g = parseGaussianGjf(text); if (g) gaussFrames = [g] }
      else if (format === 'xdatcar') xdatFrames = parseXdatcar(text)
      // For a CIF carrying several `data_` blocks (e.g. the same phase at
      // different T/P, or a polymorph comparison), symmetry-expand EACH block
      // and concatenate the results into one multi-frame XYZ so the timeline
      // can scrub between them. Single-block CIF keeps the ordinary path.
      let multibuilt: string | null = null
      if (format === 'cif') {
        if (countTextFrames(text, 'cif') > 1) {
          const parts: string[] = []
          let ok = true
          for (const blk of splitCifDataBlocks(text)) {
            try {
              const bc = buildCrystal(blk)
              if (bc) parts.push(bc.xyz)
              else { ok = false; break }
            } catch { ok = false; break }
          }
          if (ok && parts.length > 1) multibuilt = parts.join('\n')
        }
        if (!multibuilt) {
          try { built = buildCrystal(text) } catch { built = null }
        }
      } else if (format === 'poscar' || format === 'vasp') {
        // VASP POSCAR / CONTCAR: already the full unit cell, no symmetry
        // expansion. Parse to atoms + cell and feed 3Dmol a plain XYZ doc,
        // exactly like the CIF path, so the unit-cell box renders correctly.
        try { built = parseVasp(text) } catch { built = null }
      }
      // Display-only boundary range in fractional coordinates: replicate atoms
      // by integer lattice translations without touching the source structure.
      if (built) {
        activeCellRef.current = built.cell
        try { built = applyBoundary(built, viewRef.current.boundary ?? DEFAULT_BOUNDARY) } catch { /* keep default */ }
        try { built = applyCutoffPlanes(built, viewRef.current.cutoffPlanes ?? []) } catch { /* keep range only */ }
      }
      // Multi-model PDB / multi-step XYZ are text multi-frame formats 3Dmol
      // loads frame-by-frame via addModelsAsFrames().
      const isMultiPdb = format === 'pdb' && countTextFrames(text, 'pdb') > 1
      const isMultiXyz = format === 'xyz' && countTextFrames(text, 'xyz') > 1
      const isMultiSdf = format === 'sdf' && countTextFrames(text, 'sdf') > 1
      let model: any
      if (TRAJ_SET.has(format)) {
        // Multi-frame trajectory (MD, vibration, reaction path): load every
        // frame into one model so the viewer exposes getNumFrames()/setFrame()
        // and the play controls below can animate it.
        model = v.addModelsAsFrames(text, format)
        autoBond(model)
        cellRef.current = null
      } else if (gaussFrames && gaussFrames.length > 1) {
        // Multi-step Gaussian optimisation / relaxed scan → trajectory.
        model = v.addModelsAsFrames(gaussFrames.join('\n'), 'xyz')
        autoBond(model)
        cellRef.current = null
      } else if (gaussFrames && gaussFrames.length === 1) {
        model = v.addModel(gaussFrames[0], 'xyz')
        autoBond(model)
        cellRef.current = null
      } else if (xdatFrames && xdatFrames.length > 1) {
        // VASP XDATCAR ionic steps → trajectory.
        model = v.addModelsAsFrames(xdatFrames.join('\n'), 'xyz')
        autoBond(model)
        cellRef.current = null
      } else if (xdatFrames && xdatFrames.length === 1) {
        model = v.addModel(xdatFrames[0], 'xyz')
        autoBond(model)
        cellRef.current = null
      } else if (multibuilt) {
        // Multi-data-block CIF → concatenated symmetry-expanded XYZ frames.
        model = v.addModelsAsFrames(multibuilt, 'xyz')
        autoBond(model)
        cellRef.current = null
      } else if (isMultiPdb) {
        // Multi-MODEL PDB (e.g. NMR ensemble, animation steps).
        model = v.addModelsAsFrames(text, 'pdb')
        autoBond(model)
        cellRef.current = null
      } else if (isMultiXyz) {
        // Multi-step XYZ (e.g. geometry optimisation trajectory).
        model = v.addModelsAsFrames(text, 'xyz')
        autoBond(model)
        cellRef.current = null
      } else if (isMultiSdf) {
        // Multi-molecule SDF (e.g. a conformer / pose ensemble).
        model = v.addModelsAsFrames(text, 'sdf')
        autoBond(model)
        cellRef.current = null
      } else if (built) {
        // The unit-cell frame always belongs to the SOURCE conventional cell,
        // not to the display-only Boundary expansion. applyBoundary's integer
        // fast path (replicateCrystal) scales built.cell by (nx,ny,nz), which
        // would otherwise enlarge the drawn box and thicken its cylinders.
        cellRef.current = activeCellRef.current ?? built.cell
        model = v.addModel(built.xyz, 'xyz')
        autoBond(model)
      } else {
        model = v.addModel(text, format)
        autoBond(model)
        cellRef.current = null
      }
      // Flat (2D) MOL/SDF → ask the RDKit Python sidecar for a real 3D embed +
      // MMFF/UFF minimization. Sketcher exports and direct 2D imports land
      // here. (The in-browser RDKit.js is MinimalLib and cannot do this.)
      if ((format === 'mol' || format === 'sdf') && isModelFlat(model)) {
        try {
          const { sdf } = await optimize3D(text)
          v.clear()
          model = v.addModel(sdf, 'sdf')
          autoBond(model)
        } catch (e) {
          console.warn('[Moleculer] 3D embed failed, keeping original coordinates:', e)
        }
      }
      modelRef.current = model
      // Record the central-cell atom serials for the boundary-atom toggle.
      // When built from a CIF, BuiltAtom.primary flags the atoms inside the
      // central (0,0,0) conventional cell; boundary = !primary. For any other
      // structure we treat every atom as "original" (no periodic boundary).
      origSerialsRef.current = new Set<number>()
      {
        const matoms: any[] = model.atoms || []
        for (let i = 0; i < matoms.length; i++) {
          const isPrimary = built ? (built.atoms[i]?.primary ?? true) : true
          if (isPrimary) origSerialsRef.current.add(matoms[i].serial as number)
        }
      }
      // Legacy translation expansion — ONLY for periodic structures that were
      // NOT already expanded by buildCrystal() above (i.e. when buildCrystal
      // failed to parse the CIF). buildCrystal already produced the full
      // supercell, so we skip it in that case. Trajectory frames are never
      // expanded here (3Dmol owns per-frame geometry).
      if (!built && !TRAJ_SET.has(format)) {
      const uc = (model as any).getCrystData?.() ?? (model as any).modelData?.cryst ?? null
      if (!uc) { /* no-op — not a periodic structure */ }
      else {
      const matoms2: any[] = model.atoms || []
      if (matoms2.length > 0) {
        let ax = 0, by = 0, cz = 0
        ax = uc.a ?? 0; by = uc.b ?? 0; cz = uc.c ?? 0
        if (ax > 0 && by > 0 && cz > 0) {
          const offsets = [[0,0,0],[ax,0,0],[0,by,0],[0,0,cz],[ax,by,0],[ax,0,cz],[0,by,cz],[ax,by,cz]]
          // Generate all 8-corner translations of every atom, then deduplicate
          // and keep only positions that land in or on the primary cell [0,a]×[0,b]×[0,c].
          const seen = new Set<string>()
          const deduped: Array<{ elem: string; x: number; y: number; z: number }> = []
          const EPS = 1e-4
          const origCount = (model.atoms || []).length
          for (const a of matoms2) {
            for (const [dx,dy,dz] of offsets) {
              if (dx===0 && dy===0 && dz===0) continue
              const nx = +(a.x??0) + dx
              const ny = +(a.y??0) + dy
              const nz = +(a.z??0) + dz
              // Clamp to primary unit cell: only accept positions on/near faces
              if (nx < -EPS || nx > ax + EPS || ny < -EPS || ny > by + EPS || nz < -EPS || nz > cz + EPS) continue
              const key = `${a.elem}|${nx.toFixed(5)}|${ny.toFixed(5)}|${nz.toFixed(5)}`
              if (seen.has(key)) continue
              seen.add(key)
              deduped.push({ elem: a.elem, x: nx, y: ny, z: nz })
            }
          }
          if (deduped.length) {
            model.addAtoms(deduped as any)
            // Capture the ACTUAL serials 3Dmol assigned to the copies
            const boundarySet = new Set<number>()
            for (let i = origCount; i < (model.atoms || []).length; i++) {
              boundarySet.add((model.atoms as any)[i].serial as number)
            }
            origSerialsRef.current = new Set<number>()
            for (let i = 0; i < origCount; i++) {
              origSerialsRef.current.add((model.atoms as any)[i].serial as number)
            }
            ;(model as any)._boundaryAtomCount = deduped.length
            // Clear bonds from the pre-expansion run; autoBond skips if any
            // atom already has bonds (early return), but after adding copies
            // we need to re-bond all 14 atoms together.
            for (const a of (model.atoms || [])) { a.bonds = []; a.bondOrder = [] }
            autoBond(model)
            console.log('[boundary] origSerials:', [...origSerialsRef.current], 'first copies:', [...boundarySet].slice(0, 4))
          }
        }
      }
      }
      }
    model.setClickable({}, true, () => {})
    computeInfo(v)
    // Capture the trajectory frame count so the play/scrub controls appear.
    // Covers binary MD trajectories (TRAJ_SET) AND the text multi-frame
    // families from #650 (multi-MODEL PDB, multi-step XYZ, multi-data CIF).
    if (TRAJ_SET.has(format) || isMultiPdb || isMultiXyz || isMultiSdf || multibuilt ||
      (gaussFrames && gaussFrames.length > 1) || (xdatFrames && xdatFrames.length > 1)) {
      const n = v.getNumFrames?.() ?? 1
      setTraj((p) => ({ ...p, count: Math.max(1, n), current: 0, playing: false }))
    }
    // Save original centroid as fixed click anchor.
    {
      const matoms: any[] = model.atoms || []
      let cx = 0, cy = 0, cz = 0, n = 0
      for (const a of matoms) { cx += a.x; cy += a.y; cz += a.z; n++ }
      originAnchorRef.current = n > 0 ? [cx / n, cy / n, cz / n] : [0, 0, 0]
    }
    // Coordination polyhedra are OFF by default — the user enables them via
    // the "Show polyhedra" toggle when wanted. (Previous auto-enable for
    // low/medium coordination centres was removed: it surprised users and
    // produced an unexpected orange cage on load.)
    applyAllStyles(v)
    rebuildScene(v)
    // Display-only boundary/cutoff changes must not refit the camera: the unit
    // cell box is anchored at the lattice origin, and zoomTo() would recenter
    // on the expanded atom cluster so the box appears to move on screen.
    if (!keepCamera) v.zoomTo()
    v.render()
    // Build/refresh the real 3D compass arrows once the periodic cell (or
    // Cartesian mode) and final camera are known.
    if (viewRef.current?.showAxes) rebuildAxes3D()
    setStatus('ready')
    setSourceText(text)
    setSrcFormat(null)
    setCellInputs(cellOfText(text, format))
    setSourceError('')
    // Restore a frame saved in the persisted MoleculeView, or the frame the
    // user was on before an in-source edit. Done after the scene is built so
    // the viewer, its bonds and the indicator all land on the right frame.
    if (preserveExtras && prevCount > 1 && trajRef.current.count > 1 && pendingFrameRef.current == null) {
      pendingFrameRef.current = Math.min(prevFrame, trajRef.current.count - 1)
    }
    if (pendingFrameRef.current != null && traj.count > 1) {
      const fr = pendingFrameRef.current
      pendingFrameRef.current = null
      applyFrame(fr)
    }
    persistView(skipHistory)
    return true
    } catch (err) {
      console.error('[Moleculer] loadModel failed:', text.slice(0, 80), err)
      const msg = (err as Error)?.message ?? String(err)
      savedModel.current = prevSaved
      selectedRef.current = new Set(prevSelection)
      selectedBondsRef.current = new Set(prevBondSelection)
      if (prevSaved.text && prevSaved.text !== text) {
        try { await loadModel(prevSaved.text, prevSaved.format, true, prevSaved.bonds, true) } catch { /* keep last good scene */ }
      }
      // Recovery reloads the last good text internally — keep the user's failed
      // draft in the textarea so they can fix the typo instead of retyping.
      if (preserveExtras) setSourceText(text)
      const errMsg = `${t('moleculer.source.applyFailed')}: ${msg}`
      setSourceError(errMsg)
      setStatus('error')
      notify?.(errMsg)
      return false
    }
  }

  // ---- Charge-density volumetric rendering (ML-12) ---------------------
  // Build the 3Dmol IsoSurfaceSpec. Positive + (optional) negative isosurfaces
  // are drawn in one pass. Accepts an optional override so slider edits can
  // re-render with the NEW values immediately (state updates are async).
  const buildVolSpec = (p: any = volParams): any => {
    const spec: any = { isoval: p.isoval, color: p.color, opacity: p.opacity }
    if (p.negIso) {
      spec.negIso = -p.isoval
      spec.negColor = p.negColor
    }
    return spec
  }

  // Re-add the charge-density isosurface using the given params. Safe to call
  // after rebuildScene's removeAllShapes() (which wipes volumetric shapes) —
  // this mirrors the register-then-rebuild pattern used by polyhedra /
  // measurements. Also the cheap path used by the slider/colour controls.
  const renderVolumeWith = (p: any, v: any = viewerRef.current) => {
    if (!v || !volDataRef.current) return
    if (volShapeRef.current) { try { v.removeShape(volShapeRef.current) } catch {} volShapeRef.current = null }
    try {
      const planes = viewRef.current.cutoffPlanes ?? []
      const cell = cellOfText(savedModel.current.text, savedModel.current.format) ?? activeCellRef.current
      const hs = cell && planes.length ? cutoffHalfSpaces(cell, planes) : []
      if (hs.length && $3dmolRef.current?.VolumeData) {
        // Cutoff planes also clip isosurfaces / sections (not only atoms):
        // zero out voxels outside the half-spaces before marching cubes.
        const vol = new $3dmolRef.current.VolumeData(volDataRef.current.data, volDataRef.current.format)
        const data = vol.data
        for (let i = 0; i < data.length; i++) {
          const c = vol.getCoordinates(i)
          if (hs.some(({ g, limit }) => g[0] * c.x + g[1] * c.y + g[2] * c.z > limit + 1e-3)) data[i] = 0
        }
        volShapeRef.current = v.addIsosurface(vol, buildVolSpec(p))
      } else {
        volShapeRef.current = v.addVolumetricData(volDataRef.current.data, volDataRef.current.format, buildVolSpec(p))
      }
    } catch (e) {
      console.warn('[Moleculer] volume render failed:', e)
    }
  }

  // Re-add the isosurface with the CURRENT volParams (used by rebuildScene).
  const renderVolume = (v: any = viewerRef.current) => renderVolumeWith(volParams, v)

  // Re-add the molecular surface (SAS / SES / VDW) for the current view state.
  // The surface is a GLShape that removeAllShapes() wipes, so it must be
  // re-created here on every rebuild (the same register-then-rebuild pattern
  // as the charge-density isosurface). Also the cheap path used by the
  // surface type / opacity controls. addSurface() needs a model in the viewer,
  // which is always the case after loadModel().
  const renderSurface = (v: any = viewerRef.current) => {
    if (!v) return
    if (surfaceShapeRef.current) {
      try { v.removeShape(surfaceShapeRef.current) } catch {}
      surfaceShapeRef.current = null
    }
    const kind = viewRef.current.surface
    if (kind === 'none') return
    const SD = $3dmolRef.current?.SD
    if (!SD) return
    const typeMap: Record<string, any> = { sas: SD.SAS, ses: SD.SES, vdw: SD.VDW }
    const sdType = typeMap[kind]
    if (sdType == null) return
    try {
      surfaceShapeRef.current = v.addSurface(sdType, {
        opacity: viewRef.current.surfaceOpacity,
        colorscheme: 'whiteCarbon',
      }, {})
    } catch (e) {
      console.warn('[Moleculer] surface render failed:', e)
    }
  }

  // Switch the surface type (or turn it off) and re-render immediately.
  const onSurfaceChange = (kind: SurfaceKey) => {
    setView({ surface: kind })
    renderSurface()
    persistView()
  }
  // Change the surface opacity and re-render immediately. The slider writes
  // back on release (persistSliderProps) rather than on every tick.
  const onSurfaceOpacity = (val: number) => {
    setView({ surfaceOpacity: val })
    renderSurface()
  }

  // Update one or more volParams and immediately re-render the isosurface.
  const updateVolParam = (patch: Partial<typeof volParams>) => {
    const next = { ...volParams, ...patch }
    setVolParams(next)
    renderVolumeWith(next)
    const v = viewerRef.current
    if (v) v.render()
  }

  // Remove the currently loaded volumetric data (and any on-screen isosurface).
  const removeVolumeData = () => {
    const v = viewerRef.current
    if (v && volShapeRef.current) { try { v.removeShape(volShapeRef.current) } catch {} }
    volShapeRef.current = null
    volDataRef.current = null
    setHasVolume(false)
    if (v) v.render()
  }

  // ---- Trajectory (multi-frame) controls -------------------------------
  // Clear any running self-driven playback timer (handles both setTimeout and
  // setInterval handles uniformly).
  const stopTrajTimer = () => {
    if (trajTimerRef.current != null) {
      clearTimeout(trajTimerRef.current)
      clearInterval(trajTimerRef.current)
      trajTimerRef.current = null
    }
  }
  // Move the viewer to frame `f` and keep the custom cylinder bonds + the
  // frame indicator in sync. `keepPlaying` keeps the play flag on during the
  // playback tick (vs. a user scrub, which should pause).
  const applyFrame = (f: number, keepPlaying = false) => {
    const v = viewerRef.current
    if (!v) return
    const max = trajRef.current.count - 1
    const clamped = Math.max(0, Math.min(max, f))
    v.setFrame(clamped).then(() => {
      rebuildScene(v)
      v.render()
    }).catch(() => {})
    setTraj((p) => ({ ...p, current: clamped, playing: keepPlaying ? p.playing : false }))
  }
  const playTraj = () => {
    const v = viewerRef.current
    if (!v || trajRef.current.count <= 1) return
    stopTrajTimer()
    setTraj((p) => ({ ...p, playing: true }))
    // Recursively schedule each step with setTimeout so the cadence tracks the
    // speed slider live (a fixed interval would ignore mid-play speed changes).
    const tick = () => {
      const p = trajRef.current
      let next = p.current + 1
      let stop = false
      if (next > p.count - 1) {
        if (p.loop) next = 0
        else stop = true
      }
      if (stop) {
        stopTrajTimer()
        setTraj((q) => ({ ...q, playing: false }))
        return
      }
      applyFrame(next, true)
      const ms = Math.max(16, Math.round(600 / p.speed))
      trajTimerRef.current = window.setTimeout(tick, ms)
    }
    trajTimerRef.current = window.setTimeout(tick, Math.max(16, Math.round(600 / trajRef.current.speed)))
  }
  const pauseTraj = () => {
    stopTrajTimer()
    setTraj((p) => ({ ...p, playing: false }))
  }
  const setTrajFrame = (f: number) => {
    // Scrubbing always pauses playback, then jumps to the chosen frame.
    stopTrajTimer()
    applyFrame(f, false)
    persistView(true)
  }
  const setTrajSpeed = (s: number) => {
    // Speed is read live by the playback tick, so just update state.
    setTraj((p) => ({ ...p, speed: s }))
  }

  // Add `count` hydrogens to the given atom, rearranging existing H atoms so
  // the new total (existing H + count) is evenly distributed. 3Dmol 2.5.5 has
  // no built-in addHydrogens, so we place them ourselves.
  const addHydrogens = (serial: number, count = 1) => {
    const v: any = viewerRef.current
    const model: any = modelRef.current
    if (!v || !model || !model.atoms) return
    const atoms: any[] = model.atoms
    const center = atoms.find((x: any) => x.serial === serial)
    if (!center) return
    const elem = (center.elem || '').toUpperCase()
    if (elem === 'H') { notify?.(t('moleculer.cannotAddHtoH')); return }
    const remapBonds = captureBondRemapper()
    // Collect neighbours: existing H atoms vs non-H neighbours
    const existingH: any[] = []
    const nonHDirs: V3[] = []
    for (const bi of (center.bonds || [])) {
      const nb = atoms[bi]
      if (!nb) continue
      const dir = vunit(vsub([nb.x, nb.y, nb.z], [center.x, center.y, center.z]))
      if ((nb.elem || '').toUpperCase() === 'H') existingH.push(nb)
      else nonHDirs.push(dir)
    }
    const total = nonHDirs.length + existingH.length + count
    const canon = canonicalDirs(total)
    // Align canonical directions to existing non-H neighbours
    let R: (v: V3) => V3 = (v) => v
    if (nonHDirs.length > 0) {
      let cm: V3 = [0, 0, 0]
      for (let i = 0; i < nonHDirs.length; i++) cm = vadd(cm, canon[i])
      cm = vunit(cm)
      let em: V3 = [0, 0, 0]
      for (const d of nonHDirs) em = vadd(em, d)
      em = vunit(em)
      R = vlen(em) < 1e-6 ? rotAlign(canon[0], nonHDirs[0]) : rotAlign(cm, em)
    }
    // Compute H positions (existing H + new H)
    const startIdx = nonHDirs.length
    const hPositions: V3[] = []
    const L = bondLength(elem, 'H')
    for (let i = 0; i < existingH.length + count; i++) {
      const dir = R(canon[startIdx + i])
      hPositions.push(vadd([center.x, center.y, center.z], vscale(dir, L)))
    }
    const centerSerial = center.serial
    if (existingH.length > 0) model.removeAtoms(existingH)
    const atoms2: any[] = model.atoms
    const cAtom = atoms2.find((a: any) => a.serial === centerSerial)
    if (!cAtom) { notify?.(t('moleculer.centerAtomLost')); return }
    let maxSerial = 0
    for (const a of atoms2) if ((a.serial as number) > maxSerial) maxSerial = a.serial as number
    const nextIndex = atoms2.length
    const hSpecs = hPositions.map((pos, i) => ({
      elem: 'H',
      x: pos[0], y: pos[1], z: pos[2],
      serial: maxSerial + i + 1,
      index: nextIndex + i,
      bonds: [] as number[],
      bondOrder: [] as number[],
    }))
    model.addAtoms(hSpecs)
    const hStart = atoms2.length - hSpecs.length
    for (let k = 0; k < hSpecs.length; k++) {
      const hAtom = atoms2[hStart + k]
      hAtom.bonds.push(cAtom.index)
      hAtom.bondOrder.push(1)
      cAtom.bonds.push(hAtom.index)
      cAtom.bondOrder.push(1)
    }
    const edited = serializeEditedModel('ChemThisTry added H', remapBonds())
    savedModel.current = edited
    selectedRef.current = new Set()
    selectedBondsRef.current = new Set()
    setActiveAtom(null)
    computeInfo(v)
    applyAllStyles(v)
    rebuildScene(v)
    setSourceText(edited.text)
    persistView()
    notify?.(`Added ${count} hydrogen${count > 1 ? 's' : ''} to ${elem}${serial}`)
    consoleLog(`Add H: +${count} H on ${elem}${serial}`)
  }
  // Single-hydrogen entry point (toolbar Add-H mode + ring pre-hydrogenation).
  const addHydrogenToSerial = (serial: number) => addHydrogens(serial, 1)
  // Set an atom's total hydrogen count: remove existing H, then add `h`.
  const setHydrogenCount = (serial: number, h: number) => {
    const model: any = modelRef.current
    if (!model || !model.atoms) return
    const center = findAtom(serial)
    if (!center) return
    const existingH = model.atoms.filter(
      (a: any) => (a.elem || '').toUpperCase() === 'H' && (a.bonds || []).includes(center.index),
    )
    if (existingH.length > 0) {
      const remapBonds = captureBondRemapper()
      model.removeAtoms(existingH)
      savedModel.current = { ...savedModel.current, bonds: remapBonds() }
    }
    addHydrogens(serial, h)
  }

  // Delete the atom with the given serial from the model.
  const deleteAtomBySerial = (serial: number) => {
    const v: any = viewerRef.current
    const model: any = modelRef.current
    if (!v || !model || !model.atoms || model.atoms.length <= 1) {
      notify?.(t('moleculer.cannotDeleteLast'))
      return
    }
    const atoms: any[] = model.atoms
    const target = atoms.find((x: any) => x.serial === serial)
    if (!target) return
    const elem = (target.elem || 'X').toUpperCase()
    const remapBonds = captureBondRemapper()
    model.removeAtoms([target])
    const edited = serializeEditedModel('ChemThisTry deleted atom', remapBonds())
    savedModel.current = edited
    selectedRef.current = new Set()
    selectedBondsRef.current = new Set()
    setActiveAtom(null)
    computeInfo(v)
    applyAllStyles(v)
    rebuildScene(v)
    setSourceText(edited.text)
    persistView()
    notify?.(t('moleculer.deletedAtom').replace('{elem}',elem).replace('{serial}',String(serial)))
  }

  // Restore a saved .mlcl view into the live refs + UI, then (re)load model.
  const applyMlclView = (view: MoleculeView) => {
    const next: ViewState = {
      style: view.style,
      atomScale: view.atomScale,
      bondRadius: view.bondRadius,
      colorScheme: view.colorScheme,
      uniformColor: view.uniformColor,
      showUnitCell: view.showUnitCell,
      // Older saved .mlcl docs predate showAxes / axesScale: keep axes on by default.
      showAxes: view.showAxes ?? true,
      axesScale: clampAxesScale(view.axesScale ?? DEFAULT_AXES_SCALE),
      spin: view.spin,
      spinSpeed: view.spinSpeed,
      bgColor: view.bgColor,
      showAtoms: view.showAtoms,
      showBonds: view.showBonds,
      showPolyhedra: view.showPolyhedra,
      showBoundaryAtoms: view.showBoundaryAtoms ?? true,
      showAtomLabels: view.showAtomLabels ?? false,
      showAtomIndices: view.showAtomIndices ?? false,
      cellLineWidth: view.cellLineWidth ?? 2,
      bondVis: view.bondVis || {},
      polyVis: view.polyVis || {},
      atomOverrides: view.atomOverrides || {},
      surface: view.surface ?? 'none',
      surfaceOpacity: view.surfaceOpacity ?? 0.6,
      renderStyle: view.renderStyle === 'outline' ? 'outline' : 'standard',
      outlineColor: view.outlineColor ?? '#000000',
      outlineWidth: view.outlineWidth ?? 0.1,
      boundary: view.boundary
        ? [...view.boundary] as BoundaryRange
        : (view.supercell
          ? [0, view.supercell[0], 0, view.supercell[1], 0, view.supercell[2]] as BoundaryRange
          : [...DEFAULT_BOUNDARY] as BoundaryRange),
      cutoffPlanes: view.cutoffPlanes ? view.cutoffPlanes.map((p) => ({ ...p })) : [],
      showThermalEllipsoids: view.showThermalEllipsoids ?? false,
      ellipsoidProbability: view.ellipsoidProbability ?? 0.5,
    }
    viewRef.current = next
    setUi(next)
    selectedRef.current = new Set(view.selected || [])
    selectedBondsRef.current = new Set(view.selectedBonds || [])
    measurementsRef.current = view.measurements || []
    setMeasurements(measurementsRef.current)
    setPendingCount(0)
    pendingRef.current = []
    // Defer camera restore: the viewer may not have a model loaded yet.
    // The mount / loadModel effects will pick it up.
    if (isValidCamera(view.camera)) savedCamRef.current = view.camera
    // Defer frame restore for multi-frame documents until loadModel has built
    // the frame model and can land the viewer on the saved frame.
    if (view.frame != null && view.frame > 0) pendingFrameRef.current = view.frame
  }

  // ---- Atom picking (left click) ---------------------------------------
  // addH mode → add one H to that atom. deleteAtom mode → remove it.
  // select mode → single-select unless Shift/Ctrl/Cmd held (then additive toggle).
  // distance/angle/dihedral → accumulate for measurement.
  const handlePick = (pick: AtomPick, additive = false) => {
    const mode = modeRef.current

    // addH & deleteAtom: act on the clicked atom directly
    if (mode === 'addH' || mode === 'deleteAtom') {
      selectedRef.current = new Set([pick.serial])
      selectedBondsRef.current = new Set()
      syncActiveAtom()
      consoleLog(`Selected ${pick.elem}${pick.serial}  (${pick.x.toFixed(3)}, ${pick.y.toFixed(3)}, ${pick.z.toFixed(3)})`)
      applyAllStyles(viewerRef.current)
      // Small delay so the highlight flash is visible before the scene rebuild
      setTimeout(() => {
        if (mode === 'addH') addHydrogenToSerial(pick.serial)
        else deleteAtomBySerial(pick.serial)
      }, 80)
      return
    }

    if (mode === 'select') {
      selectedBondsRef.current = new Set()
      if (additive) {
        // Additive toggle (Shift / Ctrl / Cmd held)
        const set = selectedRef.current
        const wasSelected = set.has(pick.serial)
        if (wasSelected) set.delete(pick.serial)
        else set.add(pick.serial)
        consoleLog(wasSelected ? `Deselected ${pick.elem}${pick.serial}` : `Selected ${pick.elem}${pick.serial}  (${pick.x.toFixed(3)}, ${pick.y.toFixed(3)}, ${pick.z.toFixed(3)})`)
      } else {
        const set = selectedRef.current
        if (set.size === 1 && set.has(pick.serial)) {
          // Clicking the already-sole-selected atom again → toggle it off
          set.delete(pick.serial)
          selectedRef.current = set
          consoleLog(`Deselected ${pick.elem}${pick.serial}`)
        } else {
          // Single-select: replace selection with just this atom (deselects others)
          selectedRef.current = new Set([pick.serial])
          consoleLog(`Selected ${pick.elem}${pick.serial}  (${pick.x.toFixed(3)}, ${pick.y.toFixed(3)}, ${pick.z.toFixed(3)})`)
        }
      }
      syncActiveAtom()
      applyAllStyles(viewerRef.current)
      rebuildScene()
      persistView()
      return
    }

    // distance / angle / dihedral: also accumulate for measurement
    const set = selectedRef.current
    const wasSelected = set.has(pick.serial)
    if (wasSelected) set.delete(pick.serial)
    else set.add(pick.serial)
    if (!wasSelected) {
      consoleLog(`Selected ${pick.elem}${pick.serial}  (${pick.x.toFixed(3)}, ${pick.y.toFixed(3)}, ${pick.z.toFixed(3)})`)
    } else {
      consoleLog(`Deselected ${pick.elem}${pick.serial}`)
    }
    pendingRef.current = [...pendingRef.current, pick]
    setPendingCount(pendingRef.current.length)
    applyAllStyles(viewerRef.current)
    rebuildScene()
    const need = MEASURE_NEED[mode]
    if (pendingRef.current.length >= need) {
      const atoms = pendingRef.current
      const value = computeValue(mode, atoms)
      const m: Measurement = { id: idRef.current++, type: mode, atoms, value }
      measurementsRef.current = [...measurementsRef.current, m]
      setMeasurements(measurementsRef.current)
      // Log the result
      const label = atoms.map((a) => a.elem + a.serial).join(' → ')
      const unit = MEASURE_UNIT[mode]
      consoleLog(`${MEASURE_TITLE[mode]}: ${label} = ${value.toFixed(mode === 'distance' ? 3 : 1)}${unit}`)
      // Un-highlight the atoms that just formed this measurement (they were
      // also added to the persistent orange highlight set on each click).
      const measured = new Set(atoms.map((a) => a.serial))
      if (measured.size) {
        const next = new Set(selectedRef.current)
        for (const s of measured) next.delete(s)
        selectedRef.current = next
      }
      pendingRef.current = []
      setPendingCount(0)
      rebuildScene()
      applyAllStyles(viewerRef.current)
      persistView()
    }
  }

  // ---- Bond picking (left click in select mode) -------------------------
  // Toggle bond selection.  Bonds are identified by "i-j" key (sorted).
  const handleBondPick = (bp: NonNullable<ReturnType<typeof pickBond>>, additive = false) => {
    const bkey = bp.i < bp.j ? `${bp.i}-${bp.j}` : `${bp.j}-${bp.i}`
    if (modeRef.current === 'select') {
      if (additive) {
        // Additive toggle
        const set = selectedBondsRef.current
        if (set.has(bkey)) set.delete(bkey)
        else set.add(bkey)
      } else {
        // Selecting a bond clears any previous atom selection.
        selectedRef.current = new Set()
        setActiveAtom(null)
        const set = selectedBondsRef.current
        if (set.size === 1 && set.has(bkey)) {
          // Clicking the already-sole-selected bond again → toggle it off
          set.delete(bkey)
          selectedBondsRef.current = set
        } else {
          // Single-select: replace selection with just this bond
          selectedBondsRef.current = new Set([bkey])
        }
      }
    }
    consoleLog(`${selectedBondsRef.current.has(bkey) ? 'Selected' : 'Deselected'} bond ${bp.ei}${bp.i}–${bp.ej}${bp.j} (order=${bp.order})`)
    rebuildScene(viewerRef.current)
    persistView()
  }

  // ---- Empty-space click: clear all current selection ------------------
  const clearSelection = () => {
    if (!selectedRef.current.size && !selectedBondsRef.current.size) return
    selectedRef.current = new Set()
    selectedBondsRef.current = new Set()
    setActiveAtom(null)
    applyAllStyles(viewerRef.current)
    rebuildScene()
    persistView()
  }

  // Outliner selection semantics: a plain click on a target that is already
  // selected (exactly) toggles it off; Shift/Ctrl/Cmd toggles membership;
  // otherwise select only that target. Matches 3D handlePick / handleBondPick.
  const toggleOutlinerSelection = (serials: number[], additive: boolean) => {
    const cur = selectedRef.current
    const same = cur.size === serials.length && serials.every((s) => cur.has(s))
    if (additive) {
      const set = new Set(cur)
      if (same) serials.forEach((s) => set.delete(s))
      else serials.forEach((s) => set.add(s))
      selectedRef.current = set
    } else if (same) {
      selectedRef.current = new Set()
    } else {
      selectedRef.current = new Set(serials)
    }
  }

  // Pick atom by projecting every atom to screen space and choosing the
  // closest to the click in pixels. Size-independent — hydrogen (tiny VDW
  // radius) is just as easy to click as carbon, while still rendering smaller.
  // Avoids 3Dmol's targetedObjects raycaster, whose hit area is the displayed
  // sphere radius and is too small for H to ever be hit.
  const pickAtom = (ev: MouseEvent): AtomPick | null => {
    const v: any = viewerRef.current
    if (!v) return null
    const model: any = modelRef.current
    if (!model?.atoms?.length) return null
    // ev.pageX / pageY and v.modelToScreen() are both in page coordinates,
    // so they are directly comparable (see 3Dmol GLViewer.canvasOffset/modelToScreen).
    const px = ev.pageX
    const py = ev.pageY
    const tol = 18 // pixels
    let best: any = null
    let bestD = tol * tol
    let checked = 0
    for (const a of model.atoms) {
      if (typeof a.x !== 'number') continue
      checked++
      const s = v.modelToScreen({ x: a.x, y: a.y, z: a.z })
      const dx = s.x - px
      const dy = s.y - py
      const d2 = dx * dx + dy * dy
      if (d2 < bestD) { bestD = d2; best = a }
    }
    if (!best) {
      console.log(`[ChemThisTry] pick: no atom within ${tol}px (checked ${checked}/${model.atoms.length})`)
      return null
    }
    return { serial: best.serial, x: best.x, y: best.y, z: best.z, elem: best.elem || 'X' }
  }

  // Camera-facing screen basis at a model-space anchor point `p`.
  //
  // We invert 3Dmol's *forward* projector (modelToScreen, which correctly
  // applies the modelGroup transform + camera) numerically via a 2×2 Jacobian:
  // sample two nearby model points offset by +e along model-x / model-y,
  // project both, and read off the screen displacement. This gives, per 1px of
  // screen motion, the corresponding model-space delta — robust to any
  // modelGroup transform, camera pan/zoom/rotation and perspective. The
  // *raw* (scaled) columns are the model delta per px (used to place a world
  // point under the cursor); the *unit* columns are used to lay out a ring of
  // fixed real size in the screen plane.
  const cameraBasis = (v: any, p: { x: number; y: number; z: number }) => {
    const sc: any = v.modelToScreen({ x: p.x, y: p.y, z: p.z })
    const e = 0.5
    // Perturb along ALL THREE world axes so the un-projection has a real
    // depth (Z) component. The old version only perturbed X/Y and then forced
    // the Z components of rpx/dpx to 0, which froze the readout's Z at the
    // anchor's Z and made X/Y wrong once the model was rotated.
    const sx: any = v.modelToScreen({ x: p.x + e, y: p.y, z: p.z })
    const sy: any = v.modelToScreen({ x: p.x, y: p.y + e, z: p.z })
    const sz: any = v.modelToScreen({ x: p.x, y: p.y, z: p.z + e })
    if (![sc, sx, sy, sz].every((pt) => Number.isFinite(pt?.x) && Number.isFinite(pt?.y))) return null
    // Full 2x3 Jacobian of screen position w.r.t. world X, Y, Z.
    const J00 = (sx.x - sc.x) / e, J01 = (sy.x - sc.x) / e, J02 = (sz.x - sc.x) / e
    const J10 = (sx.y - sc.y) / e, J11 = (sy.y - sc.y) / e, J12 = (sz.y - sc.y) / e
    // Rows of J as 3-vectors: J = [r0; r1].
    const r0 = [J00, J01, J02]
    const r1 = [J10, J11, J12]
    const a = J00 * J00 + J01 * J01 + J02 * J02 // r0·r0
    const b = J00 * J10 + J01 * J11 + J02 * J12 // r0·r1
    const c = J10 * J10 + J11 * J11 + J12 * J12 // r1·r1
    const det = a * c - b * b
    if (Math.abs(det) < 1e-12) {
      // Degenerate (camera looking straight down a world axis): fall back to
      // a world XY-aligned basis with no depth information.
      return { rpx: [1, 0, 0] as V3, dpx: [0, 1, 0] as V3, rUnit: [1, 0, 0] as V3, dUnit: [0, 1, 0] as V3 }
    }
    // Moore-Penrose pseudo-inverse pinv(J) = Jᵀ(JJᵀ)⁻¹. Its two columns are the
    // world-space (x,y,z) displacement per +1 screen pixel in x and y. Because
    // the pseudo-inverse yields the minimum-norm solution, the resulting world
    // delta lies exactly on the plane through the anchor perpendicular to the
    // view direction — i.e. the cursor ray's hit point on the camera-facing
    // plane (the "projection perpendicular to the line of sight").
    const rpx: V3 = [
      (c * r0[0] - b * r1[0]) / det,
      (c * r0[1] - b * r1[1]) / det,
      (c * r0[2] - b * r1[2]) / det,
    ]
    const dpx: V3 = [
      (-b * r0[0] + a * r1[0]) / det,
      (-b * r0[1] + a * r1[1]) / det,
      (-b * r0[2] + a * r1[2]) / det,
    ]
    return { rpx, dpx, rUnit: vunit(rpx), dUnit: vunit(dpx) }
  }

  // World-space point under a click, on the camera-facing plane through the
  // molecule centroid. Used to drop a standalone fragment exactly where the
  // user clicked. Built from the Jacobian-inverted forward projector so it is
  // exact regardless of camera framing / model transform — the fragment lands
  // under the cursor pixel.
  const clickWorldPoint = (ev: MouseEvent, anchor: V3 = originAnchorRef.current): V3 | null => {
    const v: any = viewerRef.current
    if (!v) return null
    // The anchor defines which camera-facing plane the cursor projects onto.
    // Fragment dropping uses the molecule centroid so pieces land near the
    // structure; the coordinate readout passes the world ORIGIN so it reports
    // the projection onto the plane through (0,0,0) perpendicular to the line
    // of sight (per the spec) rather than onto the centroid's plane.
    const b = cameraBasis(v, { x: anchor[0], y: anchor[1], z: anchor[2] })
    if (!b) return null
    const sc: any = v.modelToScreen({ x: anchor[0], y: anchor[1], z: anchor[2] })
    if (!Number.isFinite(sc?.x) || !Number.isFinite(sc?.y)) return null
    const dxpx = (ev.pageX as number) - sc.x
    const dypx = (ev.pageY as number) - sc.y
    const out: V3 = [
      anchor[0] + dxpx * b.rpx[0] + dypx * b.dpx[0],
      anchor[1] + dxpx * b.rpx[1] + dypx * b.dpx[1],
      anchor[2] + dxpx * b.rpx[2] + dypx * b.dpx[2],
    ]
    return out.every(Number.isFinite) ? out : null
  }

  // ---- True 3D coordinate-axes compass (OpenGL cylinder + cone arrows) ----
  // A second, transparent 3Dmol viewer pinned at the bottom-left renders real
  // 3D arrow geometry with lighting, depth buffering and orthographic
  // foreshortening. Its rotation quaternion tracks the main viewer, so the
  // compass genuinely rotates in 3D space with the model.
  const syncAxes3D = () => {
    const av = axesViewerRef.current
    const mv = viewerRef.current
    if (!av || !mv) return
    // Hidden browser tabs (or collapsed panes with zero-sized compass) need no
    // compass redraw; visibilitychange resyncs the camera when we return.
    if (typeof document !== 'undefined' && document.hidden) return
    if (compassHostRef.current && compassHostRef.current.clientWidth < 2) return
    try {
      const q = mv.rotationGroup.quaternion
      av.rotationGroup.quaternion.copy(q)
      // When an axis points nearly along the view direction, its 3D label
      // projects onto the origin. Nudge foreshortened axis labels outward in
      // the view plane (converted back to model space) so they stay legible.
      const labels: any[] = av.labels || []
      const shapes: any[] = av.shapes || []
      const qInv = { x: -q.x, y: -q.y, z: -q.z, w: q.w }
      const viewLabels: Array<{ bx: number; by: number; x: number; y: number; short: boolean }> = []
      for (let i = 0; i < 3; i++) {
        const label = labels[i]
        const end = shapes[i]?.stylespec?.end
        if (!label || !end) {
          viewLabels.push({ bx: 0, by: 0, x: 0, y: 0, short: false })
          continue
        }
        const e = rotateByQuat(q, end.x, end.y, end.z)
        const L = Math.hypot(e.x, e.y)
        const push = Math.max(0, 0.9 - L) * 1.1
        let ux = L > 0.05 ? e.x / L : 0
        let uy = L > 0.05 ? e.y / L : 0
        if (L <= 0.05) {
          // Spread dead-on axes 120° apart so they don't all start on one ray.
          const a = -Math.PI / 2 + (i * 2 * Math.PI) / 3
          ux = Math.cos(a); uy = Math.sin(a)
        }
        const bx = e.x * 1.18, by = e.y * 1.18
        viewLabels.push({ bx, by, x: bx + ux * push, y: by + uy * push, short: L < 0.9 })
      }
      // Multiple axes simultaneously near-parallel: repel their short-axis
      // labels in view space so letters never stack on top of each other.
      const minSep = 1.05
      for (let iter = 0; iter < 8; iter++) {
        let moved = false
        for (let i = 0; i < 3; i++) {
          for (let j = i + 1; j < 3; j++) {
            const a = viewLabels[i], b = viewLabels[j]
            if (!a.short || !b.short) continue
            let dx = b.x - a.x, dy = b.y - a.y
            let d = Math.hypot(dx, dy)
            if (d >= minSep) continue
            if (d < 1e-4) {
              const ang = ((i * 3 + j) * 2 * Math.PI) / 9
              dx = Math.cos(ang); dy = Math.sin(ang); d = 1
            }
            const shift = (minSep - d) * 0.5
            const nx = dx / d, ny = dy / d
            a.x -= nx * shift; a.y -= ny * shift
            b.x += nx * shift; b.y += ny * shift
            moved = true
          }
        }
        if (!moved) break
      }
      for (let i = 0; i < 3; i++) {
        const label = labels[i]
        const end = shapes[i]?.stylespec?.end
        if (!label || !end) continue
        const vl = viewLabels[i]
        const p = rotateByQuat(qInv, vl.x - vl.bx, vl.y - vl.by, 0)
        label.sprite.position.set(end.x * 1.18 + p.x, end.y * 1.18 + p.y, end.z * 1.18 + p.z)
      }
      av.render()
    } catch {}
  }
  const rebuildAxes3D = () => {
    const av = axesViewerRef.current
    if (!av) return
    try {
      // Refresh the compass WebGL backing store for the current display DPR
      // before sizing the supersampled label textures.
      try { av.resize() } catch {}
      av.removeAllLabels()
      av.removeAllShapes()
      const k = clampAxesScale(viewRef.current?.axesScale ?? DEFAULT_AXES_SCALE)
      const cell = cellRef.current
      const periodic = !!(cell && isValidCell(cell))
      const vecs: V3[] = periodic ? cellToVectors(cell!) : [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
      const names = periodic ? ['a', 'b', 'c'] : ['X', 'Y', 'Z']
      // Brighter axis colours on dark / transparent backgrounds keep labels
      // and shafts legible against #1a1c22.
      const darkTheme = useProjectStore.getState().theme === 'dark'
      const colors = darkTheme
        ? ['#ff6b6b', '#5dd879', '#5b9dff']
        : ['#e5484d', '#46a758', '#3b82f6']
      const targetLen = 3
      // Very uneven cells (e.g. c = 20 Å, a = b = 2 Å) would otherwise reduce
      // the short basis vectors to invisible stubs. Keep true relative lengths
      // for ordinary cells, but floor any axis at 30 % of the longest arrow.
      const minLen = 0.9
      const maxLen = Math.max(...vecs.map(v => Math.hypot(v[0], v[1], v[2])))
      const norm = maxLen > 1e-6 ? targetLen / maxLen : 1
      for (let i = 0; i < 3; i++) {
        const v = vecs[i]
        const rawLen = Math.hypot(v[0], v[1], v[2]) * norm
        const boost = rawLen > 1e-6 ? Math.max(rawLen, minLen) / rawLen : 0
        const end = { x: v[0] * norm * boost, y: v[1] * norm * boost, z: v[2] * norm * boost }
        av.addArrow({
          start: { x: 0, y: 0, z: 0 }, end,
          color: colors[i], radius: 0.09, radiusRatio: 2.4, mid: 0.72,
        })
        av.addLabel(names[i], {
          position: { x: end.x * 1.18, y: end.y * 1.18, z: end.z * 1.18 },
          font: 'sans-serif', fontSize: Math.round(10 * k), fontColor: colors[i],
          showBackground: false, inFront: true, alignment: 'center',
        })
      }
      // Lit 3D origin sphere so the shared arrow root reads with real depth;
      // no "O" text label (VESTA compass shows only the three axis letters).
      av.addSphere({ center: { x: 0, y: 0, z: 0 }, radius: 0.16, color: darkTheme ? '#dfe6f0' : '#b8c0cc' })
      // 3Dmol paints label textures at 1x CSS pixels regardless of display DPR,
      // so on HiDPI screens the letters get upscaled and look blurry. Redraw
      // every compass label at s× resolution and shrink its sprite scale by 1/s
      // to keep the same on-screen size with a crisp texture.
      const s = Math.max(3, Math.ceil(av.renderer?.devicePixelRatio || 1))
      for (const label of (av.labels || []) as any[]) {
        const spec = label.stylespec || {}
        const fs = spec.fontSize, pad = spec.padding, border = spec.borderThickness
        const oldTex = label.sprite?.material?.map
        spec.fontSize = Math.round(fs * s)
        if (pad !== undefined) spec.padding = pad * s
        if (border !== undefined) spec.borderThickness = border * s
        label.setContext()
        spec.fontSize = fs
        if (pad !== undefined) spec.padding = pad
        if (border !== undefined) spec.borderThickness = border
        label.sprite.scale.set(1 / s, 1 / s, 1)
        try { oldTex?.dispose?.() } catch {}
      }
      // 3Dmol orthographic camera uses right = center * tan(fov°) (not fov/2).
      // center ≈ 12.1 -> half-width ≈ 4.4 world units, so the 3-unit arrows
      // occupy ~68% of the compass half-box; the 64 × axesScale CSS px box
      // sets the on-screen size, not the 3D zoom.
      const halfW = 4.4
      const center = halfW / Math.tan(Math.PI / 180 * (av.fov || 20))
      av.rotationGroup.position.z = av.CAMERA_Z - center
      av.modelGroup.position.set(0, 0, 0)
      syncAxes3D()
    } catch (e) { console.warn('[Moleculer] 3D axes compass failed', e) }
  }
  // Rebuild label textures when the window moves to a display with a different
  // DPR, and resync the compass when returning to a previously hidden tab.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    let lastDpr = window.devicePixelRatio || 1
    let mq: MediaQueryList | null = null
    const onChange = () => {
      mq?.removeEventListener('change', onChange)
      lastDpr = window.devicePixelRatio || 1
      rebuildAxes3D()
      attach()
    }
    const attach = () => {
      mq = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      mq.addEventListener('change', onChange)
    }
    attach()
    const onResize = () => {
      const dpr = window.devicePixelRatio || 1
      if (Math.abs(dpr - lastDpr) < 1e-6) return
      lastDpr = dpr
      rebuildAxes3D()
      attach()
    }
    window.addEventListener('resize', onResize)
    const onVisible = () => { if (!document.hidden) syncAxes3D() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      mq?.removeEventListener('change', onChange)
      window.removeEventListener('resize', onResize)
      document.removeEventListener('visibilitychange', onVisible)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // VESTA-style compass interaction: click an axis arrow to look straight down
  // that axis, or click the origin to return to the standard right-handed view.
  // The compass canvas stays pointer-events:none (so 3Dmol's own drag/zoom
  // controls never hijack the click); the host div handles the hit test.
  const onCompassClick = (ev: ReactMouseEvent<HTMLDivElement>) => {
    const av = axesViewerRef.current
    const v = viewerRef.current
    const el = compassHostRef.current
    if (!av || !v || !el || !viewRef.current?.showAxes) return
    const rect = el.getBoundingClientRect()
    const cx = rect.width / 2, cy = rect.height / 2
    const unitsPerPx = 4.4 / Math.max(1, cx)
    const wx = (ev.clientX - rect.left - cx) * unitsPerPx
    const wy = (ev.clientY - rect.top - cy) * unitsPerPx
    if (Math.hypot(wx, wy) < 0.85) { onResetToRH(); return }
    const q = v.rotationGroup.quaternion
    let best = -1, bestDist = Infinity
    for (let i = 0; i < 3; i++) {
      const end = av.shapes?.[i]?.stylespec?.end
      if (!end) continue
      const len = Math.hypot(end.x, end.y, end.z)
      if (len < 1e-6) continue
      const e = rotateByQuat(q, end.x, end.y, end.z)
      // Normalise by the *2D projected* length, not the 3D arrow length: an
      // axis pointing down the line of sight has (e.x, e.y) ≈ (0, 0), which
      // would give distance 0 for EVERY click and steal hits from the visible
      // X/Y arrows. Foreshortened axes have no visible shaft to click anyway.
      const L = Math.hypot(e.x, e.y)
      if (L < 0.35) continue
      const ux = e.x / L, uy = -e.y / L
      const along = wx * ux + wy * uy
      const perp = Math.abs(wx * uy - wy * ux)
      // Penalise clicks past the arrow tip so a short collinear axis cannot
      // beat the longer arrow the user actually clicked.
      const overshoot = Math.max(0, along - L * 1.18)
      const d = perp + (along < 0 ? 2 : 0) + overshoot
      if (d < bestDist) { bestDist = d; best = i }
    }
    if (best < 0 || bestDist > 1.4) return
    const end = av.shapes[best].stylespec.end
    const len = Math.hypot(end.x, end.y, end.z)
    const n = { x: end.x / len, y: end.y / len, z: end.z / len }
    // Shortest-arc quaternion rotating the model axis n onto the camera +Z axis.
    let qTarget: { x: number; y: number; z: number; w: number }
    if (n.z < -0.9999) {
      qTarget = { x: 1, y: 0, z: 0, w: 0 }
    } else {
      const qx = n.y, qy = -n.x, qw = 1 + n.z
      const L = Math.hypot(qx, qy, qw)
      qTarget = { x: qx / L, y: qy / L, z: 0, w: qw / L }
    }
    const cur = v.getView()
    if (isValidCamera(cur)) {
      const next = cur.slice(0, 4)
      next.push(qTarget.x, qTarget.y, qTarget.z, qTarget.w)
      try { v.setView(next) } catch { /* noop */ }
    }
    v.render()
  }
  const onHostMouseMove = (ev: ReactMouseEvent<HTMLDivElement>) => {
    const v: any = viewerRef.current
    if (!v || !modelRef.current) return
    // Report the cursor's world coordinate on the plane through the world
    // ORIGIN perpendicular to the line of sight (spec), not the centroid plane.
    const pt = clickWorldPoint(ev.nativeEvent, [0, 0, 0])
    setCursorXYZ(pt && pt.every(Number.isFinite) ? pt : null)
  }

  // Pick a bond by projecting both endpoints to screen and measuring the
  // click's distance to the on-screen segment. Returns the nearest bond
  // (including its atom serials, element symbols, bond order and 3D midpoint).
  const pickBond = (ev: MouseEvent): { i: number; j: number; ei: string; ej: string; order: number; mid: V3 } | null => {
    const v: any = viewerRef.current
    const model: any = modelRef.current
    if (!v || !model?.atoms) return null
    const px = ev.pageX, py = ev.pageY
    const tol = 12 // pixels
    let best: { i: number; j: number; ei: string; ej: string; order: number; mid: V3 } | null = null
    let bestD = tol
    for (const a of model.atoms) {
      const nbs = a.bonds || []
      for (const bi of nbs) {
        if (bi <= a.index) continue // count each bond once (lower index first)
        const b = model.atoms[bi]
        if (!b) continue
        const s1 = v.modelToScreen({ x: a.x, y: a.y, z: a.z })
        const s2 = v.modelToScreen({ x: b.x, y: b.y, z: b.z })
        const d = distToSegment(px, py, s1.x, s1.y, s2.x, s2.y)
        if (d < bestD) {
          const oi = nbs.indexOf(bi)
          bestD = d
          best = {
            i: a.serial, j: b.serial, ei: a.elem || 'X', ej: b.elem || 'X',
            order: (a.bondOrder?.[oi] as number) || 1,
            mid: [(a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2] as V3,
          }
        }
      }
    }
    return best
  }

  // ---- Mouse / trackpad controls (configurable per control scheme) ----
  // Supported schemes: Blender (default), 3ds Max, Crystal viewer. The mapping below
  // decides which pointer button + modifier triggers rotate vs. pan, whether
  // the mouse wheel zooms, and which combo resets the view.
  const [scheme, setScheme] = useState<MoleculerControlScheme>(
    () => getUserPrefs().moleculerControlScheme || 'blender',
  )
  useEffect(() => {
    const sync = () => setScheme(getUserPrefs().moleculerControlScheme || 'blender')
    window.addEventListener(PREFS_CHANGED_EVENT, sync)
    return () => window.removeEventListener(PREFS_CHANGED_EVENT, sync)
  }, [])

  const CONTROL_SCHEMES: Record<MoleculerControlScheme, {
    rotateBtn: number; rotateAlt: boolean; rotateShift: boolean
    panBtn: number; panAlt: boolean; panShift: boolean
    wheelZoom: boolean
    resetBtn: number; resetAlt: boolean; resetShift: boolean
  }> = {
    blender: {
      rotateBtn: 1, rotateAlt: false, rotateShift: false, // middle
      panBtn: 2, panAlt: false, panShift: false,          // right
      wheelZoom: false,
      resetBtn: 1, resetAlt: true, resetShift: false,     // Alt+Middle
    },
    '3dsmax': {
      rotateBtn: 1, rotateAlt: true, rotateShift: false,  // Alt+Middle
      panBtn: 1, panAlt: false, panShift: false,          // middle
      wheelZoom: true,
      resetBtn: 2, resetAlt: true, resetShift: false,     // Alt+Right
    },
    vesta: {
      rotateBtn: 0, rotateAlt: false, rotateShift: false, // left-drag
      panBtn: 2, panAlt: false, panShift: false,          // right-drag
      wheelZoom: true,
      resetBtn: 1, resetAlt: true, resetShift: false,     // Alt+Middle
    },
  }

  const dragActionRef = useRef<'rotate' | 'pan' | null>(null)
  const movedRef = useRef(false)
  const startRef = useRef({ x: 0, y: 0 })
  // Rubber-band marquee in select mode: left-button drag draws a screen-space
  // rectangle and selects every visible atom whose projection falls inside.
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const marqueeStartRef = useRef<{ x: number; y: number } | null>(null)
  const cqRef = useRef<any>(null)
  const modelPosRef = useRef<any>(null)

  useEffect(() => {
    const host = hostRef.current
    const v = viewerRef.current
    if (!host || !v) return

    const getXY = (ev: MouseEvent) => ({ x: v.getX(ev), y: v.getY(ev) })

    const rotateBy = (dxr: number, dyr: number) => {
      const r = Math.hypot(dxr, dyr)
      if (r === 0) return
      const rs = Math.sin((r * Math.PI)) / r
      v.dq.x = Math.cos(r * Math.PI)
      v.dq.y = 0
      v.dq.z = rs * dxr
      v.dq.w = -rs * dyr
      const cq = cqRef.current ?? v.rotationGroup.quaternion.clone()
      v.rotationGroup.quaternion.set(1, 0, 0, 0)
      v.rotationGroup.quaternion.multiply(v.dq)
      v.rotationGroup.quaternion.multiply(cq)
      v.show()
    }
    const panBy = (dxPx: number, dyPx: number) => {
      const ratioX = v.renderer.getXRatio()
      const ratioY = v.renderer.getYRatio()
      const t = v.screenOffsetToModel(ratioX * dxPx, ratioY * dyPx)
      const base = modelPosRef.current ?? v.modelGroup.position.clone()
      v.modelGroup.position.addVectors(base, t)
      v.show()
    }

    const onDown = (ev: MouseEvent) => {
      const sc = CONTROL_SCHEMES[scheme]
      const btn = ev.button
      // Reset view gesture (no drag).
      if (btn === sc.resetBtn && ev.altKey === sc.resetAlt && ev.shiftKey === sc.resetShift) {
        ev.preventDefault()
        ev.stopPropagation()
        v.zoomTo()
        v.rotationGroup.quaternion.set(
          STANDARD_RH_QUAT[0], STANDARD_RH_QUAT[1], STANDARD_RH_QUAT[2], STANDARD_RH_QUAT[3],
        )
        cqRef.current = null
        modelPosRef.current = null
        setMolZoomValue(1)
        v.show()
        dragActionRef.current = null
        movedRef.current = false
        return
      }
      const fragMode = modeRef.current === 'fragment'
      const selectMode = modeRef.current === 'select'
      let action: 'rotate' | 'pan' | null = null
      // In select mode the left button is reserved for click / marquee select,
      // even under the VESTA scheme (where left-drag normally rotates). VESTA
      // users can still rotate in select mode with middle-drag.
      const rotMatch = !(selectMode && btn === 0)
        && btn === sc.rotateBtn && ev.altKey === sc.rotateAlt && ev.shiftKey === sc.rotateShift
      const panMatch = btn === sc.panBtn && ev.altKey === sc.panAlt && ev.shiftKey === sc.panShift
      if (rotMatch) {
        // Blender extra: Shift+Middle pans instead of rotating.
        if (sc.rotateBtn === 1 && ev.shiftKey && scheme === 'blender') action = 'pan'
        else if (!fragMode || sc.rotateBtn !== 0) action = 'rotate'
      } else if (selectMode && sc.rotateBtn === 0 && btn === 1 && !ev.altKey && !ev.shiftKey) {
        action = 'rotate'
      } else if (panMatch) {
        action = 'pan'
      }
      if (action) {
        ev.preventDefault()
        ev.stopPropagation()
        dragActionRef.current = action
        movedRef.current = false
        startRef.current = getXY(ev)
        cqRef.current = v.rotationGroup.quaternion.clone()
        modelPosRef.current = v.modelGroup.position.clone()
        return
      }
      if (btn === 0) {
        // Selection / placement button (click or marquee drag).
        ev.preventDefault()
        ev.stopPropagation()
        movedRef.current = false
        startRef.current = getXY(ev)
        marqueeStartRef.current = selectMode ? getXY(ev) : null
        return
      }
      if (btn === 2) {
        ev.preventDefault()
        ev.stopPropagation()
      }
    }

    const onMove = (ev: MouseEvent) => {
      // Defensive: if no mouse button is held, any in-progress drag must have
      // ended without a mouseup (e.g. released outside the canvas) — stop it.
      if (ev.buttons === 0) {
        dragActionRef.current = null
        if (marqueeStartRef.current) { marqueeStartRef.current = null; setMarquee(null) }
        return
      }
      const action = dragActionRef.current
      const ms = marqueeStartRef.current
      if (!action && ms && modeRef.current === 'select') {
        const p = getXY(ev)
        const dx = p.x - ms.x, dy = p.y - ms.y
        if (Math.hypot(dx, dy) > 4) {
          movedRef.current = true
          ev.stopPropagation()
          ev.preventDefault()
          const off = v.canvasOffset()
          setMarquee({
            x: Math.min(ms.x, p.x) - off.left,
            y: Math.min(ms.y, p.y) - off.top,
            w: Math.abs(dx),
            h: Math.abs(dy),
          })
        }
        return
      }
      if (!action) return
      ev.stopPropagation()
      ev.preventDefault()
      movedRef.current = true
      const p = getXY(ev)
      const dx = (p.x - startRef.current.x) / v.WIDTH
      const dy = (p.y - startRef.current.y) / v.HEIGHT
      const ratioX = v.renderer.getXRatio()
      const ratioY = v.renderer.getYRatio()
      if (action === 'rotate') rotateBy(dx * ratioX, dy * ratioY)
      else panBy(p.x - startRef.current.x, p.y - startRef.current.y)
    }

    const onUp = (ev: MouseEvent) => {
      if (ev.button === 0) {
        ev.stopPropagation()
        ev.preventDefault()
        const ms = marqueeStartRef.current
        marqueeStartRef.current = null
        setMarquee(null)
        if (modeRef.current === 'fragment') {
          if (!movedRef.current) {
            const f = armedRef.current
            if (!f) setMode('select')
            else {
              const atomPick = pickAtom(ev)
              if (atomPick) addFragment(f, 'atom', atomPick)
              else {
                const bondPick = pickBond(ev)
                if (bondPick) addFragment(f, 'bond', bondPick)
                else {
                  const p = clickWorldPoint(ev)
                  if (p) addFragment(f, 'empty', p)
                }
              }
            }
          }
          dragActionRef.current = null
          return
        }
        if (ms && movedRef.current && modeRef.current === 'select') {
          const p = getXY(ev)
          const minX = Math.min(ms.x, p.x), maxX = Math.max(ms.x, p.x)
          const minY = Math.min(ms.y, p.y), maxY = Math.max(ms.y, p.y)
          const s = viewRef.current
          const orig = origSerialsRef.current
          const picked = new Set<number>()
          for (const a of (modelRef.current?.atoms || []) as any[]) {
            if (typeof a.x !== 'number') continue
            if (orig.size > 0 && !orig.has(a.serial) && s.showBoundaryAtoms === false) continue
            if (s.atomOverrides[a.serial]?.visible === false) continue
            const sp = v.modelToScreen({ x: a.x, y: a.y, z: a.z })
            if (Number.isFinite(sp?.x) && Number.isFinite(sp?.y)
              && sp.x >= minX && sp.x <= maxX && sp.y >= minY && sp.y <= maxY) {
              picked.add(a.serial as number)
            }
          }
          selectedBondsRef.current = new Set()
          const additive = ev.shiftKey || ev.ctrlKey || ev.metaKey
          selectedRef.current = additive
            ? new Set([...selectedRef.current, ...picked])
            : picked
          syncActiveAtom()
          applyAllStyles(v)
          rebuildScene(v)
          persistView()
          consoleLog(`Marquee selected ${picked.size} atom(s)`)
          dragActionRef.current = null
          return
        }
        if (!movedRef.current) {
          const pick = pickAtom(ev)
          if (pick) handlePick(pick, ev.shiftKey || ev.ctrlKey || ev.metaKey)
          else {
            // No atom hit — try picking a bond
            const bp = pickBond(ev)
            if (bp) handleBondPick(bp, ev.shiftKey || ev.ctrlKey || ev.metaKey)
            else if (modeRef.current === 'select') clearSelection()
          }
        }
        dragActionRef.current = null
        return
      }
      if (dragActionRef.current != null) {
        ev.stopPropagation()
        ev.preventDefault()
        dragActionRef.current = null
      }
    }

    const onWheel = (ev: WheelEvent) => {
      const sc = CONTROL_SCHEMES[scheme]
      const isPinch = ev.ctrlKey
      const isMouseWheel = ev.deltaMode !== 0 || Math.abs(ev.deltaY) >= 50
      const isTrackpad = !isPinch && !isMouseWheel
      if (isPinch) {
        ev.preventDefault()
        ev.stopPropagation()
        molZoomBy(Math.exp(-ev.deltaY * 0.008))
        return
      }
      if (isMouseWheel && sc.wheelZoom) {
        ev.preventDefault()
        ev.stopPropagation()
        molZoomBy(Math.exp(-ev.deltaY * 0.01))
        return
      }
      if (isTrackpad) {
        ev.preventDefault()
        ev.stopPropagation()
        cqRef.current = v.rotationGroup.quaternion.clone()
        modelPosRef.current = v.modelGroup.position.clone()
        if (ev.shiftKey) panBy(-ev.deltaX, -ev.deltaY)
        else rotateBy((ev.deltaX / v.WIDTH) * v.renderer.getXRatio(), (ev.deltaY / v.HEIGHT) * v.renderer.getYRatio())
        return
      }
      // Mouse wheel while wheelZoom is disabled (Blender): ignore.
    }

    const onCtx = (ev: MouseEvent) => {
      ev.preventDefault()
      ev.stopPropagation()
    }

    // ---- Touch (mobile): one-finger rotate, two-finger pinch-zoom + pan ----
    type TouchMode = 'none' | 'rotate' | 'pinch'
    let touchMode: TouchMode = 'none'
    let touchLast = { x: 0, y: 0 }
    let touchDist = 0
    let touchMid: { x: number; y: number } | null = null
    const onTouchStart = (ev: TouchEvent) => {
      if (!useResponsiveStore.getState().isTouch) return
      const t = ev.touches
      if (t.length === 1) {
        touchMode = 'rotate'
        touchLast = { x: t[0].clientX, y: t[0].clientY }
      } else if (t.length >= 2) {
        touchMode = 'pinch'
        const [a, b] = [t[0], t[1]]
        touchDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
        touchMid = { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 }
      }
      ev.preventDefault()
    }
    const onTouchMove = (ev: TouchEvent) => {
      if (!useResponsiveStore.getState().isTouch || touchMode === 'none') return
      const t = ev.touches
      if (touchMode === 'rotate' && t.length === 1) {
        const x = t[0].clientX
        const y = t[0].clientY
        const dx = (x - touchLast.x) / v.WIDTH
        const dy = (y - touchLast.y) / v.HEIGHT
        rotateBy(dx * v.renderer.getXRatio(), dy * v.renderer.getYRatio())
        touchLast = { x, y }
      } else if (touchMode === 'pinch' && t.length >= 2) {
        const [a, b] = [t[0], t[1]]
        const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
        const mid = { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 }
        if (touchDist > 0) {
          molZoomBy(dist / touchDist)
        }
        if (touchMid) panBy(mid.x - touchMid.x, mid.y - touchMid.y)
        touchDist = dist
        touchMid = mid
      }
      ev.preventDefault()
    }
    const onTouchEnd = (ev: TouchEvent) => {
      if (ev.touches.length === 0) {
        touchMode = 'none'
        touchDist = 0
        touchMid = null
      } else if (ev.touches.length === 1) {
        touchMode = 'rotate'
        touchLast = { x: ev.touches[0].clientX, y: ev.touches[0].clientY }
        touchDist = 0
        touchMid = null
      }
    }
    host.addEventListener('touchstart', onTouchStart, { passive: false, capture: true } as EventListenerOptions)
    host.addEventListener('touchmove', onTouchMove, { passive: false, capture: true } as EventListenerOptions)
    host.addEventListener('touchend', onTouchEnd, { passive: false, capture: true } as EventListenerOptions)
    host.addEventListener('touchcancel', onTouchEnd, { passive: false, capture: true } as EventListenerOptions)

    host.addEventListener('mousedown', onDown, true)
    host.addEventListener('mousemove', onMove, true)
    host.addEventListener('mouseup', onUp, true)
    host.addEventListener('wheel', onWheel, { capture: true, passive: false })
    host.addEventListener('contextmenu', onCtx, true)

    const onKey = (ev: KeyboardEvent) => {
      const key = ev.key.toLowerCase()
      // Ignore if user is typing in an input/textarea
      const tag = (ev.target as HTMLElement)?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea') return
      if (key === 's') setMode('select')
      else if (key === 'd') setMode('distance')
      else if (key === 'a') setMode('angle')
      else if (key === 'w') setMode('dihedral')
      else if (key === 'escape' && armedRef.current) { armFragment(null); ev.preventDefault(); ev.stopPropagation(); return }
      else return
      ev.preventDefault()
      ev.stopPropagation()
    }
    window.addEventListener('keydown', onKey)

    return () => {
      host.removeEventListener('touchstart', onTouchStart, { capture: true } as EventListenerOptions)
      host.removeEventListener('touchmove', onTouchMove, { capture: true } as EventListenerOptions)
      host.removeEventListener('touchend', onTouchEnd, { capture: true } as EventListenerOptions)
      host.removeEventListener('touchcancel', onTouchEnd, { capture: true } as EventListenerOptions)
      host.removeEventListener('mousedown', onDown, true)
      host.removeEventListener('mousemove', onMove, true)
      host.removeEventListener('mouseup', onUp, true)
      host.removeEventListener('wheel', onWheel, { capture: true })
      host.removeEventListener('contextmenu', onCtx, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [status, scheme])

  // ---- Mount: create viewer + load saved/default model -----------------
  useEffect(() => {
    let cancelled = false
    let viewer: any
    const mountDocId = docId
    ;(async () => {
      try {
        const mod = await import('3dmol')
        const $3Dmol: any = (mod as any).default ?? mod
        $3dmolRef.current = $3Dmol
        if (cancelled || !hostRef.current) return
        const savedDoc = readMoleculeFields(useProjectStore.getState().docs[docId]?.molecule)
        const text = savedDoc?.text ?? DEFAULT_MOL
        const format = savedDoc?.format ?? DEFAULT_MOL_FORMAT
        // Re-resolve a saved *auto* background to the current theme; only a
        // genuine custom colour (e.g. a picked red) is preserved verbatim.
        const initialBg = isAutoBgColor(savedDoc?.view?.bgColor)
          ? defaultSceneBg()
          : (savedDoc?.view?.bgColor as string)
        viewer = $3Dmol.createViewer(hostRef.current, {
          backgroundColor: initialBg,
          preserveDrawingBuffer: true,
          orthographic: true,
        })
        if (initialBg === 'transparent') applySceneBackground(viewer, initialBg)
        // Tame the Shift+middle-button pan sensitivity.
        try {
          const ctrl = viewer.getControl?.() ?? (viewer as any)._controls
          if (ctrl) {
            ctrl.panSpeed = (ctrl.panSpeed ?? 1.0) * 0.3
            ctrl.rotateSpeed = ctrl.rotateSpeed ?? 1.0
          }
        } catch {}
        // Enable 3Dmol's own outline shader material for SELECTION proxies only
        // (global outline stays disabled so normal geometry is unaffected).
        setupSelectionOutlineMaterial(viewer)
        try {
          const origGLRender = viewer.renderer.render.bind(viewer.renderer)
          viewer.renderer.render = (...args: any[]) => {
            for (const sh of viewer.shapes || []) {
              if (sh?.__cttOutline) {
                const mat = sh.renderedShapeObj?.children?.[0]?.material
                if (mat) mat.outline = true
              }
            }
            // Depth-tested labels sit on the camera-facing surface of their own
            // atom (not at its center, where the sphere's depth buffer would
            // hide them completely). Recompute the offset every render so it
            // tracks rotation/zoom while nearer atoms still occlude correctly.
            try {
              const cam = viewer.getView?.()
              if (isValidCamera(cam)) {
                const q = { x: cam[4], y: cam[5], z: cam[6], w: cam[7] }
                const dir = rotateByQuat({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, 0, 0, 1)
                for (const l of viewer.labels || []) {
                  const base = l.__cttLabelBase
                  if (!base) continue
                  const off = l.__cttLabelOffset ?? 0.12
                  l.sprite.position.set(base.x + dir.x * off, base.y + dir.y * off, base.z + dir.z * off)
                }
              }
            } catch { /* noop */ }
            const ret = origGLRender(...args)
            // Keep the real 3D compass synchronized with the main camera on
            // every render (drag, wheel, zoomTo, setView, spin, frame change).
            if (axesViewerRef.current && viewRef.current?.showAxes) syncAxes3D()
            return ret
          }
        } catch (e) {
          console.warn('[Moleculer] selection outline setup failed', e)
        }
        viewerRef.current = viewer
        if (compassHostRef.current) {
          const axesViewer = $3Dmol.createViewer(compassHostRef.current, {
            backgroundColor: 'transparent',
            preserveDrawingBuffer: true,
            orthographic: true,
          })
          try {
            axesViewer.setBackgroundColor(0x000000, 0)
            if (axesViewer.config) axesViewer.config.backgroundAlpha = 0
          } catch {}
          axesViewerRef.current = axesViewer
        }
        if (savedDoc?.view) applyMlclView(savedDoc.view)
        // Apply any saved rendering style (outline / AO) on the freshly created viewer.
        applyRenderStyle(viewerRef.current, viewRef.current.renderStyle, viewRef.current.outlineColor, viewRef.current.outlineWidth)
        await loadModel(text, format, true, savedDoc?.bonds)
        setStatus('ready')
      } catch (e) {
        console.error('3Dmol load failed', e)
        if (!cancelled) setStatus('error')
      }
    })();
    return () => {
      cancelled = true
      try {
        // Only persist when viewer is ready (not StrictMode double-mount /
        // uninitialized) and docId is unchanged; avoids overwriting the correct
        // molecule state in the store with stale init data
        if (mountDocId === docId && viewerRef.current != null) persistView(true)
        try { axesViewerRef.current?.clear?.() } catch {}
        axesViewerRef.current = null
        viewerRef.current?.clear?.()
        viewerRef.current = null
      } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
    };
  }, [docId])

  // Reload the model whenever this doc's stored molecule changes externally
  // (e.g. another Sketcher's "Export to Moleculer", or Undo/Redo restoring a
  // Boundary/cutoff/display view). Compare against the LIVE viewer state rather
  // than a previous store snapshot: our own persistView() writes the same text
  // and scene fields back, so those must be ignored (otherwise they would
  // rebuild the scene twice and wipe density/ellipsoid geometry).
  const moleculeDocRaw = useProjectStore((s) => s.docs[docId]?.molecule)
  // Memoize on the store reference: readMoleculeFields builds a fresh object
  // every call, which would make the external-change effect below fire on
  // EVERY render and revert in-progress slider edits before their pointerUp
  // persistence lands.
  const moleculeDoc = useMemo(() => readMoleculeFields(moleculeDocRaw), [moleculeDocRaw])
  useEffect(() => {
    if (!moleculeDoc || viewerRef.current == null) return
    const ownText = savedModel.current.text === moleculeDoc.text
      && savedModel.current.format === moleculeDoc.format
    const ownView = viewSceneSignature(viewRef.current as unknown as MoleculeView)
      === viewSceneSignature(moleculeDoc.view)
    if (ownText && ownView) return
    if (ownText) {
      // View-only external change (Undo/Redo of Boundary, cutoff planes, style…):
      // apply the restored view BEFORE loadModel so the scene is rebuilt with
      // the restored boundary/cutoff, keeping the camera where the user left it.
      if (moleculeDoc.view) applyMlclView(moleculeDoc.view)
      loadModel(moleculeDoc.text, moleculeDoc.format, true, moleculeDoc.bonds, true, true)
    } else {
      savedModel.current = { text: moleculeDoc.text, format: moleculeDoc.format, bonds: moleculeDoc.bonds }
      loadModel(moleculeDoc.text, moleculeDoc.format, true, moleculeDoc.bonds)
      if (moleculeDoc.view) applyMlclView(moleculeDoc.view)
    }
    // Push a fresh thumbnail to any linked canvas figures so they stay in sync
    // when this molecule changes (e.g. re-imported from Sketcher). The 3D
    // viewer is alive here, so we can re-capture. Debounced to let 3Dmol settle.
    const t = setTimeout(() => {
      const v = viewerRef.current
      if (!v) return
      const u = captureImage('fullwindow', 0, 0, false, moleculeMargin / 100, transparentExport)
      if (u) moleculerLinkBus.emitThumb(docId, u)
    }, 350)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moleculeDoc])

  // Let a canvas "Update now" button ask this (still-alive) viewer to recapture.
  useEffect(() => {
    return moleculerLinkBus.onRecapture((id) => {
      if (id !== docId || viewerRef.current == null) return
      const u = captureImage('fullwindow', 0, 0, false, moleculeMargin / 100, transparentExport)
      if (u) moleculerLinkBus.emitThumb(docId, u)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, moleculeMargin, transparentExport])

  // Cmd/Ctrl+E → quick PNG export
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'e') {
        e.preventDefault()
        const uri = captureImage('fullwindow', 0, 0, false, moleculeMargin / 100, transparentExport)
        if (!uri) return
        const a = document.createElement('a')
        a.href = uri
        a.download = `molecule_${docId.slice(-4)}.png`
        a.click()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // ---- Style / display handlers ----------------------------------------
  // Apply the chosen rendering style (outline) on the live 3Dmol viewer. It is
  // a renderer-level flag toggled via setViewStyle, so it survives
  // rebuildScene()/render() and needs no geometry rebuild.
  const applyRenderStyle = (v: any, style: RenderStyleKey, outlineColor: string, outlineWidth: number) => {
    if (!v) return
    const useOutline = style === 'outline'
    const params: any = {
      style: useOutline ? 'outline' : '',
      color: outlineColor,
    }
    if (useOutline) params.width = outlineWidth
    try { v.setViewStyle(params) } catch (e) { console.warn('[Moleculer] setViewStyle failed', e) }
    // Switching back from the global "Outline" render style resets the outline
    // shader material; restore the selection-only orange contour parameters.
    if (!useOutline) setupSelectionOutlineMaterial(v)
    try { v.render() } catch {}
  }

  const onRenderStyleChange = (key: RenderStyleKey) => {
    setView({ renderStyle: key })
    const vs = viewRef.current
    applyRenderStyle(viewerRef.current, key, vs.outlineColor, vs.outlineWidth)
    persistView()
  }
  const onOutlineColorChange = (c: string) => {
    setView({ outlineColor: c })
    const vs = viewRef.current
    applyRenderStyle(viewerRef.current, vs.renderStyle, c, vs.outlineWidth)
    persistView()
  }
  const onOutlineWidthChange = (w: number) => {
    setView({ outlineWidth: w })
    const vs = viewRef.current
    applyRenderStyle(viewerRef.current, vs.renderStyle, vs.outlineColor, w)
    persistView()
  }
  const onStyleChange = (key: StyleKey) => { setView({ style: key }); applyAllStyles(viewerRef.current); rebuildScene(); persistView() }
  const onAtomScale = (val: number) => { setView({ atomScale: val }); applyAllStyles(viewerRef.current) }
  const onBondRadius = (val: number) => { setView({ bondRadius: val }); applyAllStyles(viewerRef.current); rebuildScene() }
  const onColorScheme = (val: ColorScheme) => { setView({ colorScheme: val }); applyAllStyles(viewerRef.current); rebuildScene(); persistView() }
  const onUniformColor = (c: string) => { setView({ uniformColor: c }); applyAllStyles(viewerRef.current); rebuildScene(); persistView() }
  const onToggleUnitCell = () => { const next = !ui.showUnitCell; setView({ showUnitCell: next }); rebuildScene(); persistView() }
  const onToggleAxes = () => {
    const next = !ui.showAxes
    setView({ showAxes: next })
    if (next) rebuildAxes3D()
    rebuildScene()
    persistView()
  }
  const onAxesScale = (s: number) => {
    setView({ axesScale: clampAxesScale(s) })
    if (viewRef.current?.showAxes) rebuildAxes3D()
  }
  const onToggleBoundaryAtoms = () => {
    const next = !ui.showBoundaryAtoms
    setView({ showBoundaryAtoms: next })
    applyAllStyles(viewerRef.current)
    computeInfo(viewerRef.current)
    rebuildScene()
    persistView()
  }
  const onToggleAtomLabels = () => { const next = !ui.showAtomLabels; setView({ showAtomLabels: next }); rebuildScene(); persistView() }
  const onToggleAtomIndices = () => { const next = !ui.showAtomIndices; setView({ showAtomIndices: next }); rebuildScene(); persistView() }
  const onToggleAtoms = () => { const next = !ui.showAtoms; setView({ showAtoms: next }); applyAllStyles(viewerRef.current); persistView() }
  const onToggleBonds = () => { const next = !ui.showBonds; setView({ showBonds: next }); applyAllStyles(viewerRef.current); rebuildScene(); persistView() }
  // Toggle a single bond's visibility from the Outliner. Checking a bond while
  // "Show bonds" is off means "uncheck all → pick this one": re-enable the
  // parent switch and hide all other bonds.
  const toggleBond = (key: string, visible: boolean) => {
    const next = { ...viewRef.current.bondVis }
    const parentOff = viewRef.current.showBonds === false
    if (visible && parentOff) {
      for (const b of bondsListRef.current) {
        const k = b.i < b.j ? `${b.i}-${b.j}` : `${b.j}-${b.i}`
        if (k !== key) next[k] = false
      }
      delete next[key]
      setView({ showBonds: true, bondVis: next })
    } else {
      if (visible) delete next[key]
      else next[key] = false
      setView({ bondVis: next })
    }
    rebuildScene()
    persistView()
  }
  const onTogglePolyhedra = () => { const next = !ui.showPolyhedra; setView({ showPolyhedra: next }); rebuildScene(); persistView() }
  /** Toggle a single coordination polyhedron from the Outliner. */
  const togglePolyVisible = (serial: number, visible: boolean) => {
    const next = { ...viewRef.current.polyVis }
    const parentOff = viewRef.current.showPolyhedra === false
    if (visible && parentOff) {
      for (const p of polyCentersRef.current) {
        if (p.serial !== serial) next[p.serial] = false
      }
      delete next[serial]
      setView({ showPolyhedra: true, polyVis: next })
    } else {
      if (visible) delete next[serial]
      else next[serial] = false
      setView({ polyVis: next })
    }
    rebuildScene()
    persistView()
  }
  const onToggleThermalEllipsoids = () => {
    const next = !ui.showThermalEllipsoids
    setView({ showThermalEllipsoids: next })
    applyAllStyles(viewerRef.current)
    rebuildScene()
    persistView()
  }
  const onEllipsoidProbability = (p: number) => {
    setView({ ellipsoidProbability: p })
    rebuildScene()
    persistView()
  }
  const onToggleSpin = (next: boolean) => {
    setView({ spin: next })
    persistView()
    const v = viewerRef.current
    if (!v) return
    if (next) v.spin(true, ui.spinSpeed)
    else v.spin(false)
  }
  const onSpinSpeed = (s: number) => {
    setView({ spinSpeed: s })
    const v = viewerRef.current
    if (v && ui.spin) v.spin(true, s)
  }
  const onBgChange = (c: string) => {
    if (c !== 'transparent') bgFallbackRef.current = c
    setView({ bgColor: c })
    persistView()
    const v = viewerRef.current
    if (!v) return
    applySceneBackground(v, c)
    v.render()
  }
  const onResetView = () => { const v = viewerRef.current; if (v) { v.zoomTo(); v.render(); setMolZoomValue(1) } }
  // Reset to the canonical right-handed view (X→right, Y→up, Z→out of screen,
  // tilted so all three 3D compass arrows stay visible) AND refit/centre the
  // model, so the button always produces a visible reset even if the view was
  // already near this orientation but zoomed/panned.
  const onResetToRH = () => {
    const v = viewerRef.current
    if (!v) return
    try {
      v.zoomTo()
      const cur = v.getView()
      if (isValidCamera(cur)) {
        const clean = cur.slice()
        clean[4] = STANDARD_RH_QUAT[0]
        clean[5] = STANDARD_RH_QUAT[1]
        clean[6] = STANDARD_RH_QUAT[2]
        clean[7] = STANDARD_RH_QUAT[3]
        v.setView(clean)
      }
    } catch { /* noop */ }
    cqRef.current = null
    modelPosRef.current = null
    setMolZoomValue(1)
    v.render()
  }

  // ---- VESTA-style Orientation dialog -----------------------------------
  // VESTA's projection vector points FROM the viewpoint TO the screen, i.e.
  // opposite to camera +Z (which points toward the viewer). In [uvw] mode the
  // projection is a direct lattice vector and the upward vector is a
  // reciprocal vector (h k l)*; in (hkl) mode the two swap. hu+kv+lw = 0 is
  // required for a user-specified upward vector, else VESTA picks one.
  const openOrientation = () => {
    const q = currentCamQuat(viewerRef.current)
    const cell = cellRef.current && isValidCell(cellRef.current) ? cellRef.current : null
    // Scale to the dominant component = 1 so axis views show clean integers
    // (e.g. lattice [0,0,-1/6] for a 6 Å c axis becomes [0,0,-1]).
    const toTriple = (p: Triple3): [string, string, string] =>
      [orientFmt(p[0]), orientFmt(p[1]), orientFmt(p[2])]
    const idx = currentOrientationIndices(q, cell, orientationMode)
    setOrientProj(toTriple(idx.proj))
    setOrientUp(toTriple(idx.up))
    setOrientCam(q)
    setOrientAutoUp(false)
    setOrientError('')
    setOrientationOpen(true)
  }
  openOrientationRef.current = openOrientation

  const applyOrientation = () => {
    const v: any = viewerRef.current
    if (!v) return
    const cell = cellRef.current && isValidCell(cellRef.current) ? cellRef.current : null
    const p = orientProj.map((s) => Number(s) || 0) as Triple3
    const u = orientUp.map((s) => Number(s) || 0) as Triple3
    const projCart = orientationMode === 'uvw'
      ? orientLatticeVec(cell, p[0], p[1], p[2])
      : orientRecipVec(cell, p[0], p[1], p[2])
    const upCart = orientationMode === 'uvw'
      ? orientRecipVec(cell, u[0], u[1], u[2])
      : orientLatticeVec(cell, u[0], u[1], u[2])
    const projNorm = Math.hypot(projCart[0], projCart[1], projCart[2])
    const upNorm = Math.hypot(upCart[0], upCart[1], upCart[2])
    if (projNorm < 1e-9) {
      setOrientError(t('moleculer.orientation.invalid'))
      return
    }
    setOrientError('')
    // Camera +Z points toward the viewer; VESTA's projection points into the screen.
    const zCam = v3Unit([-projCart[0] / projNorm, -projCart[1] / projNorm, -projCart[2] / projNorm])
    const mixedDot = projCart[0] * upCart[0] + projCart[1] * upCart[1] + projCart[2] * upCart[2]
    let yRaw: Triple3
    let autoUp = false
    if (upNorm > 1e-9 && Math.abs(mixedDot) <= 1e-4 * upNorm * projNorm) {
      yRaw = [upCart[0] / upNorm, upCart[1] / upNorm, upCart[2] / upNorm]
    } else {
      // Upward vector omitted or failing hu+kv+lw=0 → pick the least-aligned basis axis.
      autoUp = true
      const candidates: Triple3[] = cell
        ? [
            orientLatticeVec(cell, 0, 1, 0), orientLatticeVec(cell, 0, 0, 1), orientLatticeVec(cell, 1, 0, 0),
            orientRecipVec(cell, 0, 1, 0), orientRecipVec(cell, 0, 0, 1), orientRecipVec(cell, 1, 0, 0),
          ]
        : [[0, 1, 0], [0, 0, 1], [1, 0, 0]]
      let best = Infinity
      yRaw = [0, 1, 0]
      for (const cand of candidates) {
        const cn = v3Unit(cand)
        const score = Math.abs(cn[0] * zCam[0] + cn[1] * zCam[1] + cn[2] * zCam[2])
        if (score < best) { best = score; yRaw = cn }
      }
      if (best > 0.999) yRaw = Math.abs(zCam[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0]
    }
    const d = yRaw[0] * zCam[0] + yRaw[1] * zCam[1] + yRaw[2] * zCam[2]
    const yCam = v3Unit([yRaw[0] - d * zCam[0], yRaw[1] - d * zCam[1], yRaw[2] - d * zCam[2]])
    // Right-handed camera basis: xCam = yCam × zCam  ⇒  xCam × yCam = zCam.
    const xCam = v3Unit([
      yCam[1] * zCam[2] - yCam[2] * zCam[1],
      yCam[2] * zCam[0] - yCam[0] * zCam[2],
      yCam[0] * zCam[1] - yCam[1] * zCam[0],
    ])
    // Quaternion of R (rows = xCam, yCam, zCam), the model→camera rotation.
    const m00 = xCam[0], m01 = xCam[1], m02 = xCam[2]
    const m10 = yCam[0], m11 = yCam[1], m12 = yCam[2]
    const m20 = zCam[0], m21 = zCam[1], m22 = zCam[2]
    const tr = m00 + m11 + m22
    let q: Q4
    if (tr > 0) {
      const s = Math.sqrt(tr + 1) * 2
      q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4]
    } else if (m00 > m11 && m00 > m22) {
      const s = Math.sqrt(1 + m00 - m11 - m22) * 2
      q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]
    } else if (m11 > m22) {
      const s = Math.sqrt(1 + m11 - m00 - m22) * 2
      q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s]
    } else {
      const s = Math.sqrt(1 + m22 - m00 - m11) * 2
      q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s]
    }
    const cur = v.getView()
    if (isValidCamera(cur)) {
      const next = cur.slice(0, 4)
      next.push(q[0], q[1], q[2], q[3])
      try { v.setView(next) } catch { /* noop */ }
    } else {
      try { v.rotationGroup.quaternion.set(q[0], q[1], q[2], q[3]) } catch { /* noop */ }
    }
    cqRef.current = null
    setOrientAutoUp(autoUp)
    setOrientCam(q)
    v.render()
  }

  const setMode = (m: MeasureMode) => {
    modeRef.current = m
    setMeasureMode(m)
    setArmedFragment(null)
    armedRef.current = null
    pendingRef.current = []
    setPendingCount(0)
    applyAllStyles(viewerRef.current)
    consoleLog(`Mode: ${MEASURE_TITLE[m]}`)
  }
  // Arm a fragment from the toolbox. While armed, clicking the scene applies
  // it (atom = substitute/attach, bond = insert, empty = add standalone).
  const armFragment = (f: ArmedFrag | null) => {
    armedRef.current = f
    setArmedFragment(f)
    setFragMenu(null)
    if (f) {
      modeRef.current = 'fragment'
      setMeasureMode('fragment')
      applyAllStyles(viewerRef.current)
      const label = f.kind === 'element' ? f.tpl.label : f.value
      consoleLog(`Fragment armed: ${f.kind === 'element' ? 'Element' : 'Ring'} ${label} — click an atom (substitute/attach), a bond (insert), or empty space (add)`)
    } else {
      setMode('select')
    }
  }
  const clearMeasurements = () => {
    measurementsRef.current = []
    setMeasurements([])
    pendingRef.current = []
    setPendingCount(0)
    rebuildScene()
  }
  const removeMeasurement = (id: number) => {
    measurementsRef.current = measurementsRef.current.filter((m) => m.id !== id)
    setMeasurements(measurementsRef.current)
    rebuildScene()
  }

  // ---- Per-atom override (Outliner property editor) --------------------
  const setAtomOverride = (serial: number, patch: { color?: string; scale?: number; visible?: boolean }) => {
    const cur = viewRef.current.atomOverrides[serial] || {}
    const next = { ...viewRef.current.atomOverrides, [serial]: { ...cur, ...patch } }
    setView({ atomOverrides: next })
    applyAllStyles(viewerRef.current)
  }
  /** Atom serials currently listed in the Outliner (respects boundary toggle). */
  const outlinerAtomSerials = (): number[] => {
    const orig = origSerialsRef.current
    const hideBoundary = viewRef.current.showBoundaryAtoms === false && orig.size > 0
    return atomsList
      .filter((a) => !hideBoundary || orig.has(a.serial))
      .map((a) => a.serial)
  }
  const toggleAtomVisible = (serial: number, visible: boolean) => {
    const next = { ...viewRef.current.atomOverrides }
    const parentOff = viewRef.current.showAtoms === false
    if (visible && parentOff) {
      // "Uncheck all → pick this atom": turn the master switch back on with
      // only this atom visible.
      for (const s of outlinerAtomSerials()) {
        if (s !== serial) next[s] = { ...(next[s] || {}), visible: false }
      }
      if (next[serial]) delete next[serial].visible
      setView({ showAtoms: true, atomOverrides: next })
    } else {
      next[serial] = { ...(next[serial] || {}), visible }
      setView({ atomOverrides: next })
    }
    applyAllStyles(viewerRef.current)
    rebuildScene()
    persistView()
  }
  /** Bulk visibility update for an Outliner element group (single rebuild). */
  const setAtomsVisible = (serials: Array<number | string>, visible: boolean) => {
    const next = { ...viewRef.current.atomOverrides }
    const parentOff = viewRef.current.showAtoms === false
    const picked = new Set(serials.map(Number))
    if (visible && parentOff) {
      // "Uncheck all → pick this element group": master switch on, only this
      // group's atoms visible.
      for (const s of outlinerAtomSerials()) {
        if (!picked.has(s)) next[s] = { ...(next[s] || {}), visible: false }
      }
      for (const k of picked) {
        if (next[k]) delete next[k].visible
      }
      setView({ showAtoms: true, atomOverrides: next })
    } else {
      for (const s of serials) {
        const k = Number(s)
        next[k] = { ...(next[k] || {}), visible }
      }
      setView({ atomOverrides: next })
    }
    applyAllStyles(viewerRef.current)
    rebuildScene()
    persistView()
  }
  const activeOverride = activeAtom != null ? viewRef.current.atomOverrides[activeAtom] : undefined
  const effectiveColor = (elem: string, serial: number) => {
    const ov = viewRef.current.atomOverrides[serial]
    if (ov?.color) return ov.color
    if (ui.colorScheme === 'uniform') return ui.uniformColor
    return cpkColor(elem)
  }
  // After an atom's element changes, move each bonded neighbour to the
  // element-appropriate bond length (along the existing bond direction). This
  // keeps the *existing* bonds chemically sensible instead of leaving them at
  // the old element's length. e.g. turning a C in a C–C bond into O should
  // shorten that bond to the C–O distance.
  const rescaleBondedNeighbors = (serial: number) => {
    const model: any = modelRef.current
    const center = findAtom(serial)
    if (!model || !center) return
    const ce = (center.elem || 'C').toUpperCase()
    for (const bi of (center.bonds || [])) {
      const nb = model.atoms[bi]
      if (!nb) continue
      const d = vsub([nb.x, nb.y, nb.z], [center.x, center.y, center.z])
      const len = vlen(d)
      if (len < 1e-6) continue
      const newLen = bondLength(ce, (nb.elem || 'C').toUpperCase())
      const dir = vscale(vunit(d), newLen)
      nb.x = center.x + dir[0]
      nb.y = center.y + dir[1]
      nb.z = center.z + dir[2]
    }
  }

  // Change the element of an atom in the live 3Dmol model, then re-serialize
  // the structure block so the change persists in the document / .mlcl export.
  const changeAtomElement = (serial: number, newElem: string) => {
    const v: any = viewerRef.current
    const model: any = modelRef.current
    if (!v || !model || !model.atoms) return
    const atom: any = model.atoms.find((x: any) => x.serial === serial)
    if (!atom) return
    const elem = newElem.trim()
    if (!elem) return
    if ((atom.elem || '').toUpperCase() === elem.toUpperCase()) return
    atom.elem = elem
    rescaleBondedNeighbors(serial)
    const edited = serializeEditedModel('ChemThisTry element change', savedModel.current.bonds)
    savedModel.current = edited
    computeInfo(v)
    applyAllStyles(v)
    rebuildScene(v)
    setSourceText(edited.text)
    persistView()
    consoleLog(`Changed atom ${serial} → ${elem}`)
  }

  // ---- Fragment builder (GaussView-style Element / Ring Fragments) -------
  const findAtom = (serial: number): any | undefined => {
    const model: any = modelRef.current
    return model?.atoms?.find((a: any) => a.serial === serial)
  }
  // Wire (or remove) a bond between two atoms by serial, updating both
  // per-atom `bonds`/`bondOrder` records that 3Dmol renders from.
  const wireBond = (s1: number, s2: number, order = 1) => {
    const a = findAtom(s1), b = findAtom(s2)
    if (!a || !b) return
    if (!a.bonds.includes(b.index)) { a.bonds.push(b.index); a.bondOrder.push(order) }
    if (!b.bonds.includes(a.index)) { b.bonds.push(a.index); b.bondOrder.push(order) }
  }
  const removeBond = (s1: number, s2: number) => {
    const a = findAtom(s1), b = findAtom(s2)
    if (!a || !b) return
    let i = a.bonds.indexOf(b.index); if (i >= 0) { a.bonds.splice(i, 1); a.bondOrder.splice(i, 1) }
    i = b.bonds.indexOf(a.index); if (i >= 0) { b.bonds.splice(i, 1); b.bondOrder.splice(i, 1) }
  }
  // Count an atom's non-H neighbours (its existing "real" bonds).
  const countNonHBonds = (serial: number): number => {
    const center = findAtom(serial)
    if (!center) return 0
    const atoms: any[] = modelRef.current?.atoms || []
    let n = 0
    for (const bi of (center.bonds || []) as number[]) {
      const nb = atoms[bi]
      if (nb && (nb.elem || '').toUpperCase() !== 'H') n++
    }
    return n
  }
  // All atoms reachable from `startSerial` without passing through
  // `excludeSerial` — i.e. the fragment on the far side of a cut bond.
  const subtreeExcluding = (excludeSerial: number, startSerial: number): any[] => {
    const atoms: any[] = modelRef.current?.atoms || []
    const start = atoms.find((a: any) => a.serial === startSerial)
    if (!start) return []
    const visited = new Set<number>([excludeSerial])
    const stack: any[] = [start]
    const out: any[] = []
    while (stack.length) {
      const cur = stack.pop()
      if (!cur || visited.has(cur.serial)) continue
      visited.add(cur.serial)
      out.push(cur)
      for (const bi of (cur.bonds || []) as number[]) {
        const nb = atoms[bi]
        if (nb && !visited.has(nb.serial)) stack.push(nb)
      }
    }
    return out
  }
  // Common tail for every structural edit: re-serialize (P1 CIF for periodic
  // structures, XYZ for non-periodic), refresh all derived state, redraw,
  // persist and log.
  const afterEdit = (msg: string) => {
    const v: any = viewerRef.current
    const model: any = modelRef.current
    if (!v || !model) return
    const edited = serializeEditedModel('ChemThisTry fragment', savedModel.current.bonds)
    savedModel.current = edited
    selectedRef.current = new Set()
    selectedBondsRef.current = new Set()
    setActiveAtom(null)
    computeInfo(v)
    applyAllStyles(v)
    rebuildScene(v)
    setSourceText(edited.text)
    persistView()
    notify?.(msg)
    consoleLog(msg)
  }
    // Place a ring (centred at origin in its local frame) into the scene.
  //  - attach (atom/bond target): anchor atom sits one element-appropriate
  //    bond length out along the outward direction; the flat ring extends away.
  //  - standalone (empty): centre the ring outside the molecule along +x.
  const addRing = (value: string, target: 'atom' | 'bond' | 'empty', data: any) => {
    const v: any = viewerRef.current
    const model: any = modelRef.current
    if (!v || !model || !model.atoms) return
    const ring = RING_LIBRARY[value]
    if (!ring) return
    const atoms: any[] = model.atoms
    let maxSerial = 0
    for (const a of atoms) if ((a.serial as number) > maxSerial) maxSerial = a.serial as number
    const n = ring.atoms.length
    const base = atoms.length
    const anchorSerial = maxSerial + 1
    let targetPos: V3 | null = null
    let anchorElem = 'C'
    if (target === 'atom') { targetPos = [data.x, data.y, data.z]; anchorElem = (data.elem || 'C') }
    else if (target === 'bond') { const a = findAtom(data.i); targetPos = a ? [a.x, a.y, a.z] : null; if (a) anchorElem = a.elem }
    const ringFirstElem = ring.atoms[0].elem || 'C'
    const anchorDist = bondLength(anchorElem, ringFirstElem)
    const worldPos: V3[] = []
    if (targetPos) {
      const dir = outwardDir(targetPos, model)
      const R = Math.hypot(ring.atoms[0].x, ring.atoms[0].y) // circumradius
      let u: V3, w: V3
      if (Math.abs(dir[2]) > 0.9) { u = [1, 0, 0]; w = [0, 1, 0] }
      else { u = vunit(vcross(dir, [0, 0, 1])); w = vunit(vcross(dir, u)) }
      const anchorWorld = vadd(targetPos, vscale(dir, anchorDist))
      const ringCenter = vsub(anchorWorld, vscale(u, R))
      for (const ra of ring.atoms) worldPos.push([ringCenter[0] + ra.x * u[0] + ra.y * w[0], ringCenter[1] + ra.x * u[1] + ra.y * w[1], ringCenter[2] + ra.x * u[2] + ra.y * w[2]])
    } else {
      // Place standalone at the clicked world point, lying in the camera-facing
      // plane so the ring faces the viewer. `data` carries the picked world
      // coord (see clickWorldPoint); fall back to a constant offset if absent.
      const c: V3 = (data && Array.isArray(data))
        ? (data as V3)
        : standaloneCenter(model, Math.hypot(ring.atoms[0].x, ring.atoms[0].y))
      // Camera-facing basis: u = screen-right, w = screen-up (so the ring is
      // upright). Derived from the Jacobian-inverted forward projector so it is
      // consistent with clickWorldPoint and robust to any model transform.
      const basis = cameraBasis(v, { x: c[0], y: c[1], z: c[2] }) ?? { rUnit: [1, 0, 0] as V3, dUnit: [0, 1, 0] as V3 }
      const { rUnit, dUnit } = basis
      const u = rUnit
      const w = [-dUnit[0], -dUnit[1], -dUnit[2]]
      for (const ra of ring.atoms) worldPos.push([c[0] + ra.x * u[0] + ra.y * w[0], c[1] + ra.x * u[1] + ra.y * w[1], c[2] + ra.x * u[2] + ra.y * w[2]])
    }
    const specs = ring.atoms.map((ra, k) => ({
      elem: ra.elem, x: worldPos[k][0], y: worldPos[k][1], z: worldPos[k][2],
      serial: maxSerial + k + 1, index: base + k, bonds: [] as number[], bondOrder: [] as number[],
    }))
    console.log(`[Moleculer] addRing ${value} @`, target === 'empty' ? `(${worldPos[0][0].toFixed(2)}, ${worldPos[0][1].toFixed(2)}, ${worldPos[0][2].toFixed(2)})` : target, 'atoms now', atoms.length + specs.length)
    for (const [a, b, ord] of ring.bonds) {
      specs[a].bonds.push(base + b); specs[a].bondOrder.push(ord)
      specs[b].bonds.push(base + a); specs[b].bondOrder.push(ord)
    }
    model.addAtoms(specs)
    if (targetPos) wireBond(target === 'bond' ? data.i : data.serial, anchorSerial, 1)
    // Pre-hydrogenate: add `h` H to each ring atom. The anchor (ring[0])
    // gains one extra bond when attached, so it needs one fewer H.
    const ringSerials = ring.atoms.map((_, k) => maxSerial + k + 1)
    for (let k = 0; k < ring.atoms.length; k++) {
      const ra = ring.atoms[k]
      let h = ra.h ?? 0
      if (targetPos && k === 0) h = Math.max(0, h - 1)
      for (let hh = 0; hh < h; hh++) addHydrogenToSerial(ringSerials[k])
    }
    afterEdit(`Added ${value} ring (#${anchorSerial}–#${maxSerial + n})`)
  }
  // Apply the currently-armed fragment at the clicked target.
  const addFragment = (frag: ArmedFrag, target: 'atom' | 'bond' | 'empty', data: any) => {
    console.log('[Moleculer] addFragment', frag?.kind, target, JSON.stringify(data)?.slice(0, 80))
    const v: any = viewerRef.current
    const model: any = modelRef.current
    if (!v || !model || !model.atoms) {
      console.warn('[Moleculer] addFragment aborted: viewer/model not ready')
      return
    }
    try {
      if (frag.kind === 'element') {
        const tpl = frag.tpl
        if (!tpl || !tpl.elem) {
          console.warn('[Moleculer] addFragment: invalid fragment template', tpl)
          return
        }
        const atoms: any[] = model.atoms
        let maxSerial = 0
        for (const a of atoms) if ((a.serial as number) > maxSerial) maxSerial = a.serial as number
        const newSerial = maxSerial + 1

        if (target === 'atom') {
          // Substitute: change the element, then saturate with H but subtract
          // the bonds the atom already has. e.g. applying CH4 to an H (which
          // keeps its single C–H bond) yields CH3, not a 5-coordinate carbon.
          changeAtomElement(data.serial, tpl.elem)
          const existing = countNonHBonds(data.serial)
          setHydrogenCount(data.serial, Math.max(0, tpl.h - existing))
          afterEdit(`Substituted ${tpl.label} on #${data.serial}`)
          return
        }

        if (target === 'bond' && findAtom(data.i) && findAtom(data.j)) {
          // Insert into the bond, but place the new atom at the element-
          // appropriate bond length from each end (not the midpoint, which
          // would give half-length bonds). The far side of the chain is
          // shifted rigidly so both new bonds take their proper lengths.
          const A = findAtom(data.i), B = findAtom(data.j)
          const dir = vunit(vsub([B.x, B.y, B.z], [A.x, A.y, A.z]))
          const L1 = bondLength(tpl.elem, A.elem)
          const L2 = bondLength(tpl.elem, B.elem)
          const origLen = vlen(vsub([B.x, B.y, B.z], [A.x, A.y, A.z])) || (L1 + L2)
          const xPos: V3 = vadd([A.x, A.y, A.z], vscale(dir, L1))
          const shift = (L1 + L2) - origLen
          if (Math.abs(shift) > 1e-6) {
            for (const s of subtreeExcluding(data.i, data.j)) {
              s.x += dir[0] * shift; s.y += dir[1] * shift; s.z += dir[2] * shift
            }
          }
          removeBond(data.i, data.j)
          model.addAtoms([{ elem: tpl.elem, x: xPos[0], y: xPos[1], z: xPos[2], serial: newSerial, index: atoms.length }])
          wireBond(data.i, newSerial, 1)
          wireBond(newSerial, data.j, 1)
          setHydrogenCount(newSerial, Math.max(0, tpl.h - countNonHBonds(newSerial)))
          afterEdit(`Inserted ${tpl.label} (#${newSerial}) into bond ${data.i}–${data.j}`)
          return
        }

        // Standalone (empty space / clicked point): drop the atom at a fixed
        // offset outside the molecule; no bond is formed here.
        let pos: V3 = target === 'bond'
          ? (data.mid as V3)
          : (data && Array.isArray(data) ? (data as V3) : standaloneCenter(model))
        if (!pos || !pos.every(Number.isFinite)) pos = standaloneCenter(model)
        model.addAtoms([{ elem: tpl.elem, x: pos[0], y: pos[1], z: pos[2], serial: newSerial, index: atoms.length }])
        setHydrogenCount(newSerial, Math.max(0, tpl.h - countNonHBonds(newSerial)))
        afterEdit(`Added ${tpl.label} (#${newSerial})`)
        return
      }
      addRing(frag.value, target, data)
    } catch (err) {
      console.error('[Moleculer] addFragment failed', err)
      notify?.('Add fragment failed: ' + (err instanceof Error ? err.message : String(err)))
    }
  }

  // ---- File open / .mlcl import-export ---------------------------------
  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const lower = file.name.toLowerCase()
    // .vesta is a binary ZIP archive — extract the embedded structure (and any
    // explicit viewer-defined bonds) instead of reading it as text.
    if (lower.endsWith('.vesta')) {
      file.arrayBuffer().then((buf) => {
        const ex = extractVestaStructure(new Uint8Array(buf))
        if (ex) loadModel(ex.text, ex.format, false, ex.bonds)
        else notify?.('Could not read crystal-structure file')
        e.target.value = ''
      })
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const content = String(reader.result ?? '')
      const mlcl = tryParseMlcl(content)
      if (mlcl) {
        if (mlcl.view) applyMlclView(mlcl.view)
        loadModel(mlcl.molecule.text, mlcl.molecule.format, false, mlcl.molecule.bonds)
        return
      }
      // Trajectory (multi-frame) files must load via addModelsAsFrames so the
      // viewer exposes getNumFrames()/setFrame()/animate().
      if (isTrajName(file.name)) {
        const ext = '.' + file.name.toLowerCase().split('.').pop()
        const tfmt = TRAJ_FORMATS[ext] ?? 'xyz'
        loadModel(content, tfmt)
        return
      }
      let fmt = detectFormat(file.name)
      if (fmt === 'pdb') fmt = sniffMoleculeFormat(content) ?? 'pdb'
      loadModel(content, fmt)
    }
    reader.readAsText(file)
    e.target.value = ''
  }
  // Load a charge-density volume (cube / dx / vasp / ccp4 / mrc / map) and show
  // it as an isosurface over the currently loaded structure.
  const onVolFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const vinfo = volFormatOf(file.name)
    if (!vinfo) { notify?.('Unsupported volume format'); e.target.value = ''; return }
    if (!modelRef.current?.atoms?.length) { notify?.(t('moleculer.openFirst')); e.target.value = ''; return }
    const finish = (data: any) => {
      volDataRef.current = { data, format: vinfo.fmt }
      setHasVolume(true)
      renderVolume()
      const v = viewerRef.current
      if (v) v.render()
      notify?.('Loaded ' + file.name)
    }
    if (vinfo.binary) {
      file.arrayBuffer().then((buf) => finish(new Int8Array(buf))).catch(() => notify?.('Failed to read volume file'))
    } else {
      const reader = new FileReader()
      reader.onload = () => finish(String(reader.result ?? ''))
      reader.readAsText(file)
    }
    e.target.value = ''
  }
  const tryParseMlcl = (text: string): MlclDoc | null => {
    try {
      return normalizeMlclDoc(JSON.parse(text)) ?? null
    } catch {
      return null
    }
  }
  const exportMlcl = async () => {
    // The store document is the single source of truth: persistView() captures
    // the live scene (including camera, bonds, frame, selectedBonds,
    // cellLineWidth, boundary/cutoff planes, …) into the canonical .mlcl shape.
    const content = serializeMlcl(persistView(true))
    try {
      const ipc = (window as any).electron?.ipcRenderer
      if (ipc) {
        const res = await ipc.invoke('molecule:saveFile', { defaultName: 'molecule.mlcl', content })
        if (res) notify(t('moleculer.saved') + ' ' + res)
      } else {
        notify(t('moleculer.exportRequiresDesktop'))
      }
    } catch (err) {
      notify('Export failed: ' + (err instanceof Error ? err.message : String(err)))
    }
  }
  const onExport = () => {
    const v = viewerRef.current
    if (!v) { notify('The 3D molecule viewer is not ready yet'); return }
    if (!modelRef.current?.atoms?.length) { notify('Open a molecular structure first'); return }
    setExportModalOpen(true)
  }

  // Export the *currently displayed* structure to a text format (PDB / CIF /
  // XYZ / …) via the Python sidecar's ASE backend. Atoms + unit cell are read
  // straight from the live 3Dmol model so the output matches what's on screen.
  const doExportStruct = async () => {
    // `.mlcl` writes the whole scene through exportMlcl() rather than dumping
    // plain coordinates, so it branches out before any structure handling.
    if (exportFmt === 'mlcl') {
      setExportStructOpen(false)
      await exportMlcl()
      return
    }
    const model: any = modelRef.current
    if (!model || !model.atoms || model.atoms.length === 0) {
      notify(t('moleculer.openFirst'))
      return
    }
    // Prefer the cell we captured when we expanded the structure ourselves
    // (CIF/POSCAR/.vesta paths). Our models feed 3Dmol a plain XYZ document that
    // carries no cell metadata, so model.getCrystData() is null here.
    const uc = cellRef.current ?? model.getCrystData?.() ?? model.modelData?.cryst ?? null
    let cell: number[] | null = null
    let pbc: boolean[] = [false, false, false]
    if (uc && Number(uc.a) > 0) {
      cell = [
        Number(uc.a), Number(uc.b), Number(uc.c),
        Number(uc.alpha), Number(uc.beta), Number(uc.gamma),
      ]
      pbc = [true, true, true]
    }
    // Export only the original (central-cell) atoms for crystal structures;
    // boundary periodic images are display-only and must not be written out.
    const orig = origSerialsRef.current
    const exportAtoms: any[] = orig.size > 0
      ? model.atoms.filter((a: any) => orig.has(a.serial as number))
      : model.atoms
    const atoms: [string, number, number, number][] = exportAtoms.map((a: any) => [
      (a.elem || 'X').toUpperCase(),
      Number(a.x) || 0,
      Number(a.y) || 0,
      Number(a.z) || 0,
    ])
    const fmtDef = STRUCT_FORMATS.find((f) => f.value === exportFmt) ?? STRUCT_FORMATS[0]
    try {
      let text: string
      if (exportFmt === 'vasp') {
        // Pure-JS POSCAR writer — no Python sidecar / backend required, and
        // round-trips cleanly back through parseVasp(). Requires a cell.
        const cp = cellRef.current
        if (!cp) throw new Error('No unit cell — POSCAR export requires a crystalline structure.')
        text = writeVasp(cp, atoms.map(([e, x, y, z]) => ({ elem: e, x, y, z })))
      } else if (exportFmt === 'xyz') {
        // Pure-JS — no backend needed.
        text = writeXyz(atoms)
      } else if (exportFmt === 'extxyz') {
        text = writeExtxyz(atoms, cellRef.current, pbc)
      } else if (exportFmt === 'pdb') {
        text = writePdb(atoms, cellRef.current)
      } else if (exportFmt === 'cif') {
        const cp = cellRef.current
        if (!cp) throw new Error('No unit cell — CIF export requires a crystalline structure.')
        text = writeCif(atoms, cp)
      } else {
        // gen / cfg and any plugin-defined formats still need the desktop
        // sidecar (or the FastAPI backend on web / HarmonyOS).
        text = await exportStructure({ format: exportFmt, atoms, cell, pbc })
      }
      const ipc = (window as any).electron?.ipcRenderer
      if (ipc) {
        const res = await ipc.invoke('molecule:saveFile', {
          defaultName: `molecule.${fmtDef.ext}`,
          content: text,
        })
        if (res) notify('Exported ' + res)
      } else {
        notify('Structure export requires the desktop runtime.')
      }
      setExportStructOpen(false)
    } catch (err) {
      notify('Structure export failed: ' + (err instanceof Error ? err.message : String(err)))
    }
  }

  const quickExportPNG = () => {
    const uri = captureImage('fullwindow', 0, 0, false, moleculeMargin / 100)
    if (!uri) { notify('Export failed: open a molecular structure first'); return }
    if (isTouchWeb()) {
      // Show an in-page preview so the user can long-press → save.
      // Popups are unreliable on iOS Safari.
      showInAppPreview(uri, `molecule_${docId.slice(-4)}.png`)
      return
    }
    const a = document.createElement('a')
    a.href = uri
    a.download = `molecule_${docId.slice(-4)}.png`
    a.click()
  }

  const quickExportPDF = () => {
    const uri = captureImage('fullwindow', 0, 0, false, moleculeMargin / 100)
    if (!uri) { notify('Export failed: open a molecular structure first'); return }
    exportRasterToPdf(uri, `molecule_${docId.slice(-4)}.pdf`)
  }

  // Drop the current molecular view into the active slide of the running PowerPoint.
  const exportMoleculePptx = () => {
    const uri = captureImage('fullwindow', 0, 0, false, moleculeMargin / 100)
    if (!uri) { notify('Export failed: open a molecular structure first'); return }
    void insertIntoPowerPoint(uri)
  }

  // For "Molecule Only" export mode: make the molecule fill the frame with EQUAL
  // margins on all four sides.
  //
  // CRITICAL INVARIANT: this function assumes the caller has already translated
  // all atoms so that their geometric centroid is at the ORIGIN (0,0,0).

  // Capture the viewer at the requested mode/size. Synchronous: all DOM/canvas
  // writes happen within one JS frame, so there is no visible flash. Restores
  // everything afterward. Background is forced transparent for export.
  const captureImage = (mode: ExportMode, w: number, h: number, clearSelection: boolean, marginFrac = 0.25, transparentBg = true): string | undefined => {
    const v = viewerRef.current
    const host = hostRef.current
    if (!v || !host) return undefined
    if (!modelRef.current?.atoms?.length) return undefined

    const savedSelection = new Set(selectedRef.current)
    const savedBondSel = new Set(selectedBondsRef.current)
    const savedView = v.getView()   // preserve camera (rotation/zoom/pan)
    const savedLookingAt = { x: v.lookingAt.x, y: v.lookingAt.y, z: v.lookingAt.z }
    const savedCamerax = v.camerax
    const savedCameraPosX = v.camera.position.x
    const savedBg: string = (viewRef.current?.bgColor as string) || 'transparent'
    const origW = v.WIDTH
    const origH = v.HEIGHT

    let uri: string | undefined
    // "molecule" mode frames the structure analytically from its projected
    // bounding rectangle (see the molecule branch below) — no atom translation
    // is performed, so nothing needs restoring afterwards.
    const matoms: any[] = modelRef.current?.atoms || []
    try {
      if (clearSelection) {
        selectedRef.current.clear()
        selectedBondsRef.current.clear()
        applyAllStyles(v)
        rebuildScene(v)
      }
      // Force the requested background for export. 3Dmol has no setClearColor;
      // setBackgroundColor(hex, 0) clears the canvas with alpha 0, which
      // (with preserveDrawingBuffer) yields a transparent PNG. Keep fog on the
      // fallback colour (not black) so transparent exports are not darkened.
      applySceneBackground(v, transparentBg ? 'transparent' : '#ffffff')
      if (mode === 'specified') {
        // Set the render target to the exact pixel size requested. 3Dmol's
        // setWidth/setHeight change the drawing buffer directly (independent of
        // the DOM container / flex layout), so BOTH width and height are
        // honoured — unlike resizing the host element, which a flex row can
        // silently ignore (that was why height never changed before).
        v.setWidth(w)
        v.setHeight(h)
        v.zoomTo()   // refit the molecule into the new aspect ratio
      } else if (mode === 'molecule' && matoms.length) {
        // --- Principled "molecule-only" framing (no atom translation, no NDC nudge) ---
        // The viewer is ORTHOGRAPHIC (created with orthographic:true). In ortho
        // the projection scale is uniform — depth never changes an atom's
        // on-screen size — so the correct framing is simply the molecule's 2D
        // (x,y) bounding box (each atom expanded by its drawn sphere radius),
        // not a depth-aware disc projection. We compute each atom's true world
        // position + sphere radius, CENTRE the structure on the view axis (by
        // translating the model, never the camera), and solve the orthographic
        // zoom `center` so that box fills (1 − margin) of the viewport on BOTH
        // axes. The output canvas matches the box's aspect ratio, so there is no
        // letterboxing and no distortion. (Negative margin over-zooms past the
        // edges, intentionally clipping.) See the framing block below for the
        // exact orthographic math from setSlabAndFog.
        const mdl: any = modelRef.current
        // margin < 0 over-zooms past the viewport edges (intentional clipping);
        // margin > 0 leaves padding. The viewer is orthographic, so this maps
        // directly to camera.right/top via setSlabAndFog (see framing below).
        const margin = Math.min(0.5, Math.max(-1.0, marginFrac))

        // Reset the camera to look straight down -Z from (0,0,CAMERA_Z) so the
        // screen plane is the world XY plane and the projection is a clean
        // perspective with no lateral pan. Restored in `finally`.
        v.lookingAt.x = 0; v.lookingAt.y = 0; v.lookingAt.z = 0
        v.camerax = 0
        v.camera.position.x = 0
        v.camera.lookAt(v.lookingAt)

        v.rotationGroup.updateMatrixWorld(true)
        v.modelGroup.updateMatrixWorld(true)
        const e = v.modelGroup.matrixWorld.elements
        const q = v.rotationGroup.quaternion

        // Gather each atom's world position + drawn sphere radius, plus the
        // world-space model centre (mean atom position).
        type AtomP = { wx: number; wy: number; wz: number; r: number }
        const pts: AtomP[] = []
        let cwx = 0, cwy = 0, cwz = 0, rMax = 0
        for (const a of matoms) {
          const wx = e[0] * a.x + e[4] * a.y + e[8] * a.z + e[12]
          const wy = e[1] * a.x + e[5] * a.y + e[9] * a.z + e[13]
          const wz = e[2] * a.x + e[6] * a.y + e[10] * a.z + e[14]
          const r = (mdl.getRadiusFromStyle && a.style?.sphere)
            ? mdl.getRadiusFromStyle(a, a.style.sphere) : 0
          if (r > rMax) rMax = r
          pts.push({ wx, wy, wz, r })
          cwx += wx; cwy += wy; cwz += wz
        }
        if (pts.length === 0) {
          // Degenerate (no atoms) → fall back to 3Dmol's default centring.
          v.zoomTo(); v.render()
        } else {
          cwx /= pts.length; cwy /= pts.length; cwz /= pts.length
          for (const p of pts) { p.wx -= cwx; p.wy -= cwy; p.wz -= cwz } // relative to centre

          const tanHalf = Math.tan((Math.PI / 180) * v.fov / 2)

          // ORTHOGRAPHIC viewer (created with orthographic:true). In ortho the
          // projection scale is UNIFORM — an atom's depth does NOT change its
          // on-screen size. setSlabAndFog sets
          //   camera.right = center·tanHalf,  camera.top = right / ASPECT,
          //   where center = CAMERA_Z − rotationGroup.position.z.
          // So an atom offset (X, Y) from the model centre maps to
          //   NDC_x = X / (center·tanHalf),  NDC_y = Y·ASPECT / (center·tanHalf).
          // We expand each atom's (x,y) box by its drawn sphere radius r (a
          // sphere projects to a circle of radius r in ortho — no depth term),
          // then pick `center` so the box fills (1 − margin) on BOTH axes.
          // Setting the canvas aspect = box aspect makes the two NDC extents
          // equal, so one `center` fills both with no letterbox / distortion.
          // (A negative `margin` over-zooms past the edges, intentionally
          // clipping — that is the "负边距" the user asked for.)
          let hx0 = 1e-3, hy0 = 1e-3
          for (const p of pts) {
            hx0 = Math.max(hx0, Math.abs(p.wx) + p.r)
            hy0 = Math.max(hy0, Math.abs(p.wy) + p.r)
          }
          const zR = pts.reduce((m, p) => Math.max(m, Math.abs(p.wz)), 0)

          // Required centre-to-camera distance. With canvas ASPECT = hx0/hy0:
          //   NDC_x extent = (2·hx0) / (center·tanHalf)
          //   NDC_y extent = (2·hy0)·ASPECT / (center·tanHalf) = same value.
          // Set the common extent = 2·(1 − margin) → center = hx0/(tanHalf·(1−margin)).
          // Use the max of the X- and Y-derived values as a guard against
          // rounding so nothing is clipped when margin ≥ 0.
          const boxAspect = hx0 / hy0
          const centerX = hx0 / (tanHalf * (1 - margin))
          const centerY = (hy0 * boxAspect) / (tanHalf * (1 - margin))
          const center = Math.max(centerX, centerY)

          // Canvas matches the molecule's box aspect (no distortion).
          const longSide = Math.min(4096, Math.max(512, Math.max(w, h)))
          let targetW: number, targetH: number
          if (boxAspect >= 1) {
            targetW = longSide
            targetH = Math.max(1, Math.round(longSide / boxAspect))
          } else {
            targetH = longSide
            targetW = Math.max(1, Math.round(longSide * boxAspect))
          }
          v.setWidth(targetW)
          v.setHeight(targetH)

          // Place the model centre exactly on the -Z axis (world X/Y = 0) and
          // set the orthographic zoom via rotationGroup.position.z. World shift
          // = R·dModel, so dModel = R⁻¹·T with T = (−centreX, −centreY,
          // rotationGroupZ − centreZ); this lands the model centre at
          // world (0,0,CAMERA_Z−center).
          const zr = v.rotationGroup.position.z
          const d = rotateByQuat(
            { x: -q.x, y: -q.y, z: -q.z, w: q.w },
            -cwx, -cwy, zr - cwz,
          )
          v.modelGroup.position.x += d.x
          v.modelGroup.position.y += d.y
          v.modelGroup.position.z += d.z
          v.modelGroup.updateMatrixWorld(true)
          v.rotationGroup.position.z = v.adjustZoomToLimits(v.CAMERA_Z - center)

          // Slab: never clip the molecule's full depth (+ sphere radius margin).
          v.slabNear = -(zR + rMax + 50)
          v.slabFar = zR + rMax + 50
          v.setSlabAndFog()
          v.render()
          molExportSizeRef.current = { w: targetW, h: targetH }
        }
      }
      v.render()
      // Composite the bottom-left 3D compass into the exported image (VESTA
      // style): the compass lives in a separate transparent WebGL viewer, so
      // pngURI() alone would omit it. Scale it relative to the export canvas
      // so it stays proportional to the exported structure.
      const mainCanvas = v.getCanvas?.()
      const compassCanvas = axesViewerRef.current?.renderer?.getCanvas?.()
      if (mainCanvas && compassCanvas && viewRef.current?.showAxes) {
        try {
          syncAxes3D()
          const out = document.createElement('canvas')
          out.width = mainCanvas.width
          out.height = mainCanvas.height
          const ctx = out.getContext('2d')
          if (ctx) {
            ctx.drawImage(mainCanvas, 0, 0)
            const dpr = v.renderer?.devicePixelRatio || 1
            const exportScale = Math.min(2.5, Math.max(0.5,
              out.width / Math.max(1, host.clientWidth * dpr)))
            const k = clampAxesScale(viewRef.current?.axesScale ?? DEFAULT_AXES_SCALE)
            const size = Math.round(64 * k * exportScale * dpr)
            const pad = Math.round(10 * exportScale * dpr)
            ctx.drawImage(compassCanvas, pad, Math.max(0, out.height - size - pad), size, size)
            uri = out.toDataURL('image/png')
          } else {
            uri = v.pngURI()
          }
        } catch {
          uri = v.pngURI()
        }
      } else {
        uri = v.pngURI()
      }
    } catch (e) {
      console.error('[Moleculer] capture failed', e)
    } finally {
      // Restore background to the live setting
      try {
        applySceneBackground(v, savedBg)
      } catch { /* noop */ }
      // Restore the render-target size to the live viewer dimensions.
      if (mode === 'specified' || mode === 'molecule') {
        try { v.setWidth(origW); v.setHeight(origH) } catch { /* noop */ }
      }
      // Restore camera orientation/zoom/pan that the export framing changed.
      // NOTE: setView() does NOT restore lookingAt, so we restore it explicitly.
      try { v.setView(savedView) } catch { /* noop */ }
      try {
        v.lookingAt.x = savedLookingAt.x
        v.lookingAt.y = savedLookingAt.y
        v.lookingAt.z = savedLookingAt.z
        // The molecule branch forces a straight-down -Z framing by zeroing the
        // live horizontal pan; restore it explicitly in case setView() does not.
        v.camerax = savedCamerax
        v.camera.position.x = savedCameraPosX
        v.camera.lookAt(v.lookingAt)
        v.render()
      } catch { /* noop */ }
      // Restore selection if we cleared it
      if (clearSelection) {
        selectedRef.current = savedSelection
        selectedBondsRef.current = savedBondSel
        applyAllStyles(v)
      }
      try { rebuildScene(v); v.render() } catch { /* noop */ }
    }
    return uri
  }

  const [exportPreview, setExportPreview] = useState<string | null>(null)
  // Actual pixel dimensions of the last Molecule-Only capture (set by captureImage
  // so the preview red box can show the correct aspect ratio).
  const molExportSizeRef = useRef<{ w: number; h: number } | null>(null)

  const doExport = () => {
    const v = viewerRef.current
    if (!v) { notify('The 3D molecule viewer is not ready yet'); return }
    if (!modelRef.current?.atoms?.length) { notify('Open a molecular structure first'); return }
    const w = Math.max(100, Math.min(4096, exportWidth))
    const h = Math.max(100, Math.min(4096, exportHeight))
    const uri = captureImage(exportMode, w, h, true, moleculeMargin / 100, transparentExport)
    if (uri) {
      requestExport('molecule', uri, { sourceDocId: docId, sourceType: 'moleculer', linked: true, data: sourceText.trim() || undefined })
      setExportModalOpen(false)
    } else {
      notify('Export failed: could not generate image')
    }
  }

  // Save the current framing directly to a file. The 3D view is WebGL, so PNG
  // is native; "PDF" embeds that high-res PNG in a single PDF page.
  const doSaveFile = async (format: 'png' | 'pdf') => {
    const v = viewerRef.current
    if (!v) { notify('The 3D molecule viewer is not ready yet'); return }
    if (!modelRef.current?.atoms?.length) { notify('Open a molecular structure first'); return }
    const w = Math.max(100, Math.min(4096, exportWidth))
    const h = Math.max(100, Math.min(4096, exportHeight))
    const uri = captureImage(exportMode, w, h, true, moleculeMargin / 100, transparentExport)
    if (!uri) { notify(t('moleculer.exportFailed')); return }
    const base = `molecule_${docId.slice(-4)}`
    if (format === 'pdf') {
      await exportRasterToPdf(uri, base)
    } else if (window.electron) {
      const p = (await window.electron.ipcRenderer.invoke('export:saveFile', {
        defaultName: `${base}.png`,
        base64: uri.split(',')[1],
        filters: [{ name: 'PNG Image', extensions: ['png'] }],
      })) as string | null
      if (p) notify(`Exported → ${p}`)
    } else if (isTouchWeb()) {
      const ok = await webShareOrOpen(uri, `${base}.png`)
      if (!ok) notify('Could not show export preview — please retry.')
    } else {
      const a = document.createElement('a')
      a.href = uri
      a.download = `${base}.png`
      a.click()
    }
    setExportModalOpen(false)
  }

  // Refresh the live preview whenever the dialog is open and its parameters
  // change. The preview reflects the exact exported framing (transparent
  // background), so it stays visible for every mode — not just the ones that
  // change the viewport size.
  useEffect(() => {
    if (!exportModalOpen) return
    const w = Math.max(100, Math.min(4096, exportWidth))
    const h = Math.max(100, Math.min(4096, exportHeight))
    const uri = captureImage(exportMode, w, h, true, moleculeMargin / 100, transparentExport)
    setExportPreview(uri ?? null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportModalOpen, exportMode, exportWidth, exportHeight, moleculeMargin])

  // ---- Extra-info source editor actions --------------------------------
  const activeSrcFormat = srcFormat ?? savedModel.current.format
  const cellSupported = activeSrcFormat === 'cif' || activeSrcFormat === 'poscar'
    || activeSrcFormat === 'vasp' || activeSrcFormat === 'contcar'

  // ---- Left toolbox: measurement / selection tools only ----------------
  const toolbox = (
    <>
      <ToolButton icon={<MousePointer2 size={18} />} title={t('moleculer.measure.selectTitle')} active={measureMode === 'select'} onClick={() => setMode('select')} />
      <ToolButton icon={<Ruler size={18} />} title={t('moleculer.measure.distanceTitle')} active={measureMode === 'distance'} onClick={() => setMode('distance')} />
      <ToolButton icon={<AngleIcon size={18} />} title={t('moleculer.measure.angleTitle')} active={measureMode === 'angle'} onClick={() => setMode('angle')} />
      <ToolButton icon={<DihedralIcon size={18} />} title={t('moleculer.measure.dihedralTitle')} active={measureMode === 'dihedral'} onClick={() => setMode('dihedral')} />
      <div style={{ height: 1, width: '60%', background: 'var(--border-tertiary)', margin: '4px 0' }} />
      <ToolButton icon={<AddHIcon size={18} />} title={t('moleculer.measure.addHTitle')} active={measureMode === 'addH'} onClick={() => setMode('addH')} />
      <ToolButton icon={<DeleteAtomIcon size={18} />} title={t('moleculer.measure.deleteAtomTitle')} active={measureMode === 'deleteAtom'} onClick={() => setMode('deleteAtom')} />
      <div style={{ height: 1, width: '60%', background: 'var(--border-tertiary)', margin: '4px 0' }} />
      {/* Fragment builder (GaussView-style Element / Ring fragments) */}
      <div className={`frag-group${armedFragment ? ' armed' : ''}`} ref={fragGroupRef}>
        <button
          className={`frag-icon-btn${elementModalOpen ? ' active' : ''}`}
          title={t('moleculer.measure.elementFrag')}
          onClick={() => { setElementModalOpen((o) => !o); setFragMenu(null) }}
        >
          <Atom size={18} />
          <ChevronDown className="frag-icon-caret" size={8} strokeWidth={2.5} aria-hidden />
        </button>
        <button
          className={`frag-icon-btn${fragMenu === 'ring' ? ' active' : ''}`}
          title={t('moleculer.measure.ringFrag')}
          onClick={() => { setFragMenu(fragMenu === 'ring' ? null : 'ring'); setElementModalOpen(false) }}
        >
          {selectedRing ? <RingIcon {...ringIconProps(selectedRing)} size={18} /> : <Hexagon size={18} />}
          <ChevronDown className="frag-icon-caret" size={8} strokeWidth={2.5} aria-hidden />
        </button>
        {elementModalOpen && (
          <PeriodicTableModal
            open={elementModalOpen}
            onClose={() => setElementModalOpen(false)}
            onPick={(t) => { armFragment({ kind: 'element', tpl: t }); setElementModalOpen(false) }}
          />
        )}
        {fragMenu === 'ring' && (
          <PortalFlyout anchor={fragGroupRef.current} onClose={() => setFragMenu(null)}>
            <div className="frag-menu">
              <div className="frag-menu-title">{t('moleculer.ringFragments')}</div>
              <div className="frag-menu-ring-grid">
                {Object.keys(RING_LIBRARY).map((r) => (
                  <button
                    key={r}
                    className={`frag-chip icon${selectedRing === r ? ' sel' : ''}`}
                    title={r}
                    onClick={() => { armFragment({ kind: 'ring', value: r }); setSelectedRing(r) }}
                  >
                    <RingIcon {...ringIconProps(r)} size={18} />
                  </button>
                ))}
              </div>
            </div>
          </PortalFlyout>
        )}
      </div>
      <div style={{ height: 1, width: '60%', background: 'var(--border-tertiary)', margin: '4px 0' }} />
      <ToolButton icon={<Trash2 size={18} />} title={t('moleculer.measure.clearAll')} active={false} onClick={clearMeasurements} />
    </>
  )

  // Apply raw source text without clobbering the user's draft on failure.
  const applySourceSafe = async () => {
    const raw = sourceText.trim()
    if (!raw) return
    setSourceError('')
    // Catch obvious garbage before 3Dmol throws a low-level parsing error.
    const obviouslyBroken = (activeSrcFormat === 'cif' && !/_atom_site/.test(raw))
      || ((activeSrcFormat === 'poscar' || activeSrcFormat === 'vasp') && raw.split(/\r?\n/).length < 8)
    if (obviouslyBroken) {
      const msg = t('moleculer.source.applyFailed')
      setSourceError(msg)
      notify?.(msg)
      return
    }
    try {
      await loadModel(sourceText, activeSrcFormat, false, savedModel.current.bonds, true)
    } catch (err) {
      const msg = (err as Error)?.message ?? String(err)
      const errMsg = `${t('moleculer.source.applyFailed')}: ${msg}`
      setSourceError(errMsg)
      notify?.(errMsg)
    }
  }

  // Apply the 6 structured cell fields by editing ONLY those values in the
  // source text, then running the same loadModel path (preserving extras).
  const onApplyCell = async () => {
    if (!cellInputs || !cellSupported) return
    if (!isValidCell(cellInputs)) {
      const msg = t('moleculer.cell.invalid')
      setSourceError(msg)
      notify?.(msg)
      return
    }
    const next = replaceCellInText(sourceText || savedModel.current.text, activeSrcFormat, cellInputs)
    if (!next) {
      const msg = t('moleculer.cell.invalid')
      setSourceError(msg)
      notify?.(msg)
      return
    }
    setSourceError('')
    setSourceText(next)
    await loadModel(next, activeSrcFormat, false, savedModel.current.bonds, true)
  }

  // Apply a display-only boundary range + cutoff planes without touching the
  // source text. Mirrors the reference boundary dialog: ranges first, then
  // half-space clipping of atoms, bonds and isosurfaces.
  const onApplyBoundary = async (bounds: BoundaryRange, planes: CutoffPlane[] = cutoffDraft) => {
    if (!isValidBoundary(bounds)) {
      const msg = t('moleculer.boundary.invalid')
      setBoundaryError(msg)
      notify?.(msg)
      return
    }
    const badPlane = planes.some((p) => !Number.isFinite(p.distance) || !Number.isFinite(p.h)
      || !Number.isFinite(p.k) || !Number.isFinite(p.l) || Math.round(p.h) !== p.h
      || Math.round(p.k) !== p.k || Math.round(p.l) !== p.l
      || (p.h === 0 && p.k === 0 && p.l === 0))
    if (badPlane) {
      const msg = t('moleculer.boundary.invalidPlane')
      setBoundaryError(msg)
      notify?.(msg)
      return
    }
    setBoundaryError('')
    setView({ boundary: [...bounds] as BoundaryRange, cutoffPlanes: planes.map((p) => ({ ...p })) })
    await loadModel(savedModel.current.text, savedModel.current.format, false, savedModel.current.bonds, true, true)
  }

  // Fit a cutoff plane through >=3 currently selected atoms (VESTA's
  // "Calculate the best plane for the selected atoms").
  const onBestPlaneFromSelection = () => {
    const sel = [...selectedRef.current]
    const v = viewerRef.current
    const cell = cellOfText(savedModel.current.text, savedModel.current.format) ?? activeCellRef.current
    if (sel.length < 3 || !v || !cell) {
      const msg = t('moleculer.boundary.needThreeAtoms')
      setBoundaryError(msg)
      notify?.(msg)
      return
    }
    let picked: any[] = []
    try { picked = v.selectedAtoms({ serial: { $in: sel } }) } catch { picked = [] }
    const pts: Array<[number, number, number]> = picked
      .filter((a) => Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z))
      .map((a) => [a.x, a.y, a.z] as [number, number, number])
    const plane = bestPlaneFromPoints(pts, cell)
    if (!plane) {
      const msg = t('moleculer.boundary.invalidPlane')
      setBoundaryError(msg)
      notify?.(msg)
      return
    }
    setBoundaryError('')
    setCutoffDraft((prev) => [...prev.map((p) => ({ ...p })), plane])
    setCutoffSelected(cutoffDraft.length)
  }

  const updateCutoffPlane = (index: number, patch: Partial<CutoffPlane>) => {
    setCutoffDraft((prev) => prev.map((p, i) => i === index ? { ...p, ...patch } : p))
  }

  // A cutoff plane's distance has two linked representations: physical Å and
  // multiples of d_hkl. `cp.unit` is the source of truth for whichever column
  // was last edited; the other column is derived via d_hkl, so editing either
  // one updates the other, and changing h/k/l recomputes the derived one.
  const cutoffCell = () => cellOfText(savedModel.current.text, savedModel.current.format) ?? activeCellRef.current
  const cutoffDistanceAngstrom = (cp: CutoffPlane, cell: CellParams | null): number => {
    if (cp.unit === 'A') return cp.distance
    if (!cell) return cp.distance
    const d = dSpacing(cell, cp.h, cp.k, cp.l)
    return Number.isFinite(d) ? Number((cp.distance * d).toFixed(6)) : cp.distance
  }
  const cutoffDistanceTimesD = (cp: CutoffPlane, cell: CellParams | null): number => {
    if (cp.unit === 'd') return cp.distance
    if (!cell) return cp.distance
    const d = dSpacing(cell, cp.h, cp.k, cp.l)
    return Number.isFinite(d) && d > 1e-12 ? Number((cp.distance / d).toFixed(6)) : cp.distance
  }
  const updateCutoffPlaneDistance = (index: number, distance: number, unit: 'A' | 'd') => {
    setCutoffDraft((prev) => prev.map((p, i) => i === index ? { ...p, distance, unit } : p))
  }

  // Rewrite the structure source under a new lattice basis (a',b',c') = P·(a,b,c).
  const onApplyTransform = async () => {
    const next = transformLattice(sourceText || savedModel.current.text, activeSrcFormat, matrixDraft)
    if (!next) {
      const msg = t('moleculer.cell.invalid')
      setSourceError(msg)
      notify?.(msg)
      return
    }
    setSourceError('')
    setSourceText(next)
    await loadModel(next, activeSrcFormat, false, savedModel.current.bonds, true)
  }

  // ---- Top toolbar ------------------------------------------------------
  const formInputStyle: CSSProperties = {
    width: '100%', minWidth: 0, padding: '2px 4px', borderRadius: 4, fontSize: 11,
    border: '0.5px solid var(--border-tertiary)',
    background: 'var(--bg-secondary)', color: 'var(--text-primary)', boxSizing: 'border-box',
  }
  const toolbar = (
    <>
      <span className="module-label">Moleculer (3Dmol.js)</span>
      <button type="button" className="icon-btn" onClick={() => fileRef.current?.click()} title={t('moleculer.openFile')} aria-label={t('moleculer.openFile')}>
        <FolderOpen size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={onResetView} title={t('moleculer.resetView')} aria-label={t('moleculer.resetView')}>
        <RotateCcw size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => setExportStructOpen(true)} title={t('moleculer.exportStructTitle')} aria-label={t('moleculer.exportStructTitle')}>
        <Upload size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => volFileRef.current?.click()} title={t('moleculer.density.load')} aria-label={t('moleculer.density.load')}>
        <Layers size={16} />
      </button>
      <span style={{ opacity: 0.4 }}>|</span>
      {cellSupported && (
        <button
          ref={cellBtnRef}
          type="button"
          data-testid="toolbar-cell-transform"
          className={`icon-btn${cellMenuOpen ? ' active' : ''}`}
          onClick={() => { setCellMenuOpen((o) => !o); setBoundaryOpen(false); setSourceError('') }}
          title={t('moleculer.toolbar.edit')}
          aria-label={t('moleculer.toolbar.edit')}
        >
          <PencilRuler size={16} />
          <ChevronDown className="tool-btn-caret-icon" size={9} strokeWidth={2.5} aria-hidden />
        </button>
      )}
      {cellInputs && (
        <button
          ref={boundaryBtnRef}
          type="button"
          data-testid="toolbar-boundary"
          className={`icon-btn${boundaryOpen ? ' active' : ''}`}
          onClick={() => { setBoundaryOpen((o) => !o); setCellMenuOpen(false); setBoundaryError('') }}
          title={`${t('moleculer.boundary')} (Ctrl/Cmd+Shift+B)`}
          aria-label={t('moleculer.boundary')}
        >
          <BoxSelect size={16} />
          <ChevronDown className="tool-btn-caret-icon" size={9} strokeWidth={2.5} aria-hidden />
        </button>
      )}
      <button
        type="button"
        data-testid="toolbar-bonding"
        className={`icon-btn${bondModalOpen ? ' active' : ''}`}
        onClick={() => setBondModalOpen(true)}
        title={`${t('moleculer.toolbar.bonding')} (Ctrl/Cmd+B)`}
        aria-label={t('moleculer.toolbar.bonding')}
      >
        <Waypoints size={16} />
      </button>
      <span style={{ opacity: 0.4 }}>|</span>
      {/* VESTA-style Orientation dialog (Cmd/Ctrl+Shift+O). */}
      <button
        type="button"
        data-testid="toolbar-orientation"
        className={`icon-btn${orientationOpen ? ' active' : ''}`}
        onClick={() => openOrientation()}
        title={`${t('moleculer.orientation.title')} (Cmd/Ctrl+Shift+O)`}
        aria-label={t('moleculer.orientation.title')}
      >
        <Compass size={16} />
      </button>
      {cellMenuOpen && cellSupported && (
        <PortalFlyout mode="anchor-below" anchor={cellBtnRef.current} onClose={() => setCellMenuOpen(false)}>
          <div data-testid="cell-transform-flyout" className="no-spinner" style={{
            width: 268, maxHeight: 'calc(100vh - 60px)', overflowY: 'auto',
            background: 'var(--bg-primary, #fff)', border: '1px solid var(--border-tertiary, #ddd)',
            borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.14)', padding: 10,
            color: 'var(--text-primary)', fontSize: 11,
          }}>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>{t('moleculer.cellParams')}</div>
            {cellInputs && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                  {([
                    ['a', 'Å'], ['b', 'Å'], ['c', 'Å'],
                    ['alpha', '°'], ['beta', '°'], ['gamma', '°'],
                  ] as Array<[keyof CellParams, string]>).map(([field, unit]) => (
                    <label key={field} style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: 'var(--text-secondary)' }}>
                      <span style={{ minWidth: 14 }}>{field === 'alpha' ? 'α' : field === 'beta' ? 'β' : field === 'gamma' ? 'γ' : field}</span>
                      <input
                        type="number"
                        step="any"
                        data-testid={`cell-${field}`}
                        value={cellInputs[field]}
                        onChange={(e) => {
                          const val = Number(e.target.value)
                          setCellInputs((p) => p ? { ...p, [field]: val } : p)
                        }}
                        style={{
                          width: '100%', minWidth: 0, padding: '2px 3px', borderRadius: 4, fontSize: 11,
                          border: '0.5px solid var(--border-tertiary)',
                          background: 'var(--bg-secondary)', color: 'var(--text-primary)',
                        }}
                      />
                      <span style={{ color: 'var(--text-tertiary)' }}>{unit}</span>
                    </label>
                  ))}
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6, marginBottom: 8 }}>
                  <button type="button" data-testid="cell-apply" onClick={() => void onApplyCell()}>
                    {t('moleculer.cell.apply')}
                  </button>
                </div>
              </>
            )}
            <div style={{ borderTop: '0.5px solid var(--border-tertiary)', margin: '8px 0' }} />
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>{t('moleculer.transform')}</div>
            {([0, 1, 2] as const).map((i) => (
              <div key={i} style={{ display: 'flex', gap: 4, marginBottom: 4 }}>
                {([0, 1, 2] as const).map((j) => (
                  <input
                    key={j}
                    type="number"
                    step="any"
                    data-testid={`transform-${i}-${j}`}
                    value={matrixDraft[i][j]}
                    onChange={(e) => setMatrixDraft((p) => {
                      const n: Matrix3 = [[...p[0]], [...p[1]], [...p[2]]]
                      n[i][j] = Number(e.target.value)
                      return n
                    })}
                    style={{
                      width: '100%', minWidth: 0, padding: '2px 4px', borderRadius: 4, fontSize: 11,
                      border: '0.5px solid var(--border-tertiary)',
                      background: 'var(--bg-secondary)', color: 'var(--text-primary)',
                    }}
                  />
                ))}
              </div>
            ))}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
              {([
                ['identity', [[1, 0, 0], [0, 1, 0], [0, 0, 1]]],
                ['F→P', [[0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]]],
                ['I→P', [[-0.5, 0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, -0.5]]],
                ['C→P', [[0.5, 0.5, 0], [-0.5, 0.5, 0], [0, 0, 1]]],
              ] as Array<[string, Matrix3]>).map(([label, m]) => (
                <button key={label} type="button" data-testid={`transform-preset-${label}`} onClick={() => setMatrixDraft(m)}>
                  {label}
                </button>
              ))}
            </div>
            {sourceError && (
              <div data-testid="source-error" style={{ fontSize: 11, color: 'var(--danger, #d62728)', marginBottom: 6, lineHeight: 1.4 }}>
                {sourceError}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" data-testid="transform-apply" onClick={() => void onApplyTransform()}>
                {t('moleculer.transform.apply')}
              </button>
            </div>
          </div>
        </PortalFlyout>
      )}
      {boundaryOpen && cellInputs && (() => {
        // One uniform font size for every label, input, button and table cell
        // in this popover; hierarchy comes from weight/colour only (#1406).
        const bdFs = 12
        const bdInput: CSSProperties = {
          width: '100%', minWidth: 0, height: 24, padding: '2px 5px', borderRadius: 4,
          fontSize: bdFs, fontFamily: 'inherit', lineHeight: '18px',
          border: '0.5px solid var(--border-tertiary)',
          background: 'var(--bg-secondary)', color: 'var(--text-primary)', boxSizing: 'border-box',
        }
        const bdBtn: CSSProperties = { fontSize: bdFs, padding: '3px 9px', lineHeight: '18px' }
        const bdLabel: CSSProperties = { fontSize: bdFs, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }
        const bdCols = '30px 1fr 1fr 1fr 72px 60px 36px'
        const cell = cutoffCell()
        return (
        <PortalFlyout mode="anchor-below" anchor={boundaryBtnRef.current} onClose={() => setBoundaryOpen(false)}>
          <div data-testid="boundary-flyout" className="no-spinner" style={{
            width: 372, maxWidth: 'calc(100vw - 24px)', maxHeight: 'calc(100vh - 60px)', overflowY: 'auto',
            background: 'var(--bg-primary, #fff)', border: '1px solid var(--border-tertiary, #ddd)',
            borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.14)', padding: 12,
            color: 'var(--text-primary)', fontSize: bdFs, lineHeight: '18px',
          }}>
            <div style={{ fontSize: bdFs, fontWeight: 600, marginBottom: 8 }}>{t('moleculer.boundary')}</div>
            <div style={{ ...bdLabel, fontWeight: 600, marginBottom: 5 }}>{t('moleculer.boundary.ranges')}</div>
            {(['x', 'y', 'z'] as const).map((axis, i) => (
              <div key={axis} style={{ display: 'grid', gridTemplateColumns: '56px 1fr 56px 1fr', alignItems: 'center', gap: 6, marginBottom: 5 }}>
                <span style={bdLabel}>{axis}(min)</span>
                <input
                  type="number"
                  step="any"
                  data-testid={`boundary-${axis}-min`}
                  value={boundaryDraft[i * 2]}
                  onChange={(e) => setBoundaryDraft((p) => {
                    const n: BoundaryRange = [...p] as BoundaryRange
                    n[i * 2] = Number(e.target.value)
                    return n
                  })}
                  style={bdInput}
                />
                <span style={bdLabel}>{axis}(max)</span>
                <input
                  type="number"
                  step="any"
                  data-testid={`boundary-${axis}-max`}
                  value={boundaryDraft[i * 2 + 1]}
                  onChange={(e) => setBoundaryDraft((p) => {
                    const n: BoundaryRange = [...p] as BoundaryRange
                    n[i * 2 + 1] = Number(e.target.value)
                    return n
                  })}
                  style={bdInput}
                />
              </div>
            ))}

            <div style={{ borderTop: '0.5px solid var(--border-tertiary)', margin: '10px 0 8px' }} />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
              <span style={{ ...bdLabel, fontWeight: 600 }}>{t('moleculer.boundary.cutoff')}</span>
              <span style={{ display: 'inline-flex', gap: 4, whiteSpace: 'nowrap' }}>
                <button type="button" data-testid="cutoff-new" style={bdBtn} onClick={() => {
                  setCutoffDraft((p) => [...p.map((x) => ({ ...x })), { h: 1, k: 0, l: 0, distance: 1, unit: 'd', sym: false }])
                  setCutoffSelected(cutoffDraft.length)
                }}>{t('moleculer.boundary.new')}</button>
                <button type="button" data-testid="cutoff-delete" style={bdBtn} disabled={cutoffSelected == null}
                  onClick={() => {
                    if (cutoffSelected == null) return
                    setCutoffDraft((p) => p.filter((_, i) => i !== cutoffSelected))
                    setCutoffSelected(null)
                  }}>{t('moleculer.boundary.delete')}</button>
                <button type="button" data-testid="cutoff-clear" style={bdBtn} disabled={cutoffDraft.length === 0}
                  onClick={() => { setCutoffDraft([]); setCutoffSelected(null) }}>{t('moleculer.boundary.clear')}</button>
                <button type="button" data-testid="cutoff-best-plane" style={bdBtn}
                  title={t('moleculer.boundary.bestPlaneTitle')}
                  onClick={onBestPlaneFromSelection}>{t('moleculer.boundary.bestPlane')}</button>
              </span>
            </div>

            {cutoffDraft.length > 0 && (
              <div data-testid="cutoff-plane-list" style={{ maxHeight: 180, overflowY: 'auto', border: '0.5px solid var(--border-tertiary)', borderRadius: 4, marginBottom: 6 }}>
                <div style={{
                  display: 'grid', gridTemplateColumns: bdCols, alignItems: 'center', gap: 4,
                  padding: '4px 6px', background: 'var(--bg-secondary)', color: 'var(--text-secondary)',
                  fontWeight: 600, fontSize: bdFs, whiteSpace: 'nowrap', position: 'sticky', top: 0, zIndex: 1,
                }}>
                  <span style={{ textAlign: 'center' }}>{t('moleculer.boundary.col.no')}</span>
                  <span style={{ textAlign: 'center' }}>h</span>
                  <span style={{ textAlign: 'center' }}>k</span>
                  <span style={{ textAlign: 'center' }}>l</span>
                  <span title={t('moleculer.boundary.distance')} style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>d (Å)</span>
                  <span title={t('moleculer.boundary.unit.d')} style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>{t('moleculer.boundary.unit.d')}</span>
                  <span title={t('moleculer.boundary.sym')} style={{ textAlign: 'center' }}>{t('moleculer.boundary.col.sym')}</span>
                </div>
                {cutoffDraft.map((cp, idx) => {
                  const isSel = cutoffSelected === idx
                  return (
                    <div key={idx} data-testid={`cutoff-row-${idx}`}
                      onClick={() => setCutoffSelected(idx)}
                      style={{
                        display: 'grid', gridTemplateColumns: bdCols, alignItems: 'center', gap: 4,
                        padding: '3px 6px', cursor: 'pointer', fontSize: bdFs,
                        background: isSel ? 'var(--bg-tertiary, rgba(128,128,128,0.14))' : 'transparent',
                        borderTop: '0.5px solid var(--border-tertiary)',
                      }}>
                      <span style={{ color: 'var(--text-tertiary)', textAlign: 'center' }}>{idx + 1}</span>
                      {(['h', 'k', 'l'] as const).map((key) => (
                        <input key={key} type="number" step="1" data-testid={isSel ? `cutoff-${key}` : undefined}
                          value={cp[key]}
                          onChange={(e) => updateCutoffPlane(idx, { [key]: Number(e.target.value) })}
                          style={{ ...bdInput, textAlign: 'center' }} />
                      ))}
                      <input type="number" step="any" data-testid={isSel ? 'cutoff-distance' : undefined}
                        title={t('moleculer.boundary.distance')}
                        value={Number(cutoffDistanceAngstrom(cp, cell).toFixed(4))}
                        onChange={(e) => updateCutoffPlaneDistance(idx, Number(e.target.value), 'A')}
                        style={{ ...bdInput, textAlign: 'center' }} />
                      <input type="number" step="any" data-testid={isSel ? 'cutoff-distance-d' : undefined}
                        title={t('moleculer.boundary.unit.d')}
                        value={Number(cutoffDistanceTimesD(cp, cell).toFixed(4))}
                        onChange={(e) => updateCutoffPlaneDistance(idx, Number(e.target.value), 'd')}
                        style={{ ...bdInput, textAlign: 'center' }} />
                      <label style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', whiteSpace: 'nowrap' }}>
                        <input type="checkbox" data-testid={isSel ? 'cutoff-sym' : undefined} checked={cp.sym}
                          title={t('moleculer.boundary.sym')}
                          onChange={(e) => updateCutoffPlane(idx, { sym: e.target.checked })}
                          style={{ fontSize: bdFs, margin: 0, cursor: 'pointer' }} />
                      </label>
                    </div>
                  )
                })}
              </div>
            )}
            {boundaryError && (
              <div data-testid="boundary-error" style={{ fontSize: bdFs, color: 'var(--danger, #d62728)', marginBottom: 6 }}>
                {boundaryError}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
              <button type="button" data-testid="boundary-reset" style={bdBtn} onClick={() => {
                setBoundaryDraft([...DEFAULT_BOUNDARY] as BoundaryRange)
                setCutoffDraft([])
                setCutoffSelected(null)
                void onApplyBoundary(DEFAULT_BOUNDARY, [])
              }}>
                {t('moleculer.boundary.reset')}
              </button>
              <button type="button" data-testid="boundary-apply" style={bdBtn} onClick={() => void onApplyBoundary(boundaryDraft, cutoffDraft)}>
                {t('moleculer.boundary.apply')}
              </button>
            </div>
          </div>
        </PortalFlyout>
        )
      })()}
      <div className="fill" />
      <button
        type="button"
        className={`icon-btn${transparentExport ? ' active' : ''}`}
        data-testid="toolbar-transparent-bg"
        onClick={() => onBgChange(transparentExport ? bgFallbackRef.current : 'transparent')}
        title={transparentExport ? t('moleculer.bgTransparent') : t('moleculer.bgWhite')}
        aria-label={transparentExport ? t('moleculer.bgTransparent') : t('moleculer.bgWhite')}
      >
        <Square size={16} />
      </button>
      <span style={{ opacity: 0.4 }}>|</span>
      <ExportButton
        title={t('moleculer.export')}
        items={[
          { key: 'png', label: 'PNG' },
          { key: 'pdf', label: 'PDF' },
          { key: 'ppt', label: '→ PPT' },
          { key: 'articler', label: '→ Articler' },
          { key: 'canvas', label: '→ Canvas' },
        ]}
        onSelect={(k) => {
          if (k === 'png') quickExportPNG()
          else if (k === 'pdf') quickExportPDF()
          else if (k === 'ppt') exportMoleculePptx()
          else if (k === 'articler') {
            // Same framing as the PPT insert: full-window capture at the
            // chosen margin, rasterised by 3Dmol (WebGL has no vector form).
            const uri = captureImage('fullwindow', 0, 0, false, moleculeMargin / 100)
            if (!uri) { notify('Export failed: open a molecular structure first'); return }
            void requestArticlerInsert(uri, docId)
          }
          else if (k === 'canvas') onExport()
        }}
      />
      {/* No `accept` filter: extension-less VASP files (POSCAR / CONTCAR /
          XDATCAR) are otherwise hidden by the OS file dialog, which only
          matches extensions. Format is resolved by name + content sniffing. */}
      <input ref={fileRef} type="file" hidden onChange={onFile} />
      <input ref={volFileRef} type="file" accept=".cube,.dx,.vasp,.chgcar,.ccp4,.mrc,.map" hidden onChange={onVolFile} />
    </>
  )

  // ---- Right panel: Structure / Measurements / Style / Display ---------

  // ---- Outliner (atoms / bonds / polyhedra + per-atom props) ----------
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ atoms: true, bonds: true, poly: true })
  const [expandedAtoms, setExpandedAtoms] = useState<Record<string, boolean>>({})
  const toggleGroup = (g: string) => setOpenGroups((s) => ({ ...s, [g]: !s[g] }))
  const toggleElementAtoms = (el: string) => setExpandedAtoms((s) => ({ ...s, [el]: s[el] === false }))
  // Atoms shown in the Outliner follow Show boundary atoms: unchecking it
  // removes the periodic image copies so the list matches the visible atoms.
  const shownOutlinerAtoms = atomsList.filter(
    (a) => ui.showBoundaryAtoms !== false || origSerialsRef.current.has(a.serial)
  )
  const outlinerElementGroups: Array<{ elem: string; atoms: typeof atomsList }> = []
  {
    const byElem = new Map<string, typeof atomsList>()
    for (const a of shownOutlinerAtoms) {
      const el = elementSymbol(a.elem || 'X')
      if (!byElem.has(el)) byElem.set(el, [])
      byElem.get(el)!.push(a)
    }
    for (const [elem, list] of byElem) outlinerElementGroups.push({ elem, atoms: list })
  }
  const outlinerAtomBySerial = new Map<number, any>()
  for (const a of (modelRef.current?.atoms || [])) outlinerAtomBySerial.set(a.serial as number, a)
  // Single display-label map shared by Outliner, Properties, Bonds, Polyhedra
  // and on-screen labels — no panel exposes 3Dmol's internal serial any more.
  const labelOf = (serial: number) => displayLabelRef.current.get(serial) ?? '—'

  const outliner = (
    <div className="panel-section">
      <div className="panel-section-head">{t('moleculer.outliner')}</div>
      <div className="panel-section-body">
      <div className="outliner-scroll">
        {/* Atoms group */}
        <div className="outliner-group">
          <div className="outliner-group-head" onClick={() => toggleGroup('atoms')}>
            <span className="caret">{openGroups.atoms ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
            <Eye size={13} /> {t('moleculer.showAtoms')}
            <label className="panel-check" style={{ marginLeft: 'auto', fontSize: 11 }} onClick={(e) => e.stopPropagation()}>
              <input type="checkbox" checked={ui.showAtoms} onChange={onToggleAtoms} />
            </label>
          </div>
          {openGroups.atoms && (
            <div className="outliner-list">
              {outlinerElementGroups.length === 0 && <div style={{ padding: '6px 10px', fontSize: 12, color: 'var(--text-tertiary)' }}>{t('moleculer.noAtoms')}</div>}
              {outlinerElementGroups.map((eg) => {
                const col = cpkColor(eg.elem)
                const serials = eg.atoms.map((a) => a.serial)
                const selCount = serials.filter((s) => selectedRef.current.has(s)).length
                const atomsOn = ui.showAtoms !== false
                const visibleCount = eg.atoms.filter((a) => viewRef.current.atomOverrides[a.serial]?.visible !== false).length
                const allVisible = visibleCount === eg.atoms.length
                const anyVisible = visibleCount > 0
                // Tri-state parent: unchecked = all children unchecked (but
                // still clickable — checking one re-enables the parent and
                // selects only that subset); indeterminate = partial subset.
                const expanded = expandedAtoms[eg.elem] !== false
                return (
                  <div key={eg.elem}>
                    <div
                      className={`atom-group-row${selCount > 0 ? ' active' : ''}`}
                      data-testid="atom-group-row"
                      onClick={(ev) => {
                        selectedBondsRef.current = new Set()
                        setActiveAtom(null)
                        toggleOutlinerSelection(serials, ev.shiftKey || ev.ctrlKey || ev.metaKey)
                        applyAllStyles(viewerRef.current); persistView()
                      }}
                    >
                      <span className="caret" onClick={(e) => { e.stopPropagation(); toggleElementAtoms(eg.elem) }}>
                        {expanded ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
                      </span>
                      <span className="swatch" style={{ background: col }} />
                      <span className="elem">{eg.elem}</span>
                      <span className="serial">×{eg.atoms.length}</span>
                      <span className="ico" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={atomsOn && allVisible}
                          ref={(el) => { if (el) el.indeterminate = atomsOn && anyVisible && !allVisible }}
                          title={t('moleculer.visible')}
                          onChange={() => setAtomsVisible(serials, !(atomsOn && allVisible))}
                        />
                      </span>
                    </div>
                    {expanded && eg.atoms.map((a) => {
                      const atom = outlinerAtomBySerial.get(a.serial)
                      const label = labelOf(a.serial)
                      const visible = atomsOn && viewRef.current.atomOverrides[a.serial]?.visible !== false
                      return (
                        <div
                          key={a.serial}
                          className={`atom-row atom-child${selectedRef.current.has(a.serial) ? ' active' : ''}`}
                          data-testid="atom-child-row"
                          onClick={(ev) => {
                            selectedBondsRef.current = new Set()
                            toggleOutlinerSelection([a.serial], ev.shiftKey || ev.ctrlKey || ev.metaKey)
                            syncActiveAtom()
                            applyAllStyles(viewerRef.current); persistView()
                          }}
                        >
                          <span className="swatch" style={{ background: effectiveColor(a.elem, a.serial) }} />
                          <span className="elem">{label}</span>
                          <span className="serial" title={atom ? `${label} · (${atom.x.toFixed(3)}, ${atom.y.toFixed(3)}, ${atom.z.toFixed(3)})` : undefined} />
                          <span className="ico" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              checked={visible}
                              title={t('moleculer.visible')}
                              onChange={(e2) => toggleAtomVisible(a.serial, e2.target.checked)}
                            />
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Bonds group */}
        <div className="outliner-group">
          <div className="outliner-group-head" onClick={() => toggleGroup('bonds')}>
            <span className="caret">{openGroups.bonds ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
            <Box size={13} /> {t('moleculer.showBonds')}
            <label className="panel-check" style={{ marginLeft: 'auto', fontSize: 11 }} onClick={(e) => e.stopPropagation()}>
              <input type="checkbox" checked={ui.showBonds} onChange={onToggleBonds} />
            </label>
          </div>
          {openGroups.bonds && (
            <div className="outliner-list">
              {bondsList.length === 0 && <div style={{ padding: '6px 10px', fontSize: 12, color: 'var(--text-tertiary)' }}>{t('moleculer.noBonds')}</div>}
              {bondsList.map((b, idx) => {
                const bkey = b.i < b.j ? `${b.i}-${b.j}` : `${b.j}-${b.i}`
                const both = selectedRef.current.has(b.i) && selectedRef.current.has(b.j)
                const bondSel = selectedBondsRef.current.has(bkey)
                const bondsOn = ui.showBonds !== false
                const bvis = bondsOn && viewRef.current.bondVis?.[bkey] !== false
                return (
                  <div
                    key={`${b.i}-${b.j}-${idx}`}
                    className={`bond-row${both || bondSel ? ' active' : ''}`}
                    onClick={(ev) => {
                      // Selecting a bond clears any previous atom selection.
                      selectedRef.current = new Set()
                      setActiveAtom(null)
                      const set = selectedBondsRef.current
                      const same = set.size === 1 && set.has(bkey)
                      if (ev.shiftKey || ev.ctrlKey || ev.metaKey) {
                        if (same) set.delete(bkey)
                        else set.add(bkey)
                      } else if (same) {
                        set.delete(bkey)
                      } else {
                        selectedBondsRef.current = new Set([bkey])
                      }
                      rebuildScene(viewerRef.current)
                      persistView()
                    }}
                  >
                    <span className="swatch" style={{ background: effectiveColor(b.ei, b.i) }} />
                    <span className="elem">{labelOf(b.i)}</span>
                    <span className="bond-dash">{b.order === 3 ? '≡' : b.order === 2 ? '=' : '–'}</span>
                    <span className="swatch" style={{ background: effectiveColor(b.ej, b.j) }} />
                    <span className="elem">{labelOf(b.j)}</span>
                    <span className="ico" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={bvis} title={t('moleculer.visible')} onChange={(e) => toggleBond(bkey, e.target.checked)} />
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Polyhedra group */}
        <div className="outliner-group">
          <div className="outliner-group-head" onClick={() => toggleGroup('poly')}>
            <span className="caret">{openGroups.poly ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
            <Layers size={13} /> {t('moleculer.polyhedra')}
            <label className="panel-check" style={{ marginLeft: 'auto', fontSize: 11 }} onClick={(e) => e.stopPropagation()}>
              <input type="checkbox" checked={ui.showPolyhedra} onChange={onTogglePolyhedra} />
            </label>
          </div>
          {openGroups.poly && polyCenters.length === 0 && (
            <div style={{ padding: '6px 10px', fontSize: 12, color: 'var(--text-tertiary)' }}>{t('moleculer.noPolyhedra')}</div>
          )}
          {openGroups.poly && polyCenters.length > 0 && (
            <div className="outliner-list">
              {polyCenters.map((p) => {
                const polyOn = ui.showPolyhedra !== false
                const pvis = polyOn && viewRef.current.polyVis?.[p.serial] !== false
                return (
                  <div
                    key={p.serial}
                    className={`atom-row${selectedRef.current.has(p.serial) ? ' active' : ''}`}
                    onClick={(ev) => {
                      selectedBondsRef.current = new Set()
                      toggleOutlinerSelection([p.serial], ev.shiftKey || ev.ctrlKey || ev.metaKey)
                      syncActiveAtom()
                      applyAllStyles(viewerRef.current); persistView()
                    }}
                  >
                    <span className="swatch" style={{ background: effectiveColor(p.elem, p.serial) }} />
                    <span className="elem">{labelOf(p.serial)}</span>
                    <span className="serial">CN {p.cn}</span>
                    <span className="ico" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={pvis}
                        title={t('moleculer.visible')}
                        onChange={(e) => togglePolyVisible(p.serial, e.target.checked)}
                      />
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      </div>
    </div>
  )
  const measureHint =
    measureMode === 'select'
      ? ''
      : measureMode === 'addH'
      ? t('moleculer.measure.helpAddH')
      : measureMode === 'deleteAtom'
      ? t('moleculer.measure.helpDeleteAtom')
      : measureMode === 'fragment'
      ? armedFragment
        ? t('moleculer.measure.helpFragmentArmed')
            .replace('{name}', armedFragment.kind === 'element' ? armedFragment.tpl.label : armedFragment.value)
            .replace('{action}', armedFragment.kind === 'element' ? 'substitute / change its element' : 'attach the ring')
        : t('moleculer.measure.helpFragmentPick')
      : t('moleculer.measure.helpMeasuring')
          .replace('{type}', MEASURE_TITLE[measureMode].toLowerCase())
          .replace('{need}', String(MEASURE_NEED[measureMode]))
          .replace('{pending}', String(pendingCount))

  // ── Draggable vertical split: Outliner (top row) ↔ Properties (bottom row) ──
  // The Outliner row is content-sized by default (no forced blank gap); the
  // splitter sets an explicit pixel height on it so it stays draggable.
  const [splitPx, setSplitPx] = useState<number | null>(null)
  const splitRef = useRef<HTMLDivElement>(null)
  const splitDragging = useRef(false)
  const onSplitterDown = (e: ReactMouseEvent) => {
    e.preventDefault()
    splitDragging.current = true
    const move = (ev: MouseEvent) => {
      if (!splitDragging.current || !splitRef.current) return
      const rect = splitRef.current.getBoundingClientRect()
      if (rect.height <= 0) return
      let px = ev.clientY - rect.top
      px = Math.max(90, Math.min(rect.height - 140, px))
      setSplitPx(px)
    }
    const up = () => {
      splitDragging.current = false
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  const outlinerRowStyle: CSSProperties = splitPx != null ? { height: splitPx, flex: '0 0 auto' } : {}

  // Display / rendering settings live in the status-bar Settings popover,
  // keeping the right Properties panel focused on structure & measurements.
  const settingsContent = (
    <>
      <div className="prop-group">
        <div className="prop-group-head">{t('moleculer.style')}</div>
        <div className="prop-group-body">
          <div className="panel-label">{t('moleculer.display.rendering')}</div>
          <select data-testid="display-rendering" value={ui.style} onChange={(e) => onStyleChange(e.target.value as StyleKey)}>
            {(Object.keys(STYLE_LABELS) as StyleKey[]).map((k) => (
              <option key={k} value={k}>{STYLE_LABELS[k]}</option>
            ))}
          </select>
          <div className="panel-label">{t('moleculer.display.atomRadius')} · {ui.atomScale.toFixed(2)}</div>
          <input type="range" min={0.1} max={1.2} step={0.05} value={ui.atomScale} onChange={(e) => onAtomScale(Number(e.target.value))} {...persistSliderProps} />
          <div className="panel-label">{t('moleculer.display.bondRadius')} · {ui.bondRadius.toFixed(2)}</div>
          <input type="range" min={0.04} max={0.4} step={0.01} value={ui.bondRadius} onChange={(e) => onBondRadius(Number(e.target.value))} {...persistSliderProps} />
          <div className="panel-label">{t('moleculer.colorScheme')}</div>
          <select value={ui.colorScheme} onChange={(e) => onColorScheme(e.target.value as ColorScheme)}>
            <option value="cpk">{t('moleculer.colorscheme.cpk')}</option>
            <option value="uniform">{t('moleculer.colorscheme.uniform')}</option>
            <option value="chain">{t('moleculer.colorscheme.chain')}</option>
          </select>
          {ui.colorScheme === 'uniform' && (
            <div className="panel-check" style={{ marginTop: 2 }}>
              <ColorField value={ui.uniformColor} onChange={(v) => onUniformColor(v)} allowTransparent={false} />
            </div>
          )}
          <div className="panel-label">{t('moleculer.renderStyle')}</div>
          <select value={ui.renderStyle} onChange={(e) => onRenderStyleChange(e.target.value as RenderStyleKey)}>
            {(Object.keys(RENDER_STYLE_LABELS) as RenderStyleKey[]).map((k) => (
              <option key={k} value={k}>{RENDER_STYLE_LABELS[k]}</option>
            ))}
          </select>
          {ui.renderStyle === 'outline' && (
            <>
              <div className="panel-label">{t('moleculer.outlineColor')}</div>
              <div className="panel-check" style={{ marginTop: 2 }}>
                <ColorField value={ui.outlineColor} onChange={(v) => onOutlineColorChange(v)} allowTransparent={false} />
              </div>
              <div className="panel-label" style={{ marginTop: 6 }}>{t('moleculer.outlineWidth')}</div>
              <input
                type="range"
                min={0.02}
                max={0.5}
                step={0.01}
                value={ui.outlineWidth}
                onChange={(e) => onOutlineWidthChange(parseFloat(e.target.value))}
              />
              <span className="mol-prop-hint">{ui.outlineWidth.toFixed(2)}</span>
            </>
          )}
        </div>
      </div>

      <div className="prop-group">
        <div className="prop-group-head">{t('moleculer.surface')}</div>
        <div className="prop-group-body">
          <div className="panel-label">{t('moleculer.surface.type')}</div>
          <select value={ui.surface} onChange={(e) => onSurfaceChange(e.target.value as SurfaceKey)}>
            <option value="none">{t('moleculer.surface.none')}</option>
            <option value="sas">{t('moleculer.surface.sas')}</option>
            <option value="ses">{t('moleculer.surface.ses')}</option>
            <option value="vdw">{t('moleculer.surface.vdw')}</option>
          </select>
          {ui.surface !== 'none' && (
            <>
              <div className="panel-label">{t('moleculer.surface.opacity')} · {ui.surfaceOpacity.toFixed(2)}</div>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.05}
                value={ui.surfaceOpacity}
                onChange={(e) => onSurfaceOpacity(Number(e.target.value))}
                {...persistSliderProps}
              />
            </>
          )}
        </div>
      </div>

      <div className="prop-group">
        <div className="prop-group-head">{t('moleculer.display')}</div>
        <div className="prop-group-body">
          <div className="panel-label">{t('moleculer.background')}</div>
          <div className="panel-check">
            <ColorField
              value={ui.bgColor === 'transparent' ? bgFallbackRef.current : ui.bgColor}
              onChange={(v) => onBgChange(v)}
              allowTransparent={false}
            />
          </div>
          <label className="panel-check">
            <input type="checkbox" data-testid="display-transparent-bg" checked={ui.bgColor === 'transparent'} onChange={(e) => onBgChange(e.target.checked ? 'transparent' : bgFallbackRef.current)} />
            {t('moleculer.display.transparentBg')}
          </label>
          <label className="panel-check">
            <input type="checkbox" checked={ui.showUnitCell} onChange={onToggleUnitCell} />
            {t('moleculer.showUnitCell')}
          </label>
          {ui.showUnitCell && (
            <div style={{ marginLeft: 20, marginBottom: 4 }}>
              <div className="panel-label">{t('moleculer.display.cellLineWidth')} · {ui.cellLineWidth}</div>
              <input
                type="range"
                min={0.5}
                max={8}
                step={0.5}
                value={ui.cellLineWidth}
                onChange={(e) => { setView({ cellLineWidth: Number(e.target.value) }); rebuildScene() }}
                {...persistSliderProps}
                style={{ width: '100%' }}
              />
            </div>
          )}
          <label className="panel-check" data-testid="thermal-ellipsoids-row">
            <input
              type="checkbox"
              data-testid="thermal-ellipsoids-toggle"
              checked={ui.showThermalEllipsoids}
              onChange={onToggleThermalEllipsoids}
            />
            {t('moleculer.display.thermalEllipsoids')}
          </label>
          {ui.showThermalEllipsoids && (
            <div style={{ marginLeft: 20, marginBottom: 4 }}>
              <div className="panel-label">
                {t('moleculer.display.ellipsoidProbability')}
              </div>
              <select
                data-testid="thermal-probability"
                value={ui.ellipsoidProbability}
                onChange={(e) => onEllipsoidProbability(Number(e.target.value))}
                style={{
                  padding: '2px 4px', borderRadius: 4,
                  border: '0.5px solid var(--border-tertiary)',
                  background: 'var(--bg-secondary)', color: 'var(--text-primary)',
                }}
              >
                {[0.3, 0.5, 0.9].map((p) => (
                  <option key={p} value={p}>{Math.round(p * 100)}%</option>
                ))}
              </select>
              <div
                data-testid="thermal-ellipsoid-hint"
                className="mol-prop-hint"
                style={{ marginTop: 3 }}
              >
                {t('moleculer.display.ellipsoidHint')
                  .replace('{count}', String(anisoCount))}
              </div>
            </div>
          )}
          <label className="panel-check">
            <input type="checkbox" data-testid="display-show-axes" checked={ui.showAxes} onChange={onToggleAxes} />
            {t('moleculer.showAxes')}
          </label>
          {ui.showAxes && (
            <>
              <div className="panel-label">{t('moleculer.display.axesScale')} · {ui.axesScale.toFixed(1)}×</div>
              <input
                type="range" data-testid="display-axes-scale"
                min={MIN_AXES_SCALE} max={MAX_AXES_SCALE} step={0.1} value={ui.axesScale}
                onChange={(e) => onAxesScale(Number(e.target.value))}
                {...persistSliderProps}
              />
            </>
          )}
          <label className="panel-check">
            <input type="checkbox" data-testid="display-boundary-atoms" checked={ui.showBoundaryAtoms} onChange={onToggleBoundaryAtoms} />
            {t('moleculer.display.boundaryAtoms')}
          </label>
          <label className="panel-check">
            <input type="checkbox" data-testid="display-atom-labels" checked={ui.showAtomLabels} onChange={onToggleAtomLabels} />
            {t('moleculer.showLabels')}
          </label>
          <label className="panel-check">
            <input type="checkbox" data-testid="display-atom-indices" checked={ui.showAtomIndices} onChange={onToggleAtomIndices} />
            {t('moleculer.showIndices')}
          </label>
          <label className="panel-check">
            <input type="checkbox" checked={ui.spin} onChange={(e) => onToggleSpin(e.target.checked)} />
            {t('moleculer.spin')}
          </label>
          <div className="panel-label">{t('moleculer.display.spinSpeed')} · {ui.spinSpeed.toFixed(1)}</div>
          <input type="range" min={0.2} max={5} step={0.1} value={ui.spinSpeed} onChange={(e) => onSpinSpeed(Number(e.target.value))} {...persistSliderProps} />
        </div>
      </div>

      {traj.count > 1 && (
        <div className="prop-group">
          <div className="prop-group-head">{t('moleculer.trajectory')}</div>
          <div className="prop-group-body">
            <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
              <button
                type="button"
                className="panel-btn"
                onClick={() => (traj.playing ? pauseTraj() : playTraj())}
              >
                {traj.playing ? t('moleculer.trajectory.pause') : t('moleculer.trajectory.play')}
              </button>
              <label className="panel-check" style={{ marginLeft: 'auto' }}>
                <input
                  type="checkbox"
                  checked={traj.loop}
                  onChange={(e) => setTraj((p) => ({ ...p, loop: e.target.checked }))}
                />
                {t('moleculer.trajectory.loop')}
              </label>
            </div>
            <div className="panel-label">{t('moleculer.trajectory.frame')} · {traj.current + 1} / {traj.count}</div>
            <input
              type="range"
              min={0}
              max={Math.max(1, traj.count - 1)}
              step={1}
              value={traj.current}
              onChange={(e) => setTrajFrame(Number(e.target.value))}
            />
            <div className="panel-label">{t('moleculer.trajectory.speed')} · {traj.speed.toFixed(1)}×</div>
            <input
              type="range"
              min={0.2}
              max={20}
              step={0.1}
              value={traj.speed}
              onChange={(e) => setTrajSpeed(Number(e.target.value))}
            />
          </div>
        </div>
      )}

      <div className="prop-group">
        <div className="prop-group-head">{t('moleculer.density')}</div>
        <div className="prop-group-body">
          {!hasVolume ? (
            <button type="button" className="panel-btn" onClick={() => volFileRef.current?.click()}>
              {t('moleculer.density.load')}
            </button>
          ) : (
            <>
              <div className="panel-label">{t('moleculer.density.isoval')} · {volParams.isoval.toFixed(3)}</div>
              <input
                type="range"
                min={0.001}
                max={0.5}
                step={0.001}
                value={volParams.isoval}
                onChange={(e) => updateVolParam({ isoval: Number(e.target.value) })}
              />
              <div className="panel-label">{t('moleculer.density.opacity')} · {volParams.opacity.toFixed(2)}</div>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.05}
                value={volParams.opacity}
                onChange={(e) => updateVolParam({ opacity: Number(e.target.value) })}
              />
              <div className="panel-label">{t('moleculer.density.color')}</div>
              <div className="panel-check">
                <ColorField value={volParams.color} onChange={(v) => updateVolParam({ color: v })} allowTransparent={false} />
              </div>
              <label className="panel-check">
                <input
                  type="checkbox"
                  checked={volParams.negIso}
                  onChange={(e) => updateVolParam({ negIso: e.target.checked })}
                />
                {t('moleculer.density.negative')}
              </label>
              {volParams.negIso && (
                <div className="panel-check">
                  <ColorField value={volParams.negColor} onChange={(v) => updateVolParam({ negColor: v })} allowTransparent={false} />
                </div>
              )}
              <button type="button" className="panel-btn btn-danger" style={{ marginTop: 6 }} onClick={removeVolumeData}>
                {t('moleculer.density.remove')}
              </button>
            </>
          )}
        </div>
      </div>
    </>
  )

  const panel = (
    <div className="ws-phonecol mol-split" ref={splitRef}>
      <div className="ws-col-left mol-row" style={outlinerRowStyle}>{outliner}</div>
      <div className="mol-splitter" onMouseDown={onSplitterDown} title={t('moleculer.dragToResize')}>
        <span className="mol-splitter-grip" />
      </div>
      <div className="ws-col-right mol-row">
        <div className="panel-section mol-props">
          <div className="panel-section-head">{t('moleculer.properties')}</div>
          <div className="panel-section-body">
            <div className="prop-group">
              <div className="prop-group-head">{t('moleculer.structure')}</div>
              <div className="prop-group-body">
                <div className="panel-label">{t('moleculer.structure.format')}</div>
                <div className="readonly-value">{info.format.toUpperCase()}</div>
                <div className="panel-label">{t('moleculer.structure.atoms')}</div>
                <div className="readonly-value">{info.atoms}</div>
                <div className="panel-label">{t('moleculer.structure.formula')}</div>
                <div className="readonly-value">{info.formula}</div>
              </div>
            </div>

            {/* Selected-atom properties */}
            {activeAtom != null && (
              <div className="prop-group">
                <div className="prop-group-head">{t('moleculer.structure.selectedAtom')}</div>
                <div className="prop-group-body">
                  {activeAtom != null && (
                    <div className="atom-prop">
                      {(() => {
                        const cur = (atomsList.find((a) => a.serial === activeAtom)?.elem || 'X')
                        const opts = COMMON_ELEMENTS.includes(cur) ? COMMON_ELEMENTS : [cur, ...COMMON_ELEMENTS]
                        return (
                          <>
                            <div className="panel-label">{tr('moleculer.atomProp.title', { label: labelOf(activeAtom) })}</div>
                            <div className="row">
                              <span>{t('moleculer.atomProp.element')}</span>
                              <select
                                className="elem-select"
                                value={cur}
                                onChange={(e) => changeAtomElement(activeAtom, e.target.value)}
                              >
                                {opts.map((el) => (
                                  <option key={el} value={el}>{el}</option>
                                ))}
                              </select>
                            </div>
                          </>
                        )
                      })()}
                      <div className="row">
                        <span>{t('moleculer.atomProp.color')}</span>
                        <ColorField
                          value={activeOverride?.color || effectiveColor(atomsList.find((a) => a.serial === activeAtom)?.elem || 'X', activeAtom)}
                          onChange={(v) => setAtomOverride(activeAtom, { color: v })}
                          allowTransparent={false}
                        />
                        {activeOverride?.color && <button className="mol-prop-link" onClick={() => setAtomOverride(activeAtom, { color: undefined })}>{t('moleculer.atomProp.reset')}</button>}
                      </div>
                      <div className="row">
                        <span>{t('moleculer.atomProp.radius')}</span>
                        <input type="range" min={0.1} max={1.5} step={0.05} value={activeOverride?.scale ?? ui.atomScale} onChange={(e) => setAtomOverride(activeAtom, { scale: Number(e.target.value) })} />
                        <span style={{ width: 32, textAlign: 'right' }}>{(activeOverride?.scale ?? ui.atomScale).toFixed(2)}</span>
                      </div>
                      <label className="panel-check">
                        <input type="checkbox" checked={activeOverride?.visible !== false} onChange={(e) => toggleAtomVisible(activeAtom, e.target.checked)} />
                        {t('moleculer.atomProp.visible')}
                      </label>
                    </div>
                  )}
                  {activeAtom != null && siteInfo?.get(activeAtom) && (() => {
                    const si = siteInfo.get(activeAtom)!
                    const fmt3 = (v: [number, number, number]) => v.map((x) => x.toFixed(4)).join(', ')
                    return (
                      <div className="atom-prop" data-testid="site-details">
                        <div className="panel-label">{t('moleculer.site.title')}</div>
                        <div className="row"><span>{t('moleculer.site.site')}</span><span>{si.siteLabel}</span></div>
                        <div className="row">
                          <span>{t('moleculer.site.wyckoff')}</span>
                          <span>{si.wyckoff}{si.wyckoffEstimated ? t('moleculer.site.estimated') : ''}</span>
                        </div>
                        <div className="row"><span>{t('moleculer.site.multiplicity')}</span><span>{si.multiplicity}</span></div>
                        <div className="row"><span>{t('moleculer.site.siteSymmetry')}</span><span>{tr('moleculer.site.order', { order: si.siteSymmetryOrder })}</span></div>
                        <div className="row"><span>{t('moleculer.site.operation')}</span><span className="mol-prop-value">{si.symop}</span></div>
                        <div className="row"><span>{t('moleculer.site.translation')}</span><span className="mol-prop-value">{fmt3(si.translation)}</span></div>
                        <div className="row"><span>{t('moleculer.site.fractional')}</span><span className="mol-prop-value">{fmt3(si.frac)}</span></div>
                        {si.uiso != null && <div className="row"><span>{t('moleculer.site.uiso')}</span><span className="mol-prop-value">{si.uiso.toFixed(4)}</span></div>}
                        {si.aniso && (
                          <div className="row">
                            <span>{tr('moleculer.site.aniso', { kind: si.aniso.kind === 'beta' ? 'β' : 'U' })}</span>
                            <span className="mol-prop-value">
                              {[si.aniso.u11, si.aniso.u22, si.aniso.u33, si.aniso.u12, si.aniso.u13, si.aniso.u23]
                                .map((x) => x.toFixed(3)).join(', ')}
                            </span>
                          </div>
                        )}
                        {si.occupancy != null && <div className="row"><span>{t('moleculer.site.occupancy')}</span><span>{si.occupancy.toFixed(3)}</span></div>}
                      </div>
                    )
                  })()}
                </div>
              </div>
            )}
            <div className="prop-group">
              <div className="prop-group-head">{t('moleculer.symmetry')}</div>
              <div className="prop-group-body">
                <button
                  type="button"
                  className="panel-btn"
                  onClick={() => {
                    try {
                      const model = viewerRef.current?.getModel?.()
                      if (!model?.atoms?.length) return
                      const atoms = model.atoms.map((a: any) => ({
                        elem: a.elem || a.element || 'C',
                        x: a.x ?? 0, y: a.y ?? 0, z: a.z ?? 0,
                      }))
                      const result = detectPointGroup(atoms)
                      setSymResult(result)
                    } catch { /* ignore */ }
                  }}
                  style={{ marginBottom: 6 }}
                >
                  {t('moleculer.analyzeSymmetry')}
                </button>
                {symResult && (
                  <div className="mol-prop-value" style={{ textAlign: 'left', lineHeight: 1.5 }}>
                    <div style={{ fontWeight: 600, color: 'var(--accent)' }}>{symResult.pointGroup}</div>
                    <div className="mol-prop-hint" style={{ marginTop: 2 }}>{symResult.description}</div>
                    {symResult.elements.length > 0 && (
                      <div className="mol-prop-hint" style={{ marginTop: 4 }}>
                        {symResult.elements.map((e, i) => (
                          <div key={i}>• {e}</div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="prop-group">
              <div className="prop-group-head">{t('moleculer.measurements')}</div>
              <div className="prop-group-body">
                {measureHint && <div className="mol-prop-hint">{measureHint}</div>}
                {measurements.length === 0 ? (
                  <div className="mol-prop-hint">{t('moleculer.measure.empty')}</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {measurements.map((m) => (
                      <div key={m.id} className="meas-row">
                        <span className="meas-label">
                          {m.type === 'distance' ? 'L' : m.type === 'angle' ? '∠' : 'θ'}{' '}
                          {m.atoms.map((a) => a.elem + a.serial).join('–')}
                        </span>
                        <span className="meas-value">
                          {m.value.toFixed(m.type === 'distance' ? 3 : 1)}
                          {MEASURE_UNIT[m.type]}
                        </span>
                        <button className="meas-del" title={t('moleculer.measure.delete')} onClick={() => removeMeasurement(m.id)}>
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

          </div>
        </div>
      </div>
    </div>
  )


  // Focus-aware Select All (Cmd/Ctrl+A routed by App.tsx while the cursor sits
  // over the Moleculer region): select every atom and every bond. We fill the
  // self-managed selection sets, then repaint + rebuild the scene.
  useEffect(() => {
    const onSelectAll = () => {
      const model: any = modelRef.current
      if (!model || !model.atoms) return
      selectedRef.current = new Set(model.atoms.map((a: any) => a.serial))
      selectedBondsRef.current = new Set(
        bondsListRef.current.map((b) => (b.i < b.j ? `${b.i}-${b.j}` : `${b.j}-${b.i}`))
      )
      applyAllStyles(viewerRef.current)
      rebuildScene(viewerRef.current)
    }
    window.addEventListener('ctt:select-all-moleculer', onSelectAll)
    return () => window.removeEventListener('ctt:select-all-moleculer', onSelectAll)
  }, [])

  return (
    <ViewerFrame toolbar={toolbar} toolbox={toolbox} panel={panel} region="moleculer">
      <div className="mol-content" style={{ position: 'relative', flex: 1, minHeight: 0, minWidth: 0, display: 'flex' }}>
        <div
          ref={hostRef}
          className="fill"
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            border: '0.5px solid var(--border-tertiary)',
            borderRadius: 8,
            position: 'relative',
            cursor: measureMode === 'select' ? 'default' : 'crosshair',
          }}
          onMouseMove={onHostMouseMove}
          onMouseLeave={() => setCursorXYZ(null)}
        >
          {status === 'loading' && (
            <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: 'var(--text-tertiary)' }}>
              {t('moleculer.initializing')}
            </div>
          )}
          {status === 'error' && (
            <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: 'var(--danger)', padding: 16 }}>
              {t('moleculer.loadFailed')}
            </div>
          )}
          {marquee && (
            <div
              className="mol-marquee"
              data-testid="mol-marquee"
              style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
            />
          )}
          {/* Live world-coordinates under the cursor (top-left). Uses the
              shared `.coord-readout` pill so it matches the Canvas viewer. */}
          {(
            <div className="coord-readout" data-testid="moleculer-coord-readout">
              {(() => {
                const cell = cellRef.current
                const periodic = !!(cell && isValidCell(cell))
                if (periodic && cell) {
                  const f = cursorXYZ && cursorXYZ.every(Number.isFinite)
                    ? cartToFrac(cursorXYZ as V3, cell)
                    : null
                  return f && f.every(Number.isFinite)
                    ? `a ${f[0].toFixed(3)}  b ${f[1].toFixed(3)}  c ${f[2].toFixed(3)}`
                    : 'a —  b —  c —'
                }
                return cursorXYZ && cursorXYZ.every(Number.isFinite)
                  ? `X ${cursorXYZ[0].toFixed(3)}  Y ${cursorXYZ[1].toFixed(3)}  Z ${cursorXYZ[2].toFixed(3)}`
                  : 'X —  Y —  Z —'
              })()}
            </div>
          )}
          {/* "Show coordinate axes": a REAL 3D compass (OpenGL cylinder+cone
              arrows with lighting and depth buffering) rendered by a dedicated
              transparent 3Dmol viewer synced to the main camera's rotation.
              Periodic structures use unit-cell basis vectors a/b/c (direction
              and relative length); non-periodic use Cartesian X/Y/Z. */}
          {(() => {
            const k = clampAxesScale(ui.axesScale)
            // Integer CSS size so the 3Dmol canvas buffer maps 1:1 to device
            // pixels (no subpixel resampling blur).
            const S = Math.round(64 * k)
            const periodic = !!(cellRef.current && isValidCell(cellRef.current))
            return (
              <div
                className="mol-axes"
                {...(ui.showAxes ? { 'data-testid': 'moleculer-coordinate-axes' } : {})}
                data-axes-3d="1"
                data-mode={periodic ? 'lattice' : 'cartesian'}
                data-handedness="right"
                data-scale={k}
                style={{ width: S, height: S, visibility: ui.showAxes ? 'visible' : 'hidden' }}
                title={t(periodic ? 'moleculer.coordAxesLattice' : 'moleculer.coordAxes')}
                onClick={onCompassClick}
              >
                <div ref={compassHostRef} className="mol-axes-canvas" />
              </div>
            )
          })()}
        </div>
      </div>
      {/* Bottom timeline — multi-frame scrub/play controls. Only shown when the
          loaded document actually carries more than one frame (#650). Sits
          between the viewport and the shared status bar, matching the other
          viewers' chrome layout. */}
      {traj.count > 1 && (
        <div
          className="mol-timeline"
          style={{
            display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
            padding: '6px 10px', borderTop: '0.5px solid var(--border-tertiary)',
            background: 'var(--bg-secondary, #f6f7f9)', fontSize: 12, color: 'var(--text-primary)',
          }}
        >
          <button type="button" className="panel-btn" onClick={() => (traj.playing ? pauseTraj() : playTraj())}>
            {traj.playing ? t('moleculer.pause') : t('moleculer.play')}
          </button>
          <button type="button" className="panel-btn" title={t('moleculer.timeline.first')} onClick={() => setTrajFrame(0)}>
            ⏮
          </button>
          <button type="button" className="panel-btn" title={t('moleculer.timeline.prev')} onClick={() => setTrajFrame(traj.current - 1)}>
            <ChevronLeft size={14} strokeWidth={2} aria-hidden />
          </button>
          <span style={{ minWidth: 92, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
            {t('moleculer.frameCount').replace('{current}', String(traj.current + 1)).replace('{total}', String(traj.count))}
          </span>
          <button type="button" className="panel-btn" title={t('moleculer.timeline.next')} onClick={() => setTrajFrame(traj.current + 1)}>
            <ChevronRight size={14} strokeWidth={2} aria-hidden />
          </button>
          <button type="button" className="panel-btn" title={t('moleculer.timeline.last')} onClick={() => setTrajFrame(traj.count - 1)}>
            ⏭
          </button>
          <input
            type="range" min={0} max={Math.max(1, traj.count - 1)} step={1} value={traj.current}
            style={{ flex: 1, minWidth: 160 }} onChange={(e) => setTrajFrame(Number(e.target.value))}
            aria-label={t('moleculer.frame')}
          />
          <label className="panel-check" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input type="checkbox" checked={traj.loop} onChange={(e) => setTraj((p) => ({ ...p, loop: e.target.checked }))} />
            {t('moleculer.timeline.loop')}
          </label>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {t('moleculer.timeline.speed')} · {traj.speed.toFixed(1)}×
            <input type="range" min={0.2} max={20} step={0.1} value={traj.speed} onChange={(e) => setTrajSpeed(Number(e.target.value))} />
          </span>
        </div>
      )}
      {/* Bottom status bar — same position (inside main, between toolbox and
          panel) and styling as the Canvas / Graph viewers. Zoom controls on the
          right; % is relative to the fitted view (100% == zoomTo). */}
      <ViewerStatusBar
        left={
          <>
            {/* Settings — mirrors Sketcher's status-bar Settings button.
                Display / style / surface / density settings were moved here so
                the right Properties panel stays focused on object properties. */}
            <div className="mol-settings-wrap">
              <button
                ref={settingsBtnRef}
                type="button"
                data-testid="moleculer-settings-button"
                title={t('moleculer.settings')}
                onClick={() => { setMolSettingsOpen((v) => !v); setExtraInfoOpen(false) }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 20,
                  padding: '0 8px',
                  fontSize: 12,
                  fontWeight: 600,
                  color: molSettingsOpen ? 'var(--accent)' : 'var(--text-secondary)',
                  background: molSettingsOpen ? 'var(--bg-primary)' : 'transparent',
                  border: `0.5px solid ${molSettingsOpen ? 'var(--accent)' : 'var(--border-tertiary)'}`,
                  borderRadius: 6,
                  cursor: 'pointer',
                }}
              >
                <Settings size={14} />
                {t('moleculer.settings')}
              </button>
              {molSettingsOpen && (
                <div
                  className="mol-settings-pop mol-props"
                  data-testid="moleculer-settings-pop"
                  style={{ maxHeight: settingsMaxH }}
                >
                    <div className="mol-settings-title" style={{ marginBottom: 8 }}>{t('moleculer.settings')}</div>
                    {settingsContent}
                </div>
              )}
            </div>
            <ExtraInfoButton
              width={480}
              open={extraInfoOpen}
              onOpenChange={(o) => { setExtraInfoOpen(o); if (o) setMolSettingsOpen(false) }}
            >
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>{t('moleculer.source')}</div>
            <textarea
              spellCheck={false}
              value={sourceText}
              onChange={(e) => {
                const v = e.target.value
                setSourceText(v)
                if (cellSupported) {
                  const c = cellOfText(v, activeSrcFormat)
                  if (c) setCellInputs(c)
                }
              }}
              style={{
                width: '100%',
                minHeight: 240,
                maxHeight: 320,
                resize: 'vertical',
                margin: 0,
                overflow: 'auto',
                padding: '6px 8px',
                borderRadius: 6,
                border: '0.5px solid var(--border-tertiary)',
                background: 'var(--bg-secondary)',
                color: 'var(--text-primary)',
                fontSize: 11,
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                whiteSpace: 'pre',
                boxSizing: 'border-box',
              }}
              placeholder={t('moleculer.noSource')}
            />
            {sourceError && (
              <div data-testid="source-error" style={{ fontSize: 11, color: 'var(--danger, #d62728)', marginTop: 6, lineHeight: 1.4 }}>
                {sourceError}
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                {(activeSrcFormat || '?').toUpperCase()} · {sourceText ? sourceText.split('\n').length : 0} lines
              </span>
              <select
                value={activeSrcFormat}
                onChange={(e) => setSrcFormat(e.target.value)}
                title={t('moleculer.formatHint')}
                style={{ fontSize: 11, padding: '2px 4px', borderRadius: 4, border: '0.5px solid var(--border-tertiary)' }}
              >
                <option value="xyz">XYZ</option>
                <option value="cif">CIF</option>
                <option value="pdb">PDB</option>
                <option value="mol">MOL</option>
                <option value="sdf">SDF</option>
                <option value="pqr">PQR</option>
                <option value="mol2">MOL2</option>
                <option value="poscar">POSCAR</option>
                <option value="extxyz">Extended XYZ</option>
                <option value="gjf">GJF</option>
              </select>
              <div style={{ flex: 1 }} />
              <button
                disabled={!sourceText}
                onClick={() => navigator.clipboard?.writeText(sourceText)}
              >{t('dataviewer.copy')}</button>
              <button
                data-testid="source-apply"
                disabled={!sourceText}
                onClick={() => void applySourceSafe()}
              >{t('moleculer.apply')}</button>
            </div>
            </ExtraInfoButton>
          </>
        }
        zoomPct={Math.round(molZoom * 100)}
        onZoomOut={() => molZoomBy(1 / 1.25)}
        onZoomIn={() => molZoomBy(1.25)}
        onReset={molFit}
        onFit={molFit}
      />
      {modal}
      {orientationOpen && (
        <div
          data-testid="orientation-dialog"
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000,
          }}
          onClick={() => setOrientationOpen(false)}
        >
          <div style={{
            background: 'var(--bg-primary,#fff)', borderRadius: 10, padding: '16px 20px', width: 400,
            boxShadow: '0 12px 40px rgba(0,0,0,0.25)', color: 'var(--text-primary)', fontSize: 12,
            display: 'flex', flexDirection: 'column', gap: 12,
          }} onClick={(e) => e.stopPropagation()}>
            <div style={{ fontSize: 14, fontWeight: 700, borderBottom: '1px solid var(--border-tertiary)', paddingBottom: 8 }}>
              {t('moleculer.orientation.title')}{' '}
              <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-secondary)' }}>(Cmd/Ctrl+Shift+O)</span>
            </div>
            <fieldset style={{ border: '1px solid var(--border-tertiary)', borderRadius: 6, margin: 0, padding: '8px 10px' }}>
              <legend style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', padding: '0 4px' }}>
                {t('moleculer.orientation.manner')}
              </legend>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5, cursor: 'pointer' }}>
                <input type="radio" name="orientation-mode" data-testid="orientation-mode-uvw"
                  checked={orientationMode === 'uvw'} onChange={() => setOrientationMode('uvw')} />
                {t('moleculer.orientation.projectUvw')}
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input type="radio" name="orientation-mode" data-testid="orientation-mode-hkl"
                  checked={orientationMode === 'hkl'} onChange={() => setOrientationMode('hkl')} />
                {t('moleculer.orientation.projectHkl')}
              </label>
            </fieldset>
            {(() => {
              const cell = cellRef.current && isValidCell(cellRef.current) ? cellRef.current : null
              const curIdx = currentOrientationIndices(orientCam, cell, orientationMode)
              const matrix: Triple3[] = orientCam ? orientMatrixOf(orientCam) : [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
              const names = cell ? ['a', 'b', 'c'] : ['X', 'Y', 'Z']
              const colors = theme === 'dark'
                ? ['#ff6b6b', '#5dd879', '#5b9dff']
                : ['#e5484d', '#46a758', '#3b82f6']
              const cx = 46, cy = 46, R = 29
              const arrows = [0, 1, 2].map((i) => {
                const vx = matrix[0][i], vy = matrix[1][i], vz = matrix[2][i]
                const len = Math.hypot(vx, vy, vz) || 1
                const ux = vx / len, uy = vy / len
                const x2 = cx + ux * R, y2 = cy - uy * R
                const headOn = Math.hypot(ux, uy) < 0.18
                return {
                  x2, y2, depth: vz, headOn,
                  lx: headOn ? cx + 11 : cx + ux * (R + 9),
                  ly: headOn ? cy + 11 : cy - uy * (R + 9),
                  head1: `${x2 - 6 * Math.cos(Math.atan2(y2 - cy, x2 - cx) - 0.45)},${y2 - 6 * Math.sin(Math.atan2(y2 - cy, x2 - cx) - 0.45)}`,
                  head2: `${x2 - 6 * Math.cos(Math.atan2(y2 - cy, x2 - cx) + 0.45)},${y2 - 6 * Math.sin(Math.atan2(y2 - cy, x2 - cx) + 0.45)}`,
                }
              })
              const projTag = orientationMode === 'uvw' ? '[u v w]' : '(h k l)*'
              const upTag = orientationMode === 'uvw' ? '(h k l)*' : '[u v w]'
              return (
                <fieldset style={{ border: '1px solid var(--border-tertiary)', borderRadius: 6, margin: 0, padding: '8px 10px' }}>
                  <legend style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', padding: '0 4px' }}>
                    {t('moleculer.orientation.matrix')}
                  </legend>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    <svg width="92" height="92" viewBox="0 0 92 92" data-testid="orientation-triad"
                      style={{ flex: '0 0 92px', background: 'var(--bg-secondary)', borderRadius: 6 }}>
                      <circle cx={cx} cy={cy} r="2.5" fill="var(--text-tertiary)" />
                      {arrows.map((a, i) => (
                        <g key={i} opacity={a.depth < -0.1 ? 0.6 : 1}>
                          {a.headOn ? (
                            <>
                              <circle cx={cx} cy={cy} r="5" fill={a.depth > 0 ? colors[i] : 'none'}
                                stroke={colors[i]} strokeWidth="1.6" />
                              {a.depth < 0 && (
                                <path d={`M${cx - 3.5},${cy - 3.5} L${cx + 3.5},${cy + 3.5} M${cx + 3.5},${cy - 3.5} L${cx - 3.5},${cy + 3.5}`}
                                  stroke={colors[i]} strokeWidth="1.2" />
                              )}
                            </>
                          ) : (
                            <>
                              <line x1={cx} y1={cy} x2={a.x2} y2={a.y2} stroke={colors[i]} strokeWidth="1.8"
                                strokeDasharray={a.depth < -0.1 ? '3 2' : undefined} />
                              <polygon points={`${a.x2},${a.y2} ${a.head1} ${a.head2}`} fill={colors[i]} />
                            </>
                          )}
                          <text x={a.lx} y={a.ly} fill={colors[i]} fontSize="10" fontWeight="700"
                            textAnchor="middle" dominantBaseline="central" fontFamily="sans-serif">{names[i]}</text>
                        </g>
                      ))}
                    </svg>
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div style={{ fontSize: 11 }}>
                        <span style={{ color: 'var(--text-secondary)' }}>{t('moleculer.orientation.currentView')} </span>
                        <span data-testid="orientation-current-proj" style={{ fontFamily: 'ui-monospace, monospace' }}>
                          {projTag} [{curIdx.proj.map(orientFmt).join(' ')}]
                        </span>
                      </div>
                      <div style={{ fontSize: 11 }}>
                        <span style={{ color: 'var(--text-secondary)' }}>{t('moleculer.orientation.currentUp')} </span>
                        <span data-testid="orientation-current-up" style={{ fontFamily: 'ui-monospace, monospace' }}>
                          {upTag} ({curIdx.up.map(orientFmt).join(' ')})
                        </span>
                      </div>
                      <div data-testid="orientation-matrix" style={{
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 10.5,
                        lineHeight: 1.5, background: 'var(--bg-secondary)', borderRadius: 4, padding: '4px 7px',
                        display: 'grid', gridTemplateRows: 'repeat(3, auto)',
                      }}>
                        {matrix.map((row, i) => (
                          <div key={i} style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)' }}>
                            {row.map((val, j) => <span key={j}>{orientMatrixFmt(val)}</span>)}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </fieldset>
              )
            })()}
            <fieldset style={{ border: '1px solid var(--border-tertiary)', borderRadius: 6, margin: 0, padding: '8px 10px' }}>
              <legend style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', padding: '0 4px' }}>
                {t('moleculer.orientation.viewDirection')}
              </legend>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                {([
                  [t('moleculer.orientation.projection'), orientProj, setOrientProj, 'orient-proj',
                   orientationMode === 'uvw' ? ['u', 'v', 'w'] : ['h', 'k', 'l']],
                  [t('moleculer.orientation.upward'), orientUp, setOrientUp, 'orient-up',
                   orientationMode === 'uvw' ? ['h', 'k', 'l'] : ['u', 'v', 'w']],
                ] as const).map(([label, values, setter, prefix, keys]) => (
                  <div key={prefix}>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 4 }}>{label}</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>
                      {([0, 1, 2] as const).map((i) => (
                        <div key={i} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                          <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>{keys[i]}</span>
                          <input
                            type="number" step="any" data-testid={`${prefix}-${i}`}
                            value={values[i]}
                            onChange={(e) => {
                              const next = [...values] as [string, string, string]
                              next[i] = e.target.value
                              setter(next)
                              setOrientError('')
                            }}
                            style={{
                              width: '100%', minWidth: 0, padding: '3px 2px', borderRadius: 4,
                              fontSize: 12, textAlign: 'center', border: '0.5px solid var(--border-tertiary)',
                              background: 'var(--bg-secondary)', color: 'var(--text-primary)', boxSizing: 'border-box',
                            }}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </fieldset>
            {orientAutoUp && (
              <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{t('moleculer.orientation.autoUp')}</div>
            )}
            {orientError && (
              <div data-testid="orientation-error" style={{ fontSize: 11, color: 'var(--danger, #f87171)' }}>{orientError}</div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" data-testid="orientation-ok" onClick={() => { applyOrientation(); setOrientationOpen(false) }}>
                {t('moleculer.orientation.ok')}
              </button>
              <button type="button" data-testid="orientation-cancel" onClick={() => setOrientationOpen(false)}>
                {t('moleculer.orientation.cancel')}
              </button>
              <button type="button" data-testid="orientation-apply" onClick={applyOrientation}>
                {t('moleculer.orientation.apply')}
              </button>
            </div>
          </div>
        </div>
      )}
      {bondModalOpen && (
        <div style={{
          position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh',
          background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999
        }} onClick={() => setBondModalOpen(false)}>
          <div style={{
            background: 'var(--bg-primary,#fff)', borderRadius: 10, padding: '20px 24px',
            width: 720, maxHeight: '90vh', boxShadow: '0 12px 40px rgba(0,0,0,0.25)', display: 'flex', flexDirection: 'column', gap: 14
          }} onClick={(e) => e.stopPropagation()}>
            <div style={{ fontSize: 15, fontWeight: 700, borderBottom: '1px solid var(--border-tertiary)', paddingBottom: 8 }}>{t('moleculer.bondSearchSettings')} (Ctrl/Cmd+B)</div>
            <div style={{ display: 'flex', gap: 16, flex: 1, minHeight: 0 }}>
              {/* Rule table */}
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                <div style={{ display: 'flex', fontSize: 11, fontWeight: 600, color: 'var(--text-tertiary)', padding: '4px 6px', borderBottom: '1px solid var(--border-tertiary)' }}>
                  <span style={{ width: 32 }}>{t('moleculer.no')}</span>
                  <span style={{ width: 56 }}>Atom 1</span>
                  <span style={{ width: 56 }}>Atom 2</span>
                  <span style={{ width: 60 }}>Min (Å)</span>
                  <span style={{ width: 60 }}>Max (Å)</span>
                  <span style={{ width: 44 }}>Ord.</span>
                  <span style={{ width: 36 }}>On</span>
                </div>
                <div style={{ overflowY: 'auto', maxHeight: 340, display: 'flex', flexDirection: 'column' }}>
                  {bondRules.map((r, idx) => {
                    const sel = selectedRuleId === r.id
                    return (
                      <div key={r.id} onClick={() => setSelectedRuleId(sel ? null : r.id)}
                        style={{
                          display: 'flex', alignItems: 'center', padding: '5px 6px', cursor: 'pointer',
                          background: sel ? 'var(--accent,#3b82f6)' : 'transparent',
                          color: sel ? '#fff' : 'var(--text-primary)',
                          borderBottom: '1px solid var(--border-tertiary,#eee)',
                          fontSize: 12
                        }}>
                        <span style={{ width: 32 }}>{idx + 1}</span>
                        <span style={{ width: 56 }}>{elementSymbol(r.a)}</span>
                        <span style={{ width: 56 }}>{elementSymbol(r.b)}</span>
                        <span style={{ width: 60 }}>{r.min.toFixed(2)}</span>
                        <span style={{ width: 60 }}>{r.max.toFixed(2)}</span>
                        <span style={{ width: 44 }}>{r.order}</span>
                        <span style={{ width: 36 }}><input type="checkbox" checked={r.enabled} onChange={(e) => {
                          const next = bondRules.map((x) => x.id === r.id ? { ...x, enabled: e.target.checked } : x)
                          setBondRules(next); bondRulesRef.current = next; e.stopPropagation()
                        }} /></span>
                      </div>
                    )
                  })}
                </div>
              </div>
              {/* Right buttons */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: 80, paddingTop: 24 }}>
                <button onClick={() => {
                  const newRule: BondRule = { id: nextRuleId++, a: 'C', b: 'C', min: 0.5, max: 2.0, order: 1, enabled: true }
                  const next = [...bondRules, newRule]
                  setBondRules(next); bondRulesRef.current = next; setSelectedRuleId(newRule.id)
                }} style={{ padding: '5px 0', fontSize: 12, borderRadius: 6, border: '1px solid var(--border-tertiary)' }}>{t('moleculer.new')}</button>
                <button onClick={() => {
                  if (selectedRuleId == null) return
                  const next = bondRules.filter((r) => r.id !== selectedRuleId)
                  setBondRules(next); bondRulesRef.current = next; setSelectedRuleId(null)
                }} style={{ padding: '5px 0', fontSize: 12, borderRadius: 6, border: '1px solid var(--border-tertiary)', color: 'var(--text-tertiary)' }}>{t('moleculer.delete')}</button>
                <button onClick={() => { setBondRules(DEFAULT_RULES); bondRulesRef.current = DEFAULT_RULES; setSelectedRuleId(null) }}
                  style={{ padding: '5px 0', fontSize: 12, borderRadius: 6, border: '1px solid var(--border-tertiary)' }}>{t('moleculer.clear')}</button>
                <div style={{ height: 1, background: 'var(--border-tertiary)', margin: '4px 0' }} />
                <button onClick={() => {
                  const idx = bondRules.findIndex((r) => r.id === selectedRuleId)
                  if (idx <= 0) return
                  const next = [...bondRules]; [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]]
                  setBondRules(next); bondRulesRef.current = next
                }} style={{ padding: '5px 0', fontSize: 12, borderRadius: 6, border: '1px solid var(--border-tertiary)' }}>↑</button>
                <button onClick={() => {
                  const idx = bondRules.findIndex((r) => r.id === selectedRuleId)
                  if (idx < 0 || idx >= bondRules.length - 1) return
                  const next = [...bondRules]; [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]]
                  setBondRules(next); bondRulesRef.current = next
                }} style={{ padding: '5px 0', fontSize: 12, borderRadius: 6, border: '1px solid var(--border-tertiary)' }}>↓</button>
              </div>
            </div>
            {/* Selected-rule quick editor */}
            {selectedRuleId != null && (() => {
              const r = bondRules.find((x) => x.id === selectedRuleId)
              if (!r) return null
              const upd = (patch: Partial<BondRule>) => {
                const next = bondRules.map((x) => x.id === selectedRuleId ? { ...x, ...patch } : x)
                setBondRules(next); bondRulesRef.current = next
              }
              return (
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 12, padding: '8px 0', borderTop: '1px solid var(--border-tertiary)' }}>
                  <label>A1: <input value={r.a} onChange={(e) => upd({ a: elementSymbol(e.target.value) })} style={{ width: 36, textAlign: 'center', fontSize: 12 }} /></label>
                  <label>A2: <input value={r.b} onChange={(e) => upd({ b: elementSymbol(e.target.value) })} style={{ width: 36, textAlign: 'center', fontSize: 12 }} /></label>
                  <label>Min: <ClearableNumber step={0.01} min={0} max={5} value={r.min} onChange={(v) => upd({ min: v })} style={{ width: 56, fontSize: 12 }} /></label>
                  <label>Max: <ClearableNumber step={0.01} min={0} max={5} value={r.max} onChange={(v) => upd({ max: v })} style={{ width: 56, fontSize: 12 }} /></label>
                  <label>Order: <ClearableNumber min={1} max={3} value={r.order} onChange={(v) => upd({ order: v })} style={{ width: 40, fontSize: 12 }} /></label>
                </div>
              )
            })()}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', borderTop: '1px solid var(--border-tertiary)', paddingTop: 10 }}>
              <button onClick={() => { reBond(); setBondModalOpen(false) }}
                style={{ padding: '6px 16px', fontSize: 13, background: 'var(--accent,#3b82f6)', color: '#fff', border: 'none', borderRadius: 6 }}>{t('moleculer.applyRebond')}</button>
              <button onClick={() => setBondModalOpen(false)}
                style={{ padding: '6px 16px', fontSize: 13, border: '1px solid var(--border-tertiary)', borderRadius: 6 }}>{t('moleculer.cancel')}</button>
            </div>
          </div>
        </div>
      )}
      {/* Export Settings dialog */}
      {exportModalOpen && (
        <div style={{
          position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh',
          background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999
        }} onClick={() => setExportModalOpen(false)}>
          <div style={{
            background: 'var(--bg-primary,#fff)', borderRadius: 10, padding: '24px 28px',
            width: 820, maxWidth: '94vw', boxShadow: '0 12px 40px rgba(0,0,0,0.25)', display: 'flex', flexDirection: 'column', gap: 16
          }} onClick={(e) => e.stopPropagation()}>
            <div style={{ fontSize: 15, fontWeight: 700, borderBottom: '1px solid var(--border-tertiary)', paddingBottom: 10 }}>
              {t('moleculer.exportSettings')}
            </div>

            {/* Modes (left) + live preview (right) */}
            <div style={{ display: 'flex', flexDirection: 'row', gap: 22, alignItems: 'flex-start' }}>
            {/* Mode options */}
            <div style={{ flex: '0 0 340px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <label style={{
                display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px',
                border: `1.5px solid ${exportMode === 'fullwindow' ? 'var(--accent,#3b82f6)' : 'var(--border-tertiary)'}`,
                borderRadius: 8, cursor: 'pointer', fontSize: 12,
                background: exportMode === 'fullwindow' ? 'var(--accent-soft,rgba(59,130,246,0.08))' : 'transparent',
                transition: 'border-color 0.1s, background 0.1s',
              }}>
                <input type="radio" name="exportMode" checked={exportMode === 'fullwindow'} onChange={() => setExportMode('fullwindow')}
                  style={{ accentColor: 'var(--accent,#3b82f6)' }} />
                <div>
                  <div style={{ fontWeight: 600 }}>{t('moleculer.fullWindow')}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>{t('moleculer.captureViewportHint')}</div>
                </div>
              </label>

              <label style={{
                display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px',
                border: `1.5px solid ${exportMode === 'specified' ? 'var(--accent,#3b82f6)' : 'var(--border-tertiary)'}`,
                borderRadius: 8, cursor: 'pointer', fontSize: 12,
                background: exportMode === 'specified' ? 'var(--accent-soft,rgba(59,130,246,0.08))' : 'transparent',
                transition: 'border-color 0.1s, background 0.1s',
              }}>
                <input type="radio" name="exportMode" checked={exportMode === 'specified'} onChange={() => setExportMode('specified')}
                  style={{ accentColor: 'var(--accent,#3b82f6)' }} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600 }}>{t('moleculer.specifiedSize')}</div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>W:</span>
                    <ClearableNumber value={exportWidth} min={100} max={4096} step={50}
                      disabled={exportMode !== 'specified'}
                      onChange={(v) => setExportWidth(v)}
                      style={{ width: 72, fontSize: 12, padding: '3px 6px', border: '1px solid var(--border-tertiary)', borderRadius: 4 }} />
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>H:</span>
                    <ClearableNumber value={exportHeight} min={100} max={4096} step={50}
                      disabled={exportMode !== 'specified'}
                      onChange={(v) => setExportHeight(v)}
                      style={{ width: 72, fontSize: 12, padding: '3px 6px', border: '1px solid var(--border-tertiary)', borderRadius: 4 }} />
                    <span style={{ fontSize: 10, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>px</span>
                  </div>
                </div>
              </label>

              <label style={{
                display: 'flex', flexDirection: 'column', gap: 10, padding: '10px 14px',
                border: `1.5px solid ${exportMode === 'molecule' ? 'var(--accent,#3b82f6)' : 'var(--border-tertiary)'}`,
                borderRadius: 8, cursor: 'pointer', fontSize: 12,
                background: exportMode === 'molecule' ? 'var(--accent-soft,rgba(59,130,246,0.08))' : 'transparent',
                transition: 'border-color 0.1s, background 0.1s',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <input type="radio" name="exportMode" checked={exportMode === 'molecule'} onChange={() => setExportMode('molecule')}
                    style={{ accentColor: 'var(--accent,#3b82f6)' }} />
                  <div>
                    <div style={{ fontWeight: 600 }}>{t('moleculer.moleculeOnly')}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>{t('moleculer.autoFitHint')}</div>
                  </div>
                </div>
                {exportMode === 'molecule' && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingLeft: 26 }}
                    onClick={(e) => e.preventDefault()}>
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{t('moleculer.padding')}</span>
                    <input type="range" min={-100} max={20} step={1} value={moleculeMargin}
                      onChange={(e) => setMoleculeMargin(Number(e.target.value))}
                      style={{ flex: 1, accentColor: 'var(--accent,#3b82f6)', cursor: 'pointer' }} />
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)', width: 34, textAlign: 'right' }}>{moleculeMargin}%</span>
                  </div>
                )}
              </label>
            </div>

            {/* Live preview (right column — always visible, fixed-size window) */}
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8 }}>{t('moleculer.preview')}</div>
              {(() => {
                // Compute the exported image's *displayed* rectangle inside the
                // fixed 368x300 box (object-fit: contain letterboxes it). We
                // draw a dashed boundary around that rectangle so the user can
                // see exactly where the image edge falls — it is only shown in
                // the preview, never in the exported file.
                const boxW = 368, boxH = 300
                const clampW = Math.max(100, Math.min(4096, exportWidth))
                const clampH = Math.max(100, Math.min(4096, exportHeight))
                const liveV = (viewerRef.current as any)
                const imgAspect = exportMode === 'specified'
                  ? clampW / clampH
                  : exportMode === 'molecule'
                    ? (molExportSizeRef.current?.w ?? liveV?.WIDTH ?? boxW) /
                      Math.max(1, molExportSizeRef.current?.h ?? liveV?.HEIGHT ?? boxH)
                    : ((liveV?.WIDTH || boxW) / Math.max(1, liveV?.HEIGHT || boxH))
                const boxAspect = boxW / boxH
                let dispW = boxW, dispH = boxH
                if (imgAspect >= boxAspect) { dispW = boxW; dispH = boxW / imgAspect }
                else { dispH = boxH; dispW = boxH * imgAspect }
                const boundsStyle: React.CSSProperties = {
                  position: 'absolute',
                  width: dispW, height: dispH,
                  left: (boxW - dispW) / 2, top: (boxH - dispH) / 2,
                  border: '1px dashed #ff4d4f',
                  boxSizing: 'border-box', pointerEvents: 'none',
                }
                return (
                  <div style={{
                    width: boxW, height: boxH, flex: '0 0 auto', position: 'relative',
                    display: 'flex', justifyContent: 'center', alignItems: 'center',
                    background:
                      'repeating-conic-gradient(#e9ebee 0% 25%, #ffffff 0% 50%) 50% / 16px 16px',
                    border: '1px solid var(--border-tertiary)', borderRadius: 6, overflow: 'hidden',
                  }}>
                    {exportPreview
                      ? <img src={exportPreview} alt={t('moleculer.exportPreview')} style={{ maxWidth: '100%', maxHeight: '100%', display: 'block', objectFit: 'contain' }} />
                      : <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{t('moleculer.noPreview')}</div>}
                    {exportPreview && <div style={boundsStyle} title={t('moleculer.exportBoundary')} />}
                  </div>
                )
              })()}
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 6, textAlign: 'center' }}>
                {exportMode === 'specified'
                  ? `${Math.max(100, Math.min(4096, exportWidth))} × ${Math.max(100, Math.min(4096, exportHeight))} px`
                  : exportMode === 'molecule'
                    ? (molExportSizeRef.current
                        ? `${molExportSizeRef.current.w} × ${molExportSizeRef.current.h} px (${t('moleculer.autoFit')})`
                        : t('moleculer.moleculeAutoFit'))
                    : t('moleculer.currentViewport')}
              </div>
            </div>
            </div>{/* end modes+preview row */}

            {/* Buttons */}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', borderTop: '1px solid var(--border-tertiary)', paddingTop: 12 }}>
              <button onClick={doExport}
                style={{ padding: '7px 20px', fontSize: 13, background: 'var(--accent,#3b82f6)', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}>
                {t('moleculer.exportToCanvas')}
              </button>
              <button onClick={() => void doSaveFile('png')}
                style={{ padding: '7px 16px', fontSize: 13, border: '1px solid var(--border-tertiary)', borderRadius: 6, background: 'transparent', cursor: 'pointer' }}>
                {t('moleculer.savePng')}
              </button>
              <button onClick={() => void doSaveFile('pdf')}
                style={{ padding: '7px 16px', fontSize: 13, border: '1px solid var(--border-tertiary)', borderRadius: 6, background: 'transparent', cursor: 'pointer' }}>
                {t('moleculer.savePdf')}
              </button>
              <button onClick={() => setExportModalOpen(false)}
                style={{ padding: '7px 20px', fontSize: 13, border: '1px solid var(--border-tertiary)', borderRadius: 6, background: 'transparent', cursor: 'pointer' }}>
                {t('moleculer.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Structural-format export (PDB / CIF / XYZ / …) via ASE sidecar */}
      {exportStructOpen && (
        <div className="modal-overlay" onMouseDown={() => setExportStructOpen(false)}>
          <div className="modal-panel" style={{ width: 380 }} onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-title">{t('moleculer.exportStruct')}</div>
            <div className="modal-sub" style={{ paddingBottom: 4 }}>
              {t('moleculer.exportStructDesc')}
            </div>
            <div className="modal-body">
              <label className="panel-label">{t('moleculer.format')}</label>
              <select
                className="formula-input"
                value={exportFmt}
                onChange={(e) => setExportFmt(e.target.value)}
              >
                {STRUCT_FORMATS.map((f) => (
                  <option key={f.value} value={f.value}>{f.label}</option>
                ))}
              </select>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 8 }}>
                {t('moleculer.exportStructNote')}
              </div>
            </div>
            <div className="modal-actions">
              <button onClick={() => setExportStructOpen(false)}>{t('moleculer.cancel')}</button>
              <button className="primary" onClick={() => void doExportStruct()}>{t('moleculer.export')}</button>
            </div>
          </div>
        </div>
      )}
    </ViewerFrame>
  )
}
