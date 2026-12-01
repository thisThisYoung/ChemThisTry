// Runtime verification of the fit-overlay z-order logic in buildGraphOption.
// Bundles src/lib/graphRender.ts with esbuild, stubbing echarts + the dataset store.
import { build } from 'esbuild'
import { fileURLToPath } from 'url'
import path from 'path'
import fs from 'fs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'scripts', '.tmp_graphRender_fit.mjs')

await build({
  entryPoints: [path.join(root, 'src/lib/graphRender.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'silent',
  plugins: [{
    name: 'stub',
    setup(b) {
      b.onResolve({ filter: /^echarts$|^echarts-gl$/ }, () => ({ path: 'echarts', namespace: 'stub-echarts' }))
      b.onLoad({ filter: /.*/, namespace: 'stub-echarts' }, () => ({ contents: 'export const init=()=>{}; export default { init(){} };', loader: 'js' }))
      b.onResolve({ filter: /datasetStore$/ }, () => ({ path: 'ds', namespace: 'stub-ds' }))
      b.onLoad({ filter: /.*/, namespace: 'stub-ds' }, () => ({ contents: 'export const useDatasetStore={getState:()=>({getDataset:()=>null})};', loader: 'js' }))
    },
  }],
})

const { buildGraphOption } = await import('file://' + out)

const dataset = {
  id: 'd1', name: 'Demo',
  columns: [
    { id: 'x', name: 'X', type: 'number', unit: '', values: [1, 2, 3, 4, 5] },
    { id: 'a', name: 'A', type: 'number', unit: '', values: [2, 4, 6, 8, 10] },
    { id: 'b', name: 'B', type: 'number', unit: '', values: [1, 3, 5, 7, 9] },
  ],
}
const fit = { name: 'fit', model: 'nonlinear', equation: 'y=x', x: [1, 5], y: [2, 10], r2: 0.99, n: 2, params: {}, errors: {} }

const base = {
  datasetId: 'd1', xCol: 'x', yCols: ['a', 'b'], chartType: 'line',
  title: '', xLabel: '', yLabel: '', legend: true, grid: true,
  layerVis: {}, xLog: false, yLog: false,
  fitOverlay: fit,
}

function names(opt) { return opt.series.map((s) => s.name) }
function zs(opt) { return opt.series.map((s) => s.z) }

let pass = 0, fail = 0
const check = (name, ok, extra = '') => {
  if (ok) { pass++; console.log(`PASS ${name} ${extra}`) }
  else { fail++; console.log(`FAIL ${name} ${extra}`) }
}

// fitOrder = 2 (default, top): series [A,B] then fit
let opt = buildGraphOption(dataset, { ...base, fitOrder: 2 })
check('fitOrder=2 order', JSON.stringify(names(opt)) === JSON.stringify(['A', 'B', 'fit']), JSON.stringify(names(opt)))
check('fitOrder=2 z', JSON.stringify(zs(opt)) === JSON.stringify([0, 1, 2]), JSON.stringify(zs(opt)))

// fitOrder = 0 (bottom): fit first, below both series.
// Series keep their yCols-index z (A=0, B=1); fit z = count below it = 0,
// tying A → array order puts fit below A. Draw stack (later=top): fit, A, B. ✓
opt = buildGraphOption(dataset, { ...base, fitOrder: 0 })
check('fitOrder=0 order', JSON.stringify(names(opt)) === JSON.stringify(['fit', 'A', 'B']), JSON.stringify(names(opt)))
check('fitOrder=0 z', JSON.stringify(zs(opt)) === JSON.stringify([0, 0, 1]), JSON.stringify(zs(opt)))

// fitOrder = 1 (between): A below, B above. fit z=1 ties B z=1 → fit below B.
opt = buildGraphOption(dataset, { ...base, fitOrder: 1 })
check('fitOrder=1 order', JSON.stringify(names(opt)) === JSON.stringify(['A', 'fit', 'B']), JSON.stringify(names(opt)))
check('fitOrder=1 z', JSON.stringify(zs(opt)) === JSON.stringify([0, 1, 1]), JSON.stringify(zs(opt)))

// undefined fitOrder → defaults to yCols.length (top)
opt = buildGraphOption(dataset, { ...base, fitOrder: undefined })
check('fitOrder=undefined → top', JSON.stringify(names(opt)) === JSON.stringify(['A', 'B', 'fit']), JSON.stringify(names(opt)))

// out-of-range fitOrder clamped
opt = buildGraphOption(dataset, { ...base, fitOrder: 99 })
check('fitOrder=99 clamp → top', JSON.stringify(names(opt)) === JSON.stringify(['A', 'B', 'fit']), JSON.stringify(names(opt)))
opt = buildGraphOption(dataset, { ...base, fitOrder: -5 })
check('fitOrder=-5 clamp → bottom', JSON.stringify(names(opt)) === JSON.stringify(['fit', 'A', 'B']), JSON.stringify(names(opt)))

// No fitOverlay → just the two series
opt = buildGraphOption(dataset, { ...base, fitOverlay: null })
check('no fit → 2 series', opt.series.length === 2, `len=${opt.series.length}`)

fs.rmSync(out, { force: true })
console.log(`\n=== ${pass}/${pass + fail} checks passed ===`)
process.exit(fail ? 1 : 0)
