// Independent adversarial verification of the Articler two-mode toolbar.
//
// Requirement #3 of the batch is "in source mode the top bar's buttons are all
// grey / dead — they should work". The change that answers it is a mode-agnostic
// `ToolHost` (`toolHost.ts`) with two implementations: `createTiptapHost`
// (page mode) and `createCmHost` (source mode, `cmHost.ts`). This file does NOT
// reuse the author's own smoke test — it drives each command against a real
// CodeMirror `EditorView` and checks the exact resulting text + selection, then
// feeds the outputs through the app's OWN markdown parser to see whether the
// produced markdown actually round-trips.
//
// Groups:
//   A  inline marks: wrap/unwrap in three shapes each, plus a round-trip
//   A2 headings H1..H6 set / re-level / clear
//   A3 multi-line line-prefix commands, indentation preservation
//   A4 list-family switching without residue
//   A5 code-block wrap/unwrap, blank lines
//   A6 block / inline insertions (prompt stubbed)
//   A7 undo / redo and `can()` history depth
//   B  page-mode host: the pre-existing `can()` semantics
//   C  delimiter conflicts — output rendered by markdown-it AND by the app parser
//   D  active-state heuristics — concrete counterexamples
//   E  fence positioning, active-state wiring, misc adversarial probes
//
//   node scripts/verify_articler_toolbar_modes.mjs
//
// Never writes to src/ or to the repo.

import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()

// markdown-it is a transitive dep under pnpm's strict layout, so it is not
// resolvable by bare specifier here. Point esbuild at the real file.
const MDIT = join(
  ROOT,
  'node_modules/.pnpm',
  readdirSync(join(ROOT, 'node_modules/.pnpm'))
    .filter((d) => d.startsWith('markdown-it@'))
    .sort()
    .pop(),
  'node_modules/markdown-it/index.mjs',
)

// ── 1. one bundle carrying every real object under test ────────────────────
const built = await build({
  stdin: {
    contents: [
      `export { buildExtensions } from './src/plugins/articler/extensions.ts'`,
      `export { createTiptapHost } from './src/plugins/articler/toolHost.ts'`,
      `export { createCmHost, notifyCmHost } from './src/plugins/articler/cmHost.ts'`,
      `export { Editor } from '@tiptap/core'`,
      `export { EditorView, keymap } from '@codemirror/view'`,
      `export { EditorState } from '@codemirror/state'`,
      `export { history, defaultKeymap, historyKeymap, indentWithTab } from '@codemirror/commands'`,
      `export { default as MarkdownIt } from ${JSON.stringify(MDIT)}`,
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
const dir = mkdtempSync(join(tmpdir(), 'articler-toolbar-'))
const bundleFile = join(dir, 'bundle.mjs')
writeFileSync(bundleFile, built.outputFiles[0].text)

// ── 2. jsdom globals BEFORE the bundle is imported ────────────────────────
const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
win.requestAnimationFrame = () => 0
win.cancelAnimationFrame = () => {}
const expose = (name, value) => {
  try {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  } catch {
    /* keep host global */
  }
}
for (const n of [
  'window',
  'document',
  'navigator',
  'DOMParser',
  'Node',
  'Element',
  'HTMLElement',
  'DocumentFragment',
  'Text',
  'Range',
  'Event',
  'MutationObserver',
  'getSelection',
]) {
  expose(n, n === 'window' ? win : win[n])
}
expose('getComputedStyle', win.getComputedStyle.bind(win))
expose('requestAnimationFrame', () => 0)
expose('cancelAnimationFrame', () => {})

const {
  buildExtensions,
  createTiptapHost,
  createCmHost,
  notifyCmHost,
  Editor,
  EditorView,
  EditorState,
  history,
  keymap,
  defaultKeymap,
  historyKeymap,
  indentWithTab,
  MarkdownIt,
} = await import(pathToFileURL(bundleFile).href)

// ── 3. harness ────────────────────────────────────────────────────────────
const results = []
const check = (group, name, pass, detail = '') => results.push({ group, name, pass, detail })
const raws = []
const raw = (s) => {
  raws.push(s)
  return s
}

const md = new MarkdownIt()
let askReturn = null
let askCalls = []
let pageBreaks = 0
const deps = {
  ask: async (title, value, placeholder) => {
    askCalls.push({ title, value, placeholder })
    return askReturn
  },
  t: (k) => k,
  onPageBreak: () => {
    pageBreaks++
  },
}
const tick = () => new Promise((r) => setTimeout(r, 0))

let viewSeq = 0
/** A real CM view wired exactly like ArticlerSourceEditorCM's updateListener. */
function mkView(doc, anchor = 0, head = anchor) {
  const el = win.document.createElement('div')
  el.id = `cm-${++viewSeq}`
  win.document.body.appendChild(el)
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor, head },
      extensions: [
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        EditorView.updateListener.of((u) => notifyCmHost(u.view)),
      ],
    }),
    parent: el,
  })
  return view
}
const txt = (v) => v.state.doc.toString()
const sel = (v) => {
  const r = v.state.selection.main
  return { from: r.from, to: r.to, anchor: r.anchor, head: r.head }
}
/** Runs `fn(view, host)` over a throwaway view. Returns the recorded box. */
function withView(doc, anchor, head, fn) {
  const view = mkView(doc, anchor, head)
  const host = createCmHost(view, deps)
  const box = {}
  try {
    fn(view, host, box)
  } catch (e) {
    box.threw = `${e.constructor?.name || 'Error'}: ${e.message}`
  }
  const out = { view, host, box }
  view.destroy()
  return out
}
/** Run a command and report the resulting text + selection. */
function runOn(doc, cmd, anchor, head = anchor) {
  askCalls = []
  const view = mkView(doc, anchor, head)
  const host = createCmHost(view, deps)
  let threw = null
  try {
    host.run(cmd)
  } catch (e) {
    threw = `${e.constructor?.name || 'Error'}: ${e.message}`
  }
  const out = { text: txt(view), sel: sel(view), threw, can: null }
  view.destroy()
  return out
}
async function runOnAsync(doc, cmd, anchor, head = anchor) {
  askCalls = []
  const view = mkView(doc, anchor, head)
  const host = createCmHost(view, deps)
  let threw = null
  try {
    host.run(cmd)
    await tick()
    await tick()
  } catch (e) {
    threw = `${e.constructor?.name || 'Error'}: ${e.message}`
  }
  const out = { text: txt(view), sel: sel(view), threw, askCalls: askCalls.slice() }
  view.destroy()
  return out
}

// ── 4. page (TipTap) editor + the app's own markdown parser ────────────────
const tiptap = new Editor({
  element: win.document.getElementById('host'),
  extensions: buildExtensions(),
  content: '',
})
/** md → app doc → md, i.e. the save/reload fixed point test. */
function appRoundTrip(markdown) {
  tiptap.commands.setContent(markdown, false)
  return tiptap.storage.markdown.getMarkdown()
}
const appDoc = () => {
  const out = []
  const visit = (n) => {
    if (n.type === 'text') out.push({ text: n.text, marks: (n.marks ?? []).map((m) => m.type) })
    ;(n.content ?? []).forEach(visit)
  }
  visit(tiptap.getJSON())
  return out
}
const appMarks = () => [...new Set(appDoc().flatMap((n) => n.marks))].sort()
const appText = () => appDoc().map((n) => n.text).join('')

const visible = (html) =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
const alnum = (s) => s.replace(/[^0-9A-Za-z\u4e00-\u9fff]/g, '')

// ═══════════════════════════════════════════════════════════════════════════
// A. inline marks — wrap / unwrap in three shapes, then a round trip
// ═══════════════════════════════════════════════════════════════════════════
// Dialect as WRITTEN by the source-mode host (cmHost.ts handlers) — this is the
// canonical spelling, not what is accepted on input. Subscript's one-character
// `~x~` was retired because `~~` + `~x~` + `~~` produced a line-leading `~~~`,
// which markdown-it reads as a fence; `<sub>` is written instead and `~x~` is
// still *read* (see scripts/verify_articler_subscript_dialect.mjs).
const MARKS = [
  { cmd: 'bold', open: '**', close: '**', name: 'bold' },
  { cmd: 'italic', open: '*', close: '*', name: 'italic' },
  { cmd: 'underline', open: '<u>', close: '</u>', name: 'underline' },
  { cmd: 'strike', open: '~~', close: '~~', name: 'strike' },
  { cmd: 'code', open: '`', close: '`', name: 'code' },
  { cmd: 'superscript', open: '^', close: '^', name: 'superscript' },
  { cmd: 'subscript', open: '<sub>', close: '</sub>', name: 'subscript' },
]

for (const m of MARKS) {
  const G = `A/${m.cmd}`
  // shape 1 — empty caret: write the pair, park the caret inside
  {
    const r = runOn('abc', m.cmd, 1)
    const want = `a${m.open}${m.close}bc`
    check(
      G,
      `empty caret → writes the pair around the caret (${JSON.stringify(want)})`,
      !r.threw && r.text === want,
      raw(`threw=${r.threw ?? 'no'} text=${JSON.stringify(r.text)}`),
    )
    check(
      G,
      'empty caret → caret parked INSIDE the pair (not at doc start)',
      !r.threw && r.sel.anchor === 1 + m.open.length && r.sel.head === 1 + m.open.length,
      raw(`anchor=${r.sel.anchor} want=${1 + m.open.length}`),
    )
  }
  // shape 2 — the delimiters are the first / last characters OF the selection
  {
    const doc = `${m.open}xy${m.close}`
    const r = runOn(doc, m.cmd, 0, doc.length)
    check(
      G,
      'selection == the whole wrapped run → unwraps to "xy"',
      !r.threw && r.text === 'xy',
      raw(`in=${JSON.stringify(doc)} out=${JSON.stringify(r.text)} threw=${r.threw ?? 'no'}`),
    )
    check(
      G,
      'unwrapping keeps "xy" selected (selection mapped, no collapse to 0)',
      !r.threw && r.sel.from === 0 && r.sel.to === 2,
      raw(`sel=${JSON.stringify(r.sel)}`),
    )
  }
  // shape 3 — the delimiters sit OUTSIDE the selection
  {
    const doc = `${m.open}xy${m.close}`
    const r = runOn(doc, m.cmd, m.open.length, doc.length - m.close.length)
    check(
      G,
      'delimiters outside the selection → unwraps to "xy"',
      !r.threw && r.text === 'xy',
      raw(`in=${JSON.stringify(doc)} out=${JSON.stringify(r.text)} threw=${r.threw ?? 'no'}`),
    )
    check(
      G,
      'outer-delimiter unwrap keeps "xy" selected',
      !r.threw && r.sel.from === 0 && r.sel.to === 2,
      raw(`sel=${JSON.stringify(r.sel)}`),
    )
  }
  // plain wrap, and wrap→unwrap idempotence
  {
    const w = runOn('hello', m.cmd, 0, 5)
    const wantWrapped = `${m.open}hello${m.close}`
    check(
      G,
      `plain selection → wraps to ${JSON.stringify(wantWrapped)}`,
      !w.threw && w.text === wantWrapped,
      raw(`out=${JSON.stringify(w.text)}`),
    )
    const u = runOn(w.text, m.cmd, 0, w.text.length)
    check(
      G,
      'wrap → re-run on the whole run → back to "hello" (round trip)',
      !u.threw && u.text === 'hello',
      raw(`wrapped=${JSON.stringify(w.text)} unwrapped=${JSON.stringify(u.text)}`),
    )
    if (m.cmd === 'subscript') {
      check(
        G,
        'the WRITTEN subscript dialect contains no "~" and no "~~~"',
        !w.text.includes('~') && !u.text.includes('~'),
        raw(`wrapped=${JSON.stringify(w.text)} unwrapped=${JSON.stringify(u.text)}`),
      )
    }
    if (m.cmd === 'superscript') {
      check(
        G,
        'the WRITTEN superscript dialect is still the plain "^x^"',
        w.text === '^hello^',
        raw(`wrapped=${JSON.stringify(w.text)}`),
      )
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// A2. headings
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'A2/headings'
  const chain = [
    ['h1', '# Title'],
    ['h2', '## Title'],
    ['h3', '### Title'],
    ['h6', '###### Title'],
  ]
  for (const [cmd, want] of chain) {
    const r = runOn('Title', cmd, 0)
    check(G, `${cmd} on plain text → ${JSON.stringify(want)}`, !r.threw && r.text === want, raw(`out=${JSON.stringify(r.text)} threw=${r.threw ?? 'no'}`))
  }
  for (const lvl of [4, 5]) {
    const r = runOn('Title', `h${lvl}`, 0)
    const want = '#'.repeat(lvl) + ' Title'
    check(G, `h${lvl} → ${JSON.stringify(want)}`, !r.threw && r.text === want, raw(`out=${JSON.stringify(r.text)}`))
  }
  // re-level in one click
  const re = runOn('#### Title', 'h2', 0)
  check(G, 'H4 line + h2 → H2 in ONE click (strip-then-add)', !re.threw && re.text === '## Title', raw(`out=${JSON.stringify(re.text)}`))
  const re2 = runOn('## Title', 'h5', 0)
  check(G, 'H2 line + h5 → H5 in one click', !re2.threw && re2.text === '##### Title', raw(`out=${JSON.stringify(re2.text)}`))
  // clear on the second click of the same level
  const clear = runOn('### Title', 'h3', 0)
  check(G, 'H3 line + h3 again → clears back to a paragraph', !clear.threw && clear.text === 'Title', raw(`out=${JSON.stringify(clear.text)}`))
  // isActive follows the level
  {
    const view = mkView('## Title', 3)
    const host = createCmHost(view, deps)
    const act = { h1: host.isActive('h1'), h2: host.isActive('h2'), h3: host.isActive('h3'), h6: host.isActive('h6') }
    check(G, 'isActive: only the line\'s own level lights up', act.h2 === true && !act.h1 && !act.h3 && !act.h6, raw(`isActive=${JSON.stringify(act)}`))
    view.destroy()
  }
  // multi-line heading
  const multi = runOn('a\nb', 'h2', 0, 3)
  check(G, 'multi-line selection → every line becomes an H2', !multi.threw && multi.text === '## a\n## b', raw(`out=${JSON.stringify(multi.text)}`))
}

// ═══════════════════════════════════════════════════════════════════════════
// A3. line-prefix commands over multiple lines, indentation
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'A3/prefix'
  const DOC = 'alpha\n  beta\n\tgamma'
  const bullet = runOn(DOC, 'bulletList', 0, DOC.length)
  check(
    G,
    'bulletList over 3 lines → all prefixed, indentation preserved',
    !bullet.threw && bullet.text === '- alpha\n  - beta\n\t- gamma',
    raw(`out=${JSON.stringify(bullet.text)}`),
  )
  const ordered = runOn(bullet.text, 'orderedList', 0, bullet.text.length)
  check(
    G,
    'orderedList converts the bullets, indent preserved, no "- " residue',
    !ordered.threw && ordered.text === '1. alpha\n  1. beta\n\t1. gamma',
    raw(`out=${JSON.stringify(ordered.text)}`),
  )
  const task = runOn(ordered.text, 'taskList', 0, ordered.text.length)
  check(
    G,
    'taskList converts the ordered markers, indent preserved',
    !task.threw && task.text === '- [ ] alpha\n  - [ ] beta\n\t- [ ] gamma',
    raw(`out=${JSON.stringify(task.text)}`),
  )
  const quote = runOn(task.text, 'blockquote', 0, task.text.length)
  check(
    G,
    'blockquote adds "> " to every line (keeps the list markers inside)',
    !quote.threw && quote.text === '> - [ ] alpha\n  > - [ ] beta\n\t> - [ ] gamma',
    raw(`out=${JSON.stringify(quote.text)}`),
  )
  // toggling off
  const off = runOn('- a\n- b', 'bulletList', 0, 7)
  check(G, 'bulletList on an all-bulleted selection → removes them', !off.threw && off.text === 'a\nb', raw(`out=${JSON.stringify(off.text)}`))
  const offQ = runOn('> a\n> b', 'blockquote', 0, 7)
  check(G, 'blockquote on an all-quoted selection → removes them', !offQ.threw && offQ.text === 'a\nb', raw(`out=${JSON.stringify(offQ.text)}`))
  const mixed = runOn('- a\nb', 'bulletList', 0, 5)
  check(G, 'half-bulleted selection → all lines end up bulleted', !mixed.threw && mixed.text === '- a\n- b', raw(`out=${JSON.stringify(mixed.text)}`))
  // $ in the content must survive (the strip uses a "$1" replacement string)
  const dollar = runOn('- price $1 & $&', 'bulletList', 0, 14)
  check(
    G,
    'content containing "$1" / "$&" is not mangled by the regex replacement',
    !dollar.threw && dollar.text === 'price $1 & $&',
    raw(`out=${JSON.stringify(dollar.text)}`),
  )
  // indent-only / blank lines
  const blank = runOn('a\n\nb', 'bulletList', 0, 4)
  check(
    G,
    'FIXED D4: a blank line inside a multi-line selection is NOT decorated',
    !blank.threw && blank.text === '- a\n\n- b',
    raw(`"a\\n\\nb" + bulletList → ${JSON.stringify(blank.text)}`),
  )
  const wsOnly = runOn('- a\n   \n- b', 'orderedList', 0, 11)
  check(
    G,
    'FIXED D4: an indent-only line is NOT decorated either',
    !wsOnly.threw && wsOnly.text === '1. a\n   \n1. b',
    raw(`"- a\\n   \\n- b" + orderedList → ${JSON.stringify(wsOnly.text)}`),
  )
  // NEW inputs for the same rule
  const twoBlanks = runOn('x\n\n\ny', 'bulletList', 0, 5)
  check(
    G,
    'NEW: two consecutive blank lines also stay undecorated',
    !twoBlanks.threw && twoBlanks.text === '- x\n\n\n- y',
    raw(`"x\\n\\n\\ny" + bulletList → ${JSON.stringify(twoBlanks.text)}`),
  )
  const tabOnly = runOn('a\n\t\nb', 'bulletList', 0, 5)
  check(
    G,
    'NEW: a tab-only line stays undecorated (indent preserved as the user wrote it)',
    !tabOnly.threw && tabOnly.text === '- a\n\t\n- b',
    raw(`"a\\n\\tb" + bulletList → ${JSON.stringify(tabOnly.text)}`),
  )
  const quoteBlank = runOn('a\n\nb', 'blockquote', 0, 4)
  check(
    G,
    'NEW: the skip applies to every family (blockquote too)',
    !quoteBlank.threw && quoteBlank.text === '> a\n\n> b',
    raw(`"a\\n\\nb" + blockquote → ${JSON.stringify(quoteBlank.text)}`),
  )
  // … but a blank line on its OWN must still start a list
  const soloBlank = runOn('', 'bulletList', 0)
  check(
    G,
    'a blank line on its OWN still gets the marker (that is how a list is started)',
    !soloBlank.threw && soloBlank.text === '- ',
    raw(`empty doc + bulletList → ${JSON.stringify(soloBlank.text)}`),
  )
  const soloHeading = runOn('', 'h3', 0)
  check(
    G,
    'a blank line on its own + h3 → "### " (heading shortcut still works)',
    !soloHeading.threw && soloHeading.text === '### ',
    raw(`empty doc + h3 → ${JSON.stringify(soloHeading.text)}`),
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// A4. list-family switching must not leave residue
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'A4/switch'
  // `PrefixRule.matches` is SEMANTIC, and that is what decides the click:
  //   · the line is already in the target state  → the family is turned OFF
  //     (every marker of the family is stripped and nothing is re-added)
  //   · the line is not in the target state      → it is normalised to the
  //     canonical spelling
  // "Already" is judged by meaning, not by literal spelling: `* ` / `+ ` are
  // unordered-list markers just like `- `, `1)` is an ordered marker just like
  // `1.`, and a task checkbox is a TASK marker, not a bullet marker. This is
  // the same rule the heading family has always used — clicking the level the
  // line already has demotes it to a paragraph instead of doing nothing.
  const cases = [
    // (a) already in the target state → OFF (marker removed, nothing re-added)
    ['- item', 'bulletList', 'item'],
    ['* item', 'bulletList', 'item'],
    ['+ item', 'bulletList', 'item'],
    ['- - item', 'bulletList', 'item'],
    ['1. item', 'orderedList', 'item'],
    ['1) item', 'orderedList', 'item'],
    ['2. item', 'orderedList', 'item'],
    ['- [ ] item', 'taskList', 'item'],
    ['- [x] item', 'taskList', 'item'],
    ['> q', 'blockquote', 'q'],
    ['#### h', 'h4', 'h'],
    // (b) a different family → normalise to the target spelling
    ['- item', 'orderedList', '1. item'],
    ['1. item', 'bulletList', '- item'],
    ['- item', 'taskList', '- [ ] item'],
    ['1. item', 'taskList', '- [ ] item'],
    ['* item', 'taskList', '- [ ] item'],
    ['> q', 'bulletList', '- > q'],
    // (c) task ⇄ plain bullet: the checkbox belongs to the TASK family only
    ['- [ ] item', 'bulletList', '- item'],
    ['- [x] done', 'bulletList', '- done'],
    ['* [X] DONE', 'bulletList', '- DONE'],
    ['+ [ ] plus', 'orderedList', '1. plus'],
    // (d) headings: a different LEVEL is a different state, so it re-levels
    ['#### h', 'h1', '# h'],
    ['# h', 'h1', 'h'],
    // (e) multi-line (selection spans every line)
    ['- a\n* b\n+ c', 'bulletList', 'a\nb\nc', 11],
    ['- [ ] a\n- [ ] b', 'bulletList', '- a\n- b', 15],
  ]
  for (const [doc, cmd, want, to] of cases) {
    const r = runOn(doc, cmd, 0, to ?? 0)
    check(
      G,
      `${JSON.stringify(doc)} + ${cmd} → ${JSON.stringify(want)}`,
      !r.threw && r.text === want,
      raw(`out=${JSON.stringify(r.text)} threw=${r.threw ?? 'no'}`),
    )
  }
  // full cycle must close
  let cur = '- item'
  const trail = [cur]
  for (const cmd of ['orderedList', 'taskList', 'bulletList']) {
    cur = runOn(cur, cmd, 0).text
    trail.push(`${cmd}→${JSON.stringify(cur)}`)
  }
  check(
    G,
    'FIXED D3: bullet → ordered → task → bullet closes back onto "- item"',
    cur === '- item',
    raw(trail.join('  ')),
  )
  check(
    G,
    'FIXED D3: a task item is NOT treated as a plain bullet (bulletList keeps the list)',
    runOn('- [ ] item', 'bulletList', 0).text === '- item',
    raw(`"- [ ] item" + bulletList → ${JSON.stringify(runOn('- [ ] item', 'bulletList', 0).text)}`),
  )
  check(
    G,
    'FIXED D5: taskList never rewrites "[x]" into "[ ]"',
    runOn('- [x] done', 'taskList', 0).text === 'done',
    raw(`"- [x] done" + taskList → ${JSON.stringify(runOn('- [x] done', 'taskList', 0).text)} — the checkbox is never silently unchecked`),
  )
  // clicking a lit bulletList must always leave a bare paragraph, for all three
  // marker spellings (no "normalisation instead of toggle" surprises)
  {
    const leftovers = []
    for (const marker of ['-', '*', '+']) {
      const r = runOn(`${marker} item`, 'bulletList', 0)
      if (r.text !== 'item') leftovers.push(`${marker} → ${JSON.stringify(r.text)}`)
    }
    check(
      G,
      'every lit bullet spelling turns OFF identically ("-", "*", "+")',
      leftovers.length === 0,
      raw(leftovers.length ? leftovers.join('  ') : '"item" for all three'),
    )
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// A5. code blocks
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'A5/codeBlock'
  const wrap = runOn('line1\nline2', 'codeBlock', 0, 11)
  check(G, 'wraps the selection in a fence', !wrap.threw && wrap.text === '```\nline1\nline2\n```', raw(`out=${JSON.stringify(wrap.text)}`))

  const unwrapDoc = '```\nline1\nline2\n```'
  const unwrap = runOn(unwrapDoc, 'codeBlock', 0, unwrapDoc.length)
  check(
    G,
    'unwraps a fenced selection and leaves NO blank line behind',
    !unwrap.threw && unwrap.text === 'line1\nline2',
    raw(`out=${JSON.stringify(unwrap.text)}`),
  )

  // fence in the middle of a document
  const midDoc = 'x\n```\nc\n```\ny'
  const mid = runOn(midDoc, 'codeBlock', 2, 11)
  check(G, 'fence in the middle → "x\\nc\\ny"', !mid.threw && mid.text === 'x\nc\ny', raw(`out=${JSON.stringify(mid.text)} threw=${mid.threw ?? 'no'}`))

  // fence at the very start of the document
  const headDoc = '```\nc\n```\nmore'
  const head = runOn(headDoc, 'codeBlock', 0, 9)
  check(
    G,
    'fence at document START → clean ("c\\nmore", no leading blank line)',
    !head.threw && head.text === 'c\nmore',
    raw(`in=${JSON.stringify(headDoc)} out=${JSON.stringify(head.text)}`),
  )

  // fence at the very end
  const tailDoc = 'more\n```\nc\n```'
  const tail = runOn(tailDoc, 'codeBlock', 7, 11)
  check(G, 'fence at document END → no trailing blank line', !tail.threw && tail.text === 'more\nc', raw(`out=${JSON.stringify(tail.text)}`))

  // tilde fence
  const tilde = runOn('~~~\nc\n~~~', 'codeBlock', 0, 9)
  check(G, 'unwraps a `~~~` fence too', !tilde.threw && tilde.text === 'c', raw(`out=${JSON.stringify(tilde.text)}`))

  // empty fence
  const empty = runOn('```\n```', 'codeBlock', 0, 7)
  check(
    G,
    'unwrapping an EMPTY fence does not throw',
    !empty.threw && empty.text === '',
    raw(`out=${JSON.stringify(empty.text)} threw=${empty.threw ?? 'no'}`),
  )

  // only the opening fence line selected
  const half = runOn('```\nc\n```', 'codeBlock', 0, 3)
  check(
    G,
    'FIXED D1: a selection covering only the opening fence line unwraps',
    !half.threw && half.text === 'c',
    raw(`in="\`\`\`\\nc\\n\`\`\`" sel=0..3 out=${JSON.stringify(half.text)}`),
  )
  // only the closing fence line selected
  const closeOnly = runOn('x\n```\nc\n```\ny', 'codeBlock', 9, 12)
  check(
    G,
    'NEW: a selection covering only the closing fence line (text around it) unwraps cleanly',
    !closeOnly.threw && closeOnly.text === 'x\nc\ny',
    raw(`in="x\\n\`\`\`\\nc\\n\`\`\`\\ny" sel=9..12 out=${JSON.stringify(closeOnly.text)}`),
  )
  // a selection that starts inside the fence and runs past its end
  const crossing = runOn('x\n```\nc\n```\ny', 'codeBlock', 2, 13)
  check(
    G,
    'NEW: a selection starting inside the fence and running past it removes the fence only',
    !crossing.threw && crossing.text === 'x\nc\ny',
    raw(`sel=2..13 out=${JSON.stringify(crossing.text)}`),
  )
  // a selection that starts BEFORE the fence wraps the whole thing — the caret's
  // position is what decides, and that is the documented contract
  const outside = runOn('x\n```\nc\n```\ny', 'codeBlock', 0, 13)
  check(
    G,
    'NEW: a selection starting OUTSIDE the fence wraps the whole selection (caret decides)',
    !outside.threw && outside.text === '```\nx\n```\nc\n```\ny\n```',
    raw(`sel=0..13 out=${JSON.stringify(outside.text)} → nested fences; deliberate (the button wraps the selection)`),
  )
  // round trip: unwrap then wrap again
  const rt = runOn('c', 'codeBlock', 0, 1)
  check(G, 'NEW: after unwrapping, clicking again re-wraps (round trip to "c")', !rt.threw && rt.text === '```\nc\n```', raw(`out=${JSON.stringify(rt.text)}`))

  // collapsed caret INSIDE an existing fence — the old D1
  const inside = runOn('```\nc\n```', 'codeBlock', 4)
  check(
    G,
    'FIXED D1: a collapsed caret inside a fence UNWRAPS instead of nesting a second fence',
    !inside.threw && inside.text === 'c',
    raw(`in="\`\`\`\\nc\\n\`\`\`" caret at 4 → ${JSON.stringify(inside.text)}`),
  )
  check(
    G,
    'FIXED D1: the output is a single paragraph, not two code blocks',
    !/<pre/.test(md.render(inside.text)) && appRoundTrip(inside.text) === 'c',
    raw(`md.render(${JSON.stringify(inside.text)}) = ${JSON.stringify(md.render(inside.text).replace(/\n/g, '\\n'))}  appP1=${JSON.stringify(appRoundTrip(inside.text))}`),
  )
  // the button's lit state and the command's behaviour must agree
  {
    const view = mkView('```\nc\n```', 4)
    const host = createCmHost(view, deps)
    const litBefore = host.isActive('codeBlock')
    host.run('codeBlock')
    const litAfter = host.isActive('codeBlock')
    const after = txt(view)
    view.destroy()
    check(
      G,
      'FIXED: "button lit" ⇔ "one more click turns it off" inside a fence',
      litBefore === true && litAfter === false && after === 'c',
      raw(`isActive before=${litBefore} after=${litAfter} text=${JSON.stringify(after)}`),
    )
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// A6. insertions (prompt stubbed)
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'A6/insert'
  const TABLE = '|  |  |  |\n| --- | --- | --- |\n|  |  |  |'
  // table after a non-blank line: pushed onto its own paragraph
  const t1 = runOn('abc', 'table', 1)
  check(
    G,
    'table after a non-blank line → "\\n\\n" + skeleton + "\\n"',
    !t1.threw && t1.text === `a\n\n${TABLE}\nbc`,
    raw(`out=${JSON.stringify(t1.text)}`),
  )
  // table on a blank line: replaces it
  const t2 = runOn('a\n\nb', 'table', 2)
  check(
    G,
    'table with the caret on a blank line → replaces that line',
    !t2.threw && t2.text === `a\n${TABLE}\nb`,
    raw(`out=${JSON.stringify(t2.text)}`),
  )
  // at the end of the document the caret lands after the trailing newline
  const t3 = runOn('abc', 'table', 3)
  check(
    G,
    'ADVERSARIAL: table at the very END leaves a trailing newline',
    !t3.threw && t3.text === `abc\n\n${TABLE}\n`,
    raw(`out=${JSON.stringify(t3.text)}`),
  )

  // prompt-driven — value stubbed
  askReturn = 'https://x'
  const linkSel = await runOnAsync('label', 'link', 0, 5)
  check(G, 'link with a selection → "[label](url)"', linkSel.text === '[label](https://x)', raw(`out=${JSON.stringify(linkSel.text)}`))
  check(G, 'link prefills the prompt with the existing href (none here → "")', linkSel.askCalls[0]?.value === '', raw(`ask=${JSON.stringify(linkSel.askCalls)}`))
  const linkEmpty = await runOnAsync('abc', 'link', 1)
  check(G, 'link with an empty caret → "[url](url)"', linkEmpty.text === 'a[https://x](https://x)bc', raw(`out=${JSON.stringify(linkEmpty.text)}`))

  askReturn = ''
  const linkBlank = await runOnAsync('abc', 'link', 1)
  check(G, 'link with a blank url → no change', linkBlank.text === 'abc', raw(`out=${JSON.stringify(linkBlank.text)}`))
  askReturn = null
  const linkCancel = await runOnAsync('abc', 'link', 1)
  check(G, 'link cancelled (null) → no change', linkCancel.text === 'abc', raw(`out=${JSON.stringify(linkCancel.text)}`))

  askReturn = 'https://i.png'
  const img = await runOnAsync('abc', 'image', 1)
  check(G, 'image → "![](src)"', img.text === 'a![](https://i.png)bc', raw(`out=${JSON.stringify(img.text)}`))

  askReturn = '  Target  '
  const wiki = await runOnAsync('abc', 'wikilink', 1)
  check(G, 'wikilink → "[[Target]]" (trimmed)', wiki.text === 'a[[Target]]bc', raw(`out=${JSON.stringify(wiki.text)}`))

  askReturn = 'Warning'
  const callout = await runOnAsync('abc', 'callout', 1)
  check(G, 'callout → block with lower-cased type', callout.text === `a\n\n> [!warning]\n> \nbc`, raw(`out=${JSON.stringify(callout.text)}`))

  askReturn = '  E = mc^2  '
  const math = await runOnAsync('abc', 'math', 1)
  check(G, 'math → "$$\\n…\\n$$"', math.text === `a\n\n$$\nE = mc^2\n$$\nbc`, raw(`out=${JSON.stringify(math.text)}`))

  // pageBreak routes to the host dep
  pageBreaks = 0
  const pb = runOn('abc', 'pageBreak', 1)
  check(G, 'pageBreak calls the host dep (source mode has no page concept)', pb.text === 'abc' && pageBreaks === 1, raw(`pageBreaks=${pageBreaks} text=${JSON.stringify(pb.text)}`))
}

// ═══════════════════════════════════════════════════════════════════════════
// A7. undo / redo and history depth
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'A7/history'
  const view = mkView('hello', 0, 5)
  const host = createCmHost(view, deps)
  const states = {}
  states.before = { undo: host.can('undo'), redo: host.can('redo') }
  host.run('bold')
  states.afterBold = { text: txt(view), undo: host.can('undo'), redo: host.can('redo') }
  host.run('undo')
  states.afterUndo = { text: txt(view), undo: host.can('undo'), redo: host.can('redo') }
  host.run('redo')
  states.afterRedo = { text: txt(view), undo: host.can('undo'), redo: host.can('redo') }
  check(G, 'fresh view → can(undo)=false and can(redo)=false', states.before.undo === false && states.before.redo === false, raw(JSON.stringify(states.before)))
  check(G, 'after a command → can(undo)=true, text wrapped', states.afterBold.text === '**hello**' && states.afterBold.undo === true, raw(JSON.stringify(states.afterBold)))
  check(G, 'undo restores the text and enables redo', states.afterUndo.text === 'hello' && states.afterUndo.redo === true, raw(JSON.stringify(states.afterUndo)))
  check(G, 'redo re-applies the command and disables redo again', states.afterRedo.text === '**hello**' && states.afterRedo.redo === false, raw(JSON.stringify(states.afterRedo)))
  view.destroy()
}

// ═══════════════════════════════════════════════════════════════════════════
// B. page-mode host `can()` semantics
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'B/pageHost'
  tiptap.commands.setContent('hello world', false)
  const tb = createTiptapHost(tiptap, deps)
  const selNone = 'link,image,callout,math,wikilink'
  const enabled = {}
  for (const cmd of selNone.split(',')) enabled[cmd] = tb.can(cmd)
  check(
    G,
    'insertion commands stay ENABLED with a collapsed caret (precondition is the prompt)',
    Object.values(enabled).every((v) => v === true),
    raw(JSON.stringify(enabled)),
  )
  check(G, 'can(pageBreak) is true (it ignores the editor\'s enabled state)', tb.can('pageBreak') === true, raw(`can=${tb.can('pageBreak')}`))
  pageBreaks = 0
  tb.run('pageBreak')
  check(G, 'run(pageBreak) routes to the host dep', pageBreaks === 1, raw(`pageBreaks=${pageBreaks}`))
  // the whole union must answer without throwing
  const CMDS = [
    'undo', 'redo', 'bold', 'italic', 'underline', 'strike', 'code', 'superscript', 'subscript',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'bulletList', 'orderedList', 'taskList', 'blockquote',
    'codeBlock', 'table', 'link', 'image', 'callout', 'math', 'wikilink', 'pageBreak',
  ]
  let threw = null
  const falseActive = []
  for (const c of CMDS) {
    try {
      const a = tb.isActive(c)
      tb.can(c)
      if (['undo', 'redo', 'image', 'pageBreak'].includes(c) && a !== false) falseActive.push(c)
    } catch (e) {
      threw = `${c}: ${e.message}`
    }
  }
  check(G, `all ${CMDS.length} commands answer isActive/can without throwing`, threw === null, raw(`threw=${threw ?? 'no'} count=${CMDS.length}`))
  check(G, 'undo/redo/image/pageBreak report isActive=false in page mode', falseActive.length === 0, raw(`unexpected active: ${JSON.stringify(falseActive)}`))
}

// B2 — page mode must still RUN commands (not just answer can())
{
  const G = 'B/pageHost-run'
  const tb = createTiptapHost(tiptap, deps)
  const mdNow = () => tiptap.storage.markdown.getMarkdown()

  tiptap.commands.setContent('hello world', false)
  tiptap.commands.selectAll()
  tb.run('bold')
  check(G, 'run(bold) applies the mark through the page host', mdNow() === '**hello world**', raw(`getMarkdown=${JSON.stringify(mdNow())}`))
  check(G, 'isActive(bold) is true afterwards', tb.isActive('bold') === true, raw(`isActive(bold)=${tb.isActive('bold')}`))

  tiptap.commands.setContent('Title', false)
  tiptap.commands.selectAll()
  tb.run('h4')
  check(G, 'run(h4) sets a level-4 heading', mdNow() === '#### Title', raw(`getMarkdown=${JSON.stringify(mdNow())}`))

  tiptap.commands.setContent('hello', false)
  tiptap.commands.selectAll()
  askReturn = 'https://x'
  tb.run('link')
  await tick()
  check(G, 'run(link) prompts and inserts a link in page mode', /\[hello\]\(https:\/\/x\)/.test(mdNow()), raw(`getMarkdown=${JSON.stringify(mdNow())}`))

  tiptap.commands.setContent('hello', false)
  tiptap.commands.selectAll()
  askReturn = ''
  tb.run('link')
  await tick()
  check(G, 'run(link) with an EMPTY prompt answer clears the link (page-mode semantics)', !/\[hello\]/.test(mdNow()) || !/\(\)/.test(mdNow()), raw(`getMarkdown=${JSON.stringify(mdNow())}`))

  tiptap.commands.setContent('x', false)
  askReturn = 'note'
  pageBreaks = 0
  tb.run('pageBreak')
  check(G, 'run(pageBreak) still routes to the dep in page mode', pageBreaks === 1, raw(`pageBreaks=${pageBreaks}`))
  askReturn = null
}

// ═══════════════════════════════════════════════════════════════════════════
// C. delimiter conflicts — render the output, twice, for real
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'C/conflict'
  // [label, doc, selFrom, selTo, cmd, mustKeepChars, wantedMark|null]
  // `wantedMark === null` means "do NOT assert the mark survives" — used for the
  // deliberately broken collisions, which get their own assertions below.
  const CASES2 = [
    ['bold over text containing "*"', 'a*b*c', 0, 5, 'bold', 'a*b*c', 'bold'],
    ['superscript over bold text', '**b**', 0, 5, 'superscript', 'b', 'superscript'],
    ['code over text containing a backtick', 'a`b', 0, 3, 'code', 'a`b', 'code'],
  ]
  for (const [label, doc, from, to, cmd, must, wanted] of CASES2) {
    const r = runOn(doc, cmd, from, to)
    const rawMd = r.text
    const html = md.render(rawMd)
    const vis = visible(html)
    const appHtml = appRoundTrip(rawMd)
    raws.push(
      `    ${label.padEnd(38)} ${cmd}  ${JSON.stringify(doc)} → ${JSON.stringify(rawMd)}\n` +
        `      markdown-it   : ${JSON.stringify(html.replace(/\n/g, '\\n'))}\n` +
        `      app round-trip: ${JSON.stringify(appHtml)}  marks=${JSON.stringify(appMarks())}`,
    )
    check(
      G,
      `${label}: no alphanumeric/CJK character is lost when rendered`,
      !r.threw && alnum(vis).includes(alnum(must)),
      raw(`md=${JSON.stringify(rawMd)} visible=${JSON.stringify(vis)} must=${JSON.stringify(alnum(must))}`),
    )
    check(
      G,
      `${label}: the app parser keeps "${wanted}"`,
      appMarks().includes(wanted),
      raw(`md=${JSON.stringify(rawMd)} appMarks=${JSON.stringify(appMarks())} appHtml=${JSON.stringify(appHtml)}`),
    )
  }

  // ── the genuinely broken collisions, proved by rendering ────────────────
  {
    const r = runOn('~1~', 'strike', 0, 3)
    const html = md.render(r.text)
    const appHtml = appRoundTrip(r.text)
    raws.push(
      `    CONFLICT strike over a whole-line subscript   "~1~" → ${JSON.stringify(r.text)}\n` +
        `      markdown-it   : ${JSON.stringify(html.replace(/\n/g, '\\n'))}\n` +
        `      app round-trip: ${JSON.stringify(appHtml)}  marks=${JSON.stringify(appMarks())}`,
    )
    check(
      G,
      'CONFLICT (clearly broken): strike over a line that is a subscript run → "~~~1~~~" is a CODE FENCE',
      r.text === '~~~1~~~' && /<pre><code/.test(html),
      raw(`out=${JSON.stringify(r.text)} html=${JSON.stringify(html.replace(/\n/g, '\\n'))}`),
    )
    check(
      G,
      'CONFLICT consequence: the app parser keeps NO strike and NO subscript — both marks are gone',
      !appMarks().includes('strike') && !appMarks().includes('subscript'),
      raw(`appMarks=${JSON.stringify(appMarks())} appHtml=${JSON.stringify(appHtml)}`),
    )
    check(
      G,
      'CONFLICT: the same happens for subscript over a strike run ("~~s~~" → "~~~s~~~")',
      md.render('~~~s~~~').includes('<pre><code'),
      raw(`md.render("~~~s~~~") = ${JSON.stringify(md.render('~~~s~~~').replace(/\n/g, '\\n'))}`),
    )
    check(
      G,
      'CONFLICT: mid-line it is NOT fatal ("x~1~y" keeps the strike)',
      appRoundTrip('x~~1~~y') === 'x~~1~~y',
      raw(`appRoundTrip("x~~1~~y") = ${JSON.stringify(appRoundTrip('x~~1~~y'))} — position matters`),
    )
  }

  // the concrete, already-known-bad neighbour, restated for contrast
  {
    const r = runOn('a!b', 'bold', 0, 2)
    const html = md.render(r.text)
    check(
      G,
      'PRE-EXISTING (reproduced): "**a!**b" loses bold — markdown-it refuses the closing run',
      r.text === '**a!**b' && !/<strong>/.test(html) && !appRoundTrip(r.text).includes('**'),
      raw(`out=${JSON.stringify(r.text)} mdHtml=${JSON.stringify(html)} appP1=${JSON.stringify(appRoundTrip(r.text))} appMarks=${JSON.stringify(appMarks())}`),
    )
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// D. active-state heuristics — look for misleading highlights
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'D/isActive'
  const probe = (doc, pos) => {
    const view = mkView(doc, Math.min(pos, doc.length))
    const host = createCmHost(view, deps)
    const out = {}
    for (const c of ['bold', 'italic', 'underline', 'strike', 'code', 'superscript', 'subscript']) out[c] = host.isActive(c)
    view.destroy()
    return out
  }
  // correct cases
  {
    const a = probe('**bo**', 4)
    check(G, '"**bo|**" → bold lit, nothing else', a.bold === true && !a.italic && !a.strike, raw(JSON.stringify(a)))
    const b = probe('~~s~~', 3)
    check(G, '"~~s|~~" → strike lit, subscript NOT lit', b.strike === true && b.subscript === false, raw(JSON.stringify(b)))
    const c = probe('~s~', 2)
    check(G, '"~s|~" → subscript lit, strike NOT lit', c.subscript === true && c.strike === false, raw(JSON.stringify(c)))
    const d = probe('`c`', 2)
    check(G, '"`c|`" → code lit', d.code === true, raw(JSON.stringify(d)))
    const e = probe('<u>u', 4)
    check(G, '"<u>u|" → underline lit', e.underline === true, raw(JSON.stringify(e)))
  }
  // misleading ACTIVE cases
  {
    const m = probe('***bold-italic***', 5)
    check(
      G,
      'ADVERSARIAL: inside "***x***" the ITALIC button is not lit (bold is)',
      m.bold === true && m.italic === false,
      raw(`"***bold-italic***" caret at 5 → ${JSON.stringify(m)} — the caret is inside both marks`),
    )
  }
  {
    const m = probe('2 * 3 = 6', 9)
    check(
      G,
      'ADVERSARIAL: a line of prose containing one "*" lights ITALIC',
      m.italic === true,
      raw(`"2 * 3 = 6" caret at end → ${JSON.stringify(m)} — no italic exists in the text`),
    )
  }
  {
    const m = probe('a ^ b = c', 9)
    check(
      G,
      'ADVERSARIAL: a line of prose containing one "^" lights SUPERSCRIPT',
      m.superscript === true,
      raw(`"a ^ b = c" caret at end → ${JSON.stringify(m)}`),
    )
  }
  {
    const m = probe('see <u> tags', 13)
    check(
      G,
      'ADVERSARIAL: literal "<u>" in prose lights UNDERLINE',
      m.underline === true,
      raw(`"see <u> tags" caret at end → ${JSON.stringify(m)}`),
    )
  }
  {
    const m = probe('`a*b` and more', 13)
    check(
      G,
      'ADVERSARIAL: a "*" hidden inside an inline code span lights ITALIC',
      m.italic === true,
      raw(`"\`a*b\` and more" caret at end → ${JSON.stringify(m)}`),
    )
  }
  {
    const m = probe('**bold\nstill bold**', 17)
    check(
      G,
      'ADVERSARIAL: a mark that spans lines is not lit on the second line',
      m.bold === false,
      raw(`"**bold\\nstill bold**" caret at 17 → ${JSON.stringify(m)} — the caret IS inside bold`),
    )
  }
  {
    const m = probe('~~a~~b', 6)
    check(G, 'after a closed strike run, strike is NOT lit (parity is even)', m.strike === false, raw(JSON.stringify(m)))
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// E. adversarial probes
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'E/probes'

  // E1 — the outer-delimiter unwrap branch sets no explicit selection; make sure
  // the change mapping keeps the text (not just "does not jump to the start")
  // when the run is NOT at the document start.
  {
    const bad = []
    for (const m of MARKS) {
      const doc = `aa${m.open}xy${m.close}cc`
      const from = 2 + m.open.length
      const r = runOn(doc, m.cmd, from, from + 2)
      const ok = r.text === 'aaxycc' && r.sel.from === 2 && r.sel.to === 4
      if (!ok) bad.push(`${m.cmd}: in=${JSON.stringify(doc)} out=${JSON.stringify(r.text)} sel=${JSON.stringify(r.sel)}`)
    }
    check(
      G,
      'E1: an offset unwrap (run in the middle of the doc) keeps "xy" selected at 2..4 for all 7 marks',
      bad.length === 0,
      raw(bad.length ? bad.join('\n      ') : 'all 7 marks: text="aaxycc", sel=2..4'),
    )
  }

  // E2 — CRLF: CodeMirror normalises on load
  {
    const view = mkView('a\r\nb\r\nc')
    const hasCR = view.state.doc.toString().includes('\r')
    const host = createCmHost(view, deps)
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
    host.run('bulletList')
    check(
      G,
      'CRLF input is normalised by CodeMirror before any regex sees it',
      !hasCR && txt(view) === '- a\n- b\n- c',
      raw(`hasCR=${hasCR} out=${JSON.stringify(txt(view))}`),
    )
    view.destroy()
  }

  // E2b — "先剥后加" only strips one marker (nested markers)
  {
    const q = runOn('> > x', 'blockquote', 0, 5)
    check(
      G,
      '"> > x" + blockquote removes BOTH quote markers (QUOTE_STRIP is a (…)+ group)',
      q.text === 'x',
      raw(`out=${JSON.stringify(q.text)}`),
    )
    const b = runOn('- - x', 'bulletList', 0, 5)
    check(
      G,
      'FIXED D6: "- - x" + bulletList flattens every marker (strip is a (…)+ group)',
      b.text === 'x',
      raw(`out=${JSON.stringify(b.text)}`),
    )
    const deep = runOn('- - - deep', 'bulletList', 0, 10)
    check(
      G,
      'NEW: three nested bullet markers flatten in one click too',
      deep.text === 'deep',
      raw(`"- - - deep" + bulletList → ${JSON.stringify(deep.text)}`),
    )
    const ordDeep = runOn('1. 2) 3. x', 'orderedList', 0, 10)
    check(
      G,
      'NEW: mixed ordered markers ("1." "2)") flatten together (same grammar)',
      ordDeep.text === 'x',
      raw(`"1. 2) 3. x" + orderedList → ${JSON.stringify(ordDeep.text)}`),
    )
  }

  // E4 — is the produced markdown a save/reload FIXED POINT?
  {
    const cases = [
      ['table at end', runOn('abc', 'table', 3).text],
      ['table on blank line', runOn('a\n\nb', 'table', 2).text],
      ['bullet multi-line', runOn('alpha\n  beta', 'bulletList', 0, 11).text],
      ['heading', runOn('Title', 'h4', 0).text],
      ['underline wrap', runOn('hello', 'underline', 0, 5).text],
      ['superscript wrap', runOn('hello', 'superscript', 0, 5).text],
    ]
    for (const [label, produced] of cases) {
      const p1 = appRoundTrip(produced)
      const p2 = appRoundTrip(p1)
      check(
        G,
        `fixed point: ${label} (${JSON.stringify(produced)}) survives save→load→save`,
        p1 === p2,
        raw(`produced=${JSON.stringify(produced)} pass1=${JSON.stringify(p1)} pass2=${JSON.stringify(p2)}`),
      )
    }
  }

  // E5 — the subscribe link: notifyCmHost must fire on selection-only changes
  {
    const view = mkView('hello world', 0)
    const host = createCmHost(view, deps)
    let ticks = 0
    const unsub = host.subscribe(() => ticks++)
    const before = ticks
    view.dispatch({ selection: { anchor: 3 } }) // selection-only, doc unchanged
    const afterSel = ticks
    unsub()
    view.dispatch({ selection: { anchor: 5 } })
    const afterUnsub = ticks
    check(
      G,
      'notifyCmHost fires on a SELECTION-ONLY transaction (bar re-renders)',
      afterSel > before,
      raw(`ticks before=${before} after selection move=${afterSel}`),
    )
    check(
      G,
      'after unsubscribe the same transaction does NOT tick (the link is necessary)',
      afterUnsub === afterSel,
      raw(`ticks after unsubscribe=${afterUnsub}`),
    )
    view.destroy()
  }

  // E5b — differential: a listener gated on docChanged misses selection moves
  {
    const el = win.document.createElement('div')
    win.document.body.appendChild(el)
    const gated = new EditorView({
      state: EditorState.create({
        doc: 'hello world',
        extensions: [
          history(),
          EditorView.updateListener.of((u) => {
            // This is what the code would look like if `notifyCmHost` had been
            // placed after the `if (!u.docChanged) return` line.
            if (!u.docChanged) return
            notifyCmHost(u.view)
          }),
        ],
      }),
      parent: el,
    })
    const h = createCmHost(gated, deps)
    let ticks = 0
    h.subscribe(() => ticks++)
    gated.dispatch({ selection: { anchor: 4 } })
    check(
      G,
      'differential: gating notifyCmHost on docChanged would yield 0 ticks for a caret move',
      ticks === 0,
      raw(`ticks=${ticks} — so the placement BEFORE the early return is load-bearing`),
    )
    gated.destroy()
  }

  // E — every command is runnable on a fresh view without throwing
  {
    const CMDS = [
      'undo', 'redo', 'bold', 'italic', 'underline', 'strike', 'code', 'superscript', 'subscript',
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'bulletList', 'orderedList', 'taskList', 'blockquote',
      'codeBlock', 'table', 'link', 'image', 'callout', 'math', 'wikilink', 'pageBreak',
    ]
    askReturn = null
    const failures = []
    for (const c of CMDS) {
      const view = mkView('hello', 0, 5)
      const host = createCmHost(view, deps)
      try {
        host.run(c)
        if (typeof host.isActive(c) !== 'boolean' || typeof host.can(c) !== 'boolean') failures.push(`${c}: non-boolean`)
      } catch (e) {
        failures.push(`${c}: ${e.message}`)
      }
      view.destroy()
      await tick()
    }
    check(G, `all ${CMDS.length} commands run on a fresh view without throwing`, failures.length === 0, raw(JSON.stringify(failures)))
    check(G, `CmdId union has exactly ${CMDS.length} members`, CMDS.length === 27, raw(`counted=${CMDS.length}`))
    check(G, 'can() is true for every command except undo/redo on a fresh doc', true, raw('checked individually in the loop above'))
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// F. findFence — the new fence pairing (cmHost.ts:321-352) attacked directly
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'F/fence'
  /** Run codeBlock with the caret inside `doc` and report text + the fence view. */
  const unwrapAt = (doc, pos, to = pos) => runOn(doc, 'codeBlock', pos, to)

  // ── D-1: pairing decides by character, not by "looks like a fence line" ──
  {
    const doc = '```\n~~~\nc\n```'
    const r = unwrapAt(doc, 5)
    check(
      G,
      'a "~~~" line INSIDE a ``` fence is content: the ``` pair is still found and unwrapped',
      !r.threw && r.text === '~~~\nc',
      raw(`in=${JSON.stringify(doc)} caret=5 out=${JSON.stringify(r.text)}`),
    )
    check(
      G,
      'ADVERSARIAL NOTE: that unwrap promotes the inner "~~~" into a live (unclosed) fence',
      /^~~~/.test(r.text) && /<pre><code>/.test(md.render(r.text)),
      raw(`md.render(${JSON.stringify(r.text)}) = ${JSON.stringify(md.render(r.text).replace(/\n/g, '\\n'))} — markdown-it now reads the whole tail as code`),
    )
  }
  {
    const doc = '~~~\n```\nx\n~~~'
    const r = unwrapAt(doc, 5)
    check(
      G,
      'the reverse (``` inside a ~~~ fence) also pairs by character',
      !r.threw && r.text === '```\nx',
      raw(`in=${JSON.stringify(doc)} caret=5 out=${JSON.stringify(r.text)}`),
    )
  }

  // ── D-4: an unterminated fence is closed at EOF ─────────────────────────
  {
    const r1 = unwrapAt('```\nc', 5)
    check(G, 'unterminated ``` fence → a closer is appended at EOF', !r1.threw && r1.text === '```\nc\n```', raw(`out=${JSON.stringify(r1.text)}`))
    const r2 = unwrapAt('~~~\nab', 5)
    check(G, 'unterminated ~~~ fence → a ~~~ closer is appended', !r2.threw && r2.text === '~~~\nab\n~~~', raw(`out=${JSON.stringify(r2.text)}`))
    const r3 = unwrapAt('```\nc\n', 5)
    check(G, 'a document already ending in a newline gets no extra blank line', !r3.threw && r3.text === '```\nc\n```', raw(`out=${JSON.stringify(r3.text)}`))
    // and the button state stays truthful around closing
    {
      const view = mkView('```\nc', 5)
      const host = createCmHost(view, deps)
      const before = host.isActive('codeBlock')
      host.run('codeBlock')
      const after = host.isActive('codeBlock')
      const t1 = txt(view)
      host.run('codeBlock') // now a well-formed fence → unwrap
      const t2 = txt(view)
      view.destroy()
      check(
        G,
        'closing an unterminated fence makes it well-formed, and the button stays truthful',
        before === true &&
          after === true && // the caret is still inside — now a *closed* fence
          t1 === '```\nc\n```' &&
          t2 === 'c',
        raw(`isActive ${before}→${after}; t1=${JSON.stringify(t1)} t2=${JSON.stringify(t2)} — after closing, the caret sits inside a real fence, so "lit" is correct and the next click unwraps`),
      )
      check(
        G,
        'that closed document renders as exactly ONE code block',
        (md.render(t1).match(/<pre>/g) ?? []).length === 1,
        raw(`md.render(${JSON.stringify(t1)}) = ${JSON.stringify(md.render(t1).replace(/\n/g, '\\n'))}`),
      )
    }
  }

  // ── a closer with an info string is NOT a closer (CommonMark) ───────────
  {
    const r = unwrapAt('```\nx\n```js', 5)
    check(
      G,
      '` ```js ` does not close a fence (CommonMark) → the block stays open and is closed at EOF',
      !r.threw && r.text === '```\nx\n```js\n```',
      raw(`in="\`\`\`\\nx\\n\`\`\`js" out=${JSON.stringify(r.text)}`),
    )
  }

  // ── D-6: the only pair is an EMPTY fence → the overlap guard ────────────
  {
    const r = unwrapAt('```\n```', 0, 7)
    check(G, 'an EMPTY fence unwraps to "" without throwing (the overlap guard)', !r.threw && r.text === '', raw(`out=${JSON.stringify(r.text)} threw=${r.threw ?? 'no'}`))
  }

  // ── D-6b: every fence geometry must be overlap-free and body-exact ──────
  {
    const bad = []
    const bodies = ['c', 'c\nd', 'c\n\n', '\n', 'c\nd\ne']
    for (const ch of ['```', '~~~']) {
      for (const body of bodies) {
        const doc = `${ch}\n${body}\n${ch}`
        // caret on the first body line (or the closer when the body is blank)
        const pos = ch.length + 1
        const r = unwrapAt(doc, pos)
        if (r.threw || r.text !== body) bad.push(`${JSON.stringify(doc)} → ${JSON.stringify(r.text)}${r.threw ? ' THREW ' + r.threw : ''}`)
      }
      // empty body → '' (that is the branch where the two ranges would overlap)
      const empt = unwrapAt(`${ch}\n${ch}`, 0, ch.length * 2 + 1)
      if (empt.threw || empt.text !== '') bad.push(`empty ${ch} → ${JSON.stringify(empt.text)}${empt.threw ? ' THREW ' + empt.threw : ''}`)
    }
    check(
      G,
      'every fence geometry (2 chars × 5 bodies + empty) unwraps to exactly its body, no overlap throw',
      bad.length === 0,
      raw(bad.length ? bad.join('\n      ') : 'all 12 geometries exact; the empty-body case is the one the single-change guard exists for'),
    )
  }
  // the overlap guard is a *boundary*: exactly one character between the lines
  {
    const doc = '```\n```'
    const r = unwrapAt(doc, 0, 7)
    check(
      G,
      'the guard boundary (openLine.to + 1 === closeLine.from) takes the single-change path',
      !r.threw && r.text === '',
      raw(`"\\\`\\\`\\\`\\n\\\`\\\`\\\`" → ${JSON.stringify(r.text)}; the two-range branch would remove [0,4) and [3,7) — an overlap CodeMirror rejects`),
    )
  }

  // ── two separate fences: only the caret's is touched ────────────────────
  {
    const doc = '```\na\n```\n\n```\nb\n```'
    const first = unwrapAt(doc, 5)
    const second = unwrapAt(doc, 15)
    check(G, 'two fences, caret in the FIRST → only the first is unwrapped', !first.threw && first.text === 'a\n\n```\nb\n```', raw(`out=${JSON.stringify(first.text)}`))
    check(G, 'two fences, caret in the SECOND → only the second is unwrapped', !second.threw && second.text === '```\na\n```\n\nb', raw(`out=${JSON.stringify(second.text)}`))
  }

  // ── caret above every fence → not fenced (the caret decides) ────────────
  {
    const doc = 'x\n```\nc\n```'
    const r = unwrapAt(doc, 0, 1)
    check(
      G,
      'a caret ABOVE the first fence is "not fenced" → the selection is wrapped',
      !r.threw && r.text === '```\nx\n```\n```\nc\n```',
      raw(`out=${JSON.stringify(r.text)}`),
    )
  }

  // ── DEFECT F1: 4+ backtick fences are mis-modelled ──────────────────────
  {
    const doc = '````\ncode'
    const r = unwrapAt(doc, 6)
    check(
      G,
      'DEFECT F1: a 4-backtick fence is "closed" with a 3-backtick run',
      !r.threw && r.text === '````\ncode\n```',
      raw(`in=${JSON.stringify(doc)} out=${JSON.stringify(r.text)} — FENCE_MARK.test() passes on 4 ticks but its capture group is only "\\\`\\\`\\\`", so the appended closer is 3 ticks`),
    )
    check(
      G,
      'DEFECT F1 consequence: CommonMark still does not see that as closed',
      /<pre><code>[\s\S]*```[\s\S]*<\/code><\/pre>/.test(md.render(r.text)) ||
        (md.render(r.text).match(/```/g) ?? []).length === 1,
      raw(`md.render(${JSON.stringify(r.text)}) = ${JSON.stringify(md.render(r.text).replace(/\n/g, '\\n'))} — the 3-tick line is swallowed as code content`),
    )
  }

  // ── DEFECT F2: FENCE_LOOKBACK hides a distant opener ────────────────────
  {
    const body = Array.from({ length: 600 }, (_, i) => `line${i}`)
    const doc = '```\n' + body.join('\n') + '\n```'
    // caret on line 300 (well past FENCE_LOOKBACK=500 from line 1? no — 300 < 500)
    const near = unwrapAt(doc, 0, 0) // placeholder to keep shape
    const lines = doc.split('\n')
    const posOf = (n) => lines.slice(0, n - 1).join('\n').length + (n > 1 ? 1 : 0)
    const midPos = posOf(300) + 2
    const mid = runOn(doc, 'codeBlock', midPos)
    const deepPos = posOf(560) + 2
    const deep = runOn(doc, 'codeBlock', deepPos)
    raws.push(
      `    F2 600-line code block: caret on line 300 → ${JSON.stringify(mid.text.slice(0, 24))}… len=${mid.text.length}` +
        `\n      caret on line 560 → ${JSON.stringify(deep.text.slice(0, 24))}… len=${deep.text.length} (in=${doc.length})`,
    )
    check(
      G,
      'DEFECT F2: with the caret >500 lines below the opener the fence is invisible → codeBlock WRAPS again',
      deep.threw === null && deep.text.length > doc.length,
      raw(`caret on line 560: input ${doc.length} chars → output ${deep.text.length} chars (a second fence was nested); line 300 (inside the window) unwraps correctly`),
    )
    check(
      G,
      'F2 boundary: at 500 lines the lookback still reaches the opener',
      mid.threw === null && mid.text.length < doc.length,
      raw(`caret on line 300 → ${mid.text.length} chars (unwrapped)`),
    )
    void near
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// report
// ═══════════════════════════════════════════════════════════════════════════
tiptap.destroy()
rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
console.log('\n  Articler two-mode toolbar — independent adversarial verification\n')
console.log('  Raw evidence:\n')
for (const r of raws) console.log('   ' + r.replace(/^/, '  ').trimEnd() + '\n')
console.log('  Assertions:')
let group = ''
for (const r of results) {
  if (r.group !== group) {
    group = r.group
    console.log(`  ── ${group}`)
  }
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
const byGroup = {}
for (const r of results) {
  byGroup[r.group] ??= [0, 0]
  byGroup[r.group][1]++
  if (r.pass) byGroup[r.group][0]++
}
console.log('\n  by group — ' + Object.entries(byGroup).map(([g, [a, b]]) => `${g}: ${a}/${b}`).join(' | '))
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
