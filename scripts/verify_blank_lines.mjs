// Faithful test: how does the Articler PAGE view (TipTap + tiptap-markdown with
// the real buildExtensions) render blank lines from the SOURCE view?
//
// We parse real markdown strings through the same extension stack the app uses,
// then inspect (a) the resulting ProseMirror doc structure (paragraph count /
// hard breaks) and (b) the markdown round-trip. This answers whether blank
// lines in source become visible empty lines, a single gap, or nothing.
//
// Usage (repo root): node scripts/verify_blank_lines.mjs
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
      `export { Markdown } from 'tiptap-markdown'`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['electron'],
  loader: { '.css': 'empty' },
  logLevel: 'warning',
  write: false,
})
const dir = mkdtempSync(join(tmpdir(), 'blank-'))
const file = join(dir, 'b.mjs')
writeFileSync(file, out.outputFiles[0].text)

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
const expose = (n, v) => { try { Object.defineProperty(globalThis, n, { value: v, configurable: true, writable: true }) } catch {} }
for (const [n, v] of Object.entries({
  window: win, Window: win.Window, document: win.document, navigator: win.navigator,
  DOMParser: win.DOMParser, Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement,
  DocumentFragment: win.DocumentFragment, Text: win.Text, Range: win.Range, Event: win.Event,
  MutationObserver: win.MutationObserver, getComputedStyle: win.getComputedStyle.bind(win),
  requestAnimationFrame: (cb) => 1, cancelAnimationFrame: () => {},
})) expose(n, v)

const { buildExtensions, Editor } = await import(pathToFileURL(file).href)

function parse(md) {
  const host = win.document.createElement('div')
  win.document.body.appendChild(host)
  const editor = new Editor({ extensions: buildExtensions(), element: host, content: md })
  const json = editor.getJSON()
  const paras = json.content.filter((n) => n.type === 'paragraph').length
  const hardBreaks = json.content.flatMap((n) => n.content || []).filter((c) => c.type === 'hardBreak').length
  const md2 = editor.storage.markdown.getMarkdown()
  editor.destroy()
  return { json, paras, hardBreaks, md2 }
}

const cases = {
  'single blank line (a\\n\\nb)': 'a\n\nb',
  'three blank lines (a\\n\\n\\n\\n\\nb)': 'a\n\n\n\nb',
  'no blank line, soft newline (a\\nb)': 'a\nb',
  'trailing blank lines': 'a\n\n\n',
  'leading blank lines': '\n\n\na',
  'blank line between list items': '- x\n\n- y',
}

for (const [name, md] of Object.entries(cases)) {
  try {
    const r = parse(md)
    const paraTypes = r.json.content.map((n) => n.type).join(',')
    console.log(`\n### ${name}`)
    console.log(`  source repr : ${JSON.stringify(md)}`)
    console.log(`  doc nodes   : [${paraTypes}]  (paragraphs=${r.paras}, hardBreaks=${r.hardBreaks})`)
    console.log(`  round-trip  : ${JSON.stringify(r.md2)}`)
  } catch (e) {
    console.log(`\n### ${name}  ERROR: ${e.message}`)
  }
}
rmSync(dir, { recursive: true, force: true })
