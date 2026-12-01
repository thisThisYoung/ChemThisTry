import { lazy } from 'react'

// Single source of truth for the heavy viewer chunks. Both `Pane` (for the
// lazy React boundary) and the background preloader (src/lib/preloadViewers)
// import these from here, so they reference the *same* dynamic-import
// specifiers and therefore the *same* code-split chunks — preloading at idle
// warms exactly the chunk that opens when the user later clicks a tab.
export const loadSheet = () => import('../dataviewer/DataViewer')
export const loadGraph = () => import('../graphviewer/GraphViewer')
export const loadSketch = () => import('../sketcher/Sketcher')
export const loadMolecule = () => import('../moleculer/Moleculer')
export const loadCanvas = () => import('../canvas/Canvas')

export const DataViewer = lazy(loadSheet)
export const GraphViewer = lazy(loadGraph)
export const Sketcher = lazy(loadSketch)
export const Moleculer = lazy(loadMolecule)
export const Canvas = lazy(loadCanvas)
