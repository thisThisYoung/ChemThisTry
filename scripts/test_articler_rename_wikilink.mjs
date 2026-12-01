/**
 * Headless regression for #1242 — renaming a document in the Project Explorer
 * (or via the articler) must also rewrite every `[[oldName]]` wiki-link that
 * referenced it, so the back-links stay valid in both places.
 *
 * This exercises the PURE `renameWikilinks` helper (the store's `renameDoc`
 * calls it); matching is case-insensitive and fenced code blocks are skipped.
 *
 * Run: node scripts/test_articler_rename_wikilink.mjs
 */
import { build } from 'esbuild'
import { rmSync, mkdtempSync } from 'node:fs'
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
const outDir = mkdtempSync(join(tmpdir(), 'ctt-rename-wl-'))
const outfile = join(outDir, 'bundle.mjs')
await build({
  stdin: {
    contents: [
      `export { renameWikilinks, useProjectStore } from './src/store/projectStore.ts'`,
    ].join('\n'),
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

const { renameWikilinks, useProjectStore } = await import(pathToFileURL(outfile).href)

console.log('── renameWikilinks ──')
// 1. basic replacement
check('basic replace', renameWikilinks('see [[Alpha]] now', 'Alpha', 'Beta') === 'see [[Beta]] now')
// 2. case-insensitive target (link written lowercase)
check('target case-insensitive', renameWikilinks('see [[alpha]] now', 'Alpha', 'Beta') === 'see [[Beta]] now')
// 3. case-insensitive old-name argument
check('oldName case-insensitive', renameWikilinks('[[Alpha]]', 'alpha', 'Beta') === '[[Beta]]')
// 4. preserves new name casing exactly
check('new name casing kept', renameWikilinks('[[alpha]]', 'Alpha', 'My Doc') === '[[My Doc]]')
// 5. non-matching link untouched
check('non-matching untouched', renameWikilinks('[[Gamma]] x', 'Alpha', 'Beta') === '[[Gamma]] x')
// 6. multiple occurrences, mixed case
check('multiple occurrences', renameWikilinks('[[Alpha]] and [[alpha]]', 'Alpha', 'Beta') === '[[Beta]] and [[Beta]]')
// 7. skips fenced code blocks
const fenced = [
  'before [[Alpha]] after',
  '```',
  'const x = "[[Alpha]]" // code, inert',
  '```',
  'outside [[Alpha]] end',
].join('\n')
const fencedExpected = [
  'before [[Beta]] after',
  '```',
  'const x = "[[Alpha]]" // code, inert',
  '```',
  'outside [[Beta]] end',
].join('\n')
check('skips fenced code block', renameWikilinks(fenced, 'Alpha', 'Beta') === fencedExpected)
// 8. optional alias preserved (future-proofing; dialect has none today)
check('alias preserved', renameWikilinks('[[Alpha|label]]', 'Alpha', 'Beta') === '[[Beta|label]]')
// 9. same name is a no-op
check('same name no-op', renameWikilinks('[[Alpha]]', 'Alpha', 'Alpha') === '[[Alpha]]')
// 10. empty old name returns unchanged
check('empty old name no-op', renameWikilinks('[[Alpha]]', '', 'Beta') === '[[Alpha]]')
// 11. indented link still matched
check('indented link matched', renameWikilinks('  - [[Alpha]]', 'Alpha', 'Beta') === '  - [[Beta]]')

// ── Integration: the store's `renameDoc` rewrites `[[oldName]]` across every
//    article's `mdText` (incl. the renamed doc itself), case-insensitively, and
//    leaves non-article docs (e.g. canvas `content`) untouched (#1242). ──
console.log('── renameDoc integration ──')
useProjectStore.setState({
  docs: {
    a: { id: 'a', type: 'article', name: 'Alpha', mdText: 'see [[Alpha]] and [[Beta]]', modified: false, createdAt: 1, folderId: null },
    b: { id: 'b', type: 'article', name: 'Beta', mdText: 'ref [[ALPHA]] here', modified: false, createdAt: 2, folderId: null },
    c: { id: 'c', type: 'canvas', name: 'Canvas', content: '{"a":1}', mdText: '[[Alpha]] in canvas content', modified: false, createdAt: 3, folderId: null },
  },
})
useProjectStore.getState().renameDoc('a', 'AlphaX')
const docs = useProjectStore.getState().docs
check('doc a renamed', docs.a.name === 'AlphaX')
check('doc a self-link updated', docs.a.mdText === 'see [[AlphaX]] and [[Beta]]', docs.a.mdText)
check('doc b case-insensitive link updated', docs.b.mdText === 'ref [[AlphaX]] here', docs.b.mdText)
check('canvas doc mdText NOT touched', docs.c.mdText === '[[Alpha]] in canvas content', docs.c.mdText)

rmSync(outDir, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
