/**
 * One-off repro (#1244 follow-up 3): the user's all-inline-styles line
 *   正文<sup>上标</sup><sub>下标</sub>**加粗***斜体*~~删除线~~<u>下划线</u>==高亮==
 *   `行内代码`$行内公式$ aaaa…
 * exported to Word shows literal "$" text and a weird split. Repro:
 *   1. headless Editor parses the exact markdown line → dump getJSON()
 *   2. pmToDocx → word/document.xml → dump the paragraph XML
 * Run: node scripts/repro_mathline_export.mjs
 */
import { build } from 'esbuild'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')

const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
globalThis.window = win
globalThis.document = win.document
globalThis.DOMParser = win.DOMParser
globalThis.Node = win.Node
globalThis.Element = win.Element
globalThis.HTMLElement = win.HTMLElement
globalThis.Text = win.Text
globalThis.DocumentFragment = win.DocumentFragment
globalThis.MutationObserver = win.MutationObserver
globalThis.ResizeObserver = win.ResizeObserver ?? class { observe() {} unobserve() {} disconnect() {} }
globalThis.Window = win.Window
globalThis.Event = win.Event
globalThis.CustomEvent = win.CustomEvent
globalThis.localStorage = win.localStorage
globalThis.getComputedStyle = win.getComputedStyle
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
globalThis.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} })

const ROOT = process.cwd()
const outDir = mkdtempSync(join(tmpdir(), 'ctt-mathline-repro-'))
const outfile = join(outDir, 'bundle.mjs')
await build({
  stdin: {
    contents: [
      `export { pmToDocx } from './src/plugins/articler/export/exportDocx.ts'`,
      `export { buildExtensions } from './src/plugins/articler/extensions.ts'`,
      `export { Editor } from '@tiptap/core'`,
      `export { default as JSZip } from '${require.resolve('jszip', {
        paths: [join(ROOT, 'node_modules/docx')],
      })}'`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'tsx',
  },
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  define: { __CTT_WEB__: 'false', global: 'globalThis' },
  external: ['electron', 'jsdom'],
  jsx: 'automatic',
  logLevel: 'warning',
})

const { pmToDocx, buildExtensions, Editor, JSZip } = await import(pathToFileURL(outfile).href)

const MD = process.argv[2] ??
  '正文<sup>上标</sup><sub>下标</sub>**加粗***斜体*~~删除线~~<u>下划线</u>==高亮== `行内代码`$行内公式$ ' +
  'a'.repeat(44)

console.log('── input markdown ──')
console.log(MD)

const el = win.document.createElement('div')
win.document.body.appendChild(el)
const editor = new Editor({ element: el, extensions: buildExtensions(''), content: MD })
const json = editor.getJSON()

console.log('\n── parsed PM JSON (first paragraph, inline nodes) ──')
const para = json.content?.[0]
for (const n of para?.content ?? []) {
  console.log(
    JSON.stringify({
      type: n.type,
      text: n.text,
      marks: (n.marks ?? []).map((m) => m.type),
      tex: n.attrs?.tex,
    }),
  )
}

console.log('\n── getMarkdown round-trip ──')
console.log(editor.storage.markdown?.getMarkdown?.() ?? '(no markdown storage)')

// Export → document.xml
const docJson = { type: 'doc', content: [para] }
const layout = {
  pageSize: 'A4',
  margins: { top: 25, right: 20, bottom: 25, left: 20 },
  pageBreakOnHr: true,
}
const blob = await pmToDocx(docJson, { title: 'repro' }, layout)
const buf = Buffer.from(await blob.arrayBuffer())
const zip = await JSZip.loadAsync(buf)
const xml = await zip.file('word/document.xml').async('string')
writeFileSync(join(outDir, 'document.xml'), xml)
console.log('\n── document.xml written to ' + join(outDir, 'document.xml') + ' ──')
// Print the body region around 正文
const i = xml.indexOf('正文')
console.log(xml.slice(Math.max(0, i - 1500), i + 3000))
process.exit(0)
