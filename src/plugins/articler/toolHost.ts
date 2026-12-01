/**
 * Articler — the mode-agnostic command surface behind the top menu bar.
 *
 * ## Why this file exists
 * The top bar used to talk to a TipTap `Editor` directly. That made every button
 * meaningless in **source** mode, where there is no TipTap editor at all — the
 * bar rendered 25 permanently greyed-out buttons and a hint telling the user so.
 *
 * The bar now talks to a `ToolHost`: a three-method view over "the thing that
 * currently owns the document". Two implementations exist:
 *
 *   • `createTiptapHost`  (page mode, below)  → forwards to TipTap commands
 *   • `createCmHost`      (source mode, `cmHost.ts`) → edits markdown text
 *
 * Because both sides expose the same `isActive` / `can` / `run` triple, the bar
 * itself needs no mode branches: it renders one declarative table of commands
 * and asks the host about each. Adding a command means adding it to `CmdId`,
 * to the table in `ArticlerToolbar.tsx`, and to both hosts — the compiler
 * flags whichever of the three you forgot, because both hosts switch on the
 * full union and each `switch` has an `assertNever` default.
 *
 * ## Why not just make source mode mount a hidden TipTap editor?
 * Because the source view *is* the markdown text. A hidden editor would
 * serialise a second time on every command and fight the CodeMirror buffer —
 * two writers for one document, which is exactly the bug class #1112's
 * single-source-of-truth rule exists to prevent.
 */
import type { Editor } from '@tiptap/react'
import { NodeSelection } from '@tiptap/pm/state'
import { widthFromTitle, stripWidthFromTitle } from './nodes/image'
import { normalizeParaValue } from './nodes/paraStyle'
import type { ParaStyleAttrs, ParaStyleKey } from './nodes/paraStyle'

/** Every command the top bar can issue. */
export type CmdId =
  // history
  | 'undo'
  | 'redo'
  // inline marks
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'code'
  | 'superscript'
  | 'subscript'
  | 'highlight'
  // block type
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'bulletList'
  | 'orderedList'
  | 'taskList'
  | 'blockquote'
  | 'codeBlock'
  // insertions
  | 'table'
  | 'link'
  | 'image'
  | 'callout'
  | 'math'
  | 'wikilink'
  | 'pageBreak'

/** Asks the host to open its inline prompt; resolves the typed value or null. */
export type AskPrompt = (
  title: string,
  value?: string,
  placeholder?: string,
) => Promise<string | null>

/**
 * The block type the caret currently sits in. One label per row of the
 * Properties panel's outline readout (`ArticlerProps.tsx`).
 */
export type CursorBlock =
  | 'body'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'bulletList'
  | 'orderedList'
  | 'taskList'
  | 'blockquote'
  | 'codeBlock'
  | 'table'
  | 'callout'

/** Inline marks the Properties panel reports on (the `isActive`-able subset). */
export const MARK_CMDS = [
  'bold',
  'italic',
  'underline',
  'strike',
  'code',
  'superscript',
  'subscript',
  'highlight',
] as const satisfies readonly CmdId[]

/**
 * A snapshot of the typography state at the caret / selection. Everything the
 * Properties panel cannot derive from constants (block type, structural
 * nesting, live marks) comes from here; the rest (fonts, spacing) is the same
 * in every block and lives in `ArticlerProps.tsx` as CSS-mirrored tables.
 */
export interface CursorInfo {
  block: CursorBlock
  /** Structural nesting: how many list / blockquote ancestors wrap the caret. */
  depth: number
  /** Marks active at the caret, in `MARK_CMDS` order. */
  marks: (typeof MARK_CMDS)[number][]
  /** Set when the caret sits inside a link. */
  linkHref?: string
  /**
   * Set when the selection IS an image node (NodeSelection on `image`).
   * When present the Properties panel swaps the typography rows for image
   * sizing controls. `width` is the stored attribute (null = natural size),
   * `natural` the decoded pixel width, `max` the current page content width.
   */
  image?: { width: number | null; natural: number | null; max: number }
  /**
   * Set when the caret sits inside a `paragraph` (incl. inside list items /
   * quotes). The eight Word-like paragraph-style properties (see
   * `nodes/paraStyle.ts`) — `null` means "inherit the dialect default". When
   * absent (heading, codeBlock, image selection, …) the panel keeps the rows
   * read-only. `editable` mirrors the presence for panel-side clarity.
   */
  para?: ParaStyleAttrs & { editable: boolean }
  /**
   * Set when the caret sits inside a `heading`. Headings expose the SAME
   * eight styleable properties as paragraphs (persisted as `<!-- h {…} -->`,
   * see `nodes/paraStyle.ts`); everything null inherits the dialect's
   * heading metrics (HeadingN sizes / single 1× line / style spacing).
   */
  heading?: ParaStyleAttrs & { editable: boolean; level: number }
}

/**
 * What the top bar is bound to. Whichever editor owns the document publishes
 * one of these; the bar never learns which mode it is talking to.
 */
export interface ToolHost {
  /**
   * Re-render the bar when the caret / selection state changes. Returns an
   * unsubscribe function. The bar's `active` and `disabled` states are derived
   * from live editor state, so it has to be told when that state moves.
   */
  subscribe(cb: () => void): () => void
  /** Is this mark / node / block type active at the caret or selection? */
  isActive(cmd: CmdId): boolean
  /** Can this command run right now? `false` renders the button disabled. */
  can(cmd: CmdId): boolean
  /** Run it. Prompt-driven commands may resolve asynchronously. */
  run(cmd: CmdId): void
  /**
   * Typography snapshot of the caret / selection, for the Properties panel.
   * Optional so lightweight stubs (tests) stay legal without it.
   */
  inspect?(): CursorInfo
  /**
   * Set the selected image's width (px), clamped to 48..page-content-width.
   * `null` resets to the natural size. Only meaningful while the selection is
   * an image (`inspect().image` is set); optional so source mode can omit it.
   */
  setImageWidth?(px: number | null): void
  /**
   * Set one paragraph-style property on the caret's paragraph — or, when the
   * selection spans several blocks, on every paragraph it touches. `null`
   * clears the property back to the dialect default. Only meaningful while
   * `inspect().para` is set; optional so source mode can omit it.
   */
  setParagraphProp?(key: ParaStyleKey, value: string | number | null): void
}

/** Exhaustiveness guard: a missed `CmdId` becomes a compile error, not a no-op. */
export function assertNever(x: never): never {
  throw new Error(`unhandled command: ${String(x)}`)
}

export interface HostDeps {
  ask: AskPrompt
  /** Resolved i18n lookup; kept stable by the caller (see `Articler.tsx`). */
  t: (key: string) => string
  /** Host-routed so the page-break command works in both modes. */
  onPageBreak: () => void
}

// ─── Page mode ──────────────────────────────────────────────────────────────

/**
 * Page-mode host: forwards to the TipTap editor that owns the caret. The
 * `can()` calls mirror the previous inline implementation exactly — including
 * the deliberate choice that prompt-driven inserts are enabled whenever an
 * editor exists, because their real precondition is the prompt, not the
 * selection.
 */
export function createTiptapHost(editor: Editor, deps: HostDeps): ToolHost {
  const { ask, t, onPageBreak } = deps

  const isActive = (cmd: CmdId): boolean => {
    try {
      switch (cmd) {
        case 'bold':
          // Word tri-state (#1244 round 3): heading styles are inherently
          // bold, so B reflects EFFECTIVE boldness — active on heading text
          // even without the strong mark; pressing it adds the strong mark,
          // which the preview/export render as "explicitly not bold" (direct
          // formatting beats the style, like Ctrl+B in Word).
          return editor.isActive('bold') !== editor.isActive('heading')
        case 'italic':
          return editor.isActive('italic')
        case 'underline':
          return editor.isActive('underline')
        case 'strike':
          return editor.isActive('strike')
        case 'code':
          return editor.isActive('code')
        case 'superscript':
          return editor.isActive('superscript')
        case 'subscript':
          return editor.isActive('subscript')
        case 'highlight':
          return editor.isActive('highlight')
        case 'h1':
          return editor.isActive('heading', { level: 1 })
        case 'h2':
          return editor.isActive('heading', { level: 2 })
        case 'h3':
          return editor.isActive('heading', { level: 3 })
        case 'h4':
          return editor.isActive('heading', { level: 4 })
        case 'h5':
          return editor.isActive('heading', { level: 5 })
        case 'h6':
          return editor.isActive('heading', { level: 6 })
        case 'bulletList':
          return editor.isActive('bulletList')
        case 'orderedList':
          return editor.isActive('orderedList')
        case 'taskList':
          return editor.isActive('taskList')
        case 'blockquote':
          return editor.isActive('blockquote')
        case 'codeBlock':
          return editor.isActive('codeBlock')
        case 'table':
          return editor.isActive('table')
        case 'link':
          return editor.isActive('link')
        case 'callout':
          return editor.isActive('callout')
        case 'math':
          return editor.isActive('mathBlock')
        case 'wikilink':
          return editor.isActive('wikilink')
        // No "on" state to report for these.
        case 'undo':
        case 'redo':
        case 'image':
        case 'pageBreak':
          return false
        default:
          return assertNever(cmd)
      }
    } catch {
      return false
    }
  }

  const can = (cmd: CmdId): boolean => {
    try {
      switch (cmd) {
        case 'undo':
          return editor.can().undo()
        case 'redo':
          return editor.can().redo()
        case 'bold':
          return editor.can().toggleBold()
        case 'italic':
          return editor.can().toggleItalic()
        case 'underline':
          return editor.can().toggleUnderline()
        case 'strike':
          return editor.can().toggleStrike()
        case 'code':
          return editor.can().toggleCode()
        case 'superscript':
          return editor.can().toggleSuperscript()
        case 'subscript':
          return editor.can().toggleSubscript()
        case 'highlight':
          return editor.can().toggleHighlight()
        case 'h1':
          return editor.can().toggleHeading({ level: 1 })
        case 'h2':
          return editor.can().toggleHeading({ level: 2 })
        case 'h3':
          return editor.can().toggleHeading({ level: 3 })
        case 'h4':
          return editor.can().toggleHeading({ level: 4 })
        case 'h5':
          return editor.can().toggleHeading({ level: 5 })
        case 'h6':
          return editor.can().toggleHeading({ level: 6 })
        case 'bulletList':
          return editor.can().toggleBulletList()
        case 'orderedList':
          return editor.can().toggleOrderedList()
        case 'taskList':
          return editor.can().toggleTaskList()
        case 'blockquote':
          return editor.can().toggleBlockquote()
        case 'codeBlock':
          return editor.can().toggleCodeBlock()
        case 'table':
          return editor.can().insertTable({ rows: 3, cols: 3, withHeaderRow: true })
        case 'link':
        case 'image':
        case 'callout':
        case 'math':
        case 'wikilink':
          return true
        case 'pageBreak':
          return true
        default:
          return assertNever(cmd)
      }
    } catch {
      return false
    }
  }

  /**
   * Properties-panel snapshot: walk the selection's ancestor chain innermost
   * first — the first structural node seen wins the block label, while every
   * list / blockquote wrapper adds one nesting level. Marks and the link href
   * reuse the same `isActive` answers the toolbar buttons show. When the
   * selection IS an image node, `info.image` carries its sizing state so the
   * Properties panel can offer a width input instead of typography rows.
   */
  const imageMaxWidth = (): number =>
    Math.max(48, editor.view.dom.clientWidth || 1200)

  const selectedImage = (): { pos: number; width: number | null } | null => {
    const { selection } = editor.state
    if (!(selection instanceof NodeSelection)) return null
    if (selection.node.type.name !== 'image') return null
    const node = selection.node
    // Effective width: the live attribute wins; a freshly loaded doc carries
    // the size in the title slot ("w=480") until the panel rewrites it.
    const w = node.attrs.width ?? widthFromTitle(node.attrs.title)
    return { pos: selection.from, width: typeof w === 'number' ? w : null }
  }

  /** The paragraph owning the caret, when the caret is inside one. */
  const selectedParagraph = (): { pos: number; attrs: ParaStyleAttrs } | null => {
    const { $from } = editor.state.selection
    if ($from.depth === 0 || $from.parent.type.name !== 'paragraph') return null
    return { pos: $from.before(), attrs: $from.parent.attrs as ParaStyleAttrs }
  }

  /** The heading owning the caret — same styleable set as a paragraph. */
  const selectedHeading = (): (ParaStyleAttrs & { level: number }) | null => {
    const { $from } = editor.state.selection
    if ($from.depth === 0 || $from.parent.type.name !== 'heading') return null
    const { level, ...rest } = $from.parent.attrs as ParaStyleAttrs & { level?: number }
    return { level: Number(level ?? 1), ...rest }
  }

  const inspect = (): CursorInfo => {
    try {
      const { $from } = editor.state.selection
      let block: CursorBlock = 'body'
      let depth = 0
      for (let d = $from.depth; d > 0; d--) {
        const node = $from.node(d)
        const name = node.type.name
        if (name === 'heading') {
          if (block === 'body') block = `h${node.attrs.level as number}` as CursorBlock
        } else if (
          name === 'bulletList' ||
          name === 'orderedList' ||
          name === 'taskList' ||
          name === 'blockquote'
        ) {
          depth++
          if (block === 'body') block = name
        } else if (
          (name === 'codeBlock' || name === 'table' || name === 'callout') &&
          block === 'body'
        ) {
          block = name
        }
      }
      const marks = MARK_CMDS.filter((c) => isActive(c))
      const info: CursorInfo = { block, depth, marks }
      if (isActive('link')) {
        const href = editor.getAttributes('link').href as string | undefined
        if (href) info.linkHref = href
      }
      const par = selectedParagraph()
      if (par) info.para = { editable: true, ...par.attrs }
      const hd = selectedHeading()
      if (hd) info.heading = { editable: true, ...hd }
      const img = selectedImage()
      if (img) {
        // nodeDOM is the <img> itself (renderHTML returns ['img', …]); the
        // natural width is only meaningful once the bitmap has decoded.
        const dom = editor.view.nodeDOM(img.pos) as HTMLImageElement | null
        const natural =
          dom && dom.complete && dom.naturalWidth > 0 ? dom.naturalWidth : null
        info.image = { width: img.width, natural, max: imageMaxWidth() }
        // An image is a block node whose parent is `doc`, so the generic
        // `selectedParagraph` (which requires a `paragraph` parent) never
        // matches it. Surface the figure's block-level paragraph layout
        // (alignment / spacing / indent) as `info.para` so the Properties
        // panel can show & edit the image's "paragraph properties"
        // (#1234 / #2). The font / size / line keys are meaningless for a
        // block figure and are left null.
        const inode = editor.state.doc.nodeAt(img.pos)
        if (inode) {
          info.para = {
            editable: true,
            textAlign: (inode.attrs.textAlign ?? null) as string | null,
            font: null,
            fontSize: null,
            lineHeight: (inode.attrs.lineHeight ?? null) as number | null,
            spacingBefore: (inode.attrs.spacingBefore ?? null) as number | null,
            spacingAfter: (inode.attrs.spacingAfter ?? null) as number | null,
            indentLeft: (inode.attrs.indentLeft ?? null) as number | null,
            indentRight: (inode.attrs.indentRight ?? null) as number | null,
          }
        }
      }
      return info
    } catch {
      return { block: 'body', depth: 0, marks: [] }
    }
  }

  /** Properties-panel image sizing: clamp then write the `width` attribute. */
  const setImageWidth = (px: number | null): void => {
    try {
      const { selection } = editor.state
      if (!(selection instanceof NodeSelection)) return
      if (selection.node.type.name !== 'image') return
      const w =
        px === null
          ? null
          : Math.max(48, Math.min(imageMaxWidth(), Math.round(px)))
      // The width moves onto the `width` attribute (its primary carrier), so
      // the legacy `w=<px>` token is stripped from the title. Every OTHER
      // token is preserved: the source figure-link (`from=<docId>`) and the
      // block-level paragraph layout (`a=` / `sb=` / `sa=` / `il=` / `ir=`),
      // so resizing a figure never drops its relation-graph edge or its
      // styling. A title that held only `w=` collapses to null (see
      // `stripWidthFromTitle`).
      editor.view.dispatch(
        editor.view.state.tr.setNodeMarkup(selection.from, undefined, {
          ...selection.node.attrs,
          width: w,
          title: stripWidthFromTitle(selection.node.attrs.title),
        }),
      )
    } catch {
      /* markup refused — ignore */
    }
  }

  /**
   * Properties-panel paragraph styling: write one property onto the caret's
   * paragraph, or onto every paragraph the selection touches. The value is
   * normalized/clamped by `normalizeParaValue`; null clears to the default.
   */
  const setParagraphProp = (key: ParaStyleKey, value: string | number | null): void => {
    try {
      const v = normalizeParaValue(key, value)
      const { from, to, $from } = editor.state.selection
      const tr = editor.state.tr
      let touched = false
      // Paragraphs and headings share the full styleable set (#1208). Images
      // carry the SAME block-level layout group (align / spacing / indent),
      // so the Properties panel's paragraph rows write through to the image
      // node too (#1234 / #2).
      const applies = (name: string) =>
        name === 'paragraph' || name === 'heading' || name === 'image'
      if ($from.depth > 0 && applies($from.parent.type.name) && from === to) {
        tr.setNodeMarkup($from.before(), undefined, { ...$from.parent.attrs, [key]: v })
        touched = true
      } else {
        editor.state.doc.nodesBetween(from, to, (node, pos) => {
          if (applies(node.type.name)) {
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, [key]: v })
            touched = true
          }
        })
      }
      if (touched) editor.view.dispatch(tr)
    } catch {
      /* markup refused — ignore */
    }
  }

  // ── Prompt-driven inserts, shared shape with `cmHost.ts` ─────────────────
  const insertCallout = async () => {
    const type = await ask(t('articler.calloutPrompt'), 'note', 'note')
    if (type === null) return
    editor
      .chain()
      .focus()
      .insertContent({
        type: 'callout',
        attrs: { type: (type.trim() || 'note').toLowerCase(), title: '' },
        content: [{ type: 'paragraph' }],
      })
      .run()
  }
  const insertMath = async () => {
    const tex = await ask(t('articler.mathPrompt'), '', 'E = mc^2')
    if (tex === null) return
    editor.chain().focus().insertContent({ type: 'mathBlock', attrs: { tex } }).run()
  }
  const insertWiki = async () => {
    const target = await ask(t('articler.wikilinkPrompt'), '')
    if (!target) return
    editor.chain().focus().insertContent({ type: 'wikilink', attrs: { target } }).run()
  }
  const insertLink = async () => {
    const prev = (editor.getAttributes('link').href as string | undefined) || ''
    const url = await ask(t('articler.linkPrompt'), prev, 'https://')
    if (url === null) return
    if (url.trim() === '') editor.chain().focus().extendMarkRange('link').unsetLink().run()
    else editor.chain().focus().extendMarkRange('link').setLink({ href: url.trim() }).run()
  }
  const insertImage = async () => {
    const src = await ask(t('articler.imagePrompt'), '', 'https://')
    if (!src || !src.trim()) return
    // Insert the image directly by URL (the src is a concrete http(s) / data:
    // URL from a view exporter; there is no separate image document type).
    editor.chain().focus().setImage({ src }).run()
  }

  const run = (cmd: CmdId): void => {
    try {
      switch (cmd) {
        case 'undo':
          editor.chain().focus().undo().run()
          return
        case 'redo':
          editor.chain().focus().redo().run()
          return
        case 'bold':
          editor.chain().focus().toggleBold().run()
          return
        case 'italic':
          editor.chain().focus().toggleItalic().run()
          return
        case 'underline':
          editor.chain().focus().toggleUnderline().run()
          return
        case 'strike':
          editor.chain().focus().toggleStrike().run()
          return
        case 'code':
          editor.chain().focus().toggleCode().run()
          return
        case 'superscript':
          editor.chain().focus().toggleSuperscript().run()
          return
        case 'subscript':
          editor.chain().focus().toggleSubscript().run()
          return
        case 'highlight':
          editor.chain().focus().toggleHighlight().run()
          return
        case 'h1':
          editor.chain().focus().toggleHeading({ level: 1 }).run()
          return
        case 'h2':
          editor.chain().focus().toggleHeading({ level: 2 }).run()
          return
        case 'h3':
          editor.chain().focus().toggleHeading({ level: 3 }).run()
          return
        case 'h4':
          editor.chain().focus().toggleHeading({ level: 4 }).run()
          return
        case 'h5':
          editor.chain().focus().toggleHeading({ level: 5 }).run()
          return
        case 'h6':
          editor.chain().focus().toggleHeading({ level: 6 }).run()
          return
        case 'bulletList':
          editor.chain().focus().toggleBulletList().run()
          return
        case 'orderedList':
          editor.chain().focus().toggleOrderedList().run()
          return
        case 'taskList':
          editor.chain().focus().toggleTaskList().run()
          return
        case 'blockquote':
          editor.chain().focus().toggleBlockquote().run()
          return
        case 'codeBlock':
          editor.chain().focus().toggleCodeBlock().run()
          return
        case 'table':
          editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
          return
        case 'link':
          void insertLink()
          return
        case 'image':
          void insertImage()
          return
        case 'callout':
          void insertCallout()
          return
        case 'math':
          void insertMath()
          return
        case 'wikilink':
          void insertWiki()
          return
        case 'pageBreak':
          onPageBreak()
          return
        default:
          assertNever(cmd)
      }
    } catch {
      /* command chain refused (e.g. invalid parent) — ignore */
    }
  }

  return {
    subscribe(cb) {
      editor.on('transaction', cb)
      editor.on('focus', cb)
      return () => {
        editor.off('transaction', cb)
        editor.off('focus', cb)
      }
    },
    isActive,
    can,
    run,
    inspect,
    setImageWidth,
    setParagraphProp,
  }
}
