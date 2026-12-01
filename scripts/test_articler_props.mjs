/**
 * Headless regression for the Articler Properties cursor readout (#1177):
 *   1. buildCursorRows (pure): body / heading / list / quote / code defaults,
 *      mark join, mono font switch, link row, null -> [].
 *   2. TipTap host inspect(): real headless Editor + createTiptapHost — block
 *      derivation, nesting depth, live marks, link href.
 *   3. CM host inspect(): real EditorView + createCmHost — the caret line's
 *      syntax drives the same snapshot in source mode.
 *
 * Run: node scripts/test_articler_props.mjs
 */
import { build } from 'esbuild'
import { readFileSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')

// ── jsdom globals (TipTap needs document; CM6 needs the realm fixes) ───────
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
// NOTE: `globalThis.navigator` is a read-only getter in Node 22 — skip it.
// CM6 measures text via Range rects; jsdom has no layout engine -> empty rects.
win.Range.prototype.getClientRects = () => ({
  length: 0,
  item: () => null,
  [Symbol.iterator]: function* () {},
})
win.Range.prototype.getBoundingClientRect = () => ({
  x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}),
})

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

const outDir = mkdtempSync(join(tmpdir(), 'ctt-props-test-'))
const outfile = join(outDir, 'bundle.mjs')
await build({
  stdin: {
    contents: [
      `export { buildCursorRows, buildImageRows, WHEEL_STEP_PX, wheelStepValue } from './src/plugins/articler/ArticlerProps.tsx'`,
      `export { createTiptapHost } from './src/plugins/articler/toolHost.ts'`,
      `export { createCmHost } from './src/plugins/articler/cmHost.ts'`,
      `export { buildExtensions } from './src/plugins/articler/extensions.ts'`,
      `export { Editor } from '@tiptap/core'`,
      `export { NodeSelection } from '@tiptap/pm/state'`,
      `export { EditorView } from '@codemirror/view'`,
      `export { EditorState } from '@codemirror/state'`,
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
const { buildCursorRows, buildImageRows, WHEEL_STEP_PX, wheelStepValue, createTiptapHost, createCmHost, buildExtensions, Editor, NodeSelection, EditorView, EditorState } = mod

const t = (k) => k
const deps = { ask: async () => null, t, onPageBreak: () => {} }
const rows = (info) => Object.fromEntries(buildCursorRows(info, t).map((r) => [r.label, r.value]))

// ── 1. buildCursorRows (pure) ──────────────────────────────────────────────
console.log('── 1. buildCursorRows ──')
const body = rows({ block: 'body', depth: 0, marks: [] })
check('null info -> no rows', buildCursorRows(null, t).length === 0)
check('body row count', buildCursorRows({ block: 'body', depth: 0, marks: [] }, t).length === 9)
check('body outline', body['articler.outlineLevel'] === 'articler.blockBody')
check('body style dash', body['articler.style'] === '—')
check('body size 11pt (Word units)', body['articler.fontSize'] === '11 pt')
check('body line spacing 1x', body['articler.lineSpacing'] === '1 ×')
check('body para spacing', body['articler.paraSpacing'] === '0 / 7.3 pt')
check('body indent 0/0', body['articler.indentLR'] === '0 / 0')
check('body align default', body['articler.alignment'] === 'articler.alignDefault')
// sanity (reverse side): a plain body must NOT report the mono face
check('body not mono', body['articler.fontLatin'] !== 'Consolas')

const h2 = rows({ block: 'h2', depth: 0, marks: [] })
check('h2 size 17pt (Word units)', h2['articler.fontSize'] === '17 pt')
check('h2 line spacing 1x', h2['articler.lineSpacing'] === '1 ×')
check('h2 para spacing', h2['articler.paraSpacing'] === '19 / 8.7 pt')
check('h2 outline label', h2['articler.outlineLevel'] === 'articler.h2')

const li2 = rows({ block: 'bulletList', depth: 2, marks: [] })
check('list indent 16.9pt x2', li2['articler.indentLR'] === '16.9 pt × 2')
check('list para spacing', li2['articler.paraSpacing'] === '0 / 7.3 pt')
const bq3 = rows({ block: 'blockquote', depth: 3, marks: [] })
check('quote indent > x3', bq3['articler.indentLR'] === '> × 3')
const co = rows({ block: 'callout', depth: 1, marks: [] })
check('callout indent > x1', co['articler.indentLR'] === '> × 1')

const marked = rows({ block: 'body', depth: 0, marks: ['bold', 'italic', 'highlight'] })
check('marks joined in order', marked['articler.style'] === 'articler.bold · articler.italic · articler.highlight')
const monoMark = rows({ block: 'body', depth: 0, marks: ['code'] })
check('inline code -> mono face', monoMark['articler.fontLatin'] === 'Consolas')
check('inline code size 9.5pt', monoMark['articler.fontSize'] === '9.5 pt')
const cb = rows({ block: 'codeBlock', depth: 0, marks: [] })
check('codeBlock 10pt (Word units)', cb['articler.fontSize'] === '10 pt')
check('codeBlock spacing 1x', cb['articler.lineSpacing'] === '1 ×')
const linked = rows({ block: 'body', depth: 0, marks: [], linkHref: 'https://example.com' })
check('link row appended', linked['articler.link'] === 'https://example.com')
check('no link row without href', !('articler.link' in body))

// buildImageRows (pure): read-only companions of the editable width input
const imgRows = Object.fromEntries(
  buildImageRows({ width: 300, natural: 800, max: 700 }, t).map((r) => [r.label, r.value]),
)
check('image natural row', imgRows['articler.imageNatural'] === '800 px')
check('image max row', imgRows['articler.imageMax'] === '700 px')
const imgRowsNoNat = buildImageRows({ width: null, natural: null, max: 700 }, t)
check('image rows without natural', imgRowsNoNat.length === 1 && imgRowsNoNat[0].label === 'articler.imageMax')

// wheelStepValue (pure): hover-scroll stepping for the width input
const IMG = { width: 480, natural: 800, max: 1200 }
check('wheel step is 10px', WHEEL_STEP_PX === 10)
check('wheel up +10 from committed width', wheelStepValue('', IMG, -1) === 490)
check('wheel down -10 from committed width', wheelStepValue('', IMG, 120) === 470)
check('wheel up +10 from live text', wheelStepValue('300', IMG, -1) === 310)
check('wheel down -10 from live text', wheelStepValue('300', IMG, 1) === 290)
check('live text wins over committed', wheelStepValue('100', IMG, -1) === 110)
check('natural fallback when unset', wheelStepValue('', { width: null, natural: 800, max: 1200 }, -1) === 810)
check('all-unset base 0 -> 10', wheelStepValue('', { width: null, natural: null, max: 1200 }, -1) === 10)
check('non-positive step -> null (skip)', wheelStepValue('5', IMG, 1) === null)
check('fractional text rounds', wheelStepValue('300.4', IMG, -1) === 310)

// ── 2. TipTap host inspect ─────────────────────────────────────────────────
console.log('── 2. TipTap host inspect ──')
const edEl = document.createElement('div')
document.body.appendChild(edEl)
const editor = new Editor({
  element: edEl,
  extensions: buildExtensions(''),
  // buildExtensions includes tiptap-markdown: content strings parse as
  // MARKDOWN (raw HTML would be escaped to literal text — see extensions.ts).
  content:
    '# Title\n\n' +
    'hello ***world*** tail\n\n' +
    '- a\n  - b\n\n' +
    '> quoted\n\n' +
    '```\ncd\n```\n\n' +
    'see [lnk](https://example.com) now\n\n' +
    '![pic](https://example.com/pic.png "w=480")',
})
const ttHost = createTiptapHost(editor, deps)
check('host publishes inspect', typeof ttHost.inspect === 'function')

// sanity: the markdown actually parsed into structure (not escaped literal text)
check('debug content parsed', /<h1>/.test(editor.getHTML()))
function posOf(needle, nth = 0) {
  let seen = 0
  let found = -1
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isText || node.text === undefined) return
    const idx = node.text.indexOf(needle)
    if (idx >= 0 && seen++ === nth) found = pos + idx
  })
  return found
}
const at = (needle) => {
  editor.commands.setTextSelection(posOf(needle) + 1)
  return ttHost.inspect()
}

const h1info = at('itle')
check('tt heading block', h1info.block === 'h1', `got ${h1info.block}`)
check('tt heading depth 0', h1info.depth === 0)
// Word tri-state (#1244 round 3): heading styles are inherently bold, so the
// readout reports EFFECTIVE boldness — a heading cursor shows 'bold' even
// without a strong mark (same state as Word's B button on heading text).
check('tt heading effective bold', h1info.marks.length === 1 && h1info.marks[0] === 'bold', JSON.stringify(h1info.marks))

const winfo = at('orld')
check('tt body block', winfo.block === 'body', `got ${winfo.block}`)
check('tt bold+italic active', winfo.marks.includes('bold') && winfo.marks.includes('italic'), JSON.stringify(winfo.marks))

const binfo = at('b') // first "b" is the nested li text
check('tt nested list block', binfo.block === 'bulletList', `got ${binfo.block}`)
check('tt list depth 2', binfo.depth === 2, `got ${binfo.depth}`)

const qinfo = at('quoted')
check('tt quote block', qinfo.block === 'blockquote', `got ${qinfo.block}`)
check('tt quote depth 1', qinfo.depth === 1)

const cinfo = at('cd')
check('tt codeBlock block', cinfo.block === 'codeBlock', `got ${cinfo.block}`)
check('tt codeBlock no inline-code mark', !cinfo.marks.includes('code'))

const linfo = at('lnk')
check('tt link href', linfo.linkHref === 'https://example.com', JSON.stringify(linfo))

// ── 2b. TipTap host image sizing (Properties panel contract) ───────────────
console.log('── 2b. TipTap host image sizing ──')
let imgPos = -1
editor.state.doc.descendants((n, p) => {
  if (imgPos < 0 && n.type.name === 'image') imgPos = p
})
check('image parsed from markdown', imgPos >= 0)
const selectImg = () => {
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, imgPos)))
  return ttHost.inspect()
}
const imgInfo = selectImg()
check('tt image snapshot present', !!imgInfo.image, JSON.stringify(imgInfo))
// Freshly loaded doc: the size lives in the title slot, width attr is null —
// the effective width falls back to the title carrier ("w=480").
check('tt image width from title fallback', imgInfo.image?.width === 480, JSON.stringify(imgInfo.image))
check('tt image natural null (jsdom never decodes)', imgInfo.image?.natural === null)
check('tt image max sane', (imgInfo.image?.max ?? 0) >= 48)
const imgRowView = Object.fromEntries(
  buildImageRows(imgInfo.image, t).map((r) => [r.label, r.value]),
)
check('image max row rendered', typeof imgRowView['articler.imageMax'] === 'string')
check('image natural row hidden when undecoded', !('articler.imageNatural' in imgRowView))

ttHost.setImageWidth?.(300)
check('setImageWidth 300', editor.state.doc.nodeAt(imgPos)?.attrs.width === 300)
check('setImageWidth clears stale title', editor.state.doc.nodeAt(imgPos)?.attrs.title == null)
check('serialize carries w=300', editor.storage.markdown.getMarkdown().includes('w=300'))
const after300 = selectImg()
check('inspect reflects set width', after300.image?.width === 300)

ttHost.setImageWidth?.(10)
check('clamp below min -> 48', editor.state.doc.nodeAt(imgPos)?.attrs.width === 48)
ttHost.setImageWidth?.(99999)
// jsdom has no layout: clientWidth 0 falls back to the 1200 default max.
check('clamp above max -> 1200', editor.state.doc.nodeAt(imgPos)?.attrs.width === 1200)
ttHost.setImageWidth?.(null)
check('reset -> width null', editor.state.doc.nodeAt(imgPos)?.attrs.width === null)
const mdReset = editor.storage.markdown.getMarkdown()
check('reset drops w= from markdown', !mdReset.includes('w='), mdReset.slice(-160))
// A non-image selection must not carry the image snapshot.
editor.commands.setTextSelection(posOf('lnk') + 1)
check('text selection has no image snapshot', !ttHost.inspect().image)

// ── 3. CM host inspect ─────────────────────────────────────────────────────
console.log('── 3. CM host inspect ──')
const lines = [
  '# Head',
  'plain text',
  '- item',
  '  - nested',
  '> quoted',
  '> [!note] T',
  '> body',
  '```',
  'fence body',
  '```',
  'mix **bo**ld',
]
const docText = lines.join('\n')
const lineStart = []
{
  let off = 0
  for (const l of lines) {
    lineStart.push(off)
    off += l.length + 1
  }
}
const cmEl = document.createElement('div')
document.body.appendChild(cmEl)
const view = new EditorView({
  parent: cmEl,
  state: EditorState.create({ doc: docText }),
})
const cmHost = createCmHost(view, deps)
check('cm host publishes inspect', typeof cmHost.inspect === 'function')

const cmAt = (i) => {
  view.dispatch({ selection: { anchor: lineStart[i] + 1 } })
  return cmHost.inspect()
}

const cmH1 = cmAt(0)
check('cm heading block', cmH1.block === 'h1', `got ${cmH1.block}`)
check('cm heading depth 0', cmH1.depth === 0)
const cmBody = cmAt(1)
check('cm body block', cmBody.block === 'body', `got ${cmBody.block}`)
check('cm body no marks', cmBody.marks.length === 0)
const cmLi1 = cmAt(2)
check('cm bullet depth 1', cmLi1.block === 'bulletList' && cmLi1.depth === 1, `${cmLi1.block}/${cmLi1.depth}`)
const cmLi2 = cmAt(3)
check('cm nested bullet depth 2', cmLi2.block === 'bulletList' && cmLi2.depth === 2, `${cmLi2.block}/${cmLi2.depth}`)
const cmBq = cmAt(4)
check('cm quote depth 1', cmBq.block === 'blockquote' && cmBq.depth === 1, `${cmBq.block}/${cmBq.depth}`)
const cmCo = cmAt(5)
check('cm callout depth 1', cmCo.block === 'callout' && cmCo.depth === 1, `${cmCo.block}/${cmCo.depth}`)
// callout *body* line still starts with "> " but has no [! marker
const cmCoBody = cmAt(6)
check('cm callout body -> quote', cmCoBody.block === 'blockquote', `got ${cmCoBody.block}`)
const cmFence = cmAt(8)
check('cm fence -> codeBlock', cmFence.block === 'codeBlock', `got ${cmFence.block}`)
// Line is `mix **bo**ld`: offset 6 = inside `**bo` (odd '**' before),
// offset 10 = right after the closing `**` (even '**' before).
const setLine = (col) => view.dispatch({ selection: { anchor: lineStart[10] + col } })
setLine(6)
const cmBoldOn = cmHost.inspect()
check('cm bold mark active', cmBoldOn.marks.includes('bold'), JSON.stringify(cmBoldOn.marks))
setLine(10)
const cmBoldOff = cmHost.inspect()
check('cm bold off after closer', !cmBoldOff.marks.includes('bold'), JSON.stringify(cmBoldOff.marks))

editor.destroy()
view.destroy()
rmSync(outDir, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
