// P0-950 runtime verification: comparison operators, booleans, logic, IF/IFERROR,
// text concatenation & string literals. Bundles src/lib/columnExpr.ts via esbuild.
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
const dir = mkdtempSync(join(tmpdir(), 'p0-'))
const file = join(dir, 'ce.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { evaluateCellFormula, evaluateFormula, FORMULA_ERROR } = await import(pathToFileURL(file).href)

let pass = 0, fail = 0
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e
function OK(name, cond, extra) {
  if (cond) pass++
  else { fail++; console.log('FAIL:', name, extra ?? '') }
}
// cell columns: A=[5,0,12], B=[3,10,8], C text
const cols = [
  { id: 'a', name: 'A', values: [5, 0, 12] },
  { id: 'b', name: 'B', values: [3, 10, 8] },
  { id: 'c', name: 'C', values: ['x', 'y', 'z'] },
]
const cell = (expr, row = 0) => evaluateCellFormula(expr, cols.map(c => ({ id: c.id, name: c.name, values: [c.values[row]] })))
const val = (r) => r.ok ? r.value : (r.ok = false, r.error)

// 1. comparison operators (cell-mode booleans render as Excel-style 'TRUE'/'FALSE')
OK('A1>0 true', cell('=A1>0').value === 'TRUE', cell('=A1>0'))
OK('A1>=B1 row0 (5>=3)', cell('=A1>=B1').value === 'TRUE')
OK('A1<B1 row1 (0<10)', cell('=A1<B1', 1).value === 'TRUE')
OK('A1<>B1', cell('=A1<>B1').value === 'TRUE')
OK('A1=B1 row0 false', cell('=A1=B1').value === 'FALSE')
OK('A1<=B1 row2 (12<=8) false', cell('=A1<=B1', 2).value === 'FALSE')

// 2. IF (lazy — no div by zero)
OK('IF(A1>0,1/A1,0) row0=0.2', near(cell('=IF(A1>0,1/A1,0)').value, 0.2))
OK('IF(A1>0,1/A1,0) row1=0 (A1=0)', cell('=IF(A1>0,1/A1,0)', 1).value === 0)
OK('IF text branch', cell('=IF(A1>B1,"big","small")').value === 'big')
OK('IF default false=FALSE', cell('=IF(FALSE,1)').value === 'FALSE')

// 3. IFERROR
OK('IFERROR(1/0,0)=0', cell('=IFERROR(1/0,0)').value === 0)
OK('IFERROR passthrough', near(cell('=IFERROR(1/2,0)').value, 0.5))
OK('IFERROR(#REF!,42)', cell('=IFERROR(A1/0,42)', 1).value === 42)

// 4. AND / OR / NOT
OK('AND(A1>0,B1<10)', cell('=AND(A1>0,B1<10)').value === 'TRUE')
OK('AND false', cell('=AND(A1>0,B1<10)', 1).value === 'FALSE')
OK('OR both-false → FALSE', cell('=OR(A1>0,B1<10)', 1).value === 'FALSE')
OK('OR one-true → TRUE', cell('=OR(A1>0,B1>0)', 1).value === 'TRUE')
OK('NOT', cell('=NOT(A1>0)', 1).value === 'TRUE')
OK('TRUE constant', cell('=TRUE').value === 'TRUE')
OK('FALSE constant', cell('=FALSE').value === 'FALSE')

// 5. text concat & string literal
OK('"A"&B1', cell('="A"&B1').value === 'A3')
OK('concat cells', cell('=C1&A1', 0).value === 'x5')
OK('mixed concat num', cell('=A1&"-"&B1').value === '5-3')

// 6. column-mode comparison produces boolean-derived series (coerced to 0/1)
const colR = evaluateFormula('A>B', [{ name: 'A', values: [5, 0, 12] }, { name: 'B', values: [3, 10, 8] }])
OK('col A>B → [1,0,1]', colR.ok && JSON.stringify(colR.values) === JSON.stringify([1, 0, 1]), colR.values)

// 7. IF in column mode
const colIf = evaluateFormula('IF(A>B,A,B)', [{ name: 'A', values: [5, 0, 12] }, { name: 'B', values: [3, 10, 8] }])
OK('col IF(A>B,A,B) → [5,10,12]', colIf.ok && JSON.stringify(colIf.values) === JSON.stringify([5, 10, 12]), colIf.values)

console.log(`\nP0-950: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
