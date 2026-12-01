import { Fragment, useRef } from 'react'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useResponsiveStore } from '../../store/responsiveStore'
import { useT } from '../../i18n'
import Pane from './Pane'
import WelcomePage from '../layout/WelcomePage'

const MIN_SIZE = 0.18

export default function WorkspaceRoot() {
  const t = useT()
  const panes = useWorkspaceStore((s) => s.panes)
  const setPaneSize = useWorkspaceStore((s) => s.setPaneSize)
  const isMobile = useResponsiveStore((s) => s.isMobile)
  const isPhoneWeb = useResponsiveStore((s) => s.isPhoneWeb)
  const containerRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    idx: number
    startX: number
    left: number
    right: number
    total: number
  } | null>(null)

  const onResizeStart = (idx: number, e: React.MouseEvent) => {
    e.preventDefault()
    const container = containerRef.current
    if (!container) return
    const left = panes[idx].size ?? 1
    const right = panes[idx + 1].size ?? 1
    dragRef.current = {
      idx,
      startX: e.clientX,
      left,
      right,
      total: left + right,
    }

    const onMove = (ev: MouseEvent) => {
      const d = dragRef.current
      if (!d || !containerRef.current) return
      const w = containerRef.current.getBoundingClientRect().width
      const delta = ((ev.clientX - d.startX) / w) * d.total
      let newLeft = d.left + delta
      let newRight = d.right - delta
      if (newLeft < MIN_SIZE) {
        newRight -= MIN_SIZE - newLeft
        newLeft = MIN_SIZE
      }
      if (newRight < MIN_SIZE) {
        newLeft -= MIN_SIZE - newRight
        newRight = MIN_SIZE
      }
      setPaneSize(panes[d.idx].id, newLeft)
      setPaneSize(panes[d.idx + 1].id, newRight)
    }
    const onUp = () => {
      dragRef.current = null
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  return (
    <div
      ref={containerRef}
      className={`flex fill${isMobile ? ' ws-mobile' : ''}${isPhoneWeb ? ' ws-phoneweb' : ''}`}
      style={{
        minHeight: 0,
        padding: isPhoneWeb ? 2 : 4,
        gap: isPhoneWeb ? 2 : isMobile ? 4 : 0,
        flexDirection: isMobile ? 'column' : 'row',
      }}
    >
      {panes.length === 0 ? (
        <WelcomePage />
      ) : (
        panes.map((pane, i) => (
        <Fragment key={pane.id}>
          {/* The drag-to-resize splitter is mouse-only; on phones the panes
              simply stack (flex column) and each grows by its relative size. */}
          {i > 0 && !isMobile && (
            <div
              className="pane-resizer"
              onMouseDown={(e) => onResizeStart(i - 1, e)}
              title={t('viewer.dragToResizePanes')}
              style={{
                flex: '0 0 6px',
                margin: '0 1px',
                cursor: 'col-resize',
                background: 'transparent',
              }}
            />
          )}
          <div
            style={{
              flexGrow: pane.size ?? 1,
              flexBasis: 0,
              flexShrink: 1,
              minWidth: 0,
              minHeight: 0,
              display: 'flex',
            }}
          >
            <Pane pane={pane} />
          </div>
        </Fragment>
      ))
      )}
    </div>
  )
}
