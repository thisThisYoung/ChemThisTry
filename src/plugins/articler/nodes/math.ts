/**
 * KaTeX-powered math nodes for the Articler page mode (TipTap/ProseMirror).
 *
 * Two leaf nodes:
 *   - `mathInline` : Obsidian-style bare `$...$`
 *   - `mathBlock`  : Obsidian-style bare `$$...$$`
 *
 * Both render via KaTeX in a plain-DOM NodeView (no React NodeView needed) and
 * round-trip losslessly through `tiptap-markdown`:
 *   - `serialize`  → emit `$tex$` / `$$\ntex\n$$`
 *   - `parse.setup` registers markdown-it inline/block rules that push tokens
 *     whose *type equals the node name*, so tiptap-markdown maps them back.
 *
 * The guarded `$` detection mirrors the source-mode plugin (cmMathPlugin.ts):
 * we avoid currency (`$5`), word-joined (`a$b`), and `$$` block boundaries.
 */
import { Node, mergeAttributes } from '@tiptap/core'
import katex from 'katex'

// Make katex reachable for any library that reads window.katex.
if (typeof window !== 'undefined') {
  ;(window as unknown as { katex?: typeof katex }).katex = katex
}

// Encode/decode attribute values so ANY tex (incl. `"`, `&`, newlines) survives
// the markdown-it render → DOMParser round-trip used by tiptap-markdown.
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
// Escape body text so renderer output never breaks the surrounding HTML.
function escapeHtml(s: string): string {
  return (s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function renderKatex(tex: string, display: boolean): string {
  try {
    return katex.renderToString(tex, {
      displayMode: display,
      throwOnError: false,
      errorColor: '#cc0000',
      strict: false,
    })
  } catch (e) {
    return '[Math: ' + (e instanceof Error ? e.message : 'error') + ']'
  }
}

const isWord = (c: number) =>
  (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95

/** markdown-it inline rule: `$...$` (never `$$`, never currency/word-joined). */
function mathInlineRule(state: any, silent: boolean): boolean {
  const src = state.src
  const start = state.pos
  if (src.charCodeAt(start) !== 0x24 /* $ */) return false
  if (src.charCodeAt(start + 1) === 0x24 /* $$ → block, not inline */) return false
  const prev = src.charCodeAt(start - 1)
  if (isWord(prev) || prev === 0x24) return false
  const after = src.charCodeAt(start + 1)
  if (after >= 48 && after <= 57) return false // $5
  if (after === 0x20 || after === 0x09) return false // "$ x$" — unclosed-style literal
  let pos = start + 1
  while (pos < src.length) {
    const c = src.charCodeAt(pos)
    if (c === 0x24) {
      // Closing-$ guard is WHITESPACE-only (#1244 follow-up 4): "$ x$" reads
      // as an unclosed literal, so space/tab glued before the closing $
      // aborts. A DIGIT before close is legal math (`$x^2$`, `$a_1$`) — the
      // old digit guard silently degraded every digit-tailing expression to
      // literal $…$ text. Currency stays protected by the opening guards
      // (prev word-char / digit after opening $).
      const beforeClose = src.charCodeAt(pos - 1)
      if (beforeClose === 0x20 || beforeClose === 0x09) return false
      if (src.charCodeAt(pos + 1) === 0x24) {
        pos += 2
        continue
      }
      // Currency guard is DIGITS-ONLY (#1244 follow-up 4): "$5 and $10" must
      // stay literal, so a digit glued after the closing $ aborts. Letters and
      // CJK are ALLOWED — the old isWord guard turned the user's
      // `$行内公式$aaaa…` (no space) into literal $…$ text, which then leaked
      // verbatim into the DOCX export.
      if (src.charCodeAt(pos + 1) >= 48 && src.charCodeAt(pos + 1) <= 57) return false
      const tex = src.slice(start + 1, pos)
      if (!silent) {
        const token = state.push('mathInline', '', 0)
        token.attrSet('tex', tex)
        token.markup = '$'
      }
      state.pos = pos + 1
      return true
    }
    if (c === 0x0a) return false
    pos++
  }
  return false
}

/** markdown-it block rule: `$$...$$` (single or multi line). */
function mathBlockRule(state: any, startLine: number, endLine: number, silent: boolean): boolean {
  const src = state.src
  const startPos = state.bMarks[startLine] + state.tShift[startLine]
  const maxPos = state.eMarks[startLine]
  if (src.charCodeAt(startPos) !== 0x24 || src.charCodeAt(startPos + 1) !== 0x24) return false

  const parts: string[] = []
  let closeLine = startLine
  let found = false

  const firstLine = src.slice(startPos + 2, maxPos)
  const sameLineClose = firstLine.indexOf('$$')
  if (sameLineClose !== -1) {
    parts.push(firstLine.slice(0, sameLineClose))
    found = true
    closeLine = startLine
  } else {
    parts.push(firstLine)
    let line = startLine + 1
    while (line <= endLine) {
      const lStart = state.bMarks[line] + state.tShift[line]
      const lEnd = state.eMarks[line]
      const lStr = src.slice(lStart, lEnd)
      const cj = lStr.indexOf('$$')
      if (cj !== -1) {
        parts.push(lStr.slice(0, cj))
        found = true
        closeLine = line
        break
      }
      parts.push(lStr)
      line++
    }
  }
  if (!found) return false
  if (!silent) {
    const token = state.push('mathBlock', '', 0)
    token.attrSet('tex', parts.join('\n').trim())
    token.map = [startLine, closeLine]
  }
  state.line = closeLine + 1
  return true
}

export const MathInline = Node.create({
  name: 'mathInline',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { tex: { default: '' } }
  },
  parseHTML() {
    return [
      {
        tag: 'span[data-math-inline]',
        getAttrs: (el: HTMLElement) => ({ tex: decodeAttr(el.getAttribute('data-tex') || '') }),
      },
    ]
  },
  renderHTML({ HTMLAttributes, node }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-math-inline': '',
        'data-tex': node.attrs.tex as string,
        class: 'ctt-math-inline',
      }),
      node.attrs.tex as string,
    ]
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('span')
      dom.className = 'ctt-math-inline'
      dom.setAttribute('data-math-inline', '')
      dom.innerHTML = renderKatex(node.attrs.tex as string, false)
      return { dom }
    }
  },
  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          state.write('$' + (node.attrs.tex || '') + '$')
        },
        parse: {
          setup(md: any) {
            md.inline.ruler.before('escape', 'mathInline', mathInlineRule)
            md.renderer.rules.mathInline = (tokens: any, idx: number) => {
              const tex = tokens[idx].attrGet('tex') || ''
              return (
                '<span data-math-inline data-tex="' +
                encodeAttr(tex) +
                '">' +
                escapeHtml(tex) +
                '</span>'
              )
            }
          },
        },
      },
    }
  },
})

export const MathBlock = Node.create({
  name: 'mathBlock',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return { tex: { default: '' } }
  },
  parseHTML() {
    return [
      {
        tag: 'div[data-math-block]',
        getAttrs: (el: HTMLElement) => ({ tex: decodeAttr(el.getAttribute('data-tex') || '') }),
      },
    ]
  },
  renderHTML({ HTMLAttributes, node }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-math-block': '',
        'data-tex': node.attrs.tex as string,
        class: 'ctt-math-block',
      }),
      node.attrs.tex as string,
    ]
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('div')
      dom.className = 'ctt-math-block'
      dom.setAttribute('data-math-block', '')
      dom.innerHTML = renderKatex(node.attrs.tex as string, true)
      return { dom }
    }
  },
  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          state.write('$$')
          state.ensureNewLine()
          state.write(node.attrs.tex || '')
          state.ensureNewLine()
          state.write('$$')
          state.ensureNewLine()
        },
        parse: {
          setup(md: any) {
            md.block.ruler.before('fence', 'mathBlock', mathBlockRule)
            md.renderer.rules.mathBlock = (tokens: any, idx: number) => {
              const tex = tokens[idx].attrGet('tex') || ''
              return (
                '<div data-math-block data-tex="' +
                encodeAttr(tex) +
                '">' +
                escapeHtml(tex) +
                '</div>'
              )
            }
          },
        },
      },
    }
  },
})
