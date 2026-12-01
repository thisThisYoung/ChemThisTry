/**
 * Articler — Source mode editor (Obsidian-style Markdown Live Preview).
 *
 * Built on CodeMirror 6 + `codemirror-live-markdown`:
 *   - markdownStylePlugin / editorTheme  → node styling (headings, strong,
 *     emphasis, strike, inline code, links).
 *   - markdown({ base: markdownLanguage })                  → full GFM (tables,
 *     task lists, strikethrough, autolinks, sub/superscript, emoji).
 *   - tableField                                            → GFM table live preview.
 *   - linkPlugin                                           → links (incl.
 *     `[[wiki]]` links; onWikiLinkClick navigates to the doc).
 *   - cmImageField / cmImageStoreSync (local, ./cmImageField) → images; resolves
 *     the `attachment:<id>` markdown token through the store so source-mode
 *     figures load (the library's `imageField()` cannot — see cmImageField.ts).
 *   - cmMathExtension (local)                              → bare `$...$` / `$$...$$`
 *     KaTeX rendering (Obsidian style) — see cmMathPlugin.ts.
 *   - cmInlineMarksPlugin (local)                           → `<u>…</u>` /
 *     `<sup>…</sup>` / `<sub>…</sub>` / `==…==` and the legacy `^…^` / `~…~`
 *     live styling, emphasis-pair show/hide and block-marker styling — the
 *     parts the library either does not cover or gets wrong (its
 *     `livePreviewPlugin` shows only the delimiter adjacent to the caret and
 *     hides list/quote markers on inactive lines), which is why it is NOT
 *     mounted — see cmInlineMarks.ts.
 *
 * The editor is *uncontrolled*: it is created once per open doc with the current
 * `mdText`, and writes back to the store on a debounce. This keeps the caret
 * stable while typing (the store update does not re-create the editor).
 */
import { useEffect, useRef, type MutableRefObject } from 'react'
import { EditorState, type Extension, Prec } from '@codemirror/state'
import {
  EditorView,
  keymap,
  drawSelection,
  highlightActiveLine,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { indentUnit } from '@codemirror/language'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import {
  markdownStylePlugin,
  editorTheme,
  mouseSelectingField,
  collapseOnSelectionFacet,
  tableField,
  linkPlugin,
  codeBlockField,
} from 'codemirror-live-markdown'
import { cmMathExtension } from './cmMathPlugin'
import { cmInlineMarksPlugin, cmInlineMarksAtomic } from './cmInlineMarks'
import { createCmHost, notifyCmHost, handleArticleShortcut, hideStyleDirectives } from './cmHost'
import type { HostDeps, ToolHost } from './toolHost'
import type { ArticlerApi } from './ArticlerPageEditor'
import { useProjectStore } from '../../store/projectStore'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { cmImageField, cmImageStoreSync } from './cmImageField'
import type { ThemeMode } from '../../types'
import 'katex/dist/katex.min.css'

/** Base editor font size at 100% zoom (the status bar scales this). */
const BASE_FONT_PX = 14

interface Props {
  docId: string
  initialText: string
  theme: ThemeMode
  onCommit: (text: string) => void
  /** Published imperative handle (page break / heading navigation). */
  apiRef?: MutableRefObject<ArticlerApi | null>
  /** Zoom factor; scales the editor's font size (1 = 100%). */
  zoom?: number
  /** Prompts / i18n / page-break routing for the source-mode `ToolHost`. */
  deps?: HostDeps
  /** Publishes the source-mode tool host (null on teardown). */
  onToolHost?: (host: ToolHost | null) => void
}

function isDarkTheme(theme: ThemeMode): boolean {
  if (theme === 'dark') return true
  if (theme === 'system') {
    return typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  }
  return false
}

/** CodeMirror theme for the source editor. Exported so the headless theme
 *  regression test (`scripts/test_articler_source_theme.mjs`) can mount it in
 *  jsdom and assert the generated stylesheet. */
export function cmTheme(dark: boolean): Extension {
  return EditorView.theme(
    {
      '&': {
        height: '100%',
        backgroundColor: 'var(--bg-primary)',
        color: 'var(--text-primary)',
        // `inherit` (not a fixed px) so the status bar's zoom — applied as a
        // font-size on the host element — scales the text without rebuilding
        // the editor (which would drop the caret and the undo history).
        fontSize: 'inherit',
      },
      '.cm-editor': { height: '100%' },
      '.cm-scroller': {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        lineHeight: '1.7',
        overflow: 'auto',
        padding: '22px 26px',
      },
      '.cm-content': {
        caretColor: 'var(--accent)',
        maxWidth: '860px',
        margin: '0 auto',
      },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)' },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: dark ? 'rgba(120,160,255,0.28)' : 'rgba(40,120,255,0.18)',
      },
      '.cm-math-block': { textAlign: 'center', margin: '10px 0' },
      '.cm-math-error': { color: '#cc0000' },

      // ── Headings ────────────────────────────────────────────────────────
      // `editorTheme` (the library) sizes h1–h3 but its rule for
      // `.cm-header-4, .cm-header-5, .cm-header-6` sets only weight + colour,
      // so H4/H5/H6 all fell back to body size. Restated here through
      // `.cm-content` so the selector wins on specificity regardless of the
      // order CodeMirror injects the two style modules in. Scale continues the
      // library's 2 / 1.5 / 1.25em ladder and tracks the paper's own
      // h1–h6 (28 / 23 / 19 / 16 / 14 / 13px), i.e. ≈16.2 / 14.25 / 13.2px
      // here because the source editor's base size is 14px, not 15px.
      '.cm-content .cm-header-4': { fontSize: '1.08em' },
      '.cm-content .cm-header-5': { fontSize: '0.95em' },
      '.cm-content .cm-header-6': { fontSize: '0.88em' },
      // Same problem as above: the library paints headings with
      // `hsl(var(--md-heading, var(--foreground, 220 9% 9%)))` and this app
      // defines neither variable, so every level resolved to near-black (i.e.
      // unreadable in the dark theme). Hand them back to the app's text colour.
      '.cm-content .cm-header-1, .cm-content .cm-header-2, .cm-content .cm-header-3, .cm-content .cm-header-4, .cm-content .cm-header-5, .cm-content .cm-header-6':
        { color: 'var(--text-primary)' },
      // Word tri-state bold (#1244 round 3): a bold mark inside a heading line
      // is the user's explicit "not bold" toggle — direct formatting beats the
      // heading's inherent 700/600, like Ctrl+B on styled-bold text in Word.
      '.cm-content .cm-header-1 .cm-strong, .cm-content .cm-header-2 .cm-strong, .cm-content .cm-header-3 .cm-strong, .cm-content .cm-header-4 .cm-strong, .cm-content .cm-header-5 .cm-strong, .cm-content .cm-header-6 .cm-strong':
        { fontWeight: '400' },

      // ── Inline marks (nodes/marks.ts + cmInlineMarks.ts) ────────────────
      '.cm-art-u': { textDecoration: 'underline', textUnderlineOffset: '2px' },
      // Relative offsets rather than `vertical-align: super|sub` so the raised /
      // lowered glyph never inflates the line box.
      '.cm-art-sup': {
        fontSize: '0.72em',
        position: 'relative',
        verticalAlign: 'baseline',
        top: '-0.45em',
        lineHeight: '0',
      },
      '.cm-art-sub': {
        fontSize: '0.72em',
        position: 'relative',
        verticalAlign: 'baseline',
        bottom: '-0.2em',
        lineHeight: '0',
      },
      '.cm-art-delim': { opacity: '0.45' },
      // Delimiter hidden while the caret is outside its run (cmInlineMarks
      // Part A). display:none — not Decoration.replace — so it can never
      // collide with the math/image replacement widgets; atomicRanges keeps
      // the caret from stepping invisibly into the text.
      '.cm-art-delim-hidden': { display: 'none' },
      // Line-level block markers (cmInlineMarks Part C): tinted, always shown.
      '.cm-art-listmark, .cm-art-quotemark': { color: 'var(--accent)' },
      '.cm-art-taskmark': {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      },
      '.cm-art-taskmark.done': { color: 'var(--accent)' },
      '.cm-art-taskmark.open': { color: 'var(--text-tertiary)' },
      '.cm-art-quote': { color: 'var(--text-secondary)' },
      // Page-mode block styling on inactive lines (Part C): unordered bullets,
      // real task checkboxes, and the quote bar — mirroring articler.css
      // (`.ctt-article-prose` blockquote: 3px grey bar + padding, checkbox
      // accent #28b894).
      '.cm-art-bullet': { color: 'var(--accent)' },
      // Ordered-list page-style number (OrderedNumWidget, Part C): tinted to
      // match the bullet. Inline only — no width / margin, so it does NOT push
      // the following text inward (otherwise the list looks indented in source
      // view). The literal marker text ("1.") is what the widget renders.
      '.cm-art-ordered': {
        color: 'var(--accent)',
        fontVariantNumeric: 'tabular-nums',
      },
      '.cm-art-taskbox': { display: 'inline-flex', alignItems: 'center' },
      '.cm-art-taskbox input[type="checkbox"]': {
        width: '14px',
        height: '14px',
        margin: '0',
        accentColor: '#28b894',
        cursor: 'pointer',
      },
      '.cm-art-quote-line': {
        borderLeft: dark ? '3px solid rgba(255,255,255,0.18)' : '3px solid #d0d4d9',
        paddingLeft: '10px',
      },
      // `==highlight==` — same tint the paper (`mark`) uses; see articler.css.
      '.cm-art-hl': { backgroundColor: 'rgba(255, 199, 0, 0.42)' },
      '.cm-link, .cm-wikilink': {
        color: 'var(--accent)',
        cursor: 'pointer',
        textDecoration: 'underline',
      },
      '.cm-wikilink-missing': { color: '#cc0000', textDecoration: 'underline dotted' },

      // ── Code-block widget: match the page-mode (.ctt-article-prose pre)
      //    code-block appearance so source view and page view look identical.
      //    This is styled HERE (in app source) rather than only inside the
      //    codemirror-live-markdown patch, because a dev server pre-bundles
      //    that dependency and never re-optimises it when its dist changes —
      //    so node_modules edits are invisible to a running dev app. Styles in
      //    app source are HMR-visible and, being registered after `editorTheme`
      //    in the extension list, win over the library's default widget theme.
      '.cm-codeblock-widget': {
        background: '#f6f7f9',
        border: '1px solid #e6e8eb',
        borderRadius: '6px',
        padding: '12px 14px',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: '13px',
        lineHeight: '1',
        overflow: 'hidden',
      },
      '.cm-codeblock-widget pre': {
        margin: '0',
        padding: '0',
        overflowX: 'auto',
        fontFamily: 'inherit',
      },
      '.cm-codeblock-widget code': {
        fontFamily: 'inherit',
        backgroundColor: 'transparent',
        padding: '0',
        display: 'block',
      },
      // Each code line is a block span; neutralise inherited padding / font so
      // it inherits the widget's 13px / 1 rhythm (page-mode parity).
      '.cm-codeblock-line': {
        display: 'block',
        padding: '0',
        fontSize: 'inherit',
        lineHeight: 'inherit',
        minHeight: '0',
      },
      // Page-mode code blocks (tiptap StarterKit) render plain, monochrome text
      // — no syntax highlighting. Neutralise the library's .hljs-* GitHub
      // colours so labelled fences also render plain here.
      ".cm-codeblock-widget span[class^='hljs-']": {
        color: 'inherit',
        fontWeight: 'inherit',
        fontStyle: 'inherit',
      },
      // Keep the copy button fully visible inside the padded box.
      '.cm-codeblock-copy': { top: '4px', right: '8px' },
    },
    { dark },
  )
}

export default function ArticlerSourceEditorCM({
  docId,
  initialText,
  theme,
  onCommit,
  apiRef,
  zoom = 1,
  deps,
  onToolHost,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const commitTimer = useRef<number | undefined>(undefined)
  const latestRef = useRef(initialText)
  const commitRef = useRef(onCommit)
  commitRef.current = onCommit
  // Read through refs inside the mount effect so the editor is still created
  // exactly once per (doc, theme) even if the caller hands us fresh callbacks.
  const depsRef = useRef(deps)
  depsRef.current = deps
  const onToolHostRef = useRef(onToolHost)
  onToolHostRef.current = onToolHost

  // Recreate the editor when the doc identity or the app theme changes. Editing
  // inside a doc never changes these deps, so the editor survives store writes.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const resolveWikiLink = (target: string) => {
      const docs = useProjectStore.getState().docs
      const hit = Object.values(docs).find(
        (d) =>
          d.type === 'article' &&
          d.name.trim().toLowerCase() === target.trim().toLowerCase(),
      )
      // Decision: missing doc → only highlight, no navigation / no auto-create.
      if (hit) useWorkspaceStore.getState().openDoc(hit)
    }

    const view = new EditorView({
      state: EditorState.create({
        doc: initialText,
        extensions: [
          history(),
          drawSelection(),
          highlightActiveLine(),
          // One Tab press = 4 spaces (CodeMirror's `indentUnit` default is 2,
          // which the user found too small). 4 spaces is still valid markdown
          // list nesting and reads as a clear single indent level.
          indentUnit.of('    '),
          EditorView.lineWrapping,
          markdown({ base: markdownLanguage }),
          collapseOnSelectionFacet.of(true),
          mouseSelectingField,
          markdownStylePlugin,
          editorTheme,
          tableField,
          cmImageField(),
          cmImageStoreSync,
          linkPlugin({ onWikiLinkClick: resolveWikiLink }),
          // Renders fenced code blocks (` ``` `) as a styled widget (background +
          // monospace + copy button) in source mode, mirroring the page view.
          // Without this, code blocks appear as raw text in the source editor.
          // `defaultLanguage: ''` so an unlabeled fence (just ```) is shown as
          // plain ``` instead of the spurious ```text the library injects by
          // default when no info string is present.
          codeBlockField({ defaultLanguage: '' }),
          cmMathExtension,
          cmInlineMarksPlugin,
          cmInlineMarksAtomic,
          // Hide the `<!-- p/h {…} -->` style directives (#1207) — they are
          // persistence plumbing, not prose. The line the caret/selection
          // touches stays visible so it can still be inspected and edited.
          hideStyleDirectives(),
          // Article formatting shortcuts (Cmd/Ctrl+Shift+digit, Mod-letter,
          // Alt-=…). `Prec.highest` so they win over CodeMirror's default
          // keymap; the handler reads `event.code` for layout stability and
          // honours IME composition. See `handleArticleShortcut` in cmHost.ts.
          Prec.highest(
            EditorView.domEventHandlers({
              keydown: (event, view) => handleArticleShortcut(view, event, depsRef.current),
            }),
          ),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          EditorView.updateListener.of((u) => {
            // The toolbar derives `active` / `disabled` from editor state, so it
            // must hear about selection moves too — hence before the docChanged
            // early-return below.
            notifyCmHost(u.view)
            if (!u.docChanged) return
            const text = u.state.doc.toString()
            latestRef.current = text
            window.clearTimeout(commitTimer.current)
            commitTimer.current = window.setTimeout(() => commitRef.current(text), 300)
          }),
          cmTheme(isDarkTheme(theme)),
        ],
      }),
      parent: host,
    })

    // NOTE: there is intentionally NO mousedown/mouseup → setMouseSelecting
    // wiring here. (See comment further down.)
    // Source-mode images are rendered by `cmImageField` + `cmImageStoreSync`
    // (see cmImageField.ts), which resolve the `attachment:<id>` markdown token
    // through the project store — the bundled `codemirror-live-markdown`
    // `imageField()` cannot do this (it feeds the raw token to the browser,
    // which fails to load it and shows "Failed to load image").

    // Publish the imperative handle the surrounding chrome (the Outliner and
    // the toolbox's page-break button) drives. Source mode has no pages, so it
    // offers line-level navigation + insertion only.
    if (apiRef) {
      apiRef.current = {
        scrollToHeading: (heading: string) => {
          const text = view.state.doc.toString()
          let offset = 0
          for (const line of text.split('\n')) {
            const m = /^(#{1,6})[ \t]+(.+?)[ \t]*$/.exec(line.trim())
            if (m && m[2].trim() === heading) {
              view.dispatch({
                selection: { anchor: offset },
                effects: EditorView.scrollIntoView(offset, { y: 'start' }),
              })
              view.focus()
              return
            }
            offset += line.length + 1
          }
        },
        insertPageBreak: () => {
          const pos = view.state.selection.main.head
          const insert = '\n\n---\n\n'
          view.dispatch({
            changes: { from: pos, insert },
            selection: { anchor: pos + insert.length },
            effects: EditorView.scrollIntoView(pos + insert.length, { y: 'center' }),
          })
          view.focus()
        },
        focus: () => view.focus(),
      }
    }

    // Source-mode tool host: makes the top menu bar's formatting buttons live
    // here too, by transforming the markdown text (see `cmHost.ts`). Built once
    // with the view, because it is the view that owns the subscriber set.
    const toolHost =
      depsRef.current ? createCmHost(view, depsRef.current) : null
    if (toolHost) onToolHostRef.current?.(toolHost)

    // NOTE: there is intentionally NO mousedown/mouseup → setMouseSelecting
    // wiring here. The source-mode reveal (in cmInlineMarks.ts / cmMathPlugin)
    // is driven purely by a NON-collapsed selection; a global "is dragging"
    // flag was the root cause of the "clicking a line reveals all source"
    // regression (it could get stuck true and force the whole document to show
    // source). Dragging already produces a non-collapsed selection, so the
    // reveal works without the flag.

    return () => {
      if (apiRef) apiRef.current = null
      toolHost?.dispose()
      onToolHostRef.current?.(null)
      window.clearTimeout(commitTimer.current)
      // Flush any pending write so a mode switch never loses the last keystrokes.
      if (latestRef.current !== initialText) commitRef.current(latestRef.current)
      view.destroy()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, theme])

  // font-size (not a CSS transform) drives the zoom: text reflows to the
  // available width instead of overflowing it, and the editor is never rebuilt.
  return (
    <div
      ref={hostRef}
      className="ctt-art-source-host"
      style={{ height: '100%', minHeight: 0, fontSize: BASE_FONT_PX * zoom }}
    />
  )
}
