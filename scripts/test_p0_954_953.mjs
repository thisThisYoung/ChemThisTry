// P0-954 + P0-953 runtime verification: text functions & conditional aggregations.
// Bundles src/lib/columnExpr.ts via esbuild.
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

// Plain columns for column-mode tests
const cell = (expr) =>
  evaluateCellFormula(expr, [
    { id: 'a', name: 'A', values: [1, 2, 'x', 4, undefined] },
    { id: 'b', name: 'B', values: [10, 20, 30, 40, 50] },
    { id: 'c', name: 'C', values: ['carbon', 'O2', 'water', 'H2', 'salt'] },
  ])

// ── #954 text functions ──
OK('"A"&B1', cell('="A"&B1').value === 'A10')
OK('LEFT("hello",2)', cell('=LEFT("hello",2)').value === 'he')
OK('RIGHT("hello",2)', cell('=RIGHT("hello",2)').value === 'lo')
OK('MID("hello",2,3)', cell('=MID("hello",2,3)').value === 'ell')
OK('LEFT default 1', cell('=LEFT("hello")').value === 'h')
OK('LEN("hello")', cell('=LEN("hello")').value === 5)
OK('TRIM', cell('=TRIM("  a   b  ")').value === 'a b')
OK('UPPER', cell('=UPPER("abc")').value === 'ABC')
OK('LOWER', cell('=LOWER("ABC")').value === 'abc')
OK('VALUE("123")', cell('=VALUE("123")').value === 123)
OK('VALUE bad → #VALUE!', cell('=VALUE("abc")').ok === false && cell('=VALUE("abc")').error === FORMULA_ERROR.VALUE)
OK('TEXT 0.00', cell('=TEXT(3.14159,"0.00")').value === '3.14')
OK('TEXT thousands', cell('=TEXT(1234.5,"#,##0.0")').value === '1,234.5')
OK('TEXT percent', cell('=TEXT(0.25,"0.00%")').value === '25.00%')
OK('LEFT(C1,3)', cell('=LEFT(C1,3)').value === 'car')
OK('CONCAT', cell('=CONCAT("x",1,"y")').value === 'x1y')

// ── #953 conditional aggregations ──
OK('COUNT(A1:A5)=3', cell('=COUNT(A1:A5)').value === 3)
OK('COUNTA(A1:A5)=4', cell('=COUNTA(A1:A5)').value === 4)
OK('COUNTIF >0 =3', cell('=COUNTIF(A1:A5,">0")').value === 3)
OK('COUNTIF "x" =1', cell('=COUNTIF(A1:A5,"x")').value === 1)
OK('COUNTIF <>x =4', cell('=COUNTIF(A1:A5,"<>x")').value === 4)
OK('SUMIF >0 → 70', near(cell('=SUMIF(A1:A5,">0",B1:B5)').value, 70))
OK('AVERAGEIF >0 → 23.333', near(cell('=AVERAGEIF(A1:A5,">0",B1:B5)').value, 70 / 3))
OK('AVERAGEIF no-match → #DIV/0!', cell('=AVERAGEIF(A1:A5,"z",B1:B5)').ok === false)

// column-mode aggregations
const colRes = evaluateFormula('SUMIF(A,">0",B)', [
  { name: 'A', values: [1, 2, -3, 4] },
  { name: 'B', values: [10, 20, 30, 40] },
])
OK('col SUMIF → [70,70,70,70]', colRes.ok && JSON.stringify(colRes.values) === JSON.stringify([70, 70, 70, 70]), colRes.values)

console.log(`\nP0-954/953: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
