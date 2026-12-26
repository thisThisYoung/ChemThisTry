/**
 * Standalone Vite config for the **web build** of ChemThisTry.
 *
 * The Electron app is built by `electron-vite` using `electron.vite.config.ts`.
 * This file is a SEPARATE, independent config used only by `npm run dev:web`
 * and `npm run build:web`. It compiles the *renderer* (`src/`) into a pure
 * static bundle (no Electron, no native modules) that can be served from any
 * web server.
 *
 * How the web build stays Electron-compatible with zero renderer changes:
 *   The renderer never imports `electron` directly — it talks to the native
 *   layer solely through `window.electron.ipcRenderer`. In the browser we
 *   install a drop-in "web bridge" (`src/web-bridge.ts`) before React mounts
 *   that implements the same `{ send, invoke, on }` surface and proxies the
 *   chemistry/science channels to a lightweight FastAPI backend (see server/).
 *   See src/bootstrap.ts and docs/DEPLOY.md.
 */
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// HarmonyOS/ArkWeb builds use the single-IIFE monolith; regular web deploys
// keep real code splitting. Set with `npm run build:web:harmony`.
const HARMONY = !!process.env.CTT_HARMONY_BUILD

export default defineConfig({
  // Root is the renderer source directory, same as the electron-vite renderer.
  root: 'src',
  // Dedicated dep-optimizer cache: `electron.vite.config.ts` (Electron dev) uses
  // the default `node_modules/.vite`, while `vite.renderer.standalone.config.ts`
  // uses `node_modules/.vite-standalone`. Sharing the default cache meant a
  // `--force` restart of ANY other dev server wiped/rewrote the pre-bundled
  // Ketcher chunk (e.g. index.modern-7545f4b2-<hash>.js), leaving this server's
  // already-open tabs requesting the old hash → "Failed to fetch dynamically
  // imported module: .../index.modern-...js" in Sketcher. Isolating the cache
  // makes each dev server's chunk URLs stable across the others' restarts.
  cacheDir: resolve(__dirname, 'node_modules/.vite-web'),
  // Relative base so the bundle works from any sub-path or static host.
  base: './',
  resolve: {
    alias: {
      '@renderer': resolve(__dirname, 'src'),
      // Mirror of the Electron renderer alias: the FontFaceObserver patch module
      // (src/patches/font-face-observer.ts) imports the REAL package through this
      // non-colliding specifier. The web build has no redirect plugin, so the
      // patch is never actually loaded here — but defining the alias keeps the
      // shared source graph resolvable if it ever is.
      'font-face-observer-ctt-real': resolve(__dirname, 'node_modules/font-face-observer'),
    },
  },
  define: {
    // Some third-party libs (ketcher-react) reference `global` at eval time.
    global: 'globalThis',
    // Mark this as the standalone web build (browser + Capacitor/iOS app).
    // JSON.stringify so Vite/esbuild inject a real boolean, not the string 'true'.
    __CTT_WEB__: JSON.stringify(true),
    // Ketcher's CJS bundle reads `process.env.NODE_DEBUG` at module-eval time and
    // uses `process.nextTick` / `process.stderr`. Vite only defines
    // `process.env.NODE_ENV`, so bare `process.env.NODE_DEBUG` throws
    // "Cannot read properties of undefined (reading 'NODE_DEBUG')" in the browser.
    // Statically replacing the whole `process.env` object removes every
    // `process.env.*` reference from the bundle; `process.nextTick`/`stderr` are
    // covered separately by the `window.process` shim in src/index.html.
    'process.env': JSON.stringify({ NODE_ENV: 'development' }),
  },
  optimizeDeps: {
    // Pre-bundle the heavy Ketcher packages at dev-server startup. They are
    // only reached via a lazy import (the Sketcher viewer), so without this
    // Vite discovers them mid-session, re-runs the dependency optimizer, and
    // rewrites the chunk hash — the already-loaded page then tries to fetch the
    // stale hash and dev fails with "Failed to fetch dynamically imported
    // module". Forcing them into the initial optimize pass avoids that race.
    include: ['ketcher-react', 'ketcher-core', 'ketcher-standalone'],
  },
  build: {
    // Output to <project>/dist-web so it never collides with the Electron
    // build output (out/) or electron-vite's dist/.
    outDir: resolve(__dirname, 'dist-web'),
    emptyOutDir: true,
    // Classic (non-module) target so the single IIFE bundle runs under
    // file:// / ArkWeb $rawfile, where `<script type="module">` is blocked by
    // the opaque-origin CORS rule and would leave a blank WebView.
    target: 'es2018',
    // No modulepreload links (they are module-only and useless under file://).
    modulePreload: false,
    commonjsOptions: {
      transformMixedEsModules: true,
    },
    rollupOptions: {
      // ESM with REAL code splitting for BOTH the web deploy and HarmonyOS.
      // Every heavy viewer (Ketcher / 3Dmol / ECharts / …) is reached through
      // lazy() + dynamic import() in src/components/workspace/viewerChunks.ts,
      // so Rollup emits one small entry chunk plus separate on-demand viewer
      // chunks — the cold start only parses/compiles the core (a few MB).
      //
      // HarmonyOS/ArkWeb can now use this too: the app is served by a LOOPBACK
      // HTTP SERVER (harmonyos/.../localassetserver/LocalAssetServer.ets →
      // http://127.0.0.1:47613) instead of $rawfile, so dynamic import() /
      // CSS preload / wasm run with standard HTTP semantics. History:
      //   • $rawfile + onInterceptRequest: module sub-resources CORS-blocked
      //     on device (v0.1.7 verdict) → dead end for dynamic imports.
      //   • single-IIFE monolith (v0.1.6-style): worked, but ArkWeb compiled
      //     ~39 MB before the first frame — unacceptable cold start.
      //   • loopback server: the proper fix (2026-12-05).
      //
      // CTT_HARMONY_BUILD=1 (`npm run build:web:harmony`) still exists as an
      // EMERGENCY FALLBACK: it folds everything into one classic script that
      // runs from $rawfile alone. Only use it if the loopback server fails on
      // device (then also revert harmonyos/sync-web.sh to the inlining mode).
      output: {
        format: HARMONY ? 'iife' : 'es',
        ...(HARMONY ? { inlineDynamicImports: true } : {}),
        // Web deploy: content-hash file names → every release gets fresh URLs,
        // so browser caches can never shadow an update (the 0.1.6→0.1.7
        // "still shows old version" bug was exactly this: fixed name
        // assets/index.js + no cache headers = stale heuristic caching).
        // HARMONY keeps FIXED names: sync-web.sh + inline-entry-for-arkweb.mjs
        // match `src="./assets/index.js"` literally.
        entryFileNames: HARMONY ? 'assets/index.js' : 'assets/[name]-[hash].js',
        chunkFileNames: HARMONY ? 'assets/[name].js' : 'assets/[name]-[hash].js',
        assetFileNames: HARMONY ? 'assets/[name][extname]' : 'assets/[name]-[hash][extname]',
      },
      // 3dmol (3D molecular viewer) uses `eval` internally for dynamic
      // parsing. esbuild warns about it but does NOT rewrite it, so the
      // minified bundle still works at runtime. Silence only this expected,
      // harmless warning to keep the build log clean.
      onwarn(warning, warn) {
        const msg = warning.message || ''
        if (/use of eval/i.test(msg) && /3dmol/i.test(msg)) return
        warn(warning)
      },
      input: {
        index: resolve(__dirname, 'src/index.html'),
      },
    },
  },
  server: {
    port: 5173,
    // Avoid clashing with the Electron dev server if both are running.
    strictPort: false,
  },
  plugins: [
    react(),
    // NOTE: the old `strip-module-crossorigin-for-arkweb` and
    // `inline-bundle-for-arkweb` plugins were removed. The build is a single
    // IIFE monolith again (see rollupOptions.output above); the only remaining
    // external sub-resources are assets/index.js + index.css, which
    // harmonyos/sync-web.sh -> scripts/inline-entry-for-arkweb.mjs inlines
    // into the rawfile copy of index.html for ArkWeb.
  ],
})
