// Regression check: `toKatex` must ESCAPE TeX special characters in the
// plain-text portion of a label.
//
// Bug it guards against: the text run was wrapped as `\text{...}` verbatim
// (only `{`/`}` were swapped for spaces). MathJax's TeX parser still honours
// markup inside text mode, so real chart labels got corrupted:
//
//   `%` starts a COMMENT — it silently swallowed the rest of the label, with NO
//   error shown. `产率 50% ($\mu$M)` rendered as just `产率 50`; `50% yield`
//   rendered as `50` (image width 20px instead of ~78px).
//
//   `_` `^` `&` `#` produced a `<merror>` box instead: `Sample_A ($\alpha$)`,
//   `a^2 + b^2`, `#3 样品`, `A & B`.
//
// Method: assert the exact TeX `toKatex` produces for a battery of realistic
// labels, then render each one and require (a) no `<merror>` and (b) a width
// that proves nothing was truncated.
import { build } from 'esbuild'
import { writeFileSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'

const out = await build({
  stdin: {
    contents: "export { toKatex, latexToImage } from './src/lib/latex.ts'\n",
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
})

const dir = mkdtempSync(join(tmpdir(), 'latexesc-'))
const file = join(dir, 'latex.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { toKatex, latexToImage } = await import(pathToFileURL(file).href)

// MathJax's BaseConfiguration reads `document.getElementsByTagName` during
// module init, so the DOM stub must be installed only AFTER the import.
globalThis.document = globalThis.document ?? {}

let ok = true
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`)
  if (!cond) ok = false
}

async function render(tex, fontSize = 18) {
  const r = await latexToImage(tex, '#000000', fontSize, false)
  if (!r) return { w: 0, h: 0, merror: true, null: true }
  const svg = decodeURIComponent(r.dataURL.slice(r.dataURL.indexOf(',') + 1))
  const merror = /<merror/.test(svg) || /data-mml-node="merror"/.test(svg)
  return { w: r.w, h: r.h, merror }
}

// ── Escaping: exact TeX output ─────────────────────────────────────────────
// Plain text runs (no `$…$`) are wrapped in \text{}; `^ ~ \` go through
// \unicode{} because the obvious `\^{}` / `\~{}` are TeX ACCENTS (they raise the
// mark and inflate the box), and `\backslash` / `\textbackslash{}` both error.
const CASES = [
  ['50% yield', String.raw`\text{50\% yield}`],
  ['Sample_A', String.raw`\text{Sample\_A}`],
  ['A & B', String.raw`\text{A \& B}`],
  ['#3 样品', String.raw`\text{\#3 样品}`],
  ['a^2 + b^2', String.raw`\text{a\unicode{x5E}2 + b\unicode{x5E}2}`],
  ['~5 mM', String.raw`\text{\unicode{x7E}5 mM}`],
  ['a{b}c', String.raw`\text{a\{b\}c}`],
  ['C:\\path', String.raw`\text{C:\unicode{x5C}path}`],
  ['cost $5', String.raw`\text{cost \$5}`],
  ['Concentration vs Time', String.raw`\text{Concentration vs Time}`],
  // Mixed labels: the text run around the math must be escaped too.
  ['产率 50% ($\\mu$M)', String.raw`\text{产率 50\% (} \mu \text{M)}`],
  ['Sample_A ($\\alpha$)', String.raw`\text{Sample\_A (} \alpha \text{)}`],
  ['R^2 = ($0.99$)', String.raw`\text{R\unicode{x5E}2 = (} 0.99 \text{)}`],
  ['样品 #3 ($\\mu$M)', String.raw`\text{样品 \#3 (} \mu \text{M)}`],
  // Pure math must pass through untouched.
  ['$\\mu$M', String.raw`\mu \text{M}`],
]

for (const [label, want] of CASES) {
  const got = toKatex(label)
  check(
    `escape: toKatex(${JSON.stringify(label)})`,
    got === want,
    got === want ? '' : `\n      got  ${got}\n      want ${want}`,
  )
}

// ── Rendering: no <merror>, and nothing silently dropped ───────────────────
for (const [label] of CASES) {
  const r = await render(toKatex(label))
  check(
    `render: ${JSON.stringify(label)} has no <merror>`,
    !r.merror && r.w > 0,
    `${r.w}x${r.h}`,
  )
}

// The `%`-comment bug produced exactly the width of the text BEFORE the `%`.
// Requiring a substantially wider box is what actually catches a regression to
// unescaped output.
{
  const full = await render(toKatex('50% yield'))
  const head = await render(toKatex('50'))
  check(
    'truncation: `50% yield` is not cut at the `%`',
    full.w > head.w * 2.5,
    `full=${full.w} head=${head.w}`,
  )

  const mixed = await render(toKatex('产率 50% ($\\mu$M)'))
  const mixedHead = await render(toKatex('产率 50'))
  check(
    'truncation: `产率 50% ($\\mu$M)` keeps the `%` and the `(μM)`',
    mixed.w > mixedHead.w * 1.5,
    `full=${mixed.w} head=${mixedHead.w}`,
  )

  // A literal caret / tilde must NOT be rendered with the TeX ACCENT forms
  // `\^{}` / `\~{}` — those raise the mark above the cap line and inflate the
  // box (measured 25/24 vs 13/9 at fs=18). Anchoring on the accent renderings
  // rather than on a bare `x` (a caret is a full-height glyph, so its box is
  // legitimately taller than the x-height).
  const caret = await render(toKatex('x^'))
  const tilde = await render(toKatex('x~'))
  const caretAccent = await render(String.raw`\text{x\^{}}`)
  const tildeAccent = await render(String.raw`\text{x\~{}}`)
  check(
    'literal: `^` is a baseline glyph, not the `\\^{}` accent',
    caret.h > 0 && caret.h < caretAccent.h,
    `literal=${caret.h} accent=${caretAccent.h}`,
  )
  check(
    'literal: `~` is a baseline glyph, not the `\\~{}` accent',
    tilde.h > 0 && tilde.h < tildeAccent.h,
    `literal=${tilde.h} accent=${tildeAccent.h}`,
  )
}

console.log(ok ? '\nALL PASS' : '\nSOME FAILED')
process.exit(ok ? 0 : 1)
