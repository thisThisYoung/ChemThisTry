/**
 * ActionTracker — input recorder (framework-free).
 *
 * ── Why it is framework-free ───────────────────────────────────────────────
 * ActionTracker is a *plugin*, and `loadPlugins()` runs in App's earliest
 * effect — i.e. OUTSIDE the `<I18nProvider>` subtree. A plugin therefore cannot
 * rely on React context (`useT()` would throw). This module is plain TypeScript
 * with zero React / store imports.
 *
 * ── The model follows Blender's "Screencast Keys" tracker ─────────────────
 * Not a log — a short, self-expiring history plus a live hold read-out:
 *
 *   • Events expire after {@link HISTORY_TTL_MS}     (Blender: "Display Time")
 *   • Consecutive identical input merges into one row with a `×N` counter
 *     (Blender: "Repeat Count" — `Tab ×5`)
 *   • OS key auto-repeat is IGNORED. Holding a key is shown by the *hold
 *     status* instead, so leaning on a key cannot inflate a counter.
 *   • Live held state — modifiers, mouse buttons, recent wheel direction
 *     (Blender: "Hold Status")
 *
 * ── What is deliberately NOT recorded ─────────────────────────────────────
 * `mousemove` is never listened for; the only thing worth knowing about a
 * pointer gesture is whether it was a click or a drag, which `mouseup` decides
 * by comparing against the position remembered at `mousedown`. Likewise no
 * timestamps, durations, coordinates or target elements are kept — Blender's
 * overlay shows none of them, and they are what made an earlier version read
 * like a debug console instead of an overlay.
 *
 * ── Safety rules (non-negotiable) ─────────────────────────────────────────
 * Observer only. Listeners are `{ capture: true }` purely so that app
 * components calling `stopPropagation()` cannot hide events from the tracker —
 * but the tracker itself NEVER calls `preventDefault()` or `stopPropagation()`.
 * This plugin must be incapable of changing what the app does.
 */
import type { AtButton, AtEvent, AtHeld, AtMods } from './types'

export type AtChange = 'reset' | 'append' | 'rewrite' | 'prune' | 'hold'

/** How long a recorded action stays on screen. Blender: "Display Time". */
export const HISTORY_TTL_MS = 3000
/** Repaint cadence for expiry checks and wheel-light decay. */
const TICK_MS = 200
/**
 * Consecutive identical input closer than this merges into one row.
 * Blender has no window (it merges strictly consecutive repeats); a window
 * stops `Tab … 10s of work … Tab` from collapsing into a bogus `×2`.
 */
const REPEAT_WINDOW_MS = 1500
/**
 * Clicks closer together than this are left unmerged: they are the two halves
 * of a double click, and `dblclick` needs both rows present to collapse them.
 */
const DBL_GUARD_MS = 500
/** Movement (px) above which a press/release pair counts as a drag. */
const DRAG_PX = 4
/** How long a wheel direction stays lit in the hold read-out. */
const WHEEL_LIGHT_MS = 450
/** Safety cap. The TTL normally keeps the list far shorter than this. */
const CAP = 200

/** Modifier keys, identified by `KeyboardEvent.key`. */
const MODIFIER_KEYS = ['Control', 'Shift', 'Alt', 'Meta'] as const
type ModifierKey = (typeof MODIFIER_KEYS)[number]

function isModifier(key: string): key is ModifierKey {
  return (MODIFIER_KEYS as readonly string[]).includes(key)
}

function modsOf(e: KeyboardEvent | MouseEvent): AtMods {
  return { ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey, shift: e.shiftKey }
}

function buttonOf(b: number): AtButton {
  return b === 0 ? 'left' : b === 1 ? 'middle' : b === 2 ? 'right' : 'other'
}

/**
 * `KeyboardEvent.key` is the semantic key ('a', 'Enter', 'ArrowLeft') — much
 * better than the physical `code`. Two touch-ups: a bare space is unreadable,
 * and single-character keys read better upper-cased (Shift is already shown
 * separately as a modifier).
 */
function normaliseKey(k: string): string {
  if (k === ' ') return 'Space'
  if (k.length === 1) return k.toUpperCase()
  return k
}

/** Live press state, so `mouseup` can tell a click from a drag. */
interface PressState {
  /** True when the press started inside the tracker's own HUD. */
  ignored: boolean
  button: AtButton
  x: number
  y: number
  at: number
}

export class ActionTracker {
  /** Chronological, oldest first. Expires by TTL and is capped at {@link CAP}. */
  readonly events: AtEvent[] = []

  private seq = 0
  private paused = false
  /** How many consumers currently want capture (normally exactly one HUD). */
  private refs = 0
  /** Whether the window listeners are actually installed. */
  private attached = false
  /** Monotonic origin for `AtEvent.ts` (elapsed ms since the last clear/start). */
  private origin = 0

  private ignoring: (target: EventTarget | null) => boolean = () => false
  private listeners = new Set<(kind: AtChange) => void>()
  private detach: Array<() => void> = []
  private tick: ReturnType<typeof setInterval> | null = null

  private press: PressState | null = null
  /** Physically held modifier keys → the hold read-out's key caps. */
  private heldMods = new Set<ModifierKey>()
  /** Physically held mouse buttons (HUD-internal presses excluded). */
  private heldButtons = new Set<AtButton>()
  /** Direction of the most recent wheel gesture, and when it goes dark. */
  private wheelDir: AtHeld['wheel'] = null
  private wheelUntil = 0

  /** Events whose target is inside the tracker's own HUD are not recorded. */
  setIgnore(fn: (target: EventTarget | null) => boolean): void {
    this.ignoring = fn
  }

  /**
   * Subscribe to list changes: 'append' | 'rewrite' | 'prune' | 'reset'.
   * Returns an unsubscribe function. A Set rather than a single callback so that
   * a second consumer (or a HUD torn down and rebuilt, which is what happens
   * when the plugin is disabled and re-enabled) cannot silently steal updates.
   */
  addChangeListener(fn: (kind: AtChange) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  get isPaused(): boolean {
    return this.paused
  }

  /**
   * Pause / resume. Blender calls this the "Start Display" toggle: it freezes
   * the read-out so it can be read at leisure.
   *
   * Freezing must be total — expiry stops too ({@link hTick} returns early), and
   * every surviving row gets a fresh life span on resume. Without that re-stamp
   * the whole frozen list would be judged long-expired the instant recording
   * restarts, and the history would vanish in one go.
   */
  setPaused(v: boolean): void {
    this.paused = v
    if (v) {
      this.press = null
      this.heldButtons.clear()
    } else {
      const now = this.elapsed()
      for (const e of this.events) e.ts = now
    }
    this.emit('reset')
  }

  /** Live held state for the hold read-out. */
  get held(): AtHeld {
    return {
      ctrl: this.heldMods.has('Control'),
      meta: this.heldMods.has('Meta'),
      alt: this.heldMods.has('Alt'),
      shift: this.heldMods.has('Shift'),
      left: this.heldButtons.has('left'),
      middle: this.heldButtons.has('middle'),
      right: this.heldButtons.has('right'),
      other: this.heldButtons.has('other'),
      wheel: this.wheelUntil > this.elapsed() ? this.wheelDir : null,
    }
  }

  /** Start capturing. Reference-counted: see {@link stop}. Idempotent per caller. */
  start(): void {
    this.refs++
    if (this.attached) return
    this.attached = true
    if (this.events.length === 0) this.origin = this.now()

    this.add('keydown', this.hKeyDown)
    this.add('keyup', this.hKeyUp)
    this.add('mousedown', this.hDown)
    this.add('mouseup', this.hUp)
    this.add('dblclick', this.hDbl)
    this.add('wheel', this.hWheel, { passive: true })
    // Losing focus mid-gesture means the keyup / mouseup may never arrive; drop
    // every held marker so a stale "Ctrl is held" cannot stick forever.
    window.addEventListener('blur', this.hBlur)
    this.detach.push(() => window.removeEventListener('blur', this.hBlur))

    this.tick = setInterval(this.hTick, TICK_MS)
  }

  /**
   * Release one consumer. Listeners are torn down only when the LAST one lets
   * go, so a surface that hides cannot silently stop capture for another that
   * is still on screen.
   */
  stop(): void {
    if (this.refs > 0) this.refs--
    if (this.refs > 0 || !this.attached) return
    this.attached = false
    this.press = null
    this.heldMods.clear()
    this.heldButtons.clear()
    this.wheelDir = null
    if (this.tick !== null) {
      clearInterval(this.tick)
      this.tick = null
    }
    for (const off of this.detach) off()
    this.detach = []
  }

  /** Drop every recorded event and restart the elapsed-time origin. */
  clear(): void {
    this.events.length = 0
    this.seq = 0
    this.origin = this.now()
    this.emit('reset')
  }

  // ── internals ────────────────────────────────────────────────────────────

  private now(): number {
    return typeof performance !== 'undefined' ? performance.now() : Date.now()
  }

  /**
   * Milliseconds since the current origin — the clock `AtEvent.ts` uses.
   *
   * Every comparison between two timestamps MUST go through this. Two clocks
   * live in this class: `now()` is an absolute monotonic reading, while
   * `AtEvent.ts` is relative to the origin. Subtracting one from the other
   * yields a meaningless number that silently disables every time window here
   * (the wheel merge window once never fired for exactly that reason).
   */
  private elapsed(): number {
    return this.now() - this.origin
  }

  private add<K extends keyof WindowEventMap>(
    type: K,
    fn: (e: WindowEventMap[K]) => void,
    opts?: AddEventListenerOptions,
  ): void {
    const o: AddEventListenerOptions = { capture: true, ...opts }
    const listener = fn as EventListener
    window.addEventListener(type, listener, o)
    this.detach.push(() => window.removeEventListener(type, listener, o))
  }

  private emit(kind: AtChange): void {
    for (const fn of this.listeners) {
      try {
        fn(kind)
      } catch {
        /* a misbehaving consumer must never break capture */
      }
    }
  }

  /**
   * Append an event, merging it into the previous row when it repeats that row
   * (Blender's "Repeat Count"). Returns true when the newest row was mutated
   * rather than added, so the caller can tell the HUD to repaint one row.
   */
  private push(ev: Omit<AtEvent, 'id' | 'ts'>): boolean {
    if (this.paused) return false
    const now = this.elapsed()

    const last = this.events[this.events.length - 1]
    if (last && this.mergeable(last, ev, now)) {
      last.n = (last.n ?? 1) + 1
      last.ts = now
      // A merged wheel keeps accumulating its delta; a merged key/click does
      // not (there is nothing to add — the counter says it all).
      if (ev.kind === 'wheel') {
        last.deltaY = (last.deltaY ?? 0) + (ev.deltaY ?? 0)
        last.deltaX = (last.deltaX ?? 0) + (ev.deltaX ?? 0)
      }
      last.mods = ev.mods
      this.emit('rewrite')
      return true
    }

    this.events.push({ id: ++this.seq, ts: now, ...ev })
    if (this.events.length > CAP) this.events.splice(0, this.events.length - CAP)
    this.emit('append')
    return false
  }

  /** Is `next` a repeat of `last` that should fold into it? */
  private mergeable(last: AtEvent, next: Omit<AtEvent, 'id' | 'ts'>, now: number): boolean {
    const gap = now - last.ts
    if (gap < 0 || gap > REPEAT_WINDOW_MS) return false
    if (last.kind !== next.kind) return false

    switch (next.kind) {
      case 'key':
        return last.key === next.key && sameMods(last.mods, next.mods)
      case 'wheel':
        // A reversed scroll is a new gesture, not a repeat.
        return Math.sign(last.deltaY ?? 0) === Math.sign(next.deltaY ?? 0)
      case 'click':
        // Leave rapid pairs alone — `dblclick` must still see both rows.
        return gap > DBL_GUARD_MS && last.button === next.button
      case 'drag':
      case 'dbl':
        return false
    }
  }

  private hTick = (): void => {
    if (!this.attached) return
    // Frozen: neither the wheel hint nor any history row may expire.
    if (this.paused) return
    const now = this.elapsed()

    if (this.wheelDir !== null && this.wheelUntil <= now) {
      this.wheelDir = null
      this.emit('hold')
    }
    // Drop everything past its display time. `findIndex` returning -1 means the
    // whole list expired, which is a splice of the full length — NOT of 0.
    const firstAlive = this.events.findIndex((e) => now - e.ts <= HISTORY_TTL_MS)
    const drop = firstAlive < 0 ? this.events.length : firstAlive
    if (drop > 0) {
      this.events.splice(0, drop)
      this.emit('prune')
    }
  }

  private hBlur = (): void => {
    this.press = null
    const hadHeld = this.heldMods.size > 0 || this.heldButtons.size > 0 || this.wheelDir !== null
    this.heldMods.clear()
    this.heldButtons.clear()
    this.wheelDir = null
    if (hadHeld) this.emit('reset')
  }

  private hKeyDown = (e: KeyboardEvent): void => {
    if (this.paused) return
    // Holding a key fires a stream of auto-repeat events; recording them would
    // turn `Tab ×5` into `Tab ×40`. The hold read-out already shows that the
    // key is down.
    if (e.repeat) return

    if (isModifier(e.key)) {
      if (!this.heldMods.has(e.key)) {
        this.heldMods.add(e.key)
        this.emit('hold')
      }
      return
    }
    // Keys are recorded even when the focus sits on the HUD (clicking one of its
    // controls leaves it focused). That press is a genuine user action.
    this.push({ kind: 'key', key: normaliseKey(e.key), mods: modsOf(e) })
  }

  private hKeyUp = (e: KeyboardEvent): void => {
    if (!isModifier(e.key)) return
    if (this.heldMods.delete(e.key)) this.emit('hold')
  }

  private hDown = (e: MouseEvent): void => {
    if (this.paused) return
    const ignored = this.ignoring(e.target)
    const button = buttonOf(e.button)
    this.press = { ignored, button, x: e.clientX, y: e.clientY, at: this.elapsed() }
    if (!ignored && !this.heldButtons.has(button)) {
      this.heldButtons.add(button)
      this.emit('hold')
    }
  }

  private hUp = (e: MouseEvent): void => {
    if (this.paused) return
    const p = this.press
    const button = buttonOf(e.button)
    this.press = null

    if (p?.ignored) return
    // No anchor at all (capture started mid-gesture) — the release is still a
    // real action unless it landed on our own HUD.
    if (!p && this.ignoring(e.target)) return
    if (this.heldButtons.delete(button)) this.emit('hold')

    this.push({
      kind: p && Math.abs(e.clientX - p.x) + Math.abs(e.clientY - p.y) >= DRAG_PX ? 'drag' : 'click',
      button,
      dx: p ? e.clientX - p.x : 0,
      dy: p ? e.clientY - p.y : 0,
      mods: modsOf(e),
    })
  }

  private hDbl = (e: MouseEvent): void => {
    if (this.paused || this.ignoring(e.target)) return
    const button = buttonOf(e.button)
    const second = this.events[this.events.length - 1]
    // The browser reports the pair as two mouseups first, so by now both
    // releases are already on the list. Collapse them into ONE row.
    if (second && second.kind === 'click' && second.button === button) {
      const first = this.events[this.events.length - 2]
      if (first && first.kind === 'click' && first.button === button) {
        // Fold both rows into the FIRST one; `n` carries any repeats already
        // counted, so a rapid triple click still reads correctly.
        const total = (first.n ?? 1) + (second.n ?? 1)
        this.events.pop()
        first.kind = 'dbl'
        first.n = total
        first.ts = this.elapsed()
        first.mods = modsOf(e)
        this.emit('reset')
        return
      }
    }
    this.push({ kind: 'dbl', button, mods: modsOf(e) })
  }

  private hWheel = (e: WheelEvent): void => {
    if (this.paused || this.ignoring(e.target)) return
    // The hold read-out judges the dominant axis so a horizontal trackpad swipe
    // reads `←` / `→` instead of being mislabelled as up/down.
    const vertical = Math.abs(e.deltaY) >= Math.abs(e.deltaX)
    const d = vertical ? e.deltaY : e.deltaX
    this.wheelDir = vertical ? (d < 0 ? 'up' : 'down') : d < 0 ? 'left' : 'right'
    this.wheelUntil = this.elapsed() + WHEEL_LIGHT_MS
    // A wheel never merges across a direction change; `push` checks the sign.
    this.push({ kind: 'wheel', deltaX: e.deltaX, deltaY: e.deltaY, mods: modsOf(e) })
  }
}

function sameMods(a: AtMods, b: AtMods): boolean {
  return a.ctrl === b.ctrl && a.meta === b.meta && a.alt === b.alt && a.shift === b.shift
}
