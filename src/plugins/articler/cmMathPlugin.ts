/**
 * Custom KaTeX plugin for Obsidian-style *bare* math in the Articler source
 * editor (CodeMirror 6 live preview).
 *
 * Why a custom plugin instead of the one shipped by `codemirror-live-markdown`?
 * That library only recognises:
 *   - inline  : backtick-wrapped  `` `$...$` ``   (an `InlineCode` node)
 *   - block   : fenced           ```` ```math ````  code blocks
 * Obsidian / our product decision uses *bare* `$...$` (inline) and `$$...$$`
 * (block). The lezer `Math` extension is not exported by `@lezer/markdown` in
 * this version, so we detect the delimiters with a guarded regex and build the
 * decorations ourselves, applying the same selection-based reveal rule as
 * `cmInlineMarks.ts` (source only under a real selection — see
 * `isSelectedOrDragging` below).
 *
 * Pitfall #1 (documented): `codemirror-live-markdown`'s own `renderMath` reads
 * `window.katex`, so we mount the imported katex there. We also render via the
 * same katex instance directly.
 */
import katex from 'katex'
import {
  EditorState,
  StateField,
  Range,
  type Extension,
} from '@codemirror/state'
import {
  Decoration,
  ViewPlugin,
  WidgetType,
  EditorView,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { setMouseSelecting } from 'codemirror-live-markdown'

/**
 * Reveal rule (matches `cmInlineMarks.ts`): raw source shows when the selection
 * OVERLAPS the range — including a collapsed caret sitting inside or flush
 * against it (click into `$a^2$` and the `$…$` become editable). A caret
 * elsewhere keeps the formula rendered. There is deliberately NO "is dragging"
 * flag — a stuck flag would force the whole document to show source.
 */
function isTouched(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((r) => r.from <= to && r.to >= from)
}

// Mount katex globally so codemirror-live-markdown's renderMath (if used by
// other plugins) can find it.
if (typeof window !== 'undefined') {
  ;(window as unknown as { katex?: typeof katex }).katex = katex
}

// Inline: $...$ — guarded so currency like "$5 and $10" does not trigger, and
// so it never matches the inner of a $$...$$ block.
const INLINE_MATH_RE = /(?<![\w$])\$(?!\d)([^$\n]+?)(?<!\d)\$(?![\w$])/g
// Block: $$...$$ (may span multiple lines).
const BLOCK_MATH_RE = /\$\$([\s\S]+?)\$\$/g
const CODE_NODES = new Set(['InlineCode', 'FencedCode', 'CodeBlock'])

class MathWidget extends WidgetType {
  constructor(readonly tex: string, readonly display: boolean) {
    super()
  }
  eq(other: MathWidget) {
    return other.tex === this.tex && other.display === this.display
  }
  toDOM() {
    const el = document.createElement(this.display ? 'div' : 'span')
    el.className = this.display ? 'cm-math cm-math-block' : 'cm-math cm-math-inline'
    try {
      el.innerHTML = katex.renderToString(this.tex, {
        displayMode: this.display,
        throwOnError: false,
        errorColor: '#cc0000',
        strict: false,
      })
    } catch (e) {
      el.textContent = '[Math: ' + (e instanceof Error ? e.message : 'error') + ']'
      el.className += ' cm-math-error'
    }
    return el
  }
  ignoreEvent() {
    return false
  }
}

/** Ranges occupied by inline/fenced code — decorations are suppressed there.
 *  Shared with `cmInlineMarks.ts`. */
export function codeRangesOf(state: EditorState): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  syntaxTree(state).iterate({
    enter: (n) => {
      if (CODE_NODES.has(n.name)) ranges.push([n.from, n.to])
    },
  })
  return ranges
}

function inside(from: number, to: number, ranges: Array<[number, number]>) {
  return ranges.some(([a, b]) => from >= a && to <= b)
}

function buildInline(state: EditorState): DecorationSet {
  const decos: Range<Decoration>[] = []
  const code = codeRangesOf(state)
  const text = state.doc.toString()

  // Collect block ranges so inline matches inside $$...$$ are skipped.
  const blockRanges: Array<[number, number]> = []
  let bm: RegExpExecArray | null
  BLOCK_MATH_RE.lastIndex = 0
  while ((bm = BLOCK_MATH_RE.exec(text)) !== null) {
    blockRanges.push([bm.index, bm.index + bm[0].length])
  }
  const inBlock = (f: number, t: number) =>
    blockRanges.some(([a, b]) => f >= a && t <= b)

  let m: RegExpExecArray | null
  INLINE_MATH_RE.lastIndex = 0
  while ((m = INLINE_MATH_RE.exec(text)) !== null) {
    const from = m.index
    const to = from + m[0].length
    if (inside(from, to, code) || inBlock(from, to)) continue
    if (isTouched(state, from, to)) {
      decos.push(Decoration.mark({ class: 'cm-math-source' }).range(from, to))
    } else {
      decos.push(
        Decoration.replace({ widget: new MathWidget(m[1], false) }).range(from, to),
      )
    }
  }
  return Decoration.set(decos.sort((a, b) => a.from - b.from), true)
}

function buildBlock(state: EditorState): DecorationSet {
  const decos: Range<Decoration>[] = []
  const text = state.doc.toString()
  let m: RegExpExecArray | null
  BLOCK_MATH_RE.lastIndex = 0
  while ((m = BLOCK_MATH_RE.exec(text)) !== null) {
    const from = m.index
    const to = from + m[0].length
    if (isTouched(state, from, to)) {
      // Editing inside the block: show the raw $$...$$ source, line by line.
      for (let pos = from; pos <= to; ) {
        const line = state.doc.lineAt(pos)
        decos.push(Decoration.line({ class: 'cm-math-source-block' }).range(line.from))
        pos = line.to + 1
      }
    } else {
      decos.push(
        Decoration.replace({ widget: new MathWidget(m[1], true), block: true }).range(
          from,
          to,
        ),
      )
    }
  }
  return Decoration.set(decos.sort((a, b) => a.from - b.from), true)
}

/** Inline `$...$` live preview. */
export const cmInlineMathPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = buildInline(view.state)
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged) {
        this.decorations = buildInline(u.state)
      }
    }
  },
  { decorations: (v) => v.decorations },
)

/** Block `$$...$$` live preview. Block decorations MUST come from a StateField. */
export const cmBlockMathField = StateField.define<DecorationSet>({
  create: (state) => buildBlock(state),
  update: (value, tr) =>
    tr.docChanged ||
    tr.selection !== tr.startState.selection ||
    tr.effects.some((e) => e.is(setMouseSelecting))
      ? buildBlock(tr.state)
      : value,
  provide: (f) => EditorView.decorations.from(f),
})

/** Combined extension for bare Obsidian-style math. */
export const cmMathExtension: Extension = [cmInlineMathPlugin, cmBlockMathField]
