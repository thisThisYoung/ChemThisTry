/**
 * External store for rectangular (box) cell-range selection in the DataViewer.
 *
 * AG Grid **Community** has no cell-range selection (that's an Enterprise-only
 * feature — `enableRangeSelection`), so we implement it ourselves: a drag from
 * one cell to another defines an anchor + focus, and every cell whose displayed
 * row/column falls between them is highlighted via `cellClassRules`.
 *
 * The SAME store drives both the body cells and the three-row column header
 * (Title / Unit / Label bands). The header bands are mapped to NEGATIVE
 * displayed row numbers (`HEADER_ROW`) so a single rectangle can span the
 * header (negative rows) and the body (>= 0 rows) at once — letting the header
 * reuse the exact same highlight (`inRange`), copy (`buildRangeTsv`) and
 * right-click menu as the data cells. This is what makes header box-selection
 * behave identically to data-cell box-selection (the user's requirement).
 *
 * The store deliberately does NOT drive React re-renders on every drag move
 * (that would re-render the whole DataViewer and lag on large tables). Instead
 * it calls an `onChange` callback — wired by the DataViewer to
 * `api.refreshCells({ force: true })` — so only the (virtualized) grid repaints.
 * Header components additionally subscribe via `useSyncExternalStore` so they
 * repaint themselves on every drag move.
 *
 * Selection is transient UI state keyed by displayed row index + column id; it
 * is cleared when the dataset/doc changes or the user presses Escape.
 */
type Listener = () => void

export type HeaderBand = 'name' | 'unit' | 'label'

/** The three header bands (Title / Unit / Label) are mapped to NEGATIVE
 *  displayed row numbers so a single `cellRange` rectangle can cover the header
 *  (negative rows) and the body (>= 0 rows) at once. */
// Visual top→bottom is name → unit → label → body row 0. The displayed-row
// axis MUST be MONOTONIC top→bottom (name most-negative, label closest to 0,
// then body 0,1,2…) so a single min/max rectangle can span the header bands AND
// the body at once — e.g. selecting from the title band down into the data rows
// must include the unit/label bands that sit between them. (Flipped from the
// original -1/-2/-3, which put the title at the LARGEST value and made a
// top-anchored selection's numeric range exclude the bands below it.)
export const HEADER_ROW: Record<HeaderBand, number> = {
  name: -3,
  unit: -2,
  label: -1,
}

/** Top→bottom order of the header bands, used to emit the copy/TSV rows and to
 *  map a pasted block's rows onto bands. */
export const BAND_ORDER: HeaderBand[] = ['name', 'unit', 'label']

// ── Header keyboard-navigation focus guard ──────────────────────────────────
// The three header bands are focusable divs (tabIndex=0) rendered inside AG
// Grid's column header (`headerComponent`). When ColumnHeader's 2D keyboard
// navigation moves the DOM focus onto a band via `el.focus()`, AG Grid v32
// Community reacts by re-asserting the BODY cell at row 0 of that column as the
// "focused cell" and fires a spurious `onCellFocused` with rowIndex 0. DataViewer's
// `onCellFocused` (added for task #886 to glue the blue fill to body-arrow focus)
// would then overwrite the band selection (a NEGATIVE row) and paint the blue
// fill onto data row 0 instead of the band — exactly the "border on the band,
// fill on data row 0" symptom. We raise this flag while a band focus move is in
// flight so `onCellFocused` can skip that one sync; the band handler has already
// set the correct blue range.
let headerNavFocusing = false
export function setHeaderNavFocusing(v: boolean): void {
  headerNavFocusing = v
}
export function isHeaderNavFocusing(): boolean {
  return headerNavFocusing
}
/** Focus a header band div, raising `headerNavFocusing` for the duration of the
 *  synchronous focus dispatch (plus any microtask AG Grid uses) so the resulting
 *  spurious body `onCellFocused` is suppressed. `setTimeout(0)` clears it after
 *  the current task, so a subsequent legitimate body navigation is unaffected. */
export function focusBand(el: HTMLElement | null): void {
  if (!el) return
  setHeaderNavFocusing(true)
  el.focus()
  setTimeout(() => setHeaderNavFocusing(false), 0)
}

/** Where a box-selection drag was STARTED. The four regions share one drag
 *  state machine, but the region decides the SELECTION SEMANTICS of the drag:
 *  'body'     → classic cell-rectangle (follows the pointer cell-by-cell);
 *  'header'   → band-rectangle inside the three header bands (Title/Unit/
 *               Label). Behaves EXACTLY like a body rectangle but lives in the
 *               negative-row header space, so it can still be extended down
 *               into the data rows (#835/#836). Since task #1316, dragging
 *               INSIDE a band no longer selects the whole column.
 *  'colpick'  → whole-COLUMN selection (task #1316: drag on the thin strip
 *               ABOVE the Title band extends the rectangle down to the last
 *               body row, so sweeping across the strip picks entire columns);
 *  'rowstrip' → whole-ROW selection (task #1287: drag on the row-number strip
 *               extends the rectangle across to the last data column, so
 *               sweeping down the strip picks entire rows). */
export type DragSrc = 'body' | 'header' | 'colpick' | 'rowstrip'

export interface CellAnchor {
  /** Displayed row index (AG Grid `node.rowIndex`); NEGATIVE for header bands. */
  row: number
  /** Column id (field). The pinned row-index column `__row__` is excluded. */
  colId: string
}

class CellRangeStore {
  anchor: CellAnchor | null = null
  focus: CellAnchor | null = null
  selecting = false
  /** Displayed column ids, left→right, captured when a selection starts. */
  colOrder: string[] = []
  /** Ctrl/Cmd+click DISCRETE cells (task #1290), toggled in/out of the
   *  selection. They highlight alongside the main rectangle via `inRange` and
   *  are included in the status-bar statistics and the copy TSV. Lifecycle:
   *  only exist alongside the rectangle they were toggled onto — any fresh
   *  `start` / `selectAll` / `clear` (new click, drag, Ctrl+A, Escape) resets
   *  them. */
  private ctrlCells: CellAnchor[] = []
  version = 0
  onChange: (() => void) | null = null
  private listeners = new Set<Listener>()

  // ── Unified box-selection drag (body + header bands) ──────────────────────
  // A single physical drag can start in the BODY (data cells, row >= 0) and
  // continue into the HEADER bands (row < 0), or vice-versa — because the three
  // header bands share the SAME rectangle as the body cells (negative vs
  // positive displayed rows). The two regions live in different DOM containers
  // (AG Grid body vs custom header), each with its own mouse handlers, so a
  // drag that crosses the boundary would otherwise never extend. This unified
  // state machine bridges them: BOTH the body's onCellMouseOver and the header
  // band's onMouseOver call the SAME `extendDragTo`, which promotes the pending
  // anchor into a real range on the first cell-cross and then extends it to any
  // cell (body OR header) the pointer enters. `beginDrag` is called by BOTH the
  // body mousedown and the header-band mousedown, so a drag initiated in either
  // region can be extended in the other.
  private dragActive = false
  private dragPending: CellAnchor | null = null
  private dragOrderArr: string[] = []
  private dragStarted = false
  private dragPressY: number | null = null
  private dragSrc: DragSrc = 'body'

  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l)
    return () => {
      this.listeners.delete(l)
    }
  }
  setOnChange(cb: (() => void) | null): void {
    this.onChange = cb
  }
  private emit(): void {
    this.version++
    this.onChange?.()
    this.listeners.forEach((l) => l())
  }

  setColOrder(cols: string[]): void {
    this.colOrder = cols
  }

  start(a: CellAnchor, colOrder: string[]): void {
    this.anchor = a
    this.focus = a
    this.selecting = true
    this.colOrder = colOrder
    // A fresh selection gesture replaces the whole selection, including any
    // Ctrl+click discrete cells (task #1290) — they only live alongside the
    // rectangle they were toggled onto.
    this.ctrlCells = []
    this.emit()
  }
  extend(f: CellAnchor): void {
    if (!this.anchor) return
    this.focus = f
    this.emit()
  }
  end(): void {
    if (!this.selecting) return
    this.selecting = false
    this.emit()
  }
  clear(): void {
    if (this.anchor || this.focus || this.editArmed || this.ctrlCells.length) {
      this.anchor = null
      this.focus = null
      this.selecting = false
      this.editArmed = null
      this.ctrlCells = []
      this.emit()
    }
  }
  /** Edit-arming flag (select-first keyboard model, task #842). A cell is
   *  "edit-armed" only after an EXPLICIT selection gesture — a click or an
   *  arrow-key navigation that lands the focus on it. Plain focus (e.g. the grid
   *  auto-focusing row 0 on mount, or focus surviving an Escape that cleared the
   *  selection) does NOT arm it. `suppressKeyboardEvent` (DataViewer) only lets
   *  AG Grid type-to-edit an armed cell; an un-armed keystroke first SELECTS the
   *  focused cell (and arms it) so the NEXT keystroke edits. This is what makes
   *  "press once on an un-selected cell → select only; press again → edit" work
   *  even though AG Grid keeps a focused cell irrespective of our blue range. */
  editArmed: CellAnchor | null = null
  armEditCell(row: number, colId: string): void {
    this.editArmed = { row, colId }
  }
  disarmEditCell(): void {
    this.editArmed = null
  }
  isEditArmed(row: number, colId: string): boolean {
    return (
      !!this.editArmed &&
      this.editArmed.row === row &&
      this.editArmed.colId === colId
    )
  }
  /** Select the ENTIRE grid — all three header bands (title/unit/label, which
   *  live at NEGATIVE displayed rows) AND every body row — as one rectangle.
   *  Used by Ctrl/Cmd+A and the right-click "Select All" menu item. The caller
   *  supplies the top-left (header row `name`) and bottom-right (last body row)
   *  anchors plus the left→right column order. */
  selectAll(topLeft: CellAnchor, bottomRight: CellAnchor, colOrder: string[]): void {
    this.anchor = topLeft
    this.focus = bottomRight
    this.selecting = true
    this.colOrder = colOrder
    this.ctrlCells = []
    this.emit()
  }
  isEmpty(): boolean {
    return !this.anchor || !this.focus
  }
  /** True when the selection is EXACTLY the single cell {row, colId}. Used by
   *  the "select-first" model (task #842) to tell a first click (→ select) from
   *  a second click on an already-selected cell (→ edit). */
  isSingleCell(row: number, colId: string): boolean {
    // Any Ctrl+click discrete cells mean the selection is no longer a single
    // cell (task #1290) — the select-first edit model must not treat it as one.
    if (this.ctrlCells.length) return false
    return (
      !!this.anchor &&
      !!this.focus &&
      this.anchor.row === this.focus.row &&
      this.anchor.colId === this.focus.colId &&
      this.anchor.row === row &&
      this.anchor.colId === colId
    )
  }

  // ── Unified box-selection drag API ───────────────────────────────────────
  /** Begin a box-selection drag from the given anchor. Called by the body
   *  cells' deferred anchor promotion (DataViewer's onCellMouseOver), the
   *  header-band mousedown (via `beginHeaderDrag`) and the row-number strip
   *  mousedown (GridCells IndexCellRenderer), so a drag started in any region
   *  can be extended into the others. `order` is the column order used for
   *  the rectangle bounds (prefer the grid's displayed, possibly-reordered
   *  order). `pressY` is the cursor clientY at mousedown, used by the header
   *  wobble guard to tell a deliberate band-switch from cursor drift. `src`
   *  records WHERE the drag began (see {@link DragSrc}) so the mouseover
   *  handlers of each region can apply that region's selection semantics —
   *  band-rectangle for header-origin, whole-column for colpick-origin,
   *  whole-row for rowstrip-origin. */
  beginDrag(anchor: CellAnchor, order: string[], pressY?: number, src: DragSrc = 'body'): void {
    // We do NOT clear() here: the "select-first" model (task #842) needs the
    // prior selection to survive mousedown so a second click on an already-
    // selected cell can open its editor. Any real box drag (extendDragTo) or
    // fresh click overwrites the selection via cellRange.start(), so a stale
    // selection is always replaced before it can persist.
    this.dragActive = true
    this.dragPending = anchor
    this.dragOrderArr = order ?? []
    this.dragStarted = false
    this.dragPressY = typeof pressY === 'number' ? pressY : null
    this.dragSrc = src
  }
  isDragActive(): boolean {
    return this.dragActive
  }
  getDragPending(): CellAnchor | null {
    return this.dragPending
  }
  getDragPressY(): number | null {
    return this.dragPressY
  }
  isDragStarted(): boolean {
    return this.dragStarted
  }
  /** Region the active drag started in ('body' until a drag begins). */
  getDragSrc(): DragSrc {
    return this.dragSrc
  }
  /** Column order captured at drag start (bounds for whole-row/whole-column). */
  getDragOrder(): string[] {
    return this.dragOrderArr
  }
  // ── Editing flag ─────────────────────────────────────────────────────────
  /** True while a cell editor is open. Used to SUPPRESS box selection entirely
   *  while editing: a click that opens the editor must never be interpreted as
   *  the start of a range drag, and hovering/moving the mouse over other cells
   *  during edit must not paint a box. Set by DataViewer's edit handlers. */
  private editing = false
  setEditing(v: boolean): void {
    this.editing = v
  }
  isEditing(): boolean {
    return this.editing
  }
  /** Promote the pending anchor into a real box range (on the first cell-cross)
   *  and/or extend it to the given cell. Works for ANY displayed row — a
   *  NEGATIVE row (header band) OR a body row (>= 0) — so a drag that crosses
   *  between the header and the body keeps growing a single rectangle. Only
   *  promotes once the pointer enters a DIFFERENT cell than the anchor, so a
   *  plain click (mousedown+mouseup on the same cell) never starts a box. */
  extendDragTo(row: number, colId: string): void {
    if (!this.dragActive || !this.dragPending) return
    if (!this.dragStarted) {
      if (row === this.dragPending.row && colId === this.dragPending.colId) return
      const order = this.dragOrderArr.length ? this.dragOrderArr : this.colOrder
      this.start(this.dragPending, order)
      this.dragStarted = true
    }
    this.extend({ row, colId })
  }
  endDrag(): void {
    this.dragActive = false
    this.dragPending = null
    this.dragStarted = false
    this.dragPressY = null
    this.dragSrc = 'body'
  }

  // ── Header drag API (delegates to the unified drag above) ────────────────
  /** Begin a potential header-CELL box selection. The range is only created
   *  once the pointer crosses into a DIFFERENT band/column (handled in
   *  ColumnHeader's onMouseOver via `extendDragTo`). `order` is the column
   *  order to use for the rectangle bounds; prefer the grid's displayed
   *  (possibly reordered) order. `pressY` lets the drag distinguish a
   *  deliberate vertical band-switch from cursor wobble. The drag source is
   *  tagged 'header' so the drag draws a plain band rectangle (same semantics
   *  as the body) that can also be extended down into the data rows — whole-
   *  COLUMN selection now lives on the colpick strip (task #1316). */
  beginHeaderDrag(anchor: CellAnchor, order: string[], pressY?: number): void {
    this.beginDrag(anchor, order, pressY, 'header')
  }
  isHeaderDragging(): boolean {
    return this.dragActive
  }
  getHeaderPending(): CellAnchor | null {
    return this.dragPending
  }
  getHeaderPressY(): number | null {
    return this.dragPressY
  }
  /** Mouse released anywhere → end the (possibly promoted) selection but KEEP
   *  the rectangle highlighted until Escape / Ctrl-C, matching the body. */
  endHeaderDrag(): void {
    this.endDrag()
    if (this.selecting) this.end()
  }

  private rowBounds(): [number, number] | null {
    if (!this.anchor || !this.focus) return null
    return [Math.min(this.anchor.row, this.focus.row), Math.max(this.anchor.row, this.focus.row)]
  }
  private colBounds(): [number, number] | null {
    if (!this.anchor || !this.focus) return null
    const a = this.colOrder.indexOf(this.anchor.colId)
    const b = this.colOrder.indexOf(this.focus.colId)
    if (a < 0 || b < 0) return null
    return [Math.min(a, b), Math.max(a, b)]
  }
  /** True when the given displayed row lies within the selected row span
   *  (used to highlight the pinned row-index column so the block looks whole). */
  inRowRange(row: number): boolean {
    const rb = this.rowBounds()
    return rb != null && row >= rb[0] && row <= rb[1]
  }
  /** True when the given column lies within the selected column span AND the
   *  selection touches at least one body row (row >= 0). Used to paint the
   *  column-header top-border indicator for a body/cell box-selection (Excel
   *  style), so it does NOT fire for a header-band-only selection (which keeps
   *  its own `.col-hdr-range` fill). */
  inColRange(colId: string): boolean {
    const cb = this.colBounds()
    if (cb == null) return false
    const ci = this.colOrder.indexOf(colId)
    if (ci < 0) return false
    const rb = this.rowBounds()
    const touchesBody = rb != null && rb[1] >= 0
    return touchesBody && ci >= cb[0] && ci <= cb[1]
  }
  /** True when the given cell (displayed row + column id) lies inside the
   *  selected rectangle. Works for BOTH body rows (>= 0) and header bands
   *  (negative, via `HEADER_ROW`). */
  inRange(row: number, colId: string): boolean {
    const rb = this.rowBounds()
    const cb = this.colBounds()
    if (rb == null || cb == null) return false
    const ci = this.colOrder.indexOf(colId)
    if (ci < 0) return false
    const rectHit = row >= rb[0] && row <= rb[1] && ci >= cb[0] && ci <= cb[1]
    if (rectHit) return true
    // Ctrl+click discrete cells (task #1290) highlight alongside the rectangle.
    // NOTE: consumers that iterate the rectangle (rangeStats / buildRangeTsv)
    // must skip cells already inside the rectangle to avoid double counting —
    // use the rect bounds directly, NOT this method (which now includes extras).
    return this.ctrlCells.some((c) => c.row === row && c.colId === colId)
  }
  /** True when the current selection includes any header band (negative row). */
  hasHeaderRows(): boolean {
    if (!this.anchor || !this.focus) return false
    return this.anchor.row < 0 || this.focus.row < 0
  }
  /** Selected header bands in top→bottom order; [] when no header is selected. */
  rangeHeaderBands(): HeaderBand[] {
    if (!this.hasHeaderRows()) return []
    const rb = this.rowBounds()!
    return BAND_ORDER.filter((b) => HEADER_ROW[b] >= rb[0] && HEADER_ROW[b] <= rb[1])
  }

  // ── Ctrl/Cmd+click discrete cells (task #1290) ───────────────────────────
  /** Toggle a discrete cell in/out of the selection (Ctrl/Cmd+click). Duplicate
   *  anchors (same row + colId) are removed; otherwise the cell is appended.
   *  No-op when no rectangle exists — the caller (onCellClicked) starts one
   *  first for a modifier click on an empty selection. */
  toggleCtrlCell(a: CellAnchor): void {
    const i = this.ctrlCells.findIndex((c) => c.row === a.row && c.colId === a.colId)
    if (i >= 0) this.ctrlCells.splice(i, 1)
    else this.ctrlCells.push({ row: a.row, colId: a.colId })
    this.emit()
  }
  getCtrlCells(): readonly CellAnchor[] {
    return this.ctrlCells
  }
  hasCtrlCells(): boolean {
    return this.ctrlCells.length > 0
  }
}

export const cellRange = new CellRangeStore()
