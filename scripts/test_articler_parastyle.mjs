/**
 * Headless regression for paragraph-style attributes (Task #1202):
 *   1. Pure codec: parseParaDirective / hasParaStyle / paraDirectiveBody /
 *      paraStyleCss — all eight keys, invalid values, quoted fonts, order.
 *   2. Editor round-trip (real headless Editor + buildExtensions):
 *      directive md → paragraph attrs → getMarkdown directive preserved;
 *      guards (blank/heading after directive → literal comment);
 *      empty-paragraph `\u200b` sentinel preserved (ex-EmptyPreservingParagraph);
 *      blockquote/list nesting; getHTML inline style; partial attributes.
 *
 * Run: node scripts/test_articler_parastyle.mjs
 */
import { build } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')

// ── jsdom globals (TipTap needs document) ───────────────────────────────────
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

const outDir = mkdtempSync(join(tmpdir(), 'ctt-parastyle-test-'))
const outfile = join(outDir, 'bundle.mjs')
await build({
  stdin: {
    contents: [
      `export { parseParaDirective, hasParaStyle, paraDirectiveBody, paraStyleCss, ParaStyleParagraph, isStyleDirectiveLine } from './src/plugins/articler/nodes/paraStyle.ts'`,
      `export { buildExtensions } from './src/plugins/articler/extensions.ts'`,
      `export { createTiptapHost } from './src/plugins/articler/toolHost.ts'`,
      `export { styleDirectiveDecorations, hideStyleDirectives } from './src/plugins/articler/cmHost.ts'`,
      `export { effectivePara, effectiveHeading, fontOptionsFor, lineOptionsFor } from './src/plugins/articler/ArticlerProps.tsx'`,
      `export { Editor } from '@tiptap/core'`,
      `export { TextSelection } from '@tiptap/pm/state'`,
      `export { EditorView as CmEditorView } from '@codemirror/view'`,
      `export { EditorState as CmEditorState } from '@codemirror/state'`,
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
const { parseParaDirective, hasParaStyle, paraDirectiveBody, paraStyleCss, buildExtensions, createTiptapHost, effectivePara, effectiveHeading, fontOptionsFor, lineOptionsFor, isStyleDirectiveLine, styleDirectiveDecorations, hideStyleDirectives, Editor, TextSelection, CmEditorView, CmEditorState } = mod

/** Fresh headless editor over a markdown string. */
function makeEditor(md) {
  const el = win.document.createElement('div')
  win.document.body.appendChild(el)
  return new Editor({ element: el, extensions: buildExtensions(''), content: md })
}

// ── 1. Pure codec ───────────────────────────────────────────────────────────
console.log('── 1. codec ──')
const full = parseParaDirective('align:center;font:Times New Roman;size:12;line:1.5;before:6;after:8;ml:10;mr:0')
check('align', full.textAlign === 'center')
check('font', full.font === 'Times New Roman')
check('size', full.fontSize === 12)
check('line', full.lineHeight === 1.5)
check('before', full.spacingBefore === 6)
check('after', full.spacingAfter === 8)
check('ml', full.indentLeft === 10)
check('mr', full.indentRight === 0)

const quoted = parseParaDirective('font:"My Font"')
check('quoted font stripped', quoted.font === 'My Font')
check('invalid align -> null', parseParaDirective('align:middle').textAlign === null)
check('junk number -> null', parseParaDirective('size:abc').fontSize === null)
check('missing colon ignored', parseParaDirective('garbage;size:9').fontSize === 9)
check('uppercase align ok', parseParaDirective('align:Justify').textAlign === 'justify')
check('justify valid', ALIGN_OK('justify'))
check('empty body -> defaults', !hasParaStyle(parseParaDirective('')))
check('hasParaStyle null', !hasParaStyle(null))
check('hasParaStyle one attr', hasParaStyle({ fontSize: 12 }))

check('body round-trip', paraDirectiveBody(full) === 'align:center;font:"Times New Roman";size:12;line:1.5;before:6;after:8;ml:10;mr:0')
check('null when default', paraDirectiveBody({}) === null)
check('partial body', paraDirectiveBody({ fontSize: 14 }) === 'size:14')
check('directive line', parseDIR(full) === '<!-- p {align:center;font:"Times New Roman";size:12;line:1.5;before:6;after:8;ml:10;mr:0} -->')
// spacingBefore/After render as PADDING (not margin) so the preview gap sums
// with the neighbour's padding exactly like Word's w:spacing — see #1244.
// line: Word-native multiples — CSS = N × 1.46 (Mac-calibrated single-line
// base, #1244 round 4); 1.5 → 2.19.
check('css full', paraStyleCss(full) === 'text-align:center;font-family:"Times New Roman";font-size:12pt;line-height:2.19;padding-top:6pt;padding-bottom:8pt;margin-left:10pt;margin-right:0pt;')
check('css empty', paraStyleCss({}) === '')
check('css plain font no quotes', paraStyleCss({ font: 'Consolas' }) === 'font-family:Consolas;')
function ALIGN_OK(v) { return parseParaDirective('align:' + v).textAlign === v }
function parseDIR(a) { return '<!-- p {' + paraDirectiveBody(a) + '} -->' }

console.log('── 1b. dropdown options (#1206) ──')
check('font options non-empty & unique', fontOptionsFor('').length >= 10 && new Set(fontOptionsFor('').map((o) => o.value)).size === fontOptionsFor('').length)
check('font options carry Times New Roman', fontOptionsFor('').some((o) => o.value === 'Times New Roman'))
check('font options carry CJK faces', fontOptionsFor('').some((o) => o.value === 'SimSun') && fontOptionsFor('').some((o) => o.value === 'Microsoft YaHei'))
check('font options prepend custom', fontOptionsFor('My Font')[0].value === 'My Font' && fontOptionsFor('My Font').length === fontOptionsFor('').length + 1)
check('font options no dup for listed font', fontOptionsFor('Arial').filter((o) => o.value === 'Arial').length === 1)
check('line options are Word set', JSON.stringify(lineOptionsFor(null).map((o) => Number(o.value))) === JSON.stringify([1, 1.15, 1.5, 2, 2.5, 3]))
check('line options prepend custom', lineOptionsFor(1.75)[0].value === '1.75' && lineOptionsFor(1.75).length === 7)
check('line options no dup', lineOptionsFor(1.5).filter((o) => o.value === '1.5').length === 1)

// ── 2. Editor round-trip ────────────────────────────────────────────────────
console.log('── 2. parse: directive → attrs ──')
const D = "<!-- p {align:center;font:\"Times New Roman\";size:12;line:1.5;before:6;after:8;ml:10;mr:0} -->"
const ed1 = makeEditor(D + '\nStyled text.\n\nplain tail')
const doc1 = ed1.state.doc
check('doc has 2 blocks (directive+para merge)', doc1.childCount === 2, String(doc1.childCount))
const p1 = doc1.child(0)
check('first block is paragraph', p1.type.name === 'paragraph')
check('attr textAlign', p1.attrs.textAlign === 'center')
check('attr font', p1.attrs.font === 'Times New Roman')
check('attr fontSize', p1.attrs.fontSize === 12)
check('attr lineHeight', p1.attrs.lineHeight === 1.5)
check('attr spacingBefore', p1.attrs.spacingBefore === 6)
check('attr spacingAfter', p1.attrs.spacingAfter === 8)
check('attr indentLeft', p1.attrs.indentLeft === 10)
check('attr indentRight', p1.attrs.indentRight === 0)
check('text intact', p1.textContent === 'Styled text.')

const md1 = ed1.storage.markdown.getMarkdown()
check('serialize keeps directive', md1.startsWith(D + '\nStyled text.'), JSON.stringify(md1.slice(0, 80)))
check('plain tail no directive', !md1.includes('plain tail\n<!--'))
ed1.destroy()

console.log('── 2b. defaults & guards ──')
const ed2 = makeEditor('plain paragraph')
const md2 = ed2.storage.markdown.getMarkdown()
check('default para no directive', md2 === 'plain paragraph', JSON.stringify(md2))
check('default attrs all null', ed2.state.doc.child(0).attrs.fontSize === null && ed2.state.doc.child(0).attrs.textAlign === null)
ed2.destroy()

// Directive followed by a blank line → NOT consumed → literal comment text.
const ed3 = makeEditor('<!-- p {align:center} -->\n\nafter blank')
const p3 = ed3.state.doc.child(0)
check('guard blank: not styled', p3.attrs.textAlign === null)
check('guard blank: comment literal', p3.textContent.includes('<!-- p {align:center} -->'), JSON.stringify(p3.textContent))
check('guard blank: following para separate', ed3.state.doc.childCount === 2 && ed3.state.doc.child(1).textContent === 'after blank')
ed3.destroy()

// Directive followed by a heading → literal comment paragraph.
const ed4 = makeEditor('<!-- p {align:center} -->\n# Head')
const first4 = ed4.state.doc.child(0)
check('guard heading: not styled', first4.attrs.textAlign === null && first4.type.name === 'paragraph')
check('guard heading: heading parsed after', ed4.state.doc.child(1).type.name === 'heading')
ed4.destroy()

console.log('── 2c. empty-paragraph sentinel (ex-EmptyPreservingParagraph) ──')
const ed5 = makeEditor("before\n\n\u200b\n\nafter")
check("sentinel parses to own para", ed5.state.doc.childCount === 3 && ed5.state.doc.child(1).textContent === "\u200b")
const md5 = ed5.storage.markdown.getMarkdown()
check('sentinel round-trips', md5 === 'before\n\n\u200b\n\nafter', JSON.stringify(md5))
ed5.destroy()

console.log('── 2d. nesting & partial ──')
const ed6 = makeEditor('> <!-- p {align:right} -->\n> quoted styled\n\nnormal')
const quote = ed6.state.doc.child(0)
check('quote wrapper', quote.type.name === 'blockquote')
check('quote inner styled', quote.child(0).attrs.textAlign === 'right')
const md6 = ed6.storage.markdown.getMarkdown()
check('quote directive round-trip', /^> <!-- p \{align:right\} -->\n> quoted styled\n\nnormal/.test(md6), JSON.stringify(md6))
ed6.destroy()

const ed7 = makeEditor('<!-- p {size:14} -->\nonly size')
check('partial parse size', ed7.state.doc.child(0).attrs.fontSize === 14)
check('partial parse align null', ed7.state.doc.child(0).attrs.textAlign === null)
const md7 = ed7.storage.markdown.getMarkdown()
check('partial serialize', md7.startsWith('<!-- p {size:14} -->\nonly size'), JSON.stringify(md7))
ed7.destroy()

console.log('── 2e. inline markdown & html ──')
const ed8 = makeEditor('<!-- p {align:center} -->\n**bold** and tail')
const p8 = ed8.state.doc.child(0)
check('bold preserved', p8.textContent === 'bold and tail')
const html8 = ed8.getHTML()
// jsdom normalizes the style attribute via cssstyle ("text-align: center;")
// — real browsers keep the raw string; allow either form here.
check('html has text-align', /<p style="text-align:\s?center;?"/.test(html8), html8.slice(0, 160))
check('html has no leaked attrs', !html8.includes('textalign='), html8.slice(0, 160))
const md8 = ed8.storage.markdown.getMarkdown()
check('inline md round-trip', md8.startsWith('<!-- p {align:center} -->\n**bold**'), JSON.stringify(md8))
ed8.destroy()

console.log('── 2f. multi-paragraph isolation ──')
const ed9 = makeEditor('<!-- p {align:center} -->\nA one\n\nA two')
check('only first styled', ed9.state.doc.child(0).attrs.textAlign === 'center' && ed9.state.doc.child(1).attrs.textAlign === null)
ed9.destroy()

console.log('── 2g. heading directive (#1206) ──')
const ed10 = makeEditor('<!-- h {font:"Times New Roman"} -->\n# Head\n\nbody')
const h10 = ed10.state.doc.child(0)
check('h directive: first block is heading', h10.type.name === 'heading')
check('h directive: level 1', h10.attrs.level === 1)
check('h directive: font decoded', h10.attrs.font === 'Times New Roman')
check('h directive: text intact', h10.textContent === 'Head')
check('h directive: body plain after', ed10.state.doc.child(1).type.name === 'paragraph' && ed10.state.doc.child(1).attrs.font === null)
const md10 = ed10.storage.markdown.getMarkdown()
check('h directive round-trip', md10.startsWith('<!-- h {font:"Times New Roman"} -->\n# Head'), JSON.stringify(md10.slice(0, 60)))
const html10 = ed10.getHTML()
// jsdom (and every DOM serializer) escapes the `"` inside the style attribute
// value as &quot; — the font-family VALUE itself is quoted correctly.
check('h html has font-family', /^<h1 style="font-family:\s?&quot;Times New Roman&quot;;?"/.test(html10), html10.slice(0, 160))
check('h html no leaked attrs', !html10.includes('h1 data-pstyle') && !html10.includes('font='), html10.slice(0, 160))
ed10.destroy()

const ed11 = makeEditor('<!-- h {font:Arial} -->\n## Sub **bold**')
const h11 = ed11.state.doc.child(0)
check('h2 font + bold intact', h11.attrs.font === 'Arial' && h11.textContent === 'Sub bold' && h11.childCount === 2)
const md11 = ed11.storage.markdown.getMarkdown()
check('h2 directive round-trip', md11.startsWith('<!-- h {font:Arial} -->\n## Sub **bold**'), JSON.stringify(md11.slice(0, 60)))
ed11.destroy()

// #1208: the FULL 8-property set on a heading — parse, html style, serialize.
const HD = '<!-- h {align:center;font:Georgia;size:20;line:1.5;before:4;after:8;ml:6;mr:2} -->'
const ed11b = makeEditor(HD + '\n# Full')
const h11b = ed11b.state.doc.child(0)
check('h full: type + align', h11b.type.name === 'heading' && h11b.attrs.textAlign === 'center')
check('h full: font/size/line', h11b.attrs.font === 'Georgia' && h11b.attrs.fontSize === 20 && h11b.attrs.lineHeight === 1.5)
check('h full: spacing/indent', h11b.attrs.spacingBefore === 4 && h11b.attrs.spacingAfter === 8 && h11b.attrs.indentLeft === 6 && h11b.attrs.indentRight === 2)
const html11b = ed11b.getHTML()
check('h full: html text-align', /<h1 style="text-align:\s?center;/.test(html11b), html11b.slice(0, 200))
check('h full: html font-size', /font-size:\s?20pt/.test(html11b), html11b.slice(0, 200))
// spacingBefore/After → PADDING; indentLeft → MARGIN (unchanged). jsdom's
// cssstyle re-serializes longhands; only assert the values survive (#1244).
check('h full: html padding (spacing) + margin (indent)', /padding[^;"]*4pt/.test(html11b) && /margin[^;"]*6pt/.test(html11b), html11b.slice(0, 200))
check('h full: no leaked attrs', !html11b.includes('textalign=') && !html11b.includes('fontsize='))
const md11b = ed11b.storage.markdown.getMarkdown()
check('h full: directive round-trip', md11b.startsWith(HD + '\n# Full'), JSON.stringify(md11b.slice(0, 100)))
ed11b.destroy()

// Kind mismatch: `h` before a paragraph, `p` before a heading — both degrade
// to literal comment text (the comment is never silently consumed).
const ed12 = makeEditor('<!-- h {font:Arial} -->\nplain para')
const p12 = ed12.state.doc.child(0)
check('h guard: para not styled', p12.type.name === 'paragraph' && p12.attrs.font === null)
check('h guard: comment literal', p12.textContent.includes('<!-- h {font:Arial} -->'), JSON.stringify(p12.textContent))
ed12.destroy()

const ed13 = makeEditor('<!-- p {align:center} -->\n# Head')
const first13 = ed13.state.doc.child(0)
check('p guard: heading not styled', first13.attrs.textAlign === null && first13.type.name === 'paragraph' && ed13.state.doc.child(1).type.name === 'heading')
ed13.destroy()

// Plain heading (no directive) round-trips without a directive line.
const ed14 = makeEditor('# Plain')
check('plain heading no directive', ed14.storage.markdown.getMarkdown() === '# Plain', JSON.stringify(ed14.storage.markdown.getMarkdown()))
ed14.destroy()

console.log('── 3. host: inspect().para + setParagraphProp ──')
const mkHost = (md) => {
  const ed = makeEditor(md)
  return { ed, host: createTiptapHost(ed, { ask: async () => null, t: (k) => k, onPageBreak: () => {} }) }
}
const { ed: edH, host } = mkHost('plain one\n\nplain two')
// Caret into the FIRST paragraph (resolve(1) is just inside it).
edH.view.dispatch(edH.state.tr.setSelection(TextSelection.near(edH.state.doc.resolve(1))))
let info = host.inspect()
check('para present & editable', !!info.para && info.para.editable === true)
check('defaults all null', info.para.textAlign === null && info.para.fontSize === null && info.para.indentLeft === null)
{
  const e = effectivePara(info.para)
  check('effectivePara defaults', e.font === 'Segoe UI' && e.fontSize === 11 && e.align === '' && e.lineHeight === 1 && e.before === 0 && e.after === 7.3 && e.ml === 0 && e.mr === 0, JSON.stringify(e))
}

host.setParagraphProp('textAlign', 'center')
info = host.inspect()
check('align set', info.para.textAlign === 'center')
check('md has directive after set', edH.storage.markdown.getMarkdown().startsWith('<!-- p {align:center} -->'))

host.setParagraphProp('fontSize', 999)
check('fontSize clamped to 200', host.inspect().para.fontSize === 200)
host.setParagraphProp('fontSize', null)
check('fontSize cleared', host.inspect().para.fontSize === null)
host.setParagraphProp('lineHeight', 0.1)
check('lineHeight clamped to 0.5', host.inspect().para.lineHeight === 0.5)
host.setParagraphProp('font', '  Arial  ')
check('font trimmed', host.inspect().para.font === 'Arial')
host.setParagraphProp('font', '')
check('font cleared', host.inspect().para.font === null)
host.setParagraphProp('indentLeft', -999)
check('indent clamped to -720', host.inspect().para.indentLeft === -720)
edH.destroy()

// Heading: caret inside a heading → para absent; heading info exposes the
// FULL styleable set (#1208).
const { ed: edH2, host: host2 } = mkHost('# Head')
edH2.view.dispatch(edH2.state.tr.setSelection(TextSelection.near(edH2.state.doc.resolve(1))))
info = host2.inspect()
check('heading: para absent', info.para === undefined)
check('heading: info present & editable', !!info.heading && info.heading.editable === true && info.heading.level === 1)
check('heading: defaults all null', info.heading.font === null && info.heading.fontSize === null && info.heading.textAlign === null && info.heading.indentLeft === null)
host2.setParagraphProp('font', 'Arial')
host2.setParagraphProp('fontSize', 999)
info = host2.inspect()
check('heading: font set', info.heading.font === 'Arial')
check('heading: fontSize clamped to 200', info.heading.fontSize === 200)
check('heading: md has h directive', edH2.storage.markdown.getMarkdown().startsWith('<!-- h {font:Arial;size:200} -->'), JSON.stringify(edH2.storage.markdown.getMarkdown()))
host2.setParagraphProp('textAlign', 'center')
host2.setParagraphProp('lineHeight', 0.1)
host2.setParagraphProp('spacingAfter', 12)
info = host2.inspect()
check('heading: align/line/after set', info.heading.textAlign === 'center' && info.heading.lineHeight === 0.5 && info.heading.spacingAfter === 12)
check('heading: serialize keeps all keys', edH2.storage.markdown.getMarkdown().includes('<!-- h {align:center;font:Arial;size:200;line:0.5;after:12} -->'), JSON.stringify(edH2.storage.markdown.getMarkdown()))
// Span across heading + paragraph: both get the property (#1208).
const { ed: edH2b, host: host2b } = mkHost('# Head\n\npara two')
edH2b.view.dispatch(
  edH2b.state.tr.setSelection(TextSelection.create(edH2b.state.doc, 1, edH2b.state.doc.content.size - 1)),
)
host2b.setParagraphProp('indentLeft', 10)
const hIndent = []
edH2b.state.doc.forEach((n) => hIndent.push(n.attrs.indentLeft))
check('heading span: heading + para both indented', hIndent.join(',') === '10,10', JSON.stringify(hIndent))
edH2b.destroy()
host2.setParagraphProp('font', '')
check('heading: font cleared', host2.inspect().heading.font === null)
edH2.destroy()

// effectiveHeading: dialect defaults are the HeadingN metrics (#1208).
{
  const e = effectiveHeading({ editable: true, level: 1, textAlign: null, font: null, fontSize: null, lineHeight: null, spacingBefore: null, spacingAfter: null, indentLeft: null, indentRight: null })
  check('effectiveHeading h1 defaults', e.fontSize === 21 && e.lineHeight === 1 && e.before === 23.1 && e.after === 10.5 && e.ml === 0 && e.align === '', JSON.stringify(e))
  const e6 = effectiveHeading({ editable: true, level: 6, textAlign: null, font: null, fontSize: null, lineHeight: null, spacingBefore: null, spacingAfter: null, indentLeft: null, indentRight: null })
  check('effectiveHeading h6 defaults', e6.fontSize === 10 && e6.before === 11.6 && e6.after === 5.3, JSON.stringify(e6))
}

// Selection spanning several paragraphs → every touched paragraph updated.
const { ed: edH3, host: host3 } = mkHost('one\n\ntwo\n\nthree')
edH3.view.dispatch(
  edH3.state.tr.setSelection(TextSelection.create(edH3.state.doc, 1, edH3.state.doc.content.size - 1)),
)
host3.setParagraphProp('spacingAfter', 12)
const afters = []
edH3.state.doc.forEach((n) => afters.push(n.attrs.spacingAfter))
check('span applies to all 3', afters.join(',') === '12,12,12', JSON.stringify(afters))
check('span serialize', edH3.storage.markdown.getMarkdown().includes('<!-- p {after:12} -->'))
edH3.destroy()

// ── 4. source-mode directive hiding (#1207) ─────────────────────────────────
console.log('── 4. source-mode directive hiding ──')
check('line matcher: p', isStyleDirectiveLine('<!-- p {align:center} -->'))
check('line matcher: h', isStyleDirectiveLine('<!-- h {font:Arial} -->'))
check('line matcher: quoted font', isStyleDirectiveLine('<!-- h {font:"Times New Roman"} -->'))
check('line matcher: blockquote prefix', isStyleDirectiveLine('> <!-- p {align:right} -->'))
check('line matcher: leading spaces', isStyleDirectiveLine('  <!-- p {size:14} -->'))
check('line matcher: incomplete → no', !isStyleDirectiveLine('<!-- p {align:center}'))
check('line matcher: prose → no', !isStyleDirectiveLine('plain text'))
check('line matcher: other comment → no', !isStyleDirectiveLine('<!-- TODO -->'))

// Real CM view in jsdom: directive lines collapse, prose stays, the line the
// selection touches is revealed (so it can be edited), moving away re-hides.
const CM_MD = '<!-- h {font:Arial} -->\n# Head\n\nbody text\n\n<!-- p {align:center} -->\nstyled para'
const cmEl = win.document.createElement('div')
win.document.body.appendChild(cmEl)
const cmv = new CmEditorView({
  state: CmEditorState.create({ doc: CM_MD, extensions: [hideStyleDirectives()] }),
  parent: cmEl,
})
const cmText = () => cmv.dom.textContent
// The default selection (anchor 0) sits ON the first directive line, which is
// revealed by design — move the caret away before asserting the hidden state.
cmv.dispatch({ selection: { anchor: CM_MD.length } })
check('cm: both directives hidden', !cmText().includes('<!-- h {font:Arial} -->') && !cmText().includes('<!-- p {align:center} -->'), JSON.stringify(cmText().slice(0, 120)))
check('cm: prose visible', cmText().includes('# Head') && cmText().includes('body text') && cmText().includes('styled para'))
// Caret onto the heading directive line → revealed for editing.
cmv.dispatch({ selection: { anchor: 0 } })
check('cm: selection reveals the line', cmText().includes('<!-- h {font:Arial} -->'), JSON.stringify(cmText().slice(0, 120)))
check('cm: other directive stays hidden', !cmText().includes('<!-- p {align:center} -->'))
// Caret away → hidden again.
cmv.dispatch({ selection: { anchor: CM_MD.length } })
check('cm: hidden again after moving away', !cmText().includes('<!-- h {font:Arial} -->'))
// Doc text itself is untouched by the decorations.
check('cm: doc bytes intact', cmv.state.doc.toString() === CM_MD)
// Pure decoration-set spot check: 2 hidden ranges when selection is at the end.
const decoCount = (() => {
  let n = 0
  styleDirectiveDecorations(cmv.state).between(0, cmv.state.doc.length, () => { n++ })
  return n
})()
check('cm: pure decorations = 2', decoCount === 2, String(decoCount))
cmv.destroy()

// ── summary ─────────────────────────────────────────────────────────────────
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)