// Regression check: GraphViewer must typeset LaTeX-rasterized labels at the
// SAME size as the equivalent PLAIN text.
//
// Bug it guards against: the legend rasterizer was called with a hard-coded
// `11` and the axis-name rasterizer with a hard-coded `12`, while the plain
// paths used `cfg.theme.fontSize ?? 18` (legend) and
// `axTitleSize(cfg) = cfg.theme.axisLabelFontSize ?? 22` (axis name). A `$...$`
// label therefore painted visibly smaller than a plain label next to it.
//
// Method: build a real option via buildGraphOption, then assert the emitted
// LaTeX image dimensions EXACTLY equal latexToImage() rendered with the font
// size the corresponding plain text uses — and that they differ from the old
// hard-coded sizes (so a silent revert to the literal is caught).
import { build } from 'esbuild'
import { writeFileSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'

// graphRender's axis-name LaTeX path bails out when `document` is undefined
// (a "no DOM → no LaTeX" guard). The rasterizer itself runs on MathJax's
// DOM-less liteAdaptor, so a dummy object is enough to exercise that path —
// BUT it must be installed only AFTER the bundle is imported: MathJax's
// BaseConfiguration reads `document.getElementsByTagName` during module init,
// so a stub present at import time breaks it. The guard we care about is
// evaluated at call time, so late installation is fine.

const stubPlugin = {
  name: 'stub',
  setup(b) {
    b.onResolve({ filter: /^echarts(-gl)?$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
    b.onResolve({ filter: /datasetStore$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents:
        'export const init=()=>({}); export default {init:()=>({})}; ' +
        'export const useDatasetStore={getState:()=>({datasets:{}})};',
      loader: 'js',
    }))
  },
}

const out = await build({
  stdin: {
    contents:
      "export { buildGraphOption } from './src/lib/graphRender.ts'\n" +
      "export { latexToImage, toKatex } from './src/lib/latex.ts'\n",
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  plugins: [stubPlugin],
})
const dir = mkdtempSync(join(tmpdir(), 'gvlx-'))
const file = join(dir, 'gr.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { buildGraphOption, latexToImage, toKatex } = await import(pathToFileURL(file).href)

// Now that MathJax has finished initialising, install the DOM stub so the
// axis-name LaTeX branch (which only checks `typeof document`) runs.
globalThis.document = globalThis.document ?? {}

let ok = true
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`)
  if (!cond) ok = false
}

const THEME = { fontSize: 18, axisLabelFontSize: 22, titleFontSize: 24, titleColor: '#000000' }

// ── Scale: 1em of math must equal `fontSize` px ─────────────────────────────
// MathJax reports sizes in `ex`, whose ratio to `em` is the math font's
// x-height (442/1000 for the TeX fonts). The code used to assume 1em = 2ex,
// which inflated every formula by ~13% ("the LaTeX label is slightly bigger
// than the plain text next to it"). Anchoring on real Arial metrics catches a
// regression in either the ratio or the fontSize plumbing:
//   capital A → cap height 0.716em;  lowercase x → x-height 0.519em.
{
  const FS = 100
  const capA = await latexToImage('\\text{A}', '#000000', FS, false)
  const lowerX = await latexToImage('\\text{x}', '#000000', FS, false)
  const wantCap = 0.716 * FS
  const wantX = 0.519 * FS
  check(
    'math scale: capital A box == Arial cap height (0.716em)',
    !!capA && Math.abs(capA.h - wantCap) <= 1.5,
    `h=${capA?.h} want≈${wantCap.toFixed(1)}`,
  )
  check(
    'math scale: lowercase x box == Arial x-height (0.519em)',
    !!lowerX && Math.abs(lowerX.h - wantX) <= 1.5,
    `h=${lowerX?.h} want≈${wantX.toFixed(1)}`,
  )
}

// ── CJK fallback font ───────────────────────────────────────────────────────
// MathJax ships no Chinese glyphs: it emits `<text font-family="serif">` for
// them, which made Chinese render in the platform's SERIF face next to
// sans-serif Latin. The serif family must be repointed at a CJK-capable
// sans-serif stack.
{
  const cjk = await latexToImage('\\text{浓度}', '#000000', 40, false)
  check('CJK: still emitted as <text> (renderer draws the glyphs)', !!cjk && /<text/.test(cjk.svg))
  check('CJK: hard-coded serif family is gone', !!cjk && !/font-family="serif"/.test(cjk.svg))
  check(
    'CJK: sans-serif CJK stack applied',
    !!cjk && /font-family="[^"]*PingFang SC[^"]*sans-serif"/.test(cjk.svg),
    (cjk?.svg.match(/font-family="([^"]*)"/) || [])[1] ?? '(no font-family)',
  )
  check('CJK: image box is non-degenerate', !!cjk && cjk.w > 0 && cjk.h > 0, `${cjk?.w}x${cjk?.h}`)
}

const ds = {
  id: 'd',
  name: 'Test',
  columns: [
    { id: 'x', name: 'X', type: 'number', values: [1, 2, 3, 4, 5] },
    { id: 'y1', name: '$\\alpha$', type: 'number', values: [1, 2, 3, 4, 5] },
    { id: 'y2', name: 'Plain', type: 'number', values: [2, 3, 4, 5, 6] },
  ],
}
const cfg = {
  datasetId: 'd',
  xCol: 'x',
  yCols: ['y1', 'y2'],
  chartType: 'line',
  title: '',
  xLabel: '$\\beta$',
  yLabel: 'Plain Y',
  legend: true,
  grid: true,
  layerVis: {},
  theme: THEME,
}

const opt = await buildGraphOption(ds, cfg)

// ── Legend ────────────────────────────────────────────────────────────────
const legend = Array.isArray(opt.legend) ? opt.legend[0] : opt.legend
const legendFs = legend?.textStyle?.fontSize
const textColor = opt?.textStyle?.color ?? '#000000'
check('legend plain fontSize is theme.fontSize', legendFs === THEME.fontSize, `got ${legendFs}`)

const rich = legend?.textStyle?.rich ?? {}
const legendImgs = Object.values(rich)
  .map((r) => r?.backgroundColor)
  .filter((bg) => bg && typeof bg.image === 'string')
check('legend LaTeX image emitted', legendImgs.length === 1, `count=${legendImgs.length}`)

if (legendImgs.length === 1) {
  const got = legendImgs[0]
  const tex = toKatex('$\\alpha$')
  const wantNew = await latexToImage(tex, textColor, THEME.fontSize, false)
  const wantOld = await latexToImage(tex, textColor, 11, false)
  check(
    'legend LaTeX size == plain legend size',
    wantNew && got.width === wantNew.w && got.height === wantNew.h,
    `got ${got.width}x${got.height}  want ${wantNew?.w}x${wantNew?.h}`,
  )
  check(
    'legend LaTeX size != old hard-coded 11',
    wantOld && got.height !== wantOld.h,
    `got h=${got.height}  old h=${wantOld?.h}`,
  )
}

// ── Axis name ─────────────────────────────────────────────────────────────
const xAxis = Array.isArray(opt.xAxis) ? opt.xAxis[0] : opt.xAxis
const axisFs = xAxis?.nameTextStyle?.fontSize
check('axis-name plain fontSize is theme.axisLabelFontSize', axisFs === THEME.axisLabelFontSize, `got ${axisFs}`)

const graphics = Array.isArray(opt.graphic) ? opt.graphic : opt.graphic ? [opt.graphic] : []
const axisImg = graphics.find((g) => g?.style && typeof g.style.image === 'string')
check('axis-name LaTeX image emitted', !!axisImg, `graphics=${graphics.length}`)

if (axisImg) {
  const got = { w: axisImg.style.width, h: axisImg.style.height }
  const tex = toKatex('$\\beta$')
  const wantNew = await latexToImage(tex, textColor, THEME.axisLabelFontSize, false, 0)
  const wantOld = await latexToImage(tex, textColor, 12, false, 0)
  check(
    'axis-name LaTeX size == plain axis-name size',
    wantNew && got.w === wantNew.w && got.h === wantNew.h,
    `got ${got.w}x${got.h}  want ${wantNew?.w}x${wantNew?.h}`,
  )
  check(
    'axis-name LaTeX size != old hard-coded 12',
    wantOld && got.h !== wantOld.h,
    `got h=${got.h}  old h=${wantOld?.h}`,
  )
}

console.log(ok ? '\nALL PASS' : '\nSOME FAILED')
process.exit(ok ? 0 : 1)
