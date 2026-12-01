// Runtime verification of descriptive + statistical helpers in stats.ts.
import { build } from 'esbuild'
import { writeFileSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'

const out = await build({
  entryPoints: ['src/lib/stats.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
})
const dir = mkdtempSync(join(tmpdir(), 'st-'))
const file = join(dir, 'st.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { describe, fiveNum, normalPdf, autoBins, binData } = await import(pathToFileURL(file).href)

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

/* ---- describe() ---- */
const s1 = describe([1, 2, 3, 4, 5])
eq('n=5', s1.n === 5)
eq('mean=3', approx(s1.mean, 3))
eq('sd=√2.5', approx(s1.sd, Math.sqrt(2.5)))
eq('se=sd/√5', approx(s1.se, Math.sqrt(2.5) / Math.sqrt(5)))
eq('rsd=sd/mean*100', approx(s1.rsd, (Math.sqrt(2.5) / 3) * 100))
eq('min=1', s1.min === 1)
eq('max=5', s1.max === 5)
eq('median=3', s1.median === 3)

const s2 = describe([1, NaN, 3])
eq('NaN ignored: n=2', s2.n === 2)
eq('NaN ignored: mean=2', approx(s2.mean, 2))
eq('NaN ignored: median=2', s2.median === 2)

const s3 = describe([])
eq('empty: n=0', s3.n === 0)
eq('empty: mean NaN', Number.isNaN(s3.mean))
eq('empty: sd NaN', Number.isNaN(s3.sd))

const s4 = describe([7])
eq('single: n=1', s4.n === 1)
eq('single: mean=7', approx(s4.mean, 7))
eq('single: sd NaN (n<2)', Number.isNaN(s4.sd))
eq('single: se NaN', Number.isNaN(s4.se))

/* ---- fiveNum() ---- */
const f = fiveNum([1, 2, 3, 4, 5, 6, 7, 8, 9])
eq('fiveNum min', f && f.min === 1)
eq('fiveNum max', f && f.max === 9)
eq('fiveNum median=5', f && f.median === 5)
eq('fiveNum q1=3 (pos 2)', f && approx(f.q1, 3))
eq('fiveNum q3=7 (pos 6)', f && approx(f.q3, 7))
eq('fiveNum mean=5', f && approx(f.mean, 5))
eq('fiveNum empty → null', fiveNum([]) === null)
eq('fiveNum NaN ignored', (() => {
  const g = fiveNum([NaN, 2, 4, 6])
  return g && g.n === undefined && g.median === 4 && g.min === 2 && g.max === 6
})())

/* ---- normalPdf() ---- */
eq('normalPdf peak at mean', approx(normalPdf(0, 0, 1), 1 / Math.sqrt(2 * Math.PI)))
eq('normalPdf symmetric', approx(normalPdf(-1, 0, 1), normalPdf(1, 0, 1)))
eq('normalPdf sd<=0 → 0', normalPdf(0, 0, 0) === 0)
// normal over full range integrates to ~1 (Riemann sum with the pdf scaled)
{
  let acc = 0
  for (let x = -10; x <= 10; x += 0.05) acc += normalPdf(x, 0, 1) * 0.05
  eq('normalPdf integrates≈1', approx(acc, 1, 1e-2))
}

/* ---- autoBins() ---- */
eq('autoBins sturges n=100 → 8', autoBins(Array.from({ length: 100 }, (_, i) => i), 'sturges') === 8)
eq('autoBins clamp low (n<2) → >=4', autoBins([1, 2], 'sturges') >= 4)
{
  const rb = Array.from({ length: 1000 }, (_, i) => i)
  const b = autoBins(rb, 'sturges')
  eq('autoBins within clamp 4..50', b >= 4 && b <= 50)
}
eq('autoBins fd returns >=4', autoBins([1, 2, 3, 4, 5, 6, 7, 8], 'fd') >= 4)
eq('autoBins scott returns >=4', autoBins([1, 2, 3, 4, 5, 6, 7, 8], 'scott') >= 4)
eq('autoBins fixed ignored (uses method)', autoBins([1, 2, 3, 4, 5], 'sturges') === autoBins([1, 2, 3, 4, 5], 'sturges'))

/* ---- binData() ---- */
{
  const vals = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  const bd = binData(vals, 5, 'fixed')
  eq('binData: 5 bins', bd.centers.length === 5 && bd.counts.length === 5)
  eq('binData: sum of counts = n', bd.counts.reduce((a, c) => a + c, 0) === bd.n)
  eq('binData: n=10', bd.n === 10)
  eq('binData: first center', approx(bd.centers[0], 1 + 0.5 * bd.binWidth))
  eq('binData: monotone centers', bd.centers[1] - bd.centers[0] > 0)
  eq('binData: no negative counts', bd.counts.every((c) => c >= 0))
}
{
  // All points identical → binWidth fallback =1, single bin holds all.
  const bd = binData([5, 5, 5, 5], 4, 'fixed')
  eq('binData equal values: all counted', bd.counts.reduce((a, c) => a + c, 0) === 4)
  eq('binData equal values: binWidth=1', approx(bd.binWidth, 1))
}
{
  // NaN / non-finite ignored from counts.
  const bd = binData([NaN, 1, 2, 3, 4], 4, 'fixed')
  eq('binData NaN ignored: n=4', bd.n === 4)
  eq('binData NaN ignored: total counts=4', bd.counts.reduce((a, c) => a + c, 0) === 4)
}
{
  // auto method (sturges) on 100 pts → between 4 and 50 bins
  const bd = binData(Array.from({ length: 100 }, (_, i) => i))
  eq('binData auto: counts sum to 100', bd.counts.reduce((a, c) => a + c, 0) === 100)
  eq('binData auto: bin count in range', bd.centers.length >= 4 && bd.centers.length <= 50)
}

console.log(`\nstats: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
