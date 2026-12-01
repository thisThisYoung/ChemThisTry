// Verification for the Articler source-mode mark display rules (#1146 rework
// + the selection-based reveal decision):
//
//   Reveal rule — raw source shows when the selection OVERLAPS the construct,
//   INCLUDING a collapsed caret sitting inside or flush against it (standard
//   live-preview: click into `**bold**` and its `**` become editable). A caret
//   elsewhere in the document keeps the construct rendered. There is deliberately
//   NO global "is dragging" flag — a stuck flag forced the whole document to
//   show source (the earlier regression), and the reveal is now purely
//   selection-based. The ATX heading `#` is the exception: caret-line reveal
//   (Round C).
//
//   Part A — `<u>` / `<sup>` / `<sub>` / `==…==` / legacy `^…^` / `~…~`:
//     delimiters display:none unless the selection (incl. collapsed caret)
//     overlaps the run.
//   Part B — `**bold**` / `*italic*` / `~~strike~~` / `` `code` ``:
//     BOTH delimiters show while the selection overlaps the run (paired
//     display), BOTH hide otherwise — including for a collapsed caret inside
//     the run.
//   Part C — block markers render page-style unless the selection overlaps them
//     (unordered `-` → bullet widget, task `[ ]`/`[x]` → real checkbox
//     widgets, blockquote lines get the page bar, and the quote `>` plus the
//     task item's own `-` hide as format noise); when the selection overlaps
//     them the raw source shows.
//
// Method: mount a real CodeMirror 6 view (markdown language + the plugin) in
// jsdom and inspect the plugin's actual DecorationSet — no CSS guessing.
//
// Usage (repo root): node scripts/verify_articler_mark_pairs.mjs
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()

// ── 1. bundle the plugin + the raw CodeMirror pieces ───────────────────────
const out = await build({
  stdin: {
    contents: [
      `export { cmInlineMarksPlugin, cmInlineMarksAtomic } from './src/plugins/articler/cmInlineMarks.ts'`,
      `export { EditorView } from '@codemirror/view'`,
      `export { EditorState } from '@codemirror/state'`,
      `export { markdown, markdownLanguage } from '@codemirror/lang-markdown'`,
      `export { mouseSelectingField, setMouseSelecting } from 'codemirror-live-markdown'`,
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

const dir = mkdtempSync(join(tmpdir(), 'articler-pairs-'))
const file = join(dir, 'bundle.mjs')
writeFileSync(file, out.outputFiles[0].text)

// ── 2. jsdom stubs (same recipe as test_articler_source_theme) ─────────────
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
win.requestAnimationFrame = () => 0
win.cancelAnimationFrame = () => {}
function expose(name, value) {
  try {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  } catch {
    /* keep the host's own global */
  }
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
expose('requestAnimationFrame', () => 0)
expose('cancelAnimationFrame', () => {})

const { cmInlineMarksPlugin, cmInlineMarksAtomic, EditorView, EditorState, markdown, markdownLanguage, mouseSelectingField, setMouseSelecting } =
  await import(pathToFileURL(file).href)

// ── 3. harness ─────────────────────────────────────────────────────────────
const results = []
const check = (name, pass, detail = '') => results.push({ name, pass, detail })

const EXTS = [markdown({ base: markdownLanguage }), mouseSelectingField, cmInlineMarksPlugin, cmInlineMarksAtomic]

function mount(doc, caret, caretTo) {
  const host = win.document.createElement('div')
  win.document.body.appendChild(host)
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: EXTS }),
    parent: host,
  })
  if (caret !== undefined) {
    view.dispatch({ selection: { anchor: caret, head: caretTo ?? caret } })
  }
  return view
}

/** The plugin's decorations as {from, to, class, atomic} entries.
 *  decorations and atomic are collected separately — HIDDEN entries are
 *  deliberately present in BOTH sets, so merging them here would double-count. */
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
/** Order-insensitive: overlapping decorations (e.g. a blockquote line class +
 *  mark + hidden mark at the same offset) can land in different RangeSet
 *  layers, so `between()` visits them layer-by-layer, not strictly by from. */
const ranges = (list) =>
  JSON.stringify(list.map((d) => [d.from, d.to, d.cls]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((d) => [d[0], d[1]]))

const DESTROY = []
const mk = (doc, caret, caretTo) => {
  const v = mount(doc, caret, caretTo)
  DESTROY.push(v)
  return v
}

// ── Part B: markdown emphasis pairs ────────────────────────────────────────
{
  const doc = '**bold** rest'
  // "**bold**" is 0..8: 0..2 open, 2..6 content, 6..8 close, 8 space, 9.. "rest".
  // Overlap reveal (standard live-preview): a COLLAPSED caret inside or flush
  // against the run reveals its delimiters (editable); a caret elsewhere hides
  // them; a selection over the run also reveals.
  const inside = mk(doc, 4)
  check(
    'bold: collapsed caret INSIDE the run REVEALS both delimiters (source shown)',
    withCls(decos(inside), 'cm-art-delim-hidden').length === 0,
    `hidden=${ranges(withCls(decos(inside), 'cm-art-delim-hidden'))}`,
  )
  const spanning = mk(doc, 0, 9)
  check(
    'bold: a selection covering the run shows BOTH delimiters (nothing hidden)',
    withCls(decos(spanning), 'cm-art-delim-hidden').length === 0 && withCls(decos(spanning), 'cm-art-delim').length === 0,
    `hidden=${ranges(withCls(decos(spanning), 'cm-art-delim-hidden'))}`,
  )
  const outside = mk(doc, 11)
  const dOutside = decos(outside)
  const hid = withCls(dOutside, 'cm-art-delim-hidden')
  check(
    'bold: caret outside the run hides BOTH delimiters as a pair',
    ranges(hid) === '[[0,2],[6,8]]',
    `hidden=${ranges(hid)}`,
  )
  check(
    'bold: the hidden pair is also atomic',
    ranges(dOutside.filter((d) => d.atomic).map((d) => ({ ...d, cls: 'cm-art-delim-hidden' }))) === '[[0,2],[6,8]]',
    `atomic=${ranges(dOutside.filter((d) => d.atomic))}`,
  )
  const onOpen = mk(doc, 2)
  check(
    'bold: collapsed caret FLUSH against the opening delimiter REVEALS it',
    withCls(decos(onOpen), 'cm-art-delim-hidden').length === 0,
    `hidden=${ranges(withCls(decos(onOpen), 'cm-art-delim-hidden'))}`,
  )
  // A partial selection (just the word "bold") also reveals the pair.
  const partial = mk(doc, 3, 6)
  check(
    'bold: selection over the content alone reveals the pair',
    withCls(decos(partial), 'cm-art-delim-hidden').length === 0,
    '',
  )
}
{
  const doc = 'a *it* b'
  // "*it*" spans 2..6: 2..3 open, 3..5 content, 5..6 close.
  const outside = mk(doc, 8)
  const hid = withCls(decos(outside), 'cm-art-delim-hidden')
  check('italic: caret outside hides both single asterisks as a pair', ranges(hid) === '[[2,3],[5,6]]', `hidden=${ranges(hid)}`)
  const inside = mk(doc, 4)
  check('italic: collapsed caret inside REVEALS (source shown)', withCls(decos(inside), 'cm-art-delim-hidden').length === 0, '')
}
{
  const doc = 'x ~~s~~ y'
  // "~~s~~" spans 2..7: 2..4 open, 4..5 content, 5..7 close.
  const outside = mk(doc, 9)
  const hid = withCls(decos(outside), 'cm-art-delim-hidden')
  check('strike: caret outside hides both tildes as a pair', ranges(hid) === '[[2,4],[5,7]]', `hidden=${ranges(hid)}`)
  const inside = mk(doc, 4)
  check('strike: collapsed caret inside REVEALS both tildes', withCls(decos(inside), 'cm-art-delim-hidden').length === 0, '')
  const spanning = mk(doc, 2, 7)
  check('strike: selection over the run shows both tildes', withCls(decos(spanning), 'cm-art-delim-hidden').length === 0, '')
}
{
  const doc = 'x `c` y'
  // "`c`" spans 2..5: 2..3 open, 3..4 content, 4..5 close.
  const outside = mk(doc, 7)
  const hid = withCls(decos(outside), 'cm-art-delim-hidden')
  check('code: caret outside hides both backticks as a pair', ranges(hid) === '[[2,3],[4,5]]', `hidden=${ranges(hid)}`)
  const inside = mk(doc, 4)
  check('code: collapsed caret inside REVEALS', withCls(decos(inside), 'cm-art-delim-hidden').length === 0, '')
}
// ── Part A: HTML / highlight / legacy spellings ────────────────────────────
{
  const doc = '<u>u</u> tail'
  const inside = mk(doc, 4)
  check(
    'underline: collapsed caret inside REVEALS both tags',
    withCls(decos(inside), 'cm-art-delim-hidden').length === 0,
    `hidden=${ranges(withCls(decos(inside), 'cm-art-delim-hidden'))}`,
  )
  const spanning = mk(doc, 0, 8)
  check(
    'underline: selection over the run shows both tags dimmed',
    ranges(withCls(decos(spanning), 'cm-art-delim')) === '[[0,3],[4,8]]' && withCls(decos(spanning), 'cm-art-delim-hidden').length === 0,
    `delim=${ranges(withCls(decos(spanning), 'cm-art-delim'))}`,
  )
  const outside = mk(doc, 12)
  const dOut = decos(outside)
  check(
    'underline: caret outside hides both tags',
    ranges(withCls(dOut, 'cm-art-delim-hidden')) === '[[0,3],[4,8]]' && withCls(dOut, 'cm-art-delim').length === 0,
    `hidden=${ranges(withCls(dOut, 'cm-art-delim-hidden'))}`,
  )
}
{
  const doc = 'x ==hl== y'
  const inside = mk(doc, 5)
  check(
    'highlight: collapsed caret inside REVEALS the == pair',
    withCls(decos(inside), 'cm-art-delim-hidden').length === 0,
    `hidden=${ranges(withCls(decos(inside), 'cm-art-delim-hidden'))}`,
  )
  const spanning = mk(doc, 2, 8)
  check(
    'highlight: selection over the run shows the == pair dimmed',
    ranges(withCls(decos(spanning), 'cm-art-delim')) === '[[2,4],[6,8]]',
    `delim=${ranges(withCls(decos(spanning), 'cm-art-delim'))}`,
  )
  const outside = mk(doc, 10)
  check(
    'highlight: caret outside hides the == pair',
    ranges(withCls(decos(outside), 'cm-art-delim-hidden')) === '[[2,4],[6,8]]',
    `hidden=${ranges(withCls(decos(outside), 'cm-art-delim-hidden'))}`,
  )
}
{
  const doc = 'H^+^ and H~2~O'
  const outside = mk(doc, 14)
  const hid = withCls(decos(outside), 'cm-art-delim-hidden')
  // Legacy `^…^` (1..4: ^,+,^) and legacy `~…~` (9..12). The `~2~` inside H2O.
  check(
    'legacy ^…^ and ~…~ hide outside like the rest',
    ranges(hid) === '[[1,2],[3,4],[10,11],[12,13]]',
    `hidden=${ranges(hid)}`,
  )
}

// ── Part C: block markers — page-style everywhere, raw only under selection
{
  const doc = ['# H1', '', '## H2', '', 'body'].join('\n')
  // `#` marks live at 0..1 and 6..8. (Round-C contract: caret-line reveal.)
  const onHeading = mk(doc, 3) // caret on line 1 ("# H1")
  const d1 = decos(onHeading)
  check(
    'header # shows (dimmed) on the caret line (other lines hide)…',
    ranges(withCls(d1, 'cm-art-delim')) === '[[0,1]]' && ranges(withCls(d1, 'cm-art-delim-hidden')) === '[[6,8]]',
    `delim=${ranges(withCls(d1, 'cm-art-delim'))} hidden=${ranges(withCls(d1, 'cm-art-delim-hidden'))}`,
  )
  // A selection spanning both heading lines shows BOTH marks.
  const spanning = mk(doc, 0, 7)
  check(
    '…a selection spanning both heading lines shows both #',
    ranges(withCls(decos(spanning), 'cm-art-delim')) === '[[0,1],[6,8]]',
    `delim=${ranges(withCls(decos(spanning), 'cm-art-delim'))}`,
  )
  const onBody = mk(doc, 16) // caret on the last line
  const d2 = decos(onBody)
  check(
    '…and hides on every other line (atomic)',
    ranges(withCls(d2, 'cm-art-delim-hidden')) === '[[0,1],[6,8]]' && withCls(d2, 'cm-art-delim').length === 0,
    `hidden=${ranges(withCls(d2, 'cm-art-delim-hidden'))}`,
  )
}
{
  const doc = ['- item', '1. num', '> quote', '- [x] done', '- [ ] open'].join('\n')
  // Offsets: "- item" 0..6, "1. num" 7..13, "> quote" 14..21,
  // "- [x] done" 22..32 (TaskMarker `[x]` 24..27), "- [ ] open" 33..43
  // (TaskMarker `[ ]` 35..38).
  // Block-level live preview: a COLLAPSED caret reveals the markers of the line
  // it sits on; every OTHER line renders page-style (bullets / number widgets /
  // checkboxes / quote bar), and format noise hides.
  const far = mk(doc, doc.length - 1) // collapsed caret on the LAST line
  const d = decos(far)
  const list = withCls(d, 'cm-art-listmark')
  const quote = withCls(d, 'cm-art-quotemark')
  const quoteText = withCls(d, 'cm-art-quote')
  const quoteLine = withCls(d, 'cm-art-quote-line')
  const tasks = withCls(d, 'cm-art-taskmark')
  const widgets = d.filter((x) => x.atomic && x.cls === '')
  check(
    'collapsed caret on a list line: THAT line reveals `- ` source; other lines render page-style',
    ranges(list) === '[[33,34]]' && ranges(widgets) === '[[0,1],[7,9],[24,27]]',
    `list=${ranges(list)} widgets=${ranges(widgets)}`,
  )
  check(
    'quote body + page-style line bar decorated; the `>` glyph itself is hidden',
    quote.length === 0 && quoteText.length === 1 && quoteLine.length === 1 && quoteLine[0].from === 14,
    `quote=${ranges(quote)} text=${ranges(quoteText)} line=${ranges(quoteLine)}`,
  )
  check(
    'collapsed caret: quote `>` and the done-task dash hide as format noise; the active open-task dash is raw',
    ranges(withCls(d, 'cm-art-delim-hidden')) === '[[14,15],[22,23]]',
    `hidden=${ranges(withCls(d, 'cm-art-delim-hidden'))}`,
  )
  check(
    'collapsed caret: the active open task shows raw `[ ]`; bullet + ordered number + done checkbox render widgets',
    tasks.length === 1 && tasks.some((x) => x.from === 35 && x.cls.includes('open')) &&
      widgets.filter((x) => x.from === 0 && x.to === 1).length === 1 &&
      widgets.filter((x) => x.from === 7 && x.to === 9).length === 1 &&
      widgets.filter((x) => x.from === 24 && x.to === 27).length === 1,
    `tasks=${ranges(tasks)} widgets=${ranges(widgets)}`,
  )

  // A real selection over the "- [x] done" line reveals its raw markers.
  const selectedLine = mk(doc, 22, 32)
  const ds = decos(selectedLine)
  check(
    'selection over the done-task line reveals raw `- [x]`',
    ranges(withCls(ds, 'cm-art-listmark')).includes('[22,23]') &&
      withCls(ds, 'cm-art-taskmark').some((x) => x.from === 24 && x.cls.includes('done')),
    `list=${ranges(withCls(ds, 'cm-art-listmark'))} tasks=${ranges(withCls(ds, 'cm-art-taskmark'))}`,
  )

  // A full-document selection (what a drag-to-select-all produces) reveals the
  // raw source everywhere. NOTE: the old "isDrag" flag was removed — the reveal
  // is now purely selection-driven, and a dragged selection is itself
  // non-collapsed, so it covers the whole range.
  const drag = mk(doc, 5)
  drag.dispatch({ selection: { anchor: 0, head: doc.length } })
  const dd = decos(drag)
  const dragList = withCls(dd, 'cm-art-listmark')
  const dragQuote = withCls(dd, 'cm-art-quotemark')
  const dragTasks = withCls(dd, 'cm-art-taskmark')
  check(
    'a full-document selection reveals raw source everywhere',
    ranges(dragList) === '[[0,1],[7,9],[22,23],[33,34]]' && dragQuote.length === 1 && dragTasks.length === 2,
    `list=${ranges(dragList)} quote=${ranges(dragQuote)} tasks=${ranges(dragTasks)}`,
  )

  // Block-level live preview: a collapsed caret inside the done-task line reveals
  // that WHOLE line's raw markers (`- [x]`) — both the dash and the checkbox glyph
  // — because the reveal is per-LINE, not per-token. The OTHER task stays rendered
  // as a checkbox widget (not raw).
  const onTask = mk(doc, 25) // caret inside "- [x] done" (TaskMarker spans 24..27)
  const don = decos(onTask)
  const taskRawShown = withCls(don, 'cm-art-taskmark').some((x) => x.from === 24 && x.cls.includes('done'))
  const dashRawShown = withCls(don, 'cm-art-listmark').some((x) => x.from === 22 && x.to === 23)
  const otherTaskRaw = withCls(don, 'cm-art-taskmark').some((x) => x.from === 35)
  const otherWidget = don.filter((x) => x.atomic && x.cls === '').some((x) => x.from === 35 && x.to === 38)
  check(
    'collapsed caret inside a task line reveals THAT task raw (`- [x]`); the other task stays a checkbox',
    taskRawShown && dashRawShown && !otherTaskRaw && otherWidget,
    `taskRaw=${taskRawShown} dashRaw=${dashRawShown} otherRaw=${otherTaskRaw} otherWidget=${otherWidget}`,
  )
}

// Direct regression for the user's report: a collapsed caret in the BODY of a
// block line (not on the marker token at the line start) must still reveal that
// line's markers — block-level live preview, not per-token overlap.
{
  const doc = '- item text'
  const inBody = mk(doc, 5) // caret inside "item" — NOT on the `- ` token (0..1)
  const di = decos(inBody)
  check(
    'caret in list-item BODY reveals the `- ` marker (block-level live preview)',
    withCls(di, 'cm-art-listmark').some((x) => x.from === 0 && x.to === 1),
    `list=${ranges(withCls(di, 'cm-art-listmark'))}`,
  )
}
{
  const doc = '> quoted text'
  const inBody = mk(doc, 5)
  const di = decos(inBody)
  check(
    'caret in quote BODY reveals the `> ` marker (block-level live preview)',
    withCls(di, 'cm-art-quotemark').some((x) => x.from === 0 && x.to === 1),
    `quote=${ranges(withCls(di, 'cm-art-quotemark'))}`,
  )
}
{
  const doc = '- [ ] task text'
  const inBody = mk(doc, 10) // caret inside "task"
  const di = decos(inBody)
  check(
    'caret in task BODY reveals the raw `- [ ]` (block-level live preview)',
    withCls(di, 'cm-art-listmark').some((x) => x.from === 0 && x.to === 1) &&
      withCls(di, 'cm-art-taskmark').some((x) => x.from === 2 && x.to === 5 && x.cls.includes('open')),
    `list=${ranges(withCls(di, 'cm-art-listmark'))} tasks=${ranges(withCls(di, 'cm-art-taskmark'))}`,
  )
}
{
  const doc = '1. ordered text'
  const inBody = mk(doc, 6)
  const di = decos(inBody)
  check(
    'caret in ordered-item BODY reveals the raw `1. ` (block-level live preview)',
    withCls(di, 'cm-art-listmark').some((x) => x.from === 0 && x.to === 2),
    `list=${ranges(withCls(di, 'cm-art-listmark'))}`,
  )
}

// ── interplay: bold pair and u pair in one document ────────────────────────
{
  const doc = '**b** <u>u</u>'
  // Collapsed caret inside <u> content (8): that run REVEALS (u pair not
  // hidden); the bold run (caret not in it) stays rendered (hidden).
  const insideU = mk(doc, 8)
  const d = decos(insideU)
  check(
    'mixed doc: collapsed caret inside <u> reveals ONLY the u pair; bold stays hidden',
    ranges(withCls(d, 'cm-art-delim-hidden')) === '[[0,2],[3,5]]',
    `hidden=${ranges(withCls(d, 'cm-art-delim-hidden'))}`,
  )
  // A selection over just the <u> run reveals it independently of bold.
  const spanningU = mk(doc, 6, 14)
  const ds = decos(spanningU)
  check(
    'mixed doc: selecting the u run shows the u pair, bold stays hidden',
    ranges(withCls(ds, 'cm-art-delim-hidden')) === '[[0,2],[3,5]]' && ranges(withCls(ds, 'cm-art-delim')) === '[[6,9],[10,14]]',
    `hidden=${ranges(withCls(ds, 'cm-art-delim-hidden'))} delim=${ranges(withCls(ds, 'cm-art-delim'))}`,
  )
}

for (const v of DESTROY) v.destroy()
rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
for (const r of results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
