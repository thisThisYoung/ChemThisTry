// Verification for the Articler page-mode keyboard shortcuts
// (src/plugins/articler/extensions.ts `ArticlerShortcuts`, 2026-09-28 user
// request: H1–H6, bold/italic/underline/strike/code, super/sub/highlight,
// bullet/ordered/task lists, blockquote, code block, table, link, math block,
// page break).
//
// WHY a keydown-driven harness: the whole point of `ArticlerShortcuts` is that
// it reads `event.code` (the physical key) instead of ProseMirror's
// `event.key`-derived keymap names, so Shift+digit / Shift+symbol bind
// correctly on every keyboard layout. We therefore dispatch real KeyboardEvents
// (with `code`) onto `editor.view.dom` and assert the resulting editor state —
// exactly the code path the user hits.
//
// Method: esbuild-bundle `buildExtensions` + `Editor`, mount in jsdom, pass a
// mock `ask` for the prompt-driven commands (link / math block), dispatch, assert.
//
// Usage (repo root): node scripts/verify_articler_shortcuts.mjs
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
const dir = mkdtempSync(join(tmpdir(), 'articler-shortcut-'))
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
  } catch {}
}
for (const n of ['window', 'document', 'navigator', 'DOMParser', 'Node', 'Element', 'HTMLElement', 'DocumentFragment', 'Text', 'Range', 'Event', 'KeyboardEvent', 'MutationObserver', 'getSelection']) {
  expose(n, n === 'window' ? win : win[n])
}
expose('getComputedStyle', win.getComputedStyle.bind(win))
expose('requestAnimationFrame', () => 0)
expose('cancelAnimationFrame', () => {})
globalThis.ClipboardItem = class {
  constructor(data) {
    this.data = data
  }
}
Object.defineProperty(win.navigator, 'clipboard', {
  value: { write: async () => {}, writeText: async () => {}, readText: async () => '', read: async () => [] },
  configurable: true,
})

const { buildExtensions, Editor } = await import(pathToFileURL(bundleFile).href)

// Mock host prompt: returns the queued answer (or null) for link / math.
let askAnswer = 'https://example.com'
const ask = async () => askAnswer

const results = []
const check = (name, pass, detail = '') => results.push({ name, pass, detail })

function press(editor, { code, key = '', mod = true, shift = false, alt = false, meta = false }) {
  const ev = new win.KeyboardEvent('keydown', {
    code,
    key,
    ctrlKey: mod && !meta,
    metaKey: meta,
    shiftKey: shift,
    altKey: alt,
    bubbles: true,
    cancelable: true,
  })
  editor.view.dom.dispatchEvent(ev)
}

function newEditor() {
  return new Editor({
    element: win.document.getElementById('host'),
    extensions: buildExtensions('', { ask }),
    content: '<p>Hello</p>',
  })
}
const tick = () => new Promise((r) => setTimeout(r, 0))

// ── 1. H1–H6 via Mod-Shift-Digit1…6 (the layout-fragile case) ─────────────
{
  const editor = newEditor()
  press(editor, { code: 'Digit1', key: '1', shift: true })
  check('H1: Mod-Shift-1 → heading level 1', editor.isActive('heading', { level: 1 }), `html=${editor.getHTML()}`)
  const e2 = newEditor()
  press(e2, { code: 'Digit3', key: '3', shift: true })
  check('H3: Mod-Shift-3 → heading level 3', e2.isActive('heading', { level: 3 }), `html=${e2.getHTML()}`)
  const e6 = newEditor()
  press(e6, { code: 'Digit6', key: '6', shift: true })
  check('H6: Mod-Shift-6 → heading level 6', e6.isActive('heading', { level: 6 }), `html=${e6.getHTML()}`)
}

// ── 2. Inline marks via Mod-letter / Mod-` / Mod-= ─────────────────────────
{
  const editor = newEditor()
  press(editor, { code: 'KeyB', key: 'b' })
  check('Bold: Mod-b', editor.isActive('bold'), `html=${editor.getHTML()}`)
  const i = newEditor()
  press(i, { code: 'KeyI', key: 'i' })
  check('Italic: Mod-i', i.isActive('italic'), `html=${i.getHTML()}`)
  const u = newEditor()
  press(u, { code: 'KeyU', key: 'u' })
  check('Underline: Mod-u', u.isActive('underline'), `html=${u.getHTML()}`)
  const s = newEditor()
  press(s, { code: 'KeyD', key: 'd' })
  check('Strike: Mod-d', s.isActive('strike'), `html=${s.getHTML()}`)
  const c = newEditor()
  press(c, { code: 'Backquote', key: '`' })
  check('Inline code: Mod-`', c.isActive('code'), `html=${c.getHTML()}`)
  const sup = newEditor()
  press(sup, { code: 'Equal', key: '=', shift: true })
  check('Superscript: Mod-Shift-=', sup.isActive('superscript'), `html=${sup.getHTML()}`)
  const sub = newEditor()
  press(sub, { code: 'Equal', key: '=' })
  check('Subscript: Mod-=', sub.isActive('subscript'), `html=${sub.getHTML()}`)
  const h = newEditor()
  press(h, { code: 'KeyH', key: 'h', shift: true })
  check('Highlight: Mod-Shift-h', h.isActive('highlight'), `html=${h.getHTML()}`)
}

// ── 3. Lists / blockquote / code block / table / page break ─────────────────
{
  const b = newEditor()
  press(b, { code: 'Digit7', key: '7', shift: true })
  check('Bullet list: Mod-Shift-7', b.isActive('bulletList'), `html=${b.getHTML()}`)
  const o = newEditor()
  press(o, { code: 'Digit8', key: '8', shift: true })
  check('Ordered list: Mod-Shift-8', o.isActive('orderedList'), `html=${o.getHTML()}`)
  const t = newEditor()
  press(t, { code: 'Digit9', key: '9', shift: true })
  check('Task list: Mod-Shift-9', t.isActive('taskList'), `html=${t.getHTML()}`)
  const q = newEditor()
  press(q, { code: 'Period', key: '>', shift: true })
  check('Blockquote: Mod->', q.isActive('blockquote'), `html=${q.getHTML()}`)
  const cb = newEditor()
  press(cb, { code: 'Backquote', key: '`', shift: true })
  check('Code block: Mod-Shift-`', cb.isActive('codeBlock'), `html=${cb.getHTML()}`)
  const tb = newEditor()
  press(tb, { code: 'KeyT', key: 't' })
  check('Table: Mod-t', tb.isActive('table'), `html=${tb.getHTML()}`)
  const pb = newEditor()
  press(pb, { code: 'Enter', key: 'Enter' })
  check('Page break: Mod-Enter → <hr>', pb.getHTML().includes('<hr'), `html=${pb.getHTML()}`)
}

// ── 4. Prompt-driven: link (Mod-K) and math block (Alt-=) ──────────────────
{
  askAnswer = 'https://example.com'
  const l = newEditor()
  press(l, { code: 'KeyK', key: 'k' })
  await tick()
  check('Link: Mod-k sets link href', (l.getAttributes('link').href || '') === 'https://example.com', `attrs=${JSON.stringify(l.getAttributes('link'))}`)
  askAnswer = 'E = mc^2'
  const m = newEditor()
  press(m, { code: 'Equal', key: '=', alt: true, mod: false })
  await tick()
  check('Math block: Alt-= inserts mathBlock', m.getHTML().includes('data-math-block'), `html=${m.getHTML()}`)
}

rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
for (const r of results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
