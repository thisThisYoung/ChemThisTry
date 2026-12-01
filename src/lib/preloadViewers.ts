import { useResponsiveStore } from '../store/responsiveStore'
import { isHarmonyPlatform } from './huaweiAccount'
import { loadCanvas, loadGraph, loadMolecule, loadSheet, loadSketch } from '../components/workspace/viewerChunks'

// Warm the heavy viewer chunks (Ketcher ≈ 28 MB, ECharts ≈ 3.7 MB, …) during
// browser idle time *after* the app has painted, instead of waiting until the
// user clicks a Sketch/Graph tab. The chunk then sits parsed in the module
// cache, so opening that tab mounts instantly instead of showing the
// "Loading …" Suspense fallback while 28 MB downloads + parses.
//
// This does NOT shrink the libraries — Ketcher is just big — it only moves the
// one-time cost off the user's click and onto idle time they're not watching.
//
// WHERE THIS MUST *NOT* RUN — HarmonyOS / phone-web. See preloadViewers().
let started = false

export function preloadViewers() {
  if (started) return
  started = true

  // Skip the warm-up on HarmonyOS and on phone-sized viewports.
  //
  // The web build (`npm run build:web`) sets `inlineDynamicImports: true`, so
  // every viewer is folded into ONE classic <script> that ArkWeb loads from
  // $rawfile. Nothing is left to *download*, so "preloading" degenerates into
  // executing the heavy module body on the main thread — Ketcher in particular
  // materialises a ~16 MB base64 worker literal — right after first paint. On a
  // phone that stalls the UI for seconds, which is exactly what makes the cold
  // start feel slow. Let each viewer execute lazily when its tab is opened
  // instead. The desktop (Electron) build keeps the preload: there the viewers
  // really are separate chunks fetched over the app protocol, which is what
  // this warm-up exists for.
  if (isHarmonyPlatform() || useResponsiveStore.getState().isPhoneWeb) return

  const ric = (typeof window !== 'undefined'
    ? (window as unknown as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback
    : undefined)
  const schedule: (cb: () => void) => void = ric
    ? (cb) => ric(cb)
    : (cb) => window.setTimeout(cb, 300)
  schedule(() => {
    // Fire them in parallel; heaviest first so Ketcher/ECharts get priority
    // if the idle budget is tight.
    loadSketch().catch(() => {})
    loadGraph().catch(() => {})
    loadMolecule().catch(() => {})
    loadCanvas().catch(() => {})
    loadSheet().catch(() => {})
  })
}
