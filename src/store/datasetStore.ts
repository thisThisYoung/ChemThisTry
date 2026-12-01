import { create } from 'zustand'
import { history } from './historyStore'
import {
  evaluateFormula,
  evaluateCellFormula,
  extractCellRefs,
  remapCellFormulaColumns,
  type FormulaColumn,
  type CellFormulaColumn,
} from '../lib/columnExpr'

export type ColumnType = 'number' | 'text' | 'category'

export interface Column {
  id: string
  name: string
  type: ColumnType
  unit?: string
  /** Long descriptive label shown on the third header row (spreadsheet-style). */
  label?: string
  values: (number | string)[]
  /** When true, the corresponding `name`/`unit`/`label` string is interpreted
   *  as a LaTeX source and rendered as a formula (toggled via the T/∑ button). */
  nameIsLatex?: boolean
  unitIsLatex?: boolean
  labelIsLatex?: boolean
  /** Parallel to `values`; true → that cell's value is rendered as LaTeX. */
  valuesIsLatex?: boolean[]
  /** When set, this is a derived (formula) column; `values` are computed from
   *  this expression and are NOT directly editable by the user. */
  derivedExpr?: string
  /** Per-cell formulas entered directly into the grid, e.g. `=sum(A1:A5)`.
   *  Keyed by STORAGE row index → formula source (always begins with `=`).
   *  The COMPUTED result of each formula is written back into `values[row]`;
   *  the raw source is never stored in `values` so all grid/plot/export readers
   *  see the numeric result. Column references are A1-style letters that map to
   *  the column's CURRENT 0-based position, so when a column is inserted / deleted
   *  / reordered, the letters inside every formula are automatically remapped by
   *  `remapColumnLettersInAllColumns` so each reference keeps pointing at the same
   *  physical column (Excel semantics). A reference to a deleted column becomes
   *  `#REF!`. Row keys are shifted separately by the `shiftCellFormulas*` helpers. */
  cellFormulas?: Record<number, string>
}

export interface Dataset {
  id: string
  name: string
  columns: Column[]
  /** Free-form data note / description shown in the status-bar "Page" panel. */
  note?: string
  /** Decimal places used to DISPLAY numeric cells (display-only; the stored
   *  value keeps full precision). `undefined` means "show as-is". */
  decimals?: number
  /** Density control: logical rows shown per viewport page. `undefined` means
   *  "auto" (a fixed default row height). Row height is derived as
   *  (viewportHeight - headerHeight) / rowsShown when set. */
  rowsShown?: number
  /** Density control: logical columns shown per viewport page. When set, ALL
   *  data columns become equal-width (flex off, resize off) so the viewport
   *  shows roughly `colsShown` columns; the rest are reached by continuous
   *  horizontal scrolling (never hidden). `undefined` means "auto" (flex:1,
   *  user may resize individually). */
  colsShown?: number
}

/** Options controlling how free-form delimited text is turned into columns.
 *  `titleRow` / `unitRow` / `labelRow` are 1-based indices into the lines that
 *  remain *after* the leading `skipRows` are dropped. `0` / `null` means "none". */
export interface ImportOptions {
  /** Single-character delimiter. Common values: ','  '\t'  ';'  ' '  '|'. */
  delimiter: string
  /** Number of leading lines to ignore (comments, instrument banners, …). */
  skipRows: number
  /** Row that holds each column's title/name. */
  titleRow: number | null
  /** Row that holds each column's unit (e.g. "eV", "K"). */
  unitRow: number | null
  /** Row that holds each column's long descriptive label. */
  labelRow: number | null
  /** 1-based ORIGINAL FILE line numbers (same space as the preview "File row"
   *  column — i.e. counting from the very first line of the file, including any
   *  lines dropped by `skipRows`) whose ORIGINAL line text should be captured
   *  into the dataset's `note` (data description) on import. Supports one or
   *  any non-contiguous set of rows. `undefined` / empty = don't capture any. */
  noteRows?: number[]
}

/** Comparison operators for a single filter rule. `empty` / `notEmpty` ignore
 *  the rule's `value` and simply test for a missing cell (NaN for numbers,
 *  `''` / whitespace-only for text). */
export type FilterOp =
  | 'eq'
  | 'ne'
  | 'lt'
  | 'le'
  | 'gt'
  | 'ge'
  | 'contains'
  | 'empty'
  | 'notEmpty'

/** A single filter condition bound to one column. A row is dropped only when it
 *  satisfies *every* rule in the set (logical AND, see `filterRows`). */
export interface FilterRule {
  colId: string
  op: FilterOp
  value: string
}

/** Which columns a missing-value operation applies to. `'all'` covers every
 *  column; any other string is treated as a single column id. */
export type MissingScope = 'all' | string

/** Strategy for dealing with missing cells. `deleteRow` removes the whole row;
 *  the rest fill missing cells in place. */
export type MissingMode = 'deleteRow' | 'fillFixed' | 'fillMean' | 'fillMedian' | 'interpolate'

/** Split a single line on `delim`, honouring double-quoted fields so a quoted
 *  segment may itself contain the delimiter (standard CSV/TSV quoting). */
function splitLine(line: string, delim: string): string[] {
  const out: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cur += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === delim) {
      out.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur)
  return out
}

/**
 * Parse free-form delimited text into column titles / units / labels and the
 * data rows, according to `opts`. Returns `null` when there is no usable data.
 * Pure — used both by `importText` and the DataViewer's live preview, so the
 * preview always matches what actually gets imported.
 */
export function parseDelimited(
  text: string,
  opts: ImportOptions
): { title: string[]; unit: string[]; label: string[]; data: string[][]; rawLines: string[]; dataLineNos: number[]; dataFileLineNos: number[] } | null {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const skip = Math.max(0, opts.skipRows | 0)
  const remaining = lines.slice(skip)
  const parseRow = (r: number | null): string[] =>
    r && r >= 1 && r <= remaining.length ? splitLine(remaining[r - 1], opts.delimiter) : []

  const title = parseRow(opts.titleRow)
  const unit = parseRow(opts.unitRow)
  const label = parseRow(opts.labelRow)

  // noteRows are 1-based ORIGINAL file line numbers (same as the preview
  // "File row" column), so they must be converted to remaining-space indices
  // before being merged into the meta exclusion set.
  const noteRemainingIdx = (opts.noteRows ?? [])
    .filter((r): r is number => Number.isInteger(r) && r >= 1)
    .map((r) => r - skip)
  const metaSet = new Set(
    [opts.titleRow, opts.unitRow, opts.labelRow, ...noteRemainingIdx].filter(
      (r): r is number => typeof r === 'number' && r >= 1 && r <= remaining.length
    )
  )
  const data: string[][] = []
  const dataLineNos: number[] = []
  const dataFileLineNos: number[] = []
  remaining.forEach((ln, idx) => {
    if (metaSet.has(idx + 1)) return
    const cells = splitLine(ln, opts.delimiter)
    // Drop fully-blank lines so trailing/separator empties don't become rows.
    if (cells.every((c) => c.trim() === '')) return
    data.push(cells)
    dataLineNos.push(data.length) // 1-based DataViewer row index
    dataFileLineNos.push(skip + idx + 1) // 1-based original file line number
  })

  const nCols = Math.max(title.length, unit.length, label.length, ...data.map((r) => r.length))
  if (nCols === 0) return null
  const pad = (arr: string[]) => {
    while (arr.length < nCols) arr.push('')
    return arr
  }
  pad(title)
  pad(unit)
  pad(label)
  data.forEach(pad)
  return { title, unit, label, data, rawLines: remaining, dataLineNos, dataFileLineNos }
}

let counter = 0
const uid = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${(counter++).toString(36)}`

interface DatasetState {
  datasets: Record<string, Dataset>
  createDataset: (id: string, name: string) => Dataset
  getDataset: (id: string) => Dataset | undefined
  renameDataset: (id: string, name: string) => void
  removeDataset: (id: string) => void
  /** Set the free-form data note / description. */
  setNote: (id: string, note: string) => void
  /** Set the number of decimal places used to DISPLAY numeric cells. Pass
   *  `undefined` to revert to "show as-is" (full precision). */
  setDecimals: (id: string, decimals: number | undefined) => void
  /** Set the logical rows shown per viewport page (density). Pass `undefined`
   *  to revert to "auto" (fixed default row height). */
  setRowsShown: (id: string, rowsShown: number | undefined) => void
  /** Set the logical columns shown per viewport page (density). When set, all
   *  data columns become equal-width. Pass `undefined` to revert to "auto"
   *  (flex:1, individually resizable). */
  setColsShown: (id: string, colsShown: number | undefined) => void
  setCell: (datasetId: string, colId: string, rowIndex: number, value: number | string) => void
  /** Paste a 2-D block starting at (startRow, startCol): extends rows/columns
   *  as needed and writes every cell in ONE transaction (single undo step). */
  pasteRange: (datasetId: string, startRow: number, startCol: number, grid: string[][]) => void
  /** Write arbitrary cells (by STORAGE row + column id) in ONE transaction —
   *  used by the Excel-style fill handle. Extends rows as needed. */
  /** Bulk write produced by the autofill handle. Each cell may carry either a
   *  literal `value` (which clears any formula there) or a `formula` (which is
   *  stored in `cellFormulas[row]` and then recomputed). All cells share one
   *  undo step. */
  fillCells: (datasetId: string, cells: Array<{ row: number; col: string; value?: number | string; formula?: string }>) => void
  /** Mark a cell's value as LaTeX (true) or plain text (false). */
  setCellLatex: (datasetId: string, colId: string, rowIndex: number, isLatex: boolean) => void
  /** Store a per-cell formula (`=…`) for the given cell, then recompute every
   *  formula cell (resolving dependencies + detecting cycles). The computed
   *  result is written into `values[row]`; on error the cell shows `#ERROR!`,
   *  on a dependency cycle it shows `#CYCLE!`. */
  setCellFormula: (datasetId: string, colId: string, rowIndex: number, expr: string) => void
  addColumn: (datasetId: string, name?: string, type?: ColumnType) => void
  /** Add `count` empty columns in one history step (default 1). */
  addColumns: (datasetId: string, count?: number) => void
  /** Add a derived (formula) column. Returns {ok:false, error} if the
   *  expression fails to evaluate, so the caller can surface the message. */
  addFormulaColumn: (datasetId: string, name?: string, expr?: string) => { ok: boolean; error?: string }
  /** Update a derived column's expression and recompute it (and any columns
   *  that depend on it). Returns {ok:false, error} on evaluation failure. */
  setColumnExpr: (datasetId: string, colId: string, expr: string) => { ok: boolean; error?: string }
  removeColumn: (datasetId: string, colId: string) => void
  /** Remove several columns at once (used by multi-select delete). */
  removeColumns: (datasetId: string, colIds: string[]) => void
  /** Reorder the dataset's columns to match `orderedIds` (the new left→right
   *  order). Any id not listed is appended at the end as a safety net. The
   *  pinned row-index column (`__row__`) is grid-only and never in this list. */
  reorderColumns: (datasetId: string, orderedIds: string[]) => void
  /** Insert a new (empty) column at `index` (0-based). */
  insertColumn: (datasetId: string, index: number, name?: string, type?: ColumnType) => void
  renameColumn: (datasetId: string, colId: string, name: string) => void
  /** Update column metadata (title/unit/label + their LaTeX flags) in one shot. */
  setColumnMeta: (
    datasetId: string,
    colId: string,
    patch: {
      name?: string
      unit?: string
      label?: string
      nameIsLatex?: boolean
      unitIsLatex?: boolean
      labelIsLatex?: boolean
    }
  ) => void
  /** Paste a block of header-band text (Title/Unit/Label) in ONE transaction —
   *  single undo step. `patches` carries every {colId, band, text} to write;
   *  the caller (DataViewer.pasteHeader) expands the clipboard to the full grid
   *  and clips to existing columns / the 3 bands, mirroring data-cell
   *  `pasteRange` ("paste as many as copied", not truncated to the selection). */
  pasteHeaderRange: (
    datasetId: string,
    patches: Array<{ colId: string; band: 'name' | 'unit' | 'label'; text: string }>
  ) => void
  addRow: (datasetId: string) => void
  /** Add `count` empty rows in one history step (default 1). */
  addRows: (datasetId: string, count?: number) => void
  /** Insert `count` empty rows at `index` (0-based storage index), in one
   *  history step. Used by "insert row above/below" from the context menu. */
  insertRows: (datasetId: string, index: number, count?: number) => void
  removeRow: (datasetId: string, rowIndex: number) => void
  /** Remove several rows at once (used by multi-select delete). */
  removeRows: (datasetId: string, indices: number[]) => void
  /** Sort every column's rows by the values of `colId` (ascending/descending).
   *  A data-mutating operation — the reordered values (and `valuesIsLatex`)
   *  are written back to all columns. Missing cells sort last in both dirs. */
  sortRows: (datasetId: string, colId: string, dir: 'asc' | 'desc') => void
  /** Delete every row that satisfies *all* `rules` (logical AND). Destructive —
   *  matching rows are permanently removed from the dataset. */
  filterRows: (datasetId: string, rules: FilterRule[]) => void
  /** Handle missing values across `scope` ('all' columns or a single column id)
   *  using `mode`. `fixedValue` is only consulted for `fillFixed`. */
  handleMissing: (
    datasetId: string,
    scope: MissingScope,
    mode: MissingMode,
    fixedValue?: string
  ) => void
  /** Move the row at `fromIndex` to `toIndex` (0-based). Used by drag-reorder. */
  reorderRow: (datasetId: string, fromIndex: number, toIndex: number) => void
  importCSV: (datasetId: string, text: string) => void
  /** Import arbitrary delimited text with configurable parsing options
   *  (delimiter, skipped leading rows, and which rows carry the title / unit /
   *  label of each column). Replaces the old CSV-only `importCSV`. */
  importText: (datasetId: string, text: string, opts: ImportOptions) => void
  exportCSV: (datasetId: string) => string
  seedKinetics: (datasetId: string) => void
  rowCount: (datasetId: string) => number
}

function coerce(value: string, type: ColumnType): number | string {
  if (type === 'number') {
    const n = value.trim() === '' ? NaN : Number(value)
    return n
  }
  return value
}

/** Special display tokens written into `values` for unresolvable formula cells. */
const CYCLE_TOKEN = '#CYCLE!'
const ERROR_TOKEN = '#ERROR!'

/**
 * Recompute every derived (formula) column in a dataset. Runs several passes so
 * chained dependencies (a formula referencing another formula column) converge.
 * A column whose expression fails to evaluate keeps its previous values — errors
 * are surfaced at edit time in the dialog, not here. After derived columns are
 * settled, per-cell formulas are recalculated too (see `recalcCells`).
 */
function recalcDerived(ds: Dataset): Dataset {
  const derived = ds.columns.filter((c) => c.derivedExpr && c.derivedExpr.trim().length > 0)
  let columns = ds.columns.map((c) => ({ ...c }))
  if (derived.length > 0) {
    for (let pass = 0; pass < columns.length; pass++) {
      let changed = false
      for (const col of columns) {
        if (!col.derivedExpr || !col.derivedExpr.trim()) continue
        const refs: FormulaColumn[] = columns.map((c) => ({ name: c.name, values: c.values as number[] }))
        const res = evaluateFormula(col.derivedExpr, refs)
        if (!res.ok || !res.values) continue
        const oldV = col.values as number[]
        const newV = res.values
        let diff = oldV.length !== newV.length
        if (!diff) for (let i = 0; i < oldV.length; i++) if (oldV[i] !== newV[i]) { diff = true; break }
        if (diff) {
          col.values = newV
          changed = true
        }
      }
      if (!changed) break
    }
  }
  return recalcCells({ ...ds, columns })
}

/**
 * Recompute every per-cell formula in a dataset.
 *
 * Strategy: build a cell→cell dependency graph from `extractCellRefs`, detect
 * cycles via DFS coloring (cells in a cycle → `#CYCLE!`), then evaluate the
 * remaining cells in topological (Kahn) order so dependencies resolve in a single
 * pass. A formula that fails to evaluate yields `#ERROR!`. Results are written
 * back into each cell's `values[row]` (the formula source stays in
 * `cellFormulas`). References are absolute (current column order at eval time).
 */
function recalcCells(ds: Dataset): Dataset {
  const formulaCells: Array<{ colId: string; row: number; expr: string }> = []
  for (const col of ds.columns) {
    if (!col.cellFormulas) continue
    for (const key of Object.keys(col.cellFormulas)) {
      const row = Number(key)
      if (Number.isInteger(row) && col.cellFormulas[row]) {
        formulaCells.push({ colId: col.id, row, expr: col.cellFormulas[row] })
      }
    }
  }
  if (formulaCells.length === 0) return ds

  // Clone the values array for columns that carry formulas so that writing the
  // computed results below never mutates a shared array from the previous state.
  const columns = ds.columns.map((c) =>
    c.cellFormulas ? { ...c, values: c.values.slice() } : { ...c }
  )
  const rowCount = Math.max(0, ...columns.map((c) => c.values.length))
  const keyOf = (colId: string, row: number) => `${colId}:${row}`

  // dependency map: cell → set of cells it references
  const deps = new Map<string, Set<string>>()
  for (const fc of formulaCells) {
    const fromKey = keyOf(fc.colId, fc.row)
    const depSet = new Set<string>()
    for (const ref of extractCellRefs(fc.expr, rowCount)) {
      const targetCol = columns[ref.col]
      if (!targetCol) continue
      const depKey = keyOf(targetCol.id, ref.row)
      if (depKey !== fromKey) depSet.add(depKey)
    }
    deps.set(fromKey, depSet)
  }

  // cycle detection (DFS 3-coloring)
  const color = new Map<string, 0 | 1 | 2>()
  const inCycle = new Set<string>()
  const dfs = (node: string, stack: string[]) => {
    color.set(node, 1)
    stack.push(node)
    for (const dep of deps.get(node) ?? []) {
      const c = color.get(dep) ?? 0
      if (c === 1) {
        const idx = stack.indexOf(dep)
        if (idx >= 0) for (let k = idx; k < stack.length; k++) inCycle.add(stack[k])
      } else if (c === 0) {
        dfs(dep, stack)
      }
    }
    color.set(node, 2)
    stack.pop()
  }
  for (const fc of formulaCells) dfs(keyOf(fc.colId, fc.row), [])

  // topological order (Kahn) over non-cycle nodes
  const indeg = new Map<string, number>()
  for (const fc of formulaCells) {
    const k = keyOf(fc.colId, fc.row)
    if (!inCycle.has(k)) indeg.set(k, 0)
  }
  for (const fc of formulaCells) {
    const k = keyOf(fc.colId, fc.row)
    if (inCycle.has(k)) continue
    for (const dep of deps.get(k) ?? []) {
      if (!inCycle.has(dep) && indeg.has(dep)) indeg.set(k, (indeg.get(k) ?? 0) + 1)
    }
  }
  const queue: string[] = []
  for (const [k, d] of indeg) if (d === 0) queue.push(k)
  const order: string[] = []
  while (queue.length) {
    const k = queue.shift()!
    order.push(k)
    for (const fc of formulaCells) {
      const ck = keyOf(fc.colId, fc.row)
      if (inCycle.has(ck)) continue
      if ((deps.get(ck) ?? new Set()).has(k)) {
        const nd = (indeg.get(ck) ?? 0) - 1
        indeg.set(ck, nd)
        if (nd === 0) queue.push(ck)
      }
    }
  }

  const cellCols: CellFormulaColumn[] = columns.map((c) => ({ id: c.id, name: c.name, values: c.values }))
  const writeVal = (colId: string, row: number, v: number | string) => {
    const ci = columns.findIndex((c) => c.id === colId)
    if (ci < 0) return
    columns[ci].values[row] = v
  }

  for (const k of inCycle) {
    const [colId, rowStr] = k.split(':')
    writeVal(colId, Number(rowStr), CYCLE_TOKEN)
  }
  for (const k of order) {
    const fc = formulaCells.find((f) => keyOf(f.colId, f.row) === k)
    if (!fc) continue
    const res = evaluateCellFormula(fc.expr, cellCols)
    // Show the specific Excel-style token (#DIV/0!, #REF!, #VALUE!, #NUM!, #NAME?)
    // thrown by the engine; fall back to the generic #ERROR! for plain messages.
    const errVal =
      res.error && /^(#[A-Z0-9/?]+[!?]?|#N\/A)$/i.test(res.error) ? res.error : ERROR_TOKEN
    writeVal(fc.colId, fc.row, res.ok ? (res.value as number | string) : errVal)
  }

  return { ...ds, columns }
}

/** A cell is "missing" when it is `undefined`, a `NaN` number, or a
 *  `''` / whitespace-only string. */
function isMissing(v: number | string | undefined): boolean {
  if (v === undefined) return true
  if (typeof v === 'number') return Number.isNaN(v)
  return v.trim() === ''
}

// ── cellFormulas row-shifting helpers ───────────────────────────────────────
// Per-cell formula SOURCES are keyed by storage row index. Whenever rows are
// inserted / deleted / reordered, these keys must shift in lockstep with
// `values` so a formula stays attached to its own value row. (The A1-style
// references *inside* a formula are absolute and intentionally do NOT auto-shift
// — that is the documented MVP limitation.)
function shiftCellFormulasInsert(
  cf: Record<number, string> | undefined,
  index: number,
  count: number
): Record<number, string> | undefined {
  if (!cf) return undefined
  const out: Record<number, string> = {}
  for (const k of Object.keys(cf)) {
    const r = Number(k)
    out[r >= index ? r + count : r] = cf[r]
  }
  return out
}
function shiftCellFormulasRemove(
  cf: Record<number, string> | undefined,
  removed: Set<number>
): Record<number, string> | undefined {
  if (!cf) return undefined
  const out: Record<number, string> = {}
  for (const k of Object.keys(cf)) {
    const r = Number(k)
    if (removed.has(r)) continue
    let shift = 0
    for (const d of removed) if (d < r) shift++
    out[r - shift] = cf[r]
  }
  return out
}
function permuteCellFormulas(
  cf: Record<number, string> | undefined,
  order: number[]
): Record<number, string> | undefined {
  if (!cf) return undefined
  const out: Record<number, string> = {}
  for (const k of Object.keys(cf)) {
    const r = Number(k)
    if (order[r] != null) out[order[r]] = cf[r]
  }
  return out
}

/**
 * Apply a column-index `shift` to every A1-style reference inside the
 * `cellFormulas` of ALL columns (the columns array itself is already in its new
 * order by the time this runs). Pure: returns a new `columns` array and only
 * allocates for columns that actually carry formulas. Used by insert / delete /
 * reorder so per-cell formulas keep pointing at the same physical column.
 */
function remapColumnLettersInAllColumns(
  columns: Column[],
  shift: (col: number) => number | null
): Column[] {
  return columns.map((c) => {
    if (!c.cellFormulas) return c
    let changed = false
    const next: Record<number, string> = {}
    for (const k of Object.keys(c.cellFormulas)) {
      const r = Number(k)
      const remapped = remapCellFormulaColumns(c.cellFormulas[r], shift)
      if (remapped !== c.cellFormulas[r]) changed = true
      next[r] = remapped
    }
    return changed ? { ...c, cellFormulas: next } : c
  })
}

/**
 * Evaluate a single filter rule against a cell value. `empty` / `notEmpty`
 * ignore `rule.value`; the numeric operators (`lt`/`le`/`gt`/`ge`) parse both
 * sides and only match when both are finite numbers, otherwise they fail.
 */
export function matchRule(v: number | string | undefined, rule: FilterRule): boolean {
  const op = rule.op
  if (op === 'empty') return isMissing(v)
  if (op === 'notEmpty') return !isMissing(v)
  const sv = v === undefined ? '' : String(v)
  const target = rule.value
  switch (op) {
    case 'eq':
      return sv === target
    case 'ne':
      return sv !== target
    case 'contains':
      return sv.toLowerCase().includes(target.toLowerCase())
    case 'lt':
    case 'le':
    case 'gt':
    case 'ge': {
      const a = Number(v)
      const b = Number(target)
      if (Number.isNaN(a) || Number.isNaN(b)) return false
      if (op === 'lt') return a < b
      if (op === 'le') return a <= b
      if (op === 'gt') return a > b
      return a >= b
    }
    default:
      return false
  }
}

/** Ordering comparator used by `sortRows`. Finite numbers compare numerically;
 *  everything else compares as strings via `localeCompare`. Missing cells always
 *  sort to the end regardless of direction. */
function compareValues(a: number | string, b: number | string, dir: 'asc' | 'desc'): number {
  const aMiss = isMissing(a)
  const bMiss = isMissing(b)
  if (aMiss && bMiss) return 0
  if (aMiss) return 1
  if (bMiss) return -1
  const an = typeof a === 'number' ? a : Number(a)
  const bn = typeof b === 'number' ? b : Number(b)
  const cmp = !Number.isNaN(an) && !Number.isNaN(bn) ? an - bn : String(a).localeCompare(String(b))
  return dir === 'asc' ? cmp : -cmp
}

/** Collect the finite numeric values of a column (used for mean/median). */
function finiteNumbers(values: (number | string)[]): number[] {
  return values.filter((v): v is number => typeof v === 'number' && !Number.isNaN(v))
}

function meanValue(values: (number | string)[]): number {
  const a = finiteNumbers(values)
  if (a.length === 0) return NaN
  return a.reduce((s, x) => s + x, 0) / a.length
}

function medianValue(values: (number | string)[]): number {
  const a = finiteNumbers(values).slice().sort((x, y) => x - y)
  if (a.length === 0) return NaN
  const m = Math.floor(a.length / 2)
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2
}

/**
 * Linear interpolation of missing numeric cells using the nearest known
 * neighbours on each side. A missing cell at the edge with only one known
 * neighbour takes that neighbour's value; fully-unknown columns are unchanged.
 */
function interpolateColumn(values: (number | string)[]): (number | string)[] {
  const out = values.slice()
  const known: number[] = []
  values.forEach((v, i) => {
    if (typeof v === 'number' && !Number.isNaN(v)) known.push(i)
  })
  if (known.length === 0) return out
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    if (typeof v === 'number' && !Number.isNaN(v)) continue
    if (typeof v !== 'number' && typeof v !== 'string') continue
    let lo = -1
    let hi = -1
    for (const k of known) {
      if (k < i) lo = k
      if (k > i) {
        hi = k
        break
      }
    }
    if (lo >= 0 && hi >= 0) {
      const vl = values[lo] as number
      const vh = values[hi] as number
      out[i] = vl + (vh - vl) * ((i - lo) / (hi - lo))
    } else if (lo >= 0) {
      out[i] = values[lo] as number
    } else if (hi >= 0) {
      out[i] = values[hi] as number
    }
  }
  return out
}

export const useDatasetStore = create<DatasetState>((set, get) => ({
  datasets: {},

  createDataset: (id, name) => {
    history.push()
    // A freshly-created sheet opens with 100 blank rows so the user can start
    // typing/importing immediately (AG Grid row count = max column length).
    // Blank rows are '' (not null) so number columns display empty; templates
    // (seedKinetics) and CSV/paste imports replace the whole columns array,
    // so this never leaks blank rows into seeded or imported data.
    const blank = new Array(100).fill('')
    const ds: Dataset = {
      id,
      name,
      columns: [
        { id: uid('col'), name: 'X', type: 'number', unit: '', label: '', values: blank.slice(), valuesIsLatex: new Array(100).fill(false) },
        { id: uid('col'), name: 'Y', type: 'number', unit: '', label: '', values: blank.slice(), valuesIsLatex: new Array(100).fill(false) },
      ],
    }
    set((s) => ({ datasets: { ...s.datasets, [id]: ds } }))
    return ds
  },

  getDataset: (id) => get().datasets[id],

  renameDataset: (id, name) => {
    history.push()
    set((s) =>
      s.datasets[id] ? { datasets: { ...s.datasets, [id]: { ...s.datasets[id], name } } } : {}
    )
  },

  removeDataset: (id) => {
    history.push()
    set((s) => {
      const next = { ...s.datasets }
      delete next[id]
      return { datasets: next }
    })
  },

  setNote: (id, note) => {
    history.push()
    set((s) =>
      s.datasets[id] ? { datasets: { ...s.datasets, [id]: { ...s.datasets[id], note } } } : {}
    )
  },

  setDecimals: (id, decimals) => {
    history.push()
    set((s) =>
      s.datasets[id]
        ? { datasets: { ...s.datasets, [id]: { ...s.datasets[id], decimals } } }
        : {}
    )
  },
  setRowsShown: (id, rowsShown) => {
    history.push()
    set((s) =>
      s.datasets[id]
        ? { datasets: { ...s.datasets, [id]: { ...s.datasets[id], rowsShown } } }
        : {}
    )
  },
  setColsShown: (id, colsShown) => {
    history.push()
    set((s) =>
      s.datasets[id]
        ? { datasets: { ...s.datasets, [id]: { ...s.datasets[id], colsShown } } }
        : {}
    )
  },

  setCell: (datasetId, colId, rowIndex, value) => {
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const columns = ds.columns.map((c) => {
        if (c.id !== colId) return c
        const values = c.values.slice()
        values[rowIndex] = value
        // A direct value write replaces any formula that lived here.
        let cellFormulas: Record<number, string> | undefined = c.cellFormulas
          ? { ...c.cellFormulas }
          : undefined
        if (cellFormulas && Object.prototype.hasOwnProperty.call(cellFormulas, rowIndex)) {
          delete cellFormulas[rowIndex]
          if (Object.keys(cellFormulas).length === 0) cellFormulas = undefined
        }
        return cellFormulas ? { ...c, values, cellFormulas } : { ...c, values }
      })
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  setCellFormula: (datasetId, colId, rowIndex, expr) => {
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const columns = ds.columns.map((c) => {
        if (c.id !== colId) return c
        const cellFormulas = { ...(c.cellFormulas ?? {}) }
        cellFormulas[rowIndex] = expr
        return { ...c, cellFormulas }
      })
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  setCellLatex: (datasetId, colId, rowIndex, isLatex) => {
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const columns = ds.columns.map((c) => {
        if (c.id !== colId) return c
        const flags = (c.valuesIsLatex ?? c.values.map(() => false)).slice()
        flags[rowIndex] = isLatex
        return { ...c, valuesIsLatex: flags }
      })
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  addColumn: (datasetId, name, type = 'number') => {
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const n = get().rowCount(datasetId)
      const col: Column = {
        id: uid('col'),
        name: name ?? `Col ${ds.columns.length + 1}`,
        type,
        unit: '',
        label: '',
        values: new Array(n).fill(type === 'number' ? NaN : ''),
        valuesIsLatex: new Array(n).fill(false),
      }
      return {
        datasets: { ...s.datasets, [datasetId]: { ...ds, columns: [...ds.columns, col] } },
      }
    })
  },

  addColumns: (datasetId, count = 1) => {
    const n = Math.max(0, Math.floor(count))
    if (n === 0) return
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const rows = get().rowCount(datasetId)
      const added: Column[] = []
      for (let i = 0; i < n; i++) {
        added.push({
          id: uid('col'),
          name: `Col ${ds.columns.length + added.length + 1}`,
          type: 'number',
          unit: '',
          label: '',
          values: new Array(rows).fill(NaN),
          valuesIsLatex: new Array(rows).fill(false),
        })
      }
      return {
        datasets: { ...s.datasets, [datasetId]: { ...ds, columns: [...ds.columns, ...added] } },
      }
    })
  },

  addFormulaColumn: (datasetId, name, expr) => {
    const ds = get().datasets[datasetId]
    if (!ds) return { ok: false, error: 'Dataset does not exist' }
    const refs: FormulaColumn[] = ds.columns.map((c) => ({ name: c.name, values: c.values as number[] }))
    const res = expr && expr.trim() ? evaluateFormula(expr, refs) : { ok: false, error: 'Formula is empty' }
    if (!res.ok || !res.values) return { ok: false, error: res.error ?? 'Evaluation failed' }
    history.push()
    set((s) => {
      const d = s.datasets[datasetId]!
      const values = res.values!
      const col: Column = {
        id: uid('col'),
        name: name?.trim() || `Formula ${d.columns.length + 1}`,
        type: 'number',
        unit: '',
        label: '',
        values,
        valuesIsLatex: new Array(values.length).fill(false),
        derivedExpr: expr ?? '',
      }
      return { datasets: { ...s.datasets, [datasetId]: { ...d, columns: [...d.columns, col] } } }
    })
    return { ok: true }
  },

  setColumnExpr: (datasetId, colId, expr) => {
    const ds = get().datasets[datasetId]
    if (!ds) return { ok: false, error: 'Dataset does not exist' }
    const col = ds.columns.find((c) => c.id === colId)
    if (!col) return { ok: false, error: 'Column does not exist' }
    const refs: FormulaColumn[] = ds.columns.map((c) => ({ name: c.name, values: c.values as number[] }))
    const res = evaluateFormula(expr, refs)
    if (!res.ok || !res.values) return { ok: false, error: res.error ?? 'Evaluation failed' }
    history.push()
    set((s) => {
      const d = s.datasets[datasetId]!
      const columns = d.columns.map((c) => (c.id === colId ? { ...c, derivedExpr: expr, values: res.values! } : c))
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...d, columns }) } }
    })
    return { ok: true }
  },

  removeColumn: (datasetId, colId) => {
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const idx = ds.columns.findIndex((c) => c.id === colId)
      if (idx < 0) return {}
      const columns = ds.columns.filter((c) => c.id !== colId)
      // References to the deleted column become #REF!; later columns shift down.
      const remapped = remapColumnLettersInAllColumns(columns, (c) =>
        c > idx ? c - 1 : c === idx ? null : c
      )
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns: remapped }) } }
    })
  },

  removeColumns: (datasetId, colIds) => {
    const set0 = new Set(colIds)
    if (set0.size === 0) return
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const removedIdx = new Set(
        ds.columns.map((c, i) => (set0.has(c.id) ? i : -1)).filter((i) => i >= 0)
      )
      const columns = ds.columns.filter((c) => !set0.has(c.id))
      const remapped = remapColumnLettersInAllColumns(columns, (c) => {
        if (removedIdx.has(c)) return null
        let below = 0
        for (const d of removedIdx) if (d < c) below++
        return c - below
      })
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns: remapped }) } }
    })
  },

  reorderColumns: (datasetId, orderedIds) => {
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const map = new Map(ds.columns.map((c) => [c.id, c]))
      const next: Column[] = []
      for (const id of orderedIds) {
        const c = map.get(id)
        if (c) {
          next.push(c)
          map.delete(id)
        }
      }
      // Append any column not present in `orderedIds` (safety net).
      for (const c of map.values()) next.push(c)
      // Map each OLD column index → NEW index so A1 references follow the column.
      const oldToNew = new Map<number, number>()
      next.forEach((c, newIdx) => {
        const oldIdx = ds.columns.findIndex((o) => o.id === c.id)
        if (oldIdx >= 0) oldToNew.set(oldIdx, newIdx)
      })
      const remapped = remapColumnLettersInAllColumns(next, (c) => oldToNew.get(c) ?? c)
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns: remapped }) } }
    })
  },

  insertColumn: (datasetId, index, name, type = 'number') => {
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const n = get().rowCount(datasetId)
      const col: Column = {
        id: uid('col'),
        name: name ?? `Col ${ds.columns.length + 1}`,
        type,
        unit: '',
        label: '',
        values: new Array(n).fill(type === 'number' ? NaN : ''),
        valuesIsLatex: new Array(n).fill(false),
      }
      const columns = ds.columns.slice()
      const at = Math.max(0, Math.min(columns.length, index))
      columns.splice(at, 0, col)
      // Shift A1-style column references in per-cell formulas so they keep
      // pointing at the same physical column after the insertion.
      const remapped = remapColumnLettersInAllColumns(columns, (c) => (c >= at ? c + 1 : c))
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns: remapped }) } }
    })
  },

  renameColumn: (datasetId, colId, name) => {
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const columns = ds.columns.map((c) => (c.id === colId ? { ...c, name } : c))
      return { datasets: { ...s.datasets, [datasetId]: { ...ds, columns } } }
    })
  },

  setColumnMeta: (datasetId, colId, patch) => {
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const columns = ds.columns.map((c) => {
        if (c.id !== colId) return c
        const next = { ...c }
        if (patch.name !== undefined) next.name = patch.name
        if (patch.unit !== undefined) next.unit = patch.unit
        if (patch.label !== undefined) next.label = patch.label
        if (patch.nameIsLatex !== undefined) next.nameIsLatex = patch.nameIsLatex
        if (patch.unitIsLatex !== undefined) next.unitIsLatex = patch.unitIsLatex
        if (patch.labelIsLatex !== undefined) next.labelIsLatex = patch.labelIsLatex
        return next
      })
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  pasteHeaderRange: (datasetId, patches) => {
    if (patches.length === 0) return
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const columns = ds.columns.map((c) => {
        const ps = patches.filter((p) => p.colId === c.id)
        if (ps.length === 0) return c
        const next = { ...c }
        for (const p of ps) {
          if (p.band === 'name') next.name = p.text
          else if (p.band === 'unit') next.unit = p.text
          else if (p.band === 'label') next.label = p.text
        }
        return next
      })
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  addRow: (datasetId) => {
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const columns = ds.columns.map((c) => ({
        ...c,
        values: [...c.values, c.type === 'number' ? NaN : ''],
      }))
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  addRows: (datasetId, count = 1) => {
    const n = Math.max(0, Math.floor(count))
    if (n === 0) return
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const columns = ds.columns.map((c) => ({
        ...c,
        values: [...c.values, ...new Array(n).fill(c.type === 'number' ? NaN : '')],
        valuesIsLatex: [...(c.valuesIsLatex ?? []), ...new Array(n).fill(false)],
      }))
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  insertRows: (datasetId, index, count = 1) => {
    const n = Math.max(0, Math.floor(count))
    if (n === 0) return
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const at = Math.max(0, Math.min(index, (ds.columns[0]?.values.length ?? 0)))
      const columns = ds.columns.map((c) => {
        const vals = c.values.slice()
        vals.splice(at, 0, ...new Array(n).fill(c.type === 'number' ? NaN : ''))
        const latexs = (c.valuesIsLatex ?? []).slice()
        latexs.splice(at, 0, ...new Array(n).fill(false))
        return {
          ...c,
          values: vals,
          valuesIsLatex: latexs,
          cellFormulas: shiftCellFormulasInsert(c.cellFormulas, at, n),
        }
      })
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  removeRow: (datasetId, rowIndex) => {
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const columns = ds.columns.map((c) => ({
        ...c,
        values: c.values.filter((_, i) => i !== rowIndex),
        cellFormulas: shiftCellFormulasRemove(c.cellFormulas, new Set([rowIndex])),
      }))
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  removeRows: (datasetId, indices) => {
    const set0 = new Set(indices)
    if (set0.size === 0) return
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const columns = ds.columns.map((c) => ({
        ...c,
        values: c.values.filter((_, i) => !set0.has(i)),
        valuesIsLatex: (c.valuesIsLatex ?? []).filter((_, i) => !set0.has(i)),
        cellFormulas: shiftCellFormulasRemove(c.cellFormulas, set0),
      }))
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  sortRows: (datasetId, colId, dir) => {
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const keyCol = ds.columns.find((c) => c.id === colId)
      if (!keyCol) return {}
      const n = get().rowCount(datasetId)
      if (n === 0) return {}
      const order = Array.from({ length: n }, (_, i) => i)
      order.sort((i, j) => compareValues(keyCol.values[i] as number | string, keyCol.values[j] as number | string, dir))
      const columns = ds.columns.map((c) => ({
        ...c,
        values: order.map((i) => c.values[i]),
        valuesIsLatex: order.map((i) => (c.valuesIsLatex ?? [])[i] ?? false),
        cellFormulas: permuteCellFormulas(c.cellFormulas, order),
      }))
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  filterRows: (datasetId, rules) => {
    if (!rules || rules.length === 0) return
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const n = get().rowCount(datasetId)
      if (n === 0) return {}
      const colsById = new Map(ds.columns.map((c) => [c.id, c]))
      const del = new Set<number>()
      for (let i = 0; i < n; i++) {
        let allMatch = true
        for (const r of rules) {
          const col = colsById.get(r.colId)
          const v = col ? col.values[i] : undefined
          if (!matchRule(v, r)) {
            allMatch = false
            break
          }
        }
        if (allMatch) del.add(i)
      }
      if (del.size === 0) return {}
      const columns = ds.columns.map((c) => ({
        ...c,
        values: c.values.filter((_, i) => !del.has(i)),
        valuesIsLatex: (c.valuesIsLatex ?? []).filter((_, i) => !del.has(i)),
        cellFormulas: shiftCellFormulasRemove(c.cellFormulas, del),
      }))
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  handleMissing: (datasetId, scope, mode, fixedValue) => {
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const n = get().rowCount(datasetId)
      if (n === 0) return {}
      const scoped = scope === 'all' ? ds.columns : ds.columns.filter((c) => c.id === scope)
      if (scoped.length === 0) return {}

      if (mode === 'deleteRow') {
        const del = new Set<number>()
        for (let i = 0; i < n; i++) {
          for (const c of scoped) {
            if (isMissing(c.values[i])) {
              del.add(i)
              break
            }
          }
        }
        if (del.size === 0) return {}
        const columns = ds.columns.map((c) => ({
          ...c,
          values: c.values.filter((_, i) => !del.has(i)),
          valuesIsLatex: (c.valuesIsLatex ?? []).filter((_, i) => !del.has(i)),
          cellFormulas: shiftCellFormulasRemove(c.cellFormulas, del),
        }))
        return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
      }

      const columns = ds.columns.map((c) => {
        if (scope !== 'all' && c.id !== scope) return { ...c }
        if (mode === 'fillFixed') {
          const values = c.values.map((v) => {
            if (!isMissing(v)) return v
            if (c.type === 'number') {
              const num = Number(fixedValue)
              return Number.isNaN(num) ? v : num
            }
            return fixedValue ?? ''
          })
          return { ...c, values }
        }
        if (mode === 'fillMean' || mode === 'fillMedian') {
          if (c.type !== 'number') return { ...c }
          const f = mode === 'fillMean' ? meanValue(c.values) : medianValue(c.values)
          if (Number.isNaN(f)) return { ...c }
          const values = c.values.map((v) => (isMissing(v) ? f : v))
          return { ...c, values }
        }
        if (mode === 'interpolate') {
          if (c.type !== 'number') return { ...c }
          const values = interpolateColumn(c.values)
          return { ...c, values }
        }
        return { ...c }
      })
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  reorderRow: (datasetId, fromIndex, toIndex) => {
    if (fromIndex === toIndex) return
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const columns = ds.columns.map((c) => {
        const values = c.values.slice()
        const flags = (c.valuesIsLatex ?? []).slice()
        const v = values.splice(fromIndex, 1)[0]
        const l = flags.splice(fromIndex, 1)[0]
        values.splice(toIndex, 0, v)
        flags.splice(toIndex, 0, l)
        // permute the formula keys alongside the values rows.
        // perm[newIndex] = oldIndex describes where each new row came from.
        const n = values.length
        const perm = Array.from({ length: n }, (_, i) => i)
        const [moved] = perm.splice(fromIndex, 1)
        perm.splice(toIndex, 0, moved)
        const inv = new Array<number>(n)
        perm.forEach((oldI, newI) => (inv[oldI] = newI))
        const cf = c.cellFormulas
        const cellFormulas = cf
          ? (() => {
              const out: Record<number, string> = {}
              for (const k of Object.keys(cf)) out[inv[Number(k)]] = cf[Number(k)]
              return out
            })()
          : undefined
        return { ...c, values, valuesIsLatex: flags, cellFormulas }
      })
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  pasteRange: (datasetId, startRow, startCol, grid) => {
    const nRows = grid.length
    if (nRows === 0) return
    const nCols = Math.max(1, ...grid.map((r) => r.length))
    if (nCols === 0) return
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const columns: Column[] = ds.columns.map((c) => ({
        ...c,
        values: c.values.slice(),
        valuesIsLatex: (c.valuesIsLatex ?? c.values.map(() => false)).slice(),
      }))
      // Extend columns; new column type is inferred from the pasted column.
      const needCols = startCol + nCols
      const rowCountNow = columns[0]?.values.length ?? 0
      while (columns.length < needCols) {
        const j = columns.length - startCol
        const colVals = grid.map((r) => r[j] ?? '').filter((v) => v.trim() !== '')
        const allNum = colVals.every((v) => !Number.isNaN(Number(v)))
        columns.push({
          id: uid('col'),
          name: `Col ${columns.length + 1}`,
          type: allNum ? 'number' : 'text',
          unit: '',
          label: '',
          values: new Array(rowCountNow).fill(0).map(() => (allNum ? NaN : '')),
          valuesIsLatex: new Array(rowCountNow).fill(false),
        })
      }
      // Extend every column's values to cover the paste region.
      const needRows = startRow + nRows
      for (const c of columns) {
        const flags: boolean[] = c.valuesIsLatex ?? []
        while (c.values.length < needRows) c.values.push(c.type === 'number' ? NaN : '')
        while (flags.length < needRows) flags.push(false)
        if (c.valuesIsLatex !== flags) c.valuesIsLatex = flags
      }
      // Write cells (existing columns coerce by their declared type).
      for (let i = 0; i < nRows; i++) {
        const row = grid[i] ?? []
        for (let j = 0; j < nCols; j++) {
          const col = columns[startCol + j]
          if (!col) continue
          // a pasted value overwrites any formula that lived in this cell
          if (col.cellFormulas && Object.prototype.hasOwnProperty.call(col.cellFormulas, startRow + i)) {
            const next = { ...col.cellFormulas }
            delete next[startRow + i]
            col.cellFormulas = Object.keys(next).length ? next : undefined
          }
          const raw = String(row[j] ?? '').trim()
          if (col.type === 'number') {
            // Keep non-numeric text as a string (do NOT coerce to NaN) so pasted
            // labels/categories survive in a numeric column — this matches the
            // behaviour of the manual cell editor (`onCellCommit`), which
            // preserves free-text in any column. Only an empty cell stays NaN.
            if (raw === '') col.values[startRow + i] = NaN
            else {
              const n = Number(raw)
              col.values[startRow + i] = Number.isFinite(n) ? n : raw
            }
          } else {
            col.values[startRow + i] = raw === '' ? '' : row[j]
          }
        }
      }
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  fillCells: (datasetId, cells) => {
    if (cells.length === 0) return
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const columns: Column[] = ds.columns.map((c) => ({
        ...c,
        values: c.values.slice(),
        valuesIsLatex: (c.valuesIsLatex ?? c.values.map(() => false)).slice(),
        cellFormulas: c.cellFormulas ? { ...c.cellFormulas } : undefined,
      }))
      const maxRow = Math.max(0, ...cells.map((c) => c.row))
      for (const c of columns) {
        const flags: boolean[] = c.valuesIsLatex ?? []
        while (c.values.length <= maxRow) c.values.push(c.type === 'number' ? NaN : '')
        while (flags.length <= maxRow) flags.push(false)
        if (c.valuesIsLatex !== flags) c.valuesIsLatex = flags
      }
      for (const { row, col, value, formula } of cells) {
        const c = columns.find((cc) => cc.id === col)
        if (!c || row < 0) continue
        if (formula != null && formula !== '') {
          // Formula write: keep it in cellFormulas; recalcCells (via
          // recalcDerived) will compute values[row] from it afterwards.
          if (!c.cellFormulas) c.cellFormulas = {}
          c.cellFormulas[row] = formula
        } else {
          // Value write: a fill/handle write overwrites any formula there.
          if (c.cellFormulas && Object.prototype.hasOwnProperty.call(c.cellFormulas, row)) {
            delete c.cellFormulas[row]
            if (Object.keys(c.cellFormulas).length === 0) c.cellFormulas = undefined
          }
          const raw = String(value ?? '').trim()
          c.values[row] = c.type === 'number'
            ? raw === '' || Number.isNaN(Number(raw)) ? NaN : Number(raw)
            : (value ?? '')
        }
      }
      return { datasets: { ...s.datasets, [datasetId]: recalcDerived({ ...ds, columns }) } }
    })
  },

  importText: (datasetId, text, opts) => {
    const parsed = parseDelimited(text, opts)
    if (!parsed) return
    // Capture the chosen raw lines (1-based ORIGINAL file line numbers) into
    // the dataset note. Supports one or any non-contiguous set of rows.
    const fileLines = text.replace(/\r\n/g, '\n').split('\n')
    const noteRows = (opts.noteRows ?? []).filter(
      (r) => Number.isInteger(r) && r >= 1 && r <= fileLines.length
    )
    const note = noteRows.length
      ? noteRows
          .slice()
          .sort((a, b) => a - b)
          .map((r) => fileLines[r - 1])
          .join('\n')
      : undefined
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const { title, unit, label, data } = parsed
      const nCols = title.length
      const columns: Column[] = Array.from({ length: nCols }, (_, ci) => {
        const raw = data.map((r) => r[ci] ?? '')
        const allNumeric = raw.every((v) => v.trim() === '' || !Number.isNaN(Number(v)))
        const type: ColumnType = allNumeric ? 'number' : 'text'
        const values = raw.map((v) => coerce(v, type))
        return {
          id: uid('col'),
          name: title[ci]?.trim() || `Col ${ci + 1}`,
          type,
          unit: unit[ci]?.trim() ?? '',
          label: label[ci]?.trim() ?? '',
          values,
          valuesIsLatex: new Array(values.length).fill(false),
        }
      })
      return { datasets: { ...s.datasets, [datasetId]: { ...ds, columns, ...(note !== undefined ? { note } : {}) } } }
    })
  },

  importCSV: (datasetId, text) =>
    get().importText(datasetId, text, {
      delimiter: ',',
      skipRows: 0,
      titleRow: 0,
      unitRow: null,
      labelRow: null,
    }),

  exportCSV: (datasetId) => {
    const ds = get().datasets[datasetId]
    if (!ds) return ''
    const n = get().rowCount(datasetId)
    const esc = (v: number | string) => {
      const s = v === undefined || (typeof v === 'number' && Number.isNaN(v)) ? '' : String(v)
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const head = ds.columns.map((c) => esc(c.name)).join(',')
    const body = Array.from({ length: n }, (_, r) =>
      ds.columns.map((c) => esc(c.values[r] ?? '')).join(',')
    ).join('\n')
    return `${head}\n${body}`
  },

  seedKinetics: (datasetId) => {
    history.push()
    set((s) => {
      const ds = s.datasets[datasetId]
      if (!ds) return {}
      const n = 60
      const t: number[] = []
      const signal: number[] = []
      const err: number[] = []
      for (let i = 0; i < n; i++) {
        const x = Number((i * 0.1).toFixed(2))
        t.push(x)
        signal.push(Number((2.34 * x + 0.87 + (Math.sin(x) * 0.05)).toFixed(3)))
        err.push(Number((0.04 + (i % 7) * 0.005).toFixed(3)))
      }
      const columns: Column[] = [
        { id: uid('col'), name: 'Time', type: 'number', unit: 's', label: '', values: t, valuesIsLatex: new Array(t.length).fill(false) },
        { id: uid('col'), name: 'Signal', type: 'number', unit: 'a.u.', label: '', values: signal, valuesIsLatex: new Array(signal.length).fill(false) },
        { id: uid('col'), name: 'Error', type: 'number', unit: 'a.u.', label: '', values: err, valuesIsLatex: new Array(err.length).fill(false) },
      ]
      return { datasets: { ...s.datasets, [datasetId]: { ...ds, columns } } }
    })
  },

  rowCount: (datasetId) => {
    const ds = get().datasets[datasetId]
    if (!ds || ds.columns.length === 0) return 0
    return Math.max(...ds.columns.map((c) => c.values.length))
  },
}))
