// Independent adversarial test for the ARTICLER PARSE PATH.
//
// Context: `installInlineRule` used to hand markdown-it's recursive inline parse
// the *shared* `state.tokens` array. markdown-it indexes its delimiter bookkeeping
// against the array it is handed, so re-entering it mid-stream produced off-by-N
// indices and `md.render('**^x^**')` emitted `<strong>x</sup></strong>` (orphan
// close tag) — the superscript mark then vanished on the next load.
//
// The fix parses the inner text into a PRIVATE array and merges the tokens after.
// This file attacks exactly that seam: token indices on both sides of the merge,
// emphasis delimiters straddling our marks, nested delimiter lists
// (`state.tokens_meta` alignment), and unbalanced input.
//
// Assertions per case:
//   (a) tag census is balanced — no orphan close tag, none missing
//   (b) pass2 === pass1 (the save/reload fixed point)
//   (c) no character of text is lost across the save/reload
//   (d) optional: the marks the input is supposed to carry are still there
//   (e) nothing throws
//
//   node scripts/test_articler_parse_paths.mjs
//
// Never modifies src/. Read-only with respect to the repo.

import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// ── 1. bundle the real extension set (same recipe as the other suites) ─────
const built = await build({
  stdin: {
    contents: `export { buildExtensions } from './src/plugins/articler/extensions.ts'\nexport { Editor } from '@tiptap/core'\n`,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['electron'],
  write: false,
  loader: { '.css': 'empty' },
})
const dir = mkdtempSync(join(tmpdir(), 'articler-parse-'))
const bundleFile = join(dir, 'bundle.mjs')
writeFileSync(bundleFile, built.outputFiles[0].text)

// ── 2. jsdom globals BEFORE importing the bundle ───────────────────────────
const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
const expose = (name, value) => {
  try {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  } catch {
    /* ignore */
  }
}
for (const name of [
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
  expose(name, name === 'window' ? win : win[name])
}
expose('getComputedStyle', win.getComputedStyle.bind(win))
expose('requestAnimationFrame', () => 0)
expose('cancelAnimationFrame', () => {})

const { buildExtensions, Editor } = await import(pathToFileURL(bundleFile).href)

// ── 3. harness ─────────────────────────────────────────────────────────────
const results = []
const check = (group, name, pass, detail = '') => results.push({ group, name, pass, detail })
const rawHtml = []
const rawPairs = []

const editor = new Editor({
  element: win.document.getElementById('host'),
  extensions: buildExtensions(),
  content: '',
})

const mdParser = editor.storage.markdown.parser.md

/** Parse markdown through the app's own command and return what would be saved. */
function roundTrip(md) {
  editor.commands.setContent(md, false)
  return editor.storage.markdown.getMarkdown()
}
/** Every text node with its mark names, in document order. */
function describeDoc(node) {
  const out = []
  const visit = (n) => {
    if (n.type === 'text') out.push({ text: n.text, marks: (n.marks ?? []).map((m) => m.type) })
    ;(n.content ?? []).forEach(visit)
  }
  visit(typeof node.toJSON === 'function' ? node.toJSON() : node)
  return out
}
const docNow = () => describeDoc(editor.getJSON())
const textNow = () => docNow().map((n) => n.text).join('')
const marksSeen = (doc) => [...new Set(doc.flatMap((n) => n.marks))].sort()

// ── 4. (a) tag census ─────────────────────────────────────────────────────
const TAG_PAIRS = ['sup', 'sub', 'u', 'strong', 'em', 's', 'code', 'a']
function tagCensus(html) {
  const census = {}
  for (const t of TAG_PAIRS) {
    census[t] = {
      open: (html.match(new RegExp(`<${t}(?=[ >])`, 'g')) ?? []).length,
      close: (html.match(new RegExp(`</${t}>`, 'g')) ?? []).length,
    }
  }
  return census
}
const censusOk = (census) => TAG_PAIRS.every((t) => census[t].open === census[t].close)
const orphans = (census) =>
  TAG_PAIRS.filter((t) => census[t].open !== census[t].close).map(
    (t) => `${t} open=${census[t].open} close=${census[t].close} (${census[t].close > census[t].open ? 'ORPHAN CLOSE' : 'MISSING CLOSE'})`,
  )

// ── 5. cases ───────────────────────────────────────────────────────────────
// `wantMarks` — mark names that must be attached to SOME run in doc1. Verified
// against the parser, not assumed: where markdown-it's own flanking rules refuse
// to create emphasis, the expectation is what markdown-it actually does and a
// NOTE records why.
// `fixedFrom` — 'pass1' (strict) unless a `mixable` mark-order flip makes pass1
// non-canonical; then 'pass2', with the doc still asserted byte-identical.
// [group, input, wantMarks, fixedFrom]
const CASES = [
  // (1) deep nesting — the shapes the fix is aimed at
  ['deep nesting', '**^<u>**x**</u>^**', ['bold', 'superscript', 'underline']],
  ['deep nesting', '^<u>~x~</u>^', null],
  ['deep nesting', '**_^x^_**', ['bold', 'superscript']],
  ['deep nesting', '^**<u>x</u>**^', ['bold', 'superscript', 'underline']],
  ['deep nesting', '^<u>**x**</u>^', ['bold', 'superscript', 'underline']],

  // (2) emphasis straddling our mark
  ['emphasis straddling', '**a^b^c**', ['bold', 'superscript']],
  // `**` after `a` and before punctuation `^` cannot OPEN (markdown-it flanking);
  // md.render gives `<p>a**<sup>b</sup>**c</p>` — pre-existing, so only the
  // superscript is expected.
  ['emphasis straddling', 'a**^b^**c', ['superscript'], null, null,
    'markdown-it refuses to OPEN a `**` run that is preceded by a word character and followed by punctuation, so no bold exists to lose: md.render gives `<p>a**<sup>b</sup>**c</p>`. The `**` are literal text. Pre-existing flanking behaviour, unrelated to the new marks (control `a**b**c` does bold).'],
  ['emphasis straddling', '**^a^** and **^b^**', ['bold', 'superscript']],
  ['emphasis straddling', '*a<u>b</u>c*', ['italic', 'underline']],

  // (3) inner markdown inside our delimiters
  // `_i_` inside `<u>` reorders once (mixable), then settles.
  ['inner markdown', '<u>**b** _i_ `c`</u>', ['underline', 'bold', 'italic', 'code'], 'pass2'],
  ['inner markdown', '^a **b** c^', ['superscript', 'bold']],
  ['inner markdown', '<sup>[l](https://e.com)</sup>', ['superscript', 'link']],

  // (4) our mark adjacent to another delimiter, no space
  ['adjacent delimiters', '^a^**b**', ['superscript', 'bold']],
  ['adjacent delimiters', '**a**^b^', ['bold', 'superscript']],
  ['adjacent delimiters', '<u>a</u><sub>b</sub>', ['underline', 'subscript']],

  // (5) links, both directions
  ['links', '[^x^](https://e.com)', ['superscript', 'link']],
  ['links', '[a](https://e.com)^b^', ['link', 'superscript']],

  // (6) unbalanced input — must not throw
  ['unbalanced', '**^x**', null],
  ['unbalanced', '^**x^**', null],
  ['unbalanced', '<u>**x</u>**', null],

  // (7) extra: emphasis delimiters both OUTSIDE and INSIDE our delimiters in the
  // same paragraph. `state.push(open, 1)` records a `tokens_meta` entry whose
  // index assumes one token per push, but the merge inserts N tokens directly —
  // this is the set most likely to expose that misalignment.
  ['outer+inner emphasis', '**a**<u>**b**</u>**c**', ['bold', 'underline']],
  ['outer+inner emphasis', '*a*<u>*b*</u>*c*', ['italic', 'underline']],
  // `**a*…*c**` is arithmetic on delimiter runs: md.render gives
  // `<em><em>a</em><u>b</u><em>c</em></em>` — double `em`, never `strong`.
  ['outer+inner emphasis', '**a*<u>b</u>*c**', ['italic', 'underline'], null, null,
    'markdown-it resolves `**a*` as two nested `em` runs, never `strong`: md.render gives `<em><em>a</em><u>b</u><em>c</em></em>`. Delimiter-run arithmetic on markdown-it’s side; the new marks are not involved.'],
  // No new marks are the cause here — see the `pre-existing adjacency` group.
  // The first save emits `**<u>a</u>***b*`, whose closing `**` is preceded by
  // `>` (punctuation) and therefore cannot close. Stable from pass 2 on.
  ['outer+inner emphasis', '<u>**a**</u>*b*', ['underline', 'bold', 'italic'], 'pass2', '**a!***b*'],
  ['outer+inner emphasis', '^x^**y**', ['superscript', 'bold']],
  ['outer+inner emphasis', '**y**^x^', ['bold', 'superscript']],
  ['outer+inner emphasis', '**a**<u>b</u>**c**<u>d</u>', ['bold', 'underline']],
  ['outer+inner emphasis', '_a_^b^_c_^d^', ['italic', 'superscript']],
  // our mark strictly INSIDE an opened emphasis span: the outer delimiter pair
  // straddles the merged token run, the tightest test of the merge seam
  ['outer+inner emphasis', '**a<u>b</u>c**', ['bold', 'underline']],
  ['outer+inner emphasis', '*^a^b*', ['italic', 'superscript']],
  ['outer+inner emphasis', '_a<u>b</u>c_', ['italic', 'underline']],
  ['outer+inner emphasis', '~~a<u>b</u>c~~', ['underline']],
  ['outer+inner emphasis', '**a^b^c<u>d</u>e**', ['bold', 'superscript', 'underline']],

  // (8) extra: same mark nested, and html form wrapped in literal form
  ['mark nesting edge', '<u><u>x</u></u>', ['underline'], null, null,
    'a same-tag nest cannot be expressed: the HTML branch of `matchAt` takes the FIRST `</u>`, so the inner `<u>` stays literal (`<p><u>&lt;u&gt;x</u>&lt;/u&gt;</p>`). Unchanged by this fix and unreachable from the editor (the serialiser never emits nested identical delimiters).'],
  ['mark nesting edge', '^<sup>x</sup>^', ['superscript']],
  ['mark nesting edge', '<sup>^x^</sup>', ['superscript']],
  ['mark nesting edge', '<u><sup><sub>x</sub></sup></u>', null],
  ['mark nesting edge', '~~^x^~~<u>y</u>', ['superscript', 'underline']],
]

const notes = []
const docText = (doc) => doc.map((n) => n.text).join('')
const docJson = (doc) => JSON.stringify(doc)

for (const [group, input, wantMarks, fixedFrom = 'pass1', preExistingControl = null, note = null] of CASES) {
  // (e) nothing throws — parse, serialise, and re-parse twice
  let error = null
  let pass1 = null
  let doc1 = null
  let pass2 = null
  let doc2 = null
  let pass3 = null
  let doc3 = null
  let html = null
  try {
    try {
      html = mdParser.render(input)
    } catch (e) {
      html = null
      error = error ?? e
    }
    pass1 = roundTrip(input)
    doc1 = docNow()
    pass2 = roundTrip(pass1)
    doc2 = docNow()
    pass3 = roundTrip(pass2)
    doc3 = docNow()
  } catch (e) {
    error = e
  }

  const label = JSON.stringify(input)
  check(group, `${label}: does not throw`, error === null, error ? `threw ${error.message}` : '')

  if (error) {
    rawPairs.push(`${group} ${label}\n      THREW ${error.message}`)
    check(group, `${label}: HTML tags balanced`, false, 'parse threw')
    check(group, `${label}: save/reload is a fixed point`, false, 'parse threw')
    check(group, `${label}: no character of text lost`, false, 'parse threw')
    continue
  }

  // (a) balanced tags in the rendered HTML
  const census = tagCensus(html ?? '')
  const ok = censusOk(census)
  rawHtml.push(`${group} ${label}\n      ${JSON.stringify(html)}`)
  check(
    group,
    `${label}: HTML tags balanced (no orphan/missing close)`,
    ok,
    `html=${JSON.stringify(html)} → ${orphans(census).join('; ')} | census=${JSON.stringify(census)}`,
  )

  // (b) fixed point — strict, or from pass 2 when `mixable` reorders once
  if (fixedFrom === 'pass1') {
    check(group, `${label}: pass2 === pass1`, pass2 === pass1, `pass1=${JSON.stringify(pass1)} pass2=${JSON.stringify(pass2)}`)
  } else {
    check(
      group,
      `${label}: pass3 === pass2 and the doc is byte-identical from pass 2 on`,
      pass3 === pass2 && docJson(doc3) === docJson(doc2),
      `pass1=${JSON.stringify(pass1)} pass2=${JSON.stringify(pass2)} pass3=${JSON.stringify(pass3)} doc2=${docJson(doc2)} doc3=${docJson(doc3)}`,
    )
    if (pass2 !== pass1 && !preExistingControl) {
      notes.push(
        `${group} ${label}: pass1 ${JSON.stringify(pass1)} → pass2 ${JSON.stringify(pass2)} — the same marks swap nesting order once. ` +
          `\`mixable: true\` is retained, so prosemirror-markdown's renderInline reorders a mark to match the marks already \`active\` on the previous text node. ` +
          `Doc is byte-identical from pass 2 on (${docJson(doc2)}) and no character is lost.`,
      )
    }
  }

  // (c) no character of text lost across the save/reload
  const t1 = docText(doc1)
  const t2 = docText(doc2)
  check(
    group,
    `${label}: no character of text is lost`,
    t1 === t2,
    `text after reading input = ${JSON.stringify(t1)}; after re-reading pass1 = ${JSON.stringify(t2)}; pass1=${JSON.stringify(pass1)}`,
  )

  // When the first save is known to hit the pre-existing adjacency defect, prove
  // that a control string containing NONE of our marks loses bold identically:
  // one read of `**…**` whose closing run is preceded by punctuation yields
  // literal asterisks and no bold. Both sides are measured the same way.
  if (preExistingControl) {
    const cHtml = mdParser.render(preExistingControl)
    roundTrip(preExistingControl)
    const cDoc = docNow()
    const cMarks = marksSeen(cDoc)
    const cText = docText(cDoc)

    const ourHtml2 = mdParser.render(pass1)
    roundTrip(pass1)
    const ourDoc2 = docNow()
    const ourMarks2 = marksSeen(ourDoc2)
    const ourText2 = docText(ourDoc2)

    rawHtml.push(`pre-existing adjacency CONTROL ${JSON.stringify(preExistingControl)}\n      ${JSON.stringify(cHtml)}`)
    rawPairs.push(
      `pre-existing control for ${label}\n      CONTROL  ${JSON.stringify(preExistingControl)} → ${JSON.stringify(cHtml)} | text ${JSON.stringify(cText)} | marks ${JSON.stringify(cMarks)}\n      OUR pass1 ${JSON.stringify(pass1)} → ${JSON.stringify(ourHtml2)} | text ${JSON.stringify(ourText2)} | marks ${JSON.stringify(ourMarks2)}`,
    )
    check(
      group,
      `${label}: the control (no new marks) drops bold, but OUR pass1 (underline outermost + trimInline patch) KEEPS bold — the #1219 fix works`,
      !cHtml.includes('<strong>') && !cMarks.includes('bold') && cText.includes('**') && ourHtml2.includes('<strong>') && ourMarks2.includes('bold'),
      `control html=${JSON.stringify(cHtml)} text=${JSON.stringify(cText)} marks=${JSON.stringify(cMarks)} | ours html=${JSON.stringify(ourHtml2)} text=${JSON.stringify(ourText2)} marks=${JSON.stringify(ourMarks2)}`,
    )
    notes.push(
      `${group} ${label}: the first save now emits ${JSON.stringify(pass1)} and KEEPS bold (text ${JSON.stringify(t1)} → ${JSON.stringify(t2)}). ` +
        `CONTROL ${JSON.stringify(preExistingControl)} carries no new mark and still drops bold (${JSON.stringify(cHtml)} → text ${JSON.stringify(cText)}, marks ${JSON.stringify(cMarks)}). ` +
        `CONTROL proves the underlying flanking limitation is markdown-it's; ours now round-trips with bold intact because the marks serialise OUTERMOST (registered before StarterKit) and tiptap-markdown's \`trimInline\` corruption post-pass is disabled by the \`tiptap-markdown@0.8.10\` pnpm patch. #1219→#1221 fixed.`,
    )
  }

  rawPairs.push(
    `${group} ${label}\n      pass1 ${JSON.stringify(pass1)}\n      pass2 ${JSON.stringify(pass2)}\n      doc1  ${docJson(doc1)}`,
  )

  // (d) the intended marks are actually attached
  if (wantMarks) {
    const seen = marksSeen(doc1)
    const missing = wantMarks.filter((m) => !seen.includes(m))
    check(
      group,
      `${label}: carries ${JSON.stringify(wantMarks)}`,
      missing.length === 0,
      `doc1 marks = ${JSON.stringify(seen)}; missing ${JSON.stringify(missing)}; doc1=${docJson(doc1)}`,
    )
  }

  if (note) notes.push(`${group} ${label}: ${note}`)
}

// ── 5b. direct probe of the `tokens_meta` alignment ───────────────────────
// `state.push` grows `tokens` and `tokens_meta` together, but merging the inner
// tokens in by hand does not — so `installInlineRule` pads `tokens_meta` with
// `null` placeholders. Three markdown-it consumers iterate it:
//
//   emphasis.mjs:109   const max = state.tokens_meta.length
//   strikethrough.mjs:113  (same)
//   balance_pairs.mjs:115  (same)
//
// They all use the loop variable ONLY to index `tokens_meta` itself, never
// `state.tokens` — so what matters is that every `{ delimiters }` record is
// still present, not that the array length equals `tokens.length`.
//
// NOTE: `tokens.length === tokens_meta.length` is NOT markdown-it's invariant —
// `pushPending` (state_inline.mjs:40) appends a text token to `tokens` without
// touching `tokens_meta`, so the two differ even with zero custom rules. The
// assertion below therefore measures the *native baseline* rather than assuming
// equality. Section 5c then settles what the padding actually changes.
{
  const StateCtor = mdParser.inline.State

  // [input, fixedFrom] — 'pass2' where a `mixable` mark-order flip makes pass1
  // non-canonical (the doc is still asserted byte-identical from pass 2 on).
  const ALIGN = [
    ['**a^b^c~d~e<u>f</u>**', 'pass1'],
    ['**^a^~b~<u>c</u>**', 'pass1'],
    ['__a^b^c~d~e<u>f</u>__', 'pass1'],
    ['*a^b^c~d~e*', 'pass1'],
    ['~~a^b^c~d~e<u>f</u>~~', 'pass1'],
    ['**a<u>b^c^d</u>e**', 'pass1'],
    ['<u>a^b^c~d~e</u>', 'pass1'],
    ['<u>**b** _i_ `c`</u>', 'pass2'],
    ['<sup>**b** _i_ `c`</sup>', 'pass2'],
    ['**a^b^c**', 'pass1'],
  ]

  /** Tokenise without rendering, so the raw state is inspectable. */
  const tokenize = (src, md = mdParser) => {
    const state = new StateCtor(src, md, {}, [])
    md.inline.tokenize(state)
    return state
  }
  /** `_open` / `_close` must nest like brackets with matching names. */
  const nestingProblem = (tokens) => {
    const stack = []
    for (const t of tokens) {
      if (!t.nesting) continue
      if (t.type.endsWith('_open')) stack.push(t.type.slice(0, -'_open'.length))
      else if (t.type.endsWith('_close')) {
        const want = t.type.slice(0, -'_close'.length)
        const got = stack.pop()
        if (got !== want) return `${t.type} at level ${t.level} closed over ${JSON.stringify(got)}`
      } else return `${t.type} has nesting=${t.nesting} but is neither _open nor _close`
    }
    return stack.length ? `unclosed ${JSON.stringify(stack)}` : null
  }
  /** Every `{ delimiters }` record the state still holds — what the post-passes read. */
  const delimiterRecords = (state) =>
    state.tokens_meta.filter((m) => m && m.delimiters).length

  // Baseline: markdown-it itself leaves `tokens_meta` SHORTER than `tokens`,
  // because `pushPending` does not extend it. Prove it on prose with no syntax.
  {
    const plain = tokenize('plain prose with no markup at all')
    check(
      'tokens_meta alignment',
      'BASELINE: markdown-it itself keeps tokens_meta shorter than tokens (pushPending adds no entry)',
      plain.tokens.length > plain.tokens_meta.length,
      `plain prose: tokens=${plain.tokens.length} tokens_meta=${plain.tokens_meta.length} delta=${plain.tokens.length - plain.tokens_meta.length} — so length equality is NOT the invariant to assert`,
    )
  }

  for (const [input, fixedFrom] of ALIGN) {
    const label = JSON.stringify(input)
    const state = tokenize(input)
    const delta = state.tokens.length - state.tokens_meta.length
    const nesting = nestingProblem(state.tokens)
    const census = tagCensus(mdParser.render(input))
    const records = delimiterRecords(state)

    rawPairs.push(
      `tokens_meta alignment ${label}\n      tokens=${state.tokens.length} tokens_meta=${state.tokens_meta.length} delta=${delta} delimiterRecords=${records} (nesting>0 tokens=${state.tokens.filter((t) => t.nesting > 0).length})\n      ${state.tokens.map((t) => `${t.type}${t.content ? '=' + t.content : ''}`).join(' ')}`,
    )

    check(
      'tokens_meta alignment',
      `${label}: the token stream nests like balanced brackets (no retyped delimiter token)`,
      nesting === null,
      nesting ?? `tokens: ${state.tokens.map((t) => t.type).join(' ')}`,
    )
    check(
      'tokens_meta alignment',
      `${label}: the state still holds a delimiter record for every opened level`,
      records > 0,
      `delimiterRecords=${records} tokens_meta.length=${state.tokens_meta.length}`,
    )
    check(
      'tokens_meta alignment',
      `${label}: rendered tags balanced`,
      censusOk(census),
      `html=${JSON.stringify(mdParser.render(input))} → ${orphans(census).join('; ')}`,
    )

    const pass1 = roundTrip(input)
    const doc1 = docNow()
    const pass2 = roundTrip(pass1)
    const doc2 = docNow()
    const pass3 = roundTrip(pass2)
    const doc3 = docNow()
    if (fixedFrom === 'pass1') {
      check('tokens_meta alignment', `${label}: pass2 === pass1`, pass2 === pass1, `pass1=${JSON.stringify(pass1)} pass2=${JSON.stringify(pass2)}`)
    } else {
      check(
        'tokens_meta alignment',
        `${label}: pass3 === pass2 and the doc is byte-identical from pass 2 on`,
        pass3 === pass2 && docJson(doc3) === docJson(doc2),
        `pass1=${JSON.stringify(pass1)} pass2=${JSON.stringify(pass2)} pass3=${JSON.stringify(pass3)} doc2=${docJson(doc2)} doc3=${docJson(doc3)}`,
      )
    }
    check(
      'tokens_meta alignment',
      `${label}: no character of text is lost`,
      docText(doc1) === docText(doc2),
      `text ${JSON.stringify(docText(doc1))} → ${JSON.stringify(docText(doc2))} pass1=${JSON.stringify(pass1)}`,
    )
    rawPairs.push(`tokens_meta alignment ${label} round-trip\n      pass1 ${JSON.stringify(pass1)}\n      pass2 ${JSON.stringify(pass2)}\n      doc1  ${docJson(doc1)}`)
  }

  // The team-lead's exact example, pinned to the exact expected token stream.
  {
    const src = '**a^b^c~d~e<u>f</u>**'
    const got = tokenize(src)
      .tokens.map((t) => `${t.type}${t.content ? '=' + t.content : ''}`)
      .join(' ')
    const want =
      'text=* text=* text=a sup_open text=b sup_close text=c sub_open text=d sub_close text=e u_open text=f u_close text=* text=*'
    const pass1 = roundTrip(src)
    const pass2 = roundTrip(pass1)
    check(
      'tokens_meta alignment',
      `${JSON.stringify(src)}: exact expected token stream`,
      got === want,
      `got  ${got}\n        want ${want}`,
    )
    // The parser still reads the legacy `^b^` / `~d~` spellings (the token
    // stream above proves it), but the serialiser upgrades both to the
    // canonical HTML forms. Every other delimiter is preserved verbatim, so
    // this is a rewrite of those two spellings and nothing else.
    check(
      'tokens_meta alignment',
      `${JSON.stringify(src)}: legacy ^b^ and ~d~ are upgraded to <sup>/<sub> and the rest is verbatim`,
      pass1 === '**a<sup>b</sup>c<sub>d</sub>e<u>f</u>**',
      `pass1=${JSON.stringify(pass1)}`,
    )
    check(
      'tokens_meta alignment',
      `${JSON.stringify(src)}: pass2 === pass1 (upgrade is a fixed point)`,
      pass2 === pass1,
      `pass1=${JSON.stringify(pass1)} pass2=${JSON.stringify(pass2)}`,
    )
  }
}

// ── 5c. is the padding load-bearing? differential vs an UNPADDED build ────
// The strongest available check of "did this change introduce a regression":
// bundle the very same extension set twice — once from the current source, once
// with only the `tokens_meta` padding removed by an esbuild load plugin — and
// compare every observable. If the two agree on the rendered HTML, the saved
// string and every round trip, the padding is behaviour-neutral.
//
// It also quantifies what the padding does: `delta = tokens.length -
// tokens_meta.length` must jump by exactly the number of merged inner tokens.
{
  const PAD_BLOCK =
    '        if (state.tokens_meta) {\n' +
    '          for (let i = 0; i < inner.length; i++) state.tokens_meta.push(null)\n' +
    '        }\n'

  const { readFile } = await import('node:fs/promises')
  const unpaddedBuilt = await build({
    stdin: {
      contents: `export { buildExtensions } from './src/plugins/articler/extensions.ts'\nexport { Editor } from '@tiptap/core'\n`,
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    external: ['electron'],
    write: false,
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'strip-tokens-meta-pad',
        setup(b) {
          b.onLoad({ filter: /marks\.ts$/ }, async (args) => {
            const src = await readFile(args.path, 'utf8')
            if (!src.includes(PAD_BLOCK)) {
              throw new Error(
                `the tokens_meta padding block was not found verbatim in ${args.path} — it has been reworded, so this differential is stale and must be updated rather than silently passing`,
              )
            }
            return { contents: src.replace(PAD_BLOCK, ''), loader: 'ts' }
          })
        },
      },
    ],
  })
  const unpaddedFile = join(dir, 'bundle-unpadded.mjs')
  writeFileSync(unpaddedFile, unpaddedBuilt.outputFiles[0].text)
  const unpaddedMod = await import(pathToFileURL(unpaddedFile).href)
  const edNoPad = new unpaddedMod.Editor({
    element: win.document.createElement('div'),
    extensions: unpaddedMod.buildExtensions(),
    content: '',
  })
  const mdNoPad = edNoPad.storage.markdown.parser.md
  const rtNoPad = (s) => {
    edNoPad.commands.setContent(s, false)
    return edNoPad.storage.markdown.getMarkdown()
  }
  const deltaOf = (md, src) => {
    const st = new md.inline.State(src, md, {}, [])
    md.inline.tokenize(st)
    return st.tokens.length - st.tokens_meta.length
  }

  const DIFF = ['**a^b^c~d~e<u>f</u>**', '**^a^~b~<u>c</u>**', '**a<u>b^c^d</u>e**', '<u>**b** _i_ `c`</u>', '**^xy^**', 'plain prose with no markup at all']

  for (const src of DIFF) {
    const label = JSON.stringify(src)
    const htmlPad = mdParser.render(src)
    const htmlNo = mdNoPad.render(src)
    const p1Pad = roundTrip(src)
    const p1No = rtNoPad(src)
    const p2Pad = roundTrip(p1Pad)
    const p2No = rtNoPad(p1No)
    const dPad = deltaOf(mdParser, src)
    const dNo = deltaOf(mdNoPad, src)

    rawPairs.push(
      `padding differential ${label}\n      padded   html ${JSON.stringify(htmlPad)}\n               pass1 ${JSON.stringify(p1Pad)} pass2 ${JSON.stringify(p2Pad)} delta=${dPad}\n      UNPADDED html ${JSON.stringify(htmlNo)}\n               pass1 ${JSON.stringify(p1No)} pass2 ${JSON.stringify(p2No)} delta=${dNo}`,
    )

    check('padding differential', `${label}: md.render identical with and without the padding`, htmlPad === htmlNo, `padded=${JSON.stringify(htmlPad)} unpadded=${JSON.stringify(htmlNo)}`)
    check('padding differential', `${label}: pass1 identical`, p1Pad === p1No, `padded=${JSON.stringify(p1Pad)} unpadded=${JSON.stringify(p1No)}`)
    check('padding differential', `${label}: pass2 identical`, p2Pad === p2No, `padded=${JSON.stringify(p2Pad)} unpadded=${JSON.stringify(p2No)}`)
    check('padding differential', `${label}: the token stream is the same length (the padding adds meta, not tokens)`, (() => {
      const a = new mdParser.inline.State(src, mdParser, {}, [])
      const b = new mdNoPad.inline.State(src, mdNoPad, {}, [])
      mdParser.inline.tokenize(a)
      mdNoPad.inline.tokenize(b)
      return a.tokens.length === b.tokens.length
    })(), `padded tokens=${(() => { const a = new mdParser.inline.State(src, mdParser, {}, []); mdParser.inline.tokenize(a); return a.tokens.length })()} unpadded tokens=${(() => { const b = new mdNoPad.inline.State(src, mdNoPad, {}, []); mdNoPad.inline.tokenize(b); return b.tokens.length })()}`)
  }

  // Prove the strip actually took effect: removing the padding must make
  // `tokens_meta` strictly shorter on a string that merges inner tokens.
  {
    const src = '**a^b^c~d~e<u>f</u>**'
    const dPad = deltaOf(mdParser, src)
    const dNo = deltaOf(mdNoPad, src)
    check(
      'padding differential',
      'the unpadded build really is unpadded (delta grows by the merged inner-token count)',
      dNo > dPad,
      `padded delta=${dPad} unpadded delta=${dNo} → the padding adds ${dNo - dPad} entries for ${JSON.stringify(src)}`,
    )
    notes.push(
      `padding differential: for ${JSON.stringify(src)} the padded build leaves tokens_meta ${dPad} entries short of tokens, the unpadded build ${dNo}. ` +
        `That gap is entirely markdown-it's own — \`pushPending\` (state_inline.mjs:40) appends to \`tokens\` without extending \`tokens_meta\`; plain prose with no markup already shows delta=1. ` +
        `All three consumers (emphasis.mjs:109, strikethrough.mjs:113, balance_pairs.mjs:115) use the loop variable ONLY to index tokens_meta, never state.tokens, so the padding cannot change which delimiter records are visited — and the differential above confirms it changes no observable output.`,
    )
  }

  edNoPad.destroy()
}

// ── 6. adjacency defect (bold drop on `**` preceded by `>`) — FIXED (#1219→#1221) ─
// The OLD serialiser emitted `**<u>a</u>***b*` for bold+underline on `a` followed
// by italic on `b`. markdown-it's flanking rule refuses to let a `**` run CLOSE
// when the preceding character is punctuation, and `>` is punctuation, so that
// string loses bold. The fix makes the HTML-form marks serialise OUTERMOST
// (registered before StarterKit in `buildExtensions`) so the `**` close is
// preceded by text, not by `>`; and tiptap-markdown's redundant `trimInline`
// post-pass (which corrupted the `>` adjacency into `<u***x***</u>`) is disabled
// by a pnpm patch on `tiptap-markdown@0.8.10`. prosemirror-markdown's own
// whitespace expulsion (driven by the `expelEnclosingWhitespace` flag on the
// `em`/`strong`/`~~` specs) is untouched and still works.
//
// The control below contains NONE of our marks and STILL fails identically —
// proving the underlying flanking limitation is markdown-it's, not the marks'.
{
  const CONTROL = '**a!***b*'   // bold over "a!" then italic on "b" — no new marks
  const OLD_SHAPE = '**<u>a</u>***b*'  // what the PRE-FIX serialiser emitted (never produced now)
  const NEW_SHAPE = '<u>**a**</u>*b*'  // what the CURRENT serialiser emits (fixed)

  const controlHtml = mdParser.render(CONTROL)
  const oldHtml = mdParser.render(OLD_SHAPE)
  const newHtml = mdParser.render(NEW_SHAPE)
  const controlPass1 = roundTrip(CONTROL)
  const controlDoc = docNow()
  const oldPass1 = roundTrip(OLD_SHAPE)
  const oldDoc = docNow()
  const newPass1 = roundTrip(NEW_SHAPE)
  const newDoc = docNow()

  rawHtml.push(`adjacency CONTROL ${JSON.stringify(CONTROL)}\n      ${JSON.stringify(controlHtml)}`)
  rawHtml.push(`adjacency OLD_SHAPE ${JSON.stringify(OLD_SHAPE)}\n      ${JSON.stringify(oldHtml)}`)
  rawHtml.push(`adjacency NEW_SHAPE ${JSON.stringify(NEW_SHAPE)}\n      ${JSON.stringify(newHtml)}`)
  rawPairs.push(
    `adjacency\n      CONTROL ${JSON.stringify(CONTROL)}\n        md.render ${JSON.stringify(controlHtml)}\n        pass1     ${JSON.stringify(controlPass1)}\n        doc1      ${docJson(controlDoc)}\n      OLD_SHAPE ${JSON.stringify(OLD_SHAPE)}\n        md.render ${JSON.stringify(oldHtml)}\n        pass1     ${JSON.stringify(oldPass1)}\n        doc1      ${docJson(oldDoc)}\n      NEW_SHAPE ${JSON.stringify(NEW_SHAPE)}\n        md.render ${JSON.stringify(newHtml)}\n        pass1     ${JSON.stringify(newPass1)}\n        doc1      ${docJson(newDoc)}`,
  )

  check(
    'adjacency defect',
    `CONTROL ${JSON.stringify(CONTROL)} (no new marks): the closing ** cannot close — pure markdown-it flanking`,
    !controlHtml.includes('<strong>') && controlPass1.includes('\\*\\*'),
    `md.render=${JSON.stringify(controlHtml)} pass1=${JSON.stringify(controlPass1)}`,
  )
  check(
    'adjacency defect',
    `OLD_SHAPE ${JSON.stringify(OLD_SHAPE)} (what the pre-fix serialiser emitted) fails the same way as the control — proves the limitation is markdown-it's, not the marks'`,
    !oldHtml.includes('<strong>') && oldPass1.includes('\\*\\*') && !controlHtml.includes('<strong>'),
    `md.render=${JSON.stringify(oldHtml)} pass1=${JSON.stringify(oldPass1)}`,
  )
  check(
    'adjacency defect',
    `NEW_SHAPE ${JSON.stringify(NEW_SHAPE)} (what the current serialiser emits): bold is PRESERVED — the #1219 fix works`,
    newHtml.includes('<strong>') && newPass1.includes('**') && marksSeen(newDoc).includes('bold'),
    `md.render=${JSON.stringify(newHtml)} pass1=${JSON.stringify(newPass1)} doc=${docJson(newDoc)}`,
  )
  check(
    'adjacency defect',
    'CONTROL round-trips the same way regardless of our marks (fixed point, keeps the literal **)',
    (() => {
      const c2 = roundTrip(controlPass1)
      return c2 === controlPass1
    })(),
    `control pass1=${JSON.stringify(controlPass1)}`,
  )
  notes.push(
    `adjacency defect: bold+underline on \`a\` followed immediately by italic on \`b\` used to serialise to ${JSON.stringify(OLD_SHAPE)}, which loses bold because markdown-it refuses a closing \`**\` run whose preceding character is punctuation (\`>\`). ` +
      `The new-mark-free control ${JSON.stringify(CONTROL)} (bold over "a!" + italic) behaves identically — so the limitation is markdown-it's flanking rule, not the marks. ` +
      `The parse-path fix (#1219→#1221) makes the serialiser emit ${JSON.stringify(NEW_SHAPE)} instead (underline outermost + tiptap-markdown \`trimInline\` patch), which round-trips with bold intact.`,
  )
}

// ── 6. the `mixable` reorder NOTE: cosmetic only, doc is a fixed point ─────
{
  const markOf = (name) => editor.schema.marks[name].create()
  const doc = editor.schema.nodes.doc.create(null, [
    editor.schema.nodes.paragraph.create(null, [
      editor.schema.text('L'),
      editor.schema.text(' ', [markOf('superscript')]),
      editor.schema.text('y', [markOf('superscript'), markOf('underline')]),
      editor.schema.text('R'),
    ]),
  ])
  const pass1 = editor.storage.markdown.serializer.serialize(doc)
  const d1 = roundTrip(pass1)
  const doc1 = docNow()
  const pass2 = roundTrip(d1)
  const doc2 = docNow()
  const pass3 = roundTrip(pass2)
  const doc3 = docNow()
  rawPairs.push(
    `mixable reorder\n      built doc ${JSON.stringify(describeDoc(doc))}\n      pass1 ${JSON.stringify(pass1)}\n      pass2 ${JSON.stringify(pass2)}\n      pass3 ${JSON.stringify(pass3)}\n      doc1  ${JSON.stringify(doc1)}`,
  )
  check('mixable reorder', 'the whitespace never lands inside a mark', !doc1.some((n) => /^\s+$/.test(n.text) && n.marks.length > 0), `doc1=${JSON.stringify(doc1)}`)
  check('mixable reorder', 'no character of text is lost (pass1 → pass2)', doc1.map((n) => n.text).join('') === doc2.map((n) => n.text).join(''), `doc1=${JSON.stringify(doc1)} doc2=${JSON.stringify(doc2)}`)
  check('mixable reorder', 'the same marks are still attached', JSON.stringify(marksSeen(doc1)) === JSON.stringify(marksSeen(doc2)), `doc1=${JSON.stringify(marksSeen(doc1))} doc2=${JSON.stringify(marksSeen(doc2))}`)
  check('mixable reorder', 'pass2 → pass3 is a fixed point (string)', pass3 === pass2, `pass2=${JSON.stringify(pass2)} pass3=${JSON.stringify(pass3)}`)
  check('mixable reorder', 'pass2 → pass3 is a fixed point (doc, byte-identical)', JSON.stringify(doc3) === JSON.stringify(doc2), `doc2=${JSON.stringify(doc2)} doc3=${JSON.stringify(doc3)}`)
}

// ── 7. report ──────────────────────────────────────────────────────────────
editor.destroy()
rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
console.log('\n  Articler parse path — independent adversarial test\n')
let lastGroup = null
for (const r of results) {
  if (r.group !== lastGroup) {
    console.log(`\n  ── ${r.group} ──`)
    lastGroup = r.group
  }
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}

if (failed.length) {
  console.log('\n  Raw rendered HTML (all cases):')
  for (const r of rawHtml) console.log(`  · ${r}`)
  console.log('\n  Raw input/output pairs (all cases):')
  for (const r of rawPairs) console.log(`  · ${r}`)
}

if (notes.length) {
  console.log('\n  Observations (not pass/fail):')
  for (const n of notes) console.log(`  NOTE  ${n}`)
}

const perGroup = [...new Set(results.map((r) => r.group))].map((g) => {
  const inGroup = results.filter((r) => r.group === g)
  return `${g}: ${inGroup.filter((r) => r.pass).length}/${inGroup.length}`
})
console.log(`\n  by group — ${perGroup.join(' | ')}`)
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
