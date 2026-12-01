// Standalone renderer-only dev server for headless verification.
// Reuses the renderer section of electron.vite.config.ts verbatim (root,
// aliases, defines, plugins) so the served app is identical to dev, but no
// Electron instance is spawned (no single-instance lock contention with the
// user's own dev app).
import { defineConfig } from 'vite'
import { resolve } from 'node:path'
import base from './electron.vite.config.ts'

export default defineConfig({
  ...base.renderer,
  // Separate dep-optimizer cache: a different config hash would otherwise
  // make vite wipe the shared node_modules/.vite/deps cache the user's own
  // dev server depends on.
  // NOTE: renderer.root === 'src', so a relative cacheDir resolves UNDER src/,
  // not at the project root. Always use an absolute path here -- otherwise a
  // stale cache in src/node_modules/.vite-standalone silently serves old
  // ketcher patches and headless verification reports "fix did not work".
  cacheDir: resolve(__dirname, 'node_modules/.vite-standalone'),
  server: { port: 5175, strictPort: true },
})
