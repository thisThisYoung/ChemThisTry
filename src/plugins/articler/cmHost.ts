/**
 * Articler — source-mode implementation of `ToolHost` (`toolHost.ts`).
 *
 * In source mode the document *is* the markdown text, so every toolbar command
 * is a text transform dispatched as a CodeMirror transaction. No hidden rich
 * editor, no re-serialisation: the bytes the user sees are the bytes that get
 * written to `doc.mdText`.
 *
 * ## Delimiter dialect (must match `nodes/marks.ts` and the page serialiser)
 *   bold        `**x**`      italic       `*x*`        strike     `~~x~~`
 *   code        `` `x` ``    superscript  `<sup>x</sup>`          subscript  `<sub>x</sub>`
 *   underline   `<u>x</u>`   highlight    `==x==`
 *   headings    `#`…`######` · lists `- ` / `1. ` / `- [ ] ` · quote `> `
 *   blocks      ` ``` ` fences, `$$…$$`, `> [!type]`, GFM tables, `[[wiki]]`
 *
 * The script marks are written as HTML rather than one-character spellings.
 * Subscript's `~x~` collides with GFM's `~~strike~~`, and pressing subscript on
 * a line that is nothing but `~1~` produced `~~~1~~~`, which markdown-it reads
 * as a **fence** — both the strike and the subscript mark were then lost.
 * Superscript's `^x^` reads as caret notation in prose and math (`E = mc^2`),
 * so both were unified on the HTML spelling. The plain forms are still
 * *accepted* on input (see `nodes/marks.ts`) so older documents keep working —
 * they light the button, and clicking the button upgrades them to HTML.
 *
 * ## Active-state detection is a heuristic, and deliberately so
 * There is no syntax tree to ask here (the lezer tree is available but mapping
 * it back to "is the caret inside a bold run" is more code than it is worth).
 * Instead each mark is detected by scanning the text **before the caret on its
 * own line** and counting delimiters for parity:
 *
 *   `**bo|`   → one `**` before the caret → bold ✓
 *   `*it|`    → zero `**`, one `*`        → italic ✓
 *   `**bo** *it|` → two `**`, one `*`      → italic ✓, bold ✗
 *
 * Known costs, both directions — this is decoration only, never correctness:
 *   false positive  `2 * 3 = 6|`        → italic    (a lone `*` is not a delimiter)
 *                   `a ^ b = c|`        → superscript (legacy `^` still detected)
 *                   inline code `` `a*b` `` → italic (delimiters inside code count)
 *                   `see <u> tags|`     → underline
 *   false negative  `***bold-italic***` with the caret in the middle
 *                   a bold run that started on a *previous* line
 * Fixing either direction means asking a real markdown parser where the caret
 * is, so the trade is deliberate: a button that occasionally lies about the
 * caret's context in prose, in exchange for not keeping a second parse of the
 * document in memory. The commands themselves are always correct — the same
 * button toggles straight back off.
 */
import { EditorView, Decoration, DecorationSet, WidgetType } from '@codemirror/view'
import { EditorState, RangeSetBuilder, StateField, type Extension } from '@codemirror/state'
import { undo, redo, undoDepth, redoDepth } from '@codemirror/commands'
import { isStyleDirectiveLine } from './nodes/paraStyle'
import {
  assertNever,
  MARK_CMDS,
  type CmdId,
  type CursorBlock,
  type CursorInfo,
  type HostDeps,
  type ToolHost,
} from './toolHost'

// ─── Subscriber plumbing ────────────────────────────────────────────────────
//
// The bar has to re-render whenever the caret or selection moves. CodeMirror
// extensions are fixed at construction time, so the listener is installed by
// `ArticlerSourceEditorCM` (which owns the view) and fans out to whichever
// hosts have registered against that view here. A WeakMap keyed by the view
// means a destroyed editor's registrations become unreachable on their own.
const HOT_LISTENERS = new WeakMap<EditorView, Set<() => void>>()

/** Called by the editor's own `updateListener` on every transaction. */
export function notifyCmHost(view: EditorView): void {
  const set = HOT_LISTENERS.get(view)
  if (!set || set.size === 0) return
  for (const cb of set) cb()
}

// ─── Hidden style directives (Task #1207) ───────────────────────────────────
//
// The page-mode paragraph/heading style directives (`<!-- p {…} -->` /
// `<!-- h {…} -->`, see `nodes/paraStyle.ts`) are persistence plumbing, not
// prose — in source mode they render as noise the user asked to hide. Each
// directive line is replaced by a block widget (collapsing the line
// entirely), EXCEPT the line the selection touches: there the raw text stays
// visible so it can be inspected and edited. The text itself is never
// removed — copy/select-all still carries it, and the page view keeps
// parsing it, so round-trip is untouched.

class DirectiveHiddenWidget extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    // Zero-size span: the block-replace decoration collapses the line, the
    // widget itself must not add any visible box.
    return document.createElement('span')
  }
}
const DIRECTIVE_HIDDEN_WIDGET = new DirectiveHiddenWidget()

/**
 * Pure decoration computation — exported for the headless regression. One
 * block-replace decoration per directive line the selection does NOT touch
 * (lines iterate in document order, so the builder's sorted contract holds).
 */
export function styleDirectiveDecorations(state: EditorState): DecorationSet {
  const sel = state.selection.main
  const builder = new RangeSetBuilder<Decoration>()
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n)
    if (!isStyleDirectiveLine(line.text)) continue
    if (sel.from <= line.to && sel.to >= line.from) continue
    builder.add(
      line.from,
      line.to,
      Decoration.replace({ widget: DIRECTIVE_HIDDEN_WIDGET, block: true }),
    )
  }
  return builder.finish()
}

/**
 * Source-mode extension: hide the `<!-- p/h {…} -->` directive lines.
 * Implemented as a STATE FIELD, not a ViewPlugin — CodeMirror refuses block
 * replace decorations from plugins ("Block decorations may not be specified
 * via plugins"); state fields are the sanctioned source. Recomputed only when
 * the document or the selection actually changes.
 */
export function hideStyleDirectives(): Extension {
  return StateField.define<DecorationSet>({
    create: (state) => styleDirectiveDecorations(state),
    update(deco, tr) {
      if (tr.docChanged || tr.selection) return styleDirectiveDecorations(tr.state)
      return deco
    },
    provide: (field) => EditorView.decorations.from(field),
  })
}

// ─── Inline marks ───────────────────────────────────────────────────────────
// The delimiter pairs live directly in the `handlers` table at the bottom of
// this file, next to the command that uses them, so the two can never drift.

const HEADING: Partial<Record<CmdId, number>> = {
  h1: 1,
  h2: 2,
  h3: 3,
  h4: 4,
  h5: 5,
  h6: 6,
}

/** Leading run of spaces/tabs. */
function indentOf(text: string): string {
  return /^[ \t]*/.exec(text)?.[0] ?? ''
}

/** One list marker body — `- `, `* `, `+ `, `- [x] `, `1. `, `1) ` — no indent. */
const LIST_MARKER = /[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d+[.)][ \t]+/

/**
 * One line-level family: how to strip it, how to spell its target state, and
 * how to tell whether a line is *already* in that state.
 *
 * `strip` and `matches` must be written against the same grammar. When they
 * drift, a click can neither add nor remove: `hasAll` said "this line already
 * has `- `" (because `- [x] done` does start with `- `) while `strip` removed
 * the list marker *and* the checkbox, so clicking "bullet list" on a task item
 * silently turned it into a bare paragraph.
 */
interface PrefixRule {
  /** Removes every leading marker of this family — repeated, so `> > x` flattens. */
  strip: RegExp
  /** Canonical spelling of the target state. */
  prefix: string
  /** `body` is the line's text with its indent removed. */
  matches: (body: string) => boolean
}

const BULLET: PrefixRule = {
  strip: new RegExp(`^([ \\t]*)(?:${LIST_MARKER.source})+`),
  prefix: '- ',
  // Negative lookahead: a task item is *not* already a plain bullet.
  matches: (b) => /^[-*+][ \t]+(?!\[[ xX]\])/.test(b),
}

const ORDERED: PrefixRule = {
  strip: new RegExp(`^([ \\t]*)(?:${LIST_MARKER.source})+`),
  prefix: '1. ',
  matches: (b) => /^\d+[.)][ \t]+/.test(b),
}

const TASK: PrefixRule = {
  strip: new RegExp(`^([ \\t]*)(?:${LIST_MARKER.source})+`),
  prefix: '- [ ] ',
  // Checked *and* unchecked both count as "already a task", so the second click
  // removes the task item instead of rewriting `[x]` back to `[ ]`.
  matches: (b) => /^[-*+][ \t]+\[[ xX]\][ \t]+/.test(b),
}

const QUOTE: PrefixRule = {
  strip: /^([ \t]*)(?:>[ \t]?)+/,
  prefix: '> ',
  matches: (b) => /^>[ \t]?/.test(b),
}

const headingRule = (level: number): PrefixRule => {
  const prefix = '#'.repeat(level) + ' '
  return { strip: /^([ \t]*)#{1,6}[ \t]+/, prefix, matches: (b) => b.startsWith(prefix) }
}

/**
 * Toggle a line-level prefix across every line the selection touches.
 *
 * The rule is "strip, then decide": every selected line first loses any marker
 * of the same family, then the target prefix is re-added unless *all* lines
 * already carried it. Doing it in that order means switching a heading from
 * `##` to `###` is one click instead of two, and switching a bullet list to an
 * ordered list never leaves a stray `- ` behind.
 */
function toggleLinePrefix(view: EditorView, rule: PrefixRule): void {
  const state = view.state
  const sel = state.selection.main
  const first = state.doc.lineAt(sel.from)
  const last = state.doc.lineAt(sel.to)

  const lines: { from: number; text: string }[] = []
  for (let n = first.number; n <= last.number; n++) {
    const line = state.doc.line(n)
    lines.push({ from: line.from, text: line.text })
  }

  /**
   * Is every line that can *carry* a marker already in the target state?
   *
   * Blank and indent-only lines are excluded, and that is load-bearing rather
   * than cosmetic: they skip the decoration below, so they can never satisfy
   * `matches`, so counting them here made `hasAll` permanently false for any
   * selection containing a blank line — `- a\n\n- b` selected whole and
   * re-clicked did *nothing* while the button sat there lit. A lit button has to
   * turn the mark off.
   */
  const carriers = lines.filter((l) => l.text.trim() !== '')
  const hasAll =
    carriers.length > 0 &&
    carriers.every((l) => rule.matches(l.text.slice(indentOf(l.text).length)))

  const changes = lines
    .map((l) => {
      const stripped = l.text.replace(rule.strip, '$1')
      const indent = indentOf(stripped)
      const content = stripped.slice(indent.length)
      // A blank line inside a multi-line selection must not be decorated: the
      // paragraph break would become a stub list item / quote line. A blank
      // line *on its own* still gets the marker — that is how you start a list.
      if (!hasAll && content === '' && lines.length > 1) return null
      return {
        from: l.from,
        to: l.from + l.text.length,
        insert: hasAll ? indent + content : indent + rule.prefix + content,
      }
    })
    .filter((c): c is NonNullable<typeof c> => c !== null)

  if (!changes.length) return
  view.dispatch({ changes })
  view.focus()
}

/**
 * Set an ATX heading level. Because `toggleLinePrefix` strips first, clicking
 * H2 on an H1 line re-levels it in one click, and clicking the level a line
 * already has demotes it back to a paragraph.
 */
function setHeading(view: EditorView, level: number): void {
  toggleLinePrefix(view, headingRule(level))
}

/**
 * Detect the `o…c` wrapper that encloses the caret (or selection) at `[from,
 * to)` and return the absolute bounds of its two delimiters, so the caller can
 * peel the mark off.
 *
 * Mirrors `isActive`'s parity / pair logic so the button's lit state and its
 * toggle-off agree: pressing a mark that is already "on" removes it instead of
 * nesting a second pair. The open delimiter is the *last* maximal run of the
 * delimiter in `before` (the unclosed opener), and the close is the *first*
 * maximal run in `after` (the unclosed closer) — both verified by odd parity on
 * either side, so nested and adjacent same-delimiter spans don't false-match.
 *
 * Always operates within a single line: marks never span lines in this dialect,
 * so a wrapper enclosing the caret must be on the same line. Returns `null` when
 * the caret/selection is not inside a `o…c` wrapper of this spelling.
 */
function enclosingWrap(
  state: EditorState,
  from: number,
  to: number,
  o: string,
  c: string,
): { openFrom: number; openTo: number; closeFrom: number; closeTo: number } | null {
  const line = state.doc.lineAt(from)
  const before = state.sliceDoc(line.from, from)
  const after = state.sliceDoc(to, line.to)

  // Asymmetric pairs: <u></u>, <sup></sup>, <sub></sub>
  if (o !== c) {
    const openBefore = before.lastIndexOf(o)
    const closeBefore = before.lastIndexOf(c)
    const openAfter = after.indexOf(o)
    const closeAfter = after.indexOf(c)
    const openIsLastBefore = openBefore > closeBefore
    const closeIsFirstAfter = closeAfter >= 0 && (openAfter < 0 || closeAfter < openAfter)
    if (openIsLastBefore && closeIsFirstAfter) {
      return {
        openFrom: line.from + openBefore,
        openTo: line.from + openBefore + o.length,
        closeFrom: to + closeAfter,
        closeTo: to + closeAfter + c.length,
      }
    }
    return null
  }

  // Symmetric single-character runs: `*`, `~`, backtick, `^`, and the `~` alias.
  if (o.length === 1) {
    const strip = o === '*' ? '**' : o === '~' ? '~~' : undefined
    if (!(oddParityBefore(before, o, strip) && oddParityBefore(after, o, strip))) return null
    // Open = last maximal run of `o` in `before`; close = first maximal run in `after`.
    let lastRunStart = -1
    let lastRunLen = 0
    let i = 0
    while (i < before.length) {
      if (before[i] === o) {
        let j = i
        while (j < before.length && before[j] === o) j++
        lastRunStart = i
        lastRunLen = j - i
        i = j
      } else {
        i++
      }
    }
    let closeFromRel = -1
    let closeLen = 0
    let k = 0
    while (k < after.length && after[k] !== o) k++
    if (k < after.length) {
      closeFromRel = k
      while (k < after.length && after[k] === o) {
        closeLen++
        k++
      }
    }
    if (lastRunStart < 0 || closeFromRel < 0 || lastRunLen !== closeLen) return null
    return {
      openFrom: line.from + lastRunStart,
      openTo: line.from + lastRunStart + lastRunLen,
      closeFrom: to + closeFromRel,
      closeTo: to + closeFromRel + closeLen,
    }
  }

  // Fixed multi-character symmetric: `**`, `~~`, `==`
  if (!(oddParityBefore(before, o) && oddParityBefore(after, o))) return null
  const openFrom = line.from + before.lastIndexOf(o)
  const closeAfterIdx = after.indexOf(o)
  if (openFrom < line.from || closeAfterIdx < 0) return null
  return {
    openFrom,
    openTo: openFrom + o.length,
    closeFrom: to + closeAfterIdx,
    closeTo: to + closeAfterIdx + o.length,
  }
}

/**
 * Wrap / unwrap the selection in a symmetric or asymmetric delimiter pair.
 *
 * `aliases` lists *other* spellings that mean the same mark — the legacy plain
 * forms of the script marks (`^…^` for superscript, `~…~` for subscript). They
 * are needed for a contract reason, not a cosmetic one: `isActive` reports a
 * legacy run as "on", and a button that says "on" must turn the mark off when
 * clicked. Without the aliases, clicking it on `~1~` would *nest* a second
 * delimiter pair around the first.
 *
 * Wrapping goes through `wrapText`, so the two run-delimiter marks (`*`, `~`) can
 * rewrite a boundary character and inline code can pick its own fence length.
 * Both are no-ops for payloads that contain neither character.
 */
function toggleWrap(
  view: EditorView,
  open: string,
  close: string,
  aliases: [string, string][] = [],
): void {
  const state = view.state
  const sel = state.selection.main
  const { from, to } = sel

  // Canonical pair + legacy aliases, reused by the empty-caret toggle-off below
  // and the per-candidate loop further down.
  const candidates: [string, string, boolean][] = [
    [open, close, false],
    ...aliases.map((pair): [string, string, boolean] => [pair[0], pair[1], true]),
  ]

  // Empty caret: if it already sits inside a `open…close` wrapper of some
  // spelling, peel that wrapper off — the toggle-off half of "press again to
  // remove the mark". Otherwise write the pair and park the caret between them.
  if (from === to) {
    for (const [o, c] of candidates) {
      const w = enclosingWrap(state, from, to, o, c)
      if (w) {
        view.dispatch({
          changes: [
            { from: w.openFrom, to: w.openTo, insert: '' },
            { from: w.closeFrom, to: w.closeTo, insert: '' },
          ],
          selection: { anchor: w.openFrom },
        })
        view.focus()
        return
      }
    }
    view.dispatch({
      changes: { from, insert: open + close },
      selection: { anchor: from + open.length },
    })
    view.focus()
    return
  }

  const selected = state.sliceDoc(from, to)
  const charAt = (pos: number): string => state.sliceDoc(Math.max(0, pos), pos + 1)

  // ─── Inline code is its own case ──────────────────────────────────────────
  //
  // Every other mark has a fixed delimiter, so "is the selection already
  // wrapped?" is a string comparison. A code span's fence is a *function of the
  // payload* (see `wrapText`), so both detection and unwrapping have to compare
  // whole runs of backticks rather than one character. Handled separately and
  // exhaustively: falling through to the fixed-delimiter loop below would peel a
  // single backtick off a two-backtick fence and leave the span unbalanced.
  if (open === '`' && close === '`') {
    /** Length of the backtick run touching `pos` from the left. */
    const runBefore = (pos: number): number => {
      let n = 0
      while (pos - n - 1 >= 0 && charAt(pos - n - 1) === '`') n++
      return n
    }
    /** Length of the backtick run touching `pos` from the right. */
    const runAfter = (pos: number): number => {
      let n = 0
      while (charAt(pos + n) === '`') n++
      return n
    }

    // Already fenced from the outside → unwrap and keep the text selected.
    const lead = runBefore(from)
    const trail = runAfter(to)
    if (lead > 0 && lead === trail) {
      view.dispatch({
        changes: [
          { from: from - lead, to: from, insert: '' },
          // The payload stays where it is; only a pad `wrapText` added has to go.
          { from, to, insert: unpadCode(selected) },
          { from: to, to: to + trail, insert: '' },
        ],
      })
      view.focus()
      return
    }

    // The fences are the first / last characters *of* the selection.
    const openRun = /^`+/.exec(selected)?.[0].length ?? 0
    const closeRun = /`+$/.exec(selected)?.[0].length ?? 0
    if (openRun > 0 && openRun === closeRun && selected.length > openRun + closeRun) {
      const inner = selected.slice(openRun, selected.length - closeRun)
      view.dispatch({ changes: { from, to, insert: unpadCode(inner) } })
      view.focus()
      return
    }

    // A backtick immediately outside the selection means the new fence would
    // merge with a run that is already there, and deriving a *longer* fence then
    // makes the line start with three of them — a fence. That shape is not
    // something a longer fence can fix, so leave it to the plain wrap.
    const abutsExisting = charAt(from - 1) === '`' || charAt(to) === '`'
    const insert = abutsExisting ? open + selected + close : wrapText(selected, open, close)
    view.dispatch({ changes: { from, to, insert } })
    view.focus()
    return
  }

  /**
   * Would peeling `o`/`c` tear a *longer run* of the same character in half?
   *
   * Subscript's legacy alias is a single `~`, and `~~struck~~` begins and ends
   * with exactly that character. Peeling one `~` from each end converts the
   * strikethrough into a subscript and throws the strike mark away — and it does
   * so while the button was showing "off" (a strikethrough is not a subscript),
   * so the click *removed* something without adding anything.
   *
   * **Aliases only.** For a mark's own canonical pair, peeling is the intended
   * toggle and the longer run is not foreign: `***b***` selected whole and
   * italic-ed must keep collapsing to `**b**`. The alias exists solely to
   * recognise *another* mark's longer run that merely looks like our short
   * spelling, which is exactly where the short spelling is a false positive.
   * (Guarding the canonical pair too turned `***b***` selected-`b` into
   * `****b****` instead of the old `**b**` — a real regression I measured.)
   */
  const splitsRun = (insideAfterOpen: string, insideBeforeClose: string, o: string, c: string): boolean =>
    o === c && o.length === 1 && (insideAfterOpen === o || insideBeforeClose === o)

  for (const [o, c, isAlias] of candidates) {
    // Already wrapped from the outside → unwrap and keep the text selected.
    // (Selection is mapped through the change, so no explicit selection needed.)
    if (
      state.sliceDoc(Math.max(0, from - o.length), from) === o &&
      state.sliceDoc(to, Math.min(state.doc.length, to + c.length)) === c &&
      !(isAlias && splitsRun(charAt(from - o.length - 1), charAt(to + c.length), o, c))
    ) {
      view.dispatch({
        changes: [
          { from: from - o.length, to: from, insert: '' },
          { from, to, insert: unescapeDelimiterEdges(selected, o, c) },
          { from: to, to: to + c.length, insert: '' },
        ],
      })
      view.focus()
      return
    }

    // The delimiters are the first / last characters *of* the selection.
    if (
      selected.length > o.length + c.length &&
      selected.startsWith(o) &&
      selected.endsWith(c) &&
      !(isAlias && splitsRun(charAt(from + o.length), charAt(to - c.length - 1), o, c))
    ) {
      view.dispatch({
        changes: {
          from,
          to,
          insert: unescapeDelimiterEdges(selected.slice(o.length, selected.length - c.length), o, c),
        },
      })
      view.focus()
      return
    }
  }

  // Selection lies inside a wrapper but its delimiters aren't adjacent to the
  // selection edges (so the loop above didn't catch it): peel the whole wrapper
  // off and keep the inner text selected — the toggle-off for a partial or
  // whole-inner selection.
  for (const [o, c] of candidates) {
    const w = enclosingWrap(state, from, to, o, c)
    if (w) {
      const inner = state.sliceDoc(w.openTo, w.closeFrom)
      view.dispatch({
        changes: [
          { from: w.openFrom, to: w.openTo, insert: '' },
          { from: w.closeFrom, to: w.closeTo, insert: '' },
        ],
        selection: { anchor: w.openFrom, head: w.openFrom + inner.length },
      })
      view.focus()
      return
    }
  }

  view.dispatch({ changes: { from, to, insert: wrapText(selected, open, close) } })
  view.focus()
}

/**
 * Break a delimiter *run* that wrapping would otherwise create.
 *
 * `~` and `*` can both sit next to a longer run of their own kind, and the merge
 * is destructive in different ways:
 *
 *   • `~` — striking the text `~1~`, or striking the plain line `~5 分钟`,
 *     writes `~~~5 分钟~~~`, which markdown-it reads as a **fenced code block**.
 *     The strike is lost, and because a fence runs to the end of the document so
 *     is everything after it: the article's heading outline
 *     (`parseArticleHeadings` splits on `/^(```|~~~)/`) and the word count go
 *     with it. That is the same `~`-versus-`~~` collision that got subscript
 *     moved to `<sub>` — this is the other half of it, reached through the
 *     strike button instead.
 *   • `*` — bolding a lone `*` writes `*****`, which markdown-it reads as a
 *     **thematic break** (`<hr>`), and bolding `*a` writes `***a**`, which puts
 *     the strong mark on the wrong text. `**\***` and `**\*a**` render as a
 *     struck-through/bold literal asterisk, i.e. exactly what was asked for.
 *
 * Escaping is deliberately narrow: only a *boundary* character, and only for a
 * symmetric pair, since the interior of a run is not where the two runs merge.
 * `\~` / `\*` render as the same `~` / `*`.
 *
 * Page mode cannot hit the `~` half: its serialiser already writes a literal `~`
 * as `\~`. So escaping here is source mode catching up to page mode rather than a
 * new policy.
 */
const ESCAPABLE_RUN_START = new Set(['~', '*'])

function escapeDelimiterEdges(text: string, open: string, close: string): string {
  if (open !== close || !ESCAPABLE_RUN_START.has(open[0])) return text
  const ch = open[0]
  // Plain string surgery rather than a `RegExp` built from `'\\' + ch`: that
  // concatenation yields the *pattern* `\\*`, i.e. "zero or more backslashes"
  // rather than "a literal backslash then a literal asterisk", so an
  // unconditionally-matching regex silently rewrites every input it is given.
  const chars = [...text]
  if (chars.length === 0) return text
  if (chars[0] === ch) chars[0] = '\\' + ch
  if (chars[chars.length - 1] === ch) chars[chars.length - 1] = '\\' + ch
  return chars.join('')
}

/**
 * The exact inverse of `escapeDelimiterEdges`, applied when a wrapped span is
 * unwrapped again so that wrap-then-unwrap is lossless.
 *
 * Without it, `~a` → strike → `~~\~a~~` → strike again would leave `\~a`: the
 * same text, but with a stray escape the user never typed. Only a backslash that
 * is immediately followed by the delimiter character is removed, so text the
 * author escaped by hand is the only thing this can touch — and only when they
 * wrap exactly that span.
 */
function unescapeDelimiterEdges(text: string, open: string, close: string): string {
  if (open !== close || !ESCAPABLE_RUN_START.has(open[0])) return text
  const esc = '\\' + open[0]
  let out = text
  if (out.startsWith(esc)) out = out.slice(1)
  // Drop only the backslash — the delimiter character itself was in the
  // original text and has to survive.
  if (out.endsWith(esc)) out = out.slice(0, out.length - 2) + out.slice(out.length - 1)
  return out
}

/** Length of the longest run of `ch` in `text`; 0 when absent. */
function longestRun(text: string, ch: string): number {
  let best = 0
  let run = 0
  for (const c of text) {
    run = c === ch ? run + 1 : 0
    if (run > best) best = run
  }
  return best
}

/**
 * Compose the text a wrap inserts.
 *
 * Backticks are the one delimiter whose fence length has to be derived from the
 * payload, because a code span's fence must be **longer** than every backtick
 * run it contains — `\`a\`b\`` closes after `a` and leaks `b\``. And when the
 * payload itself starts or ends with a backtick the two runs merge, so the only
 * construction that keeps the fences equal and separate is CommonMark's
 * one-space pad: `` `` ` `` `` is a code span holding a lone backtick, while a
 * bare ` ``` ` is a fence that eats the rest of the document. The pad is applied
 * to both ends or neither, since the parser only strips it when both are present.
 *
 * Both branches are a no-op for a payload without backticks, which is the
 * common case: it short-circuits to exactly the old `open + text + close`.
 *
 * Known limit, and it is irreducible rather than merely unfixed: a payload that
 * is itself a run of two or more backticks needs a fence longer still, and that
 * fence begins the line, so the line starts with three of them. Markdown gives
 * no way to open a code span with three backticks mid-line without the first
 * three reading as a fence — the same is true of text the author types by hand.
 */
function wrapText(payload: string, open: string, close: string): string {
  if (open === '`' && close === '`') {
    const run = longestRun(payload, '`')
    if (run > 0) {
      const fence = '`'.repeat(run + 1)
      const pad = payload.startsWith('`') || payload.endsWith('`') ? ' ' : ''
      return fence + pad + payload + pad + fence
    }
  }
  return open + escapeDelimiterEdges(payload, open, close) + close
}

/** Undo `wrapText`'s one-space pad, using the same rule that put it there. */
function unpadCode(inner: string): string {
  if (
    inner.length > 2 &&
    inner.startsWith(' ') &&
    inner.endsWith(' ') &&
    (inner[1] === '`' || inner[inner.length - 2] === '`')
  ) {
    return inner.slice(1, inner.length - 1)
  }
  return inner
}

// ─── Block insertions ───────────────────────────────────────────────────────

/** Replace the selection with literal text and put the caret after it. */
function insertInline(view: EditorView, text: string): void {
  const sel = view.state.selection.main
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert: text },
    selection: { anchor: sel.from + text.length },
  })
  view.focus()
}

/**
 * Drop a multi-line block on its own paragraph. If the caret already sits on a
 * blank line the block replaces it; otherwise the block is pushed onto a new
 * paragraph below, because an ATX heading or a table glued to the end of a
 * sentence would not parse as a block at all.
 */
function insertBlock(view: EditorView, block: string): void {
  const state = view.state
  const sel = state.selection.main
  const line = state.doc.lineAt(sel.from)
  const body = block.replace(/\n+$/, '')

  if (line.text.trim() === '') {
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: body },
      selection: { anchor: line.from + body.length },
    })
  } else {
    const insert = '\n\n' + body + '\n'
    view.dispatch({
      changes: { from: sel.to, insert },
      selection: { anchor: sel.to + insert.length },
    })
  }
  view.focus()
}

const TABLE_SKELETON = '|  |  |  |\n| --- | --- | --- |\n|  |  |  |'

/**
 * A fence marker: three **or more** backticks/tildes opening a line. The whole
 * run is captured, not just three characters — CommonMark's closing fence must
 * use the opener's own character *and* be at least as long as it, so a
 * ```` ```` `-fence is only closed by ```` ```` ` or longer. Capturing a fixed
 * three made a four-backtick pair look *unterminated*, and the "close it" repair
 * then appended a three-backtick closer, which CommonMark does not accept.
 */
const FENCE_MARK = /^[ \t]*(`{3,}|~{3,})/
/** A *bare* fence line — no info string, so it can only ever close. */
const FENCE_BARE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/
/** How far up/down we are willing to scan to decide "is the caret inside a fence". */
const FENCE_LOOKBACK = 500

/**
 * The fence pair the caret sits in, or `null` when it sits in none.
 *
 * `close === -1` means the fence was **never closed** and runs to the end of the
 * document (only reported when the scan actually reached EOF — a window that
 * stopped early cannot tell "no closer" from "closer further down").
 *
 * Pairing is done by walking the marker lines in order and holding one "open"
 * slot, which is also what makes the character matter: a `~~~` line inside a
 * ``` fence is *content*, not a closer, so only a marker using the opener's own
 * character — and long enough — can close it. Skipping those checks is how
 * `~~~1~~~` inside a subscript used to be read as a fence.
 *
 * This, rather than "do the selection's first and last lines look like fences",
 * is what `toggleCodeBlock` has to ask: a collapsed caret parked inside
 * ```` ```\nc\n``` ```` is not on a fence line at all, so the old test said
 * "not fenced" and wrapped the block in a *second* pair of fences.
 */
function findFence(state: EditorState, pos: number): { open: number; close: number } | null {
  const line = state.doc.lineAt(pos)
  const from = Math.max(1, line.number - FENCE_LOOKBACK)
  const to = Math.min(state.doc.lines, line.number + FENCE_LOOKBACK)
  let open = -1
  let fenceCh = ''
  let openLen = 0

  for (let n = from; n <= to; n++) {
    const text = state.doc.line(n).text
    const mark = FENCE_MARK.exec(text)
    if (!mark) continue
    const ch = mark[1][0]
    const bare = FENCE_BARE.exec(text)

    if (open < 0) {
      // The first marker we meet is *below* the caret → nothing encloses it.
      if (n > line.number) return null
      open = n
      fenceCh = ch
      openLen = mark[1].length
      continue
    }
    // A closer needs the opener's own character and must be *at least* as long;
    // a longer opening fence also makes any shorter bare line plain content.
    if (ch !== fenceCh || !bare || bare[1].length < openLen) continue

    if (n >= line.number) {
      return pos >= state.doc.line(open).from && pos <= state.doc.line(n).to
        ? { open, close: n }
        : null
    }
    open = -1
  }

  return open >= 0 && to >= state.doc.lines ? { open, close: -1 } : null
}

/** Does the caret sit inside a fenced code block? Shares `findFence` so that the
 * button's on/off state and the command's behaviour can never disagree. */
function insideFence(state: EditorState, pos: number): boolean {
  return findFence(state, pos) !== null
}

/** Turn the selected lines into a fenced code block, or unwrap the enclosing one. */
function toggleCodeBlock(view: EditorView): void {
  const state = view.state
  const sel = state.selection.main

  const fence = findFence(state, sel.from)
  if (fence) {
    if (fence.close < 0) {
      // Unterminated fence: it eats the rest of the document, so the only
      // meaningful "off" is to close it — at the end, where it currently ends.
      // The opener's *whole* run is reused so the closer is never shorter than
      // it (CommonMark rejects a short closer, leaving the fence unterminated).
      const marker = FENCE_MARK.exec(state.doc.line(fence.open).text)?.[1] ?? '```'
      const tail = state.doc.length && state.sliceDoc(state.doc.length - 1) === '\n' ? '' : '\n'
      view.dispatch({ changes: { from: state.doc.length, insert: tail + marker } })
      view.focus()
      return
    }

    const openLine = state.doc.line(fence.open)
    const closeLine = state.doc.line(fence.close)
    // With a body, drop each fence line *together with its adjacent newline* so
    // the code survives as a paragraph of its own. An empty fence has nothing
    // between the lines, so those two ranges would overlap — one change instead.
    const changes =
      closeLine.from > openLine.to + 1
        ? [
            { from: openLine.from, to: openLine.to + 1, insert: '' },
            { from: closeLine.from - 1, to: closeLine.to, insert: '' },
          ]
        : [{ from: openLine.from, to: closeLine.to, insert: '' }]
    view.dispatch({ changes })
    view.focus()
    return
  }

  const first = state.doc.lineAt(sel.from)
  const last = state.doc.lineAt(sel.to)
  const body = state.sliceDoc(first.from, last.to)
  view.dispatch({
    changes: { from: first.from, to: last.to, insert: '```\n' + body + '\n```' },
  })
  view.focus()
}

// ─── Active-state helpers ───────────────────────────────────────────────────

/**
 * Odd number of `delim` occurrences before the caret → the caret sits inside
 * that delimiter's run. `strip` removes a longer delimiter that shares a prefix
 * with this one (`**` before `*`, `~~` before `~`) so the two never both look
 * active.
 */
function oddParityBefore(before: string, delim: string, strip?: string): boolean {
  const text = strip ? before.split(strip).join('') : before
  let count = 0
  let i = text.indexOf(delim)
  while (i >= 0) {
    count++
    i = text.indexOf(delim, i + delim.length)
  }
  return count % 2 === 1
}

/** `<u>x</u>` has an asymmetric pair, so parity is not the right test. */
function insidePair(before: string, open: string, close: string): boolean {
  return before.lastIndexOf(open) > before.lastIndexOf(close)
}

/** Existing link target on this line, used to prefill the link prompt. */
function linkHrefAt(state: EditorState, pos: number): string {
  const line = state.doc.lineAt(pos)
  const rel = pos - line.from
  const re = /\[[^\]]*\]\(([^)\s]*)\)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(line.text)) !== null) {
    if (rel >= m.index && rel <= m.index + m[0].length) return m[1]
  }
  return ''
}

// ─── The host ───────────────────────────────────────────────────────────────

export interface CmToolHost extends ToolHost {
  /** Unhook from the view's subscriber list. Call before `view.destroy()`. */
  dispose(): void
}

export function createCmHost(view: EditorView, deps: HostDeps): CmToolHost {
  const { ask, t, onPageBreak } = deps

  const listeners = new Set<() => void>()
  HOT_LISTENERS.set(view, listeners)

  /** Text of the caret's line, up to the caret. Drives every mark heuristic. */
  const beforeCaret = (): string => {
    const state = view.state
    const pos = state.selection.main.from
    return state.sliceDoc(state.doc.lineAt(pos).from, pos)
  }

  const lineText = (): string => {
    const state = view.state
    return state.doc.lineAt(state.selection.main.from).text
  }

  const isActive = (cmd: CmdId): boolean => {
    const before = beforeCaret()
    const line = lineText()
    switch (cmd) {
      case 'bold':
        // Word tri-state (#1244 round 3): a heading line is inherently bold,
        // so B lights up on heading text even without `**`; toggling inserts
        // `**`, which the preview renders as explicit NOT-bold inside the
        // heading (direct formatting beats the style, like Ctrl+B in Word).
        return oddParityBefore(before, '**') !== /^(#{1,6})[ \t]+/.test(line)
      case 'italic':
        return !oddParityBefore(before, '**') && oddParityBefore(before, '*', '**')
      case 'strike':
        return oddParityBefore(before, '~~')
      case 'subscript':
        // `<sub>` is what we now write; `~…~` is still read back from documents
        // written before the dialect change, so both have to light the button.
        return (
          insidePair(before, '<sub>', '</sub>') ||
          (!oddParityBefore(before, '~~') && oddParityBefore(before, '~', '~~'))
        )
      case 'superscript':
        // `<sup>` is what we now write; `^…^` is still read back from documents
        // written before the dialect change, so both have to light the button.
        return (
          insidePair(before, '<sup>', '</sup>') || oddParityBefore(before, '^')
        )
      case 'code':
        return oddParityBefore(before, '`')
      case 'underline':
        return insidePair(before, '<u>', '</u>')
      case 'highlight':
        return oddParityBefore(before, '==')
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6': {
        const level = /^(#{1,6})[ \t]+/.exec(line)?.[1].length ?? 0
        return level === HEADING[cmd]
      }
      case 'bulletList':
        return /^[ \t]*[-*+][ \t]+(?!\[[ xX]\])/.test(line)
      case 'orderedList':
        return /^[ \t]*\d+[.)][ \t]+/.test(line)
      case 'taskList':
        return /^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+/.test(line)
      case 'blockquote':
        return /^[ \t]*>[ \t]?(?![ \t]*\[!)/.test(line)
      case 'codeBlock':
        return insideFence(view.state, view.state.selection.main.from)
      case 'callout':
        return /^[ \t]*>[ \t]*\[!/.test(line)
      // No caret-level state worth reporting in source mode: these are either
      // history commands or insertions whose "on" state would need a real
      // syntax tree to answer honestly.
      case 'undo':
      case 'redo':
      case 'table':
      case 'link':
      case 'image':
      case 'math':
      case 'wikilink':
      case 'pageBreak':
        return false
      default:
        return assertNever(cmd)
    }
  }

  const can = (cmd: CmdId): boolean => {
    switch (cmd) {
      case 'undo':
        return undoDepth(view.state) > 0
      case 'redo':
        return redoDepth(view.state) > 0
      default:
        // Everything else is a text transform on an always-present document.
        return true
    }
  }

  /**
   * Properties-panel snapshot, source-mode edition: the caret's line syntax is
   * the truth here (same precedence the toolbar's `isActive` uses — fence,
   * callout, heading, quote, list). Nesting depth counts `>` markers and
   * estimates list indentation at 2 spaces per level.
   */
  const inspect = (): CursorInfo => {
    const line = lineText()
    let block: CursorBlock = 'body'
    let depth = 0
    if (insideFence(view.state, view.state.selection.main.from)) {
      block = 'codeBlock'
    } else if (/^[ \t]*>[ \t]*\[!/.test(line)) {
      block = 'callout'
      depth = (line.match(/>/g) ?? []).length
    } else {
      const heading = /^(#{1,6})[ \t]+/.exec(line)
      const quoteMarkers = /^[ \t]*(?:>[ \t]?)+/.exec(line)?.[0].match(/>/g)?.length ?? 0
      const list = /^([ \t]*)([-*+][ \t]+(?!\[[ xX]\])|\d+[.)][ \t]+|[-*+][ \t]+\[[ xX]\][ \t]+)/.exec(
        line,
      )
      if (heading) {
        block = `h${heading[1].length}` as CursorBlock
      } else if (quoteMarkers > 0) {
        block = 'blockquote'
        depth = quoteMarkers
      } else if (list) {
        block = /\[[ xX]\]/.test(list[2])
          ? 'taskList'
          : /^\d/.test(list[2])
            ? 'orderedList'
            : 'bulletList'
        depth = Math.floor(list[1].length / 2) + 1
      }
    }
    const marks = MARK_CMDS.filter((c) => isActive(c))
    return { block, depth, marks }
  }

  // ── Prompt-driven commands (same prompts as the page-mode host) ──────────
  const doLink = () => void insertLink(view, deps)
  const doMath = () => void insertMath(view, deps)

  const doImage = async () => {
    const src = await ask(t('articler.imagePrompt'), '', 'https://')
    if (!src || !src.trim()) return
    // Insert the image directly by URL (the src is a concrete http(s) / data:
    // URL from a view exporter; there is no separate image document type).
    insertInline(view, `![](${src})`)
  }

  const doWiki = async () => {
    const target = await ask(t('articler.wikilinkPrompt'), '')
    if (!target) return
    insertInline(view, `[[${target.trim()}]]`)
  }

  const doCallout = async () => {
    const type = await ask(t('articler.calloutPrompt'), 'note', 'note')
    if (type === null) return
    const kind = (type.trim() || 'note').toLowerCase()
    insertBlock(view, `> [!${kind}]\n> `)
  }

  /**
   * Command dispatch. Deliberately a `Record<CmdId, …>` rather than a `switch`:
   * a total record is exhaustive *by construction*, so adding a `CmdId` without
   * giving source mode a behaviour for it is a compile error here rather than a
   * silently dead button. (A `switch` cannot carry that guarantee in this
   * function, because the mark / heading / prefix tables below already
   * intercept part of the union and TypeScript therefore cannot narrow the
   * `default` branch to `never`.)
   */
  const handlers: Record<CmdId, () => void> = {
    // ── Inline marks: wrap / unwrap the selection ──────────────────────────
    bold: () => toggleWrap(view, '**', '**'),
    italic: () => toggleWrap(view, '*', '*'),
    underline: () => toggleWrap(view, '<u>', '</u>'),
    highlight: () => toggleWrap(view, '==', '=='),
    strike: () => toggleWrap(view, '~~', '~~'),
    code: () => toggleWrap(view, '`', '`'),
    superscript: () => toggleWrap(view, '<sup>', '</sup>', [['^', '^']]),
    subscript: () => toggleWrap(view, '<sub>', '</sub>', [['~', '~']]),

    // ── Headings: swap the ATX prefix on every touched line ────────────────
    h1: () => setHeading(view, 1),
    h2: () => setHeading(view, 2),
    h3: () => setHeading(view, 3),
    h4: () => setHeading(view, 4),
    h5: () => setHeading(view, 5),
    h6: () => setHeading(view, 6),

    // ── Lists / quote ─────────────────────────────────────────────────────
    bulletList: () => toggleLinePrefix(view, BULLET),
    orderedList: () => toggleLinePrefix(view, ORDERED),
    taskList: () => toggleLinePrefix(view, TASK),
    blockquote: () => toggleLinePrefix(view, QUOTE),
    codeBlock: () => toggleCodeBlock(view),

    // ── Insertions ────────────────────────────────────────────────────────
    table: () => insertBlock(view, TABLE_SKELETON),
    link: () => void doLink(),
    image: () => void doImage(),
    callout: () => void doCallout(),
    math: () => void doMath(),
    wikilink: () => void doWiki(),

    // ── History / host-routed ─────────────────────────────────────────────
    undo: () => {
      undo(view)
      view.focus()
    },
    redo: () => {
      redo(view)
      view.focus()
    },
    pageBreak: () => onPageBreak(),
  }

  return {
    subscribe(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    isActive,
    can,
    run: (cmd) => handlers[cmd](),
    inspect,
    dispose() {
      listeners.clear()
      HOT_LISTENERS.delete(view)
    },
  }
}

/**
 * Source-mode keyboard shortcuts (Cmd/Ctrl+Shift+digit, Mod-letter, Alt-=…).
 *
 * Mirrors the page-mode `ArticlerShortcuts` ProseMirror plugin (extensions.ts):
 * the *same* markdown text transforms the toolbar uses (`toggleWrap` /
 * `setHeading` / `toggleLinePrefix` / `toggleCodeBlock` / `insertBlock` /
 * `insertLink` / `insertMath`). The two views therefore share one dialect.
 *
 * It reads `event.code` — the physical key (`Digit1`…`Digit9`, `Backquote`,
 * `Equal`, `Period`, `KeyB`…) — rather than relying on a keymap string, because
 * CodeMirror's own keymap names are also derived from `event.key` and a
 * Shift+digit / Shift+symbol press yields the *shifted* character, so a
 * `Mod-Shift-1` binding would never match on most layouts. `event.isComposing`
 * is honoured so an active IME composition (CJK input) is never hijacked.
 *
 * Wired into the editor by `ArticlerSourceEditorCM` via
 * `EditorView.domEventHandlers({ keydown })` at `Prec.highest` (see that file).
 */
export function handleArticleShortcut(view: EditorView, event: KeyboardEvent, deps?: HostDeps): boolean {
  // Never steal a key while the user is mid-composition (IME / CJK).
  if (event.isComposing || event.keyCode === 229) return false
  const mod = event.metaKey || event.ctrlKey
  const alt = event.altKey
  if (!mod && !alt) return false
  const shift = event.shiftKey
  const code = event.code
  const key = event.key

  // Run a command; prevent the browser default (e.g. Ctrl+T new tab, Ctrl+D
  // bookmark) and swallow any structural refusal the way the toolbar does.
  const hit = (fn: () => void): boolean => {
    event.preventDefault()
    try {
      fn()
    } catch {
      /* command refused — ignore */
    }
    return true
  }

  // Heading H1–H6: Mod-Shift-Digit1…Digit6
  const digit = /^Digit([1-9])$/.exec(code)
  if (mod && shift && digit) {
    const n = Number(digit[1])
    if (n >= 1 && n <= 6) return hit(() => setHeading(view, n))
  }
  // Lists / quote: Mod-Shift-Digit7/8/9 → bullet / ordered / task
  if (mod && shift && code === 'Digit7') return hit(() => toggleLinePrefix(view, BULLET))
  if (mod && shift && code === 'Digit8') return hit(() => toggleLinePrefix(view, ORDERED))
  if (mod && shift && code === 'Digit9') return hit(() => toggleLinePrefix(view, TASK))
  // Inline marks (letters / backtick / equals)
  if (mod && !shift && code === 'KeyB') return hit(() => toggleWrap(view, '**', '**'))
  if (mod && !shift && code === 'KeyI') return hit(() => toggleWrap(view, '*', '*'))
  if (mod && !shift && code === 'KeyU') return hit(() => toggleWrap(view, '<u>', '</u>'))
  if (mod && !shift && code === 'KeyD') return hit(() => toggleWrap(view, '~~', '~~'))
  if (mod && !shift && (code === 'Backquote' || key === '`')) return hit(() => toggleWrap(view, '`', '`'))
  if (mod && shift && code === 'KeyH') return hit(() => toggleWrap(view, '==', '=='))
  // Superscript: Mod-Shift-=   Subscript: Mod-=
  if (mod && shift && (code === 'Equal' || key === '=')) {
    return hit(() => toggleWrap(view, '<sup>', '</sup>', [['^', '^']]))
  }
  if (mod && !shift && (code === 'Equal' || key === '=')) {
    return hit(() => toggleWrap(view, '<sub>', '</sub>', [['~', '~']]))
  }
  // Blockquote: Mod->  (Shift+. on most layouts)
  if (mod && (key === '>' || (code === 'Period' && shift))) {
    return hit(() => toggleLinePrefix(view, QUOTE))
  }
  // Code block: Mod-Shift-`
  if (mod && shift && (code === 'Backquote' || key === '`')) return hit(() => toggleCodeBlock(view))
  // Table: Mod-T
  if (mod && !shift && code === 'KeyT') return hit(() => insertBlock(view, TABLE_SKELETON))
  // Manual page break (the `---` token): Mod-Enter
  if (mod && code === 'Enter') return hit(() => deps?.onPageBreak())
  // Link: Mod-K (prompt-driven)
  if (mod && !shift && code === 'KeyK') {
    if (!deps) return false
    event.preventDefault()
    void insertLink(view, deps)
    return true
  }
  // Math block: Alt-=  (prompt-driven)
  if (alt && !mod && (code === 'Equal' || key === '=')) {
    if (!deps) return false
    event.preventDefault()
    void insertMath(view, deps)
    return true
  }
  return false
}

/** Prompt-driven link insert — shared by the toolbar (`doLink`) and Mod-K. */
async function insertLink(view: EditorView, deps: HostDeps): Promise<void> {
  const { ask, t } = deps
  const sel = view.state.selection.main
  const label = view.state.sliceDoc(sel.from, sel.to)
  const prev = linkHrefAt(view.state, sel.from)
  const url = await ask(t('articler.linkPrompt'), prev, 'https://')
  if (url === null) return
  const target = url.trim()
  if (!target) return
  insertInline(view, `[${label || target}](${target})`)
}

/** Prompt-driven math-block insert — shared by the toolbar (`doMath`) and Alt-=. */
async function insertMath(view: EditorView, deps: HostDeps): Promise<void> {
  const { ask, t } = deps
  const tex = await ask(t('articler.mathPrompt'), '', 'E = mc^2')
  if (tex === null) return
  insertBlock(view, `$$\n${tex.trim()}\n$$`)
}
