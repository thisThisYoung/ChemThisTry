// Verify the Tab/indent fixes:
//   (a) page view: Tab on a task/done item SINKS (nests) it instead of
//       traversing focus to the checkbox; Shift+Tab LIFTS it back.
//   (b) source view: one Tab press inserts 4 spaces (not the 2-space default).
//
// Usage (repo root): node scripts/verify_tab_indent.mjs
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
      `export { EditorView, keymap } from '@codemirror/view'`,
      `export { indentUnit } from '@codemirror/language'`,
      `export { indentWithTab, indentMore } from '@codemirror/commands'`,
      `export { EditorState } from '@codemirror/state'`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', external: ['electron'],
  loader: { '.css': 'empty' }, logLevel: 'warning', write: false,
})
const dir = mkdtempSync(join(tmpdir(), 'tab-'))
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
})) expose(n, v)

const { buildExtensions, Editor, EditorView, indentUnit, indentWithTab, indentMore, EditorState, keymap } =
  await import(pathToFileURL(file).href)

const results = []
const check = (name, pass, detail = '') => results.push({ name, pass, detail })

// Count nodes of a given type anywhere in the doc JSON (recursive).
const countNodes = (json, type) => {
  let n = 0
  const walk = (node) => {
    if (node.type === type) n++
    ;(node.content || []).forEach(walk)
  }
  walk(json)
  return n
}

// ── (a) page-view Tab sink/lift on a task list ───────────────────────────
{
  const host = win.document.createElement('div'); win.document.body.appendChild(host)
  const editor = new Editor({
    extensions: buildExtensions(),
    element: host,
    content: '- [ ] a\n- [ ] b',
  })
  // Caret inside the SECOND task item ("b") so sink has a previous sibling.
  let target = null
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'paragraph' && node.textContent === 'b') target = pos + 1
  })
  editor.commands.setTextSelection(target)

  const before = countNodes(editor.getJSON(), 'taskList')
  // Press Tab on the editor DOM — ProseMirror's keydown handler maps it to the
  // 'Tab' keymap binding (our sink command).
  const ev = new win.KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, which: 9, bubbles: true, cancelable: true })
  editor.view.dom.dispatchEvent(ev)

  const afterSink = countNodes(editor.getJSON(), 'taskList')
  // Sinking "b" under "a" creates a 2nd (nested) taskList.
  check('page Tab on task item nests it (no focus jump)', afterSink === before + 1,
    `taskListCount before=${before} after=${afterSink}`)

  // Now Shift+Tab to lift it back to flat. Re-locate the "b" paragraph in
  // the live (now nested) doc and put the caret there.
  let nestedTarget = null
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'paragraph' && node.textContent === 'b') nestedTarget = pos + 1
  })
  editor.commands.setTextSelection(nestedTarget)
  const ev2 = new win.KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, which: 9, shiftKey: true, bubbles: true, cancelable: true })
  editor.view.dom.dispatchEvent(ev2)
  const afterLift = countNodes(editor.getJSON(), 'taskList')
  check('page Shift+Tab lifts the nested task item back to flat', afterLift === before,
    `taskListCount after=${afterLift} (expected ${before})`)
  editor.destroy()
}

// ── (b) source view: Tab inserts 4 spaces ────────────────────────────────
{
  const view = new EditorView({
    parent: win.document.createElement('div'),
    state: EditorState.create({
      doc: 'hello',
      // `indentUnit` and `indentMore` MUST come from the SAME @codemirror/language
      // instance — `indentMore` reads `state.facet(indentUnit)`. Bundling both
      // (as the real app does) keeps that single instance, so the 4-space unit
      // actually takes effect (a default 2-space unit otherwise wins).
      extensions: [indentUnit.of('    '), keymap.of([indentWithTab])],
    }),
  })
  const before = view.state.doc.toString()
  view.dispatch({ selection: { anchor: before.length } })
  indentMore(view)
  const after = view.state.doc.toString()
  check('source Tab inserts 4 spaces (not 2)', after === '    ' + before, `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`)
  view.destroy()
}

for (const r of results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
rmSync(dir, { recursive: true, force: true })
console.log(`\n  ${results.filter((r) => r.pass).length}/${results.length} passed\n`)
process.exit(results.some((r) => !r.pass) ? 1 : 0)
