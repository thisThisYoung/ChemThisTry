// P0 A-class runtime verification: align engine with Excel semantics.
//  A1: aggregates (SUM/MIN/MAX/MEAN) ignore empty cells & text
//  A2: empty cells are 0 in arithmetic & comparison (blank = 0)
//  A3: % is a postfix percent operator (50% = 0.5; A1% = A1/100)
// Bundles src/lib/columnExpr.ts via esbuild, then runs with node22.
import { build } from 'esbuild'
import { writeFileSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'

const out = await build({
  entryPoints: ['src/lib/columnExpr.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
})
const dir = mkdtempSync(join(tmpdir(), 'p0a-'))
const file = join(dir, 'ce.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { evaluateCellFormula, evaluateFormula, FORMULA_ERROR } = await import(pathToFileURL(file).href)

let pass = 0, fail = 0
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e
function OK(name, cond, extra) {
  if (cond) pass++
  else { fail++; console.log('FAIL:', name, extra ?? '') }
}

// Mixed column: number, number, blank, number, text.
// NOTE: cell letters map to array position (A=idx0, B=idx1, …), per engine contract.
const cols = [
  { id: 'a', name: 'A', values: [1, 2, undefined, 4, 'hello'] },
  { id: 'b', name: 'B', values: ['a', 'b', 'c'] },
]
// single-row evaluation helper (slice to one value per column at `row`)
const cell = (expr, row = 0) =>
  evaluateCellFormula(expr, cols.map((c) => ({ id: c.id, name: c.name, values: [c.values[row]] })))
const col = (expr) => evaluateFormula(expr, cols)

// ---------- A1: aggregates ignore empty & text ----------
let r = col('SUM(A1:A5)')
OK('A1 SUM ignores text/blank → 7', r.ok && near(r.values[0], 7), r.values?.[0])
r = col('MIN(A1:A5)')
OK('A1 MIN ignores text/blank → 1', r.ok && near(r.values[0], 1), r.values?.[0])
r = col('MAX(A1:A5)')
OK('A1 MAX ignores text/blank → 4', r.ok && near(r.values[0], 4), r.values?.[0])
r = col('MEAN(A1:A5)')
OK('A1 MEAN divides by numeric count → 7/3', r.ok && near(r.values[0], 7 / 3), r.values?.[0])

// all-text column: SUM/MIN → 0 (Excel), MEAN → NaN (no numerics)
r = col('SUM(B1:B3)')
OK('A1 SUM all-text → 0', r.ok && near(r.values[0], 0), r.values?.[0])
r = col('MIN(B1:B3)')
OK('A1 MIN all-text → 0', r.ok && near(r.values[0], 0), r.values?.[0])
r = col('MEAN(B1:B3)')
OK('A1 MEAN all-text → NaN (empty)', r.ok && Number.isNaN(r.values[0]), r.values?.[0])

// ---------- A2: empty cell treated as 0 ----------
OK('A2 blank + 1 → 1', near(cell('=A1+1', 2).value, 1), cell('=A1+1', 2))
OK('A2 blank * 2 → 0', near(cell('=A1*2', 2).value, 0), cell('=A1*2', 2))
OK('A2 blank = 0 → TRUE', cell('=A1=0', 2).value === 'TRUE', cell('=A1=0', 2))
OK('A2 blank > 0 → FALSE', cell('=A1>0', 2).value === 'FALSE', cell('=A1>0', 2))
OK('A2 blank - 0 → 0', near(cell('=A1-0', 2).value, 0), cell('=A1-0', 2))
// sanity: normal numeric still works
OK('A2 normal 1+1 → 2', near(cell('=A1+1', 0).value, 2), cell('=A1+1', 0))
// division by blank → #DIV/0! (0 denominator), text in arithmetic → #VALUE!
let d = cell('=5/A1', 2)
OK('A2 5/blank → #DIV/0!', d.ok === false && d.error === FORMULA_ERROR.DIV0, d)
let t = cell('=A1+1', 4) // A5 = text 'hello'
OK('A2 text+1 → #VALUE!', t.ok === false && t.error === FORMULA_ERROR.VALUE, t)

// ---------- A3: % postfix percent ----------
OK('A3 50% → 0.5', near(cell('=50%').value, 0.5), cell('=50%'))
OK('A3 A1% (A1=1) → 0.01', near(cell('=A1%', 0).value, 0.01), cell('=A1%', 0))
OK('A3 blank% → 0', near(cell('=A1%', 2).value, 0), cell('=A1%', 2))
OK('A3 100%-50% → 0.5', near(cell('=100%-50%').value, 0.5), cell('=100%-50%'))
OK('A3 -50% → -0.5', near(cell('=-50%').value, -0.5), cell('=-50%'))
OK('A3 2^2% → 0.04', near(cell('=2^2%').value, 0.04), cell('=2^2%'))
OK('A3 50%% → 0.005', near(cell('=50%%').value, 0.005), cell('=50%%'))
let p = cell('="abc"%')
OK('A3 text% → #VALUE!', p.ok === false && p.error === FORMULA_ERROR.VALUE, p)

console.log(`\nP0 A-class: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
