/**
 * Custom CodeMirror image field for the Articler source editor.
 *
 * The bundled `codemirror-live-markdown` `imageField()` cannot render Articler
 * figures: it feeds the raw markdown `src` — an `attachment:<id>` token (#1233)
 * — straight into `new Image().src`, the browser fails to load that scheme, and
 * the widget falls back to the "Failed to load image" placeholder. The library
 * exposes no src-injection hook (only `maxWidth / showAlt / showLoading /
 * errorPlaceholder / basePath`), so we replicate its image widget here but
 * resolve `attachment:` → data URL through the project store's
 * `resolveFigureSrc` before loading. This mirrors the page-mode TipTap
 * NodeView, which resolves the same token at render time.
 *
 * `shouldShowSource` + `mouseSelectingField` + `collapseOnSelectionFacet` are
 * reused from the library so the "show raw markdown while the caret sits on the
 * line / while drag-selecting" behaviour is identical to the rest of the source
 * editor.
 */
import { Decoration, EditorView, WidgetType, ViewPlugin, type DecorationSet } from '@codemirror/view'
import { StateField, StateEffect, type EditorState, type Range } from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'
import {
  shouldShowSource,
  mouseSelectingField,
  collapseOnSelectionFacet,
} from 'codemirror-live-markdown'
import { useProjectStore, resolveFigureSrc, FIGURE_PREFIX } from '../../store/projectStore'

export interface ImageFieldOptions {
  maxWidth?: string
  showAlt?: boolean
  errorPlaceholder?: string
}

interface ImageData {
  src: string
  alt: string
  title: string
}

const IMAGE_RE = /^!\[([^\]]*)\]\((.+?)(?:\s+["']([^"']+)["'])?\)$/

/** Parse `![alt](src "title")` — same grammar as the library's parser. */
export function parseImageSyntax(text: string): ImageData | null {
  const m = IMAGE_RE.exec(text)
  if (!m) return null
  const [, alt, src, title] = m
  return { src, alt, title: title ?? '' }
}

/**
 * Resolve the src the widget should actually load. `attachment:<id>` → the
 * stored data URL (#1233); anything else passes through. Returns '' when the
 * figure bytes are not yet available, which the widget renders as the error
 * placeholder rather than a broken-image flash — matching the page-mode
 * NodeView contract.
 */
export function resolveImageSrc(src: string): string {
  if (src.startsWith(FIGURE_PREFIX)) return resolveFigureSrc(src) || ''
  return src
}

// Local load helper (replaces the library's `loadImage`, which hard-codes the
// raw `attachment:` token). Uses the real `Image` so it works in the browser;
// tests override `globalThis.Image` to resolve synchronously.
function loadResolved(src: string): Promise<{ src: string; loaded: boolean }> {
  const resolved = resolveImageSrc(src)
  if (!resolved) return Promise.resolve({ src, loaded: false })
  return new Promise((resolve) => {
    const img = new Image()
    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      resolve({ src: resolved, loaded: ok })
    }
    img.onload = () => finish(true)
    img.onerror = () => finish(false)
    img.src = resolved
  })
}

const refreshEffect = StateEffect.define<null>()

export class ImageWidget extends WidgetType {
  constructor(
    readonly data: ImageData,
    readonly opts: Required<ImageFieldOptions>,
  ) {
    super()
  }
  eq(other: ImageWidget): boolean {
    return (
      other.data.src === this.data.src &&
      other.data.alt === this.data.alt &&
      other.data.title === this.data.title
    )
  }
  toDOM(): HTMLElement {
    const { src, alt, title } = this.data
    const container = document.createElement('div')
    container.className = 'cm-image-widget'
    loadResolved(src).then((result) => {
      if (result.loaded) {
        const img = document.createElement('img')
        img.src = result.src
        img.alt = alt
        img.title = title || ''
        img.style.maxWidth = this.opts.maxWidth
        img.draggable = false
        container.appendChild(img)
        if (this.opts.showAlt && alt) {
          const altEl = document.createElement('div')
          altEl.className = 'cm-image-alt'
          altEl.textContent = alt
          container.appendChild(altEl)
        }
      } else {
        const error = document.createElement('div')
        error.className = 'cm-image-error'
        error.innerHTML = `<span class="cm-image-error-icon">⚠</span><span>${this.opts.errorPlaceholder}</span>`
        container.appendChild(error)
      }
    })
    return container
  }
  ignoreEvent(): boolean {
    return false
  }
}

function build(state: EditorState, opts: Required<ImageFieldOptions>): DecorationSet {
  const decorations: Range<Decoration>[] = []
  const isDrag = state.field(mouseSelectingField, false)
  syntaxTree(state).iterate({
    enter: (node) => {
      if (node.name !== 'Image') return
      const from = node.from
      const to = node.to
      const text = state.doc.sliceString(from, to)
      const data = parseImageSyntax(text)
      if (!data) return
      const isTouched = shouldShowSource(state, from, to)
      if (!isTouched && !isDrag) {
        decorations.push(
          Decoration.replace({ widget: new ImageWidget(data, opts), block: true }).range(from, to),
        )
      } else {
        const line = state.doc.lineAt(from)
        decorations.push(Decoration.line({ class: 'cm-image-source' }).range(line.from))
      }
    },
  })
  decorations.sort((a, b) => a.from - b.from)
  return Decoration.set(decorations, true)
}

/**
 * Drop-in replacement for the library's `imageField()` that resolves
 * `attachment:` figures through the project store so source-mode images load.
 * Reuses the library's `shouldShowSource` / `mouseSelectingField` so the
 * caret-on-line "show markdown" behaviour is unchanged.
 */
export function cmImageField(options: ImageFieldOptions = {}) {
  const opts: Required<ImageFieldOptions> = {
    maxWidth: options.maxWidth ?? '100%',
    showAlt: options.showAlt ?? true,
    errorPlaceholder: options.errorPlaceholder ?? 'Failed to load image',
  }
  return StateField.define({
    create: (state) => build(state, opts),
    update: (deco, tr) => {
      if (tr.docChanged || tr.reconfigured || tr.selection) return build(tr.state, opts)
      if (tr.effects.some((e) => e.is(refreshEffect))) return build(tr.state, opts)
      const isDragging = tr.state.field(mouseSelectingField, false)
      const wasDragging = tr.startState.field(mouseSelectingField, false)
      if (wasDragging && !isDragging) return build(tr.state, opts)
      if (isDragging) return deco
      return deco
    },
    provide: (f) => EditorView.decorations.from(f),
  })
}

/**
 * View plugin: when figure bytes land (or change) in the project store, poke
 * the image field to re-resolve any `attachment:` sources — so a figure
 * inserted in page mode (or arriving asynchronously) repaints the moment its
 * data exists, mirroring the page-mode NodeView store subscription. Guarded so
 * only a real `figures` reference change dispatches, avoiding cascades on
 * unrelated store edits.
 */
export const cmImageStoreSync = ViewPlugin.fromClass(
  class {
    private last = useProjectStore.getState().figures
    private unsub: () => void
    constructor(readonly view: EditorView) {
      this.unsub = useProjectStore.subscribe((s) => {
        if (s.figures !== this.last) {
          this.last = s.figures
          this.view.dispatch({ effects: refreshEffect.of(null) })
        }
      })
    }
    destroy() {
      this.unsub()
    }
  },
)
