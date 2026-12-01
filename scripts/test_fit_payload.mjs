import assert from 'assert'
import { build } from 'esbuild'
import path from 'path'
import { fileURLToPath } from 'url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = '/tmp/fp_test_fitPayload.mjs'

await build({
  entryPoints: [path.join(root, 'src/lib/fitPayload.ts')],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
})

const { buildFitPayload } = await import(outfile)

let pass = 0, fail = 0
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log('PASS', name, detail) }
  else { fail++; console.log('FAIL', name, detail) }
}

// x in [0, 9.8]; gaussian truth A=3, x0=5, sigma=1.2
const x = Array.from({ length: 50 }, (_, i) => i * 0.2)
const y = x.map((v) => 3 * Math.exp(-((v - 5) ** 2) / (2 * 1.2 ** 2)))

// 1. THE BUG CASE: partial typed guesses + a fixed param + bounds.
//    Previously the frontend sent a SHRUNK p0 ([5]) which the backend
//    indexed as free slots and crashed. Now p0 must be full-order length 3.
{
  const names = ['A', 'x0', 'sigma']
  const paramCtl = {
    A: { value: '3', fixed: true, bnd: false, lo: '', hi: '' },
    x0: { value: '5', fixed: false, bnd: false, lo: '', hi: '' },
    sigma: { value: '', fixed: false, bnd: true, lo: '0.5', hi: '2' },
  }
  const p = buildFitPayload({ model: 'gaussian', names, x, y, paramCtl, isCustom: false })
  check('bugfix.p0.fullorder', Array.isArray(p.p0) && p.p0.length === 3, JSON.stringify(p.p0))
  check('bugfix.p0.fixedSlot', p.p0[0] === 3, 'p0[0]=' + p.p0[0])
  check('bugfix.p0.typedSlot', p.p0[1] === 5, 'p0[1]=' + p.p0[1])
  check('bugfix.p0.heuristicSlot', typeof p.p0[2] === 'number' && p.p0[2] > 0, 'p0[2]=' + p.p0[2])
  check('bugfix.fix', JSON.stringify(p.fix) === JSON.stringify({ A: 3 }), JSON.stringify(p.fix))
  check('bugfix.bounds', JSON.stringify(p.bounds) === JSON.stringify({ sigma: [0.5, 2] }), JSON.stringify(p.bounds))
}

// 2. No guesses, no fix -> p0 omitted so the backend uses its own _default_p0.
{
  const names = ['A', 'x0', 'sigma']
  const p = buildFitPayload({ model: 'gaussian', names, x, y, paramCtl: {}, isCustom: false })
  check('noguess.noP0', !('p0' in p), 'p0=' + JSON.stringify(p.p0))
  check('noguess.noFix', !('fix' in p))
  check('noguess.noBounds', !('bounds' in p))
}

// 3. Custom model, no guesses -> p0 must be sent (length = param count) so the
//    sidecar knows how many parameters the expression declares.
{
  const names = ['p0', 'p1', 'p2']
  const p = buildFitPayload({ model: 'custom', names, x, y, paramCtl: {}, isCustom: true, custom: 'p0*sin(p1*x)+p2', customN: 3 })
  check('custom.p0.ones', Array.isArray(p.p0) && p.p0.length === 3 && p.p0.every((v) => v === 1), JSON.stringify(p.p0))
  check('custom.expr', p.custom === 'p0*sin(p1*x)+p2')
}

// 4. Custom with a fixed param + a typed param -> full-order p0, fix recorded.
{
  const names = ['p0', 'p1', 'p2']
  const paramCtl = {
    p0: { value: '1', fixed: true, bnd: false, lo: '', hi: '' },
    p1: { value: '2', fixed: false, bnd: false, lo: '', hi: '' },
    p2: { value: '', fixed: false, bnd: false, lo: '', hi: '' },
  }
  const p = buildFitPayload({ model: 'custom', names, x, y, paramCtl, isCustom: true, custom: 'x', customN: 3 })
  check('customfix.p0.fullorder', Array.isArray(p.p0) && p.p0.length === 3, JSON.stringify(p.p0))
  check('customfix.p0.slots', p.p0[0] === 1 && p.p0[1] === 2 && typeof p.p0[2] === 'number', JSON.stringify(p.p0))
  check('customfix.fix', JSON.stringify(p.fix) === JSON.stringify({ p0: 1 }), JSON.stringify(p.fix))
}

// 5. All fixed -> p0 omitted, fix holds every parameter (backend previews directly).
{
  const names = ['A', 'x0', 'sigma']
  const paramCtl = {
    A: { value: '3', fixed: true, bnd: false, lo: '', hi: '' },
    x0: { value: '5', fixed: true, bnd: false, lo: '', hi: '' },
    sigma: { value: '1.2', fixed: true, bnd: false, lo: '', hi: '' },
  }
  const p = buildFitPayload({ model: 'gaussian', names, x, y, paramCtl, isCustom: false })
  check('allfixed.noP0', !('p0' in p))
  check('allfixed.fix.all', JSON.stringify(p.fix) === JSON.stringify({ A: 3, x0: 5, sigma: 1.2 }), JSON.stringify(p.fix))
}

// 6. Bounds only, nothing typed -> p0 omitted, bounds sent (backend applies
//    bounds around its own heuristic guesses).
{
  const names = ['A', 'x0', 'sigma']
  const paramCtl = {
    A: { value: '', fixed: false, bnd: false, lo: '', hi: '' },
    x0: { value: '', fixed: false, bnd: false, lo: '', hi: '' },
    sigma: { value: '', fixed: false, bnd: true, lo: '0.5', hi: '2' },
  }
  const p = buildFitPayload({ model: 'gaussian', names, x, y, paramCtl, isCustom: false })
  check('bndonly.noP0', !('p0' in p))
  check('bndonly.bounds', JSON.stringify(p.bounds) === JSON.stringify({ sigma: [0.5, 2] }))
}

console.log(`\n=== fitPayload: ${pass} passed, ${fail} failed ===`)
process.exit(fail ? 1 : 0)
