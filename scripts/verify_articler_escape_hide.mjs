// Part D integration test: markdown escape backslashes (`\#`, `\>`, `\*`, `1\.`)
// must hide their backslash on lines the caret is NOT editing (so the source
// reads `#`/`>`/`*` cleanly, matching the page view) and reveal the backslash
// (tinted `cm-art-delim`) when the caret overlaps it so it stays editable.
//
// Escapes are detected via the lezer `Escape` node, which only matches a real
// escape (`\` + an ASCII punctuation from the CommonMark `Escapable` set), so
// `\a` (literal backslash in prose) is left alone, and a `\#` inside a fenced
// code block is skipped (inCode guard).
//
// Mirrors the faithful stack-mount harness in
// verify_articler_source_click_stack.mjs (real extension array + jsdom +
// DecorationSet introspection).
//
// Usage (repo root): node scripts/verify_articler_escape_hide.mjs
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

const dir = mkdtempSync(join(tmpdir(), 'articler-escape-'))
const file = join(dir, 'bundle.mjs')
writeFileSync(file, out.outputFiles[0].text)

// ── 2. jsdom stubs ──────────────────────────────────────────────────────────
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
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
const hiddenAt = (list, from, to) =>
  list.some((d) => !d.atomic && d.cls.split(' ').includes('cm-art-delim-hidden') && d.from === from && d.to === to)
const delimAt = (list, from, to) =>
  list.some((d) => !d.atomic && d.cls.split(' ').includes('cm-art-delim') && d.from === from && d.to === to)

const DESTROY = []

// ── the document ────────────────────────────────────────────────────────────
const DOC = [
  '\\# 一级标题',          // line 0  — escaped heading
  '\\> 引用文字',          // line 1  — escaped blockquote
  '\\**粗体\\**',           // line 2  — escaped bold: `\*` + `*` (two real backslashes)
  '1\\. 有序',             // line 3  — escaped ordered list
  '\\a 字面反斜杠',         // line 4  — literal backslash + letter (no Escape node)
  '```',                   // line 5  — code fence open
  '代码块里的 \\# 不隐藏',  // line 6  — `\#` inside code (must NOT hide)
  '```',                   // line 7  — code fence close
].join('\n')

const lines = DOC.split('\n')
let acc = 0
const off = []
for (const l of lines) { off.push(acc); acc += l.length + 1 }

// Backslash positions (Escape node: backslash at node.from, char at node.from+1).
const bsHash = off[0]        // `\# 一级标题`  → `\` at off[0]
const bsQuote = off[1]       // `\> 引用文字`  → `\` at off[1]
const bsBold1 = off[2]       // `\*\*粗体\*\*`  → first `\` at off[2]
const bsBold2 = off[2] + 5   // second `\` at off[2]+5
const bsOrd = off[3] + 1     // `1\. 有序`      → `\` after "1"
const bsLiteral = off[4]     // `\a 字面反斜杠` → `\` at off[4] (NO Escape node)
const bsCode = off[6] + lines[6].indexOf('\\') // `\#` inside fenced code

// ── TEST 1: caret far from every escape → all backslashes HIDDEN, none shown ─
{
  // Caret in the middle of the `\a 字面反斜杠` line, not touching its backslash.
  const { view } = mount(DOC, bsLiteral + 3)
  DESTROY.push(view)
  const d = decos(view)

  check('far: \\# backslash is HIDDEN', hiddenAt(d, bsHash, bsHash + 1),
    `hidden=${JSON.stringify(d.filter((x) => x.cls.includes('hidden')).map((x) => [x.from, x.to]))}`)
  check('far: \\# backslash is NOT shown as delim', !delimAt(d, bsHash, bsHash + 1))

  check('far: \\> backslash is HIDDEN', hiddenAt(d, bsQuote, bsQuote + 1))
  check('far: \\> backslash is NOT shown as delim', !delimAt(d, bsQuote, bsQuote + 1))

  check('far: \\*\\* first backslash is HIDDEN', hiddenAt(d, bsBold1, bsBold1 + 1))
  check('far: \\*\\* second backslash is HIDDEN', hiddenAt(d, bsBold2, bsBold2 + 1))
  check('far: \\*\\* backslashes are NOT shown as delim',
    !delimAt(d, bsBold1, bsBold1 + 1) && !delimAt(d, bsBold2, bsBold2 + 1))

  check('far: 1\\. backslash is HIDDEN', hiddenAt(d, bsOrd, bsOrd + 1))
  check('far: 1\\. backslash is NOT shown as delim', !delimAt(d, bsOrd, bsOrd + 1))

  // `\a` is literal prose: no Escape node → nothing hidden there.
  check('far: \\a literal backslash is NOT hidden', !hiddenAt(d, bsLiteral, bsLiteral + 1))

  // `\#` inside code: skipped (inCode guard) → nothing hidden there.
  check('far: \\# inside code fence is NOT hidden', !hiddenAt(d, bsCode, bsCode + 1))
}

// ── TEST 2: caret overlapping the `\#` backslash → it REVEALS (delim, editable) ─
{
  const { view } = mount(DOC, bsHash) // collapsed caret at the backslash start
  DESTROY.push(view)
  const d = decos(view)

  check('overlap: \\# backslash REVEALS as delim (editable)', delimAt(d, bsHash, bsHash + 1),
    `delim=${JSON.stringify(d.filter((x) => x.cls.includes('cm-art-delim')).map((x) => [x.from, x.to]))}`)
  check('overlap: \\# backslash is NOT hidden', !hiddenAt(d, bsHash, bsHash + 1))

  // Other escapes (far from the caret) stay HIDDEN.
  check('overlap: distant \\> backslash stays HIDDEN', hiddenAt(d, bsQuote, bsQuote + 1))
  check('overlap: distant 1\\. backslash stays HIDDEN', hiddenAt(d, bsOrd, bsOrd + 1))
  check('overlap: distant \\*\\* backslashes stay HIDDEN',
    hiddenAt(d, bsBold1, bsBold1 + 1) && hiddenAt(d, bsBold2, bsBold2 + 1))
}

for (const v of DESTROY) v.destroy()
rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
for (const r of results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
