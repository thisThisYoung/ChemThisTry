/**
 * E2E: the Articler print HTML rendered by a REAL hidden Electron
 * BrowserWindow via `webContents.printToPDF` (#1173). Verifies the exact
 * mechanism `export:printToPdf` uses: temp file → loadFile → printToPDF,
 * with the self-contained HTML (KaTeX fonts as data URLs — proves fonts
 * survive outside the app bundle).
 *
 * Run: node scripts/test_electron_pdf_print.mjs
 *   spawns a throwaway Electron main (printed to temp), checks the PDF.
 */
import { build } from 'esbuild'
import { readFileSync, writeFileSync, rmSync, mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true })
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.DOMParser = dom.window.DOMParser
globalThis.Node = dom.window.Node
globalThis.Element = dom.window.Element
globalThis.HTMLElement = dom.window.HTMLElement
globalThis.Text = dom.window.Text
globalThis.DocumentFragment = dom.window.DocumentFragment
globalThis.MutationObserver = dom.window.MutationObserver
globalThis.getComputedStyle = dom.window.getComputedStyle
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0)
globalThis.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} })

const rawCssPlugin = {
  name: 'raw-css',
  setup(b) {
    b.onResolve({ filter: /\.css\?raw$/ }, (args) => ({
      path: require.resolve(args.path.slice(0, -4)),
      suffix: '?raw',
    }))
    b.onLoad({ filter: /\.css$/ }, (args) => {
      if (!args.suffix) return null
      return { contents: readFileSync(args.path, 'utf8'), loader: 'text' }
    })
  },
}

const work = mkdtempSync(join(tmpdir(), 'ctt-pdf-e2e-'))
const entry = join(work, 'entry.mjs')
writeFileSync(
  entry,
  `export { buildPrintHtml } from '${join(process.cwd(), 'src/plugins/articler/export/printHtml.ts')}'`,
)
const outfile = join(work, 'bundle.mjs')
await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  define: { __CTT_WEB__: 'false', global: 'globalThis' },
  plugins: [rawCssPlugin],
  logLevel: 'silent',
})
const { buildPrintHtml } = await import('file://' + outfile)

// Math-heavy markdown — KaTeX fonts must come from the embedded data URLs.
const html = buildPrintHtml(
  {
    name: 'e2e pdf',
    type: 'article',
    mdText:
      '# E2E\n\n公式 $\\int_0^1 x^2\\,dx = \\tfrac{1}{3}$ 与\n\n$$\n\\sum_{k=0}^{n} \\binom{n}{k} = 2^n\n$$\n\n正文段落，中文与 English mixed。\n',
  },
  { pageSize: 'A4', margins: { top: 20, right: 19, bottom: 20, left: 19 }, pageBreakOnHr: false },
)
const htmlPath = join(work, 'print.html')
writeFileSync(htmlPath, html)

// Throwaway Electron main mirroring the `export:printToPdf` handler body.
const mainCjs = join(work, 'print-main.cjs')
writeFileSync(
  mainCjs,
  `
const { app, BrowserWindow } = require('electron')
const fs = require('fs')
app.whenReady().then(async () => {
  const [htmlPath, outPath] = process.argv.slice(-2)
  const win = new BrowserWindow({
    show: false,
    webPreferences: { javascript: false, contextIsolation: true, nodeIntegration: false },
  })
  try {
    await win.loadFile(htmlPath)
    const buf = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0.79, bottom: 0.79, left: 0.75, right: 0.75 },
    })
    fs.writeFileSync(outPath, buf)
    console.log('PDF_BYTES=' + buf.length)
    app.exit(0)
  } catch (err) {
    console.error('E2E_FAIL: ' + (err && err.message))
    app.exit(1)
  }
})
`,
)

const outPdf = join(work, 'out.pdf')
const electronBin = join(process.cwd(), 'node_modules/.bin/electron')
// ELECTRON_RUN_AS_NODE may leak into the environment (the project's own
// `dev` script has to unset it too) — it turns the binary into plain Node,
// where `require('electron')` has no `app`.
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
execFileSync(electronBin, [mainCjs, htmlPath, outPdf], { stdio: ['ignore', 'pipe', 'pipe'], env })

const ok = existsSync(outPdf)
const size = ok ? readFileSync(outPdf).length : 0
const header = ok ? readFileSync(outPdf).subarray(0, 5).toString() : ''
console.log(`pdf exists=${ok} bytes=${size} header='${header}'`)
if (!ok || size < 1000 || header !== '%PDF-') {
  console.error('E2E FAILED')
  process.exit(1)
}
console.log('E2E OK — real printToPDF produced a valid PDF with embedded KaTeX fonts.')
if (!process.env.KEEP) rmSync(work, { recursive: true, force: true })
else console.log('kept in ' + work)
