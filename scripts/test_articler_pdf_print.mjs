/**
 * Headless smoke test for the Articler PDF print pipeline (#1173):
 *   1. KATEX_FONT_DATA: 20 fonts, all data URLs, and every
 *      `url(fonts/<name>.woff2)` in katex.min.css finds a matching key
 *      (name-alignment — the real risk of a hand-maintained map).
 *   2. postProcessPrintBody: math placeholders -> KaTeX markup, callout
 *      header synthesis, hr -> page-break div (and NOT when disabled).
 *   3. buildPrintHtml end-to-end: markdown -> headless TipTap -> self-
 *      contained HTML with inline KaTeX CSS + data-URL fonts + prose CSS.
 *
 * Run: node scripts/test_articler_pdf_print.mjs
 */
import { build } from 'esbuild'
import { readFileSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')

// ── jsdom globals (postProcess uses DOMParser; TipTap needs document) ──────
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
// NOTE: `globalThis.navigator` is a read-only getter in Node 22 — skip it.
globalThis.getComputedStyle = dom.window.getComputedStyle
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0)
globalThis.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} })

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

// esbuild plugin: serve `*.css?raw` imports as text (mirrors Vite's ?raw).
const rawCssPlugin = {
  name: 'raw-css',
  setup(b) {
    b.onResolve({ filter: /\.css\?raw$/ }, (args) => ({
      path: require.resolve(args.path.slice(0, -4)), // strip the ?raw suffix
      suffix: '?raw',
    }))
    b.onLoad({ filter: /\.css$/ }, (args) => {
      if (!args.suffix) return null
      return { contents: readFileSync(args.path, 'utf8'), loader: 'text' }
    })
  },
}

const outDir = mkdtempSync(join(tmpdir(), 'ctt-pdf-test-'))
const entry = join(outDir, 'entry.mjs')

writeFileSync(
  entry,
  `
export {
  buildPrintHtml,
  postProcessPrintBody,
} from '${join(process.cwd(), 'src/plugins/articler/export/printHtml.ts')}'
export { KATEX_FONT_DATA } from '${join(process.cwd(), 'src/plugins/articler/export/pdfFonts.ts')}'
`,
)
const outfile = join(outDir, 'bundle.mjs')
await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  define: { __CTT_WEB__: 'false', global: 'globalThis' },
  plugins: [rawCssPlugin],
  logLevel: 'silent',
  external: ['jsdom'],
})

const mod = await import(pathToFileURL(outfile).href)
const { buildPrintHtml, postProcessPrintBody, KATEX_FONT_DATA } = mod

console.log('── 1. KATEX_FONT_DATA ──')
const names = Object.keys(KATEX_FONT_DATA)
check('20 fonts embedded', names.length === 20, `got ${names.length}`)
check(
  'all data URLs',
  names.every((n) => KATEX_FONT_DATA[n].startsWith('data:font/woff2;base64,')),
)
const katexCss = readFileSync(
  join(process.cwd(), 'node_modules/katex/dist/katex.min.css'),
  'utf8',
)
const refs = [...katexCss.matchAll(/url\(fonts\/(KaTeX_[\w-]+)\.woff2\)/g)].map((m) => m[1])
check(
  'every css woff2 ref has a map key',
  refs.length === 20 && refs.every((n) => KATEX_FONT_DATA[n]),
  `refs=${refs.length}, missing=${refs.filter((n) => !KATEX_FONT_DATA[n]).join(',')}`,
)
const rewritten = katexCss.replace(/url\(fonts\/(KaTeX_[\w-]+)\.woff2\)/g, (w, n) =>
  KATEX_FONT_DATA[n] ? 'url(' + KATEX_FONT_DATA[n] + ')' : w,
)
check('rewrite leaves no woff2 file refs', !/url\(fonts\/KaTeX_[\w-]+\.woff2\)/.test(rewritten))

console.log('── 2. postProcessPrintBody ──')
const out1 = postProcessPrintBody(
  '<p>a <span data-math-inline data-tex="x^2">x^2</span> b</p>' +
    '<div data-math-block data-tex="E=mc^2">E=mc^2</div>' +
    '<div data-callout data-type="tip" data-title="Pro tip"><p>body text</p></div>' +
    '<hr>',
  true,
)
check('inline math rendered', /class="katex"/.test(out1) && !/data-tex/.test(out1))
check('block math rendered (display)', /katex-display/.test(out1))
check('callout header synthesized', /ctt-callout-header/.test(out1) && /Pro tip/.test(out1))
check('callout icon injected', /ctt-callout-icon/.test(out1))
check('hr -> page break (on)', /ctt-print-pagebreak/.test(out1) && !/<hr/.test(out1))
const out2 = postProcessPrintBody('<hr>', false)
check('hr kept (pageBreakOnHr off)', /<hr/.test(out2) && !/ctt-print-pagebreak/.test(out2))

console.log('── 3. buildPrintHtml end-to-end ──')
const doc = {
  name: 'PDF smoke 测试',
  type: 'article',
  mdText:
    '# 标题 Heading\n\n' +
    '正文 **bold** *italic* `code` ==highlight== <u>underline</u> $x^2$ inline math.\n\n' +
    '$$\nE = mc^2\n$$\n\n' +
    '- bullet item\n- [ ] todo\n- [x] done\n\n' +
    '> quote\n\n' +
    '> [!note] Note title\n> callout body\n\n' +
    '```js\nconst a = 1\n```\n\n' +
    '| A | B |\n| --- | --- |\n| 1 | 2 |\n\n' +
    '[link](https://example.com)\n\n' +
    '---\n\n' +
    'after break',
}
const layout = {
  pageSize: 'A4',
  margins: { top: 20, right: 19, bottom: 20, left: 19 },
  pageBreakOnHr: true,
}
const html = buildPrintHtml(doc, layout)
check('doctype + html shell', html.startsWith('<!doctype html>') && html.includes('</html>'))
check('title = doc name', html.includes('<title>PDF smoke 测试</title>'))
check('heading rendered', /<h1>/.test(html))
check('inline math -> KaTeX', /class="katex"/.test(html))
check('block math -> display', /katex-display/.test(html))
check('task list checkboxes', /data-type="taskList"|type="checkbox"/.test(html))
check('callout + header', /ctt-callout-note/.test(html) && /Note title/.test(html))
check('code block', /<pre><code/.test(html))
check('table', /<table[ >]/.test(html))
check('link', /href="https:\/\/example.com"/.test(html))
check('hr -> page break (layout on)', /ctt-print-pagebreak/.test(html))
check('prose CSS embedded', html.includes('.ctt-print-prose'))
check('KaTeX CSS embedded with data fonts', /data:font\/woff2;base64,/.test(html))
check('no dangling woff2 file refs in css', !/url\(fonts\/KaTeX_[\w-]+\.woff2\)/.test(html))
check('highlight mark', /<mark>/.test(html))

console.log('── 4. columns (#1176) ──')
check('default layout has no column css', !/column-count/.test(html))
const html2 = buildPrintHtml(doc, { ...layout, columns: 2 })
check('2-column css embedded', /column-count:2/.test(html2) && /column-gap:12\.7mm/.test(html2))
const html3 = buildPrintHtml(doc, { ...layout, columns: 3 })
check('3-column css embedded', /column-count:3/.test(html3) && !/column-count:2/.test(html3))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
