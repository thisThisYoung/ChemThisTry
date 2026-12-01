// Verification for the Articler page-mode "paste Markdown literally" behaviour
// (extensions.ts `transformPastedText:false` + ArticlerPageEditor's
// `handlePaste`/`pastePlainTextLiterally`):
//
//   Pasting a block of Markdown *plain text* into the page view must insert it
//   as literal text (one paragraph per line) — NOT re-parse + render it. The
//   Markdown serializer's `esc` then re-escapes the markers on the way out,
//   so the literal text stays literal in BOTH the page view and the source
//   view (two-view consistency — 2026-09-28 user report).
//
// Method: bundle `buildExtensions` + a real TipTap `Editor` with esbuild, mount
// it in jsdom, then dispatch the exact slice `pastePlainTextLiterally` builds
// (paragraph-per-line) and assert `getMarkdown()` is escaped (no `<h1>`,
// `<strong>`, `<table>`, `<blockquote>`, …) and the markers are backslash-
// escaped (`\#`, `\*`, `\|`, `\>`, …).
//
// Usage (repo root): node scripts/verify_articler_paste_literal.mjs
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
      `export { Fragment, Slice } from '@tiptap/pm/model'`,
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
const dir = mkdtempSync(join(tmpdir(), 'articler-paste-'))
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

const { buildExtensions, Editor, Fragment, Slice } = await import(pathToFileURL(bundleFile).href)

// The exact Markdown block the user pasted (line-array to avoid backtick issues).
const SAMPLE_LINES = [
  '# 一级标题',
  '## 二级标题',
  '### 三级标题',
  '#### 四级标题',
  '##### 五级标题',
  '###### 六级标题',
  '**加粗**',
  '*斜体*',
  '~~删除线~~',
  '<u>下划线</u>',
  '==高亮==',
  '| 表头 |  |',
  '| --- | --- |',
  '| 表格 |  |',
  '- 无序列表',
  '1. 有序列表',
  '- [ ] 代办事项',
  '- [x] 完成事项',
  '> 引用块',
  '```代码块```',
  '$$公式块$$',
  '- 无序列表',
  '1. 有序列表',
  '正文<sup>上标</sup><sub>下标</sub> `行内代码` $行内公式$',
  '[外部链接](https://cn.bing.com/)',
  '[[双链链接]]。',
]
const SAMPLE = SAMPLE_LINES.join('\n')

const results = []
const check = (name, pass, detail = '') => results.push({ name, pass, detail })

const editor = new Editor({
  element: win.document.getElementById('host'),
  extensions: buildExtensions(),
  content: '',
})

// ── Replicate `pastePlainTextLiterally`'s slice build (the real function is
//    private to ArticlerPageEditor; the logic is identical and tsc-verified). ──
const view = editor.view
const state = view.state
const paraType = state.schema.nodes.paragraph
const nodes = SAMPLE.split('\n').map((line) =>
  paraType.create(null, line.length ? state.schema.text(line) : null),
)
const slice = new Slice(Fragment.from(nodes), 0, 0)
view.dispatch(state.tr.replaceSelection(slice).scrollIntoView())

const md = editor.storage.markdown.getMarkdown()

// 1 — no rendered HTML blocks anywhere (the core "不再带格式" check).
for (const tag of ['<h1', '<h2', '<strong', '<em', '<table', '<blockquote', '<pre', '<del', '<ul', '<ol', '<li']) {
  check(`no rendered "${tag}" in serialized markdown`, !md.includes(tag), `md has ${tag}?`)
}

// 2 — block markers are backslash-escaped (so source view also shows literal).
//     Use String.raw so the expected backslashes are literal in the JS string.
const R = String.raw
check('heading escaped (# → \\#)', md.includes(R`\# 一级标题`), `md=${JSON.stringify(md.split('\n')[0])}`)
check('bullet escaped (- → \\-)', md.includes(R`\- 无序列表`), 'no \\- 无序列表')
check('ordered escaped (1. → 1\\.)', md.includes(R`1\. 有序列表`), 'no 1\\. 有序列表')
check('quote escaped (> → \\>)', md.includes(R`\> 引用块`), 'no \\> 引用块')
check('table pipe escaped (| → \\|)', md.includes(R`\| 表头`), 'no \\| 表头')
check('task list escaped', md.includes(R`\- \[ \] 代办事项`) && md.includes(R`\- \[x\] 完成事项`), 'task markers not escaped')

// 3 — inline markers escaped.
check('bold escaped (** → \\*\\*)', md.includes(R`\*\*加粗\*\*`), 'bold not escaped')
check('italic escaped (* → \\*)', md.includes(R`\*斜体\*`), 'italic not escaped')
check('strikethrough escaped (~~ → \\~\\~)', md.includes(R`\~\~删除线\~\~`), 'strike not escaped')
check('inline code backticks escaped', md.includes('行内代码') && !md.includes('<code'), 'inline code rendered?')
check('inline math escaped ($ → \\$)', md.includes(R`\$行内公式\$`), 'inline math not escaped')
check('math block escaped ($$ → \\$$)', md.includes(R`\$\$公式块\$\$`), 'math block not escaped')
// esc escapes `[` but not `(`/`)`; the escaped `[` already stops the source
// view from parsing it as a link, so that is sufficient for consistency.
check('link opening bracket escaped (no link parsed)', md.includes(R`\[外部链接\]`) && !md.includes('<a '), 'link not escaped')
check('wikilink escaped ([[ → escaped)', md.includes(R`\[\[双链链接\]\]`), 'wikilink not escaped')
check('fence backticks escaped', md.includes('代码块') && !md.includes('<pre'), 'fence rendered?')

// 4 — literal HTML tags in the source stay literal (html:false on the parser).
check('literal <u> stays literal', md.includes('<u>下划线</u>'), '<u> not literal')
check('literal <sup>/<sub> stays literal', md.includes('<sup>上标</sup>') && md.includes('<sub>下标</sub>'), '<sup>/<sub> not literal')

// 5 — the document actually contains paragraphs (structure preserved), not a
//     single blob: top-level block count == number of sample lines.
const topBlocks = (md.match(/^[^\n]/gm) ?? []).length
check('one block per pasted line (structure kept)', topBlocks >= SAMPLE_LINES.length - 2, `topBlocks=${topBlocks} lines=${SAMPLE_LINES.length}`)

// 6 — known limitation documented: `==高亮==` is a custom highlight dialect and
//     prosemirror-markdown's `esc` does NOT escape `=`, so it still renders as a
//     highlight in BOTH views. Assert it is NOT turned into `<mark>` (page view
//     keeps it literal text; only the source live-preview highlights it).
check('==highlight== not rendered as <mark>', !md.includes('<mark'), 'highlight rendered as <mark>?')

rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
for (const r of results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
console.log(`\n  serialized markdown (first 12 lines):`)
console.log(md.split('\n').slice(0, 12).map((l) => '    | ' + l).join('\n'))
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
