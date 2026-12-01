import { useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { useT } from '../../i18n'

/**
 * Draggable vertical split: a top row and a bottom row with a drag handle
 * between them. Used by Moleculer / GraphViewer / Canvas so the Outliner (top)
 * and Properties (bottom) panels can be resized by dragging.
 *
 * The top row is content-sized by default (no forced blank gap when its content
 * is short) and capped so the bottom row always keeps a visible strip; very
 * long top content scrolls internally via its own .panel-section-body. Dragging
 * the handle pins an explicit pixel height on the top row.
 */
export function PanelSplit({ top, bottom }: { top: ReactNode; bottom: ReactNode }) {
  const t = useT()
  const [splitPx, setSplitPx] = useState<number | null>(null)
  const splitRef = useRef<HTMLDivElement>(null)
  const splitDragging = useRef(false)
  const onSplitterDown = (e: ReactMouseEvent) => {
    e.preventDefault()
    splitDragging.current = true
    const move = (ev: MouseEvent) => {
      if (!splitDragging.current || !splitRef.current) return
      const rect = splitRef.current.getBoundingClientRect()
      if (rect.height <= 0) return
      let px = ev.clientY - rect.top
      px = Math.max(90, Math.min(rect.height - 140, px))
      setSplitPx(px)
    }
    const up = () => {
      splitDragging.current = false
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  const topStyle: CSSProperties = splitPx != null ? { height: splitPx, flex: '0 0 auto' } : {}

  return (
    <div className="ws-phonecol mol-split" ref={splitRef}>
      <div className="ws-col-left mol-row" style={topStyle}>{top}</div>
      <div className="mol-splitter" onMouseDown={onSplitterDown} title={t('panel.dragToResize')}>
        <span className="mol-splitter-grip" />
      </div>
      <div className="ws-col-right mol-row">{bottom}</div>
    </div>
  )
}
