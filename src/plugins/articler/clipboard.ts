/**
 * Articler clipboard helpers — dual-format copy/paste for the page view.
 *
 * Design (2026-09-28/29 user request: right-click menu + shortcuts):
 *
 *   - Plain "Copy" (Ctrl/Cmd+C, native) keeps the *rendered* text with a clean
 *     plain-text flavour and an HTML flavour — so pasting back into Articler
 *     keeps the formatting. `transformCopiedText:false` (extensions.ts) is what
 *     makes the plain-text flavour clean (no markdown escaping).
 *   - "Copy as Markdown" (Ctrl/Cmd+Shift+C) writes the active page's Markdown
 *     *source* as `text/plain` (+ tries `text/markdown`), so it round-trips into
 *     a code editor, Obsidian, or back through "Paste as Markdown". Formatted
 *     nodes (heading/bold/…) serialise to clean `#`/`**` etc.; only bare literal
 *     text runs stay escaped — exactly what the page/source two-view contract
 *     requires.
 *   - Plain "Paste" (Ctrl/Cmd+V, native) routes through the editor's
 *     `handlePaste`: HTML on the clipboard is rendered (format preserved),
 *     plain text is inserted *literally* (one paragraph per line) so pasted
 *     Markdown shows as literal text, not rendered.
 *   - "Paste as Markdown" (Ctrl/Cmd+Shift+V) reads the clipboard's plain text
 *     and renders it as formatted content by parsing it through tiptap-markdown
 *     (block mode) and inserting the resulting nodes.
 *
 * Every clipboard access is guarded so it no-ops cleanly when
 * `navigator.clipboard` is unavailable (insecure context / older webview).
 */
import type { Editor } from '@tiptap/core'
import { EditorView } from '@tiptap/pm/view'
import { DOMParser as PMDOMParser, Fragment, Slice } from '@tiptap/pm/model'

// ─── Low-level clipboard access (all guarded) ──────────────────────────────

const nav = (): any =>
  typeof navigator !== 'undefined' ? (navigator as any) : undefined

async function readClipboardText(): Promise<string | null> {
  try {
    const c = nav()?.clipboard
    if (c?.readText) return (await c.readText()) ?? null
  } catch {
    /* ignore — clipboard may be blocked */
  }
  return null
}

async function readClipboard(): Promise<{ html?: string; text?: string }> {
  try {
    const c = nav()?.clipboard
    if (c?.read) {
      const items: any[] = await c.read()
      const out: { html?: string; text?: string } = {}
      for (const item of items) {
        try {
          if (item.types.includes('text/html')) {
            out.html = await (await item.getType('text/html')).text()
          } else if (item.types.includes('text/plain')) {
            out.text = await (await item.getType('text/plain')).text()
          }
        } catch {
          /* skip an unreadable flavour */
        }
      }
      if (out.html || out.text) return out
    }
  } catch {
    /* ignore — fall back to plain text */
  }
  const text = await readClipboardText()
  return text ? { text } : {}
}

async function writeMarkdownSource(md: string): Promise<boolean> {
  try {
    const c = nav()?.clipboard
    if (c?.write) {
      const base: Record<string, Blob> = {
        'text/plain': new Blob([md], { type: 'text/plain' }),
      }
      // `text/markdown` is not a universally allowed ClipboardItem type.
      // Chromium accepts it at *construct* time but rejects the whole write()
      // at *write* time (NotAllowedError — MIME allowlist is only enforced
      // there), so the fallback must wrap the write itself: on write failure
      // with the markdown flavour attached, retry with the plain-only item.
      let item: ClipboardItem
      let hasMd = false
      try {
        item = new ClipboardItem({
          ...base,
          'text/markdown': new Blob([md], { type: 'text/markdown' }),
        } as any)
        hasMd = true
      } catch {
        item = new ClipboardItem(base as any)
      }
      try {
        await c.write([item])
        return true
      } catch {
        if (!hasMd) throw new Error('clipboard write failed')
      }
      await c.write([new ClipboardItem(base as any)])
      return true
    }
    if (c?.writeText) {
      await c.writeText(md)
      return true
    }
  } catch {
    /* ignore */
  }
  // Last-ditch fallback (deprecated but still works in many webviews).
  try {
    return document.execCommand('copy')
  } catch {
    return false
  }
}

// ─── Shared insert helpers ─────────────────────────────────────────────────

/**
 * Insert plain text *literally* — one paragraph per line — so pasted
 * Markdown/code shows as literal text instead of being rendered. This is the
 * exact behaviour `handlePaste` uses (and what `transformPastedText:false`
 * documents): inside a code block the raw text is inserted verbatim; elsewhere
 * each line becomes a plain paragraph. The Markdown serializer then re-escapes
 * the markers on the way out (`#`→`\#`, `*`→`\*`, `|`→`\|`, …), keeping the page
 * view and the source view consistent.
 *
 * Exported so both `ArticlerPageEditor`'s `handlePaste` and the right-click
 * "Paste" item use one implementation.
 */
export function insertLiteralText(view: EditorView, text: string): boolean {
  const { state } = view
  const inCode = state.selection.$from.parent.type.name === 'codeBlock'
  if (inCode) {
    view.dispatch(
      state.tr
        .insertText(text, state.selection.from, state.selection.to)
        .scrollIntoView(),
    )
    return true
  }
  const paraType = state.schema.nodes.paragraph
  const nodes = text.split('\n').map((line: string) =>
    paraType.create(null, line.length ? state.schema.text(line) : null),
  )
  const slice = new Slice(Fragment.from(nodes), 0, 0)
  view.dispatch(state.tr.replaceSelection(slice).scrollIntoView())
  return true
}

/**
 * Insert a block of Markdown *as formatted content* (the "Paste as Markdown"
 * action). Parses through tiptap-markdown's own parser in block mode so custom
 * nodes (wiki links, math, callouts) round-trip, then inserts the resulting
 * ProseMirror nodes at the caret. Falls back to the library's `insertContent`
 * (which also parses Markdown) when the internal parser is unavailable.
 */
export function insertMarkdownAtCursor(editor: Editor, md: string): boolean {
  const parser = (editor.storage as any).markdown?.parser
  let content: any = md
  if (parser) {
    try {
      const html: string = parser.parse(md) // block mode (inline omitted)
      const dom = new DOMParser().parseFromString(html, 'text/html')
      const node = PMDOMParser.fromSchema(editor.schema).parse(dom.body)
      content = node.content // Fragment of top-level nodes
    } catch {
      content = md // fall back to string → library inline parse
    }
  }
  editor.chain().focus().insertContent(content).run()
  return true
}

// ─── Public actions (wired to the context menu + shortcuts) ────────────────

/** Native-style copy of the current selection (format preserved). */
export function copySelection(editor: Editor): boolean {
  try {
    editor.commands.focus()
    return document.execCommand('copy')
  } catch {
    return false
  }
}

/** Copy the active page's Markdown source to the clipboard. */
export async function copyAsMarkdown(editor: Editor): Promise<boolean> {
  const md = (editor.storage as any).markdown?.getMarkdown?.() as string | undefined
  if (!md) return false
  return writeMarkdownSource(md)
}

/** Paste clipboard plain text as formatted Markdown at the caret. */
export async function pasteAsMarkdown(editor: Editor): Promise<boolean> {
  const text = await readClipboardText()
  if (text == null || text === '') return false
  return insertMarkdownAtCursor(editor, text)
}

/** Paste from the clipboard: HTML is rendered (format preserved), otherwise
 *  the plain text is inserted literally. Mirrors native Ctrl/Cmd+V behaviour. */
export async function pasteFromClipboard(editor: Editor): Promise<boolean> {
  const data = await readClipboard()
  if (data.html) {
    try {
      const dom = new DOMParser().parseFromString(data.html, 'text/html')
      const pmNode = PMDOMParser.fromSchema(editor.schema).parse(dom.body)
      editor.chain().focus().insertContent(pmNode.content).run()
      return true
    } catch {
      /* fall through to literal plain text */
    }
  }
  if (data.text) {
    insertLiteralText(editor.view, data.text)
    return true
  }
  return false
}
