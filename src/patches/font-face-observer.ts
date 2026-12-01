// Force FontFaceObserver.check() to always resolve so Ketcher's Settings →
// SystemFonts font dropdown gets a populated list inside the Electron
// renderer (where native font detection always fails and leaves the Font
// <select> blank).
//
// This module is reached ONLY through the Vite resolver plugin configured in
// electron.vite.config.ts (renderer.plugins['ctt-font-face-observer-patch']).
// The plugin redirects BOTH Sketcher's `import` and Ketcher's internal
// `require('font-face-observer')` to THIS single module instance, so the
// prototype patch below applies to the exact FontFaceObserver class Ketcher
// actually uses — fixing the dev/build dual-instance problem that a plain
// top-of-file patch could not.
//
// We import the real package through the non-colliding alias
// `font-face-observer-ctt-real` (defined in electron.vite.config.ts), NOT the
// bare `'font-face-observer'` name. The `ctt-font-face-observer-patch` resolver
// plugin redirects every BARE `'font-face-observer'` import/require (Sketcher's
// side-effect import + ketcher-react's internal require) to THIS patch module.
// By importing the real package under a different specifier, we avoid the patch
// redirecting its own import back to itself — which previously caused a
// Windows-only "Cannot access 'FontFaceObserver' before initialization" (TDZ)
// because the old path-based exemption failed to match on Windows.
// @ts-ignore - no bundled types for this dependency.
import FontFaceObserver from 'font-face-observer-ctt-real'

const proto = (FontFaceObserver as { prototype: { check?: unknown; __cttPatched?: boolean } }).prototype
if (!proto.__cttPatched) {
  proto.__cttPatched = true
  // Always report the font as available so Ketcher builds the full option list.
  proto.check = function () {
    return Promise.resolve()
  }
}

export default FontFaceObserver
