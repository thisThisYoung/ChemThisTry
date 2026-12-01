// Empty-paragraph round-trip: reproduce the bug + probe candidate fixes.
//
// Page-view "blank line" = an empty ProseMirror paragraph (<p></p>). Markdown
// has NO representation for an empty paragraph, so tiptap-markdown serialises
// it to nothing and the parser drops it. We verify:
//   1. the bug: empty paragraph between A and B is lost on source round-trip
//   2. candidate sentinels that survive round-trip:
//      - hardBreak-only paragraph
//      - zero-width space  (\u200b)
//      - non-breaking space (\u00a0)
//
// Usage (repo root): node scripts/verify_empty_paragraph_rt.mjs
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
  bundle: true, format: 'esm', platform: 'node', external: ['electron'],
  loader: { '.css': 'empty' }, logLevel: 'warning', write: false,
})
const dir = mkdtempSync(join(tmpdir(), 'emptyp-'))
const file = join(dir, 'b.mjs')
writeFileSync(file, out.outputFiles[0].text)

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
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

function roundTrip(jsonDoc) {
  const h1 = win.document.createElement('div'); win.document.body.appendChild(h1)
  const e1 = new Editor({ extensions: buildExtensions(), element: h1, content: jsonDoc })
  const md = e1.storage.markdown.getMarkdown()
  e1.destroy()
  const h2 = win.document.createElement('div'); win.document.body.appendChild(h2)
  const e2 = new Editor({ extensions: buildExtensions(), element: h2, content: md })
  const back = e2.getJSON()
  e2.destroy()
  const paras = back.content.map((n) => {
    if (n.type !== 'paragraph') return n.type
    const c = n.content || []
    if (c.length === 0) return 'empty'
    return c.map((x) => x.type === 'hardBreak' ? '<br>' : JSON.stringify(x.text)).join('')
  })
  return { md, paras }
}

const ZWSP = '​' // \u200b
const NBSP = ' '   // \u00a0

const cases = {
  'empty paragraph between A and B': {
    type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'A' }] },
      { type: 'paragraph' },
      { type: 'paragraph', content: [{ type: 'text', text: 'B' }] },
    ],
  },
  'two empty paragraphs between A and B': {
    type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'A' }] },
      { type: 'paragraph' }, { type: 'paragraph' },
      { type: 'paragraph', content: [{ type: 'text', text: 'B' }] },
    ],
  },
  'hardBreak-only paragraph between A and B': {
    type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'A' }] },
      { type: 'paragraph', content: [{ type: 'hardBreak' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'B' }] },
    ],
  },
  'ZWSP paragraph between A and B': {
    type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'A' }] },
      { type: 'paragraph', content: [{ type: 'text', text: ZWSP }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'B' }] },
    ],
  },
  'NBSP paragraph between A and B': {
    type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'A' }] },
      { type: 'paragraph', content: [{ type: 'text', text: NBSP }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'B' }] },
    ],
  },
}

for (const [name, doc] of Object.entries(cases)) {
  try {
    const r = roundTrip(doc)
    console.log(`\n### ${name}`)
    console.log(`  serialized : ${JSON.stringify(r.md)}`)
    console.log(`  reparsed   : [${r.paras.join(', ')}]`)
  } catch (e) {
    console.log(`\n### ${name}  ERROR: ${e.message}`)
  }
}
rmSync(dir, { recursive: true, force: true })
