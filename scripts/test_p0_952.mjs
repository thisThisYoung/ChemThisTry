// P0-952 runtime verification: column insert / delete / reorder remap of A1-style
// column letters inside per-cell formulas. Bundles src/lib/columnExpr.ts via esbuild,
// then checks `remapCellFormulaColumns` AND the end-to-end evaluation against the
// remapped columns (the behaviour the store will get after insertColumn/removeColumn).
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
const dir = mkdtempSync(join(tmpdir(), 'p0-952-'))
const file = join(dir, 'ce.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { evaluateCellFormula, remapCellFormulaColumns } = await import(pathToFileURL(file).href)

let pass = 0, fail = 0
function OK(name, cond, extra) {
  if (cond) pass++
  else { fail++; console.log('FAIL:', name, extra ?? '') }
}

// shift callbacks mirroring datasetStore's helper logic
const insertShift = (at) => (c) => (c >= at ? c + 1 : c)
const deleteShift = (idx) => (c) => (c > idx ? c - 1 : c === idx ? null : c)
// multi-delete: removedIdx is a Set<number>
const multiDeleteShift = (removedIdx) => (c) => {
  if (removedIdx.has(c)) return null
  let below = 0
  for (const d of removedIdx) if (d < c) below++
  return c - below
}

// ── 1. remap primitive checks ──
// insert before column B (index 1): A1 stays, B1 → C1, A1:B2 → A1:C2
OK('insert: =A1 unchanged', remapCellFormulaColumns('=A1', insertShift(1)) === '=A1')
OK('insert: =B1 → =C1', remapCellFormulaColumns('=B1', insertShift(1)) === '=C1')
OK('insert: =A1+B1 → =A1+C1', remapCellFormulaColumns('=A1+B1', insertShift(1)) === '=A1+C1')
OK('insert: range =A1:B2 → =A1:C2', remapCellFormulaColumns('=A1:B2', insertShift(1)) === '=A1:C2')
OK('insert: SUM range =SUM(A1:C1) → =SUM(A1:D1)',
  remapCellFormulaColumns('=SUM(A1:C1)', insertShift(1)) === '=SUM(A1:D1)')
OK('insert: bare =A → =A', remapCellFormulaColumns('=A', insertShift(1)) === '=A')
OK('insert: bare =B → =C', remapCellFormulaColumns('=B', insertShift(1)) === '=C')
OK('insert: no-eq =A1+B1', remapCellFormulaColumns('A1+B1', insertShift(1)) === 'A1+C1')

// delete column B (index 1): A1 stays, B1 → #REF!, C1 → B1, A1:C1 → A1:B1
OK('delete: =A1 unchanged', remapCellFormulaColumns('=A1', deleteShift(1)) === '=A1')
OK('delete: =B1 → #REF!', remapCellFormulaColumns('=B1', deleteShift(1)) === '=#REF!')
OK('delete: =C1 → =B1', remapCellFormulaColumns('=C1', deleteShift(1)) === '=B1')
OK('delete: range =A1:C1 → =A1:B1', remapCellFormulaColumns('=A1:C1', deleteShift(1)) === '=A1:B1')
OK('delete: range =A1:B1 → contains #REF!', remapCellFormulaColumns('=A1:B1', deleteShift(1)) === '=#REF!')

// multi-delete: remove columns B(1) and D(3) from [A,B,C,D,E]
const mdel = multiDeleteShift(new Set([1, 3]))
OK('multi-delete: =A1 unchanged', remapCellFormulaColumns('=A1', mdel) === '=A1')
OK('multi-delete: =B1 → #REF!', remapCellFormulaColumns('=B1', mdel) === '=#REF!')
OK('multi-delete: =C1 → =B1', remapCellFormulaColumns('=C1', mdel) === '=B1')
OK('multi-delete: =D1 → #REF!', remapCellFormulaColumns('=D1', mdel) === '=#REF!')
OK('multi-delete: =E1 → =C1', remapCellFormulaColumns('=E1', mdel) === '=C1')

// function / string / number literals must survive untouched
OK('survive: function LEFT(A1,2)', remapCellFormulaColumns('=LEFT(A1,2)', insertShift(1)) === '=LEFT(A1,2)')
OK('survive: string literal', remapCellFormulaColumns('="A1"&B1', insertShift(1)) === '="A1"&C1')
OK('survive: COUNTIF range', remapCellFormulaColumns('=COUNTIF(A1:B5,">0")', insertShift(1)) === '=COUNTIF(A1:C5,">0")')

// ── 2. end-to-end: build columns, evaluate before & after remap, assert stability ──
function mkCols() {
  return [
    { id: 'A', name: 'A', values: [1, 2, 3] },
    { id: 'B', name: 'B', values: [10, 20, 30] },
    { id: 'C', name: 'C', values: [100, 200, 300] },
    { id: 'D', name: 'D', values: [0, 0, 0] }, // holds cell formulas
  ]
}
// D carries per-cell formulas referencing A/B/C
const formulas = { 0: '=A1+B1', 1: '=B2*2', 2: '=SUM(A1:C1)' }

// BEFORE insert: evaluate against original columns
const before = mkCols()
before[3].cellFormulas = formulas
const r0 = evaluateCellFormula(before[3].cellFormulas[0], before)
const r1 = evaluateCellFormula(before[3].cellFormulas[1], before)
const r2 = evaluateCellFormula(before[3].cellFormulas[2], before)
OK('before: =A1+B1 = 11', r0.value === 11, r0)
OK('before: =B2*2 = 40', r1.value === 40, r1)
OK('before: =SUM(A1:C1) = 111', r2.value === 111, r2)

// AFTER insert before B: columns become [A,New,B,C], remap D's formulas
const after = mkCols()
after.splice(1, 0, { id: 'N', name: 'N', values: [0, 0, 0] }) // new empty column
const remapped = {}
for (const k of Object.keys(formulas)) remapped[k] = remapCellFormulaColumns(formulas[k], insertShift(1))
after[4].cellFormulas = remapped
OK('after: =A1+B1 → =A1+C1', remapped[0] === '=A1+C1', remapped[0])
OK('after: =B2*2 → =C2*2', remapped[1] === '=C2*2', remapped[1])
OK('after: =SUM(A1:C1) → =SUM(A1:D1)', remapped[2] === '=SUM(A1:D1)', remapped[2])

const a0 = evaluateCellFormula(after[4].cellFormulas[0], after)
const a1 = evaluateCellFormula(after[4].cellFormulas[1], after)
const a2 = evaluateCellFormula(after[4].cellFormulas[2], after)
// =A1+B1 referenced old A(1)+old B(10) = 11. After remap =A1+C1 still references A(1)+B(10)=11. ✓
OK('after: =A1+C1 still = 11 (points at same data)', a0.value === 11, a0)
// =B2*2: B2 = row index 1 = 20 (B values [10,20,30]); 20*2 = 40. After remap =C2*2
//   references the SAME physical column B (now at index 2 = letter C), row 2 = 20 → 40. ✓
OK('after: =C2*2 follows physical B → 40', a1.value === 40, a1)
// =SUM(A1:C1) old summed A+B+C = 1+10+100 = 111. After insert the range expands to
//   =SUM(A1:D1) = A(1)+New(0)+B(10)+C(100) = 111 (Excel expands an inserted column inside a range). ✓
OK('after: =SUM(A1:D1) = 111 (range expands over new empty col)', a2.value === 111, a2)

// ── 3. end-to-end delete: remove column B (index 1) ──
const delCols = mkCols()
const delRemapped = {}
for (const k of Object.keys(formulas)) delRemapped[k] = remapCellFormulaColumns(formulas[k], deleteShift(1))
// build post-delete columns [A, C, D]
const postDel = [
  delCols[0],
  delCols[2],
  { id: 'D', name: 'D', values: [0, 0, 0], cellFormulas: delRemapped },
]
OK('del: =A1+B1 → =A1+#REF!', delRemapped[0] === '=A1+#REF!', delRemapped[0])
OK('del: =B2*2 → =#REF!*2', delRemapped[1] === '=#REF!*2', delRemapped[1])
OK('del: =SUM(A1:C1) → =SUM(A1:B1)', delRemapped[2] === '=SUM(A1:B1)', delRemapped[2])
const d0 = evaluateCellFormula(postDel[2].cellFormulas[0], postDel)
const d2 = evaluateCellFormula(postDel[2].cellFormulas[2], postDel)
OK('del: =A1+#REF! evaluates to #REF!', d0.error === '#REF!', d0)
// SUM(A1:B1) after delete = A(1)+C(100) = 101 (old C)
OK('del: =SUM(A1:B1) = 101 (old A + old C)', d2.value === 101, d2)

console.log(`\nP0-952: ${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
