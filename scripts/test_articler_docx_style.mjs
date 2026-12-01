/**
 * Headless regression for DOCX export visual parity (#1174):
 * feed a hand-built ProseMirror JSON straight into `pmToDocx` (no TipTap /
 * DOM needed), zip-open the produced .docx and assert `word/document.xml`
 * carries the CSS-mirrored colours, sizes and spacings.
 *
 * Run: node scripts/test_articler_docx_style.mjs
 */
import { build } from 'esbuild'
import { writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

let pass = 0
let fail = 0
function check(name, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`  ok  ${name}`)
  } else {
    fail++
    console.error(`FAIL  ${name}${detail ? ' — ' + detail : ''}`)
  }
}

const ROOT = process.cwd()
const outDir = mkdtempSync(join(tmpdir(), 'ctt-docx-style-'))
const outfile = join(outDir, 'bundle.mjs')
await build({
  stdin: {
    contents: [
      `export { pmToDocx, readPngSize, readJpegSize, svgIntrinsicSize } from './src/plugins/articler/export/exportDocx.ts'`,
      // jszip is a transitive dep of docx — resolve it by absolute path.
      `export { default as JSZip } from '${require.resolve('jszip', {
        paths: [join(ROOT, 'node_modules/docx')],
      })}'`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'tsx',
  },
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  define: { __CTT_WEB__: 'false', global: 'globalThis' },
  external: ['electron'],
  logLevel: 'warning',
})

const { pmToDocx, readPngSize, readJpegSize, svgIntrinsicSize, JSZip } = await import(pathToFileURL(outfile).href)

// ── Fixture: one node of every styled kind ──────────────────────────────────
const json = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Head' }] },
    { type: 'heading', attrs: { level: 6 }, content: [{ type: 'text', text: 'Small' }] },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'plain ' },
        { type: 'text', marks: [{ type: 'italic' }], text: 'it' },
        { type: 'text', marks: [{ type: 'highlight' }], text: 'hl' },
        { type: 'text', marks: [{ type: 'code' }], text: 'cd' },
        { type: 'text', marks: [{ type: 'superscript' }], text: 'sup' },
        { type: 'text', marks: [{ type: 'subscript' }], text: 'sub' },
        { type: 'text', marks: [{ type: 'link', attrs: { href: 'https://example.com' } }], text: 'lnk' },
        { type: 'mathInline', attrs: { tex: '\\int_0^1 x^2\\,dx=\\frac{1}{3}' } },
      ],
    },
    {
      type: 'bulletList',
      content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'b' }] }] }],
    },
    {
      type: 'taskList',
      content: [
        { type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'todo' }] }] },
        { type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'done' }] }] },
      ],
    },
    { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'q' }] }] },
    { type: 'callout', attrs: { type: 'note', title: 'Heads up' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'body' }] }] },
    { type: 'codeBlock', content: [{ type: 'text', text: 'let x = 1' }] },
    { type: 'mathBlock', attrs: { tex: 'E=mc^2' } },
    {
      type: 'table',
      content: [
        { type: 'tableRow', content: [
          { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'H' }] }] },
          { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B' }] }] },
        ] },
        { type: 'tableRow', content: [
          { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '1' }] }] },
          { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '2' }] }] },
        ] },
      ],
    },
    { type: 'horizontalRule' },
  ],
}
const doc = { name: 'Style test', type: 'article', mdText: '' }
const layout = {
  pageSize: 'A4',
  margins: { top: 20, right: 20, bottom: 20, left: 20 },
  pageBreakOnHr: false,
  columns: 2,
}

const blob = await pmToDocx(json, doc, layout)
const zip = await JSZip.loadAsync(await blob.arrayBuffer())
const xml = await zip.file('word/document.xml').async('string')
const stylesXml = await zip.file('word/styles.xml').async('string')
const numberingXml = await zip.file('word/numbering.xml').async('string')
const rels = await zip.file('word/_rels/document.xml.rels').async('string')

console.log('── document.xml ──')
check('highlight fill FFE794 (rgba blend)', xml.includes('w:fill="FFE794"'))
// CAUTION regression: the docx run option is `italics`, NOT `italic` — the
// misspelling is silently dropped and Word loses the slant entirely.
check('italic mark -> <w:i/> run property', /<w:i\/>.{0,200}?<w:t[^>]*>it<\/w:t>/.test(xml))
check('inline code bg F2F3F5', xml.includes('w:fill="F2F3F5"'))
check('link color 1A7F68', xml.includes('w:color w:val="1A7F68"'))
check('link target in rels', rels.includes('https://example.com'))
check('body color 1A1A1A via docDefaults', stylesXml.includes('1A1A1A'))
check('body size 22 half-points', stylesXml.includes('w:sz w:val="22"'))
// Word-native multiples (#1244 round 3): "N ×" exports as `auto` line=240·N —
// N × the font's natural single-line height, exactly what Word writes for
// 单倍/1.15/1.5/2/2.5/3 倍行距. The docDefaults carry the 1× case (auto 240).
check('body line 240 single (1×)', /w:line="240"[^>]*w:lineRule="auto"|w:lineRule="auto"[^>]*w:line="240"/.test(stylesXml))
check('body after 146 (0.65em)', stylesXml.includes('w:after="146"'))
check('heading1 size 42 (21pt)', stylesXml.includes('w:val="42"'))
// #1254: Heading 6 is BLACK in the preview (color: #111) — the gray
// MUTED_COLOR export had no preview counterpart.
check('heading6 black 1A1A1A (#1254)', /w:styleId="Heading6">[\s\S]*?w:color w:val="1A1A1A"/.test(stylesXml))
check('task glyph checked colored accent', xml.includes('28B894'))
// List indent mirrors CSS `ul/ol { padding-left: 1.8em }` = 27px = 405 twips/level
// (Word's own default 720/1440/2160 renders roughly double the preview). The
// library also emits its built-in hybridMultilevel abstractNum (with 720s)
// that nothing references, so assert our config's exact values positively.
check('list indent 405/810/1215tw (1.8em/level)', numberingXml.includes('w:left="405"') && numberingXml.includes('w:left="810"') && numberingXml.includes('w:left="1215"'))
// CSS taskList padding-left 1.8em = 27px = 405 twips.
check('task item indent 405tw (1.8em)', xml.includes('w:left="405"'))
// one bullet item -> exactly one numPr; the two task items must have none
const numPrCount = (xml.match(/<w:numPr>/g) ?? []).length
check('task items carry no numbering (1 bullet only)', numPrCount === 1, `got ${numPrCount}`)
check('quote rule D0D4D9', xml.includes('D0D4D9'))
// CSS blockquote vertical padding 0.2em (3px = 45 twips) on the first/last
// paragraph, and `padding-left: 1em` as the 11pt border-to-text gap.
check('quote vertical pad 45tw', xml.includes('w:before="45"') && xml.includes('w:after="45"'))
check('quote border space 11pt (1em)', xml.includes('w:space="11"'))
// #1185 round 2 (user-picked calibration variant J): no white endpoint pins
// (the pin attempt was asymmetric in real Word), and the quote line tightens
// to 14pt EXACT so the left rule hugs the text symmetrically. 280 is unique
// in the file (PRE_LINE=384, BODY_LINE=420 — both now AUTO multipliers).
check('quote: no white endpoint pins left', !xml.includes('FFFFFF'))
check('quote line 14pt EXACT (variant J)', xml.includes('w:line="280"') && xml.includes('w:lineRule="exact"'))
check('quote muted text 555555', xml.includes('w:color w:val="555555"'))
check('quote indent 225tw (1em)', xml.includes('w:left="225"'))
check('callout note fill EEF4FB', xml.includes('w:fill="EEF4FB"'))
check('callout note border 4A90D9', xml.includes('4A90D9'))
check('callout header title bold colored', xml.includes('Heads up') && xml.includes('2B6CB0'))
check('code block fill F6F7F9', xml.includes('w:fill="F6F7F9"'))
// CSS `pre { padding: 12px 14px }` rides on the border `space` (pt) — that is
// what sizes the background block's top/bottom height in Word.
check('code block padding via border space 9/11pt', xml.includes('w:space="9"') && xml.includes('w:space="11"'))
// #1254: Latin code runs use Consolas; the eastAsia slot MUST be a CJK face
// (YaHei) — `eastAsia="Consolas"` has no CJK glyphs, so Chinese text in code
// blocks fell back to the doc default and rendered like body prose.
check('mono face Consolas + eastAsia YaHei (#1254)', xml.includes('w:ascii="Consolas"') && xml.includes('w:eastAsia="Microsoft YaHei"'))
// #1254 r3: Word draws the border+shading `space` pt OUTSIDE the text
// position (text stays at w:ind left; pixel-verified 2026-10-15 14:42 Word
// render — with left=0 + space=10 the box bled 10pt past the page margin).
// To put the frame flush on the content column: ind left = space = 11pt
// (220 twips). The SAME applies to the RIGHT side — border_right =
// ind_right − space, so we must set ind_right = 220 too or the right border
// bleeds past the right margin. Code text then sits ~15 css inside the box,
// matching the preview's `pre { padding: 14px }` + 1px border. Guard both
// failure modes: the -200 full-bleed variant AND the left/right=0 bleed
// variant.
check(
  'code block indent left/right=220 = border space, no bleed (#1254 r3)',
  !xml.includes('w:left="-200"') &&
    !xml.includes('w:right="-200"') &&
    /w:shd[^>]*w:fill="F6F7F9"[\s\S]*?w:ind w:left="220"/.test(xml) &&
    !/<w:shd[^>]*w:fill="F6F7F9"[\s\S]*?<w:ind w:left="0"\/>/.test(xml) &&
    // right indent must be set to 220 (top-level code block) so the right
    // border lands on the column edge instead of bleeding outward.
    /<w:ind[^>]*w:left="220"[^>]*w:right="220"|<w:ind[^>]*w:right="220"[^>]*w:left="220"/.test(xml),
)

// ── #1254 r3 nested: code block inside a blockquote / callout ───────────────
// The code box must stay flush with its CONTAINER's content edges — the right
// side must NOT blindly reuse the left indent. Preview blockquote is
// `padding: 0.2em 0 0.2em 1em` (right padding = 0), so a code block nested in
// a quote keeps right = 220 (flush with the content column) while left follows
// the quote indent (225) → left = 225 + 220 = 445. A callout insets both sides
// by CALLOUT_PAD (210), so a code block nested in a callout gets
// left = right = 210 + 220 = 430 on both edges.
async function genXml(nodes) {
  const b = await pmToDocx({ type: 'doc', content: nodes }, doc, layout)
  const z = await JSZip.loadAsync(await b.arrayBuffer())
  return z.file('word/document.xml').async('string')
}
const bqXml = await genXml([
  { type: 'blockquote', content: [{ type: 'codeBlock', content: [{ type: 'text', text: 'in quote' }] }] },
])
check(
  'code block in blockquote: left=445 (quote+space), right=220 (flush col) (#1254 r3)',
  bqXml.includes('w:left="445"') && bqXml.includes('w:right="220"'),
)
const coXml = await genXml([
  { type: 'callout', attrs: { type: 'note', title: 'H' }, content: [{ type: 'codeBlock', content: [{ type: 'text', text: 'in callout' }] }] },
])
check(
  'code block in callout: left/right=430 (CALLOUT_PAD+space) (#1254 r3)',
  coXml.includes('w:left="430"') && coXml.includes('w:right="430"'),
)

check('math inline -> native OMML (oMath)', xml.includes('<m:oMath'))
// Regression guard: docx' fromXmlString wraps parsed trees in a rootKey-less
// component that serialises as a literal `<undefined>` tag, which makes Word
// refuse to open the file. texToOmml must unwrap to the real element.
check('no <undefined> wrapper tag (Word rejects it)', !xml.includes('<undefined>'))
// mml2omml leaves the n-ary operand empty (`<m:e/>`); Word renders that as a
// dashed placeholder box. It must be padded with a zero-width space.
check('no empty n-ary operand <m:e/> (dashed box)', !xml.includes('<m:e/>'))
check('n-ary operand padded (zero-width space)', xml.includes('\u200B'))
check('math block -> oMathPara (display)', xml.includes('<m:oMathPara'))
// #1185: the math block mirrors the preview's 0.9em margin via spacing
// (Word does not collapse: above = prev.after 7.3pt + 2.8pt, below = 10.1pt)
// and switches to an AUTO line rule so tall equations are never clipped.
check('math block spacing 56/202 (0.9em parity)', xml.includes('w:before="56"') && xml.includes('w:after="202"'))
check('math block AUTO line rule (no clipping)', xml.includes('w:lineRule="auto"'))
// #1185 round 2 (user ruling): sup/sub export as Word-native vertAlign —
// real superscript/subscript formatting, not a size+position emulation.
// The preview (articler.css) is aligned to Word's metrics instead.
check('sup is native superscript vertAlign', /<w:vertAlign w:val="superscript"\/>.{0,200}?<w:t[^>]*>sup<\/w:t>/.test(xml))
check('sub is native subscript vertAlign', /<w:vertAlign w:val="subscript"\/>.{0,200}?<w:t[^>]*>sub<\/w:t>/.test(xml))
check('no w:position emulation left on runs', !xml.includes('<w:position'))
check('OMML carries the TeX glyphs', xml.includes('E=mc^2'.slice(0, 2)) || xml.includes('mc'))
// The equation must sit INSIDE a <w:p> for Word to accept the document.
const om = xml.indexOf('<m:oMath')
const pOpen = xml.lastIndexOf('<w:p>', om) !== -1 ? xml.lastIndexOf('<w:p>', om) : xml.lastIndexOf('<w:p ', om)
const pClose = xml.indexOf('</w:p>', om)
check('oMath nested inside a paragraph', om > pOpen && om < pClose, `om=${om} pOpen=${pOpen} pClose=${pClose}`)
check('th bg F4F6F8 (clear shading)', xml.includes('w:fill="F4F6F8"') && !/w:val="solid"/.test(xml))
check('table border D9DDE1', xml.includes('D9DDE1'))
check('table fixed layout + even grid', /w:tblLayout w:type="fixed"/.test(xml) && /w:gridCol/.test(xml))
check('hr dashed accent (pageBreakOnHr off)', /dashed/.test(xml) && xml.includes('28B894'))
check('2-column section (w:cols num=2)', /w:cols [^>]*w:num="2"/.test(xml))
check('column gutter 720 twips', xml.includes('w:space="720"'))

console.log('── reverse sanity ──')
// Default layout: single column, hr becomes a page break, no dashed rule.
// A trailing paragraph is needed so the pending break has a consumer.
const json2 = {
  type: 'doc',
  content: [...json.content, { type: 'paragraph', content: [{ type: 'text', text: 'after break' }] }],
}
const blob2 = await pmToDocx(json2, doc, { ...layout, pageBreakOnHr: true, columns: undefined })
const zip2 = await JSZip.loadAsync(await blob2.arrayBuffer())
const xml2 = await zip2.file('word/document.xml').async('string')
check('single column: no w:cols num=2', !/w:cols [^>]*w:num="2"/.test(xml2))
check('pageBreakOnHr: pageBreakBefore on next block', xml2.includes('pageBreakBefore'))
check('pageBreakOnHr: no dashed rule', !/dashed/.test(xml2))

console.log('── svg image (→ Articler pipeline) ──')
// lib/articlerExport embeds vector figures as base64 SVG data URLs. In this
// Node harness there is no canvas/Image, so the rasterising prepass must
// gracefully leave the src alone and imageToParagraph must fall back to the
// alt text — crucially WITHOUT feeding svg bytes into ImageRun.
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"><rect width="100" height="60" fill="red"/></svg>'
const svgDataUrl = `data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}`
const jsonSvg = {
  type: 'doc',
  // image is a BLOCK node in the schema (TipTap Image) — top level only.
  content: [{ type: 'image', attrs: { src: svgDataUrl, alt: 'figure caption' } }],
}
const blob3 = await pmToDocx(jsonSvg, doc, layout)
const zip3 = await JSZip.loadAsync(await blob3.arrayBuffer())
const xml3 = await zip3.file('word/document.xml').async('string')
check('svg image: no svg data url leaks into document.xml', !xml3.includes('image/svg'))
check('svg image: falls back to alt text in Node (no canvas)', xml3.includes('figure caption'))
check('svg image: no ImageRun emitted for svg bytes', (zip3.file(/^word\/media\//) || []).length === 0)

console.log('── image sizing + native svg (resizable images) ──')
// 220×140 red SVG (same geometry as the E2E fixture) + a real 1×1 PNG.
const SVG220 = '<svg xmlns="http://www.w3.org/2000/svg" width="220" height="140"><rect width="220" height="140" fill="#28b894"/></svg>'
const svg220Url = 'data:image/svg+xml;base64,' + Buffer.from(SVG220).toString('base64')
// 1×1 red PNG (full signature + IHDR — exercises readPngSize for real).
const PNG1_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG1_BYTES = Buffer.from(PNG1_URL.split(',')[1], 'base64')

// dimension parsers (pure Node, no canvas)
check('readPngSize 1x1', JSON.stringify(readPngSize(PNG1_BYTES)) === '{"w":1,"h":1}')
check('readJpegSize rejects PNG bytes', readJpegSize(PNG1_BYTES) === null)
check('svgIntrinsicSize width/height', JSON.stringify(svgIntrinsicSize(SVG220)) === '{"w":220,"h":140}')
check('svgIntrinsicSize viewBox fallback', JSON.stringify(svgIntrinsicSize('<svg viewBox="0 0 30 20"></svg>')) === '{"w":30,"h":20}')

// explicit width attr → 220px × ratio-derived height (docx px→EMU: ×9525)
const blob4 = await pmToDocx(
  { type: 'doc', content: [{ type: 'image', attrs: { src: PNG1_URL, width: 220 } }] },
  doc, layout,
)
const xml4 = await (await JSZip.loadAsync(await blob4.arrayBuffer())).file('word/document.xml').async('string')
// 1×1 PNG, width 220 → aspect-locked height 220 → cx=2095500 cy=2095500
check('width attr: cx 220px in EMU', xml4.includes('cx="2095500"'), xml4.match(/cx="\d+"/)?.[0])
check('width attr: aspect height 220px', xml4.includes('cy="2095500"'))

// native SVG with injected raster fallback (pmToDocx 4th param — what the
// browser prepass collects): vector goes in, media holds BOTH png and svg.
const fallbackPng = PNG1_URL // real png bytes; content irrelevant here
const blob5 = await pmToDocx(
  { type: 'doc', content: [{ type: 'image', attrs: { src: svg220Url, alt: 'vec' } }] },
  doc, layout,
  new Map([[svg220Url, fallbackPng]]),
)
const zip5 = await JSZip.loadAsync(await blob5.arrayBuffer())
const media5 = (zip5.file(/^word\/media\//) || []).map((f) => f.name)
check('native svg: media holds the .svg part', media5.some((n) => n.endsWith('.svg')), media5.join(','))
check('native svg: media holds the png fallback', media5.some((n) => n.endsWith('.png')), media5.join(','))
const xml5 = await zip5.file('word/document.xml').async('string')
// width null + svgIntrinsicSize 220×140 → natural, under the 642 cap
check('native svg: natural size 220px in EMU', xml5.includes('cx="2095500"'))
check('native svg: aspect height 140px in EMU', xml5.includes('cy="1333500"'))

// ── Image line-height multiplier (#1240) ──────────────────────────────────
// The image paragraph can carry a line-height MULTIPLIER (user-set in the
// Properties panel). It exports Word-natively as `auto` line=240·N (1.5 →
// 360) — the same encoding as a paragraph's multiplier. Alignment must still
// ride along.
const blobImgLH = await pmToDocx(
  { type: 'doc', content: [{ type: 'image', attrs: { src: PNG1_URL, width: 100, lineHeight: 1.5, textAlign: 'center' } }] },
  doc, layout,
)
const zipImgLH = await JSZip.loadAsync(await blobImgLH.arrayBuffer())
const xmlImgLH = await zipImgLH.file('word/document.xml').async('string')
const imgLhSpacing = xmlImgLH.match(/<w:spacing[^>]*w:line="360"[^>]*\/>/)?.[0] ?? ''
check('image: line 360 auto (multiplier)', imgLhSpacing.includes('w:lineRule="auto"'), imgLhSpacing)
check('image: alignment center carried', xmlImgLH.includes('w:jc w:val="center"'))

// ── Paragraph-style attrs (#1204): `<!-- p {…} -->` directive consumers ─────
const styledPara = {
  type: 'paragraph',
  attrs: {
    textAlign: 'center',
    font: 'Times New Roman',
    fontSize: 12,
    lineHeight: 1.5,
    spacingBefore: 6,
    spacingAfter: 8,
    indentLeft: 10,
    indentRight: 0,
  },
  content: [{ type: 'text', text: 'styled' }],
}
const blob6 = await pmToDocx(
  {
    type: 'doc',
    content: [
      styledPara,
      // Partial: only line multiplier — before/after must stay unset (doc default).
      { type: 'paragraph', attrs: { lineHeight: 2 }, content: [{ type: 'text', text: 'line only' }] },
      // Partial: only font — size untouched.
      { type: 'paragraph', attrs: { font: 'Georgia' }, content: [{ type: 'text', text: 'font only' }] },
      // Inside a bullet list: left indent shifts relative to the numbering base.
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', attrs: { indentLeft: 10 }, content: [{ type: 'text', text: 'li' }] }] },
        ],
      },
    ],
  },
  doc, layout,
)
const xml6 = await (await JSZip.loadAsync(await blob6.arrayBuffer())).file('word/document.xml').async('string')
// spacing/indent: pt × 20 twips; line: Word-native auto = 240 × 1.5 = 360.
const seg6 = xml6.slice(xml6.indexOf('styled') - 1200, xml6.indexOf('styled') + 200)
const sp6 = seg6.match(/<w:spacing[^>]*\/>/)?.pop() ?? ''
const ind6 = seg6.match(/<w:ind[^>]*\/>/)?.pop() ?? ''
check('para style: alignment center', seg6.includes('w:jc w:val="center"'))
check('para style: before 6pt = 120tw', sp6.includes('w:before="120"'), sp6)
check('para style: after 8pt = 160tw', sp6.includes('w:after="160"'), sp6)
check('para style: line 360 auto (1.5×)', sp6.includes('w:line="360"') && sp6.includes('w:lineRule="auto"'), sp6)
check('para style: indent left 10pt = 200tw', ind6.includes('w:left="200"'), ind6)
check('para style: indent right 0pt', ind6.includes('w:right="0"'), ind6)
check('para style: font applied', /w:ascii="Times New Roman"/.test(seg6))
check('para style: size 12pt = 24 half', /w:sz w:val="24"/.test(seg6))
// line-only paragraph: line = 240 × 2 = 480 auto, before/after NOT emitted
// (key-by-key direct formatting — document defaults survive).
const sp6b = xml6.match(/<w:spacing[^>]*w:line="480"[^>]*\/>/)?.[0] ?? ''
check('line only: line 480 auto (2×)', sp6b.includes('w:lineRule="auto"'), sp6b)
check('line only: before/after untouched', !sp6b.includes('w:before') && !sp6b.includes('w:after'), sp6b)
// font-only paragraph: locate the actual run carrying Georgia and assert it
// has no direct size (window slices are too wide — the styled paragraph's
// sz="24" sits earlier in the document).
const georgiaRun = xml6.match(/<w:r>(?:(?!<\/w:r>)[\s\S])*?w:ascii="Georgia"[\s\S]*?<\/w:r>/)?.[0] ?? ''
check('font only: Georgia applied', georgiaRun.includes('>font only<') || georgiaRun.includes('font only'), georgiaRun.slice(0, 200))
check('font only: no size override', !georgiaRun.includes('w:sz'), georgiaRun.slice(0, 200))
// list item: left = 405 (numbering base) + 200 = 605, hanging preserved
const seg6d = xml6.slice(xml6.indexOf('>li<') - 1400, xml6.indexOf('>li<') + 100)
check('list item: indent left 405+200=605', seg6d.includes('w:left="605"'), seg6d.match(/w:left="\d+"/)?.[0])
check('list item: hanging preserved', seg6d.includes('w:hanging="230"'))

// ── Heading style fragments (#1208): `<!-- h {…} -->` consumer ──────────────
const blob7 = await pmToDocx(
  {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1, font: 'Times New Roman', fontSize: 20, lineHeight: 1.5, spacingBefore: 4, spacingAfter: 8, indentLeft: 10, textAlign: 'center' }, content: [{ type: 'text', text: 'styled head' }] },
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'plain head' }] },
    { type: 'heading', attrs: { level: 3, lineHeight: 2 }, content: [{ type: 'text', text: 'line head' }] },
  ],
}, doc, layout)
const zip7 = await JSZip.loadAsync(await blob7.arrayBuffer())
const xml7 = await zip7.file('word/document.xml').async('string')
// Run-level font/size override the Heading1 style; direct spacing/indent
// override the style paragraph metrics; the line multiplier exports
// Word-natively (auto = 240 × 1.5 = 360).
const tnrIdx = xml7.indexOf('>styled head<')
const tnrRun = xml7.slice(xml7.lastIndexOf('<w:r>', tnrIdx), tnrIdx + 30)
check('heading: run carries Times New Roman', tnrRun.includes('w:ascii="Times New Roman"'), tnrRun.slice(0, 220))
check('heading: size 20pt = 40 half', /w:sz w:val="40"/.test(xml7.slice(Math.max(0, tnrIdx - 1200), tnrIdx)), xml7.slice(Math.max(0, tnrIdx - 200), tnrIdx))
const hSpacing = xml7.match(/<w:spacing[^>]*w:line="360"[^>]*\/>/)?.[0] ?? ''
check('heading: spacing 80/160/line 360 auto (1.5×)', hSpacing.includes('w:before="80"') && hSpacing.includes('w:after="160"') && hSpacing.includes('w:lineRule="auto"'), hSpacing)
check('heading: indent left 10pt = 200tw', /<w:ind[^>]*w:left="200"/.test(xml7), xml7.match(/<w:ind[^>]*w:left="200"[^>]*\/>/)?.[0])
check('heading: jc center', /<w:jc w:val="center"\/>/.test(xml7))
// line-only heading: Word-native auto multiple (2 × 240 = 480).
const h3Spacing = xml7.match(/<w:spacing[^>]*w:line="480"[^>]*\/>/)?.[0] ?? ''
check('heading line-only: 480 auto (2×)', h3Spacing.includes('w:lineRule="auto"'), h3Spacing)
const plainIdx = xml7.indexOf('>plain head<')
const plainPara = xml7.slice(xml7.lastIndexOf('<w:p>', plainIdx), plainIdx + 40)
check('heading: plain heading no run font', !/w:rFonts/.test(plainPara), plainPara.slice(0, 300))

// ── Word tri-state bold (#1244 round 3) ────────────────────────────────────
// Heading styles carry bold:true at the STYLE level; a bold MARK inside a
// heading means the user explicitly toggled bold OFF — Word writes
// `w:b w:val="false"` (direct formatting beats the style). Outside headings
// the mark is a plain bold-on (`<w:b/>`).
const blob8 = await pmToDocx(
  {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'unbolded head', marks: [{ type: 'bold' }] }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'bold body', marks: [{ type: 'bold' }] }] },
    ],
  },
  doc, layout,
)
const zip8 = await JSZip.loadAsync(await blob8.arrayBuffer())
const xml8 = await zip8.file('word/document.xml').async('string')
const i8 = xml8.indexOf('>unbolded head<')
const run8 = xml8.slice(xml8.lastIndexOf('<w:r>', i8), i8 + 40)
check('heading: bold mark → w:b val=false (explicit off)', run8.includes('<w:b w:val="false"/>'), run8.slice(0, 220))
const j8 = xml8.indexOf('>bold body<')
const run8b = xml8.slice(xml8.lastIndexOf('<w:r>', j8), j8 + 40)
check('body: bold mark → plain <w:b/>', run8b.includes('<w:b/>') && !run8b.includes('w:val="false"'), run8b.slice(0, 220))

rmSync(outDir, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
