import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState, useCallback, useEffect } from 'react'
import { createPortal } from 'react-dom'
import type { IHeaderParams, ICellRendererParams, ICellEditorParams } from 'ag-grid-community'
import { cellRange } from './cellRange'
import { MixedTex } from './Tex'
import { isLatexText } from '../../lib/latex'
import { useDatasetStore } from '../../store/datasetStore'
import { eventBus } from '../../lib/eventBus'
import { useT } from '../../i18n'
import { FORMULA_FUNCTIONS, type FormulaFunctionInfo } from '../../lib/columnExpr'
import {
  startFormulaPointing,
  stopFormulaPointing,
  isFormulaPointing,
  setFormulaPointingHandle,
} from './formulaPointing'

/** Suffix (on the AG Grid row object) flagging whether a cell renders as LaTeX. */
export const LATEX_FLAG = '::latex'

/**
 * Header for the locked first column. Three static bands — Column Title /
 * Unit / Label — mirroring the data columns' header rows.
 */
export function RowHeader(_props: IHeaderParams) {
  const t = useT()
  return (
    <div className="col-header row-header">
      <div className="col-hdr-band col-hdr-name row-hdr-title">{t('dataviewer.colHdr.title')}</div>
      <div className="col-hdr-band col-hdr-unit row-hdr-unit">{t('dataviewer.colHdr.unit')}</div>
      <div className="col-hdr-band col-hdr-label row-hdr-label">{t('dataviewer.colHdr.label')}</div>
    </div>
  )
}

/** Module-level drag source for row reordering (HTML5 DnD). */
let dragRowIndex: number | null = null

/**
 * Body cell of the locked first column: a selection checkbox + the 1-based row
 * index + a drag grip. The checkbox toggles row selection (for multi-delete);
 * the grip initiates an HTML5 drag that reorders the row on drop (row drag is
 * Enterprise-only in AG Grid, so we hand-roll it here).
 */
export function IndexCellRenderer(props: ICellRendererParams) {
  const rowIndex = (props.node?.rowIndex ?? 0) as number
  const docId = (props.context as { sheetId?: string } | undefined)?.sheetId
  const t = useT()
  const [over, setOver] = useState(false)
  // Mousedown position of the current press on the row strip — used by onClick
  // to tell a clean click (→ select the whole row) from the tail end of a drag.
  const downPos = useRef<{ x: number; y: number } | null>(null)

  /** Displayed column ids, left→right, `__row__` excluded. Computed lazily in
   *  each handler so a mid-session column reorder is always reflected; falls
   *  back to the dataset's own column order when the grid API is unavailable. */
  const dataColumns = (): string[] => {
    const cols = props.api?.getAllDisplayedColumns?.() ?? []
    let order = cols.map((c: any) => c.getColId()).filter((id: string) => id !== '__row__')
    if (order.length === 0 && docId) {
      const ds = useDatasetStore.getState().datasets[docId]
      if (ds) order = ds.columns.map((c) => c.id)
    }
    return order
  }

  return (
    <div
      className={`row-index-cell${over ? ' drag-over' : ''}`}
      onMouseDown={(e) => {
        if (e.button !== 0) return
        // Whole-ROW selection drag (task #1287): pressing the row-number strip
        // OUTSIDE the grip arms a deferred drag anchored at {rowIndex,
        // firstCol} tagged 'rowstrip'. The range is only promoted once the
        // pointer crosses into ANOTHER row-strip cell (onMouseOver below) —
        // exactly like the body/header deferral, so a plain press never paints
        // a box. The grip's own mousedown stops propagation, so the row
        // REORDER drag is unaffected. preventDefault keeps the browser from
        // natively text-selecting the row numbers during the sweep.
        e.preventDefault()
        downPos.current = { x: e.clientX, y: e.clientY }
        const order = dataColumns()
        if (!order.length) return
        cellRange.beginDrag({ row: rowIndex, colId: order[0] }, order, undefined, 'rowstrip')
      }}
      onMouseOver={() => {
        if (cellRange.isEditing()) return
        // Only a drag that ORIGINATED on the row strip selects whole rows here:
        // extend the rectangle across ALL data columns (first..last) down to
        // this row. Body-origin / header-origin drags keep their own semantics
        // (the body's onCellMouseOver handles them).
        if (!cellRange.isDragActive() || cellRange.getDragSrc() !== 'rowstrip') return
        const order = dataColumns()
        if (!order.length) return
        cellRange.extendDragTo(rowIndex, order[order.length - 1])
      }}
      onClick={(e) => {
        // Tail of a drag (press + move + release back on the strip): the drag
        // already produced the row rectangle — do not overwrite it.
        const dp = downPos.current
        downPos.current = null
        if (dp && Math.hypot(e.clientX - dp.x, e.clientY - dp.y) > 4) return
        // Clean click on a row number → select the ENTIRE row (first..last
        // data column), the row-wise mirror of clicking a column header band.
        const order = dataColumns()
        if (!order.length) return
        cellRange.start({ row: rowIndex, colId: order[0] }, order)
        cellRange.extend({ row: rowIndex, colId: order[order.length - 1] })
      }}
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        if (!over) setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const from = dragRowIndex
        dragRowIndex = null
        if (from == null || from === rowIndex || !docId) return
        useDatasetStore.getState().reorderRow(docId, from, rowIndex)
      }}
    >
      <span
        className="row-drag-grip"
        draggable
        title={t('common.dragReorderRow')}
        onMouseDown={(e) => e.stopPropagation()}
        // Mirror the column grip (ColumnHeader): without this the click that
        // follows a grip press BUBBLES to the strip's onClick and selects the
        // whole row — a grip press must only ever start a row REORDER drag.
        onClick={(e) => e.stopPropagation()}
        onDragStart={(e) => {
          dragRowIndex = rowIndex
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', String(rowIndex))
        }}
        onDragEnd={() => {
          dragRowIndex = null
        }}
      >
        ⠿
      </span>
      <span className="row-num">{rowIndex + 1}</span>
    </div>
  )
}

/**
 * Data cell renderer. It reads its value AND its LaTeX flag directly from the
 * dataset store (self-subscribing) rather than from `props.value`.
 *
 * Why: DataViewer sets `valueSetter: () => false` on the column so the custom
 * editor can delegate persistence to the store via `context.onCellCommit`. That
 * means AG Grid's OWN cell value / cache is never updated after an edit, so a
 * renderer that reads `props.value` keeps showing the STALE pre-edit value and
 * AG Grid never refreshes the cell. Reading from the store guarantees the cell
 * always reflects the latest committed edit (plain text or LaTeX) — this is
 * what makes Enter-commit and the T/∑ LaTeX toggle actually show up.
 */
export function TexCell(props: ICellRendererParams) {
  const colId = props.colDef?.field as string | undefined
  const rowIndex = (props.data as { __row?: number } | undefined)?.__row
  const sheetId = (props.context as { sheetId?: string } | undefined)?.sheetId

  const value = useDatasetStore((s) => {
    if (!sheetId || colId == null || rowIndex == null) return undefined
    const col = s.datasets[sheetId]?.columns.find((c) => c.id === colId)
    return col ? col.values[rowIndex] : undefined
  })
  // Auto-detect: a cell is LaTeX when its text contains `$...$` / `$$...$$`
  // delimiters. We OR this with the legacy per-cell `valuesIsLatex` flag kept
  // in the store, so data authored under the old manual toggle still renders
  // correctly (backward compatibility) while new content needs no flag.
  const isLatexLegacy = useDatasetStore((s) => {
    if (!sheetId || colId == null || rowIndex == null) return false
    const col = s.datasets[sheetId]?.columns.find((c) => c.id === colId)
    return col?.valuesIsLatex?.[rowIndex] ?? false
  })
  const decimals = useDatasetStore((s) =>
    sheetId ? (s.datasets[sheetId]?.decimals ?? null) : null
  )

  const empty =
    value === '' ||
    value == null ||
    (typeof value === 'number' && Number.isNaN(value))

  const strVal = String(value ?? '')
  const isLatex = isLatexLegacy || isLatexText(strVal)

  // Display-only rounding: stored values keep full precision, but when the
  // dataset sets `decimals` we render the number rounded to that many places.
  // LaTeX cells and text cells are never rounded.
  const display =
    decimals != null && typeof value === 'number' && Number.isFinite(value)
      ? value.toFixed(decimals)
      : strVal

  if (isLatex && !empty && strVal.trim().length > 0) {
    return (
      <div className="cell-tex">
        <MixedTex text={strVal} />
      </div>
    )
  }
  if (empty) return <div className="cell-text cell-empty" />
  return <div className="cell-text">{display}</div>
}

/**
 * Custom cell editor with an explicit T / ∑ toggle. A single input holds the
 * cell's text; the toggle flips whether it is interpreted as LaTeX.
 *
 * Persistence writes DIRECTLY to the dataset store via `useDatasetStore
 * .getState()` (the dataset id is passed through `cellEditorParams.sheetId`).
 * This deliberately avoids routing through the grid `context.onCellCommit`
 * callback: AG Grid's own Enter handling can swallow / pre-empt that call
 * (its keydown handler may stop propagation before our input's onKeyDown
 * fires, and a stale dev-HMR instance can drop the callback entirely), which
 * left edits silently reverting to the seeded value. Writing straight to the
 * store — the single source of truth — is bulletproof; the `TexCell`
 * renderer then re-renders from the same store.
 */
export const TexCellEditor = forwardRef<unknown, ICellEditorParams>(function TexCellEditor(props, ref) {
  const { value, data, colDef, node } = props as any
  const colId: string = colDef.field
  // Use the stable row index stamped onto the row object (`__row`), NOT
  // `node.rowIndex`, so the store write always lands on the correct row even
  // if AG Grid's internal indexing ever diverges from our data index.
  const rowIndex: number = (data?.__row ?? node?.rowIndex) as number
  // The dataset id is delivered through `cellEditorParams` (set on the column
  // def in DataViewer) and also via the shared grid `context`.
  const docId: string | undefined =
    (props as any).cellEditorParams?.sheetId ?? (props.context as any)?.sheetId
  const storedIsLatex: boolean = Boolean(data?.[colId + LATEX_FLAG])
  // If this cell carries a per-cell formula, open the editor showing the formula
  // source (e.g. `=sum(A1:A5)`) rather than the computed value, so the user edits
  // the formula itself. Plain edits keep showing the stored value.
  const storedFormula: string | undefined = (() => {
    if (!docId) return undefined
    const c = useDatasetStore.getState().datasets[docId]?.columns.find((c) => c.id === colId)
    return c?.cellFormulas?.[rowIndex]
  })()
  // AG Grid 32.3 passes the key that STARTED the edit via `eventKey` (the old
  // `charPress` field was removed in this version). For a single printable key
  // (e.g. "1") eventKey === "1"; for click / F2 / Enter it is null / "F2" /
  // "Enter". Seeding the editor with eventKey is what makes typing "100" land
  // as "100" instead of "00" — the initiating keystroke is captured here rather
  // than being swallowed by the grid's edit-start handling.
  const eventKey = (props as any).eventKey as string | undefined
  const startChar = eventKey && eventKey.length === 1 ? eventKey : null
  const toStr = (v: unknown) =>
    v == null ? '' : typeof v === 'number' && Number.isNaN(v) ? '' : String(v)
  const [plain, setPlain] = useState<string>(() => startChar ?? (storedFormula ?? toStr(value)))
  const inputRef = useRef<HTMLInputElement>(null)
  // `committed` guards against a DOUBLE write when both Enter AND blur fire for
  // the same real edit. NOTE: it must NOT be set by an unmount/cleanup handler,
  // because React 18 StrictMode double-invokes mount effects — a cleanup that
  // calls commit() would fire on the fake unmount, set committed=true, and then
  // the user's real Enter/blur commit would be wrongly skipped (this was the
  // "Enter does nothing" bug). So commit() is only ever called from explicit
  // user events below, never from a cleanup.
  const committed = useRef(false)
  const cancelled = useRef(false)
  const plainRef = useRef(plain)
  plainRef.current = plain

  // ── Excel-style function autocomplete + cell-range "pointing" ──────────────
  const [acOpen, setAcOpen] = useState(false)
  const [acItems, setAcItems] = useState<FormulaFunctionInfo[]>([])
  const [acIndex, setAcIndex] = useState(0)
  const [acPos, setAcPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 })

  // Register this editor's imperative handle so the DataViewer's capture-phase
  // pointing handlers can insert a picked range (e.g. `A1:B5`) at the caret.
  const insertRange = useCallback((a1: string) => {
    const el = inputRef.current
    const cur = plainRef.current
    const start = el?.selectionStart ?? cur.length
    const end = el?.selectionEnd ?? cur.length
    let next = cur.slice(0, start) + a1 + cur.slice(end)
    let caret = start + a1.length
    // Pointing mode always builds a formula. If the selection started at the very
    // beginning (e.g. the user pressed ⌘/Ctrl-A to select-all, then clicked a
    // cell), the leading '=' gets replaced too, turning "=A1" into just "A1".
    // Excel keeps the formula valid by re-prepending '=' — so do we. Excel also
    // keeps pointing mode on after select-all; we already do (pointing is governed
    // by `plain.startsWith('=')` and the mount effect), only the '=' itself was lost.
    if (start === 0 && cur.startsWith('=') && !next.startsWith('=')) {
      next = '=' + next
      caret += 1
    }
    setPlain(next)
    requestAnimationFrame(() => {
      const e2 = inputRef.current
      if (!e2) return
      e2.focus()
      e2.setSelectionRange(caret, caret)
    })
  }, [])
  const refocus = useCallback(() => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    const pos = el.value.length
    el.setSelectionRange(pos, pos)
  }, [])
  useEffect(() => {
    setFormulaPointingHandle({ insertRange, refocus })
    // Reconcile pointing mode to the current cell on mount: Excel enters
    // pointing automatically when editing a formula (`=…`) and never otherwise.
    // We must force it OFF here too, so a stale `active` flag left by a previous
    // formula edit can't leak into a plain-text / number cell (otherwise clicking
    // cells in a non-formula edit would wrongly insert references).
    if (plainRef.current.startsWith('=')) startFormulaPointing()
    else stopFormulaPointing()
    // On unmount, drop the handle AND cancel any dangling pointing mode so a
    // torn-down editor can't leave `active` stuck on (which would swallow the
    // next grid click into a phantom range selection).
    return () => {
      setFormulaPointingHandle(null)
      if (isFormulaPointing()) stopFormulaPointing()
    }
  }, [insertRange, refocus])

  // Recompute the function-suggestion list from the text up to the caret. Only
  // active when the cell is a formula (`=…`). We match the in-progress identifier
  // (letters immediately before the caret) against known function names.
  const updateAC = useCallback((text: string) => {
    const el = inputRef.current
    if (!text.startsWith('=')) {
      setAcOpen(false)
      return
    }
    const pos = el?.selectionStart ?? text.length
    const before = text.slice(0, pos)
    const m = /([A-Za-z_][A-Za-z0-9_]*)$/.exec(before)
    if (!m) {
      setAcOpen(false)
      return
    }
    const id = m[1].toLowerCase()
    const matches = FORMULA_FUNCTIONS.filter((f) => f.name.toLowerCase().startsWith(id))
    if (matches.length === 0) {
      setAcOpen(false)
      return
    }
    const rect = el?.getBoundingClientRect()
    if (rect) setAcPos({ left: rect.left, top: rect.bottom + 2 })
    setAcItems(matches)
    setAcIndex(0)
    setAcOpen(true)
  }, [])

  const acceptAC = useCallback(
    (info: FormulaFunctionInfo) => {
      const el = inputRef.current
      const cur = plainRef.current
      const pos = el?.selectionStart ?? cur.length
      const before = cur.slice(0, pos)
      const after = cur.slice(pos)
      const m = /([A-Za-z_][A-Za-z0-9_]*)$/.exec(before)
      const idStart = m ? pos - m[1].length : pos
      const insert = `${info.name}(`
      const next = cur.slice(0, idStart) + insert + after
      setPlain(next)
      setAcOpen(false)
      requestAnimationFrame(() => {
        const e2 = inputRef.current
        if (!e2) return
        e2.focus()
        const p = idStart + insert.length
        e2.setSelectionRange(p, p)
      })
    },
    [],
  )

  // Focus synchronously (useLayoutEffect, not useEffect) so the first keystroke
  // always lands inside the input. When editing was opened by a printable key we
  // drop the cursor at the END (so follow-up typing appends); otherwise we
  // select-all so the user can type to replace existing content.
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    if (startChar) {
      const len = el.value.length
      el.setSelectionRange(len, len)
    } else {
      el.select()
    }
  }, [])

  /**
   * Move editing focus to the adjacent cell. Enter moves DOWN and, at the
   * bottom of a column, wraps to the FIRST row of the NEXT column; Tab moves
   * RIGHT and, at the last column, wraps to the FIRST column of the NEXT row.
   * Shift reverses direction. Derived (non-editable) columns are skipped by
   * filtering on `colDef.editable`.
   */
  const navigate = (dir: 'down' | 'up' | 'right' | 'left') => {
    const api = props.api as any
    const cols: any[] = (api.getColumns?.() ?? []).filter((c: any) => c.getColDef().editable)
    if (cols.length === 0) return
    const rowCount = api.getDisplayedRowCount?.() ?? 0
    if (rowCount === 0) return
    const curColId = (props.column?.getColId?.() as string | undefined) ?? colDef.field
    let colIdx = cols.findIndex((c: any) => c.getColId() === curColId)
    if (colIdx < 0) colIdx = 0
    let row = (props.node?.rowIndex ?? 0) as number
    if (dir === 'down') {
      row += 1
      if (row >= rowCount) {
        row = 0
        colIdx += 1
      }
    } else if (dir === 'up') {
      row -= 1
      if (row < 0) {
        row = rowCount - 1
        colIdx -= 1
      }
    } else if (dir === 'right') {
      colIdx += 1
      if (colIdx >= cols.length) {
        colIdx = 0
        row += 1
      }
    } else {
      colIdx -= 1
      if (colIdx < 0) {
        colIdx = cols.length - 1
        row -= 1
      }
    }
    if (colIdx < 0) colIdx = cols.length - 1
    if (colIdx >= cols.length) colIdx = 0
    if (row < 0) row = 0
    if (row >= rowCount) row = rowCount - 1
    const targetCol = cols[colIdx]
    if (!targetCol) return
    const targetColId = targetCol.getColId()
    // Suppress AG Grid's own post-edit navigation: we are driving the move
    // ourselves via startEditingCell below, so we must stop AG Grid from ALSO
    // navigating (which would just select the next cell instead of editing it).
    api.stopEditing(true)
    window.setTimeout(() => {
      try {
        api.startEditingCell?.({ rowIndex: row, colKey: targetColId })
      } catch {
        /* ignore */
      }
    }, 0)
  }

  const commit = () => {
    if (committed.current || cancelled.current) return
    committed.current = true
    const text = plainRef.current
    // Auto-detect LaTeX from the typed text: any `$...$` / `$$...$$` makes it
    // LaTeX. OR with the legacy per-cell flag so data authored under the old
    // manual toggle stays correct (the flag is preserved in the store).
    const latex = storedIsLatex || isLatexText(text)
    if (!docId) return
    const store = useDatasetStore.getState()
    const col = store.datasets[docId]?.columns.find((c) => c.id === colId)
    const trimmed = text.trim()
    if (trimmed.startsWith('=')) {
      // Per-cell formula: store the source and recompute the sheet. The computed
      // result is written back into `values` by the store, so the renderer shows
      // the value while the formula itself stays in `cellFormulas`.
      store.setCellFormula(docId, colId, rowIndex, trimmed)
    } else {
      // Plain value — this also clears any formula previously on this cell.
      let val: number | string = trimmed
      if (trimmed === '') val = NaN
      else if (col?.type === 'number') {
        const n = Number(trimmed)
        val = Number.isFinite(n) ? n : trimmed
      }
      store.setCell(docId, colId, rowIndex, val)
      store.setCellLatex(docId, colId, rowIndex, latex)
    }
    eventBus.emit('data:updated', { sheetId: docId, colIds: [colId] })
    // Force the grid to re-render THIS cell. We bypass AG Grid's own value
    // pipeline (valueSetter returns false), so AG Grid believes the cell value
    // is unchanged and would otherwise skip refreshing the renderer — leaving
    // the new store value invisible until some unrelated refresh. force:true
    // guarantees the TexCell (which reads from the store) repaints.
    try {
      ;(props.api as any)?.refreshCells?.({ rowNodes: [node], columns: [colId], force: true })
    } catch {
      /* ignore */
    }
  }

  // Expose getValue() so AG Grid's own stop-editing path (e.g. its internal
  // Enter handler that may run instead of ours) still retrieves a value. Also
  // expose focusIn(): AG Grid calls this after the editor is attached to move
  // focus into the editor. By focusing OUR <input> here (and applying the same
  // cursor/select rule as on mount) we guarantee the keystrokes land in the
  // input rather than being swallowed by the grid's cell wrapper — this is what
  // keeps the first typed character from getting lost on a single-click edit.
  useImperativeHandle(ref, () => ({
    // Return the DISPLAYED (computed) value, not the in-progress formula text.
    // This keeps AG Grid's stop-editing handler from treating the formula source
    // as a new cell value (the editor already persisted it via setCellFormula).
    getValue: () => toStr(value),
    focusIn: () => {
      const el = inputRef.current
      if (!el) return
      el.focus()
      if (startChar) {
        const len = el.value.length
        el.setSelectionRange(len, len)
      } else {
        el.select()
      }
    },
  }), [])

  return (
    <div className="tex-cell-editor">
      <input
        ref={inputRef}
        className="tex-cell-input"
        value={plain}
        onChange={(e) => {
          const v = e.target.value
          setPlain(v)
          updateAC(v)
          // Auto-enter/exit pointing with the formula flag: `=` means "clicking
          // cells inserts references", anything else is plain text editing.
          if (v.startsWith('=')) startFormulaPointing()
          else stopFormulaPointing()
        }}
        onKeyUp={(e) => {
          // Recompute suggestions when the caret moves without changing text
          // (arrow / Home / End), so the dropdown tracks the active token.
          if (
            e.key === 'ArrowLeft' ||
            e.key === 'ArrowRight' ||
            e.key === 'Home' ||
            e.key === 'End'
          ) {
            updateAC(plainRef.current)
          }
        }}
        onBlur={() => {
          // While in "pointing" mode the caret stays in this input (the 🎯 button
          // and grid mousedowns are prevented from stealing focus), so a stray
          // blur must NOT commit a half-typed formula or stop the editor.
          if (isFormulaPointing()) return
          commit()
          ;(props.api as any)?.stopEditing?.(false)
        }}
        // Capture phase (not bubble): AG Grid installs its own keydown listener
        // on the grid root, which is an ANCESTOR of this input. In the bubble
        // phase that listener fires BEFORE our React onKeyDown (attached at the
        // React root, also an ancestor) — so AG Grid would consume Enter/Tab,
        // just move the selection, and our handler would never run. Using the
        // capture phase puts OUR handler first; we stopPropagation so AG Grid's
        // listener never sees the key. Normal typing keys are left untouched
        // (we only act on Enter/Tab/Escape), so they still reach the input.
        onKeyDownCapture={(e) => {
          // While an IME composition is active (e.g. a Chinese / Japanese input
          // method is showing candidate words), keystrokes — Enter / Tab
          // especially — are meant to CONFIRM the candidate, NOT commit the cell
          // and move to the next row. Stop the event from bubbling to AG Grid's
          // own keydown handler (which would otherwise treat Enter as "stop
          // editing" and close the editor), but do NOT preventDefault — the
          // browser / IME still needs the key to finalize the candidate and insert
          // the text. `isComposing` is the spec flag; `keyCode === 229` is the
          // legacy fallback some IMEs emit during composition.
          if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) {
            e.stopPropagation()
            return
          }
          // Function-autocomplete navigation takes priority while the dropdown is
          // open: Arrow keys move selection, Enter/Tab accept the highlighted
          // function, Escape closes the list — none of these should reach AG Grid
          // or move the text caret.
          if (acOpen) {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              e.stopPropagation()
              setAcIndex((i) => Math.min(i + 1, acItems.length - 1))
              return
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault()
              e.stopPropagation()
              setAcIndex((i) => Math.max(i - 1, 0))
              return
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault()
              e.stopPropagation()
              const info = acItems[acIndex] ?? acItems[0]
              if (info) acceptAC(info)
              return
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              setAcOpen(false)
              return
            }
          }
          if (e.key === 'Enter') {
            // Own Enter: commit, then move down (wrapping to next column's
            // first row). Shift+Enter moves up.
            e.preventDefault()
            e.stopPropagation()
            stopFormulaPointing()
            commit()
            navigate(e.shiftKey ? 'up' : 'down')
          } else if (e.key === 'Tab') {
            // Own Tab: commit, then move right (wrapping to next row).
            // Shift+Tab moves left.
            e.preventDefault()
            e.stopPropagation()
            stopFormulaPointing()
            commit()
            navigate(e.shiftKey ? 'left' : 'right')
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            cancelled.current = true
            stopFormulaPointing()
            const api = props.api as any
            // Cancel the edit. We must NOT let AG Grid's native ESC handling
            // run (its listener is on an ancestor of this input and would steal
            // the key), so we stop the edit ourselves. The catch: calling
            // stopEditing() directly — without AG Grid's own ESC bookkeeping —
            // can leave focus leaking out of the grid ("fly away" from the
            // table) once the editor unmounts. Pinning the focused cell back
            // onto the SAME row/column guarantees the grid keeps the cursor
            // and focus, so ESC exits edit mode but stays in the same table.
            try {
              api?.stopEditing?.(true)
            } catch {
              /* ignore */
            }
            try {
              api?.setFocusedCell?.(rowIndex, colId, undefined)
            } catch {
              /* ignore */
            }
          } else if (
            // While editing, Arrow/Home/End must move the TEXT CARET inside the
            // input — not navigate AG Grid to an adjacent cell. The keydown
            // bubbles to AG Grid's grid-root listener (on an ancestor of this
            // input) which would otherwise treat it as cell navigation. We only
            // stopPropagation; the default is left intact so the caret still
            // moves. (This is the same capture-phase interception used for
            // Enter/Tab/Escape above, which already proved it beats AG Grid.)
            e.key === 'ArrowUp' ||
            e.key === 'ArrowDown' ||
            e.key === 'ArrowLeft' ||
            e.key === 'ArrowRight' ||
            e.key === 'Home' ||
            e.key === 'End'
          ) {
            e.stopPropagation()
          }
        }}
      />
      {acOpen &&
        createPortal(
          <div
            className="formula-autocomplete"
            style={{ left: acPos.left, top: acPos.top, minWidth: 240 }}
          >
            {acItems.map((f, i) => (
              <div
                key={f.name}
                className={`ac-item${i === acIndex ? ' selected' : ''}`}
                // Keep focus in the editor input while picking a function.
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setAcIndex(i)}
                onClick={() => acceptAC(f)}
              >
                <span className="ac-name">{f.name}({f.args})</span>
                <span className="ac-desc">{f.desc}</span>
              </div>
            ))}
          </div>,
          document.body,
        )}
    </div>
  )
})
