// P0-lookup runtime verification: MATCH / INDEX / VLOOKUP / HLOOKUP / XLOOKUP /
// CHOOSE (lookup & reference family) and SUMIFS / COUNTIFS / AVERAGEIFS / MAXIFS /
// MINIFS (multi-criteria aggregations), plus COUNTIF/SUMIF wildcard (* ?) support.
// Bundles src/lib/columnExpr.ts via esbuild and exercises evaluateCellFormula.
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
const dir = mkdtempSync(join(tmpdir(), 'p0-lookup-'))
const file = join(dir, 'ce.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { evaluateCellFormula } = await import(pathToFileURL(file).href)

let pass = 0, fail = 0
function OK(name, cond, extra) {
  if (cond) pass++
  else { fail++; console.log('FAIL:', name, extra ?? '') }
}
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e

// Dataset (5 rows). A,B,C = data + criteria; D,E,F = vertical lookup table;
// G,H = ascending numeric table for approximate VLOOKUP.
//   A        B    C     D       E   F         G   H
// 1 x       10   100   x       1   apple     1   10
// 2 y        5   200   y       2   banana    3   30
// 3 x        8   300   z       3   cherry    5   50
// 4 z        3   400   ""      ""  ""        7   70
// 5 x       12   500   ""      ""  ""        9   90
const cols = [
  { id: 'a', name: 'A', values: ['x', 'y', 'x', 'z', 'x'] },
  { id: 'b', name: 'B', values: [10, 5, 8, 3, 12] },
  { id: 'c', name: 'C', values: [100, 200, 300, 400, 500] },
  { id: 'd', name: 'D', values: ['x', 'y', 'z', '', ''] },
  { id: 'e', name: 'E', values: [1, 2, 3, '', ''] },
  { id: 'f', name: 'F', values: ['apple', 'banana', 'cherry', '', ''] },
  { id: 'g', name: 'G', values: [1, 3, 5, 7, 9] },
  { id: 'h', name: 'H', values: [10, 30, 50, 70, 90] },
  // I1:K2 = horizontal lookup table: first row = keys, second row = values
  { id: 'i', name: 'I', values: ['x', 10, '', '', ''] },
  { id: 'j', name: 'J', values: ['y', 20, '', '', ''] },
  { id: 'k', name: 'K', values: ['z', 30, '', '', ''] },
]
const v = (expr) => { const r = evaluateCellFormula(expr, cols); return r.ok ? r.value : r.error }

// ── MATCH ──
OK('MATCH exact "x" in A:A → 1', v('=MATCH("x", A:A, 0)') === 1)
OK('MATCH exact "x" in A1:A5 → 1', v('=MATCH("x", A1:A5, 0)') === 1)
OK('MATCH exact "z" in A:A → 4', v('=MATCH("z", A:A, 0)') === 4)
OK('MATCH exact missing → #N/A', v('=MATCH("q", A:A, 0)') === '#N/A')
OK('MATCH type1 (≤) 4 in G:G → 2 (value 3)', v('=MATCH(4, G:G, 1)') === 2)
OK('MATCH type-1 (≥) 4 in G:G → 3 (value 5)', v('=MATCH(4, G:G, -1)') === 3)
OK('MATCH type1 max 100 in G:G → 5', v('=MATCH(100, G:G, 1)') === 5)
OK('MATCH type1 below-range → #N/A', v('=MATCH(0, G:G, 1)') === '#N/A')

// ── INDEX ──
OK('INDEX A1:A3 row2 → "y"', v('=INDEX(A1:A3, 2)') === 'y')
OK('INDEX A1:C2 (2,3) → 200 (C2)', v('=INDEX(A1:C2, 2, 3)') === 200)
OK('INDEX A1:C2 (1,1) → "x" (A1)', v('=INDEX(A1:C2, 1, 1)') === 'x')
OK('INDEX whole column via SUM → 15', near(v('=SUM(INDEX(A1:B2, 0, 2))'), 15))
OK('INDEX A:A row3 → "x"', v('=INDEX(A:A, 3)') === 'x')
OK('INDEX out-of-range → #REF!', v('=INDEX(A1:B2, 9, 1)') === '#REF!')

// ── VLOOKUP ──
OK('VLOOKUP "y" D1:F3 col3 exact → "banana"', v('=VLOOKUP("y", D1:F3, 3, FALSE)') === 'banana')
OK('VLOOKUP "y" D:F (whole col) col3 exact → "banana"', v('=VLOOKUP("y", D:F, 3, FALSE)') === 'banana')
OK('VLOOKUP "y" D1:F3 col2 exact → 2', v('=VLOOKUP("y", D1:F3, 2, FALSE)') === 2)
OK('VLOOKUP "z" D1:F3 col3 exact → "cherry"', v('=VLOOKUP("z", D1:F3, 3, FALSE)') === 'cherry')
OK('VLOOKUP missing exact → #N/A', v('=VLOOKUP("w", D1:F3, 3, FALSE)') === '#N/A')
OK('VLOOKUP approx 4 in G:H → 30', near(v('=VLOOKUP(4, G1:H5, 2, TRUE)'), 30))
OK('VLOOKUP approx 5 in G:H → 50', near(v('=VLOOKUP(5, G1:H5, 2, TRUE)'), 50))
OK('VLOOKUP approx 100 in G:H → 90', near(v('=VLOOKUP(100, G1:H5, 2, TRUE)'), 90))
OK('VLOOKUP approx below-range → #N/A', v('=VLOOKUP(0, G1:H5, 2, TRUE)') === '#N/A')
OK('VLOOKUP exact on approx-mode misses → #N/A', v('=VLOOKUP(4, G1:H5, 2, FALSE)') === '#N/A')
OK('VLOOKUP col out of range → #REF!', v('=VLOOKUP("y", D1:F3, 9, FALSE)') === '#REF!')

// ── HLOOKUP ──  (I1:K2 = first row keys [x,y,z], second row [10,20,30])
OK('HLOOKUP "y" I1:K2 row2 exact → 20', v('=HLOOKUP("y", I1:K2, 2, FALSE)') === 20)
OK('HLOOKUP "z" I1:K2 row2 exact → 30', v('=HLOOKUP("z", I1:K2, 2, FALSE)') === 30)
OK('HLOOKUP missing exact → #N/A', v('=HLOOKUP("w", I1:K2, 2, FALSE)') === '#N/A')

// ── XLOOKUP ──
OK('XLOOKUP "z" D:F exact → "cherry"', v('=XLOOKUP("z", D1:D3, F1:F3)') === 'cherry')
OK('XLOOKUP "x" D:F exact → "apple"', v('=XLOOKUP("x", D1:D3, F1:F3)') === 'apple')
OK('XLOOKUP missing w/ fallback → "none"', v('=XLOOKUP("w", D1:D3, F1:F3, "none")') === 'none')
OK('XLOOKUP missing no fallback → #N/A', v('=XLOOKUP("w", D1:D3, F1:F3)') === '#N/A')
OK('XLOOKUP next-smaller(-1) 4 → 30', near(v('=XLOOKUP(4, G1:G5, H1:H5, "nf", -1)'), 30))
OK('XLOOKUP next-larger(1) 6 → 70', near(v('=XLOOKUP(6, G1:G5, H1:H5, "nf", 1)'), 70))
OK('XLOOKUP wildcard(2) "x*" → 100', near(v('=XLOOKUP("x*", A1:A5, C1:C5, "nf", 2)'), 100))

// ── CHOOSE ──
OK('CHOOSE 2 → "b"', v('=CHOOSE(2, "a", "b", "c")') === 'b')
OK('CHOOSE 1 → 10', v('=CHOOSE(1, 10, 20, 30)') === 10)
OK('CHOOSE 0 → #VALUE!', v('=CHOOSE(0, "a")') === '#VALUE!')
OK('CHOOSE out-of-range → #VALUE!', v('=CHOOSE(4, "a", "b", "c")') === '#VALUE!')

// ── Multi-criteria aggregations ──
// rows where A=="x": indices 0,2,4 → B=10,8,12 ; C=100,300,500
OK('SUMIFS C where A="x" → 900', near(v('=SUMIFS(C:C, A:A, "x")'), 900))
OK('COUNTIFS A="x" → 3', v('=COUNTIFS(A:A, "x")') === 3)
OK('COUNTIFS A="x" AND B>5 → 3', v('=COUNTIFS(A:A, "x", B:B, ">5")') === 3)
OK('SUMIFS C where A="x" AND B>5 → 900', near(v('=SUMIFS(C:C, A:A, "x", B:B, ">5")'), 900))
OK('SUMIFS C where A="y" → 200', near(v('=SUMIFS(C:C, A:A, "y")'), 200))
OK('AVERAGEIFS C where A="x" → 300', near(v('=AVERAGEIFS(C:C, A:A, "x")'), 300))
OK('MAXIFS C where A="x" → 500', v('=MAXIFS(C:C, A:A, "x")') === 500)
OK('MINIFS C where A="x" → 100', v('=MINIFS(C:C, A:A, "x")') === 100)
OK('COUNTIFS B>5 → 3', v('=COUNTIFS(B:B, ">5")') === 3)
OK('COUNTIFS A="x*" wildcard → 3', v('=COUNTIFS(A:A, "x*")') === 3)
OK('COUNTIFS A="?" single-char → 5', v('=COUNTIFS(A:A, "?")') === 5)

// ── regression: COUNTIF/SUMIF wildcard now supported ──
OK('COUNTIF wildcard "x*" → 3', v('=COUNTIF(A:A, "x*")') === 3)
OK('SUMIF wildcard A="x*" sums C=900', near(v('=SUMIF(A:A, "x*", C:C)'), 900))

console.log(`\nLookup & multi-criteria: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
