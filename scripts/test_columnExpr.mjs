// Runtime verification of the safe column-formula evaluator (no eval/Function):
// tokenize → recursive-descent AST → vectorised broadcast evaluation.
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
const dir = mkdtempSync(join(tmpdir(), 'ce-'))
const file = join(dir, 'ce.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { evaluateFormula } = await import(pathToFileURL(file).href)

let pass = 0
let fail = 0
const approx = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps
function eq(name, cond) {
  if (cond) pass++
  else {
    fail++
    console.log('FAIL:', name)
  }
}
function vals(name, expr, cols, expected) {
  const r = evaluateFormula(expr, cols)
  if (!r.ok) {
    eq(name + ' (ok)', false)
    console.log('  error:', r.error)
    return
  }
  const got = r.values
  const ok =
    got.length === expected.length &&
    got.every((v, i) => (Number.isNaN(expected[i]) ? Number.isNaN(v) : approx(v, expected[i])))
  eq(name, ok)
  if (!ok) console.log('  got', got, 'expected', expected)
}

const A = { name: 'A', values: [1, 2, 3] }
const B = { name: 'B', values: [10, 20, 30] }
const S = { name: 'Signal', values: [1, 2, 3] }

vals('scalar mul', 'A*2', [A], [2, 4, 6])
vals('add vectors', 'A + B', [A, B], [11, 22, 33])
vals('scalar broadcast', '2 * A', [A], [2, 4, 6])
vals('power', 'A^2', [A], [1, 4, 9])
vals('unary neg', '-A', [A], [-1, -2, -3])
vals('nested hypot', 'sqrt(A^2 + B^2)', [{ name: 'A', values: [3] }, { name: 'B', values: [4] }], [5])
vals('reference by column name', 'Signal * 2', [S], [2, 4, 6])
vals('constant pi', 'pi', [A], [Math.PI, Math.PI, Math.PI])
vals('aggregation mean → scalar broadcast', 'mean(A)', [A], [2, 2, 2])
vals('sin', 'sin(A)', [{ name: 'A', values: [0, Math.PI / 2] }], [0, 1])
vals('two-arg pow func', 'pow(A, 3)', [A], [1, 8, 27])
vals('mixed precedence', 'A + 2 * B', [A, B], [21, 42, 63])

eq('unknown column fails', evaluateFormula('Z*2', [A]).ok === false)
eq('length mismatch fails', evaluateFormula('A + B', [{ name: 'A', values: [1, 2] }, { name: 'B', values: [1, 2, 3] }]).ok === false)
eq('malformed expr fails', evaluateFormula('A +', [A]).ok === false)
eq('empty expr fails', evaluateFormula('', [A]).ok === false)

console.log(`\ncolumnExpr: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
