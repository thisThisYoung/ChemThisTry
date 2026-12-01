// Verification for the Articler page-mode clipboard dual-format behaviour
// (./clipboard.ts + extensions.ts `ArticlerClipboard` + `transformCopiedText:
// false`, 2026-09-29 user request: right-click menu + Ctrl/Cmd+Shift+C / +V):
//
//   A. "Copy as Markdown" writes the page's Markdown *source* to the clipboard
//      (`# Hello`, `**world**` — clean, NOT escaped). Asserted by mocking
//      `navigator.clipboard.write` and reading back the `text/plain` blob.
//   B. "Paste as Markdown" reads clipboard plain text and renders it as
//      formatted content (heading + bold nodes). Asserted via the editor's
//      HTML containing `<h1` and `<strong`.
//   C. Regression: literal paste (`insertLiteralText`) still inserts plain
//      paragraphs (no `<h1>`/`<strong>`), so pasted Markdown stays literal in
//      the page view.
//
// Method: bundle `buildExtensions` + `Editor` + the clipboard helpers with
// esbuild, mount in jsdom, mock the Clipboard API, and assert.
//
// Usage (repo root): node scripts/verify_articler_clipboard_modes.mjs
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()

const built = await build({
  stdin: {
    contents: [
      `export { buildExtensions } from './src/plugins/articler/extensions.ts'`,
      `export { Editor } from '@tiptap/core'`,
      `export { copyAsMarkdown, pasteAsMarkdown, insertLiteralText } from './src/plugins/articler/clipboard.ts'`,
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
const dir = mkdtempSync(join(tmpdir(), 'articler-clip-'))
const bundleFile = join(dir, 'bundle.mjs')
writeFileSync(bundleFile, built.outputFiles[0].text)

const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
win.requestAnimationFrame = () => 0
win.cancelAnimationFrame = () => {}
const expose = (n, v) => {
  try {
    Object.defineProperty(globalThis, n, { value: v, configurable: true, writable: true })
  } catch {
    /* keep host global */
  }
}
for (const n of ['window', 'document', 'navigator', 'DOMParser', 'Node', 'Element', 'HTMLElement', 'DocumentFragment', 'Text', 'Range', 'Event', 'MutationObserver', 'getSelection']) {
  expose(n, n === 'window' ? win : win[n])
}
expose('getComputedStyle', win.getComputedStyle.bind(win))
expose('requestAnimationFrame', () => 0)
expose('cancelAnimationFrame', () => {})

// ClipboardItem is not a Node global; provide a minimal mock so `write`
// can capture the written blobs. `Blob` already exists in Node 22.
globalThis.ClipboardItem = class {
  constructor(data) {
    this.data = data
  }
}

// Mutable mock clipboard state, driven per-test.
let mockReadText = ''
const written = { text: null }
const mockClipboard = {
  write: async (items) => {
    const it = items[0]
    written.text = await it.data['text/plain'].text()
  },
  writeText: async (s) => {
    written.text = s
  },
  readText: async () => mockReadText,
  read: async () => [
    {
      types: ['text/plain'],
      getType: async () => new Blob([mockReadText]),
    },
  ],
}
// Expose the mock via the same `navigator` global the bundle reads.
Object.defineProperty(win.navigator, 'clipboard', {
  value: mockClipboard,
  configurable: true,
})

const { buildExtensions, Editor, copyAsMarkdown, pasteAsMarkdown, insertLiteralText } =
  await import(pathToFileURL(bundleFile).href)

const results = []
const check = (name, pass, detail = '') => results.push({ name, pass, detail })

// ── A. Copy as Markdown writes clean source ───────────────────────────────
{
  const editor = new Editor({
    element: win.document.getElementById('host'),
    extensions: buildExtensions(),
    content: '',
  })
  // Formatting nodes serialise to CLEAN markdown (# / **), not escaped.
  editor.commands.setContent('# Hello\n\n**world**')
  written.text = null
  await copyAsMarkdown(editor)
  const md = written.text ?? ''
  check('copyAsMarkdown wrote heading (# Hello)', md.includes('# Hello'), `md=${JSON.stringify(md)}`)
  check('copyAsMarkdown wrote bold (**world**)', md.includes('**world**'), `md=${JSON.stringify(md)}`)
  // Ensure it is NOT escaped (`\#` would be wrong for "copy as markdown").
  check('copyAsMarkdown not escaped (no \\#)', !md.includes('\\# Hello'), `md=${JSON.stringify(md)}`)
  editor.destroy()
}

// ── B. Paste as Markdown renders formatted content ────────────────────────
{
  const editor = new Editor({
    element: win.document.getElementById('host'),
    extensions: buildExtensions(),
    content: '',
  })
  mockReadText = '# Pasted heading\n\nThis is **bold** and *italic*.'
  written.text = null
  await pasteAsMarkdown(editor)
  const html = editor.getHTML()
  check('pasteAsMarkdown rendered a heading', html.includes('<h1'), `html=${html}`)
  check('pasteAsMarkdown rendered bold', html.includes('<strong'), `html=${html}`)
  check('pasteAsMarkdown rendered italic', html.includes('<em'), `html=${html}`)
  editor.destroy()
}

// ── C. Regression: literal paste stays literal (no <h1>/<strong>) ─────────
{
  const editor = new Editor({
    element: win.document.getElementById('host'),
    extensions: buildExtensions(),
    content: '',
  })
  const view = editor.view
  const md = '# Title\n\n**bold**'
  insertLiteralText(view, md)
  const out = editor.storage.markdown.getMarkdown()
  check('literal paste: no rendered <h1>', !out.includes('<h1'), `out=${JSON.stringify(out)}`)
  check('literal paste: no rendered <strong>', !out.includes('<strong'), `out=${JSON.stringify(out)}`)
  check('literal paste: heading escaped (\\# Title)', out.includes('\\# Title'), `out=${JSON.stringify(out)}`)
  editor.destroy()
}

rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
for (const r of results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
