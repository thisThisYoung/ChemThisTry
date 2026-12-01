// Verify the default Articler article template + wiki-link doc seeding.
// Reads src/lib/startProjects.ts, extracts ARTICLE_TEMPLATE_MD verbatim,
// and asserts all user-required content plus the [[双链链接]] doc seeding.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')
const file = resolve(root, 'src/lib/startProjects.ts')
const src = readFileSync(file, 'utf8')

// --- extract ARTICLE_TEMPLATE_MD verbatim (handles inner escaped backticks) ---
const start = src.indexOf('export const ARTICLE_TEMPLATE_MD = `')
if (start < 0) { console.error('FAIL: ARTICLE_TEMPLATE_MD not found'); process.exit(1) }
const open = src.indexOf('`', start)
let i = open + 1, out = '', escaped = false
while (i < src.length) {
  const c = src[i]
  if (escaped) { out += c === '`' ? '`' : '\\' + c; escaped = false; i++; continue }
  if (c === '\\') { escaped = true; i++; continue }
  if (c === '`') break
  out += c; i++
}
const tpl = out

let pass = 0, fail = 0
const check = (name, cond) => {
  if (cond) { pass++; console.log('  PASS', name) }
  else { fail++; console.log('  FAIL', name) }
}

console.log('\n[1] Template content contract')
const headings = ['# 一级标题','## 二级标题','### 三级标题','#### 四级标题','##### 五级标题','###### 六级标题']
headings.forEach(h => check(`heading ${h}`, tpl.includes(h)))

const inline = '正文<sup>上标</sup><sub>下标</sub>**加粗***斜体*~~删除线~~<u>下划线</u>==高亮== `行内代码`$行内公式$'
check('merged inline line (sup/sub/bold/italic/strike/u/highlight/code/inline-math)', tpl.includes(inline))

check('待办事项 (task, not 代办)', tpl.includes('- [ ] 待办事项') && !tpl.includes('代办'))
check('完成事项 task', tpl.includes('- [x] 完成事项'))
check('table', tpl.includes('| 表头') && tpl.includes('| --- | --- |'))
check('unordered list', tpl.includes('- 无序列表'))
check('ordered list', tpl.includes('1. 有序列表'))
check('blockquote', tpl.includes('> 引用块'))
check('code block', tpl.includes('```') && tpl.includes('代码块'))
check('math block $$', tpl.includes('$$') && tpl.includes('公式块'))
check('external link', tpl.includes('[外部链接](https://cn.bing.com/)'))
check('wikilink [[双链链接]] on its own line', /\n\[\[双链链接\]\]\s*$/.test('\n' + tpl))
check('NO trailing period on wikilink', !tpl.includes('[[双链链接]]。') && !tpl.includes('[[双链链接]].'))

console.log('\n[2] Wiki-link doc seeding in createArticleProject')
check("creates blank article doc named '双链链接'", src.includes("addDoc('article', '双链链接')"))
check('seeds that doc with empty text', src.includes('setArticleText(linkDoc.id, \'\')'))
check('comment explains Obsidian-style resolution', src.includes('resolveTarget'))

console.log('\n[3] Structural sanity via markdown-it parse')
try {
  const mdPath = resolve(root, 'node_modules/.pnpm/markdown-it@14.3.2/node_modules/markdown-it/dist/markdown-it.js')
  const MarkdownIt = (await import(mdPath)).default
  const taskPath = resolve(root, 'node_modules/.pnpm/markdown-it-task-lists@2.1.1/node_modules/markdown-it-task-lists/index.js')
  const taskLists = (await import(taskPath)).default
  const md = new MarkdownIt({ html: true, linkify: true }).use(taskLists)
  const html = md.render(tpl)
  check('renders 6 <h1>..<h6>', (html.match(/<h[1-6]/g) || []).length === 6)
  check('renders a <table>', html.includes('<table>'))
  check('renders <ul> (unordered + task)', html.includes('<ul>'))
  check('renders <ol> (ordered)', html.includes('<ol>'))
  check('renders <blockquote>', html.includes('<blockquote>'))
  check('renders <pre><code> (code block)', html.includes('<pre>') && html.includes('<code>'))
  // Note: ==highlight== is a custom Articler dialect (handled by buildExtensions),
  // so vanilla markdown-it leaves it as literal text `==高亮==`. That literal is
  // asserted in [1]; here we verify the standard inline marks it DOES render.
  const inlineHtmlOk = html.includes('<sup>') && html.includes('<sub>') && html.includes('<strong>') && html.includes('<em>') && html.includes('<u>') && html.includes('<code>')
  const highlightLiteralPreserved = html.includes('==高亮==')
  check('renders <p> with inline marks (sup/sub/bold/italic/u/code)', inlineHtmlOk)
  check('highlight ==高亮== preserved as literal for custom dialect', highlightLiteralPreserved)
  check('renders external <a> link', html.includes('href="https://cn.bing.com/"'))
  check('math block + wikilink survive as text (custom dialects)', html.includes('公式块') && html.includes('[[双链链接]]'))
  console.log('\n--- rendered HTML (first 1200 chars) ---')
  console.log(html.slice(0, 1200))
} catch (e) {
  console.log('  SKIP markdown-it parse:', e.message)
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
