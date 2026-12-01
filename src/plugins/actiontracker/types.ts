/**
 * ActionTracker — data model.
 *
 * Events are stored **structurally** (which button, which key, how far it
 * moved) rather than as pre-formatted strings. The overlay formats each row at
 * render time, which is what lets a language switch re-label rows that are
 * already on screen — impossible if the rows held finished sentences.
 *
 * The shape deliberately carries no timestamps, durations, coordinates or
 * target elements: the display is a Blender-style overlay, not a debug console,
 * and `ts` exists only so the recorder can expire entries.
 */

export interface AtMods {
  ctrl: boolean
  meta: boolean
  alt: boolean
  shift: boolean
}

export type AtButton = 'left' | 'middle' | 'right' | 'other'

/**
 * `key`  — a key was pressed (OS auto-repeat is filtered out upstream).
 * `click`— a press/release pair that did not move (any button, incl. right).
 * `drag` — a press/release pair that moved at least `DRAG_PX`.
 * `dbl`  — a double-click (two click rows folded into one).
 * `wheel`— a scroll gesture.
 */
export type AtKind = 'key' | 'click' | 'drag' | 'dbl' | 'wheel'

export interface AtEvent {
  /** Monotonic sequence number; also the overlay's row identity. */
  id: number
  /** Elapsed ms since the tracker started/cleared — used only for expiry. */
  ts: number
  kind: AtKind

  /** kind === 'key' */
  key?: string

  /** kind === 'click' | 'drag' | 'dbl' */
  button?: AtButton
  /** Movement from press to release — only a drag renders it. */
  dx?: number
  dy?: number

  /** kind === 'wheel' */
  deltaX?: number
  deltaY?: number

  /**
   * How many identical consecutive occurrences this row folded together
   * (Blender's "Repeat Count": `Tab ×5`). Absent means 1.
   */
  n?: number

  mods: AtMods
}

/**
 * Live held input — the overlay's "hold status" read-out.
 * Pure presentation-agnostic booleans; the overlay draws a mouse figure from
 * them and lights the modifier caps.
 */
export interface AtHeld {
  ctrl: boolean
  meta: boolean
  alt: boolean
  shift: boolean
  left: boolean
  middle: boolean
  right: boolean
  other: boolean
  /** Direction of a very recent wheel gesture, or null when it has gone dark. */
  wheel: 'up' | 'down' | 'left' | 'right' | null
}

/**
 * One rendered history line. Produced by `formatEvent()` at render time, so the
 * same event can be re-rendered into a different language.
 *
 * A mouse row carries `mouse` and NO caps: the little mouse figure *is* the
 * label, exactly as in Blender's tracker. A key row carries caps and no mouse.
 */
export interface AtRowView {
  /** Key caps to print, e.g. `['Ctrl', 'Shift', 'K']`. Empty for mouse rows. */
  caps: string[]
  /** Text after the caps, e.g. `Δ(+120, -30)` or `360`. */
  tail: string
  /** `×5` when the row folded repeats together, else empty. */
  repeat: string
  /** Present for mouse rows; drives the inline mouse figure. */
  mouse?: { button: AtButton | null; wheel: boolean }
}
