/**
 * Paragraph-style attributes for the Articler page mode (Task #1202).
 *
 * Word-like paragraph typography — alignment, font, font size, line height,
 * spacing before/after and left/right indents — that lives OUTSIDE the default
 * Markdown dialect (a plain `…text` line cannot carry it). Attributes are
 * persisted as an HTML comment directive line placed immediately before the
 * paragraph it styles:
 *
 *   <!-- p {align:center;font:Times New Roman;size:12;line:1.5;before:6;after:8;ml:10;mr:0} -->
 *   The paragraph text.
 *
 * Key semantics (units chosen to match the DOCX/PDF export mapping):
 *   align  → 'left' | 'center' | 'right' | 'justify'   (matches `textAlign`
 *            consumed by exportDocx's existing `alignmentOf()`)
 *   font   → CSS font-family string (may contain spaces; no `;` or `}`)
 *   size   → font size in pt
 *   line   → line-height MULTIPLIER (unitless, e.g. 1.5 — CSS unitless
 *            line-height; DOCX maps to EXACT twips = sizePt × mult × 20)
 *   before / after → spacing before/after in pt
 *   ml / mr → left / right indent in pt (CSS margin-left / margin-right)
 *
 * Round-trips through `tiptap-markdown` (mirrors the `callout` pattern):
 *   - `serialize`  → writes the directive line (if any non-default attr)
 *                    before the paragraph content, keeping the
 *                    `\u200b` empty-paragraph sentinel from the previous
 *                    `EmptyPreservingParagraph` (this extension replaces it).
 *   - `parse.setup` registers a markdown-it BLOCK rule before `html_block`
 *                    that detects `<!-- p {…} -->` followed by a plain
 *                    paragraph, re-renders the paragraph markdown and emits an
 *                    `html_block` token carrying
 *                    `<p data-pstyle=encodeURIComponent(body)>…</p>`.
 *                    The URL encoding lets font names with spaces/quotes
 *                    (`Times New Roman`, `"My Font"`) survive
 *                    md.render → DOMParser.
 *   - `parseHTML`  → `p[data-pstyle]` decodes `data-pstyle` back into the
 *                    eight attributes; the plain `p` rule stays as fallback.
 *   - `renderHTML` → inline style (text-align / font-family / font-size:Xpt /
 *                    line-height:N / margin-*:Ypt) so both the page view and
 *                    the PDF pipeline (printHtml → getHTML) render it with
 *                    zero extra code.
 *
 * Guard: if the directive is NOT followed by a plain paragraph line (blank
 * line, heading, list, fence, …), the rule returns false and the comment
 * degrades to visible literal text — misuse is visible, never silent.
 */
import Paragraph from '@tiptap/extension-paragraph'
import Heading from '@tiptap/extension-heading'
import { mergeAttributes } from '@tiptap/core'

/** The eight styleable paragraph properties (all default to null = inherit). */
export interface ParaStyleAttrs {
  textAlign: string | null
  font: string | null
  fontSize: number | null // pt
  lineHeight: number | null // multiplier
  spacingBefore: number | null // pt
  spacingAfter: number | null // pt
  indentLeft: number | null // pt
  indentRight: number | null // pt
}

/** Which of the eight properties a setter targets. */
export type ParaStyleKey = keyof ParaStyleAttrs

/**
 * Normalize a raw panel input for one property: '' / null clears to default;
 * align/font are validated strings, numbers are clamped to sane Word-like
 * ranges and rounded so a slider/wheel jitter cannot persist 12.00000001.
 * Returns null (= remove the property, fall back to the dialect default).
 */
export function normalizeParaValue(
  key: ParaStyleKey,
  value: string | number | null | undefined,
): string | number | null {
  if (value === null || value === undefined || value === '') return null
  if (key === 'textAlign') {
    const s = String(value).trim().toLowerCase()
    return ALIGN_VALUES.has(s) ? s : null
  }
  if (key === 'font') {
    const s = String(value)
      .trim()
      .replace(/^"(.*)"$/, '$1')
      .replace(/^'(.*)'$/, '$1')
      .trim()
    return s || null
  }
  const n = typeof value === 'number' ? value : parseFloat(String(value))
  if (!Number.isFinite(n)) return null
  if (key === 'fontSize') return Math.max(4, Math.min(200, Math.round(n * 10) / 10))
  if (key === 'lineHeight') return Math.max(0.5, Math.min(5, Math.round(n * 100) / 100))
  // pt-valued spacing / indents: ±720pt is Word's own UI ceiling.
  const pt = Math.max(-720, Math.min(720, Math.round(n * 10) / 10))
  return pt === 0 ? 0 : pt
}

const DEFAULT_ATTRS: ParaStyleAttrs = {
  textAlign: null,
  font: null,
  fontSize: null,
  lineHeight: null,
  spacingBefore: null,
  spacingAfter: null,
  indentLeft: null,
  indentRight: null,
}

const ALIGN_VALUES = new Set(['left', 'center', 'right', 'justify'])

/**
 * `<!-- p {…} -->` / `<!-- h {…} -->` — one line, optional surrounding
 * whitespace. The letter selects the target block kind: `p` styles the
 * paragraph that follows, `h` styles (font only) the heading that follows.
 */
const DIRECTIVE_RE = /^\s*<!--\s*([ph])\s*\{([^}]*)\}\s*-->\s*$/

/** ATX heading start — the only block the `h` directive may precede. */
const ATX_HEADING_RE = /^#{1,6}\s/

/**
 * Full-line directive test, tolerant of blockquote prefixes (`> <!-- p … -->`).
 * Shared with the source-mode host: cmHost hides exactly the lines this
 * accepts (Task #1207), so the two views can never disagree about what is a
 * directive line.
 */
export function isStyleDirectiveLine(text: string): boolean {
  return /^\s*(?:>\s*)*<!--\s*[ph]\s*\{[^}]*\}\s*-->\s*$/.test(text)
}

/** Block-level starts that disqualify the line after the directive. */
const BLOCK_START_RE =
  /^(#{1,6}\s|>|```|~~~|[-*+]\s|\d+[.)]\s|<|\|)|(?:^|\s)(?:-{3,}|\*{3,}|_{3,})\s*$/

function encodeAttr(s: string): string {
  return encodeURIComponent(s || '')
}
function decodeAttr(s: string): string {
  try {
    return decodeURIComponent(s || '')
  } catch {
    return s || ''
  }
}

/** Parse one `key:value` pair from the directive body. */
function parsePair(attrs: ParaStyleAttrs, pair: string): void {
  const i = pair.indexOf(':')
  if (i < 0) return
  const key = pair.slice(0, i).trim().toLowerCase()
  const raw = pair.slice(i + 1).trim()
  if (!key || !raw) return
  const num = (() => {
    const n = parseFloat(raw)
    return Number.isFinite(n) ? n : null
  })()
  switch (key) {
    case 'align':
      attrs.textAlign = ALIGN_VALUES.has(raw.toLowerCase()) ? raw.toLowerCase() : null
      break
    case 'font':
      // Strip one layer of matching quotes the user may have typed.
      attrs.font = raw.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1')
      break
    case 'size':
      attrs.fontSize = num
      break
    case 'line':
      attrs.lineHeight = num
      break
    case 'before':
      attrs.spacingBefore = num
      break
    case 'after':
      attrs.spacingAfter = num
      break
    case 'ml':
      attrs.indentLeft = num
      break
    case 'mr':
      attrs.indentRight = num
      break
  }
}

/** Directive body `align:center;size:12;…` → the eight attributes. */
export function parseParaDirective(body: string): ParaStyleAttrs {
  const attrs: ParaStyleAttrs = { ...DEFAULT_ATTRS }
  for (const pair of body.split(';')) parsePair(attrs, pair)
  return attrs
}

/** True when at least one style property differs from the default. */
export function hasParaStyle(attrs: Partial<ParaStyleAttrs> | null | undefined): boolean {
  if (!attrs) return false
  return (
    attrs.textAlign != null ||
    attrs.font != null ||
    attrs.fontSize != null ||
    attrs.lineHeight != null ||
    attrs.spacingBefore != null ||
    attrs.spacingAfter != null ||
    attrs.indentLeft != null ||
    attrs.indentRight != null
  )
}

/** Attributes → directive body (`align:center;size:12;…`), or null if default. */
export function paraDirectiveBody(attrs: Partial<ParaStyleAttrs> | null | undefined): string | null {
  if (!hasParaStyle(attrs)) return null
  const parts: string[] = []
  if (attrs!.textAlign) parts.push('align:' + attrs!.textAlign)
  if (attrs!.font) {
    // Quote font names with spaces so the CSS value stays one identifier run.
    const f = attrs!.font as string
    parts.push('font:' + (/\s/.test(f) && !/^["']/.test(f) ? '"' + f + '"' : f))
  }
  if (attrs!.fontSize != null) parts.push('size:' + attrs!.fontSize)
  if (attrs!.lineHeight != null) parts.push('line:' + attrs!.lineHeight)
  if (attrs!.spacingBefore != null) parts.push('before:' + attrs!.spacingBefore)
  if (attrs!.spacingAfter != null) parts.push('after:' + attrs!.spacingAfter)
  if (attrs!.indentLeft != null) parts.push('ml:' + attrs!.indentLeft)
  if (attrs!.indentRight != null) parts.push('mr:' + attrs!.indentRight)
  return parts.join(';')
}

/** Full directive line including the comment wrappers (no trailing newline). */
export function paraDirective(attrs: Partial<ParaStyleAttrs> | null | undefined): string | null {
  const body = paraDirectiveBody(attrs)
  return body ? '<!-- p {' + body + '} -->' : null
}

/** Heading directive line (`<!-- h {…} -->`), or null when all attrs default. */
export function headingDirective(attrs: Partial<ParaStyleAttrs> | null | undefined): string | null {
  const body = paraDirectiveBody(attrs)
  return body ? '<!-- h {' + body + '} -->' : null
}

/**
 * Panel dropdown candidates (Task #1206): the faces a Word-like font picker
 * offers. `value` is the string persisted in the directive (English names —
 * they resolve on Windows/macOS and in the DOCX); `label` is what the select
 * shows. CJK faces get a bilingual label; the list is deliberately closed —
 * the user asked for a picker, not a free-text field.
 */
export const FONT_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'Segoe UI', label: 'Segoe UI' },
  { value: 'Microsoft YaHei', label: '微软雅黑 (Microsoft YaHei)' },
  { value: 'SimSun', label: '宋体 (SimSun)' },
  { value: 'SimHei', label: '黑体 (SimHei)' },
  { value: 'KaiTi', label: '楷体 (KaiTi)' },
  { value: 'FangSong', label: '仿宋 (FangSong)' },
  { value: 'Times New Roman', label: 'Times New Roman' },
  { value: 'Arial', label: 'Arial' },
  { value: 'Calibri', label: 'Calibri' },
  { value: 'Cambria', label: 'Cambria' },
  { value: 'Georgia', label: 'Georgia' },
  { value: 'Verdana', label: 'Verdana' },
  { value: 'Courier New', label: 'Courier New' },
  { value: 'Consolas', label: 'Consolas' },
]

/** Word's line-spacing dropdown, as the unitless multipliers the dialect pins. */
export const LINE_OPTIONS: ReadonlyArray<number> = [1, 1.15, 1.5, 2, 2.5, 3]

/** Attributes → the inline CSS emitted by renderHTML (unitless line-height,
 *  pt for size/spacing/indent so preview and Word agree on absolute size). */
export function paraStyleCss(attrs: Partial<ParaStyleAttrs> | null | undefined): string {
  if (!attrs) return ''
  let css = ''
  if (attrs.textAlign) css += 'text-align:' + attrs.textAlign + ';'
  if (attrs.font) {
    const f = attrs.font
    css += 'font-family:' + (/\s/.test(f) && !/^["']/.test(f) ? '"' + f + '"' : f) + ';'
  }
  if (attrs.fontSize != null) css += 'font-size:' + attrs.fontSize + 'pt;'
  if (attrs.lineHeight != null)
    // Word-native multiples (#1244 round 4): "N ×" = N × the font's NATURAL
    // single line (Word encodes it as w:line = 240·N, auto). The base 1.46 is
    // EMPIRICALLY calibrated to the user's own Word-for-Mac (2026-10-11
    // screenshots, table-width-normalized: paragraph pitch 31.63px @ 11pt +
    // 段后 7.3pt → single line ≈ 1.49em @ 11pt; preview font 15px →
    // 21.9px / 15px = 1.46), 2-dp rounded. The export stays font-size
    // relative by construction (auto); this CSS multiplier is em-based.
    css += 'line-height:' + Math.round(attrs.lineHeight * 146) / 100 + ';'
  // spacingBefore/After → PADDING (not margin). Padding never collapses and
  // has no competing base `* + *` top margin, so the on-screen gap between two
  // blocks is exactly prev.after + this.before — the SAME sum Word applies via
  // `w:spacing before/after` (which adds, never collapses). This is what makes
  // the preview's 段前/段后 agree with the DOCX export (#1244).
  if (attrs.spacingBefore != null) css += 'padding-top:' + attrs.spacingBefore + 'pt;'
  if (attrs.spacingAfter != null) css += 'padding-bottom:' + attrs.spacingAfter + 'pt;'
  if (attrs.indentLeft != null) css += 'margin-left:' + attrs.indentLeft + 'pt;'
  if (attrs.indentRight != null) css += 'margin-right:' + attrs.indentRight + 'pt;'
  return css
}

/**
 * markdown-it block rule: consume `<!-- p {…} -->` + the paragraph that
 * follows it, and re-emit them as one `html_block` token whose content is
 * `<p data-pstyle="…">rendered inline markdown</p>`.
 */
function paraStyleRule(state: any, startLine: number, endLine: number, silent: boolean): boolean {
  const src = state.src

  const firstPos = state.bMarks[startLine] + state.tShift[startLine]
  const firstEnd = state.eMarks[startLine]
  const m = src.slice(firstPos, firstEnd).match(DIRECTIVE_RE)
  if (!m) return false
  if (silent) return true

  // Guard: the directive must be followed by a block of the matching kind —
  // otherwise fall through (html/paragraph rule keeps the comment literal).
  const kind = m[1]
  const next = startLine + 1
  if (next > endLine) return false
  // 4+ leading columns would be an indented code block.
  if (state.tShift[next] >= 4) return false
  const nextStart = state.bMarks[next] + state.tShift[next]
  const nextEnd = state.eMarks[next]
  const nextLine = src.slice(nextStart, nextEnd)

  let bodyLines: string[]
  if (kind === 'h') {
    // `h` directive: exactly ONE ATX heading line. A `p` directive before a
    // heading (or `h` before anything else) falls through to literal text.
    if (!ATX_HEADING_RE.test(nextLine)) return false
    bodyLines = [nextLine]
    state.line = next + 1
  } else {
    if (!nextLine.trim() || BLOCK_START_RE.test(nextLine)) return false
    // Collect the paragraph: every non-blank line until the next blank line
    // (or another directive line, which starts its own block).
    bodyLines = [nextLine]
    let line = next + 1
    while (line <= endLine) {
      const lStart = state.bMarks[line] + state.tShift[line]
      const text = src.slice(lStart, state.eMarks[line])
      if (!text.trim() || DIRECTIVE_RE.test(text)) break
      bodyLines.push(text)
      line++
    }
    state.line = line
  }

  // Render the paragraph markdown with the SAME md instance (inline rules,
  // marks, math, wikilinks all apply). Soft line breaks are temporarily
  // hard breaks so a multi-line paragraph survives the DOM parse instead of
  // collapsing its newlines into spaces (instance option: `breaks: false`).
  const innerMd = bodyLines.join('\n')
  const prevBreaks = state.md.options.breaks
  let innerHtml: string
  try {
    state.md.set({ breaks: true })
    innerHtml = state.md.render(innerMd).trim()
  } finally {
    state.md.set({ breaks: prevBreaks })
  }

  // Inject the URL-encoded style body into the rendered block's opening tag
  // (`<p` for paragraphs, `<h1`–`<h6` for headings).
  const styleBody = encodeAttr(m[2])
  let html: string
  if (kind === 'h') {
    const hIdx = innerHtml.search(/<h[1-6]/)
    html =
      hIdx >= 0
        ? innerHtml.slice(0, hIdx) +
          innerHtml.slice(hIdx).replace(/^<h([1-6])/, '<h$1 data-pstyle="' + styleBody + '"')
        : innerHtml
  } else {
    const pIdx = innerHtml.indexOf('<p')
    html =
      pIdx >= 0
        ? innerHtml.slice(0, pIdx) + '<p data-pstyle="' + styleBody + '"' + innerHtml.slice(pIdx + 2)
        : innerHtml
  }

  const token = state.push('html_block', '', 0)
  token.content = html
  token.map = [startLine, state.line]
  return true
}

/**
 * Paragraph with eight style attributes. Replaces `EmptyPreservingParagraph`
 * (its `\u200b` empty-paragraph serializer is preserved verbatim) so
 * `paragraph: false` in StarterKit keeps pointing at exactly one extension.
 */
export const ParaStyleParagraph = Paragraph.extend({
  addAttributes() {
    // `renderHTML: () => ({})` on every attribute: without it TipTap falls
    // back to dumping each attr into the DOM verbatim (`<p textalign="center"
    // …>`), polluting getHTML/printHtml. The style attribute is built by
    // renderHTML below from node.attrs — the DOM never needs the raw attrs.
    const hidden = () => ({})
    return {
      // The plain `p` fallback rule carries no attrs — all eight are filled
      // exclusively by the `p[data-pstyle]` rule's `getAttrs` decode, so no
      // per-attribute `parseHTML` hooks are needed (and none are wanted: they
      // would only risk fighting the node-level decode).
      textAlign: { default: null, renderHTML: hidden },
      font: { default: null, renderHTML: hidden },
      fontSize: { default: null, renderHTML: hidden },
      lineHeight: { default: null, renderHTML: hidden },
      spacingBefore: { default: null, renderHTML: hidden },
      spacingAfter: { default: null, renderHTML: hidden },
      indentLeft: { default: null, renderHTML: hidden },
      indentRight: { default: null, renderHTML: hidden },
    }
  },

  parseHTML() {
    return [
      {
        tag: 'p[data-pstyle]',
        getAttrs: (el: HTMLElement) => parseParaDirective(decodeAttr(el.getAttribute('data-pstyle') || '')),
      },
      { tag: 'p' }, // plain paragraph fallback (parent rule, re-declared
      // because `parseHTML` here replaces the inherited implementation)
    ]
  },

  renderHTML({ HTMLAttributes, node }) {
    const style = paraStyleCss(node.attrs as ParaStyleAttrs)
    return ['p', style ? mergeAttributes(HTMLAttributes, { style }) : HTMLAttributes, 0]
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          const directive = paraDirective(node.attrs)
          if (directive) {
            // Directive + newline in ONE write: the serializer adds the
            // blockquote/list prefix when it sees a line start, so nested
            // paragraphs still get `> <!-- p … -->`. (closeBlock here would
            // emit a BLANK line between directive and paragraph — the guard
            // would then reject the directive on the next parse.)
            state.write(directive + '\n')
          }
          if (node.childCount === 0) {
            state.write('\u200b')
            state.closeBlock(node)
            return
          }
          state.renderInline(node)
          state.closeBlock(node)
        },
        parse: {
          setup(md: any) {
            md.block.ruler.before('html_block', 'paraStyle', paraStyleRule)
          },
        },
      },
    }
  },
})

/** Attribute spec shared by both node extensions: hidden from the DOM dump. */
const hiddenAttr = () => ({ default: null, renderHTML: () => ({}) })

/**
 * Heading with the full styleable set (Task #1208 — previously font only).
 * Persisted as an `<!-- h {…} -->` directive line before the heading — same
 * machinery as the paragraph directives, but the markdown-it rule is
 * registered ONCE (by `ParaStyleParagraph.parse.setup` above; a second
 * registration would duplicate the block rule), so this extension only
 * carries the attributes, the DOM decode/encode and the serializer.
 */
export const ParaStyleHeading = Heading.extend({
  addAttributes() {
    return {
      // `this.parent` is the inherited addAttributes FUNCTION — call it (the
      // `...this.parent?.()` idiom); calling `.addAttributes?.()` on it loses
      // the `level` attribute and renders `<hundefined>`.
      ...this.parent?.(),
      textAlign: hiddenAttr(),
      font: hiddenAttr(),
      fontSize: hiddenAttr(),
      lineHeight: hiddenAttr(),
      spacingBefore: hiddenAttr(),
      spacingAfter: hiddenAttr(),
      indentLeft: hiddenAttr(),
      indentRight: hiddenAttr(),
    }
  },

  parseHTML() {
    // Styled rule first (first match wins), then the plain tag rule carrying
    // the level — both re-declared because `parseHTML` here replaces the
    // inherited implementation.
    return [1, 2, 3, 4, 5, 6].flatMap((level) => [
      {
        tag: `h${level}[data-pstyle]`,
        getAttrs: (el: HTMLElement) => ({
          level,
          ...parseParaDirective(decodeAttr(el.getAttribute('data-pstyle') || '')),
        }),
      },
      { tag: `h${level}`, getAttrs: () => ({ level }) },
    ])
  },

  renderHTML({ node, HTMLAttributes }) {
    const style = paraStyleCss(node.attrs as ParaStyleAttrs)
    return [
      `h${node.attrs.level}`,
      style ? mergeAttributes(HTMLAttributes, { style }) : HTMLAttributes,
      0,
    ]
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          const directive = headingDirective(node.attrs)
          if (directive) {
            // One write for directive + newline — same closeBlock guard as
            // the paragraph serializer above.
            state.write(directive + '\n')
          }
          state.write(state.repeat('#', node.attrs.level) + ' ')
          state.renderInline(node)
          state.closeBlock(node)
        },
        // parse.setup intentionally omitted — the shared block rule lives in
        // ParaStyleParagraph's parse.setup.
      },
    }
  },
})
