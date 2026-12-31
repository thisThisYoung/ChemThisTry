import type { ReactNode } from 'react'
import { useLayoutEffect, useRef, useState } from 'react'
import { ZoomIn, ZoomOut, Maximize2, Info, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { useUiLayoutStore } from '../../store/uiLayoutStore'
import { useResponsiveStore } from '../../store/responsiveStore'
import { useResizeDrag } from '../../lib/useResizeDrag'
import { useT } from '../../i18n'
import { useSubPanelDrag, useSubPanelEscape } from './subPanel'

/**
 * Shared bottom status bar for the viewers (Canvas / Graph / Moleculer).
 *
 * It is designed to be rendered INSIDE the viewer's main content column (the
 * ViewerFrame `children`), NOT as the full-width `bottomBar`. That way it sits
 * only under the main viewport — flanked by the left toolbox and right panel —
 * so every viewer's status bar shares the exact same position relative to the
 * toolbox and panel. The zoom cluster (– / % / + / fit) is right-aligned; any
 * viewer-specific content (dataset info, a Page button, …) goes in `left`.
 */
export function ViewerStatusBar({
  left,
  zoomPct,
  onZoomOut,
  onZoomIn,
  onReset,
  onFit,
  hideZoom,
  // When true, the `left` slot is rendered AFTER the flex spacer so its
  // content sits flush to the right edge (used by the DataViewer's stats).
  // Default keeps the slot on the left for the other viewers.
  rightAlignLeft,
  // Optional content rendered just LEFT of the zoom cluster (after the flex
  // spacer). Used by the DataViewer's "Page" button + popup.
  centerRight,
}: {
  left?: ReactNode
  zoomPct: number
  onZoomOut: () => void
  onZoomIn: () => void
  onReset: () => void
  onFit?: () => void
  // Hide the zoom cluster (e.g. the DataViewer has no zoom) while keeping the
  // shared status-bar chrome + left slot.
  hideZoom?: boolean
  rightAlignLeft?: boolean
  centerRight?: ReactNode
}) {
  const t = useT()
  return (
    <div
      data-ctt-statusbar=""
      style={{
        flex: '0 0 auto',
        height: 28,
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '0 8px',
        fontSize: 12,
        color: 'var(--text-tertiary)',
        background: 'var(--bg-secondary)',
        borderTop: '0.5px solid var(--border-tertiary)',
      }}
    >
      {rightAlignLeft ? <div className="fill" /> : left}
      {!rightAlignLeft && <div className="fill" />}
      {rightAlignLeft && left}
      {centerRight}
      {!hideZoom && (
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <button className="icon-btn" title={t('viewer.zoomOut')} onClick={onZoomOut}>
          <ZoomOut size={15} />
        </button>
        <button
          className="icon-btn"
          title={t('viewer.resetZoom')}
          style={{ minWidth: 52, fontVariantNumeric: 'tabular-nums' }}
          onClick={onReset}
        >
          {zoomPct}%
        </button>
        <button className="icon-btn" title={t('viewer.zoomIn')} onClick={onZoomIn}>
          <ZoomIn size={15} />
        </button>
        {onFit && (
          <button className="icon-btn" title={t('viewer.fitToWindow')} onClick={onFit}>
            <Maximize2 size={15} />
          </button>
        )}
      </div>
      )}
    </div>
  )
}

/**
 * A compact "Extra Info" button that mirrors the bottom-bar "Page" button's
 * visual style (icon + label, 20px tall, accent border when open). Clicking it
 * opens a small popover anchored ABOVE the button; it closes on outside click.
 *
 * It is self-contained (manages its own open/close state) so every viewer can
 * drop it into its status bar without extra wiring. The popover content is
 * supplied via `children`.
 *
 * Used to surface auxiliary metadata that shouldn't clutter the main UI:
 *   - GraphViewer: image declaration + underlying chart data
 *   - DataViewer:  data note (moved out of "Page")
 *   - Sketcher:    SMILES of all structures in the document
 *   - Moleculer:   source-code mode (migrated here)
 *   - Canvas:      image declaration
 *   - FlowViewer:  flowchart abstracted to text
 */
export function ExtraInfoButton({
  children,
  icon,
  width = 320,
  align = 'left',
  open: controlledOpen,
  onOpenChange,
}: {
  children: ReactNode
  icon?: ReactNode
  /** Popover width in px (default 320; widen for data-heavy content). */
  width?: number
  /** Anchor the popover to the left or right edge of the button. */
  align?: 'left' | 'right'
  /** Optional controlled open state (e.g. to coordinate with a sibling popover). */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const t = useT()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = controlledOpen ?? uncontrolledOpen
  const setOpen = (next: boolean | ((v: boolean) => boolean)) => {
    const value = typeof next === 'function' ? next(open) : next
    if (controlledOpen === undefined) setUncontrolledOpen(value)
    onOpenChange?.(value)
  }
  const btnRef = useRef<HTMLButtonElement>(null)
  // The popover anchors UPWARD (bottom: calc(100% + 6px)), so its content grows
  // past the viewport top when it gets tall (e.g. many inherited 附加信息
  // chunks on a canvas). Cap the height to the space actually available between
  // the viewport top and the anchor button, measured at open time (a static
  // vh cap is not enough — the status bar does not always sit at the window
  // bottom, e.g. above a bottom dock). Content then scrolls internally;
  // `overscroll-behavior: contain` keeps the wheel from chaining to the
  // canvas/document behind the popover.
  const [popMax, setPopMax] = useState(680)
  const { offset, startDrag } = useSubPanelDrag(open)
  useSubPanelEscape(open, () => setOpen(false))
  useLayoutEffect(() => {
    if (!open || !btnRef.current) return
    const r = btnRef.current.getBoundingClientRect()
    // Top boundary: the viewer's main area (.viewer-main — the container the
    // status bar lives in, below the toolbar) when findable — the popover must
    // not climb over the toolbar/tab strip above the workspace — falling back
    // to the viewport top. The status bar does not always sit at the window
    // bottom (a bottom dock may sit below it), so the anchor position, not a
    // static vh cap, decides how much room there really is.
    const container =
      (btnRef.current.closest('.viewer-main') as HTMLElement | null) ??
      (btnRef.current.closest('.viewer-frame') as HTMLElement | null)
    const containerTop = container ? container.getBoundingClientRect().top : 0
    const boundary = Math.max(containerTop, 0)
    // Popup bottom lands at r.top - 6; leave an 8px gap to the boundary.
    setPopMax(Math.max(200, Math.min(r.top - boundary - 14, 680)))
  }, [open])
  const popupStyle: React.CSSProperties = {
    position: 'absolute',
    bottom: 'calc(100% + 6px)',
    zIndex: 50,
    width,
    padding: 12,
    background: 'var(--bg-primary)',
    border: '0.5px solid var(--border-tertiary)',
    borderRadius: 10,
    boxShadow: '0 6px 22px rgba(0,0,0,0.22)',
    fontSize: 12,
    boxSizing: 'border-box',
    maxHeight: popMax,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    transform: `translate(${offset.x}px, ${offset.y}px)`,
    cursor: 'move',
  }
  if (align === 'right') popupStyle.right = 0
  else popupStyle.left = 0
  return (
    <div style={{ position: 'relative', flex: '0 0 auto' }}>
      <button
        ref={btnRef}
        type="button"
        title={t('viewer.extraInfo')}
        onClick={() => setOpen((v) => !v)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          height: 20,
          padding: '0 8px',
          fontSize: 12,
          fontWeight: 600,
          color: open ? 'var(--accent)' : 'var(--text-secondary)',
          background: open ? 'var(--bg-primary)' : 'transparent',
          border: `0.5px solid ${open ? 'var(--accent)' : 'var(--border-tertiary)'}`,
          borderRadius: 6,
          cursor: 'pointer',
        }}
      >
        {icon ?? <Info size={14} />}
        {t('viewer.extraInfo')}
      </button>
      {open && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 49 }}
            onMouseDown={() => setOpen(false)}
            onContextMenu={(e) => { e.preventDefault(); setOpen(false) }}
          />
          <div
            data-extra-info-pop
            data-module-subpanel="true"
            className="module-subpanel"
            style={popupStyle}
            onMouseDown={(e) => { e.stopPropagation(); startDrag(e) }}
          >
            {children}
          </div>
        </>
      )}
    </div>
  )
}

/** A vertical icon button used inside the Left Toolbox. */
export function ToolButton({
  icon,
  title,
  active,
  disabled,
  onClick,
  onContextMenu,
  onMouseDown,
  flyout,
}: {
  icon: ReactNode
  title: string
  active?: boolean
  disabled?: boolean
  onClick?: () => void
  // Right-click handler: callers use it to open the sub-level flyout while
  // left-click (onClick) performs the default/current tool.
  onContextMenu?: (e: React.MouseEvent) => void
  // mousedown passthrough. Formatting bars (Articler) use it to preventDefault
  // so a click never moves focus out of the document — the text selection
  // surviving is the whole point of a formatting control. Undefined = untouched.
  onMouseDown?: (e: React.MouseEvent) => void
  // Shows a small caret in the corner to hint the button opens a sub-level
  // (flyout) of variants. Off by default so callers without sub-levels are
  // unaffected (e.g. the Canvas toolbox).
  flyout?: boolean
}) {
  // ---- Long-press support (touch / pen) -----------------------------------
  // Touch screens have no right-click, so a flyout button is opened with a
  // long-press instead (450ms, cancel on >10px drift or pointer leave).
  //
  // Implemented with TOUCH events (not Pointer Events): ArkWeb on HarmonyOS
  // does not reliably deliver pointerdown for touch input (or reports an
  // untrustworthy pointerType), so we key off the universally-supported
  // touchstart/touchend sequence. Mouse right-click keeps its original
  // behavior and never starts the timer (a mouse produces no touch events).
  const LONG_PRESS_MS = 450
  const MOVE_CANCEL_PX2 = 10 * 10
  const timerRef = useRef<number | null>(null)
  const firedRef = useRef(false)
  const suppressCMRef = useRef(false)
  const startRef = useRef<{ x: number; y: number } | null>(null)

  const clearLongPress = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }

  const startLongPress = (x: number, y: number) => {
    if (!onContextMenu) return
    startRef.current = { x, y }
    firedRef.current = false
    clearLongPress()
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      if (disabled) return
      firedRef.current = true
      // Consume any native contextmenu the platform fires after long-press so
      // the flyout isn't toggled a second time. The stub event also carries
      // the touch point (clientX/Y) so callers that anchor a menu at the
      // cursor (e.g. Canvas's Add menu) can position it correctly on touch.
      suppressCMRef.current = true
      onContextMenu({
        preventDefault() {},
        clientX: x,
        clientY: y,
      } as unknown as React.MouseEvent)
    }, LONG_PRESS_MS)
  }

  const handleTouchStart = (e: React.TouchEvent<HTMLButtonElement>) => {
    const t = e.touches[0]
    if (t) startLongPress(t.clientX, t.clientY)
  }

  const handleTouchMove = (e: React.TouchEvent<HTMLButtonElement>) => {
    if (!startRef.current) return
    const t = e.touches[0]
    if (!t) return
    const dx = t.clientX - startRef.current.x
    const dy = t.clientY - startRef.current.y
    if (dx * dx + dy * dy > MOVE_CANCEL_PX2) clearLongPress()
  }

  const handleTouchEnd = () => {
    clearLongPress()
    startRef.current = null
  }

  const handleContextMenu = (e: React.MouseEvent) => {
    if (suppressCMRef.current) {
      suppressCMRef.current = false
      e.preventDefault()
      return
    }
    onContextMenu?.(e)
  }

  const handleClick = (e: React.MouseEvent) => {
    // The pointer-up after a long-press fires a click; swallow it so the
    // default-tool onClick doesn't also run.
    if (firedRef.current) {
      firedRef.current = false
      e.preventDefault()
      e.stopPropagation()
      return
    }
    onClick?.()
  }

  // Tap-to-toggle fallback for the sub-level flyout. Touch screens (notably
  // ArkWeb on HarmonyOS) frequently fail to deliver the long-press reliably,
  // so the corner caret is itself a tappable hit-area that toggles the flyout
  // — no timing-dependent gesture required. Stop propagation so the parent
  // button's default-tool click never fires.
  const handleCaretClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    onContextMenu?.({
      preventDefault() {},
      clientX: 0,
      clientY: 0,
    } as unknown as React.MouseEvent)
  }

  return (
    <button
      type="button"
      className={`tool-btn${active ? ' active' : ''}${disabled ? ' disabled' : ''}${flyout ? ' has-flyout' : ''}`}
      title={title}
      disabled={disabled}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      onMouseDown={onMouseDown}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
    >
      {icon}
      {flyout && (
        <span
          className="tool-btn-caret"
          role="button"
          aria-label={title}
          onTouchStart={(e) => e.stopPropagation()}
          onClick={handleCaretClick}
        >
          <ChevronDown className="tool-btn-caret-icon" size={9} strokeWidth={2.5} aria-hidden />
        </span>
      )}
    </button>
  )
}

/**
 * Standard Workspace component chrome (UI spec v2.1):
 *   Top Toolbar (horizontal) + Left Toolbox (vertical, collapsible)
 *   + Main content + Right Panel (collapsible) + optional BottomBar.
 */
export default function ViewerFrame({
  toolbar,
  toolbox,
  panel,
  children,
  bottomBar,
  region,
}: {
  toolbar?: ReactNode
  toolbox?: ReactNode
  panel?: ReactNode
  children: ReactNode
  bottomBar?: ReactNode
  // Optional layout-region tag (data-region) so global shortcuts can branch on
  // which viewer is active. Only the Canvas viewer passes "canvas"; other
  // viewers leave it undefined and get no region attribute.
  region?: string
}) {
  const t = useT()
  const [tbOpen, setTbOpen] = useState(true)
  const [pnOpen, setPnOpen] = useState(true)
  const isMobile = useResponsiveStore((s) => s.isMobile)
  const isPhoneWeb = useResponsiveStore((s) => s.isPhoneWeb)

  // Resizable right Outliner panel (persisted)
  const outlinerWidth = useUiLayoutStore((s) => s.outlinerWidth)
  const setOutlinerWidth = useUiLayoutStore((s) => s.setOutlinerWidth)
  const commitLayout = useUiLayoutStore((s) => s.commit)
  const outlinerStartRef = useRef(outlinerWidth)
  const onOutlinerResizeDown = useResizeDrag({
    axis: 'x',
    onStart: () => { outlinerStartRef.current = useUiLayoutStore.getState().outlinerWidth },
    onDelta: (d) => setOutlinerWidth(outlinerStartRef.current - d),
    onEnd: () => commitLayout(),
  })

  // On phone-web the right panel docks at the BOTTOM (below the main viewport)
  // instead of overlaying the right edge — portrait screens are too narrow for
  // a side drawer. It is rendered as a sibling of `.viewer-body` in that case
  // (see the two `panelEl &&` placements below). Elsewhere it stays inside
  // `.viewer-body` exactly as before.
  const panelEl = panel ? (
    pnOpen ? (
      <div
        className={`viewer-panel${isPhoneWeb ? ' ws-panel-bottom' : ''}`}
        style={{ flex: '0 0 auto', width: isMobile ? undefined : outlinerWidth }}
      >
        <div className="resize-handle left" onMouseDown={onOutlinerResizeDown} title={t('viewer.dragToResize')} />
        <button
          type="button"
          className={`viewer-collapse${isPhoneWeb ? ' bottom' : ''}`}
          title={t('viewer.collapsePanel')}
          onClick={() => setPnOpen(false)}
        >
          <ChevronRight size={14} strokeWidth={2} aria-hidden />
        </button>
        <div className="viewer-panel-inner">{panel}</div>
      </div>
    ) : (
      <button
        type="button"
          className={`viewer-collapse-edge right${isPhoneWeb ? ' bottom' : ''}`}
          title={t('viewer.expandPanel')}
          onClick={() => setPnOpen(true)}
      >
        <ChevronLeft size={14} strokeWidth={2} aria-hidden />
      </button>
    )
  ) : null

  return (
    <div
      className={`viewer-frame${isMobile ? ' is-mobile' : ''}${toolbox && tbOpen ? ' toolbox-open' : ''}${
        panel ? (pnOpen ? ' panel-open' : '') : ''
      }`}
      data-region={region}
    >
      {toolbar && <div className="viewer-toolbar">{toolbar}</div>}
      <div className="viewer-body">
        {toolbox &&
          (tbOpen ? (
            <div className="viewer-toolbox">
              <div className="viewer-toolbox-inner">{toolbox}</div>
              <button
                type="button"
                className="viewer-collapse"
                title={t('viewer.collapseToolbox')}
                onClick={() => setTbOpen(false)}
              >
                <ChevronLeft size={14} strokeWidth={2} aria-hidden />
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="viewer-collapse-edge left"
              title={t('viewer.expandToolbox')}
              onClick={() => setTbOpen(true)}
            >
              <ChevronRight size={14} strokeWidth={2} aria-hidden />
            </button>
          ))}
        <div className="viewer-main">{children}</div>
        {panelEl && !isPhoneWeb && panelEl}
      </div>
      {panelEl && isPhoneWeb && panelEl}
      {bottomBar && <div className="viewer-bottombar">{bottomBar}</div>}
    </div>
  )
}
