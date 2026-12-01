/**
 * ActionTracker — view formatting.
 *
 * Turns structural data into what the overlay draws. Two deliberate omissions,
 * both following Blender's tracker rather than a log viewer:
 *
 *   • **Mouse actions carry no button wording.** The little mouse figure shows
 *     which button was used by lighting that segment, so printing `左键` next to
 *     it would be redundant. Only the *extra* information is printed: a drag's
 *     displacement, a wheel's magnitude.
 *   • **Nothing is timestamped.** No elapsed time, no duration, no coordinates.
 *     The row's life span on screen is the timing.
 *
 * Formatting happens at RENDER time so switching the UI language re-labels rows
 * that are already on screen.
 */
import type { AtButton, AtEvent, AtHeld, AtMods, AtRowView } from './types'

export type AtTranslator = (key: string) => string

const WHEEL_ARROW: Record<NonNullable<AtHeld['wheel']>, string> = {
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
}

/** Key names are conventionally Latin even in CJK UIs, so only the meta key differs. */
const IS_MAC =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

/**
 * Modifier key caps, in conventional order. Works for both an event's modifiers
 * and the live hold read-out (same four booleans).
 *
 * Key names are conventionally Latin even in CJK UIs, so only the meta key
 * differs: ⌘ on macOS, Win elsewhere. The kbd figure already draws the layout,
 * so the small caps are just a reminder.
 */
export function modCaps(mods: AtMods): string[] {
  const out: string[] = []
  if (mods.ctrl) out.push('Ctrl')
  if (mods.meta) out.push(IS_MAC ? '⌘' : 'Win')
  if (mods.alt) out.push('Alt')
  if (mods.shift) out.push('Shift')
  return out
}

/** i18n key for a mouse button's name. */
const BUTTON_KEY: Record<AtButton, string> = {
  left: 'btnLeft',
  middle: 'btnMiddle',
  right: 'btnRight',
  other: 'btnOther',
}

/** `×5`, or empty when the row folded nothing. */
function repeatLabel(n?: number): string {
  const v = n ?? 1
  return v > 1 ? `×${v}` : ''
}

function signed(v: number): string {
  const r = Math.round(v)
  return r > 0 ? `+${r}` : String(r)
}

/** Wheel / drag extra information, axis-aware. */
function wheelTail(ev: AtEvent): string {
  const dy = ev.deltaY ?? 0
  const dx = ev.deltaX ?? 0
  const vertical = Math.abs(dy) >= Math.abs(dx)
  const d = vertical ? dy : dx
  const arrow = vertical ? (d < 0 ? '↑' : '↓') : d < 0 ? '←' : '→'
  return `${arrow} ${Math.round(Math.abs(d))}`
}

/**
 * Map a button to the figure's segments. The middle button is the wheel — that
 * is where the scroll wheel physically sits on a mouse, and it is how Blender's
 * figure reads too.
 */
function mouseSlot(button: AtButton): { button: AtButton | null; wheel: boolean } {
  return { button, wheel: button === 'middle' }
}

export function formatEvent(ev: AtEvent): AtRowView {
  const mods = modCaps(ev.mods)
  const repeat = repeatLabel(ev.n)

  switch (ev.kind) {
    case 'key':
      return { caps: [...mods, ev.key ?? ''], tail: '', repeat }

    case 'click':
    case 'dbl':
      return { caps: [], tail: '', repeat, mouse: mouseSlot(ev.button ?? 'left') }

    case 'drag':
      return {
        caps: [],
        tail: `Δ(${signed(ev.dx ?? 0)}, ${signed(ev.dy ?? 0)})`,
        repeat: '',
        mouse: mouseSlot(ev.button ?? 'left'),
      }

    case 'wheel':
      return { caps: [], tail: wheelTail(ev), repeat, mouse: { button: null, wheel: true } }
  }
}

/**
 * Hover text for a history row — the figure-led rows would otherwise be
 * unreadable to assistive tech (and to anyone wondering which button lit up).
 */
export function eventTitle(ev: AtEvent, t: AtTranslator): string {
  if (ev.kind === 'key') return [...modCaps(ev.mods), ev.key ?? ''].join(' + ')
  const view = formatEvent(ev)
  const parts: string[] = []
  if (ev.kind === 'wheel') parts.push(t('actiontracker.wheel'))
  else if (ev.button) parts.push(t(BUTTON_KEY[ev.button]))
  if (view.tail) parts.push(view.tail)
  if (view.repeat) parts.push(view.repeat)
  return parts.join(' ')
}

/** Hover text for the hold read-out: which mouse buttons are down right now. */
export function heldTitle(held: AtHeld, t: AtTranslator): string {
  const parts: string[] = []
  for (const b of ['left', 'middle', 'right', 'other'] as const) {
    if (held[b]) parts.push(t(BUTTON_KEY[b]))
  }
  if (held.wheel) parts.push(`${t('actiontracker.wheel')} ${WHEEL_ARROW[held.wheel]}`)
  return parts.join(' + ')
}