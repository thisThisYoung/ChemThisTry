import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export interface RadialToolItem {
  id: string
  icon: ReactNode
  title: string
}

interface RadialToolMenuProps {
  items: RadialToolItem[]
  x: number
  y: number
  onSelect: (id: string) => void
  onClose: () => void
}

const RADIUS = 86
const ITEM_SIZE = 48
const DEADZONE = 28
const HUB_SIZE = 56

export function RadialToolMenu({ items, x, y, onSelect, onClose }: RadialToolMenuProps) {
  const n = items.length
  const [mouse, setMouse] = useState<{ dx: number; dy: number } | null>(null)
  const activeIndexRef = useRef(-1)

  const { activeIndex, itemAngles } = useMemo(() => {
    const angles = items.map((_, i) => -90 + (360 / n) * i)
    if (!mouse) return { activeIndex: -1, itemAngles: angles }
    const dist = Math.hypot(mouse.dx, mouse.dy)
    if (dist < DEADZONE) return { activeIndex: -1, itemAngles: angles }
    const angle = Math.atan2(mouse.dy, mouse.dx) * (180 / Math.PI)
    let best = -1
    let bestDiff = Infinity
    for (let i = 0; i < n; i++) {
      let diff = Math.abs(angle - angles[i])
      if (diff > 180) diff = 360 - diff
      if (diff < bestDiff) {
        bestDiff = diff
        best = i
      }
    }
    return { activeIndex: best, itemAngles: angles }
  }, [items, mouse, n])

  activeIndexRef.current = activeIndex


  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      setMouse({ dx: e.clientX - x, dy: e.clientY - y })
    }
    const onUp = (e: MouseEvent) => {
      if (e.button !== 0) return
      e.preventDefault()
      const idx = activeIndexRef.current
      if (idx >= 0 && items[idx]) onSelect(items[idx].id)
      else onClose()
    }
    const onKeyUp = (e: KeyboardEvent) => {
      // Match on `e.code` so an active IME (which reports `e.key === 'Process'`
      // during composition) can't hide the Shift/A release that commits the pick.
      const isShiftOrA =
        e.code === 'KeyA' ||
        e.code === 'ShiftLeft' ||
        e.code === 'ShiftRight' ||
        e.key === 'Shift'
      if (isShiftOrA) {
        e.preventDefault()
        e.stopPropagation()
        const idx = activeIndexRef.current
        if (idx >= 0 && items[idx]) {
          // Drag-flick mode: a tool is highlighted, so release commits the
          // selection (Blender-style flick-and-release).
          onSelect(items[idx].id)
        }
        // Tap mode: Shift+A was pressed and released without flicking (cursor
        // still in the centre deadzone, idx === -1). Keep the wheel open so the
        // user can move the mouse to highlight a tool and click to select.
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('keydown', onKeyDown, true)
    // Seed with current pointer position if already known from the opening event.
    // The wheel is centered at the cursor, so without movement we start in the
    // deadzone (intentional — release without flicking cancels, Blender-style).
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [items, onSelect, onClose, x, y])

  if (n === 0) return null

  return createPortal(
    <div
      className="rtm-overlay"
      onContextMenu={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <div className="rtm-wheel" style={{ left: x, top: y }}>
        {items.map((it, i) => {
          const angle = itemAngles[i] * (Math.PI / 180)
          const dx = Math.cos(angle) * RADIUS
          const dy = Math.sin(angle) * RADIUS
          const active = i === activeIndex
          return (
            <button
              key={it.id}
              type="button"
              className={`rtm-item${active ? ' active' : ''}`}
              title={it.title}
              style={{ transform: `translate(${dx}px, ${dy}px)${active ? ' scale(1.12)' : ''}` }}
            >
              <span className="rtm-ico">{it.icon}</span>
              <span className="rtm-num">{i + 1}</span>
            </button>
          )
        })}
        <div className="rtm-hub" title="取消 (Esc / 右键)">
          <svg className="rtm-hub-ring" viewBox="0 0 56 56">
            <circle
              cx="28"
              cy="28"
              r="24"
              fill="none"
              stroke="var(--border-secondary)"
              strokeWidth="3"
            />
            {activeIndex >= 0 && (
              <HubArc n={n} angle={itemAngles[activeIndex]} />
            )}
          </svg>
        </div>
      </div>
    </div>,
    document.body
  )
}

function HubArc({ n, angle }: { n: number; angle: number }) {
  const r = 24
  const circumference = 2 * Math.PI * r
  const sector = 360 / n
  const arcLen = circumference / n
  const startAngle = angle - sector / 2
  const offset = -(startAngle / 360) * circumference
  return (
    <circle
      cx="28"
      cy="28"
      r={r}
      fill="none"
      stroke="var(--accent)"
      strokeWidth="4"
      strokeDasharray={`${arcLen} ${circumference - arcLen}`}
      strokeDashoffset={offset}
      strokeLinecap="butt"
    />
  )
}
