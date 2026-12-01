/**
 * Articler page mode — Word-style WYSIWYG with automatic pagination (#1109).
 *
 * ## Architecture (single continuous editor + paged underlay)
 * The prose lives in `doc.mdText` (source of truth) and is edited in ONE
 * continuous TipTap editor — typing, the caret and IME composition are never
 * disturbed by pagination. Paging is *visual*, Word-Online style:
 *
 *   • `pagination.ts` measures the flow's top-level blocks and pushes any
 *     block that would cross the page bottom to the next page (a computed
 *     `margin-top` "seam");
 *   • an underlay paints one paper rectangle per page behind the flow;
 *   • the paper container's height is `pages × pageH + (pages−1) × gap`, so
 *     typing at the bottom of a full page produces a NEW sheet instead of
 *     stretching the current one (the #1109 bug report).
 *
 * Manual page breaks (`---` lines, `ArticleLayout.pageBreakOnHr`) force a
 * page break after the `<hr>` block; automatic seams handle everything else.
 * Multi-column pages (`layout.columns > 1`) skip auto-pagination — CSS
 * columns make per-block flow measurement meaningless — and fall back to the
 * old grow-with-content behaviour.
 *
 * ## Commit loop
 * Markdown is read back (`storage.markdown.getMarkdown()`) on a 400 ms
 * debounce (or blur/unmount) and committed upward. `text` changes that did
 * NOT come from this editor (e.g. the page-break fallback in `Articler.tsx`)
 * are pushed back into the editor via `setContent`.
 *
 * ## Chrome (Task #1137/#1139)
 * This file owns the *paper* only. The formatting tools live in the top menu
 * bar (`ArticlerToolbar`) and the page geometry in the status bar's Page
 * button — both rendered by `Articler.tsx` inside `ViewerFrame`. The host
 * talks back upward through:
 *   - `onActiveEditorChange` — which TipTap editor owns the caret (tool host).
 *   - `onPageCountChange` — the live page count for the Outliner / doc info.
 *   - `apiRef` — imperative handle (`scrollToPage` / `scrollToHeading` /
 *     `insertPageBreak`); navigation must not re-render the editor.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type CSSProperties,
} from 'react'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { followExternalLink } from './pageLinks'
import { useT } from '../../i18n'
import type { ArticleLayout } from '../../types'
import { buildExtensions } from './extensions'
import type { AskPrompt } from './toolHost'
import {
  insertLiteralText,
  copyAsMarkdown,
  pasteAsMarkdown,
  pasteFromClipboard,
  copySelection,
} from './clipboard'
import { computePageLayout, measureProseFlow, layoutSignature } from './pagination'
import 'katex/dist/katex.min.css'

/**
 * Seam spacer decorations (#1109). The page seam is a PM widget — ProseMirror
 * re-creates its DOM whenever it rebuilds a block, so the seam survives DOM
 * rebuilds that would wipe a hand-written inline style. The plugin state is a
 * DecorationSet replaced wholesale via `setMeta`; between replacements it
 * maps through transactions so the seam follows its block while typing.
 */
const seamKey = new PluginKey('cttPageSeams')
const seamPlugin = new Plugin({
  key: seamKey,
  state: {
    init: () => DecorationSet.empty,
    apply(tr, old) {
      const meta = tr.getMeta(seamKey)
      if (meta) {
        return meta as DecorationSet
      }
      const mapped = old.map(tr.mapping, tr.doc)
      return mapped
    },
  },
  props: {
    decorations: (state) => seamKey.getState(state),
  },
})

/** Canonical manual page-break separator (blank-line padded, idiomatic MD). */
export const ARTICLE_PAGE_SEP = '\n\n---\n\n'
/**
 * A page boundary is a line whose only content is `---` (surrounding spaces
 * tolerated). We anchor on the line END via lookahead rather than requiring a
 * following newline, so a break inserted at the very end of the document —
 * where the serialiser emits `…\n\n---` with no trailing `\n` — still splits.
 */
const PAGE_BREAK_RE = /\r?\n[ \t]*---[ \t]*(?=\r?\n|$)/

/** ATX heading, e.g. `## Results`. */
const HEADING_RE = /^(#{1,6})[ \t]+(.+?)[ \t]*$/

/** Debounce before the page's markdown is read back + committed upward. */
const COMMIT_DEBOUNCE_MS = 400
/** Debounce for the pagination pass (layout reads are not free). */
const PAGINATE_DEBOUNCE_MS = 120
/** Visual gap between consecutive sheets (the grey seam). */
const PAGE_GAP = 36

const PAGE_PX: Record<string, { w: number; h: number }> = {
  A4: { w: 794, h: 1123 }, // 210×297 mm @ 96 dpi
  Letter: { w: 816, h: 1056 }, // 8.5×11 in @ 96 dpi
}
const mm2px = (mm: number) => Math.round((mm * 96) / 25.4)

const trimBlank = (s: string) => s.replace(/^[\r\n]+/, '').replace(/[\r\n]+$/, '')

// ─── Shared markdown helpers (also used by Articler.tsx's Outliner) ─────────

/** Split the raw markdown into page slices on a standalone `---` line. */
export function splitArticlePages(text: string, pageBreakOnHr: boolean): string[] {
  if (!pageBreakOnHr) return [text]
  return text.split(PAGE_BREAK_RE).map(trimBlank)
}

export interface ArticleHeading {
  level: number
  text: string
}

/**
 * ATX headings from the markdown source, in document order.
 * Fenced code blocks are skipped so a `# comment` inside ```…``` is not
 * mistaken for a section title.
 */
export function parseArticleHeadings(text: string): ArticleHeading[] {
  const out: ArticleHeading[] = []
  let fence = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (/^(```|~~~)/.test(line)) {
      fence = !fence
      continue
    }
    if (fence) continue
    const m = HEADING_RE.exec(line)
    if (m) out.push({ level: m[1].length, text: m[2].trim() })
  }
  return out
}

/** Read the current markdown out of a TipTap editor (tiptap-markdown storage). */
function getMd(editor: Editor | null): string {
  if (!editor) return ''
  try {
    return ((editor.storage as unknown as { markdown: { getMarkdown(): string } }).markdown
      .getMarkdown() ?? '') as string
  } catch {
    return ''
  }
}

/**
 * Plain text is inserted *literally* via `insertLiteralText` (one paragraph
 * per line — see ./clipboard.ts). The Markdown serializer's `esc` then
 * re-escapes the markers on the way out (`#`→`\#`, `*`→`\*`, `|`→`\|`, …),
 * keeping the page view and the source view consistent (see the 2026-09-28
 * user report). HTML on the clipboard is left to the default handler (so
 * "paste from a webpage" still formats).
 */

/**
 * Imperative handle a page/source editor publishes for the surrounding chrome
 * (Outliner navigation + the toolbox's page-break button). Held in a ref so
 * navigation never triggers a re-render of the editors.
 */
export interface ArticlerApi {
  /** Scroll the page viewport to page `index` (0-based). Page mode only. */
  scrollToPage?: (index: number) => void
  /** Scroll to the heading whose text matches. */
  scrollToHeading?: (text: string) => void
  /** Insert a manual page break at the caret. */
  insertPageBreak: () => void
  /** Put the caret back in the editor. */
  focus?: () => void
}

// ─── Margin corner marks (Word-style #1109) ─────────────────────────────────

/**
 * Word-style corner marks: each L sits INSIDE its margin quadrant with the
 * two inner edges hugging the content-area boundary, so the L opens AWAY
 * from the content (matching Word). They live in the pointer-events:none
 * underlay, so they never intercept clicks; zoom scaling comes free because
 * the underlay lives inside the zoomed wrapper.
 */
const CORNER_LEN = 12 // px — stroke length of each L
const CORNER_COLOR = '#a6a6a6'
function MarginCorners({ pad }: { pad: { top: number; right: number; bottom: number; left: number } }) {
  // Clamp so the L still fits when a margin is narrower than the stroke.
  const t = Math.min(pad.top, CORNER_LEN)
  const r = Math.min(pad.right, CORNER_LEN)
  const b = Math.min(pad.bottom, CORNER_LEN)
  const l = Math.min(pad.left, CORNER_LEN)
  const box: CSSProperties = {
    position: 'absolute',
    width: CORNER_LEN,
    height: CORNER_LEN,
    boxSizing: 'border-box', // borders draw inside the 12×12 box → exact edges
    pointerEvents: 'none',
  }
  const line = `1px solid ${CORNER_COLOR}`
  return (
    <>
      <div style={{ ...box, top: pad.top - t, left: pad.left - l, borderRight: line, borderBottom: line }} />
      <div style={{ ...box, top: pad.top - t, right: pad.right - r, borderLeft: line, borderBottom: line }} />
      <div style={{ ...box, bottom: pad.bottom - b, left: pad.left - l, borderRight: line, borderTop: line }} />
      <div style={{ ...box, bottom: pad.bottom - b, right: pad.right - r, borderLeft: line, borderTop: line }} />
    </>
  )
}

// ─── The paper (single continuous editor + paged underlay) ──────────────────

interface PageProps {
  initialContent: string
  placeholder: string
  pageW: number
  pageH: number
  pad: { top: number; right: number; bottom: number; left: number }
  columns: number
  pageBreakOnHr: boolean
  onChange: (md: string) => void
  onActivate: (editor: Editor) => void
  onReady: (editor: Editor | null) => void
  onFlush: () => void
  onPageCountChange?: (pages: number) => void
  /** First block of every page, refreshed by the pagination pass. */
  pageStartsRef: MutableRefObject<HTMLElement[]>
  /** Right-click → open the clipboard context menu for this page's editor. */
  onContextMenu?: (x: number, y: number, editor: Editor) => void
  /** Host inline prompt (replaces window.prompt) — feeds Mod-K / Alt-= . */
  ask?: AskPrompt
}

function PageEditor({
  initialContent,
  placeholder,
  pageW,
  pageH,
  pad,
  columns,
  pageBreakOnHr,
  onChange,
  onActivate,
  onReady,
  onFlush,
  onPageCountChange,
  pageStartsRef,
  onContextMenu,
  ask,
}: PageProps) {
  const extensions = useMemo(() => buildExtensions(placeholder, { ask }), [placeholder, ask])

  // Markdown that came OUT of this editor — external `text` changes are
  // detected by comparing against it (see the sync effect below).
  const lastOwn = useRef(initialContent)
  const contentH = pageH - pad.top - pad.bottom

  const editor = useEditor(
    {
      extensions,
      content: initialContent,
      // Pure "Word-like" input: markdown auto-format input rules are OFF, so
      // typing `# ` / `> ` / `- ` / `**` etc. stays literal text instead of
      // being swallowed into a node. The markdown serializer still escapes
      // leading markers (prosemirror-markdown `esc`), so the page-view text
      // `# 一级标题` serialises to `\# 一级标题` and round-trips consistently
      // with the source view. Formatting is done via the toolbar (commands,
      // which don't depend on input rules). See user request 2026-09-27 (B).
      enableInputRules: false,
      editorProps: {
        attributes: {
          class: 'ctt-article-prose',
          spellcheck: 'true',
          // `position: relative` lifts the flow above the paged underlay and
          // makes it the blocks' offsetParent — pagination coordinates are
          // prose-relative by construction then.
          // `display: flow-root` is LOAD-BEARING for pagination (#1190): the
          // pagination model assumes the prose's top == the first page's
          // content top (the paper's padding-top). Without a BFC the first
          // block's margin-top collapses THROUGH the prose and displaces its
          // border box by that margin (e.g. an H1's 30.8px) — every block
          // then renders ~31px lower than the model, so a block near the page
          // bottom "fits" per offsetTop/offsetHeight while its last line
          // visibly hangs below the margin corner marks (user report: plain
          // text AND math blocks crossing the bottom marks). flow-root turns
          // the prose into a BFC, pins its top to the content top, and keeps
          // the first block's margin INSIDE the flow at the same visual spot.
          style: `min-height:${contentH}px;position:relative;z-index:1;display:flow-root`,
        },
        // Contenteditable suppresses native <a> navigation, and the Link
        // extension runs with `openOnClick: false` (its clickHandler would
        // fight text editing), so without this a plain click on an external
        // link does nothing. Follow http(s) links here — reading beats
        // caret-placement; the text is still editable from any other point.
        // See ./pageLinks for the rules + its headless verification.
        handleClick: (_view, _pos, event) => followExternalLink(event),
        // Paste: plain text → inserted literally (one paragraph per line) so
        // pasted Markdown shows as literal text, not rendered. Rich HTML on
        // the clipboard falls through to the default handler (paste from a
        // webpage still formats). See `pastePlainTextLiterally`.
        handlePaste: (view, event) => {
          const data = event.clipboardData
          if (!data) return false
          if (Array.from(data.types).includes('text/html')) return false
          const text = data.getData('text/plain')
          if (!text) return false
          return insertLiteralText(view, text)
        },
      },
      // `onCreate` also activates: the paper becomes the toolbox's target the
      // moment it mounts, so the bar is usable before the user clicks into it.
      onCreate: ({ editor: e }) => {
        onReady(e)
        onActivate(e)
      },
      onDestroy: () => onReady(null),
      onFocus: ({ editor: e }) => onActivate(e),
      onBlur: () => onFlush(),
      onUpdate: ({ editor: e, transaction }) => {
        // Seam-decoration transactions are pagination bookkeeping: the content
        // is unchanged, and re-scheduling on them would loop forever.
        if (transaction.getMeta(seamKey)) return
        const md = getMd(e)
        lastOwn.current = md
        onChange(md)
      },
    },
    [],
  )

  // ── Pagination (#1109) ──────────────────────────────────────────────────
  // The flow is one continuous editable document; the paginator paints pages
  // behind it. Re-runs on doc updates, flow resizes and geometry changes.
  const [pages, setPages] = useState(1)
  /** Pages whose sheet is stretched across the gap by an oversized block. */
  const [overflows, setOverflows] = useState<number[]>([])
  const [colHeight, setColHeight] = useState<number | null>(null)
  const sigRef = useRef('')
  const wrapRef = useRef<HTMLDivElement>(null)

  const runPagination = useCallback(() => {
    const prose = wrapRef.current?.querySelector<HTMLElement>('.ctt-article-prose')
    // isDestroyed: a queued microtask can outlive the component (microtasks
    // cannot be cancelled like timers) — dispatching into a dead view throws.
    if (!prose || !editor || editor.isDestroyed) return
    if (columns > 1) {
      // Multi-column flows can't be measured per block — keep the old
      // grow-with-content behaviour on a single sheet (no seam decorations).
      if (sigRef.current !== 'cols') {
        sigRef.current = 'cols'
        editor.view.dispatch(editor.state.tr.setMeta(seamKey, DecorationSet.empty))
        pageStartsRef.current = []
        setPages(1)
        setColHeight(Math.max(pageH, prose.scrollHeight + pad.top + pad.bottom))
      }
      return
    }
    // 1. Clear any seams first — PM applies decoration changes synchronously
    //    inside dispatch, so the offsets below are measured on a SEAM-FREE
    //    flow. (Measuring with seams present and subtracting them is
    //    self-referential and never converges — see pagination.ts.)
    editor.view.dispatch(editor.state.tr.setMeta(seamKey, DecorationSet.empty))
    // 2. Measure the seam-free flow and compute.
    const { blocks, elements, hrAfter } = measureProseFlow(prose)
    const layout = computePageLayout(
      blocks,
      { contentH, pageH, gap: PAGE_GAP },
      pageBreakOnHr ? hrAfter : [],
    )
    // 3. (Re)apply the seam decorations — even when the layout is unchanged,
    //    step 1 may have just cleared them.
    pageStartsRef.current = layout.seams.map((s) => elements[s.index])
    const decorations = DecorationSet.create(
      editor.state.doc,
      layout.seams
        .map((s) => {
          // Widget spacer, positioned by DOC ARITHMETIC: the doc position of
          // block k's start is the sum of the previous blocks' nodeSize. Two
          // constraints shape this:
          //  • never `posAtDOM` — its DOM→doc round-trip mis-attached the
          //    spacer INSIDE a paragraph, stranding the page's content in the
          //    bottom margin (#1184-z round 1);
          //  • never `Decoration.node` attrs — NodeViews without `update()`
          //    (mathBlock, callout) silently ignore them, so the block never
          //    moved at all and the next page's first line landed deep in the
          //    top margin (#1184-z round 2). An independent widget element
          //    works for every block type; at a top-level block boundary PM
          //    renders it as a direct child of the prose flow.
          // The trailing placeholder paragraph is popped from `elements` but
          // sits at the doc's end, so index k here and in `elements` agree.
          const doc = editor.state.doc
          if (s.index >= doc.childCount) return null
          let nodeStart = 0
          for (let k = 0; k < s.index; k++) nodeStart += doc.child(k).nodeSize
          return Decoration.widget(
            nodeStart,
            () => {
              const spacer = document.createElement('div')
              spacer.className = 'ctt-page-seam'
              spacer.style.height = `${s.margin}px`
              return spacer
            },
            { side: -1, key: `seam-${s.index}-${s.margin}` },
          )
        })
        .filter((d): d is Decoration => d !== null),
    )
    editor.view.dispatch(editor.state.tr.setMeta(seamKey, decorations))
    // 4. Only propagate page-count changes to React (avoids render churn).
    const sig = layoutSignature(layout)
    if (sig !== sigRef.current) {
      sigRef.current = sig
      setPages(layout.pages)
      setOverflows(layout.overflowPages)
      setColHeight(null)
    }
  }, [editor, columns, contentH, pageH, pageBreakOnHr, pad.top, pad.bottom, pageStartsRef])

  // Debounced trigger — pagination reads layout, so don't run it per keystroke.
  const timer = useRef<number | null>(null)
  const schedule = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      timer.current = null
      runPagination()
    }, PAGINATE_DEBOUNCE_MS)
  }, [runPagination])

  // Fast trigger for block insertions/deletions (Enter, block deletes, content
  // echo). Runs pagination in a MICROTASK: microtasks drain when the current
  // task's stack unwinds but BEFORE the browser's rendering steps, so the seam
  // transaction lands in the same frame as the edit — an overflowing block is
  // never painted. A 0ms timer also runs outside the dispatch, but the browser
  // is free to paint between the keydown task and the timer task, which shows
  // the unpaginated overflow for a frame or two (visible flicker; measured
  // ~9 overflow frames per Enter under 6x CPU throttle). The microtask is
  // uncancellable — dedupe with a flag instead of clearing it.
  const fastQueued = useRef(false)
  const queueFastPagination = useCallback(() => {
    // Cancel any pending debounced run: the microtask supersedes it.
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
    if (fastQueued.current) return
    fastQueued.current = true
    queueMicrotask(() => {
      fastQueued.current = false
      runPagination()
    })
  }, [runPagination])

  useEffect(() => {
    if (!editor) return
    // Seam decorations live in a dedicated PM plugin (see seamPlugin above).
    editor.registerPlugin(seamPlugin)
    schedule()
    const onDocUpdate = ({ transaction }: { transaction: Transaction }) => {
      if (transaction.getMeta(seamKey)) return
      // Top-level block insertions/deletions (Enter, math/table/hr insertion,
      // block deletes) repaginate immediately: the normal debounced path
      // leaves the freshly inserted block visually crossing the page bottom
      // for the debounce window, which reads as "text beyond the page
      // margins". The re-run must still be DEFERRED out of this update
      // event — dispatching the seam transaction re-entrantly from inside
      // dispatchTransaction loses it nondeterministically (observed: the
      // seam silently never applied). A microtask drains after the current
      // dispatch settles — outside the re-entrancy window and before paint.
      // Typing inside a block keeps the childCount stable → debounced path.
      if (transaction.before.childCount !== transaction.doc.childCount) {
        queueFastPagination()
        return
      }
      schedule()
    }
    editor.on('update', onDocUpdate)
    editor.on('create', schedule)
    // Font swap changes block heights (CJK faces land late).
    void document.fonts?.ready.then(schedule)
    const prose = wrapRef.current?.querySelector<HTMLElement>('.ctt-article-prose')
    let ro: ResizeObserver | undefined
    if (prose && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(schedule)
      ro.observe(prose)
    }
    return () => {
      editor.unregisterPlugin(seamKey)
      editor.off('update', onDocUpdate)
      editor.off('create', schedule)
      ro?.disconnect()
      if (timer.current !== null) window.clearTimeout(timer.current)
      fastQueued.current = false
    }
  }, [editor, schedule, queueFastPagination])

  // Re-run when the geometry itself changes (page size / margins / breaks).
  useEffect(() => {
    schedule()
  }, [schedule, pageH, pad.top, pad.bottom, pageBreakOnHr, columns])

  useEffect(() => {
    onPageCountChange?.(pages)
  }, [pages, onPageCountChange])

  // External `text` edits (e.g. the page-break fallback in Articler.tsx when
  // no editor is mounted yet) must land in the editor. Own edits round-trip
  // through `lastOwn` and are skipped. A re-set content also re-paginates.
  const text = initialContent
  useEffect(() => {
    if (!editor) return
    // The commit path trims blank lines (`trimBlank`) before writing upward,
    // so the echoed text can differ from `lastOwn` by trailing newlines alone
    // (e.g. the markdown serializer emits `$$\n` for an empty math block).
    // Rebuilding the doc for that would drop ALL seam decorations (widgets
    // map away through the full replace) and leave the flow unpaginated for
    // the re-apply window — treat a whitespace-only diff as our own echo.
    if (text !== lastOwn.current && text !== trimBlank(lastOwn.current)) {
      lastOwn.current = text
      try {
        editor.commands.setContent(text, false)
      } catch {
        /* ignore parse failures */
      }
      // A full setContent REPLACES the doc — widget decorations mapped
      // through the replace are dropped, so the rebuilt flow renders
      // seam-free (unpaginated) until the next pass. Re-paginate in a
      // microtask instead of the 120ms debounce — outside the dispatch,
      // before paint, imperceptible.
      queueFastPagination()
    }
  }, [editor, text, schedule, runPagination, queueFastPagination])

  return (
    <div
      ref={wrapRef}
      className="ctt-article-page"
      data-page-index={0}
      onContextMenu={(e) => {
        if (!editor || !onContextMenu) return
        e.preventDefault()
        onContextMenu(e.clientX, e.clientY, editor)
      }}
      style={{
        width: pageW,
        margin: '0 auto',
        position: 'relative',
        boxSizing: 'border-box',
        // The underlay paints the sheets; the container just reserves the
        // exact paged height so the scroll area stops growing per keystroke.
        height:
          columns > 1
            ? undefined
            : pages * pageH + Math.max(0, pages - 1) * PAGE_GAP,
        minHeight: columns > 1 ? colHeight ?? pageH : pageH,
        padding: `${pad.top}px ${pad.right}px ${pad.bottom}px ${pad.left}px`,
      }}
    >
      {/* Paged underlay: one paper rectangle per page. */}
      <div
        className="ctt-page-underlay"
        style={{
          position: 'absolute',
          inset: 0,
          overflow: 'hidden',
          borderRadius: 2,
          zIndex: 0,
          pointerEvents: 'none',
        }}
      >
        {Array.from({ length: pages }, (_, k) => (
          <div
            key={k}
            style={{
              position: 'absolute',
              top: k * (pageH + PAGE_GAP),
              left: 0,
              right: 0,
              // An oversized block spanning this page's bottom stretches the
              // paper across the grey gap, so its tail stays on white instead
              // of floating on the background between two sheets.
              height: overflows.includes(k) ? pageH + PAGE_GAP : pageH,
              background: '#fff',
              color: '#1a1a1a',
              boxShadow: '0 2px 12px rgba(0,0,0,0.16)',
              borderRadius: 2,
            }}
          >
            {/* Word-style margin corner marks: an L at each corner of the
                sheet's content area (the margin boundary). Purely visual —
                the underlay is pointer-events:none. */}
            <MarginCorners pad={pad} />
          </div>
        ))}
      </div>
      <EditorContent editor={editor} />
    </div>
  )
}

// ─── Host ────────────────────────────────────────────────────────────────────

interface ArticlerPageEditorProps {
  docId: string
  text: string
  layout: ArticleLayout
  onCommit: (next: string) => void
  /** Published imperative handle (navigation + page break). */
  apiRef?: MutableRefObject<ArticlerApi | null>
  /** Zoom factor for the paper (1 = 100%). */
  zoom?: number
  /** Cmd/Ctrl+wheel / trackpad pinch over the paper → zoom delta (raw deltaY). */
  onZoomWheel?: (deltaY: number) => void
  /** Which TipTap editor owns the caret (drives the left toolbox). */
  onActiveEditorChange?: (editor: Editor | null) => void
  /** Live page count for the Outliner / document info (#1109). */
  onPageCountChange?: (pages: number) => void
  /** Host inline prompt (replaces window.prompt) — feeds Mod-K / Alt-= . */
  ask?: AskPrompt
}

export default function ArticlerPageEditor({
  docId,
  text,
  layout,
  onCommit,
  apiRef,
  zoom = 1,
  onZoomWheel,
  onActiveEditorChange,
  onPageCountChange,
  ask,
}: ArticlerPageEditorProps) {
  const t = useT()
  const placeholder = t('articler.empty')

  // ── Right-click clipboard context menu (Tasks #1146–#1149) ────────────────
  // One fixed-position menu per host; `PageEditor` reports the caret's editor
  // and cursor coordinates via `onContextMenu`. Closing happens on any click
  // outside (backdrop), Escape, or scroll.
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; editor: Editor } | null>(null)
  const closeCtx = useCallback(() => setCtxMenu(null), [])
  const openCtx = useCallback(
    (x: number, y: number, editor: Editor) => setCtxMenu({ x, y, editor }),
    [],
  )
  useEffect(() => {
    if (!ctxMenu) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeCtx()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ctxMenu, closeCtx])
  const ctxCopy = useCallback(() => {
    if (ctxMenu) copySelection(ctxMenu.editor)
    closeCtx()
  }, [ctxMenu, closeCtx])
  const ctxCopyMd = useCallback(() => {
    if (ctxMenu) void copyAsMarkdown(ctxMenu.editor)
    closeCtx()
  }, [ctxMenu, closeCtx])
  const ctxPaste = useCallback(() => {
    if (ctxMenu) void pasteFromClipboard(ctxMenu.editor)
    closeCtx()
  }, [ctxMenu, closeCtx])
  const ctxPasteMd = useCallback(() => {
    if (ctxMenu) void pasteAsMarkdown(ctxMenu.editor)
    closeCtx()
  }, [ctxMenu, closeCtx])

  const scrollRef = useRef<HTMLDivElement>(null)
  /** Live mirrors read by the imperative api (never stale, never re-render). */
  const editorRef = useRef<Editor | null>(null)
  const pageStartsRef = useRef<HTMLElement[]>([])

  // Latest markdown (kept outside React to avoid re-render storms).
  const latest = useRef<string>(text)
  const lastCommitted = useRef<string>(text)
  const timer = useRef<number | null>(null)
  const onCommitRef = useRef(onCommit)
  onCommitRef.current = onCommit

  const [activeEditor, setActiveEditor] = useState<Editor | null>(null)

  const activate = useCallback((e: Editor) => {
    editorRef.current = e
    setActiveEditor((prev) => (prev === e ? prev : e))
  }, [])

  const register = useCallback((e: Editor | null) => {
    editorRef.current = e
  }, [])

  // Push the caret-owning editor up so the toolbox can bind to it.
  useEffect(() => {
    onActiveEditorChange?.(activeEditor)
  }, [activeEditor, onActiveEditorChange])

  // Cmd/Ctrl + wheel (and trackpad pinch, which Chromium reports as ctrlKey
  // wheel events) zooms the paper. React's onWheel handler is passive, so a
  // native listener with {passive:false} is required to preventDefault and
  // keep the browser's own page-zoom out of the way.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      onZoomWheel?.(e.deltaY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [onZoomWheel])

  /** Commit upward, skipping no-op writes (prevents loops). */
  const flush = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
    const joined = trimBlank(latest.current)
    if (joined === lastCommitted.current) return
    lastCommitted.current = joined
    onCommitRef.current(joined)
  }, [])

  const handleSliceChange = useCallback(
    (md: string) => {
      latest.current = md
      if (timer.current !== null) window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => {
        timer.current = null
        flush()
      }, COMMIT_DEBOUNCE_MS)
    },
    [flush],
  )

  // Flush any pending edit when leaving page mode.
  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current)
        timer.current = null
        flush()
      }
    },
    [flush],
  )

  // Publish the imperative handle once; every method reads live refs.
  useEffect(() => {
    if (!apiRef) return
    apiRef.current = {
      scrollToPage: (index: number) => {
        const start = pageStartsRef.current[index]
        if (start) {
          start.scrollIntoView({ block: 'start', behavior: 'smooth' })
        } else if (index === 0) {
          scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
        }
      },
      scrollToHeading: (heading: string) => {
        const wrap = scrollRef.current
        if (!wrap) return
        const hit = Array.from(wrap.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')).find(
          (h) => (h.textContent ?? '').trim() === heading,
        )
        hit?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      },
      insertPageBreak: () => {
        const ed = editorRef.current
        if (!ed) return
        try {
          ed.chain().focus().setHorizontalRule().run()
        } catch {
          /* ignore */
        }
      },
      focus: () => editorRef.current?.commands.focus(),
    }
    return () => {
      apiRef.current = null
    }
  }, [apiRef])

  const size = PAGE_PX[layout.pageSize] ?? PAGE_PX.A4
  const pad = {
    top: mm2px(layout.margins.top),
    right: mm2px(layout.margins.right),
    bottom: mm2px(layout.margins.bottom),
    left: mm2px(layout.margins.left),
  }

  const handleCountChange = useCallback(
    (n: number) => onPageCountChange?.(n),
    [onPageCountChange],
  )

  return (
    <>
      <div
        ref={scrollRef}
        className="ctt-art-page-scroll"
        data-doc-id={docId}
        onScroll={closeCtx}
        style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '20px 16px' }}
      >
        {/* `zoom` (not transform: scale) so the scaled paper still contributes
            its real size to the scroll area — the scrollbar stays correct. */}
        <div style={{ zoom }}>
          <PageEditor
            initialContent={text}
            placeholder={placeholder}
            pageW={size.w}
            pageH={size.h}
            pad={pad}
            columns={layout.columns ?? 1}
            pageBreakOnHr={layout.pageBreakOnHr}
            onChange={handleSliceChange}
            onActivate={activate}
            onReady={register}
            onFlush={flush}
            onPageCountChange={handleCountChange}
            pageStartsRef={pageStartsRef}
            onContextMenu={openCtx}
            ask={ask}
          />
        </div>
      </div>

      {ctxMenu && (
        <>
          <div className="ctt-ctx-backdrop" onMouseDown={closeCtx} onContextMenu={(e) => { e.preventDefault(); closeCtx() }} />
          <div
            className="ctt-ctx-menu"
            role="menu"
            style={{ left: ctxMenu.x, top: ctxMenu.y }}
          >
            <button type="button" className="ctt-ctx-item" role="menuitem" onClick={ctxCopy}>
              <span>{t('articler.ctx.copy')}</span>
              <span className="ctt-ctx-kbd">⌘/Ctrl+C</span>
            </button>
            <button type="button" className="ctt-ctx-item" role="menuitem" onClick={ctxCopyMd}>
              <span>{t('articler.ctx.copyMarkdown')}</span>
              <span className="ctt-ctx-kbd">⌘/Ctrl+⇧+C</span>
            </button>
            <button type="button" className="ctt-ctx-item" role="menuitem" onClick={ctxPaste}>
              <span>{t('articler.ctx.paste')}</span>
              <span className="ctt-ctx-kbd">⌘/Ctrl+V</span>
            </button>
            <button type="button" className="ctt-ctx-item" role="menuitem" onClick={ctxPasteMd}>
              <span>{t('articler.ctx.pasteMarkdown')}</span>
              <span className="ctt-ctx-kbd">⌘/Ctrl+⇧+V</span>
            </button>
          </div>
        </>
      )}
    </>
  )
}
