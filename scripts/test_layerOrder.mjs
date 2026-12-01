// Regression test for the GraphViewer layer-move bug:
//   ABCf -> (move f up) -> ABfC -> (move B down) must give AfBC, NOT ACfB.
// The fit overlay (stored as an absolute index into the combined list) and the
// data series must move as one unified list.
import { build } from 'esbuild'
import { writeFileSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'

const out = await build({
  entryPoints: ['src/lib/layerOrder.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
})
const dir = mkdtempSync(join(tmpdir(), 'lo-'))
const file = join(dir, 'layerOrder.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { moveLayerInOrder, buildLayerOrder } = await import(pathToFileURL(file).href)

let passed = 0
let failed = 0
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) {
    passed++
    console.log(`  ok  ${msg}`)
  } else {
    failed++
    console.error(`FAIL  ${msg}\n      expected ${e}\n      actual   ${a}`)
  }
}

const layersOf = (st) => buildLayerOrder(st.yIds, st.fitOrder, true)

// --- The reported bug sequence ---------------------------------------------
// A, B, C are data series; f is the fit overlay. Start with fit on top (last).
let st = { yIds: ['A', 'B', 'C'], fitOrder: 3 }
eq(layersOf(st), ['s:A', 's:B', 's:C', 'fitnl'], 'initial order is ABCf')

// Move fit up once -> ABfC
st = moveLayerInOrder(st.yIds, st.fitOrder, true, 'fitnl', -1)
eq(layersOf(st), ['s:A', 's:B', 'fitnl', 's:C'], 'after moving fit up: ABfC')
eq(st, { yIds: ['A', 'B', 'C'], fitOrder: 2 }, 'fit state after up move')

// Move B down once -> must be AfBC (B swaps with the fit), NOT ACfB.
// B swaps with the fit, so B and C keep their relative series order; only
// fitOrder drops to 1 (fit now sits after just A). yIds therefore stays ABC.
st = moveLayerInOrder(st.yIds, st.fitOrder, true, 's:B', 1)
eq(layersOf(st), ['s:A', 'fitnl', 's:B', 's:C'], 'after moving B down: AfBC (bug was ACfB)')
eq(st, { yIds: ['A', 'B', 'C'], fitOrder: 1 }, 'series+fitorder after B down')

// --- Additional sanity checks ----------------------------------------------
// Move A down should swap A with the fit -> fAB C
let s2 = moveLayerInOrder(['A', 'B', 'C'], 1, true, 's:A', 1)
eq(buildLayerOrder(s2.yIds, s2.fitOrder, true), ['fitnl', 's:A', 's:B', 's:C'], 'A down -> fABC')

// Move fit to the very bottom then back to top
let s3 = moveLayerInOrder(['A', 'B'], 0, true, 'fitnl', -1)
eq(s3.fitOrder, 0, 'fit already at top, stays (no underflow)')
let s4 = moveLayerInOrder(['A', 'B'], 2, true, 'fitnl', 1)
eq(s4.fitOrder, 2, 'fit already at bottom, stays (no overflow)')

// No fit overlay: plain series reorder
let s5 = moveLayerInOrder(['A', 'B', 'C'], 0, false, 's:B', 1)
eq(s5.yIds, ['A', 'C', 'B'], 'no-fit: B down reorders series only')
eq(s5.fitOrder, 0, 'no-fit: fitOrder untouched')

// Out-of-range moves are no-ops
let s6 = moveLayerInOrder(['A', 'B'], 1, true, 's:A', -1)
eq(s6, { yIds: ['A', 'B'], fitOrder: 1 }, 'top series moved up is a no-op')
let s7 = moveLayerInOrder(['A', 'B'], 1, true, 's:B', 1)
eq(s7, { yIds: ['A', 'B'], fitOrder: 1 }, 'bottom series moved down is a no-op')

console.log(`\nlayerOrder: ${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
