// CHARACTERISATION HARNESS, not a pass/fail gate — it prints the raw
// pass1/pass2/frag state of every case and exits 0 unconditionally, because it
// documents a KNOWN DEFECT that is deliberately not fixed yet.
//
// ── Root cause ────────────────────────────────────────────────────────────
// markdown-it's two-wing delimiter scan (`state_inline.scanDelims`, CommonMark
// rules 6-7) decides whether a `**` / `__` / `~~` run can open or close:
//
//   right_flanking = !isLastWhiteSpace
//                 && (!isLastPunctChar || isNextWhiteSpace || isNextPunctChar)
//   left_flanking  = !isNextWhiteSpace
//                 && (!isNextPunctChar || isLastWhiteSpace || isLastPunctChar)
//
// Only the CHARACTER CLASS of the two neighbours matters. Marks are irrelevant,
// `nodes/marks.ts` is irrelevant, and so is the serializer's nesting. A run
// whose flanking test fails is never matched, the mark is dropped, and the
// delimiters degrade into literal text carrying backslash escapes.
//
// So the two ways a correct document becomes unrepresentable:
//
//   CLOSE broken  prev = punctuation, next = letter/digit
//                 `**a!**b`  ·  `**中文。**再`  ·  `**<u>a</u>**b`
//   OPEN  broken  prev = letter/digit, next = punctuation
//                 `a**<u>b</u>**`   (`<` is punctuation)
//
// The real defect is therefore a SERIALIZER bug, not a mark bug: it emits
// delimiters in positions that cannot be recognised when the document is read
// back, and markdown has no clean escape hatch for either shape. Chinese prose
// hits the CLOSE case constantly, because sentences are not space-separated —
// bolding 「中文。」 and continuing with 「再」 is the default way to write.
//
// ── Pre-existing, not introduced by nodes/marks.ts ────────────────────────
// T1 `bold("a!") + text("b")` and T3 `bold("中文。") + text("再")` are plain
// StarterKit bold with no Articler mark anywhere, built straight from the
// toolbar, and they corrupt identically. The new `<u>`/`^…^`/`~…~` marks merely
// add more entry points to a defect page mode has had since it landed.
//
// ── Case table (probe output is the source of truth; keep this in sync) ────
//   A  <u>**a**</u>*b*      ok    FIXED (#1219→#1221): HTML-form marks serialise OUTERMOST (registered before StarterKit) and tiptap-markdown's `trimInline` post-pass is patched off, so the `**` close is preceded by text, not `>`
//   B  ~~**a**~~*b*         FAIL  same, via strike
//   C  **a***b*             ok    raw adjacent `***` is fine
//   D  <sup>**a**</sup>*b*  FAIL  same, via superscript
//   E  <u>**a**</u> *b*     ok    next char is whitespace
//   F  <u>a</u>**b**        ok    `**` opens on a letter
//   G  <u>**a**</u>b        FAIL  simplest broken shape
//   H  **<u>a</u>**b       FAIL  the string G degrades into
//   I  <sup>a</sup>*b*      ok    italic unaffected
//   J  <u>a</u>*b*          ok    italic unaffected
//   K  <u>**a**</u> ~~b~~   ok    next char is whitespace
//   L  ~~**a**~~b           FAIL  PRE-EXISTING (no mark from marks.ts)
//   M  **~~a~~**b           FAIL  PRE-EXISTING (no mark from marks.ts)
//   N  ~~a~~b               ok
//   O  <u>**a**</u>         ok    end of line
//   P  **a!**b              FAIL  no marks at all — punctuation alone
//   Q  **中文。**再         FAIL  U+3002 counts as punctuation
//   R  a**<u>b</u>**        FAIL  OPEN broken
//   S  **<u>a</u>**-b       ok    next char is punctuation
//   T  **<u>a</u>**~~b~~    ok    next char is punctuation
//   U  **a!** b             ok    next char is whitespace
//   T1 bold("a!")+text("b")            FAIL  built from the toolbar, no mark of mine
//   T2 bold(underline("a"))+text("b")  FAIL  toolbar
//   T3 bold("中文。")+text("再")        FAIL  toolbar, pure StarterKit
//
// When someone fixes this, turn this file into an assertion suite: the T1/T2/T3
// and P/Q/R rows are the regression set that matters most, since they are the
// ones a real user reaches without touching any Articler feature.
//
// Usage:
//   node \
//     scripts/probe_articler_delimiter_adjacency.mjs
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()

const out = await build({
  stdin: {
    contents: [
      `export { buildExtensions } from './src/plugins/articler/extensions.ts'`,
      `export { Editor } from '@tiptap/core'`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['electron'],
  logLevel: 'warning',
  write: false,
})

const dir = mkdtempSync(join(tmpdir(), 'articler-probe-'))
const file = join(dir, 'bundle.mjs')
writeFileSync(file, out.outputFiles[0].text)

const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
globalThis.window = win
globalThis.document = win.document
Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true })
globalThis.DOMParser = win.DOMParser
globalThis.Node = win.Node
globalThis.Element = win.Element
globalThis.HTMLElement = win.HTMLElement
globalThis.getComputedStyle = win.getComputedStyle
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)

const { buildExtensions, Editor } = await import(pathToFileURL(file).href)

const CASES = [
  ['A  <u>**a**</u>*b*', '<u>**a**</u>*b*'],
  ['B  ~~**a**~~*b*', '~~**a**~~*b*'],
  ['C  **a***b*', '**a***b*'],
  ['D  <sup>**a**</sup>*b*', '<sup>**a**</sup>*b*'],
  ['E  <u>**a**</u> *b*', '<u>**a**</u> *b*'],
  // Blast-radius probes: which common shapes are actually affected?
  ['F  <u>a</u>**b**', '<u>a</u>**b**'],
  ['G  <u>**a**</u>b', '<u>**a**</u>b'],
  ['H  **<u>a</u>**b', '**<u>a</u>**b'],
  ['I  <sup>a</sup>*b*', '<sup>a</sup>*b*'],
  ['J  <u>a</u>*b*', '<u>a</u>*b*'],
  ['K  <u>**a**</u> ~~b~~', '<u>**a**</u> ~~b~~'],
  // Strike-only analogues of G/D: strike is StarterKit/GFM, entirely outside
  // nodes/marks.ts — if these break too, the defect predates this change.
  ['L  ~~**a**~~b', '~~**a**~~b'],
  ['M  **~~a~~**b', '**~~a~~**b'],
  ['N  ~~a~~b', '~~a~~b'],
  ['O  <u>**a**</u>', '<u>**a**</u>'],
  // Cases surfaced by the independent verifier, which WIDEN the blast radius:
  // if these fail, the trigger is purely the adjacent character classes and has
  // nothing to do with marks at all — plain text punctuation is enough.
  ['P  **a!**b', '**a!**b'],
  ['Q  **中文。**再', '**中文。**再'],
  ['R  a**<u>b</u>**', 'a**<u>b</u>**'],
  ['S  **<u>a</u>**-b', '**<u>a</u>**-b'],
  ['T  **<u>a</u>**~~b~~', '**<u>a</u>**~~b~~'],
  ['U  **a!** b', '**a!** b'],
]

// Reached from the TOOLBAR, not from typed markdown: this is the document the
// user gets after selecting `a!`, hitting Bold, and typing `b`. Plus the same
// for underlined bold + trailing text, and a Chinese sentence pair.
const TOOLBAR_DOCS = [
  [
    'T1 toolbar: bold("a!") + text("b")',
    {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', marks: [{ type: 'bold' }], text: 'a!' },
            { type: 'text', text: 'b' },
          ],
        },
      ],
    },
  ],
  [
    'T2 toolbar: bold(underline("a")) + text("b")',
    {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', marks: [{ type: 'bold' }, { type: 'underline' }], text: 'a' },
            { type: 'text', text: 'b' },
          ],
        },
      ],
    },
  ],
  [
    'T3 toolbar: bold("中文。") + text("再")',
    {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', marks: [{ type: 'bold' }], text: '中文。' },
            { type: 'text', text: '再' },
          ],
        },
      ],
    },
  ],
]

const host = document.createElement('div')
document.body.appendChild(host)

// Collect `"text"[mark+mark]` per text fragment — the honest measure of "did the
// user's characters and formatting survive". Comparing raw markdown strings
// would count delimiters as text and report false losses.
function fragsOf(json) {
  const out = []
  const walk = (n) => {
    if (n.type === 'text') {
      out.push(`${JSON.stringify(n.text)}[${(n.marks ?? []).map((m) => m.type).join('+') || '-'}]`)
    }
    ;(n.content ?? []).forEach(walk)
  }
  walk(json)
  return out.join(' ')
}

function docText(json) {
  return (json.content ?? [])
    .flatMap((b) => (b.content ?? []).map((c) => c.text ?? ''))
    .join('')
}

// `content` is either a markdown string (typed into source mode, or pasted) or a
// ProseMirror JSON document (what the toolbar produces).
const ALL = [...CASES, ...TOOLBAR_DOCS]

for (const [label, content] of ALL) {
  const editor = new Editor({
    element: host,
    extensions: buildExtensions(),
    content,
  })
  const json1 = editor.getJSON()
  const ser = editor.storage.markdown.getMarkdown()
  // Round 2: feed the serialized markdown back in, as autosave → reopen does.
  editor.commands.setContent(ser, false)
  const md2 = editor.storage.markdown.getMarkdown()
  const json2 = editor.getJSON()

  const stable = ser === md2 ? 'STABLE  ' : 'UNSTABLE'
  const textKept = docText(json1) === docText(json2)
  const marksKept = fragsOf(json1) === fragsOf(json2)
  console.log(`\n${label}`)
  console.log(`  in      : ${typeof content === 'string' ? JSON.stringify(content) : 'ProseMirror doc'}`)
  console.log(`  doc1    : ${fragsOf(json1)}`)
  console.log(`  pass1   : ${JSON.stringify(ser)}`)
  console.log(`  pass2   : ${JSON.stringify(md2)}`)
  console.log(`  doc2    : ${fragsOf(json2)}`)
  console.log(`  ${stable}  text-kept=${textKept}  marks-kept=${marksKept}`)
  editor.destroy()
}
console.log('')
try {
  rmSync(dir, { recursive: true, force: true })
} catch {
  /* best effort */
}
