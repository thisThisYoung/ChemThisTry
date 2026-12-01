// Probe: what DOM does the page editor actually produce for a heading, and for
// a heading with the bold mark? Pure jsdom (no CSS computed styles), so this
// only proves the STRUCTURE — whether a heading is <h2> and whether bold wraps
// text in <strong>. Run with the managed node:
//   node scripts/probe_heading_dom.mjs
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()
const out = await build({
  stdin: {
    contents: [
      `export { buildExtensions } from './src/plugins/articler/extensions.ts'`,
      `export { Editor } from '@tiptap/core'`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['electron'],
  logLevel: 'warning',
  write: false,
})
const dir = mkdtempSync(join(tmpdir(), 'probe-h-'))
const file = join(dir, 'bundle.mjs')
writeFileSync(file, out.outputFiles[0].text)

const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
function expose(name, value) {
  try {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  } catch {}
}
win.document.documentElement.style.height = '100%'
for (const n of ['window','document','navigator','DOMParser','XMLSerializer','Node','Element','HTMLElement','HTMLDivElement','HTMLParagraphElement','DocumentFragment','Text','Range','Event','CustomEvent','KeyboardEvent','MouseEvent','MutationObserver']) expose(n, win[n])
expose('getComputedStyle', win.getComputedStyle.bind(win))
expose('requestAnimationFrame', (cb) => win.setTimeout(() => cb(Date.now()), 16))
expose('cancelAnimationFrame', (id) => win.clearTimeout(id))
expose('matchMedia', () => ({ matches: false, addEventListener(){}, removeEventListener(){}, addListener(){}, removeListener(){} }))

const { buildExtensions, Editor } = await import(pathToFileURL(file).href)

const host = win.document.getElementById('host')
const editor = new Editor({ element: host, extensions: buildExtensions(), content: '' })

function show(label) {
  console.log(`\n=== ${label} ===`)
  console.log('getHTML:', editor.getHTML())
  console.log('JSON  :', JSON.stringify(editor.getJSON()))
}

// 1. A plain heading
editor.commands.setContent('# 一级标题', false)
show('plain heading "# 一级标题"')

// 2. Toggle bold over the whole heading, then inspect
editor.commands.selectAll()
editor.chain().focus().toggleBold().run()
show('after toggleBold on the heading')

// 3. Toggle bold OFF again
editor.commands.selectAll()
editor.chain().focus().toggleBold().run()
show('after toggleBold again (off)')

// 4. Body paragraph bold for comparison
editor.commands.setContent('普通正文 **加粗**', false)
show('body paragraph with bold')

editor.destroy()
rmSync(dir, { recursive: true, force: true })
