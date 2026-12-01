// P0-stats runtime verification: scientific / statistical aggregations —
// CORREL, SLOPE, INTERCEPT, LINEST, SUMPRODUCT, LARGE, SMALL, RANK, PERCENTILE,
// QUARTILE, MODE, VAR, VARP, STDEVP, GEOMEAN. Bundles src/lib/columnExpr.ts.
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
const dir = mkdtempSync(join(tmpdir(), 'p0-stats-'))
const file = join(dir, 'ce.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { evaluateCellFormula } = await import(pathToFileURL(file).href)

let pass = 0, fail = 0
function OK(name, cond, extra) {
  if (cond) pass++
  else { fail++; console.log('FAIL:', name, extra ?? '') }
}
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e

// Regression dataset (5 rows):
//   A=[1,2,3,4,5]  x            B=[2,4,6,8,10]  y=2x     C=[10,8,6,4,2] y=-2x+12
//   D=[5,1,3,3,9]  stats col    E=[2,0,4,0,0]   has zeros (GEOMEAN #NUM! test)
const cols = [
  { id: 'a', name: 'A', values: [1, 2, 3, 4, 5] },
  { id: 'b', name: 'B', values: [2, 4, 6, 8, 10] },
  { id: 'c', name: 'C', values: [10, 8, 6, 4, 2] },
  { id: 'd', name: 'D', values: [5, 1, 3, 3, 9] },
  { id: 'e', name: 'E', values: [2, 0, 4, 0, 0] },
]
const v = (expr) => { const r = evaluateCellFormula(expr, cols); return r.ok ? r.value : r.error }

// ── Linear regression / correlation ──
OK('CORREL(A,B) perfect pos → 1', near(v('=CORREL(A:A, B:B)'), 1))
OK('CORREL(A,C) perfect neg → -1', near(v('=CORREL(A:A, C:C)'), -1))
OK('SLOPE(B vs A) → 2', near(v('=SLOPE(B:B, A:A)'), 2))
OK('SLOPE(C vs A) → -2', near(v('=SLOPE(C:C, A:A)'), -2))
OK('INTERCEPT(B vs A) → 0', near(v('=INTERCEPT(B:B, A:A)'), 0))
OK('INTERCEPT(C vs A) → 12', near(v('=INTERCEPT(C:C, A:A)'), 12))
// LINEST returns [slope, intercept] array → wrap with INDEX; direct cell → #VALUE!
OK('LINEST direct cell → #VALUE!', v('=LINEST(B:B, A:A)') === '#VALUE!')
OK('INDEX(LINEST(B,A),1) slope → 2', near(v('=INDEX(LINEST(B:B, A:A), 1)'), 2))
OK('INDEX(LINEST(B,A),2) intercept → 0', near(v('=INDEX(LINEST(B:B, A:A), 2)'), 0))
OK('CORREL single pair → #DIV/0!', v('=CORREL(A1:A1, B1:B1)') === '#DIV/0!')

// ── SUMPRODUCT ──
OK('SUMPRODUCT(A,B) → 110', near(v('=SUMPRODUCT(A:A, B:B)'), 110))
// A*B*D elementwise: 1*2*5+2*4*1+3*6*3+4*8*3+5*10*9 = 10+8+54+96+450 = 618
OK('SUMPRODUCT(A,B,D) elementwise → 618', near(v('=SUMPRODUCT(A:A, B:B, D:D)'), 618))
OK('SUMPRODUCT dim mismatch → #VALUE!', v('=SUMPRODUCT(A1:A3, B1:B2)') === '#VALUE!')

// ── LARGE / SMALL (D sorted: 1,3,3,5,9) ──
OK('LARGE(D,1) → 9', v('=LARGE(D:D, 1)') === 9)
OK('LARGE(D,3) → 3', v('=LARGE(D:D, 3)') === 3)
OK('LARGE(D,5) → 1', v('=LARGE(D:D, 5)') === 1)
OK('SMALL(D,1) → 1', v('=SMALL(D:D, 1)') === 1)
OK('SMALL(D,3) → 3', v('=SMALL(D:D, 3)') === 3)
OK('SMALL(D,5) → 9', v('=SMALL(D:D, 5)') === 9)
OK('LARGE k>count → #NUM!', v('=LARGE(D:D, 9)') === '#NUM!')
OK('LARGE missing arg → #VALUE!', v('=LARGE(D:D)') === '#VALUE!')

// ── RANK (D ascending: values >3 are 5,9 → rank3; <3 is 1 → rank2) ──
OK('RANK(3,D) desc → 3', v('=RANK(3, D:D)') === 3)
OK('RANK(3,D,1) asc → 2', v('=RANK(3, D:D, 1)') === 2)
OK('RANK(5,D) desc → 2', v('=RANK(5, D:D)') === 2)
OK('RANK(100,D) not present → #N/A', v('=RANK(100, D:D)') === '#N/A')

// ── PERCENTILE / QUARTILE (D sorted 1,3,3,5,9) ──
OK('PERCENTILE(D,0.5) median → 3', v('=PERCENTILE(D:D, 0.5)') === 3)
OK('PERCENTILE(D,0) → 1', v('=PERCENTILE(D:D, 0)') === 1)
OK('PERCENTILE(D,1) → 9', v('=PERCENTILE(D:D, 1)') === 9)
OK('PERCENTILE(D,0.25) → 3', v('=PERCENTILE(D:D, 0.25)') === 3)
OK('PERCENTILE k>1 → #NUM!', v('=PERCENTILE(D:D, 2)') === '#NUM!')
OK('QUARTILE(D,2) → 3', v('=QUARTILE(D:D, 2)') === 3)
OK('QUARTILE(D,0) → 1', v('=QUARTILE(D:D, 0)') === 1)
OK('QUARTILE(D,4) → 9', v('=QUARTILE(D:D, 4)') === 9)
OK('QUARTILE q>4 → #NUM!', v('=QUARTILE(D:D, 5)') === '#NUM!')

// ── MODE ──
OK('MODE(D) → 3', v('=MODE(D:D)') === 3)
OK('MODE(A) no repeat → #N/A', v('=MODE(A:A)') === '#N/A')

// ── Variance / deviation ──
// D=[5,1,3,3,9]: mean 4.2, Σdev²=36.8 → sample 9.2, pop 7.36, pop-std √7.36≈2.71293
OK('VAR(D) sample → 9.2', near(v('=VAR(D:D)'), 9.2))
OK('VARP(D) population → 7.36', near(v('=VARP(D:D)'), 7.36))
OK('STDEVP(D) → 2.7129322', near(v('=STDEVP(D:D)'), Math.sqrt(7.36), 1e-6))

// ── Geometric mean ──
// D product 5·1·3·3·9=405 → 405^(1/5)≈3.32322
OK('GEOMEAN(D) → 3.32322', near(v('=GEOMEAN(D:D)'), Math.pow(405, 0.2), 1e-5))
OK('GEOMEAN with zero → #NUM!', v('=GEOMEAN(E:E)') === '#NUM!')

console.log(`\nScientific stats: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
