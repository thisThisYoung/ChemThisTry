import { useCallback, useEffect, useRef, useState } from 'react'
import type { InputHTMLAttributes } from 'react'

export interface ClearableNumberProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> {
  /** Parent value. May be '' when the field is intentionally blank (e.g. a theme default). */
  value: number | ''
  /** Called with a finite number whenever the user enters a valid value. */
  onChange: (v: number) => void
  min?: number
  max?: number
  step?: number
  /**
   * When true, an emptied field is allowed to stay blank (and `onEmpty` fires)
   * instead of reverting to the previous value on blur. Use for OPTIONAL fields
   * (axis range / break / tick anchor+step) where clearing means "unset".
   */
  allowEmpty?: boolean
  /** Called when the field is emptied (only when `allowEmpty` is set). */
  onEmpty?: () => void
  /**
   * When true (default), the value is clamped to `min` on EVERY keystroke, so
   * a negative / sub-min number never reaches the parent state. This protects
   * fields like `barWidth` from invalid ECharts input. When false, clamping is
   * deferred to blur: the typed digits show verbatim while editing, which
   * avoids corrupting multi-digit entry whose first digit is below `min`
   * (e.g. typing "12" for a font size with min 8 would otherwise become "82").
   * Use `false` for non-negative fields where no out-of-range value is fatal.
   */
  eagerClamp?: boolean
}

// Trim floating-point noise (e.g. 0.1 + 0.2) without inventing extra digits.
const fmt = (n: number): string => {
  if (!Number.isFinite(n)) return ''
  const r = Math.round(n * 1e6) / 1e6
  return String(r)
}

/**
 * A controlled numeric input that CAN BE CLEARED, AND stepped by the mouse
 * wheel (consistent with Canvas' `WheelNumber`).
 *
 * Plain `<input type="number" value={num}>` snaps back to the last digit (or
 * collapses to 0) the moment the field is emptied, because the controlled
 * `value` is always a number. This component keeps a LOCAL DRAFT string so the
 * user can delete everything and retype; the parent only ever receives finite
 * numbers. On blur, an empty / incomplete field restores the external value
 * (or blank) — it never force-writes 0, so negative coords / unset fields are
 * not clobbered.
 *
 * Wheel behaviour: hovering the field and scrolling steps the value by `step`
 * (default 1) in BOTH directions and suppresses panel/page scrolling via a
 * native non-passive `wheel` listener (React's `onWheel` is passive, so its
 * `preventDefault` would be ignored). The `ctt-invert-wheel` preference flips
 * the direction. Arrow keys are intentionally left for text-cursor movement
 * (this is a free-text decimal field, unlike the pure-number WheelNumber).
 */
export function ClearableNumber(props: ClearableNumberProps) {
  const { value, onChange, min, max, step = 1, className, style, placeholder, disabled, allowEmpty, onEmpty, eagerClamp, ...rest } = props
  const inputRef = useRef<HTMLInputElement | null>(null)
  const cbRef = useRef(onChange)
  cbRef.current = onChange
  const onEmptyRef = useRef(onEmpty)
  onEmptyRef.current = onEmpty
  // True while the user is actively typing — so external value changes (parent
  // state / props) still refresh the display even while focused, without
  // clobbering an in-progress keystroke.
  const typingRef = useRef(false)

  // Live mirrors of props the native wheel listener needs (closures would
  // otherwise capture stale values across renders).
  const textRef = useRef<string>('')
  const minRef = useRef(min)
  minRef.current = min
  const maxRef = useRef(max)
  maxRef.current = max
  const stepRef = useRef(step)
  stepRef.current = step
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled
  const cleanupRef = useRef<(() => void) | null>(null)

  const display = value === '' || value == null ? '' : fmt(value)
  const [text, setText] = useState<string>(display)
  textRef.current = text

  // Sync from external value changes only when NOT focused OR when the change
  // did not originate from this field's own typing.
  useEffect(() => {
    if (inputRef.current !== document.activeElement || !typingRef.current) setText(display)
  }, [display])

  // Step the value by `dir` (+1 / −1) × step, clamped to min/max. Shared by the
  // input-level wheel listener and exposed on the DOM node so an ancestor
  // scroll container can also drive it (mutually exclusive via stopPropagation).
  const applyStep = useCallback((dir: number) => {
    if (disabledRef.current) return
    const base = Number(textRef.current)
    const cur = Number.isFinite(base) ? base : 0
    let next = cur + dir * (stepRef.current ?? 1)
    if (minRef.current != null) next = Math.max(minRef.current, next)
    if (maxRef.current != null) next = Math.min(maxRef.current, next)
    const r = Math.round(next * 1e6) / 1e6
    const s = fmt(r)
    textRef.current = s
    setText(s)
    cbRef.current(r)
  }, [])

  // Attach the native non-passive wheel listener via a stable callback ref so
  // it is bound to the live node for the component's whole lifetime. Also
  // expose `applyStep` on the node for ancestor scroll containers.
  const setRef = useCallback((node: HTMLInputElement | null) => {
    cleanupRef.current?.()
    cleanupRef.current = null
    inputRef.current = node
    if (!node) return
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) return // let pinch-zoom / cmd-wheel pass through
      e.preventDefault()
      e.stopPropagation()
      const d = e.deltaY !== 0 ? e.deltaY : e.deltaX
      let dir = d < 0 ? -1 : 1
      try { if (localStorage.getItem('ctt-invert-wheel') === '1') dir = -dir } catch {}
      applyStep(dir)
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    ;(node as unknown as { __cttStep?: (dir: number) => void }).__cttStep = applyStep
    cleanupRef.current = () => {
      node.removeEventListener('wheel', onWheel)
      delete (node as unknown as { __cttStep?: (dir: number) => void }).__cttStep
    }
  }, [applyStep])

  useEffect(() => () => { cleanupRef.current?.() }, [])

  return (
    <input
      ref={setRef}
      type="text"
      data-ctt-number="true"
      inputMode="decimal"
      className={className}
      style={style}
      placeholder={placeholder}
      disabled={disabled}
      value={text}
      onChange={(e) => {
        const raw = e.target.value.replace(/[^\d.\-]/g, '')
        // Always reflect the keystroke locally so the field CAN be emptied;
        // only valid numbers (and intermediate '-' / '.') are pushed up.
        typingRef.current = true
        setText(raw)
        if (raw === '' || raw === '-' || raw === '.') {
          // Emptied an optional field → notify the parent to unset it live.
          if (raw === '' && allowEmpty) onEmptyRef.current?.()
          return
        }
        const v = Number(raw)
        if (Number.isFinite(v)) {
          // By default we eagerly clamp to `min` on every keystroke so a
          // negative / sub-min number never reaches the parent (e.g. barWidth
          // = -5 would break ECharts). For non-negative fields where the first
          // digit of a multi-digit number is below `min` (font sizes: typing
          // "12" starts with "1" < 8), eager clamping corrupts the entry
          // ("12" → "82"). When `eagerClamp` is false, defer clamping to blur
          // so the typed digits show verbatim and are only clamped on commit.
          const doClamp = eagerClamp !== false && min != null
          const clamped = doClamp ? Math.max(min, v) : v
          cbRef.current(clamped)
          if (clamped !== v) setText(fmt(clamped))
        }
      }}
      onBlur={() => {
        typingRef.current = false
        const n = Number(text)
        if (text === '') {
          if (allowEmpty) {
            // Keep the field blank and tell the parent it's now unset.
            onEmptyRef.current?.()
            setText('')
            return
          }
          // Non-optional field: restore the previous (or blank) value — never
          // forces 0, so negative / required fields aren't clobbered.
          setText(display)
          return
        }
        if (!Number.isFinite(n)) {
          setText(display)
          return
        }
        let final = n
        if (min != null) final = Math.max(min, final)
        if (max != null) final = Math.min(max, final)
        cbRef.current(final)
        setText(fmt(final))
      }}
      {...rest}
    />
  )
}
