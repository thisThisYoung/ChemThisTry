// Smoke test for the Articler top-bar rework:
//   • `cmHost.ts`  — source-mode tool host (markdown text transforms)
//   • `toolHost.ts` — the shared `CmdId` vocabulary the bar is driven by
//   • `ArticlerToolbar.tsx` — that the bar renders NO disabled buttons when a
//     host says every command is available (the user-visible bug being fixed)
//
// Scope is deliberately "does the wiring do the obvious thing", not exhaustive
// edge-case coverage — adversarial verification is a separate pass.
//
// Usage (from the repo root):
//   node \
//     scripts/test_articler_toolbar_modes.mjs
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
      `export { createCmHost, notifyCmHost } from './src/plugins/articler/cmHost.ts'`,
      `export { assertNever } from './src/plugins/articler/toolHost.ts'`,
      `export { ArticlerToolbar } from './src/plugins/articler/ArticlerToolbar.tsx'`,
      `export { EditorView } from '@codemirror/view'`,
      `export { EditorState } from '@codemirror/state'`,
      `export { history, undo, redo } from '@codemirror/commands'`,
      `export { createRoot } from 'react-dom/client'`,
      `export { flushSync } from 'react-dom'`,
      `export { createElement } from 'react'`,
      `export { I18nProvider } from './src/i18n/index.tsx'`,
      `import en from './src/i18n/locales/en.ts'`,
      `import zhCN from './src/i18n/locales/zh-CN.ts'`,
      `import zhTW from './src/i18n/locales/zh-TW.ts'`,
      `import ja from './src/i18n/locales/ja.ts'`,
      `import fr from './src/i18n/locales/fr.ts'`,
      `import es from './src/i18n/locales/es.ts'`,
      `import da from './src/i18n/locales/da.ts'`,
      `export const LOCALES = [en, zhCN, zhTW, ja, fr, es, da]`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'tsx',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['electron'],
  jsx: 'automatic',
  logLevel: 'warning',
  write: false,
})

const dir = mkdtempSync(join(tmpdir(), 'articler-toolbar-'))
const file = join(dir, 'bundle.mjs')
writeFileSync(file, out.outputFiles[0].text)

// ── jsdom, installed BEFORE the bundle is imported (ProseMirror/React capture
//    `document` at module scope). `navigator` is getter-only on Node 22. ─────
const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
globalThis.window = win
globalThis.document = win.document
Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true })
globalThis.DOMParser = win.DOMParser
globalThis.Node = win.Node
globalThis.Element = win.Element
globalThis.HTMLElement = win.HTMLElement
globalThis.Range = win.Range
globalThis.localStorage = win.localStorage
globalThis.getComputedStyle = win.getComputedStyle
// CodeMirror needs these; jsdom ships MutationObserver but not ResizeObserver.
globalThis.MutationObserver = win.MutationObserver
globalThis.ResizeObserver =
  win.ResizeObserver ??
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
// CM6 does `instanceof Window`; React/jsdom do `dispatchEvent(new CustomEvent)`.
// Node 22 defines its own global `Event`/`CustomEvent`, so without these the
// event is from the wrong realm and jsdom rejects it.
globalThis.Window = win.Window
globalThis.Event = win.Event
globalThis.CustomEvent = win.CustomEvent
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
// CodeMirror measures text with Range client rects, which jsdom does not
// implement. Empty rects are fine — nothing here asserts on layout.
win.Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} })
win.Range.prototype.getBoundingClientRect = () => ({
  x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0,
  toJSON() { return {} },
})

const {
  createCmHost,
  notifyCmHost,
  ArticlerToolbar,
  EditorView,
  EditorState,
  history,
  createRoot,
  flushSync,
  createElement,
  I18nProvider,
  LOCALES,
} = await import(pathToFileURL(file).href)

// ── assertions ──────────────────────────────────────────────────────────────
let pass = 0
const fails = []
const eq = (label, got, want) => {
  if (got === want) pass++
  else fails.push(`${label}\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`)
}
const ok = (label, cond) => {
  if (cond) pass++
  else fails.push(label)
}

// ── harness: a CM view + host per case ─────────────────────────────────────
function mk(doc, anchors) {
  const parent = win.document.createElement('div')
  win.document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: [history()] }),
    parent,
  })
  if (anchors) view.dispatch({ selection: { anchor: anchors[0], head: anchors[1] } })
  const asked = []
  const breaks = []
  const host = createCmHost(view, {
    ask: async (title, value, placeholder) => {
      asked.push([title, value, placeholder])
      return ASK_ANSWER(title)
    },
    t: (k) => k,
    onPageBreak: () => breaks.push(true),
  })
  return { view, host, asked, breaks, text: () => view.state.doc.toString() }
}

let ASK_ANSWER = () => 'ANSWER'

// ── 1. inline marks: wrap / unwrap ─────────────────────────────────────────
for (const [cmd, wrapped] of [
  ['bold', '**word**'],
  ['italic', '*word*'],
  ['underline', '<u>word</u>'],
  ['strike', '~~word~~'],
  ['code', '`word`'],
  ['superscript', '<sup>word</sup>'],
  ['subscript', '<sub>word</sub>'],
  ['highlight', '==word=='],
]) {
  const a = mk('word tail', [0, 4])
  a.host.run(cmd)
  eq(`${cmd}: wraps the selection`, a.text(), `${wrapped} tail`)
  a.host.run(cmd)
  eq(`${cmd}: second press unwraps`, a.text(), 'word tail')
}

// empty caret writes the pair and parks the caret inside it
{
  const a = mk('word', [2, 2])
  a.host.run('bold')
  eq('bold: empty caret writes both delimiters', a.text(), 'wo****rd')
  eq('bold: caret lands between them', a.view.state.selection.main.from, 4)
}

// ── 2. headings ────────────────────────────────────────────────────────────
{
  const a = mk('Title')
  a.host.run('h2')
  eq('h2 sets the ATX prefix', a.text(), '## Title')
  a.host.run('h3')
  eq('h3 re-levels in one click', a.text(), '### Title')
  a.host.run('h3')
  eq('h3 again demotes to a paragraph', a.text(), 'Title')
  a.host.run('h6')
  eq('h6 works (was missing from the bar)', a.text(), '###### Title')
  // multi-line selection
  const b = mk('one\ntwo', [0, 7])
  b.host.run('h4')
  eq('h4 applies to every touched line', b.text(), '#### one\n#### two')
}

// ── 3. lists / quote ───────────────────────────────────────────────────────
{
  const a = mk('a\nb', [0, 3])
  a.host.run('bulletList')
  eq('bulletList prefixes every line', a.text(), '- a\n- b')
  a.host.run('orderedList')
  eq('bullet→ordered swaps without a stray dash', a.text(), '1. a\n1. b')
  a.host.run('taskList')
  eq('taskList', a.text(), '- [ ] a\n- [ ] b')
  a.host.run('taskList')
  eq('taskList again clears it', a.text(), 'a\nb')
  a.host.run('blockquote')
  eq('blockquote', a.text(), '> a\n> b')
}
{
  // indentation survives
  const a = mk('  a', [0, 3])
  a.host.run('bulletList')
  eq('list keeps existing indentation', a.text(), '  - a')
}

// ── 4. code block ──────────────────────────────────────────────────────────
{
  const a = mk('x = 1', [0, 5])
  a.host.run('codeBlock')
  eq('codeBlock fences the lines', a.text(), '```\nx = 1\n```')
  a.host.run('codeBlock')
  eq('codeBlock again unwraps', a.text(), 'x = 1')
}

// ── 5. block insertions ────────────────────────────────────────────────────
{
  const a = mk('', [0, 0])
  a.host.run('table')
  ok('table inserts a GFM skeleton', a.text().startsWith('|  |  |  |'))
  ok('table skeleton has a delimiter row', a.text().includes('| --- |'))
}
{
  const a = mk('text', [4, 4])
  a.host.run('table')
  ok('table on a non-empty line starts a new paragraph', a.text().startsWith('text\n\n|'))
}

// ── 6. prompt-driven commands ──────────────────────────────────────────────
{
  ASK_ANSWER = () => 'https://example.com'
  const a = mk('click here', [0, 10])
  await a.host.run('link') // handlers are sync; the async prompt resolves later
  await new Promise((r) => setTimeout(r, 0))
  eq('link wraps the selection with its label', a.text(), '[click here](https://example.com)')

  const b = mk('', [0, 0])
  b.host.run('image')
  await new Promise((r) => setTimeout(r, 0))
  eq('image inserts markdown image syntax', b.text(), '![](https://example.com)')
}
{
  ASK_ANSWER = () => 'My Doc'
  const a = mk('', [0, 0])
  a.host.run('wikilink')
  await new Promise((r) => setTimeout(r, 0))
  eq('wikilink inserts [[…]]', a.text(), '[[My Doc]]')
}
{
  ASK_ANSWER = () => 'warning'
  const a = mk('', [0, 0])
  a.host.run('callout')
  await new Promise((r) => setTimeout(r, 0))
  eq('callout opens an Obsidian callout block', a.text().split('\n')[0], '> [!warning]')
}
{
  ASK_ANSWER = () => 'E = mc^2'
  const a = mk('', [0, 0])
  a.host.run('math')
  await new Promise((r) => setTimeout(r, 0))
  eq('math inserts a $$ block', a.text(), '$$\nE = mc^2\n$$')
}

// ── 7. history + page break ────────────────────────────────────────────────
{
  const a = mk('word', [0, 4])
  eq('can(undo) is false on a pristine doc', a.host.can('undo'), false)
  a.host.run('bold')
  eq('can(undo) turns true after an edit', a.host.can('undo'), true)
  eq('can(redo) is false', a.host.can('redo'), false)
  a.host.run('undo')
  eq('undo reverts the wrap', a.text(), 'word')
  a.host.run('redo')
  eq('redo re-applies it', a.text(), '**word**')
}
{
  const a = mk('a', [1, 1])
  a.host.run('pageBreak')
  eq('pageBreak is routed to the host', a.breaks.length, 1)
}

// ── 8. active-state heuristics ─────────────────────────────────────────────
{
  const a = mk('**bo** ld', [5, 5])
  eq('isActive(bold) inside a ** run', a.host.isActive('bold'), true)
  eq('isActive(italic) is false there', a.host.isActive('italic'), false)
}
{
  const a = mk('*it*', [2, 2])
  eq('isActive(italic) inside a * run', a.host.isActive('italic'), true)
  eq('isActive(bold) is false there', a.host.isActive('bold'), false)
}
{
  const a = mk('**bo** *it*', [9, 9])
  eq('after a closed bold run, bold reads inactive', a.host.isActive('bold'), false)
  eq('…and italic reads active', a.host.isActive('italic'), true)
}
{
  const a = mk('<u>u</u>', [4, 4])
  eq('isActive(underline) inside <u>', a.host.isActive('underline'), true)
}
{
  // New dialect: superscript is written `<sup>`; the legacy `^…^` spelling
  // still lights the button so a click upgrades it.
  const a = mk('<sup>p</sup>', [5, 5])
  eq('isActive(superscript) inside <sup>', a.host.isActive('superscript'), true)
  const b = mk('^legacy^', [4, 4])
  eq('isActive(superscript) inside legacy ^…^', b.host.isActive('superscript'), true)
  const c = mk('H1==hl', [6, 6])
  eq('isActive(highlight) after an odd == run', c.host.isActive('highlight'), true)
}
{
  const a = mk('## H', [4, 4])
  eq('isActive(h2) on an H2 line', a.host.isActive('h2'), true)
  eq('isActive(h3) on an H2 line is false', a.host.isActive('h3'), false)
}
{
  const a = mk('~~~\ncode\n~~~', [8, 8])
  eq('isActive(codeBlock) inside a fence', a.host.isActive('codeBlock'), true)
}
{
  const a = mk('- item', [4, 4])
  eq('isActive(bulletList) on a bullet line', a.host.isActive('bulletList'), true)
  const b = mk('- [ ] task', [8, 8])
  eq('isActive(taskList) on a task line', b.host.isActive('taskList'), true)
  eq('task line does NOT read as a plain bullet', b.host.isActive('bulletList'), false)
  const c = mk('> [!note] x', [8, 8])
  eq('isActive(callout) on a callout line', c.host.isActive('callout'), true)
  eq('callout line does NOT read as a plain quote', c.host.isActive('blockquote'), false)
}

// ── 9. subscriber plumbing ─────────────────────────────────────────────────
{
  const a = mk('abc', [0, 0])
  let ticks = 0
  const off = a.host.subscribe(() => ticks++)
  a.view.dispatch({ selection: { anchor: 2 } })
  // The view here has no updateListener wired (the real editor owns that), so
  // drive the fan-out directly the way ArticlerSourceEditorCM does.
  notifyCmHost(a.view)
  ok('subscribe + notifyCmHost fires the callback', ticks > 0)
  off()
  const before = ticks
  notifyCmHost(a.view)
  eq('unsubscribe stops the callback', ticks, before)
  a.host.dispose()
  const afterDispose = ticks
  notifyCmHost(a.view)
  eq('dispose stops the callback too', ticks, afterDispose)
}

// ── 10. the bar renders no disabled buttons when the host allows everything ─
{
  const permissive = {
    subscribe: () => () => {},
    isActive: () => false,
    can: () => true,
    run: () => {},
  }
  // Rendered through the real client renderer in jsdom (not the string
  // renderer): same `useT()` context requirement, and it exercises the actual
  // `disabled` attribute path the user sees.
  const render = (host) => {
    const container = win.document.createElement('div')
    win.document.body.appendChild(container)
    const root = createRoot(container)
    // flushSync forces the render to complete before we read innerHTML.
    flushSync(() =>
      root.render(createElement(I18nProvider, null, createElement(ArticlerToolbar, { host }))),
    )
    return container.innerHTML
  }

  const html = render(permissive)
  const buttons = html.match(/<button/g) ?? []
  const disabled = html.match(/disabled=""/g) ?? []
  const labels = [...html.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1])

  // The six heading buttons moved to the left toolbox, so the bar carries 22.
  eq('bar renders the 22 non-heading commands', buttons.length, 22)
  eq('one tooltip per command', labels.length, 22)
  eq('source mode: NO button is disabled', disabled.length, 0)

  // Every aria-label must be a real translation. `t()` falls back to the raw key
  // when a locale lacks it, so a leaked `articler.*` string means a missing key.
  const leaked = labels.filter((l) => l.startsWith('articler.'))
  eq(`every tooltip resolves in the active locale (leaked: ${leaked.join(', ')})`, leaked.length, 0)

  // Requirement: the bar holds NO heading buttons — they are document structure
  // and live in the left toolbox (`ArticlerHeadingButtons`).
  const headingKeys = [
    'articler.h1',
    'articler.h2',
    'articler.h3',
    'articler.h4',
    'articler.h5',
    'articler.h6',
  ]
  const headingLabels = LOCALES.map((loc) => headingKeys.map((k) => loc[k]).filter(Boolean)).flat()
  const inBar = labels.filter((l) => headingLabels.includes(l))
  eq('no heading button remains in the top bar', inBar.length, 0)

  // The first visual group is undo/redo (headings used to be first).
  const firstSepAt = html.indexOf('ctt-art-tb-sep')
  const beforeSep = (html.slice(0, firstSepAt).match(/<button/g) ?? []).length
  eq('the first group is undo/redo (2 buttons)', beforeSep, 2)

  const none = render(null)
  eq('with no host every button is disabled', (none.match(/disabled=""/g) ?? []).length, 22)
}

// ── 11. regressions for the defects found by the reviewer ───────────────────
{
  // D1a — a *collapsed* caret parked inside a fence is not on a fence line, so
  // the old "first/last line look like fences" test said "not fenced" and
  // wrapped the block in a SECOND pair (```` ```\n```\nc\n```\n``` ````).
  const a = mk('```\nc\n```', [4, 4])
  eq('D1 isActive inside a fence with a collapsed caret', a.host.isActive('codeBlock'), true)
  a.host.run('codeBlock')
  eq('D1 clicking codeBlock inside a fence unwraps it, no nesting', a.text(), 'c')
}
{
  // D1b — a `~~~` line inside a ``` fence is content, not a closer. Pairing must
  // compare the opener's own character.
  const a = mk('```\na\n~~~\nb\n```', [10, 10])
  eq('D1 a tilde line inside a backtick fence still reads as fenced', a.host.isActive('codeBlock'), true)
  a.host.run('codeBlock')
  eq('D1 unwrap removes only the backtick fences', a.text(), 'a\n~~~\nb')
}
{
  // D1c — unterminated fence: the only sensible "off" is to close it at EOF.
  const a = mk('```\ncode', [4, 4])
  a.host.run('codeBlock')
  eq('D1 an unterminated fence is closed, not nested', a.text(), '```\ncode\n```')
  a.host.run('codeBlock')
  eq('D1 and then unwraps normally', a.text(), 'code')
}
{
  // D3 — `hasAll` said "already has `- `" while `strip` ate the marker AND the
  // checkbox, so clicking bullet list on a task item silently ate the item.
  const a = mk('- [x] done', [10, 10])
  a.host.run('bulletList')
  eq('D3 task item becomes a plain bullet (marker kept)', a.text(), '- done')
  a.host.run('bulletList')
  eq('D3 second click removes the list', a.text(), 'done')
}
{
  // D4 — blank lines inside a multi-line selection must not be decorated.
  const a = mk('a\n\nb', [0, 4])
  a.host.run('bulletList')
  eq('D4 blank line inside the selection stays blank', a.text(), '- a\n\n- b')
  // …but a blank line on its own still gets a marker: that is how you start one.
  const c = mk('', [0, 0])
  c.host.run('h2')
  eq('D4 a lone blank line still accepts a heading marker', c.text(), '## ')
}
{
  // D5 — taskList must not silently *uncheck* a done item.
  const a = mk('- [x] done', [10, 10])
  a.host.run('taskList')
  eq('D5 taskList toggles the item off instead of unchecking it', a.text(), 'done')
  const b = mk('- [x] done', [10, 10])
  b.host.run('orderedList')
  eq('D5 task item converts to an ordered list', b.text(), '1. done')
}
{
  // D6 — list and quote stripping must be equally greedy, or `> > x` flattens
  // in one click while `- - x` needs two.
  const a = mk('> > x', [0, 5])
  a.host.run('blockquote')
  eq('D6 nested quote flattens in one click', a.text(), 'x')
  const b = mk('- - x', [0, 5])
  b.host.run('bulletList')
  eq('D6 nested list flattens in one click too', b.text(), 'x')
}
{
  // D2 — subscript no longer emits a one-character `~`, which collided with
  // `~~strike~~`: `~1~` on a line of its own became `~~~1~~~` = a FENCE, and
  // both marks were lost.
  const a = mk('1', [0, 1])
  a.host.run('subscript')
  eq('D2 subscript writes <sub>, not a tilde pair', a.text(), '<sub>1</sub>')
  ok('D2 the result contains no fence marker', !a.text().includes('~~~'))
  a.host.run('subscript')
  eq('D2 and toggles straight back off', a.text(), '1')
  // Legacy `~…~` is read as subscript, so the button shows "on" — and a button
  // that says "on" must therefore turn it OFF rather than nest a second pair.
  const b = mk('H~2~O', [2, 2])
  eq('D2 legacy ~x~ still reads as active subscript', b.host.isActive('subscript'), true)
  const c = mk('a ~1~ b', [3, 4])
  c.host.run('subscript')
  eq('D2 clicking on a legacy run unwraps it instead of nesting', c.text(), 'a 1 b')
  // …and `~` is internal again, so re-adding produces the canonical form.
  c.host.run('subscript')
  eq('D2 re-adding upgrades to the canonical spelling', c.text(), 'a <sub>1</sub> b')
  const d = mk('H<sub>2</sub>O', [7, 7])
  eq('D2 <sub> reads as active subscript', d.host.isActive('subscript'), true)
  // A strikethrough must never be torn in half by the legacy `~` alias: the
  // button shows OFF on a strike (a strike is not a subscript), so clicking it
  // may only ADD. Peeling one `~` off each end lost the strike mark.
  const e = mk('~~struck~~', [2, 8])
  e.host.run('subscript')
  eq('alias must not split a longer ~ run (inner)', e.text(), '~~<sub>struck</sub>~~')
  const f = mk('~~struck~~', [0, 10])
  f.host.run('subscript')
  eq('alias must not split a longer ~ run (whole selection)', f.text(), '<sub>~~struck~~</sub>')
  ok('neither result lost the strike delimiters', e.text().includes('~~') && f.text().includes('~~'))
}

{
  // D4's blank-line skip must not make the family a one-way ratchet: if blank
  // lines count towards `hasAll` they can never satisfy `matches`, so a lit
  // button stops being able to turn the mark off.
  const a = mk('- a\n\n- b', [0, 8])
  eq('L1 the button reads active on a listed selection', a.host.isActive('bulletList'), true)
  a.host.run('bulletList')
  eq('L1 a lit bullet button still turns the list off across a blank line', a.text(), 'a\n\nb')
  a.host.run('bulletList')
  eq('L1 and turns it back on, blank line untouched', a.text(), '- a\n\n- b')
  const b = mk('- a\n\n- b', [0, 8])
  b.host.run('blockquote')
  eq('L1 quote conversion also works across a blank line', b.text(), '> - a\n\n> - b')
}

{
  // F1 — a fence run is *three or more*, and CommonMark's closer must use the
  // opener's own character and be at least as long. Capturing a fixed three
  // made a ````-pair look unterminated and appended a 3-backtick closer that
  // CommonMark rejects.
  const a = mk('````\nc\n````', [5, 5])
  eq('F1 a four-backtick fence reads as fenced', a.host.isActive('codeBlock'), true)
  a.host.run('codeBlock')
  eq('F1 and unwraps to its body', a.text(), 'c')
  const b = mk('````\nc', [5, 5])
  b.host.run('codeBlock')
  eq('F1 an unterminated 4+ fence is closed with a marker of the same length', b.text(), '````\nc\n````')
  b.host.run('codeBlock')
  eq('F1 and that closure is a real fix, so the next click unwraps', b.text(), 'c')
}

{
  // RESIDUAL — the other half of D2, reached through the strike button. No
  // legacy syntax needed: strike-wrapping the plain line `~5 分钟` would write
  // `~~~5 分钟~~~`, which markdown-it reads as a FENCE — the strike is lost and
  // so is every following heading in the article's outline.
  const a = mk('~5 分钟', [0, 5])
  a.host.run('strike')
  ok('RESIDUAL no line starts with a 3+ tilde run', !/^~{3,}/m.test(a.text()))
  eq('RESIDUAL the damage is averted with a one-character escape', a.text(), '~~\\~5 分钟~~')
  a.host.run('strike')
  eq('RESIDUAL and the same button takes it back off, escape and all', a.text(), '~5 分钟')
  const b = mk('~1~', [0, 3])
  b.host.run('strike')
  ok('RESIDUAL a legacy subscript survives being struck', !/^~{3,}/m.test(b.text()) && b.text().includes('~~'))
  const c = mk('word', [0, 4])
  c.host.run('strike')
  eq('RESIDUAL ordinary prose is untouched (no spurious escape)', c.text(), '~~word~~')
}


// ── 12. delimiter runs that would rewrite block structure ──────────────────
//
// Wrapping must never make a line *start* with three of the same delimiter
// character: markdown-it reads that as a fence or a thematic break and the mark
// — plus everything after it — is gone. `*` and `~` get a boundary escape;
// inline code gets a fence derived from the payload.
{
  // `~` — strike the plain line `~5 分钟` (covered in §11 as RESIDUAL) and the
  // `*` sibling: a lone `*` used to become `*****`, i.e. an `<hr>`.
  const a = mk('*', [0, 1])
  a.host.run('bold')
  ok('run *: no line starts with a 3+ star run', !/^\*{3,}/m.test(a.text()))
  eq('run *: the star is escaped, not merged', a.text(), '**\\***')
  a.host.run('bold')
  eq('run *: pressing again is lossless', a.text(), '*')

  const b = mk('*a', [0, 2])
  b.host.run('bold')
  eq('run *: a leading star is escaped', b.text(), '**\\*a**')
  b.host.run('bold')
  eq('run *: pressing again is lossless', b.text(), '*a')

  const c = mk('a*', [0, 2])
  c.host.run('italic')
  eq('run *: a trailing star is escaped', c.text(), '*a\\**')
  c.host.run('italic')
  eq('run *: pressing again is lossless', c.text(), 'a*')

  // A payload with no delimiter character is untouched by the escape.
  const d = mk('word', [0, 4])
  d.host.run('bold')
  eq('run *: plain prose is not touched', d.text(), '**word**')
}

{
  // Inline code: the fence length is a function of the payload, so a single
  // backtick used to become ` ``` ` — a fence that swallowed the rest of the
  // document (the article outline lost every later heading).
  const a = mk('`', [0, 1])
  a.host.run('code')
  ok('code: no line starts with a 3+ backtick run', !/^`{3,}/m.test(a.text()))
  eq('code: a lone backtick is fenced with a pad', a.text(), '`` ` ``')
  a.host.run('code')
  eq('code: pressing again is lossless', a.text(), '`')

  const b = mk('`a', [0, 2])
  b.host.run('code')
  eq('code: a payload starting with a backtick is padded', b.text(), '`` `a ``')
  b.host.run('code')
  eq('code: pressing again is lossless', b.text(), '`a')

  const c = mk('a`b', [0, 3])
  c.host.run('code')
  eq('code: a longer fence keeps the inner backtick inside the span', c.text(), '``a`b``')
  c.host.run('code')
  eq('code: pressing again is lossless', c.text(), 'a`b')

  const d = mk('word', [0, 4])
  d.host.run('code')
  eq('code: plain words still get a single-backtick span', d.text(), '`word`')

  // Unwrapping has to match the whole run, not one character.
  const e = mk('``a``', [2, 3])
  e.host.run('code')
  eq('code: a caret inside a two-backtick span unwraps it', e.text(), 'a')

  const f = mk('``x`` tail', [0, 5])
  f.host.run('code')
  eq('code: selecting a whole two-backtick span strips the full run', f.text(), 'x tail')

  const g = mk('`` ` `` tail', [0, 7])
  g.host.run('code')
  eq('code: unwrapping a padded span removes the pad too', g.text(), '` tail')

  // ...but a fence next to an existing backtick run must not *extend* it into a
  // fence, which a longer fence would.
  const h = mk('`xy`', [1, 4])
  h.host.run('code')
  ok('code: a fence beside an existing backtick does not start a fence line', !/^`{3,}/m.test(h.text()))
  eq('code: that shape keeps the plain single-backtick wrap', h.text(), '``xy``')
}

// ── report ─────────────────────────────────────────────────────────────────
console.log(`\npass ${pass}  fail ${fails.length}`)
for (const f of fails) console.log(`  FAIL  ${f}`)
rmSync(dir, { recursive: true, force: true })
process.exit(fails.length ? 1 : 0)
