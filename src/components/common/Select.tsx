import { useEffect, useRef, useState, CSSProperties, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'

export interface SelectOption {
  value: string
  label: string
  group?: string
}

interface SelectProps {
  value: string
  options: SelectOption[]
  onChange: (v: string) => void
  minWidth?: number
  title?: string
  style?: CSSProperties
  /** Optional extra class added to the outer wrapper (size constraints etc.). */
  className?: string
  /** Optional extra class added to the trigger button (e.g. full-width). */
  triggerClassName?: string
  /** Disabled state — grays out the trigger and blocks opening. */
  disabled?: boolean
  /**
   * Show a filter input at the top of the popup (#1361): typing narrows the
   * option list live, so long column lists (error-bar / label-column picks
   * with dozens of dataset columns) stay selectable by keyboard + text.
   * ArrowUp/Down + Enter navigate the FILTERED list; Escape closes.
   */
  filterable?: boolean
  /** Placeholder for the filter input (caller supplies the i18n string). */
  filterPlaceholder?: string
  /** Localized "no matching option" line shown when the filter empties the list. */
  filterNoMatch?: string
}

/**
 * Custom dropdown used in property panels (GraphViewer, DataViewer Plot
 * Console, etc.). Replaces the native <select> for two reasons:
 *
 *  1. A native <select> popup is rendered by the OS on macOS and ignores our
 *     font-size, so the opened menu looked oversized next to the labels
 *     (`--fs-xs` = 11px) around it.
 *  2. The popup is portaled to <body> with fixed positioning, so it is never
 *     clipped by the scrollable settings panel (overflow:auto). It also
 *     tracks viewport scrolling/resizing while open.
 */
export function Select({ value, options, onChange, minWidth, title, style, className, triggerClassName, disabled, filterable, filterPlaceholder, filterNoMatch }: SelectProps) {
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(-1)
  // Filter text (#1361) — only meaningful while open; reset on open so the
  // next session starts unfiltered.
  const [q, setQ] = useState('')
  const filterRef = useRef<HTMLInputElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({ top: 0, left: 0, width: 0 })
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const current = options.find((o) => o.value === value)

  // Filtered option list — the popup and keyboard nav both work on this.
  const ql = q.trim().toLowerCase()
  const shown = filterable && ql ? options.filter((o) => o.label.toLowerCase().includes(ql)) : options

  const place = () => {
    const el = triggerRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    setPos({ top: r.bottom + 4, left: r.left, width: r.width })
  }

  useEffect(() => {
    if (!open) return
    place()
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node
      if (rootRef.current?.contains(t)) return
      if ((t as Element)?.closest?.('.gv-select-pop')) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
      else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setHi((i) => (i + 1 >= shown.length ? 0 : i + 1))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setHi((i) => (i <= 0 ? shown.length - 1 : i - 1))
      } else if (e.key === 'Enter') {
        const pick = hi >= 0 && hi < shown.length ? shown[hi] : shown[0]
        if (pick) {
          onChange(pick.value)
          setOpen(false)
        }
      }
    }
    const onScroll = () => place()
    const onResize = () => place()
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open, hi, shown, onChange])

  const toggle = () => {
    if (disabled) return
    if (!open) {
      setHi(options.findIndex((o) => o.value === value))
      setQ('') // fresh filter each open
      setOpen(true)
    } else setOpen(false)
  }

  let lastGroup: string | undefined = undefined
  const pop = (
    <div
      className="gv-select-pop"
      role="listbox"
      // EXACT trigger width (#1361 r2): the old `minWidth` let long option
      // labels stretch the popup wider than its trigger, which looked broken
      // on the plot console's narrow error-bar / label-column selects. Options
      // that don't fit now ellipsize (full text on hover via title).
      style={{ position: 'fixed', top: pos.top, left: pos.left, width: pos.width }}
    >
      {filterable && (
        // Filter box (#1361). Its own keydown handler STOPS PROPAGATION so
        // the document-level nav listener above never sees these keys (it
        // would otherwise double-handle ArrowUp/Down/Enter/Escape).
        <input
          ref={filterRef}
          className="gv-select-filter"
          autoFocus
          value={q}
          placeholder={filterPlaceholder ?? '…'}
          onChange={(e) => {
            setQ(e.target.value)
            setHi(-1) // restart highlight at "Enter picks first match"
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Escape') setOpen(false)
            else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setHi((i) => (i + 1 >= shown.length ? 0 : i + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setHi((i) => (i <= 0 ? shown.length - 1 : i - 1))
            } else if (e.key === 'Enter') {
              const pick = hi >= 0 && hi < shown.length ? shown[hi] : shown[0]
              if (pick) {
                onChange(pick.value)
                setOpen(false)
              }
            }
          }}
        />
      )}
      {shown.length === 0 && (
        <div className="gv-select-nomatch">{filterNoMatch ?? '∅'}</div>
      )}
      {shown.map((o, i) => {
        const out: ReactNode[] = []
        if (o.group !== lastGroup) {
          lastGroup = o.group
          if (o.group) out.push(<div key={'g' + i} className="gv-select-group">{o.group}</div>)
        }
        out.push(
          <div
            key={o.value}
            role="option"
            aria-selected={o.value === value}
            title={o.label}
            className={'gv-select-opt' + (o.value === value ? ' sel' : '') + (i === hi ? ' hi' : '')}
            onMouseEnter={() => setHi(i)}
            onMouseDown={(e) => {
              e.preventDefault()
              onChange(o.value)
              setOpen(false)
            }}
          >
            {o.label}
          </div>
        )
        return out
      })}
    </div>
  )

  return (
    <div className={className ? `gv-select ${className}` : 'gv-select'} ref={rootRef} style={{ ...(minWidth ? { minWidth } : {}), ...style }}>
      <button
        type="button"
        ref={triggerRef}
        className={`gv-select-trigger${disabled ? ' disabled' : ''}${triggerClassName ? ' ' + triggerClassName : ''}`}
        title={title}
        onClick={toggle}
        disabled={disabled}
      >
        <span className="gv-select-value">{current?.label ?? value}</span>
        <ChevronDown className="gv-select-caret" size={12} strokeWidth={2} aria-hidden />
      </button>
      {open && createPortal(pop, document.body)}
    </div>
  )
}
