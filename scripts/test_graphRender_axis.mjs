// Runtime verification of buildGraphOption's new axis-range / smooth / dual-axis
// behaviour. echarts + the dataset store are stubbed so we only exercise the
// pure option-building logic.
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
const dir = mkdtempSync(join(tmpdir(), 'gr-'))
const file = join(dir, 'graphRender.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { buildGraphOption } = await import(pathToFileURL(file).href)

const ds = {
  id: 'd',
  name: 'Test',
  columns: [
    { id: 'x', name: 'T', unit: 'K', type: 'number', values: [1, 2, 3, 4, 5] },
    { id: 'y1', name: 'α', unit: '%', type: 'number', values: [2, 4, 6, 8, 10] },
    { id: 'y2', name: 'β', unit: 'mW', type: 'number', values: [10, 8, 6, 4, 2] },
  ],
}
const base = {
  datasetId: 'd',
  xCol: 'x',
  yCols: ['y1'],
  chartType: 'line',
  title: '',
  xLabel: '',
  yLabel: '',
  legend: true,
  grid: true,
  layerVis: {},
}

let ok = true
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`)
  if (!cond) ok = false
}

// 1. axis range (x and y, both min and max)
const X = (o) => (Array.isArray(o.xAxis) ? o.xAxis[0] : o.xAxis)
const Y = (o) => (Array.isArray(o.yAxis) ? o.yAxis[0] : o.yAxis)
let opt = buildGraphOption(ds, { ...base, xMin: 0, xMax: 10, yMin: -1, yMax: 12 })
check('xAxis.min/max', X(opt).min === 0 && X(opt).max === 10, JSON.stringify([X(opt).min, X(opt).max]))
check('yAxis.min/max', Y(opt).min === -1 && Y(opt).max === 12, JSON.stringify([Y(opt).min, Y(opt).max]))

// 1b. empty range → no min/max key (auto)
opt = buildGraphOption(ds, { ...base })
check('empty range → no min/max', !('min' in X(opt)) && !('min' in Y(opt)))

// 2. smooth flag
opt = buildGraphOption(ds, { ...base, seriesStyles: { y1: { smooth: true } } })
check('smooth true', opt.series[0].smooth === true)
opt = buildGraphOption(ds, { ...base, seriesStyles: { y1: {} } })
check('smooth false default', opt.series[0].smooth === false)

// 3. dual axis
opt = buildGraphOption(ds, { ...base, yCols: ['y1', 'y2'], yAxisSide: { y1: 'left', y2: 'right' } })
check('dual axis is array of 2', Array.isArray(opt.yAxis) && opt.yAxis.length === 2)
check('second axis is right', Array.isArray(opt.yAxis) && opt.yAxis[1].position === 'right')
check('series axis indices', opt.series[0].yAxisIndex === 0 && opt.series[1].yAxisIndex === 1)
check('right axis name uses column', Array.isArray(opt.yAxis) && opt.yAxis[1].name === 'β (mW)', Array.isArray(opt.yAxis) ? opt.yAxis[1].name : '')

// 3b. dual axis + range applied to both axes
opt = buildGraphOption(ds, { ...base, yCols: ['y1', 'y2'], yAxisSide: { y1: 'left', y2: 'right' }, yMin: 0, yMax: 20 })
check('range applied to both dual axes', Array.isArray(opt.yAxis) && opt.yAxis[0].min === 0 && opt.yAxis[1].max === 20)

// 4. per-series chart type override (falls back to global when unset)
// 4a. global line; one series overridden to bar
opt = buildGraphOption(ds, { ...base, yCols: ['y1', 'y2'], seriesStyles: { y1: { chartType: 'bar' } } })
check('override y1 → bar', opt.series[0].type === 'bar', opt.series[0].type)
check('y2 falls back to global line', opt.series[1].type === 'line', opt.series[1].type)

// 4b. override to area → line type + areaStyle
opt = buildGraphOption(ds, { ...base, yCols: ['y1'], seriesStyles: { y1: { chartType: 'area' } } })
check('override → area is line+areaStyle', opt.series[0].type === 'line' && !!opt.series[0].areaStyle)

// 4c. override to step → line type + step:middle
opt = buildGraphOption(ds, { ...base, yCols: ['y1'], seriesStyles: { y1: { chartType: 'step' } } })
check('override → step is line+step', opt.series[0].type === 'line' && opt.series[0].step === 'middle')

// 4d. override to scatter → scatter type
opt = buildGraphOption(ds, { ...base, yCols: ['y1'], seriesStyles: { y1: { chartType: 'scatter' } } })
check('override → scatter type', opt.series[0].type === 'scatter')

// 4e. global bar; one series overridden to line (mixed graph)
opt = buildGraphOption(ds, { ...base, chartType: 'bar', yCols: ['y1', 'y2'], seriesStyles: { y2: { chartType: 'line' } } })
check('global bar, y2 → line', opt.series[0].type === 'bar' && opt.series[1].type === 'line')

// 4f. stacked-bar override carries stack:'total'
opt = buildGraphOption(ds, { ...base, yCols: ['y1'], seriesStyles: { y1: { chartType: 'stacked-bar' } } })
check('stacked-bar override → stack total', opt.series[0].type === 'bar' && opt.series[0].stack === 'total')

// 4g. invalid/whole-graph override ignored → falls back to global
opt = buildGraphOption(ds, { ...base, yCols: ['y1'], seriesStyles: { y1: { chartType: 'pie' } } })
check('invalid override ignored → global line', opt.series[0].type === 'line')

// 5. title OFF by default
// 5a. empty title, no showTitle → no title drawn (used to fall back to dataset name)
opt = buildGraphOption(ds, { ...base, yCols: ['y1'] })
check('default: no title (was dataset name)', (opt.title?.text ?? '') === '')

// 5b. legacy graph with a custom title but no showTitle → title preserved
opt = buildGraphOption(ds, { ...base, yCols: ['y1'], title: 'My Plot' })
check('legacy custom title preserved', opt.title?.text === 'My Plot')

// 5c. explicit showTitle:false suppresses even a non-empty title
opt = buildGraphOption(ds, { ...base, yCols: ['y1'], title: 'My Plot', showTitle: false })
check('showTitle false → no title', (opt.title?.text ?? '') === '')

// 5d. explicit showTitle:true with empty title → falls back to dataset name
opt = buildGraphOption(ds, { ...base, yCols: ['y1'], showTitle: true })
check('showTitle true + empty → dataset name', opt.title?.text === 'Test')

// 6. custom tick anchor (anchor + step) — range preserved, ticks at anchor grid
opt = buildGraphOption(ds, { ...base, xMin: 0, xMax: 6, xTickAnchor: 1, xTickStep: 2 })
check('custom tick: x range preserved [0,6]', X(opt).min === 0 && X(opt).max === 6, JSON.stringify([X(opt).min, X(opt).max]))
check('custom tick: native x labels hidden', X(opt).axisLabel.show === false)
const xTexts = (opt.graphic || []).filter(g => g.type === 'text').map(g => g.style.text)
check('custom tick: labels 1,3,5 present', ['1', '3', '5'].every(t => xTexts.includes(t)), xTexts.join(','))
check('custom tick: no 0/2/4/6 labels', !['0', '2', '4', '6'].some(t => xTexts.includes(t)), xTexts.join(','))

// 6b. anchor without step → falls back to normal ticks (no custom grid)
opt = buildGraphOption(ds, { ...base, xMin: 0, xMax: 6, xTickAnchor: 1 })
check('anchor w/o step → native labels shown', X(opt).axisLabel.show !== false)

// 6c. y custom ticks mirror behaviour
opt = buildGraphOption(ds, { ...base, yMin: 0, yMax: 6, yTickAnchor: 1, yTickStep: 2 })
check('custom tick: y range preserved [0,6]', Y(opt).min === 0 && Y(opt).max === 6)
const yTexts = (opt.graphic || []).filter(g => g.type === 'text').map(g => g.style.text)
check('custom tick: y labels 1,3,5 present', ['1', '3', '5'].every(t => yTexts.includes(t)), yTexts.join(','))

// 7. break + anchor+step: the break must NOT discard the anchor/step tick grid.
//    Data: x in [0,10], break (3,5). anchor=1 step=2 → real ticks 1,3,5,7,9;
//    the gap [3,5] is collapsed, so visible anchor ticks are 1,7,9 (3 and 5 are
//    the break boundaries, labelled by the // markers instead).
opt = buildGraphOption(ds, { ...base, xMin: 0, xMax: 10, xBreak: { from: 3, to: 5 }, xTickAnchor: 1, xTickStep: 2 })
// native ticks/labels must be hidden (we redraw the folded anchor grid by hand)
check('break+anchor: native x labels hidden', X(opt).axisLabel.show === false)
check('break+anchor: native x ticks hidden', X(opt).axisTick.show === false)
// folded axis extents must equal the folded user range (min respected, max folded)
check('break+anchor: x range folded from [0,10]', X(opt).min === 0 && Number.isFinite(X(opt).max) && X(opt).max < 10, JSON.stringify([X(opt).min, X(opt).max]))
// the visible anchor ticks (1,7,9) must appear in the graphic overlays
const bxTexts = (opt.graphic || []).filter(g => g.type === 'text').map(g => g.style.text)
check('break+anchor: folded anchor ticks 1,7,9 present', ['1', '7', '9'].every(t => bxTexts.includes(t)), bxTexts.join(','))
// a gap-internal tick (e.g. 4) must NOT be drawn as an anchor tick (only 3/5 as boundaries)
check('break+anchor: no gap-internal tick 4', !bxTexts.includes('4'))

// 7b. break WITHOUT anchor+step → falls back to native (auto) ticks, labels shown
opt = buildGraphOption(ds, { ...base, xMin: 0, xMax: 10, xBreak: { from: 3, to: 5 } })
check('break w/o anchor: native x labels shown', X(opt).axisLabel.show !== false)

// 7c. y break + anchor+step mirror behaviour
opt = buildGraphOption(ds, { ...base, yMin: 0, yMax: 10, yBreak: { from: 3, to: 5 }, yTickAnchor: 1, yTickStep: 2 })
check('break+anchor: native y labels hidden', Y(opt).axisLabel.show === false)
check('break+anchor: native y ticks hidden', Y(opt).axisTick.show === false)
const byTexts = (opt.graphic || []).filter(g => g.type === 'text').map(g => g.style.text)
check('break+anchor: folded y anchor ticks 1,7,9 present', ['1', '7', '9'].every(t => byTexts.includes(t)), byTexts.join(','))

console.log(ok ? '\nALL GRAPHRENDER CHECKS PASSED' : '\nSOME CHECKS FAILED')
process.exit(ok ? 0 : 1)
