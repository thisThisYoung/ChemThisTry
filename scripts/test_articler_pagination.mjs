/**
 * Headless regression for Articler auto-pagination (#1109):
 * `computePageLayout` is a pure function, so the paging rules are asserted
 * without a DOM — seam placement, margins, oversized-block overflow and
 * manual `---` breaks.
 *
 * Run: node scripts/test_articler_pagination.mjs
 */
import { build } from 'esbuild'
import { writeFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

let pass = 0
let fail = 0
function check(name, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`  ok  ${name}`)
  } else {
    fail++
    console.error(`FAIL  ${name}${detail ? ' — ' + detail : ''}`)
  }
}

const ROOT = process.cwd()
const outDir = mkdtempSync(join(tmpdir(), 'ctt-pagination-'))
const outfile = join(outDir, 'bundle.mjs')
await build({
  stdin: {
    contents: `export { computePageLayout, layoutSignature, paginateProse } from './src/plugins/articler/pagination.ts'`,
    resolveDir: ROOT,
    loader: 'tsx',
  },
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  define: { __CTT_WEB__: 'false', global: 'globalThis' },
  external: ['electron'],
  logLevel: 'warning',
})
const { computePageLayout, layoutSignature } = await import(pathToFileURL(outfile).href)

// A4-ish geometry: 500px usable per page, 36px seam between sheets.
const GEO = { contentH: 500, pageH: 1123, gap: 36 }

console.log('── computePageLayout ──')
{
  // 1. Short content stays on one page.
  const r = computePageLayout([{ top: 0, h: 100 }], GEO)
  check('single small block: 1 page, no seams', r.pages === 1 && r.seams.length === 0)
}
{
  // 2. Second block crosses the bottom → seam with a computed margin.
  const r = computePageLayout(
    [
      { top: 0, h: 300 },
      { top: 300, h: 300 },
    ],
    GEO,
  )
  check('overflow block: 2 pages', r.pages === 2)
  check('seam before block 1', r.seams.length === 1 && r.seams[0].index === 1)
  check('seam margin lands on next content top', r.seams[0].margin === 1123 + 36 - 300, `got ${r.seams[0].margin}`)
  check('page starts track pages', r.pageStarts.join(',') === '0,1')
}
{
  // 3. A block exactly filling the page does NOT break.
  const r = computePageLayout(
    [
      { top: 0, h: 250 },
      { top: 250, h: 250 },
    ],
    GEO,
  )
  check('block exactly filling the page: no seam', r.pages === 1 && r.seams.length === 0)
}
{
  // 4. Even flow: 5 blocks of 100px exactly fill page 1 (500 <= 500),
  //    block 5 crosses → seam; each page holds exactly 5 blocks.
  const blocks = Array.from({ length: 12 }, (_, i) => ({ top: i * 100, h: 100 }))
  const r = computePageLayout(blocks, GEO)
  check('even flow: 3 pages', r.pages === 3, `got ${r.pages}`)
  check('seams at blocks 5 and 10', r.seams.map((s) => s.index).join(',') === '5,10', r.seams.map((s) => s.index).join(','))
  check('page starts 0/5/10', r.pageStarts.join(',') === '0,5,10', r.pageStarts.join(','))
  // Every seam lands its block on the next sheet's content top: stride 1159.
  check(
    'seam margins land on next content top',
    r.seams.every((s) => s.margin === 1159 - 500),
    r.seams.map((s) => s.margin).join(','),
  )
}
{
  // 4b. Long flow: 30 blocks → 6 pages, a seam every 5 blocks.
  const blocks = Array.from({ length: 30 }, (_, i) => ({ top: i * 100, h: 100 }))
  const r = computePageLayout(blocks, GEO)
  check('long flow: 6 pages', r.pages === 6, `got ${r.pages}`)
  check('seams at blocks 5/10/15/20/25', r.seams.map((s) => s.index).join(',') === '5,10,15,20,25', r.seams.map((s) => s.index).join(','))
  check('all margins land on next content top', r.seams.every((s) => s.margin === 1159 - 500), r.seams.map((s) => s.margin).join(','))
  check('page starts 0/5/10/15/20/25', r.pageStarts.join(',') === '0,5,10,15,20,25', r.pageStarts.join(','))
}
{
  // 5. Oversized block (taller than a page) overflows and opens sheets
  //    behind it instead of looping.
  const r = computePageLayout(
    [
      { top: 0, h: 100 },
      { top: 100, h: 1200 },
    ],
    GEO,
  )
  check('oversized block: no seam on it', r.seams.length === 0)
  check('oversized block spans 2 pages', r.pages === 2, `got ${r.pages}`)
  check('oversized block is the start of page 2', r.pageStarts.join(',') === '0,1')
  check('oversized block marks the crossed boundary', r.overflowPages.join(',') === '0', r.overflowPages.join(','))
}
{
  // 6. Manual break (`---` hr) forces the NEXT block onto a new page.
  const r = computePageLayout(
    [
      { top: 0, h: 100 },
      { top: 100, h: 100 },
    ],
    GEO,
    [0],
  )
  check('forced break: 2 pages', r.pages === 2)
  check('forced break seam before block 1', r.seams[0]?.index === 1)
  check('forced break margin', r.seams[0].margin === 1159 - 100, `got ${r.seams[0].margin}`)
}
{
  // 7. Forced break right after a full page: next block is already at the
  //    top of a fresh page — no extra seam, no empty sheet.
  const r = computePageLayout(
    [
      { top: 0, h: 500 },
      { top: 500, h: 0 }, // hr itself
      { top: 500, h: 100 },
    ],
    GEO,
    [1],
  )
  check('hr after full page: block starts page 2 with a seam', r.pages === 2 && r.seams[0]?.index === 2)
  check('hr block margin lands on page 2 content top', r.seams[0].margin === 1159 - 500, `got ${r.seams[0].margin}`)
}
{
  // 8. Empty document.
  const r = computePageLayout([], GEO)
  check('empty document: 1 page, no seams', r.pages === 1 && r.seams.length === 0)
}
{
  // 9. Signature is stable for identical layouts (ResizeObserver loop guard).
  const blocks = Array.from({ length: 8 }, (_, i) => ({ top: i * 100, h: 100 }))
  const a = computePageLayout(blocks, GEO)
  const b = computePageLayout(blocks, GEO)
  check('layoutSignature stable', layoutSignature(a) === layoutSignature(b))
}
{
  // 10. Zero/degenerate content height: never divide into pages.
  const r = computePageLayout([{ top: 0, h: 100 }], { ...GEO, contentH: 0 })
  check('degenerate geometry: 1 page', r.pages === 1 && r.seams.length === 0)
}
{
  // 11. Seam-margin compensation (#1184): the spacer un-collapses the pair's
  //     vertical margins, so the spacer height must shave `min(prevMb, myMt)`
  //     off the raw page-top margin or the block lands that much past the
  //     content bottom (the "text crosses the corner marks" bug).
  const r = computePageLayout(
    [
      { top: 0, h: 300, mt: 0, mb: 10 },
      { top: 310, h: 300, mt: 10, mb: 10 },
    ],
    GEO,
  )
  check('margin-aware seam: 2 pages', r.pages === 2)
  check(
    'seam spacer shaves the collapsed margin',
    r.seams[0].margin === 1159 - 310 - 10,
    `got ${r.seams[0].margin}`,
  )
}
{
  // 11b. Asymmetric margins: the collapse amount is the SMALLER of the two
  //      (that is what the seam-free flow collapsed to).
  const r = computePageLayout(
    [
      { top: 0, h: 300, mt: 0, mb: 4 },
      { top: 304, h: 300, mt: 12, mb: 4 },
    ],
    GEO,
  )
  check(
    'asymmetric margins shave min(prevMb, mt)',
    r.seams[0].margin === 1159 - 304 - 4,
    `got ${r.seams[0].margin}`,
  )
}

rmSync(outDir, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
