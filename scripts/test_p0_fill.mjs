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
const dir = mkdtempSync(join(tmpdir(), 'fill-'))
const file = join(dir, 'ce.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { remapCellFormulaRefs } = await import(pathToFileURL(file).href)

let pass = 0, fail = 0
function EQ(label, got, want) {
  const ok = got === want
  if (ok) { pass++; console.log(`  ✓ ${label} -> ${got}`) }
  else { fail++; console.log(`  ✗ ${label}\n      got=${JSON.stringify(got)}\n     want=${JSON.stringify(want)}`) }
}

// row + col shifting, relative refs advance
EQ('=A1+B1 row+1', remapCellFormulaRefs('=A1+B1', 1, 0), '=A2+B2')
EQ('=A1 row+1 col+1', remapCellFormulaRefs('=A1', 1, 1), '=B2')
// $ anchors preserved
EQ('=$A1 row+2', remapCellFormulaRefs('=$A1+B$1', 2, 0), '=$A3+B$1')
EQ('=$A$1 abs all', remapCellFormulaRefs('=$A$1', 5, 3), '=$A$1')
// range
EQ('=A1:B2 row+1 col+1', remapCellFormulaRefs('=A1:B2', 1, 1), '=B2:C3')
EQ('=SUM(A1:A10) row+2', remapCellFormulaRefs('=SUM(A1:A10)', 2, 0), '=SUM(A3:A12)')
// #REF! on negative row/col (engine convention keeps the leading '=')
EQ('=A1 row-1 -> #REF!', remapCellFormulaRefs('=A1', -1, 0), '=#REF!')
EQ('=A1 col-1 -> #REF!', remapCellFormulaRefs('=A1', 0, -1), '=#REF!')
// whole-column ref
EQ('=A:A col+1', remapCellFormulaRefs('=A:A', 0, 1), '=B:B')
// bare single-letter column reference (id token)
EQ('=A col+1', remapCellFormulaRefs('=A', 0, 1), '=B')
// unchanged when shift is 0
EQ('=A1+B$1 no shift', remapCellFormulaRefs('=A1+B$1', 0, 0), '=A1+B$1')
// no '=' prefix preserved
EQ('A1+B1 row+1 (no eq)', remapCellFormulaRefs('A1+B1', 1, 0), 'A2+B2')

console.log(`\nremapCellFormulaRefs: ${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
