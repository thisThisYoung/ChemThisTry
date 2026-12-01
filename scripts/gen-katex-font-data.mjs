// Regenerate src/plugins/articler/export/pdfFonts.ts — embeds the 20 KaTeX
// woff2 fonts as literal base64 data URLs so the Articler PDF print HTML is
// fully self-contained in DEV, web and Electron builds alike (Vite only
// inlines assets at BUILD time; dev-mode URLs would not survive being baked
// into a standalone print document).
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join, basename } from 'node:path'

const FONT_DIR = join(process.cwd(), 'node_modules/katex/dist/fonts')
const OUT = join(process.cwd(), 'src/plugins/articler/export/pdfFonts.ts')

const files = readdirSync(FONT_DIR).filter((f) => f.endsWith('.woff2')).sort()
if (files.length !== 20) {
  throw new Error(`expected 20 KaTeX woff2 fonts, found ${files.length}`)
}

let consts = ''
const mapEntries = []
files.forEach((f, i) => {
  const data = 'data:font/woff2;base64,' + readFileSync(join(FONT_DIR, f)).toString('base64')
  consts += `const f${i} =\n  '${data}'\n\n`
  mapEntries.push(`  '${basename(f, '.woff2')}': f${i},`)
})

const out = `/**
 * GENERATED FILE — do not edit by hand. Run \`node scripts/gen-katex-font-data.mjs\`.
 *
 * KaTeX webfonts embedded as literal base64 data URLs (see the generator
 * script for rationale: Vite dev mode never inlines assets, and the Articler
 * PDF print HTML must be fully self-contained in every runtime — dev server,
 * web build, Electron file://). printHtml.ts rewrites
 * \`url(fonts/<name>.woff2)\` in katex.min.css to these data URLs by key.
 */

${consts}/** Font base name (as used in \`url(fonts/<name>.woff2)\`) -> data URL. */
export const KATEX_FONT_DATA: Record<string, string> = {
${mapEntries.join('\n')}
}
`
writeFileSync(OUT, out)
console.log(`wrote ${OUT} (${files.length} fonts, ${(out.length / 1024).toFixed(0)} KB)`)
