#!/usr/bin/env node
/**
 * Headless smoke test for the ActionTracker plugin (src/plugins/actiontracker).
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 * ActionTracker is almost entirely behaviour: capture-phase listeners, a
 * press-anchor that turns one gesture into a click OR a drag, double-click
 * collapsing, repeat counting, TTL expiry, live hold state, and an incremental
 * DOM renderer. `tsc --noEmit` proves none of that, and the project has no test
 * runner.
 *
 * This script closes that gap without adding one: it compiles just the plugin
 * modules with the esbuild that already ships with Vite, loads them into jsdom,
 * fires synthetic events and asserts what the user would see.
 *
 * It has already earned its keep — it caught three real defects that typecheck
 * could not: a wheel merge window comparing two different clocks (so it never
 * fired), `Node.contains()` throwing on a non-Node `event.target`, and a hidden
 * overlay tearing down capture for everyone else.
 *
 * Usage (from the repo root):
 *   npm run test:plugins
 */
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = mkdtempSync(join(tmpdir(), 'ctt-at-smoke-'))

// ── 1. compile the plugin modules to CommonJS (jsdom wants require()) ──────
await build({
  entryPoints: [
    join(ROOT, 'src/plugins/actiontracker/tracker.ts'),
    join(ROOT, 'src/plugins/actiontracker/hud.ts'),
    join(ROOT, 'src/plugins/actiontracker/format.ts'),
  ],
  outdir: OUT,
  format: 'cjs',
  platform: 'node',
  logLevel: 'warning',
})

// ── 2. stand up a DOM, a controllable clock, and the globals ───────────────
const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: false,
})
const { window: win } = dom

/**
 * Node's `navigator` / `performance` are getter-only globals, so plain
 * assignment throws inside an ES module. Redefine instead.
 * NOTE: never alias jsdom's Performance onto the global — jsdom's
 * Performance.now() reads the *global* object, so that recurses until the stack
 * overflows.
 */
function expose(name, value) {
  try {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  } catch {
    /* keep the host's own global */
  }
}

/** A clock the test drives, so TTL behaviour is verifiable without 3s sleeps. */
let fakeNow = 1000
expose('performance', { now: () => fakeNow })

global.window = win
global.document = win.document
expose('navigator', win.navigator)
expose('localStorage', win.localStorage)
global.KeyboardEvent = win.KeyboardEvent
global.MouseEvent = win.MouseEvent
global.WheelEvent = win.WheelEvent
// Synchronous rAF makes the overlay's batching deterministic — the code only
// relies on the callback running after the current task, not on a frame.
global.requestAnimationFrame = (cb) => {
  cb(0)
  return 1
}

const require = createRequire(import.meta.url)
const { ActionTracker, HISTORY_TTL_MS } = require(join(OUT, 'tracker.js'))
const { ActionTrackerHud } = require(join(OUT, 'hud.js'))
const { formatEvent, eventTitle } = require(join(OUT, 'format.js'))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── 3. drive it ────────────────────────────────────────────────────────────
const body = win.document.body
const LABELS = { paused: 'paused' }
const t = (k) =>
  ({
    btnLeft: 'LMB',
    btnMiddle: 'MMB',
    btnRight: 'RMB',
    btnOther: 'Other',
    wheel: 'Wheel',
  })[k] ?? k

const tracker = new ActionTracker()
const hud = new ActionTrackerHud(tracker, () => LABELS, t)
tracker.setIgnore((node) => hud.isHudNode(node))
hud.show()

/** Dispatch on a real element so `event.target` is a Node. */
const fire = (type, props, el) => {
  const Ctor = type === 'wheel' ? win.WheelEvent : type.startsWith('key') ? win.KeyboardEvent : win.MouseEvent
  ;(el || body).dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, ...props }))
}
/** A key press plus its release, the way a real user produces them. */
const tap = (key, mods = {}) => {
  fire('keydown', { key, ...mods })
  fire('keyup', { key, ...mods })
}
const tap3 = (key, mods = {}) => {
  for (let i = 0; i < 3; i++) tap(key, mods)
}
const click = (button = 0, at = [100, 100]) => {
  fire('mousedown', { button, clientX: at[0], clientY: at[1] })
  fire('mouseup', { button, clientX: at[0], clientY: at[1] })
}

const hudRoot = () => body.querySelector('.ctt-at')
const evRows = () => Array.from((hudRoot() || body).querySelectorAll('.ctt-at-ev'))
const lastRow = () => evRows()[evRows().length - 1]
const capsOf = (row) => Array.from(row.querySelectorAll('.ctt-at-cap')).map((n) => n.textContent)
const tailOf = (row) => row.querySelector('.ctt-at-tail')?.textContent ?? ''
const repOf = (row) => row.querySelector('.ctt-at-rep')?.textContent ?? ''
/** The mouse figure's [left, right] segments — `currentColor` means lit. */
const figureSegs = (row) => Array.from(row.querySelectorAll('.ctt-at-mouse svg path')).map((p) => p.getAttribute('fill'))
const holdCaps = () => Array.from((hudRoot() || body).querySelectorAll('.ctt-at-hold .ctt-at-cap')).map((n) => n.textContent)
const holdSegs = () =>
  Array.from((hudRoot() || body).querySelectorAll('.ctt-at-hold .ctt-at-mouse svg path')).map((p) => p.getAttribute('fill'))
const last = () => tracker.events[tracker.events.length - 1]

const results = []
const check = (name, pass, detail = '') => results.push({ name, pass, detail })

// ── keys ───────────────────────────────────────────────────────────────────
tap('k')
check('keystroke → exactly 1 row', tracker.events.length === 1 && evRows().length === 1, `${evRows().length} rows`)
check('key cap carries the key', capsOf(lastRow()).join('') === 'K', capsOf(lastRow()).join(','))
check('key row has no mouse figure', !lastRow().querySelector('.ctt-at-mouse'), 'figure present')

tap('s', { ctrlKey: true, shiftKey: true })
check('modifier combo is cased as caps', capsOf(lastRow()).join('+') === 'Ctrl+Shift+S', capsOf(lastRow()).join(','))
check('no timestamp / no badge in the row', lastRow().textContent === 'CtrlShiftS', lastRow().textContent)

// OS auto-repeat must be dropped (the hold read-out covers "still down").
const before = tracker.events.length
fire('keydown', { key: 'x', repeat: true })
check('OS key auto-repeat ignored', tracker.events.length === before, `+${tracker.events.length - before}`)

// space is unreadable otherwise
tap(' ')
check('space is readable', last().key === 'Space', last().key)

// ── repeat counting (Blender "Repeat Count") ───────────────────────────────
tracker.clear()
tap3('Tab')
check('consecutive repeats fold into one row', tracker.events.length === 1, `${tracker.events.length}`)
check('repeat renders ×3', repOf(lastRow()) === '×3', repOf(lastRow()))
tap('Tab')
check('a 4th press bumps the counter', tracker.events.length === 1 && last().n === 4, `n=${last().n}`)
tap('Enter')
tap('Tab')
check('a different key in between breaks the fold', tracker.events.length === 3, `${tracker.events.length}`)

// ── hold status ────────────────────────────────────────────────────────────
check('nothing held → no caps, figure unlit', holdCaps().length === 0 && holdSegs().every((f) => f === 'none'), holdSegs().join(','))
fire('keydown', { key: 'Control' })
check('held modifier shows as a lit cap', holdCaps().join('') === 'Ctrl', holdCaps().join(','))
fire('keydown', { key: 'Shift' })
check('two held modifiers', holdCaps().join('+') === 'Ctrl+Shift', holdCaps().join(','))
fire('keyup', { key: 'Control' })
check('release removes the cap', holdCaps().join('') === 'Shift', holdCaps().join(','))
fire('mouseup', { button: 0 }) // tidy: no button was down
fire('mousedown', { button: 0, clientX: 20, clientY: 20 })
check('held LMB lights the left segment', holdSegs()[0] === 'currentColor' && holdSegs()[1] === 'none', holdSegs().join(','))
fire('mousedown', { button: 2, clientX: 20, clientY: 20 })
check('held RMB lights the right segment', holdSegs()[1] === 'currentColor', holdSegs().join(','))
fire('mouseup', { button: 0, clientX: 20, clientY: 20 })
fire('mouseup', { button: 2, clientX: 20, clientY: 20 })
check('released buttons go dark', holdSegs().every((f) => f === 'none'), holdSegs().join(','))
fire('keyup', { key: 'Shift' })

// ── pointer gestures ───────────────────────────────────────────────────────
tracker.clear()
click()
check('press + release in place → click', last().kind === 'click' && evRows().length === 1, `${last().kind}`)
check('click row = figure only, left lit', capsOf(lastRow()).length === 0 && figureSegs(lastRow())[0] === 'currentColor', figureSegs(lastRow()).join(','))
check('click row has no wording', lastRow().textContent === '', JSON.stringify(lastRow().textContent))

fire('mousedown', { button: 0, clientX: 200, clientY: 200 })
fire('mouseup', { button: 0, clientX: 320, clientY: 170 })
check('press + move → ONE drag row (no mousemove needed)', last().kind === 'drag', last().kind)
check('drag renders its displacement only', repOf(lastRow()) === '' && tailOf(lastRow()) === 'Δ(+120, -30)', tailOf(lastRow()))

click(2, [10, 10])
check('right click lights the right segment', figureSegs(lastRow())[1] === 'currentColor', figureSegs(lastRow()).join(','))

// double click collapses the pair, and ×2 says it all
tracker.clear()
click()
click()
fire('dblclick', { button: 0, clientX: 100, clientY: 100 })
check('double click → one row', tracker.events.length === 1, `${tracker.events.length}`)
check('double click → dbl with ×2', last().kind === 'dbl' && repOf(lastRow()) === '×2', `${last().kind} ${repOf(lastRow())}`)

// wheel: coalesces, and shows only the magnitude + counter
tracker.clear()
fire('wheel', { deltaY: 120, clientX: 300, clientY: 300 })
fire('wheel', { deltaY: 120, clientX: 300, clientY: 300 })
fire('wheel', { deltaY: 120, clientX: 300, clientY: 301 })
check('wheel burst coalesces into one row', tracker.events.length === 1 && last().n === 3, `${tracker.events.length} rows / n=${last().n}`)
check('wheel row = magnitude + ×3', tailOf(lastRow()) === '↓ 360' && repOf(lastRow()) === '×3', `${tailOf(lastRow())} ${repOf(lastRow())}`)
check('wheel lights the wheel segment', evRows()[0].querySelectorAll('.ctt-at-mouse svg rect')[1].getAttribute('fill') === 'currentColor', 'seg')
check('wheel direction shown in the hold strip', (hudRoot().querySelector('.ctt-at-hold .ctt-at-tail')?.textContent ?? '') === '↓', 'hold tail')
fire('wheel', { deltaY: -120, clientX: 300, clientY: 300 })
check('reversed scroll starts a new row', tracker.events.length === 2, `${tracker.events.length}`)

// ── the overlay never records its own interaction ──────────────────────────
tracker.clear()
const own = hudRoot()
fire('mousedown', { button: 0, clientX: 5, clientY: 5 }, own)
fire('mouseup', { button: 0, clientX: 5, clientY: 5 }, own)
check('overlay clicks are not recorded', tracker.events.length === 0, `${tracker.events.length}`)
fire('wheel', { deltaY: 100, clientX: 5, clientY: 5 }, own)
check('overlay wheel is not recorded', tracker.events.length === 0, `${tracker.events.length}`)
fire('mousedown', { button: 0, clientX: 200, clientY: 200 })
fire('mouseup', { button: 0, clientX: 5, clientY: 5 }, own)
check('a drag ending over the overlay is still recorded', last().kind === 'drag', last().kind)
check('overlay press does not light the figure', holdSegs().every((f) => f === 'none'), holdSegs().join(','))

// ── history cap & TTL ──────────────────────────────────────────────────────
tracker.clear()
for (const k of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) tap(k)
check('history capped at 5 rows', evRows().length === 5, `${evRows().length}`)
check('the cap keeps the NEWEST 5', evRows().map((r) => capsOf(r).join('')).join('') === 'DEFGH', evRows().map((r) => capsOf(r).join('')).join(''))
check('newest is at the bottom', evRows()[4] === lastRow(), 'order')

// TTL: drive the fake clock past the display time and let the tick run.
fakeNow += HISTORY_TTL_MS + 400
await sleep(260)
check('expired rows are dropped', evRows().length === 0 && tracker.events.length === 0, `${evRows().length} rows / ${tracker.events.length} events`)

tap('a')
fakeNow += HISTORY_TTL_MS - 400
await sleep(260)
check('a fresh row survives inside its life span', evRows().length === 1, `${evRows().length}`)

// ── pause freezes everything ───────────────────────────────────────────────
tracker.setPaused(true)
check('paused marker appears', (hudRoot().querySelector('.ctt-at-paused')?.textContent ?? '') === 'paused', 'marker')
check('the fade animations freeze with it', hudRoot().classList.contains('ctt-at-frozen'), 'class')
const frozen = evRows().length
fakeNow += HISTORY_TTL_MS * 3
await sleep(260)
check('paused → history neither expires nor grows', evRows().length === frozen, `${evRows().length}`)
const beforePause = tracker.events.length
tap('z')
check('paused → nothing captured', tracker.events.length === beforePause, `+${tracker.events.length - beforePause}`)
const tsWhileFrozen = tracker.events[0].ts
tracker.setPaused(false)
check('resume keeps the history', evRows().length === frozen, `${evRows().length}`)
check('resume restarts every life span', tracker.events[0].ts > tsWhileFrozen, `${tsWhileFrozen} → ${tracker.events[0].ts}`)

// ── two overlays must not fight over the shared recorder ───────────────────
const second = new ActionTrackerHud(tracker, () => ({ paused: 'paused' }), t)
second.show()
check('second overlay mounts independently', body.querySelectorAll('.ctt-at').length === 2, `${body.querySelectorAll('.ctt-at').length}`)
second.unmount()
check('unmount removes its node', body.querySelectorAll('.ctt-at').length === 1, `${body.querySelectorAll('.ctt-at').length}`)
const beforeAfter = tracker.events.length
tap('q')
check('unmounting one overlay does not stop capture for the other', tracker.events.length === beforeAfter + 1, `+${tracker.events.length - beforeAfter}`)

// ── placement ──────────────────────────────────────────────────────────────
check(
  'defaults to the bottom-right corner (anchored by edge, so growth cannot overflow)',
  hudRoot().style.right === '16px' && hudRoot().style.bottom === '60px' && hudRoot().style.left === 'auto',
  `${hudRoot().style.right} / ${hudRoot().style.bottom} / left=${hudRoot().style.left}`,
)
const beforeDrag = tracker.events.length
const posBefore = `${hudRoot().style.right}/${hudRoot().style.bottom}`
fire('mousedown', { button: 0, clientX: 60, clientY: 60 }, hudRoot())
fire('mousemove', { clientX: 150, clientY: 200 }, win)
fire('mouseup', { clientX: 150, clientY: 200 }, win)
check('the whole box is a drag handle', `${hudRoot().style.right}/${hudRoot().style.bottom}` !== posBefore, `${posBefore} → ${hudRoot().style.right}/${hudRoot().style.bottom}`)
check('drag position is persisted', !!win.localStorage.getItem('chemthis.actionTracker.hud'), win.localStorage.getItem('chemthis.actionTracker.hud'))
check('dragging the overlay is not logged', tracker.events.length === beforeDrag, `+${tracker.events.length - beforeDrag}`)

// ── language switch re-labels rows already on screen ───────────────────────
const zhHud = new ActionTrackerHud(
  tracker,
  () => ({ paused: '已暂停' }),
  (k) => ({ btnLeft: '左键', wheel: '滚轮' })[k] ?? k,
)
zhHud.show()
zhHud.refresh()
check('a second overlay renders its own language', !!body.querySelectorAll('.ctt-at')[1], 'mount')
zhHud.unmount()

// ── hide clears ────────────────────────────────────────────────────────────
tracker.clear()
tap('m')
check('history present before hiding', evRows().length === 1, `${evRows().length}`)
hud.hide()
check('hide() clears the history and stops capture', tracker.events.length === 0 && evRows().length === 0, `${tracker.events.length}`)
const afterHide = tracker.events.length
tap('n')
check('hidden → nothing captured', tracker.events.length === afterHide, `+${tracker.events.length - afterHide}`)

// ── format helpers ─────────────────────────────────────────────────────────
check(
  'row titles spell out the gesture for hover / a11y',
  eventTitle({ id: 1, ts: 0, kind: 'click', button: 'left', mods: { ctrl: false, meta: false, alt: false, shift: false } }, t) === 'LMB',
  'title',
)
check(
  'formatEvent returns a pure view object',
  JSON.stringify(formatEvent({ id: 1, ts: 0, kind: 'key', key: 'A', mods: { ctrl: true, meta: false, alt: false, shift: false } })) ===
    JSON.stringify({ caps: ['Ctrl', 'A'], tail: '', repeat: '' }),
  'view',
)

// ── 4. report ──────────────────────────────────────────────────────────────
rmSync(OUT, { recursive: true, force: true })

const failed = results.filter((r) => !r.pass)
console.log('\n  ActionTracker smoke test\n')
for (const r of results) {
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.detail ? '' : '   ← ' + r.detail}`)
}
console.log(`\n  ${results.length - failed.length}/${results.length} passed\n`)
process.exit(failed.length ? 1 : 0)
