/**
 * Headless regression for #1234 / #2 — the image's block-level paragraph
 * properties (alignment / spacing before|after / indent left|right) must
 * appear AND be editable in the Properties panel, and round-trip through the
 * markdown title slot (`a=` / `sb=` / `sa=` / `il=` / `ir=`):
 *   1. pure helpers: alignFromTitle / spacingBeforeFromTitle /
 *      indentLeftFromTitle / stripWidthFromTitle
 *   2. TipTap host inspect(): a selected image exposes `info.para` with the
 *      five layout keys parsed from the title slot.
 *   3. setParagraphProp(): writes the layout onto the image node.
 *   4. serialize: the title slot keeps `from=` + layout after a resize, and
 *      reflects an edited alignment — the figure-link edge survives.
 *
 * Run: node scripts/test_articler_image_para.mjs
 */
import { build } from 'esbuild'
import { writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')

const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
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
globalThis.Text = win.Text
globalThis.DocumentFragment = win.DocumentFragment
globalThis.MutationObserver = win.MutationObserver
globalThis.ResizeObserver = win.ResizeObserver ?? class { observe() {} unobserve() {} disconnect() {} }
globalThis.Window = win.Window
globalThis.Event = win.Event
globalThis.CustomEvent = win.CustomEvent
globalThis.localStorage = win.localStorage
globalThis.getComputedStyle = win.getComputedStyle
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
globalThis.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} })
win.Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} })
win.Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) })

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
const outDir = mkdtempSync(join(tmpdir(), 'ctt-imgpara-test-'))
const outfile = join(outDir, 'bundle.mjs')
await build({
  stdin: {
    contents: [
      `export { createTiptapHost } from './src/plugins/articler/toolHost.ts'`,
      `export { buildExtensions } from './src/plugins/articler/extensions.ts'`,
      `export { Editor } from '@tiptap/core'`,
      `export { NodeSelection } from '@tiptap/pm/state'`,
      `export { alignFromTitle, spacingBeforeFromTitle, spacingAfterFromTitle, indentLeftFromTitle, indentRightFromTitle, stripWidthFromTitle, widthFromTitle, sourceDocIdFromTitle, lineHeightFromTitle } from './src/plugins/articler/nodes/image.ts'`,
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
  jsx: 'automatic',
  logLevel: 'warning',
})

const mod = await import(pathToFileURL(outfile).href)
const {
  createTiptapHost,
  buildExtensions,
  Editor,
  NodeSelection,
  alignFromTitle,
  spacingBeforeFromTitle,
  spacingAfterFromTitle,
  indentLeftFromTitle,
  indentRightFromTitle,
  stripWidthFromTitle,
  widthFromTitle,
  sourceDocIdFromTitle,
  lineHeightFromTitle,
} = mod

const t = (k) => k
const deps = { ask: async () => null, t, onPageBreak: () => {} }

// ── 1. pure title-slot helpers ───────────────────────────────────────────
console.log('── 1. title-slot helpers ──')
const TITLE = 'w=480;from=docX;a=center;sb=12;sa=6;il=10;ir=5'
check('widthFromTitle', widthFromTitle(TITLE) === 480)
check('sourceDocIdFromTitle', sourceDocIdFromTitle(TITLE) === 'docX')
check('alignFromTitle', alignFromTitle(TITLE) === 'center')
check('spacingBeforeFromTitle', spacingBeforeFromTitle(TITLE) === 12)
check('spacingAfterFromTitle', spacingAfterFromTitle(TITLE) === 6)
check('indentLeftFromTitle', indentLeftFromTitle(TITLE) === 10)
check('indentRightFromTitle', indentRightFromTitle(TITLE) === 5)
check('alignFromTitle missing -> null', alignFromTitle('w=480') === null)
check('stripWidth keeps from + layout', stripWidthFromTitle(TITLE) === 'from=docX;a=center;sb=12;sa=6;il=10;ir=5')
check('stripWidth-only title -> null', stripWidthFromTitle('w=480') === null)

// ── 2. TipTap host: image exposes paragraph properties ───────────────────
console.log('── 2. image inspect -> para ──')
const edEl = document.createElement('div')
document.body.appendChild(edEl)
const editor = new Editor({
  element: edEl,
  extensions: buildExtensions(''),
  content: `![pic](https://example.com/pic.png "w=480;from=docX;a=center;sb=12;sa=6;il=10;ir=5")`,
})
const ttHost = createTiptapHost(editor, deps)
let imgPos = -1
editor.state.doc.descendants((n, p) => {
  if (imgPos < 0 && n.type.name === 'image') imgPos = p
})
check('image parsed', imgPos >= 0)
editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, imgPos)))
const info = ttHost.inspect()
check('image snapshot present', !!info.image)
check('image width from title', info.image?.width === 480)
// #1234 / #2: the paragraph properties must be readable on the selected image.
check('image para.textAlign', info.para?.textAlign === 'center', JSON.stringify(info.para))
check('image para.spacingBefore', info.para?.spacingBefore === 12)
check('image para.spacingAfter', info.para?.spacingAfter === 6)
check('image para.indentLeft', info.para?.indentLeft === 10)
check('image para.indentRight', info.para?.indentRight === 5)
check('image para.editable', info.para?.editable === true)

// ── 3. setParagraphProp writes onto the image node ──────────────────────
console.log('── 3. edit image paragraph props ──')
ttHost.setParagraphProp?.('textAlign', 'right')
ttHost.setParagraphProp?.('spacingAfter', 9)
const node = editor.state.doc.nodeAt(imgPos)
check('textAlign written', node?.attrs.textAlign === 'right')
check('spacingAfter written', node?.attrs.spacingAfter === 9)
check('spacingBefore kept', node?.attrs.spacingBefore === 12)
check('indentLeft kept', node?.attrs.indentLeft === 10)

// ── 4. serialize round-trip keeps from= + layout, reflects edit ──────────
console.log('── 4. serialize round-trip ──')
const md = editor.storage.markdown.getMarkdown()
check('serialize carries a=right', md.includes('a=right'), md)
check('serialize keeps from=docX', md.includes('from=docX'), md)
check('serialize keeps sb=12', md.includes('sb=12'), md)
check('serialize keeps il=10', md.includes('il=10'), md)
check('serialize keeps sa=9 (edited)', md.includes('sa=9'), md)

// ── 5. a resize must NOT drop the source figure-link or layout ──────────
console.log('── 5. resize preserves from= + layout ──')
ttHost.setImageWidth?.(300)
const node2 = editor.state.doc.nodeAt(imgPos)
check('resize -> width 300', node2?.attrs.width === 300)
const md2 = editor.storage.markdown.getMarkdown()
check('resize keeps from=docX', md2.includes('from=docX'), md2)
check('resize keeps a=right (layout survives)', md2.includes('a=right'), md2)
check('resize keeps il=10', md2.includes('il=10'), md2)

// ── 6. image line-height multiplier (#1240) ──────────────────────────────
console.log('── 6. image line-height (multiplier) ──')
check('lineHeightFromTitle', lineHeightFromTitle('w=480;lh=1.5;sb=12') === 1.5)
check('lineHeightFromTitle missing -> null', lineHeightFromTitle('w=480') === null)
check('image para.lineHeight defaults null', info.para?.lineHeight === null, JSON.stringify(info.para))
ttHost.setParagraphProp?.('lineHeight', 1.5)
const nodeLH = editor.state.doc.nodeAt(imgPos)
check('lineHeight written to node', nodeLH?.attrs.lineHeight === 1.5)
const mdLH = editor.storage.markdown.getMarkdown()
check('serialize carries lh=1.5', mdLH.includes('lh=1.5'), mdLH)
// clearing it must drop the token again
ttHost.setParagraphProp?.('lineHeight', null)
const mdLH2 = editor.storage.markdown.getMarkdown()
check('clearing lineHeight drops lh= token', !mdLH2.includes('lh='), mdLH2)

editor.destroy()
rmSync(outDir, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
