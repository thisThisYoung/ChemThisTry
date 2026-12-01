/**
 * Headless regression for the mathInline parse guards (#1244 follow-up 4):
 * the closing-$ currency guard is DIGITS-ONLY — `$行内公式$aaaa` (no space,
 * letter glued after the closing $) must parse as real inline math, while
 * "$5 and $10" currency text stays literal. Also verifies the DOCX export
 * emits a real <m:oMath> for the no-space case (the user's bug: the literal
 * `$…$` text leaked into Word).
 *
 * Run: node scripts/test_articler_math_inline.mjs
 */
import { build } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')

const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
globalThis.window = win
globalThis.document = win.document
globalThis.DOMParser = win.DOMParser
globalThis.Node = win.Node
globalThis.Element = win.Element
globalThis.HTMLElement = win.HTMLElement
globalThis.Text = win.Text
globalThis.DocumentFragment = win.DocumentFragment
globalThis.MutationObserver = win.MutationObserver
globalThis.ResizeObserver = win.ResizeObserver ?? class { observe() {} unobserve() {} disconnect() {} }
globalThis.Window = win.Window
globalThis.Event = win.Event
globalThis.CustomEvent = win.CustomEvent
globalThis.localStorage = win.localStorage
globalThis.getComputedStyle = win.getComputedStyle
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
globalThis.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} })

let pass = 0
let fail = 0
function check(name, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`  ok  ${name}`)
  } else {
    fail++
    console.error(`FAIL  ${name}${detail ? ' — ' + detail : ''}`)
  }
}

const ROOT = process.cwd()
const outDir = mkdtempSync(join(tmpdir(), 'ctt-math-inline-test-'))
const outfile = join(outDir, 'bundle.mjs')
await build({
  stdin: {
    contents: [
      `export { buildExtensions } from './src/plugins/articler/extensions.ts'`,
      `export { pmToDocx } from './src/plugins/articler/export/exportDocx.ts'`,
      `export { Editor } from '@tiptap/core'`,
      `export { default as JSZip } from '${require.resolve('jszip', {
        paths: [join(ROOT, 'node_modules/docx')],
      })}'`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'tsx',
  },
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  define: { __CTT_WEB__: 'false', global: 'globalThis' },
  external: ['electron', 'jsdom'],
  jsx: 'automatic',
  logLevel: 'warning',
})

const { buildExtensions, pmToDocx, Editor, JSZip } = await import(pathToFileURL(outfile).href)

function parseInline(md) {
  const el = win.document.createElement('div')
  win.document.body.appendChild(el)
  const editor = new Editor({ element: el, extensions: buildExtensions(''), content: md })
  const para = editor.getJSON().content?.[0]
  const round = editor.storage.markdown?.getMarkdown?.()
  editor.destroy()
  el.remove()
  return { nodes: para?.content ?? [], round }
}

const mathCount = (nodes) => nodes.filter((n) => n.type === 'mathInline').length
const texOf = (nodes) => nodes.find((n) => n.type === 'mathInline')?.attrs?.tex

console.log('── mathInline closing-$ guard (digits-only, #1244 follow-up 4) ──')

{
  const { nodes, round } = parseInline('$行内公式$' + 'a'.repeat(10))
  check('no-space CJK+letter parses as math', mathCount(nodes) === 1, JSON.stringify(nodes))
  check('no-space tex correct', texOf(nodes) === '行内公式')
  check(
    'letters after close stay plain text (no $ leak)',
    nodes.some((n) => n.type === 'text' && n.text === 'a'.repeat(10)),
  )
  check('no literal $ in parsed nodes', nodes.every((n) => !(n.text ?? '').includes('$')))
  check('round-trip re-serializes $…$', round === '$行内公式$' + 'a'.repeat(10), round)
}
{
  const { nodes } = parseInline('$行内公式$ 后面有空格')
  check('space variant still parses', mathCount(nodes) === 1 && texOf(nodes) === '行内公式')
}
{
  const { nodes } = parseInline('$行内公式$，中文标点紧随')
  check('CJK punctuation after close parses', mathCount(nodes) === 1)
}
{
  const { nodes } = parseInline('$5 and $10 are prices')
  check('currency $5 … $10 stays literal', mathCount(nodes) === 0, JSON.stringify(nodes))
}
{
  const { nodes } = parseInline('成本$5，售价$8')
  check('CJK currency stays literal', mathCount(nodes) === 0)
}
{
  const { nodes } = parseInline('a$x$b')
  check('word-joined opening $ stays literal', mathCount(nodes) === 0)
}
{
  const { nodes } = parseInline('末尾$y=x^2$')
  check('CJK before opening $ parses', mathCount(nodes) === 1 && texOf(nodes) === 'y=x^2')
}
{
  const { nodes } = parseInline('质能式 $E=mc^2$ 很有名')
  check('digit-tailing tex parses ($E=mc^2$)', mathCount(nodes) === 1 && texOf(nodes) === 'E=mc^2')
}
{
  const { nodes } = parseInline('序号 $a_1$ 与 $a_2$')
  check('subscripted digits parse', mathCount(nodes) === 2)
}
{
  const { nodes } = parseInline('$ x$ 不是公式')
  check('space before close stays literal', mathCount(nodes) === 0)
}

console.log('── DOCX export: no-space case emits real OMML ──')
{
  const { nodes } = parseInline('$行内公式$' + 'a'.repeat(10))
  const layout = {
    pageSize: 'A4',
    margins: { top: 25, right: 20, bottom: 25, left: 20 },
    pageBreakOnHr: true,
  }
  const blob = await pmToDocx({ type: 'doc', content: [{ type: 'paragraph', content: nodes }] }, { title: 't' }, layout)
  const zip = await JSZip.loadAsync(Buffer.from(await blob.arrayBuffer()))
  const xml = await zip.file('word/document.xml').async('string')
  check('export has <m:oMath>', xml.includes('<m:oMath'))
  check('export has no literal 行内公式$', !xml.includes('$行内公式$'))
  const i = xml.indexOf('行内公式')
  check(
    'math run wrapped in oMath before the a-run',
    i > -1 && xml.slice(Math.max(0, i - 300), i).includes('<m:oMath'),
  )
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
