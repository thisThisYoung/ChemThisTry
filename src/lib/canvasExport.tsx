import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { useProjectStore } from '../store/projectStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useT } from '../i18n'
import type { PlotConfig } from '../types'

export type ExportKind = 'graph' | 'sketch' | 'molecule' | 'plot' | 'svg' | 'flow'

/** Where an exported figure originated, so the canvas can keep it in sync. */
export type ExportSourceType = 'sketcher' | 'moleculer' | 'graph' | 'flow'

/**
 * Linkage metadata attached to a canvas object when it is exported from a
 * viewer. `linked` figures re-render when their source doc changes (Sketcher /
 * Moleculer) or on double-click "update", and double-clicking them re-opens
 * the source viewer.
 */
export interface ExportMeta {
  sourceDocId?: string
  sourceType?: ExportSourceType
  linked?: boolean
  /** For graph exports: the full plot config so the canvas can re-render on data change. */
  meta?: PlotConfig
  /**
   * Caption of the source figure ("图片说明" / image caption). Canvas figures
   * deliberately never draw it — the caption is stored in the target canvas
   * document's "附加信息" (note) field instead, so the picture stays clean and
   * the text remains editable/queryable as metadata.
   */
  note?: string
  /**
   * Data snapshot of the source figure, inherited into the target canvas's
   * "附加信息" as part of the per-figure chunk: chart data TSV (GraphViewer),
   * SMILES list (Sketcher), molecule source text (Moleculer), plain-text
   * abstraction (FlowViewer). Absent when the viewer has no such payload.
   */
  data?: string
  /**
   * Id of the 附加信息 chunk created for THIS import (#1373: every import is
   * its own chunk). Stamped onto the inserted figure object so the chunk's
   * "select" button highlights exactly the figure(s) this import added, even
   * when the same source document was imported multiple times.
   */
  noteChunkId?: string
}

interface QueuedExport {
  canvasId: string
  kind: ExportKind
  imageData: string
  opts?: ExportMeta
}

interface CanvasExportState {
  /** Set when a viewer asks to export; drives the selection modal. */
  modalPending: { kind: ExportKind; imageData: string; opts?: ExportMeta } | null
  /** Set once a target canvas is chosen; consumed by the matching Canvas instance. */
  queued: QueuedExport | null
  /** Transient hint shown when an export cannot proceed (e.g. nothing drawn yet). */
  notice: string | null
  open: (kind: ExportKind, imageData: string, opts?: ExportMeta) => void
  closeModal: () => void
  selectCanvas: (canvasId: string) => void
  createAndSelect: () => void
  clearQueued: () => void
  notify: (msg: string) => void
}

let noticeTimer: ReturnType<typeof setTimeout> | null = null

export const useCanvasExportStore = create<CanvasExportState>((set, get) => ({
  modalPending: null,
  queued: null,
  notice: null,
  open: (kind, imageData, opts) => set({ modalPending: { kind, imageData, opts } }),
  closeModal: () => set({ modalPending: null }),
  selectCanvas: (canvasId) => {
    const pending = get().modalPending
    if (!pending) return
    const doc = useProjectStore.getState().docs[canvasId]
    if (doc) useWorkspaceStore.getState().openDoc(doc)
    // Move the Explorer cursor onto the target canvas as well (selecting an
    // existing canvas from the modal used to open the tab but leave the
    // project tree pointing at the previous document).
    useProjectStore.getState().requestSelectDoc(canvasId)
    const queued = { canvasId, kind: pending.kind, imageData: pending.imageData, opts: pending.opts }
    set({ modalPending: null })
    // Defer setting `queued` until after React commits AND StrictMode's
    // double mount/dispose has settled. A freshly-created canvas mounts an
    // instance, then StrictMode immediately disposes it and mounts a SECOND
    // (surviving) instance. If `queued` were set synchronously here, the FIRST
    // (doomed) instance's on-mount consume would fire and add the figure to a
    // canvas that gets disposed — so it never appears on the live canvas.
    // Deferring guarantees only the surviving canvas instance is mounted and
    // subscribed when `queued` lands, so the figure is added to the live one.
    // This is what makes GraphViewer 2D (SVG→addSvg, whose parse resolves on a
    // microtask *before* React flushes passive effects) reliable — addImage's
    // img.onload (a macrotask after paint) is naturally ordered correctly, which
    // is why 3D/PNG already worked while 2D/SVG did not.
    setTimeout(() => set({ queued }), 0)
  },
  createAndSelect: () => {
    const doc = useProjectStore.getState().addDoc('canvas')
    // selectCanvas now requests the Explorer selection too — no duplicate
    // requestSelectDoc needed here.
    get().selectCanvas(doc.id)
  },
  clearQueued: () => set({ queued: null }),
  notify: (msg) => {
    if (noticeTimer) clearTimeout(noticeTimer)
    set({ notice: msg })
    noticeTimer = setTimeout(() => set({ notice: null }), 3200)
  },
}))

/**
 * Decoupled pub/sub used to keep linked Moleculer figures on the canvas in
 * sync. A live Moleculer viewer, when its source molecule changes, re-captures
 * its thumbnail and `emitThumb`s it; every Canvas instance subscribes via
 * `onThumb` and updates matching linked objects. `requestRecapture` lets a
 * canvas "update now" button ask a (still-alive) Moleculer viewer to recapture.
 */
type ThumbCb = (docId: string, dataUrl: string) => void
type RecaptureCb = (docId: string) => void
const thumbSubs = new Set<ThumbCb>()
const recapSubs = new Set<RecaptureCb>()
export const moleculerLinkBus = {
  emitThumb: (docId: string, dataUrl: string) => thumbSubs.forEach((c) => c(docId, dataUrl)),
  onThumb: (cb: ThumbCb) => {
    thumbSubs.add(cb)
    return () => {
      thumbSubs.delete(cb)
    }
  },
  requestRecapture: (docId: string) => recapSubs.forEach((c) => c(docId)),
  onRecapture: (cb: RecaptureCb) => {
    recapSubs.add(cb)
    return () => {
      recapSubs.delete(cb)
    }
  },
}

/** Modal + toast, portaled to document.body so nothing in the viewer tree can clip or hide it. */
export function CanvasExportUI() {
  const pending = useCanvasExportStore((s) => s.modalPending)
  const notice = useCanvasExportStore((s) => s.notice)
  const closeModal = useCanvasExportStore((s) => s.closeModal)
  const selectCanvas = useCanvasExportStore((s) => s.selectCanvas)
  const createAndSelect = useCanvasExportStore((s) => s.createAndSelect)
  const docs = useProjectStore((s) => s.docs)
  const t = useT()

  return createPortal(
    <>
      {pending && (
        <div className="modal-overlay" onClick={closeModal}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">{t('canvasExport.title')}</div>
            <div className="modal-sub">{t('canvasExport.choose')}</div>
            <div className="modal-list scroll">
              {canvases(docs).length === 0 && (
                <div className="modal-empty">{t('canvasExport.empty')}</div>
              )}
              {canvases(docs).map((c) => (
                <button key={c.id} className="canvas-pick" onClick={() => selectCanvas(c.id)}>
                  <span className="canvas-pick-name">{c.name}</span>
                  <span className="canvas-pick-add">Add →</span>
                </button>
              ))}
            </div>
            <div className="modal-actions canvas-export-actions">
              <button className="primary" onClick={createAndSelect}>
                ＋ {t('canvasExport.newCanvas')}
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

function canvases(docs: Record<string, { type: string; name: string; id: string }>) {
  return Object.values(docs).filter((d) => d.type === 'canvas')
}

/** Shared hook: call `requestExport` from any viewer, render `modal` once in its tree. */
export function useCanvasExport() {
  const open = useCanvasExportStore((s) => s.open)
  const notify = useCanvasExportStore((s) => s.notify)
  return {
    requestExport: open,
    notify,
    modal: <CanvasExportUI />,
  }
}
