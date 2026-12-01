// Regression check: when the user pins an explicit axis range, points OUTSIDE
// that range must not reach the series data.
//
// Why: ECharts clips line/area series to the grid but does NOT clip scatter
// symbols. A point outside an explicit range is still painted — at a pixel
// coordinate OUTSIDE the figure box (measured: data -1..+1 with xMin/xMax =
// -0.6/0.7 put symbols left of the grid; `series.clip = true` did not remove
// them). That stray geometry survives SVG export and, because the Canvas
// imports figures as SVG and Fabric derives the placed group's bounding box
// from the parsed elements, it silently widened the exported figure
// ("the image width is wider than in GraphViewer").
import { build } from 'esbuild'
import { writeFileSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'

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
const dir = mkdtempSync(join(tmpdir(), 'grrange-'))
const file = join(dir, 'gr.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { buildGraphOption } = await import(pathToFileURL(file).href)

let ok = true
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`)
  if (!cond) ok = false
}

const n = 41
const xs = Array.from({ length: n }, (_, i) => -1 + (2 * i) / (n - 1))
const ds = {
  id: 'd', name: 'D',
  columns: [
    { id: 'x', name: 'X', type: 'number', values: xs },
    { id: 'y', name: 'Y', type: 'number', values: xs.map((v) => v * v) },
  ],
}
const base = {
  datasetId: 'd', xCol: 'x', yCols: ['y'],
  title: '', xLabel: 'X', yLabel: 'Y', legend: false, grid: true, layerVis: {},
  theme: { fontSize: 18 }, plotWidth: 728, plotHeight: 600,
}
const xOf = (data) => data.map((d) => (Array.isArray(d) ? d[0] : NaN)).filter(Number.isFinite)

for (const chartType of ['scatter', 'line']) {
  const auto = await buildGraphOption(ds, { ...base, chartType })
  check(`${chartType}: no range → all points kept`, xOf(auto.series[0].data).length === n, `len=${xOf(auto.series[0].data).length}`)

  const lim = await buildGraphOption(ds, { ...base, chartType, xMin: -0.6, xMax: 0.7 })
  const vx = xOf(lim.series[0].data)
  check(`${chartType}: range → out-of-range points dropped`, vx.length < n && vx.length > 0, `len=${vx.length}`)
  check(
    `${chartType}: every plotted x inside [-0.6, 0.7]`,
    vx.every((v) => v >= -0.6 - 1e-9 && v <= 0.7 + 1e-9),
    `min=${Math.min(...vx)} max=${Math.max(...vx)}`,
  )

  // One-sided range must also be honoured.
  const one = await buildGraphOption(ds, { ...base, chartType, xMax: 0 })
  const v1 = xOf(one.series[0].data)
  check(`${chartType}: xMax only → no point above 0`, v1.every((v) => v <= 1e-9), `max=${Math.max(...v1)}`)
}

console.log(ok ? '\nALL PASS' : '\nSOME FAILED')
process.exit(ok ? 0 : 1)
