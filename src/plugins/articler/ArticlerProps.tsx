/**
 * Articler — cursor-aware typography readout for the Properties panel.
 *
 * ## Read-only by dialect, not by choice
 * The markdown dialect cannot express per-paragraph alignment, fonts, line
 * spacing or indents (there is no TextAlign / TextStyle extension — see
 * `extensions.ts`), so this panel REPORTS the effective typography that the
 * renderer and both exporters produce instead of offering controls. The
 * constant tables below mirror `articler.css` `.ctt-article-prose`; when you
 * change a size / spacing there, change it here too (same keep-in-sync
 * contract as the PROSE_CSS mirror in `export/printHtml.ts`).
 *
 * ## Mode-agnostic
 * Data comes from `ToolHost.inspect()` (see `toolHost.ts`): the TipTap host
 * walks the ProseMirror ancestor chain, the CodeMirror host reads the caret
 * line's syntax — this component never learns which mode is live. The shared
 * `useHostTick` subscription makes every caret move re-render the rows.
 */
import { useEffect, useRef } from 'react'
import { useT } from '../../i18n'
import {
  MARK_CMDS,
  type CursorBlock,
  type CursorInfo,
  type ToolHost,
} from './toolHost'
import type { ParaStyleAttrs, ParaStyleKey } from './nodes/paraStyle'
import { FONT_OPTIONS, LINE_OPTIONS } from './nodes/paraStyle'
import { useHostTick } from './ArticlerToolbar'

/** One Properties-panel line: a localised label and its effective value. */
export interface PropRow {
  label: string
  value: string
}

/** Block label i18n keys — reuse the toolbar's noun keys where they exist. */
const BLOCK_KEY: Record<CursorBlock, string> = {
  body: 'articler.blockBody',
  h1: 'articler.h1',
  h2: 'articler.h2',
  h3: 'articler.h3',
  h4: 'articler.h4',
  h5: 'articler.h5',
  h6: 'articler.h6',
  bulletList: 'articler.bulletList',
  orderedList: 'articler.orderedList',
  taskList: 'articler.taskList',
  blockquote: 'articler.quote',
  codeBlock: 'articler.codeBlock',
  table: 'articler.blockTable',
  callout: 'articler.blockCallout',
}

/** Mark label i18n keys, in `MARK_CMDS` order for a stable readout. */
const MARK_KEY: Record<(typeof MARK_CMDS)[number], string> = {
  bold: 'articler.bold',
  italic: 'articler.italic',
  underline: 'articler.underline',
  strike: 'articler.strike',
  code: 'articler.code',
  superscript: 'articler.superscript',
  subscript: 'articler.subscript',
  highlight: 'articler.highlight',
}

/**
 * Word font sizes in POINTS, matching the DOCX export exactly (half-points
 * ÷ 2 in `exportDocx.ts` HEADING_HP). The panel deliberately shows Word units
 * (1px = 0.75pt): 28px in the preview reads as "21" in Word, and showing the
 * export-side number is what the user checks against.
 */
const HEADING_PT: Record<'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6', number> = {
  h1: 21,
  h2: 17,
  h3: 14,
  h4: 12,
  h5: 10.5,
  h6: 10,
}

/**
 * Word line spacing as the CSS MULTIPLIER the dialect actually pins (unitless
 * line-height in `articler.css`: body / code / headings all SINGLE (1 ×)).
 * The editable rows (#1203) also speak multipliers, and `exportDocx` maps
 * multiplier → EXACT twips (sizePt × mult × 20), so one unit everywhere —
 * the old pt readouts (19.7/15.6/…) are gone with it.
 */
const LINE_MULT = {
  heading: '1 ×',
  code: '1 ×',
  body: '1 ×',
} as const

/**
 * Word paragraph spacing (before / after) in POINTS, matching the DOCX export
 * exactly (twips ÷ 20 in `exportDocx.ts` HEADING_HP). The CSS preview uses em
 * margins (1.1em/0.5em of the heading size); Word shows "段前/段后 …磅".
 * Headings: 462/210, 380/173, 313/143, 264/120, 231/105, 231/105 twips.
 * Numeric pairs — the read-only row formats them, `effectiveHeading` uses
 * them as the editable rows' dialect defaults (#1208).
 */
const HEADING_PARA_PT: Record<'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6', [number, number]> = {
  h1: [23.1, 10.5],
  h2: [19, 8.7],
  h3: [15.7, 7.2],
  h4: [13.2, 6],
  h5: [11.6, 5.3],
  h6: [11.6, 5.3],
}

const DASH = '—'
/**
 * The pinned Latin / CJK faces of the prose stack, mirroring `articler.css`
 * and the DOCX export. Only the face the exporter ACTUALLY pins is shown —
 * platform fallbacks (the face after the old "·") are noise for the user.
 */
const LATIN_UI = 'Segoe UI'
const CJK_UI = 'Microsoft YaHei'
const LATIN_MONO = 'Consolas'
const CJK_MONO = DASH

const headingLevel = (block: CursorBlock): number =>
  /^h[1-6]$/.test(block) ? Number(block[1]) : 0

/**
 * Pure row builder — exported so the headless regression can assert the
 * readout without mounting React.
 */
export function buildCursorRows(
  info: CursorInfo | null,
  t: (key: string) => string,
): PropRow[] {
  if (!info) return []
  const { block, depth, marks } = info
  const hLevel = headingLevel(block)
  const mono = block === 'codeBlock' || marks.includes('code')
  const inList =
    block === 'bulletList' || block === 'orderedList' || block === 'taskList'
  const nested = inList || block === 'blockquote' || block === 'callout'

  const fontSize =
    hLevel > 0
      ? HEADING_PT[`h${hLevel}` as 'h1']
      : block === 'codeBlock'
        ? 10
        : marks.includes('code')
          ? 9.5 // inline code 0.88em ≈ 9.5pt (docx INLINE_CODE_SIZE / 2)
          : 11
  const lineSpacing =
    hLevel > 0
      ? LINE_MULT.heading
      : block === 'codeBlock'
        ? LINE_MULT.code
        : LINE_MULT.body
  // Word paragraph spacing (before / after, pt). Body / list / callout
  // paragraphs inherit the doc default `after: 146` twips = 7.3pt; codeBlock
  // lines pin before/after to 0 (its padding rides on the border `space`);
  // blockquote first/last paragraphs carry the CSS 0.2em pad = 45tw = 2.3pt.
  const paraSpacing = hLevel > 0
    ? `${HEADING_PARA_PT[`h${hLevel}` as 'h1'][0]} / ${HEADING_PARA_PT[`h${hLevel}` as 'h1'][1]} pt`
    : block === 'blockquote'
      ? '2.3 / 2.3 pt'
      : block === 'codeBlock'
        ? '0 / 0 pt'
        : '0 / 7.3 pt'
  const indent =
    inList && depth > 0
      ? `16.9 pt × ${depth}` // 1.5em = 338 twips/level, as the DOCX numbering
      : (block === 'blockquote' || block === 'callout') && depth > 0
        ? `> × ${depth}`
        : '0 / 0'

  const rows: PropRow[] = [
    { label: t('articler.outlineLevel'), value: t(BLOCK_KEY[block]) },
    {
      label: t('articler.style'),
      value: marks.length > 0 ? marks.map((m) => t(MARK_KEY[m])).join(' · ') : DASH,
    },
    { label: t('articler.fontLatin'), value: mono ? LATIN_MONO : LATIN_UI },
    { label: t('articler.fontCjk'), value: mono ? CJK_MONO : CJK_UI },
    { label: t('articler.fontSize'), value: `${fontSize} pt` },
    { label: t('articler.alignment'), value: t('articler.alignDefault') },
    { label: t('articler.lineSpacing'), value: lineSpacing },
    { label: t('articler.paraSpacing'), value: paraSpacing },
    { label: t('articler.indentLR'), value: indent },
  ]
  if (info.linkHref) {
    rows.push({ label: t('articler.link'), value: info.linkHref })
  }
  return rows
}

/**
 * Pure row builder for the image-selection state — exported so the headless
 * regression can assert the readout without mounting React. Returns the
 * read-only rows (natural size / max width) that accompany the editable
 * width input the component renders for `image.width`.
 */
export function buildImageRows(
  image: NonNullable<CursorInfo['image']>,
  t: (key: string) => string,
): PropRow[] {
  const rows: PropRow[] = []
  if (image.natural) {
    rows.push({ label: t('articler.imageNatural'), value: `${image.natural} px` })
  }
  rows.push({ label: t('articler.imageMax'), value: `${Math.round(image.max)} px` })
  return rows
}

/** The two-column row look, shared with the document-info rows in Articler. */
export function PropsRowView({ label, value }: PropRow) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        gap: 8,
        fontSize: 12,
        lineHeight: '20px',
      }}
    >
      <span style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{label}</span>
      <span
        style={{
          color: 'var(--text-primary)',
          textAlign: 'right',
          overflowWrap: 'anywhere',
        }}
      >
        {value}
      </span>
    </div>
  )
}

/**
 * Wheel-step arithmetic for the image width input, exported for the headless
 * regression. Wheel up (deltaY < 0) increases by WHEEL_STEP_PX, wheel down
 * decreases. The live input text wins over the committed width (so rolling
 * right after typing a value keeps that value as the base); with no parseable
 * base the committed width, then the natural size, is used. Returns null when
 * the step would go non-positive — the caller skips instead of resetting.
 * The host still clamps the result to 48..page-width.
 */
export const WHEEL_STEP_PX = 10
export function wheelStepValue(
  raw: string,
  image: NonNullable<CursorInfo['image']>,
  deltaY: number,
): number | null {
  const cur = Number(raw.trim())
  const base =
    raw.trim() !== '' && Number.isFinite(cur)
      ? cur
      : (image.width ?? image.natural ?? 0)
  const next = Math.round(base) + (deltaY < 0 ? WHEEL_STEP_PX : -WHEEL_STEP_PX)
  return next <= 0 ? null : next
}

/**
 * The editable image-width row. Uncontrolled on purpose: the caret tick would
 * otherwise clobber in-flight typing. `key={shown}` remounts the input only
 * when the committed width actually changes (including a clamp correction),
 * which is how the input re-syncs after `setImageWidth` writes the attribute.
 * Empty / non-positive input resets to the natural size (`setImageWidth(null)`).
 * Hovering the input and rolling the wheel steps the width up/down (native
 * non-passive listener — React's onWheel is passive and cannot preventDefault,
 * so the page would scroll instead).
 */
function ImageWidthRow({
  image,
  host,
}: {
  image: NonNullable<CursorInfo['image']>
  host: ToolHost | null
}) {
  const t = useT()
  const inputRef = useRef<HTMLInputElement>(null)
  const shown = image.width ?? image.natural ?? 0
  const commit = (raw: string) => {
    const n = Number(raw.trim())
    if (!raw.trim() || !Number.isFinite(n) || n <= 0) host?.setImageWidth?.(null)
    else host?.setImageWidth?.(n)
  }
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const next = wheelStepValue(el.value, image, e.deltaY)
      if (next !== null) host?.setImageWidth?.(next)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [image, host])
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 8,
        fontSize: 12,
        lineHeight: '20px',
      }}
    >
      <span style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
        {t('articler.imageWidth')}
      </span>
      <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <input
          key={shown}
          ref={inputRef}
          type="text"
          inputMode="numeric"
          defaultValue={shown ? String(Math.round(shown)) : ''}
          placeholder={t('articler.imageWidthAuto')}
          title={t('articler.imageWidthHint')}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commit((e.target as HTMLInputElement).value)
              ;(e.target as HTMLInputElement).blur()
            } else if (e.key === 'Escape') {
              ;(e.target as HTMLInputElement).blur()
            }
            e.stopPropagation()
          }}
          style={{
            width: 64,
            textAlign: 'right',
            fontSize: 12,
            padding: '1px 4px',
            border: '1px solid var(--border-color, #ccc)',
            borderRadius: 4,
            background: 'var(--bg-primary, #fff)',
            color: 'var(--text-primary)',
          }}
        />
        <span style={{ color: 'var(--text-secondary)' }}>px</span>
      </span>
    </div>
  )
}

/**
 * The paragraph owning the caret — effective values for the editable rows.
 * `para` attributes win; the dialect defaults (the same numbers the read-only
 * path reports) fill everything null. Exported for the headless regression.
 */
export function effectivePara(para: NonNullable<CursorInfo['para']>) {
  return {
    font: para.font ?? LATIN_UI,
    fontSize: para.fontSize ?? 11,
    align: para.textAlign ?? '',
    lineHeight: para.lineHeight ?? 1,
    before: para.spacingBefore ?? 0,
    after: para.spacingAfter ?? 7.3,
    ml: para.indentLeft ?? 0,
    mr: para.indentRight ?? 0,
  }
}

/**
 * Same shape for headings (#1208): the dialect defaults are the HeadingN
 * metrics (size from `HEADING_PT`, single 1× line, style-level before/after),
 * everything the directive sets wins. Exported for the headless regression.
 * `font` is deliberately absent — the select reads the raw attr (null → the
 * body default face, mirrored from exportDocx PROSE_FONT), like the
 * paragraph row does.
 */
export function effectiveHeading(h: NonNullable<CursorInfo['heading']>) {
  const lvl = `h${Math.max(1, Math.min(6, h.level))}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
  const [before, after] = HEADING_PARA_PT[lvl]
  return {
    fontSize: h.fontSize ?? HEADING_PT[lvl],
    align: h.textAlign ?? '',
    lineHeight: h.lineHeight ?? 1,
    before: h.spacingBefore ?? before,
    after: h.spacingAfter ?? after,
    ml: h.indentLeft ?? 0,
    mr: h.indentRight ?? 0,
  }
}

const PARA_INPUT_STYLE: React.CSSProperties = {
  width: 58,
  textAlign: 'right',
  fontSize: 12,
  padding: '1px 4px',
  border: '1px solid var(--border-color, #ccc)',
  borderRadius: 4,
  background: 'var(--bg-primary, #fff)',
  color: 'var(--text-primary)',
}

const PARA_ROW_STYLE: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
  fontSize: 12,
  lineHeight: '20px',
}

/** Label half of an editable paragraph row (mirrors PropsRowView's label). */
function ParaLabel({ label }: { label: string }) {
  return (
    <span style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{label}</span>
  )
}

/**
 * One editable numeric paragraph row (font size / line spacing). Uncontrolled
 * input + `key` remount — same contract as ImageWidthRow (caret ticks must
 * not clobber in-flight typing; the remount re-syncs after the commit,
 * including clamp corrections). Hover + wheel steps the value (native
 * non-passive listener — React's onWheel is passive and cannot preventDefault).
 */
function ParaNumRow({
  label,
  value,
  unit,
  step,
  hint,
  commit,
}: {
  label: string
  value: number
  unit: string
  step: number
  hint?: string
  commit: (v: number | null) => void
}) {
  const t = useT()
  const inputRef = useRef<HTMLInputElement>(null)
  const shown = String(Math.round(value * 100) / 100)
  const commitRaw = (raw: string) => {
    const n = Number(raw.trim())
    commit(raw.trim() && Number.isFinite(n) ? n : null)
  }
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const cur = Number(el.value.trim())
      const base = el.value.trim() !== '' && Number.isFinite(cur) ? cur : value
      const next = Math.round((base + (e.deltaY < 0 ? step : -step)) * 100) / 100
      commit(next)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, step, commit])
  return (
    <div style={PARA_ROW_STYLE}>
      <ParaLabel label={label} />
      <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <input
          key={shown}
          ref={inputRef}
          type="text"
          inputMode="decimal"
          defaultValue={shown}
          title={hint ?? t('articler.paraNumHint')}
          onBlur={(e) => commitRaw(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commitRaw((e.target as HTMLInputElement).value)
              ;(e.target as HTMLInputElement).blur()
            } else if (e.key === 'Escape') {
              ;(e.target as HTMLInputElement).blur()
            }
            e.stopPropagation()
          }}
          style={PARA_INPUT_STYLE}
        />
        <span style={{ color: 'var(--text-secondary)' }}>{unit}</span>
      </span>
    </div>
  )
}

/**
 * Editable dual-number row (spacing before/after, indents L/R) — two
 * uncontrolled inputs on one line, each with its own wheel stepping.
 */
function ParaDualRow({
  label,
  a,
  b,
  unit,
  onA,
  onB,
}: {
  label: string
  a: number
  b: number
  unit: string
  onA: (v: number | null) => void
  onB: (v: number | null) => void
}) {
  const t = useT()
  return (
    <div style={PARA_ROW_STYLE}>
      <ParaLabel label={label} />
      <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <DualInput value={a} title={t('articler.paraFirst')} onCommit={onA} />
        <span style={{ color: 'var(--text-secondary)' }}>/</span>
        <DualInput value={b} title={t('articler.paraSecond')} onCommit={onB} />
        <span style={{ color: 'var(--text-secondary)' }}>{unit}</span>
      </span>
    </div>
  )
}

function DualInput({
  value,
  title,
  onCommit,
}: {
  value: number
  title: string
  onCommit: (v: number | null) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const shown = String(Math.round(value * 100) / 100)
  const commitRaw = (raw: string) => {
    const n = Number(raw.trim())
    onCommit(raw.trim() && Number.isFinite(n) ? n : null)
  }
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const cur = Number(el.value.trim())
      const base = el.value.trim() !== '' && Number.isFinite(cur) ? cur : value
      const next = Math.round((base + (e.deltaY < 0 ? 1 : -1)) * 100) / 100
      onCommit(next)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, onCommit])
  return (
    <input
      key={shown}
      ref={inputRef}
      type="text"
      inputMode="decimal"
      defaultValue={shown}
      title={title}
      onBlur={(e) => commitRaw(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commitRaw((e.target as HTMLInputElement).value)
          ;(e.target as HTMLInputElement).blur()
        } else if (e.key === 'Escape') {
          ;(e.target as HTMLInputElement).blur()
        }
        e.stopPropagation()
      }}
      style={PARA_INPUT_STYLE}
    />
  )
}

/**
 * Dropdown candidates for the font row (Task #1206: the user asked for a
 * picker, not a free-text field). A stored font outside the closed list
 * (hand-edited markdown / older document) is prepended so the select still
 * shows the actual value. Exported for the headless regression.
 */
export function fontOptionsFor(cur: string): { value: string; label: string }[] {
  const opts = FONT_OPTIONS.map((f) => ({ ...f }))
  if (cur && !opts.some((f) => f.value === cur)) opts.unshift({ value: cur, label: cur })
  return opts
}

/** Line-spacing dropdown candidates — same keep-current-visible contract. */
export function lineOptionsFor(cur: number | null): { value: string; label: string }[] {
  const opts = LINE_OPTIONS.map((n) => ({ value: String(n), label: `${n} ×` }))
  if (cur != null && !opts.some((o) => o.value === String(cur)))
    opts.unshift({ value: String(cur), label: `${cur} ×` })
  return opts
}

// Concrete default body font — mirrors exportDocx `PROSE_FONT`
// ({ ascii/hAnsi: 'Segoe UI', eastAsia: 'Microsoft YaHei' }). Word's font
// picker shows ONLY the ASCII/Latin face for a selection (it does not
// concatenate the eastAsia face), so the empty / inherit slot here shows
// 'Segoe UI' — the exact string Word displays — instead of a bilingual
// "Segoe UI / 微软雅黑" that Word never shows (#1244 follow-up).
const BODY_DEFAULT_FONT = 'Segoe UI'

/**
 * One editable select row (font / line spacing). Word-style: the picker
 * lists CONCRETE values only (#1244 follow-up 3 — the user asked why a
 * separate "默认" entry exists at all; since the inherited default is
 * always one of the listed values, an inherit slot is redundant). The
 * readback `value` is the EFFECTIVE value (attribute or dialect default),
 * so the select always shows the truth; picking a value just pins it.
 */
function ParaSelectRow({
  label,
  value,
  options,
  commit,
}: {
  label: string
  value: string
  options: { value: string; label: string }[]
  commit: (v: string) => void
}) {
  return (
    <div style={PARA_ROW_STYLE}>
      <ParaLabel label={label} />
      <select
        value={value}
        onChange={(e) => commit(e.target.value)}
        style={{ ...PARA_INPUT_STYLE, width: 136, textAlign: 'left' }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  )
}

/** Editable alignment row — a compact select (left / center / right / justify). */
function ParaAlignRow({
  label,
  value,
  commit,
}: {
  label: string
  value: string
  commit: (v: string) => void
}) {
  const t = useT()
  return (
    <div style={PARA_ROW_STYLE}>
      <ParaLabel label={label} />
      <select
        value={value}
        onChange={(e) => commit(e.target.value)}
        style={{ ...PARA_INPUT_STYLE, width: 104, textAlign: 'left' }}
      >
        <option value="left">{t('articler.alignLeft')}</option>
        <option value="center">{t('articler.alignCenter')}</option>
        <option value="right">{t('articler.alignRight')}</option>
        <option value="justify">{t('articler.alignJustify')}</option>
      </select>
    </div>
  )
}

/** The cursor group: live typography rows driven by the active tool host. */
export function ArticlerCursorProps({ host }: { host: ToolHost | null }) {
  useHostTick(host)
  const t = useT()
  const info = host?.inspect?.() ?? null
  // Single setter for every paragraph-style key; reused across the image /
  // heading / paragraph branches below.
  const set = (key: ParaStyleKey) => (v: string | number | null) =>
    host?.setParagraphProp?.(key, v)
  // Image selection swaps the (meaningless) typography rows for image sizing
  // PLUS the figure's block-level paragraph properties (#1234 / #2).
  if (info?.image) {
    const para = info.para
    const align = para?.textAlign ?? 'left'
    const before = para?.spacingBefore ?? 0
    const after = para?.spacingAfter ?? 0
    const ml = para?.indentLeft ?? 0
    const mr = para?.indentRight ?? 0
    return (
      <>
        <ImageWidthRow image={info.image} host={host} />
        {buildImageRows(info.image, t).map((row) => (
          <PropsRowView key={row.label} label={row.label} value={row.value} />
        ))}
        <ParaAlignRow label={t('articler.alignment')} value={align} commit={set('textAlign')} />
        <ParaSelectRow
          label={t('articler.lineSpacing')}
          value={String(para?.lineHeight ?? 1)}
          options={lineOptionsFor(para?.lineHeight ?? 1)}
          commit={(v) => set('lineHeight')(Number(v))}
        />
        <ParaDualRow
          label={t('articler.paraSpacing')}
          a={before}
          b={after}
          unit="pt"
          onA={set('spacingBefore')}
          onB={set('spacingAfter')}
        />
        <ParaDualRow
          label={t('articler.indentLR')}
          a={ml}
          b={mr}
          unit="pt"
          onA={set('indentLeft')}
          onB={set('indentRight')}
        />
      </>
    )
  }
  // Caret inside a paragraph (incl. list items / quotes / callout / table
  // cells): outline + marks stay read-only, the six typography rows become
  // editable (see nodes/paraStyle.ts for the `<!-- p {…} -->` persistence).
  // Caret inside a heading (#1208): outline + marks stay read-only, the SAME
  // six typography rows as a paragraph become editable — the dialect
  // defaults are the HeadingN metrics (`effectiveHeading`), and the
  // directive persists as `<!-- h {…} -->` (see nodes/paraStyle.ts).
  if (info?.heading) {
    const eff = effectiveHeading(info.heading)
    return (
      <>
        <PropsRowView
          label={t('articler.outlineLevel')}
          value={t(BLOCK_KEY[info.block])}
        />
        <PropsRowView
          label={t('articler.style')}
          value={
            info.marks.length > 0
              ? info.marks.map((m) => t(MARK_KEY[m])).join(' · ')
              : DASH
          }
        />
        <ParaSelectRow
          label={t('articler.font')}
          value={info.heading.font ?? BODY_DEFAULT_FONT}
          options={fontOptionsFor(info.heading.font ?? BODY_DEFAULT_FONT)}
          commit={set('font')}
        />
        <ParaNumRow
          label={t('articler.fontSize')}
          value={eff.fontSize}
          unit="pt"
          step={0.5}
          commit={set('fontSize')}
        />
        <ParaAlignRow
          label={t('articler.alignment')}
          value={eff.align || 'left'}
          commit={set('textAlign')}
        />
        <ParaSelectRow
          label={t('articler.lineSpacing')}
          value={String(info.heading.lineHeight ?? 1)}
          options={lineOptionsFor(info.heading.lineHeight ?? 1)}
          commit={(v) => set('lineHeight')(Number(v))}
        />
        <ParaDualRow
          label={t('articler.paraSpacing')}
          a={eff.before}
          b={eff.after}
          unit="pt"
          onA={set('spacingBefore')}
          onB={set('spacingAfter')}
        />
        <ParaDualRow
          label={t('articler.indentLR')}
          a={eff.ml}
          b={eff.mr}
          unit="pt"
          onA={set('indentLeft')}
          onB={set('indentRight')}
        />
        {info.linkHref ? (
          <PropsRowView label={t('articler.link')} value={info.linkHref} />
        ) : null}
      </>
    )
  }
  if (info?.para) {
    const eff = effectivePara(info.para)
    return (
      <>
        <PropsRowView
          label={t('articler.outlineLevel')}
          value={t(BLOCK_KEY[info.block])}
        />
        <PropsRowView
          label={t('articler.style')}
          value={
            info.marks.length > 0
              ? info.marks.map((m) => t(MARK_KEY[m])).join(' · ')
              : DASH
          }
        />
        <ParaSelectRow
          label={t('articler.font')}
          value={info.para.font ?? BODY_DEFAULT_FONT}
          options={fontOptionsFor(info.para.font ?? BODY_DEFAULT_FONT)}
          commit={set('font')}
        />
        <ParaNumRow
          label={t('articler.fontSize')}
          value={eff.fontSize}
          unit="pt"
          step={0.5}
          commit={set('fontSize')}
        />
        <ParaAlignRow
          label={t('articler.alignment')}
          value={eff.align || 'left'}
          commit={set('textAlign')}
        />
        <ParaSelectRow
          label={t('articler.lineSpacing')}
          value={String(info.para.lineHeight ?? 1)}
          options={lineOptionsFor(info.para.lineHeight ?? 1)}
          commit={(v) => set('lineHeight')(Number(v))}
        />
        <ParaDualRow
          label={t('articler.paraSpacing')}
          a={eff.before}
          b={eff.after}
          unit="pt"
          onA={set('spacingBefore')}
          onB={set('spacingAfter')}
        />
        <ParaDualRow
          label={t('articler.indentLR')}
          a={eff.ml}
          b={eff.mr}
          unit="pt"
          onA={set('indentLeft')}
          onB={set('indentRight')}
        />
        {info.linkHref ? (
          <PropsRowView label={t('articler.link')} value={info.linkHref} />
        ) : null}
      </>
    )
  }
  return (
    <>
      {buildCursorRows(info, t).map((row) => (
        <PropsRowView key={row.label} label={row.label} value={row.value} />
      ))}
    </>
  )
}
