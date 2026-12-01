// P0-IF/IFS verification: confirms IF / IFERROR / & / TRUE-FALSE already work
// (regression guard) and exercises the NEW IFS / IFNA logical functions.
// Bundles src/lib/columnExpr.ts via esbuild and imports the runtime.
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
const dir = mkdtempSync(join(tmpdir(), 'p0-if-'))
const file = join(dir, 'ce.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { evaluateCellFormula, FORMULA_ERROR } = await import(pathToFileURL(file).href)

let pass = 0, fail = 0
function OK(name, cond, extra) {
  if (cond) { pass++; }
  else { fail++; console.log('  FAIL:', name, extra !== undefined ? '→ got ' + JSON.stringify(extra) : '') }
}
const near = (a, b, e = 1e-9) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= e

// columns: A=[10,-5,0,3], B=[1,2,3,4]
const COLS = [
  { id: 'a', name: 'A', values: [10, -5, 0, 3] },
  { id: 'b', name: 'B', values: [1, 2, 3, 4] },
]
// single-cell helper: evaluate at row r (1-based) by passing per-row value arrays sliced
function cell(expr, aVals = COLS[0].values, bVals = COLS[1].values, row = 1) {
  // Build single-row columns so A1/B1 point at the chosen row.
  const cols = [
    { id: 'a', name: 'A', values: [aVals[row - 1]] },
    { id: 'b', name: 'B', values: [bVals[row - 1]] },
  ]
  return evaluateCellFormula(expr, cols)
}
const val = (r) => cell(...(Array.isArray(r) ? [r[0], r[1]] : []), r?.row ?? 1)
// simpler: directly build a one-row sheet
function run(expr, a = 10, b = 1) {
  return evaluateCellFormula(expr, [
    { id: 'a', name: 'A', values: [a] },
    { id: 'b', name: 'B', values: [b] },
  ])
}

console.log('=== Regression: IF / IFERROR / & / TRUE-FALSE (already present) ===')
// IF
OK('IF true branch', run('=IF(A1>0,"pos","neg")', 10).value === 'pos')
OK('IF false branch', run('=IF(A1>0,"pos","neg")', -5).value === 'neg')
OK('IF avoids div0 (false)', run('=IF(A1>0,1/A1,0)', -5).value === 0)
OK('IF avoids div0 (true)', near(run('=IF(A1>0,1/A1,0)', 10).value, 0.1))
OK('IF missing else → FALSE', run('=IF(A1>0,1/A1)', -5).value === 'FALSE')
// IFERROR
OK('IFERROR catches div0', run('=IFERROR(1/0,"err")').value === 'err')
OK('IFERROR passthrough', near(run('=IFERROR(1/2,"err")').value, 0.5))
OK('IFERROR catches #REF!', run('=IFERROR(#REF!,7)').value === 7)
// & concatenation
OK('& literals', run('="x"&"y"').value === 'xy')
OK('& with cells', run('=A1&"-"&B1', 10, 1).value === '10-1')
OK('& inside IF', run('=IF(A1>0,"A"&"ok","no")', 10).value === 'Aok')
// TRUE / FALSE
OK('TRUE const', run('=TRUE').value === 'TRUE')
OK('FALSE const', run('=FALSE').value === 'FALSE')
OK('IF(TRUE,...)', run('=IF(TRUE,1,2)').value === 1)
OK('AND(TRUE,FALSE)', run('=AND(TRUE,FALSE)').value === 'FALSE')

console.log('=== New: IFS / IFNA ===')
// IFS
OK('IFS first match', run('=IFS(A1>5,"big",A1>0,"pos",TRUE,"other")', 10).value === 'big')
OK('IFS second match', run('=IFS(A1>5,"big",A1>0,"pos",TRUE,"other")', 3).value === 'pos')
OK('IFS default via TRUE', run('=IFS(A1>5,"big",A1>0,"pos",TRUE,"other")', -5).value === 'other')
OK('IFS no match → #N/A', run('=IFS(A1>100,"x")', 10).error === FORMULA_ERROR.NA, run('=IFS(A1>100,"x")', 10))
OK('IFS odd args → #VALUE!', run('=IFS(A1>0,"a",A1<0)').error === FORMULA_ERROR.VALUE, run('=IFS(A1>0,"a",A1<0)'))
// IFNA
OK('IFNA catches #N/A', run('=IFNA(#N/A,"fb")').value === 'fb')
OK('IFNA passthrough number', near(run('=IFNA(1/2,"fb")').value, 0.5))
OK('IFNA does NOT catch #DIV/0!', run('=IFNA(1/0,"fb")').error === FORMULA_ERROR.DIV0, run('=IFNA(1/0,"fb")'))
OK('IFNA does NOT catch #REF!', run('=IFNA(#REF!,"fb")').error === FORMULA_ERROR.REF, run('=IFNA(#REF!,"fb")'))

console.log(`\n=== RESULT: ${pass} passed, ${fail} failed ===`)
process.exit(fail === 0 ? 0 : 1)
