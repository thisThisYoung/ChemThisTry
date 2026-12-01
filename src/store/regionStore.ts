// Tracks which coarse UI *region* the cursor currently sits over, so global
// keyboard shortcuts can branch on it. Concretely:
//
//   • Shift+A inside the canvas viewer (work area + its Outliner) opens the
//     canvas "Add" menu.
//   • Shift+A inside the Project Explorer or the Relation Graph panel opens a
//     "New document" menu instead.
//
// Region roots are tagged declaratively with `data-region="canvas"`,
// `data-region="projectExplorer"`, `data-region="relGraph"`,
// `data-region="dataviewer"`, `data-region="console"`,
// `data-region="outliner"`, `data-region="sketcher"`,
// `data-region="moleculer"`, `data-region="flowviewer"`. Nested regions
// (relGraph lives inside projectExplorer; FlowViewer's Outliner lives inside
// flowviewer) resolve to the *nearest* ancestor via
// `closest('[data-region]')`, so the two are correctly distinguished.
//
// IMPORTANT: shortcuts must route on the region *under the cursor right now*
// (getRegionUnderPointer / getRegionAtPoint), NOT on the last-clicked region.
// A window-level keydown has no cursor coords, but the cursor is still hovering
// somewhere; if we only remembered the last mousedown/focusin, hovering the
// Project Explorer after clicking the canvas would wrongly resolve to 'canvas'
// and the canvas Add menu would pop instead of the New-document menu.

export type Region = 'canvas' | 'projectExplorer' | 'relGraph' | 'dataviewer' | 'console' | 'outliner' | 'sketcher' | 'moleculer' | 'flowviewer' | 'other'

// Region of the last clicked/focused element (kept for any focus-based need).
let activeRegion: Region = 'other'
// Last cursor position, updated on every mousemove.
let lastPointer = { x: 0, y: 0 }

const REGION_ATTR = 'data-region'
const KNOWN: Region[] = ['canvas', 'projectExplorer', 'relGraph', 'dataviewer', 'console', 'outliner', 'sketcher', 'moleculer', 'flowviewer']

export function getActiveRegion(): Region {
  return activeRegion
}

export function getLastPointer(): { x: number; y: number } {
  return lastPointer
}

// Resolve the region under an arbitrary screen point by hit-testing the DOM.
// This is what cursor-position-based shortcut routing should use.
export function getRegionAtPoint(x: number, y: number): Region {
  if (typeof document === 'undefined') return 'other'
  const el = document.elementFromPoint(x, y)
  return computeRegion(el)
}

// Region under the last known cursor position — what Shift+A should branch on.
export function getRegionUnderPointer(): Region {
  return getRegionAtPoint(lastPointer.x, lastPointer.y)
}

function computeRegion(target: EventTarget | null): Region {
  const el = target as Element | null
  if (!el || typeof el.closest !== 'function') return 'other'
  const regionEl = el.closest(`[${REGION_ATTR}]`)
  if (!regionEl) return 'other'
  const r = regionEl.getAttribute(REGION_ATTR)
  if (r && (KNOWN as string[]).includes(r)) return r as Region
  return 'other'
}

let installed = false

// Attach once at app start.
export function installRegionTracking(): void {
  if (installed) return
  installed = true
  const update = (target: EventTarget | null) => {
    activeRegion = computeRegion(target)
  }
  const updatePointer = (e: MouseEvent) => {
    lastPointer = { x: e.clientX, y: e.clientY }
  }
  // mousedown updates both the focus-based region and the cursor position.
  document.addEventListener('mousedown', (e) => { update(e.target); updatePointer(e) }, true)
  document.addEventListener('focusin', (e) => update(e.target), true)
  // mousemove keeps the cursor position fresh so elementFromPoint-based
  // routing reflects where the pointer actually is at keypress time.
  document.addEventListener('mousemove', updatePointer, true)
}
