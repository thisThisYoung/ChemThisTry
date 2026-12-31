import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../../i18n'

/** Capture-phase Escape closes the active sub-panel, even when an input has focus. */
export function useSubPanelEscape(open: boolean, onClose?: () => void) {
  const cb = useRef(onClose)
  cb.current = onClose
  useEffect(() => {
    if (!open) return
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      ev.stopImmediatePropagation()
      cb.current?.()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])
}

/** Elements that keep their own mouse semantics (typing, clicking, selecting). */
const DRAG_EXCLUDE = 'input, select, textarea, button, a, label, [role="button"], [contenteditable], .no-drag'

/** Drag offset for a positioned sub-panel; starts from the title/handle or any non-interactive area. */
export function useSubPanelDrag(enabled: boolean) {
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  useEffect(() => {
    if (!enabled) setOffset({ x: 0, y: 0 })
  }, [enabled])

  const startDrag = (ev: ReactMouseEvent, onStart?: () => void) => {
    if (ev.button !== 0) return
    const target = ev.target as HTMLElement | null
    if (target?.closest(DRAG_EXCLUDE)) return
    const sx = ev.clientX, sy = ev.clientY
    const base = { ...offset }
    onStart?.()
    const move = (m: MouseEvent) => {
      setOffset({ x: base.x + m.clientX - sx, y: base.y + m.clientY - sy })
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    document.body.style.cursor = 'grabbing'
    document.body.style.userSelect = 'none'
    ev.preventDefault()
  }
  return { offset, startDrag }
}

/**
 * Global behavior bridge for legacy modal sub-panels (.modal-overlay, .pt-overlay,
 * .ctt-art-ask-overlay). Panels built with ModuleDialog / useSubPanelEscape already
 * own their Escape and drag behavior; this bridge gives every remaining dialog the
 * same Esc-to-close and draggable-title semantics without duplicating hooks.
 */
export function SubPanelHost() {
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      const hosts = Array.from(document.querySelectorAll<HTMLElement>(
        '.modal-overlay, .pt-overlay, .ctt-art-ask-overlay',
      ))
      const host = hosts[hosts.length - 1]
      if (!host) return
      // A newer managed flyout/dialog (PortalFlyout / ModuleDialog / settings pop)
      // handles its own Escape and must not be shadowed by an older underlying modal.
      const managed = Array.from(document.querySelectorAll<HTMLElement>('[data-module-subpanel="true"]'))
      const hostZ = Number(getComputedStyle(host).zIndex) || 0
      if (managed.some((el) => (Number(getComputedStyle(el).zIndex) || 0) >= hostZ)) return
      ev.preventDefault()
      ev.stopImmediatePropagation()
      host.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      if (host.isConnected) host.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }

    const PANEL = '.modal-panel, .pt-modal, .ctt-art-ask'
    const NO_DRAG =
      'input, select, textarea, button, a, label, [role="button"], [contenteditable], .no-drag, ' +
      '.modal-body, .modal-list, .modal-actions, .pref-body, .pref-nav, .help-body, .pt-grid, .pt-frags, .scroll'
    const onDown = (ev: MouseEvent) => {
      if (ev.button !== 0) return
      const target = ev.target as HTMLElement | null
      const panel = target?.closest<HTMLElement>(PANEL)
      if (!panel || target?.closest(NO_DRAG)) return
      const sx = ev.clientX, sy = ev.clientY
      const baseX = Number(panel.dataset.dragX) || 0
      const baseY = Number(panel.dataset.dragY) || 0
      const move = (m: MouseEvent) => {
        const x = baseX + m.clientX - sx
        const y = baseY + m.clientY - sy
        panel.dataset.dragX = String(x)
        panel.dataset.dragY = String(y)
        panel.style.transform = `translate(${x}px, ${y}px)`
      }
      const up = () => {
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', up)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
      document.body.style.cursor = 'grabbing'
      document.body.style.userSelect = 'none'
      ev.preventDefault()
    }

    window.addEventListener('keydown', onKey, true)
    // Capture phase: modal panels call stopPropagation() on mousedown to keep
    // backdrop dismissal from firing; a bubble listener would never see them.
    document.addEventListener('mousedown', onDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      document.removeEventListener('mousedown', onDown, true)
    }
  }, [])
  return null
}

/** Shared modal sub-panel: Escape + outside-click dismissal, draggable title bar, unified typography. */
export function ModuleDialog({
  open,
  title,
  hint,
  onClose,
  width = 400,
  zIndex = 10000,
  testId,
  children,
}: {
  open: boolean
  title: string
  hint?: string
  onClose: () => void
  width?: number
  zIndex?: number
  testId?: string
  children: ReactNode
}) {
  const t = useT()
  const { offset, startDrag } = useSubPanelDrag(open)
  useSubPanelEscape(open, onClose)
  if (!open) return null
  return createPortal(
    <div
      className="module-subpanel-backdrop"
      style={{ zIndex }}
      onMouseDown={onClose}
    >
      <div
        className="module-subpanel module-dialog-card"
        data-module-subpanel="true"
        data-testid={testId}
        style={{ width, transform: `translate(${offset.x}px, ${offset.y}px)` }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="module-subpanel-title" onMouseDown={(e) => startDrag(e)}>
          <span>
            {title}
            {hint && <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-secondary)', marginLeft: 6 }}>{hint}</span>}
          </span>
          <button
            type="button"
            className="module-subpanel-close"
            title={t('common.close')}
            aria-label={t('common.close')}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="module-dialog-body">{children}</div>
      </div>
    </div>,
    document.body,
  )
}

/**
 * Shared centered, non-modal sub-panel: portals to <body>, centered on screen,
 * transparent backdrop (no workspace dimming), Esc + outside-click dismissal,
 * draggable by any non-interactive area. Used by status-bar popovers.
 */
export function ModulePopover({
  open,
  onClose,
  width,
  className = '',
  testId,
  extraDataAttr,
  anchor,
  children,
}: {
  open: boolean
  onClose: () => void
  width?: number
  className?: string
  testId?: string
  extraDataAttr?: string
  anchor?: HTMLElement | null
  children: ReactNode
}) {
  const { offset, startDrag } = useSubPanelDrag(open)
  useSubPanelEscape(open, onClose)
  const ref = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    if (!open) return
    const onDown = (ev: MouseEvent) => {
      const t = ev.target as Node | null
      if (!t || ref.current?.contains(t) || anchor?.contains(t)) return
      onCloseRef.current()
    }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [open, anchor])
  if (!open) return null
  return createPortal(
    <div
      ref={ref}
      className={`module-subpanel module-popover-card ${className}`}
      data-module-subpanel="true"
      data-testid={testId}
      {...(extraDataAttr ? { [extraDataAttr]: '' } : {})}
      style={{
        position: 'fixed',
        top: '50%',
        left: '50%',
        zIndex: 1200,
        width,
        maxHeight: 'calc(100vh - 40px)',
        transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px))`,
        cursor: 'move',
      }}
      onMouseDown={(e) => startDrag(e)}
    >
      {children}
    </div>,
    document.body,
  )
}
