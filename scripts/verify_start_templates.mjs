// Verification for the start-wizard template additions (#1146):
//   1. `ARTICLE_TEMPLATE_MD` matches the requested demo content byte-for-byte.
//   2. That content round-trips through the real Articler editor: the first
//      save may upgrade nothing (the template already uses canonical spellings)
//      and re-parsing converges to a fixed point with every expected mark
//      present.
//   3. StartWizard gates the Flow / Article cards on the plugin ids, and
//      startProjects exposes createFlowProject / createArticleProject.
//
// Usage (repo root): node scripts/verify_start_templates.mjs
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()
const results = []
const check = (name, pass, detail = '') => results.push({ name, pass, detail })

// ── 1. bundle the template constant + the Articler extension set ──────────
const out = await build({
  stdin: {
    contents: [
      `export { ARTICLE_TEMPLATE_MD } from './src/lib/startProjects.ts'`,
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
  logLevel: 'warning',
  write: false,
})
const dir = mkdtempSync(join(tmpdir(), 'start-templates-'))
const file = join(dir, 'bundle.mjs')
writeFileSync(file, out.outputFiles[0].text)

// ── 2. DOM globals (same recipe as test_articler_marks_roundtrip) ─────────
const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
function expose(name, value) {
  try {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  } catch {
    /* keep the host's own global */
  }
}
win.document.documentElement.style.height = '100%'
expose('window', win)
expose('document', win.document)
expose('navigator', win.navigator)
expose('DOMParser', win.DOMParser)
expose('XMLSerializer', win.XMLSerializer)
expose('Node', win.Node)
expose('Element', win.Element)
expose('HTMLElement', win.HTMLElement)
expose('DocumentFragment', win.DocumentFragment)
expose('Text', win.Text)
expose('Range', win.Range)
expose('Event', win.Event)
expose('CustomEvent', win.CustomEvent)
expose('KeyboardEvent', win.KeyboardEvent)
expose('MouseEvent', win.MouseEvent)
expose('MutationObserver', win.MutationObserver)
expose('getComputedStyle', win.getComputedStyle.bind(win))
expose('requestAnimationFrame', (cb) => win.setTimeout(() => cb(Date.now()), 16))
expose('cancelAnimationFrame', (id) => win.clearTimeout(id))
expose('matchMedia', () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
}))

const { ARTICLE_TEMPLATE_MD, buildExtensions, Editor } = await import(pathToFileURL(file).href)

// ── 3. the constant matches the requested demo content verbatim ───────────
// (Same constructs as the user's list; blank lines between blocks keep each
// element in its own paragraph — a bare newline is a soft break, and the first
// save would otherwise collapse the tour and degrade the block math.)
const REQUESTED = `# 一级标题

## 二级标题

### 三级标题

#### 四级标题

##### 五级标题

###### 六级标题

正文<sup>上标</sup><sub>下标</sub>**加粗***斜体*~~删除线~~<u>下划线</u>==高亮== \`行内代码\`$行内公式$

| 表头  |     |
| --- | --- |
| 表格  |     |

- 无序列表

1. 有序列表

- [ ] 待办事项

- [x] 完成事项

> 引用块

\`\`\`
代码块
\`\`\`

$$
公式块
$$

[外部链接](https://cn.bing.com/)

[[双链链接]]`
check('ARTICLE_TEMPLATE_MD matches the requested demo content verbatim', ARTICLE_TEMPLATE_MD === REQUESTED, `got ${JSON.stringify(ARTICLE_TEMPLATE_MD)}`)

// ── 4. round-trip through the real editor ──────────────────────────────────
const host = win.document.getElementById('host')
const editor = new Editor({ element: host, extensions: buildExtensions(), content: '' })
const roundTrip = (md) => {
  editor.commands.setContent(md, false)
  return editor.storage.markdown.getMarkdown()
}

const pass1 = roundTrip(ARTICLE_TEMPLATE_MD)
const pass2 = roundTrip(pass1)
check('template round-trips to a fixed point by the second save', pass2 === pass1, `pass1=${JSON.stringify(pass1)}\n        pass2=${JSON.stringify(pass2)}`)

const runs = []
const visit = (n) => {
  if (n.type === 'text') runs.push((n.marks ?? []).map((m) => m.type))
  ;(n.content ?? []).forEach(visit)
}
visit(editor.getJSON())
// Mark census: every inline construct the template demonstrates survives as a
// real mark after the round-trip. TipTap JSON spells node/mark types as
// {"type": "<name>"} — there is no "name" key.
const json = editor.getJSON()
const markNames = ['bold', 'italic', 'strike', 'underline', 'highlight', 'superscript', 'subscript', 'link']
for (const m of markNames) {
  check(`template keeps the ${m} mark`, JSON.stringify(json).includes(`"type":"${m}"`), `marks present=${JSON.stringify(runs)}`)
}
check('template keeps the wiki link node', JSON.stringify(json).includes('"type":"wikilink"'), '')
check('template keeps the math block and inline math', JSON.stringify(json).includes('"type":"mathBlock"') && JSON.stringify(json).includes('"type":"mathInline"'), `json=${JSON.stringify(json).slice(0, 400)}…`)
check('template keeps the task list items', JSON.stringify(json).includes('taskList') && JSON.stringify(json).includes('taskItem'), '')
check('template keeps the table', JSON.stringify(json).includes('"table"'), '')
check('template keeps the blockquote', JSON.stringify(json).includes('blockquote'), '')

// ── 5. static wiring: the wizard gates on the plugin ids ───────────────────
const wiz = readFileSync(join(ROOT, 'src/components/StartWizard.tsx'), 'utf8')
check('StartWizard imports createFlowProject/createArticleProject', wiz.includes('createFlowProject') && wiz.includes('createArticleProject'), '')
check('StartWizard gates the flow card on the flowviewer plugin id', wiz.includes("enabledPlugins.has('flowviewer')"), '')
check('StartWizard gates the article card on the articler plugin id', wiz.includes("enabledPlugins.has('articler')"), '')
const sp = readFileSync(join(ROOT, 'src/lib/startProjects.ts'), 'utf8')
check('startProjects exports both template starters', sp.includes('export function createFlowProject') && sp.includes('export function createArticleProject'), '')
check('article template seeds a blank 双链链接 doc for the wiki link', sp.includes("addDoc('article', '双链链接')") && sp.includes("setArticleText(linkDoc.id, '')"), '')

editor.destroy()
rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
for (const r of results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
