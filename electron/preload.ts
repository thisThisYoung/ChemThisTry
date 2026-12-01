import { contextBridge, ipcRenderer } from 'electron'

// With contextIsolation:true the preload runs in a separate, privileged world
// and CANNOT write to `window` directly. We expose a minimal, frozen API via
// contextBridge. The `window.electron` shape is kept byte-for-byte compatible
// with the old (contextIsolation:false) contract so the 30+ renderer call
// sites need no changes.
contextBridge.exposeInMainWorld('electron', {
  ipcRenderer: {
    send: (channel: string, ...args: unknown[]) => ipcRenderer.send(channel, ...args),
    invoke: (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args),
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      const wrapped = (_e: unknown, ...args: unknown[]) => listener(...args)
      ipcRenderer.on(channel, wrapped)
      return () => {
        ipcRenderer.removeListener(channel, wrapped)
      }
    },
  },
})

// ---- Node.js globals needed by third-party libs ---------------------------
// Ketcher / ECharts / Pyodide reference `process` / `Buffer` at module-eval
// time. Under isolation the renderer has no Node globals, so we bridge them
// from this (Node-enabled) preload world.
//
// IMPORTANT: we must NOT expose the REAL Node `process`. Pyodide's Emscripten
// loader (local pyodide.asm.js) decides Node-vs-browser with the PRIMARY check:
//   ENVIRONMENT_IS_NODE = typeof process=="object"
//     && typeof process.versions=="object"
//     && typeof process.versions.node=="string"
// A (even bridged) real Node `process` has `versions.node === "v20.x"` (a
// string) → ENVIRONMENT_IS_NODE = true → pyodide.asm.js calls `require(...)`
// at the top → "ReferenceError: require is not defined" (the renderer has no
// `require` under nodeIntegration:false).  NOTE the primary check does NOT
// consult `process.browser`, so merely setting `process.browser = true` does
// NOT help (that only gates Pyodide's secondary `require` calls, not the
// primary env flag that throws).  The only reliable fix is to make
// `process.versions.node` NOT a string — i.e. expose a FAKE process whose
// `versions` is `{}`.  The fake object still carries the fields Ketcher /
// ECharts read (`env` / `versions` / `platform` / `browser`) so those libs
// run in browser mode as intended.
contextBridge.exposeInMainWorld('process', {
  browser: true,
  env: { NODE_ENV: 'production' },
  versions: {},
  platform: 'browser',
  argv: [],
  cwd: () => '/',
  stdout: { write: () => {} },
  stderr: { write: () => {} },
})

// NOTE: do NOT expose `global` here. contextBridge defines it read-only, which
// collides with index.html's `window.global = window` and throws
// "Cannot assign to read only property 'global'" before React mounts (white
// screen). The renderer already gets a correct `global` via the Vite
// `define: { global: 'globalThis' }` build flag + index.html's assignment.
//
// NOTE: `Buffer` is deliberately NOT exposed, for the same read-only reason
// plus a worse one. contextBridge SERIALISES the value, and the copy it makes
// of `Buffer` loses the static methods (`isBuffer` / `from` / `alloc` /
// `concat`). The renderer therefore ended up with a `Buffer` that EXISTS but
// has no `isBuffer` — and since contextBridge also defines the property
// read-only, nothing in the renderer could ever replace it (a plain
// `globalThis.Buffer = x` throws under ESM strict mode). jszip (via pptxgenjs)
// then fails with "Buffer.isBuffer is not a function".
// The renderer now installs a complete `buffer` polyfill itself —
// `src/lib/bufferPolyfill.ts`, imported first from `main.tsx` so the global
// exists before Ketcher / ECharts / Pyodide evaluate.
