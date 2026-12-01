import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Upload } from 'lucide-react'

export interface ExportItem {
  key: string
  label: string
  disabled?: boolean
}

/**
 * Shared toolbar "Export" control used by every viewer module.
 *
 * Renders a single icon button (upload glyph — the same upward arrow Canvas
 * and the other viewers use); clicking it opens a popover listing the supported
 * export formats.
 *
 * The popover is rendered through a portal on `document.body` with
 * `position: fixed` and a high z-index (see `.export-menu-portal`) so it always
 * paints ABOVE module content — including Articler, whose main tree contains
 * `position: fixed` overlays at z-index up to 10000 and a `zoom` stacking
 * context that would otherwise trap / cover a plain `position: absolute`
 * popover living inside the toolbar. This keeps the control visually identical
 * to Canvas (downward, right-aligned) while making the layering robust across
 * every module.
 */
export function ExportButton({
  items,
  onSelect,
  title,
}: {
  items: ExportItem[]
  onSelect: (key: string) => void
  title: string
}) {
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [coords, setCoords] = useState<{ top: number; right: number } | null>(null)

  // Position the fixed popover just below the button, right-aligned to it.
  useLayoutEffect(() => {
    if (!open || !btnRef.current) return
    const r = btnRef.current.getBoundingClientRect()
    setCoords({ top: Math.round(r.bottom + 4), right: Math.round(window.innerWidth - r.right) })
  }, [open])

  // Close on outside click / Escape. The portal lives on <body>, so we must
  // check BOTH the trigger button and the menu itself (not just one wrapper).
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (btnRef.current && btnRef.current.contains(t)) return
      if (menuRef.current && menuRef.current.contains(t)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="tool-btn"
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Upload size={16} />
      </button>
      {open &&
        coords &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            className="export-menu"
            style={{ position: 'fixed', top: coords.top, right: coords.right, zIndex: 10001 }}
          >
            {items.map((it) => (
              <button
                key={it.key}
                type="button"
                role="menuitem"
                disabled={it.disabled}
                className="export-menu-item"
                onClick={() => {
                  setOpen(false)
                  onSelect(it.key)
                }}
              >
                {it.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  )
}
