// Runtime verification of the publication page-size helpers in pageSize.ts.
import { build } from 'esbuild'
import { writeFileSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'

const out = await build({
  entryPoints: ['src/lib/pageSize.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
})
const dir = mkdtempSync(join(tmpdir(), 'pg-'))
const file = join(dir, 'pg.mjs')
writeFileSync(file, out.outputFiles[0].text)
const {
  MM_PER_INCH,
  mmToPx,
  pxToMm,
  pxToUnit,
  unitToPx,
  PAGE_PRESETS,
  presetToPx,
  findPreset,
} = await import(pathToFileURL(file).href)

let pass = 0
let fail = 0
const approx = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps
function eq(name, cond) {
  if (cond) pass++
  else {
    fail++
    console.log('FAIL:', name)
  }
}

/* ---- mm <-> px at DPI ---- */
eq('MM_PER_INCH', MM_PER_INCH === 25.4)
// 25.4 mm = 1 inch → at 300 dpi = 300 px
eq('mmToPx(25.4,300)=300', approx(mmToPx(25.4, 300), 300))
eq('pxToMm(300,300)=25.4', approx(pxToMm(300, 300), 25.4))
// round-trip
eq('mmToPx/pxToMm round-trip', approx(pxToMm(mmToPx(81, 300), 300), 81))
// invalid dpi guard
eq('mmToPx bad dpi returns mm', mmToPx(50, 0) === 50)
eq('pxToMm bad dpi returns px', pxToMm(50, 0) === 50)

/* ---- unit (cm/mm) <-> px ---- */
// 1 cm = 10 mm = 10/25.4 inch * 300 = 118.1102... px
eq('pxToUnit cm(118.11)=1cm', approx(pxToUnit(mmToPx(10, 300), 300, 'cm'), 1))
eq('pxToUnit mm(118.11)=10mm', approx(pxToUnit(mmToPx(10, 300), 300, 'mm'), 10))
eq('unitToPx cm(1)=118.11', approx(unitToPx(1, 300, 'cm'), mmToPx(10, 300)))
eq('unitToPx mm(10)=118.11', approx(unitToPx(10, 300, 'mm'), mmToPx(10, 300)))

/* ---- presets ---- */
eq('8 presets', PAGE_PRESETS.length === 8)
eq('jacs id present', !!findPreset('jacs'))
eq('unknown preset -> undefined', findPreset('nope') === undefined)
// JACS 8.1 x 10.8 cm = 81 x 108 mm
const jacs = findPreset('jacs')
eq('jacs wMm=81', jacs.wMm === 81)
eq('jacs hMm=108', jacs.hMm === 108)
const jp = presetToPx(jacs, 300)
eq('jacs px w = 81/25.4*300', approx(jp.w, (81 / 25.4) * 300))
eq('jacs px h = 108/25.4*300', approx(jp.h, (108 / 25.4) * 300))
// A4 landscape-ish consistency: 210x297mm
const a4 = findPreset('a4')
const ap = presetToPx(a4, 300)
eq('a4 px w', approx(ap.w, (210 / 25.4) * 300))
eq('a4 px h', approx(ap.h, (297 / 25.4) * 300))

console.log(`pageSize.ts: ${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
