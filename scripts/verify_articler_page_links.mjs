// Verification for the Articler page-mode external-link following
// (`src/plugins/articler/pageLinks.ts`):
//
//   The paper is a contenteditable + TipTap Link with `openOnClick: false`,
//   so clicking an external `<a>` in the page view did nothing. The helper
//   wired into `editorProps.handleClick` must:
//     - open plain http(s) links in a new context (left click, no modifier
//       requirement) — via window.open(href, '_blank', 'noopener,noreferrer');
//     - find the anchor through nested inline marks (closest('a[href]'));
//     - ignore non-http targets (relative, mailto:, javascript:, empty);
//     - ignore non-left clicks and clicks outside any anchor.
//
// Method: bundle the helper with esbuild, mount it against a jsdom window,
// stub `window.open`, and feed it synthetic event objects + real DOM anchors.
//
// Usage (repo root): node scripts/verify_articler_page_links.mjs
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()

// ── 1. bundle the helper ───────────────────────────────────────────────────
const out = await build({
  stdin: {
    contents: `export { followExternalLink } from './src/plugins/articler/pageLinks.ts'`,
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

const dir = mkdtempSync(join(tmpdir(), 'articler-links-'))
const file = join(dir, 'bundle.mjs')
writeFileSync(file, out.outputFiles[0].text)

// ── 2. jsdom window (real DOM so closest() runs for real) ──────────────────
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
})
const win = dom.window
function expose(name, value) {
  try {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  } catch {
    /* keep the host's own global */
  }
}
expose('window', win)
expose('document', win.document)
expose('Node', win.Node)
expose('Element', win.Element)
expose('HTMLElement', win.HTMLElement)

const { followExternalLink } = await import(pathToFileURL(file).href)

// ── 3. harness ─────────────────────────────────────────────────────────────
const results = []
const check = (name, pass, detail = '') => results.push({ name, pass, detail })

const opened = []
win.open = (href, target, features) => {
  opened.push({ href, target, features })
  return null
}

function anchor(href, inner = 'link', wrap = '') {
  const a = win.document.createElement('a')
  if (href !== null) a.setAttribute('href', href)
  a.textContent = inner
  if (!wrap) win.document.body.appendChild(a)
  else {
    const host = win.document.createElement(wrap)
    host.appendChild(a)
    win.document.body.appendChild(host)
    return host.querySelector('a')
  }
  return a
}

const click = (el, button = 0) => followExternalLink({ target: el, button })

// 1 — plain http(s) link opens with the safe target/features.
opened.length = 0
check(
  'https link: left click opens in a new context',
  click(anchor('https://cn.bing.com/')) === true &&
    JSON.stringify(opened) ===
      JSON.stringify([{ href: 'https://cn.bing.com/', target: '_blank', features: 'noopener,noreferrer' }]),
  `opened=${JSON.stringify(opened)}`,
)

// 2 — http (non-secure) also opens.
opened.length = 0
check('http link: opens too', click(anchor('http://example.com/x')) === true && opened.length === 1, `opened=${JSON.stringify(opened)}`)

// 3 — nested anchors (link text wrapped in another inline element) resolve
//     through closest().
opened.length = 0
const nested = anchor('https://example.com/nested', 'link', 'strong')
check('nested anchor (inside <strong>): opens', click(nested) === true && opened.length === 1, `opened=${JSON.stringify(opened)}`)

// 4 — non-http targets are never opened.
for (const [name, href] of [
  ['relative', '#section'],
  ['mailto', 'mailto:a@b.c'],
  ['javascript', 'javascript:alert(1)'],
  ['empty', ''],
]) {
  opened.length = 0
  check(`${name} href: ignored`, click(anchor(href)) === false && opened.length === 0, `opened=${JSON.stringify(opened)}`)
}

// 5 — non-left buttons are ignored (middle-click aux handling etc.).
opened.length = 0
check('middle click: ignored', click(anchor('https://example.com/m'), 1) === false && opened.length === 0, `opened=${JSON.stringify(opened)}`)

// 6 — clicks outside any anchor are not consumed (PM keeps caret handling).
check('click outside an anchor: not consumed', followExternalLink({ target: win.document.body, button: 0 }) === false, '')

// 7 — a targetless event is tolerated (defensive; PM always passes one).
check('null target: not consumed', followExternalLink({ target: null, button: 0 }) === false, '')

rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
for (const r of results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
