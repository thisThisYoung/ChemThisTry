import { Suspense, useEffect, useRef } from 'react'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useFocusStore } from '../../store/focusStore'
import TabBar from './TabBar'
import ErrorBoundary from '../ErrorBoundary'
import type { DocType, PaneNode } from '../../types'
import { getViewer } from '../../plugins/registry'
import { useT } from '../../i18n'
import { captureViewerThumb } from '../../lib/docThumb'
import { DataViewer, GraphViewer, Sketcher, Moleculer, Canvas } from './viewerChunks'

function renderContent(type: string, docId: string) {
  // NOTE: `key={docId}` is essential — without it React reuses one component
  // instance across different docs shown in the same pane position, so the
  // GraphViewer's per-doc state (binding/seed) would leak between graphs.
  //
  // Plugins may register a viewer for a custom doc type; prefer it first.
  const plugin = getViewer(type)
  if (plugin) {
    const PluginViewer = plugin.component
    return <PluginViewer key={docId} docId={docId} />
  }
  switch (type as DocType) {
    case 'sheet':
      return <DataViewer key={docId} docId={docId} />
    case 'graph':
      return <GraphViewer key={docId} docId={docId} />
    case 'sketch':
      return <Sketcher key={docId} docId={docId} />
    case 'molecule':
      return <Moleculer key={docId} docId={docId} />
    case 'canvas':
      return <Canvas key={docId} docId={docId} />
    default:
      return null
  }
}

export default function Pane({ pane }: { pane: PaneNode }) {
  const setActivePane = useWorkspaceStore((s) => s.setActivePane)
  const closeTab = useWorkspaceStore((s) => s.closeTab)
  const activeTab = pane.tabs.find((t) => t.id === pane.activeTabId) ?? null
  const setActiveViewer = useFocusStore((s) => s.setActiveViewer)
  const isActivePane = useWorkspaceStore((s) => s.activePaneId === pane.id)
  const t = useT()
  // Anchors the live viewer DOM so we can snapshot a preview thumbnail for the
  // document switcher while this doc is the active tab.
  const contentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setActivePane(pane.id)
  }, [pane.id, setActivePane])

  // On-demand thumbnail capture for the Win+Tab document switcher.
  // Fires ONLY when `captureRequestFor` in the store matches the active
  // document's docId — the switcher sets this before cycling tabs.  No
  // continuous polling; zero CPU cost during normal editing.
  const thumbTimerRef = useRef<number | undefined>(undefined)
  const captureRequestFor = useWorkspaceStore((s) => s.captureRequestFor)
  const clearCaptureRequest = useWorkspaceStore((s) => s.clearCaptureRequest)
  useEffect(() => {
    const docId = activeTab?.docId
    if (!docId || !contentRef.current) return
    if (captureRequestFor !== docId) return
    const container = contentRef.current
    if (process.env.NODE_ENV !== 'production') console.log('[thumb] capture requested for', docId.slice(0, 8))
    thumbTimerRef.current = window.setTimeout(async () => {
      if (!container.isConnected) return
      try {
        const url = await captureViewerThumb(container, activeTab.type, docId)
        if (url) {
          if (process.env.NODE_ENV !== 'production') console.log('[thumb] capture stored', docId.slice(0, 8), 'len:', url.length)
          useWorkspaceStore.getState().setThumbnail(docId, url)
        } else if (process.env.NODE_ENV !== 'production') {
          console.log('[thumb] capture null/blank', docId.slice(0, 8), url ? `blank(${url.length}b)` : 'null')
        }
      } catch {
        // html2canvas can throw — skip.
      } finally {
        clearCaptureRequest()
      }
    }, 800)
    return () => clearTimeout(thumbTimerRef.current)
  }, [captureRequestFor, activeTab?.docId, clearCaptureRequest])
  // End of thumb capture

  return (
    <div
      className="flex col"
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        border: '0.5px solid var(--border-tertiary)',
        borderRadius: 8,
        // No background fill here — keep it transparent so the viewer's own
        // content bg shows through, avoiding a "second frame" artifact
        // (gray pane bg sandwiched between this border and the canvas page).
        overflow: 'hidden',
      }}
      onMouseDown={() => setActivePane(pane.id)}
      // Blender-style focus: the viewer under the cursor owns keyboard shortcuts.
      // Entering the pane marks its active doc as the focused viewer; leaving the
      // pane is intentionally NOT cleared here (avoids a leave/enter ordering bug
      // when moving between split panes) — non-viewer areas clear it themselves.
      onPointerEnter={() => {
        if (activeTab) setActiveViewer(activeTab.docId)
      }}
    >
      <TabBar pane={pane} onClose={closeTab} />
      <div
        className="fill pane-content"
        ref={contentRef}
        // Tag the ACTIVE pane's content so the in-app agent can locate the
        // current page (collectPageContext) and screenshot + summarise it.
        {...(isActivePane && activeTab
          ? { 'data-active-pane-content': 'true', 'data-doc-id': activeTab.docId, 'data-doc-type': activeTab.type }
          : {})}
        style={{ minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column' }}
      >
        {/* The ErrorBoundary is kept MOUNTED at all times (it is not swapped out
            when `activeTab` becomes null). This matters because closing the
            last tab sets `activeTab` to null, which would otherwise unmount the
            boundary together with the viewer — and any error thrown while the
            viewer tears down (e.g. Fabric / React Flow DOM cleanup) would then
            escape to the top-level boundary and blank the whole app with
            "ChemThisTry failed to render". `resetKey` clears a captured error
            whenever the active document changes, so a transient unmount error
            self-heals instead of sticking. */}
        <ErrorBoundary label={activeTab?.type ?? 'Viewer'} resetKey={activeTab?.docId ?? null}>
          {activeTab ? (
            <Suspense
              fallback={
                <div style={{ color: 'var(--text-tertiary)', textAlign: 'center', marginTop: 40 }}>
                  {t('status.loading').replace('{type}', activeTab.type)}
                </div>
              }
            >
              {renderContent(activeTab.type, activeTab.docId)}
            </Suspense>
          ) : (
            <div
              style={{
                color: 'var(--text-tertiary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                height: '100%',
                textAlign: 'center',
              }}
            >
              {t('pane.noDoc')}
            </div>
          )}
        </ErrorBoundary>
      </div>
    </div>
  )
}
