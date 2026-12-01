/**
 * ActionTracker — the floating overlay (Blender "Screencast Keys" style).
 *
 * A framework-free DOM overlay. It is deliberately NOT a document: the whole
 * point is that it stays visible while the user works in *any* document, which
 * a viewer registered via `registerViewer` could never do.
 *
 * ── Shape of the thing ─────────────────────────────────────────────────────
 * Two stacked strips and nothing else — no title bar, no buttons, no filters,
 * no footer, no counts, no timestamps:
 *
 *   ▸ history   newest at the BOTTOM, at most {@link MAX_HISTORY} lines, each
 *               fading out over its life span and then dropped
 *   ▸ hold      live state: modifier key caps + a mouse figure with the pressed
 *               button lit, the scroll direction, and a paused marker
 *
 * The mouse figure *is* the label for pointer actions, so mouse rows print no
 * button wording — only the extra data a drag or a scroll carries.
 *
 * Build notes
 * -----------
 * • **No React.** The plugin is activated from App's earliest effect, outside
 *   the `<I18nProvider>` subtree, so hooks like `useT()` would throw. The
 *   translator is injected by the caller; it re-reads the live language on every
 *   call, which is how a language switch re-labels the chrome *and* rows that
 *   are already on screen.
 * • **Self-contained styling.** The plugin injects its own `<style>` (class
 *   prefix `ctt-at-`), so the host stylesheet stays free of plugin concerns.
 *   Every colour goes through a `--*` theme variable, so light/dark just work.
 * • **Stacking.** `z-index: 500` — above ordinary chrome (≤60) and viewer
 *   popovers (200), below modal overlays (1000), the web menu dropdown (5000)
 *   and context menus (9999). So the overlay never covers a dialog or a menu.
 * • **Incremental rendering.** Appends go straight to the end of the history,
 *   expiry removes from the front, and only a `reset` (clear / language switch /
 *   re-show) rebuilds everything. This matters because the fade-out is a CSS
 *   animation on the row: rebuilding would restart every row's fade timer.
 * • The **whole box is draggable** — with no chrome left there is nothing to
 *   conflict with, so dragging anywhere on it moves it. (Blender instead exposes
 *   origin/offset preferences; a drag is one less thing to configure.)
 *
 * All text is written with `textContent`, never `innerHTML` — key names come
 * from captured events and must not be parsed as markup.
 */
import type { ActionTracker, AtChange } from './tracker'
import { HISTORY_TTL_MS } from './tracker'
import type { AtEvent } from './types'
import { eventTitle, formatEvent, heldTitle, modCaps, type AtTranslator } from './format'

/**
 * Rows of history kept on screen. Blender's "Max Event History".
 * Small on purpose: this is a peripheral read-out, not an audit trail.
 */
const MAX_HISTORY = 5
/** How long the product name stays up after switching the overlay on. */
const IDLE_BANNER_MS = 2500
const POS_KEY = 'chemthis.actionTracker.hud'
const STYLE_ID = 'ctt-actiontracker-style'
const SVG_NS = 'http://www.w3.org/2000/svg'

export interface HudLabels {
  /** Shown inside the overlay while recording is paused. */
  paused: string
}

const CSS = `
.ctt-at,.ctt-at *{box-sizing:border-box}
.ctt-at{position:fixed;display:none;flex-direction:column;gap:2px;
  width:max-content;min-width:96px;max-width:300px;
  padding:6px 8px;border:0.5px solid var(--border-tertiary);
  border-radius:10px;background:var(--bg-primary);color:var(--text-primary);
  font-family:var(--font-sans);font-size:var(--fs-xs);line-height:1.5;
  box-shadow:0 6px 20px rgba(0,0,0,.16);cursor:grab;
  user-select:none;-webkit-user-select:none}
@supports (background: color-mix(in srgb, white 80%, transparent)){
  .ctt-at{background:color-mix(in srgb, var(--bg-primary) 84%, transparent)}
}
.ctt-at-dragging{cursor:grabbing;opacity:.9}
.ctt-at-frozen .ctt-at-ev{animation-play-state:paused}
.ctt-at-evs{display:flex;flex-direction:column;gap:2px}
.ctt-at-ev{display:flex;align-items:center;gap:3px;white-space:nowrap;overflow:hidden;
  animation:ctt-at-fade linear forwards}
@keyframes ctt-at-fade{0%,72%{opacity:1}100%{opacity:0}}
@media (prefers-reduced-motion: reduce){
  .ctt-at-ev{animation:none}
}
.ctt-at-hold{display:flex;align-items:center;gap:3px;white-space:nowrap}
.ctt-at-cap{display:inline-block;font-family:var(--font-mono);font-size:var(--fs-xs);
  line-height:1.45;padding:0 4px;border:0.5px solid var(--border-secondary);
  border-radius:4px;background:var(--bg-secondary);color:var(--text-secondary)}
.ctt-at-cap-on{background:var(--accent-soft);border-color:var(--accent);color:var(--accent)}
.ctt-at-tail{font-family:var(--font-mono);font-size:var(--fs-xs);color:var(--text-secondary)}
.ctt-at-rep{font-size:var(--fs-xs);color:var(--text-tertiary)}
.ctt-at-mouse{display:inline-flex;align-items:center;color:var(--text-primary)}
.ctt-at-mouse svg{display:block;width:13px;height:19px}
.ctt-at-note{font-size:var(--fs-xs);color:var(--text-tertiary)}
.ctt-at-paused{font-size:var(--fs-xs);color:var(--warning)}
`

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function injectStyle(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
  const el = document.createElement('style')
  el.id = STYLE_ID
  el.textContent = CSS
  document.head.appendChild(el)
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  return node
}

/** `☑`/`☐` segment of the mouse figure: filled when that part is active. */
function seg(attrs: Record<string, string>, on: boolean): SVGElement {
  return svgEl('path', { ...attrs, fill: on ? 'currentColor' : 'none' })
}

/**
 * The mouse figure, wrapped in the span that carries its size (an un-wrapped
 * `<svg>` would render at the 300×150 default and blow the box apart).
 *
 * Which segments are filled is the whole message: the left / right halves stand
 * for LMB / RMB, and the small wheel rect for MMB or for a scroll gesture.
 */
function mouseFigure(on: { left?: boolean; right?: boolean; wheel?: boolean }): HTMLSpanElement {
  const wrap = document.createElement('span')
  wrap.className = 'ctt-at-mouse'
  const svg = svgEl('svg', { viewBox: '0 0 20 30', 'aria-hidden': 'true' })
  svg.appendChild(
    svgEl('rect', {
      x: '1',
      y: '1',
      width: '18',
      height: '28',
      rx: '9',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.2',
    }),
  )
  svg.appendChild(seg({ d: 'M10 1 A9 9 0 0 0 1 10 L1 12 L10 12 Z' }, !!on.left))
  svg.appendChild(seg({ d: 'M10 1 A9 9 0 0 1 19 10 L19 12 L10 12 Z' }, !!on.right))
  const wheel = svgEl('rect', {
    x: '8.5',
    y: '4',
    width: '3',
    height: '6',
    rx: '1.5',
    fill: on.wheel ? 'currentColor' : 'none',
    stroke: 'currentColor',
    'stroke-width': '0.9',
  })
  svg.appendChild(wheel)
  svg.appendChild(svgEl('line', { x1: '10', y1: '1', x2: '10', y2: '12', stroke: 'currentColor', 'stroke-width': '1' }))
  svg.appendChild(svgEl('line', { x1: '1', y1: '12', x2: '19', y2: '12', stroke: 'currentColor', 'stroke-width': '1' }))
  wrap.appendChild(svg)
  return wrap
}

/**
 * Where the overlay sits, expressed as a distance from the **right and bottom**
 * edges rather than left/top.
 *
 * The box is `width: max-content`, so it grows as content arrives. Anchoring to
 * the right/bottom means that growth extends leftward and upward — the box can
 * never creep off the edge, and its corner never jumps when the first key
 * appears. (Anchoring left/top made the default position overflow as soon as a
 * long key combination showed up, because the default had been measured on an
 * empty box.)
 */
interface Pos {
  right: number
  bottom: number
}

export class ActionTrackerHud {
  private root: HTMLDivElement
  private evsEl: HTMLDivElement
  private holdEl: HTMLDivElement

  private mounted = false
  private open = false
  private banner = false
  private bannerTimer: ReturnType<typeof setTimeout> | null = null
  private offChange: () => void

  private queued = false
  private pending = { reset: false, append: false, rewrite: false, prune: false, hold: false }
  private drag: { dx: number; dy: number; w: number; h: number } | null = null
  /**
   * Where the box wants to be. Kept as state rather than read back from the DOM
   * because `getBoundingClientRect()` reports zeros while the box is hidden
   * (`display: none`), which made "first show ever" land in the top-left corner
   * instead of the default spot.
   */
  private pos: Pos = { right: 16, bottom: 60 }
  private posInit = false

  constructor(
    private tracker: ActionTracker,
    private getLabels: () => HudLabels,
    private t: AtTranslator,
  ) {
    injectStyle()

    this.root = document.createElement('div')
    this.root.className = 'ctt-at'
    this.evsEl = document.createElement('div')
    this.evsEl.className = 'ctt-at-evs'
    this.holdEl = document.createElement('div')
    this.holdEl.className = 'ctt-at-hold'
    this.root.append(this.evsEl, this.holdEl)

    // Interacting with the overlay is not an app action: keep its own clicks,
    // scrolls and drags from leaking into whatever is behind it. This only
    // covers the overlay's own surface — nothing else in the app is affected.
    for (const type of ['mousedown', 'mouseup', 'click', 'dblclick', 'wheel'] as const) {
      this.root.addEventListener(type, (e) => e.stopPropagation())
    }
    this.root.addEventListener('contextmenu', (e) => e.preventDefault())
    this.root.addEventListener('mousedown', this.onGrab)
    window.addEventListener('resize', this.onResize)

    this.offChange = this.tracker.addChangeListener((kind) => this.mark(kind))
  }

  // ── public API ───────────────────────────────────────────────────────────

  get isVisible(): boolean {
    return this.open
  }

  /** True when `target` is inside the overlay — the tracker uses this to ignore it. */
  isHudNode(target: EventTarget | null): boolean {
    // `target` is not guaranteed to be a Node: a synthetic event dispatched on
    // `window` has `window` as its target, and Node.contains() throws (rather
    // than returning false) for a non-Node argument. Guard, don't try/catch —
    // this runs on every captured pointer event.
    if (!target || typeof (target as Node).nodeType !== 'number') return false
    return this.root.contains(target as Node)
  }

  show(): void {
    if (!this.mounted) this.mount()
    if (this.open) return
    this.open = true
    this.root.style.display = 'flex'
    if (!this.posInit) {
      this.posInit = true
      this.pos = this.loadPos() ?? this.defaultPos()
    }
    this.place(this.pos)
    this.tracker.start()
    this.banner = true
    if (this.bannerTimer !== null) clearTimeout(this.bannerTimer)
    this.bannerTimer = setTimeout(() => {
      this.banner = false
      this.bannerTimer = null
      this.renderHold()
    }, IDLE_BANNER_MS)
    this.renderListAll()
    this.renderHold()
  }

  hide(): void {
    if (!this.open) return
    this.open = false
    this.root.style.display = 'none'
    if (this.bannerTimer !== null) {
      clearTimeout(this.bannerTimer)
      this.bannerTimer = null
    }
    this.banner = false
    // In-memory only: hiding is the "close", so the history goes with it.
    this.tracker.stop()
    this.tracker.clear()
    this.evsEl.replaceChildren()
  }

  toggle(): void {
    if (this.open) this.hide()
    else this.show()
  }

  /** Re-read labels and repaint (used on a language switch). */
  refresh(): void {
    if (!this.mounted) return
    if (this.open) this.renderListAll()
    this.renderHold()
  }

  unmount(): void {
    this.hide()
    window.removeEventListener('resize', this.onResize)
    if (this.bannerTimer !== null) clearTimeout(this.bannerTimer)
    this.offChange()
    this.root.remove()
    this.mounted = false
  }

  // ── rendering ────────────────────────────────────────────────────────────

  private mark(kind: AtChange): void {
    // Nothing to paint while hidden; the next show() does a full render anyway.
    if (!this.open) return
    this.pending[kind] = true
    if (this.queued) return
    this.queued = true
    requestAnimationFrame(() => {
      this.queued = false
      const p = this.pending
      this.pending = { reset: false, append: false, rewrite: false, prune: false, hold: false }

      if (p.reset) {
        this.renderListAll()
      } else {
        if (p.rewrite) this.replaceNewest()
        if (p.prune) this.dropExpired()
        if (p.append) this.appendNew()
      }
      this.renderHold()
    })
  }

  /** The events the overlay wants on screen: the newest {@link MAX_HISTORY}. */
  private wanted(): AtEvent[] {
    return this.tracker.events.slice(-MAX_HISTORY)
  }

  private buildRow(ev: AtEvent): HTMLDivElement {
    const view = formatEvent(ev)
    const row = document.createElement('div')
    row.className = 'ctt-at-ev'
    row.dataset.id = String(ev.id)
    // The fade-out IS the row's lifetime — no timestamp needed on screen.
    row.style.animationDuration = `${HISTORY_TTL_MS}ms`
    row.title = eventTitle(ev, this.t)

    for (const cap of view.caps) {
      const el = document.createElement('span')
      el.className = 'ctt-at-cap'
      el.textContent = cap
      row.appendChild(el)
    }
    if (view.mouse) {
      row.appendChild(
        mouseFigure({
          left: view.mouse.button === 'left',
          right: view.mouse.button === 'right',
          wheel: view.mouse.wheel,
        }),
      )
    }
    if (view.tail) {
      const el = document.createElement('span')
      el.className = 'ctt-at-tail'
      el.textContent = view.tail
      row.appendChild(el)
    }
    if (view.repeat) {
      const el = document.createElement('span')
      el.className = 'ctt-at-rep'
      el.textContent = view.repeat
      row.appendChild(el)
    }
    return row
  }

  /** Full rebuild — clear, language switch, re-show. Restarts every fade. */
  private renderListAll(): void {
    const frag = document.createDocumentFragment()
    for (const ev of this.wanted()) frag.appendChild(this.buildRow(ev))
    this.evsEl.replaceChildren(frag)
  }

  /** Append only what is new; history grows downwards, newest at the bottom. */
  private appendNew(): void {
    const want = this.wanted()
    const present = new Set(
      Array.from(this.evsEl.children).map((el) => (el as HTMLElement).dataset.id ?? ''),
    )
    for (const ev of want) {
      if (present.has(String(ev.id))) continue
      this.evsEl.appendChild(this.buildRow(ev))
    }
    this.trimHead()
  }

  /** Expiry removed the oldest events — drop the matching leading rows. */
  private dropExpired(): void {
    const alive = new Set(this.tracker.events.map((e) => String(e.id)))
    while (this.evsEl.firstElementChild) {
      const id = (this.evsEl.firstElementChild as HTMLElement).dataset.id ?? ''
      if (alive.has(id)) break
      this.evsEl.firstElementChild.remove()
    }
    this.trimHead()
  }

  /** A merged repeat rewrote the newest event → replace its row so the counter
   *  and the fade timer both restart. */
  private replaceNewest(): void {
    const ev = this.tracker.events[this.tracker.events.length - 1]
    const last = this.evsEl.lastElementChild as HTMLElement | null
    if (!ev || !last) return
    if (last.dataset.id !== String(ev.id)) return
    last.replaceWith(this.buildRow(ev))
  }

  private trimHead(): void {
    while (this.evsEl.childElementCount > MAX_HISTORY) {
      this.evsEl.firstElementChild?.remove()
    }
  }

  /** Live state strip: held modifier caps + the mouse figure + status. */
  private renderHold(): void {
    // Pausing freezes the fade animations too, so a frozen read-out stays
    // legible instead of quietly fading to nothing.
    this.root.classList.toggle('ctt-at-frozen', this.tracker.isPaused)
    const held = this.tracker.held
    const frag = document.createDocumentFragment()

    for (const cap of modCaps(held)) {
      const el = document.createElement('span')
      el.className = 'ctt-at-cap ctt-at-cap-on'
      el.textContent = cap
      frag.appendChild(el)
    }

    const figure = mouseFigure({ left: held.left, right: held.right, wheel: held.middle || !!held.wheel })
    figure.title = heldTitle(held, this.t)
    frag.appendChild(figure)

    // A scroll direction goes dark on its own after a moment, so it is a
    // transient hint rather than a held marker.
    if (held.wheel) {
      const el = document.createElement('span')
      el.className = 'ctt-at-tail'
      el.textContent = { up: '↑', down: '↓', left: '←', right: '→' }[held.wheel]
      frag.appendChild(el)
    }

    if (this.tracker.isPaused) {
      const el = document.createElement('span')
      el.className = 'ctt-at-paused'
      el.textContent = this.getLabels().paused
      frag.appendChild(el)
    } else if (this.banner && this.tracker.events.length === 0) {
      // Confirms the overlay is now live before the first keystroke arrives.
      const el = document.createElement('span')
      el.className = 'ctt-at-note'
      el.textContent = 'ActionTracker'
      frag.appendChild(el)
    }

    this.holdEl.replaceChildren(frag)
  }

  // ── geometry ─────────────────────────────────────────────────────────────

  private mount(): void {
    if (this.mounted || typeof document === 'undefined' || !document.body) return
    document.body.appendChild(this.root)
    this.mounted = true
  }

  /** Keep the box inside the viewport, remember it, and apply it. */
  private place(desired: Pos): void {
    const maxRight = Math.max(4, window.innerWidth - (this.root.offsetWidth || 96) - 4)
    const maxBottom = Math.max(4, window.innerHeight - (this.root.offsetHeight || 40) - 4)
    this.pos = {
      right: clamp(desired.right, 4, maxRight),
      bottom: clamp(desired.bottom, 4, maxBottom),
    }
    this.root.style.right = `${Math.round(this.pos.right)}px`
    this.root.style.bottom = `${Math.round(this.pos.bottom)}px`
    this.root.style.left = 'auto'
    this.root.style.top = 'auto'
  }

  private defaultPos(): Pos {
    // Bottom-right: clear of the window controls (top) and the status bar.
    return { right: 16, bottom: 60 }
  }

  private onResize = (): void => {
    if (this.open) this.place(this.pos)
  }

  private loadPos(): Pos | null {
    try {
      const raw = localStorage.getItem(POS_KEY)
      if (!raw) return null
      const j = JSON.parse(raw) as { v?: number; right?: number; bottom?: number }
      // `v` guards against positions stored by an earlier left/top scheme, which
      // would otherwise be read as edge distances and land somewhere absurd.
      if (j.v === 2 && typeof j.right === 'number' && typeof j.bottom === 'number') {
        return { right: j.right, bottom: j.bottom }
      }
    } catch {
      /* ignore unreadable / unavailable storage */
    }
    return null
  }

  private savePos(): void {
    try {
      localStorage.setItem(
        POS_KEY,
        JSON.stringify({ v: 2, right: Math.round(this.pos.right), bottom: Math.round(this.pos.bottom) }),
      )
    } catch {
      /* ignore quota / unavailable */
    }
  }

  private onGrab = (e: MouseEvent): void => {
    if (e.button !== 0) return
    // There are no controls inside the overlay, so the whole box is the handle.
    e.preventDefault()
    // Grab in viewport space (the rect is valid: the box is on screen), and
    // remember the size so the drag can convert back to edge distances.
    const r = this.root.getBoundingClientRect()
    this.posInit = true
    this.drag = {
      dx: e.clientX - r.left,
      dy: e.clientY - r.top,
      w: r.width || this.root.offsetWidth || 96,
      h: r.height || this.root.offsetHeight || 40,
    }
    this.root.classList.add('ctt-at-dragging')
    window.addEventListener('mousemove', this.onDragMove, true)
    window.addEventListener('mouseup', this.onDragUp, true)
  }

  private onDragMove = (e: MouseEvent): void => {
    const d = this.drag
    if (!d) return
    this.place({
      right: window.innerWidth - (e.clientX - d.dx) - d.w,
      bottom: window.innerHeight - (e.clientY - d.dy) - d.h,
    })
  }

  private onDragUp = (): void => {
    if (!this.drag) return
    this.drag = null
    this.root.classList.remove('ctt-at-dragging')
    window.removeEventListener('mousemove', this.onDragMove, true)
    window.removeEventListener('mouseup', this.onDragUp, true)
    this.savePos()
  }
}
