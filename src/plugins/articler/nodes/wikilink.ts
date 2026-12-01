/**
 * WikiLink node for the Articler page mode: `[[doc]]` (Obsidian-style).
 *
 *  - Renders as an inline link showing ONLY the bare target text (the `[[ ]]`
 *    brackets are kept in the *markdown source* and in `data-target`, but are
 *    hidden in the rendered page view — see #1).
 *  - Click → resolve against `article` docs; if a hit exists, `openDoc` (same
 *    behaviour as the source mode). Missing target → only highlight, no
 *    navigation / no auto-create (product decision).
 *  - Round-trips through tiptap-markdown via a markdown-it inline rule that
 *    pushes a `wikilink` token, and a serializer that emits `[[target]]`.
 */
import { Node, mergeAttributes } from '@tiptap/core'
import { useProjectStore } from '../../../store/projectStore'
import { useWorkspaceStore } from '../../../store/workspaceStore'

// Encode/decode attribute values so ANY target (incl. `"`, `&`) survives the
// markdown-it render → DOMParser round-trip used by tiptap-markdown.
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
function escapeHtml(s: string): string {
  return (s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function resolveTarget(target: string) {
  const docs = useProjectStore.getState().docs
  return Object.values(docs).find(
    (d) =>
      d.type === 'article' &&
      d.name.trim().toLowerCase() === target.trim().toLowerCase(),
  )
}

function exists(target: string): boolean {
  return !!resolveTarget(target)
}

export const WikiLink = Node.create({
  name: 'wikilink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { target: { default: '' } }
  },
  parseHTML() {
    return [
      {
        tag: 'span[data-wikilink]',
        getAttrs: (el: HTMLElement) => ({
          target: decodeAttr(el.getAttribute('data-target') || ''),
        }),
      },
    ]
  },
  renderHTML({ HTMLAttributes, node }) {
    // Page view: show ONLY the bare target text (no `[[ ]]` brackets). The
    // brackets live in the markdown source and in `data-target`; hiding them
    // here keeps the rendered page clean while the source mode still shows them.
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-wikilink': '',
        'data-target': node.attrs.target as string,
        class: 'ctt-wikilink' + (exists(node.attrs.target as string) ? '' : ' ctt-wikilink-missing'),
      }),
      node.attrs.target as string,
    ]
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('span')
      dom.className = 'ctt-wikilink'
      dom.setAttribute('data-wikilink', '')
      dom.setAttribute('data-target', node.attrs.target as string)
      // Page view: show ONLY the bare target text (no `[[ ]]` brackets).
      dom.textContent = node.attrs.target as string
      if (!exists(node.attrs.target as string)) dom.classList.add('ctt-wikilink-missing')

      // Click navigation (missing target → only flash, no nav).
      dom.addEventListener('mousedown', (e) => {
        e.preventDefault()
        const hit = resolveTarget(node.attrs.target as string)
        if (hit) {
          useWorkspaceStore.getState().openDoc(hit)
        } else {
          dom.classList.add('ctt-wikilink-flash')
          window.setTimeout(() => dom.classList.remove('ctt-wikilink-flash'), 600)
        }
      })
      return { dom }
    }
  },
  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          state.write('[[' + (node.attrs.target || '') + ']]')
        },
        parse: {
          setup(md: any) {
            md.inline.ruler.before('link', 'wikilink', (state: any, silent: boolean): boolean => {
              const src = state.src
              const start = state.pos
              if (src.charCodeAt(start) !== 0x5b /* [ */) return false
              if (src.charCodeAt(start + 1) !== 0x5b) return false
              const end = src.indexOf(']]', start + 2)
              if (end === -1) return false
              const target = src.slice(start + 2, end)
              if (!target.trim()) return false
              if (!silent) {
                const token = state.push('wikilink', '', 0)
                token.attrSet('target', target)
              }
              state.pos = end + 2
              return true
            })
            // Renderer so the wikilink survives md.render → DOM → PM parse.
            // The visible text is the bare target (brackets belong to source).
            md.renderer.rules.wikilink = (tokens: any, idx: number) => {
              const target = tokens[idx].attrGet('target') || ''
              return (
                '<span data-wikilink data-target="' +
                encodeAttr(target) +
                '">' +
                escapeHtml(target) +
                '</span>'
              )
            }
          },
        },
      },
    }
  },
})
