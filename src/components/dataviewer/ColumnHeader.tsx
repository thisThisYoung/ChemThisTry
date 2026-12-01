import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { IHeaderParams } from 'ag-grid-community'
import { MixedTex } from './Tex'
import { isLatexText } from '../../lib/latex'
import { useT } from '../../i18n'
import { useDatasetStore } from '../../store/datasetStore'
import { cellRange, HEADER_ROW, BAND_ORDER, type HeaderBand, focusBand } from './cellRange'

/** Module-level drag source for column reordering (HTML5 DnD). AG Grid
 *  Community has no per-column drag-to-reorder in our setup (suppressMovable is
 *  on so the header bands can drive the box-selection drag), so we hand-roll a
 *  grip on the Title band that mirrors the row-index grip. */
let dragColId: string | null = null

export interface ColumnHeaderParams extends IHeaderParams {
  colId: string
  /** Dataset id — needed by the right-click menu to insert/delete this column. */
  sheetId?: string
  initialName: string
  initialUnit: string
  initialLabel: string
  /** True when this column is a derived (formula) column → shows a Σ badge. */
  isDerived?: boolean
  onChange: (
    colId: string,
    patch: {
      name?: string
      unit?: string
      label?: string
    }
  ) => void
  /** Route a header-cell right-click to the DataViewer's shared context menu
   *  (the SAME menu the data cells use) so copy / cut / paste / delete behave
   *  identically for header and body. */
  onHeaderContextMenu?: (colId: string, band: HeaderBand, x: number, y: number) => void
}

type Field = HeaderBand

interface FieldState {
  text: string
}

/**
 * Spreadsheet-style three-row column header. Each band is the SAME height as a data
 * row (the grid's rowHeight). A hairline divider sits between the Unit (U) and
 * Label (L) bands.
 *
 * LaTeX model — auto-detect by delimiter:
 *   - `text` holds the raw content. Anything wrapped in `$...$` / `$$...$$`
 *     is typeset as LaTeX (KaTeX); the rest is plain text, so a single field
 *     can mix both (e.g. `浓度 ($\mu$M)`). No manual T / ∑ toggle is needed —
 *     `isLatexText(text)` decides whether any math is present; `MixedTex`
 *     renders the split result.
 *
 * Display is driven by LOCAL state that updates immediately on edit/commit, so
 * the header never depends on AG Grid re-passing props (which it does not do
 * reliably for custom headers).
 */
export default function ColumnHeader(props: ColumnHeaderParams) {
  const t = useT()
  const {
    colId,
    sheetId,
    initialName,
    initialUnit,
    initialLabel,
    isDerived,
    onChange,
    onHeaderContextMenu,
  } = props

  // Whether THIS column is numeric. Numeric data cells are right-aligned by
  // AG Grid's numericColumn type, so we right-align this header band to match
  // (per-column, so text columns stay left — see .col-hdr-band-numeric in CSS).
  const isNumeric = useDatasetStore(
    (s) =>
      !!sheetId &&
      s.datasets[sheetId]?.columns.find((c) => c.id === colId)?.type === 'number',
  )

  const [fields, setFields] = useState<Record<Field, FieldState>>({
    name: { text: initialName },
    unit: { text: initialUnit },
    label: { text: initialLabel },
  })
  const [editing, setEditing] = useState<Field | null>(null)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  // How the current edit session was opened: 'select' = opened by click /
  // second-click / Enter (mirrors Excel "edit existing cell" → highlight whole
  // value so the first keystroke replaces it); 'append' = opened by type-to-edit
  // (band already focused + a printable char) → the first char is injected as
  // the draft and the caret must sit at the END so subsequent chars APPEND
  // rather than replace the first (otherwise the first char is selected and
  // then clobbered — "swallowed" — by the next keystroke). Mirrors the exact
  // logic already used in TexCellEditor (startChar → caret-end, else select()).
  const editEntryRef = useRef<'select' | 'append'>('select')
  // Tracks where a band press started so we can tell a plain click (→ edit,
  // task #809) apart from a drag (→ text box-selection, task #835). A drag must
  // NOT enter edit mode, otherwise the native selection is destroyed.
  const downPos = useRef<{ x: number; y: number } | null>(null)
  // Where a press on the whole-COLUMN pick strip (task #1316) started, so its
  // onClick can tell a clean click (→ select the entire column) apart from the
  // tail of a strip drag (the drag already produced the rectangle — don't
  // overwrite it). Mirrors `downPos` in the row-strip (GridCells).
  const stripDown = useRef<{ x: number; y: number } | null>(null)
  // Displayed column order (grid order preferred, dataset order as fallback).
  // Shared by the band handlers and the pick-strip handlers below.
  const dataColumns = (): string[] => {
    const cols = props.api?.getAllDisplayedColumns?.() ?? []
    let order = cols.map((c: any) => c.getColId()).filter((id: string) => id !== '__row__')
    if (order.length === 0 && sheetId) {
      const ds = useDatasetStore.getState().datasets[sheetId]
      if (ds) order = ds.columns.map((c) => c.id)
    }
    return order
  }
  // Re-render this header whenever the box-selection store changes (drag move /
  // clear). The store does NOT re-render the whole DataViewer; only the
  // individual ColumnHeader components subscribed here repaint, and they
  // recompute their own `.col-hdr-range` highlight via cellRange.inRange — the
  // SAME highlight the data cells use, so header and body stay visually
  // consistent.
  const headerSelVersion = useSyncExternalStore(cellRange.subscribe, () => cellRange.version)
  void headerSelVersion

  // Read THIS column's own meta straight from the store. AG Grid does NOT
  // reliably re-pass updated `headerComponentParams` to a *reused* header
  // component instance when another column is added or a sibling is edited, so
  // the local `fields` state would otherwise keep showing stale text for any
  // pre-existing column after a paste / import / undo (most visibly: the FIRST
  // data column, which is the only column that already existed before a wide
  // paste creates the rest). Subscribing directly makes every header band
  // re-sync the moment its column meta changes — for both freshly-mounted and
  // reused header instances.
  const colMeta = useDatasetStore((s) =>
    sheetId ? s.datasets[sheetId]?.columns.find((c) => c.id === colId) : undefined,
  )

  // Re-sync from the store on external changes (paste, import, undo) — but never
  // while the user is mid-edit (that would clobber their draft).
  useEffect(() => {
    if (editing || !colMeta) return
    setFields({
      name: { text: colMeta.name ?? '' },
      unit: { text: colMeta.unit ?? '' },
      label: { text: colMeta.label ?? '' },
    })
  }, [colMeta?.name, colMeta?.unit, colMeta?.label, editing])

  useEffect(() => {
    if (editing && inputRef.current) {
      const el = inputRef.current
      el.focus()
      if (editEntryRef.current === 'append') {
        // Type-to-edit: the first char was injected as the draft. Put the caret
        // at the end (no selection) so the next keystroke APPENDS instead of
        // replacing the injected first char — fixes the "first input gets
        // selected then swallowed" bug.
        const len = el.value.length
        el.setSelectionRange(len, len)
      } else {
        // Click / second-click / Enter: highlight the whole value so a single
        // keystroke replaces it (Excel edit-existing-cell behaviour).
        el.select()
      }
    }
  }, [editing])

  // When the user switches back to the app mid-edit (the window regains focus
  // after an Alt-Tab), the OS does not auto-restore focus to our input. Refocus
  // it so the edit "continues" exactly where it was left — paired with the
  // window-blur guard above, editing is never lost on an app switch.
  useEffect(() => {
    if (!editing) return
    const onWinFocus = () => {
      const el = inputRef.current
      if (el && document.activeElement !== el) el.focus()
    }
    window.addEventListener('focus', onWinFocus)
    return () => window.removeEventListener('focus', onWinFocus)
  }, [editing])

  const start = (field: Field) => {
    editEntryRef.current = 'select'
    setEditing(field)
    setDraft(fields[field].text)
  }

  const commit = () => {
    if (editing === null) return
    const field = editing
    const nextText = draft
    // Immediate local update → the formula/text shows instantly.
    setFields((f) => ({ ...f, [field]: { text: nextText } }))
    onChange(colId, { [field]: nextText })
    setEditing(null)
  }

  const band = (
    field: Field,
    placeholder: string,
    cls: string
  ) => {
    const { text } = fields[field]
    // Auto-detect: any `$...$` / `$$...$$` segment makes the field render via
    // KaTeX (MixedTex splits math from plain text). No manual toggle needed.
    const showTex = isLatexText(text) && text.trim().length > 0
    return (
      <div
        data-band={field}
        data-band-field={field}
        data-band-col={colId}
        className={`col-hdr-band ${cls}${cellRange.inRange(HEADER_ROW[field], colId) ? ' col-hdr-range' : ''}${(field === 'name' && cellRange.inColRange(colId)) ? ' col-hdr-sel' : ''}${isNumeric ? ' col-hdr-band-numeric' : ''}${dragColId && dragColId !== colId ? ' col-hdr-drop-target' : ''}`}
        tabIndex={0}
        onDragOver={(e) => {
          // Accept a column drag (hand-rolled grip) and show the move cursor.
          if (!dragColId || dragColId === colId) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
        }}
        onDrop={(e) => {
          // Reorder the dragged column to this column's position (insert
          // before it). Only fires for our hand-rolled column grip.
          if (!dragColId || dragColId === colId || !sheetId) return
          e.preventDefault()
          const ds = useDatasetStore.getState().datasets[sheetId]
          if (!ds) return
          const ids = ds.columns.map((c) => c.id).filter((id) => id !== dragColId)
          const at = ids.indexOf(colId)
          if (at < 0) ids.push(dragColId)
          else ids.splice(at, 0, dragColId)
          useDatasetStore.getState().reorderColumns(sheetId, ids)
          dragColId = null
        }}
        onKeyDown={(e) => {
          // Keyboard parity with data cells (task #842): when the band is NOT
          // being edited, Enter selects it (first press) or — if it is already
          // the single selected cell — opens the editor. Esc while selected is a
          // no-op (the selection is kept). While editing, the input's capture
          // handler owns Enter/Esc, so those keys never reach this branch.
          if (editing === field) return
          // Type-to-edit (parity with data cells): a printable character (no
          // Ctrl/Meta/Alt) on a focused, non-editing band opens the editor with
          // that character as the draft — mirroring AG Grid's "focused cell +
          // type → edit (replacing)" behavior. Modifier combos (e.g. Ctrl+C
          // copy, Ctrl+V paste) must NOT start an edit, so they fall through.
          if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault()
            e.stopPropagation()
            editEntryRef.current = 'append'
            setEditing(field)
            setDraft(e.key)
            return
          }
          if (e.key === 'Enter') {
            e.preventDefault()
            const hr = HEADER_ROW[field]
            if (cellRange.isSingleCell(hr, colId)) {
              start(field)
            } else {
              const cols = props.api?.getAllDisplayedColumns?.() ?? []
              let order = cols
                .map((c: any) => c.getColId())
                .filter((id: string) => id !== '__row__')
              if (order.length === 0 && sheetId) {
                const ds = useDatasetStore.getState().datasets[sheetId]
                if (ds) order = ds.columns.map((c) => c.id)
              }
              cellRange.start({ row: hr, colId }, order)
            }
          } else if (e.key === 'Tab') {
            // Own Tab: select the SAME band of the adjacent column (right →
            // next column, Shift+Tab → previous), not the whole three-band
            // block. preventDefault + stopPropagation stop the browser's
            // native tab-order jump AND AG Grid's header keyboard navigation.
            e.preventDefault()
            e.stopPropagation()
            const cols = props.api?.getAllDisplayedColumns?.() ?? []
            let order = cols
              .map((c: any) => c.getColId())
              .filter((id: string) => id !== '__row__')
            if (order.length === 0 && sheetId) {
              const ds = useDatasetStore.getState().datasets[sheetId]
              if (ds) order = ds.columns.map((c) => c.id)
            }
            const i = order.indexOf(colId)
            if (i < 0) return
            const n = order.length
            const j = e.shiftKey ? (i - 1 + n) % n : (i + 1) % n
            const nextId = order[j]
            const hr = HEADER_ROW[field]
            cellRange.start({ row: hr, colId: nextId }, order)
            // Move DOM focus onto the target band so consecutive Tabs keep
            // working without the browser's native tab-order interference.
            const el = document.querySelector(
              `[data-band-field="${field}"][data-band-col="${CSS.escape(nextId)}"]`,
            ) as HTMLElement | null
            focusBand(el)
          } else if (
            e.key === 'ArrowUp' ||
            e.key === 'ArrowDown' ||
            e.key === 'ArrowLeft' ||
            e.key === 'ArrowRight'
          ) {
            // Header-band 2D navigation (task #884), mirroring the data cells:
            //  - ArrowUp/Down step band-by-band (name <-> unit <-> label);
            //    ArrowDown from the bottom LABEL band enters body row 0.
            //  - ArrowLeft/Right move to the SAME band of the adjacent column.
            // preventDefault + stopPropagation intercept AG Grid's native
            // header keyboard navigation (which would otherwise jump the whole
            // 3-band block or skip straight to the body), keeping the move
            // band-by-band and column-by-column.
            e.preventDefault()
            e.stopPropagation()
            const cols = props.api?.getAllDisplayedColumns?.() ?? []
            let order = cols
              .map((c: any) => c.getColId())
              .filter((id: string) => id !== '__row__')
            if (order.length === 0 && sheetId) {
              const ds = useDatasetStore.getState().datasets[sheetId]
              if (ds) order = ds.columns.map((c) => c.id)
            }
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              // Same band, adjacent column (mirrors the Tab branch above).
              const i = order.indexOf(colId)
              if (i < 0) return
              const n = order.length
              const j = e.key === 'ArrowLeft' ? (i - 1 + n) % n : (i + 1) % n
              const nextId = order[j]
              const hr = HEADER_ROW[field]
              cellRange.start({ row: hr, colId: nextId }, order)
              const el = document.querySelector(
                `[data-band-field="${field}"][data-band-col="${CSS.escape(nextId)}"]`,
              ) as HTMLElement | null
              focusBand(el)
              return
            }
            const bandIdx = BAND_ORDER.indexOf(field)
            if (e.key === 'ArrowUp') {
              // Step up one band (label -> unit -> name); top band stays put.
              const nextField = bandIdx > 0 ? BAND_ORDER[bandIdx - 1] : null
              if (!nextField) return
              const hr = HEADER_ROW[nextField]
              cellRange.start({ row: hr, colId }, order)
              const el = document.querySelector(
                `[data-band-field="${nextField}"][data-band-col="${CSS.escape(colId)}"]`,
              ) as HTMLElement | null
              focusBand(el)
            } else {
              // ArrowDown: step down one band, or enter body row 0 at the
              // bottom LABEL band (closing the loop with task #883).
              const nextField = BAND_ORDER[bandIdx + 1]
              if (nextField) {
                const hr = HEADER_ROW[nextField]
                cellRange.start({ row: hr, colId }, order)
                const el = document.querySelector(
                  `[data-band-field="${nextField}"][data-band-col="${CSS.escape(colId)}"]`,
                ) as HTMLElement | null
                focusBand(el)
              } else {
                props.api?.setFocusedCell(0, colId)
                cellRange.start({ row: 0, colId }, order)
              }
            }
          }
        }}
        onMouseDown={(e) => {
          // Record the press origin only for the left button. (The edit row's
          // input / toggle elements have their own handlers and stopPropagation
          // so they never start a band edit.)
          if (e.button !== 0) return
          downPos.current = { x: e.clientX, y: e.clientY }
          // Begin a potential header-CELL box selection. The range is NOT
          // created until the pointer crosses into a DIFFERENT band / column
          // (handled in onMouseOver below) — so a drag that stays inside one
          // band remains a native text selection, and a clean click becomes an
          // edit (#809). This reuses the SAME deferred-anchor mechanism as the
          // body cells: `cellRange.beginHeaderDrag` records the pending anchor
          // in the unified drag state shared across all ColumnHeader instances,
          // so a drag that starts on column A is correctly detected as continued
          // on column B. The anchor uses the band's NEGATIVE row number
          // (HEADER_ROW) so it lives in the very same rectangle as the body
          // cells — letting a header drag be extended DOWN into the data rows.
          const cols = props.api?.getAllDisplayedColumns?.() ?? []
          let order = cols
            .map((c: any) => c.getColId())
            .filter((id: string) => id !== '__row__')
          if (order.length === 0 && sheetId) {
            const ds = useDatasetStore.getState().datasets[sheetId]
            if (ds) order = ds.columns.map((c) => c.id)
          }
          cellRange.beginHeaderDrag({ row: HEADER_ROW[field], colId }, order, e.clientY)
        }}
        onMouseOver={(e) => {
          // While a cell editor is open, never extend a box selection (a header
          // hover during edit must not paint a range).
          if (cellRange.isEditing()) return
          // Promote to / extend a box selection that crosses between the header
          // bands and the data rows. `extendDragTo` is the SAME method the body
          // cells call, so a drag begun in EITHER region extends in the other.
          // The flag is module-level and shared across all ColumnHeader
          // instances, so a drag that starts on column A is correctly detected
          // as continued on column B.
          if (!cellRange.isDragActive()) return
          const pending = cellRange.getDragPending()
          const cursorBandRow = HEADER_ROW[field]
          // ── Whole-COLUMN selection from the pick strip (task #1316) ────────
          // A drag that ORIGINATED on the thin strip ABOVE the Title band
          // (tagged 'colpick') selects ENTIRE columns: sweeping horizontally
          // across the strip picks the full columns (all three bands + every
          // body row). The same deferral rules as the band drag apply before
          // promotion: still on the anchor strip cell → plain hover; a few
          // pixels of vertical drift (<12px wobble) → no promotion either. Any
          // other cross-cell move promotes to the full column rectangle
          // {name..lastBodyRow, anchorCol..thisCol}.
          if (cellRange.getDragSrc() === 'colpick') {
            if (!cellRange.isDragStarted() && pending) {
              if (pending.row === cursorBandRow && pending.colId === colId) return
              if (
                pending.colId === colId &&
                cursorBandRow !== pending.row &&
                Math.abs(e.clientY - (cellRange.getDragPressY() ?? e.clientY)) < 12
              ) {
                return
              }
            }
            const dispCount = props.api?.getDisplayedRowCount?.() ?? 0
            const lastRow = dispCount > 0 ? dispCount - 1 : 0
            const beforeCol = cellRange.isDragStarted()
            cellRange.extendDragTo(lastRow, colId)
            if (cellRange.isDragStarted() && !beforeCol) {
              // First promotion of a header box drag: kill any native text
              // selection the browser already started and suppress further
              // native selection (see .ctt-header-box-selecting in index.css).
              document.body.classList.add('ctt-header-box-selecting')
              window.getSelection()?.removeAllRanges()
            }
            return
          }
          // ── Band-rectangle extension (body-origin drag, unchanged) ────────
          const pressBandRow = pending?.row ?? cursorBandRow
          let curRow = cursorBandRow
          // Wobble guard — only while the drag is NOT yet promoted AND its
          // anchor is a header band. A deliberate multi-band vertical drag
          // (|Δy| > 12px) still extends the rectangle to all three bands; a few
          // pixels of vertical drift (e.g. dragging horizontally across the
          // Title row briefly grazing the first column's Unit/Label) sticks to
          // the pressed band. Mirrors the original header-only behaviour.
          if (!cellRange.isDragStarted() && pending && pending.row < 0 && cursorBandRow !== pressBandRow) {
            const pressY = cellRange.getDragPressY()
            if (pressY != null && Math.abs(e.clientY - pressY) < 12) {
              curRow = pressBandRow
            }
          }
          const before = cellRange.isDragStarted()
          cellRange.extendDragTo(curRow, colId)
          if (cellRange.isDragStarted() && !before) {
            // This is now a real cross-cell box drag: kill any native text
            // selection the browser already started (so the user sees the CELL
            // highlight, not selected text) and suppress further native
            // selection via the body class (see .ctt-header-box-selecting in
            // index.css).
            document.body.classList.add('ctt-header-box-selecting')
            window.getSelection()?.removeAllRanges()
          }
        }}
        onClick={(e) => {
          // stopPropagation keeps AG Grid from treating the header click as a
          // sort.
          e.stopPropagation()
          if (editing === field) return
          const dp = downPos.current
          downPos.current = null
          // A drag (box-selecting the text) or an already-existing text
          // selection must NOT switch into edit mode — otherwise the native
          // selection is replaced by the input and the user cannot copy part
          // of the Title/Unit/Label (task #835). Only a clean click proceeds.
          if (dp) {
            const moved = Math.hypot(e.clientX - dp.x, e.clientY - dp.y)
            if (moved > 4) return
          }
          if (window.getSelection()?.toString().trim().length) return
          // "Select-first" model (task #842): the FIRST clean click on a band
          // selects it (1-cell range); a SECOND clean click on the already-
          // selected band opens the editor. So we test whether THIS band is
          // already the single selected cell before deciding.
          const hr = HEADER_ROW[field]
          if (cellRange.isSingleCell(hr, colId)) {
            start(field)
          } else {
            // First click (or click on a different band / a multi-band range):
            // select this band, do NOT open the editor.
            const cols = props.api?.getAllDisplayedColumns?.() ?? []
            let order = cols
              .map((c: any) => c.getColId())
              .filter((id: string) => id !== '__row__')
            if (order.length === 0 && sheetId) {
              const ds = useDatasetStore.getState().datasets[sheetId]
              if (ds) order = ds.columns.map((c) => c.id)
            }
            cellRange.start({ row: hr, colId }, order)
          }
        }}
        onContextMenu={(e) => {
          // Route the right-click straight to the DataViewer's SHARED context
          // menu — the exact same copy / cut / paste / delete-rows /
          // delete-columns menu the data cells use. This is the core of the
          // requirement that header right-clicking "be the same as data cells".
          e.preventDefault()
          e.stopPropagation()
          onHeaderContextMenu?.(colId, field, e.clientX, e.clientY)
        }}
      >
        {field === 'name' && (
          <span
            className="col-drag-grip"
            draggable
            title={t('common.dragReorderColumn')}
            // Stop the grip's press from starting a band edit / header
            // box-selection; the grip only initiates a column drag.
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDragStart={(e) => {
              if (editing) return
              dragColId = colId
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('text/plain', colId)
            }}
            onDragEnd={() => {
              dragColId = null
            }}
          >
            ⠿
          </span>
        )}
        {editing === field ? (
          <div className="col-hdr-edit-row">
          <input
            ref={inputRef}
            className="col-hdr-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            // Don't exit edit mode when the WHOLE WINDOW loses focus (e.g. the
            // user Alt-Tabs to another app). Only a real in-app blur — focus
            // moving to another element while the document is still focused —
            // should commit and close the editor. A window blur leaves the
            // editor open so returning to the app resumes the edit.
            onBlur={() => {
              if (!document.hasFocus()) return
              commit()
            }}
            // Capture phase (not bubble): AG Grid installs its header keydown
            // listener on an ancestor of this input. In the bubble phase that
            // listener would fire BEFORE our handler, so arrow keys would
            // navigate the header / sort the column before we could stop them.
            // The capture phase puts OUR handler first (at the React root, above
            // AG Grid), and we stopPropagation so AG Grid never sees the key.
            // (Same interception pattern that fixed the data-cell editor.)
            onKeyDownCapture={(e) => {
              // IME composition guard (parity with the data-cell editor): while
              // a Chinese / Japanese input method is showing candidate words,
              // Enter / Tab confirm the candidate — they must NOT commit the
              // header field and close the editor. Stop the event from bubbling
              // to AG Grid, but do NOT preventDefault so the browser / IME can
              // still finalize and insert the text. `isComposing` is the spec
              // flag; `keyCode === 229` is the legacy fallback some IMEs emit.
              if (
                e.nativeEvent.isComposing ||
                (e.nativeEvent as KeyboardEvent).keyCode === 229
              ) {
                e.stopPropagation()
                return
              }
              // Stop propagation: an un-handled Enter would bubble to AG Grid's
              // header cell, whose keyboard handler progressSort()s the column
              // (sortable defaults to true) — typing in the header then
              // re-sorts the whole table by this column's values.
              if (e.key === 'Enter') {
                // Commit, then advance like ArrowDown/ArrowUp so the user can
                // type a band and press Enter to move band-by-band (Enter →
                // next band; Shift+Enter → previous band). At the bottom label
                // band, Enter enters the first data row — mirroring a
                // spreadsheet's "Enter moves down" within the header.
                e.preventDefault()
                e.stopPropagation()
                const curField = editing ?? field
                commit()
                const cols = props.api?.getAllDisplayedColumns?.() ?? []
                let order = cols
                  .map((c: any) => c.getColId())
                  .filter((id: string) => id !== '__row__')
                if (order.length === 0 && sheetId) {
                  const ds = useDatasetStore.getState().datasets[sheetId]
                  if (ds) order = ds.columns.map((c) => c.id)
                }
                const ord = order.length ? order : cellRange.colOrder
                const bandIdx = BAND_ORDER.indexOf(curField)
                if (e.shiftKey) {
                  const prevField = bandIdx > 0 ? BAND_ORDER[bandIdx - 1] : null
                  if (prevField) {
                    cellRange.start({ row: HEADER_ROW[prevField], colId }, ord)
                    const el = document.querySelector(
                      `[data-band-field="${prevField}"][data-band-col="${CSS.escape(colId)}"]`,
                    ) as HTMLElement | null
                    focusBand(el)
                  }
                } else {
                  const nextField = BAND_ORDER[bandIdx + 1]
                  if (nextField) {
                    cellRange.start({ row: HEADER_ROW[nextField], colId }, ord)
                    const el = document.querySelector(
                      `[data-band-field="${nextField}"][data-band-col="${CSS.escape(colId)}"]`,
                    ) as HTMLElement | null
                    focusBand(el)
                  } else {
                    // Bottom (label) band: Enter enters the first data row.
                    props.api?.setFocusedCell(0, colId)
                    cellRange.start({ row: 0, colId }, ord)
                  }
                }
              } else if (e.key === 'Tab') {
                // Own Tab (editing): commit the edit, then move to the SAME
                // band of the adjacent column — mirroring the data-cell editor
                // (commit + move right, Shift+Tab moves left). Without this
                // the browser would jump focus by native tab-order and AG Grid
                // would navigate the header cells.
                e.preventDefault()
                e.stopPropagation()
                commit()
                const cols = props.api?.getAllDisplayedColumns?.() ?? []
                let order = cols
                  .map((c: any) => c.getColId())
                  .filter((id: string) => id !== '__row__')
                if (order.length === 0 && sheetId) {
                  const ds = useDatasetStore.getState().datasets[sheetId]
                  if (ds) order = ds.columns.map((c) => c.id)
                }
                const i = order.indexOf(colId)
                if (i >= 0) {
                  const n = order.length
                  const j = e.shiftKey ? (i - 1 + n) % n : (i + 1) % n
                  const nextId = order[j]
                  const hr = HEADER_ROW[editing ?? field]
                  cellRange.start({ row: hr, colId: nextId }, order)
                  const el = document.querySelector(
                    `[data-band-field="${editing ?? field}"][data-band-col="${CSS.escape(nextId)}"]`,
                  ) as HTMLElement | null
                  focusBand(el)
                }
              } else if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                setEditing(null)
              } else if (
                // While editing a header field, Arrow/Home/End must move the
                // text cursor INSIDE the input — not navigate AG Grid's header
                // cells (which would steal focus and lose the edit). We only
                // stop propagation; the default is left intact so the native
                // input still moves the caret.
                e.key === 'ArrowLeft' ||
                e.key === 'ArrowRight' ||
                e.key === 'Home' ||
                e.key === 'End'
              ) {
                e.stopPropagation()
              }
            }}
            />
          </div>
          ) : showTex ? (
          <span className="col-hdr-val">
            {field === 'name' && isDerived && <span className="col-hdr-derived" title={t('dataviewer.colHdr.derived')}>Σ</span>}
            <MixedTex text={text} className="col-hdr-tex" />
          </span>
        ) : (
          <span className="col-hdr-val">
            {field === 'name' && isDerived && <span className="col-hdr-derived" title={t('dataviewer.colHdr.derived')}>Σ</span>}
            {text || <span className="col-hdr-ph">{placeholder}</span>}
          </span>
        )}
      </div>
    )
  }

  return (
    <div
      className="col-header"
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div
        className="col-pick-strip"
        title={t('dataviewer.colHdr.pick')}
        onMouseDown={(e) => {
          // Whole-COLUMN pick strip (task #1316): pressing the thin strip
          // ABOVE the Title band arms a deferred drag anchored at the name
          // band of THIS column, tagged 'colpick'. The range is only promoted
          // once the pointer crosses into another strip / band / body cell —
          // exactly like the body/header/rowstrip deferral, so a plain press
          // never paints a box. preventDefault keeps the browser from
          // natively text-selecting during the sweep; stopPropagation keeps
          // the press from starting a band edit / band box-selection.
          if (e.button !== 0) return
          e.preventDefault()
          e.stopPropagation()
          stripDown.current = { x: e.clientX, y: e.clientY }
          const order = dataColumns()
          if (!order.length) return
          cellRange.beginDrag({ row: HEADER_ROW.name, colId }, order, e.clientY, 'colpick')
        }}
        onMouseOver={(e) => {
          if (cellRange.isEditing()) return
          // Only a drag that ORIGINATED on the pick strip selects whole
          // columns here: extend the rectangle down to the LAST body row of
          // this column. Body/band/rowstrip drags keep their own semantics.
          if (!cellRange.isDragActive() || cellRange.getDragSrc() !== 'colpick') return
          const pending = cellRange.getDragPending()
          // Same-cell hover (still on the anchor strip) → plain hover, no
          // promotion (mirrors the band/rowstrip deferral).
          if (
            !cellRange.isDragStarted() &&
            pending &&
            pending.row === HEADER_ROW.name &&
            pending.colId === colId
          ) {
            return
          }
          const dispCount = props.api?.getDisplayedRowCount?.() ?? 0
          const lastRow = dispCount > 0 ? dispCount - 1 : 0
          const before = cellRange.isDragStarted()
          cellRange.extendDragTo(lastRow, colId)
          if (cellRange.isDragStarted() && !before) {
            // First promotion of a strip drag: kill any native text selection
            // the browser already started and suppress further native
            // selection (see .ctt-header-box-selecting in index.css).
            document.body.classList.add('ctt-header-box-selecting')
            window.getSelection()?.removeAllRanges()
          }
          void e
        }}
        onClick={(e) => {
          // Tail of a drag (press + move + release back on the strip): the
          // drag already produced the column rectangle — do not overwrite it.
          e.stopPropagation()
          const dp = stripDown.current
          stripDown.current = null
          if (dp && Math.hypot(e.clientX - dp.x, e.clientY - dp.y) > 4) return
          // Clean click on the strip → select the ENTIRE column (all three
          // bands + every body row), the column-wise mirror of clicking a row
          // number.
          const order = dataColumns()
          if (!order.length) return
          cellRange.start({ row: HEADER_ROW.name, colId }, order)
          const dispCount = props.api?.getDisplayedRowCount?.() ?? 0
          const lastRow = dispCount > 0 ? dispCount - 1 : 0
          cellRange.extend({ row: lastRow, colId })
        }}
      />
      {band('name', t('dataviewer.colHdr.title'), 'col-hdr-name')}
      {band('unit', t('dataviewer.colHdr.unit'), 'col-hdr-unit')}
      {band('label', t('dataviewer.colHdr.label'), 'col-hdr-label')}
    </div>
  )
}
