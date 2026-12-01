// P0-B56 runtime verification: B5 absolute references ($A$1 / $A1 / A$1) and
// B6 whole-column references (A:A, A1:A, A:A5, bare A). Bundles
// src/lib/columnExpr.ts via esbuild and exercises the parser, evaluator,
// dependency extraction, and column remap.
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
const dir = mkdtempSync(join(tmpdir(), 'p0-b56-'))
const file = join(dir, 'ce.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { evaluateCellFormula, extractCellRefs, remapCellFormulaColumns } = await import(pathToFileURL(file).href)

let pass = 0, fail = 0
function OK(name, cond, extra) {
  if (cond) pass++
  else { fail++; console.log('FAIL:', name, extra ?? '') }
}
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e

// Multi-row columns so whole-column expansion has data to work on.
// A = [1, 2, 3, 4], B = [10, 20, 30, 40]  (4 rows)
const cols = [
  { id: 'a', name: 'A', values: [1, 2, 3, 4] },
  { id: 'b', name: 'B', values: [10, 20, 30, 40] },
]
// full columns (all rows) — evaluateCellFormula derives rowCount internally
const evalFull = (expr) => evaluateCellFormula(expr, cols)
const v = (expr) => { const r = evalFull(expr); return r.ok ? r.value : (r.ok = false, r.error) }

// ── B6: whole-column references ──
OK('B6 SUM(A:A) = 10', near(v('=SUM(A:A)'), 10), v('=SUM(A:A)'))
OK('B6 SUM(A1:A) = 10', near(v('=SUM(A1:A)'), 10))
OK('B6 SUM(A:A3) = 6', near(v('=SUM(A:A3)'), 6))
OK('B6 SUM(A:A5) = 10 (clamped to 4 rows)', near(v('=SUM(A:A5)'), 10))
OK('B6 SUM(A) bare whole-col = 10', near(v('=SUM(A)'), 10))
OK('B6 MEAN(A:A) = 2.5', near(v('=MEAN(A:A)'), 2.5))
OK('B6 SUM(A:B) two whole cols = 110', near(v('=SUM(A:B)'), 110))
OK('B6 SUM($A:$A) absolute whole-col = 10', near(v('=SUM($A:$A)'), 10))
OK('B6 COUNT(A:A) = 4', v('=COUNT(A:A)') === 4)
OK('B6 A1+A2 still works', near(v('=A1+A2'), 3))
OK('B6 A4 (last row) = 4', near(v('=A4'), 4))

// A whole-column vector used directly as a cell value must be rejected (#VALUE!)
OK('B6 =A:A leaked → #VALUE!', v('=A:A') === '#VALUE!', v('=A:A'))
OK('B6 =A bare whole-col → #VALUE!', v('=A') === '#VALUE!', v('=A'))

// ── B5: absolute references parse & evaluate identically to relative ──
OK('B5 $A$1 == A1 = 1', near(v('=$A$1'), 1))
OK('B5 $A1 == A1 = 1', near(v('=$A1'), 1))
OK('B5 A$1 == A1 = 1', near(v('=A$1'), 1))
OK('B5 $A$4 == A4 = 4', near(v('=$A$4'), 4))
OK('B5 $A1+$B$2 = 21', near(v('=$A1+$B$2'), 1 + 20))
OK('B5 $A$1+$A$2+$A$3 = 6', near(v('=$A$1+$A$2+$A$3'), 6))

// ── remap preserves $ anchors ──
// insert before column B (index 1): A stays, B → C
OK('B5 remap $A$1 insert@1 → $A$1', remapCellFormulaColumns('=$A$1', (c) => (c >= 1 ? c + 1 : c)) === '=$A$1')
OK('B5 remap $B$1 insert@1 → $C$1', remapCellFormulaColumns('=$B$1', (c) => (c >= 1 ? c + 1 : c)) === '=$C$1')
OK('B5 remap A$1 insert@1 → A$1', remapCellFormulaColumns('=A$1', (c) => (c >= 1 ? c + 1 : c)) === '=A$1')
OK('B5 remap $A1 insert@1 → $A1', remapCellFormulaColumns('=$A1', (c) => (c >= 1 ? c + 1 : c)) === '=$A1')
// delete column B (index 1): B → #REF!
OK('B5 remap $B$1 delete@1 → #REF!', remapCellFormulaColumns('=$B$1', (c) => (c > 1 ? c - 1 : c === 1 ? null : c)) === '=#REF!')
OK('B5 remap $A$1 delete@1 → $A$1', remapCellFormulaColumns('=$A$1', (c) => (c > 1 ? c - 1 : c === 1 ? null : c)) === '=$A$1')

// ── remap preserves whole-column & partial whole-column ──
OK('B6 remap A:A insert@2 → A:A', remapCellFormulaColumns('=SUM(A:A)', (c) => (c >= 2 ? c + 1 : c)) === '=SUM(A:A)')
OK('B6 remap A1:A insert@2 → A1:A', remapCellFormulaColumns('=SUM(A1:A)', (c) => (c >= 2 ? c + 1 : c)) === '=SUM(A1:A)')
OK('B6 remap $A:$A insert@2 → $A:$A', remapCellFormulaColumns('=SUM($A:$A)', (c) => (c >= 2 ? c + 1 : c)) === '=SUM($A:$A)')
OK('B6 remap A:A delete@0 → SUM(#REF!)', remapCellFormulaColumns('=SUM(A:A)', (c) => (c > 0 ? c - 1 : c === 0 ? null : c)) === '=SUM(#REF!)')
OK('B6 remap B:B delete@0 → A:A', remapCellFormulaColumns('=SUM(B:B)', (c) => (c > 0 ? c - 1 : c === 0 ? null : c)) === '=SUM(A:A)')

// ── extractCellRefs expands whole-column with rowCount ──
OK('B6 extract A:A (rc=4) → 4 refs', extractCellRefs('=SUM(A:A)', 4).length === 4, extractCellRefs('=SUM(A:A)', 4))
OK('B6 extract A1:A (rc=4) → 4 refs', extractCellRefs('=SUM(A1:A)', 4).length === 4)
OK('B6 extract A1:A3 (rc=4) → 3 refs', extractCellRefs('=SUM(A1:A3)', 4).length === 3)
OK('B6 extract $A$1 → 1 ref @(0,0)', JSON.stringify(extractCellRefs('=$A$1', 4)) === JSON.stringify([{ col: 0, row: 0 }]))
OK('B6 extract A:B (rc=4) → 8 refs', extractCellRefs('=SUM(A:B)', 4).length === 8)

// ── regression: existing A1 behaviour untouched ──
OK('REG A1 = 1', near(v('=A1'), 1))
OK('REG A1+B1 = 11', near(v('=A1+B1'), 11))
OK('REG SUM(A1:B2) = 33', near(v('=SUM(A1:B2)'), 1 + 2 + 10 + 20))

console.log(`\nB5/B6: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
