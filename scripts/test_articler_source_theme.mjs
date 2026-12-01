// Independent verification of Articler fix #2: source-mode H4 / H5 / H6 all
// rendered at body size.
//
// Bug it guards against: `codemirror-live-markdown@0.5.1-alpha.1`'s
// `editorTheme` sizes `.cm-header-1` / -2 / -3 (2 / 1.5 / 1.25em) but its rule
// for `.cm-header-4, .cm-header-5, .cm-header-6` declares only font-weight and
// colour — no font-size. So every heading deeper than H3 came out at 1em and the
// document's outline visually flattened.
//
// Method: mount a real CodeMirror `EditorView` with `cmTheme(false)` in jsdom,
// then read the stylesheet CodeMirror actually injected and resolve the
// *cascaded* font-size for each heading class. A control view built from the
// library's own extension list proves the bug was real, and that cmTheme is
// what fixes it.
//
// Usage (from the repo root):
//   node \
//     scripts/test_articler_source_theme.mjs
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()

// ── 1. bundle cmTheme + the raw CodeMirror pieces ──────────────────────────
const out = await build({
  stdin: {
    contents: [
      `export { cmTheme } from './src/plugins/articler/ArticlerSourceEditorCM.tsx'`,
      `export { EditorView } from '@codemirror/view'`,
      `export { EditorState } from '@codemirror/state'`,
      `export { editorTheme, markdownStylePlugin } from 'codemirror-live-markdown'`,
      `export { markdown, markdownLanguage } from '@codemirror/lang-markdown'`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['electron'],
  // The component imports katex's stylesheet; CSS is irrelevant to this test.
  loader: { '.css': 'empty' },
  logLevel: 'warning',
  write: false,
})

const dir = mkdtempSync(join(tmpdir(), 'articler-theme-'))
const file = join(dir, 'bundle.mjs')
writeFileSync(file, out.outputFiles[0].text)

// ── 2. jsdom, installed before the bundle is imported ─────────────────────
// CodeMirror reads `view.win.requestAnimationFrame`, which jsdom only provides
// with `pretendToBeVisual` — but its frame loop then runs CodeMirror's measure()
// and dies inside jsdom's incomplete layout (it reaches for a global `Window`).
// Its callbacks are therefore replaced with no-ops: nothing here needs layout.
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
win.requestAnimationFrame = () => 0
win.cancelAnimationFrame = () => {}
function expose(name, value) {
  try {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  } catch {
    /* keep the host's own global */
  }
}
expose('window', win)
expose('Window', win.Window)
expose('document', win.document)
expose('navigator', win.navigator)
expose('DOMParser', win.DOMParser)
expose('Node', win.Node)
expose('Element', win.Element)
expose('HTMLElement', win.HTMLElement)
expose('HTMLStyleElement', win.HTMLStyleElement)
expose('DocumentFragment', win.DocumentFragment)
expose('Text', win.Text)
expose('Range', win.Range)
expose('Event', win.Event)
expose('MutationObserver', win.MutationObserver)
expose('getComputedStyle', win.getComputedStyle.bind(win))
expose('requestAnimationFrame', () => 0)
expose('cancelAnimationFrame', () => {})

const { cmTheme, EditorView, EditorState, editorTheme, markdownStylePlugin, markdown, markdownLanguage } =
  await import(pathToFileURL(file).href)

// ── 3. harness ────────────────────────────────────────────────────────────
const results = []
const check = (name, pass, detail = '') => results.push({ name, pass, detail })

const DOC = ['# H1', '', '## H2', '', '### H3', '', '#### H4', '', '##### H5', '', '###### H6', ''].join('\n')

function mount(extensions) {
  const host = win.document.createElement('div')
  win.document.body.appendChild(host)
  return new EditorView({
    state: EditorState.create({ doc: DOC, extensions }),
    parent: host,
  })
}

/** Everything the view put in the page, parsed into {selector, decls}. */
function parseCssText(text) {
  const rules = []
  // Comments first, then flat `selector { decls }` blocks. Nested at-rules would
  // lose their condition, but neither theme here has one.
  const src = String(text).replace(/\/\*[\s\S]*?\*\//g, '')
  const block = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = block.exec(src))) {
    const selector = m[1].trim()
    const decls = {}
    for (const part of m[2].split(';')) {
      const i = part.indexOf(':')
      if (i < 0) continue
      decls[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim()
    }
    if (selector) rules.push({ selector, decls })
  }
  return rules
}

/**
 * Every rule CodeMirror injected, in document order. style-mod writes the sheet
 * into the `<style>` element's text, which is the reliable source in jsdom
 * (its CSSOM and its text can disagree).
 */
function collectRules() {
  const rules = []
  for (const el of Array.from(win.document.querySelectorAll('style'))) {
    rules.push(...parseCssText(el.textContent))
  }
  return rules
}

const wipeStyles = () => {
  for (const el of Array.from(win.document.querySelectorAll('style'))) el.remove()
}

/** [ids, classes+attrs+pseudo-classes, elements] — the standard cascade tuple. */
function specificity(selector) {
  const ids = (selector.match(/#[\w-]+/g) ?? []).length
  const classes = (selector.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) ?? []).length
  const elements = (selector.match(/(^|[\s>+~(])([a-zA-Z][\w-]*|::[\w-]+)/g) ?? []).length
  return [ids, classes, elements]
}
const cmpSpec = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/**
 * The font-size a browser would apply to `.<cls>`: highest specificity wins,
 * latest declaration wins among equals. `null` when nothing declares one — i.e.
 * the class inherits, which is exactly what the bug looked like.
 */
function resolveFontSize(rules, cls) {
  const hits = []
  rules.forEach((rule, order) => {
    rule.selector.split(',').forEach((part) => {
      const sel = part.trim()
      if (!new RegExp(`\\.${cls}(?![\\w-])`).test(sel)) return
      const size = rule.decls['font-size']
      if (!size) return
      hits.push({ sel, size, order, spec: specificity(sel) })
    })
  })
  if (!hits.length) return null
  const max = hits.reduce((a, h) => (cmpSpec(h.spec, a.spec) > 0 ? h : a))
  const top = hits.filter((h) => cmpSpec(h.spec, max.spec) === 0)
  return top[top.length - 1]
}

const HEADINGS = ['cm-header-1', 'cm-header-2', 'cm-header-3', 'cm-header-4', 'cm-header-5', 'cm-header-6']
const px = (r) => (r && r.size.endsWith('em') ? Number.parseFloat(r.size) : null)

// ── 4. control FIRST, in isolation ────────────────────────────────────────
// Mounting both views into one document would let the fixed view's rules leak
// into the control's cascade, so the control runs alone and its styles are
// wiped before the real mount.
const libExtensions = [markdown({ base: markdownLanguage }), markdownStylePlugin, editorTheme]
const ctrlView = mount(libExtensions)
const ctrlRules = collectRules()
const ctrlSizes = Object.fromEntries(HEADINGS.map((c) => [c, resolveFontSize(ctrlRules, c)]))
const ctrlHtml = ctrlView.dom.innerHTML
ctrlView.destroy()
wipeStyles()

check(
  'control: the library theme really did load (its H1-H3 rules are present)',
  px(ctrlSizes['cm-header-1']) === 2 && px(ctrlSizes['cm-header-2']) === 1.5 && px(ctrlSizes['cm-header-3']) === 1.25,
  HEADINGS.slice(0, 3).map((c) => `${c}=${ctrlSizes[c]?.size ?? 'none'}`).join(', '),
)
check(
  'control: WITHOUT cmTheme, H4/H5/H6 declare no font-size (the reported bug)',
  !ctrlSizes['cm-header-4'] && !ctrlSizes['cm-header-5'] && !ctrlSizes['cm-header-6'],
  HEADINGS.slice(3).map((c) => `${c}=${ctrlSizes[c]?.size ?? 'none'}`).join(', '),
)
check(
  'control: the H4/H5/H6 lines are still emitted and classed (so the missing rule bites)',
  ['cm-header-4', 'cm-header-5', 'cm-header-6'].every((c) => ctrlHtml.includes(c)),
  `h4=${ctrlHtml.includes('cm-header-4')} h5=${ctrlHtml.includes('cm-header-5')} h6=${ctrlHtml.includes('cm-header-6')}`,
)

// ── 5. the real thing ─────────────────────────────────────────────────────
const view = mount([...libExtensions, cmTheme(false)])
const rules = collectRules()
const sizes = Object.fromEntries(HEADINGS.map((c) => [c, resolveFontSize(rules, c)]))

check(
  'styles: CodeMirror injected a stylesheet into document.head',
  win.document.querySelectorAll('style').length > 0 && rules.length > 0,
  `style tags=${win.document.querySelectorAll('style').length}, rules=${rules.length}`,
)

// The premise: the library's combined H4/H5/H6 rule carries no font-size.
{
  const lib = rules.find((r) => /\.cm-header-4/.test(r.selector) && /\.cm-header-6/.test(r.selector))
  check(
    'premise: the library rule `.cm-header-4, .cm-header-5, .cm-header-6` declares no font-size',
    !!lib && !lib.decls['font-size'],
    lib ? `selector=${JSON.stringify(lib.selector)} font-size=${JSON.stringify(lib.decls['font-size'] ?? null)}` : 'library rule not found',
  )
}

for (const cls of ['cm-header-4', 'cm-header-5', 'cm-header-6']) {
  check(
    `theme: a .${cls} rule declares a font-size`,
    !!sizes[cls],
    sizes[cls]
      ? `winner ${sizes[cls].sel} {font-size:${sizes[cls].size}}`
      : `no font-size for .${cls}; candidate selectors=${JSON.stringify(rules.filter((r) => new RegExp(`\\.${cls}(?![\\w-])`).test(r.selector)).map((r) => r.selector))}`,
  )
}

check(
  'theme: H4, H5 and H6 use strictly decreasing font sizes',
  px(sizes['cm-header-4']) !== null &&
    px(sizes['cm-header-5']) !== null &&
    px(sizes['cm-header-6']) !== null &&
    px(sizes['cm-header-4']) > px(sizes['cm-header-5']) &&
    px(sizes['cm-header-5']) > px(sizes['cm-header-6']),
  `h4=${sizes['cm-header-4']?.size}, h5=${sizes['cm-header-5']?.size}, h6=${sizes['cm-header-6']?.size}`,
)

check(
  'theme: the H4-H6 ladder continues below H3 (1.25em) and stays in a sane range',
  px(sizes['cm-header-3']) === 1.25 &&
    px(sizes['cm-header-4']) < px(sizes['cm-header-3']) &&
    // H5/H6 are deliberately *smaller* than body text — the code's comment ties
    // them to the paper's 14px/13px headings at a 15px base.
    px(sizes['cm-header-6']) >= 0.7 &&
    px(sizes['cm-header-4']) <= 1.2,
  `h3=${sizes['cm-header-3']?.size}, h4=${sizes['cm-header-4']?.size}, h5=${sizes['cm-header-5']?.size}, h6=${sizes['cm-header-6']?.size}`,
)

check(
  'theme: H1-H3 keep the library ladder (2 / 1.5 / 1.25em) — cmTheme does not override it',
  px(sizes['cm-header-1']) === 2 && px(sizes['cm-header-2']) === 1.5 && px(sizes['cm-header-3']) === 1.25,
  HEADINGS.slice(0, 3).map((c) => `${c}=${sizes[c]?.size}`).join(', '),
)

// The heading classes must actually be applied to the rendered lines, otherwise
// the theme rules would be dead CSS.
{
  const html = view.dom.innerHTML
  const classes = ['cm-header-4', 'cm-header-5', 'cm-header-6'].map((c) => html.includes(c))
  check(
    'render: the H4/H5/H6 lines really carry their heading classes',
    classes.every(Boolean),
    `cm-header-4=${classes[0]} cm-header-5=${classes[1]} cm-header-6=${classes[2]}`,
  )
}

// The dark flag must not change the heading sizes (it is passed through to
// CodeMirror's theme-type only).
{
  wipeStyles()
  const darkView = mount([...libExtensions, cmTheme(true)])
  const darkSizes = Object.fromEntries(HEADINGS.map((c) => [c, resolveFontSize(collectRules(), c)]))
  darkView.destroy()
  check(
    'theme: cmTheme(true) yields the same heading ladder as cmTheme(false)',
    HEADINGS.every((c) => darkSizes[c]?.size === sizes[c]?.size),
    HEADINGS.map((c) => `${c}: light=${sizes[c]?.size} dark=${darkSizes[c]?.size}`).join(', '),
  )
}

// ── 6. report ─────────────────────────────────────────────────────────────
view.destroy()
rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
console.log('\n  Articler source-mode heading theme — independent test\n')
for (const r of results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
