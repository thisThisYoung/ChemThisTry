// Regression check: custom axis ticks (tick anchor + step) must not
//   (a) shrink the tick labels, nor
//   (b) paint the grid ON TOP of the series.
//
// Both were real bugs: when the user pinned a tick anchor + step, graphRender
// hides ECharts' native axis labels and draws its own tick marks / labels /
// grid lines as `graphic` elements. Those marks used a hard-coded `fontSize: 11`
// (the native labels use the theme size) and `z: 99`/`z: 101` — and a `graphic`
// element with a high `z` sorts ABOVE the series, so the self-drawn vertical
// grid lines covered the bars ("the grid floats above the bar chart").
import { build } from 'esbuild'
import { writeFileSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'
import * as echarts from 'echarts'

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
  stdin: { contents: "export { buildGraphOption } from './src/lib/graphRender.ts'\n", resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, plugins: [stubPlugin],
})
const dir = mkdtempSync(join(tmpdir(), 'graxis-'))
const file = join(dir, 'gr.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { buildGraphOption } = await import(pathToFileURL(file).href)

let ok = true
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`)
  if (!cond) ok = false
}

const THEME_FS = 18
const xs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
const y1 = [5, 6, 7, 6, 8, 9, 7, 6, 5, 4, NaN] // trailing blank Y row
const ds = {
  id: 'd', name: 'D',
  columns: [
    { id: 'x', name: 'X', type: 'number', values: xs },
    { id: 'a', name: 'A', type: 'number', values: y1 },
  ],
}
const cfg = {
  datasetId: 'd', xCol: 'x', yCols: ['a'], chartType: 'bar',
  title: '', xLabel: 'X', yLabel: 'A', legend: false, grid: true, layerVis: {},
  theme: { fontSize: THEME_FS }, plotWidth: 728, plotHeight: 600,
  xMin: 0.5, xMax: 10.5, xTickAnchor: 1, xTickStep: 1,
}

const opt = await buildGraphOption(ds, cfg)

// (a) tick marks / labels must use the theme font size
const g = Array.isArray(opt.graphic) ? opt.graphic : opt.graphic ? [opt.graphic] : []
const texts = g.filter((e) => e?.type === 'text')
check('custom tick labels exist', texts.length > 0, `n=${texts.length}`)
check(
  'tick labels use the theme font size',
  texts.length > 0 && texts.every((e) => e.style?.fontSize === THEME_FS),
  `sizes=${JSON.stringify([...new Set(texts.map((e) => e.style?.fontSize))])}`,
)

// (b) nothing that belongs to the grid/axis may paint above the series
check(
  'no axis/grid graphic is raised above the series (z <= 0)',
  g.filter((e) => e?.type === 'line' || e?.type === 'text').every((e) => !(e.z > 0)),
  `z=${JSON.stringify([...new Set(g.filter((e) => e?.type === 'line' || e?.type === 'text').map((e) => e.z))])}`,
)

const c = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 728, height: 600 })
c.setOption(opt)
const svg = c.renderToSVGString()
c.dispose()

const firstSeries = svg.search(/<path[^>]*fill="#E60000"/)
const late = [...svg.matchAll(/<path\b[^>]*stroke="#E8E8E8"[^>]*?(?:\/>|>)/g)].filter((m) => m.index > firstSeries)
check('rendered: no grid line paints after the bars', firstSeries >= 0 && late.length === 0, `late=${late.length}`)

console.log(ok ? '\nALL PASS' : '\nSOME FAILED')
process.exit(ok ? 0 : 1)
