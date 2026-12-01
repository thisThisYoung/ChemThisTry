// P0-⑥ runtime verification: logic (XOR/SWITCH/IFERROR+IFNA vectorized),
// date & time (DATE/YEAR/MONTH/DAY/TIME/HOUR/MINUTE/SECOND/TODAY/NOW/EDATE/
// EOMONTH/DATEDIF/WEEKDAY/DATEVALUE), and engineering (CONVERT/ERF/ERFC/DELTA/
// GESTEP). Bundles src/lib/columnExpr.ts.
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
const dir = mkdtempSync(join(tmpdir(), 'p0-lde-'))
const file = join(dir, 'ce.mjs')
writeFileSync(file, out.outputFiles[0].text)
const { evaluateCellFormula, evaluateFormula } = await import(pathToFileURL(file).href)

let pass = 0, fail = 0
function OK(name, cond, extra) {
  if (cond) pass++
  else { fail++; console.log('FAIL:', name, extra ?? '') }
}
const near = (a, b, e = 1e-6) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= e

// Cell-formula dataset (5 rows). Some cells carry stored error strings to
// exercise IFERROR/IFNA scalar error substitution.
const cols = [
  { id: 'a', name: 'A', values: [1, 2, 3, 4, 5] },
  { id: 'b', name: 'B', values: ['#DIV/0!', 7, 8, 9, 10] },
  { id: 'c', name: 'C', values: ['#N/A', 12, 13, 14, 15] },
]
const v = (expr) => { const r = evaluateCellFormula(expr, cols); return r.ok ? r.value : r.error }

// ── Logic: XOR ──
OK('XOR(TRUE,FALSE) → TRUE', v('=XOR(TRUE, FALSE)') === 'TRUE')
OK('XOR(TRUE,TRUE) → FALSE', v('=XOR(TRUE, TRUE)') === 'FALSE')
OK('XOR(1,0) → TRUE', v('=XOR(1, 0)') === 'TRUE')
OK('XOR(TRUE,FALSE,TRUE) → FALSE (even trues)', v('=XOR(TRUE, FALSE, TRUE)') === 'FALSE')
OK('XOR(1,0,0) → TRUE', v('=XOR(1, 0, 0)') === 'TRUE')

// ── Logic: SWITCH (lazy, exact match, default, #N/A) ──
OK('SWITCH exact match', v('=SWITCH(2, 1, "one", 2, "two", 3, "three")') === 'two')
OK('SWITCH default', v('=SWITCH(5, 1, "a", 2, "b", "default")') === 'default')
OK('SWITCH no match → #N/A', v('=SWITCH(5, 1, "a", 2, "b")') === '#N/A')
OK('SWITCH text key', v('=SWITCH("x", "x", 10, "y", 20)') === 10)
OK('SWITCH lazy: skips untaken 1/0', v('=SWITCH(2, 1, 1/0, 2, 5)') === 5)
OK('SWITCH lazy: evaluates taken branch (1/0) → #DIV/0!', v('=SWITCH(1, 1, 1/0, 2, 5)') === '#DIV/0!')
OK('SWITCH too few args → #VALUE!', v('=SWITCH(1, 2)') === '#VALUE!')

// ── Logic: IFERROR / IFNA (scalar + vectorized) ──
OK('IFERROR(1/0,0) → 0', v('=IFERROR(1/0, 0)') === 0)
OK('IFERROR stored #DIV/0! → fallback', v('=IFERROR(B1, -1)') === -1)
OK('IFERROR non-error text passthrough', v('=IFERROR("hello", 0)') === 'hello')
OK('IFNA(#N/A via IFS, fb) → fb', v('=IFNA(IFS(FALSE, 1), -1)') === -1)
OK('IFNA(1/0, fb) → #DIV/0! propagates', v('=IFNA(1/0, -1)') === '#DIV/0!')
OK('IFNA stored #N/A → fallback', v('=IFNA(C1, -1)') === -1)
OK('IFNA stored non-NA → passthrough', v('=IFNA(B1, -1)') === '#DIV/0!')

// IFERROR vectorized via the derived-column path; a column holds a stored
// error string (types are number[] in TS but values carry the literal at runtime).
// NOTE: evaluateFormula takes a formula WITHOUT a leading '='.
const vr = evaluateFormula('IFERROR(A:A, 0)', [{ name: 'A', values: [1, '#DIV/0!', 3] }])
OK('IFERROR vector: ok', vr.ok === true)
OK('IFERROR vector: error position substituted', vr.ok && vr.values[1] === 0)
OK('IFERROR vector: ok positions kept', vr.ok && vr.values[0] === 1 && vr.values[2] === 3)
const vr2 = evaluateFormula('IFNA(A:A, -9)', [{ name: 'A', values: ['#N/A', 5, '#DIV/0!'] }])
OK('IFNA vector: #N/A substituted, other errors kept',
  vr2.ok && vr2.values[0] === -9 && vr2.values[1] === 5 && Number.isNaN(vr2.values[2]))

// ── Date / time ──
OK('DATE(2000,1,1) → 36526', v('=DATE(2000,1,1)') === 36526)
OK('DATE(2023,1,1) → 44927', v('=DATE(2023,1,1)') === 44927)
OK('DATE(2024,2,29) → 45351 (leap)', v('=DATE(2024,2,29)') === 45351)
OK('YEAR(DATE(2024,3,15)) → 2024', v('=YEAR(DATE(2024,3,15))') === 2024)
OK('MONTH(DATE(2024,3,15)) → 3', v('=MONTH(DATE(2024,3,15))') === 3)
OK('DAY(DATE(2024,3,15)) → 15', v('=DAY(DATE(2024,3,15))') === 15)
OK('DATE round-trips with YMD', v('=DATE(YEAR(DATE(2024,3,15)), MONTH(DATE(2024,3,15)), DAY(DATE(2024,3,15)))') === v('=DATE(2024,3,15)'))
OK('TIME(13,5,9) → fraction', near(v('=TIME(13,5,9)'), (13 * 3600 + 5 * 60 + 9) / 86400))
OK('HOUR(TIME(13,5,9)) → 13', v('=HOUR(TIME(13,5,9))') === 13)
OK('MINUTE(TIME(13,5,9)) → 5', v('=MINUTE(TIME(13,5,9))') === 5)
OK('SECOND(TIME(13,5,9)) → 9', v('=SECOND(TIME(13,5,9))') === 9)
// TODAY / NOW: serial numbers, finite, sane epoch.
const tNow = v('=NOW()')
const tToday = v('=TODAY()')
OK('TODAY returns a finite serial', typeof tToday === 'number' && Number.isFinite(tToday) && tToday > 45000)
OK('NOW returns a finite serial >= today', typeof tNow === 'number' && Number.isFinite(tNow) && tNow >= tToday)

// EDATE / EOMONTH (relational checks against DATE — robust to serial offsets)
OK('EDATE(+1) → next month same day', v('=EDATE(DATE(2024,1,15), 1)') === v('=DATE(2024,2,15)'))
OK('EDATE end-of-month clamp (Jan31→Feb29)', v('=EDATE(DATE(2024,1,31), 1)') === v('=DATE(2024,2,29)'))
OK('EDATE(-3) → 3 months earlier', v('=EDATE(DATE(2024,6,15), -3)') === v('=DATE(2024,3,15)'))
OK('EOMONTH(0) → last day of month', v('=EOMONTH(DATE(2024,2,15), 0)') === v('=DATE(2024,2,29)'))
OK('EOMONTH(+1) → last day next month', v('=EOMONTH(DATE(2024,2,15), 1)') === v('=DATE(2024,3,31)'))
OK('EOMONTH(-1) → last day prev month', v('=EOMONTH(DATE(2024,2,15), -1)') === v('=DATE(2024,1,31)'))

// DATEDIF
OK('DATEDIF Y → 3', v('=DATEDIF(DATE(2020,1,1), DATE(2023,1,1), "Y")') === 3)
OK('DATEDIF M → 36', v('=DATEDIF(DATE(2020,1,1), DATE(2023,1,1), "M")') === 36)
OK('DATEDIF D → 1096 (2020 leap)', v('=DATEDIF(DATE(2020,1,1), DATE(2023,1,1), "D")') === 1096)
OK('DATEDIF YM → 5', v('=DATEDIF(DATE(2020,1,15), DATE(2021,6,15), "YM")') === 5)
OK('DATEDIF MD → 0 (same day)', v('=DATEDIF(DATE(2020,1,15), DATE(2020,2,15), "MD")') === 0)
OK('DATEDIF YD → 152 (2020 leap Jan1→Jun1)', v('=DATEDIF(DATE(2020,1,1), DATE(2020,6,1), "YD")') === 152)
OK('DATEDIF end<start → #NUM!', v('=DATEDIF(DATE(2023,1,1), DATE(2020,1,1), "Y")') === '#NUM!')

// WEEKDAY — 2024-03-15 is a Friday.
const fri = v('=DATE(2024,3,15)')
OK('WEEKDAY(type1) Fri → 6', v(`=WEEKDAY(${fri}, 1)`) === 6)
OK('WEEKDAY(type2) Fri → 5', v(`=WEEKDAY(${fri}, 2)`) === 5)
OK('WEEKDAY(type3) Fri → 4', v(`=WEEKDAY(${fri}, 3)`) === 4)
OK('WEEKDAY(type11) Fri → 5', v(`=WEEKDAY(${fri}, 11)`) === 5)
OK('WEEKDAY(type14) Fri → 2', v(`=WEEKDAY(${fri}, 14)`) === 2)
OK('WEEKDAY(type17) Fri → 6', v(`=WEEKDAY(${fri}, 17)`) === 6)
OK('WEEKDAY default type1', v(`=WEEKDAY(${fri})`) === 6)

// DATEVALUE
OK('DATEVALUE("2023-01-01") → 44927', v('=DATEVALUE("2023-01-01")') === 44927)

// ── Engineering ──
OK('CONVERT 1 m → 100 cm', v('=CONVERT(1, "m", "cm")') === 100)
OK('CONVERT 1 km → 1000 m', v('=CONVERT(1, "km", "m")') === 1000)
OK('CONVERT 1 kg → 1000 g', v('=CONVERT(1, "kg", "g")') === 1000)
OK('CONVERT 1 l → 1000 ml', v('=CONVERT(1, "l", "ml")') === 1000)
OK('CONVERT 1 hr → 3600 s', v('=CONVERT(1, "hr", "s")') === 3600)
OK('CONVERT 1 atm → 101325 Pa', v('=CONVERT(1, "atm", "pa")') === 101325)
OK('CONVERT 100 C → 212 F', near(v('=CONVERT(100, "C", "F")'), 212, 1e-9))
OK('CONVERT 32 F → 0 C', v('=CONVERT(32, "F", "C")') === 0)
OK('CONVERT 0 C → 273.15 K', near(v('=CONVERT(0, "C", "K")'), 273.15))
OK('CONVERT wrong category → #N/A', v('=CONVERT(1, "m", "kg")') === '#N/A')
OK('CONVERT unknown unit → #N/A', v('=CONVERT(1, "xyz", "m")') === '#N/A')
OK('ERF(0) → 0', near(v('=ERF(0)'), 0))
OK('ERF(1) ≈ 0.84270079', near(v('=ERF(1)'), 0.8427007929, 1e-6))
OK('ERF(-1) ≈ -0.84270079', near(v('=ERF(-1)'), -0.8427007929, 1e-6))
OK('ERFC(1) ≈ 0.15729921', near(v('=ERFC(1)'), 0.1572992071, 1e-6))
OK('DELTA(3,3) → 1', v('=DELTA(3, 3)') === 1)
OK('DELTA(3,4) → 0', v('=DELTA(3, 4)') === 0)
OK('DELTA(5) → 0 (vs default 0)', v('=DELTA(5)') === 0)
OK('GESTEP(5,4) → 1', v('=GESTEP(5, 4)') === 1)
OK('GESTEP(3,4) → 0', v('=GESTEP(3, 4)') === 0)
OK('GESTEP(-2) → 0 (vs default 0)', v('=GESTEP(-2)') === 0)

console.log(`\nLogic/Date/Engineering: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
