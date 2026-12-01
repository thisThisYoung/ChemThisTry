// INDEPENDENT verification of the delimiter-adjacency defect.
//
// Question 1: does the defect PREDATE the Articler marks (Underline /
// Superscript / Subscript) added in nodes/marks.ts?
// Method: build TWO editors from the same extension set — the current one and a
// CONTROL one with those three marks removed — and run the same inputs through
// both. If the defect reproduces on the control set (which contains none of the
// three marks), it cannot have been introduced by them.
//
// Question 2: is the stated trigger condition precise?
//   "the closing `**` follows an inner mark's closing delimiter (which ends in a
//    punctuation char) and is immediately followed by an alphanumeric char"
// Method: compute markdown-it's own `scanDelims` predicates (isMdAsciiPunct /
// isPunctCharCode / isWhiteSpace, imported from the installed markdown-it) for
// the critical delimiter runs, derive the predicted outcome from
// `can_open` / `can_close`, and compare with what actually happens. Any case
// where the prediction and the observation disagree falsifies the rule.
//
//   node scripts/verify_articler_delimiter_adjacency.mjs
//
// Never modifies src/.

import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// ── 1. markdown-it's REAL character predicates (no re-implementation) ──────
const pnpmDir = join(process.cwd(), 'node_modules/.pnpm')
const mdPackage = readdirSync(pnpmDir)
  .filter((d) => d.startsWith('markdown-it@'))
  .sort()
  .pop()
const utilsPath = join(pnpmDir, mdPackage, 'node_modules/markdown-it/lib/common/utils.mjs')
const { isMdAsciiPunct, isPunctCharCode, isWhiteSpace } = await import(pathToFileURL(utilsPath).href)

/** markdown-it's `StateInline.scanDelims(pos, canSplitWord)`, verbatim formulas. */
function scanDelims(src, start, canSplitWord) {
  const marker = src.charCodeAt(start)
  let pos = start
  while (pos < src.length && src.charCodeAt(pos) === marker) pos++
  const count = pos - start

  // start of line and end of line are both treated as whitespace
  const lastChar = start === 0 ? 0x20 : src.codePointAt(start - 1)
  const nextChar = pos >= src.length ? 0x20 : src.codePointAt(pos)

  const lastPunct = isMdAsciiPunct(lastChar) || isPunctCharCode(lastChar)
  const nextPunct = isMdAsciiPunct(nextChar) || isPunctCharCode(nextChar)
  const lastWhite = isWhiteSpace(lastChar)
  const nextWhite = isWhiteSpace(nextChar)

  const left_flanking = !nextWhite && (!nextPunct || lastWhite || lastPunct)
  const right_flanking = !lastWhite && (!lastPunct || nextWhite || nextPunct)

  const can_open = left_flanking && (canSplitWord || !right_flanking || lastPunct)
  const can_close = right_flanking && (canSplitWord || !left_flanking || nextPunct)

  return {
    count,
    can_open,
    can_close,
    left_flanking,
    right_flanking,
    lastPunct,
    nextPunct,
    lastWhite,
    nextWhite,
    lastChar: String.fromCodePoint(lastChar),
    nextChar: String.fromCodePoint(nextChar),
  }
}

/** Character offsets of every non-overlapping occurrence of `needle`. */
function occurrences(src, needle) {
  const out = []
  let i = 0
  while ((i = src.indexOf(needle, i)) !== -1) {
    out.push(i)
    i += needle.length
  }
  return out
}

// ── 2. bundle the extension set once; two editors from it ──────────────────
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
const dir = mkdtempSync(join(tmpdir(), 'articler-adjacency-'))
const bundleFile = join(dir, 'bundle.mjs')
writeFileSync(bundleFile, built.outputFiles[0].text)

const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
const expose = (n, v) => {
  try {
    Object.defineProperty(globalThis, n, { value: v, configurable: true, writable: true })
  } catch {
    /* ignore */
  }
}
for (const n of ['window', 'document', 'navigator', 'DOMParser', 'Node', 'Element', 'HTMLElement', 'DocumentFragment', 'Text', 'Range', 'Event', 'MutationObserver', 'getSelection']) {
  expose(n, n === 'window' ? win : win[n])
}
expose('getComputedStyle', win.getComputedStyle.bind(win))
expose('requestAnimationFrame', () => 0)
expose('cancelAnimationFrame', () => {})

const { buildExtensions, Editor } = await import(pathToFileURL(bundleFile).href)

const NEW_MARKS = ['underline', 'superscript', 'subscript']
const makeEditor = (extensions) =>
  new Editor({ element: win.document.createElement('div'), extensions, content: '' })

const cur = makeEditor(buildExtensions())
const ctl = makeEditor(buildExtensions().filter((e) => !NEW_MARKS.includes(e.name)))

const roundTrip = (ed, src) => {
  ed.commands.setContent(src, false)
  return ed.storage.markdown.getMarkdown()
}
const marksOf = (ed) => {
  const out = []
  const visit = (n) => {
    if (n.type === 'text') out.push(...(n.marks ?? []).map((m) => m.type))
    ;(n.content ?? []).forEach(visit)
  }
  visit(ed.getJSON())
  return [...new Set(out)].sort()
}
const fragsOf = (ed) => {
  const out = []
  const visit = (n) => {
    if (n.type === 'text') out.push(`${JSON.stringify(n.text)}[${(n.marks ?? []).map((m) => m.type).join('+') || '-'}]`)
    ;(n.content ?? []).forEach(visit)
  }
  visit(ed.getJSON())
  return out.join(' ')
}

// ── 3. cases ──────────────────────────────────────────────────────────────
// `runs`: 0-based indices into the occurrences of `**`, identifying the critical
// opening and closing delimiter runs. `null` runs are not checked.
// `note` explains the intent.
const CASES = [
  // ── Part A: pure StarterKit bold + GFM strike — NOTHING from nodes/marks.ts
  { id: 'M', part: 'A', src: '**~~a~~**b', runs: [0, 1], note: 'bold over strike, letter after — the key pre-existence case' },
  { id: 'L', part: 'A', src: '~~**a**~~b', runs: [0, 1], note: 'strike over bold, letter after' },
  { id: 'N', part: 'A', src: '~~a~~b', runs: null, note: 'strike alone — must be normal' },
  { id: 'P', part: 'A', src: '**a**b', runs: [0, 1], note: 'bold alone — must be normal' },
  { id: 'Q', part: 'A', src: '__a__b', runs: null, note: 'intraword-underscore escaping (see NOTE) — must be identical in both sets' },

  // ── Part B: boundary controls around the stated trigger condition
  { id: 'b1', part: 'B', src: '**<u>a</u>** b', runs: [0, 1], note: 'space AFTER the closing run → expect normal' },
  { id: 'b2', part: 'B', src: '**<u>a</u>**-b', runs: [0, 1], note: 'punctuation AFTER the closing run → expect normal' },
  { id: 'b3', part: 'B', src: '**<u>a</u>**', runs: [0, 1], note: 'end of line → expect normal' },
  { id: 'b4', part: 'B', src: '**<u>a</u>**b', runs: [0, 1], note: 'THE reported shape' },
  { id: 'b5', part: 'B', src: 'a**<u>b</u>**', runs: [0, 1], note: 'letter BEFORE the opening run → stated rule says normal; OPENING run is the suspect instead' },
  { id: 'b6', part: 'B', src: 'a **<u>b</u>**', runs: [0, 1], note: 'space before the opening run → expect normal' },
  { id: 'b7', part: 'B', src: '**<u>a</u>b**c', runs: [0, 1], note: 'letter before the closing run (inner element does not end in punctuation) → expect normal' },
  { id: 'b8', part: 'B', src: '__<u>a</u>__b', runs: null, note: 'same shape with `_` (canSplitWord=false)' },
  { id: 'b9', part: 'B', src: '**a!**b', runs: [0, 1], note: 'punctuation from PLAIN TEXT before the closing run, no mark involved' },
  { id: 'b10', part: 'B', src: '**a!**', runs: [0, 1], note: 'same but at end of line' },
  { id: 'b11', part: 'B', src: '**a!** b', runs: [0, 1], note: 'same but with a space after' },
  { id: 'b12', part: 'B', src: '**中文。**再', runs: [0, 1], note: 'Unicode punctuation (、。 CJK) before the closing run' },
  { id: 'b13', part: 'B', src: '**中文。** 再', runs: [0, 1], note: 'same with a space after' },
  { id: 'b14', part: 'B', src: '**<u>a</u>**~~b~~', runs: [0, 1], note: 'punctuation follows (the `~`), so closing should work' },
  { id: 'b15', part: 'B', src: '~~<u>a</u>~~b', runs: null, note: 'strike-run analogue of b4' },
]

const results = []
const check = (id, name, pass, detail = '') => results.push({ id, name, pass, detail })
const report = []

for (const c of CASES) {
  const cur1 = roundTrip(cur, c.src)
  const curMarks1 = marksOf(cur)
  const curFrags1 = fragsOf(cur)
  const cur2 = roundTrip(cur, cur1)
  const curMarks2 = marksOf(cur)

  const ctl1 = roundTrip(ctl, c.src)
  const ctlMarks1 = marksOf(ctl)
  const ctlFrags1 = fragsOf(ctl)
  const ctl2 = roundTrip(ctl, ctl1)
  const ctlMarks2 = marksOf(ctl)

  // Predicted outcome, derived from markdown-it's own predicates.
  let predicted = null
  let runInfo = ''
  if (c.runs) {
    const starts = occurrences(c.src, '**')
    const o = scanDelims(c.src, starts[c.runs[0]], true)
    const cl = scanDelims(c.src, starts[c.runs[1]], true)
    predicted = o.can_open && cl.can_close
    runInfo =
      `open@${starts[c.runs[0]]} len=${o.count} last=${JSON.stringify(o.lastChar)}${o.lastPunct ? '/punct' : ''}${o.lastWhite ? '/ws' : ''} next=${JSON.stringify(o.nextChar)}${o.nextPunct ? '/punct' : ''}${o.nextWhite ? '/ws' : ''} → L=${o.left_flanking} R=${o.right_flanking} can_open=${o.can_open}\n` +
      `        close@${starts[c.runs[1]]} len=${cl.count} last=${JSON.stringify(cl.lastChar)}${cl.lastPunct ? '/punct' : ''}${cl.lastWhite ? '/ws' : ''} next=${JSON.stringify(cl.nextChar)}${cl.nextPunct ? '/punct' : ''}${cl.nextWhite ? '/ws' : ''} → L=${cl.left_flanking} R=${cl.right_flanking} can_close=${cl.can_close}`
  }

  const curBold = curMarks1.includes('bold')
  const ctlBold = ctlMarks1.includes('bold')

  report.push(
    `${c.part}.${c.id}  ${JSON.stringify(c.src)}\n` +
      `      note      ${c.note}\n` +
      `      current   pass1 ${JSON.stringify(cur1)}  pass2 ${JSON.stringify(cur2)}\n` +
      `                parse1 marks ${JSON.stringify(curMarks1)}  frags ${curFrags1}\n` +
      `      CONTROL   pass1 ${JSON.stringify(ctl1)}  pass2 ${JSON.stringify(ctl2)}\n` +
      `                parse1 marks ${JSON.stringify(ctlMarks1)}  frags ${ctlFrags1}\n` +
      (runInfo ? `      runs      ${runInfo}\n` : '') +
      `      predicted bold=${predicted} | observed bold: current=${curBold} control=${ctlBold}`,
  )

  // ── assertions ──────────────────────────────────────────────────────────
  if (c.part === 'A') {
    check(c.id, `${c.id} ${JSON.stringify(c.src)}: current and control produce the SAME pass1`, cur1 === ctl1, `current=${JSON.stringify(cur1)} control=${JSON.stringify(ctl1)}`)
    check(
      c.id,
      `${c.id} ${JSON.stringify(c.src)}: current and control attach the SAME marks`,
      JSON.stringify(curMarks1) === JSON.stringify(ctlMarks1),
      `current=${JSON.stringify(curMarks1)}, control=${JSON.stringify(ctlMarks1)}`,
    )
  }
  if (predicted !== null) {
    check(c.id, `${c.id} ${JSON.stringify(c.src)}: markdown-it's own can_open/can_close predicts the observed outcome`, predicted === curBold, `predicted bold=${predicted}, observed bold=${curBold} — runs: ${runInfo.replace(/\s+/g, ' ')}`)
  }
}

// ── 4. the decisive pre-existence assertions ──────────────────────────────
{
  const M = CASES.find((c) => c.id === 'M')
  const L = CASES.find((c) => c.id === 'L')
  const N = CASES.find((c) => c.id === 'N')

  const mCtl1 = (() => { ctl.commands.setContent(M.src, false); return ctl.storage.markdown.getMarkdown() })()
  const mCtlMarks = marksOf(ctl)
  const lCtl1 = (() => { ctl.commands.setContent(L.src, false); return ctl.storage.markdown.getMarkdown() })()
  const lCtlMarks = marksOf(ctl)
  const nCtl1 = (() => { ctl.commands.setContent(N.src, false); return ctl.storage.markdown.getMarkdown() })()
  const nCtlMarks = marksOf(ctl)

  check('PRE', 'CONTROL set (no Underline/Superscript/Subscript): `**~~a~~**b` loses bold and escapes `**` too', !mCtlMarks.includes('bold') && mCtl1.includes('\\*\\*'), `control pass1=${JSON.stringify(mCtl1)} marks=${JSON.stringify(mCtlMarks)}`)
  check('PRE', 'CONTROL set: `~~**a**~~b` loses the STRIKE (not bold) and escapes `~~` too', !lCtlMarks.includes('strike') && lCtl1.includes('\\~\\~'), `control pass1=${JSON.stringify(lCtl1)} marks=${JSON.stringify(lCtlMarks)}`)
  check('PRE', 'CONTROL set: `~~a~~b` is normal (no escape, no loss)', !nCtl1.includes('\\') && nCtl1 === '~~a~~b', `control pass1=${JSON.stringify(nCtl1)} marks=${JSON.stringify(nCtlMarks)}`)
}

// ── 5. report ─────────────────────────────────────────────────────────────
cur.destroy()
ctl.destroy()
rmSync(dir, { recursive: true, force: true })

const notes = [
  '`__a__b` saves as `\\__a__b` (only ONE of the two underscores is escaped). Not a defect and not related to ' +
    'flanking: prosemirror-markdown\'s `esc()` (to_markdown.ts:433-437) deliberately skips a `_` that sits between ' +
    'two word characters — `/\\w/` matches `_` itself, so in `__a__b` the second underscore sees `_` and `a`, and in ' +
    '`a__` the first sees `a` and `_`. Reproduces identically on the control set, is a fixed point (pass2 === pass1) ' +
    'and loses no character.',
  'The trigger is about CHARACTERS, not about marks: `**a!**b` (punctuation from plain text) and `**中文。**再` ' +
    '(Unicode full stop) lose the bold exactly the same way. Any preceding punctuation character does it.',
]

const failed = results.filter((r) => !r.pass)
console.log('\n  Articler delimiter adjacency — independent verification\n')
console.log('  Raw per-case detail:')
for (const r of report) console.log(`\n    · ${r}`)
console.log('\n  Assertions:')
for (const r of results) console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  [${r.id}] ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
console.log('\n  Observations:')
for (const n of notes) console.log(`  NOTE  ${n}`)
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
