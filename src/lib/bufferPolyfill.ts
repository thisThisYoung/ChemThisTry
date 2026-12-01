/**
 * Install a usable Node `Buffer` global for the browser / ArkWeb / Electron
 * renderer.
 *
 * pptxgenjs builds the .pptx archive through jszip, which calls the Node
 * `Buffer` global at runtime (`Buffer.isBuffer`, `Buffer.from`, `Buffer.alloc`,
 * `Buffer.concat`). The renderer has no Node `Buffer`, so without this the
 * PowerPoint export dies with "Buffer.isBuffer is not a function".
 *
 * Three traps make the obvious fix fail — all three were hit in practice:
 *
 * 1. The `buffer` polyfill is CommonJS. Vite's dev-time dep optimizer bundles it
 *    as `export default require_buffer()` with **no named exports** — verified
 *    against `node_modules/.vite/deps/buffer.js` (`Object.keys(ns)` is just
 *    `['default']`). So `import { Buffer } from 'buffer'` is `undefined` in dev,
 *    and only works in the production build where Rollup can see
 *    `exports.Buffer`. The real constructor lives on **`default.Buffer`**.
 * 2. Existence is not usability. If anything installed a broken or partial
 *    `Buffer`, a guard that only tests `!globalThis.Buffer` skips the fix and
 *    the failure persists — that is precisely the "Buffer.isBuffer is not a
 *    function" symptom (a missing global would read "Buffer is not defined").
 *    We validate `typeof Buffer.isBuffer === 'function'`.
 * 3. The global may be READ-ONLY. `contextBridge.exposeInMainWorld()` (see
 *    electron/preload.ts) defines its properties read-only, and ESM is strict
 *    mode — so a plain `globalThis.Buffer = x` throws (or silently no-ops) and
 *    the broken value stays. We fall back to `Object.defineProperty`.
 *
 * Importing this module installs the global as a side effect, so `main.tsx`
 * only needs to import it FIRST (before Ketcher / ECharts / Pyodide evaluate —
 * they read `Buffer` at module-eval time).
 */
import * as bufferNs from 'buffer'

/** Pull a usable `Buffer` out of a `buffer` module namespace, if there is one. */
export function pickBuffer(mod: unknown): unknown {
  const m = mod as { Buffer?: unknown; default?: unknown } | null | undefined
  const dflt = m?.default as { Buffer?: unknown } | null | undefined
  const candidates: unknown[] = [m?.Buffer, dflt?.Buffer, m?.default]
  for (const c of candidates) {
    if (c && typeof (c as { isBuffer?: unknown }).isBuffer === 'function') return c
  }
  return undefined
}

/**
 * Write the value onto `globalThis.Buffer`, working around read-only globals
 * (contextBridge). Verifies the write actually took effect.
 */
function writeGlobal(value: unknown): boolean {
  const g = globalThis as { Buffer?: unknown }
  try {
    g.Buffer = value
    if (typeof (g.Buffer as { isBuffer?: unknown } | undefined)?.isBuffer === 'function') return true
  } catch {
    /* read-only in strict mode — fall through to defineProperty */
  }
  try {
    Object.defineProperty(globalThis, 'Buffer', {
      value,
      writable: true,
      configurable: true,
      enumerable: false,
    })
  } catch {
    return false
  }
  return typeof (g.Buffer as { isBuffer?: unknown } | undefined)?.isBuffer === 'function'
}

/**
 * Make `globalThis.Buffer` SAFE for jszip, using a cascade of ever-more-
 * aggressive fallbacks. Safe means either:
 *   a) `Buffer.isBuffer` is a real function, or
 *   b) `Buffer` is absent — jszip then computes
 *      `support.nodebuffer = typeof Buffer !== 'undefined'` as false at module
 *      load and never calls `Buffer.isBuffer` at all. (pptxgenjs only uses
 *      `Buffer.from` when reading media from disk, which the `addImage({data})`
 *      flow never does.)
 *
 * MUST be called BEFORE `import('pptxgenjs')`: jszip caches `support.nodebuffer`
 * at module-eval time, so fixing the global afterwards is too late in the case
 * where the broken global cannot be replaced.
 */
export function ensureBuffer(): boolean {
  const g = globalThis as { Buffer?: unknown }
  const existing = g.Buffer as { isBuffer?: unknown } | undefined

  // 1. Already good.
  if (existing && typeof existing.isBuffer === 'function') return true

  // 2. Install a proper polyfill (assignment, then defineProperty for read-only).
  if (installBuffer(pickBuffer(bufferNs))) return true

  // 3. Patch the broken object in place. Needed when the global property itself
  //    is read-only / non-configurable (contextBridge) so it cannot be replaced,
  //    but the value it holds is still mutable.
  if (patchBufferInPlace(existing)) return true

  // 4. Last resort: drop the broken global entirely so jszip disables the
  //    nodebuffer path instead of calling a non-existent `Buffer.isBuffer`.
  if (removeBuffer()) return true
  logUnsafeBufferState()
  return false
}

/**
 * Nothing worked — record exactly what `Buffer` is so this can be diagnosed
 * from the console instead of guessed at.
 */
function logUnsafeBufferState(): void {
  try {
    const g = globalThis as { Buffer?: unknown }
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'Buffer')
    const target = g.Buffer as object | undefined
    // eslint-disable-next-line no-console
    console.warn(
      '[CTT buffer] could not make `Buffer` safe for jszip:',
      JSON.stringify({
        type: typeof g.Buffer,
        hasIsBuffer: typeof (g.Buffer as { isBuffer?: unknown } | undefined)?.isBuffer,
        configurable: desc?.configurable,
        writable: desc?.writable,
        extensible: target && (typeof target === 'object' || typeof target === 'function')
          ? Object.isExtensible(target)
          : undefined,
        keys: target && typeof target === 'object' ? Object.keys(target).slice(0, 12) : undefined,
      }),
    )
  } catch {
    /* diagnostics must never break the export */
  }
}

/** Add the jszip-needed methods onto whatever object `Buffer` currently is. */
function patchBufferInPlace(target: unknown): boolean {
  if (!target) return false
  if (typeof target !== 'object' && typeof target !== 'function') return false
  const t = target as Record<string, unknown>
  const set = (key: string, value: unknown) => {
    try {
      t[key] = value
    } catch {
      try {
        Object.defineProperty(t, key, { value, writable: true, configurable: true })
      } catch {
        /* frozen — nothing we can do */
      }
    }
  }
  if (typeof t.isBuffer !== 'function') set('isBuffer', (b: unknown) => b instanceof Uint8Array)
  if (typeof t.from !== 'function') set('from', makeFrom())
  if (typeof t.alloc !== 'function') set('alloc', (n: number) => new Uint8Array(Math.max(0, n | 0)))
  if (typeof t.concat !== 'function') set('concat', makeConcat())
  return typeof (globalThis as { Buffer?: { isBuffer?: unknown } }).Buffer?.isBuffer === 'function'
}

/** Delete / blank the `Buffer` global so jszip disables its nodebuffer path. */
function removeBuffer(): boolean {
  const g = globalThis as { Buffer?: unknown }
  try {
    delete (g as Record<string, unknown>).Buffer
  } catch {
    /* non-configurable — try redefining below */
  }
  if (typeof g.Buffer === 'undefined') return true
  try {
    Object.defineProperty(globalThis, 'Buffer', { value: undefined, writable: true, configurable: true })
  } catch {
    /* truly stuck */
  }
  return typeof g.Buffer === 'undefined'
}

/**
 * Ensure `globalThis.Buffer` is a working Buffer. `candidate` (from
 * `pickBuffer`) is installed when valid; otherwise a minimal Uint8Array-backed
 * shim covering exactly what jszip needs is installed. Returns true when the
 * global ends up usable.
 */
export function installBuffer(candidate?: unknown): boolean {
  const g = globalThis as { Buffer?: unknown }
  const existing = g.Buffer as { isBuffer?: unknown } | undefined
  // Already good — never clobber a working implementation.
  if (existing && typeof existing.isBuffer === 'function') return true

  const cand = candidate as { isBuffer?: unknown } | undefined
  if (cand && typeof cand.isBuffer === 'function' && writeGlobal(cand)) return true

  // Last resort: a tiny shim so the export still works if the polyfill package
  // is unavailable (or resolves to something unusable).
  const shim = makeMinimalBuffer() as { isBuffer?: unknown }
  if (typeof shim.isBuffer !== 'function') return false
  return writeGlobal(shim)
}

/**
 * Minimal Uint8Array-backed Buffer covering the jszip surface:
 * `isBuffer` / `from(value, enc)` / `alloc(n)` / `concat(list)`.
 * `from` is deliberately NOT `Uint8Array.from` — jszip checks
 * `Buffer.from && Buffer.from !== Uint8Array.from` before using it.
 */
function makeMinimalBuffer(): unknown {
  return {
    isBuffer: (b: unknown) => b instanceof Uint8Array,
    alloc: (n: number) => new Uint8Array(Math.max(0, n | 0)),
    concat: makeConcat(),
    from: makeFrom(),
  }
}

function makeConcat() {
  return (list: Uint8Array[]) => {
    const parts = Array.isArray(list) ? list : []
    let total = 0
    for (const p of parts) total += p.length
    const out = new Uint8Array(total)
    let off = 0
    for (const p of parts) {
      out.set(p, off)
      off += p.length
    }
    return out
  }
}

function makeFrom() {
  return (value: unknown, enc?: string) => {
    if (typeof value === 'string') {
      if (enc === 'base64') {
        const bin = typeof atob === 'function' ? atob(value) : ''
        const out = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
        return out
      }
      return new TextEncoder().encode(value)
    }
    if (value instanceof Uint8Array) return value
    if (Array.isArray(value)) return new Uint8Array(value)
    return new Uint8Array(0)
  }
}

// --- Side-effect install ---------------------------------------------------
// Runs when this module is first evaluated. `main.tsx` imports it before
// everything else so the global exists before any third-party module reads it.
installBuffer(pickBuffer(bufferNs))
