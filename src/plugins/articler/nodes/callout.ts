/**
 * Callout node for the Articler page mode — Obsidian-style admonitions.
 *
 *   Markdown source:   > [!note] Optional title
 *                      > Body paragraph one.
 *                      > Body paragraph two.
 *
 * Round-trips through `tiptap-markdown`:
 *   - `serialize`  → emits the `> [!type] title` marker followed by the inner
 *                    content re-indented with `> ` (exactly the library's own
 *                    blockquote pattern, using the inherited `state.wrapBlock`).
 *   - `parse.setup` registers a markdown-it BLOCK rule (before `blockquote`)
 *                    that detects `> [!type] …`, strips one leading `>` per
 *                    line, re-renders the inner markdown, and emits
 *                    `<div data-callout data-type data-title>{inner}</div>`.
 *                    The `data-*` attributes are URL-encoded so arbitrary
 *                    titles (incl. `"`, `&`) survive md.render → DOMParser.
 *
 * The body is fully editable (ProseMirror renders `node.content` into the
 * `contentDOM`); the type/title are stored as attributes and shown in a
 * read-only header (edit them in Source mode, e.g. `> [!tip] New title`).
 */
import { Node, mergeAttributes } from '@tiptap/core'

// Encode/decode attribute values so ANY title survives the markdown-it render
// → DOMParser round-trip used by tiptap-markdown.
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

/** Obsidian-style glyph per callout type (falls back to the note glyph). */
const ICONS: Record<string, string> = {
  note: '📝',
  info: 'ℹ️',
  tip: '💡',
  success: '✅',
  warning: '⚠️',
  danger: '⛔',
  error: '⛔',
  question: '❓',
  bug: '🐞',
  example: '📌',
  quote: '❝',
}

const CALLOUT_RE = /^\[!(\w+)\](?:\s+(.*))?$/

/** markdown-it block rule: detect `> [!type] …` and consume the `>` region. */
function calloutRule(state: any, startLine: number, endLine: number, silent: boolean): boolean {
  const src = state.src

  // Must begin with a `>` marker at the line start.
  const firstPos = state.bMarks[startLine] + state.tShift[startLine]
  if (src.charCodeAt(firstPos) !== 0x3e /* > */) return false

  // `>` then optional single space, then `[!TYPE]`.
  let afterMarker = firstPos + 1
  if (src.charCodeAt(afterMarker) === 0x20 /* space */) afterMarker++
  const firstLineEnd = state.eMarks[startLine]
  const rest = src.slice(afterMarker, firstLineEnd)
  const m = rest.match(CALLOUT_RE)
  if (!m) return false
  if (silent) return true

  const type = (m[1] || 'note').toLowerCase()
  const title = (m[2] || '').trim()

  // Collect every subsequent `>`-prefixed line, stripping exactly one `>`.
  const bodyLines: string[] = []
  let line = startLine + 1
  while (line <= endLine) {
    const lStart = state.bMarks[line] + state.tShift[line]
    if (src.charCodeAt(lStart) !== 0x3e /* > */) break
    let s = lStart + 1
    if (src.charCodeAt(s) === 0x20 /* space */) s++
    bodyLines.push(src.slice(s, state.eMarks[line]))
    line++
  }
  state.line = line

  // Render the (stripped) inner markdown to HTML. `state.md.render` reuses the
  // same markdown-it instance (rules already registered), so nested callouts,
  // math, wikilinks, lists, etc. all render correctly.
  const innerMd = bodyLines.join('\n')
  const innerHtml = innerMd.trim() ? state.md.render(innerMd).trim() : ''

  // Emit as an html_block token carrying the round-trippable data attributes.
  const token = state.push('html_block', '', 0)
  const inner = innerHtml || '<p></p>'
  token.content =
    '<div data-callout data-type="' +
    type +
    '" data-title="' +
    encodeAttr(title) +
    '">' +
    inner +
    '</div>'
  token.map = [startLine, state.line]
  return true
}

export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  selectable: true,

  addAttributes() {
    return {
      type: { default: 'note' },
      title: { default: '' },
    }
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-callout]',
        getAttrs: (el: HTMLElement) => ({
          type: (el.getAttribute('data-type') || 'note').toLowerCase(),
          title: decodeAttr(el.getAttribute('data-title') || ''),
        }),
      },
    ]
  },

  renderHTML({ HTMLAttributes, node }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-callout': '',
        'data-type': node.attrs.type as string,
        'data-title': node.attrs.title as string,
        class: 'ctt-callout ctt-callout-' + (node.attrs.type as string),
      }),
      0, // content hole
    ]
  },

  addNodeView() {
    return ({ node }) => {
      const type = (node.attrs.type || 'note') as string
      const title = (node.attrs.title || '') as string

      const dom = document.createElement('div')
      dom.className = 'ctt-callout ctt-callout-' + type
      dom.setAttribute('data-callout', '')
      dom.setAttribute('data-type', type)

      const header = document.createElement('div')
      header.className = 'ctt-callout-header'
      const icon = document.createElement('span')
      icon.className = 'ctt-callout-icon'
      icon.textContent = ICONS[type] || ICONS.note
      const titleEl = document.createElement('span')
      titleEl.className = 'ctt-callout-title'
      titleEl.textContent = title
      header.append(icon, titleEl)

      const contentDOM = document.createElement('div')
      contentDOM.className = 'ctt-callout-body'

      dom.append(header, contentDOM)
      return { dom, contentDOM }
    }
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          const type = (node.attrs.type || 'note') as string
          const title = (node.attrs.title || '') as string
          // Marker line + Obsidian `[!type] title` header.
          state.write('> [!' + type + '] ' + title + '\n')
          // Re-indent inner content with `> ` — mirrors the library's own
          // blockquote serializer (`state.wrapBlock("> ", …)`).
          state.wrapBlock('> ', null, node, () => state.renderContent(node))
        },
        parse: {
          setup(md: any) {
            md.block.ruler.before('blockquote', 'callout', calloutRule)
          },
        },
      },
    }
  },
})
