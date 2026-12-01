/**
 * Articler — source-mode (CodeMirror 6) live-styling for everything the
 * `codemirror-live-markdown` library does not cover, plus the pair semantics
 * the library gets wrong.
 *
 * This plugin runs INSTEAD of the library's `livePreviewPlugin`, which is not
 * mounted: the library shows an inline formatting mark only when the selection
 * touches *that mark's own range*, so with the caret in the middle of
 * `**bold**` neither delimiter shows, and parked next to one delimiter only
 * that one shows. The intent — "editing inside the run shows the source" — is
 * per-*run*, not per-mark. Owning the collapse here also frees the block
 * markers (`- `, `1. `, `> `, task checkboxes): they are document structure,
 * so they render page-style unless covered by a real selection.
 *
 * ## Reveal rule (user decision, applies to A/B/C)
 * Raw source shows when the selection OVERLAPS the construct — including a
 * collapsed caret sitting inside or flush against it (standard live-preview:
 * click into `**bold**` and its `**` become editable). A caret elsewhere keeps
 * the construct rendered. This is exactly the library's `shouldShowSource`
 * overlap test, minus the global "is dragging" flag (a stuck flag forced the
 * whole document to show source — the earlier regression). A real drag-select
 * already yields a non-collapsed selection, so it is covered by the same rule.
 * For INLINE constructs (A/B) the overlap test is per-construct. For BLOCK
 * markers (C: ListMark / QuoteMark / TaskMarker) the test is per-LINE — a
 * collapsed caret anywhere on the marker's line reveals that line's markers
 * (`- ` / `1. ` / `- [ ]` / `> `), because the marker token sits at the line
 * start and a caret in the line body would otherwise never overlap it. This is
 * the same block-level live preview the ATX heading `#` already uses
 * (Round-C contract: dimmed on the caret's line, hidden elsewhere).
 *
 * ## Part A — inline marks from `nodes/marks.ts`
 * `<u>…</u>`, `<sup>…</sup>`, `<sub>…</sub>` plus the read-only legacy plain
 * spellings `^…^` and `~…~` (subscript's `~` collides with GFM `~~strike~~`,
 * and a bare `~1~` on its own line became `~~~1~~~`, i.e. a fence).
 * Delimiters are hidden unless the selection covers the run. Hiding is a
 * plain `display:none` mark decoration — not `Decoration.replace` — because
 * two *replacement* decorations overlapping throws, and the library's
 * math/image plugins already produce replacements in ranges a hand-written
 * document could overlap. A `display:none` span is visually identical and
 * merges harmlessly with any other mark decoration; `atomicRanges` keeps the
 * caret from getting lost inside the invisible text.
 *
 * ## Part B — markdown emphasis pairs
 * StrongEmphasis / Emphasis / Strikethrough / InlineCode delimiters follow
 * the same selection rule: both ends visible while a real selection covers
 * the run (including its delimiters), both hidden otherwise. The content
 * between them keeps the library's `markdownStylePlugin` styling
 * (`cm-strong` / `cm-emphasis` / …), which stays mounted.
 *
 * ## Part C — line-level block markers
 * On lines the caret is NOT editing, block markers render page-style:
 * unordered `-` becomes a `•` bullet widget, ordered `1.`/`2)` becomes a real
 * number widget (`OrderedNumWidget`), the GFM task checkboxes (`TaskMarker`)
 * become real interactive checkboxes (click toggles `[ ]`↔`[x]` in the
 * document), every `Blockquote` line gets the page-mode left bar
 * (`cm-art-quote-line`), and pure format noise — the task item's own `-` and
 * the quote's `>` — hides outright. When the caret is on the marker's line
 * (or a selection covers it, e.g. a drag) the raw source shows so it stays
 * editable. The ATX heading `#` (HeaderMark) keeps the classic
 * live-preview rule: dimmed on the line being edited, hidden everywhere else.
 *
 * ## Part D — markdown escape backslashes (`\#`, `\>`, `\*`, …)
 * In "Word mode" (option B) typing `#`/`>`/… in the page view serialises to a
 * backslash-escaped `\#`/`\>` so the source round-trips literally. That backslash
 * is pure escape noise: hide it on lines the caret is NOT editing so the source
 * reads `#`/`>` (clean, matching the page view), and reveal it (tinted) when the
 * caret overlaps it so it stays editable/deletable.
 *
 * The scan uses the EXACT CommonMark `Escapable` punctuation set
 * (`!"#$%&'()*+,-./:;<=>?@[\]^_\`{|}~`) rather than the lezer `Escape` node:
 * inside `**` emphasis runs the node mis-locates its backslash — e.g.
 * `\*\*x\*\*` yields four nodes whose `from` is NOT the backslash (one starts on
 * a `*` and a CJK char), so trusting `node.from` would hide the wrong character
 * and the second real backslash would never be visited. The regex finds the
 * genuine backslash every time, never matches a literal `\a` (backslash + a
 * non-punctuation char), and we skip code spans/blocks where the backslash is
 * real source.
 */
import { type EditorState, Range } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { setMouseSelecting } from 'codemirror-live-markdown'
import { codeRangesOf } from './cmMathPlugin'

/** One recognised spelling: group 1 = opening delimiter, 2 = content, 3 = closing. */
interface Rule {
  re: RegExp
  /** Class put on the content; see the `.cm-art-*` rules in `cmTheme`. */
  cls: string
}

const RULES: Rule[] = [
  // HTML forms — exactly the tags `nodes/marks.ts` parses and re-emits.
  { re: /(<u>)([^<\n]*?)(<\/u>)/g, cls: 'cm-art-u' },
  { re: /(<sup>)([^<\n]*?)(<\/sup>)/g, cls: 'cm-art-sup' },
  { re: /(<sub>)([^<\n]*?)(<\/sub>)/g, cls: 'cm-art-sub' },
  // `==highlight==` — the canonical spelling `nodes/marks.ts` writes.
  { re: /(==)([^=\n]*?)(==)/g, cls: 'cm-art-hl' },
  // Plain forms. The lookarounds reject doubled / escaped delimiters, so GFM's
  // `~~struck~~` is never read as two subscripts and `~~~` fences stay fences.
  { re: /(?<![\^\\])(\^)([^\s^][^^\n]*?)(\^)(?!\^)/g, cls: 'cm-art-sup' },
  // Legacy subscript spelling — kept so pre-existing documents still render.
  { re: /(?<![~\\])(~)([^\s~][^~\n]*?)(~)(?!~)/g, cls: 'cm-art-sub' },
]

const DELIM = Decoration.mark({ class: 'cm-art-delim' })
/**
 * Hides a delimiter while the caret is elsewhere (Parts A + B). One shared
 * decoration + the `atomicRanges` facet below; `display:none` (see `cmTheme`)
 * can never collide with the math/image replacement widgets.
 */
const HIDDEN = Decoration.mark({ class: 'cm-art-delim-hidden' })
/** Block markers are structure: always visible, tinted (Part C). */
const LIST_MARK = Decoration.mark({ class: 'cm-art-listmark' })
const QUOTE_MARK = Decoration.mark({ class: 'cm-art-quotemark' })
const TASK_DONE = Decoration.mark({ class: 'cm-art-taskmark done' })
const TASK_OPEN = Decoration.mark({ class: 'cm-art-taskmark open' })
const QUOTE_TEXT = Decoration.mark({ class: 'cm-art-quote' })
/** Quote body line: the page-mode left bar, applied per line of the block. */
const QUOTE_LINE = Decoration.line({ class: 'cm-art-quote-line' })

/**
 * Page-mode look for block markers on lines the caret is NOT editing
 * (Part C): unordered `-` renders as a real bullet, `[ ]`/`[x]` as a real
 * checkbox — matching the paper's rendering. On the active line (or during a
 * drag selection) the raw source shows instead, so the glyphs stay editable.
 */
class BulletWidget extends WidgetType {
  eq() {
    return true
  }
  ignoreEvent() {
    return false
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-art-bullet'
    span.textContent = '•'
    return span
  }
}

/**
 * Ordered-list page-style glyph. An ordered marker (`1.` / `2)`) carries the
 * item's index, so — like a bullet — it renders as a real number while the
 * line is NOT being edited, and shows the raw `1. ` source (editable) only
 * when the caret is on that line. The literal `markText` is used because
 * markdown numbers are explicit (a `3.` really does display "3.").
 */
class OrderedNumWidget extends WidgetType {
  constructor(readonly text: string) {
    super()
  }
  eq(other: OrderedNumWidget) {
    return other.text === this.text
  }
  ignoreEvent() {
    return false
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-art-ordered'
    span.textContent = this.text
    return span
  }
}

class TaskBoxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super()
  }
  eq(other: TaskBoxWidget) {
    return other.checked === this.checked
  }
  // The checkbox is interactive: CodeMirror must not treat presses on it as
  // caret moves or text insertion targets.
  ignoreEvent(event: Event) {
    return event.type === 'mousedown' || event.type === 'mouseup' || event.type === 'click'
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('span')
    wrap.className = 'cm-art-taskbox' + (this.checked ? ' done' : '')
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = this.checked
    box.setAttribute('aria-label', 'toggle task')
    box.addEventListener('mousedown', (e) => e.preventDefault())
    box.addEventListener('click', (e) => {
      e.preventDefault()
      // Resolve the marker position at click time — the widget DOM may have
      // been reused by the eq() comparison after an earlier edit shifted the
      // document, so constructor-time offsets would be stale.
      const pos = view.posAtDOM(wrap)
      const line = view.state.doc.lineAt(pos)
      const m = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]/.exec(line.text)
      if (!m) return
      const from = line.from + m[1].length
      const to = from + 3
      view.dispatch({
        changes: { from, to, insert: m[2] === ' ' ? '[x]' : '[ ]' },
        selection: { anchor: from + 3 },
      })
      view.focus()
    })
    wrap.appendChild(box)
    return wrap
  }
}

/** Inline runs whose delimiters show or hide as a pair (Part B). */
const PAIR_PARENTS: Record<string, string> = {
  StrongEmphasis: 'EmphasisMark',
  Emphasis: 'EmphasisMark',
  Strikethrough: 'StrikethroughMark',
  InlineCode: 'CodeMark',
}

function build(state: EditorState): { decorations: DecorationSet; atomic: DecorationSet } {
  const decos: Range<Decoration>[] = []
  const hidden: Range<Decoration>[] = []
  const text = state.doc.toString()
  const code = codeRangesOf(state)
  const inCode = (from: number, to: number) =>
    code.some(([a, b]) => from >= a && to <= b)

  // Reveal rule: raw source shows when the selection OVERLAPS the construct —
  // including a collapsed caret sitting inside or flush against it (the
  // standard live-preview behaviour: click into `**bold**` and its `**`
  // become editable). A caret elsewhere in the document keeps the construct
  // rendered. `touches` is intentionally NOT gated on `!r.empty`: a collapsed
  // caret at position p is the range [p,p], which overlaps [from,to] exactly
  // when p lies within or at the edge of the construct. There is deliberately
  // NO global "is dragging" flag — a stuck flag would force the whole document
  // to show source (the earlier "clicking reveals everything" regression).
  const touches = (from: number, to: number) =>
    state.selection.ranges.some((r) => r.from <= to && r.to >= from)

  // The lines the caret/selection sits on — ATX `#` marks show there and hide
  // everywhere else (the Round-C contract, unchanged).
  const activeLines = new Set<number>()
  for (const r of state.selection.ranges) {
    const first = state.doc.lineAt(r.from).number
    const last = state.doc.lineAt(r.to).number
    for (let l = first; l <= last; l++) activeLines.add(l)
  }

  /** Hide one delimiter token; record it for the atomic facet. */
  const hideToken = (from: number, to: number) => {
    decos.push(HIDDEN.range(from, to))
    hidden.push(HIDDEN.range(from, to))
  }

  // ── Part A: HTML + legacy inline marks ──────────────────────────────────
  for (const rule of RULES) {
    rule.re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = rule.re.exec(text)) !== null) {
      const openFrom = m.index
      const innerFrom = openFrom + m[1].length
      const innerTo = innerFrom + m[2].length
      const closeTo = innerTo + m[3].length
      if (!m[2]) continue
      if (inCode(openFrom, closeTo)) continue
      decos.push(Decoration.mark({ class: rule.cls }).range(innerFrom, innerTo))
      if (touches(openFrom, closeTo)) {
        decos.push(DELIM.range(openFrom, innerFrom))
        decos.push(DELIM.range(innerTo, closeTo))
      } else {
        hideToken(openFrom, innerFrom)
        hideToken(innerTo, closeTo)
      }
    }
  }

  // ── Parts B + C: syntax-tree-driven styles ──────────────────────────────
  const quoteLines = new Set<number>()
  syntaxTree(state).iterate({
    enter: (node) => {
      const name = node.name

      // Part B — emphasis/code delimiters show or hide as a pair, whenever a
      // real selection covers the run (or while dragging).
      const markType = PAIR_PARENTS[name]
      if (markType) {
        if (touches(node.from, node.to)) return
        // No selection over the run: hide BOTH delimiter tokens.
        const marks = node.node.getChildren(markType)
        const first = marks[0]
        const last = marks[marks.length - 1]
        if (first && last) {
          hideToken(first.from, first.to)
          hideToken(last.from, last.to)
        }
        return
      }

      // Part C — block markers render page-style unless a real selection
      // covers them (or the user is dragging): unordered `-` becomes a bullet
      // glyph, task checkboxes become real checkboxes, and pure format noise
      // (the `-` of a task item, the `>` of a quote) hides outright. Mere
      // caret placement changes nothing — see the reveal rule above. Ordered
      // numbers are always kept as source: unlike `-`/`>` they carry the
      // item's index.
      if (name === 'ListMark') {
        const line = state.doc.lineAt(node.from)
        const markText = state.sliceDoc(node.from, node.to)
        const ordered = /^\d+[.)]$/.test(markText)
        const taskItem = /^\s*\[[ xX]\]/.test(state.sliceDoc(node.to, line.to))
        // Block markers reveal when the caret/selection is on the marker's
        // LINE (block-level live preview) — not only when it overlaps the
        // marker token at the line start, which a caret in the line body would
        // never touch. Matches the heading's line-based rule below.
        if (activeLines.has(line.number)) {
          decos.push(LIST_MARK.range(node.from, node.to))
        } else if (ordered) {
          // Ordered numbers carry the item index; render page-style as a real
          // number (non-editable) while the line is not being edited.
          const w = Decoration.replace({ widget: new OrderedNumWidget(markText) })
          decos.push(w.range(node.from, node.to))
          hidden.push(w.range(node.from, node.to))
        } else if (taskItem) {
          // `- [ ]` — the dash is noise once the checkbox renders; hide it.
          hideToken(node.from, node.to)
        } else {
          const w = Decoration.replace({ widget: new BulletWidget() })
          decos.push(w.range(node.from, node.to))
          hidden.push(w.range(node.from, node.to))
        }
        return
      }
      if (name === 'QuoteMark') {
        if (activeLines.has(state.doc.lineAt(node.from).number)) {
          decos.push(QUOTE_MARK.range(node.from, node.to))
        } else {
          // `> ` — the line bar (cm-art-quote-line) carries the quote look
          // already; the glyph itself is noise while the line is not edited.
          hideToken(node.from, node.to)
        }
        return
      }
      if (name === 'HeaderMark') {
        if (activeLines.has(state.doc.lineAt(node.from).number)) {
          decos.push(DELIM.range(node.from, node.to))
        } else {
          hideToken(node.from, node.to)
        }
        return
      }
      if (name === 'TaskMarker') {
        const checked = state.sliceDoc(node.from, node.to).includes('x')
        if (activeLines.has(state.doc.lineAt(node.from).number)) {
          decos.push((checked ? TASK_DONE : TASK_OPEN).range(node.from, node.to))
        } else {
          const w = Decoration.replace({ widget: new TaskBoxWidget(checked) })
          decos.push(w.range(node.from, node.to))
          hidden.push(w.range(node.from, node.to))
        }
        return
      }
      if (name === 'Blockquote') {
        // Muted italic body + the page-mode left bar on every line of the
        // block. Mark decorations on overlapping ranges just merge in the
        // same span; the line class is collected separately so a nested
        // blockquote never pushes the same line decoration twice.
        decos.push(QUOTE_TEXT.range(node.from, node.to))
        const firstLine = state.doc.lineAt(node.from).number
        const endLine = state.doc.lineAt(node.to)
        // node.to can sit exactly at the start of the line AFTER the quote —
        // that line is not part of the block.
        const lastLine =
          endLine.from === node.to && node.to > node.from ? endLine.number - 1 : endLine.number
        for (let l = firstLine; l <= lastLine; l++) quoteLines.add(l)
        return
      }
    },
  })
  for (const l of quoteLines) decos.push(QUOTE_LINE.range(state.doc.line(l).from))

  // ── Part D: markdown escape backslashes (`\#`, `\>`, `\*`, `1\.`, …) ──────
  // Backslash-escaped punctuation is pure escape noise: hide the backslash on
  // lines the caret is NOT editing so the source reads `#`/`>`/`*` (clean,
  // matching the page view), and reveal it (tinted) when the caret overlaps it
  // so it stays editable. See the header note for why we scan the CommonMark
  // `Escapable` set here instead of trusting the lezer `Escape` node.
  const ESCAPABLE = "!\"#$%&'()*+,-./:;<=>?@[]^_\\`{|}~"
  const escRe = new RegExp('\\\\([' + ESCAPABLE.replace(/[\\\\\]]/g, '\\$&') + '])', 'g')
  let em: RegExpExecArray | null
  while ((em = escRe.exec(text)) !== null) {
    const bsFrom = em.index
    const bsTo = em.index + 1
    if (inCode(bsFrom, bsTo)) continue
    if (touches(bsFrom, bsTo)) {
      decos.push(DELIM.range(bsFrom, bsTo))
    } else {
      hideToken(bsFrom, bsTo)
    }
  }

  // Decoration.set(_, true) trusts the caller about ordering, and the push
  // order above no longer matches document order (regex rules → tree walk →
  // quote line classes). Sort by position so both sets are well-formed.
  const byFrom = (a: Range<Decoration>, b: Range<Decoration>) => a.from - b.from
  decos.sort(byFrom)
  hidden.sort(byFrom)
  return { decorations: Decoration.set(decos, true), atomic: Decoration.set(hidden, true) }
}

export const cmInlineMarksPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    atomic: DecorationSet
    constructor(view: EditorView) {
      const b = build(view.state)
      this.decorations = b.decorations
      this.atomic = b.atomic
    }
    update(u: ViewUpdate) {
      // Caret moves and drag-state flips both change what must be visible.
      const dragChanged = u.transactions.some((tr) =>
        tr.effects.some((e) => e.is(setMouseSelecting)),
      )
      if (u.docChanged || u.viewportChanged || u.selectionSet || dragChanged) {
        const b = build(u.state)
        this.decorations = b.decorations
        this.atomic = b.atomic
      }
    }
  },
  {
    decorations: (v) => v.decorations,
  },
)

/**
 * The hidden delimiters are atomic: arrow keys (and clicks) step over them as
 * one unit, so the caret never disappears inside invisible text. `atomicRanges`
 * is a facet fed from the plugin instance (not a ViewPlugin spec key).
 */
export const cmInlineMarksAtomic = EditorView.atomicRanges.of((view) => {
  const inst = view.plugin(cmInlineMarksPlugin)
  return inst ? inst.atomic : Decoration.none
})
