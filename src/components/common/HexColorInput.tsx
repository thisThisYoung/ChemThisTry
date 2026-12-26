import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'

/**
 * Controlled hex color text input — accepts `#RRGGBB`, `#RGB` or the bare
 * forms without the leading `#`. Commits on Enter or blur; invalid text turns
 * the border red and does NOT fire onChange, so the surrounding control keeps
 * its last valid color. Escape restores the external value.
 *
 * Companion to every `<input type="color">` in the app: wherever a color can
 * be picked, it can also be typed as a hex code.
 */
export default function HexColorInput({
  value,
  onChange,
  width = 74,
  style,
  placeholder = '#RRGGBB',
}: {
  /** External color. Omit for an uncontrolled input (e.g. execCommand-style
   *  color buttons where no source value exists) — the draft is then the only
   *  state and every valid commit fires onChange. */
  value?: string
  onChange: (hex: string) => void
  width?: number | string
  style?: CSSProperties
  placeholder?: string
}) {
  const [draft, setDraft] = useState(value ?? '')
  const [invalid, setInvalid] = useState(false)
  // Resync when the external value changes (swatch pick, palette pick, undo…).
  useEffect(() => {
    if (value !== undefined) { setDraft(value); setInvalid(false) }
  }, [value])
  const commit = () => {
    const s = draft.trim().replace(/^#/, '')
    const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s
    if (/^[0-9a-fA-F]{6}$/.test(full)) {
      const hex = `#${full.toLowerCase()}`
      if (value === undefined || hex !== value.toLowerCase()) onChange(hex)
      setInvalid(false)
    } else {
      setInvalid(true)
    }
  }
  return (
    <input
      type="text"
      value={draft}
      placeholder={placeholder}
      spellCheck={false}
      title="#RRGGBB"
      onChange={(e) => { setDraft(e.target.value); setInvalid(false) }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
          ;(e.target as HTMLInputElement).blur()
        } else if (e.key === 'Escape') {
          setDraft(value ?? '')
          setInvalid(false)
          ;(e.target as HTMLInputElement).blur()
        }
      }}
      style={{
        width,
        fontFamily: 'ui-monospace, Menlo, monospace',
        fontSize: 11,
        padding: '1px 4px',
        border: `1px solid ${invalid ? 'var(--danger, #e5484d)' : 'var(--border-tertiary)'}`,
        borderRadius: 3,
        background: 'var(--bg-secondary)',
        color: 'var(--text-primary)',
        ...style,
      }}
    />
  )
}
