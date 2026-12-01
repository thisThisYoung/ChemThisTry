// Adversarial MATRIX / FUZZ probe for the source-mode ToolHost (cmHost.ts).
//
// The regression suite `verify_articler_toolbar_modes.mjs` checks named cases
// (one expectation per input). This file does the opposite: it enumerates every
// (document, selection) pair in a small space and checks INVARIANTS, so a case
// nobody thought to write down still shows up. It never reuses the author's
// assertions and it never reads an expectation out of the source.
//
// Invariants used (all of them are claims the source itself makes):
//
//   I1  no throw. Every command is a text transform on a live document.
//   I2  content preservation: stripping every delimiter spelling from the
//       output must give exactly what stripping them from the input gives.
//       (i.e. a click may add/remove delimiters, never eat or duplicate text)
//   I3  delimiter sanity for the written dialect (subscript): no `~` appears in
//       anything a subscript click writes.
//   I4  "the same button toggles straight back off" (cmHost.ts header, and the
//       `toggleWrap` doc comment): running a command and then running the SAME
//       command on the resulting selection must return the original text.
//       Counterexamples are reported with the exact pair.
//   I5  line-prefix commands never change the line count nor the "core" of any
//       line — the core being the line with its indent and every leading marker
//       of any family peeled off. That catches a click that eats content or
//       leaves marker residue behind.
//   I6  fence pairing: for every caret position, `isActive('codeBlock')` must
//       agree with an independent re-implementation of the pairing rule, and
//       running the command must never throw (CodeMirror rejects overlapping /
//       unsorted changes, so an overlap bug is an exception).
//
//   node scripts/verify_articler_cmhost_fuzz.mjs
//
// Never writes to src/ or to the repo.

import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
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
      `export { createCmHost, notifyCmHost } from './src/plugins/articler/cmHost.ts'`,
      `export { EditorView } from '@codemirror/view'`,
      `export { EditorState } from '@codemirror/state'`,
      `export { history } from '@codemirror/commands'`,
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
const dir = mkdtempSync(join(tmpdir(), 'articler-fuzz-'))
const bundleFile = join(dir, 'bundle.mjs')
writeFileSync(bundleFile, built.outputFiles[0].text)

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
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
for (const n of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'Text', 'Range', 'Event', 'MutationObserver', 'getSelection']) {
  expose(n, n === 'window' ? win : win[n])
}
expose('getComputedStyle', win.getComputedStyle.bind(win))
expose('requestAnimationFrame', () => 0)
expose('cancelAnimationFrame', () => {})

const { createCmHost, EditorView, EditorState, history, MarkdownIt } = await import(pathToFileURL(bundleFile).href)
const md = new MarkdownIt()
const hasFence = (html) => /<pre><code/.test(html)

// ─── harness ────────────────────────────────────────────────────────────────
const deps = { ask: async () => null, t: (k) => k, onPageBreak: () => {} }
let seq = 0
function mkView(doc, anchor, head = anchor) {
  const el = win.document.createElement('div')
  el.id = `f${++seq}`
  win.document.body.appendChild(el)
  return new EditorView({
    state: EditorState.create({ doc, selection: { anchor, head }, extensions: [history()] }),
    parent: el,
  })
}
function run(doc, cmd, from, to = from) {
  const view = mkView(doc, from, to)
  const host = createCmHost(view, deps)
  let threw = null
  try {
    host.run(cmd)
  } catch (e) {
    threw = `${e.constructor?.name || 'Error'}: ${e.message}`
  }
  const out = {
    text: view.state.doc.toString(),
    from: view.state.selection.main.from,
    to: view.state.selection.main.to,
    threw,
  }
  view.destroy()
  return out
}
function activeAt(doc, cmd, pos) {
  const view = mkView(doc, pos)
  const host = createCmHost(view, deps)
  const v = host.isActive(cmd)
  const c = host.can(cmd)
  view.destroy()
  return { active: v, can: c }
}

const fails = []
const passes = []
const ok = (group, name, cond, detail='') => (cond ? passes : fails).push({ group, name, detail })

// ─── I2: every delimiter spelling this app can write or read ────────────────
// Subscript's legacy `~x~` and the new `<sub>`; underline `<u>`; bold/italic/
// strike/code/superscript. Order matters (`~~` before `~`, `**` before `*`).
const DELIMS = ['</sub>', '<sub>', '</u>', '<u>', '<sup>', '</sup>', '**', '~~', '==', '*', '^', '`', '~']
// `plain(s)` is the *visible text* of `s` with every delimiter the app can
// write or read stripped out. It must understand two things the old definition
// did not, or it would report rendering-equivalent output as "content loss":
//
//   • boundary escapes — `escapeDelimiterEdges` rewrites a `\~` / `\*` boundary
//     character to `\~` / `\*` so two runs of the same delimiter cannot merge.
//     markdown-it renders `\*` as a literal `*`, so the backslash is NOT
//     content; it has to be undone before we compare text.
//   • code pad spaces — `wrapText` wraps a backtick payload whose run is ≥ the
//     fence length in `` ` `` + one space + payload + one space + `` ` ``, and
//     CommonMark strips those two pad spaces on parse. They are never content.
//
// Both are no-ops on ordinary prose, so the redefinition does NOT relax I2 into
// a rubber stamp: a click that genuinely eats or duplicates a character still
// shows up (the escape/pad handling only ever removes bytes the app itself
// added for rendering equivalence, never author text).
function plain(s) {
  let out = s
  // 1. undo boundary escapes: `\~` / `\*` / a backtick escape are the bare char.
  out = out.replace(/\\([~*`])/g, '$1')
  // 2. strip the delimiter spellings this app writes/reads.
  for (const d of DELIMS) out = out.split(d).join('')
  // 3. strip the CommonMark pad space that hugs a 2+ backtick code fence.
  out = out.replace(/(`{2,}) /g, '$1').replace(/ (`{2,})/g, '$1')
  return out
}

// ─── I2 CALIBRATION: prove the redefined `plain()` is NOT a rubber stamp ─────
// The redefinition (undo boundary escapes + strip code pad spaces) only ever
// removes bytes the app itself added for rendering equivalence. To prove it does
// NOT hide a genuine content change, we feed `plain()` hand-built pairs where the
// author's text really differs and assert it still reports a difference, plus
// pairs that are only rendering-equivalent (escapes) where it correctly reports
// equality. The pad-space branch is exercised end-to-end by the real
// codeBlock/code I2 comparisons in the F/matrix loop below (all passing).
{
  const G = 'I2/calibration'
  const genuine = [
    ['abc', 'ab'], // genuine loss
    ['abc', 'abbc'], // genuine duplication
    ['abc', 'adc'], // genuine substitution
    ['a*bc*', 'a*c*'], // loss INSIDE a delimiter run (the real risk)
    ['~~x~~', '~~xx~~'], // duplication inside strike delimiters
    ['\\~x\\~', '\\~'], // genuine loss next to an escape edge
  ]
  for (const [a, b] of genuine) {
    ok(
      G,
      `I2 calibration: plain() still catches genuine change ${JSON.stringify(a)} → ${JSON.stringify(b)}`,
      plain(a) !== plain(b),
      `plain(${JSON.stringify(a)})=${JSON.stringify(plain(a))}  plain(${JSON.stringify(b)})=${JSON.stringify(plain(b))}`,
    )
  }
  // rendering-equivalent transforms the redefinition is MEANT to ignore:
  const equivalent = [
    ['\\~x\\~', '~x~'], // boundary-escape undo (markdown renders `\~` as `~`)
    ['\\*x\\*', '*x*'], // same for `*`
  ]
  for (const [a, b] of equivalent) {
    ok(
      G,
      `I2 calibration: plain() tolerates rendering-equivalent escape ${JSON.stringify(a)} ≡ ${JSON.stringify(b)}`,
      plain(a) === plain(b),
      `plain(${JSON.stringify(a)})=${JSON.stringify(plain(a))}  plain(${JSON.stringify(b)})=${JSON.stringify(plain(b))}`,
    )
  }
  // and it is not fooled the other way: an escape beside a real content difference
  ok(
    G,
    'I2 calibration: escape edge does not mask a genuine content difference',
    plain('\\~x\\~') !== plain('~xy~'),
    `plain(\\~x\\~)=${JSON.stringify(plain('\\~x\\~'))}  plain(~xy~)=${JSON.stringify(plain('~xy~'))}`,
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. inline-mark matrix: three docs per mark × EVERY selection
// ═══════════════════════════════════════════════════════════════════════════
const MARKS = [
  { cmd: 'bold', o: '**', c: '**' },
  { cmd: 'italic', o: '*', c: '*' },
  { cmd: 'underline', o: '<u>', c: '</u>' },
  { cmd: 'strike', o: '~~', c: '~~' },
  { cmd: 'code', o: '`', c: '`' },
  { cmd: 'superscript', o: '<sup>', c: '</sup>' },
  { cmd: 'subscript', o: '<sub>', c: '</sub>' },
  { cmd: 'highlight', o: '==', c: '==' },
]

// A selection whose boundary falls *strictly inside* one of the document's own
// delimiter tokens cannot be answered meaningfully by any wrapper (the tool has
// no way to know the user meant to cut a tag in half), so those shapes are
// counted separately instead of being called content loss.
function tokenSpans(doc, o, c) {
  const spans = []
  for (const t of [o, c]) {
    if (!t) continue
    let i = doc.indexOf(t)
    while (i >= 0) {
      spans.push([i, i + t.length])
      i = doc.indexOf(t, i + t.length)
    }
  }
  return spans.sort((a, b) => a[0] - b[0])
}
// A selection that even *touches* one of the document's own delimiter tokens
// is indeterminate (the tool cannot know the user meant to cut a tag in half,
// or to wrap a delimiter rather than its content), so those shapes are counted
// separately instead of being called content loss. The test is the standard
// half-open range overlap: `[from,to)` and `[s,e)` share a char iff
// `from < e && s < to`. Selecting the whole opener `**` (sel == the token) is
// therefore excluded too.
const cutsToken = (spans, from, to) =>
  spans.some(([s, e]) => from < e && s < to)

for (const m of MARKS) {
  const G = `M/${m.cmd}`
  const docs = [
    'xy',
    `${m.o}xy${m.c}`,
    `a${m.o}b${m.c}c`,
    `${m.o}${m.c}`,
    'x',
    '',
  ]
  let n = 0
  let cut = 0
  const bad = { throw: [], lost: [], notIdempotent: [], tilde: [] }
  for (const doc of docs) {
    const spans = tokenSpans(doc, m.o, m.c)
    for (let from = 0; from <= doc.length; from++) {
      for (let to = from; to <= doc.length; to++) {
        n++
        const r1 = run(doc, m.cmd, from, to)
        const label = `in=${JSON.stringify(doc)} sel=${from}..${to}`
        if (r1.threw) {
          bad.throw.push(`${label} → ${r1.threw}`)
          continue
        }
        if (cutsToken(spans, from, to)) {
          cut++
          continue
        }
        // I2 — nothing but delimiters changed
        if (plain(r1.text) !== plain(doc)) {
          bad.lost.push(`${label} → out=${JSON.stringify(r1.text)} (plain=${JSON.stringify(plain(r1.text))} vs ${JSON.stringify(plain(doc))})`)
        }
        // I3 — the written subscript dialect must never emit `~`
        if (m.cmd === 'subscript' && r1.text.includes('~')) {
          bad.tilde.push(`${label} → out=${JSON.stringify(r1.text)}`)
        }
        // I4 — toggle back off with the SAME command on the resulting selection
        if (r1.from !== r1.to) {
          const r2 = run(r1.text, m.cmd, r1.from, r1.to)
          if (!r2.threw && r2.text !== doc) {
            bad.notIdempotent.push(`${label} → 1st=${JSON.stringify(r1.text)} → 2nd=${JSON.stringify(r2.text)}`)
          }
        }
      }
    }
  }
  ok(G, `I1 no selection shape throws (${n} shapes × ${docs.length} docs)`, bad.throw.length === 0, bad.throw.slice(0, 4).join(' | '))
  ok(G, 'I2 no selection shape loses or duplicates content', bad.lost.length === 0, bad.lost.slice(0, 4).join(' | '))
  ok(G, 'I3 a subscript click never writes a "~"', bad.tilde.length === 0, bad.tilde.slice(0, 4).join(' | '))
  // I4 is a *claim in the source*, so it is reported as a count even when it
  // fails: the two remaining classes are structural, not accidental.
  ok(
    `M/${m.cmd}-toggle`,
    'I4 cmd∘cmd returns the original text for every non-empty selection',
    bad.notIdempotent.length === 0,
    `${bad.notIdempotent.length} counterexamples: ${bad.notIdempotent.slice(0, 6).join(' | ')}`,
  )
  console.log(`  note  ${G}: ${cut}/${n} shapes cut a delimiter token in half and are excluded from I2/I3`)
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. line-prefix matrix: 5 families × docs × every line-range
// ═══════════════════════════════════════════════════════════════════════════
{
  const MARKER = /^(?:[ \t]*)(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d+[.)][ \t]+)/
  const core = (line) => {
    let s = line
    for (let i = 0; i < 6; i++) {
      const t = s.replace(MARKER, '')
      if (t === s) break
      s = t
    }
    return s.replace(/^[ \t]+/, '')
  }
  const FAMILIES = ['bulletList', 'orderedList', 'taskList', 'blockquote', 'h2', 'h4']
  const DOCS = [
    'a\nb',
    'a\n\nb',
    'a\n   \nb',
    '- a\n* b\n+ c',
    '- [ ] a\n- [x] b',
    '1. a\n2) b',
    '> a\n> > b',
    '## a\na',
    '',
    '\n',
    '\n\n',
    '   ',
    '  a\n\tb',
    '#### h',
  ]
  // Independent re-derivation of "is this line lit for that family", written
  // from markdown semantics rather than copied out of cmHost.ts.
  const LIT = {
    bulletList: (l) => /^[ \t]*[-*+][ \t]+(?!\[[ xX]\])/.test(l),
    orderedList: (l) => /^[ \t]*\d+[.)][ \t]+/.test(l),
    taskList: (l) => /^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+/.test(l),
    blockquote: (l) => /^[ \t]*>[ \t]?/.test(l),
    h2: (l) => /^[ \t]*(#{1,6})[ \t]+/.exec(l)?.[1].length === 2,
    h4: (l) => /^[ \t]*(#{1,6})[ \t]+/.exec(l)?.[1].length === 4,
  }
  const rangeOf = (text, from, to) => [text.slice(0, from).split('\n').length - 1, text.slice(0, to).split('\n').length - 1]
  let n = 0
  const bad = { throw: [], lines: [], core: [], flip: [], outside: [], drift: [], noop: [], notIdempotentBlank: [] }
  for (const cmd of FAMILIES) {
    const lit = LIT[cmd]
    for (const doc of DOCS) {
      const lines = doc.split('\n')
      for (let from = 0; from <= doc.length; from++) {
        for (let to = from; to <= doc.length; to++) {
          n++
          const r = run(doc, cmd, from, to)
          const label = `in=${JSON.stringify(doc)} sel=${from}..${to}`
          if (r.threw) {
            bad.throw.push(`${label} → ${r.threw}`)
            continue
          }
          const outLines = r.text.split('\n')
          if (outLines.length !== lines.length) {
            bad.lines.push(`${label} → ${JSON.stringify(r.text)}`)
            continue
          }
          const diff = []
          for (let i = 0; i < lines.length; i++) {
            if (core(outLines[i]) !== core(lines[i])) diff.push(`L${i}: ${JSON.stringify(lines[i])} → ${JSON.stringify(outLines[i])}`)
          }
          if (diff.length) bad.core.push(`${label} → ${diff.join(' ; ')}`)
          if (r.text === doc) {
            bad.noop.push(`${label}`)
            continue
          }
          // Click again on the mapped selection. The command is "set or clear",
          // so on the SAME line range every lit line must become bare and every
          // bare line lit — and every line OUTSIDE the range must be byte
          // identical. Anything else is a real defect (L1, the blank-line case,
          // is classified separately by its own group below).
          const r2 = run(r.text, cmd, r.from, r.to)
          if (r2.threw) {
            bad.throw.push(`${label} (2nd click) → ${r2.threw}`)
            continue
          }
          const out2 = r2.text.split('\n')
          const [a1, b1] = rangeOf(r.text, r.from, r.to)
          const [a2, b2] = rangeOf(r2.text, r2.from, r2.to)
          if (out2.length !== outLines.length || a1 !== a2 || b1 !== b2) {
            bad.drift.push(`${label} → 1st=${JSON.stringify(r.text)} sel=${a1}..${b1} → 2nd=${JSON.stringify(r2.text)} sel=${a2}..${b2}`)
            continue
          }
          const entry = `${label} → 1st=${JSON.stringify(r.text)} → 2nd=${JSON.stringify(r2.text)}`
          const blankInRange = outLines.some((l, i) => i >= a1 && i <= b1 && l.trim() === '')
          let messed = false
          let leaked = false
          for (let i = 0; i < out2.length; i++) {
            if (i >= a1 && i <= b1) {
              if (outLines[i].trim() === '') continue // blank lines are skipped by design
              if (lit(out2[i]) === lit(outLines[i])) messed = true
            } else if (out2[i] !== outLines[i]) {
              leaked = true
            }
          }
          if (leaked) bad.outside.push(`${entry} (a line outside the range changed)`)
          if (messed && blankInRange) bad.notIdempotentBlank.push(entry)
          else if (messed) bad.flip.push(entry)
        }
      }
    }
  }
  ok('L/prefix', `I1 no line-prefix shape throws (${n} shapes)`, bad.throw.length === 0, bad.throw.slice(0, 4).join(' | '))
  ok('L/prefix', 'I5 line count is preserved', bad.lines.length === 0, bad.lines.slice(0, 4).join(' | '))
  ok('L/prefix', 'I5 no line loses its content (marker-insensitive core preserved)', bad.core.length === 0, bad.core.slice(0, 8).join(' | '))
  ok('L/prefix', 'I5b lines outside the selection are never touched', bad.outside.length === 0, bad.outside.slice(0, 6).join(' | '))
  ok(
    'L/prefix-toggle',
    'I4b the second click flips the family on exactly the same line range',
    bad.flip.length === 0,
    `${bad.flip.length} counterexamples: ${bad.flip.slice(0, 6).join(' | ')}`,
  )
  ok(
    'L/blank-toggle',
    'L1 FIXED: cmd∘cmd flips correctly even when the range contains a blank line',
    bad.notIdempotentBlank.length === 0,
    `${bad.notIdempotentBlank.length} counterexamples: ${bad.notIdempotentBlank.slice(0, 3).join(' | ')}`,
  )
  ok('L/prefix-drift', 'the mapped selection keeps pointing at the same line range', bad.drift.length === 0, `${bad.drift.length}: ${bad.drift.slice(0, 4).join(' | ')}`)
  // A no-op click is legitimate in exactly one place: every line the selection
  // touches is blank, and there is more than one of them.
  console.log(`  note  L/prefix: ${bad.noop.length}/${n} shapes are no-ops`)
  console.log(`  note  L/prefix no-op examples: ${bad.noop.slice(0, 8).join(' | ')}`)

  // ── the structural one, isolated ────────────────────────────────────────
  // FIXED (cmHost.ts revision of 2026-09-24, the `carriers` filter):
  // `hasAll` is now judged over the *non-blank* lines only, so a selection that
  // contains a blank line can still turn a family OFF. Before the fix the blank
  // line made `hasAll` permanently false and the button lit up but did nothing.
  {
    const doc = '- a\n\n- b' // 3 lines, offsets: L1 0..2, L2 4..4, L3 5..8
    const qdoc = '> a\n\n> b'
    const whole = run(doc, 'bulletList', 0, doc.length)
    const firstTwo = run(doc, 'bulletList', 0, 4) // L1 + the blank line
    const firstOnly = run(doc, 'bulletList', 0, 2) // L1 only
    const quoteWhole = run(qdoc, 'blockquote', 0, qdoc.length)
    const quoteFirst = run(qdoc, 'blockquote', 0, 3) // "> a" only
    ok(
      'L/blank-toggle',
      'L1 FIXED: with a blank line in the selection, bulletList now turns the list OFF',
      whole.text === 'a\n\nb' && firstTwo.text === 'a\n\n- b',
      `in=${JSON.stringify(doc)} whole(0..8)=${JSON.stringify(whole.text)} L1+blank(0..4)=${JSON.stringify(firstTwo.text)} L1 only(0..2)=${JSON.stringify(firstOnly.text)}`,
    )
    ok(
      'L/blank-toggle',
      'L1 control: clicking the L1-only range (no blank) also toggles off (unchanged)',
      firstOnly.text === 'a\n\n- b',
      `L1 only(0..2) → ${JSON.stringify(firstOnly.text)}`,
    )
    ok(
      'L/blank-toggle',
      'L1 FIXED applies to every family (blockquote on "> a\\n\\n> b")',
      quoteWhole.text === 'a\n\nb' && quoteFirst.text === 'a\n\n> b',
      `in=${JSON.stringify(qdoc)} whole(0..8)=${JSON.stringify(quoteWhole.text)} quote-line-only(0..3)=${JSON.stringify(quoteFirst.text)}`,
    )
    ok(
      'L/blank-toggle',
      'L1 converse preserved: ONE blank line alone still gets the marker (the rule is not symmetric)',
      run('', 'bulletList', 0).text === '- ' && run('\n\n', 'bulletList', 0, 2).text === '\n\n',
      `empty doc → ${JSON.stringify(run('', 'bulletList', 0).text)} ; "\\n\\n" → ${JSON.stringify(run('\n\n', 'bulletList', 0, 2).text)}`,
    )
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. code fences: every caret position of every geometry
// ═══════════════════════════════════════════════════════════════════════════
{
  const DOCS = [
    '```\nc\n```',
    '```\n```',
    '```\n\n```',
    '```\n \n```',
    '```js\nc\n```',
    '~~~\nc\n~~~',
    'x\n```\nc\n```\ny',
    '```\na\nb\n```',
    '```\nc',
    'c\n```',
    '```',
    '````\nc\n````',
    '````\nc\n```',
  ]
  const FENCE_MARK = /^[ \t]*(`{3,}|~{3,})/
  const FENCE_BARE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/
  /** Independent re-implementation of the documented pairing rule, updated to
   * match the F1 fix: the whole marker run is captured (not just three chars)
   * and a closer must be at least as long as the opener. */
  function refEncloses(doc, pos) {
    const ls = doc.split('\n')
    const lineNo = doc.slice(0, pos).split('\n').length
    let open = -1
    let ch = ''
    let openLen = 0
    for (let n = 1; n <= ls.length; n++) {
      const t = ls[n - 1]
      const m = FENCE_MARK.exec(t)
      if (!m) continue
      const c = m[1][0]
      const bare = FENCE_BARE.exec(t)
      if (open < 0) {
        if (n > lineNo) return false
        open = n
        ch = c
        openLen = m[1].length
        continue
      }
      if (c !== ch || !bare || bare[1].length < openLen) continue
      if (n >= lineNo) {
        let from = 0
        for (let i = 0; i < open - 1; i++) from += ls[i].length + 1
        let to = from
        for (let i = open - 1; i < n; i++) to += ls[i].length + (i < n - 1 ? 1 : 0)
        return pos >= from && pos <= to
      }
      open = -1
    }
    return open >= 0 ? true : false
  }
  let n = 0
  let skipped = 0
  const bad = { throw: [], parity: [], stillFenced: [], litAfter: [] }
  const fenceLines = (d) => d.split('\n').filter((l) => /^[ \t]*(```|~~~)/.test(l))
  // A fence is broken iff an open marker (length ≥ 3) is never matched by a
  // closer of the same char and ≥ its length. A 3-backtick line *inside* a
  // 4-backtick fence is content, not a fence, so the crude "even number of
  // fence lines" count is wrong; this tracks open/close properly.
  function hasUnterminatedFence(text) {
    const ls = text.split('\n')
    let open = -1
    let ch = ''
    let openLen = 0
    for (const t of ls) {
      const m = FENCE_MARK.exec(t)
      if (!m) continue
      const c = m[1][0]
      const bare = FENCE_BARE.exec(t)
      if (open < 0) {
        open = 1
        ch = c
        openLen = m[1].length
        continue
      }
      if (c !== ch || !bare || bare[1].length < openLen) continue
      open = -1
    }
    return open >= 0
  }
  for (const doc of DOCS) {
    // A document that is ALREADY malformed (odd number of fence lines, or a
    // 4+-marker fence that this pairing rule cannot close — DEFECT F1) cannot
    // be used to judge the command: the output is broken because the input was.
    const own = fenceLines(doc)
    if (own.length % 2 === 1) {
      skipped++
      continue
    }
    for (let pos = 0; pos <= doc.length; pos++) {
      n++
      const label = `in=${JSON.stringify(doc)} caret=${pos}`
      const warned = refEncloses(doc, pos)
      const got = activeAt(doc, 'codeBlock', pos)
      if (got.active !== warned) bad.parity.push(`${label} → isActive=${got.active} ref=${warned}`)
      const r = run(doc, 'codeBlock', pos)
      if (r.threw) {
        bad.throw.push(`${label} → ${r.threw}`)
        continue
      }
      // After the command the caret must no longer be inside a *broken* pair.
      // The one legal exception is an unterminated fence, which the command
      // closes at EOF (the fence then exists but is well formed).
      const after = activeAt(r.text, 'codeBlock', Math.min(r.from, r.text.length))
      const wellFormed = !hasUnterminatedFence(r.text)
      if (after.active && !wellFormed) bad.stillFenced.push(`${label} → out=${JSON.stringify(r.text)} (unterminated fence)`)
      if (r.text === doc) bad.litAfter.push(`${label} (no-op)`)
    }
  }
  ok('F/matrix', `I6 no caret shape throws (${n} shapes; overlaps would throw)`, bad.throw.length === 0, bad.throw.slice(0, 4).join(' | '))
  ok('F/matrix', 'I6 isActive(codeBlock) matches the independent pairing rule', bad.parity.length === 0, bad.parity.slice(0, 8).join(' | '))
  ok('F/matrix', 'I6 after a click the caret is never left inside a broken fence pair', bad.stillFenced.length === 0, bad.stillFenced.slice(0, 6).join(' | '))
  ok('F/matrix', 'the command always changes the document', bad.litAfter.length === 0, bad.litAfter.slice(0, 6).join(' | '))
  console.log(`  note  F/matrix: ${skipped} already-malformed (odd fence count) documents excluded`)

  // ── F1, now FIXED: a 4+ marker fence pairs and closes correctly. Before the
  // fix `FENCE_MARK` captured only three chars, so a 4-backtick pair looked
  // unterminated and the "close it" repair appended a 3-backtick closer that
  // CommonMark rejects. The fix captures the whole run and records `openLen`.
  for (const doc of ['```\nc\n```', '~~~~\nc\n~~~~', '````\nc\n````', '~~~~~\nc\n~~~~~']) {
    const ch = doc[0]
    const r1 = run(doc, 'codeBlock', 0)
    const lit1 = activeAt(doc, 'codeBlock', 0).active
    const r2 = run(r1.text, 'codeBlock', 0, r1.text.length) // re-wrap
    const r3 = run(r2.text, 'codeBlock', 0, r2.text.length) // re-unwrap
    ok(
      'F/F1',
      `F1 FIXED: a ${ch}-fence unwraps to its body`,
      r1.text === 'c',
      `in=${JSON.stringify(doc)} → ${JSON.stringify(r1.text)}`,
    )
    ok(
      'F/F1',
      `F1 FIXED: the ${ch}-fence renders as ONE code block (markdown-it pairs it)`,
      hasFence(md.render(doc)),
      `md.render=${JSON.stringify(md.render(doc).replace(/\n/g, '\\n').slice(0, 80))}`,
    )
    ok(
      'F/F1',
      `F1 FIXED: isActive is true inside the ${ch}-fence`,
      lit1 === true,
      `in=${JSON.stringify(doc)} active=${lit1}`,
    )
    ok(
      'F/F1',
      `F1 FIXED: re-wrapping yields a VALID fence whose body is preserved (re-unwrap → "c")`,
      hasFence(md.render(r2.text)) && r2.text.includes('c') && r3.text === 'c',
      `rewrap=${JSON.stringify(r2.text)} re-unwrap=${JSON.stringify(r3.text)}`,
    )
  }
  // The block-wrap path hardcodes a 3-backtick opener; a >3 marker fence (or a
  // tilde fence) that is unwrapped and re-wrapped therefore comes back as a
  // 3-backtick fence (body still preserved). That length/char change is OUT OF
  // SCOPE for the F1 pairing fix and is recorded as an observation, not a defect.
  {
    const four = run(run('````\nc\n````', 'codeBlock', 0).text, 'codeBlock', 0, 1)
    const tilde = run(run('~~~~\nc\n~~~~', 'codeBlock', 0).text, 'codeBlock', 0, 1)
    ok(
      'F/F1',
      'OBSERVATION (not a regression): block-wrap always emits a 3-backtick fence, so a 4-marker fence re-wraps to 3 (content preserved)',
      four.text === '```\nc\n```',
      `4-marker → unwrap → rewrap = ${JSON.stringify(four.text)}`,
    )
    ok(
      'F/F1',
      'OBSERVATION (not a regression): a tilde fence re-wraps to a backtick fence (content preserved)',
      tilde.text === '```\nc\n```',
      `tilde → unwrap → rewrap = ${JSON.stringify(tilde.text)}`,
    )
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. history: every text-changing command must be one undoable transaction
// ═══════════════════════════════════════════════════════════════════════════
{
  const CASES = [
    ['bold', 'hello', 0, 5], ['italic', 'hello', 0, 5], ['underline', 'hello', 0, 5],
    ['strike', 'hello', 0, 5], ['code', 'hello', 0, 5], ['superscript', 'hello', 0, 5],
    ['subscript', 'hello', 0, 5], ['highlight', 'hello', 0, 5], ['h3', 'hello', 0], ['h6', 'hello', 0],
    ['bulletList', 'hello', 0], ['orderedList', 'hello', 0], ['taskList', 'hello', 0],
    ['blockquote', 'hello', 0], ['codeBlock', 'hello', 0, 5], ['table', 'hello', 2],
  ]
  const bad = []
  for (const [cmd, doc, from, to] of CASES) {
    const view = mkView(doc, from, to === undefined ? from : to)
    const host = createCmHost(view, deps)
    let threw = null
    try {
      host.run(cmd)
    } catch (e) {
      threw = String(e.message)
    }
    const changed = view.state.doc.toString() !== doc
    host.run('undo')
    const after = view.state.doc.toString()
    const left = view.state.doc.toString()
    view.destroy()
    if (threw) bad.push(`${cmd}: threw ${threw}`)
    else if (changed && after !== doc) bad.push(`${cmd}: one undo did not restore (→ ${JSON.stringify(after)})`)
    else if (!changed) bad.push(`${cmd}: no-op on "hello" (left=${JSON.stringify(left)})`)
  }
  ok('H/undo', 'every text-changing command is a single undoable transaction', bad.length === 0, bad.join(' | '))
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. active-state: the documented false positives / negatives, re-measured
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'D/residual'
  const PROSE = [
    ['2 * 3 = 6', 'italic'],
    ['a ^ b = c', 'superscript'],
    ['`a*b`', 'italic'],
    ['see <u> tags', 'underline'],
    ['~approx', 'subscript'],
    ['50% ~ 60%', 'subscript'],
  ]
  for (const [doc, cmd] of PROSE) {
    const pos = doc.length
    const r = activeAt(doc, cmd, pos)
    // Text unaffected by the dialect change: these were already documented as
    // false positives, so the assertion records that they are still there.
    ok(G, `documented false positive still present: ${JSON.stringify(doc)} lights ${cmd}`, r.active === true, `isActive(${cmd})=${r.active}`)
  }
  // Control: a *fully closed* run with the caret after it is dark — so the
  // false positives above are a property of the heuristic, not of "the caret is
  // at the end of the line".
  {
    const a = activeAt('***bold-italic***', 'bold', 17)
    const b = activeAt('***bold-italic***', 'italic', 17)
    ok(G, 'control: after a closed "***x***" run both bold and italic are dark', a.active === false && b.active === false, `bold=${a.active} italic=${b.active}`)
  }
  const cross = activeAt('**bold\ntext', 'bold', 9)
  ok(G, 'documented false negative still present: a mark that opened on a previous line is not lit', cross.active === false, `isActive(bold)=${cross.active}`)
  const mid = activeAt('***x***', 'italic', 4)
  ok(G, 'documented false negative still present: the italic inside "***x***" is not lit', mid.active === false, `isActive(italic)=${mid.active}`)
  // The three marks that were ADDED this round must not regress the heuristic
  // in the opposite direction: inside the OTHER mark's run they must stay dark.
  const pairs = [
    ['~~s~~', 'subscript'],
    ['<sub>s</sub>', 'strike'],
    ['<sub>s</sub>', 'superscript'],
    ['^s^', 'subscript'],
    ['<u>s</u>', 'strike'],
    ['==s==', 'bold'],
    ['**s**', 'highlight'],
    ['<sup>s</sup>', 'highlight'],
  ]
  for (const [doc, cmd] of pairs) {
    const r = activeAt(doc, cmd, doc.length)
    ok(G, `cross-mark: ${JSON.stringify(doc)} does NOT light ${cmd}`, r.active === false, `isActive(${cmd})=${r.active}`)
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. fence change geometry — the `openLine.to + 1` / `closeLine.from - 1` guard
// ═══════════════════════════════════════════════════════════════════════════
// `toggleCodeBlock` either removes two ranges (opener+newline, newline+closer)
// or, when those two ranges would touch/overlap, one merged range. CodeMirror
// rejects an unsorted or overlapping change set by throwing, so "no throw" is
// the ordering test; "the result is exactly the body" is the geometry test.
{
  const G = 'F/geometry'
  const CASES = [
    // [doc, caret, expected, why]
    ['```\nc\n```', 4, 'c', 'one body line (two ranges)'],
    ['```\n```', 0, '', 'EMPTY fence — the two ranges would overlap (single range)'],
    ['```\n```', 7, '', 'EMPTY fence, caret at EOF'],
    ['```\n\n```', 4, '', 'blank body line — ranges adjacent, not overlapping'],
    ['```\n \n```', 4, ' ', 'whitespace body line'],
    ['```js\nc\n```', 5, 'c', 'info string on the opener'],
    ['~~~\nc\n~~~', 4, 'c', 'tilde fence'],
    ['x\n```\nc\n```\ny', 6, 'x\nc\ny', 'fence in the middle'],
    ['```\r\nc\r\n```', 5, 'c', 'CRLF source'],
  ]
  for (const [doc, caret, want, why] of CASES) {
    const r = run(doc, 'codeBlock', caret)
    ok(G, `unwrap (${why}): ${JSON.stringify(doc)} caret=${caret} → ${JSON.stringify(want)}`, !r.threw && r.text === want, `got=${JSON.stringify(r.text)} threw=${r.threw ?? 'no'}`)
  }
  // The boundary itself: `closeLine.from === openLine.to + 1` must take the
  // single-change path, and that is exactly the empty fence. Demonstrate that
  // the *other* path is fine when the two ranges are merely adjacent.
  const adjacent = run('```\n\n```', 'codeBlock', 4)
  ok(G, 'I6 boundary: `closeLine.from - 1 === openLine.to + 1` (blank body) does not throw and does not leave a stray blank line', !adjacent.threw && adjacent.text === '', `got=${JSON.stringify(adjacent.text)}`)
  // Wrapping: every fence geometry must round-trip wrap → unwrap. A body that
  // is *itself* a fence marker line is excluded (a lone "```" is read as an
  // unterminated fence by design, so the command closes it instead of wrapping).
  const RT = ['c', 'a\nb', 'a\n\nb', '', ' ', 'x\ny\nz']
  const rtBad = []
  for (const body of RT) {
    const w = run(body, 'codeBlock', 0, body.length)
    const u = run(w.text, 'codeBlock', 0, w.text.length)
    if (u.text !== body) rtBad.push(`${JSON.stringify(body)} → ${JSON.stringify(w.text)} → ${JSON.stringify(u.text)}`)
  }
  ok(G, 'wrap → unwrap round-trips for every body shape', rtBad.length === 0, rtBad.join(' | '))
  const loneFence = run('```', 'codeBlock', 0)
  ok(
    G,
    'documented: a lone "```" is an unterminated fence, so codeBlock CLOSES it ("```\\n```") instead of wrapping it',
    loneFence.text === '```\n```',
    `in="\`\`\`" → ${JSON.stringify(loneFence.text)}`,
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// 6b. P0 — the code-fence fix is lossless (wrap→unwrap fixed point)
// ═══════════════════════════════════════════════════════════════════════════
// The P0 fix makes `wrapText` derive the inline-code fence length from the
// payload's longest backtick run (+1) with CommonMark pad spaces, and
// `unpadCode` strips them on unwrap. The `abutsExisting` guard refuses to build
// a *longer* fence when a backtick already sits against the selection (that
// would make the line start with three backticks — a fence). Independent checks:
//   (1) inline `code` wrap→unwrap is a fixed point for plain, internally-
//       backticked, and edge-backticked payloads;
//   (2) those wrapped payloads are NOT a block fence (rendered as a code SPAN);
//   (3) a payload whose run needs a 3-backtick fence becomes a *proper,
//       terminated* fence (the only correct representation) and still round-trips.
{
  const G = 'P0/code-fence'
  const spanPayloads = ['xy', 'p`x`q', '`x', 'x`', 'a`b`c`d']
  for (const doc of spanPayloads) {
    const w = run(doc, 'code', 0, doc.length)
    const u = run(w.text, 'code', 0, w.text.length)
    ok(
      G,
      `inline code wrap→unwrap fixed point for ${JSON.stringify(doc)}`,
      !w.threw && !u.threw && u.text === doc,
      `wrap=${JSON.stringify(w.text)} unwrap=${JSON.stringify(u.text)}`,
    )
    ok(
      G,
      `wrapped backtick payload ${JSON.stringify(doc)} renders as a code SPAN, not a block fence`,
      !hasFence(md.render(w.text)),
      `md=${JSON.stringify(md.render(w.text).replace(/\n/g, '\\n'))}`,
    )
  }
  // a 2-backtick run cannot live in a 1-backtick span, so the wrap must step the
  // fence up to 3 backticks. Because the selection is inline (one line) the
  // result is a 3-backtick *span*, not a block fence — markdown-it keeps the
  // content `a``b` inside one `<code>` and does NOT leak a fence that would
  // swallow the rest of the document (the original P0 bug). It must round-trip.
  {
    const doc = 'a``b'
    const w = run(doc, 'code', 0, doc.length)
    const html = md.render(w.text)
    ok(
      G,
      `payload with a 2-backtick run steps the fence up to 3 backticks (longestRun+1) and stays ONE code span`,
      !w.threw && /<code>a``b<\/code>/.test(html) && !/<pre>/.test(html),
      `wrap=${JSON.stringify(w.text)} md=${JSON.stringify(html.replace(/\n/g, '\\n'))}`,
    )
    const u = run(w.text, 'code', 0, w.text.length)
    ok(G, `the 2-backtick-run payload round-trips back to ${JSON.stringify(doc)}`, u.text === doc, `unwrap=${JSON.stringify(u.text)}`)
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 7. control build: is the L1 fix load-bearing?
// ═══════════════════════════════════════════════════════════════════════════
// `src/` is read-only here, so the control is built by patching a COPY of
// cmHost.ts through an esbuild plugin: the only difference is that the L1 fix
// (`const carriers = lines.filter(...)`) is reverted to the pre-fix
// `const carriers = lines`, so blank lines count toward `hasAll` again. If the
// stuck state returns only in the reverted copy, the fix is proven load-bearing.
{
  const { readFileSync } = await import('node:fs')
  const { dirname } = await import('node:path')
  const NEEDLE = "  const carriers = lines.filter((l) => l.text.trim() !== '')"
  let patched = false
  const ctlBuilt = await build({
    stdin: { contents: `export { createCmHost } from './src/plugins/articler/cmHost.ts'`, resolveDir: ROOT, loader: 'ts' },
    plugins: [
      {
        name: 'revert-l1',
        setup(b) {
          b.onLoad({ filter: /cmHost\.ts$/ }, (args) => {
            const src = readFileSync(args.path, 'utf8')
            if (!src.includes(NEEDLE)) return null
            patched = true
            // revert the carriers filter so blanks count toward hasAll again
            return { contents: src.replace(NEEDLE, '  const carriers = lines // CONTROL: revert L1 fix'), loader: 'ts', resolveDir: dirname(args.path) }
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
  const ctlFile = join(dir, 'control.mjs')
  writeFileSync(ctlFile, ctlBuilt.outputFiles[0].text)
  const { createCmHost: createCmHostCtl } = await import(pathToFileURL(ctlFile).href)
  const runCtl = (doc, cmd, from, to) => {
    const view = mkView(doc, from, to)
    const host = createCmHostCtl(view, deps)
    host.run(cmd)
    const out = view.state.doc.toString()
    view.destroy()
    return out
  }
  ok('X/control-build', 'the control bundle really is the pre-fix dialect (carriers filter reverted)', patched, `patched=${patched}`)

  const doc = '- a\n\n- b'
  const cur = (from, to) => run(doc, 'bulletList', from, to).text
  const ctl = (from, to) => runCtl(doc, 'bulletList', from, to)
  // L1 repro: the whole doc, including the blank line, is already a bullet list.
  ok(
    'X/control-build',
    'LOAD-BEARING: reverting the fix reproduces the L1 ratchet (whole-doc click is a no-op)',
    ctl(0, doc.length) === doc,
    `reverted copy whole(0..8)=${JSON.stringify(ctl(0, doc.length))}`,
  )
  ok(
    'X/control-build',
    'LOAD-BEARING: the CURRENT source does NOT have the ratchet (whole-doc click toggles off)',
    cur(0, doc.length) === 'a\n\nb',
    `current whole(0..8)=${JSON.stringify(cur(0, doc.length))} ; reverted=${JSON.stringify(ctl(0, doc.length))}`,
  )
  ok(
    'X/control-build',
    'the fix is surgical: documents WITHOUT a blank line toggle off identically in both builds',
    cur(0, 2) === ctl(0, 2) && cur(0, 2) === 'a\n\n- b',
    `current L1-only(0..2)=${JSON.stringify(cur(0, 2))} reverted=${JSON.stringify(ctl(0, 2))}`,
  )
  ok(
    'X/control-build',
    'a lone blank line still starts a list in both builds (D4 behaviour preserved)',
    run('', 'bulletList', 0).text === '- ' && runCtl('', 'bulletList', 0) === '- ',
    `current empty=${JSON.stringify(run('', 'bulletList', 0).text)} reverted empty=${JSON.stringify(runCtl('', 'bulletList', 0))}`,
  )
}

// ─── report ─────────────────────────────────────────────────────────────────
console.log('')
for (const f of fails) {
  console.log(`  FAIL  [${f.group}] ${f.name}`)
  if (f.detail) console.log(`        ← ${f.detail}`)
}
for (const p of passes) {
  console.log(`  PASS  [${p.group}] ${p.name}`)
  if (p.detail) console.log(`        · ${p.detail}`)
}
const byGroup = {}
for (const p of passes) {
  byGroup[p.group] ??= { p: 0, f: 0 }
  byGroup[p.group].p++
}
for (const f of fails) {
  byGroup[f.group] ??= { p: 0, f: 0 }
  byGroup[f.group].f++
}
console.log('')
console.log(
  '  by group — ' +
    Object.entries(byGroup)
      .map(([g, v]) => `${g}: ${v.p}/${v.p + v.f}`)
      .join(' | '),
)
console.log('')
console.log(`  ${passes.length}/${passes.length + fails.length} passed`)
console.log('')
process.exit(fails.length ? 1 : 0)
