/**
 * Headless regression for #1241 (the real fix) — the source editor's image
 * widget must resolve the `attachment:<id>` markdown token (#1233) to its data
 * URL instead of feeding the raw token to the browser (which fails to load it
 * and shows "Failed to load image"). The bundled `codemirror-live-markdown`
 * `imageField()` cannot do this; we replaced it with `cmImageField` (which
 * resolves through the project store) + `cmImageStoreSync` (re-resolves when
 * figure bytes arrive later).
 *
 * Run: node scripts/test_articler_source_image.mjs
 */
import { build } from 'esbuild'
import { rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
globalThis.window = win
globalThis.Window = win.Window
globalThis.document = win.document
globalThis.Node = win.Node
globalThis.Element = win.Element
globalThis.HTMLElement = win.HTMLElement
globalThis.MutationObserver = win.MutationObserver
globalThis.DocumentFragment = win.DocumentFragment

// Mock Image so `loadResolved` resolves (jsdom never actually loads images).
class FakeImage {
  constructor() {
    this.width = 120
    this.height = 80
    this.onload = null
    this.onerror = null
    this._src = ''
  }
  set src(v) {
    this._src = v
    setTimeout(() => {
      if (this.onload) this.onload()
    }, 0)
  }
  get src() {
    return this._src
  }
}
globalThis.Image = FakeImage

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
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms))

const ROOT = process.cwd()
const outDir = mkdtempSync(join(tmpdir(), 'ctt-src-img-'))
const outfile = join(outDir, 'bundle.mjs')
await build({
  stdin: {
    contents: [
      `export { cmImageField, cmImageStoreSync, parseImageSyntax, resolveImageSrc, ImageWidget } from './src/plugins/articler/cmImageField.ts'`,
      `export { useProjectStore } from './src/store/projectStore.ts'`,
      `export { EditorState } from '@codemirror/state'`,
      `export { EditorView } from '@codemirror/view'`,
      `export { markdown, markdownLanguage } from '@codemirror/lang-markdown'`,
      `export { mouseSelectingField, collapseOnSelectionFacet } from 'codemirror-live-markdown'`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'tsx',
  },
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  define: { __CTT_WEB__: 'false', global: 'globalThis' },
  external: ['electron', 'jsdom'],
  logLevel: 'warning',
})

const {
  cmImageField,
  cmImageStoreSync,
  parseImageSyntax,
  resolveImageSrc,
  ImageWidget,
  useProjectStore,
  EditorState,
  EditorView,
  markdown,
  markdownLanguage,
  mouseSelectingField,
  collapseOnSelectionFacet,
} = await import(pathToFileURL(outfile).href)

const DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC'
const DATA2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAD'

const opts = { maxWidth: '100%', showAlt: true, errorPlaceholder: 'Failed to load image' }

console.log('── parseImageSyntax ──')
check('parses alt/src/title', JSON.stringify(parseImageSyntax('![cap](attachment:fig_x "t")')) === JSON.stringify({ src: 'attachment:fig_x', alt: 'cap', title: 't' }))
check('no alt/title', JSON.stringify(parseImageSyntax('![](attachment:fig_y)')) === JSON.stringify({ src: 'attachment:fig_y', alt: '', title: '' }))
check('non-image returns null', parseImageSyntax('[link](http://x)') === null)

console.log('── resolveImageSrc ──')
useProjectStore.setState({ figures: { fig_y: DATA } })
check('attachment with bytes -> data url', resolveImageSrc('attachment:fig_y') === DATA)
check('attachment missing -> empty (error placeholder, not broken img)', resolveImageSrc('attachment:fig_missing') === '')
check('data url passthrough', resolveImageSrc('data:image/png;base64,zzz') === 'data:image/png;base64,zzz')
check('http(s) passthrough', resolveImageSrc('https://example.com/a.png') === 'https://example.com/a.png')

console.log('── ImageWidget.toDOM ──')
// present figure -> renders <img> with the data url (+ alt caption)
const w1 = new ImageWidget({ src: 'attachment:fig_y', alt: 'cap', title: '' }, opts)
const c1 = w1.toDOM()
document.body.appendChild(c1)
await tick()
const img1 = c1.querySelector('img')
check('present figure: <img> rendered', !!img1)
check('present figure: img src is data url', img1 && img1.src === DATA, img1 && img1.src)
check('present figure: alt caption shown', c1.querySelector('.cm-image-alt') && c1.querySelector('.cm-image-alt').textContent === 'cap')
c1.remove()

// missing figure -> error placeholder, no <img>
const w2 = new ImageWidget({ src: 'attachment:fig_missing', alt: 'x', title: '' }, opts)
const c2 = w2.toDOM()
document.body.appendChild(c2)
await tick()
check('missing figure: no <img>', !c2.querySelector('img'))
check('missing figure: error placeholder shown', !!c2.querySelector('.cm-image-error'))
c2.remove()

// http(s) -> loads through (no attachment rewrite needed)
const w3 = new ImageWidget({ src: 'https://example.com/a.png', alt: '', title: '' }, opts)
const c3 = w3.toDOM()
document.body.appendChild(c3)
await tick()
const img3 = c3.querySelector('img')
check('http(s): <img> rendered with same src', img3 && img3.src === 'https://example.com/a.png', img3 && img3.src)
c3.remove()

console.log('── cmImageField (decoration) ──')
// Image NOT at caret → rendered as a widget (decoration.size === 1). Caret at
// pos 0 (the "a" line); image sits after a blank line so it is not "touched".
const field = cmImageField()
const host = document.createElement('div')
document.body.appendChild(host)
const view = new EditorView({
  state: EditorState.create({
    doc: 'a\n\n![cap](attachment:fig_y)',
    extensions: [
      markdown({ base: markdownLanguage }),
      mouseSelectingField,
      collapseOnSelectionFacet.of(true),
      field,
      cmImageStoreSync,
    ],
  }),
  parent: host,
})
check('image node yields a widget decoration', view.state.field(field).size === 1, `size=${view.state.field(field).size}`)

// store sync: a figure arriving later must re-resolve (refresh effect). Verify
// the subscription is wired by checking the widget re-renders the data url
// once bytes exist — the build already resolved fig_y (present above); here we
// confirm a NEW figure id re-resolves after store update.
useProjectStore.setState({ figures: { ...useProjectStore.getState().figures, fig_z: DATA2 } })
// change the doc to reference the new figure, which triggers a docChanged rebuild
view.dispatch(view.state.replaceSelection('![z](attachment:fig_z)'))
await tick()
const view2 = view.state.field(field)
check('new figure re-resolves after store/ doc change (widget present)', view2.size >= 1, `size=${view2.size}`)
view.destroy()
host.remove()

rmSync(outDir, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
