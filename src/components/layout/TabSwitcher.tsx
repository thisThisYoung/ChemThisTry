import { useEffect, useMemo, useRef } from 'react'
import { docTypeIcon } from '../../lib/docIcons'
import { getDocMeta } from '../../plugins/registry'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useProjectStore } from '../../store/projectStore'
import { useT } from '../../i18n'
import { renderSheetThumb } from '../../lib/docThumb'

// Win+Tab-style document switcher overlay.
//
// Opened by Shift+Tab (see App.tsx global keydown). While open it shows a row
// of preview cards — one per project document, open or closed — with the
// current selection highlighted. Holding Shift and pressing Tab again or using
// arrow keys walks the selection (workspaceStore.moveSwitcher); releasing Shift
// commits and navigates (commitSwitcher); Esc or a backdrop click cancels
// without navigating. Clicking a card jumps straight to it.

type SwitcherTab = {
  docId: string
  paneId?: string
  tabId?: string
  title: string
  type: string
}

function SwitcherCard({
  tab,
  selected,
  onSelect,
}: {
  tab: SwitcherTab
  selected: boolean
  onSelect: (docId: string) => void
}) {
  const t = useT()
  // Subscribe to just this doc's thumbnail so only the card whose preview
  // changed re-renders (the active doc refreshes on a debounce while open).
  const thumb = useWorkspaceStore((s) => s.thumbnails[tab.docId])
  const Icon = docTypeIcon(tab.type)
  const meta = getDocMeta(tab.type)

  return (
    <button
      type="button"
      onClick={() => onSelect(tab.docId)}
      style={{
        all: 'unset',
        boxSizing: 'border-box',
        cursor: 'pointer',
        width: 220,
        height: 168,
        borderRadius: 12,
        display: 'flex',
        flexDirection: 'column',
        gap: 0,
        overflow: 'hidden',
        background: 'var(--bg-elevated, var(--bg-secondary))',
        border: selected ? '2px solid var(--accent)' : '2px solid var(--border-tertiary)',
        boxShadow: selected
          ? '0 10px 28px rgba(0,0,0,0.28), 0 0 0 4px var(--accent-soft)'
          : '0 2px 8px rgba(0,0,0,0.12)',
        transform: selected ? 'translateY(-6px)' : 'none',
        transition: 'transform 0.12s ease, box-shadow 0.12s ease, border-color 0.12s ease',
        color: 'var(--text-primary)',
      }}
    >
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg-tertiary)',
        }}
      >
        {thumb ? (
          <img
            src={thumb}
            alt={tab.title || meta.label}
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        ) : (
          <Icon size={34} color="var(--accent)" />
        )}
      </div>
      <div style={{ padding: '8px 10px', borderTop: '1px solid var(--border-tertiary)' }}>
        <div
          title={tab.title}
          style={{
            fontSize: 13,
            fontWeight: 600,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {tab.title || meta.label}
        </div>
        <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{meta.label}</div>
      </div>
    </button>
  )
}

export default function TabSwitcher() {
  const t = useT()
  const open = useWorkspaceStore((s) => s.switcherOpen)
  const index = useWorkspaceStore((s) => s.switcherIndex)
  const items = useWorkspaceStore((s) => s.switcherItems)
  const docs = useProjectStore((s) => s.docs)

  const tabs = useMemo<SwitcherTab[]>(() => {
    return items.map((item) => {
      const doc = docs[item.docId]
      return {
        docId: item.docId,
        paneId: item.paneId,
        tabId: item.tabId,
        title: doc?.name || '',
        type: doc?.type || '',
      }
    })
  }, [items, docs])

  // When the switcher opens, generate previews for any closed sheet documents
  // directly from the dataset store (no need to mount them). Then, for open
  // tabs that still lack a thumbnail, briefly cycle through them one at a time
  // behind the overlay so Pane.tsx can capture them.
  //
  // ⚠️ Deps MUST be [open] only — see detailed comment above.
  const prefetchRef = useRef<AbortController | null>(null)
  useEffect(() => {
    if (!open) {
      prefetchRef.current?.abort()
      prefetchRef.current = null
      return
    }
    const ws = useWorkspaceStore.getState()
    const allItems = ws.switcherItems
    if (allItems.length === 0) return

    const ac = new AbortController()
    prefetchRef.current = ac

    void (async () => {
      // 1) Closed sheet docs can be rendered without mounting.
      const closedSheets = allItems.filter(
        (i) => !i.tabId && docs[i.docId]?.type === 'sheet' && !ws.thumbnails[i.docId],
      )
      for (const item of closedSheets.slice(0, 3)) {
        if (ac.signal.aborted) break
        try {
          const url = renderSheetThumb(item.docId)
          if (url) {
            if (process.env.NODE_ENV !== 'production')
              console.log('[thumb] prefetch closed sheet', item.docId.slice(0, 8))
            ws.setThumbnail(item.docId, url)
          }
        } catch (err) {
          if (process.env.NODE_ENV !== 'production')
            console.error('[thumb] closed sheet render failed', item.docId.slice(0, 8), err)
        }
      }

      // 2) Open tabs still missing thumbnails need to be activated for capture.
      const openTabs = allItems.filter((i) => i.tabId)
      const missing = openTabs.filter((i) => !ws.thumbnails[i.docId]).slice(0, 3)
      if (missing.length === 0) return

      if (process.env.NODE_ENV !== 'production')
        console.log('[thumb] prefetch starting, missing open tabs:', missing.length, missing.map((t) => `${docs[t.docId]?.type}:${t.docId.slice(0, 8)}`))

      // Save original state to restore when all captures finish or switcher closes.
      const originalPane = ws.activePaneId
      const originalTabs: Record<string, string | null> = {}
      for (const p of ws.panes) originalTabs[p.id] = p.activeTabId

      for (const item of missing) {
        if (ac.signal.aborted) break
        if (!item.paneId || !item.tabId) continue
        if (process.env.NODE_ENV !== 'production')
          console.log('[thumb] prefetch switching to', docs[item.docId]?.type, item.docId.slice(0, 8))
        const wss = useWorkspaceStore.getState()
        wss.requestCaptureFor(item.docId)
        wss.setActivePane(item.paneId)
        wss.setActiveTab(item.paneId, item.tabId)
        await new Promise<void>((resolve) => {
          let polls = 0
          const check = () => {
            if (ac.signal.aborted) { resolve(); return }
            if (++polls > 50) { resolve(); return }
            const ws2 = useWorkspaceStore.getState()
            if (!ws2.panes.some((p) => p.tabs.some((t) => t.docId === item.docId))) { resolve(); return }
            if (ws2.captureRequestFor === null || ws2.thumbnails[item.docId]) {
              if (process.env.NODE_ENV !== 'production')
                console.log('[thumb] prefetch done for', item.docId.slice(0, 8), 'after', polls, 'checks')
              resolve()
            } else setTimeout(check, 200)
          }
          setTimeout(check, 600)
        })
      }

      if (!ac.signal.aborted) {
        const ws3 = useWorkspaceStore.getState()
        ws3.setActivePane(originalPane)
        for (const [paneId, tabId] of Object.entries(originalTabs)) {
          if (tabId) ws3.setActiveTab(paneId, tabId)
        }
      }
    })()

    return () => {
      ac.abort()
      prefetchRef.current = null
    }
  }, [open, docs])

  if (!open || tabs.length === 0) return null

  const onCardClick = (docId: string) => {
    const ws = useWorkspaceStore.getState()
    const idx = tabs.findIndex((x) => x.docId === docId)
    if (idx < 0) return
    ws.moveSwitcher(idx - ws.switcherIndex)
    ws.commitSwitcher()
  }

  const kbdStyle: React.CSSProperties = {
    font: 'inherit',
    fontSize: 12,
    padding: '2px 7px',
    borderRadius: 6,
    border: '1px solid var(--border-secondary)',
    background: 'var(--bg-secondary)',
    color: 'var(--text-primary)',
    boxShadow: '0 1px 0 var(--border-tertiary)',
  }

  return (
    <div
      role="dialog"
      aria-label={t('console.switcherTitle')}
      onMouseDown={(e) => {
        // A mousedown on the dimmed backdrop (outside any card) cancels the
        // switcher without navigating anywhere.
        if (e.target === e.currentTarget) useWorkspaceStore.getState().cancelSwitcher()
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 8000,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 18,
        padding: '24px',
        background: 'color-mix(in srgb, var(--bg-primary) 55%, rgba(0,0,0,0.35))',
        backdropFilter: 'blur(2px)',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 14,
          maxWidth: 'min(92vw, 1180px)',
          justifyContent: 'center',
        }}
      >
        {tabs.map((tab, i) => (
          <SwitcherCard key={tab.docId} tab={tab} selected={i === index} onSelect={onCardClick} />
        ))}
      </div>

      <div
        style={{
          fontSize: 13,
          color: 'var(--text-secondary)',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <kbd style={kbdStyle}>Shift</kbd>
        <span>+</span>
        <kbd style={kbdStyle}>Tab</kbd>
        <span>{t('console.switcherHint')}</span>
      </div>
    </div>
  )
}
