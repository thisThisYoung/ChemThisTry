/**
 * Articler → self-contained print HTML (#1113 / #1173).
 *
 * The PDF export pipeline:
 *   1. THIS module builds a single self-contained HTML string:
 *        headless TipTap editor (SAME extension set as page mode)
 *          → `getHTML()` (semantic markup, no editor chrome)
 *          → post-process math placeholders `[data-math-inline/-block]`
 *            into rendered KaTeX (the editor's NodeViews never ran here)
 *          → synthesize callout headers from `data-title` (NodeView-only)
 *          → wrap with inlined KaTeX CSS (fonts as base64, see pdfFonts.ts)
 *            and a print stylesheet mirroring the page-mode preview
 *            (`.ctt-article-prose` rules in ../articler.css).
 *   2. `exportPdf.ts` routes it: Electron → `export:printToPdf` IPC (hidden
 *      BrowserWindow + `printToPDF`), web → hidden iframe `print()`.
 *
 * Page geometry (size/margins) is NOT in the CSS: it is passed to
 * `printToPDF` as options (`pageSize`/`margins`) so the Chromium print engine
 * owns pagination, exactly like Word's own print pipeline. `pageBreakOnHr`
 * turns `---` rules into `break-after: page` divs, mirroring the DOCX writer.
 */

import katex from 'katex'
import katexCssRaw from 'katex/dist/katex.min.css?raw'
import { Editor } from '@tiptap/core'
import { buildExtensions } from '../extensions'
import { KATEX_FONT_DATA } from './pdfFonts'
import type { ArticleLayout, ProjectDoc } from '../../../types'

// Callout icons — mirrored from nodes/callout.ts ICONS (that map is private).
const CALLOUT_ICONS: Record<string, string> = {
  note: '📝',
  info: 'ℹ️',
  tip: '💡',
  success: '✅',
  warning: '⚠️',
  danger: '⛔',
  error: '⛔',
  question: '❓',
  bug: '🐞',
  example: '📌',
  quote: '❝',
}

function escapeHtml(s: string): string {
  return (s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderKatex(tex: string, display: boolean): string {
  try {
    return katex.renderToString(tex, {
      displayMode: display,
      throwOnError: false,
      errorColor: '#cc0000',
      strict: false,
    })
  } catch (e) {
    return '[Math: ' + (e instanceof Error ? e.message : 'error') + ']'
  }
}

/**
 * Inline the KaTeX stylesheet: rewrite every `url(fonts/<name>.woff2)` to the
 * build-time base64 data URL of the local copy in ./fonts/. The woff/ttf
 * fallback `src` entries stay as-is — Chromium never fetches them because the
 * first source (the woff2 data URL) always loads.
 */
const KATEX_CSS = katexCssRaw.replace(
  /url\(fonts\/(KaTeX_[\w-]+)\.woff2\)/g,
  (whole, name: string) => {
    const data = KATEX_FONT_DATA[name]
    return data ? `url(${data})` : whole
  },
)

/**
 * Print stylesheet for the article body. Mirrors the page-mode preview
 * (`.ctt-article-prose` in ../articler.css) with two changes: it is scoped to
 * `.ctt-print-prose` (no ProseMirror chrome / selection styles), and it adds
 * pagination hints (`break-inside` for pre/table/callout rows, page-break
 * divs for `---` when `pageBreakOnHr`).
 */
const PROSE_CSS = `
html, body { margin: 0; padding: 0; }
body { background: #ffffff; }
.ctt-print-prose {
  /* Same export-parity order as .ctt-article-prose in articler.css —
     print/PDF, DOCX and the on-screen preview must agree on faces. */
  font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, 'Microsoft YaHei',
    'PingFang SC', 'Helvetica Neue', Arial, sans-serif;
  font-size: 15px;
  /* Word 行距语义 + Mac 实测校准 (#1244 round 4): a "N ×" setting means
     N × the font's NATURAL single-line height (w:line = 240·N, auto). The
     base 1.46 is calibrated to the user's own Word-for-Mac (2026-10-11
     screenshots: paragraph pitch 31.63px @ 11pt + 段后 7.3pt, i.e. single
     line ≈ 1.49em @ 11pt; preview font 15px → 21.9px / 15px = 1.46). Same
     value as the on-screen preview (.ctt-article-prose). */
  line-height: 1.46;
  color: #1a1a1a;
  word-wrap: break-word;
}
.ctt-print-prose h1, .ctt-print-prose h2, .ctt-print-prose h3,
.ctt-print-prose h4, .ctt-print-prose h5, .ctt-print-prose h6 {
  /* #1253: headings single-spaced (Word w:line=240 auto parity) — the body
     keeps the 1.46 calibration, headings tighten to 1.22. */
  font-weight: 700; line-height: 1.22; padding: 1.1em 0 0.5em; margin: 0; color: #111;
}
/* Word tri-state bold (#1244 round 3): a strong mark inside a heading is the
   user's explicit "not bold" toggle — direct formatting beats the heading
   style's inherent bold, exactly like Ctrl+B in Word. */
.ctt-print-prose h1 strong, .ctt-print-prose h2 strong,
.ctt-print-prose h3 strong, .ctt-print-prose h4 strong,
.ctt-print-prose h5 strong, .ctt-print-prose h6 strong {
  font-weight: 400;
}
.ctt-print-prose h1 { font-size: 28px; }
.ctt-print-prose h2 { font-size: 23px; }
.ctt-print-prose h3 { font-size: 19px; }
.ctt-print-prose h4 { font-size: 16px; }
.ctt-print-prose h5 { font-size: 14px; }
.ctt-print-prose h6 { font-size: 13px; color: #111; padding-bottom: 0.65em; }
.ctt-print-prose h6 + p { padding-top: 3pt; } /* #1253: 5pt overshot by ~3px */
.ctt-print-prose > :first-child { margin-top: 0; }
/* spacingBefore/After → PADDING so print/PDF matches the preview and the
   DOCX export (sum semantics, no collapse). Scoped to direct children so
   nested <p> inside lists keep zero margin. */
.ctt-print-prose > p { margin: 0; padding-bottom: 7.3pt; }
.ctt-print-prose a { color: #1a7f68; text-decoration: underline; text-underline-offset: 2px; }
.ctt-print-prose strong { font-weight: 700; }
.ctt-print-prose em { font-style: italic; }
.ctt-print-prose s { text-decoration: line-through; }
.ctt-print-prose u { text-decoration: underline; text-underline-offset: 2px; }
.ctt-print-prose sup, .ctt-print-prose sub {
  font-size: 0.72em; line-height: 0; position: relative; vertical-align: baseline;
}
.ctt-print-prose sup { top: -0.5em; }
.ctt-print-prose sub { bottom: -0.25em; }
.ctt-print-prose mark {
  background: rgba(255, 199, 0, 0.42); color: inherit; padding: 0 1px; border-radius: 2px;
}
.ctt-print-prose code {
  font-family: Consolas, ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.88em; background: #f2f3f5; padding: 0.1em 0.35em; border-radius: 4px;
}
/* #1253: top-level lists carry no block margin (gap owned by the previous
   block's spacing-after); nested lists keep their 0.65em separation; the
   list's spacing-after is re-added on its last top-level item. */
.ctt-print-prose ul, .ctt-print-prose ol { padding-left: 1.8em; margin: 0; }
.ctt-print-prose ul ul, .ctt-print-prose ul ol, .ctt-print-prose ol ul, .ctt-print-prose ol ol { margin: 0.65em 0; }
.ctt-print-prose li:last-child > ul, .ctt-print-prose li:last-child > ol { margin-bottom: 0; }
.ctt-print-prose > ul > li:last-child, .ctt-print-prose > ol > li:last-child { margin-bottom: 0.65em; }
.ctt-print-prose li { margin: 0.2em 0; }
.ctt-print-prose li > p { margin: 0; }
.ctt-print-prose ul[data-type='taskList'] {
  list-style: none; padding-left: 1.8em; margin: 0; /* #1253 */
}
.ctt-print-prose > ul[data-type='taskList'] > li:last-child { margin-bottom: 0.65em; }
.ctt-print-prose ul[data-type='taskList'] li { display: flex; align-items: flex-start; gap: 0.5em; }
.ctt-print-prose ul[data-type='taskList'] li > label {
  flex: 0 0 auto; display: inline-flex; align-items: center; height: 1.75em; margin: 0;
}
.ctt-print-prose ul[data-type='taskList'] li > div { flex: 1 1 auto; }
.ctt-print-prose ul[data-type='taskList'] li > div > p { margin: 0; }
.ctt-print-prose ul[data-type='taskList'] input[type='checkbox'] {
  width: 15px; height: 15px; margin: 0; accent-color: #28b894;
}
.ctt-print-prose blockquote {
  /* #1253: no block margin — gap owned by neighbouring spacing, the quote's
     own 0.2em vertical padding is all Word gives it (45tw). */
  margin: 0; padding: 0.2em 0 0.2em 1em;
  border-left: 3px solid #d0d4d9; color: #555;
}
.ctt-print-prose pre {
  background: #f6f7f9; border: 1px solid #e6e8eb; border-radius: 6px;
  padding: 12px 14px; overflow-x: auto; white-space: pre-wrap; word-wrap: break-word;
  font-family: Consolas, ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13px; line-height: 1; break-inside: avoid;
}
.ctt-print-prose pre code { background: none; padding: 0; font-size: inherit; }
.ctt-print-prose table {
  border-collapse: collapse; width: 100%; margin: 0; padding: 0; table-layout: fixed; /* #1253: 6pt 0 doubled the gap */
}
.ctt-print-prose th, .ctt-print-prose td {
  border: 1px solid #d9dde1; padding: 6px 9px; vertical-align: top;
}
.ctt-print-prose th { background: #f4f6f8; font-weight: 700; text-align: left; }
.ctt-print-prose tr { break-inside: avoid; }
.ctt-print-prose img { max-width: 100%; height: auto; border-radius: 4px; }
.ctt-print-prose hr {
  border: none; border-top: 2px dashed #28b894; opacity: 0.7; margin: 22px 0;
}
/* Manual page break: the "---" token with ArticleLayout.pageBreakOnHr — the
   same token the DOCX writer maps to a real page break. Rendered invisible
   (the break IS the output) via a zero-height box that forces a page break
   after it. */
.ctt-print-prose .ctt-print-pagebreak { border: none; margin: 0; break-after: page; }
.ctt-print-prose .ctt-wikilink { color: #1a7f68; }
.ctt-print-prose .ctt-wikilink-missing { color: #b0483f; }
/* Callouts (Obsidian-style) — same palette as ../articler.css. */
.ctt-print-prose .ctt-callout {
  margin: 0.9em 0; border-radius: 6px; border-left: 4px solid #8a94a0;
  background: #f5f6f8; padding: 10px 14px; break-inside: avoid;
}
.ctt-print-prose .ctt-callout-header {
  font-weight: 700; font-size: 14px; margin-bottom: 2px; color: #333;
}
.ctt-print-prose .ctt-callout-icon { font-size: 15px; margin-right: 6px; }
.ctt-print-prose .ctt-callout-body > :first-child { margin-top: 0; }
.ctt-print-prose .ctt-callout-body > :last-child { margin-bottom: 0; }
.ctt-print-prose .ctt-callout-note { border-left-color: #4a90d9; background: #eef4fb; }
.ctt-print-prose .ctt-callout-note .ctt-callout-header { color: #2b6cb0; }
.ctt-print-prose .ctt-callout-info { border-left-color: #3aa6c9; background: #ecf6f9; }
.ctt-print-prose .ctt-callout-info .ctt-callout-header { color: #227c98; }
.ctt-print-prose .ctt-callout-tip, .ctt-print-prose .ctt-callout-success { border-left-color: #28b894; background: #ecf8f4; }
.ctt-print-prose .ctt-callout-tip .ctt-callout-header, .ctt-print-prose .ctt-callout-success .ctt-callout-header { color: #1a7f68; }
.ctt-print-prose .ctt-callout-warning { border-left-color: #e0a53b; background: #fdf6e8; }
.ctt-print-prose .ctt-callout-warning .ctt-callout-header { color: #9a7418; }
.ctt-print-prose .ctt-callout-danger, .ctt-print-prose .ctt-callout-error, .ctt-print-prose .ctt-callout-bug { border-left-color: #d9534f; background: #fdeeed; }
.ctt-print-prose .ctt-callout-danger .ctt-callout-header, .ctt-print-prose .ctt-callout-error .ctt-callout-header, .ctt-print-prose .ctt-callout-bug .ctt-callout-header { color: #a8342f; }
.ctt-print-prose .ctt-callout-question { border-left-color: #9b59b6; background: #f6effa; }
.ctt-print-prose .ctt-callout-question .ctt-callout-header { color: #743d8c; }
.ctt-print-prose .ctt-callout-example, .ctt-print-prose .ctt-callout-quote { border-left-color: #8a94a0; background: #f5f6f8; }
/* Math (KaTeX) — same node classes as the page-mode NodeViews. */
.ctt-print-prose .ctt-math-inline { display: inline-block; vertical-align: baseline; padding: 0 1px; }
.ctt-print-prose .ctt-math-block {
  /* #1253: 0.25em/0.9em — the 0.9em top margin doubled the gap; the export
     writes before=56tw (2.8pt ≈ 0.25em) / after=202tw (0.9em). */
  display: block; text-align: center; margin: 0.25em 0 0.9em; break-inside: avoid;
}
.ctt-print-prose .ctt-math-block .katex-display { margin: 0; }
`

/**
 * Post-process the semantic HTML from `editor.getHTML()`:
 *   • math placeholders → rendered KaTeX;
 *   • callouts → synthesize the icon+title header the React NodeView draws;
 *   • `---` rules → page-break divs when `pageBreakOnHr` (else keep the
 *     dashed preview rule).
 * Mutates (and returns the innerHTML of) the parsed body. Exported for the
 * headless regression harness (same testing seam as `pmToDocx`).
 */
export function postProcessPrintBody(bodyHtml: string, pageBreakOnHr: boolean): string {
  const parsed = new DOMParser().parseFromString(bodyHtml, 'text/html')

  for (const el of Array.from(parsed.querySelectorAll('[data-math-inline]'))) {
    const tex = el.getAttribute('data-tex') || ''
    el.removeAttribute('data-tex')
    el.innerHTML = renderKatex(tex, false)
  }
  for (const el of Array.from(parsed.querySelectorAll('[data-math-block]'))) {
    const tex = el.getAttribute('data-tex') || ''
    el.removeAttribute('data-tex')
    el.innerHTML = renderKatex(tex, true)
  }

  for (const el of Array.from(parsed.querySelectorAll('[data-callout]'))) {
    const type = el.getAttribute('data-type') || 'note'
    const title = el.getAttribute('data-title') || ''
    el.removeAttribute('data-title')
    if (!title) continue
    const header = parsed.createElement('div')
    header.className = 'ctt-callout-header'
    const icon = parsed.createElement('span')
    icon.className = 'ctt-callout-icon'
    icon.textContent = CALLOUT_ICONS[type] || CALLOUT_ICONS.note
    const titleEl = parsed.createElement('span')
    titleEl.className = 'ctt-callout-title'
    titleEl.textContent = title
    header.append(icon, titleEl)
    el.insertBefore(header, el.firstChild)
  }

  for (const hr of Array.from(parsed.querySelectorAll('hr'))) {
    if (pageBreakOnHr) {
      const br = parsed.createElement('div')
      br.className = 'ctt-print-pagebreak'
      hr.replaceWith(br)
    }
  }

  return parsed.body.innerHTML
}

/** Assemble the final self-contained HTML document. */
function assembleHtml(
  bodyHtml: string,
  doc: ProjectDoc,
  pageBreakOnHr: boolean,
  columns: number,
): string {
  const title = escapeHtml(doc.name || 'article')
  // Multi-column pages (#1176): same gutter the DOCX export uses (720 twips
  // = 0.5 in = 12.7mm). Chromium's print engine flows CSS columns across the
  // paper, so printToPDF honours this without any extra plumbing.
  const columnsCss =
    columns > 1
      ? `<style>.ctt-print-prose{column-count:${columns};column-gap:12.7mm;}</style>\n`
      : ''
  return (
    '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n' +
    `<title>${title}</title>\n` +
    `<style>${KATEX_CSS}</style>\n` +
    `<style>${PROSE_CSS}</style>\n` +
    columnsCss +
    '</head>\n<body>\n' +
    `<article class="ctt-print-prose">${postProcessPrintBody(bodyHtml, pageBreakOnHr)}</article>\n` +
    '</body>\n</html>'
  )
}

/**
 * Build the print HTML for an article. Parses `doc.mdText` with the SAME
 * extension set the page editor uses (headless TipTap), so every dialect
 * feature the preview renders is present here too.
 */
export function buildPrintHtml(doc: ProjectDoc, layout: ArticleLayout): string {
  const mount = document.createElement('div')
  mount.setAttribute('aria-hidden', 'true')
  mount.style.position = 'fixed'
  mount.style.left = '-99999px'
  mount.style.top = '0'
  document.body.appendChild(mount)
  let bodyHtml = ''
  const editor = new Editor({
    element: mount,
    extensions: buildExtensions(''),
    content: doc.mdText ?? '',
  })
  try {
    bodyHtml = editor.getHTML()
  } finally {
    editor.destroy()
    mount.remove()
  }
  return assembleHtml(bodyHtml, doc, layout.pageBreakOnHr, layout.columns ?? 1)
}
