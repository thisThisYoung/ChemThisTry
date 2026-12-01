import { useEffect, useRef, type CSSProperties } from 'react'
import { useProjectStore } from '../../store/projectStore'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useT } from '../../i18n'
import { getCreatableDocTypes } from '../../plugins/registry'
import { docTypeIcon } from '../../lib/docIcons'

// Cursor-anchored popover listing every document type the "New" UI supports.
// Selecting an entry creates that document and opens it. Closes on outside
// click or Escape. Reuses the same data source (getCreatableDocTypes) and
// labels (menubar.<type>) as the MenuBar quick-create bar.
export default function NewDocMenu({
  x,
  y,
  onClose,
  folderId,
}: {
  x: number
  y: number
  onClose: () => void
  folderId?: string | null
}) {
  const t = useT()
  const addDoc = useProjectStore((s) => s.addDoc)
  const openDoc = useWorkspaceStore((s) => s.openDoc)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [onClose])

  const items = getCreatableDocTypes()
  const labelFor = (type: string) =>
    t(type === 'flowviewer' ? 'menubar.flow' : `menubar.${type}`)

  // Keep the menu inside the viewport.
  const left = Math.min(x, window.innerWidth - 220)
  const top = Math.min(y, window.innerHeight - items.length * 36 - 48)

  const menuStyle: CSSProperties = {
    position: 'fixed',
    left,
    top,
    zIndex: 2000,
    minWidth: 200,
    background: 'var(--bg-primary)',
    border: '0.5px solid var(--border-tertiary)',
    borderRadius: 'var(--radius-sm)',
    boxShadow: '0 6px 20px rgba(0,0,0,0.18)',
    padding: '6px 0',
  }

  return (
    <div ref={ref} style={menuStyle} role="menu">
      <div
        style={{
          padding: '4px 12px 6px',
          fontSize: 11,
          fontWeight: 600,
          color: 'var(--text-tertiary)',
          textTransform: 'uppercase',
          letterSpacing: 0.4,
        }}
      >
        {t('explorer.newDoc')}
      </div>
      {items.map(({ type }) => {
        const Glyph = docTypeIcon(type)
        return (
          <button
            key={type}
            type="button"
            role="menuitem"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              width: '100%',
              padding: '8px 12px',
              border: 'none',
              background: 'transparent',
              color: 'var(--text-primary)',
              fontSize: 13,
              cursor: 'pointer',
              textAlign: 'left',
            }}
            onClick={() => {
              const doc = addDoc(type, undefined, folderId ?? undefined)
              openDoc(doc)
              useProjectStore.getState().requestSelectDoc(doc.id)
              onClose()
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--accent-soft, rgba(124,119,221,0.14))')}
            onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
          >
            <Glyph size={16} style={{ color: 'var(--accent)', flex: '0 0 auto' }} />
            <span>{labelFor(type)}</span>
          </button>
        )
      })}
    </div>
  )
}
