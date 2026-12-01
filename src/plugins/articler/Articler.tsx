/**
 * Articler viewer — Markdown reading & writing.
 *
 * ## Layout
 * Uses the shared workspace chrome (`ViewerFrame`, UI spec v2.1) exactly like
 * every other module:
 *
 *   ┌──────────────────────────────────────────────────────────┐
 *   │ toolbar   Articler · every formatting / insertion tool    │
 *   ├────┬────────────────────────────────────┬────────────────┤
 *   │ ⇄  │  main viewport (paper / source)    │ outliner       │
 *   │ H1 │                                    │ (pages+heads)  │
 *   │ …  ├────────────────────────────────────┤                │
 *   │ H6 │ [Page]        3 pages · 812 words 100%│             │
 *   └────┴────────────────────────────────────┴────────────────┘
 *
 *  - toolbar    → module name + `ArticlerToolbar` (formatting & insertion;
 *                 headings are NOT here — they are document structure)
 *  - toolbox    → `ArticlerViewToggle` (Page ⇄ Source, Ctrl+Tab) over
 *                 `ArticlerHeadingButtons` (H1–H6)
 *  - main       → `ArticlerPageEditor` (WYSIWYG paper) or
 *                 `ArticlerSourceEditorCM` (Obsidian-style live preview)
 *  - panel      → Outliner (pages + headings) over a read-only Properties
 *                 section (document info: pages / words / characters /
 *                 headings / page size / margins), mirroring the two-section
 *                 panel the Canvas and Moleculer viewers use. Page geometry is
 *                 *edited* via the status bar's Page button; this section only
 *                 reports the current state.
 *  - status bar → `ViewerStatusBar` rendered INSIDE the main column (so it is
 *                 flanked by the toolbox and panel): the Page button on the
 *                 left, the page/word readout immediately LEFT of zoom.
 *
 * ## Single source of truth
 * Both modes read/write the same `doc.mdText`; page geometry lives in
 * `doc.articleLayout` (Markdown cannot express physical page layout). Switching
 * modes never copies content — each editor flushes its pending keystrokes to the
 * store before unmounting (see the editors' cleanup effects).
 *
 * ## One toolbar, two modes
 * The top bar is bound to a `ToolHost` (`toolHost.ts`) rather than to a TipTap
 * editor, so every button stays live in source mode too: page mode publishes a
 * TipTap-backed host, source mode a CodeMirror-backed one. Whichever editor is
 * mounted owns the host — see `ttHost` / `cmToolHost` below.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { FileText } from 'lucide-react'
import { useProjectStore } from '../../store/projectStore'
import { useT } from '../../i18n'
import type { ArticleLayout } from '../../types'
import ViewerFrame, { ViewerStatusBar } from '../../components/workspace/ViewerFrame'
import { ExportButton } from '../../components/common/ExportButton'
import { PanelSplit } from '../../components/workspace/PanelSplit'
import ArticlerSourceEditorCM from './ArticlerSourceEditorCM'
import ArticlerPageEditor, {
  ARTICLE_PAGE_SEP,
  parseArticleHeadings,
  type ArticlerApi,
} from './ArticlerPageEditor'
import {
  ArticlerToolbar,
  ArticlerViewToggle,
  ArticlerHeadingButtons,
  type ExportFormat,
} from './ArticlerToolbar'
import { exportArticleDocx } from './export/exportDocx'
import { exportArticlePdf } from './export/exportPdf'
import { createTiptapHost, type AskPrompt, type HostDeps, type ToolHost } from './toolHost'
import { ArticlerPageButton } from './ArticlerPageSettings'
import { ArticlerCursorProps, PropsRowView } from './ArticlerProps'
import { ArticlerAsk, type AskRequest } from './ArticlerAsk'
import './articler.css'

/** Default page geometry used when a doc has no `articleLayout` yet. */
const DEFAULT_LAYOUT: ArticleLayout = {
  pageSize: 'A4',
  margins: { top: 25, right: 20, bottom: 25, left: 20 },
  pageBreakOnHr: true,
}

type Mode = 'page' | 'source'

const ZOOM_MIN = 0.5
const ZOOM_MAX = 2
const ZOOM_STEP = 0.1
const clampZoom = (z: number) =>
  Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100))
// Wheel/pinch response: exponential in deltaY so a mouse notch (~±100) and a
// trackpad pinch (~±2..10 per event) both feel proportional.
const zoomWheel = (z: number, deltaY: number) =>
  clampZoom(z * Math.exp(-deltaY * 0.002))

/** Word count over the prose, ignoring markdown punctuation/whitespace runs. */
function countWords(text: string): number {
  const body = text
    // fenced code fences are noise for a word count
    .replace(/^[ \t]*(```|~~~).*$/gm, ' ')
    .replace(/[[\]()`*_>#~]/g, ' ')
  const cjk =
    body.match(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g)?.length ?? 0
  const latin = body.match(/[A-Za-z0-9][A-Za-z0-9'’\-]*/g)?.length ?? 0
  return cjk + latin
}

/** Minimal transient toast (no external dep) for export feedback. */
function toast(msg: string) {
  const el = document.createElement('div')
  el.textContent = msg
  el.style.cssText =
    'position:fixed;left:50%;bottom:48px;transform:translateX(-50%);z-index:9999;' +
    'background:rgba(0,0,0,0.82);color:#fff;padding:8px 14px;border-radius:8px;' +
    'font-size:12px;pointer-events:none;opacity:0;transition:opacity .2s'
  document.body.appendChild(el)
  requestAnimationFrame(() => (el.style.opacity = '1'))
  setTimeout(() => {
    el.style.opacity = '0'
    setTimeout(() => el.remove(), 200)
  }, 1800)
}

/**
 * Articler viewer. Renders an `article` doc. The Page/Source switch is a single
 * toggle button in the left toolbox; both modes read/write the same
 * `doc.mdText` so they never diverge.
 *
 *  - Page mode  → `ArticlerPageEditor`: Word-style WYSIWYG with manual page
 *    breaks. One independent TipTap editor per `---`-delimited slice, stitched
 *    back into `mdText` on a debounce. See ArticlerPageEditor.tsx / #1111.
 *  - Source mode → `ArticlerSourceEditorCM`: CodeMirror 6 + live preview
 *    (Obsidian-style). See ArticlerSourceEditorCM.tsx / #1110.
 */
export default function Articler({ docId }: { docId: string }) {
  const t = useT()
  const doc = useProjectStore((s) => s.docs[docId])
  const setArticleText = useProjectStore((s) => s.setArticleText)
  const setArticleLayout = useProjectStore((s) => s.setArticleLayout)
  const theme = useProjectStore((s) => s.theme)

  const [mode, setMode] = useState<Mode>('page')
  const [zoom, setZoom] = useState(1)
  const [exporting, setExporting] = useState(false)
  /** TipTap editor that owns the caret in page mode (drives the toolbar). */
  const [activeEditor, setActiveEditor] = useState<Editor | null>(null)
  /** Imperative handle published by whichever editor is mounted. */
  const apiRef = useRef<ArticlerApi | null>(null)

  // ── Inline prompt (replaces window.prompt: unavailable in the packaged
  //    Electron renderer and on ArkWeb). The toolbar awaits the promise. ────
  const [askReq, setAskReq] = useState<AskRequest | null>(null)
  const askResolver = useRef<((value: string | null) => void) | null>(null)
  const ask = useCallback<AskPrompt>((title, value = '', placeholder) => {
    // A second prompt while one is open cancels the first.
    askResolver.current?.(null)
    return new Promise<string | null>((resolve) => {
      askResolver.current = resolve
      setAskReq({ title, value, placeholder })
    })
  }, [])
  const answerAsk = useCallback((value: string | null) => {
    const resolve = askResolver.current
    askResolver.current = null
    setAskReq(null)
    resolve?.(value)
  }, [])
  // Never leave a pending promise dangling when the viewer unmounts.
  useEffect(
    () => () => {
      askResolver.current?.(null)
      askResolver.current = null
    },
    [],
  )

  const text = doc?.mdText ?? ''
  const layout = doc?.articleLayout ?? DEFAULT_LAYOUT

  // Live page count from the page-mode paginator (#1109) — the Outliner's
  // page list and the doc-info row track it instead of the manual `---`
  // slice count.
  const [pageCount, setPageCount] = useState(1)
  // Switching documents remounts the editor (key=docId); reset the count so a
  // smaller document doesn't briefly show stale Outliner pages.
  useEffect(() => {
    setPageCount(1)
  }, [docId])
  const headings = useMemo(() => parseArticleHeadings(text), [text])
  const words = useMemo(() => countWords(text), [text])

  const patchLayout = useCallback(
    (patch: Partial<ArticleLayout>) => setArticleLayout(docId, { ...layout, ...patch }),
    [docId, layout, setArticleLayout],
  )
  const patchMargins = useCallback(
    (key: keyof ArticleLayout['margins'], value: number) =>
      setArticleLayout(docId, { ...layout, margins: { ...layout.margins, [key]: value } }),
    [docId, layout, setArticleLayout],
  )

  // ── Export (DOCX / PDF) ──
  const handleExport = useCallback(
    async (fmt: ExportFormat) => {
      if (!doc) {
        toast('No document to export')
        return
      }
      setExporting(true)
      try {
        if (fmt === 'pdf') {
          await exportArticlePdf(doc, layout)
          toast('Exported → .pdf')
        } else {
          await exportArticleDocx(doc, layout)
          toast('Exported → .docx')
        }
      } catch (err) {
        console.error(`[Articler] ${fmt.toUpperCase()} export failed`, err)
        toast('Export failed — see console')
      } finally {
        setExporting(false)
      }
    },
    [doc, layout],
  )

  // Leaving page mode drops the caret-owning TipTap editor, so the page-mode
  // tool host is torn down with it (the bar picks up the source host instead).
  useEffect(() => {
    if (mode !== 'page') setActiveEditor(null)
  }, [mode])

  /**
   * Insert a manual page break. Routed through the mounted editor's api so it
   * lands at the caret in both modes; if no editor has published an api yet
   * (first paint), fall back to appending a break to the raw markdown.
   */
  const insertPageBreak = useCallback(() => {
    const api = apiRef.current
    if (api) {
      api.insertPageBreak()
      return
    }
    setArticleText(docId, text.replace(/\s+$/, '') + ARTICLE_PAGE_SEP)
  }, [docId, text, setArticleText])

  /**
   * Stable i18n lookup for the tool hosts. They are long-lived closures created
   * once per editor, and a language switch must not force them to be rebuilt
   * (that would resubscribe the bar and drop CodeMirror's listener set), so they
   * read the *current* `t` through this ref instead of capturing one.
   */
  const tRef = useRef(t)
  tRef.current = t
  const tStable = useCallback((key: string) => tRef.current(key), [])

  // `insertPageBreak` closes over `text`, so its identity changes on every
  // committed keystroke. Route it through a ref: the hosts must stay stable, or
  // a recreated host would tear down the previous one's subscriptions.
  const pageBreakRef = useRef(insertPageBreak)
  pageBreakRef.current = insertPageBreak

  // ── Tool hosts: exactly one is live, whichever editor is mounted ─────────
  const hostDeps = useMemo<HostDeps>(
    () => ({ ask, t: tStable, onPageBreak: () => pageBreakRef.current() }),
    [ask, tStable],
  )

  const ttHost = useMemo(
    () => (mode === 'page' && activeEditor ? createTiptapHost(activeEditor, hostDeps) : null),
    [mode, activeEditor, hostDeps],
  )
  /** Published upward by ArticlerSourceEditorCM while it is mounted. */
  const [cmToolHost, setCmToolHost] = useState<ToolHost | null>(null)
  const host = mode === 'page' ? ttHost : cmToolHost

  /**
   * Ctrl/Cmd+Tab flips Page ⇄ Source (the shortcut advertised on the toolbox
   * button). Registered on `window` in the capture phase so it works wherever
   * the focus sits — the whole point is to reach it mid-typing.
   *
   * Plain Tab is deliberately left alone: it carries structural meaning in this
   * module (table cells, list sink/lift, code-block indent) and it is how
   * keyboard users traverse the chrome. Ctrl+Tab collides with none of that, so
   * the only yield is the inline prompt dialog.
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.shiftKey || e.altKey || !(e.ctrlKey || e.metaKey)) return
      const el = e.target as HTMLElement | null
      if (el?.closest('.ctt-art-ask-overlay')) return
      e.preventDefault()
      setMode((m) => (m === 'page' ? 'source' : 'page'))
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  // ── Top menu bar: module name + every tool ───────────────────────────────
  // No mode hint any more: the bar is bound to a `ToolHost`, so its buttons are
  // live in both modes (see the file header).
  const toolbar = (
    <>
      <span className="module-label">Articler</span>
      <ArticlerToolbar host={host} />
      <div className="fill" />
      <ExportButton
        title={t('articler.export')}
        items={[
          { key: 'docx', label: 'DOCX' },
          { key: 'pdf', label: 'PDF' },
        ]}
        onSelect={(k) => {
          void handleExport(k as ExportFormat)
        }}
      />
    </>
  )

  // ── Right panel: Outliner (pages + headings) over read-only Properties ──
  // The SAME two-section layout the other viewers use: a draggable
  // `PanelSplit` (Canvas / Moleculer / GraphViewer) with the Outliner on top
  // and Properties at the bottom, both scrolling via .panel-section-body.
  const outliner = (
    <div className="panel-section">
      <div className="panel-section-head">{t('articler.outliner')}</div>
      <div className="panel-section-body scroll">
        <div className="ctt-art-ol-group">{t('articler.pages')}</div>
        {Array.from({ length: pageCount }, (_, i) => (
          <button
            key={`p${i}`}
            type="button"
            className="ctt-art-ol-row"
            title={`${t('articler.page')} ${i + 1}`}
            onClick={() => apiRef.current?.scrollToPage?.(i)}
          >
            <FileText size={13} />
            <span className="ctt-art-ol-label">
              {t('articler.page')} {i + 1}
            </span>
          </button>
        ))}

        {headings.length > 0 && (
          <>
            <div className="ctt-art-ol-group">{t('articler.headings')}</div>
            {headings.map((h, i) => (
              <button
                key={`h${i}`}
                type="button"
                className="ctt-art-ol-row"
                style={{ paddingLeft: 10 + (h.level - 1) * 12 }}
                title={h.text}
                onClick={() => apiRef.current?.scrollToHeading?.(h.text)}
              >
                <span className={`ctt-art-ol-h lv${Math.min(h.level, 3)}`}>H{h.level}</span>
                <span className="ctt-art-ol-label">{h.text}</span>
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  )

  const margin = layout.margins
  const properties = (
    <div className="panel-section">
      <div className="panel-section-head">{t('articler.properties')}</div>
      <div className="panel-section-body scroll">
        <div className="ctt-art-ol-group">{t('articler.cursor')}</div>
        <ArticlerCursorProps host={host} />
        <div className="ctt-art-ol-group">{t('articler.docInfo')}</div>
        {(
          [
            [t('articler.pages'), String(pageCount)],
            [t('articler.words'), String(words)],
            [t('articler.chars'), String(text.length)],
            [t('articler.headings'), String(headings.length)],
            [
              t('articler.pageSize'),
              t(layout.pageSize === 'A4' ? 'articler.size.a4' : 'articler.size.letter'),
            ],
            [
              t('articler.margins'),
              `${margin.top} / ${margin.right} / ${margin.bottom} / ${margin.left}`,
            ],
          ] as const
        ).map(([label, value]) => (
          <PropsRowView key={label} label={label} value={value} />
        ))}
      </div>
    </div>
  )

  // Same draggable split the Canvas / Moleculer / GraphViewer panels use.
  const panel = <PanelSplit top={outliner} bottom={properties} />

  return (
    <>
      <ViewerFrame
        toolbar={toolbar}
        toolbox={
          <>
            <ArticlerViewToggle
              mode={mode}
              onToggle={() => setMode((m) => (m === 'page' ? 'source' : 'page'))}
            />
            <ArticlerHeadingButtons host={host} />
          </>
        }
        panel={panel}
        region="articler"
      >
        {/* Main column: content viewport + status bar. The status bar lives
            INSIDE the column (not ViewerFrame's `bottomBar`) so it is flanked
            by the toolbox and panel, exactly like the other viewers. */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            {mode === 'page' ? (
              <ArticlerPageEditor
                key={docId}
                docId={docId}
                text={text}
                layout={layout}
                zoom={zoom}
                onZoomWheel={(deltaY) => setZoom((z) => zoomWheel(z, deltaY))}
                apiRef={apiRef}
                onActiveEditorChange={setActiveEditor}
                onPageCountChange={setPageCount}
                ask={ask}
                onCommit={(v) => setArticleText(docId, v)}
              />
            ) : (
              <ArticlerSourceEditorCM
                docId={docId}
                initialText={text}
                theme={theme}
                zoom={zoom}
                apiRef={apiRef}
                deps={hostDeps}
                onToolHost={setCmToolHost}
                onCommit={(v) => setArticleText(docId, v)}
              />
            )}
          </div>

          <ViewerStatusBar
            // Page setup + Extra Info are both *document* buttons, so they sit
            // together on the left; the running page/word readout is view state
            // and hugs the zoom cluster it belongs with (`centerRight`).
            left={
              <ArticlerPageButton
                layout={layout}
                onPatch={patchLayout}
                onPatchMargin={patchMargins}
              />
            }
            centerRight={
              <span className="ctt-art-status">
                <FileText size={13} />
                {t('articler.page')} {pageCount} · {words} {t('articler.words')}
              </span>
            }
            zoomPct={Math.round(zoom * 100)}
            onZoomOut={() => setZoom((z) => clampZoom(z - ZOOM_STEP))}
            onZoomIn={() => setZoom((z) => clampZoom(z + ZOOM_STEP))}
            onReset={() => setZoom(1)}
          />
        </div>
      </ViewerFrame>

      {/* Inline prompt overlay — rendered OUTSIDE `.viewer-main` so its
          `position: fixed` layer can never be clipped by the viewport's
          `overflow: hidden` (a transformed ancestor would also break it). */}
      <ArticlerAsk req={askReq} onAnswer={answerAsk} />
    </>
  )
}
