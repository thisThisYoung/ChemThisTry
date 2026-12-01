/**
 * Headless regression for #1234 / #1 — `failed to load image`.
 *
 * Locks the `attachment:<id>` round-trip contract of `resolveFigureSrc`:
 *   - a MISSING figure must resolve to an EMPTY string (never leak the raw
 *     `attachment:<id>` scheme into `<img>.src`, which the browser cannot
 *     load and would surface "failed to load image");
 *   - a PRESENT figure resolves back to its stored data URL;
 *   - non-attachment srcs (http / data / relative) pass through unchanged;
 *   - `addFigure` returns a stable content-addressed id and the bytes round
 *     trip back through `resolveFigureSrc`, with identical data de-duplicated.
 *
 * Run: node scripts/test_articler_figure_src.mjs
 */
import { build } from 'esbuild'
import { writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')

// jsdom globals — projectStore pulls in sibling stores whose module load may
// touch browser-ish globals; mirroring the other articler tests keeps the
// bundle importable under Node.
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
globalThis.window = win
globalThis.document = win.document
globalThis.DOMParser = win.DOMParser
globalThis.Node = win.Node
globalThis.Element = win.Element
globalThis.HTMLElement = win.HTMLElement
globalThis.localStorage = win.localStorage
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)

let pass = 0
let fail = 0
function check(name, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`  ok  ${name}`)
  } else {
    fail++
    console.error(`FAIL  ${name}${detail ? ' — ' + detail : ''}`)
  }
}

const ROOT = process.cwd()
const outDir = mkdtempSync(join(tmpdir(), 'ctt-figsrc-test-'))
const outfile = join(outDir, 'bundle.mjs')
await build({
  stdin: {
    contents: [
      `export { resolveFigureSrc, useProjectStore, FIGURE_PREFIX } from './src/store/projectStore.ts'`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'ts',
  },
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  define: { __CTT_WEB__: 'false', global: 'globalThis' },
  external: ['electron', 'jsdom'],
  logLevel: 'warning',
})

const mod = await import(pathToFileURL(outfile).href)
const { resolveFigureSrc, useProjectStore, FIGURE_PREFIX } = mod

const DATA =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC'

console.log('── resolveFigureSrc attachment contract ──')
// 1. MISSING figure -> empty string, never the raw scheme
useProjectStore.setState({ figures: {} })
check('missing -> empty string', resolveFigureSrc('attachment:fig_abc') === '')
check('missing does NOT leak scheme', !resolveFigureSrc('attachment:fig_abc').startsWith('attachment:'))

// 2. PRESENT figure -> stored data URL
useProjectStore.setState({ figures: { fig_abc: DATA } })
check('present -> data url', resolveFigureSrc('attachment:fig_abc') === DATA)

// 3. null / undefined / empty src -> empty (no leak, no throw)
check('null src -> empty', resolveFigureSrc(null) === '')
check('undefined src -> empty', resolveFigureSrc(undefined) === '')
check('empty src -> empty', resolveFigureSrc('') === '')

// 4. non-attachment srcs pass through unchanged
check('http passthrough', resolveFigureSrc('https://x/y.png') === 'https://x/y.png')
check('data passthrough', resolveFigureSrc(DATA) === DATA)
check('relative passthrough', resolveFigureSrc('./pic.png') === './pic.png')

// 5. constant exported
check('prefix constant', FIGURE_PREFIX === 'attachment:')

// 6. addFigure round-trip (real action on the store)
const addFigure = useProjectStore.getState().addFigure
check('addFigure is a function', typeof addFigure === 'function')
const id = addFigure(DATA)
check('addFigure returns id', typeof id === 'string' && id.length > 0)
check('addFigure round-trips via resolveFigureSrc', resolveFigureSrc(FIGURE_PREFIX + id) === DATA)
// identical data shares one id (content-addressing de-dup)
const id2 = addFigure(DATA)
check('identical data -> same id (dedup)', id2 === id)

// 7. after removal it falls back to empty again (no leak)
useProjectStore.setState({ figures: {} })
check('removed -> empty again', resolveFigureSrc(FIGURE_PREFIX + id) === '')

rmSync(outDir, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
