import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useSubPanelDrag, useSubPanelEscape } from './subPanel'

export type PortalFlyoutMode = 'anchor-right' | 'anchor-below' | 'cursor' | 'center'

export interface PortalFlyoutProps {
  /** When false, render nothing (caller controls visibility). Default true. */
  open?: boolean
  /**
   * 'anchor-right' (default): pin the popup to the right of `anchor`
   *   (top-aligned). Used by toolbox flyouts that overflow the narrow mobile
   *   drawer to the right.
   * 'cursor': pin the popup at the {x,y} in `cursor`. Used by menus summoned at
   *   the pointer (e.g. Canvas's Add palette on long-press).
   */
  mode?: PortalFlyoutMode
  /** Owner element. Drives position in 'anchor-right' mode and is always
   *  treated as "inside" (clicks on it never close the flyout — this swallows
   *  the trailing synthesized event of the long-press/right-click that opened
   *  us). Optional in 'cursor' mode but recommended there too. */
  anchor?: HTMLElement | null
  /** Cursor coordinate for 'cursor' mode. */
  cursor?: { x: number; y: number }
  /** Wrapper class. The portal wrapper is `position: fixed` and pinned by the
   *  component, so any positioning rules on the children must be neutralized
   *  (see index.css `.tool-group-popup-portal *`). */
  className?: string
  /** Called when the user clicks/taps/right-clicks outside the flyout. */
  onClose?: () => void
  children: ReactNode
}

// Swallow events that land within this window after the flyout opens. Covers
// any stray synthetic event the platform fires right after the opening gesture
// that the anchor-ignore rule below doesn't catch.
const GUARD_MS = 220

/**
 * Mobile-safe popover host for sub-level toolbox flyouts.
 *
 * Portals its children out to <body> and pins them with `position: fixed`,
 * escaping the 56px mobile toolbox drawer whose `overflow-y: auto` (forced to
 * `overflow-x: auto` per spec) clips any right-opening absolute popup. Desktop
 * callers can use it too — it behaves identically to an in-place absolute
 * popup, just anchored to the same element via fixed positioning.
 *
 * Outside dismissal: a capture-phase `mousedown` / `touchstart` / `contextmenu`
 * on <body> closes the flyout unless the event target is inside the popup or
 * inside `anchor`. The anchor exception is what stops the long-press release
 * (whose target is the owner button) from instantly dismissing the menu that
 * the long-press just opened.
 */
export function PortalFlyout({
  open = true,
  mode = 'anchor-right',
  anchor,
  cursor,
  className = 'tool-group-popup-portal',
  onClose,
  children,
}: PortalFlyoutProps) {
  const popupRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const { offset, startDrag } = useSubPanelDrag(open)
  const openTimeRef = useRef(0)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useSubPanelEscape(open, () => onCloseRef.current?.())

  // Position computation + scroll/resize follow (drag offset is applied on top).
  useLayoutEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    openTimeRef.current = Date.now()

    const compute = () => {
      if (mode === 'center') {
        setPos({ top: 0, left: 0 })
      } else if (mode === 'anchor-right' && anchor) {
        const r = anchor.getBoundingClientRect()
        setPos({ top: r.top, left: r.right + 6 })
      } else if (mode === 'anchor-below' && anchor) {
        const r = anchor.getBoundingClientRect()
        const w = popupRef.current?.offsetWidth ?? 280
        const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8))
        setPos({ top: r.bottom + 6, left })
      } else if (mode === 'cursor' && cursor) {
        setPos({ top: cursor.y, left: cursor.x })
      } else {
        setPos(null)
      }
    }
    compute()
    // On first open the popup has not mounted yet, so its width is unknown;
    // recompute once mounted to clamp 'anchor-below' accurately.
    const raf = mode === 'anchor-below' ? requestAnimationFrame(compute) : 0
    const onScroll = () => compute()
    const onResize = () => compute()
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, mode, anchor, cursor])

  // Outside-click / touch / contextmenu closes the flyout.
  useEffect(() => {
    if (!open) return
    const isInside = (t: EventTarget | null) =>
      !!(t instanceof Node && (popupRef.current?.contains(t) || (anchor && anchor.contains(t))))

    const onOutside = (e: Event) => {
      if (isInside(e.target)) return
      if (Date.now() - openTimeRef.current < GUARD_MS) return
      onCloseRef.current?.()
    }
    document.addEventListener('mousedown', onOutside, true)
    document.addEventListener('touchstart', onOutside, true)
    document.addEventListener('contextmenu', onOutside, true)
    return () => {
      document.removeEventListener('mousedown', onOutside, true)
      document.removeEventListener('touchstart', onOutside, true)
      document.removeEventListener('contextmenu', onOutside, true)
    }
  }, [open, anchor])

  if (!open || !pos) return null
  const style: CSSProperties = mode === 'center'
    ? {
        position: 'fixed',
        top: '50%',
        left: '50%',
        zIndex: 1000,
        transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px))`,
        cursor: 'move',
      }
    : {
        position: 'fixed',
        top: pos.top + offset.y,
        left: pos.left + offset.x,
        zIndex: 1000,
        cursor: 'move',
      }
  return createPortal(
    <div
      ref={popupRef}
      className={`module-subpanel ${className}`}
      data-module-subpanel="true"
      style={style}
      onMouseDown={(e) => startDrag(e)}
    >
      {children}
    </div>,
    document.body,
  )
}
