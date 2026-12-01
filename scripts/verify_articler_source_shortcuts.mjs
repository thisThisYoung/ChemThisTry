// Verification for the Articler SOURCE-mode keyboard shortcuts
// (src/plugins/articler/cmHost.ts `handleArticleShortcut`, wired via
// ArticlerSourceEditorCM's `EditorView.domEventHandlers`, 2026-09-28 follow-up:
// mirror the page-view shortcuts in the CodeMirror source editor).
//
// WHY a keydown-driven + direct-call harness: `handleArticleShortcut` reads
// `event.code` (the physical key) so Shift+digit / Shift+symbol bind correctly
// on every keyboard layout — the same layout-stable approach as the page view.
// We therefore (a) call `handleArticleShortcut` directly with synthetic events
// for the bulk of the assertions, and (b) dispatch one real `keydown` on
// `view.contentDOM` to confirm the `domEventHandlers` wiring fires in practice.
//
// Method: esbuild-bundle the real `handleArticleShortcut` + CodeMirror core,
// mount an EditorView in jsdom, run, assert the resulting markdown text.
//
// Usage (repo root): node scripts/verify_articler_source_shortcuts.mjs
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
      `export { EditorView, EditorView as EV } from '@codemirror/view'`,
      `export { EditorState } from '@codemirror/state'`,
      `export { markdown, markdownLanguage } from '@codemirror/lang-markdown'`,
      `export { history } from '@codemirror/commands'`,
      `export { handleArticleShortcut } from './src/plugins/articler/cmHost.ts'`,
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
const dir = mkdtempSync(join(tmpdir(), 'src-shortcut-'))
const file = join(dir, 'b.mjs')
writeFileSync(file, out.outputFiles[0].text)

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
const expose = (n, v) => {
  try {
    Object.defineProperty(globalThis, n, { value: v, configurable: true, writable: true })
  } catch {}
}
for (const [n, v] of Object.entries({
  window: win, Window: win.Window, document: win.document, navigator: win.navigator,
  DOMParser: win.DOMParser, Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement,
  DocumentFragment: win.DocumentFragment, Text: win.Text, Range: win.Range, Event: win.Event,
  KeyboardEvent: win.KeyboardEvent, MutationObserver: win.MutationObserver,
  getComputedStyle: win.getComputedStyle.bind(win), requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
})) {
  expose(n, v)
}

const { EditorView, EditorState, markdown, markdownLanguage, history, handleArticleShortcut } =
  await import(pathToFileURL(file).href)

const results = []
const check = (name, pass, detail = '') => results.push({ name, pass, detail })

let pageBreakCalled = false
const deps = {
  ask: async () => askAnswer,
  t: (k) => k,
  onPageBreak: () => {
    pageBreakCalled = true
  },
}
let askAnswer = 'https://example.com'

const ev = (code, key = '', opts = {}) => ({
  code,
  key,
  metaKey: !!opts.meta,
  ctrlKey: !!opts.ctrl,
  shiftKey: !!opts.shift,
  altKey: !!opts.alt,
  isComposing: false,
  keyCode: 0,
  preventDefault() {},
})

/** Mount a minimal editor (markdown + history) with the shortcut wired in. */
function mkView(text, anchor = text.length, head = anchor) {
  const host = win.document.createElement('div')
  const view = new EditorView({
    state: EditorState.create({
      doc: text,
      selection: { anchor, head },
      extensions: [
        history(),
        markdown({ base: markdownLanguage }),
        EditorView.domEventHandlers({
          keydown: (event, v) => handleArticleShortcut(v, event, deps),
        }),
      ],
    }),
    parent: host,
  })
  return { view, host }
}

/** Select `text` from start..end, then run the shortcut handler, return new doc. */
function run(text, sel, code, key = '', opts = {}) {
  const { view } = mkView(text, sel[0], sel[1])
  handleArticleShortcut(view, ev(code, key, opts), deps)
  const out = view.state.doc.toString()
  view.destroy()
  return out
}

// ── Inline marks: select all of "hello" then wrap ───────────────────────────
{
  const b = run('hello', [0, 5], 'KeyB', 'b', { ctrl: true })
  check('Bold: Mod-b → **hello**', b === '**hello**', `doc=${JSON.stringify(b)}`)
  const i = run('hello', [0, 5], 'KeyI', 'i', { ctrl: true })
  check('Italic: Mod-i → *hello*', i === '*hello*', `doc=${JSON.stringify(i)}`)
  const u = run('hello', [0, 5], 'KeyU', 'u', { ctrl: true })
  check('Underline: Mod-u → <u>hello</u>', u === '<u>hello</u>', `doc=${JSON.stringify(u)}`)
  const s = run('hello', [0, 5], 'KeyD', 'd', { ctrl: true })
  check('Strike: Mod-d → ~~hello~~', s === '~~hello~~', `doc=${JSON.stringify(s)}`)
  const c = run('hello', [0, 5], 'Backquote', '`', { ctrl: true })
  check('Inline code: Mod-` → `hello`', c === '`hello`', `doc=${JSON.stringify(c)}`)
  const sup = run('hello', [0, 5], 'Equal', '=', { ctrl: true, shift: true })
  check('Superscript: Mod-Shift-= → <sup>hello</sup>', sup === '<sup>hello</sup>', `doc=${JSON.stringify(sup)}`)
  const sub = run('hello', [0, 5], 'Equal', '=', { ctrl: true })
  check('Subscript: Mod-= → <sub>hello</sub>', sub === '<sub>hello</sub>', `doc=${JSON.stringify(sub)}`)
  const h = run('hello', [0, 5], 'KeyH', 'h', { ctrl: true, shift: true })
  check('Highlight: Mod-Shift-h → ==hello==', h === '==hello==', `doc=${JSON.stringify(h)}`)
}

// ── Toggle-off: caret / selection already inside the mark removes it ────────
// Demand: "in an existing format, pressing again should REMOVE the marks, not
// nest a second pair." Each case parks the caret inside the wrapper and asserts
// the delimiters are peeled rather than added.
{
  // Bold: caret inside `**bo|ld**` → `bold`
  const b = run('**bold**', [4, 4], 'KeyB', 'b', { ctrl: true })
  check('Toggle-off Bold: Mod-b inside **bold** → bold', b === 'bold', `doc=${JSON.stringify(b)}`)
  // Italic: caret inside `*it|alic*` → `italic`
  const i = run('*italic*', [3, 3], 'KeyI', 'i', { ctrl: true })
  check('Toggle-off Italic: Mod-i inside *italic* → italic', i === 'italic', `doc=${JSON.stringify(i)}`)
  // Underline: caret inside `<u>te|xt</u>` → `text`
  const u = run('<u>text</u>', [5, 5], 'KeyU', 'u', { ctrl: true })
  check('Toggle-off Underline: Mod-u inside <u>text</u> → text', u === 'text', `doc=${JSON.stringify(u)}`)
  // Strike: caret inside `~~te|xt~~` → `text`
  const s = run('~~text~~', [4, 4], 'KeyD', 'd', { ctrl: true })
  check('Toggle-off Strike: Mod-d inside ~~text~~ → text', s === 'text', `doc=${JSON.stringify(s)}`)
  // Inline code: caret inside `` `co|de` `` → `code`
  const c = run('`code`', [3, 3], 'Backquote', '`', { ctrl: true })
  check('Toggle-off Code: Mod-` inside `code` → code', c === 'code', `doc=${JSON.stringify(c)}`)
  // Superscript: caret inside `<sup>x|y</sup>` → `xy`
  const sup = run('<sup>xy</sup>', [6, 6], 'Equal', '=', { ctrl: true, shift: true })
  check('Toggle-off Superscript: Mod-Shift-= inside <sup>xy</sup> → xy', sup === 'xy', `doc=${JSON.stringify(sup)}`)
  // Subscript: caret inside `<sub>x|y</sub>` → `xy`
  const sub = run('<sub>xy</sub>', [6, 6], 'Equal', '=', { ctrl: true })
  check('Toggle-off Subscript: Mod-= inside <sub>xy</sub> → xy', sub === 'xy', `doc=${JSON.stringify(sub)}`)
  // Highlight: caret inside `==te|xt==` → `text`
  const hi = run('==text==', [4, 4], 'KeyH', 'h', { ctrl: true, shift: true })
  check('Toggle-off Highlight: Mod-Shift-h inside ==text== → text', hi === 'text', `doc=${JSON.stringify(hi)}`)
  // Partial selection inside a bold span → whole wrapper peeled, inner kept.
  const partial = run('**bold**', [3, 5], 'KeyB', 'b', { ctrl: true })
  check('Toggle-off Bold (partial sel): Mod-b inside **bo[ld]** → bold', partial === 'bold', `doc=${JSON.stringify(partial)}`)
  // Legacy superscript alias `^…^`: caret inside `^x|^y^` → `xy`
  const legacySup = run('^xy^', [2, 2], 'Equal', '=', { ctrl: true, shift: true })
  check('Toggle-off legacy Superscript: Mod-Shift-= inside ^xy^ → xy', legacySup === 'xy', `doc=${JSON.stringify(legacySup)}`)
  // Legacy subscript alias `~…~`: caret inside `~x|~y~` → `xy`
  const legacySub = run('~xy~', [2, 2], 'Equal', '=', { ctrl: true })
  check('Toggle-off legacy Subscript: Mod-= inside ~xy~ → xy', legacySub === 'xy', `doc=${JSON.stringify(legacySub)}`)
}

// ── Line prefixes / blocks on a bare line "hello" (caret at end) ───────────
{
  const h1 = run('hello', [5, 5], 'Digit1', '1', { ctrl: true, shift: true })
  check('H1: Mod-Shift-1 → "# hello"', h1 === '# hello', `doc=${JSON.stringify(h1)}`)
  const h3 = run('hello', [5,5], 'Digit3', '3', { ctrl: true, shift: true })
  check('H3: Mod-Shift-3 → "### hello"', h3 === '### hello', `doc=${JSON.stringify(h3)}`)
  const h6 = run('hello', [5,5], 'Digit6', '6', { ctrl: true, shift: true })
  check('H6: Mod-Shift-6 → "###### hello"', h6 === '###### hello', `doc=${JSON.stringify(h6)}`)
  const b = run('hello', [5,5], 'Digit7', '7', { ctrl: true, shift: true })
  check('Bullet: Mod-Shift-7 → "- hello"', b === '- hello', `doc=${JSON.stringify(b)}`)
  const o = run('hello', [5,5], 'Digit8', '8', { ctrl: true, shift: true })
  check('Ordered: Mod-Shift-8 → "1. hello"', o === '1. hello', `doc=${JSON.stringify(o)}`)
  const t = run('hello', [5,5], 'Digit9', '9', { ctrl: true, shift: true })
  check('Task: Mod-Shift-9 → "- [ ] hello"', t === '- [ ] hello', `doc=${JSON.stringify(t)}`)
  const q = run('hello', [5,5], 'Period', '>', { ctrl: true, shift: true })
  check('Blockquote: Mod-> → "> hello"', q === '> hello', `doc=${JSON.stringify(q)}`)
  const cb = run('hello', [5,5], 'Backquote', '`', { ctrl: true, shift: true })
  check('Code block: Mod-Shift-` → fenced', cb.startsWith('```') && cb.endsWith('```') && cb.includes('hello'), `doc=${JSON.stringify(cb)}`)
  const tb = run('hello', [5,5], 'KeyT', 't', { ctrl: true })
  check('Table: Mod-t → GFM table', tb.includes('| --- | --- | --- |'), `doc=${JSON.stringify(tb)}`)
  pageBreakCalled = false
  run('hello', [5,5], 'Enter', 'Enter', { ctrl: true })
  check('Page break: Mod-Enter → onPageBreak() called', pageBreakCalled, `flag=${pageBreakCalled}`)
}

// ── Prompt-driven: link (Mod-k) and math block (Alt-=) ─────────────────────
// These call `ask()` which is async; we must flush a macrotask before reading
// the doc so the `await ask(...)` continuation has run.
{
  const tick = () => new Promise((r) => setTimeout(r, 0))

  askAnswer = 'https://example.com'
  const { view: lv } = mkView('hello', 0, 5)
  handleArticleShortcut(lv, ev('KeyK', 'k', { ctrl: true }), deps)
  await tick()
  const l = lv.state.doc.toString()
  check('Link: Mod-k → [hello](url)', l === '[hello](https://example.com)', `doc=${JSON.stringify(l)}`)
  lv.destroy()

  askAnswer = 'E = mc^2'
  const { view: mv } = mkView('hello', 5, 5)
  handleArticleShortcut(mv, ev('Equal', '=', { alt: true, ctrl: false }), deps)
  await tick()
  const m = mv.state.doc.toString()
  check('Math block: Alt-= → $$…$$', m.includes('$$\nE = mc^2\n$$'), `doc=${JSON.stringify(m)}`)
  mv.destroy()
}

// ── Negatives: IME composition + a non-bound key must NOT mutate ───────────
{
  const ime = mkView('hello', 5, 5)
  const r1 = handleArticleShortcut(ime.view, { ...ev('KeyB', 'b', { ctrl: true }), isComposing: true }, deps)
  check('IME composing → not handled', r1 === false && ime.view.state.doc.toString() === 'hello', `doc=${ime.view.state.doc.toString()}`)
  ime.view.destroy()
  const noMod = mkView('hello', 5,5)
  const r2 = handleArticleShortcut(noMod.view, ev('KeyB', 'b'), deps)
  check('Plain key (no mod) → not handled', r2 === false && noMod.view.state.doc.toString() === 'hello', `doc=${noMod.view.state.doc.toString()}`)
  noMod.view.destroy()
  const zero = mkView('hello', 5,5)
  const r3 = handleArticleShortcut(zero.view, ev('Digit0', '0', { ctrl: true, shift: true }), deps)
  check('Mod-Shift-0 (unbound) → not handled', r3 === false && zero.view.state.doc.toString() === 'hello', `doc=${zero.view.state.doc.toString()}`)
  zero.view.destroy()
}

// ── Wiring: dispatch a REAL keydown on contentDOM → domEventHandlers fires ──
{
  const { view, host } = mkView('hello', 5, 5)
  const e = new win.KeyboardEvent('keydown', {
    code: 'Digit1', key: '1', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true,
  })
  host.querySelector('.cm-content')?.dispatchEvent(e)
  const doc = view.state.doc.toString()
  check('Wiring: real keydown → # hello', doc === '# hello', `doc=${JSON.stringify(doc)}`)
  view.destroy()
}

rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
for (const r of results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
