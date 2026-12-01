/**
 * TipTap extension set for the Articler *page* mode (Task #1111).
 *
 * One assembler so the multi-page host (`ArticlerPageEditor`) can spin up an
 * independent editor per page with an identical schema. Keeping it in a single
 * factory is what makes the pages interoperable: every page parses/serialises
 * the same Markdown dialect, so stitching the pages back together with `---`
 * yields a byte-consistent `doc.mdText`.
 *
 * Markdown dialect (matches the Source-mode CM6 editor so the two modes are
 * interchangeable over the same string):
 *   - GFM tables              → @tiptap/extension-table (+row/header/cell)
 *   - GFM task lists          → @tiptap/extension-task-list/-item
 *   - Links / images          → @tiptap/extension-link / -image
 *   - `[[doc]]` wiki links    → ./nodes/wikilink   (custom)
 *   - `$…$` / `$$…$$` math    → ./nodes/math        (custom, KaTeX)
 *   - `> [!type] title` calls → ./nodes/callout     (custom, Obsidian-style)
 *   - `<u>…</u>` / `<sup>…</sup>` / `<sub>…</sub>` / `==…==` → ./nodes/marks
 *     (custom: underline / superscript / subscript / highlight — StarterKit
 *     ships none of the four, and `html: false` means raw `<u>` would
 *     otherwise stay literal text). The script marks are written in HTML form;
 *     legacy `^…^` / `~…~` are read back but never written — see the dialect
 *     table in `nodes/marks.ts`.
 *
 * NOTE on `horizontalRule`: it is intentionally **kept enabled** (StarterKit
 * default). Under this product, a `---` horizontal rule *is* the manual page
 * break (`ArticleLayout.pageBreakOnHr`). Keeping `<hr>` in the schema means the
 * WYSIWYG can insert a page break with one command, and that same `---` is the
 * exact token the host splits on — one token, one meaning, no divergence.
 */
import StarterKit from '@tiptap/starter-kit'
import { Text } from '@tiptap/extension-text'
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { AskPrompt } from './toolHost'
import { sinkListItem, liftListItem } from '@tiptap/pm/schema-list'
import { goToNextCell } from '@tiptap/pm/tables'
import Table from '@tiptap/extension-table'
import TableRow from '@tiptap/extension-table-row'
import TableHeader from '@tiptap/extension-table-header'
import TableCell from '@tiptap/extension-table-cell'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import Link from '@tiptap/extension-link'
import Placeholder from '@tiptap/extension-placeholder'
import { Markdown } from 'tiptap-markdown'
import { copyAsMarkdown, pasteAsMarkdown } from './clipboard'
import { ArticlerImage } from './nodes/image'
import { WikiLink } from './nodes/wikilink'
import { MathInline, MathBlock } from './nodes/math'
import { Callout } from './nodes/callout'
import { Underline, Superscript, Subscript, Highlight } from './nodes/marks'
import { ParaStyleParagraph, ParaStyleHeading } from './nodes/paraStyle'

/** Placeholder copy shown in an empty block (kept language-neutral here; the
 *  host swaps in localised text via the `placeholder` prop when it wants). */
const DEFAULT_PLACEHOLDER = 'Write, or use --- for a page break…'

/**
 * Literal text serializer (Word-like mode, option B — user request 2026-09-27).
 *
 * tiptap-markdown's *bundled* `text` serializer runs the text through
 * `escapeHTML` *before* prosemirror-markdown's `esc` ever sees it. `escapeHTML`
 * turns `>` into `&gt;` (and `<` into `&lt;`), so the line-start marker is
 * already gone by the time `esc` would emit the proper markdown backslash
 * escape `\>` — the result was `&gt; 引用文字` instead of `\> 引用文字`, which
 * is both inconsistent with how `#`→`\#` is handled and ugly in the source
 * view. We disable StarterKit's own `text` and supply this override whose
 * `serialize` delegates straight to prosemirror-markdown's `esc`, letting it
 * handle *every* markdown marker consistently (`>`→`\>`, `#`→`\#`, `-`→`\-`,
 * `1.`→`1\.`, and inline `*`/`` ` ``). Mid-line `>`/`<` stay literal.
 *
 * `esc` deliberately omits `|` (GFM table) and `$` (math). But the SOURCE
 * view (codemirror-live-markdown) DOES render those — GFM tables and KaTeX
 * math — so leaving them bare would make the page view (literal text) and the
 * source view (table / math) diverge. We therefore escape `|` and `$` on top
 * of `esc`, keeping both views literal. This also fixes the same latent bug
 * for *typed* `|`/`$` (see the 2026-09-28 user report).
 */
const LiteralText = Text.extend({
  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          // Mirror prosemirror-markdown's own `text()` (split on `\n`, call
          // `esc` per line with the serializer's `atBlockStart` flag), then add
          // the `|`/`$` escape `esc` skips.
          const lines = node.text.split('\n')
          for (let i = 0; i < lines.length; i++) {
            const escaped = state
              .esc(lines[i], state.atBlockStart)
              .replace(/[|$]/g, '\\$&')
            state.write(escaped)
            if (i !== lines.length - 1) state.out += '\n'
          }
        },
      },
    }
  },
})

/**
 * Paragraph extension (Task #1202) — supplied by `nodes/paraStyle.ts` as
 * `ParaStyleParagraph`: the previous `EmptyPreservingParagraph` behaviour
 * (childless paragraphs serialise to an invisible `\u200b` sentinel so blank
 * lines survive the source round-trip) is preserved verbatim inside it, plus
 * eight Word-like paragraph-style attributes persisted as a
 * `<!-- p {…} -->` directive line — see that file's header for the dialect.
 */
const EmptyPreservingParagraph = ParaStyleParagraph

/**
 * Accept `data:image/…;base64,` sources in Markdown images/links.
 *
 * markdown-it's default `validateLink` whitelists only gif/png/jpeg/bmp/webp
 * data URLs, so a `data:image/svg+xml;base64,…` image — the form "→ Articler"
 * (lib/articlerExport) embeds Graph/Sketch/Flow/Canvas figures in — is
 * rejected: the image node loses its src and the destination leaks into the
 * document as literal text (then the serializer escapes the brackets on the
 * way back out, so the round-trip never heals). Replace the validator with a
 * superset: every base64 `data:image/*` passes (an `<img>` src cannot
 * execute), script-capable protocols stay blocked. Runs through
 * tiptap-markdown's `parse.setup` hook, which hands us the shared markdown-it
 * instance before the first render.
 */
const AllowImageDataUris = Extension.create({
  name: 'articlerAllowImageDataUris',
  addStorage() {
    return {
      markdown: {
        parse: {
          setup(md: any) {
            md.validateLink = (url: string): boolean => {
              const s = String(url).trim().toLowerCase()
              if (/^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/.test(s)) return true
              if (s.startsWith('attachment:')) return true
              if (/^(vbscript|javascript|file):/.test(s)) return false
              if (/^[a-z][a-z0-9+.-]*:/.test(s)) return /^(https?|mailto|ftp|tel):/.test(s)
              return true
            }
          },
        },
      },
    }
  },
})

/**
 * Tab / Shift-Tab: structural indent & outdent (#1186).
 *
 * One handler owns Tab so the key NEVER falls through to browser focus
 * traversal — that is the reported bug: on a task item that cannot sink
 * (e.g. the first/only item of its list) `sinkListItem` refuses, the old
 * binding returned `false`, and the browser moved focus to the checkbox.
 * Behaviour by context, Word-like:
 *
 *   • list item (task/bullet/ordered) → sink / lift; if the structural move
 *     is refused (first item), fall back to inserting a TAB character so
 *     Tab still indents *something* and focus never escapes the text;
 *   • code block → insert TAB / remove one indent unit from the line;
 *   • table cell → next / previous cell (`goToNextCell`, Word/Excel style);
 *   • anywhere else → insert a TAB character (Shift-Tab is swallowed).
 *
 * Markdown round-trip guard: a literal TAB at the very start of a normal
 * text block would re-parse as an indented code block, so at that one spot
 * an em space (U+2003) is inserted instead — it renders the same first-line
 * indent and survives the serializer verbatim.
 */
const TabListIndent = Extension.create({
  name: 'tabListIndent',
  addKeyboardShortcuts() {
    const ITEM_TYPES = ['taskItem', 'listItem']
    // ResolvedPos has no `closest` — walk the ancestor chain by depth.
    const hasAncestor = (state: any, typeName: string): boolean => {
      const $from = state.selection.$from
      for (let d = $from.depth; d > 0; d--) {
        if ($from.node(d).type.name === typeName) return true
      }
      return false
    }
    const inCodeBlock = (state: any): boolean => hasAncestor(state, 'codeBlock')
    const inTableCell = (state: any): boolean =>
      hasAncestor(state, 'tableCell') || hasAncestor(state, 'tableHeader')
    const insertTabChar = (): boolean => {
      const { state, view } = this.editor
      const { $from, empty } = state.selection
      const atBlockStart = empty && $from.parentOffset === 0 && !inCodeBlock(state)
      const ch = atBlockStart ? '\u2003' : '\t'
      view.dispatch(state.tr.insertText(ch, state.selection.from, state.selection.to))
      return true
    }
    const dedentCodeLine = (): boolean => {
      const { state, view } = this.editor
      const { $from, empty } = state.selection
      if (!empty) return true
      // Text before the caret in this block; the current line starts after
      // the last newline. Strip one TAB or up to two leading spaces FROM THE
      // LINE START (not from the caret — the caret may sit after the code).
      const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc')
      const lineStart = before.lastIndexOf('\n') + 1
      const m = /^(\t| {1,2})/.exec(before.slice(lineStart))
      if (!m) return true
      const absStart = $from.start() + lineStart
      view.dispatch(state.tr.delete(absStart, absStart + m[1].length))
      return true
    }
    const sink = (): boolean => {
      const { state, view } = this.editor
      if (inCodeBlock(state)) return insertTabChar()
      if (inTableCell(state)) return !!goToNextCell(1)(state, view.dispatch) || insertTabChar()
      for (const name of ITEM_TYPES) {
        const type = state.schema.nodes[name]
        if (type && sinkListItem(type)(state, view.dispatch)) return true
      }
      // Cannot sink (first/only list item, or plain prose) — still indent at
      // the caret; never hand Tab to the browser (#1186).
      return insertTabChar()
    }
    const lift = (): boolean => {
      const { state, view } = this.editor
      if (inCodeBlock(state)) return dedentCodeLine()
      if (inTableCell(state)) {
        goToNextCell(-1)(state, view.dispatch)
        return true
      }
      for (const name of ITEM_TYPES) {
        const type = state.schema.nodes[name]
        if (type && liftListItem(type)(state, view.dispatch)) return true
      }
      // Outdent refused (already top level) — swallow so Shift-Tab does not
      // move focus out of the editor either.
      return true
    }
    return { Tab: sink, 'Shift-Tab': lift }
  },
})

/**
 * Explicit "Copy as Markdown" / "Paste as Markdown" shortcuts
 * (Ctrl/Cmd+Shift+C / Ctrl/Cmd+Shift+V — user request 2026-09-29).
 *
 * Plain Copy/Paste (Ctrl/Cmd+C / +V) stay native: the editor's `handlePaste`
 * keeps HTML formatted and plain text literal, and native copy yields clean
 * plain text + HTML (see `transformCopiedText:false` above). These two extra
 * bindings expose the *Markdown source* round-trip the context menu also
 * offers. High priority so they win over any default `Mod-Shift` binding.
 */
const ArticlerClipboard = Extension.create({
  name: 'articlerClipboard',
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      'Mod-Shift-c': () => {
        void copyAsMarkdown(this.editor)
        return true
      },
      'Mod-Shift-v': () => {
        void pasteAsMarkdown(this.editor)
        return true
      },
    }
  },
})

/**
 * Articler keyboard shortcuts (user request 2026-09-28).
 *
 * Implemented as a single `handleKeyDown` plugin (priority 1000) rather than
 * `addKeyboardShortcuts` string bindings. Reason: ProseMirror derives keymap
 * keys from `event.key`, so a Shift+digit / Shift+symbol press yields the
 * *shifted* character (`!`, `@`, `&`, `>`, `~` …). A `Mod-Shift-1` binding
 * therefore never matches Shift+1 on a US keyboard (keyName produces
 * `Mod-Shift-!`). Reading `event.code` — the physical key (`Digit1`…`Digit9`,
 * `Backquote`, `Equal`, `Period`…) — sidesteps the whole class of layout bugs
 * and works identically on every keyboard. `event.key` is still consulted as a
 * backstop for the symbols whose `code` we never need to special-case.
 *
 * `event.isComposing` is honoured so an active IME composition (CJK input) is
 * never hijacked — the key falls through to the browser.
 *
 * Prompt-driven commands (link, math block) need the host's inline prompt
 * (`ask`), threaded in via `buildExtensions(placeholder, { ask })`.
 */
interface ArticlerShortcutsOptions {
  ask?: AskPrompt
}

const ArticlerShortcuts = Extension.create<ArticlerShortcutsOptions>({
  name: 'articlerShortcuts',
  priority: 1000,
  addOptions() {
    return { ask: undefined }
  },
  addProseMirrorPlugins() {
    const editor = this.editor
    const ask = this.options.ask
    // Run a synchronous command and swallow structural refusals (e.g. a mark
    // that cannot apply in the current node) — the key was still "handled".
    const run = (fn: () => void): boolean => {
      try {
        fn()
      } catch {
        /* command chain refused — ignore */
      }
      return true
    }
    return [
      new Plugin({
        key: new PluginKey('articlerShortcuts'),
        props: {
          handleKeyDown(_view, event) {
            // Never steal a key while the user is mid-composition (IME / CJK).
            if (event.isComposing || event.keyCode === 229) return false
            const mod = event.metaKey || event.ctrlKey
            const alt = event.altKey
            if (!mod && !alt) return false
            const shift = event.shiftKey
            const code = event.code
            const key = event.key

            // Heading H1–H6: Mod-Shift-Digit1…Digit6
            const digit = /^Digit([1-9])$/.exec(code)
            if (mod && shift && digit) {
              const n = Number(digit[1])
              if (n >= 1 && n <= 6) {
                return run(() =>
                  editor.chain().focus().toggleHeading({ level: n as 1 | 2 | 3 | 4 | 5 | 6 }).run(),
                )
              }
            }
            // Lists: Mod-Shift-Digit7/8/9 → bullet / ordered / task
            if (mod && shift && code === 'Digit7') {
              return run(() => editor.chain().focus().toggleBulletList().run())
            }
            if (mod && shift && code === 'Digit8') {
              return run(() => editor.chain().focus().toggleOrderedList().run())
            }
            if (mod && shift && code === 'Digit9') {
              return run(() => editor.chain().focus().toggleTaskList().run())
            }
            // Inline marks (letters / backtick / equals)
            if (mod && !shift && code === 'KeyB') {
              return run(() => editor.chain().focus().toggleBold().run())
            }
            if (mod && !shift && code === 'KeyI') {
              return run(() => editor.chain().focus().toggleItalic().run())
            }
            if (mod && !shift && code === 'KeyU') {
              return run(() => editor.chain().focus().toggleUnderline().run())
            }
            if (mod && !shift && code === 'KeyD') {
              return run(() => editor.chain().focus().toggleStrike().run())
            }
            if (mod && !shift && (code === 'Backquote' || key === '`')) {
              return run(() => editor.chain().focus().toggleCode().run())
            }
            if (mod && shift && code === 'KeyH') {
              return run(() => editor.chain().focus().toggleHighlight().run())
            }
            // Superscript: Mod-Shift-=   Subscript: Mod-=
            if (mod && shift && (code === 'Equal' || key === '=')) {
              return run(() => editor.chain().focus().toggleSuperscript().run())
            }
            if (mod && !shift && (code === 'Equal' || key === '=')) {
              return run(() => editor.chain().focus().toggleSubscript().run())
            }
            // Blockquote: Mod->  (Shift+. on most layouts)
            if (mod && (key === '>' || (code === 'Period' && shift))) {
              return run(() => editor.chain().focus().toggleBlockquote().run())
            }
            // Code block: Mod-Shift-`
            if (mod && shift && (code === 'Backquote' || key === '`')) {
              return run(() => editor.chain().focus().toggleCodeBlock().run())
            }
            // Table: Mod-T
            if (mod && !shift && code === 'KeyT') {
              return run(() =>
                editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
              )
            }
            // Manual page break (the `---` token): Mod-Enter
            if (mod && code === 'Enter') {
              return run(() => editor.chain().focus().setHorizontalRule().run())
            }
            // Link: Mod-K (prompt-driven)
            if (mod && !shift && code === 'KeyK') {
              if (!ask) return false
              event.preventDefault()
              void (async () => {
                const prev = (editor.getAttributes('link').href as string | undefined) || ''
                const url = await ask('Link URL', prev, 'https://')
                if (url === null) return
                if (url.trim() === '') {
                  editor.chain().focus().extendMarkRange('link').unsetLink().run()
                } else {
                  editor.chain().focus().extendMarkRange('link').setLink({ href: url.trim() }).run()
                }
              })()
              return true
            }
            // Math block: Alt-=  (prompt-driven)
            if (alt && !mod && (code === 'Equal' || key === '=')) {
              if (!ask) return false
              event.preventDefault()
              void (async () => {
                const tex = await ask('Math (LaTeX)', '', 'E = mc^2')
                if (tex === null) return
                editor.chain().focus().insertContent({ type: 'mathBlock', attrs: { tex } }).run()
              })()
              return true
            }
            return false
          },
        },
      }),
    ]
  },
})

/**
 * Build a fresh extension array. Call once per editor (memoise the result in
 * the consuming component) — TipTap wants a stable identity for the array.
 *
 * `deps.ask` is the host's inline prompt (replaces `window.prompt`); it is
 * threaded into `ArticlerShortcuts` so Mod-K (link) and Alt-= (math block) can
 * open the same dialog the toolbar uses.
 */
export function buildExtensions(
  placeholder: string = DEFAULT_PLACEHOLDER,
  deps: { ask?: AskPrompt } = {},
) {
  return [
    // Inline marks StarterKit lacks (see ./nodes/marks for the dialect).
    // Registered BEFORE StarterKit so their schema mark rank is LOWER, which makes
    // prosemirror-markdown's serializer nest them OUTSIDE the emphasis marks
    // (bold / italic / strike / code). ProseMirror sorts a text node's marks by
    // `mark.type.rank` (prosemirror-model `Mark.from`), and `renderInline` applies
    // them in that order, so the outer HTML-form close tags (`</u>` / `</sup>` / …)
    // then sit AFTER a `**`/`*` close rather than BEFORE it. That stops markdown-it
    // refusing to close emphasis on re-parse — it fixes the `**<u>a</u>***b*`
    // defect that silently dropped bold, because with underline outermost the
    // realised string is `<u>**a**</u>*b*` (the `**` close is preceded by the text,
    // not by `>`). Without this, bold serialises outermost (`**<u>a</u>**`) and the
    // `>` of `</u>` immediately precedes the `**` close, which markdown-it's
    // flanking rule will not close.
    Underline,
    Superscript,
    Subscript,
    Highlight,
    StarterKit.configure({
      // `---` doubles as the page-break token — see the file header.
      // `text: false`: we supply our own `LiteralText` so the markdown
      // serializer emits `\>` instead of `&gt;` (see LiteralText above).
      text: false,
      // `paragraph: false`: we supply our own `EmptyPreservingParagraph`
      // so an empty paragraph serialises to a `\u200b` sentinel and survives
      // the source round-trip (otherwise blank lines vanish — see below).
      paragraph: false,
      // `heading: false`: we supply our own `ParaStyleHeading` (styleable
      // font + `<!-- h … -->` directive persistence — see nodes/paraStyle.ts).
      heading: false,
    }),
    LiteralText,
    EmptyPreservingParagraph,
    ParaStyleHeading,
    Table.configure({ resizable: true, lastColumnResizable: false }),
    TableRow,
    TableHeader,
    TableCell,
    TaskList,
    TaskItem.configure({ nested: true }),
    Link.configure({
      openOnClick: false,
      autolink: true,
      linkOnPaste: true,
      HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' },
    }),
    ArticlerImage.configure({ inline: false, allowBase64: true }),
    Placeholder.configure({
      placeholder: ({ node }) =>
        node.type.name === 'heading' ? '' : placeholder,
      showOnlyWhenEditable: true,
      showOnlyCurrent: true,
    }),
    WikiLink,
    MathInline,
    MathBlock,
    Callout,
    Markdown.configure({
      // `html: false` keeps raw HTML out of the document (XSS-safe paste).
      html: false,
      tightLists: true,
      linkify: true,
      breaks: false,
      // Paste/copy transforms.
      //   `transformPastedText` OFF on purpose: plain text pasted into the
      //   page view is inserted *literally* (one paragraph per line — see
      //   `handlePaste` / `insertLiteralText` in ArticlerPageEditor) instead of
      //   being re-parsed as Markdown and rendered. The Markdown serializer's
      //   `esc` then re-escapes the markers on the way out (`#`→`\#`, `*`→`\*`,
      //   `|`→`\|`, …), so the literal text stays literal in BOTH the page view
      //   and the source view (two-view consistency — 2026-09-28 report).
      //   HTML paste still renders because `transformPastedHTML` stays on by
      //   default.
      //   `transformCopiedText` OFF: the plain-text flavour of a normal copy is
      //   the *clean* rendered text (no markdown escaping), so pasting it
      //   elsewhere yields readable prose. The Markdown *source* is provided
      //   separately by the "Copy as Markdown" action (Ctrl/Cmd+Shift+C), see
      //   ./clipboard.ts — that writes the source explicitly, independent of
      //   this transform.
      transformPastedText: false,
      transformCopiedText: false,
    }),
    AllowImageDataUris,
    // Tab / Shift-Tab: structural indent & outdent (#1186). List items sink /
    // lift, code blocks indent / dedent, table cells move to the next /
    // previous cell, and everything else inserts a tab character — the key is
    // always swallowed, so it can never fall through to browser focus
    // traversal (the old "Tab jumps to the task checkbox" bug).
    TabListIndent,
    // Shortcuts for the Markdown source round-trip (Ctrl/Cmd+Shift+C / +V).
    // See the extension definition above.
    ArticlerClipboard,
    // Global formatting shortcuts (Ctrl/Cmd+Shift+digit, Mod-letter, Alt-=…).
    // See ArticlerShortcuts above — reads `event.code` for layout stability.
    ArticlerShortcuts.configure({ ask: deps.ask }),
  ]
}
