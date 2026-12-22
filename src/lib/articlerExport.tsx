import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { useProjectStore, FIGURE_PREFIX } from '../store/projectStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useT } from '../i18n'

/**
 * "→ Articler" export pipeline: lets GraphViewer / Sketcher / Moleculer /
 * Canvas / FlowViewer drop the current figure into an Articler document.
 *
 * Articles persist their body as Markdown (`docs[id].mdText`), so the insert
 * is a plain `![](<data URL>)` image paragraph appended to the source text —
 * the same representation the Articler editor itself writes for images. All
 * data-URL forms are self-contained in the project file with no asset store.
 *
 * Vector figures (Graph/Sketch/Flow/Canvas SVG) are embedded as **base64 SVG
 * data URLs** — crisp at any zoom. Base64 is required because raw/url-encoded
 * SVG markup contains spaces and parentheses that would break the Markdown
 * link destination. The DOCX export path (which only accepts raster images)
 * rasterises those SVG figures in a prepass at export time (see exportDocx).
 * Moleculer is WebGL and stays raster PNG.
 */

interface ArticlerExportState {
  /** Set when a viewer asks to export; drives the selection modal. */
  modalPending: { imageData: string; sourceDocId?: string | null } | null
  /** Transient hint (inserted / failed). */
  notice: string | null
  open: (imageData: string, sourceDocId?: string | null) => void
  closeModal: () => void
  notify: (msg: string) => void
}

let noticeTimer: ReturnType<typeof setTimeout> | null = null

export const useArticlerExportStore = create<ArticlerExportState>((set) => ({
  modalPending: null,
  notice: null,
  open: (imageData, sourceDocId) => set({ modalPending: { imageData, sourceDocId: sourceDocId ?? null } }),
  closeModal: () => set({ modalPending: null }),
  notify: (msg) => {
    if (noticeTimer) clearTimeout(noticeTimer)
    set({ notice: msg })
    noticeTimer = setTimeout(() => set({ notice: null }), 3200)
  },
}))

/** UTF-8-safe base64 (btoa alone throws on non-Latin1 input; SVGs may carry any text). */
function base64Utf8(s: string): string {
  const bytes = new TextEncoder().encode(s)
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(bin)
}

/**
 * Return the SVG markup when `v` is raw SVG source or an SVG data URL, else
 * null. Mirrors the extractSvg helper in vectorExport.ts (kept local so that
 * file stays private to the vector/PPT pipeline).
 */
function extractSvg(v: string): string | null {
  if (/^\s*<svg[\s>]/i.test(v)) return v
  if (!/^data:image\/svg\+xml/i.test(v)) return null
  const comma = v.indexOf(',')
  if (comma < 0) return null
  const meta = v.slice(0, comma)
  const payload = v.slice(comma + 1)
  try {
    if (/;base64$/i.test(meta)) return atob(payload)
    return decodeURIComponent(payload)
  } catch {
    return payload
  }
}

/**
 * Normalise any accepted figure payload into a data URL an `<img>` can
 * consume. SVG figures keep their VECTOR form as a base64 SVG data URL
 * (crisp at any zoom; base64 so the markdown destination stays intact);
 * raster data URLs (Moleculer PNG, user-pasted bitmaps) pass through.
 */
function normalizeImageDataUrl(image: string): string | null {
  const svg = extractSvg(image)
  if (svg) return `data:image/svg+xml;base64,${base64Utf8(svg)}`
  if (/^data:image\//i.test(image)) return image
  return null
}

/**
 * Append the figure as a Markdown image paragraph to an article's source.
 * `setArticleText` intentionally skips Undo/Redo history (the editors manage
 * their own), and the open editor echoes external `mdText` changes through
 * the #1184 setContent chain, so an inserted image appears (and re-paginates)
 * without any editor-side support.
 */
export function insertImageIntoArticle(docId: string, dataUrl: string, sourceDocId?: string | null): boolean {
  const ps = useProjectStore.getState()
  const doc = ps.docs[docId]
  if (!doc || doc.type !== 'article') return false
  const md = (doc.mdText ?? '').replace(/\s*$/, '')
  // Record the exporting viewer's document id in the image title slot as
  // "from=<docId>" so the relation graph can draw a figure-link edge from
  // this article back to the source (graph / sketch / molecule / flow / canvas).
  // Store the figure bytes in the project registry and reference them by a
  // short id so the article's source text stays readable (the long data URL
  // no longer lives inline). The bytes are recovered at render/export time
  // via resolveFigureSrc / FIGURE_PREFIX.
  const figId = ps.addFigure(dataUrl)
  const src = `${FIGURE_PREFIX}${figId}`
  const title = sourceDocId ? `from=${sourceDocId}` : ''
  const img = title ? `![](${src} "${title}")` : `![](${src})`
  ps.setArticleText(docId, `${md}\n\n${img}\n`)
  return true
}

/**
 * Entry point for the viewer modules: normalise the figure, then insert into
 * the active article tab when there is one, else open the selection modal.
 */
export async function requestArticlerInsert(image: string, sourceDocId?: string | null): Promise<void> {
  const store = useArticlerExportStore.getState()
  const dataUrl = normalizeImageDataUrl(image)
  if (!dataUrl) {
    store.notify('Nothing to insert — generate the figure first')
    return
  }
  const w = useWorkspaceStore.getState()
  const activePane = w.panes.find((pn) => pn.id === w.activePaneId)
  const activeTab = activePane?.tabs.find((t) => t.id === activePane.activeTabId)
  const activeDoc = activeTab ? useProjectStore.getState().docs[activeTab.docId] : undefined
  if (activeDoc && activeDoc.type === 'article') {
    insertImageIntoArticle(activeDoc.id, dataUrl, sourceDocId)
    // Keep the Explorer cursor in sync with the tab that received the figure.
    useProjectStore.getState().requestSelectDoc(activeDoc.id)
    store.notify('Figure inserted into the article')
    return
  }
  store.open(dataUrl, sourceDocId)
}

/** Modal + toast, portaled to document.body (same layering as CanvasExportUI). */
export function ArticlerExportUI() {
  const pending = useArticlerExportStore((s) => s.modalPending)
  const notice = useArticlerExportStore((s) => s.notice)
  const closeModal = useArticlerExportStore((s) => s.closeModal)
  const notify = useArticlerExportStore((s) => s.notify)
  const docs = useProjectStore((s) => s.docs)
  const t = useT()

  const selectArticle = (id: string) => {
    const pending = useArticlerExportStore.getState().modalPending
    if (!pending) return
    const ok = insertImageIntoArticle(id, pending.imageData, pending.sourceDocId)
    useArticlerExportStore.setState({ modalPending: null })
    if (ok) {
      // Open the target article so the result is immediately visible.
    const doc = useProjectStore.getState().docs[id]
    if (doc) {
      useWorkspaceStore.getState().openDoc(doc)
      // Open the tab AND move the project tree cursor to the target article.
      useProjectStore.getState().requestSelectDoc(id)
    }
    notify('Figure inserted into the article')
    } else {
      notify('Insert failed')
    }
  }

  const createAndInsert = () => {
    const doc = useProjectStore.getState().addDoc('article')
    // selectArticle now requests the Explorer selection too.
    selectArticle(doc.id)
  }

  return createPortal(
    <>
      {pending && (
        <div className="modal-overlay" onClick={closeModal}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">{t('articlerExport.title')}</div>
            <div className="modal-sub">{t('articlerExport.choose')}</div>
            <div className="modal-list scroll">
              {articles(docs).length === 0 && (
                <div className="modal-empty">{t('articlerExport.empty')}</div>
              )}
              {articles(docs).map((a) => (
                <button key={a.id} className="canvas-pick" onClick={() => selectArticle(a.id)}>
                  <span className="canvas-pick-name">{a.name}</span>
                  <span className="canvas-pick-add">Add →</span>
                </button>
              ))}
            </div>
            <div className="modal-actions canvas-export-actions">
              <button className="primary" onClick={createAndInsert}>
                ＋ {t('articlerExport.newArticle')}
              </button>
              <div className="fill" />
              <button onClick={closeModal}>{t('common.cancel')}</button>
            </div>
          </div>
        </div>
      )}
      {notice && <div className="toast">{notice}</div>}
    </>,
    document.body,
  )
}

function articles(docs: Record<string, { type: string; name: string; id: string }>) {
  return Object.values(docs).filter((d) => d.type === 'article')
}
