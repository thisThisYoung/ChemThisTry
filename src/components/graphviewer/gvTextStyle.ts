import type { GvShape, GvCharStyle } from '../../types'

/** Rich-text format kinds for GraphViewer text shapes (mirrors Canvas B/I/U/²/₂). */
export type GvTextFormatKind = 'bold' | 'italic' | 'underline' | 'superscript' | 'subscript'

/** Super/subscript render scale — matches Canvas's `fontSize * 0.6` convention. */
export const SUPER_SUB_SCALE = 0.6

/** Default per-character style derived from a shape's (whole-object) fields.
 *  Used when a character has no explicit entry in `charStyles`, and when seeding
 *  `charStyles` for a legacy shape that only carried whole-object formatting.
 *  `deltaY` is read for backward compatibility with shapes saved before the
 *  per-character model existed. */
export function defaultCharStyle(sh: GvShape): GvCharStyle {
  const dy = sh.deltaY ?? 0
  return {
    fontWeight: sh.fontWeight ?? 'normal',
    fontStyle: sh.fontStyle ?? 'normal',
    underline: !!sh.underline,
    super: !!sh.super || dy < -1,
    sub: !!sh.sub || dy > 1,
  }
}

/** Return a per-character style array for a shape. If `charStyles` is already
 *  present and length-matched to the text, it is returned (as a shallow copy);
 *  otherwise it is built from `defaultCharStyle` so every character has an entry. */
export function ensureCharStyles(sh: GvShape): GvCharStyle[] {
  const text = sh.text ?? ''
  if (sh.charStyles && sh.charStyles.length === text.length) {
    return sh.charStyles.map((c) => ({ ...c }))
  }
  const base = defaultCharStyle(sh)
  return Array.from({ length: text.length }, () => ({ ...base }))
}

/** Style of character `i`, falling back to the shape's default when `charStyles`
 *  is absent or missing that index. */
export function resolveCharStyle(sh: GvShape, i: number): GvCharStyle {
  const styles = sh.charStyles
  if (styles && styles[i]) return styles[i]
  return defaultCharStyle(sh)
}

/** Whether two per-character styles are visually identical (for run merging). */
export function styleEq(a: GvCharStyle, b: GvCharStyle): boolean {
  return (
    (a.fontWeight ?? 'normal') === (b.fontWeight ?? 'normal') &&
    (a.fontStyle ?? 'normal') === (b.fontStyle ?? 'normal') &&
    !!a.underline === !!b.underline &&
    !!a.super === !!b.super &&
    !!a.sub === !!b.sub
  )
}

/** Toggle one format flag on a single character style. Super/subscript are
 *  mutually exclusive booleans — turning one on clears the other — and never
 *  touch the stored font size, so cancelling restores the original size. */
export function applyToggle(st: GvCharStyle, kind: GvTextFormatKind): GvCharStyle {
  switch (kind) {
    case 'bold':
      return { ...st, fontWeight: st.fontWeight === 'bold' || st.fontWeight === '700' ? 'normal' : 'bold' }
    case 'italic':
      return { ...st, fontStyle: st.fontStyle === 'italic' || st.fontStyle === 'oblique' ? 'normal' : 'italic' }
    case 'underline':
      return { ...st, underline: !st.underline }
    case 'superscript':
      return { ...st, super: !st.super, sub: false }
    case 'subscript':
      return { ...st, sub: !st.sub, super: false }
  }
}

/** Whether a single character style currently has a given format flag set. */
export function styleFlag(st: GvCharStyle, kind: GvTextFormatKind): boolean {
  switch (kind) {
    case 'bold':
      return st.fontWeight === 'bold' || st.fontWeight === '700'
    case 'italic':
      return st.fontStyle === 'italic' || st.fontStyle === 'oblique'
    case 'underline':
      return !!st.underline
    case 'superscript':
      return !!st.super
    case 'subscript':
      return !!st.sub
  }
}

/** Compute the longest common prefix length between two strings. */
function commonPrefixLen(a: string, b: string): number {
  const n = Math.min(a.length, b.length)
  let i = 0
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++
  return i
}

/** Compute the longest common suffix length, not overlapping `maxPrefix`. */
function commonSuffixLen(a: string, b: string, maxPrefix: number): number {
  const na = a.length
  const nb = b.length
  const n = Math.min(na - maxPrefix, nb - maxPrefix)
  let i = 0
  while (i < n && a.charCodeAt(na - 1 - i) === b.charCodeAt(nb - 1 - i)) i++
  return i
}

/** Re-align a per-character style array after the text changed from `oldText`
 *  to `newText`. Characters in the shared prefix/suffix keep their style; the
 *  inserted middle inherits the style of the character it was inserted before.
 *  This is what makes typing / pasting / deleting preserve formatting the way
 *  Canvas/Fabric's per-glyph styles do.
 *  `insertStyle`, when provided, is used as the style for newly inserted chars
 *  instead of inheriting — this is the active "pending typing style" (Canvas's
 *  _pendingTextStyle) so a format toggled at a collapsed caret applies to the
 *  characters the user types next. */
export function spliceCharStyles(
  oldStyles: GvCharStyle[],
  oldText: string,
  newText: string,
  insertStyle?: GvCharStyle,
): GvCharStyle[] {
  if (oldText === newText) return oldStyles
  const p = commonPrefixLen(oldText, newText)
  const s = commonSuffixLen(oldText, newText, p)
  const removed = oldText.length - p - s
  const added = newText.length - p - s
  // Inserted characters take `insertStyle` when provided (the active pending
  // typing style), otherwise inherit the style of the surrounding character —
  // mirroring Canvas/Fabric, where typing inside a styled run keeps that style.
  const inherit = insertStyle ?? oldStyles[p] ?? oldStyles[p - 1] ?? defaultCharStyleFromNothing()
  const mid: GvCharStyle[] = Array.from({ length: added }, () => ({ ...inherit }))
  return [...oldStyles.slice(0, p), ...mid, ...oldStyles.slice(p + removed)]
}

// Fallback used only when the splice point has no style entry at all.
function defaultCharStyleFromNothing(): GvCharStyle {
  return { fontWeight: 'normal', fontStyle: 'normal', underline: false }
}

/** Group a text + style array into consecutive runs of equal style, so the
 *  renderer can emit one `<tspan>` per run. */
export function textRuns(text: string, styles: GvCharStyle[]): Array<{ chars: string; style: GvCharStyle }> {
  const runs: Array<{ chars: string; style: GvCharStyle }> = []
  for (let i = 0; i < text.length; i++) {
    const st = styles[i] ?? defaultCharStyleFromNothing()
    const last = runs[runs.length - 1]
    if (last && styleEq(last.style, st)) {
      last.chars += text[i]
    } else {
      runs.push({ chars: text[i], style: st })
    }
  }
  return runs
}

/** Font size to render a run at, given the shape's base font size. Super/subscript
 *  shrink to SUPER_SUB_SCALE of the base — and crucially this is computed from the
 *  original base, so cancelling a super/sub restores the full size and repeated
 *  toggles never shrink progressively. */
export function renderFontSize(base: number, st: GvCharStyle): number {
  return st.super || st.sub ? base * SUPER_SUB_SCALE : base
}

/** SVG baseline shift (px) for a run — matches Canvas/Fabric's exact superscript
 *  (-0.35 × base) and subscript (+0.11 × base) vertical deltas, so the two viewers
 *  render identical offsets. `base` is the shape's original (un-scaled) font size. */
export function renderBaselineShift(st: GvCharStyle, base: number): string {
  if (st.super) return `${-0.35 * base}px`
  if (st.sub) return `${0.11 * base}px`
  return 'baseline'
}

/** Whether every character in `[start, end)` of a shape has a given format flag.
 *  Used to drive the property-panel highlight for the current selection/caret. */
export function rangeHasStyle(sh: GvShape, start: number, end: number, kind: GvTextFormatKind): boolean {
  const styles = ensureCharStyles(sh)
  const lo = Math.max(0, start)
  const hi = Math.min(styles.length, end)
  if (lo >= hi) return false
  for (let i = lo; i < hi; i++) {
    if (!styleFlag(styles[i], kind)) return false
  }
  return true
}

/** Given the live state, resolve the [start, end) range that a format toggle
 *  should apply to:
 *  - editing with a non-empty selection  → that selection
 *  - editing with a collapsed caret       → caret .. end (text after the cursor)
 *  - not editing (just the object selected) → the whole text (deliberate)
 *  Note: a blurred <input> still keeps its selectionStart/End, so we key off
 *  `editing` rather than `input.focused` — clicking a panel button must not make
 *  the toggle fall back to the whole label. */
export function resolveFormatRange(
  text: string,
  editing: boolean,
  input: { selectionStart: number | null; selectionEnd: number | null; focused: boolean } | null,
): { start: number; end: number } {
  if (editing && input) {
    const a = input.selectionStart ?? text.length
    const b = input.selectionEnd ?? text.length
    if (a !== b) return { start: Math.min(a, b), end: Math.max(a, b) }
    // Collapsed caret → format everything after it.
    return { start: a, end: text.length }
  }
  return { start: 0, end: text.length }
}
