import { useState } from 'react'
import { X, Plus } from 'lucide-react'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useProjectStore } from '../../store/projectStore'
import { useResponsiveStore } from '../../store/responsiveStore'
import type { PaneNode } from '../../types'
import { useT } from '../../i18n'

export default function TabBar({
  pane,
  onClose,
}: {
  pane: PaneNode
  onClose: (paneId: string, tabId: string) => void
}) {
  const setActiveTab = useWorkspaceStore((s) => s.setActiveTab)
  const reorderTab = useWorkspaceStore((s) => s.reorderTab)
  const splitPane = useWorkspaceStore((s) => s.splitPane)
  const closePane = useWorkspaceStore((s) => s.closePane)
  const canClosePane = useWorkspaceStore((s) => s.panes.length > 1)
  const docs = useProjectStore((s) => s.docs)
  const isPhoneWeb = useResponsiveStore((s) => s.isPhoneWeb)
  const t = useT()

  // Drag-to-reorder state: which tab is being dragged, and which tab is the
  // current drop target (for the insertion indicator).
  const [dragId, setDragId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)

  const resetDrag = () => {
    setDragId(null)
    setOverId(null)
  }

  return (
    <div
      className="flex"
      style={{
        alignItems: 'center',
        height: 34,
        borderBottom: '0.5px solid var(--border-tertiary)',
        background: 'var(--bg-secondary)',
        overflowX: 'auto',
      }}
    >
      {pane.tabs.map((tab) => {
        const active = tab.id === pane.activeTabId
        const modified = docs[tab.docId]?.modified
        const isDragging = dragId === tab.id
        const isOver = overId === tab.id && dragId !== null && dragId !== tab.id
        return (
          <div
            key={tab.id}
            draggable
            onClick={() => setActiveTab(pane.id, tab.id)}
            onDragStart={(e) => {
              setDragId(tab.id)
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('text/plain', tab.id)
            }}
            onDragOver={(e) => {
              if (dragId === null || dragId === tab.id) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'move'
              if (overId !== tab.id) setOverId(tab.id)
            }}
            onDrop={(e) => {
              e.preventDefault()
              if (dragId && dragId !== tab.id) {
                reorderTab(pane.id, dragId, tab.id)
              }
              resetDrag()
            }}
            onDragEnd={resetDrag}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '0 8px 0 10px',
              height: 34,
              cursor: 'pointer',
              fontSize: 13,
              whiteSpace: 'nowrap',
              userSelect: 'none',
              borderRight: '0.5px solid var(--border-tertiary)',
              background: active ? 'var(--bg-primary)' : 'transparent',
              color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
              opacity: isDragging ? 0.4 : 1,
              boxShadow: isOver ? 'inset 2px 0 0 var(--accent)' : undefined,
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 140 }}>
              {docs[tab.docId]?.name ?? tab.title}
            </span>
            {modified && <span style={{ color: 'var(--warning)', fontSize: 10 }}>●</span>}
            <button
              onClick={(e) => {
                e.stopPropagation()
                onClose(pane.id, tab.id)
              }}
              style={{ padding: 0, border: 'none', background: 'transparent', display: 'flex' }}
              title={t('common.close')}
            >
              <X size={13} />
            </button>
          </div>
        )
      })}
      <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 2, paddingRight: 6 }}>
        {/* 手机版（isPhoneWeb）不提供拆分窗格：屏幕放不下两个并排文档，
            拆分只会得到纵向窄条。桌面端保留。 */}
        {!isPhoneWeb && (
          <button className="pane-btn" onClick={() => splitPane()} title={t('common.splitPane')}>
            <Plus size={14} />
          </button>
        )}
        {canClosePane && (
          <button className="pane-btn" onClick={() => closePane(pane.id)} title={t('common.closePane')}>
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  )
}
