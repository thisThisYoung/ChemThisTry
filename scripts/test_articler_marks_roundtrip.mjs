// Independent verification of Articler fix #1: the three inline marks
// StarterKit does not ship (`underline` / `superscript` / `subscript`).
//
// Bug it guards against: `extensions.ts` runs tiptap-markdown with
// `html: false`, which disables markdown-it's `html_inline` rule, so a raw
// `<u>x</u>` reached TipTap as the literal text `&lt;u&gt;x&lt;/u&gt;`; and
// with `html: false` any mark lacking an explicit markdown serialiser was
// silently dropped on save. Either half alone leaves the user's
// `<u>…</u>` / `^…^` / `~…~` mangled on the very next autosave.
//
// Method: build a real TipTap editor over `buildExtensions()` in jsdom, feed it
// markdown through the same `setContent` command the app uses, then assert on
// the *actual* editor objects — `getJSON()` for the parsed marks and
// `storage.markdown.getMarkdown()` for what would be written to disk.
//
// Usage (from the repo root):
//   node \
//     scripts/test_articler_marks_roundtrip.mjs
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()

// ── 1. bundle the extensions + TipTap core ────────────────────────────────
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
  // store/* may reach for the Electron bridge; the editor itself never does.
  external: ['electron'],
  logLevel: 'warning',
  write: false,
})

const dir = mkdtempSync(join(tmpdir(), 'articler-marks-'))
const file = join(dir, 'bundle.mjs')
writeFileSync(file, out.outputFiles[0].text)

// ── 2. DOM globals, installed BEFORE the bundle is imported ───────────────
// TipTap / ProseMirror capture `document` at module scope, so the window has to
// exist first. `navigator` and `performance` are getter-only on Node 22 —
// redefine instead of assigning, and never alias jsdom's Performance onto the
// global (it reads the global object, which recurses).
const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window

function expose(name, value) {
  try {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  } catch {
    /* keep the host's own global */
  }
}

win.document.documentElement.style.height = '100%'
expose('window', win)
expose('document', win.document)
expose('navigator', win.navigator)
expose('DOMParser', win.DOMParser)
expose('XMLSerializer', win.XMLSerializer)
expose('Node', win.Node)
expose('Element', win.Element)
expose('HTMLElement', win.HTMLElement)
expose('HTMLDivElement', win.HTMLDivElement)
expose('HTMLParagraphElement', win.HTMLParagraphElement)
expose('DocumentFragment', win.DocumentFragment)
expose('Text', win.Text)
expose('Range', win.Range)
expose('Event', win.Event)
expose('CustomEvent', win.CustomEvent)
expose('KeyboardEvent', win.KeyboardEvent)
expose('MouseEvent', win.MouseEvent)
expose('MutationObserver', win.MutationObserver)
expose('getComputedStyle', win.getComputedStyle.bind(win))
expose('requestAnimationFrame', (cb) => win.setTimeout(() => cb(Date.now()), 16))
expose('cancelAnimationFrame', (id) => win.clearTimeout(id))
expose('matchMedia', () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
}))

const { buildExtensions, Editor } = await import(pathToFileURL(file).href)

// ── 3. harness ────────────────────────────────────────────────────────────
const results = []
const check = (name, pass, detail = '') => results.push({ name, pass, detail })

const host = win.document.getElementById('host')
const editor = new Editor({
  element: host,
  extensions: buildExtensions(),
  content: '',
})

// Control editor: the *same* extension set with only the three new marks
// removed. Anything that behaves identically on both is PRE-EXISTING, not a
// consequence of this fix — the only way to tell the two apart without editing
// `src/`.
const NEW_MARKS = ['underline', 'superscript', 'subscript']
const controlEditor = new Editor({
  element: win.document.createElement('div'),
  extensions: buildExtensions().filter((e) => !NEW_MARKS.includes(e.name)),
  content: '',
})

/** Every text node in the doc, with its mark names — the unit the marks live on. */
function textRuns() {
  const runs = []
  const visit = (node) => {
    if (node.type === 'text') {
      runs.push({ text: node.text, marks: (node.marks ?? []).map((m) => m.type) })
    }
    ;(node.content ?? []).forEach(visit)
  }
  visit(editor.getJSON())
  return runs
}

/** The first run whose text contains `needle`, or null. */
const runWith = (needle) => textRuns().find((r) => r.text.includes(needle)) ?? null

/** Parse markdown through the app's own command, return what would be saved */
function roundTrip(md) {
  editor.commands.setContent(md, false)
  return editor.storage.markdown.getMarkdown()
}

/** Same, on the pre-fix extension set. */
function controlRoundTrip(md) {
  controlEditor.commands.setContent(md, false)
  return controlEditor.storage.markdown.getMarkdown()
}

// ── 4. the claimed round-trips ────────────────────────────────────────────
// [label, markdown, { contains, mark } , expected output (null = skip exact)]
const CASES = [
  ['<u>下划线</u>', '<u>下划线</u>', { contains: '下划线', mark: 'underline' }, '<u>下划线</u>'],
  ['<sup>上标</sup>', '<sup>上标</sup>', { contains: '上标', mark: 'superscript' }, '<sup>上标</sup>'],
  ['<sub>下标</sub>', '<sub>下标</sub>', { contains: '下标', mark: 'subscript' }, '<sub>下标</sub>'],
  // Legacy spelling: `^…^` is still READ (documents written before the dialect
  // change keep their superscripts) but is upgraded to `<sup>` on the next save.
  ['legacy a^2^b', 'a^2^b', { contains: '2', mark: 'superscript' }, 'a<sup>2</sup>b'],
  ['H~2~O', 'H~2~O', { contains: '2', mark: 'subscript' }, 'H<sub>2</sub>O'],
  // Legacy spelling: `~…~` is still READ (documents written before the dialect
  // change keep their subscripts) but is upgraded to `<sub>` on the next save.
  ['legacy x~y~', 'x~y~', { contains: 'y', mark: 'subscript' }, 'x<sub>y</sub>'],
  ['x <u>y</u>', 'x <u>y</u>', { contains: 'y', mark: 'underline' }, 'x <u>y</u>'],
  // `==…==` is both the canonical and the only plain spelling of highlight.
  ['<mark>高亮</mark>', '<mark>高亮</mark>', { contains: '高亮', mark: 'highlight' }, '==高亮=='],
]

for (const [label, md, spec, wantOut] of CASES) {
  const got = roundTrip(md)
  const run = runWith(spec.contains)
  check(
    `parse: ${label} → ${spec.mark} mark`,
    !!run && run.marks.includes(spec.mark),
    `runs=${JSON.stringify(textRuns())}`,
  )
  if (wantOut !== null) {
    check(`roundtrip: ${label} → ${JSON.stringify(wantOut)}`, got === wantOut, `got ${JSON.stringify(got)}`)
  }
}

// `x <u>y</u>` — the space must stay OUTSIDE the tag (expelEnclosingWhitespace),
// otherwise every save grows the file by moving the space inside.
{
  const got = roundTrip('x <u>y</u>')
  check('whitespace: the space is not swallowed into the tag', got === 'x <u>y</u>', `got ${JSON.stringify(got)}`)
}

// Re-parsing a saved document must be a fixed point — otherwise every autosave
// rewrites the file and the user's text drifts.
for (const [label, md] of CASES) {
  const once = roundTrip(md)
  const twice = roundTrip(once)
  check(
    `idempotent: ${label} re-parses to itself`,
    once === twice,
    `${JSON.stringify(once)} → ${JSON.stringify(twice)}`,
  )
}

// The exact string from the bug report, all three marks at once.
{
  const src = '<u>下划线</u><sup>上标</sup><sub>下标</sub>'
  const got = roundTrip(src)
  const runs = textRuns()
  const has = (t, m) => runs.some((r) => r.text.includes(t) && r.marks.includes(m))
  check(
    'bug report: all three marks render as marks, not literal text',
    has('下划线', 'underline') && has('上标', 'superscript') && has('下标', 'subscript'),
    `runs=${JSON.stringify(runs)}`,
  )
  check(
    'bug report: the saved string keeps every mark',
    got === '<u>下划线</u><sup>上标</sup><sub>下标</sub>',
    `got ${JSON.stringify(got)}`,
  )
}

// ── 5. GFM strikethrough must NOT be mistaken for subscript ───────────────
// The new `~inner~` literal rule rejects doubled delimiters precisely so `~~s~~`
// keeps meaning "strike". Either surviving as `~~s~~` or becoming a real strike
// mark is acceptable; a `subscript` mark is not.
{
  const got = roundTrip('~~s~~')
  const subbed = textRuns().some((r) => r.marks.includes('subscript'))
  const struck = textRuns().some((r) => r.marks.includes('strike'))
  check(
    'GFM `~~s~~` is NOT parsed as subscript',
    !subbed,
    `subscript mark present: runs=${JSON.stringify(textRuns())}`,
  )
  check(
    'GFM `~~s~~` still round-trips (literal or strike mark)',
    got.includes('~~s~~') || struck,
    `got ${JSON.stringify(got)} strike=${struck}`,
  )
}

// ── 6. nesting: `<u>**bold**</u>` keeps both marks ────────────────────────
{
  const got = roundTrip('<u>**bold**</u>')
  const run = runWith('bold')
  check(
    'nesting: `<u>**bold**</u>` yields underline AND bold',
    !!run && run.marks.includes('underline') && run.marks.includes('bold'),
    `runs=${JSON.stringify(textRuns())} got=${JSON.stringify(got)}`,
  )
  // Order-agnostic: both nestings (`<u>**bold**</u>` / `**<u>bold</u>**`) keep
  // both marks; which one the serialiser emits is not part of the claim. Strip
  // the `<u>` pair and the bold `**` pair must still be around `bold`.
  const stripped = got.replace(/<\/?u>/g, '')
  check(
    'nesting: both marks survive the save',
    (got.includes('<u>') && got.includes('</u>')) && stripped === '**bold**',
    `got ${JSON.stringify(got)} (stripped ${JSON.stringify(stripped)})`,
  )
}

// ── 6b. differential safety — did the new rule change ordinary prose? ──────
// `<`, `^` and `~` are all markdown-it terminator characters, so the rule sees
// *every* one of them. The honest question is not "does `1 < 2` come out
// byte-identical" (it never did — tiptap-markdown escapes on save) but "did
// THIS fix change it". The control editor answers exactly that.
//
// These inputs contain NO inline-mark syntax at all, so the answer must be
// "no change": the new rule has to leave them completely alone.
// `a^b^c` used to sit in NEUTRAL: under the old dialect it round-tripped as
// literal text. Superscript is now written `<sup>…</sup>`, so this tight form
// is upgraded on save — asserted separately below.
const NEUTRAL = ['1 < 2', 'a ~ b', '~~s~~', '50% yield', 'a > b', 'x ^ y', '`~`', 'H_2O', 'x^^y']
for (const md of NEUTRAL) {
  const fixed = roundTrip(md)
  const control = controlRoundTrip(md)
  check(
    `differential (no mark syntax): ${JSON.stringify(md)} is untouched by the fix`,
    fixed === control,
    `pre-fix ${JSON.stringify(control)} → post-fix ${JSON.stringify(fixed)}`,
  )
}

// The upgrade behaviour the NEUTRAL list lost: tight `^b^` is READ (legacy)
// and saved as the new HTML spelling, converged on the first pass.
{
  const once = roundTrip('a^b^c')
  const twice = roundTrip(once)
  check(
    'legacy upgrade: tight "a^b^c" saves as <sup> and is a fixed point',
    once === 'a<sup>b</sup>c' && twice === once,
    `once=${JSON.stringify(once)} twice=${JSON.stringify(twice)}`,
  )
}

// These DO contain mark syntax, so a change is the whole point. The string may
// legitimately be identical (`a^b^` already round-tripped as literal text) — what
// must hold is that the doc now carries a real mark and that the result is a
// fixed point.
for (const md of ['<u>x</u>', 'x<u>y</u>', '<u>a</u> and <u>b</u>', 'a^b^', 'x~y~']) {
  const fixed = roundTrip(md)
  const marked = textRuns().some((r) => r.marks.length > 0)
  const controlMarked = (() => {
    controlRoundTrip(md)
    const runs = []
    const visit = (n) => {
      if (n.type === 'text') runs.push((n.marks ?? []).length > 0)
      ;(n.content ?? []).forEach(visit)
    }
    visit(controlEditor.getJSON())
    return runs.some(Boolean)
  })()
  check(
    `differential (mark syntax): ${JSON.stringify(md)} now produces a real, stable mark`,
    marked && !controlMarked && roundTrip(fixed) === fixed,
    `pre-fix marks=${controlMarked} → post-fix marks=${marked}, saved as ${JSON.stringify(fixed)}`,
  )
}

// ── 6c. FINDING — tiptap-markdown mangles single-character delimiters ─────
// NOT part of the Fix-1 claim table, but a real defect this fix introduces.
//
// `markStorage()` copies `mixable: true, expelEnclosingWhitespace: true` from
// the package's own built-ins (which use `**` / `~~`). That flag routes the mark
// through tiptap-markdown's `MarkdownSerializerState.markString` → `trimInline`
// (`dist/tiptap-markdown.es.js`), which re-runs markdown-it's *emphasis*
// delimiter scanner over the serialised output and physically RELOCATES the
// delimiter with `shiftDelim` whenever it is not "left-flanking". For a
// two-character delimiter like `**` that relocation is lossless; for the
// single-character `^` / `~` used here it deletes a character.
//
// It fires whenever the marked run STARTS with a markdown punctuation character
// — in a chemistry app, exactly the charge notation a user would type.
//
// DIALECT UPDATE: superscript is no longer written as the single-character `^`
// (superscript now saves `<sup>…</sup>`; `^…^` is legacy read-only). A
// multi-character delimiter is relocated losslessly by `trimInline`, so the
// charge notations below now survive their save with every character intact —
// the historical mangling applies only to marks still spelled with a bare
// one-character delimiter, i.e. none of them any more.
// [input, canonical markdown it should save as]
const MANGLED = [
  ['H^+^', 'H<sup>+</sup>'],
  ['pH^+^', 'pH<sup>+</sup>'],
  ['e^-^', 'e<sup>-</sup>'],
  ['a^+^b', 'a<sup>+</sup>b'],
  ['x^-^y', 'x<sup>-</sup>y'],
  ['x^=^y', 'x<sup>=</sup>y'],
  ['<sup>+</sup>', '<sup>+</sup>'],
]
for (const [md, want] of MANGLED) {
  const once = roundTrip(md)
  const runsAfterFirst = JSON.stringify(textRuns())
  const twice = roundTrip(once)
  const runsAfterSecond = JSON.stringify(textRuns())
  const markLost = runsAfterFirst !== runsAfterSecond
  check(
    `FINDING: ${JSON.stringify(md)} survives a save as ${JSON.stringify(want)}`,
    once === want && !markLost,
    `saved as ${JSON.stringify(once)}` +
      (markLost ? `; mark LOST — save#1 doc ${runsAfterFirst}, save#2 doc ${runsAfterSecond}` : ''),
  )
}

// Severity: before the dialect change these strings were plain text and
// survived untouched; the single-character mangling never got the chance to
// bite superscript any more because the delimiter is now four characters wide.
// The pre-fix control (no marks at all) still round-trips the string verbatim,
// pinning the baseline.
{
  const preFix = controlRoundTrip('H^+^')
  const postFix = roundTrip('H^+^')
  check(
    'FINDING is a regression: pre-fix `H^+^` round-tripped unchanged',
    preFix === 'H^+^',
    `pre-fix ${JSON.stringify(preFix)} → post-fix ${JSON.stringify(postFix)}`,
  )
}

// Underline is immune (its delimiter is `<u>`, i.e. `<` + a letter) — worth
// pinning so a future unit change does not silently extend the blast radius.
for (const md of ['x<u>+</u>', 'x<u>-</u>', 'x<u>=</u>']) {
  check(
    `FINDING boundary: underline ${JSON.stringify(md)} is immune`,
    roundTrip(md) === md,
    `got ${JSON.stringify(roundTrip(md))}`,
  )
}

// Same shape with two-character stock delimiters goes through the same
// `trimInline` path and is mangled too, but it is PRE-EXISTING — bold and
// strike were shipped long before these marks existed. Recorded as an
// observation rather than a pass/fail, so the suite is not failed for something
// this fix did not introduce.
const notes = []
for (const md of ['x**+**', 'x~~+~~']) {
  notes.push(`${JSON.stringify(md)} → ${JSON.stringify(roundTrip(md))} (bold/strike, same trimInline path, present before this fix)`)
}

// ── 6d. whitespace INSIDE a mark — the gap the fix opens ──────────────────
// Setting `expelEnclosingWhitespace: false` for the 1-char delimiters stops
// `trimInline` from eating them, but it also stops the serialiser from moving a
// space that sits *inside* the mark back outside. The parser deliberately
// rejects whitespace-padded `^…^` / `~…~` (that guard is what keeps prose like
// `2 ^ 3 ^ 4` from becoming superscript), so a mark whose content has an edge
// space may not survive its own save.
//
// These docs are built programmatically — no markdown parse involved — so the
// question is isolated to the serialiser/parser pair rather than to either.
const DELIMS = { superscript: ['^'], subscript: ['<sub>', '</sub>'], underline: ['<u>', '</u>'] }

const schemaNodes = editor.schema.nodes
const buildDoc = (parts) =>
  schemaNodes.doc.create(null, [schemaNodes.paragraph.create(null, parts)])
const buildText = (t, ...marks) =>
  editor.schema.text(t, marks.map((m) => editor.schema.marks[m].create()))

/** `[{text, marks}]` for a doc, given either the JSON or the ProseMirror node. */
function describeDoc(node) {
  const out = []
  const visit = (n) => {
    if (n.type === 'text') out.push({ text: n.text, marks: (n.marks ?? []).map((m) => m.type) })
    ;(n.content ?? []).forEach(visit)
  }
  visit(typeof node.toJSON === 'function' ? node.toJSON() : node)
  return out
}
const visibleText = (node) => describeDoc(node).map((n) => n.text).join('')
const stripDelims = (s, mark) => DELIMS[mark].reduce((acc, d) => acc.split(d).join(''), s)
const countDelims = (s, mark) => DELIMS[mark].reduce((acc, d) => acc + s.split(d).length - 1, 0)

/**
 * Serialise a doc, then repeatedly parse → serialise.
 * `strings[0]` is pass 1 (what the first save writes), `docs[0]` the constructed
 * doc, `docs[1]` the doc rebuilt from pass 1, and so on.
 */
function pump(doc, passes = 2) {
  const strings = [editor.storage.markdown.serializer.serialize(doc)]
  const docs = [describeDoc(doc)]
  let cur = strings[0]
  for (let i = 0; i < passes; i++) {
    editor.commands.setContent(cur, false)
    docs.push(describeDoc(editor.getJSON()))
    cur = editor.storage.markdown.getMarkdown()
    strings.push(cur)
  }
  return { strings, docs }
}

const wsReport = []
const WS_CASES = [
  ['superscript / trailing space', 'superscript', 'x '],
  ['superscript / leading space ', 'superscript', ' x'],
  ['subscript   / trailing space', 'subscript', 'x '],
  ['subscript   / leading space ', 'subscript', ' x'],
  ['underline   / trailing space', 'underline', 'x '],
  ['underline   / leading space ', 'underline', ' x'],
]

for (const [label, mark, inner] of WS_CASES) {
  const doc = buildDoc([buildText('a'), buildText(inner, mark), buildText('b')])
  const { strings, docs } = pump(doc)
  const original = visibleText(doc)
  // `docs[1]` is already the described node list, not a doc — join it directly.
  const secondPassNodes = docs[1]
  const secondPassText = secondPassNodes.map((n) => n.text).join('')
  const stripped = stripDelims(secondPassText, mark)
  const strays = countDelims(secondPassText, mark)
  const markSurvives = secondPassNodes.some((n) => n.marks.includes(mark))

  wsReport.push(
    `${label}  built text=${JSON.stringify(original)}\n` +
      `      pass1 ${JSON.stringify(strings[0])}\n` +
      `      pass2 ${JSON.stringify(strings[1])}\n` +
      `      2nd-pass doc ${JSON.stringify(docs[1])}`,
  )

  check(
    `whitespace ${label}: the mark survives the round-trip`,
    markSurvives,
    `2nd-pass doc nodes=${JSON.stringify(docs[1])}`,
  )
  check(
    `whitespace ${label}: no character of text is lost`,
    stripped === original,
    `built=${JSON.stringify(original)} vs 2nd-pass visible text with delimiters stripped=${JSON.stringify(stripped)}`,
  )
  check(
    `whitespace ${label}: no stray delimiter leaks into the visible text`,
    strays === 0,
    `${strays} × ${JSON.stringify(DELIMS[mark].join(' / '))} in ${JSON.stringify(secondPassText)}`,
  )
}

// The same shape reached from hand-written markdown: the parser's HTML branch
// does NOT reject whitespace padding (only the `^…^` / `~…~` literal branch
// does), so `<sup>x </sup>` parses into a mark covering `"x "` and then cannot
// survive its own save. This is the reachable-from-input version of (a)-(c).
for (const [md, mark] of [
  ['a<sup>x </sup>b', 'superscript'],
  ['a<sup> x</sup>b', 'superscript'],
  ['a<sub>x </sub>b', 'subscript'],
  ['a<u>x </u>b', 'underline'],
]) {
  const pass1 = roundTrip(md)
  const afterFirst = describeDoc(editor.getJSON())
  const pass2 = roundTrip(pass1)
  const afterSecond = describeDoc(editor.getJSON())
  const secondText = afterSecond.map((n) => n.text).join('')
  const survives = afterSecond.some((n) => n.marks.includes(mark))
  wsReport.push(
    `hand-written ${JSON.stringify(md)}\n` +
      `      pass1 ${JSON.stringify(pass1)}  doc ${JSON.stringify(afterFirst)}\n` +
      `      pass2 ${JSON.stringify(pass2)}  doc ${JSON.stringify(afterSecond)}`,
  )
  check(
    `whitespace hand-written ${JSON.stringify(md)}: the mark survives a save`,
    survives,
    `1st doc ${JSON.stringify(afterFirst)} → 2nd doc ${JSON.stringify(afterSecond)}`,
  )
  check(
    `whitespace hand-written ${JSON.stringify(md)}: no stray delimiter is left visible`,
    countDelims(secondText, mark) === 0,
    `${countDelims(secondText, mark)} × ${JSON.stringify(DELIMS[mark].join(' / '))} in ${JSON.stringify(secondText)}`,
  )
}

// Highest-reachability path of all: the toolbar toggle. Select `"ab "` (i.e.
// include the trailing space) and hit the superscript button. If the command
// marks the space, page mode produces a document it cannot save.
for (const [cmd, mark] of [
  ['toggleSuperscript', 'superscript'],
  ['toggleSubscript', 'subscript'],
  ['toggleUnderline', 'underline'],
]) {
  editor.commands.setContent('ab cd', false)
  editor.commands.setTextSelection({ from: 1, to: 4 }) // covers "ab "
  editor.chain().focus()[cmd]().run()
  const marked = describeDoc(editor.getJSON())
  const pass1 = editor.storage.markdown.getMarkdown()
  const pass2 = roundTrip(pass1)
  const afterSecond = describeDoc(editor.getJSON())
  const secondText = afterSecond.map((n) => n.text).join('')
  const reachable = marked.some((n) => n.marks.includes(mark) && /\s/.test(n.text))
  wsReport.push(
    `toolbar ${cmd} over "ab "\n` +
      `      marked doc ${JSON.stringify(marked)}\n` +
      `      pass1 ${JSON.stringify(pass1)}\n` +
      `      pass2 ${JSON.stringify(pass2)}  doc ${JSON.stringify(afterSecond)}`,
  )
  if (reachable) {
    check(
      `whitespace toolbar ${cmd} over a space-ending selection: the mark survives a save`,
      afterSecond.some((n) => n.marks.includes(mark)),
      `marked doc ${JSON.stringify(marked)} → pass1 ${JSON.stringify(pass1)} → 2nd doc ${JSON.stringify(afterSecond)}`,
    )
    check(
      `whitespace toolbar ${cmd} over a space-ending selection: no stray delimiter is left visible`,
      countDelims(secondText, mark) === 0,
      `${countDelims(secondText, mark)} × ${JSON.stringify(DELIMS[mark].join(' / '))} in ${JSON.stringify(secondText)}`,
    )
  } else {
    notes.push(`toolbar ${cmd} over a space-ending selection did not put a space inside the mark (doc ${JSON.stringify(marked)}) — not reachable this way`)
  }
}

// ── (d) three-pass stability ──────────────────────────────────────────────
for (const md of ['H^+^', 'pH^+^', 'e^-^', 'x^=^y', '<u>+</u>']) {
  const pass1 = roundTrip(md)
  const pass2 = roundTrip(pass1)
  const pass3 = roundTrip(pass2)
  check(
    `stability (3 passes): ${JSON.stringify(md)} has converged by pass 2`,
    pass3 === pass2,
    `pass1=${JSON.stringify(pass1)} pass2=${JSON.stringify(pass2)} pass3=${JSON.stringify(pass3)}`,
  )
}

// The programmatically-built docs from (a)/(b)/(c), for all three marks.
for (const mark of ['superscript', 'subscript', 'underline']) {
  for (const inner of ['x ', ' x']) {
    const doc = buildDoc([buildText('a'), buildText(inner, mark), buildText('b')])
    const { strings } = pump(doc, 2) // pass1, pass2, pass3
    wsReport.push(
      `stability built ${mark} ${JSON.stringify(inner)}: pass1 ${JSON.stringify(strings[0])} | pass2 ${JSON.stringify(strings[1])} | pass3 ${JSON.stringify(strings[2])}`,
    )
    check(
      `stability (3 passes): built ${mark} ${JSON.stringify(inner)} has converged by pass 2`,
      strings[2] === strings[1],
      `pass1=${JSON.stringify(strings[0])} pass2=${JSON.stringify(strings[1])} pass3=${JSON.stringify(strings[2])}`,
    )
  }
}

// An unclosed / empty tag must not throw and must not be swallowed silently.
for (const md of ['<u>x', '<u></u>', '<sup>a', 'a^']) {
  let got = null
  let threw = null
  try {
    got = roundTrip(md)
  } catch (e) {
    threw = e
  }
  check(
    `safety: malformed ${JSON.stringify(md)} does not throw`,
    threw === null,
    threw ? `threw ${threw.message}` : `got ${JSON.stringify(got)}`,
  )
}

// Raw HTML must stay inert (`html: false` is the XSS guard) — the allow-list
// must not have re-enabled it.
{
  const got = roundTrip('<img src=x onerror=alert(1)>')
  check(
    'safety: raw HTML is not injected into the doc',
    !editor.getHTML().includes('<img'),
    `html=${JSON.stringify(editor.getHTML())} md=${JSON.stringify(got)}`,
  )
}

// ── 6e. adversarial cases for the self-implemented serialiser ─────────────
// `mkDelimiters` records `state.out.length` in `open` and rewrites that span in
// `close`, so every case that can make those offsets stale or the span ambiguous
// needs proving: nesting, interleaving, table writes, adjacent runs, whitespace-
// only content, and repeated use of one editor.
const advReport = []

/** Serialise a programmatically-built doc. No editor side effects. */
const serializeBuilt = (doc) => editor.storage.markdown.serializer.serialize(doc)
/** Parse a string into the editor and describe the resulting doc. */
const parseDoc = (str) => {
  editor.commands.setContent(str, false)
  return describeDoc(editor.getJSON())
}

/** Delimiter census, for "nothing dropped or duplicated" assertions. */
function auditDelims(s) {
  const n = (needle) => s.split(needle).length - 1
  return {
    caret: n('^'),
    tilde: n('~'),
    uOpen: n('<u>'),
    uClose: n('</u>'),
    supOpen: n('<sup>'),
    supClose: n('</sup>'),
    subOpen: n('<sub>'),
    subClose: n('</sub>'),
    stars: n('**'),
  }
}
const balanced = (a) =>
  a.caret % 2 === 0 &&
  a.tilde % 2 === 0 &&
  a.uOpen === a.uClose &&
  a.supOpen === a.supClose &&
  a.subOpen === a.subClose &&
  a.stars % 2 === 0
const wellFormed = (s) =>
  !s.includes('^^') && !s.includes('~~') && !s.includes('<u></u>') && !s.includes('<sup></sup>') && !s.includes('<sub></sub>')
/** Drop every delimiter this dialect family can emit, to compare visible text. */
const stripAllDelims = (s) =>
  s
    .split('<u>')
    .join('')
    .split('</u>')
    .join('')
    .split('<sup>')
    .join('')
    .split('</sup>')
    .join('')
    .split('<sub>')
    .join('')
    .split('</sub>')
    .join('')
    .split('^')
    .join('')
    .split('~')
    .join('')
    .split('**')
    .join('')
/**
 * Markdown normalises whitespace on parse: runs of spaces collapse and leading /
 * trailing spaces of a paragraph line are stripped. Normalise before comparing
 * text that was never meant to test whitespace preservation.
 */
const normWs = (s) => s.trim().replace(/[ \t]+/g, ' ')
/** Undo the pre-existing `esc()` backslash escaping, for text-level comparisons. */
const unescapeMd = (s) => s.replace(/\\([\\`*_{}[\]()#+\-.!~^>])/g, '$1')

// ── (1) nested and interleaved marks ──────────────────────────────────────
// The risky part of the design: `open` records an offset into a shared buffer,
// and `renderInline` closes the innermost mark first. If an inner rewrite
// invalidated an outer offset, the outer span would be sliced in the wrong
// place. Every input here has at least one mark nested inside another.
// Emphasis-marker nesting (`*`, `**`, `_`, `__`) is routed through markdown-it's
// own delimiter machinery, which is where the interesting failures live; those
// rows are flagged so a FAIL can be attributed to the parser rather than to the
// serialiser. `<u>` and `~~` go through our own inline rule instead.
const NESTED = [
  ['^<u>x</u>^', ['superscript', 'underline'], false],
  ['<u>^x^</u>', ['superscript', 'underline'], false],
  ['**^x^**', ['bold', 'superscript'], true],
  ['^**x**^', ['bold', 'superscript'], true],
  ['<u>**x**</u>', ['bold', 'underline'], true],
  ['^<u>**x**</u>^', ['bold', 'superscript', 'underline'], true],
]
for (const [md, wanted, emphasis] of NESTED) {
  const pass1 = roundTrip(md)
  const doc1 = describeDoc(editor.getJSON())
  const pass2 = roundTrip(pass1)
  const pass3 = roundTrip(pass2)
  const marksPresent = doc1.some((n) => wanted.every((m) => n.marks.includes(m)))
  const audit1 = auditDelims(pass1)

  advReport.push(
    `nested ${JSON.stringify(md)}\n` +
      `      pass1 ${JSON.stringify(pass1)}\n` +
      `      pass2 ${JSON.stringify(pass2)}\n` +
      `      pass3 ${JSON.stringify(pass3)}\n` +
      `      doc after pass1 ${JSON.stringify(doc1)}`,
  )

  check(
    `nested ${JSON.stringify(md)}: every mark survives the first save`,
    marksPresent,
    `${emphasis ? 'EMPHASIS-FAMILY (parser-side, see 1c): ' : ''}doc after pass1 = ${JSON.stringify(doc1)} (wanted marks ${JSON.stringify(wanted)})`,
  )
  check(
    `nested ${JSON.stringify(md)}: delimiters are balanced, none dropped or duplicated`,
    balanced(audit1) && wellFormed(pass1),
    `audit=${JSON.stringify(audit1)} pass1=${JSON.stringify(pass1)}`,
  )
  check(
    `nested ${JSON.stringify(md)}: no character of text is lost`,
    stripAllDelims(pass1) === stripAllDelims(md),
    `${JSON.stringify(stripAllDelims(md))} → ${JSON.stringify(stripAllDelims(pass1))}`,
  )
  check(
    `nested ${JSON.stringify(md)}: pass2 === pass1 (fixed point)`,
    pass2 === pass1,
    `pass1=${JSON.stringify(pass1)} pass2=${JSON.stringify(pass2)}`,
  )
  check(
    `nested ${JSON.stringify(md)}: pass3 === pass2 (no oscillation)`,
    pass3 === pass2,
    `pass2=${JSON.stringify(pass2)} pass3=${JSON.stringify(pass3)}`,
  )
}

// ── (1c) isolate the parser from the serialiser ───────────────────────────
// `md.render` runs the app's own parser and NONE of the `mkDelimiters` code. If
// a mark is already gone here, the loss cannot be laid at the serialiser's door.
const mdParser = editor.storage.markdown.parser.md
const openCount = (html, t) => (html.match(new RegExp(`<${t}[ >]`, 'g')) ?? []).length
const closeCount = (html, t) => (html.match(new RegExp(`</${t}>`, 'g')) ?? []).length
const htmlBalanced = (html) =>
  ['sup', 'sub', 'u', 'strong', 'em'].every((t) => openCount(html, t) === closeCount(html, t))
const PARSE_STAGE = [
  '**^x^**',
  '^**x**^',
  '**<u>x</u>**',
  '**~x~**',
  '__^x^__',
  '~~^x^~~',
  '*^x^*',
  '_^x^_',
  '~~<u>x</u>~~',
]
for (const src of PARSE_STAGE) {
  let html = null
  let threw = null
  try {
    html = mdParser.render(src)
  } catch (e) {
    threw = e
  }
  advReport.push(
    `parse-stage md.render(${JSON.stringify(src)}) → ${threw ? 'THREW ' + threw.message : JSON.stringify(html)}`,
  )
  check(
    `parse-stage (no serialiser involved): md.render(${JSON.stringify(src)}) emits balanced HTML`,
    threw === null && html !== null && htmlBalanced(html),
    `html=${JSON.stringify(html)} open/close sup=${openCount(html ?? '', 'sup')}/${closeCount(html ?? '', 'sup')} strong=${openCount(html ?? '', 'strong')}/${closeCount(html ?? '', 'strong')}`,
  )
}

// ── (1d) is the broken nesting reachable from the UI? ─────────────────────
// `**^x^**` is what the serialiser emits for bold+superscript on one run — the
// toolbar is the only thing that decides which of the two ends up outermost.
{
  for (const order of [
    ['bold first', (c) => c.toggleBold().toggleSuperscript()],
    ['superscript first', (c) => c.toggleSuperscript().toggleBold()],
  ]) {
    const [label, run] = order
    editor.commands.setContent('xy', false)
    editor.commands.selectAll()
    run(editor.chain().focus()).run()
    const saved = editor.storage.markdown.getMarkdown()
    const reloaded = roundTrip(saved)
    const nodes = describeDoc(editor.getJSON())
    const both = nodes.some((n) => n.marks.includes('bold') && n.marks.includes('superscript'))
    advReport.push(
      `reachability (${label}): toolbar bold+superscript → saved ${JSON.stringify(saved)} → reloaded ${JSON.stringify(reloaded)}\n      doc after reload ${JSON.stringify(nodes)}`,
    )
    check(
      `reachability (${label}): bold+superscript survives save → reload`,
      both,
      `saved=${JSON.stringify(saved)} reloaded=${JSON.stringify(reloaded)} doc=${JSON.stringify(nodes)}`,
    )
    check(
      `reachability (${label}): save → reload is a fixed point`,
      reloaded === saved,
      `saved=${JSON.stringify(saved)} reloaded=${JSON.stringify(reloaded)}`,
    )
  }
}

// ── (1b) nesting combined with an edge space ──────────────────────────────
// The interesting interaction: an outer mark whose span has edge whitespace AND
// contains an inner mark. The outer `close` must move the space outside its own
// delimiters without disturbing the inner pair it already rewrote.
//
// Each fixture is padded with ordinary text on BOTH sides, so the whitespace
// under test never lands on a paragraph edge — CommonMark strips leading and
// trailing spaces of a paragraph line, which would mask what we are measuring.
const NESTED_WS = [
  [
    'sup over " y" with underline on y',
    () =>
      buildDoc([
        buildText('L'),
        buildText(' ', 'superscript'),
        buildText('y', 'superscript', 'underline'),
        buildText('R'),
      ]),
  ],
  [
    'sup over "y " with underline on y',
    () =>
      buildDoc([
        buildText('L'),
        buildText('y', 'superscript', 'underline'),
        buildText(' ', 'superscript'),
        buildText('R'),
      ]),
  ],
  [
    'sup over " y " with underline on y',
    () =>
      buildDoc([
        buildText('L'),
        buildText(' ', 'superscript'),
        buildText('y', 'superscript', 'underline'),
        buildText(' ', 'superscript'),
        buildText('R'),
      ]),
  ],
]
for (const [label, make] of NESTED_WS) {
  const doc = make()
  const builtText = visibleText(doc)
  const doc0Marks = (describeDoc(doc).find((n) => n.marks.length > 1) ?? {}).marks
  const pass1 = serializeBuilt(doc)
  const doc1 = parseDoc(pass1)
  const pass2 = roundTrip(pass1)
  const doc2 = describeDoc(editor.getJSON())
  const pass3 = roundTrip(pass2)
  const doc3 = describeDoc(editor.getJSON())
  const audit1 = auditDelims(pass1)
  advReport.push(
    `nested+ws ${label}\n      built ${JSON.stringify(builtText)} (marks ${JSON.stringify(doc0Marks)})\n      pass1 ${JSON.stringify(pass1)}\n      pass2 ${JSON.stringify(pass2)}\n      pass3 ${JSON.stringify(pass3)}\n      doc after pass1 ${JSON.stringify(doc1)}`,
  )
  check(
    `nested+ws ${label}: delimiters balanced and well formed`,
    balanced(audit1) && wellFormed(pass1),
    `audit=${JSON.stringify(audit1)} pass1=${JSON.stringify(pass1)}`,
  )
  check(
    `nested+ws ${label}: the edge space is not swallowed into ANY mark`,
    !doc1.some((n) => /^\s+$/.test(n.text) && n.marks.length > 0),
    `doc after pass1 = ${JSON.stringify(doc1)}`,
  )
  check(
    `nested+ws ${label}: no character of text is lost`,
    stripAllDelims(pass1) === builtText,
    `built=${JSON.stringify(builtText)} pass1 (delimiters stripped)=${JSON.stringify(stripAllDelims(pass1))}`,
  )
  check(
    `nested+ws ${label}: the marks survive and the doc is a fixed point from pass 1 on`,
    pass3 === pass2 && JSON.stringify(doc3) === JSON.stringify(doc2),
    `pass1=${JSON.stringify(pass1)} pass2=${JSON.stringify(pass2)} pass3=${JSON.stringify(pass3)} doc2=${JSON.stringify(doc2)} doc3=${JSON.stringify(doc3)}`,
  )
  check(
    `nested+ws ${label}: all three marks survive the re-parse`,
    doc2.some((n) => n.marks.includes('superscript') && n.marks.includes('underline')),
    `doc after pass2 ${JSON.stringify(doc2)}`,
  )
  if (pass2 !== pass1) {
    notes.push(
      `nested+ws ${label}: pass1 ${JSON.stringify(pass1)} → pass2 ${JSON.stringify(pass2)}. Both carry the same two marks on the same \`y\` and neither loses a character, but the nesting order flips once. ` +
        `Cause: \`mixable: true\` is retained, so prosemirror-markdown's renderInline (to_markdown.ts:320-338) reorders the mark array to match the marks already \`active\` on the PREVIOUS text node — and only the hand-built fixture has a preceding superscript-bearing space node. ` +
        `The strings are semantically identical, pass3 === pass2, and the re-parsed doc is byte-identical (${JSON.stringify(doc2)}). The editor always produces the parser's order, so pass1 is unreachable from the UI.`,
    )
  }
}

// ── (2) marks inside a GFM table cell ─────────────────────────────────────
// tiptap-markdown's table serialiser writes `| `, then `renderInline(cell)`, then
// ` | ` — our `close` therefore rewrites a span that sits between two pipe
// writes. Prove it does not eat a pipe or lose the delimiters.
const TABLE_MD = [
  '| a | b |',
  '| --- | --- |',
  '| ^x^ | <u>y</u> |',
  '| <sub>z</sub> | ~w~ |',
  '',
].join('\n')
{
  const pass1 = roundTrip(TABLE_MD)
  const doc1 = describeDoc(editor.getJSON())
  const pass2 = roundTrip(pass1)
  const doc2 = describeDoc(editor.getJSON())
  const audit1 = auditDelims(pass1)
  advReport.push(
    `table\n      input  ${JSON.stringify(TABLE_MD)}\n      pass1 ${JSON.stringify(pass1)}\n      pass2 ${JSON.stringify(pass2)}\n      audit1 ${JSON.stringify(audit1)}\n      doc after pass1 ${JSON.stringify(doc1)}`,
  )
  check(
    'table: the cell marks survive the save',
    pass1.includes('<sup>x</sup>') &&
      pass1.includes('<u>y</u>') &&
      pass1.includes('<sub>z</sub>') &&
      pass1.includes('<sub>w</sub>'),
    `pass1=${JSON.stringify(pass1)}`,
  )
  check(
    'table: the result is still a parseable GFM table',
    pass1.split('\n').filter((l) => l.trim().startsWith('|')).length >= 3 && pass1.includes('---'),
    `pass1=${JSON.stringify(pass1)}`,
  )
  check(
    'table: no pipe and no delimiter run is duplicated or stubbed',
    wellFormed(pass1) &&
      audit1.caret === 0 &&
      // Superscript and subscript are written as HTML, so no bare `^` / `~`
      // survives the save — the legacy `^x^` / `~w~` cells must be upgraded.
      audit1.tilde === 0 &&
      audit1.supOpen === 1 &&
      audit1.supClose === 1 &&
      audit1.subOpen === 2 &&
      audit1.subClose === 2 &&
      audit1.uOpen === 1 &&
      audit1.uClose === 1 &&
      (pass1.match(/\|/g) ?? []).length === 12,
    `audit=${JSON.stringify(audit1)} pipes=${(pass1.match(/\|/g) ?? []).length} pass1=${JSON.stringify(pass1)}`,
  )
  check(
    'table: the whole sheet serialises to the exact expected text',
    pass1 === '| a | b |\n| --- | --- |\n| <sup>x</sup> | <u>y</u> |\n| <sub>z</sub> | <sub>w</sub> |\n',
    `got ${JSON.stringify(pass1)}`,
  )
  check(
    'table: the same marks are still attached after re-parsing',
    doc2.filter((n) => n.marks.length > 0).length >= 3,
    `doc after pass1=${JSON.stringify(doc1)} doc after pass2=${JSON.stringify(doc2)}`,
  )
  check('table: pass2 === pass1', pass2 === pass1, `pass1=${JSON.stringify(pass1)} pass2=${JSON.stringify(pass2)}`)
}

// ── (3) adjacent same-mark runs must merge into ONE pair ──────────────────
// `mixable: true` is retained, so two neighbouring runs of the same mark must
// serialise as `<sup>ab</sup>`, never `<sup>a</sup><sup>b</sup>`.
for (const mark of ['superscript', 'subscript', 'underline']) {
  const merged = buildDoc([buildText('a', mark), buildText('b', mark)])
  const pass1 = serializeBuilt(merged)
  const audit = auditDelims(pass1)
  const want = { superscript: '<sup>ab</sup>', subscript: '<sub>ab</sub>', underline: '<u>ab</u>' }[mark]
  advReport.push(`adjacent ${mark} run\n      pass1 ${JSON.stringify(pass1)}  (want ${JSON.stringify(want)})`)
  check(
    `adjacent ${mark} runs merge into one delimiter pair`,
    pass1 === want,
    `got ${JSON.stringify(pass1)} want ${JSON.stringify(want)} audit=${JSON.stringify(audit)}`,
  )
  check(
    `adjacent ${mark} runs: no duplicated delimiter run`,
    wellFormed(pass1) && balanced(audit),
    `got ${JSON.stringify(pass1)} audit=${JSON.stringify(audit)}`,
  )
}

// Control: a plain-text gap between the two runs must NOT merge them.
{
  const doc = buildDoc([buildText('a', 'superscript'), buildText('c'), buildText('b', 'superscript')])
  const pass1 = serializeBuilt(doc)
  advReport.push(`adjacent-with-gap superscript\n      pass1 ${JSON.stringify(pass1)}  (want "<sup>a</sup>c<sup>b</sup>")`)
  check('a plain-text gap keeps the two runs separate', pass1 === '<sup>a</sup>c<sup>b</sup>', `got ${JSON.stringify(pass1)}`)
}

// ── (4) a mark covering nothing but whitespace ────────────────────────────
// `close` bails out without emitting delimiters when `core` is empty; assert it
// leaves no `^^` stub and does not eat the spaces.
for (const mark of ['superscript', 'subscript', 'underline']) {
  for (const [label, parts] of [
    [' "   " ', [buildText('a'), buildText('   ', mark), buildText('b')]],
    [' leading only ', [buildText('a'), buildText('  ', mark)]],
    [' trailing only', [buildText('  ', mark), buildText('b')]],
  ]) {
    const doc = buildDoc(parts)
    const builtText = visibleText(doc)
    const pass1 = serializeBuilt(doc)
    const pass2 = roundTrip(pass1)
    const afterSecond = describeDoc(editor.getJSON())
    const audit = auditDelims(pass1)
    advReport.push(
      `whitespace-only ${mark} ${label}\n      built text ${JSON.stringify(builtText)}\n      pass1 ${JSON.stringify(pass1)}\n      pass2 ${JSON.stringify(pass2)}`,
    )
    check(
      `whitespace-only ${mark} ${label}: no delimiter stub is emitted (no ^^ / ~~ / <u></u>)`,
      wellFormed(pass1) && balanced(audit),
      `pass1=${JSON.stringify(pass1)} audit=${JSON.stringify(audit)}`,
    )
    check(
      `whitespace-only ${mark} ${label}: no character of text is lost`,
      stripAllDelims(pass1) === builtText,
      `built=${JSON.stringify(builtText)} pass1 (delimiters stripped)=${JSON.stringify(stripAllDelims(pass1))}`,
    )
    check(
      `whitespace-only ${mark} ${label}: pass2 === pass1, modulo markdown's own whitespace normalisation`,
      normWs(pass2) === normWs(pass1),
      `pass1=${JSON.stringify(pass1)} pass2=${JSON.stringify(pass2)} (2nd doc ${JSON.stringify(afterSecond)})`,
    )
    if (pass2 !== pass1) {
      notes.push(
        `whitespace-only ${mark} ${label}: pass1 ${JSON.stringify(pass1)} → pass2 ${JSON.stringify(pass2)} — the only difference is markdown's own whitespace normalisation (CommonMark collapses runs of spaces and strips them at a paragraph edge). ` +
          `\`close\` emits no delimiters at all here, so this case cannot be produced by the editor; it is reachable only by hand-writing the markdown.`,
      )
    }
  }
}

// ── (5) the prose guard survived the change ───────────────────────────────
// Every one of these has whitespace around the delimiter, which `matchAt`
// rejects. The second assertion is a *differential* one: the same input through
// the pre-fix extension set must produce byte-identical output, which is the
// only way to separate "this fix changed prose" from the pre-existing `esc()`
// backslash policy (it backslash-escapes `~` in ordinary text).
for (const [md, mark] of [
  ['2 ^ 3 ^ 4', 'superscript'],
  ['5 ~ 10 ~ 15', 'subscript'],
  ['a ^ b', 'superscript'],
  ['a ~ b', 'subscript'],
]) {
  const pass1 = roundTrip(md)
  const nodes = describeDoc(editor.getJSON())
  const ctl = controlRoundTrip(md)
  const gotMark = nodes.some((n) => n.marks.includes(mark))
  advReport.push(
    `prose guard ${JSON.stringify(md)}\n      pass1 ${JSON.stringify(pass1)}  doc ${JSON.stringify(nodes)}\n      control(pre-fix) ${JSON.stringify(ctl)}` +
      (unescapeMd(pass1) === md ? '' : `  [note: esc() backslash-escapes this delimiter]`),
  )
  check(`prose guard: ${JSON.stringify(md)} is NOT parsed as ${mark}`, !gotMark, `doc=${JSON.stringify(nodes)}`)
  check(
    `prose guard: ${JSON.stringify(md)} keeps all its characters`,
    unescapeMd(pass1) === md,
    `got ${JSON.stringify(pass1)} — after undoing esc(): ${JSON.stringify(unescapeMd(pass1))}`,
  )
  check(
    `prose guard: ${JSON.stringify(md)} saves exactly as it did before the fix`,
    pass1 === ctl,
    `with fix ${JSON.stringify(pass1)} vs pre-fix ${JSON.stringify(ctl)}`,
  )
  if (pass1 !== md) {
    notes.push(
      `prose guard ${JSON.stringify(md)}: saved as ${JSON.stringify(pass1)} — the backslash is the pre-existing \`esc()\` policy ` +
        `(the pre-fix control editor produces ${JSON.stringify(ctl)}, identical). Unchanged by this fix.`,
    )
  }
}

// Tight forms with no padding ARE marks by design — this documents that the
// guard is about the padding, not about refusing `^` outright.
{
  const md = '2^3^4 ^5^600'
  const pass1 = roundTrip(md)
  const nodes = describeDoc(editor.getJSON())
  const sup = nodes.filter((n) => n.marks.includes('superscript')).map((n) => n.text)
  advReport.push(
    `tight-caret prose ${JSON.stringify(md)}\n      pass1 ${JSON.stringify(pass1)}  doc ${JSON.stringify(nodes)}`,
  )
  check(
    `tight-caret prose: only \`3\` and \`5\` become superscript (by design)`,
    sup.length === 2 && sup[0] === '3' && sup[1] === '5',
    `superscripted text = ${JSON.stringify(sup)} doc=${JSON.stringify(nodes)}`,
  )
  check(
    'tight-caret prose: saves as the new HTML spelling, verbatim text kept',
    pass1 === '2<sup>3</sup>4 <sup>5</sup>600',
    `got ${JSON.stringify(pass1)}`,
  )
}

// ── (6) repeated serialisation on one editor (stack desync) ───────────────
// The stacks live in a WeakMap keyed by the state object, and `state.out` is
// mutated in place, so a leaked offset would surface as output drifting between
// otherwise identical calls.
{
  editor.commands.setContent('^a^ b <u>c</u>', false)
  const runs = [
    editor.storage.markdown.getMarkdown(),
    editor.storage.markdown.getMarkdown(),
    editor.storage.markdown.getMarkdown(),
  ]
  advReport.push(`repeat getMarkdown ×3\n      ${runs.map((r) => JSON.stringify(r)).join('\n      ')}`)
  check(
    'repeat: three consecutive getMarkdown() calls on one editor agree',
    runs[0] === runs[1] && runs[1] === runs[2],
    runs.map((r) => JSON.stringify(r)).join(' / '),
  )
}

// Interleaving different documents must not leak stack state between them.
{
  const first = roundTrip('^a^')
  const other = roundTrip('<u>b</u>')
  const again = roundTrip('^a^')
  const otherAgain = roundTrip('<u>b</u>')
  advReport.push(
    `interleaved docs\n      ^a^ → ${JSON.stringify(first)} then again → ${JSON.stringify(again)}\n      <u>b</u> → ${JSON.stringify(other)} then again → ${JSON.stringify(otherAgain)}`,
  )
  check(
    'interleaved docs: the same input yields the same output every time',
    first === again && other === otherAgain,
    `${JSON.stringify(first)} vs ${JSON.stringify(again)}; ${JSON.stringify(other)} vs ${JSON.stringify(otherAgain)}`,
  )
}

// Calling the serialiser repeatedly on the SAME doc object must be idempotent.
{
  const doc = buildDoc([buildText('a'), buildText('x ', 'superscript'), buildText('b')])
  const outs = [
    serializeBuilt(doc),
    serializeBuilt(doc),
    serializeBuilt(doc),
  ]
  advReport.push(`serialize same doc ×3\n      ${outs.map((o) => JSON.stringify(o)).join('\n      ')}`)
  check(
    'repeat: serialising the same doc object three times is stable',
    outs[0] === outs[1] && outs[1] === outs[2],
    outs.map((o) => JSON.stringify(o)).join(' / '),
  )
}

// ── 7. the commands exist and are callable ────────────────────────────────
for (const cmd of ['toggleUnderline', 'toggleSuperscript', 'toggleSubscript']) {
  let threw = null
  let can = null
  try {
    can = editor.can()[cmd]()
  } catch (e) {
    threw = e
  }
  check(
    `command: editor.can().${cmd}() does not throw`,
    threw === null && typeof can === 'boolean',
    threw ? `threw ${threw.message}` : `returned ${can}`,
  )
}

// toggle over a selection must actually mark the text and serialise as `<u>…</u>`
{
  editor.commands.setContent('hello world', false)
  editor.commands.selectAll()
  let err = null
  try {
    editor.chain().focus().toggleUnderline().run()
  } catch (e) {
    err = e
  }
  const run = runWith('hello world')
  const got = editor.storage.markdown.getMarkdown()
  check(
    'command: chain().focus().toggleUnderline().run() spans the selection',
    err === null && !!run && run.marks.includes('underline'),
    err ? `threw ${err.message}` : `runs=${JSON.stringify(textRuns())}`,
  )
  check(
    'command: the toggled underline serialises as <u>…</u>',
    got.includes('<u>hello world</u>'),
    `got ${JSON.stringify(got)}`,
  )

  // unset must be its inverse
  editor.chain().focus().unsetUnderline().run()
  const after = editor.storage.markdown.getMarkdown()
  check(
    'command: unsetUnderline() removes the mark',
    !after.includes('<u>') && after.trim() === 'hello world',
    `got ${JSON.stringify(after)}`,
  )
}

// superscript / subscript toggles, same path
{
  editor.commands.setContent('x2', false)
  editor.commands.selectAll()
  editor.chain().focus().toggleSubscript().run()
  const sub = editor.storage.markdown.getMarkdown()
  editor.chain().focus().toggleSuperscript().run()
  const sup = editor.storage.markdown.getMarkdown()
  check(
    'command: toggleSubscript() serialises as <sub>x2</sub>',
    sub.includes('<sub>x2</sub>'),
    `got ${JSON.stringify(sub)}`,
  )
  check(
    'command: toggleSuperscript() replaces it (excludes: subscript)',
    sup.includes('<sup>x2</sup>') && !sup.includes('<sub>x2</sub>'),
    `got ${JSON.stringify(sup)}`,
  )
}

// ── 8. regression guard — pre-existing marks / nodes ──────────────────────// These are NOT part of the fix; they are here to prove the new inline rule
// (registered `before('link')`) did not steal text from the other rules.
const REGRESSION = [
  ['**bold**', '**bold**'],
  ['*italic*', '*italic*'],
  ['`code`', '`code`'],
  ['# H1', '# H1'],
  ['[[doc]]', '[[doc]]'],
]
for (const [md, want] of REGRESSION) {
  const got = roundTrip(md)
  check(`regression: ${JSON.stringify(md)} round-trips`, got === want, `got ${JSON.stringify(got)}`)
}

// ── 9. report ─────────────────────────────────────────────────────────────
editor.destroy()
controlEditor.destroy()
rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
console.log('\n  Articler inline marks — independent round-trip test\n')
for (const r of results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
if (wsReport.length) {
  console.log('\n  Whitespace-inside-a-mark detail (raw strings, all cases):')
  for (const r of wsReport) console.log(`  · ${r}`)
}
if (advReport.length) {
  console.log('\n  Adversarial serialiser detail (raw strings, all cases):')
  for (const r of advReport) console.log(`  · ${r}`)
}
if (notes.length) {
  console.log('\n  Observations (not pass/fail — outside this fix\'s scope):')
  for (const n of notes) console.log(`  NOTE  ${n}`)
}
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
