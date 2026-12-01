import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { useT } from '../../i18n'
import HexColorInput from './HexColorInput'

// ---- Color helpers --------------------------------------------------------
// Parse a CSS color (hex / rgb() / rgba() / transparent) into a solid #rrggbb
// hex plus an alpha in [0,1]. Used by the color-picker controls so the swatch
// and the picker always have a valid hex to show, while the alpha of existing
// semi-transparent fills (e.g. rgba(59,130,246,0.10)) is kept.
export type ParsedColor = { hex: string; alpha: number }
export const parseColor = (v: unknown): ParsedColor => {
  const s = String(v ?? '').trim().toLowerCase()
  if (!s || s === 'transparent') return { hex: '#000000', alpha: 0 }
  if (s[0] === '#') {
    let h = s.slice(1)
    if (h.length === 3) h = h.split('').map((c) => c + c).join('')
    if (h.length === 6) return { hex: '#' + h, alpha: 1 }
  }
  const m = s.match(/rgba?\(([^)]+)\)/)
  if (m) {
    const parts = m[1].split(',').map((p) => p.trim())
    const [r, g, b] = parts.map((p) => parseInt(p, 10))
    const a = parts.length >= 4 ? parseFloat(parts[3]) : 1
    const toHex = (n: number) => n.toString(16).padStart(2, '0')
    if (![r, g, b].some(Number.isNaN)) return { hex: `#${toHex(r)}${toHex(g)}${toHex(b)}`, alpha: a }
  }
  // Unknown string (named color etc.) — fall back to black, full opacity.
  return { hex: '#000000', alpha: 1 }
}
// Serialize back: keep alpha only when it's < 1 (preserves the light-fill look).
export const toColor = (hex: string, alpha: number): string =>
  alpha >= 1 ? hex : (() => {
    const r = parseInt(hex.slice(1, 3), 16)
    const g = parseInt(hex.slice(3, 5), 16)
    const b = parseInt(hex.slice(5, 7), 16)
    return `rgba(${r},${g},${b},${alpha})`
  })()

// ---- HSV <-> hex ----------------------------------------------------------
type HSV = { h: number; s: number; v: number } // h: 0-360, s/v: 0-100
const hexToHsv = (hex: string): HSV => {
  const r = parseInt(hex.slice(1, 3), 16) / 255
  const g = parseInt(hex.slice(3, 5), 16) / 255
  const b = parseInt(hex.slice(5, 7), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return { h, s: max === 0 ? 0 : (d / max) * 100, v: max * 100 }
}
const hsvToHex = (h: number, s: number, v: number): string => {
  const S = s / 100
  const V = v / 100
  const c = V * S
  const hp = h / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  let r = 0, g = 0, b = 0
  if (hp < 1) { r = c; g = x }
  else if (hp < 2) { r = x; g = c }
  else if (hp < 3) { g = c; b = x }
  else if (hp < 4) { g = x; b = c }
  else if (hp < 5) { r = x; b = c }
  else { r = c; b = x }
  const m = V - c
  const to = (n: number) => Math.round((n + m) * 255).toString(16).padStart(2, '0')
  return `#${to(r)}${to(g)}${to(b)}`
}

// ── Color picker ──────────────────────────────────────────────────────────
// A single RGB channel box (0-255). Draft-backed so typing "15" doesn't fight
// the controlled value; commits live as you type, resets when the external
// color changes.
const RgbField = ({ label, value, onCommit }: { label: string; value: number; onCommit: (n: number) => void }) => {
  const [draft, setDraft] = useState<string | null>(null)
  useEffect(() => { setDraft(null) }, [value])
  const commit = (raw: string) => {
    if (!raw) return
    const n = parseInt(raw, 10)
    if (Number.isNaN(n)) return
    onCommit(Math.min(255, Math.max(0, n)))
  }
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: 'var(--text-tertiary)' }}>
      {label}
      <input
        value={draft ?? String(value)}
        inputMode="numeric"
        onChange={(e) => {
          const v = e.target.value.replace(/[^0-9]/g, '').slice(0, 3)
          setDraft(v)
          commit(v)
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
        style={{
          width: 38,
          height: 22,
          boxSizing: 'border-box',
          fontSize: 11,
          padding: '0 3px',
          border: '1px solid var(--border-tertiary)',
          borderRadius: 3,
          background: 'var(--bg-secondary)',
          color: 'var(--text-secondary)',
        }}
      />
    </label>
  )
}

// A swatch button that opens a compact in-app color picker (saturation/value
// area + hue bar + RGB + typable hex). Positioned next to the button — not the
// OS-native dialog. `label` is optional: bare mode (swatch only) drops in
// wherever a native <input type="color"> used to sit.
export const ColorField = ({
  label,
  value,
  onChange,
  allowTransparent = true,
  mixed = false,
}: {
  // Optional: when omitted the field renders bare (swatch only, no label row)
  // so it can drop in anywhere a native <input type="color"> used to sit.
  label?: string
  value: string
  onChange: (v: string) => void
  allowTransparent?: boolean
  mixed?: boolean
}) => {
  const wrapRef = useRef<HTMLDivElement>(null)
  const { hex, alpha } = useMemo(() => parseColor(value), [value])
  const isTransparent = alpha <= 0
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const t = useT()

  // The popover edits a DRAFT colour: dragging / RGB / hex only touch local
  // state and the popover preview. The external value (and whatever undo
  // history backs it) changes exactly once — when the user presses OK.
  // Closing the popover any other way (outside click, Cancel, re-click swatch)
  // discards the draft.
  const [hsv, setHsv] = useState<HSV>(() => hexToHsv(hex))
  const [draftAlpha, setDraftAlpha] = useState(1)
  const hsvRef = useRef(hsv)
  hsvRef.current = hsv
  const draftHex = useMemo(() => hsvToHex(hsv.h, hsv.s, hsv.v), [hsv])

  // RGB channel values for the 0-255 boxes; committing a channel rebuilds the
  // draft hex and keeps the draft alpha.
  const rgb = useMemo(() => ({
    r: parseInt(draftHex.slice(1, 3), 16),
    g: parseInt(draftHex.slice(3, 5), 16),
    b: parseInt(draftHex.slice(5, 7), 16),
  }), [draftHex])
  const commitRgb = (channel: 'r' | 'g' | 'b', n: number) => {
    const to = (x: number) => x.toString(16).padStart(2, '0')
    const next = { ...rgb, [channel]: n }
    const nextHex = `#${to(next.r)}${to(next.g)}${to(next.b)}`
    const nextHsv = hexToHsv(nextHex)
    hsvRef.current = nextHsv
    setHsv(nextHsv)
  }

  // Close on outside click.
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  const openPopover = () => {
    const el = wrapRef.current
    if (el) {
      const r = el.getBoundingClientRect()
      // Popover ≈ 240px tall (SV 140 + hue + RGB row + hex/OK row); prefer
      // below, flip above when out of room.
      const below = window.innerHeight - r.bottom > 246
      // Clamp horizontally so the popover never spills off the right/left edge.
      const x = Math.min(Math.max(8, r.left), window.innerWidth - 236)
      setPos({ x, y: below ? r.bottom + 4 : r.top - 246 })
    }
    if (!open) {
      // Seed the draft from the current external value on every open.
      const start = parseColor(value)
      const startHsv = hexToHsv(start.hex)
      hsvRef.current = startHsv
      setHsv(startHsv)
      setDraftAlpha(start.alpha)
    }
    setOpen((o) => !o)
  }

  // Dragging only moves the draft (and restores full opacity, matching the
  // old native-input semantics); the external value changes on OK.
  const commitPick = (next: HSV) => {
    hsvRef.current = next
    setHsv(next)
    setDraftAlpha(1)
  }

  const confirmDraft = () => {
    onChange(toColor(draftHex, draftAlpha))
    setOpen(false)
  }

  // Saturation/value area + hue bar dragging (pointer capture via window).
  const svRef = useRef<HTMLDivElement>(null)
  const hueRef = useRef<HTMLDivElement>(null)
  // Chromium can deliver a stray click to the swatch button right after a
  // popover drag ends (pointerdown's preventDefault suppresses the compat
  // mousedown/mouseup but the synthesized click can still hit the swatch),
  // which would toggle the popover closed and drop the draft. Ignore swatch
  // clicks within a short window after a drag.
  const dragEndAtRef = useRef(0)
  const startDrag = (which: 'sv' | 'hue', e: React.PointerEvent) => {
    e.preventDefault()
    // Capture the pointer on the bar so moves outside it keep updating.
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) } catch { /* noop */ }
    const apply = (clientX: number, clientY: number) => {
      const cur = hsvRef.current
      if (which === 'sv') {
        const el = svRef.current
        if (!el) return
        const r = el.getBoundingClientRect()
        const s = Math.min(100, Math.max(0, ((clientX - r.left) / r.width) * 100))
        const v = Math.min(100, Math.max(0, (1 - (clientY - r.top) / r.height) * 100))
        commitPick({ ...cur, s, v })
      } else {
        const el = hueRef.current
        if (!el) return
        const r = el.getBoundingClientRect()
        const h = Math.min(359.99, Math.max(0, ((clientX - r.left) / r.width) * 360))
        commitPick({ ...cur, h })
      }
    }
    apply(e.clientX, e.clientY)
    const move = (ev: PointerEvent) => apply(ev.clientX, ev.clientY)
    const up = () => {
      dragEndAtRef.current = Date.now()
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const swatch: CSSProperties = mixed
    ? { backgroundColor: 'var(--bg-secondary)' }
    : isTransparent
      ? {
          backgroundColor: '#fff',
          backgroundImage:
            'linear-gradient(45deg,#ccc 25%,transparent 25%),linear-gradient(-45deg,#ccc 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#ccc 75%),linear-gradient(-45deg,transparent 75%,#ccc 75%)',
          backgroundSize: '8px 8px',
          backgroundPosition: '0 0,0 4px,4px -4px,-4px 0',
        }
      : { backgroundColor: hex }

  return (
    <div>
      {label != null && <label className="panel-label">{label}</label>}
      <div ref={wrapRef} style={{ position: 'relative' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            title={mixed ? t('canvas.mixed') : isTransparent ? t('canvas.transparentHint') : value}
            onClick={() => {
              // Ignore the stray click Chromium fires right after a popover drag.
              if (Date.now() - dragEndAtRef.current < 350) return
              openPopover()
            }}
            style={{
              width: 28,
              height: 22,
              padding: 0,
              border: '1px solid var(--border-tertiary)',
              borderRadius: 4,
              cursor: 'pointer',
              ...swatch,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--text-tertiary)',
              fontSize: 13,
              fontWeight: 700,
            }}
          >
            {mixed ? '?' : null}
          </button>
          {allowTransparent && (
            <button
              type="button"
              title={isTransparent ? t('canvas.transparentCurrent') : t('canvas.makeTransparent')}
              onClick={() => onChange(isTransparent ? hex : 'transparent')}
              style={{
                width: 26,
                height: 22,
                border: '1px solid var(--border-tertiary)',
                borderRadius: 4,
                background: 'var(--bg-secondary)',
                cursor: 'pointer',
                fontSize: 12,
                color: isTransparent ? 'var(--text-tertiary)' : 'var(--text-primary)',
              }}
            >
              ∅
            </button>
          )}
        </div>
        {open && (
          <div
            style={{
              position: 'fixed',
              top: pos.y,
              left: pos.x,
              zIndex: 1200,
              width: 228,
              background: 'var(--bg-primary)',
              border: '1px solid var(--border-tertiary)',
              borderRadius: 8,
              padding: 10,
              boxShadow: '0 10px 30px rgba(0,0,0,0.22)',
            }}
          >
            {/* Saturation (x) / value (y) area for the current hue. */}
            <div
              ref={svRef}
              onPointerDown={(e) => startDrag('sv', e)}
              style={{
                width: '100%',
                height: 140,
                borderRadius: 6,
                cursor: 'crosshair',
                position: 'relative',
                touchAction: 'none',
                background: `linear-gradient(to top, #000, rgba(0,0,0,0)), linear-gradient(to right, #fff, rgba(255,255,255,0)), hsl(${hsv.h}, 100%, 50%)`,
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  left: `${hsv.s}%`,
                  top: `${100 - hsv.v}%`,
                  width: 12,
                  height: 12,
                  borderRadius: '50%',
                  border: '2px solid #fff',
                  boxShadow: '0 0 3px rgba(0,0,0,0.5)',
                  transform: 'translate(-50%, -50%)',
                  pointerEvents: 'none',
                  backgroundColor: draftHex,
                }}
              />
            </div>
            {/* Hue bar (0-360 across). */}
            <div
              ref={hueRef}
              onPointerDown={(e) => startDrag('hue', e)}
              style={{
                marginTop: 8,
                height: 12,
                borderRadius: 6,
                cursor: 'pointer',
                position: 'relative',
                touchAction: 'none',
                background: 'linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)',
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  left: `${(hsv.h / 360) * 100}%`,
                  top: '50%',
                  width: 14,
                  height: 14,
                  borderRadius: '50%',
                  border: '2px solid #fff',
                  boxShadow: '0 0 3px rgba(0,0,0,0.5)',
                  transform: 'translate(-50%, -50%)',
                  pointerEvents: 'none',
                  backgroundColor: `hsl(${hsv.h}, 100%, 50%)`,
                }}
              />
            </div>
            {/* RGB channel boxes (0-255) — draft only. The picker has no
                alpha control, so no alpha readout is shown here either. */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
              <RgbField label="R" value={rgb.r} onCommit={(n) => commitRgb('r', n)} />
              <RgbField label="G" value={rgb.g} onCommit={(n) => commitRgb('g', n)} />
              <RgbField label="B" value={rgb.b} onCommit={(n) => commitRgb('b', n)} />
            </div>
            {/* Preview + typable hex + Cancel / OK on one row (equal heights).
                Only OK pushes the new colour to the external value (single
                undo step); closing any other way discards. */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
              <span
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 4,
                  border: '1px solid var(--border-tertiary)',
                  backgroundColor: draftHex,
                  opacity: draftAlpha <= 0 ? 0.25 : draftAlpha,
                  flexShrink: 0,
                }}
              />
              <HexColorInput
                value={draftHex}
                width={74}
                style={{ height: 22, boxSizing: 'border-box' }}
                onChange={(v) => {
                  const next = hexToHsv(v)
                  hsvRef.current = next
                  setHsv(next)
                }}
              />
              <span style={{ flex: 1 }} />
              <button
                type="button"
                onClick={() => setOpen(false)}
                style={{
                  height: 22,
                  boxSizing: 'border-box',
                  padding: '0 8px',
                  fontSize: 11,
                  border: '1px solid var(--border-tertiary)',
                  borderRadius: 3,
                  background: 'var(--bg-secondary)',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={confirmDraft}
                style={{
                  height: 22,
                  boxSizing: 'border-box',
                  padding: '0 10px',
                  fontSize: 11,
                  border: '1px solid var(--accent)',
                  borderRadius: 3,
                  background: 'var(--accent)',
                  color: '#fff',
                  cursor: 'pointer',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                {t('common.ok')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
