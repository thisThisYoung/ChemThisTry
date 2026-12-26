/**
 * Articler → DOCX export (#1167).
 *
 * Strategy: build a *headless* TipTap editor with the exact same extension set
 * the page editor uses (`buildExtensions`), feed it the document's `mdText`
 * (same markdown dialect), and read back `editor.getJSON()` — the ProseMirror
 * document. Walking that JSON into `docx` objects guarantees the export
 * matches what the user sees in page mode, with zero re-implementation of the
 * markdown grammar.
 *
 * Unsupported-yet notes (v1):
 *   • remote (http) images — only data-URL images are embedded.
 *
 * ## Native equations (OMML)
 * `mathInline` / `mathBlock` are converted TeX → MathML (temml) → OMML
 * (mathml2omml) and injected as raw XML via `ImportedXmlComponent`, so Word
 * renders real, editable equations instead of literal TeX. Conversion errors
 * degrade back to the monospaced literal TeX run.
 *
 * ## Visual parity with the preview (#1174)
 * Every colour / size / spacing below mirrors `articler.css`
 * `.ctt-article-prose` (keep the three in sync: CSS ↔ PROSE_CSS in
 * printHtml.ts ↔ this file). Conversion: pt = px × 0.75, half-points = pt × 2,
 * twips = pt × 20. Word has no per-side margin collapsing, so the preview's
 * gap is prev.after + this.before — the same sum Word applies via
 * `w:spacing before/after`. The default gap (prev.after = 146 twips = 7.3pt)
 * is owned by the previous paragraph's `padding-bottom`, mirroring Word's
 * default `after`. (Paragraph spacing uses PADDING, not margin — see
 * paraStyle.ts / articler.css — so the preview no longer collapses.)
 *
 * Page geometry is mapped to the DOCX section: page size (A4/Letter), the four
 * millimetre margins, header/footer templates ({{title}}/{{page}}/{{date}}),
 * and `---` horizontal rules become real page breaks when `pageBreakOnHr`.
 */

import { Editor } from '@tiptap/core'
import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  AlignmentType,
  LevelFormat,
  Table,
  TableRow,
  TableCell,
  WidthType,
  BorderStyle,
  Header,
  Footer,
  PageNumber,
  ExternalHyperlink,
  ImageRun,
  convertMillimetersToTwip,
  ShadingType,
  LineRuleType,
  TableLayoutType,
  ImportedXmlComponent,
} from 'docx'
import temml from 'temml'
import { mml2omml } from 'mathml2omml'
import { buildExtensions } from '../extensions'
import { widthFromTitle } from '../nodes/image'
import { resolveFigureSrc } from '../../../store/projectStore'
import type { ArticleLayout, ProjectDoc } from '../../../types'
import { saveBytes, base64ToBytes, sanitizeFilename } from './saveBytes'

// ─── ProseMirror JSON shapes (tip-tap `getJSON`) ────────────────────────────
type PMMark = { type: string; attrs?: Record<string, unknown> }
type PMNode = {
  type: string
  attrs?: Record<string, unknown>
  content?: PMNode[]
  text?: string
  marks?: PMMark[]
}

type Ctx = {
  /** Current list nesting depth (drives numbering level). */
  listLevel: number
  /** Accumulated left indent in twips (from blockquotes / list / callout). */
  indent: number
  /** Inside a callout: its border / fill palette (mirrors `.ctt-callout-*`). */
  callout?: { border: string; fill: string }
  /** Inside a blockquote: left border + muted text. */
  quote?: boolean
  /** First/last paragraph inside a blockquote: CSS `0.2em` vertical pad. */
  quotePadTop?: number
  quotePadBottom?: number
  /** Inside a table header row: bold the runs. */
  th?: boolean
  /**
   * Inside a table cell (#1253): cell paragraphs must NOT inherit the
   * document-default `after` (7.3pt) — the preview's nested `<p>` has no
   * 段后, so the export's inherited default made Word rows ~7px taller than
   * the preview (44px vs 37px, 2026-10-13 measurement). Explicit
   * `<!-- p {…} -->` spacing still wins key-by-key.
   */
  cell?: boolean
  /** Page geometry (tables need the content width). */
  layout: ArticleLayout
  /** SVG data URL → rasterised PNG fallback data URL (see collectSvgFallbacks). */
  svgFallbacks?: Map<string, string>
}

// ─── Style constants — mirror articler.css `.ctt-article-prose` (#1174) ──────
const TEXT_COLOR = '1A1A1A'
const MUTED_COLOR = '555555'
const LINK_COLOR = '1A7F68'
const ACCENT = '28B894'
/** `rgba(255,199,0,0.42)` composited over white (Word shading has no alpha). */
const HIGHLIGHT_FILL = 'FFE794'
const INLINE_CODE_BG = 'F2F3F5'
const PRE_BG = 'F6F7F9'
const QUOTE_BORDER = 'D0D4D9'
const TABLE_BORDER = 'D9DDE1'
const TH_BG = 'F4F6F8'
/** The prose mono face — preview stack ends in Consolas; Office ships it. */
const MONO = 'Consolas'
const LATIN = 'Segoe UI'
const CJK = 'Microsoft YaHei'
const PROSE_FONT = { ascii: LATIN, hAnsi: LATIN, eastAsia: CJK }
const BODY_SIZE = 22 // 11pt (15px ≈ 11.25pt; 11pt is the nearest Word step)
/**
 * Word-native line multiples (#1244 round 3 — supersedes the #1243 `atLeast`
 * experiment): a panel "N ×" means N × the font's NATURAL single-line height,
 * and Word encodes that as `w:line = 240·N` with `lineRule = auto` — literally
 * what Word itself writes for 单倍 / 1.15 / 1.5 / 2 / 2.5 / 3 倍行距. The #1243
 * encoding (`atLeast` N × fontSizePt twips) multiplied N against the FONT SIZE
 * instead of the natural line height — ≈1.33em for the exported faces (Segoe
 * UI: winAscent 2210 + winDescent 514 over 2048em; Microsoft YaHei ≈1.32em) —
 * so every N≠1 export rendered ~25% denser than the same setting applied
 * natively in Word. The preview mirrors this by pinning CSS
 * `line-height = N × 1.33` (see paraStyle.ts / articler.css). The dialect
 * default is SINGLE (1×) for body, code and headings; the blockquote keeps
 * `EXACT` by design.
 */
const BODY_AFTER = 146 // 7.3pt ≈ 0.65em: default para gap, owned by prev `after`
                          // (and the preview's `padding-bottom: 7.3pt`) — see #1244
/**
 * Superscript / subscript (user ruling, #1185 round 2): export must stay
 * Word-native `vertAlign` (real superscript/subscript formatting), NOT a
 * size+position emulation. The PREVIEW is aligned to Word's metrics
 * instead — see articler.css: Word renders vertAlign at 65% of the face
 * size, raised +35% (sup) / dropped −14.1% (sub) of the parent size.
 */
const CODE_SIZE = 20 // pre 13px ≈ 9.75pt → 10pt
const INLINE_CODE_SIZE = 19 // inline code 0.88em ≈ 9.9pt → 9.5pt
/** Headings 28/23/19/16/14/13px; margins 1.1em/0.5em of the heading's size. */
const HEADING_HP: Record<
  number,
  { size: number; before: number; after: number; line: number }
> = {
  // `line` is the heading's SINGLE line spacing (Word "单倍行距"): `line = 240`
  // with `LineRuleType.AUTO` in the HeadingN style below. Headings are
  // single-spaced in Word (per #1243), not the loose multiple the preview's
  // 1× would imply under `auto`.
  1: { size: 42, before: 462, after: 210, line: 240 },
  2: { size: 34, before: 380, after: 173, line: 240 },
  3: { size: 28, before: 313, after: 143, line: 240 },
  4: { size: 24, before: 264, after: 120, line: 240 },
  5: { size: 21, before: 231, after: 105, line: 240 },
  6: { size: 20, before: 231, after: 105, line: 240 },
}
/** Callout palette — mirror articler.css `.ctt-callout-*`. */
const CALLOUT_PALETTE: Record<string, { border: string; fill: string; header: string }> = {
  note: { border: '4A90D9', fill: 'EEF4FB', header: '2B6CB0' },
  info: { border: '3AA6C9', fill: 'ECF6F9', header: '227C98' },
  tip: { border: ACCENT, fill: 'ECF8F4', header: LINK_COLOR },
  success: { border: ACCENT, fill: 'ECF8F4', header: LINK_COLOR },
  warning: { border: 'E0A53B', fill: 'FDF6E8', header: '9A7418' },
  danger: { border: 'D9534F', fill: 'FDEEED', header: 'A8342F' },
  error: { border: 'D9534F', fill: 'FDEEED', header: 'A8342F' },
  bug: { border: 'D9534F', fill: 'FDEEED', header: 'A8342F' },
  question: { border: '9B59B6', fill: 'F6EFFA', header: '743D8C' },
}
const CALLOUT_DEFAULT = { border: '8A94A0', fill: 'F5F6F8', header: '333333' }
const CALLOUT_PAD = 210 // 14px horizontal padding → twips

const HEADING_BY_LEVEL: Record<number, (typeof HeadingLevel)[keyof typeof HeadingLevel]> = {
  1: HeadingLevel.HEADING_1,
  2: HeadingLevel.HEADING_2,
  3: HeadingLevel.HEADING_3,
  4: HeadingLevel.HEADING_4,
  5: HeadingLevel.HEADING_5,
  6: HeadingLevel.HEADING_6,
}

function alignmentOf(textAlign?: unknown): string | undefined {
  // docx `AlignmentType` exposes START/CENTER/END/BOTH (no LEFT/RIGHT/JUSTIFIED).
  // Map the markdown/CSS keywords to the closest OOXML value.
  switch (textAlign) {
    case 'center':
      return AlignmentType.CENTER
    case 'right':
      return AlignmentType.END // right-aligned in LTR
    case 'justify':
      return AlignmentType.BOTH // justified
    default:
      return undefined // left / undefined → Word default (START)
  }
}

// ─── Paragraph-style attributes (#1204) ─────────────────────────────────────
const pt2tw = (pt: number): number => Math.round(pt * 20)
/** Numbering config's per-level text indent (mirrors CSS `padding-left: 1.8em`).
 * 1.8 em × 15 px preview font = 27 px = 20.25 pt = 405 twips (#1252). */
const LIST_INDENT_STEP = 405

/**
 * Word-like paragraph-style attrs (`nodes/paraStyle.ts`, persisted as the
 * `<!-- p {…} -->` directive) → DOCX fragments. Only SET properties are
 * emitted: unlisted keys keep the document-default spacing/line — the same
 * "direct formatting overrides the style key-by-key" semantics the preview
 * has with inline style vs the prose stylesheet.
 *   - spacing before/after: pt → twips (×20)
 *   - line: multiplier → Word-native `auto` `line = 240 × mult` (N × the
 *     font's natural single-line height — exactly what Word writes for the
 *     panel's "× N" settings; #1244 round 3). Font-size relative by
 *     construction, so no default-size parameter is needed any more.
 *   - indent left/right: pt → twips; the nesting indent (list/quote/callout,
 *     `ctxIndent`) is ADDED to the left so a styled paragraph shifts relative
 *     to its context, like the CSS margin-left does
 *   - font: family string applied to all scripts; size: pt → half-points.
 *     The code mark keeps overriding both (see `inlineRuns`).
 */
function paraStyleFragments(
  attrs: Record<string, unknown> | null | undefined,
  ctxIndent: number,
): {
  spacing?: Record<string, unknown>
  indent?: Record<string, unknown>
  font?: string
  sizeHalf?: number
} {
  if (!attrs) return {}
  const font = attrs.font as string | null
  const sizePt = attrs.fontSize as number | null
  const lineMult = attrs.lineHeight as number | null
  const before = attrs.spacingBefore as number | null
  const after = attrs.spacingAfter as number | null
  const ml = attrs.indentLeft as number | null
  const mr = attrs.indentRight as number | null
  if (
    font == null &&
    sizePt == null &&
    lineMult == null &&
    before == null &&
    after == null &&
    ml == null &&
    mr == null
  ) {
    return {}
  }
  const out: {
    spacing?: Record<string, unknown>
    indent?: Record<string, unknown>
    font?: string
    sizeHalf?: number
  } = {}
  if (font) out.font = font
  if (sizePt != null) out.sizeHalf = Math.round(sizePt * 2)
  if (before != null || after != null || lineMult != null) {
    out.spacing = {
      ...(before != null ? { before: pt2tw(before) } : {}),
      ...(after != null ? { after: pt2tw(after) } : {}),
      ...(lineMult != null
        ? {
            // Word-native multiple (#1244 round 3): w:line = 240·N with
            // lineRule=auto — N × the font's natural single-line height, the
            // exact encoding Word writes for 单倍/1.15/1.5/2/2.5/3 倍行距.
            // Font-size relative by construction (no default size needed).
            line: Math.round(lineMult * 240),
            lineRule: LineRuleType.AUTO,
          }
        : {}),
    }
  }
  if (ml != null || mr != null) {
    out.indent = {
      left: ctxIndent + (ml != null ? pt2tw(ml) : 0),
      ...(mr != null ? { right: pt2tw(mr) } : {}),
    }
  }
  return out
}

// ─── Native equations (TeX → MathML → OMML) ──────────────────────────────────
/**
 * Render TeX into a Word-native `<m:oMath>` element. temml produces MathML,
 * mathml2omml converts it to OMML (the string already carries the `m`/`w`
 * namespace declarations, so it is self-contained anywhere in document.xml).
 * Any conversion failure degrades to the old monospaced literal-TeX run.
 */
function texToOmml(tex: string, displayMode: boolean): ImportedXmlComponent | TextRun {
  const fallback = new TextRun({
    text: displayMode ? `$$${tex}$$` : `$${tex}$`,
    font: MONO,
  })
  try {
    const texTrim = tex.trim()
    if (!texTrim) return fallback
    const mathml = temml.renderToString(texTrim, { displayMode, throwOnError: false })
    let omml = mml2omml(mathml)
    if (!omml || !omml.includes('<m:oMath')) return fallback
    // mml2omml turns `\int_0^1` / `\sum_{k=0}^{n}` into an OMML `m:nary` with
    // an EMPTY operand (`<m:e/>`): in MathML the integrand / summand are
    // siblings of the msubsup / munderover element, not part of it. Word
    // renders an empty operand as a dashed placeholder box, so pad it with a
    // zero-width space — invisible, but the box disappears.
    omml = omml.replace(/<m:e\/>/g, '<m:e><m:r><m:t>\u200B</m:t></m:r></m:e>')
    const xml = displayMode
      ? `<m:oMathPara xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">${omml}</m:oMathPara>`
      : omml
    // CAUTION (broke real exports): `fromXmlString` wraps the parsed tree in a
    // top-level component whose rootKey is `undefined` (xml2js' document
    // object has no element name), which serialises as a literal `<undefined>`
    // tag — Word then refuses to open the file. Take the first REAL element
    // (`m:oMath` / `m:oMathPara`) out of that wrapper.
    const parsed = ImportedXmlComponent.fromXmlString(xml) as unknown as {
      root?: Array<unknown>
    }
    const inner = parsed.root?.[0]
    if (!inner || typeof inner === 'string') return fallback
    return inner as ImportedXmlComponent
  } catch {
    return fallback
  }
}

// ─── Inline (text + marks) ───────────────────────────────────────────────────
function inlineRuns(
  node: PMNode,
  bold?: boolean,
  color?: string,
  paraFont?: string,
  paraSizeHalf?: number,
  invertBold?: boolean,
): (TextRun | ExternalHyperlink)[] {
  const out: (TextRun | ExternalHyperlink)[] = []
  const text = node.text ?? ''
  const marks = node.marks ?? []
  const link = marks.find((m) => m.type === 'link')
  const opts: Record<string, unknown> = { text }
  if (bold) opts.bold = true
  if (color && !link) opts.color = color
  // Paragraph-level font/size (#1204) — set BEFORE the mark loop so the code
  // mark (and any explicit run formatting) keeps overriding them.
  if (paraFont) opts.font = paraFont
  if (paraSizeHalf) opts.size = paraSizeHalf
  for (const m of marks) {
    switch (m.type) {
      case 'bold':
        // Word tri-state (#1244 round 3): inside a heading the bold mark means
        // the user EXPLICITLY toggled bold OFF on style-bold text — Word
        // writes `w:b w:val="0"` and direct formatting beats the HeadingN
        // style's bold. Outside headings the mark is a plain bold-on.
        opts.bold = invertBold ? false : true
        break
      case 'italic':
        // CAUTION: the docx option is spelled `italics` (NOT `italic`) — the
        // misspelling is silently dropped and Word loses the slant entirely.
        opts.italics = true
        break
      case 'underline':
        opts.underline = {}
        break
      case 'strike':
        opts.strike = true
        break
      case 'code':
        opts.font = MONO
        opts.size = INLINE_CODE_SIZE
        opts.shading = { type: ShadingType.CLEAR, color: 'auto', fill: INLINE_CODE_BG }
        break
      case 'highlight':
        opts.shading = { type: ShadingType.CLEAR, color: 'auto', fill: HIGHLIGHT_FILL }
        break
      case 'superscript':
        // Word-native vertAlign (user ruling #1185 round 2). Preview CSS is
        // aligned to Word's rendering instead (65% face, +35% raise).
        opts.superScript = true
        break
      case 'subscript':
        opts.subScript = true
        break
    }
  }
  // Preview: links are `#1a7f68` underlined regardless of their other marks.
  if (link) {
    opts.color = LINK_COLOR
    opts.underline = opts.underline ?? {}
  }
  const run = new TextRun(opts)
  if (link) {
    out.push(new ExternalHyperlink({ link: String(link.attrs?.href ?? ''), children: [run] }))
  } else {
    out.push(run)
  }
  return out
}

function inlineToChildren(
  nodes: PMNode[],
  bold?: boolean,
  color?: string,
  paraFont?: string,
  paraSizeHalf?: number,
  invertBold?: boolean,
): (TextRun | ExternalHyperlink)[] {
  const out: (TextRun | ExternalHyperlink)[] = []
  for (const n of nodes) {
    switch (n.type) {
      case 'text':
        out.push(...inlineRuns(n, bold, color, paraFont, paraSizeHalf, invertBold))
        break
      case 'hardBreak':
        out.push(new TextRun({ break: 1 }))
        break
      case 'mathInline':
        out.push(texToOmml(String(n.attrs?.tex ?? ''), false) as TextRun)
        break
      case 'wikiLink':
      case 'wikilink':
        out.push(
          new TextRun({
            text: String(n.attrs?.label ?? n.attrs?.target ?? n.text ?? ''),
            color: LINK_COLOR,
          }),
        )
        break
      default:
        // Unknown inline node (e.g. an unhandled mark container) — surface text.
        if (n.text) out.push(new TextRun({ text: n.text }))
        break
    }
  }
  if (out.length === 0) out.push(new TextRun(''))
  return out
}

// ─── Block → DOCX elements ───────────────────────────────────────────────────
function paragraphOpts(ctx: Ctx, opts: Record<string, unknown>): any {
  const merged: Record<string, unknown> = { ...opts }
  if (ctx.indent > 0 && merged.indent === undefined) {
    merged.indent = { left: ctx.indent }
  }
  // Blockquote: 3px `#d0d4d9` left rule (size is in eighths of a point);
  // `space` 11pt ≈ the CSS `padding-left: 1em` (15px) between rule and text.
  // Line height 14pt EXACT (user-picked calibration variant J, 2026-10-02):
  // with the 19.7pt body line Word drew the rule across the whole line box
  // and the overhang beyond the glyphs was visibly asymmetric (below-long
  // originally; a white top/bottom endpoint-pin attempt flipped it to
  // above-long). Tightening the line to 280tw hugs the rule to the text so
  // it reads symmetric. Multi-line quotes lead tighter than the preview.
  if (ctx.quote && !merged.border) {
    merged.border = {
      left: { style: BorderStyle.SINGLE, size: 18, color: QUOTE_BORDER, space: 11 },
    }
    const sp = { ...((merged.spacing as Record<string, unknown>) ?? {}) }
    if (sp.line === undefined) {
      // Override the document-default 19.7pt body line; headings nested in a
      // quote keep their own fixed line via this guard.
      sp.line = 280
      sp.lineRule = LineRuleType.EXACT
    }
    merged.spacing = sp
  }
  // First/last paragraph of a blockquote get the CSS `0.2em` (3px = 45 twips)
  // vertical padding — Word has no per-block padding, so it lands as the
  // spacing of the block's first/last paragraph.
  if (ctx.quotePadTop !== undefined || ctx.quotePadBottom !== undefined) {
    const sp = { ...((merged.spacing as Record<string, unknown>) ?? {}) }
    if (ctx.quotePadTop !== undefined && sp.before === undefined) sp.before = ctx.quotePadTop
    if (ctx.quotePadBottom !== undefined && sp.after === undefined) sp.after = ctx.quotePadBottom
    merged.spacing = sp
  }
  // Callout: per-type border + shading, with the CSS 14px horizontal padding.
  if (ctx.callout) {
    merged.border =
      merged.border ??
      { left: { style: BorderStyle.SINGLE, size: 24, color: ctx.callout.border, space: 8 } }
    merged.shading =
      merged.shading ?? { type: ShadingType.CLEAR, color: 'auto', fill: ctx.callout.fill }
    // Layer CALLOUT_PAD onto BOTH sides of the caller's indent. The caller
    // passes the pre's own `space` offset on each side (e.g. the code block
    // passes left = ctx.indent + 220, right = 220); we add the callout's 14px
    // content padding on top so the box sits flush inside the callout. The
    // right side must respect the caller's value — hardcoding it here would
    // clobber a code block's wider 11pt right `space` (its right border would
    // then bleed 10pt past the callout's content edge).
    const ind = (merged.indent as { left?: number; right?: number } | undefined) ?? {
      left: ctx.indent,
      right: 0,
    }
    merged.indent = {
      left: (ind.left ?? ctx.indent) + CALLOUT_PAD,
      right: (ind.right ?? 0) + CALLOUT_PAD,
    }
  }
  return merged
}

function toElements(node: PMNode, ctx: Ctx, pb: boolean): (Paragraph | Table)[] {
  switch (node.type) {
    case 'heading': {
      const level = Number(node.attrs?.level ?? 1)
      // #1208: the full paragraph-style fragment set on headings (`<!-- h
      // {…} -->`). Spacing/indent become direct formatting that overrides the
      // HeadingN style; the line multiplier exports Word-natively (auto 240·N,
      // font-size relative by construction). Run-level font/size win over the
      // HeadingN style run. `invertBold = true` (#1244 round 3): a bold mark
      // inside a heading means the user EXPLICITLY toggled bold OFF on
      // style-bold text — Word writes `w:b w:val="0"` and direct formatting
      // beats the style's bold.
      const ps = paraStyleFragments(node.attrs, ctx.indent)
      const p = new Paragraph(
        paragraphOpts(ctx, {
          heading: HEADING_BY_LEVEL[level] ?? HeadingLevel.HEADING_1,
          alignment: alignmentOf(node.attrs?.textAlign),
          ...(ps.spacing ? { spacing: ps.spacing } : {}),
          ...(ps.indent ? { indent: ps.indent } : {}),
          children: inlineToChildren(node.content ?? [], ctx.th, undefined, ps.font, ps.sizeHalf, true),
          pageBreakBefore: pb,
        }),
      )
      return [p]
    }
    case 'paragraph': {
      // Word-like paragraph-style attrs (#1204): spacing / indent / font /
      // size fragments from the `<!-- p {…} -->` directive. Alignment was
      // already wired via `alignmentOf`. Only set keys are emitted, so
      // document defaults (BODY_AFTER / the `atLeast` 1× body line) survive
      // key-by-key.
      const ps = paraStyleFragments(node.attrs, ctx.indent)
      const p = new Paragraph(
        paragraphOpts(ctx, {
          alignment: alignmentOf(node.attrs?.textAlign),
          // #1253: table-cell paragraphs have no 段后 in the preview — zero the
          // inherited doc-default `after`; an explicit `<!-- p {…} -->` value
          // (ps.spacing.after) still wins over the zero.
          ...(ctx.cell
            ? { spacing: { after: 0, ...ps.spacing } }
            : ps.spacing
              ? { spacing: ps.spacing }
              : {}),
          ...(ps.indent ? { indent: ps.indent } : {}),
          // Blockquote body text is muted in the preview (`color: #555`).
          children: inlineToChildren(
            node.content ?? [],
            ctx.th,
            ctx.quote ? MUTED_COLOR : undefined,
            ps.font,
            ps.sizeHalf,
          ),
          pageBreakBefore: pb,
        }),
      )
      return [p]
    }
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return listToElements(node, ctx, pb)
    case 'blockquote': {
      // Preview: 1em (15px) padding-left per level + muted text + left rule,
      // plus 0.2em vertical padding on the block's first/last paragraphs.
      const kids = node.content ?? []
      const out: (Paragraph | Table)[] = []
      let firstPb = pb
      kids.forEach((child, i) => {
        const qctx: Ctx = {
          ...ctx,
          quote: true,
          indent: ctx.indent + 225,
          quotePadTop: i === 0 ? 45 : undefined,
          quotePadBottom: i === kids.length - 1 ? 45 : undefined,
        }
        out.push(...toElements(child, qctx, firstPb))
        firstPb = false
      })
      return out
    }
    case 'callout': {
      const type = String(node.attrs?.type ?? '').toLowerCase()
      const pal = CALLOUT_PALETTE[type] ?? CALLOUT_DEFAULT
      const out: (Paragraph | Table)[] = []
      // The preview synthesises a bold header line from `data-title`; the DOCX
      // export must show the same title (it is not part of the body content).
      const title = String(node.attrs?.title ?? '').trim()
      if (title) {
        out.push(
          new Paragraph(
            paragraphOpts(
              { ...ctx, callout: { border: pal.border, fill: pal.fill } },
              {
                children: [new TextRun({ text: title, bold: true, color: pal.header, size: 21 })],
                spacing: { after: 30 }, // CSS `.ctt-callout-header { margin-bottom: 2px }`
                pageBreakBefore: pb,
              },
            ),
          ),
        )
      }
      out.push(...flattenChildren(node, { ...ctx, callout: { border: pal.border, fill: pal.fill } }, false))
      return out
    }
    case 'codeBlock': {
      const code = (node.content ?? []).map((c) => c.text ?? '').join('')
      const lines = code.split('\n')
      // One paragraph per line, zero paragraph gap, and the SAME box border on
      // every line — Word merges identical borders of adjacent paragraphs into
      // a single frame, which reproduces the CSS block (bg + 1px border). The
      // border `space` (pt, text → border gap, shading fills it) carries the
      // CSS `pre { padding: 12px 14px }`: 12px = 9pt vertically, 14px ≈ 10pt
      // horizontally — that is what sizes the background's top/bottom height.
      const frame = {
        top: { style: BorderStyle.SINGLE, size: 6, color: 'E6E8EB', space: 9 },
        bottom: { style: BorderStyle.SINGLE, size: 6, color: 'E6E8EB', space: 9 },
        left: { style: BorderStyle.SINGLE, size: 6, color: 'E6E8EB', space: 11 },
        right: { style: BorderStyle.SINGLE, size: 6, color: 'E6E8EB', space: 11 },
      }
      // #1254 r3: indent. Word's real border model (verified by pixel scan of
      // the 2026-10-15 14:42 Word render): the TEXT stays at the `w:ind`
      // position and the border+shading are drawn `space` pt OUTSIDE it, on
      // BOTH sides — so border_edge = ind − space. To land the frame flush on
      // the container's content edge: ind = space = 11pt = 220tw.
      //
      // The code block passes ONLY the space offset here; the container's own
      // padding is layered on by `paragraphOpts` (the blockquote left rule has
      // no indent effect, but a callout adds CALLOUT_PAD to both left and
      // right). So:
      //   left  = ctx.indent + 220   (ctx.indent carries the quote/list offset;
      //                              paragraphOpts adds CALLOUT_PAD for callout)
      //   right = 220                (preview blockquote `padding-right: 0`, so
      //                              the box right edge is flush with the
      //                              content column; paragraphOpts adds
      //                              CALLOUT_PAD for callout)
      // Using `ctx.indent` for the right (the r3 first cut) wrongly over-inset
      // the right by the quote indent inside a blockquote — border_right landed
      // 225tw INSIDE the column instead of on its edge. Earlier r2 wrongly
      // assumed the inverse model (border at the indent, text pushed out by
      // `space`) — refuted by the same pixel scan.
      const codeIndent = { left: ctx.indent + 220, right: 220 }
      // #1254: font. `eastAsia: MONO` was a no-op for CJK — Consolas has no
      // CJK glyphs, so Chinese text in code blocks fell back to the doc's
      // default CJK face and rendered like body text. YaHei matches the
      // preview's own CJK fallback for the mono stack.
      const CODE_FONT = { ascii: MONO, hAnsi: MONO, eastAsia: CJK }
      return lines.map(
        (line, i) =>
          new Paragraph(
            paragraphOpts(ctx, {
              shading: { type: ShadingType.CLEAR, color: 'auto', fill: PRE_BG },
              indent: codeIndent, // CSS `pre` has no side margins
              spacing: { line: 240, lineRule: LineRuleType.AUTO, before: 0, after: 0 },
              border: frame,
              children: [new TextRun({ text: line || ' ', font: CODE_FONT, size: CODE_SIZE })],
              pageBreakBefore: i === 0 ? pb : false,
            }),
          ),
      )
    }
    case 'mathBlock': {
      // Native OMML equation, centred like the preview's `.ctt-math-block`
      // (margin 0.9em = 13.5px ≈ 10.1pt) (#1185). Word does NOT collapse
      // margins, so: gap above = prev.after (7.3pt) + before → before =
      // 10.1 − 7.3 ≈ 2.8pt (56 twips); gap below = after = 10.1pt (202
      // twips, the next paragraph has no `before`). Line rule AUTO — the
      // fixed 19.7pt body line would clip tall display equations.
      const p = new Paragraph(
        paragraphOpts(ctx, {
          alignment: AlignmentType.CENTER,
          spacing: { before: 56, after: 202, line: 240, lineRule: LineRuleType.AUTO },
          children: [texToOmml(String(node.attrs?.tex ?? ''), true) as TextRun],
          pageBreakBefore: pb,
        }),
      )
      return [p]
    }
    case 'table':
      return [tableToTable(node, ctx)]
    case 'image':
      return [imageToParagraph(node, pb, ctx.layout, ctx.svgFallbacks)]
    case 'horizontalRule':
      // Only meaningful at top level (handled there); ignore when nested.
      return []
    default:
      // Unknown container — recurse into its children.
      if (node.content) return flattenChildren(node, ctx, pb)
      return []
  }
}

function flattenChildren(node: PMNode, ctx: Ctx, pb: boolean): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = []
  let first = pb
  for (const child of node.content ?? []) {
    out.push(...toElements(child, ctx, first))
    first = false
  }
  return out
}

function listToElements(node: PMNode, ctx: Ctx, pb: boolean): (Paragraph | Table)[] {
  const ordered = node.type === 'orderedList'
  const isTask = node.type === 'taskList'
  const ref = ordered ? 'ordered-list' : 'bullet-list'
  const out: (Paragraph | Table)[] = []
  let firstPb = pb
  for (const item of node.content ?? []) {
    const checked = item.attrs?.checked
    for (const child of item.content ?? []) {
      if (child.type === 'paragraph' || child.type === 'heading') {
        // #1204: paragraph-style attrs inside list items too. The numbering /
        // task indent is the BASE the styled left indent shifts from.
        const baseIndent = isTask ? ctx.indent + LIST_INDENT_STEP : LIST_INDENT_STEP * (ctx.listLevel + 1)
        const ps = paraStyleFragments(child.attrs, baseIndent)
        const children = inlineToChildren(
          child.content ?? [],
          undefined,
          undefined,
          ps.font,
          ps.sizeHalf,
        )
        if (isTask && typeof checked === 'boolean') {
          // Preview: a bare checkbox (accent green when ticked), NO bullet.
          children.unshift(new TextRun({ text: checked ? '☒ ' : '☐ ', color: checked ? ACCENT : undefined }))
        }
        out.push(
          new Paragraph(
            paragraphOpts(
              ctx,
              isTask
                ? {
                    // Task items render without a list marker in the preview;
                    // CSS `ul[data-type=taskList] { padding-left: 1.8em }`.
                    indent: ps.indent ?? { left: ctx.indent + LIST_INDENT_STEP },
                    alignment: alignmentOf(child.attrs?.textAlign),
                    children,
                    pageBreakBefore: firstPb,
                  }
                : {
                    numbering: { reference: ref, level: ctx.listLevel },
                    // An explicit paragraph indent replaces the numbering
                    // indent in Word — re-add `hanging` so the marker stays
                    // parked left of the text.
                    ...(ps.indent ? { indent: { ...ps.indent, hanging: 230 } } : {}),
                    alignment: alignmentOf(child.attrs?.textAlign),
                    children,
                    pageBreakBefore: firstPb,
                  },
            ),
          ),
        )
        firstPb = false
      } else if (child.type === 'bulletList' || child.type === 'orderedList' || child.type === 'taskList') {
        out.push(...listToElements(child, { ...ctx, listLevel: ctx.listLevel + 1 }, firstPb))
        firstPb = false
      } else {
        out.push(...toElements(child, ctx, firstPb))
        firstPb = false
      }
    }
  }
  return out
}

function tableToTable(node: PMNode, ctx: Ctx): Table {
  // CSS `table-layout: fixed` + full content width: distribute the content
  // width evenly across the first row's cells (Word's default autofit would
  // otherwise size columns by content, unlike the preview).
  const layout = ctx.layout
  const cols = node.content?.[0]?.content?.length ?? 1
  const pageW = layout.pageSize === 'Letter' ? 215.9 : 210
  const contentW =
    convertMillimetersToTwip(pageW) -
    convertMillimetersToTwip(layout.margins.left + layout.margins.right)
  const columnWidths = Array.from({ length: cols }, () => Math.floor(contentW / cols))
  const rows = (node.content ?? []).map((row) => {
    // A header row is one whose cells are `tableHeader` nodes (TipTap GFM).
    const isHeader = (row.content ?? []).some((c) => c.type === 'tableHeader')
    const cells = (row.content ?? []).map((cell) => {
      // #1253: `cell: true` — cell paragraphs zero out the doc-default 段后
      // (the preview's nested <p> has none), so Word row heights match.
      const paras = flattenChildren(
        cell,
        isHeader ? { ...ctx, th: true, cell: true } : { ...ctx, cell: true },
        false,
      )
      return new TableCell({
        children: paras.length ? paras : [new Paragraph({})],
        // CSS: `padding: 6px 9px` → 90 / 135 twips.
        margins: { top: 90, bottom: 90, left: 135, right: 135 },
        ...(isHeader
          ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: TH_BG } }
          : {}),
      })
    })
    return new TableRow({ children: cells, tableHeader: isHeader })
  })
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    layout: TableLayoutType.FIXED,
    columnWidths,
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: TABLE_BORDER },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: TABLE_BORDER },
      left: { style: BorderStyle.SINGLE, size: 4, color: TABLE_BORDER },
      right: { style: BorderStyle.SINGLE, size: 4, color: TABLE_BORDER },
      insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: TABLE_BORDER },
      insideVertical: { style: BorderStyle.SINGLE, size: 4, color: TABLE_BORDER },
    },
    rows,
  })
}

// ─── Image sizing ────────────────────────────────────────────────────────────
type NatSize = { w: number; h: number } | null

/** PNG IHDR: width/height are big-endian uint32 at offsets 16/20. */
export function readPngSize(bytes: Uint8Array): NatSize {
  if (bytes.length < 24) return null
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) return null
  // IHDR must be the first chunk: length 13 + 'IHDR'.
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return null
  const w = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]
  const h = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]
  return w > 0 && h > 0 ? { w, h } : null
}

/** JPEG SOF scan: walk markers until a frame header carries the dimensions. */
export function readJpegSize(bytes: Uint8Array): NatSize {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let pos = 2
  while (pos + 9 < bytes.length) {
    if (bytes[pos] !== 0xff) return null
    const marker = bytes[pos + 1]
    // SOF0–SOF15 except DHT/JPG/DAC carry the frame dimensions.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const h = (bytes[pos + 5] << 8) | bytes[pos + 6]
      const w = (bytes[pos + 7] << 8) | bytes[pos + 8]
      return w > 0 && h > 0 ? { w, h } : null
    }
    if (marker === 0xd8 || marker === 0x01 || marker === 0xd9) {
      pos += 2
      continue
    }
    const len = (bytes[pos + 2] << 8) | bytes[pos + 3]
    if (len < 2) return null
    pos += 2 + len
  }
  return null
}

/** GIF header: little-endian uint16 canvas size at offsets 6/8. */
export function readGifSize(bytes: Uint8Array): NatSize {
  if (bytes.length < 10) return null
  if (bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46) return null
  const w = bytes[6] | (bytes[7] << 8)
  const h = bytes[8] | (bytes[9] << 8)
  return w > 0 && h > 0 ? { w, h } : null
}

function imageSize(kind: string, bytes: Uint8Array): NatSize {
  if (kind === 'png') return readPngSize(bytes)
  if (kind === 'jpg' || kind === 'jpeg') return readJpegSize(bytes)
  if (kind === 'gif') return readGifSize(bytes)
  return null
}

/** SVG intrinsic size: width/height attributes (px), else the viewBox. */
export function svgIntrinsicSize(svg: string): NatSize {
  const open = /<svg\b[^>]*>/i.exec(svg)
  if (!open) return null
  const tag = open[0]
  const num = (v: string | undefined) => (v ? parseFloat(v) : NaN)
  const w = num(/\bwidth\s*=\s*"([\d.]+)(?:px)?"/i.exec(tag)?.[1])
  const h = num(/\bheight\s*=\s*"([\d.]+)(?:px)?"/i.exec(tag)?.[1])
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return { w, h }
  const vb = /viewBox\s*=\s*"\s*[\d.]+[ ,]+[\d.]+[ ,]+([\d.]+)[ ,]+([\d.]+)\s*"/i.exec(tag)
  if (vb) {
    const vw = parseFloat(vb[1])
    const vh = parseFloat(vb[2])
    if (vw > 0 && vh > 0) return { w: vw, h: vh }
  }
  return null
}

/** Decode an svg data URL (base64 or url-encoded) to its markup. */
function svgMarkupFromDataUrl(src: string): string {
  const comma = src.indexOf(',')
  const payload = comma >= 0 ? src.slice(comma + 1) : ''
  try {
    return /;base64$/i.test(src.slice(0, comma)) ? atob(payload) : decodeURIComponent(payload)
  } catch {
    return payload
  }
}

/**
 * Display size for a DOCX image: an explicit width (the resizable image's
 * `width` attribute) wins with an aspect-derived height; otherwise the
 * natural size capped to the A4 content width; legacy 480×320 as the last
 * resort when nothing is known.
 */
function fitImageSize(width: number | null, nat: NatSize): { width: number; height: number } {
  const MAX_W = 642 // A4 794px − 2 × 76px page padding
  if (width && width > 0) {
    return { width: Math.round(width), height: nat ? Math.round((width * nat.h) / nat.w) : Math.round(width * 2 / 3) }
  }
  if (nat) {
    const w = Math.min(nat.w, MAX_W)
    return { width: Math.round(w), height: Math.round((w * nat.h) / nat.w) }
  }
  return { width: 480, height: 320 }
}

/**
 * Translate an image node's block-level paragraph layout (alignment / spacing
 * / indent, #1234 / #2) into docx `Paragraph` options. pt → twips (×20);
 * `justify` maps to docx's `both`. Returns {} when the figure has no layout.
 */
function imageParagraphStyle(node: PMNode): Record<string, unknown> {
  const align = (node.attrs?.textAlign ?? null) as string | null
  const before = node.attrs?.spacingBefore ?? null
  const after = node.attrs?.spacingAfter ?? null
  const ml = node.attrs?.indentLeft ?? null
  const mr = node.attrs?.indentRight ?? null
  // Line-height multiplier (DOCX export only, #1240): the image has no
  // intrinsic line box, but the wrapping paragraph's leading is user-settable
  // in the Properties panel and must carry into the export as an AUTO line.
  const lh = node.attrs?.lineHeight ?? null
  const out: Record<string, unknown> = {}
  if (align) out.alignment = align === 'justify' ? 'both' : align
  const spacing: Record<string, unknown> = {}
  if (before != null) spacing.before = Math.round((before as number) * 20)
  if (after != null) spacing.after = Math.round((after as number) * 20)
  if (lh != null) {
    // Word-native multiple (#1244 round 3): w:line = 240·N, auto — mirrors a
    // paragraph's multiplier export so the image block leads the same as body
    // text at the same multiplier.
    spacing.line = Math.round((lh as number) * 240)
    spacing.lineRule = LineRuleType.AUTO
  }
  if (Object.keys(spacing).length) out.spacing = spacing
  if (ml != null || mr != null)
    out.indent = { left: Math.round(Number(ml ?? 0) * 20), right: Math.round(Number(mr ?? 0) * 20) }
  return out
}

function imageToParagraph(node: PMNode, pb: boolean, layout: ArticleLayout, svgFallbacks?: Map<string, string>): Paragraph {
  // The src is always a concrete URL (http(s) / data: / relative path); no
  // short-link resolution is needed. The headless editor may run without the
  // project store (Node style tests), in which case a missing src degrades to
  // the alt text below.
  const src: string = resolveFigureSrc(String(node.attrs?.src ?? ''))
  const alt: string = String(node.attrs?.alt ?? 'image')
  // Explicit width attribute wins; a freshly LOADED doc carries the size in the
  // markdown title slot ("w=480") — mirror renderHTML's fallback so exports
  // honour the stored size too.
  const width =
    typeof node.attrs?.width === 'number'
      ? (node.attrs.width as number)
      : (widthFromTitle(node.attrs?.title == null ? null : String(node.attrs.title)) ?? null)
  // Block-level paragraph layout (alignment / spacing / indent) the user set
  // in the Properties panel — applied to the wrapping image paragraph.
  const para = imageParagraphStyle(node)
  const finish = (run: ImageRun) =>
    new Paragraph(
      paragraphOpts(
        { listLevel: 0, indent: 0, layout },
        { children: [run], pageBreakBefore: pb, ...para },
      ),
    )
  try {
    // Native SVG drawing (→ Articler pipeline): Word 2016+ renders the
    // vector; older processors use the rasterised PNG fallback collected by
    // the prepass. Without a fallback we cannot emit a valid svg ImageRun —
    // degrade to the alt text.
    if (/^data:image\/svg\+xml/i.test(src)) {
      const png = svgFallbacks?.get(src)
      if (png) {
        const run = new ImageRun({
          type: 'svg',
          data: src,
          fallback: { type: 'png', data: png },
          transformation: fitImageSize(width, svgIntrinsicSize(svgMarkupFromDataUrl(src))),
        })
        return finish(run)
      }
    } else {
      const m = /^data:image\/(png|jpe?g|gif|bmp);base64,(.*)$/i.exec(src)
      if (m) {
        const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase()
        const data = base64ToBytes(m[2])
        const run = new ImageRun({
          type: ext as 'png' | 'jpg' | 'gif' | 'bmp',
          data,
          transformation: fitImageSize(width, imageSize(ext, data)),
        })
        return finish(run)
      }
    }
  } catch {
    /* fall through to alt text */
  }
  return new Paragraph(
    paragraphOpts(
      { listLevel: 0, indent: 0, layout },
      { children: [new TextRun(alt)], pageBreakBefore: pb, ...para },
    ),
  )
}

// ─── Header / footer template expansion ──────────────────────────────────────
function templateRuns(tpl: string, doc: ProjectDoc): TextRun[] {
  const date = new Date().toLocaleDateString()
  const title = doc.name ?? ''
  const expanded = tpl
    .replace(/\{\{\s*title\s*\}\}/gi, title)
    .replace(/\{\{\s*date\s*\}\}/gi, date)
  const parts = expanded.split(/\{\{\s*page\s*\}\}/gi)
  const runs: (TextRun | TextRun)[] = []
  parts.forEach((part, i) => {
    if (part) runs.push(new TextRun(part))
    if (i < parts.length - 1) runs.push(new TextRun({ children: [PageNumber.CURRENT] }))
  })
  if (runs.length === 0) runs.push(new TextRun(''))
  return runs
}

// ─── Top-level assembly ───────────────────────────────────────────────────────
/**
 * Rasterise an SVG string to a 3x PNG data URL, on a white background (Word
 * composites transparency over black otherwise). Self-contained on purpose:
 * importing lib/vectorExport here would drag jsPDF/svg2pdf into the headless
 * Node test bundle (scripts/test_articler_docx_style.mjs), which only needs
 * document.xml assembly. Browser-only — never called in Node (see prepass).
 */
async function rasterizeSvgForDocx(svg: string, scale = 3): Promise<string | null> {
  try {
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('svg image decode failed'))
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    })
    const w = img.naturalWidth || img.width || 600
    const h = img.naturalHeight || img.height || 400
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png')
  } catch {
    return null
  }
}

/**
 * "→ Articler" (see lib/articlerExport) embeds Graph/Sketch/Flow/Canvas
 * figures as base64 SVG data URLs. docx@9 emits those as NATIVE Word SVG
 * drawings, but ImageRun type "svg" requires a raster fallback for older
 * Word processors — rasterise each SVG to a 3x PNG in this prepass and hand
 * the pair to imageToParagraph via the returned map (svg data URL → png
 * data URL). The SVG itself stays in the document: vector-crisp in Word
 * 2016+, fallback pixels elsewhere. No-op (empty map) when the article has
 * no SVG images, or when canvas/Image is unavailable (Node test harness) —
 * a missing fallback degrades to the alt-text path in imageToParagraph.
 * Callers may inject extra fallbacks (tests) via `extra`.
 */
async function collectSvgFallbacks(
  json: PMNode,
  extra?: Map<string, string>,
): Promise<{ json: PMNode; fallbacks: Map<string, string> }> {
  const fallbacks = new Map<string, string>(extra ?? [])
  const hasSvg = (n: PMNode): boolean =>
    n.type === 'image' && /^data:image\/svg\+xml/i.test(String(n.attrs?.src ?? ''))
  if (!json.content || !json.content.some(hasSvg)) return { json, fallbacks }
  const walk = async (n: PMNode): Promise<void> => {
    for (const child of n.content ?? []) {
      if (child.type === 'image') {
        const src = String(child.attrs?.src ?? '')
        if (/^data:image\/svg\+xml/i.test(src) && !fallbacks.has(src)) {
          const comma = src.indexOf(',')
          const payload = comma >= 0 ? src.slice(comma + 1) : ''
          let svg = ''
          try {
            svg = /;base64$/i.test(src.slice(0, comma)) ? atob(payload) : decodeURIComponent(payload)
          } catch {
            svg = payload
          }
          if (svg) {
            const png = await rasterizeSvgForDocx(svg)
            // A null rasterisation (no canvas) just omits the fallback —
            // imageToParagraph then falls back to the alt text.
            if (png) fallbacks.set(src, png)
          }
        }
      }
      await walk(child)
    }
  }
  await walk(json)
  return { json, fallbacks }
}

/**
 * Build a DOCX blob from an already-parsed ProseMirror document (the shape
 * returned by TipTap `editor.getJSON()`). Kept separate from `buildDocxBlob`
 * so the *document generation* half can be unit-tested without a DOM / TipTap
 * view (see `_tmp_export_test`), while `buildDocxBlob` owns the markdown →
 * ProseMirror parse step.
 */
export async function pmToDocx(
  json: PMNode,
  doc: ProjectDoc,
  layout: ArticleLayout,
  extraSvgFallbacks?: Map<string, string>,
): Promise<Blob> {
  // 0. SVG figures (→ Articler pipeline): raster fallbacks for Word's native
  //    SVG drawing (the vector form itself stays in the document).
  const { json: prepared, fallbacks: svgFallbacks } = await collectSvgFallbacks(json, extraSvgFallbacks)
  // 1. Walk the ProseMirror document into DOCX elements.
  const top = prepared.content ?? []
  const elements: (Paragraph | Table)[] = []
  let pendingPageBreak = false
  for (const node of top) {
    if (node.type === 'horizontalRule') {
      if (layout.pageBreakOnHr) {
        pendingPageBreak = true
      } else {
        // Preview: a 2px dashed accent rule (`margin: 22px 0`). Word has no
        // <hr>, so draw it as an empty paragraph's bottom border.
        elements.push(
          new Paragraph({
            border: { bottom: { style: BorderStyle.DASHED, size: 12, color: ACCENT, space: 4 } },
            spacing: { before: 220, after: 220 },
            children: [],
          }),
        )
      }
      continue
    }
    elements.push(...toElements(node, { listLevel: 0, indent: 0, layout, svgFallbacks }, pendingPageBreak))
    pendingPageBreak = false
  }
  if (elements.length === 0) elements.push(new Paragraph({ children: [new TextRun('')] }))

  // 2. Page geometry → DOCX section. `Document` takes the numbering config
  //    object directly (INumberingOptions), not a `Numbering` instance.
  const mg = layout.margins
  const pageWidth = layout.pageSize === 'Letter' ? 215.9 : 210
  const pageHeight = layout.pageSize === 'Letter' ? 279.4 : 297
  const section: Record<string, unknown> = {
    properties: {
      page: {
        size: {
          width: convertMillimetersToTwip(pageWidth),
          height: convertMillimetersToTwip(pageHeight),
          orientation: 'portrait',
        },
        margin: {
          top: convertMillimetersToTwip(mg.top),
          right: convertMillimetersToTwip(mg.right),
          bottom: convertMillimetersToTwip(mg.bottom),
          left: convertMillimetersToTwip(mg.left),
        },
      },
    },
    children: elements,
  }
  if (layout.headerTpl && layout.headerTpl.trim()) {
    section.headers = {
      default: new Header({ children: [new Paragraph({ children: templateRuns(layout.headerTpl, doc) })] }),
    }
  }
  if (layout.footerTpl && layout.footerTpl.trim()) {
    section.footers = {
      default: new Footer({
        children: [new Paragraph({ alignment: AlignmentType.CENTER, children: templateRuns(layout.footerTpl, doc) })],
      }),
    }
  }
  // Multi-column pages (#1176): equal-width columns, 720-twip gutter (0.5 in
  // = 12.7mm) — the same gap the page preview and the PDF print CSS use.
  if ((layout.columns ?? 1) > 1) {
    ;(section.properties as Record<string, unknown>).column = {
      count: layout.columns,
      space: 720,
      equalWidth: true,
    }
  }

  const docxDoc = new Document({
    // Visual parity (#1174): the default run/paragraph carries the prose
    // typography; Heading1–6 mirror the CSS sizes and margins (Word's own
    // heading styles are blue — they must be overridden, not inherited).
    styles: {
      default: {
        document: {
          run: { color: TEXT_COLOR, size: BODY_SIZE, font: PROSE_FONT },
          paragraph: {
            spacing: {
              after: BODY_AFTER,
              // 1× body → Word "单倍行距" (auto 240): the export's line-rule
              // label strictly matches the preview's "1 ×" (#1244 follow-up)
              // instead of the old "最小值 11 磅" (atLeast).
              line: 240,
              lineRule: LineRuleType.AUTO,
            },
          },
        },
      },
      paragraphStyles: [1, 2, 3, 4, 5, 6].map((lvl) => ({
        id: `Heading${lvl}`,
        name: `Heading ${lvl}`,
        basedOn: 'Normal',
        next: 'Normal',
        quickFormat: true,
        run: {
          size: HEADING_HP[lvl].size,
          bold: true,
          // #1254: ALL headings are black in the preview (`color: #111`),
          // including Heading 6 — the old gray (MUTED_COLOR) had no preview
          // counterpart.
          color: TEXT_COLOR,
          font: PROSE_FONT,
        },
        paragraph: {
          spacing: {
            before: HEADING_HP[lvl].before,
            after: HEADING_HP[lvl].after,
            line: HEADING_HP[lvl].line, // single line spacing (240; "单倍行距")
            lineRule: LineRuleType.AUTO,
          },
          keepNext: true,
          keepLines: true,
        },
      })),
    },
    numbering: {
      config: [
        {
          reference: 'bullet-list',
          levels: [
            // CSS `ul/ol { padding-left: 1.8em }` = 27px = 405 twips per
            // nesting level. `hanging` ≈ 230 twips parks the marker just left of the text.
            { level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.START, style: { paragraph: { indent: { left: 405, hanging: 230 } } } },
            { level: 1, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.START, style: { paragraph: { indent: { left: 810, hanging: 230 } } } },
            { level: 2, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.START, style: { paragraph: { indent: { left: 1215, hanging: 230 } } } },
          ],
        },
        {
          reference: 'ordered-list',
          levels: [
            { level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.START, style: { paragraph: { indent: { left: 405, hanging: 230 } } } },
            { level: 1, format: LevelFormat.LOWER_LETTER, text: '%2.', alignment: AlignmentType.START, style: { paragraph: { indent: { left: 810, hanging: 230 } } } },
            { level: 2, format: LevelFormat.LOWER_ROMAN, text: '%3.', alignment: AlignmentType.START, style: { paragraph: { indent: { left: 1215, hanging: 230 } } } },
          ],
        },
      ],
    } as any,
    sections: [section as any],
  })
  return Packer.toBlob(docxDoc)
}

/**
 * Parse the article's markdown with the SAME schema the page editor uses
 * (headless TipTap), then hand the ProseMirror JSON to `pmToDocx`.
 *
 * The headless editor needs a real DOM (Chromium / Electron renderer, or a
 * jsdom-equivalent); in those environments `new Editor({ content })` also runs
 * the `tiptap-markdown` extension so the raw `mdText` is parsed as Markdown.
 */
export async function buildDocxBlob(doc: ProjectDoc, layout: ArticleLayout): Promise<Blob> {
  const mount = document.createElement('div')
  document.body.appendChild(mount)
  const editor = new Editor({
    element: mount,
    extensions: buildExtensions(''),
    content: doc.mdText ?? '',
  })
  const json = editor.getJSON() as unknown as PMNode
  editor.destroy()
  mount.remove()
  return pmToDocx(json, doc, layout)
}

/** Build the DOCX and trigger the platform save dialog / download. */
export async function exportArticleDocx(doc: ProjectDoc, layout: ArticleLayout): Promise<void> {
  const blob = await buildDocxBlob(doc, layout)
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const name = sanitizeFilename(doc.name || 'article')
  await saveBytes(
    `${name}.docx`,
    bytes,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  )
}
