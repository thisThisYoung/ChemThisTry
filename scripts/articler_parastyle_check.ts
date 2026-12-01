// Headless regression for #1244: 段前/段后 preview must agree with Word export.
// spacingBefore/After map to PADDING (not margin) so the on-screen gap is the
// exact sum of prev.after + this.before — the same sum Word applies via
// `w:spacing before/after` (padding never collapses, no competing base margin).
import { paraStyleCss } from '../src/plugins/articler/nodes/paraStyle'
import * as fs from 'fs'
import * as path from 'path'

let failures = 0
function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    console.log('PASS  ' + name)
  } else {
    failures++
    console.log('FAIL  ' + name + (detail ? '  →  ' + detail : ''))
  }
}

// ── paraStyleCss unit assertions (pure function, no DOM needed) ─────────────
const a = paraStyleCss({ spacingAfter: 4 })
check('spacingAfter → padding-bottom:4pt', a.includes('padding-bottom:4pt'), a)
check('spacingAfter no margin-bottom', !a.includes('margin-bottom'), a)

const b = paraStyleCss({ spacingBefore: 10 })
check('spacingBefore → padding-top:10pt', b.includes('padding-top:10pt'), b)
check('spacingBefore no margin-top', !b.includes('margin-top'), b)

const c = paraStyleCss({ spacingBefore: 10, spacingAfter: 4 })
check(
  'both → padding-top + padding-bottom',
  c.includes('padding-top:10pt') && c.includes('padding-bottom:4pt'),
  c,
)

check('null → empty', paraStyleCss(null) === '')
check('undefined → empty', paraStyleCss(undefined) === '')
check('{} → empty', paraStyleCss({}) === '')

const d = paraStyleCss({ indentLeft: 12, indentRight: 8 })
check('indentLeft → margin-left:12pt', d.includes('margin-left:12pt'), d)
check('indentRight → margin-right:8pt', d.includes('margin-right:8pt'), d)

const e = paraStyleCss({ textAlign: 'center', fontSize: 14, lineHeight: 1.5 })
check('textAlign preserved', e.includes('text-align:center'), e)
check('fontSize preserved', e.includes('font-size:14pt'), e)
// Word-native multiples + Mac calibration (#1244 round 4): CSS = N × 1.46
// (the user's Word-for-Mac empirical single-line base), 2-dp rounded.
// 1.5 → 2.19.
check('lineHeight → N×1.46 (Mac-calibrated base)', e.includes('line-height:2.19'), e)
const e1 = paraStyleCss({ lineHeight: 1 })
check('lineHeight 1× → 1.46', e1.includes('line-height:1.46'), e1)

// ── CSS rule assertions (string checks, no layout engine needed) ────────────
const css = fs.readFileSync(
  path.resolve(process.cwd(), 'src/plugins/articler/articler.css'),
  'utf8',
)
check(
  'articler.css: top-level p margin:0 + padding-bottom:7.3pt',
  /\.ctt-article-prose\s*>\s*p\s*\{[^}]*margin:\s*0[^}]*padding-bottom:\s*7\.3pt/.test(css),
  'expected `.ctt-article-prose > p { margin: 0; padding-bottom: 7.3pt }`',
)
check(
  'articler.css: heading padding (not margin) 1.1em 0 0.5em',
  css.includes('padding: 1.1em 0 0.5em') && !css.includes('margin: 1.1em 0 0.5em'),
  'expected heading padding: 1.1em 0 0.5em and no margin: 1.1em 0 0.5em',
)
check(
  'articler.css: code block margin:0',
  /\.ctt-article-prose\s*pre\s*\{[^}]*margin:\s*0/.test(css),
  'expected `.ctt-article-prose pre { … margin: 0 }`',
)
check(
  'articler.css: first-child heading special rule removed',
  !/\.ctt-article-prose\s*>\s*h[1-6]:first-child\s*\{/.test(css),
  'the `> hN:first-child { margin-top: 1.1em }` rule should be gone (padding handles it)',
)

const ph = fs.readFileSync(
  path.resolve(process.cwd(), 'src/plugins/articler/export/printHtml.ts'),
  'utf8',
)
check(
  'printHtml.ts: top-level p padding-bottom:7.3pt',
  /\.ctt-print-prose\s*>\s*p\s*\{[^}]*margin:\s*0[^}]*padding-bottom:\s*7\.3pt/.test(ph),
  'expected `.ctt-print-prose > p { margin: 0; padding-bottom: 7.3pt }`',
)
check(
  'printHtml.ts: heading padding (not margin) 1.1em 0 0.5em',
  ph.includes('padding: 1.1em 0 0.5em') && !ph.includes('margin: 1.1em 0 0.5em'),
  'expected heading padding: 1.1em 0 0.5em and no margin: 1.1em 0 0.5em',
)

console.log(
  '\n' + (failures === 0 ? '✅ ALL PASS' : '❌ ' + failures + ' FAILURE(S)'),
)
process.exit(failures === 0 ? 0 : 1)
