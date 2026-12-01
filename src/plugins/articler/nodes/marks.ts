/**
 * Articler — the three inline marks StarterKit does not ship: underline,
 * superscript and subscript.
 *
 * ## Symptom these fix
 * `<u>下划线</u><sup>上标</sup><sub>下标</sub>` rendered as *literal text* in page
 * mode. Two independent defects were involved, and BOTH had to be fixed:
 *
 * 1. **Parsing.** `extensions.ts` configures the Markdown extension with
 *    `html: false` (deliberate: XSS-safe paste), which leaves markdown-it's
 *    `html_inline` rule disabled. A raw `<u>x</u>` therefore reached TipTap as
 *    the plain text `&lt;u&gt;x&lt;/u&gt;`. Fix: an **allow-listed** inline rule
 *    that understands only `u` / `sup` / `sub` — the tags become real marks
 *    without switching raw HTML on globally.
 *
 * 2. **Serialising.** With `html: false`, tiptap-markdown's fallback mark spec
 *    writes an *empty string* (plus `console.warn('… is only available in html
 *    mode')`), so any mark without an explicit `storage.markdown.serialize` is
 *    silently deleted on the next save. Fix: every mark here declares its own
 *    `open`/`close`, written as functions so we own the whitespace handling —
 *    see `mkDelimiters` for why the library's helper cannot be used.
 *
 * ## Markdown dialect
 * Deliberately aligned with the Source-mode CM6 editor, whose
 * `markdownLanguage` is `commonmark + GFM + Subscript + Superscript + Emoji`,
 * so the two modes stay interchangeable over the same `mdText`:
 *
 * | mark        | written as        | also accepted on input     |
 * | ----------- | ----------------- | -------------------------- |
 * | underline   | `<u>…</u>`        | —                          |
 * | superscript | `<sup>…</sup>`    | `^…^` (legacy)             |
 * | subscript   | `<sub>…</sub>`    | `~…~` (legacy)             |
 * | highlight   | `==…==`           | `<mark>…</mark>`           |
 *
 * Underline has no plain-Markdown spelling, so it stays HTML — and the two
 * script marks now join it. Subscript's obvious one-character spelling `~…~`
 * collides with GFM's `~~strike~~`, and pasting a lone `~…~` onto a line of its
 * own produced `~~~1~~~`, which markdown-it reads as a *fence*. Both marks were
 * then lost. Superscript's `^…^` has no such collision, but a bare `^` reads as
 * caret notation in prose and math (`E = mc^2`, `H^+`), so both script marks
 * were unified on the HTML spelling — one dialect, no exceptions. The legacy
 * plain spellings are still **read** (documents written before the dialect
 * change keep their marks, upgraded to the HTML form on the next save) but
 * never written.
 *
 * HTML and plain forms are accepted on *input* so a hand-written document
 * round-trips to the same marks whichever style its author used.
 */
import { Mark, mergeAttributes } from '@tiptap/core'

/**
 * Module augmentation is what makes `editor.chain().focus().toggleUnderline()`
 * type-check: TipTap collects `addCommands()` return types through the global
 * `Commands` interface. One block covers all six commands (the interface key is
 * arbitrary, only its shape matters).
 */
declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    articlerInlineMarks: {
      toggleUnderline: () => ReturnType
      unsetUnderline: () => ReturnType
      toggleSuperscript: () => ReturnType
      unsetSuperscript: () => ReturnType
      toggleSubscript: () => ReturnType
      unsetSubscript: () => ReturnType
      toggleHighlight: () => ReturnType
      unsetHighlight: () => ReturnType
    }
  }
}

/** How one mark is spelled in the Markdown dialect. */
interface MarkDialect {
  /** HTML tag this mark parses from and renders as. */
  tag: 'u' | 'sup' | 'sub' | 'mark'
  /** Delimiters written back out (the canonical spelling). */
  out: { open: string; close: string }
  /** Extra plain-text delimiters accepted on input, beyond the HTML tag. */
  literals: string[]
}

/** The slice of prosemirror-markdown's state that `mkDelimiters` touches. */
interface MarkdownState {
  out: string
}

const UNDERLINE: MarkDialect = {
  tag: 'u',
  out: { open: '<u>', close: '</u>' },
  literals: [],
}

const SUPERSCRIPT: MarkDialect = {
  tag: 'sup',
  out: { open: '<sup>', close: '</sup>' },
  /** Legacy input only — never written back out. See the dialect table above. */
  literals: ['^'],
}

const SUBSCRIPT: MarkDialect = {
  tag: 'sub',
  out: { open: '<sub>', close: '</sub>' },
  /** Legacy input only — never written back out. See the dialect table above. */
  literals: ['~'],
}

/** `==…==` is the spelling every markdown highlighter dialect has settled on. */
const HIGHLIGHT: MarkDialect = {
  tag: 'mark',
  out: { open: '==', close: '==' },
  // `==` is its own plain form, so both spellings share one literal entry —
  // the tag branch of `matchAt` covers `<mark>…</mark>` on its own.
  literals: ['=='],
}

/** A successful match at the current inline position. */
interface MarkMatch {
  /** Raw inner markdown, re-parsed inline (see `installInlineRule`). */
  inner: string
  /** Offset just past the closing delimiter. */
  end: number
}

/**
 * Try every accepted spelling at `start`; `null` when nothing matches.
 *
 * The literal forms follow CommonMark's flanking rule (no padding whitespace)
 * and reject doubled delimiters so `~~struck~~` is never mistaken for two
 * subscripts.
 */
function matchAt(
  src: string,
  start: number,
  dialect: MarkDialect,
): MarkMatch | null {
  const { tag, literals } = dialect
  const ch = src.charCodeAt(start)

  // ── HTML form: `<u>inner</u>`, `<sup>inner</sup>`, `<sub>inner</sub>` ──
  const open = `<${tag}>`
  if (ch === 0x3c /* < */ && src.startsWith(open, start)) {
    const close = `</${tag}>`
    const at = src.indexOf(close, start + open.length)
    // An unclosed `<u>` is not ours — leave it as text for markdown-it.
    if (at === -1) return null
    const inner = src.slice(start + open.length, at)
    if (!inner || inner.includes('\n')) return null
    return { inner, end: at + close.length }
  }

  // ── Plain form: `^inner^` / `~inner~` ──
  for (const delim of literals) {
    if (ch !== delim.charCodeAt(0)) continue
    const d = delim.length
    // Reject runs: `^^` / `~~` (so GFM `~~strike~~` is left to GFM).
    if (src.charCodeAt(start - 1) === ch) continue
    if (src.charCodeAt(start + d) === ch) continue
    const at = src.indexOf(delim, start + d)
    if (at === -1) continue
    const inner = src.slice(start + d, at)
    if (!inner || inner.includes('\n')) continue
    if (/^\s/.test(inner) || /\s$/.test(inner)) continue
    return { inner, end: at + d }
  }

  return null
}

/**
 * Register one markdown-it inline rule covering every accepted spelling.
 *
 * Runs before `link`, which every markdown-it preset registers and which sits
 * late enough that `escape`, backticks and emphasis have already had their turn.
 * `<`, `^`, `~` and `+` are all markdown-it "terminator" characters, so the
 * `text` rule stops on them and hands control here.
 *
 * The inner text is re-parsed as inline markdown — the same thing markdown-it's
 * own `link` rule does with a link label — so `<u>**bold**</u>` still works.
 */
function installInlineRule(md: any, ruleName: string, dialect: MarkDialect): void {
  const { tag } = dialect

  md.inline.ruler.before(
    'link',
    ruleName,
    (state: any, silent: boolean): boolean => {
      const src: string = state.src
      const match = matchAt(src, state.pos, dialect)
      if (!match) return false

      if (!silent) {
        state.push(`${tag}_open`, tag, 1)
        // Parse the inner markdown into a PRIVATE array and merge it after.
        // markdown-it indexes its delimiter bookkeeping against the array it is
        // handed, and re-entering it mid-stream with the *shared* outer array
        // produced off-by-N indices: `**^xy^**` rendered as
        // `<strong>xy</sup></strong>` (orphan close tag) and the superscript
        // mark disappeared on the next load. markdown-it's own `link` rule
        // parses a link label into a private array for the same reason.
        const inner: unknown[] = []
        state.md.inline.parse(match.inner, state.md, state.env, inner)
        for (const tok of inner) state.tokens.push(tok)
        // `state.push` grows `tokens_meta` alongside `tokens`; merging tokens in
        // by hand does not, so pad it to keep the two index-aligned across this
        // span. This is DEFENSIVE, not a bug fix: markdown-it's post-passes use
        // the loop variable only to index `tokens_meta` (never `state.tokens`)
        // and a merge never removes an entry, so a short array merely shortens
        // their `max`. `tokens.length === tokens_meta.length` is not a
        // markdown-it invariant either — `pushPending` already breaks it for
        // ordinary prose.
        //
        // What actually holds this design up is the line above: the merged
        // tokens carry no `tokens_meta` record, so the outer post-pass cannot
        // see the inner delimiter lists. That is safe only because
        // `md.inline.parse` has already run its post-processing rules to
        // completion, so inner emphasis is resolved before the merge. Do not
        // move this merge ahead of that point, and do not add a consumer that
        // indexes `state.tokens` with a post-pass loop variable.
        if (state.tokens_meta) {
          for (let i = 0; i < inner.length; i++) state.tokens_meta.push(null)
        }
        state.push(`${tag}_close`, tag, -1)
      }
      state.pos = match.end
      return true
    },
  )

  // The default renderer's `renderToken` would emit `<u>` / `</u>` on its own;
  // declaring the rules explicitly keeps the output independent of that
  // fallback and of the renderer patch tiptap-markdown applies.
  md.renderer.rules[`${tag}_open`] = () => `<${tag}>`
  md.renderer.rules[`${tag}_close`] = () => `</${tag}>`
}

/**
 * Delimiter emitter for one dialect, written as `open`/`close` **functions**.
 *
 * ## Why not `expelEnclosingWhitespace`
 * prosemirror-markdown supports that flag natively and correctly (its
 * `renderInline` pulls the whitespace out of the marked node first). The problem
 * is that tiptap-markdown forwards the flag *and* runs a second pass of its own
 * over the finished output — `markString` records offsets, then `render` calls
 * `trimInline` → markdown-it's `scanDelims` / `shiftDelim` to re-derive a
 * left-flanking delimiter position, ending in
 *
 *     if (to - from < delim.length + 1)
 *       text = text.slice(0, from) + text.slice(to + delim.length)   // deletes
 *
 * which is fatal for a one-character delimiter that cannot move. In `H^+^`
 * (proton notation) `scanDelims` reports `can_open === false` — the preceding
 * `H` is neither whitespace nor punctuation and the following `+` *is*
 * punctuation — so the opening `^` is shifted right and the clamp then deletes
 * the closing one: the document lost a character and the mark became
 * unparseable. Both mechanisms read the same mark spec, so the flag cannot be
 * turned on for one and off for the other. It therefore stays off and the
 * whitespace work happens here.
 *
 * ## How it works
 * `open` emits nothing and just records where the marked span starts; `close`
 * (the marked text is in `state.out` by then) rewrites that span as
 * `leading + OPEN + core + CLOSE + trailing`, so whitespace the mark swallowed
 * ends up outside the delimiters — what `<u>ab</u> cd` used to get for free.
 * `open`/`close` are always paired by `renderInline`, and each dialect keeps its
 * own stack, so nested marks (e.g. `^<u>x</u>^`) rewrite their own spans in
 * turn. `state.out` is the serializer's output buffer, and returning `''` is
 * safe because the caller appends whatever these return.
 */
function mkDelimiters(dialect: MarkDialect) {
  const stacks = new WeakMap<MarkdownState, number[]>()
  const stackOf = (state: MarkdownState): number[] => {
    let stack = stacks.get(state)
    if (!stack) {
      stack = []
      stacks.set(state, stack)
    }
    return stack
  }

  return {
    open(state: MarkdownState): string {
      stackOf(state).push(state.out.length)
      return ''
    },
    close(state: MarkdownState): string {
      const stack = stackOf(state)
      const start = stack.length ? (stack.pop() as number) : state.out.length
      const raw = state.out.slice(start)
      const lead = /^\s*/.exec(raw)?.[0] ?? ''
      const trail = /\s*$/.exec(raw)?.[0] ?? ''
      const core = raw.slice(lead.length, raw.length - trail.length)
      // A mark covering nothing but whitespace has no content to delimit;
      // emitting `^^` would just leave an unparseable stub behind.
      if (!core) return ''
      state.out =
        state.out.slice(0, start) + lead + dialect.out.open + core + dialect.out.close + trail
      return ''
    },
  }
}

/**
 * Shared `addStorage()` body: the markdown-it parse rule plus an explicit
 * serialiser. `expelEnclosingWhitespace` is deliberately absent — see
 * `mkDelimiters` (our `close()` already hoists leading/trailing whitespace
 * outside the delimiter, so we don't need prosemirror-markdown's own
 * whitespace-expulsion for these marks).
 *
 * `mixable` is **true**, matching prosemirror-markdown's `em`/`strong` so the
 * serializer can interleave our HTML-form marks with emphasis and produce a
 * valid, re-parseable markdown run. This is the original, proven config from
 * before the `#1219` delimiter-adjacency work.
 *
 * The `**<u>a</u>***b*` adjacency defect is fixed elsewhere:
 *  1. our HTML-form marks are registered BEFORE StarterKit (see
 *     `buildExtensions`) so they serialise OUTERMOST — the `**` close is then
 *     preceded by text rather than by the `>` of `</u>`, which markdown-it's
 *     flanking rule refuses to close;
 *  2. tiptap-markdown's redundant `trimInline` post-pass (which corrupted
 *     `>`-adjacent delimiters into `<u***x***</u>`) is disabled by a pnpm
 *     patch on `tiptap-markdown@0.8.10`. prosemirror-markdown's own whitespace
 *     expulsion (driven by the `expelEnclosingWhitespace` flag on the
 *     `em`/`strong`/`~~` specs) is untouched and still works.
 */
function markStorage(ruleName: string, dialect: MarkDialect) {
  return {
    markdown: {
      serialize: {
        ...mkDelimiters(dialect),
        mixable: true,
      },
      parse: {
        setup(md: any) {
          installInlineRule(md, ruleName, dialect)
        },
      },
    },
  }
}

export const Underline = Mark.create({
  name: 'underline',
  parseHTML() {
    // Tag only — deliberately NOT `style="text-decoration:underline"`, which
    // would silently turn every pasted link into an underline mark.
    return [{ tag: 'u' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['u', mergeAttributes(HTMLAttributes), 0]
  },
  addCommands() {
    return {
      toggleUnderline: () => ({ commands }) => commands.toggleMark(this.name),
      unsetUnderline: () => ({ commands }) => commands.unsetMark(this.name),
    }
  },
  addStorage() {
    return markStorage('art_underline', UNDERLINE)
  },
})

export const Superscript = Mark.create({
  name: 'superscript',
  /** A run of text is either raised or lowered — never both. */
  excludes: 'subscript',
  parseHTML() {
    return [{ tag: 'sup' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['sup', mergeAttributes(HTMLAttributes), 0]
  },
  addCommands() {
    return {
      toggleSuperscript: () => ({ commands }) => commands.toggleMark(this.name),
      unsetSuperscript: () => ({ commands }) => commands.unsetMark(this.name),
    }
  },
  addStorage() {
    return markStorage('art_superscript', SUPERSCRIPT)
  },
})

export const Subscript = Mark.create({
  name: 'subscript',
  /** A run of text is either raised or lowered — never both. */
  excludes: 'superscript',
  parseHTML() {
    return [{ tag: 'sub' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['sub', mergeAttributes(HTMLAttributes), 0]
  },
  addCommands() {
    return {
      toggleSubscript: () => ({ commands }) => commands.toggleMark(this.name),
      unsetSubscript: () => ({ commands }) => commands.unsetMark(this.name),
    }
  },
  addStorage() {
    return markStorage('art_subscript', SUBSCRIPT)
  },
})

export const Highlight = Mark.create({
  name: 'highlight',
  parseHTML() {
    return [{ tag: 'mark' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['mark', mergeAttributes(HTMLAttributes), 0]
  },
  addCommands() {
    return {
      toggleHighlight: () => ({ commands }) => commands.toggleMark(this.name),
      unsetHighlight: () => ({ commands }) => commands.unsetMark(this.name),
    }
  },
  addStorage() {
    return markStorage('art_highlight', HIGHLIGHT)
  },
})
