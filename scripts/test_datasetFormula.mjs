// Integration test: derived (formula) columns in the dataset store recompute
// automatically when their dependencies change. zustand + historyStore are
// stubbed with minimal vanilla implementations so we exercise only the store
// logic + the real columnExpr evaluator.
import { build } from 'esbuild'
import { writeFileSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'

const vanillaStore = `
  const createImpl = (fn) => {
    let state
    const listeners = new Set()
    const setState = (partial, replace) => {
      const next = typeof partial === 'function' ? partial(state) : partial
      state = replace ? next : Object.assign({}, state, next)
      listeners.forEach((l) => l())
    }
    const getState = () => state
    const api = { setState, getState, subscribe: (l) => { listeners.add(l); return () => listeners.delete(l) } }
    state = fn(setState, getState, api)
    return api
  }
  export const create = (fn) => createImpl(fn)
`
const stubPlugin = {
  name: 'stub',
  setup(b) {
    b.onResolve({ filter: /^zustand$/ }, (a) => ({ path: a.path, namespace: 'zustand' }))
    b.onResolve({ filter: /historyStore$/ }, (a) => ({ path: a.path, namespace: 'hist' }))
    b.onLoad({ filter: /.*/, namespace: 'zustand' }, () => ({ contents: vanillaStore, loader: 'js' }))
    b.onLoad({ filter: /.*/, namespace: 'hist' }, () => ({ contents: 'export const history = { push() {} }', loader: 'js' }))
  },
}

const out = await build({
  entryPoints: ['src/store/datasetStore.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  plugins: [stubPlugin],
})
const dir = mkdtempSync(join(tmpdir(), 'dsf-'))
const file = join(dir, 'dsf.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { useDatasetStore } = await import(pathToFileURL(file).href)

let pass = 0
let fail = 0
function eq(name, cond) {
  if (cond) pass++
  else {
    fail++
    console.log('FAIL:', name)
  }
}

const api = useDatasetStore.getState()
api.createDataset('d', 'Test')
let st = useDatasetStore.getState()
const cols = st.datasets['d'].columns
const xId = cols[0].id
const yId = cols[1].id

api.setCell('d', xId, 0, 1)
api.setCell('d', xId, 1, 2)
api.setCell('d', xId, 2, 3)
api.setCell('d', yId, 0, 10)
api.setCell('d', yId, 1, 20)
api.setCell('d', yId, 2, 30)

const r = api.addFormulaColumn('d', 'DoubleX', 'X*2')
eq('addFormulaColumn ok', r.ok)
st = useDatasetStore.getState()
const dx = st.datasets['d'].columns.find((c) => c.name === 'DoubleX')
eq('derived values [2,4,6]', JSON.stringify(dx.values.map((v) => Math.round(v))) === JSON.stringify([2, 4, 6]))

// Changing X must auto-recompute the derived column.
api.setCell('d', xId, 0, 5)
st = useDatasetStore.getState()
const dx2 = st.datasets['d'].columns.find((c) => c.name === 'DoubleX')
eq('recompute after dependency edit [10,4,6]', JSON.stringify(dx2.values.map((v) => Math.round(v))) === JSON.stringify([10, 4, 6]))

// Updating the expression itself recomputes.
const r2 = api.setColumnExpr('d', dx2.id, 'X + Y')
eq('setColumnExpr ok', r2.ok)
st = useDatasetStore.getState()
const dx3 = st.datasets['d'].columns.find((c) => c.name === 'DoubleX')
eq('expression updated [15,22,33]', JSON.stringify(dx3.values.map((v) => Math.round(v))) === JSON.stringify([15, 22, 33]))

// Broken expression is rejected without throwing.
const r3 = api.addFormulaColumn('d', 'Bad', 'Z + 1')
eq('invalid expr rejected', r3.ok === false && !!r3.error)

// ---- Bulk add columns ----
st = useDatasetStore.getState()
const colN0 = st.datasets['d'].columns.length
const rowN0 = st.datasets['d'].columns[0].values.length
api.addColumns('d', 4)
st = useDatasetStore.getState()
const dsBulk = st.datasets['d']
eq('addColumns adds 4 columns', dsBulk.columns.length === colN0 + 4)
eq('addColumns keeps row count', dsBulk.columns[0].values.length === rowN0)
eq('added columns are number/NaN', dsBulk.columns.slice(colN0).every((c) => c.type === 'number' && c.values.every((v) => Number.isNaN(v))))
eq('added columns named sequentially', dsBulk.columns[colN0].name === `Col ${colN0 + 1}`)

// ---- Bulk add rows ----
const rowN1 = useDatasetStore.getState().datasets['d'].columns[0].values.length
const colN1 = useDatasetStore.getState().datasets['d'].columns.length
api.addRows('d', 3)
st = useDatasetStore.getState()
const dsRows = st.datasets['d']
eq('addRows adds 3 rows', dsRows.columns[0].values.length === rowN1 + 3)
eq('addRows keeps column count', dsRows.columns.length === colN1)
eq('added rows are NaN for number cols', dsRows.columns.filter((c) => c.type === 'number').every((c) => c.values.slice(rowN1).every((v) => Number.isNaN(v))))

// ---- Single-count defaults (count omitted) ----
const colN2 = useDatasetStore.getState().datasets['d'].columns.length
api.addColumn('d')
api.addColumns('d')
st = useDatasetStore.getState()
eq('addColumns default = 1', st.datasets['d'].columns.length === colN2 + 2)

console.log(`\ndatasetFormula: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
