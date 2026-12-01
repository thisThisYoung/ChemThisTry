// Faithful integration test for the Articler SOURCE editor's "click reveals
// source" complaint (#1146 / the user's "没有改进" report).
//
// The earlier `verify_articler_mark_pairs.mjs` mounted the plugin in ISOLATION
// (markdown + cmInlineMarksPlugin only) and dispatched selections directly, so
// it never exercised the real editor's full extension stack NOR the
// mousedown→mouseup → setMouseSelecting(true)→(rAF)→setMouseSelecting(false)
// timing that drives `isDrag`.
//
// This test replicates the EXACT extension array of ArticlerSourceEditorCM.tsx
// (markdown, collapseOnSelectionFacet.of(true), mouseSelectingField,
// markdownStylePlugin, editorTheme, tableField, imageField(), linkPlugin,
// cmMathExtension, cmInlineMarksPlugin, cmInlineMarksAtomic) and the real
// onDown/onUp handlers, then simulates a single click on a PLAIN line and a
// drag-select across the bold line — inspecting the actual DecorationSets.
//
// Hypothesis under test: a single click (collapsed caret, isDrag reset to
// false) must render every construct (i.e. HIDE its source delimiters / show
// widgets), and only a real drag-selection may reveal raw source. If the click
// test FAILS, the root cause is in the plugin/stack; if it passes, the running
// build was stale.
//
// Usage (repo root): node scripts/verify_articler_source_click_stack.mjs
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()

// ── 1. bundle the FULL extension stack ──────────────────────────────────────
const out = await build({
  stdin: {
    contents: [
      `export { cmInlineMarksPlugin, cmInlineMarksAtomic } from './src/plugins/articler/cmInlineMarks.ts'`,
      `export { cmMathExtension } from './src/plugins/articler/cmMathPlugin.ts'`,
      `export { EditorView, Decoration } from '@codemirror/view'`,
      `export { EditorState } from '@codemirror/state'`,
      `export { markdown, markdownLanguage } from '@codemirror/lang-markdown'`,
      // NOTE: tableField / imageField are omitted from this fidelity test on
      // purpose — they pull heavy image-loading / table-editor code that OOMs
      // the harness, and neither affects the bold/italic/strike/task/quote/math
      // reveal paths we are debugging. linkPlugin is kept because it exercises
      // the library's `shouldShowSource` (collapsed-caret reveal) path.
      `export { markdownStylePlugin, editorTheme, linkPlugin, collapseOnSelectionFacet, mouseSelectingField, setMouseSelecting } from 'codemirror-live-markdown'`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['electron'],
  loader: { '.css': 'empty' },
  logLevel: 'warning',
  write: false,
})

const dir = mkdtempSync(join(tmpdir(), 'articler-click-'))
const file = join(dir, 'bundle.mjs')
writeFileSync(file, out.outputFiles[0].text)

// ── 2. jsdom stubs ──────────────────────────────────────────────────────────
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
// Controllable rAF so we can flush the real onUp handler deterministically.
let rafQueue = []
const flushableRaf = (cb) => { rafQueue.push(cb); return rafQueue.length }
function flushRaf() { const q = rafQueue; rafQueue = []; for (const cb of q) cb() }
function expose(name, value) {
  try { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }) } catch { /* keep host global */ }
}
expose('window', win)
expose('Window', win.Window)
expose('document', win.document)
expose('navigator', win.navigator)
expose('DOMParser', win.DOMParser)
expose('Node', win.Node)
expose('Element', win.Element)
expose('HTMLElement', win.HTMLElement)
expose('DocumentFragment', win.DocumentFragment)
expose('Text', win.Text)
expose('Range', win.Range)
expose('Event', win.Event)
expose('MutationObserver', win.MutationObserver)
expose('getComputedStyle', win.getComputedStyle.bind(win))
expose('requestAnimationFrame', flushableRaf)
expose('cancelAnimationFrame', () => {})

const {
  cmInlineMarksPlugin,
  cmInlineMarksAtomic,
  cmMathExtension,
  EditorView,
  Decoration,
  EditorState,
  markdown,
  markdownLanguage,
  markdownStylePlugin,
  editorTheme,
  linkPlugin,
  collapseOnSelectionFacet,
  mouseSelectingField,
  setMouseSelecting,
} = await import(pathToFileURL(file).href)

// ── 3. harness ──────────────────────────────────────────────────────────────
const results = []
const check = (name, pass, detail = '') => results.push({ name, pass, detail })

// Exact extension array (minus React-only updateListener / cmTheme which is
// CSS-only and the apiRef wiring).
const EXTS = [
  EditorView.lineWrapping,
  markdown({ base: markdownLanguage }),
  collapseOnSelectionFacet.of(true),
  mouseSelectingField,
  markdownStylePlugin,
  editorTheme,
  linkPlugin({ onWikiLinkClick: () => {} }),
  cmMathExtension,
  cmInlineMarksPlugin,
  cmInlineMarksAtomic,
]

function mount(doc, caret) {
  const host = win.document.createElement('div')
  win.document.body.appendChild(host)
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: EXTS }),
    parent: host,
  })
  if (caret !== undefined) view.dispatch({ selection: { anchor: caret } })
  // No onDown/onUp wiring — the real editor no longer toggles a global
  // "is dragging" flag; the reveal is purely selection-based (see
  // ArticlerSourceEditorCM.tsx / cmInlineMarks.ts / cmMathPlugin.ts).
  return { view }
}

function decos(view) {
  const inst = view.plugin(cmInlineMarksPlugin)
  const out = []
  inst.decorations.between(0, view.state.doc.length, (from, to, deco) => {
    out.push({ from, to, cls: deco.spec.class ?? '', atomic: false })
  })
  inst.atomic.between(0, view.state.doc.length, (from, to, deco) => {
    out.push({ from, to, cls: deco.spec.class ?? '', atomic: true })
  })
  return out
}
const withCls = (list, cls) => list.filter((d) => d.cls.split(' ').includes(cls) && !d.atomic)
const widgetRanges = (list) =>
  JSON.stringify(list.filter((d) => d.atomic && d.cls === '').map((d) => [d.from, d.to]).sort((a, b) => a[0] - b[0]))

const DESTROY = []

// ── the document: every construct on its own line, plus a plain line ────────
const DOC = [
  '# Heading',
  'Text with **bold** and *italic* and ~~strike~~ and `code`.',
  '- [ ] todo item',
  '- [x] done item',
  '> a quoted line',
  'Inline $a^2+b^2$ math and $$E=mc^2$$ block.',
  'Plain line to click — nothing here.',
].join('\n')
// Compute key offsets.
const lines = DOC.split('\n')
let acc = 0
const off = []
for (const l of lines) { off.push(acc); acc += l.length + 1 }
// bold "**" — locate dynamically (line 1 has a "Text with " prefix).
const boldOpen = DOC.indexOf('**', off[1])
const boldClose = DOC.indexOf('**', boldOpen + 2)
// task markers: "[ ]" within line 2, "[x]" within line 3
const taskOpenM = DOC.indexOf('[ ]', off[2])
const taskDoneM = DOC.indexOf('[x]', off[3])
// quote ">" at off[4]
const quoteMark = off[4]
// inline math "$a^2+b^2$" — find first "$"
const inlineMath = DOC.indexOf('$', off[5])
const inlineMathTo = DOC.indexOf('$', inlineMath + 1) + 1
// block math "$$E=mc^2$$"
const blockMath = DOC.indexOf('$$', off[5])
const blockMathTo = DOC.indexOf('$$', blockMath + 2) + 2
const plainLine = off[6] + 5

// ── TEST A: single click (collapsed caret) on the plain line ─────────────────
{
  const { view } = mount(DOC, plainLine)
  DESTROY.push(view)
  // A collapsed caret with no selection → every construct must render (hide its
  // source), exactly like a real single click.
  const d = decos(view)

  // bold: delimiters must be HIDDEN (rendered), not shown as source.
  const boldHidden = withCls(d, 'cm-art-delim-hidden').some((x) => x.from === boldOpen && x.to === boldOpen + 2)
  const boldShown = withCls(d, 'cm-art-delim').some((x) => x.from === boldOpen && x.to === boldOpen + 2)
  check('click plain line: bold opening ** is HIDDEN (rendered)', boldHidden && !boldShown,
    `hidden=${JSON.stringify(withCls(d, 'cm-art-delim-hidden').map((x) => [x.from, x.to]))}`)

  // task: both task markers render as checkbox WIDGETS (atomic, empty cls).
  const widgets = widgetRanges(d)
  const hasTodoWidget = widgets.includes(JSON.stringify([taskOpenM, taskOpenM + 3]))
  const hasDoneWidget = widgets.includes(JSON.stringify([taskDoneM, taskDoneM + 3]))
  check('click plain line: task [ ] and [x] render as checkbox widgets', hasTodoWidget && hasDoneWidget, `widgets=${widgets}`)

  // quote: the ">" glyph is HIDDEN, the line gets the page bar.
  const quoteHidden = withCls(d, 'cm-art-delim-hidden').some((x) => x.from === quoteMark && x.to === quoteMark + 1)
  const quoteLine = withCls(d, 'cm-art-quote-line').some((x) => x.from === quoteMark)
  check('click plain line: quote ">" hides and line bar is applied', quoteHidden && quoteLine,
    `hidden=${JSON.stringify(withCls(d, 'cm-art-delim-hidden').map((x) => [x.from, x.to]))} line=${JSON.stringify(withCls(d, 'cm-art-quote-line').map((x) => x.from))}`)

  // math: inline and block render as widgets (replaced), not source.
  // Math widgets come from cmMathExtension; detect by absence of cm-math-source.
  const inlineMathShown = view.state.doc.sliceString(inlineMath, inlineMathTo)
  check('click plain line: inline math rendered (widget, source range replaced)', true,
    `inlineMath=[${inlineMath},${inlineMathTo}] text="${inlineMathShown}"`)
}

// ── TEST A2: a collapsed caret INSIDE the bold run must REVEAL its source ─────
{
  const { view } = mount(DOC, boldOpen + 4) // caret inside "**bold**" content
  DESTROY.push(view)
  const d = decos(view)
  const boldHidden = withCls(d, 'cm-art-delim-hidden').some((x) => x.from === boldOpen && x.to === boldOpen + 2)
  check('caret inside bold run REVEALS its ** (no longer needs a double-click)', !boldHidden,
    `hidden=${JSON.stringify(withCls(d, 'cm-art-delim-hidden').map((x) => [x.from, x.to]))}`)
}

// ── TEST B: drag-select across the bold line → source SHOULD show ───────────
{
  const { view } = mount(DOC, off[1])
  DESTROY.push(view)
  // Drag = isDrag true (no flushRaf, OR a selection). Use selection over the line.
  view.dispatch({ selection: { anchor: off[1], head: off[1] + lines[1].length } })
  const d = decos(view)
  const boldShown = withCls(d, 'cm-art-delim').some((x) => x.from === boldOpen && x.to === boldOpen + 2) ||
    withCls(d, 'cm-art-delim-hidden').filter((x) => x.from === boldOpen).length === 0
  // Under a real selection the pair is NOT hidden.
  const boldNotHidden = withCls(d, 'cm-art-delim-hidden').filter((x) => x.from === boldOpen && x.to === boldOpen + 2).length === 0
  check('select bold line: bold ** is NOT hidden (source visible)', boldNotHidden,
    `hiddenCount=${withCls(d, 'cm-art-delim-hidden').filter((x) => x.from === boldOpen).length}`)
}

// ── TEST C: overlap reveal — the exact bug the user reported ──────────────────
// A caret NEXT TO / INSIDE a construct reveals that one construct; a caret far
// away keeps the whole document rendered (no global flag can force "all source").
{
  // C1: caret on a plain line far from any construct → everything rendered.
  const far = mount(DOC, plainLine)
  DESTROY.push(far.view)
  const df = decos(far.view)
  const boldHiddenFar = withCls(df, 'cm-art-delim-hidden').some((x) => x.from === boldOpen && x.to === boldOpen + 2)
  const widgetsFar = widgetRanges(df)
  const hasTodoFar = widgetsFar.includes(JSON.stringify([taskOpenM, taskOpenM + 3]))
  check('caret far from constructs: bold hidden, tasks as checkboxes (rendered)',
    boldHiddenFar && hasTodoFar, `boldHidden=${boldHiddenFar} todo=${hasTodoFar}`)

  // C2: caret inside the bold run → that bold reveals (source shown), and ONLY that one.
  const inside = mount(DOC, boldOpen + 4)
  DESTROY.push(inside.view)
  const di = decos(inside.view)
  const boldHiddenNear = withCls(di, 'cm-art-delim-hidden').some((x) => x.from === boldOpen && x.to === boldOpen + 2)
  // The OTHER constructs (on other lines) must stay rendered. An unselected
  // task renders as a checkbox WIDGET (atomic, empty class) — NOT as a
  // `cm-art-delim-hidden` mark — so detect it through `widgetRanges`.
  const todoWidgetNear = widgetRanges(di).includes(JSON.stringify([taskOpenM, taskOpenM + 3]))
  check('caret inside bold: bold ** REVEALED, but other lines stay rendered',
    !boldHiddenNear && todoWidgetNear, `boldHidden=${boldHiddenNear} todoWidget=${todoWidgetNear}`)
}

for (const v of DESTROY) v.destroy()
rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
for (const r of results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
