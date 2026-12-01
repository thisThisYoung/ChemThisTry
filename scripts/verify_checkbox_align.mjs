// Render-proof the Articler page-view task-list checkbox alignment.
// Uses the project's already-cached "Chrome for Testing" (Playwright) binary.
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import path from 'path'

const require = createRequire(import.meta.url)
const { chromium } = require(
  process.env.CHROME_FOR_TESTING_PATH || 'chrome-for-testing',  // set to your Chrome for Testing binary
)
const CHROME =
  process.env.PLAYWRIGHT_MODULE_PATH || 'playwright',  // path to an installed playwright module

const BASE = `
.ctt-article-prose {
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: 15px; line-height: 1.75; color: #1a1a1a;
}
.ctt-article-prose li > p { margin: 0; }
`

const SHARED_TASKLIST = `
.ctt-article-prose ul[data-type='taskList'] { list-style: none; padding-left: 0.15em; }
.ctt-article-prose ul[data-type='taskList'] li { display: flex; align-items: flex-start; gap: 0.5em; }
.ctt-article-prose ul[data-type='taskList'] li > div { flex: 1 1 auto; }
.ctt-article-prose ul[data-type='taskList'] input[type='checkbox'] { width: 15px; height: 15px; margin: 0; accent-color: #28b894; }
`

const VARIANTS = {
  old_margin: {
    name: 'OLD current code: margin-top 0.375em on inline label',
    css: `${SHARED_TASKLIST}
.ctt-article-prose ul[data-type='taskList'] li > label { flex: 0 0 auto; margin-top: 0.375em; line-height: 1.75; user-select: none; }
`,
  },
  new_inlineflex: {
    name: 'NEW label only: inline-flex height 1.75em align-items:center',
    css: `${SHARED_TASKLIST}
.ctt-article-prose ul[data-type='taskList'] li > label { flex: 0 0 auto; display: inline-flex; align-items: center; height: 1.75em; margin: 0; user-select: none; }
`,
  },
  p_margin_fix: {
    name: 'TEST: kill p margin inside task item, keep old inline label',
    css: `${SHARED_TASKLIST}
.ctt-article-prose ul[data-type='taskList'] li > label { flex: 0 0 auto; margin-top: 0.375em; line-height: 1.75; user-select: none; }
.ctt-article-prose ul[data-type='taskList'] li > div > p { margin: 0; }
`,
  },
  combined: {
    name: 'PROPOSED FIX: new label + kill p margin inside task item',
    css: `${SHARED_TASKLIST}
.ctt-article-prose ul[data-type='taskList'] li > label { flex: 0 0 auto; display: inline-flex; align-items: center; height: 1.75em; margin: 0; user-select: none; }
.ctt-article-prose ul[data-type='taskList'] li > div > p { margin: 0; }
`,
  },
}

const DOM = `
<ul data-type="taskList">
  <li data-type="taskItem">
    <label contenteditable="false"><input type="checkbox" checked></label>
    <div><p>完成事项：勾选框应与这一行文字垂直居中对齐（中文混排 ABC 123）。</p></div>
  </li>
  <li data-type="taskItem">
    <label contenteditable="false"><input type="checkbox"></label>
    <div><p>待办事项：另一行同样应当居中，且多行文字也不应把勾选框推走。</p></div>
  </li>
  <li data-type="taskItem">
    <label contenteditable="false"><input type="checkbox"></label>
    <div><p>多行待办：第一行。第二行文字用来验证勾选框是否仍对齐首行，而不是掉到整块中央。</p></div>
  </li>
</ul>
`

function page(css) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE}${css}</style></head>
<body style="margin:40px"><div class="ctt-article-prose">${DOM}</div></body></html>`
}

function measureScript() {
  const out = []
  document.querySelectorAll("ul[data-type='taskList'] li").forEach((li, i) => {
    const cb = li.querySelector("input[type='checkbox']")
    const label = li.querySelector(":scope > label")
    const div = li.querySelector(":scope > div")
    const p = div.querySelector('p')
    const cbRect = cb.getBoundingClientRect()
    const labelRect = label.getBoundingClientRect()
    const pRect = p.getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(p)
    const lineRect = range.getClientRects()[0]
    const cbCenter = cbRect.top + cbRect.height / 2
    const textCenter = lineRect.top + lineRect.height / 2
    out.push({
      li: i,
      labelTop: +labelRect.top.toFixed(2),
      labelHeight: +labelRect.height.toFixed(2),
      pTop: +pRect.top.toFixed(2),
      lineTop: +lineRect.top.toFixed(2),
      cbTop: +cbRect.top.toFixed(2),
      cbHeight: +cbRect.height.toFixed(2),
      cbCenter: +cbCenter.toFixed(2),
      textCenter: +textCenter.toFixed(2),
      offset: +(cbCenter - textCenter).toFixed(2),
    })
  })
  return out
}

const dir = '/tmp/checkbox_verify'
require('fs').mkdirSync(dir, { recursive: true })

const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
})
const ctx = await browser.newContext({ viewport: { width: 700, height: 400 }, deviceScaleFactor: 2 })
const errors = []
ctx.on('pageerror', (e) => errors.push(String(e)))

const results = {}
for (const [key, v] of Object.entries(VARIANTS)) {
  const pg = await ctx.newPage()
  await pg.setContent(page(v.css), { waitUntil: 'networkidle' })
  const meas = await pg.evaluate(measureScript)
  await pg.screenshot({ path: path.join(dir, `${key}.png`) })
  results[key] = { name: v.name, meas }
  await pg.close()
}

await browser.close()

console.log('PAGE ERRORS:', errors.length ? errors : 'none')
for (const [key, { name, meas }] of Object.entries(results)) {
  console.log(`\n${key}: ${name}`)
  for (const m of meas) {
    const ok = Math.abs(m.offset) <= 2
    console.log(
      `  li${m.li}: labelTop=${m.labelTop} labelH=${m.labelHeight} pTop=${m.pTop} lineTop=${m.lineTop} ` +
        `cbCenter=${m.cbCenter} textCenter=${m.textCenter} offset=${m.offset}px ` +
        (ok ? '(aligned ✓)' : m.offset < 0 ? '(ABOVE text ✗)' : '(BELOW text ✗)'),
    )
  }
}
console.log(`\nScreenshots: ${dir}/`)
