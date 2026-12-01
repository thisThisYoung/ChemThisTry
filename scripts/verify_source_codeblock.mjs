// Verify that a fenced code block renders as a `cm-codeblock-widget` in the
// source (CodeMirror) editor once `codeBlockField()` is registered.
//
// Usage (repo root): node scripts/verify_source_codeblock.mjs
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
      `export { EditorView } from '@codemirror/view'`,
      `export { EditorState } from '@codemirror/state'`,
      `export { markdown, markdownLanguage } from '@codemirror/lang-markdown'`,
      `export { editorTheme, mouseSelectingField, collapseOnSelectionFacet, codeBlockField } from 'codemirror-live-markdown'`,
    ].join('\n'),
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', external: ['electron'],
  loader: { '.css': 'empty' }, logLevel: 'warning', write: false,
})
const dir = mkdtempSync(join(tmpdir(), 'src-cb-'))
const file = join(dir, 'b.mjs')
writeFileSync(file, out.outputFiles[0].text)

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
const win = dom.window
const expose = (n, v) => { try { Object.defineProperty(globalThis, n, { value: v, configurable: true, writable: true }) } catch {} }
for (const [n, v] of Object.entries({
  window: win, Window: win.Window, document: win.document, navigator: win.navigator,
  DOMParser: win.DOMParser, Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement,
  DocumentFragment: win.DocumentFragment, Text: win.Text, Range: win.Range, Event: win.Event,
  KeyboardEvent: win.KeyboardEvent, MutationObserver: win.MutationObserver,
  getComputedStyle: win.getComputedStyle.bind(win), requestAnimationFrame: (cb) => 1, cancelAnimationFrame: () => {},
  navigator: { ...win.navigator, clipboard: { writeText: async () => {} } },
})) expose(n, v)

const { EditorView, EditorState, markdown, markdownLanguage, editorTheme, mouseSelectingField, collapseOnSelectionFacet, codeBlockField } =
  await import(pathToFileURL(file).href)

const results = []
const check = (name, pass, detail = '') => results.push({ name, pass, detail })

// WITHOUT codeBlockField — baseline: raw text, no widget.
{
  const host = win.document.createElement('div')
  const doc = '# 一级标题\n\n正文\n\n```\n代码块\n```\n\n结尾'
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: doc.length }, // caret at end, outside the code block
      extensions: [markdown({ base: markdownLanguage }), editorTheme, mouseSelectingField, collapseOnSelectionFacet.of(true)],
    }),
    parent: host,
  })
  await new Promise((r) => setTimeout(r, 0))
  const widget = host.querySelector('.cm-codeblock-widget')
  check('baseline: no widget without codeBlockField', widget === null,
    `widget=${widget ? 'present (unexpected)' : 'absent'}`)
  view.destroy()
}

// WITH codeBlockField — should render the widget.
{
  const host = win.document.createElement('div')
  const doc = '# 一级标题\n\n正文\n\n```\n代码块\n```\n\n结尾'
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: doc.length }, // caret at end, outside the code block
      extensions: [markdown({ base: markdownLanguage }), editorTheme, mouseSelectingField, collapseOnSelectionFacet.of(true), codeBlockField({ defaultLanguage: '' })],
    }),
    parent: host,
  })
  await new Promise((r) => setTimeout(r, 0))
  const widget = host.querySelector('.cm-codeblock-widget')
  const hasCode = widget && widget.textContent.includes('代码块')
  check('code block renders as .cm-codeblock-widget', widget !== null,
    `widget=${widget ? 'present' : 'absent'}`)
  check('widget contains the code text (代码块)', !!hasCode,
    `text=${widget ? JSON.stringify(widget.textContent.slice(0, 20)) : 'n/a'}`)
  check('widget has a copy button', !!widget && !!widget.querySelector('.cm-codeblock-copy'), '')
  // The rendered (non-editing) widget must NOT show the ``` fence format
  // symbols at all — a clean code block only. (User complaint: "还会显示
  // ``` 这些格式符号" — i.e. wants no backticks in the display.)
  const FENCE = '```'
  check('widget shows no ``` format symbols', !!widget && !widget.textContent.includes(FENCE),
    `body=${widget ? JSON.stringify(widget.textContent.slice(0, 30)) : 'n/a'}`)
  // Also assert the widget body never contains a spurious "text" language label.
  check('widget body has no spurious "text" language', !!widget && !/```text/.test(widget.textContent),
    `body=${widget ? JSON.stringify(widget.textContent.slice(0, 30)) : 'n/a'}`)
  view.destroy()
}

for (const r of results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
rmSync(dir, { recursive: true, force: true })
console.log(`\n  ${results.filter((r) => r.pass).length}/${results.length} passed\n`)
process.exit(results.some((r) => !r.pass) ? 1 : 0)
