// Independent verification of the STATIC requirements of the Articler toolbar
// batch (requirements 1, 2, 4, 5) plus the requirement-3 "liveness" chain:
//
//   (B) the bar must be LIVE in source mode. Requirement 3 is only satisfied if
//       the 27 buttons stop being `disabled` once a source-mode host is
//       published, AND if the host's `subscribe` chain actually re-renders the
//       bar. The subscription is verified twice: statically (mount with a fake
//       host, notify, watch the DOM change) and differentially (prove that
//       WITHOUT the notify nothing changes).
//   (C) requirements 1 / 2 / 4 / 5 checked against the source AND the build
//       products (dist-web, out/renderer), because a stale bundle would keep the
//       old chrome alive in the shipped app.
//
//   node scripts/verify_articler_toolbar_ui.mjs
//
// Never writes to src/ or to the repo.

import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, existsSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()

// ── results ────────────────────────────────────────────────────────────────
const results = []
const check = (group, name, pass, detail = '') => results.push({ group, name, pass, detail })
const raws = []
const raw = (s) => {
  raws.push(s)
  return s
}

const read = (p) => readFileSync(join(ROOT, p), 'utf8')
const exists = (p) => existsSync(join(ROOT, p))

// ═══════════════════════════════════════════════════════════════════════════
// C1 — requirement 1: the label under the toolbox button is gone
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'C1/req1-label'

  /** Every file under `dir` whose name/extension is text-ish. */
  function textFiles(dir) {
    const out = []
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name)
        if (e.isDirectory()) walk(p)
        else out.push(p)
      }
    }
    if (existsSync(dir)) walk(join(ROOT, dir))
    return out
  }
  const grepCount = (dir, needle) =>
    textFiles(dir).filter((f) => {
      try {
        return readFileSync(f, 'utf8').includes(needle)
      } catch {
        return false
      }
    })

  for (const dir of ['src', 'dist-web', 'out']) {
    const label = grepCount(dir, 'ctt-art-mode-label')
    const hint = grepCount(dir, 'ctt-art-tb-hint')
    const key = grepCount(dir, 'articler.sourceModeHint')
    check(
      G,
      `${dir}: no "ctt-art-mode-label" / "ctt-art-tb-hint" / "sourceModeHint" left`,
      label.length === 0 && hint.length === 0 && key.length === 0,
      raw(`${dir}: label=${JSON.stringify(label)} hint=${JSON.stringify(hint)} sourceModeHint=${JSON.stringify(key)}`),
    )
  }

  // the new class must be present in the products, otherwise we just grepped a
  // stale build that predates the change.
  for (const dir of ['dist-web', 'out']) {
    const n = grepCount(dir, 'ctt-art-tb-btn')
    const h4 = grepCount(dir, 'articler.h4')
    check(
      G,
      `${dir}: the NEW markup is present (so the greps above are not vacuous)`,
      n.length > 0 && h4.length > 0,
      raw(`${dir}: ctt-art-tb-btn in ${n.length} files, articler.h4 in ${h4.length} files`),
    )
  }
  const mt = [
    ['dist-web/index.html', 'dist-web/index.html'],
    ['out/renderer/index.html', 'out/renderer/index.html'],
  ]
    .filter(([, p]) => exists(p))
    .map(([label, p]) => `${label}=${new Date(statSync(join(ROOT, p)).mtimeMs).toISOString()}`)
    .join('  ')
  raw(`build product file mtimes: ${mt}`)

  // the Tab shortcut must really be registered
  const articler = read('src/plugins/articler/Articler.tsx')
  check(
    G,
    'Tab is bound on window in the CAPTURE phase',
    /addEventListener\(\s*'keydown'\s*,\s*onKey\s*,\s*true\s*\)/.test(articler),
    raw(
      (articler.match(/addEventListener\('keydown'[^)]*\)/g) ?? []).join(' | ') ||
        'no keydown listener found',
    ),
  )
  check(
    G,
    'the shortcut requires Ctrl/Cmd (plain Tab keeps its structural meaning)',
    /!\(e\.ctrlKey \|\| e\.metaKey\)/.test(articler),
    raw(
      (articler.match(/if \(e\.key !== 'Tab'[^)]*\)/g) ?? []).join(' | ') ||
        'shortcut guard not found',
    ),
  )
  check(
    G,
    'the shortcut yields only to the inline prompt dialog',
    /el\?\.closest\('\.ctt-art-ask-overlay'\)/.test(articler),
    raw(
      (articler.match(/closest\([^)]*\)/g) ?? []).join(' | ') || 'closest() guard not found',
    ),
  )
  check(
    G,
    'Tab calls preventDefault() before switching mode',
    /e\.preventDefault\(\)[\s\S]{0,120}setMode\(/.test(articler),
    raw('preventDefault → setMode order checked in Articler.tsx'),
  )
  const toolbarTsx = read('src/plugins/articler/ArticlerToolbar.tsx')
  check(
    G,
    'the toolbox button tooltip advertises the view-toggle shortcut',
    /\(\$\{MOD\}Tab\)/.test(toolbarTsx),
    raw((toolbarTsx.match(/const label = [^\n]*/) ?? []).join('')),
  )

  // 7 locales
  const LOCALES = ['da', 'en', 'es', 'fr', 'ja', 'zh-CN', 'zh-TW']
  const missing = []
  const hintLeft = []
  for (const l of LOCALES) {
    check(G, `locale ${l} exists`, exists(`src/i18n/locales/${l}.ts`), raw(`src/i18n/locales/${l}.ts`))
    const src = read(`src/i18n/locales/${l}.ts`)
    for (const k of ['articler.h4', 'articler.h5', 'articler.h6']) {
      if (!src.includes(`'${k}'`)) missing.push(`${l}:${k}`)
    }
    if (src.includes('sourceModeHint')) hintLeft.push(l)
  }
  check(G, 'all 7 locales define articler.h4 / h5 / h6', missing.length === 0, raw(`missing=${JSON.stringify(missing)}`))
  check(G, 'no locale still carries articler.sourceModeHint', hintLeft.length === 0, raw(`left=${JSON.stringify(hintLeft)}`))

  // t() must not fall back to the literal key
  const i18n = read('src/i18n/index.tsx')
  check(
    G,
    't() falls back locale → en → the key itself (so a missing key shows the literal)',
    /if \(locale && key in locale\) return locale\[key\]/.test(i18n) && /return key/.test(i18n),
    raw('index.tsx:116-124 — verified by reading the resolver'),
  )
  const en = read('src/i18n/locales/en.ts')
  const enVals = {}
  for (const k of ['articler.h4', 'articler.h5', 'articler.h6']) {
    enVals[k] = new RegExp(`'${k.replace('.', '\\.')}'\\s*:\\s*'([^']*)'`).exec(en)?.[1] ?? null
  }
  check(
    G,
    'the `en` locale resolves articler.h4/h5/h6 to real strings (not the literal key)',
    Object.values(enVals).every((v) => typeof v === 'string' && v.length > 0 && !v.includes('articler.')),
    raw(`en values: ${JSON.stringify(enVals)}`),
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// C2 — requirement 2: page backdrop follows the canvas surface, paper stays white
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'C2/req2-backdrop'
  const css = read('src/plugins/articler/articler.css')
  const index = read('src/index.css')

  const ruler = /\.ctt-art-page-scroll\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
  check(
    G,
    '.ctt-art-page-scroll paints itself with var(--canvas-surface, …)',
    /background:\s*var\(--canvas-surface/.test(ruler),
    raw(`rule body=${JSON.stringify(ruler.trim())}`),
  )

  const light = /:root\s*\{([\s\S]*?)\n\}/.exec(index)?.[1] ?? ''
  const dark = /:root\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/.exec(index)?.[1] ?? ''
  const lightVal = /--canvas-surface:\s*([^;]+);/.exec(light)?.[1]?.trim() ?? null
  const darkVal = /--canvas-surface:\s*([^;]+);/.exec(dark)?.[1]?.trim() ?? null
  check(
    G,
    '--canvas-surface is defined in BOTH themes',
    !!lightVal && !!darkVal,
    raw(`light=${JSON.stringify(lightVal)} dark=${JSON.stringify(darkVal)}`),
  )

  // same variable in the other content viewports
  const consumers = {
    'src/components/canvas/Canvas.tsx': /var\(--canvas-surface/,
    'src/components/graphviewer/GraphViewer.tsx': /var\(--canvas-surface/,
  }
  for (const [file, re] of Object.entries(consumers)) {
    const src = read(file)
    const lines = src.split('\n')
    const hits = lines.map((l, i) => [i + 1, l]).filter(([, l]) => re.test(l))
    check(
      G,
      `${file} uses the same --canvas-surface variable`,
      hits.length > 0,
      raw(hits.map(([n, l]) => `${file}:${n}  ${l.trim()}`).join('\n')),
    )
  }

  // the PAPER must stay white — it is paper, not backdrop
  const pageEditor = read('src/plugins/articler/ArticlerPageEditor.tsx')
  const paperBg = /background:\s*'(#[0-9a-fA-F]{3,8})'/.exec(
    pageEditor.slice(pageEditor.indexOf('ctt-article-page')),
  )?.[1]
  const paperScroll = /className="ctt-art-page-scroll"/.test(pageEditor)
  check(
    G,
    'the paper (.ctt-article-page) still paints itself white',
    paperBg?.toLowerCase() === '#fff' || paperBg?.toLowerCase() === '#ffffff',
    raw(`ArticlerPageEditor.tsx inline background=${JSON.stringify(paperBg)}`),
  )
  check(G, 'the scroll container really carries the class', paperScroll, raw('className="ctt-art-page-scroll" found'))

  const norm = (v) => (v ?? '').toLowerCase().replace(/\s+/g, '')
  const isWhite = (v) => ['#fff', '#ffffff', 'white', 'rgb(255,255,255)'].includes(norm(v))
  check(
    G,
    'LIGHT theme: backdrop (#f5f5f5) ≠ paper (#fff)',
    !isWhite(lightVal) && isWhite(paperBg),
    raw(`backdrop=${lightVal} paper=${paperBg}`),
  )
  check(
    G,
    'DARK theme: backdrop (#1a1c22) ≠ paper (#fff)',
    !isWhite(darkVal) && darkVal !== paperBg && isWhite(paperBg),
    raw(`backdrop=${darkVal} paper=${paperBg}`),
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// C3 — requirement 4 + 5: layout order
// ═══════════════════════════════════════════════════════════════════════════
{
  const G = 'C3/req4-5-layout'
  const toolbarTsx = read('src/plugins/articler/ArticlerToolbar.tsx')
  const layoutSrc = /const LAYOUT: CmdId\[\]\[\] = \[([\s\S]*?)\n\]/.exec(toolbarTsx)?.[1] ?? ''
  const groups = [...layoutSrc.matchAll(/\[([^\]]*)\]/g)].map((m) =>
    m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean),
  )
  const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']
  check(
    G,
    'LAYOUT no longer contains the headings (they moved to the left toolbox)',
    groups.flat().every((c) => !HEADINGS.includes(c)),
    raw(`groups=${JSON.stringify(groups)}`),
  )
  check(
    G,
    'the toolbox HEADINGS list is exactly h1..h6 in level order',
    (() => {
      const src = /const HEADINGS: CmdId\[\] = \[([^\]]*)\]/.exec(toolbarTsx)?.[1] ?? ''
      const list = src.split(',').map((x) => x.trim().replace(/^'|'$/g, '')).filter(Boolean)
      return JSON.stringify(list) === JSON.stringify(HEADINGS)
    })(),
    raw(`HEADINGS source checked in ArticlerToolbar.tsx`),
  )
  check(
    G,
    'every CmdId in the union appears exactly once across LAYOUT + HEADINGS',
    (() => {
      const unionSrc = read('src/plugins/articler/toolHost.ts')
      const union = [...(/(?:export type CmdId =)([\s\S]*?)\n\n/.exec(unionSrc)?.[1] ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1])
      const laid = [...groups.flat(), ...HEADINGS]
      const same = union.length === laid.length && union.every((c) => laid.filter((x) => x === c).length === 1)
      return same && union.length === 28
    })(),
    raw(`union size vs layout+headings size = ${groups.flat().length + 6}`),
  )

  // requirement 5 — the status-bar slot order
  const frame = read('src/components/workspace/ViewerFrame.tsx')
  const body = frame.slice(frame.indexOf('data-ctt-statusbar'), frame.indexOf('</div>\n  )\n}'))
  const order = ['{rightAlignLeft ? <div className="fill" /> : left}', '{!rightAlignLeft && <div className="fill" />}', '{rightAlignLeft && left}', '{centerRight}', '{!hideZoom && (']
  const idx = order.map((tok) => body.indexOf(tok))
  check(
    G,
    'ViewerStatusBar renders left → fill → centerRight → zoom',
    idx.every((v) => v >= 0) && idx.every((v, i) => i === 0 || v > idx[i - 1]),
    raw(`token offsets=${JSON.stringify(idx)} in document order`),
  )
  const articler = read('src/plugins/articler/Articler.tsx')
  const sb = articler.slice(articler.indexOf('<ViewerStatusBar'))
  const pageBtn = sb.indexOf('<ArticlerPageButton')
  const infoBtn = sb.indexOf('<ExtraInfoButton')
  const center = sb.indexOf('centerRight={')
  check(
    G,
    'left slot = the Page button only (the document-info block was removed)',
    pageBtn >= 0 && infoBtn === -1 && center > pageBtn,
    raw(`offsets: page=${pageBtn} extraInfo=${infoBtn} centerRight=${center}`),
  )
  check(
    G,
    'centerRight carries the page/word readout that used to be elsewhere',
    /centerRight=\{\s*<span className="ctt-art-status">/.test(articler),
    raw((articler.match(/centerRight=\{[\s\S]{0,220}?<\/span>/) ?? [''])[0].replace(/\s+/g, ' ').slice(0, 200)),
  )
}

// ═══════════════════════════════════════════════════════════════════════════
// B — requirement 3: the bar is live, and its liveness is driven by subscribe
// ═══════════════════════════════════════════════════════════════════════════
const built = await build({
  stdin: {
    contents: [
      `export { ArticlerToolbar, ArticlerViewToggle, ArticlerHeadingButtons } from './src/plugins/articler/ArticlerToolbar.tsx'`,
      `export { I18nProvider } from './src/i18n/index.tsx'`,
      `export { createElement } from 'react'`,
      `export { createRoot } from 'react-dom/client'`,
      `export { act } from 'react-dom/test-utils'`,
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'tsx',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  // `react-dom/server`'s node build needs `stream`; bundling React is avoided by
  // driving everything through createRoot + jsdom instead of SSR.
  external: ['electron', 'stream', 'util', 'fs', 'path'],
  loader: { '.css': 'empty' },
  logLevel: 'warning',
  write: false,
})
const dir = mkdtempSync(join(tmpdir(), 'articler-toolbar-ui-'))
const bundleFile = join(dir, 'bundle.mjs')
writeFileSync(bundleFile, built.outputFiles[0].text)

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const win = dom.window
win.requestAnimationFrame = () => 0
win.cancelAnimationFrame = () => {}
const expose = (name, value) => {
  try {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  } catch {
    /* keep host global */
  }
}
for (const n of ['window', 'document', 'navigator', 'DOMParser', 'Node', 'Element', 'HTMLElement', 'DocumentFragment', 'Text', 'Range', 'Event', 'CustomEvent', 'MutationObserver', 'localStorage']) {
  expose(n, n === 'window' ? win : win[n])
}
expose('getComputedStyle', win.getComputedStyle.bind(win))
expose('requestAnimationFrame', () => 0)
expose('cancelAnimationFrame', () => {})
expose('IS_REACT_ACT_ENVIRONMENT', true)

const {
  ArticlerToolbar,
  ArticlerViewToggle,
  ArticlerHeadingButtons,
  I18nProvider,
  createElement: h,
  createRoot,
  act,
} = await import(pathToFileURL(bundleFile).href)

const ALL_CMDS = [
  'undo', 'redo', 'bold', 'italic', 'underline', 'strike', 'code', 'superscript', 'subscript',
  'highlight',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'bulletList', 'orderedList', 'taskList', 'blockquote',
  'codeBlock', 'table', 'link', 'image', 'callout', 'math', 'wikilink', 'pageBreak',
]

/** The 22 commands that live in the TOP bar (the six headings are in the toolbox). */
// Not a `startsWith('h')` filter — `highlight` also begins with an h.
const BAR_CMDS = ALL_CMDS.filter((c) => !['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(c))

/** A host whose `can()` is read from a mutable box, with a real subscriber set. */
function fakeHost(init = true) {
  const subs = new Set()
  const box = { canAll: init, disabled: new Set() }
  return {
    box,
    subs,
    subscribe(cb) {
      subs.add(cb)
      return () => subs.delete(cb)
    },
    isActive: (c) => box.active === c,
    can: (c) => (box.disabled.has(c) ? false : box.canAll),
    run: () => {},
    notify() {
      for (const cb of subs) cb()
    },
  }
}

/** The `disabled` state of every top-bar button, in DOM order. */
const buttonStates = (container) =>
  [...container.querySelectorAll('button.ctt-art-tb-btn')].map((b) => b.disabled)

/** Real jsdom mount of the bar; returns the container + a few accessors. */
async function mountBar(host) {
  const container = win.document.createElement('div')
  win.document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(h(I18nProvider, null, h(ArticlerToolbar, { host })))
  })
  return { container, root, states: () => buttonStates(container) }
}

// B1 + B2 + B3 — mount with three different hosts and read the real DOM
{
  const G = 'B/req3-live'
  const on = await mountBar(fakeHost(true))
  const onStates = on.states()
  check(G, `a can()-true host renders ${BAR_CMDS.length} top-bar buttons`, onStates.length === BAR_CMDS.length, raw(`buttons=${onStates.length}`))
  check(G, 'NONE of them is disabled (requirement 3 in source mode)', onStates.every((d) => !d), raw(`disabled flags=${JSON.stringify(onStates)}`))
  const titles = [...on.container.querySelectorAll('button.ctt-art-tb-btn')].map((b) => b.getAttribute('aria-label'))
  const groupCount = on.container.querySelectorAll('.ctt-art-tb-group').length
  const en = read('src/i18n/locales/en.ts')
  const want = ['undo', 'redo'].map(
    (k) => new RegExp(`'articler\\.${k}'\\s*:\\s*'([^']*)'`).exec(en)?.[1] ?? `!${k}`,
  )
  // Titles now carry a trailing " (⌘… / Ctrl+…)" shortcut hint, so compare the
  // label portion only — the shortcut-hint behaviour is covered by B/headings.
  const stripHint = (s) => (s ?? '').replace(/ \([^)]*\)$/, '')
  check(
    G,
    'the bar opens with undo/redo (headings are NOT in the bar any more)',
    JSON.stringify(titles.slice(0, 2).map(stripHint)) === JSON.stringify(want) && titles.every((x) => !/^H[1-6]$/.test(x ?? '')),
    raw(`first two aria-labels=${JSON.stringify(titles.slice(0, 2))}`),
  )
  raws.push(`    can()-true host: ${onStates.length} buttons, ${onStates.filter(Boolean).length} disabled; groups=${groupCount}; labels=${titles.length}`)
  check(G, 'the bar renders as 6 groups', groupCount === 6, raw(`groups=${groupCount}`))
  await act(async () => on.root.unmount())

  const off = await mountBar(null)
  const offStates = off.states()
  check(G, `host=null → still ${BAR_CMDS.length} buttons`, offStates.length === BAR_CMDS.length, raw(`buttons=${offStates.length}`))
  check(G, 'host=null → ALL of them disabled (the pre-change state)', offStates.every((d) => d), raw(`disabled flags=${JSON.stringify(offStates)}`))
  await act(async () => off.root.unmount())

  const partial = fakeHost(true)
  partial.box.disabled = new Set(['undo', 'redo', 'table'])
  const p = await mountBar(partial)
  const pStates = p.states()
  check(
    G,
    'a host refusing exactly undo/redo/table disables exactly 3 buttons',
    pStates.filter(Boolean).length === 3,
    raw(`disabled=${pStates.filter(Boolean).length} → each button consults its own can(cmd)`),
  )
  check(G, `the other ${BAR_CMDS.length - 3} buttons stay enabled`, pStates.filter((d) => !d).length === BAR_CMDS.length - 3, raw(`enabled=${pStates.filter((d) => !d).length}`))
  await act(async () => p.root.unmount())
}

// B5 — the subscription is what drives the re-render
{
  const G = 'B/req3-live'
  const host = fakeHost(true)
  const { container, root, states } = await mountBar(host)
  const disabledNow = () => states().filter(Boolean).length
  check(G, `mounted bar: ${BAR_CMDS.length} buttons, 0 disabled`, states().length === BAR_CMDS.length && disabledNow() === 0, raw(`buttons=${states().length} disabled=${disabledNow()}`))
  check(G, 'the bar subscribed to the host (subscribe() was called once)', host.subs.size === 1, raw(`subscriptions=${host.subs.size}`))

  host.box.canAll = false
  await act(async () => {
    host.notify()
  })
  check(G, `after host.notify() the bar re-rendered: all ${BAR_CMDS.length} disabled`, disabledNow() === BAR_CMDS.length, raw(`disabled after notify=${disabledNow()}`))

  // differential: flip the answer but stay silent
  host.box.canAll = true
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
  check(
    G,
    'differential: flipping can() WITHOUT notify() leaves the DOM stale (subscribe is load-bearing)',
    disabledNow() === BAR_CMDS.length,
    raw(`disabled after a silent flip=${disabledNow()} — nothing told the bar to re-render`),
  )

  await act(async () => {
    host.notify()
  })
  check(G, `notify() again brings all ${BAR_CMDS.length} back to enabled`, disabledNow() === 0, raw(`disabled=${disabledNow()}`))

  await act(async () => root.unmount())
  check(G, 'unmounting removes the subscription (no leak)', host.subs.size === 0, raw(`subscriptions after unmount=${host.subs.size}`))
}

// B6 — the toolbox toggle renders one button and no label text
{
  const G = 'B/toggle'
  const container = win.document.createElement('div')
  win.document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(h(I18nProvider, null, h(ArticlerViewToggle, { mode: 'page', onToggle: () => {} })))
  })
  const html = container.innerHTML
  const btn = container.querySelector('button')
  check(G, 'ArticlerViewToggle renders exactly one button', container.querySelectorAll('button').length === 1, raw(html.slice(0, 300)))
  check(G, 'its tooltip advertises Ctrl+Tab', /\(Ctrl\+Tab\)/.test(btn?.getAttribute('title') ?? ''), raw(`title=${JSON.stringify(btn?.getAttribute('title'))}`))
  check(
    G,
    'it has NO visible label text (requirement 1: the text under the button is gone)',
    (btn?.textContent ?? '').trim() === '',
    raw(`button textContent=${JSON.stringify(btn?.textContent)}`),
  )
  check(
    G,
    'no element with the old label class and no text node anywhere in the toggle',
    container.querySelectorAll('[class*="label"], [class*="mode-label"]').length === 0 &&
      container.textContent.trim() === '',
    raw(`container textContent=${JSON.stringify(container.textContent)} elementCount=${container.querySelectorAll('*').length}`),
  )
  await act(async () => root.unmount())
}

// B7 — the toolbox heading buttons render H1..H6 against the same host
{
  const G = 'B/headings-toolbox'
  const container = win.document.createElement('div')
  win.document.body.appendChild(container)
  const root = createRoot(container)
  const host = fakeHost(true)
  await act(async () => {
    root.render(h(I18nProvider, null, h(ArticlerHeadingButtons, { host })))
  })
  const btns = [...container.querySelectorAll('button.tool-btn')]
  const en = read('src/i18n/locales/en.ts')
  const want = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map(
    (k) => new RegExp(`'articler\\.${k}'\\s*:\\s*'([^']*)'`).exec(en)?.[1] ?? `!${k}`,
  )
  check(G, 'the toolbox renders exactly six heading buttons', btns.length === 6, raw(`buttons=${btns.length}`))
  check(
    G,
    'their tooltips are "Heading N (Ctrl+Shift+N)" with shortcut hints',
    JSON.stringify(btns.map((b) => b.getAttribute('title'))) ===
      JSON.stringify(
        want.map((label, idx) => `${label} (Ctrl+Shift+${idx + 1})`),
      ),
    raw(`titles=${JSON.stringify(btns.map((b) => b.getAttribute('title')))}\n      want=${JSON.stringify(want.map((label, idx) => `${label} (Ctrl+Shift+${idx + 1})`))}`),
  )
  check(G, 'NONE of them is disabled with a can()-true host', btns.every((b) => !b.disabled), raw(`disabled=${JSON.stringify(btns.map((b) => b.disabled))}`))

  // Liveness: a host notify() must re-render the active level.
  host.box.active = 'h2'
  await act(async () => {
    for (const cb of host.subs) cb()
  })
  const actives = btns.map((b) => b.classList.contains('active'))
  check(
    G,
    'the active heading follows the caret (h2 lights up after a host notify)',
    actives[1] === true && actives.filter(Boolean).length === 1,
    raw(`active flags=${JSON.stringify(actives)}`),
  )
  await act(async () => root.unmount())
}

// ═══════════════════════════════════════════════════════════════════════════
// report
// ═══════════════════════════════════════════════════════════════════════════
rmSync(dir, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
console.log('\n  Articler toolbar — static requirements + UI liveness\n')
console.log('  Raw evidence:\n')
for (const r of raws) console.log('   ' + r.replace(/^/, '  ').trimEnd() + '\n')
console.log('  Assertions:')
let group = ''
for (const r of results) {
  if (r.group !== group) {
    group = r.group
    console.log(`  ── ${group}`)
  }
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '\n        ← ' + r.detail}`)
}
const byGroup = {}
for (const r of results) {
  byGroup[r.group] ??= [0, 0]
  byGroup[r.group][1]++
  if (r.pass) byGroup[r.group][0]++
}
console.log('\n  by group — ' + Object.entries(byGroup).map(([g, [a, b]]) => `${g}: ${a}/${b}`).join(' | '))
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
