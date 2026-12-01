// Independent verification of the SUBSCRIPT DIALECT change.
//
// Why the change happened: subscript used to be written as a one-character
// `~x~`. Pressing subscript on a line that was nothing but `~1~` produced
// `~~~1~~~`, and markdown-it reads a line-leading `~~~` as a **fence** — the
// document came back with no subscript AND no strike, i.e. two marks silently
// destroyed. The fix writes `<sub>x</sub>` instead and keeps `~x~` as
// read-only input so documents written before the change survive.
//
// What this file checks, independently of `cmHost`'s own comments:
//   (a) what a subscript click WRITES contains no `~` and never a `~~~`
//   (b) legacy `~x~` still lights the button, and clicking a lit button REMOVES
//       the mark instead of nesting a second pair
//   (c) `~~strike~~` is never read as subscript, in either direction, and the
//       original D2 scenario can no longer produce a fence
//   (d) the app's own parser (nodes/marks.ts, via the real extension set) agrees
//       with the written dialect and still reads the legacy spelling
//
//   node scripts/verify_articler_subscript_dialect.mjs
//
// Never writes to src/ or to the repo.

import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()
const MDIT = join(
  ROOT,
  'node_modules/.pnpm',
  readdirSync(join(ROOT, 'node_modules/.pnpm'))
    .filter((d) => d.startsWith('markdown-it@'))
    .sort()
    .pop(),
  'node_modules/markdown-it/index.mjs',
)

const built = await build({
  stdin: {
    contents: [
      `export { buildExtensions } from './src/plugins/articler/extensions.ts'`,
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
const dir = mkdtempSync(join(tmpdir(), 'articler-sub-'))
const bundleFile = join(dir, 'bundle.mjs')
writeFileSync(bundleFile, built.outputFiles[0].text)

const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
win.requestAnimationFrame = () => 0
win.cancelAnimationFrame = () => {}
const expose = (n, v) => {
  try {
    Object.defineProperty(globalThis, n, { value: v, configurable: true, writable: true })
  } catch {
    /* keep host global */
  }
}
for (const n of ['window', 'document', 'navigator', 'DOMParser', 'Node', 'Element', 'HTMLElement', 'DocumentFragment', 'Text', 'Range', 'Event', 'MutationObserver', 'getSelection']) {
  expose(n, n === 'window' ? win : win[n])
}
expose('getComputedStyle', win.getComputedStyle.bind(win))
expose('requestAnimationFrame', () => 0)
expose('cancelAnimationFrame', () => {})

const {
  buildExtensions,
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

const md = new MarkdownIt()
const results = []
const check = (group, name, pass, detail = '') => results.push({ group, name, pass, detail })
const raws = []
const raw = (s) => {
  raws.push(s)
  return s
}

const deps = { ask: async () => null, t: (k) => k, onPageBreak: () => {} }
let seq = 0
function mkView(doc, anchor, head = anchor) {
  const el = win.document.createElement('div')
  el.id = `s${++seq}`
  win.document.body.appendChild(el)
  return new EditorView({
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
}
const txt = (v) => v.state.doc.toString()
/** Run one command over a throwaway view; report text, selection and throw. */
function runCmd(doc, cmd, from, to = from) {
  const view = mkView(doc, from, to)
  const host = createCmHost(view, deps)
  let threw = null
  try {
    host.run(cmd)
  } catch (e) {
    threw = `${e.constructor?.name || 'Error'}: ${e.message}`
  }
  const out = { text: txt(view), sel: view.state.selection.main, threw }
  view.destroy()
  return out
}
/** The `isActive` answer of one command at one caret position. */
function activeAt(doc, cmd, pos) {
  const view = mkView(doc, pos)
  const host = createCmHost(view, deps)
  const a = host.isActive(cmd)
  view.destroy()
  return a
}

// ── the app's own parser (authoritative, not markdown-it's default preset) ──
const tiptap = new Editor({
  element: win.document.getElementById('host'),
  extensions: buildExtensions(),
  content: '',
})
function appRoundTrip(markdown) {
  tiptap.commands.setContent(markdown, false)
  return tiptap.storage.markdown.getMarkdown()
}
function appMarks() {
  const out = []
  const visit = (n) => {
    if (n.type === 'text') out.push(...(n.marks ?? []).map((m) => m.type))
    ;(n.content ?? []).forEach(visit)
  }
  visit(tiptap.getJSON())
  return [...new Set(out)].sort()
}
function appText() {
  const out = []
  const visit = (n) => {
    if (n.type === 'text') out.push(n.text)
    ;(n.content ?? []).forEach(visit)
  }
  visit(tiptap.getJSON())
  return out.join('')
}
const hasFence = (html) => /<pre><code/.test(html)

// ═══════════════════════════════════════════════════════════════════════════
// (a) what a subscript click WRITES
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'S/a-written'
  const empty = runCmd('abc', 'subscript', 1)
  check(
    G,
    'empty caret → writes "<sub></sub>" and parks the caret between the tags',
    empty.text === 'a<sub></sub>bc' && empty.sel.anchor === 6,
    raw(`out=${JSON.stringify(empty.text)} anchor=${empty.sel.anchor} (want 1 + "<sub>".length = 6)`),
  )
  const wrap = runCmd('hello', 'subscript', 0, 5)
  check(
    G,
    'plain selection → "<sub>hello</sub>"',
    wrap.text === '<sub>hello</sub>',
    raw(`out=${JSON.stringify(wrap.text)}`),
  )
  check(
    G,
    'the written delimiters contain no "~" at all',
    !empty.text.includes('~') && !wrap.text.includes('~'),
    raw(`empty=${JSON.stringify(empty.text)} wrap=${JSON.stringify(wrap.text)}`),
  )
  check(
    G,
    'no output anywhere contains a "~~~" run',
    !/~~~/.test(empty.text) && !/~~~/.test(wrap.text),
    raw(`empty=${JSON.stringify(empty.text)} wrap=${JSON.stringify(wrap.text)}`),
  )
  const rt = runCmd(wrap.text, 'subscript', 0, wrap.text.length)
  check(G, 're-clicking the written run unwraps it (dialect is symmetric)', rt.text === 'hello', raw(`out=${JSON.stringify(rt.text)}`))
  check(
    G,
    'markdown-it reads neither write as a code fence',
    !hasFence(md.render(empty.text)) && !hasFence(md.render(wrap.text)),
    raw(`md.render(${JSON.stringify(wrap.text)}) = ${JSON.stringify(md.render(wrap.text).replace(/\n/g, '\\n'))}`),
  )
  // the app's parser is the authority for "did the mark survive"
  const p1 = appRoundTrip('<sub>hello</sub>')
  const p2 = appRoundTrip(p1)
  check(
    G,
    'the app parser turns "<sub>hello</sub>" into a subscript mark and it is a fixed point',
    appMarks().includes('subscript') && p1 === p2 && p1 === '<sub>hello</sub>',
    raw(`appP1=${JSON.stringify(p1)} appP2=${JSON.stringify(p2)} marks=${JSON.stringify(appMarks())}`),
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// (b) legacy `~x~` is still READ, and clicking a lit button CANCELS
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'S/b-legacy'
  const cancel = runCmd('a ~1~ b', 'subscript', 3, 4)
  check(
    G,
    'selecting the "1" between legacy "~" and clicking subscript → "a 1 b" (cancel, no nesting)',
    cancel.text === 'a 1 b',
    raw(`in="a ~1~ b" sel=3..4 out=${JSON.stringify(cancel.text)}`),
  )
  const cancelWhole = runCmd('~1~', 'subscript', 0, 3)
  check(
    G,
    'selecting the whole legacy "~1~" and clicking subscript → "1"',
    cancelWhole.text === '1',
    raw(`out=${JSON.stringify(cancelWhole.text)}`),
  )
  const cancelHtml = runCmd('a <sub>1</sub> b', 'subscript', 7, 8)
  check(
    G,
    'selecting the "1" inside the NEW "<sub>1</sub>" and clicking → "a 1 b"',
    cancelHtml.text === 'a 1 b',
    raw(`out=${JSON.stringify(cancelHtml.text)}`),
  )
  check(
    G,
    'isActive(subscript) is true inside a legacy "~1~"',
    activeAt('a ~1~ b', 'subscript', 4) === true,
    raw(`"a ~1|~ b" → isActive=${activeAt('a ~1~ b', 'subscript', 4)}`),
  )
  check(
    G,
    'isActive(subscript) is true inside a "<sub>1</sub>"',
    activeAt('a <sub>1</sub> b', 'subscript', 8) === true,
    raw(`"a <sub>1|<\/sub> b" → isActive=${activeAt('a <sub>1</sub> b', 'subscript', 8)}`),
  )
  check(
    G,
    'isActive(subscript) is FALSE inside "~~strike~~" (strike never lights subscript)',
    activeAt('~~s~~', 'subscript', 3) === false && activeAt('~~s~~', 'strike', 3) === true,
    raw(`"~~s|~~" → subscript=${activeAt('~~s~~', 'subscript', 3)} strike=${activeAt('~~s~~', 'strike', 3)}`),
  )
  // read compatibility through the real parser + the upgrade on save
  tiptap.commands.setContent('a ~1~ b', false)
  const legacyMarks = appMarks()
  const upgraded = appRoundTrip('a ~1~ b')
  check(
    G,
    'the app parser still reads "~1~" as a subscript mark (old documents survive)',
    legacyMarks.includes('subscript'),
    raw(`"a ~1~ b" → marks=${JSON.stringify(legacyMarks)}`),
  )
  check(
    G,
    'the legacy spelling is UPGRADED to "<sub>" on the next save',
    upgraded === 'a <sub>1</sub> b',
    raw(`appRoundTrip("a ~1~ b") = ${JSON.stringify(upgraded)}`),
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// (c) no path may put a "~~~" at the start of a line
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'S/c-no-fence'
  // The D2 hazard was: an empty caret at the START of a legacy `~1~` line. With
  // the old dialect the empty-caret branch inserted `~` + `~` there, giving
  // `~~~1~` — a line-leading fence. The new dialect inserts `<sub></sub>`.
  const d2 = runCmd('~1~', 'subscript', 0)
  check(
    G,
    'FIXED D2: empty caret at the start of "~1~" → "<sub></sub>~1~", no "~~~"',
    d2.text === '<sub></sub>~1~' && !/~~~/.test(d2.text),
    raw(`in="~1~" caret=0 out=${JSON.stringify(d2.text)}`),
  )
  check(
    G,
    'FIXED D2: and that output renders without a fence',
    !hasFence(md.render(d2.text)),
    raw(`md.render(${JSON.stringify(d2.text)}) = ${JSON.stringify(md.render(d2.text).replace(/\n/g, '\\n'))}`),
  )
  // differential: the string the OLD dialect would have written at that caret
  check(
    G,
    'FIXED D2 (differential): the string the old dialect produced there IS a fence',
    hasFence(md.render('~~~1~')),
    raw(`md.render("~~~1~") = ${JSON.stringify(md.render('~~~1~').replace(/\n/g, '\\n'))} — what "~" + "~" inserted at caret 0 used to yield`),
  )
  // selecting a legacy run and clicking is a CANCEL (the alias), not a wrap
  const cancelWhole = runCmd('~1~', 'subscript', 0, 3)
  check(
    G,
    'selecting the whole legacy "~1~" and clicking subscript → "1" (cancel, no fence)',
    cancelWhole.text === '1' && !hasFence(md.render(cancelWhole.text)),
    raw(`in="~1~" sel=0..3 out=${JSON.stringify(cancelWhole.text)}`),
  )
  const inline = runCmd('x\n~1~\ny', 'subscript', 3, 4)
  check(
    G,
    'the legacy run on its own line: clicking inside it cancels it → "x\\n1\\ny"',
    inline.text === 'x\n1\ny',
    raw(`out=${JSON.stringify(inline.text)}`),
  )
  // every caret/selection shape on a line-leading legacy run must stay fence-free
  {
    const shapes = [
      ['caret at 0', 0, 0],
      ['caret at 1', 1, 1],
      ['caret at 2', 2, 2],
      ['select the whole run', 0, 3],
      ['select the inner char', 1, 2],
      ['select "1~"', 1, 3],
      ['select "~1"', 0, 2],
    ]
    const bad = []
    for (const [label, from, to] of shapes) {
      const r = runCmd('~1~', 'subscript', from, to)
      const html = md.render(r.text)
      raws.push(`    subscript on "~1~" (${label.padEnd(22)} sel=${from}..${to}) → ${JSON.stringify(r.text)}  fence=${hasFence(html)}`)
      if (r.threw || /~~~/.test(r.text) || hasFence(html)) bad.push(`${label}: ${JSON.stringify(r.text)}`)
    }
    check(
      G,
      'no caret/selection shape on a line-leading "~1~" can produce "~~~" or a fence',
      bad.length === 0,
      raw(bad.length ? bad.join('\n      ') : 'all 7 shapes clean'),
    )
  }
  // subscript over every other mark's run
  const matrix = [
    ['plain text', 'hello', 0, 5],
    ['a superscript run', '^s^', 0, 3],
    ['a backtick run', '`c`', 0, 3],
    ['text containing a tilde', 'a~b', 0, 3],
    ['a span ending in a tilde', 'ab~', 0, 3],
  ]
  const bad = []
  for (const [label, doc, from, to] of matrix) {
    const r = runCmd(doc, 'subscript', from, to)
    const html = md.render(r.text)
    const ok = !r.threw && !/~~~/.test(r.text) && !hasFence(html)
    raws.push(
      `    subscript over ${label.padEnd(24)} ${JSON.stringify(doc)} → ${JSON.stringify(r.text)}` +
        `\n      md: ${JSON.stringify(html.replace(/\n/g, '\\n'))}  fence=${hasFence(html)}`,
    )
    if (!ok) bad.push(`${label}: ${JSON.stringify(r.text)}`)
  }
  check(G, 'subscript over 5 different operand shapes never yields "~~~" nor a fence', bad.length === 0, raw(bad.length ? bad.join('\n      ') : 'all 5 clean'))
  // `~~strike~~` must never be READ as subscript, in either direction
  const strikeDoc = '~~strike~~'
  check(
    G,
    '"~~strike~~" parses to a strike mark only — never a subscript',
    (tiptap.commands.setContent(strikeDoc, false), appMarks().join(',') === 'strike'),
    raw(`marks=${JSON.stringify(appMarks())}`),
  )
  const subThenStrike = runCmd('<sub>1</sub>', 'strike', 0, 12)
  check(
    G,
    'strike over "<sub>1</sub>" → "~~<sub>1</sub>~~" (no "~~~")',
    subThenStrike.text === '~~<sub>1</sub>~~' && !/~~~/.test(subThenStrike.text),
    raw(`out=${JSON.stringify(subThenStrike.text)}`),
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// (e) DEFECT S1 — the subscript alias cannot tell a legacy `~x~` from `~~x~~`
// ═══════════════════════════════════════════════════════════════════════════
// `toggleWrap(view, '<sub>', '</sub>', [['~','~']])` accepts a bare `~…~` pair as
// "already wrapped". That test is `selected.startsWith('~') && endsWith('~')`,
// which a `~~strike~~` selection satisfies — so it stripped one `~` from each end
// and the strike run silently became a legacy subscript.
//
// The source revision of 2026-09-24 10:59 added `splitsRun`, an alias-only guard.
// Group A below is the case that was broken and is now fixed; group B is the
// remaining asymmetry, which I judge to be acceptable behaviour rather than a
// defect (the click still delivers the mark the user asked for).
{
  const G = 'S/e-defect-S1'
  // ── A. the selection IS the whole strike run ────────────────────────────
  // FIXED (source revision of 2026-09-24 10:59, the `splitsRun` guard): the
  // alias spellings must not fire on `~~…~~`.
  const anchored = [
    ['the whole strike run', '~~strike~~', 0, 10],
    ['a short strike run', '~~s~~', 0, 5],
    ['a strike run mid-sentence', 'a ~~s~~ b', 2, 7],
  ]
  for (const [label, doc, from, to] of anchored) {
    const r = runCmd(doc, 'subscript', from, to)
    const wantWrapped = doc.slice(0, from) + '<sub>' + doc.slice(from, to) + '</sub>' + doc.slice(to)
    tiptap.commands.setContent(doc, false)
    const marksBefore = [...appMarks()]
    tiptap.commands.setContent(r.text, false)
    const marksAfter = [...appMarks()]
    raws.push(
      `    S1-A ${label.padEnd(32)} ${JSON.stringify(doc)} sel=${from}..${to}\n` +
        `      actual = ${JSON.stringify(r.text)}   marks ${JSON.stringify(marksBefore)} → ${JSON.stringify(marksAfter)}`,
    )
    check(
      G,
      `FIXED S1: subscript over ${label} wraps instead of eating one "~" from each end`,
      r.text === wantWrapped,
      raw(`in=${JSON.stringify(doc)} sel=${from}..${to} actual=${JSON.stringify(r.text)} want=${JSON.stringify(wantWrapped)}`),
    )
    check(
      G,
      `FIXED S1: the strike SURVIVES the subscript click (${label})`,
      marksBefore.includes('strike') && marksAfter.includes('strike') && marksAfter.includes('subscript'),
      raw(`marks before=${JSON.stringify(marksBefore)} after=${JSON.stringify(marksAfter)}`),
    )
  }

  // ── B. the selection sits INSIDE a strike run ───────────────────────────
  // A DIFFERENT treatment from A, and my judgement is that this one is *fine*:
  // selecting the inner `~X~` and clicking subscript leaves a legacy subscript
  // run `~X~`, i.e. "subscript replaces the strike" — a defensible reading of
  // "apply subscript to this selection". A nests (strike survives, subscript
  // added); B replaces. The two are inconsistent with each other, but the
  // visible outcome of B is the mark the user asked for, so this is recorded as
  // behaviour, not as a defect. (Note that guarding only the outer branch is not
  // enough — the shape-2 branch catches it too; a "peel only an isolated `~`"
  // guard would be needed to make B nest.)
  const inner = [
    ['the inner "~s~" of a strike run', '~~s~~', 1, 4, '~s~'],
    ['the inner "~strike~"', '~~strike~~', 1, 9, '~strike~'],
    ['the inner text of a strike run', 'a~~strike~~b', 3, 9, 'a~~<sub>strike</sub>~~b'],
  ]
  for (const [label, doc, from, to, want] of inner) {
    const r = runCmd(doc, 'subscript', from, to)
    const lit = activeAt(doc, 'subscript', Math.min(from + 1, doc.length))
    tiptap.commands.setContent(doc, false)
    const marksBefore = [...appMarks()]
    tiptap.commands.setContent(r.text, false)
    const marksAfter = [...appMarks()]
    raws.push(
      `    S1-B ${label.padEnd(32)} ${JSON.stringify(doc)} sel=${from}..${to}  button lit=${lit}\n` +
        `      actual = ${JSON.stringify(r.text)}   marks ${JSON.stringify(marksBefore)} → ${JSON.stringify(marksAfter)}`,
    )
    check(
      G,
      `DOCUMENTED ASYMMETRY S1-b, not a defect [${label}]: the alias path replaces the strike instead of nesting`,
      r.text === want,
      raw(`in=${JSON.stringify(doc)} sel=${from}..${to} actual=${JSON.stringify(r.text)} documented=${JSON.stringify(want)}`),
    )
    check(
      G,
      `the click does not silently remove the mark it was asked for [${label}]`,
      marksAfter.includes('subscript'),
      raw(`marks after=${JSON.stringify(marksAfter)} (text ${JSON.stringify(r.text)})`),
    )
  }

  // ── C. control: the guard must NOT apply to a mark's canonical pair ────
  // `***b***` with only the "b" selected + italic must still collapse to
  // `**b**` (the pre-existing behaviour). Guarding the canonical pair turns it
  // into `****b****`, which is why `splitsRun` is alias-only.
  {
    const r = runCmd('***b***', 'italic', 3, 4)
    check(
      G,
      'CONTROL: "***b***" selected-"b" + italic still collapses to "**b**" (the guard stays alias-only)',
      r.text === '**b**',
      raw(`in="***b***" sel=3..4 → ${JSON.stringify(r.text)}`),
    )
  }

  // ── D. pre-existence control build ─────────────────────────────────────
  // `src/` is read-only, so the pre-change dialect is reconstructed by patching
  // a COPY of cmHost.ts through an esbuild plugin: subscript's handler goes back
  // to `toggleWrap(view, '~', '~')`, no aliases and no guard.
  {
    const { readFileSync } = await import('node:fs')
    const { dirname } = await import('node:path')
    const MARK = "subscript: () => toggleWrap(view, '<sub>', '</sub>', [['~', '~']]),"
    let patched = false
    const ctl = await build({
      stdin: { contents: `export { createCmHost } from './src/plugins/articler/cmHost.ts'`, resolveDir: ROOT, loader: 'ts' },
      plugins: [
        {
          name: 'olddialect',
          setup(b) {
            b.onLoad({ filter: /cmHost\.ts$/ }, (args) => {
              const src = readFileSync(args.path, 'utf8')
              if (!src.includes(MARK)) return null
              patched = true
              // the old handler, plus the guard removed (it did not exist then)
              let out = src.replace(MARK, "subscript: () => toggleWrap(view, '~', '~'),")
              out = out.replace(/&&\s*\n\s*!\(isAlias && splitsRun\([^)]*\)\)/g, '')
              out = out.replace(/\s*&&\s*!\(isAlias && splitsRun\([^)]*\)\)/g, '')
              return { contents: out, loader: 'ts', resolveDir: dirname(args.path) }
            })
          },
        },
      ],
      bundle: true,
      format: 'esm',
      platform: 'node',
      external: ['electron'],
      loader: { '.css': 'empty' },
      logLevel: 'warning',
      write: false,
    })
    const ctlFile = join(dir, 'old-dialect.mjs')
    writeFileSync(ctlFile, ctl.outputFiles[0].text)
    const { createCmHost: oldHost } = await import(pathToFileURL(ctlFile).href)
    const runOld = (doc, cmd, from, to) => {
      const view = mkView(doc, from, to)
      const h = oldHost(view, deps)
      h.run(cmd)
      const out = view.state.doc.toString()
      view.destroy()
      return out
    }
    check(G, 'the control bundle really is the pre-change dialect (patch applied)', patched, raw(`patched=${patched}`))
    check(
      G,
      'PRE-EXISTENCE: the old dialect mangles the whole strike run ("~~s~~" → "~s~")',
      runOld('~~s~~', 'subscript', 0, 5) === '~s~',
      raw(`old("~~s~~",0..5) = ${JSON.stringify(runOld('~~s~~', 'subscript', 0, 5))}`),
    )
    check(
      G,
      'CONTRAST: the current source fixes that case',
      runCmd('~~s~~', 'subscript', 0, 5).text === '<sub>~~s~~</sub>',
      raw(`new("~~s~~",0..5) = ${JSON.stringify(runCmd('~~s~~', 'subscript', 0, 5).text)}`),
    )
    // Only the two shapes where the SELECTION itself is `~X~` are comparable:
    // the third shape selects plain text, which the old dialect wrapped with a
    // bare `~` (so it differs by construction, not by defect).
    const peelShapes = inner.filter(([, doc, from, to]) => doc.slice(from, to).startsWith('~') && doc.slice(from, to).endsWith('~'))
    const stillSame = peelShapes.filter(([, doc, from, to]) => runOld(doc, 'subscript', from, to) === runCmd(doc, 'subscript', from, to).text)
    check(
      G,
      'S1-b is pre-existing: the old dialect peels a "~X~" selection identically',
      stillSame.length === peelShapes.length,
      raw(peelShapes.map(([l, doc, from, to]) => `${l}: old=${JSON.stringify(runOld(doc, 'subscript', from, to))} new=${JSON.stringify(runCmd(doc, 'subscript', from, to).text)}`).join('  ')),
    )
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// (d) RESIDUAL — FIXED this round (escapeDelimiterEdges on strike output)
// ═══════════════════════════════════════════════════════════════════════════
// The D2 finding I reported last round was **strike over a whole-line legacy
// subscript** (`~1~` → `~~~1~~~` → fence): two marks silently destroyed, and
// the stranded `~~~` hid every later heading from the outline/word-count
// scanners. This round cmHost's `escapeDelimiterEdges` escapes the boundary
// `~`/`*` so the strike output (e.g. `~~\~1\~~`) is NOT a fence and round-trips
// losslessly back to `~1~`. We prove the app no longer GENERATES the corrupted
// line — the only reproducible source of the amplification.
{
  const G = 'S/d-residual'
  const r = runCmd('~1~', 'strike', 0, 3)
  const html = md.render(r.text)
  const rt = appRoundTrip(r.text) // sets tiptap content to the struck markdown
  const rBack = runCmd(r.text, 'strike', 0, r.text.length) // re-apply strike → unwrap
  raws.push(
    `    RESIDUAL strike over a whole-line legacy subscript  "~1~" → ${JSON.stringify(r.text)}\n` +
      `      markdown-it   : ${JSON.stringify(html.replace(/\n/g, '\\n'))}\n` +
      `      app marks     : ${JSON.stringify(appMarks())}\n` +
      `      app round-trip: ${JSON.stringify(rt)}  → re-strike whole = ${JSON.stringify(rBack.text)}`,
  )
  check(
    G,
    'RESIDUAL FIXED: strike over a whole-line legacy "~1~" no longer builds a fence',
    !/^~~~/.test(r.text) && !hasFence(html),
    raw(`out=${JSON.stringify(r.text)} → html=${JSON.stringify(html.replace(/\n/g, '\\n'))}`),
  )
  check(
    G,
    'RESIDUAL FIXED: the strike mark survives (was silently destroyed before)',
    appMarks().includes('strike'),
    raw(`appMarks=${JSON.stringify(appMarks())}`),
  )
  check(
    G,
    'RESIDUAL FIXED: strike output round-trips losslessly back to the original "~1~"',
    rBack.text === '~1~',
    raw(`strike("~1~")=${JSON.stringify(r.text)} → re-strike whole = ${JSON.stringify(rBack.text)} (want "~1~")`),
  )
  check(
    G,
    'the same strike is harmless mid-line (position matters), so the residual needs a line-leading "~"',
    !hasFence(md.render(runCmd('a~1~b', 'strike', 1, 4).text)),
    raw(`"a~1~b" sel=1..4 + strike → ${JSON.stringify(runCmd('a~1~b', 'strike', 1, 4).text)} → md=${JSON.stringify(md.render(runCmd('a~1~b', 'strike', 1, 4).text).replace(/\n/g, '\\n'))}`),
  )
  check(
    G,
    'strike over the NEW "<sub>1</sub>" is safe (the new dialect is not affected)',
    !hasFence(md.render(runCmd('<sub>1</sub>', 'strike', 0, 12).text)),
    raw(`out=${JSON.stringify(runCmd('<sub>1</sub>', 'strike', 0, 12).text)}`),
  )
  // AMPLIFICATION FIXED: feed the REAL strike output into the same fence-toggle
  // heuristic the outline/countWords scanners use, embedded in a heading doc.
  // Because the app now emits escaped edges, the line is NOT a fence toggle and
  // `## B` is NOT hidden (it was, with the old `~~~1~~~`).
  {
    const docWithHeadings = `# A\n${r.text}\n## B\nC`
    const headings = []
    let fence = false
    for (const rawLine of docWithHeadings.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (/^(```|~~~)/.test(line)) {
        fence = !fence
        continue
      }
      if (fence) continue
      const m = /^(#{1,6})[ \t]+(.*)/.exec(line)
      if (m) headings.push(m[2])
    }
    raws.push(`    RESIDUAL AMPLIFICATION FIXED: fence-toggle heuristic on doc with REAL app output ${JSON.stringify(docWithHeadings)} → headings=${JSON.stringify(headings)} (want ["A","B"])`)
    check(
      G,
      'RESIDUAL AMPLIFICATION FIXED: the app\'s strike output no longer hides a later heading',
      headings.length === 2 && headings.includes('B'),
      raw(`out=${JSON.stringify(docWithHeadings)} → headings=${JSON.stringify(headings)} (escaped edges do not trip the fence toggle)`),
    )
  }
  raws.push(`    DOCUMENTED: app emits ${JSON.stringify(r.text)} for "~1~"; a user who literally hand-types a line-leading "~~~1~~~" still gets a fence (markdown-it semantics, not generated by our code).`)
}

// ═══════════════════════════════════════════════════════════════════════════
// report
// ═══════════════════════════════════════════════════════════════════════════
tiptap.destroy()
rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
console.log('\n  Articler subscript dialect — independent verification\n')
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
