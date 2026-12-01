// Runtime verification of the statistical chart builders in graphRender.ts
// (box / histogram / bar-cat) via buildGraphOption. echarts + the dataset
// store are stubbed so we only exercise the pure option-building logic.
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
  entryPoints: ['src/lib/graphRender.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  plugins: [stubPlugin],
})
const dir = mkdtempSync(join(tmpdir(), 'grs-'))
const file = join(dir, 'graphRender.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { buildGraphOption } = await import(pathToFileURL(file).href)

const ds = {
  id: 'd',
  name: 'Exp',
  columns: [
    { id: 'x', name: 'Group', unit: '', type: 'text', values: ['A', 'A', 'A', 'B', 'B', 'B', 'C', 'C', 'C'] },
    { id: 'y1', name: 'α', unit: '%', type: 'number', values: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
    { id: 'y2', name: 'β', unit: 'mW', type: 'number', values: [9, 8, 7, 6, 5, 4, 3, 2, 1] },
  ],
}

// Dataset with a single numeric column for histogram (needs >=2 finite pts)
const hds = {
  id: 'h',
  name: 'Hist',
  columns: [
    { id: 'v', name: 'V', unit: '', type: 'number', values: [1, 1, 2, 2, 2, 3, 3, 4, 4, 5, 5, 5, 6, 7, 8, 9, 10] },
  ],
}

const baseBox = {
  datasetId: 'd', xCol: 'x', yCols: ['y1'], chartType: 'box',
  title: '', xLabel: '', yLabel: '', legend: true, grid: true, layerVis: {},
}
const baseHist = {
  datasetId: 'h', xCol: '', yCols: ['v'], chartType: 'histogram',
  title: '', xLabel: '', yLabel: '', legend: true, grid: true, layerVis: {},
}
const baseBar = {
  datasetId: 'd', xCol: 'x', yCols: ['y1'], chartType: 'bar-cat',
  title: '', xLabel: '', yLabel: '', legend: true, grid: true, layerVis: {},
}

let ok = true
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`)
  if (!cond) ok = false
}

/* ===== Box plot ===== */
// 1. dispatch → boxplot series
let opt = buildGraphOption(ds, baseBox)
check('box: has boxplot series', opt.series.some((s) => s.type === 'boxplot'), opt.series.map((s) => s.type).join(','))
check('box: xAxis category = groups A,B,C', Array.isArray(opt.xAxis.data) && opt.xAxis.data.join(',') === 'A,B,C', Array.isArray(opt.xAxis.data) ? opt.xAxis.data.join(',') : '')
check('box: 3 box data rows (one per group)', opt.series.find((s) => s.type === 'boxplot').data.length === 3)

// 1b. box data correct for group A = [1,2,3] → min1 q1=1.5 med2 q3=2.5 max3
{
  const bd = opt.series.find((s) => s.type === 'boxplot').data[0]
  check('box: group A five-number', Array.isArray(bd) && bd[0] === 1 && bd[2] === 2 && bd[4] === 3, JSON.stringify(bd))
}

// 1c. showMean (default true) adds diamond scatter series
check('box: mean diamond by default', opt.series.some((s) => s.type === 'scatter' && s.symbol === 'diamond'))

// 1d. showMean=false removes mean series
opt = buildGraphOption(ds, { ...baseBox, stat: { showMean: false } })
check('box: showMean=false → no diamond', !opt.series.some((s) => s.symbol === 'diamond'))

// 1e. outliers: group with an extreme value gets an outlier point
{
  const ods = {
    id: 'o', name: 'O', columns: [
      { id: 'x', name: 'G', unit: '', type: 'text', values: ['A', 'A', 'A', 'A', 'A', 'A'] },
      { id: 'y', name: 'y', unit: '', type: 'number', values: [10, 11, 12, 13, 14, 100] },
    ],
  }
  const o = buildGraphOption(ods, { ...baseBox, datasetId: 'o', xCol: 'x', yCols: ['y'], stat: { outliers: true } })
  check('box: outliers series present', o.series.some((s) => s.name && s.name.includes('outlier')))
}

// 1f. multiple Y columns → multiple boxplot series
opt = buildGraphOption(ds, { ...baseBox, yCols: ['y1', 'y2'] })
check('box: two Y cols → two boxplot series', opt.series.filter((s) => s.type === 'boxplot').length === 2)

/* ===== Histogram ===== */
// 2a. dispatch → bar series (frequency)
opt = buildGraphOption(hds, baseHist)
check('hist: bar series present', opt.series.some((s) => s.type === 'bar'))
check('hist: xAxis value type', opt.xAxis.type === 'value', opt.xAxis.type)

// 2b. bin sum = total finite points (17 here)
{
  const bar = opt.series.find((s) => s.type === 'bar')
  const total = bar.data.reduce((a, d) => a + d[1], 0)
  check('hist: bin counts sum to n=17', total === 17, 'sum=' + total)
  check('hist: subtext shows n=17', /n=17/.test(opt.title.subtext || ''), opt.title.subtext)
}

// 2c. normal overlay (default on, sd>0) adds a line series
check('hist: normal fit line by default', opt.series.some((s) => s.type === 'line' && /Normal/.test(s.name || '')))

// 2d. norm=false removes the line
opt = buildGraphOption(hds, { ...baseHist, stat: { norm: false } })
check('hist: norm=false → no normal line', !opt.series.some((s) => s.type === 'line'))

// 2e. fixed bins respected
{
  const b = buildGraphOption(hds, { ...baseHist, stat: { binMethod: 'fixed', bins: 10 } })
  const bar = b.series.find((s) => s.type === 'bar')
  check('hist: fixed 10 bins → 10 bars', bar.data.length === 10, 'bars=' + bar.data.length)
  const tot = bar.data.reduce((a, d) => a + d[1], 0)
  check('hist: fixed bins sum to 17', tot === 17)
}

// 2f. insufficient data → friendly message, no crash
{
  const bad = { id: 'b', name: 'B', columns: [{ id: 'v', name: 'V', unit: '', type: 'number', values: [1] }] }
  const b = buildGraphOption(bad, { ...baseHist, datasetId: 'b' })
  check('hist: <2 points → message title', typeof (b.title?.text || '') === 'string' && b.title.text.length > 0)
}

/* ===== Categorical bar (mean ± error) ===== */
// 3a. dispatch → bar series with means
opt = buildGraphOption(ds, baseBar)
check('bar-cat: bar series present', opt.series.some((s) => s.type === 'bar'))
check('bar-cat: xAxis categories A,B,C', Array.isArray(opt.xAxis.data) && opt.xAxis.data.join(',') === 'A,B,C')

// 3b. bar values are the per-group means (group A=[1,2,3]→2)
{
  const bar = opt.series.find((s) => s.type === 'bar')
  check('bar-cat: group A mean = 2', approx(bar.data[0], 2), JSON.stringify(bar.data))
  check('bar-cat: group B mean = 5', approx(bar.data[1], 5))
  check('bar-cat: group C mean = 8', approx(bar.data[2], 8))
}

// 3c. error bars (sd default) → custom series via renderErrorItem
check('bar-cat: sd error series present', opt.series.some((s) => s.type === 'custom' && /SD/.test(s.name || '')))
{
  const err = opt.series.find((s) => s.type === 'custom')
  // data rows: [cat, mean, err]
  check('bar-cat: error data has 3 cols', err.data.every((d) => d.length === 3))
  check('bar-cat: error lower bound = mean-sd', approx(err.data[0][1] - err.data[0][2], 2 - Math.sqrt(1))) // sd of [1,2,3]=1
}

// 3d. errorType se
opt = buildGraphOption(ds, { ...baseBar, stat: { errorType: 'se' } })
check('bar-cat: se error series present', opt.series.some((s) => s.type === 'custom' && /SE/.test(s.name || '')))

// 3e. errorType none → no custom error series
opt = buildGraphOption(ds, { ...baseBar, stat: { errorType: 'none' } })
check('bar-cat: none → no error series', !opt.series.some((s) => s.type === 'custom'))

// 3f. multiple Y columns → multiple bar series (+ error each)
opt = buildGraphOption(ds, { ...baseBar, yCols: ['y1', 'y2'] })
check('bar-cat: two Y → two bar series', opt.series.filter((s) => s.type === 'bar').length === 2)
check('bar-cat: two Y → two error series', opt.series.filter((s) => s.type === 'custom').length === 2)

function approx(a, b, eps = 1e-9) { return Math.abs(a - b) <= eps }

console.log(`\n${ok ? 'ALL PASS' : 'SOME FAILED'} (graphRender stat builders)`)
process.exit(ok ? 0 : 1)
