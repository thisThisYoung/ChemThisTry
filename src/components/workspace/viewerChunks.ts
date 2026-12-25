import { lazy } from 'react'

// Single source of truth for the heavy viewer chunks. Both `Pane` (for the
// lazy React boundary) and the background preloader (src/lib/preloadViewers)
// import these from here, so they reference the *same* dynamic-import
// specifiers and therefore the *same* code-split chunks — preloading at idle
// warms exactly the chunk that opens when the user later clicks a tab.
//
// In dev, Vite's dependency optimizer can rewrite a pre-bundled chunk hash
// (e.g. index.modern-7545f4b2-<hash>.js) while a tab is open. A lazy import
// issued afterwards still references the stale URL and fails with "Failed to
// fetch dynamically imported module". Reload the page once to pick up the new
// module graph instead of leaving the viewer blank.
const RELOAD_KEY = 'ctt:vite-chunk-reload'
async function loadWithCacheRecovery<T>(loader: () => Promise<T>): Promise<T> {
  try {
    const mod = await loader()
    try { sessionStorage.removeItem(RELOAD_KEY) } catch { /* noop */ }
    return mod
  } catch (err) {
    const msg = String((err as any)?.message || err)
    if (import.meta.env.DEV && /Failed to fetch dynamically imported module/i.test(msg)) {
      try {
        if (!sessionStorage.getItem(RELOAD_KEY)) {
          sessionStorage.setItem(RELOAD_KEY, '1')
          window.location.reload()
        }
      } catch { /* noop */ }
    }
    throw err
  }
}

export const loadSheet = () => loadWithCacheRecovery(() => import('../dataviewer/DataViewer'))
export const loadGraph = () => loadWithCacheRecovery(() => import('../graphviewer/GraphViewer'))
export const loadSketch = () => loadWithCacheRecovery(() => import('../sketcher/Sketcher'))
export const loadMolecule = () => loadWithCacheRecovery(() => import('../moleculer/Moleculer'))
export const loadCanvas = () => loadWithCacheRecovery(() => import('../canvas/Canvas'))

export const DataViewer = lazy(loadSheet)
export const GraphViewer = lazy(loadGraph)
export const Sketcher = lazy(loadSketch)
export const Moleculer = lazy(loadMolecule)
export const Canvas = lazy(loadCanvas)
