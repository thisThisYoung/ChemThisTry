import Image from '@tiptap/extension-image'
import { useProjectStore, resolveFigureSrc, FIGURE_PREFIX } from '../../../store/projectStore'
import { useWorkspaceStore } from '../../../store/workspaceStore'

/**
 * Articler image node: TipTap Image + a `width` attribute (CSS px) plus a
 * block-level paragraph-layout group (`textAlign` / `spacingBefore` /
 * `spacingAfter` / `indentLeft` / `indentRight`, all in pt except align).
 *
 * Size & layout persistence rides on the markdown `title` slot — the dialect
 * has no image-dimension / paragraph syntax, so every extra property is
 * stored as a compact token in `![alt](src "…")`:
 *   - `w=<px>`               image width (#1200)
 *   - `from=<docId>`         the source viewer doc this figure was exported
 *                            from, so the relation graph can draw a
 *                            figure-link edge back to it (#1228)
 *   - `a=<left|center|right|justify>`   block alignment   (#1234 / #2)
 *   - `sb=<pt>` `sa=<pt>`    paragraph spacing before / after
 *   - `il=<pt>` `ir=<pt>`    left / right indent
 *   - `lh=<mult>`            line-height multiplier (DOCX export only, #1240)
 * prosemirror-markdown's default image serializer already emits `title`, and
 * markdown-it parses it back into the title attribute, so the whole group
 * round-trips through BOTH editor modes with zero parser changes. The title
 * is storage-only: `renderHTML` deliberately omits it so the tooltip never
 * shows the raw token string.
 *
 * Sizing is done in the Properties panel (`ArticlerProps.tsx` via
 * `ToolHost.setImageWidth`) — there is intentionally NO drag handle NodeView
 * here (that approach was reverted by user decision). `setImageWidth` clamps
 * to 48 px minimum and to the page content width; CSS `max-width: 100%`
 * additionally caps the displayed width inside the page.
 *
 * The `src` is always a concrete URL — an http(s) URL, a `data:image/...`
 * URL, or a relative path. Images themselves come from the view exporters
 * (graphviewer / sketcher / moleculer / flowviewer / canvas) that insert a
 * real image into the article; there is no separate image document type.
 */

/** Extract the stored width from a markdown title slot ("w=480"). */
export function widthFromTitle(title: string | null | undefined): number | null {
  const m = /(?:^|[\s,;])w=(\d+)/.exec(title || '')
  return m ? Number(m[1]) : null
}

/** Render the title slot for a width ("w=480"), or null when unset. */
export function titleFromWidth(width: number | null | undefined): string | null {
  return width && width > 0 ? `w=${Math.round(width)}` : null
}

/**
 * Extract the source document id from a markdown title slot ("from=docId").
 * A figure inserted from a viewer (graph / sketch / molecule / flow / canvas)
 * stores its origin here so the relationship graph can draw a figure-link
 * edge back to the source — see articlerExport and relGraph.
 */
export function sourceDocIdFromTitle(title: string | null | undefined): string | null {
  const m = /(?:^|[\s,;])from=([^\s";]+)/.exec(title || '')
  return m ? m[1] : null
}

/** Extract the block alignment from a title slot ("a=center"), or null. */
export function alignFromTitle(title: string | null | undefined): string | null {
  const m = /(?:^|[\s,;])a=(left|center|right|justify)/.exec(title || '')
  return m ? m[1] : null
}

/** Extract a numeric pt-valued layout token ("sb=12") from a title slot. */
function ptFromTitle(title: string | null | undefined, key: string): number | null {
  const m = new RegExp(`(?:^|[\\s,;])${key}=(-?\\d+(?:\\.\\d+)?)`).exec(title || '')
  return m ? Number(m[1]) : null
}
/** Extract spacing-before ("sb=12") from a title slot. */
export function spacingBeforeFromTitle(title: string | null | undefined): number | null {
  return ptFromTitle(title, 'sb')
}
/** Extract spacing-after ("sa=12") from a title slot. */
export function spacingAfterFromTitle(title: string | null | undefined): number | null {
  return ptFromTitle(title, 'sa')
}
/** Extract left indent ("il=12") from a title slot. */
export function indentLeftFromTitle(title: string | null | undefined): number | null {
  return ptFromTitle(title, 'il')
}
/** Extract right indent ("ir=12") from a title slot. */
export function indentRightFromTitle(title: string | null | undefined): number | null {
  return ptFromTitle(title, 'ir')
}
/** Extract a line-height multiplier ("lh=1.5") from a title slot, or null. */
export function lineHeightFromTitle(title: string | null | undefined): number | null {
  const m = /(?:^|[\s,;])lh=(-?\d+(?:\.\d+)?)/.exec(title || '')
  return m ? Number(m[1]) : null
}

/**
 * Strip the legacy `w=<px>` token from a title slot, keeping every other
 * token (`from=`, alignment, spacing, indent). Used by `setImageWidth`,
 * which moves the width onto the `width` node attribute (its primary
 * carrier) so the size never resurrects from a stale title — but the source
 * figure-link and paragraph layout must survive a resize. A title that only
 * held `w=` collapses to null.
 */
export function stripWidthFromTitle(title: string | null | undefined): string | null {
  const t = (title || '')
    .replace(/(?:^|[\s,;])w=\d+/g, '')
    .replace(/^[\s,;]+|[\s,;]+$/g, '')
  return t.length ? t : null
}

/**
 * Build the compact title-slot string from the node attributes. Width comes
 * from the `width` attribute; the source id from the title (it is title-only,
 * never an attribute); the layout group from the node attributes (set live by
 * the Properties panel). Returns null when nothing is stored.
 */
function titleFromAttrs(node: { attrs: Record<string, any> }): string | null {
  const parts: string[] = []
  const w = titleFromWidth(node.attrs.width)
  const src = sourceDocIdFromTitle(node.attrs.title)
  if (w) parts.push(w)
  if (src) parts.push(`from=${src}`)
  if (node.attrs.textAlign) parts.push(`a=${node.attrs.textAlign}`)
  if (node.attrs.spacingBefore != null) parts.push(`sb=${node.attrs.spacingBefore}`)
  if (node.attrs.spacingAfter != null) parts.push(`sa=${node.attrs.spacingAfter}`)
  if (node.attrs.indentLeft != null) parts.push(`il=${node.attrs.indentLeft}`)
  if (node.attrs.indentRight != null) parts.push(`ir=${node.attrs.indentRight}`)
  if (node.attrs.lineHeight != null) parts.push(`lh=${node.attrs.lineHeight}`)
  return parts.length ? parts.join(';') : null
}

/** Compute the block-level CSS for an image figure from its attributes. */
function imageBlockStyle(attrs: Record<string, any>): string {
  const w = attrs.width ?? widthFromTitle(attrs.title)
  const style: string[] = []
  if (w) style.push(`width:${Math.round(w)}px`, 'height:auto')
  style.push('max-width:100%', 'display:block')
  const align: string = attrs.textAlign
  const ml = attrs.indentLeft ?? 0
  const mr = attrs.indentRight ?? 0
  const before = attrs.spacingBefore ?? 0
  const after = attrs.spacingAfter ?? 0
  if (align === 'center') {
    style.push('margin-left:auto', 'margin-right:auto')
  } else if (align === 'right') {
    style.push('margin-left:auto', `margin-right:${mr}pt`)
  } else {
    style.push(`margin-left:${ml}pt`, `margin-right:${mr}pt`)
  }
  style.push(`margin-top:${before}pt`, `margin-bottom:${after}pt`)
  return style.join(';')
}

/** Apply the same block-level layout to a live DOM `<img>` (NodeView). */
function applyImageBlockLayout(dom: HTMLImageElement, attrs: Record<string, any>): void {
  const w = attrs.width ?? widthFromTitle(attrs.title)
  if (w) {
    dom.style.width = `${Math.round(w)}px`
    dom.style.height = 'auto'
  }
  dom.style.maxWidth = '100%'
  dom.style.display = 'block'
  const align: string = attrs.textAlign
  const ml = attrs.indentLeft ?? 0
  const mr = attrs.indentRight ?? 0
  const before = attrs.spacingBefore ?? 0
  const after = attrs.spacingAfter ?? 0
  if (align === 'center') {
    dom.style.marginLeft = 'auto'
    dom.style.marginRight = 'auto'
  } else if (align === 'right') {
    dom.style.marginLeft = 'auto'
    dom.style.marginRight = `${mr}pt`
  } else {
    dom.style.marginLeft = `${ml}pt`
    dom.style.marginRight = `${mr}pt`
  }
  dom.style.marginTop = `${before}pt`
  dom.style.marginBottom = `${after}pt`
}

export const ArticlerImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null as number | null,
        parseHTML: (element) => widthFromTitle(element.getAttribute('title')),
        // Not rendered as an attribute — renderHTML turns it into a style.
        renderHTML: () => ({}),
      },
      // ── Block-level paragraph layout group (visible in the Properties panel
      //    as the image's "paragraph properties", #1234 / #2) ──
      textAlign: {
        default: null as string | null,
        parseHTML: (element) => alignFromTitle(element.getAttribute('title')),
        renderHTML: () => ({}),
      },
      spacingBefore: {
        default: null as number | null,
        parseHTML: (element) => spacingBeforeFromTitle(element.getAttribute('title')),
        renderHTML: () => ({}),
      },
      spacingAfter: {
        default: null as number | null,
        parseHTML: (element) => spacingAfterFromTitle(element.getAttribute('title')),
        renderHTML: () => ({}),
      },
      indentLeft: {
        default: null as number | null,
        parseHTML: (element) => indentLeftFromTitle(element.getAttribute('title')),
        renderHTML: () => ({}),
      },
      indentRight: {
        default: null as number | null,
        parseHTML: (element) => indentRightFromTitle(element.getAttribute('title')),
        renderHTML: () => ({}),
      },
      // Line-height multiplier (#1240). It has no meaning as a live CSS line
      // box on a block image (page view handles alignment / spacing / indent,
      // not line height), so it is storage-only here and only takes effect in
      // the DOCX export, where it rides on the wrapping paragraph.
      lineHeight: {
        default: null as number | null,
        parseHTML: (element) => lineHeightFromTitle(element.getAttribute('title')),
        renderHTML: () => ({}),
      },
    }
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          // The width rides in the markdown title slot ("w=480") — the ONLY
          // round-trippable carrier, since the dialect has no image-dimension
          // syntax. Writing it here (instead of relying on the default
          // serializer's node.attrs.title) keeps the width alive even when
          // the title attr itself is unset — e.g. right after a resize.
          //
          // A figure inserted from a viewer (graph / sketch / molecule / flow /
          // canvas) ALSO stores its SOURCE document id in the same slot as
          // "from=<docId>", and the block-level paragraph layout (align /
          // spacing / indent) as `a=` / `sb=` / `sa=` / `il=` / `ir=`. All
          // parts are preserved across re-serialisation: when a width is set
          // later, the source id and layout are re-read from the original
          // title attribute so the figure-link edge and styling survive a
          // resize (see `stripWidthFromTitle`).
          const title = titleFromAttrs(node)
          state.write(
            '![' + state.esc(node.attrs.alt || '') +
            '](' + state.esc(node.attrs.src || '') +
            (title ? ' "' + state.esc(title) + '"' : '') + ')',
          )
        },
      },
    }
  },

  renderHTML({ node }) {
    // The src is always a concrete URL (http(s) / data: / relative path).
    const attrs: Record<string, string> = { src: resolveFigureSrc(node.attrs.src) || '' }
    if (node.attrs.alt) attrs.alt = String(node.attrs.alt)
    // Block layout (width + alignment + spacing + indent) as inline CSS.
    attrs.style = imageBlockStyle(node.attrs)
    // title intentionally omitted from the DOM (storage-only, see above).
    return ['img', attrs]
  },

  addNodeView() {
    return ({ node }) => {
      // Page view: render the same `<img>` output as renderHTML.
      const dom = document.createElement('img')
      const applySrc = () => {
        const resolved = resolveFigureSrc(node.attrs.src)
        // Only set when we actually have a renderable URL. When the figure
        // bytes are still missing, resolveFigureSrc returns '' and we leave
        // the src untouched so no "failed to load image" error is raised.
        if (resolved) dom.src = resolved
      }
      applySrc()
      if (node.attrs.alt) dom.alt = String(node.attrs.alt)
      applyImageBlockLayout(dom, node.attrs)
      dom.className = 'ctt-articler-image'

      // Subscribe to the project store so a figure whose bytes arrive LATER
      // (async insert, project-load race) repaints the moment `figures[id]`
      // appears. Otherwise a transiently-missing attachment would stay blank
      // even after the data landed. The subscription is torn down on destroy.
      const rawSrc = node.attrs.src
      let unsub: (() => void) | null = null
      if (typeof rawSrc === 'string' && rawSrc.startsWith(FIGURE_PREFIX)) {
        const figId = rawSrc.slice(FIGURE_PREFIX.length)
        unsub = useProjectStore.subscribe((state, prev) => {
          if (state.figures[figId] !== prev.figures[figId]) applySrc()
        })
      }

      // Double-click → jump back to the source document this figure was
      // exported from (graph / sketch / molecule / flow / canvas). The source
      // id is carried in the markdown title slot as `from=<docId>`; when it is
      // absent (a plain pasted image) the image stays inert. The lookup goes
      // through the live project store so a doc renamed/moved since insertion
      // still resolves, mirroring the WikiLink node's click navigation.
      const fromId = sourceDocIdFromTitle(node.attrs.title)
      if (fromId) {
        const srcDoc = useProjectStore.getState().docs[fromId]
        if (srcDoc) {
          dom.style.cursor = 'pointer'
          dom.dataset.figureLink = fromId
          dom.title = `双击跳转到来源文档：${srcDoc.name}`
          dom.addEventListener('dblclick', (e) => {
            e.preventDefault()
            const live = useProjectStore.getState().docs[fromId]
            if (live) useWorkspaceStore.getState().openDoc(live)
          })
        }
      }
      return {
        dom,
        destroy() {
          if (unsub) unsub()
        },
      }
    }
  },
})

// Re-exported so callers (e.g. the toolbar) can extend further if needed.
export default ArticlerImage
