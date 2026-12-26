import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useT } from '../../i18n'
import { ExportButton } from '../common/ExportButton'
import { ClearableNumber } from '../common/ClearableNumber'
import { AgGridReact } from 'ag-grid-react'
import 'ag-grid-community/styles/ag-grid.css'
import 'ag-grid-community/styles/ag-theme-quartz.css'
import type { ColDef, CellValueChangedEvent } from 'ag-grid-community'
import { useDatasetStore, parseDelimited, matchRule, type ImportOptions, type FilterOp, type MissingMode, type FilterRule, type MissingScope } from '../../store/datasetStore'
import { useProjectStore } from '../../store/projectStore'
import { sanitizeDocName } from '../../lib/sanitize'
import type { ProjectDoc } from '../../types'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useResponsiveStore } from '../../store/responsiveStore'
import { useNameModeStore } from '../../store/nameModeStore'
import { useDeleteConfirmStore } from '../../store/deleteConfirmStore'
import { getUserPrefs } from '../../lib/userPrefs'
import { eventBus } from '../../lib/eventBus'
import ViewerFrame, { ToolButton, ViewerStatusBar, ExtraInfoButton } from '../workspace/ViewerFrame'
import { PortalFlyout } from '../workspace/PortalFlyout'
import { Select } from '../common/Select'
import ColumnHeader from './ColumnHeader'
import { RowHeader, IndexCellRenderer, TexCell, TexCellEditor, LATEX_FLAG } from './GridCells'
import { cellRange, type HeaderBand, type CellAnchor, BAND_ORDER, HEADER_ROW, isHeaderNavFocusing, focusBand } from './cellRange'
import { isFormulaPointing, getFormulaPointingHandle } from './formulaPointing'
import { MixedTex } from './Tex'
import { isLatexText } from '../../lib/latex'
import { MousePointer2, Upload, Download, Sigma, Columns3, Rows3, ArrowDownUp, Filter, Eraser, Trash2, FileText, Search, ChevronRight } from 'lucide-react'
import { evaluateFormula, indexToColLetters, remapCellFormulaRefs } from '../../lib/columnExpr'
import { listTemplates, applyTemplate } from '../../lib/plotTemplates'
import { peekPendingDropFiles, takePendingDropFiles, onPendingDropFiles } from '../../lib/pendingDropImport'
import type { PlotConfig } from '../../types'

/** Escape a string for safe use inside a RegExp (so user-entered find/replace
 *  terms are treated literally, not as patterns). */
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A single find hit: which store row/column, and whether the match lives in
 *  the cell's formula (vs. its displayed value). */
interface FindMatch {
  row: number
  colId: string
  inFormula: boolean
}

// Shared styles for the floating Find/Replace panel.
const findInputStyle: React.CSSProperties = {
  flex: 1, minWidth: 0, padding: '4px 7px', fontSize: 13,
  border: '1px solid var(--ctt-border, #bbb)', borderRadius: 5, background: 'var(--ctt-input-bg, #fff)',
  color: 'var(--ctt-fg, #111)', outline: 'none',
}
const findBtnStyle: React.CSSProperties = {
  padding: '3px 10px', fontSize: 12, cursor: 'pointer', border: '1px solid var(--ctt-border, #bbb)',
  borderRadius: 5, background: 'var(--ctt-btn-bg, #f2f2f2)', color: 'var(--ctt-fg, #111)',
}
const findChkStyle: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer',
}

/**
 * Compute the box-selection rectangle (if any) that Find/Replace should be
 * restricted to. Returns null when there is no genuine box selection (no
 * anchor/focus, a header selection, or a single clicked cell — single-cell
 * clicks are not "框选" and must NOT constrain the search).
 */
function selectionBounds(): { r0: number; r1: number; cols: Set<string> } | null {
  const a = cellRange.anchor
  const f = cellRange.focus
  if (!a || !f || a.row < 0 || f.row < 0) return null
  const ca = cellRange.colOrder.indexOf(a.colId)
  const cf = cellRange.colOrder.indexOf(f.colId)
  if (ca < 0 || cf < 0) return null
  const c0 = Math.min(ca, cf)
  const c1 = Math.max(ca, cf)
  const r0 = Math.min(a.row, f.row)
  const r1 = Math.max(a.row, f.row)
  // single cell → not a box selection
  if (r0 === r1 && c0 === c1) return null
  return { r0, r1, cols: new Set(cellRange.colOrder.slice(c0, c1 + 1)) }
}

/** Build an A1-style reference string (e.g. `A1` or `A1:B5`) from the current
 *  `cellRange` selection. Column ids are mapped to their index in the dataset's
 *  STORED column order — the same order the formula evaluator uses — so the
 *  inserted reference resolves correctly even when columns are visually
 *  reordered. Returns null when no selection is active. */
function buildA1FromRange(sheetId: string): string | null {
  const a = cellRange.anchor
  const f = cellRange.focus
  if (!a || !f) return null
  const ds = useDatasetStore.getState().datasets[sheetId]
  const cols = ds?.columns ?? []
  const idxOf = (colId: string) => cols.findIndex((c) => c.id === colId)
  const ai = idxOf(a.colId)
  const fi = idxOf(f.colId)
  if (ai < 0 || fi < 0) return null
  const ac = indexToColLetters(ai)
  const fc = indexToColLetters(fi)
  const ar = a.row + 1
  const fr = f.row + 1
  if (ac === fc && ar === fr) return `${ac}${ar}`
  return `${ac}${ar}:${fc}${fr}`
}

/** Delete-rows icon: a trash can (delete) with a Rows3 badge (rows), so it
 *  reads as both "delete" and "rows" at a glance. */
const DeleteRowsIcon = ({ size = 18 }: { size?: number }) => (
  <span style={{ position: 'relative', display: 'inline-flex', width: size, height: size }}>
    <Trash2 size={size} />
    <Rows3 size={Math.round(size * 0.66)} style={{ position: 'absolute', right: -3, top: -3, background: 'var(--ctt-bg, #fff)', borderRadius: 3, padding: 0 }} />
  </span>
)

/** Delete-columns icon: a trash can (delete) with a Columns3 badge (columns),
 *  so it reads as both "delete" and "columns" at a glance. */
const DeleteColsIcon = ({ size = 18 }: { size?: number }) => (
  <span style={{ position: 'relative', display: 'inline-flex', width: size, height: size }}>
    <Trash2 size={size} />
    <Columns3 size={Math.round(size * 0.66)} style={{ position: 'absolute', right: -3, top: -3, background: 'var(--ctt-bg, #fff)', borderRadius: 3, padding: 0 }} />
  </span>
)

/** Display name for a column: prefer the descriptive `label` (when present)
 *  over the short `name` (title), so the Plot Console matches what the user
 *  actually sees in the table headers. */
const colDisplayName = (c: { name: string; label?: string }) => c.label || c.name

/** Column name as PLAIN TEXT for a chosen header-band mode ('label' = 标签行,
 *  'title' = 标题行), with fallback to the other band when empty. Select
 *  options need strings — the JSX renderer (renderColNameByMode) is for
 *  inline display. Keeps the error-bar / label-column pickers in sync with
 *  the axis rows' name-mode toggle (#1321): whichever band the toggle shows
 *  is what these pickers list too. */
const colNameTextByMode = (
  c: { name: string; label?: string },
  mode: 'label' | 'title',
): string => (mode === 'title' ? (c.name || c.label || '') : (c.label || c.name || ''))

/** Render a column display name. LaTeX is auto-detected from `$...$` /
 *  `$$...$$` delimiters in the text (label preferred over title), so the Plot
 *  Console reflects the same mixed text/math styling used in the table headers
 *  with no manual toggle. The legacy `labelIsLatex` / `nameIsLatex` flags are
 *  kept as a fallback for data authored under the old manual toggle. */
const renderColName = (c: { name: string; nameIsLatex?: boolean; label?: string; labelIsLatex?: boolean }) => {
  const label = c.label ?? ''
  const name = c.name ?? ''
  const labelIsLatex = isLatexText(label) || !!c.labelIsLatex
  const nameIsLatex = isLatexText(name) || !!c.nameIsLatex
  return label
    ? (labelIsLatex ? <MixedTex text={label} /> : label)
    : (nameIsLatex ? <MixedTex text={name} /> : name)
}

/** Column display name for a chosen header-band mode ('label' = 标签行,
 *  'title' = 标题行). Falls back to the other band when the chosen one is
 *  empty, so a column without a label still shows its title. */
const renderColNameByMode = (
  c: { name: string; nameIsLatex?: boolean; label?: string; labelIsLatex?: boolean },
  mode: 'label' | 'title',
) => {
  if (mode === 'title') {
    const name = c.name ?? ''
    if (!name) return renderColName(c)
    return isLatexText(name) || !!c.nameIsLatex ? <MixedTex text={name} /> : name
  }
  return renderColName(c)
}

/* ── Plot-console axis list (module-level, #1357) ───────────────────────────
 * This MUST live at module scope: when defined inside the DataViewer body its
 * component type changes on every parent render, so React unmounts and
 * remounts the whole list — the search input remounted with it, its autoFocus
 * stole the cursor from the OTHER section's search box on every keystroke
 * (user bug 5) and scrolled the console back to the top whenever a column was
 * picked (user bug 3). As a stable module-level component the rows persist
 * across renders and none of that happens.
 *
 * Search state (open/query) is owned by the parent and passed down as plain
 * props, so the lists stay controlled and instance-local. */
function AxisListView({
  cols,
  selected,
  single,
  onPick,
  axisName,
  className,
  nameMode = 'label',
  onToggleNameMode,
  rowExtra,
  rowGridTemplate,
  searchOpen = false,
  searchQ = '',
  onSearchToggle,
  onSearchChange,
  radioName,
  t,
}: {
  cols: { id: string; name: string; nameIsLatex?: boolean; label?: string; labelIsLatex?: boolean }[]
  selected: string | string[]
  single: boolean
  onPick: (id: string) => void
  axisName: string
  className?: string
  nameMode?: 'label' | 'title'
  onToggleNameMode?: () => void
  // Column search (#1340): the magnifier toggles the inline filter input;
  // non-matching rows are hidden while the selection state is untouched.
  searchOpen?: boolean
  searchQ?: string
  onSearchToggle?: () => void
  onSearchChange?: (v: string) => void
  // Radio group name for single-select lists (must be unique per section per
  // document, or two open consoles would steal each other's radios).
  radioName?: string
  t: (key: string) => string
  // Optional per-row extra control (the X error-bar column Select), rendered
  // on EVERY row — unchecked rows get it disabled, mirroring the Y rows
  // (#1322). Return a fragment: [name-grip, control] — the grip is the
  // visible divider line on the name | control boundary; dragging it
  // resizes the name column, like a spreadsheet column boundary
  // (#1323/#1326/#1327/#1328/#1329).
  rowExtra?: (id: string) => ReactNode
  // Grid template for rows when `rowExtra` is present, e.g.
  // `minmax(0,1fr) 5px 110px` (name | divider | control).
  rowGridTemplate?: string
}) {
  // Column search (#1340): name + label substring match, case-insensitive.
  const q = searchQ.trim().toLowerCase()
  const shown = q ? cols.filter((c) => `${c.name} ${c.label ?? ''}`.toLowerCase().includes(q)) : cols
  return (
    <>
      {/* A DIV, not a LABEL: this caption contains multiple buttons, and a
          <label>'s implicit labeled control is its FIRST labelable descendant
          (the name-mode toggle). Chromium forwards :hover from the label to
          that control, so hovering the search button lit up the name-mode
          button too (#1363). A caption row is not a form label anyway. */}
      <div className="panel-label" style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
        <span style={{ flexShrink: 0 }}>{axisName}</span>
        {onToggleNameMode && (
          <button
            type="button"
            title={t('dataviewer.nameModeHint')}
            onClick={onToggleNameMode}
            // No inline fontSize: inherit the plot console's 12px so the
            // toggle text matches the axis caption next to it (#1321).
            // Explicit --text-secondary so it matches the axis caption colour
            // instead of the browser's default black button text (#1324).
            style={{ lineHeight: '14px', padding: '1px 6px', height: 18, cursor: 'pointer', color: 'var(--text-secondary)' }}
          >
            {nameMode === 'title' ? t('dataviewer.nameModeTitle') : t('dataviewer.nameModeLabel')}
          </button>
        )}
        {onSearchToggle && (
          <button
            type="button"
            title={t('dataviewer.colSearch')}
            onClick={onSearchToggle}
            // Height matches the name-mode toggle next to it (user bug 1):
            // explicit 18px on BOTH buttons — the raw 12px icon alone made
            // this button 2px shorter than the text toggle beside it.
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: '14px', padding: '1px 6px', height: 18, cursor: 'pointer', color: searchOpen ? 'var(--accent)' : 'var(--text-secondary)' }}
          >
            <Search size={12} />
          </button>
        )}
        {searchOpen && onSearchChange && (
          // The filter input sits INLINE after the search button (user bug 4)
          // — same caption row, not its own line.
          <input
            type="text"
            autoFocus
            value={searchQ}
            placeholder={t('dataviewer.colSearchPlaceholder')}
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onSearchToggle?.()
            }}
            style={{ flex: 1, minWidth: 0, fontSize: 12, lineHeight: '14px', padding: '1px 6px', height: 18, border: '0.5px solid var(--border-tertiary)', borderRadius: 4, background: 'transparent', color: 'var(--text-primary)', outline: 'none' }}
          />
        )}
      </div>
      <div className={`y-list${className ? ' ' + className : ''}`}>
        {cols.length === 0 && (
          <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>{t('dataviewer.noNumericCols')}</div>
        )}
        {q && shown.length === 0 && cols.length > 0 && (
          <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>{t('dataviewer.colSearchNoMatch')}</div>
        )}
        {shown.map((c) => {
          const checked = single
            ? selected === c.id
            : (selected as string[]).includes(c.id)
          const row = (
            <>
              <input
                type={single ? 'radio' : 'checkbox'}
                name={single ? radioName : undefined}
                checked={checked}
                onChange={() => onPick(c.id)}
              />
              <span>{renderColNameByMode(c, nameMode)}</span>
            </>
          )
          // Extra control (error-bar Select + resize grip) on EVERY row;
          // rows render as grid cells so the control column stays aligned
          // and resizable (#1322/#1323). Select sits outside the label so
          // clicking it must not toggle the radio.
          const extra = rowExtra ? rowExtra(c.id) : null
          return extra ? (
            <div
              key={c.id}
              className="axis-row"
              style={rowGridTemplate ? { gridTemplateColumns: rowGridTemplate } : undefined}
            >
              <label className="y-item" style={{ minWidth: 0 }}>
                {row}
              </label>
              {extra}
            </div>
          ) : (
            <label key={c.id} className="y-item" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {row}
            </label>
          )
        })}
      </div>
    </>
  )
}

type ChartType = 'scatter' | 'line' | 'scatter-line' | 'step' | 'bar' | 'stacked-bar' | 'area' | 'stacked-area' | 'histogram' | 'errorbar' | 'scatter3d' | 'surface' | 'box' | 'heatmap' | 'pie' | 'funnel' | 'bubble' | 'bar-cat' | 'grouped-bar' | 'radar'
const CHART_2D: ChartType[] = ['scatter', 'line', 'scatter-line', 'step', 'bar', 'stacked-bar', 'grouped-bar', 'area', 'stacked-area', 'histogram', 'errorbar', 'box', 'bar-cat', 'pie', 'funnel', 'bubble', 'radar']
const CHART_3D: ChartType[] = ['scatter3d', 'surface', 'heatmap']

export default function DataViewer({ docId }: { docId: string }) {
  const dataset = useDatasetStore((s) => s.datasets[docId])
  const isPhoneWeb = useResponsiveStore((s) => s.isPhoneWeb)
  const theme = useProjectStore((s) => s.theme)
  const setCell = useDatasetStore((s) => s.setCell)
  const setCellLatex = useDatasetStore((s) => s.setCellLatex)
  const setColumnMeta = useDatasetStore((s) => s.setColumnMeta)
  const addFormulaColumn = useDatasetStore((s) => s.addFormulaColumn)
  const addColumns = useDatasetStore((s) => s.addColumns)
  const addRows = useDatasetStore((s) => s.addRows)
  const insertRows = useDatasetStore((s) => s.insertRows)
  const removeRows = useDatasetStore((s) => s.removeRows)
  const removeColumns = useDatasetStore((s) => s.removeColumns)
  const insertColumn = useDatasetStore((s) => s.insertColumn)
  const reorderColumns = useDatasetStore((s) => s.reorderColumns)
  const importText = useDatasetStore((s) => s.importText)
  const pasteRange = useDatasetStore((s) => s.pasteRange)
  const pasteHeaderRange = useDatasetStore((s) => s.pasteHeaderRange)
  const fillCells = useDatasetStore((s) => s.fillCells)
  const setCellFormula = useDatasetStore((s) => s.setCellFormula)
  const exportCSV = useDatasetStore((s) => s.exportCSV)
  const sortRows = useDatasetStore((s) => s.sortRows)
  const filterRows = useDatasetStore((s) => s.filterRows)
  const handleMissing = useDatasetStore((s) => s.handleMissing)
  // ---- Import dialog state (delimited text: CSV / TSV / custom / …) ----
  const [importOpen, setImportOpen] = useState(false)
  // Multi-file import: when the picker returns >1 file we keep them here and
  // preview the first one; the confirmed settings are applied to every file
  // (one new sheet per file) on confirm.
  const [batchFiles, setBatchFiles] = useState<File[] | null>(null)
  const [importTextRaw, setImportTextRaw] = useState('')
  const [delimMode, setDelimMode] = useState<'comma' | 'tab' | 'semicolon' | 'space' | 'pipe' | 'custom'>('comma')
  const [delimCustom, setDelimCustom] = useState(',')
  const [skipRows, setSkipRows] = useState(0)
  const [titleRow, setTitleRow] = useState(0)
  const [unitRow, setUnitRow] = useState(0)
  const [labelRow, setLabelRow] = useState(0)
  // Free-form line spec for "数据说明行": comma/space-separated 1-based
  // ORIGINAL FILE line numbers (same as the preview "File row" column, i.e.
  // counting from the file's first line including any skipped rows), e.g.
  // "1,3,5". Supports one or any non-contiguous set. Parsed into
  // importOpts.noteRows on import.
  const [noteRowsText, setNoteRowsText] = useState('')
  const DELIMS: Record<string, string> = { comma: ',', tab: '\t', semicolon: ';', space: ' ', pipe: '|' }
  const delimiter = delimMode === 'custom' ? delimCustom || ',' : DELIMS[delimMode]
  // Parse the free-form line spec into 1-based ORIGINAL file line numbers.
  // Supports single rows ("1"), dash ranges ("1-3" or "1 - 3"), and mixed
  // lists ("1-3, 5, 7-9"). Row 1 is allowed. Dedupes + sorts ascending.
  const noteRows = useMemo<number[]>(() => {
    if (!noteRowsText.trim()) return []
    // Protect "a-b" ranges from being split on the surrounding whitespace.
    const normalized = noteRowsText.replace(/(\d+)\s*-\s*(\d+)/g, '$1~$2')
    const out = new Set<number>()
    normalized
      .split(/[,\s，]+/)
      .filter(Boolean)
      .forEach((tok) => {
        if (tok.includes('~')) {
          const [a, b] = tok.split('~').map((x) => Number(x))
          if (Number.isInteger(a) && Number.isInteger(b) && a >= 1 && b >= a) {
            for (let n = a; n <= b; n++) out.add(n)
          }
        } else {
          const n = Number(tok)
          if (Number.isInteger(n) && n >= 1) out.add(n)
        }
      })
    return [...out].sort((x, y) => x - y)
  }, [noteRowsText])
  const importOpts: ImportOptions = {
    delimiter,
    skipRows: Math.max(0, skipRows | 0),
    titleRow: titleRow > 0 ? titleRow : null,
    unitRow: unitRow > 0 ? unitRow : null,
    labelRow: labelRow > 0 ? labelRow : null,
    noteRows: noteRows.length ? noteRows : undefined,
  }
  const importPreview = useMemo(() => {
    if (!importOpen || !importTextRaw) return null
    try {
      return parseDelimited(importTextRaw, importOpts)
    } catch {
      return null
    }
  }, [importOpen, importTextRaw, delimiter, skipRows, titleRow, unitRow, labelRow, noteRowsText])
  // Resolve the chosen note lines into {fileLine, text} for an immediate
  // preview so the user can confirm their selection (incl. row 1 / ranges).
  const notePreviewLines = useMemo<{ fileLine: number; text: string }[]>(() => {
    if (!importTextRaw || noteRows.length === 0) return []
    const fileLines = importTextRaw.replace(/\r\n/g, '\n').split('\n')
    return noteRows
      .filter((r) => r >= 1 && r <= fileLines.length)
      .sort((a, b) => a - b)
      .map((r) => ({ fileLine: r, text: fileLines[r - 1] ?? '' }))
  }, [importTextRaw, noteRows])
  const addGraphFromSheet = useProjectStore((s) => s.addGraphFromSheet)
  const addDoc = useProjectStore((s) => s.addDoc)
  const removeDoc = useProjectStore((s) => s.removeDoc)
  const requestSelectDoc = useProjectStore((s) => s.requestSelectDoc)
  const openDoc = useWorkspaceStore((s) => s.openDoc)
  const t = useT()
  const fileRef = useRef<HTMLInputElement>(null)
  // OS drag-and-drop routing (pendingDropImport): App parks dropped data files
  // here after ensuring a sheet tab is open. tempDocId is a sheet App created
  // solely to host the dialog (no sheet tab was open) — a single dropped file
  // then imports into it; it is removed again when the dialog is cancelled or
  // a multi-file batch made one sheet per file.
  const dropTempDocIdRef = useRef<string | null>(null)
  const dropNamesRef = useRef<string[]>([])

  // Consume a pending drop: only the DataViewer whose doc is on the ACTIVE tab
  // may take it (several sheet viewers can be mounted at once).
  useEffect(() => {
    const consume = () => {
      const pend = peekPendingDropFiles()
      if (!pend || pend.files.length === 0) return
      const w = useWorkspaceStore.getState()
      const pane = w.panes.find((pn) => pn.id === w.activePaneId)
      const activeDocId = pane?.tabs.find((tb) => tb.id === pane.activeTabId)?.docId
      if (activeDocId !== docId) return
      takePendingDropFiles()
      dropTempDocIdRef.current = pend.tempDocId ?? null
      dropNamesRef.current = pend.files.map((f) => f.name)
      loadFilesIntoImport(pend.files)
    }
    consume()
    return onPendingDropFiles(consume)
  }, [docId])

  // Plot Console state
  const [xSel, setXSel] = useState(dataset?.columns[0]?.id ?? '')
  const [ySel, setYSel] = useState<string[]>([])
  const [ySel3d, setYSel3d] = useState('')
  const [zSel, setZSel] = useState('')
  const [dimension, setDimension] = useState<'2d' | '3d'>('2d')
  const [chart, setChart] = useState<ChartType>('scatter')
  const [ySide, setYSide] = useState<Record<string, 'left' | 'right'>>({})
  const [tool, setTool] = useState('select')
  const [tplId, setTplId] = useState('')
    const [errCols, setErrCols] = useState<Record<string, string>>({})
  // X-axis error-bar column (symmetric ± error drawn on every X data point).
  const [xErrCol, setXErrCol] = useState('')
  // Per-Y "point style by label" columns (yColId → labelColId, '' = none):
  // each distinct label cell value gets its own marker colour + shape.
  const [labelCols, setLabelCols] = useState<Record<string, string>>({})
  // Axis column-list display source: 'label' = 标签行 (descriptive), 'title' =
  // 标题行 (short title). GLOBAL + persisted (user request): a zustand store
  // in localStorage, so toggling in one DataViewer flips every open console
  // live and survives restarts. X and Y each keep their own mode.
  // Atomic selectors ONLY — an object-literal selector `(s) => ({x: s.x, y: s.y})`
  // returns a fresh object on every getSnapshot call, which breaks
  // useSyncExternalStore snapshot stability in zustand v5 and throws
  // "Maximum update depth exceeded". Two primitive selectors are stable.
  const xNameMode = useNameModeStore((s) => s.x)
  const yNameMode = useNameModeStore((s) => s.y)
  const nameMode = { x: xNameMode, y: yNameMode }
  const toggleNameMode = (axis: 'x' | 'y') => useNameModeStore.getState().toggle(axis)
  // Plot-console axis lists render as mini tables (#1323). Rows always fill
  // the panel width exactly — the LAST column of each row is a flexible
  // `minmax(70px,1fr)` track that absorbs whatever the fixed columns don't
  // use, so the row edge hugs the viewport (#1329d). Dragging a divider
  // redistributes width BETWEEN columns; the row total never changes.
  // `yErr` is the only manually resizable control column (70–220 px).
  const [axisColW, setAxisColW] = useState({ yErr: 70 })
  // Name column width PER AXIS SECTION (#1329): the X and Y lists are two
  // separate tables, so resizing one section's name column must not move
  // the other's. null = the flexible `minmax(40px,1fr)` default; the
  // resized width persists on mouseup (no spring-back).
  const [nameColWX, setNameColWX] = useState<number | null>(null)
  const [nameColWY, setNameColWY] = useState<number | null>(null)
  // Column search in the plot-console axis lists: with wide datasets picking
  // a column from a long list is painful. The magnifier button in each axis
  // caption toggles a small filter input for THAT section ('x' | 'y' | 'z');
  // non-matching rows are hidden from the list while the selection state
  // itself is untouched (a selected-but-hidden column stays selected).
  const [colSearchOpen, setColSearchOpen] = useState<Record<string, boolean>>({})
  const [colSearchQ, setColSearchQ] = useState<Record<string, string>>({})
  // Toggle (open/close) the filter input for one axis section; closing also
  // clears that section's query so reopening starts fresh.
  const toggleColSearch = (key: string) => {
    setColSearchOpen((o) => ({ ...o, [key]: !o[key] }))
    if (colSearchOpen[key]) setColSearchQ((m) => ({ ...m, [key]: '' }))
  }
  // While a divider drag is active the name track of THAT section is locked
  // to pixels (#1326): dragging a control-column divider locks it at its
  // current width (the 1fr track would otherwise absorb every change and
  // the divider would stay put); dragging the name divider drives it
  // directly from the mouse. `id` scopes the lock — and the `dragging`
  // highlight — to one section ('x' | 'y') + column (#1329).
  const [colResizeLock, setColResizeLock] = useState<{
    namePx: number
    id: 'x:name' | 'y:name' | 'y:yErr'
  } | null>(null)
  const startColResize = (key: 'yErr') => (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startW = axisColW[key]
    const rowEl = (e.currentTarget as HTMLElement).parentElement
    const nameW0 = rowEl?.querySelector('.y-item')?.getBoundingClientRect().width
    const namePx = Math.ceil(nameW0 ?? 0)
    setColResizeLock(nameW0 ? { namePx, id: `y:${key}` } : { namePx: 0, id: `y:${key}` })
    const rowW = rowEl?.clientWidth ?? 0
    const wMax = Math.max(60, rowW - 92 - namePx)
    document.body.classList.add('ctt-col-resizing')
    // When the mouse (and thus the grip) approaches the scroll container's
    // edge, auto-scroll horizontally so the grip never leaves the visible
    // area mid-drag — standard spreadsheet resize behaviour (#1326).
    const scroller = rowEl?.closest('.plot-console-body') as HTMLElement | null
    let done = false
    const onUp = () => {
      if (done) return
      done = true
      setColResizeLock(null)
      document.body.classList.remove('ctt-col-resizing')
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    const onMove = (ev: MouseEvent) => {
      // Safety net: a move with no pressed button means the mouse was
      // already released somewhere that ate the event (#1330).
      if (ev.buttons === 0) {
        onUp()
        return
      }
      if (scroller) {
        const r = scroller.getBoundingClientRect()
        const EDGE = 28
        if (ev.clientX > r.right - EDGE) scroller.scrollLeft += ev.clientX - (r.right - EDGE)
        else if (ev.clientX < r.left + EDGE) scroller.scrollLeft -= r.left + EDGE - ev.clientX
      }
      const w = Math.max(60, Math.min(220, wMax, startW + (ev.clientX - startX)))
      setAxisColW((s) => (s[key] === w ? s : { ...s, [key]: w }))
    }
    // Pointer capture keeps mouse events (and the col-resize cursor) on the
    // grip for the whole drag, even when the pointer glides over disabled
    // selects — the primary fix for the flickering "not-allowed" glyph
    // (#1330). Synthetic React events may lack a pointerId; ignore failures.
    try {
      ;(e.currentTarget as HTMLElement).setPointerCapture((e.nativeEvent as PointerEvent).pointerId)
    } catch {
      /* not a real pointer event */
    }
    window.addEventListener('mousemove', onMove)
    // LISTEN ON pointerup, NOT mouseup: Chrome swallows compatibility mouse
    // events over DISABLED controls entirely (no event, no bubbling), so a
    // mouseup released above a disabled Select never reached the window and
    // the drag stuck. pointer events are delivered regardless (#1330).
    window.addEventListener('pointerup', onUp)
  }
  // Drag the name-column boundary of ONE section (#1329/#1329b/#1329d):
  // fixed-row-width redistribution. The name column tracks the mouse; the
  // error-bar column absorbs the difference (clamped 70–220); whatever is
  // left goes to the flexible last column (minmax(70px,1fr)), so the row
  // ALWAYS fills the panel width exactly and its right edge hugs the
  // viewport. The name is clamped so the flexible column keeps ≥70px.
  // Widths persist on mouseup (no spring-back).
  const startNameResize = (axis: 'x' | 'y') => (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const rowEl = (e.currentTarget as HTMLElement).parentElement
    const nameEl = rowEl?.querySelector('.y-item') as HTMLElement | null
    const snapName = Math.ceil(nameEl?.getBoundingClientRect().width ?? 40)
    const snapErr = axisColW.yErr
    // Row width = panel width (constant); reserve the flexible last column's
    // 70px minimum plus every fixed column between name and it.
    const rowW = rowEl?.clientWidth ?? 0
    const FLEX_MIN = 60
    let curName = snapName
    const id = `${axis}:name` as const
    setColResizeLock({ namePx: snapName, id })
    document.body.classList.add('ctt-col-resizing')
    // Same edge auto-scroll as control-column drags (#1326).
    const scroller = rowEl?.closest('.plot-console-body') as HTMLElement | null
    let done = false
    const onUp = () => {
      if (done) return
      done = true
      ;(axis === 'x' ? setNameColWX : setNameColWY)(curName)
      setColResizeLock(null)
      document.body.classList.remove('ctt-col-resizing')
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    const onMove = (ev: MouseEvent) => {
      // Safety net for mouseups swallowed by disabled controls (#1330).
      if (ev.buttons === 0) {
        onUp()
        return
      }
      if (scroller) {
        const r = scroller.getBoundingClientRect()
        const EDGE = 28
        if (ev.clientX > r.right - EDGE) scroller.scrollLeft += ev.clientX - (r.right - EDGE)
        else if (ev.clientX < r.left + EDGE) scroller.scrollLeft -= r.left + EDGE - ev.clientX
      }
      const delta = ev.clientX - startX
      let name = snapName + delta
      // Y: error-bar column absorbs the delta first (60–220 clamp)…
      let errNext = snapErr
      if (axis === 'y') {
        errNext = Math.max(60, Math.min(220, snapErr - (name - snapName)))
      }
      // …then the flexible last column takes the rest; clamp the name so it
      // keeps at least 60px (row stays exactly panel-wide, no overflow).
      const fixed = axis === 'x' ? 5 + FLEX_MIN : 5 + 22 + errNext + 5 + FLEX_MIN
      name = Math.max(40, Math.min(name, rowW - fixed))
      // Re-derive err after the name clamp so the two stay consistent.
      if (axis === 'y') {
        errNext = Math.max(60, Math.min(220, snapErr - (name - snapName)))
      }
      curName = name
      setAxisColW((s) => (axis === 'y' && s.yErr !== errNext ? { ...s, yErr: errNext } : s))
      setColResizeLock((s) => (s && s.id === id && s.namePx === curName ? s : { namePx: curName, id }))
    }
    // Pointer capture keeps mouse events (and the col-resize cursor) on the
    // grip even over disabled selects — primary fix for the flickering
    // "not-allowed" glyph (#1330).
    try {
      ;(e.currentTarget as HTMLElement).setPointerCapture((e.nativeEvent as PointerEvent).pointerId)
    } catch {
      /* not a real pointer event */
    }
    window.addEventListener('mousemove', onMove)
    // LISTEN ON pointerup, NOT mouseup: Chrome swallows compatibility mouse
    // events over DISABLED controls entirely, so a mouseup released above a
    // disabled Select never reached the window and the drag stuck (#1330).
    window.addEventListener('pointerup', onUp)
  }
  // Name grid track per section: locked to pixels during a drag inside that
  // section (#1326), persists at the resized width afterwards (#1328),
  // flexible by default.
  const nameTrack = (axis: 'x' | 'y') => {
    if (colResizeLock && colResizeLock.id.startsWith(`${axis}:`)) return `${colResizeLock.namePx}px`
    const w = axis === 'x' ? nameColWX : nameColWY
    return w != null ? `${w}px` : 'minmax(40px,1fr)'
  }
  const [xLog, setXLog] = useState(false)
  const [yLog, setYLog] = useState(false)
  // Statistical chart options (histogram / box / bar-cat)
  const [histMethod, setHistMethod] = useState<'sturges' | 'scott' | 'fd' | 'fixed'>('sturges')
  const [histBins, setHistBins] = useState<number>(10)
  const [histNorm, setHistNorm] = useState(true)
  const [boxMean, setBoxMean] = useState(true)
  const [boxOutliers, setBoxOutliers] = useState(false)
  const [barErr, setBarErr] = useState<'sd' | 'se' | 'none'>('sd')
  // Formula (derived) column dialog state
  const [showFormula, setShowFormula] = useState(false)
  const [formulaName, setFormulaName] = useState('')
  const [formulaExpr, setFormulaExpr] = useState('')
  const [formulaError, setFormulaError] = useState('')
  // Sort / Filter / Missing dialogs state
  const [showSort, setShowSort] = useState(false)
  const [sortCol, setSortCol] = useState('')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [showFilter, setShowFilter] = useState(false)
  const [filterRules, setFilterRules] = useState<{ colId: string; op: FilterOp; value: string }[]>([])
  const [showMissing, setShowMissing] = useState(false)
  const [missingScope, setMissingScope] = useState<string>('all')
  const [missingMode, setMissingMode] = useState<MissingMode>('deleteRow')
  const [missingFixed, setMissingFixed] = useState('')

  const numericCols = useMemo(
    () => (dataset ? dataset.columns.filter((c) => c.type === 'number') : []),
    [dataset]
  )

  // Mirror of rowData kept in a ref so closures created during render (range
  // statistics, fill handle, context menu) can read the latest row array
  // without being re-created on every keystroke. Declared early (empty) so the
  // rangeStats useMemo below can reference it safely without a TDZ error; the
  // concrete value is assigned right after `rowData` is computed below.
  const rowDataRef = useRef<Record<string, unknown>[]>([])

  // Live preview of the formula column dialog (first rows of the result).
  const formulaPreview = useMemo(() => {
    if (!showFormula || !formulaExpr.trim() || !dataset) return null
    const cols = dataset.columns.map((c) => ({ name: c.name, values: c.values as number[] }))
    const res = evaluateFormula(formulaExpr, cols)
    if (!res.ok || !res.values) return { error: res.error ?? 'Calculation failed' }
    return { values: res.values.slice(0, 6) }
  }, [showFormula, formulaExpr, dataset])

  // Selected-range statistics shown in the bottom status bar (Excel-style
  // Count / Mean / Sum over the numeric cells of the box-selected rectangle).
  // Recomputes on every cellRange change (drag/click/clear) via its version.
  const rangeVer = useSyncExternalStore(cellRange.subscribe, () => cellRange.version)
  void rangeVer
  const rangeStats = useMemo(() => {
    if (cellRange.isEmpty() || !dataset) return null
    const r0 = Math.min(cellRange.anchor!.row, cellRange.focus!.row)
    const r1 = Math.max(cellRange.anchor!.row, cellRange.focus!.row)
    const cA = cellRange.colOrder.indexOf(cellRange.anchor!.colId)
    const cB = cellRange.colOrder.indexOf(cellRange.focus!.colId)
    if (cA < 0 || cB < 0) return null
    const c0 = Math.min(cA, cB)
    const c1 = Math.max(cA, cB)
    const cols = cellRange.colOrder.slice(c0, c1 + 1).filter((id) => id !== '__row__')
    let count = 0
    let sum = 0
    for (let r = r0; r <= r1; r++) {
      if (r < 0) continue // header bands are not data
      const sr = (rowDataRef.current[r] as { __row?: number } | undefined)?.__row
      if (typeof sr !== 'number' || sr < 0) continue
      for (const colId of cols) {
        const col = dataset.columns.find((c) => c.id === colId)
        if (!col || col.type !== 'number') continue
        const v = Number(col.values[sr])
        if (Number.isFinite(v)) {
          count++
          sum += v
        }
      }
    }
    // Ctrl+click discrete cells (task #1290) count too. Skip cells already
    // inside the rectangle — inRange now includes them, so test the raw rect
    // bounds to avoid double counting a toggled-in rect cell.
    for (const ex of cellRange.getCtrlCells()) {
      if (ex.row < 0) continue // header bands are not data
      const ci = cellRange.colOrder.indexOf(ex.colId)
      if (ci >= c0 && ci <= c1 && ex.row >= r0 && ex.row <= r1) continue
      const sr = (rowDataRef.current[ex.row] as { __row?: number } | undefined)?.__row
      if (typeof sr !== 'number' || sr < 0) continue
      const col = dataset.columns.find((c) => c.id === ex.colId)
      if (!col || col.type !== 'number') continue
      const v = Number(col.values[sr])
      if (Number.isFinite(v)) {
        count++
        sum += v
      }
    }
    if (count === 0) return null
    return { count, sum, mean: sum / count }
  }, [rangeVer, dataset])

  const setDim = (d: '2d' | '3d') => {
    setDimension(d)
    const allowed = d === '3d' ? CHART_3D : CHART_2D
    if (!allowed.includes(chart)) setChart(allowed[0])
  }

  const rowData = useMemo(() => {
    if (!dataset) return []
    const n = Math.max(0, ...dataset.columns.map((c) => c.values.length))
    return Array.from({ length: n }, (_, r) => {
      const row: Record<string, number | string | boolean | null> = { __row: r }
      for (const col of dataset.columns) {
        const v = col.values[r]
        row[col.id] = col.type === 'number' ? (Number.isNaN(v as number) ? '' : v) : v ?? ''
        row[col.id + LATEX_FLAG] = col.valuesIsLatex?.[r] ?? false
      }
      return row
    })
  }, [dataset])
  // Keep the ref in sync with the latest rowData (declared empty near the top
  // of the component so it can be referenced by the rangeStats useMemo above).
  rowDataRef.current = rowData

  // bounds + column indexes). Read by the cellClassRules closure via ref so a
  // drag updates highlighting through refreshCells without re-rendering.
  const fillPreviewRef = useRef<{ r0: number; r1: number; c0: number; c1: number } | null>(null)
  const inFillPreview = (row: number, colId: string): boolean => {
    const fp = fillPreviewRef.current
    if (!fp) return false
    const ci = cellRange.colOrder.indexOf(colId)
    return row >= fp.r0 && row <= fp.r1 && ci >= fp.c0 && ci <= fp.c1
  }

  // ── Find / Replace (Cmd+F / Cmd+H) ──────────────────────────────────────────
  const [findPanel, setFindPanel] = useState<{ mode: 'find' | 'replace' } | null>(null)
  const [findTerm, setFindTerm] = useState('')
  const [findReplaceTerm, setFindReplaceTerm] = useState('')
  const [findMatchCase, setFindMatchCase] = useState(false)
  const [findWholeCell, setFindWholeCell] = useState(false)
  const [findStatus, setFindStatus] = useState<{ count: number; index: number }>({ count: 0, index: -1 })
  const [findInSelection, setFindInSelection] = useState(false)
  const [panelPos, setPanelPos] = useState<{ top: number; right: number }>({ top: 8, right: 12 })
  const findInputRef = useRef<HTMLInputElement>(null)
  const findReplaceInputRef = useRef<HTMLInputElement>(null)
  // Refs (not state) so cellClassRules can read them without re-rendering rows.
  const findMatchKeysRef = useRef<Set<string>>(new Set())
  const findCurrentKeyRef = useRef<string>('')
  const findMatchesRef = useRef<FindMatch[]>([])
  const findIndexRef = useRef(0)
  // Mirror the latest panel-visibility so the once-registered cellRange.setOnChange
  // callback can re-scope the active Find/Replace to the (changed) box selection.
  const findPanelRef = useRef(false)
  const computeMatchesRef = useRef<() => void>(() => {})
  findPanelRef.current = findPanel !== null

  /** Live count of rows that satisfy ALL current filter rules — used to warn
   *  the user how many rows a destructive "apply filter" would delete. */
  const filterMatched = useMemo(() => {
    if (!showFilter || filterRules.length === 0 || !dataset) return -1
    const colsById = new Map(dataset.columns.map((c) => [c.id, c]))
    let count = 0
    for (let i = 0; i < rowData.length; i++) {
      let all = true
      for (const r of filterRules) {
        const col = colsById.get(r.colId)
        const v = col ? col.values[i] : undefined
        if (!matchRule(v, r)) {
          all = false
          break
        }
      }
      if (all) count++
    }
    return count
  }, [showFilter, filterRules, dataset, rowData])

  // ── Density controls ("显示行数 / 显示列数") ───────────────────────────────
  // How many logical rows/columns fit in ONE viewport page. `undefined` = auto
  // (fixed default row height / flex columns). Declared BEFORE `columnDefs`
  // because that memo reads `derivedColWidth` (TDZ otherwise crashes render).
  const rowsShown = dataset?.rowsShown ?? null
  const colsShown = dataset?.colsShown ?? null
  // Measured viewport of the grid body so we can derive per-page row height /
  // equal column width from rowsShown / colsShown.
  const gridWrapRef = useRef<HTMLDivElement>(null)
  const [gridSize, setGridSize] = useState<{ w: number; h: number }>({ w: 800, h: 500 })
  useEffect(() => {
    const el = gridWrapRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect
      if (cr) setGridSize({ w: Math.round(cr.width), h: Math.round(cr.height) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // Derived row height: viewport body height / rowsShown (header is excluded).
  const HEADER_H = 96
  const DEFAULT_ROW_H = 32
  const derivedRowHeight = useMemo(() => {
    if (!rowsShown || gridSize.h <= HEADER_H) return DEFAULT_ROW_H
    return Math.max(20, Math.floor((gridSize.h - HEADER_H) / rowsShown))
  }, [rowsShown, gridSize.h])
  // Derived equal column width: (viewport width − row-index strip) / colsShown.
  const ROW_STRIP_W = 100
  const DEFAULT_COL_MIN_W = 110
  const derivedColWidth = useMemo(() => {
    if (!colsShown || gridSize.w <= ROW_STRIP_W) return undefined
    return Math.max(60, Math.floor((gridSize.w - ROW_STRIP_W) / colsShown))
  }, [colsShown, gridSize.w])
  // Auto-mode visible counts: how many rows/cols the viewport actually shows
  // when no density is set (default row height / flex columns with minWidth).
  const autoRowsVisible = useMemo(() => {
    if (gridSize.h <= HEADER_H) return Math.max(1, Math.floor((500 - HEADER_H) / DEFAULT_ROW_H))
    return Math.max(1, Math.floor((gridSize.h - HEADER_H) / DEFAULT_ROW_H))
  }, [gridSize.h])
  const autoColsVisible = useMemo(() => {
    const colCount = dataset?.columns.length ?? 1
    if (gridSize.w <= ROW_STRIP_W) return Math.min(colCount, Math.max(1, Math.floor((800 - ROW_STRIP_W) / DEFAULT_COL_MIN_W)))
    return Math.min(colCount, Math.max(1, Math.floor((gridSize.w - ROW_STRIP_W) / DEFAULT_COL_MIN_W)))
  }, [gridSize.w, dataset])

  const columnDefs = useMemo<ColDef[]>(() => {
    if (!dataset) return []
    const rowHeader: ColDef = {
      colId: '__row__',
      headerName: '',
      headerComponent: RowHeader,
      pinned: 'left',
      // The first column is a fixed structural element: it is NOT data, cannot
      // be moved, resized, sorted, filtered, or pinned/unpinned.
      editable: false,
      sortable: false,
      filter: false,
      resizable: false,
      lockPinned: true,
      lockPosition: true,
      suppressMovable: true,
      suppressHeaderMenuButton: true,
      suppressColumnsToolPanel: true,
      width: 100,
      minWidth: 88,
      maxWidth: 160,
      cellRenderer: IndexCellRenderer,
      valueGetter: (p) => (p.node?.rowIndex ?? 0) + 1,
      headerClass: 'row-header-col',
      // Highlight the row-index strip for any row inside the box selection so
      // the selected block reads as a complete rectangle (including the pin).
      cellClassRules: {
        'cell-range-row': (p) => cellRange.inRowRange(p.node?.rowIndex ?? -1),
      },
    }
    const dataCols: ColDef[] = dataset.columns.map((col, i) => ({
      field: col.id,
      headerName: col.unit ? `${col.name} (${col.unit})` : col.name,
      // Sorting is exclusively via the toolbar sort dialog (sortRows rewrites
      // the values); AG Grid's header sortable would otherwise re-sort on
      // stray Enter/click events (e.g. typing in the custom header bands).
      sortable: false,
      headerComponent: ColumnHeader,
      // Make header box-selection work like the body: AG Grid Community has no
      // cell-range selection, and by default it captures a press-drag on the
      // header to REORDER the column — which steals the pointer so the
      // cross-column / cross-band box-selection never receives the move events.
      // Disabling column moves (we keep order stable; reordering is still
      // possible via the toolbar / store) lets the header bands drive the exact
      // same `cellRange` drag machinery as the data cells.
      suppressMovable: true,
      headerComponentParams: {
        colId: col.id,
        sheetId: docId,
        initialName: col.name,
        initialUnit: col.unit ?? '',
        initialLabel: col.label ?? '',
        isDerived: !!col.derivedExpr,
        onChange: (
          id: string,
          patch: {
            name?: string
            unit?: string
            label?: string
          }
        ) => setColumnMeta(docId, id, patch),
        // Route a header-cell right-click to the SHARED context menu so the
        // header uses the identical copy / cut / paste / delete menu as the
        // data cells.
        onHeaderContextMenu: (colId: string, band: HeaderBand, x: number, y: number) =>
          setCellCtx({ x, y, colId, headerBand: band }),
      },
      editable: !col.derivedExpr,
      // When colsShown is set, only the FIRST colsShown data columns are shown
      // (equal fixed-width, resize locked off); the rest are hidden. This makes
      // "显示列数" literally cap how many columns render in the viewport.
      // Otherwise all columns flex to fill the viewport and stay resizable.
      // CRITICAL: the flex (auto) branch MUST set `hide: false` explicitly.
      // AG Grid keeps the PREVIOUS colDef's fields for a column unless we
      // overwrite them, so once a column was hidden by the manual branch
      // (hide: true), switching back to auto would leave hide stuck at true
      // and the column would stay hidden even though its width went back to
      // flex. Setting hide:false here un-hides it on the manual→auto switch.
      // When colsShown is set, every data column gets the SAME fixed width
      // (derivedColWidth) and is rendered — NOT hidden. The viewport then shows
      // roughly colsShown columns and the rest are reachable by CONTINUOUS
      // horizontal scrolling (matching how rows scroll vertically). Hiding columns
      // would force a discrete page-jump model and break trackpad scrolling.
      ...(derivedColWidth != null
        ? { width: derivedColWidth, minWidth: derivedColWidth, maxWidth: derivedColWidth, resizable: false, flex: undefined, hide: false }
        : { flex: 1, minWidth: 110, resizable: true, hide: false }),
      type: col.type === 'number' ? 'numericColumn' : undefined,
      cellRenderer: TexCell,
      cellEditor: TexCellEditor,
      // Highlight cells that fall inside the dragged box-selection rectangle,
      // and the region that an active fill-handle drag would overwrite.
      cellClassRules: {
        'cell-range': (p) => cellRange.inRange(p.node?.rowIndex ?? -1, p.column.getColId()),
        'fill-preview': (p) => inFillPreview(p.node?.rowIndex ?? -1, p.column.getColId()),
        'find-match': (p) => findMatchKeysRef.current.has(`${p.column.getColId()}:${p.node?.rowIndex ?? -1}`),
        'find-current': (p) => findCurrentKeyRef.current === `${p.column.getColId()}:${p.node?.rowIndex ?? -1}`,
      },
      // Deliver the dataset id straight to the editor so it can persist edits
      // directly to the store (no reliance on the shared `context` callback).
      cellEditorParams: { sheetId: docId },
      // Return FALSE: the authoritative value + LaTeX flag live in the dataset
      // store (written by the editor's commit(), which also calls refreshCells
      // to repaint the TexCell renderer). Keeping AG Grid's own value pipeline
      // out of the loop avoids a redundant onCellValueChanged write that would
      // overwrite our correctly-typed value with the raw editor string.
      valueSetter: () => false,
      // Bridge ArrowUp from the FIRST data row into the LABEL header band
      // (task #883). AG Grid v32 has no `headerKeyboardNavigation` toggle, and
      // its native header keyboard nav jumps ArrowUp@row0 to the WHOLE 3-band
      // header cell. `suppressKeyboardEvent` runs BEFORE AG Grid's own cell
      // navigation, so returning true here lets us redirect focus to the label
      // band (the row directly above) instead. Editing and all other keys are
      // left to AG Grid's normal handling.
      suppressKeyboardEvent: (p: any) => {
        const ev = p.event
        if (!ev || p.editing) return false
        // Shift+Arrow = extend the box selection (Excel semantics) ────────────
        // Shift+Arrow moves the range's FOCUS by one cell with the anchor
        // pinned; Ctrl/Cmd+Shift+Arrow extends to the DATA EDGE in that
        // direction (first/last row, first/last column). Suppressed here (runs
        // BEFORE AG Grid's own navigation) so the grid never navigates on our
        // behalf — we move its focused cell explicitly afterwards. The resulting
        // `onCellFocused` (async, next macrotask) does NOT collapse the range:
        // its skip condition is "event cell === cellRange.focus", which our own
        // setFocusedCell echo always satisfies (see onCellFocused).
        if (
          ev.shiftKey &&
          (ev.key === 'ArrowUp' ||
            ev.key === 'ArrowDown' ||
            ev.key === 'ArrowLeft' ||
            ev.key === 'ArrowRight')
        ) {
          const row = p.node?.rowIndex
          const colId = p.column?.getColId?.()
          if (typeof row !== 'number' || row < 0 || !colId || colId === '__row__') return false
          const api = p.api
          if (!api) return false
          const cols = (api.getAllDisplayedColumns?.() ?? [])
            .map((c: any) => c.getColId())
            .filter((id: string) => id !== '__row__')
          const order = cols.length > 0 ? cols : cellRange.colOrder
          const lastRow = (api.getDisplayedRowCount?.() ?? 1) - 1
          // Collapsed (no range / single cell) → the focused cell becomes the
          // anchor; an existing rectangle keeps its anchor and extends `focus`.
          const collapsed = cellRange.isEmpty() || cellRange.isSingleCell(row, colId)
          const from: CellAnchor = collapsed
            ? { row, colId }
            : cellRange.focus ?? { row, colId }
          const ci = order.indexOf(from.colId)
          const toEdge = ev.ctrlKey || ev.metaKey
          const clampCol = (i: number) => order[Math.max(0, Math.min(i, order.length - 1))] ?? from.colId
          const to: CellAnchor =
            ev.key === 'ArrowDown'
              ? { row: toEdge ? lastRow : Math.min(from.row + 1, lastRow), colId: from.colId }
              : ev.key === 'ArrowUp'
                ? { row: toEdge ? 0 : Math.max(from.row - 1, 0), colId: from.colId }
                : ev.key === 'ArrowRight'
                  ? { row: from.row, colId: clampCol(toEdge ? order.length - 1 : ci + 1) }
                  : { row: from.row, colId: clampCol(toEdge ? 0 : ci - 1) }
          // Already at the edge (nothing to extend): Excel no-op semantics, but
          // do NOT return false — the grid's browser-focused cell can LAG behind
          // cellRange.focus after a large Ctrl+Shift jump (virtualized rows +
          // ensureIndexVisible scroll re-render asynchronously, and the keydown
          // is delivered to the PRE-scroll cell). A native move from that stale
          // cell would corrupt the rectangle (glue collapses to it). Suppress
          // and re-assert our focus instead.
          if (to.row === from.row && to.colId === from.colId) {
            setTimeout(() => {
              if (!api.isDestroyed?.()) api.setFocusedCell(from.row, from.colId)
            }, 0)
            return true
          }
          if (collapsed) cellRange.start({ row, colId }, order)
          cellRange.extend(to)
          // The extension's landing cell is an explicit selection → arm it for
          // type-to-edit (select-first model, task #842).
          cellRange.armEditCell(to.row, to.colId)
          // Scroll to the new focus and move AG Grid's native focus border. The
          // async `onCellFocused` echo of this call is skipped by the
          // focus-equality gate in onCellFocused (event cell === range focus).
          api.ensureIndexVisible(to.row)
          const colObj = api.getColumn?.(to.colId)
          if (colObj) api.ensureColumnVisible(colObj)
          api.setFocusedCell(to.row, to.colId)
          // Re-assert once the virtualized scroll settles: ensureIndexVisible on
          // a far row re-renders rows asynchronously and the browser focus (the
          // cell the NEXT keydown is delivered to) can stay on the pre-scroll
          // cell — the deferred second call re-syncs it so native navigation
          // (plain ArrowDown) continues from the new focus, not the stale one.
          setTimeout(() => {
            if (!api.isDestroyed?.()) api.setFocusedCell(to.row, to.colId)
          }, 0)
          return true
        }
        if (ev.key === 'ArrowUp' && !ev.shiftKey && (p.node?.rowIndex ?? -1) === 0) {
          ev.preventDefault()
          const colId = p.column?.getColId?.()
          if (!colId) return false
          const cols = (p.api?.getAllDisplayedColumns?.() ?? [])
            .map((c: any) => c.getColId())
            .filter((id: string) => id !== '__row__')
          const order = cols.length > 0 ? cols : cellRange.colOrder
          // Selection rectangle jumps to the label band (row directly above).
          cellRange.start({ row: HEADER_ROW['label'], colId }, order)
          // Move real DOM focus onto the label band so consecutive ArrowUp/Down
          // presses keep stepping band-by-band (handled in ColumnHeader).
          const el = document.querySelector(
            `[data-band-field="label"][data-band-col="${CSS.escape(colId)}"]`,
          ) as HTMLElement | null
          focusBand(el)
          return true
        }
        // select-first for type-to-edit (parity with the header's "select-first"
        // model, task #842): a printable keystroke only STARTS editing when the
        // focused cell has been EDIT-ARMED (explicitly selected via click or
        // arrow-nav). On an un-armed cell the keystroke merely SELECTS it (and
        // arms it) so the NEXT keystroke edits — this stops a single press from
        // entering edit mode on a cell the user has not explicitly selected (e.g.
        // the grid's initial auto-focus, or focus left after an Escape). IME
        // composition events are excluded (isComposing / keyCode 229) so an active
        // input-method session is never swallowed.
        const isPrintable =
          ev.key.length === 1 &&
          !ev.ctrlKey &&
          !ev.metaKey &&
          !ev.altKey &&
          !(ev as KeyboardEvent).isComposing &&
          (ev as KeyboardEvent).keyCode !== 229
        if (isPrintable) {
          const row = p.node?.rowIndex
          const colId = p.column?.getColId?.()
          if (typeof row === 'number' && row >= 0 && colId && colId !== '__row__') {
            if (!cellRange.isEditArmed(row, colId)) {
              ev.preventDefault()
              const cols = (p.api?.getAllDisplayedColumns?.() ?? [])
                .map((c: any) => c.getColId())
                .filter((id: string) => id !== '__row__')
              const order = cols.length > 0 ? cols : cellRange.colOrder
              cellRange.start({ row, colId }, order)
              cellRange.armEditCell(row, colId)
              return true
            }
          }
        }
        return false
      },
    }))
    return [rowHeader, ...dataCols]
  }, [dataset, setColumnMeta, docId, derivedColWidth])

  /**
   * Called by the custom cell editor (context). Persists the cell value and its
   * LaTeX flag. Text is preserved even in numeric columns — a non-numeric entry
   * stays as a string (plotting parses it to NaN and skips it), so the table
   * supports free-text input in any column.
   */
  const onCellCommit = useCallback(
    (colId: string, rowIndex: number, plain: string, isLatex: boolean) => {
      const col = dataset?.columns.find((c) => c.id === colId)
      const trimmed = plain.trim()
      let val: number | string
      if (trimmed === '') val = NaN
      else if (col?.type === 'number') {
        const n = Number(trimmed)
        val = Number.isFinite(n) ? n : trimmed
      } else {
        val = trimmed
      }
      setCell(docId, colId, rowIndex, val)
      setCellLatex(docId, colId, rowIndex, isLatex)
      eventBus.emit('data:updated', { sheetId: docId, colIds: [colId] })
    },
    [docId, dataset, setCell, setCellLatex]
  )

  const onCellValueChanged = (e: CellValueChangedEvent) => {
    // Plain-text edits that go through AG Grid's default path (non-TeX cells).
    const rowIndex = (e.data as { __row: number }).__row
    setCell(docId, e.colDef.field as string, rowIndex, e.newValue)
    eventBus.emit('data:updated', { sheetId: docId, colIds: [e.colDef.field as string] })
  }

  // Shared dialog setup for a picked / dropped set of files: preview the first
  // one, keep them all for the batch path (one new sheet per file on confirm),
  // and open the dialog with extension-based delimiter defaults.
  const loadFilesIntoImport = (files: File[]) => {
    if (files.length === 0) return
    setBatchFiles(files.length > 1 ? files : null)
    const file = files[0]
    const reader = new FileReader()
    reader.onload = () => {
      setImportTextRaw(String(reader.result ?? ''))
      // Sensible defaults based on file extension.
      const ext = file.name.toLowerCase().split('.').pop() ?? ''
      if (ext === 'tsv' || ext === 'tab') {
        setDelimMode('tab')
        setDelimCustom('\t')
      } else if (ext === 'txt' || ext === 'dat' || ext === 'prn') {
        setDelimMode('space')
        setDelimCustom(' ')
      } else {
        setDelimMode('comma')
        setDelimCustom(',')
      }
      setSkipRows(0)
      setTitleRow(0)
      setUnitRow(0)
      setLabelRow(0)
      setNoteRowsText('')
      setImportOpen(true)
    }
    reader.readAsText(file)
  }

  const onImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    if (files.length === 0) return
    loadFilesIntoImport(files)
    e.target.value = ''
  }

  const confirmImport = async () => {
    // Batch path: one new sheet per picked file, the confirmed settings
    // applied to each; then open & select the last imported sheet.
    if (batchFiles && batchFiles.length > 1) {
      const files = batchFiles
      const tempDocId = dropTempDocIdRef.current
      setImportOpen(false)
      setBatchFiles(null)
      setImportTextRaw('')
      setNoteRowsText('')
      dropTempDocIdRef.current = null
      dropNamesRef.current = []
      let ok = 0
      let lastDoc: ProjectDoc | null = null
      for (const f of files) {
        try {
          const text = await f.text()
          // Naming matches the App.tsx drag-drop path (`Data - <file name>`).
          const doc = addDoc('sheet', sanitizeDocName(`Data - ${f.name}`))
          importText(doc.id, text, importOpts)
          lastDoc = doc
          ok++
        } catch (err) {
          console.error(`[DataViewer] batch import failed for ${f.name}:`, err)
        }
      }
      if (lastDoc) {
        openDoc(lastDoc)
        requestSelectDoc(lastDoc.id)
      }
      // The mount sheet App created just to host this dialog is redundant now
      // (the batch made one sheet per file) — remove it.
      if (tempDocId && tempDocId !== lastDoc?.id) removeDoc(tempDocId)
      console.info(`[DataViewer] batch import: ${ok}/${files.length} file(s) imported`)
      return
    }
    if (!importTextRaw) return
    // Drop mode: never overwrite the sheet the dialog happens to sit on.
    // A single dropped file goes into the App-created mount sheet, or — when a
    // sheet tab was already active — into a NEW sheet named after the file.
    if (dropNamesRef.current.length > 0) {
      const tempId = dropTempDocIdRef.current
      const nm = dropNamesRef.current[0] ?? 'data'
      dropTempDocIdRef.current = null
      dropNamesRef.current = []
      let targetId = tempId
      if (!targetId) {
        const doc = addDoc('sheet', sanitizeDocName(`Data - ${nm}`))
        targetId = doc.id
        openDoc(doc)
        requestSelectDoc(doc.id)
      }
      importText(targetId, importTextRaw, importOpts)
      setImportOpen(false)
      setBatchFiles(null)
      setImportTextRaw('')
      setNoteRowsText('')
      return
    }
    importText(docId, importTextRaw, importOpts)
    setImportOpen(false)
    setBatchFiles(null)
    setImportTextRaw('')
    setNoteRowsText('')
  }

  // Cancel: clear the dialog; if App created a mount sheet just to host it,
  // remove that sheet again (the user backed out, so nothing was imported).
  const cancelImport = () => {
    const tempId = dropTempDocIdRef.current
    dropTempDocIdRef.current = null
    dropNamesRef.current = []
    setImportOpen(false)
    setBatchFiles(null)
    setImportTextRaw('')
    setNoteRowsText('')
    if (tempId) removeDoc(tempId)
  }

  const onExport = () => {
    const csv = exportCSV(docId)
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${dataset?.name.replace(/\s+/g, '_') ?? 'sheet'}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const toggleY = (id: string) =>
    setYSel((s) => {
      const next = s.includes(id) ? s.filter((x) => x !== id) : [...s, id]
      if (!next.includes(id)) {
        setErrCols((e) => {
          const n = { ...e }
          delete n[id]
          return n
        })
        // A deselected Y column keeps no label-column binding either.
        setLabelCols((e) => {
          const n = { ...e }
          delete n[id]
          return n
        })
      }
      return next
    })

  const toggleSide = (id: string) =>
    setYSide((s) => ({ ...s, [id]: s[id] === 'right' ? 'left' : 'right' }))

  const setErrCol = (id: string, errId: string) =>
    setErrCols((e) => ({ ...e, [id]: errId }))

  const setLabelCol = (id: string, colId: string) =>
    setLabelCols((e) => ({ ...e, [id]: colId }))

  const onPlot = () => {
    if (!dataset) return
    const setPlotCfg = useProjectStore.getState().setGraphPlot
    const tpl = tplId ? listTemplates().find((t) => t.id === tplId) : null
    if (dimension === '2d') {
      if (ySel.length === 0) return
      const cleanErr: Record<string, string> = {}
      for (const y of ySel) if (errCols[y]) cleanErr[y] = errCols[y]
      const cleanLbl: Record<string, string> = {}
      for (const y of ySel) if (labelCols[y]) cleanLbl[y] = labelCols[y]
      const hasLbl = Object.keys(cleanLbl).length > 0
      const xErr = xErrCol && xErrCol !== xSel ? xErrCol : undefined
      const graph = addGraphFromSheet(dataset.id, xSel, ySel, chart, ySide, cleanErr, '2d', undefined, undefined, xErr, hasLbl ? cleanLbl : undefined)
      let cfg: PlotConfig = {
        datasetId: dataset.id, xCol: xSel, yCols: ySel, chartType: chart,
        dimension: '2d', yAxisSide: ySide, errorCols: cleanErr,
        xErrorCol: xErr,
        labelCols: hasLbl ? cleanLbl : undefined,
        seriesDatasets: undefined,
        title: '', xLabel: '', yLabel: '', legend: true, grid: true,
        layerVis: {}, xLog, yLog, fitOverlay: null,
        stat: {
          binMethod: histMethod,
          bins: histMethod === 'fixed' ? histBins : undefined,
          norm: histNorm,
          showMean: boxMean,
          outliers: boxOutliers,
          errorType: barErr,
        },
      }
      if (tpl) cfg = applyTemplate(tpl, cfg)
      setPlotCfg(graph.id, cfg)
      openDoc(graph)
      // The project manager should follow: select + reveal the new graph
      // doc in the Explorer tree (#1362).
      useProjectStore.getState().requestSelectDoc(graph.id)
    } else {
      if (!ySel3d || !zSel) return
      const graph = addGraphFromSheet(
        dataset.id, xSel, [ySel3d], chart,
        undefined, undefined, '3d', zSel
      )
      let cfg: PlotConfig = {
        datasetId: dataset.id, xCol: xSel, yCols: [ySel3d], chartType: chart,
        dimension: '3d', zCol: zSel,
        title: '', xLabel: '', yLabel: '', legend: true, grid: true,
        layerVis: {},
      }
      if (tpl) cfg = applyTemplate(tpl, cfg)
      setPlotCfg(graph.id, cfg)
      openDoc(graph)
      useProjectStore.getState().requestSelectDoc(graph.id)
    }
  }

  const confirmFormula = () => {
    const r = addFormulaColumn(docId, formulaName, formulaExpr)
    if (!r.ok) {
      setFormulaError(r.error ?? 'Calculation failed')
      return
    }
    setShowFormula(false)
    setFormulaName('')
    setFormulaExpr('')
    setFormulaError('')
  }

  if (!dataset) {
    return <div style={{ color: 'var(--text-tertiary)', padding: 16 }}>{t('dataviewer.noData')}</div>
  }

  /** Displayed rows spanned by the box selection → stable storage row indices
   *  (sorted, de-duplicated). Empty when there is no box selection. */
  const rangeRowIndices = useCallback((): number[] => {
    if (cellRange.isEmpty()) return []
    const r0 = Math.min(cellRange.anchor!.row, cellRange.focus!.row)
    const r1 = Math.max(cellRange.anchor!.row, cellRange.focus!.row)
    const out: number[] = []
    for (let r = r0; r <= r1; r++) {
      const sr = (rowDataRef.current[r] as { __row?: number } | undefined)?.__row
      if (typeof sr === 'number' && sr >= 0) out.push(sr)
    }
    return [...new Set(out)].sort((a, b) => a - b)
  }, [])

  /** Column ids spanned by the box selection (data columns only, pinned
   *  `__row__` excluded). Empty when there is no box selection. */
  const rangeColIds = useCallback((): string[] => {
    if (cellRange.isEmpty()) return []
    const cA = cellRange.colOrder.indexOf(cellRange.anchor!.colId)
    const cB = cellRange.colOrder.indexOf(cellRange.focus!.colId)
    if (cA < 0 || cB < 0) return []
    return cellRange.colOrder
      .slice(Math.min(cA, cB), Math.max(cA, cB) + 1)
      .filter((id) => id !== '__row__')
  }, [])

  /** Delete the given storage row indices, honouring the skip-confirm pref and
   *  otherwise asking via the shared confirm dialog (same as the X shortcut). */
  const deleteRowsWithConfirm = useCallback(
    (indices: number[]) => {
      if (indices.length === 0) return
      if (getUserPrefs().skipDeleteConfirm) {
        removeRows(docId, indices)
        return
      }
      useDeleteConfirmStore.getState().request({
        title: t('dataviewer.deleteSelectedRows'),
        message: t('confirm.deleteRowsBody').replace('{count}', String(indices.length)),
        onConfirm: () => {
          removeRows(docId, indices)
        },
      })
    },
    [docId, removeRows, t],
  )

  // Right-click on a cell → context menu with Delete selected rows / columns.
  const [cellCtx, setCellCtx] = useState<{ x: number; y: number; row?: number; colId?: string; headerBand?: HeaderBand } | null>(null)
  const cellCtxRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!cellCtx) return
    const onDown = (e: MouseEvent) => {
      if (cellCtxRef.current && !cellCtxRef.current.contains(e.target as Node)) setCellCtx(null)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCellCtx(null) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [cellCtx])
  // Reset the right-click guard when the context menu CLOSES — NOT inside
  // onContextMenu itself. AG Grid may fire onCellFocused (the handler that glues
  // the blue range back to a single focused cell) *asynchronously, AFTER*
  // onContextMenu. If we cleared the guard inside onContextMenu, that deferred
  // focus would no longer see the "this came from a right-click" flag and would
  // collapse the box selection down to one cell. Resetting only on menu-close —
  // which happens well after the right-click gesture's focus has fired — keeps
  // the box intact during the click AND prevents the flag lingering into a later
  // left-click navigation.
  useEffect(() => {
    if (!cellCtx) rightClickRef.current = false
  }, [cellCtx])

  const ctxDeleteRows = () => {
    const idx = rangeRowIndices()
    const list = idx.length > 0 ? idx : (typeof cellCtx?.row === 'number' ? [cellCtx.row] : [])
    const rows = list
      .map((r) => (rowDataRef.current[r] as { __row?: number } | undefined)?.__row)
      .filter((v): v is number => typeof v === 'number' && v >= 0)
    setCellCtx(null)
    deleteRowsWithConfirm(rows)
  }
  const ctxDeleteCols = () => {
    const ids = rangeColIds()
    const list = ids.length > 0 ? ids : (cellCtx?.colId && cellCtx.colId !== '__row__' ? [cellCtx.colId] : [])
    if (list.length === 0 || list.length >= (dataset?.columns.length ?? 0)) {
      setCellCtx(null)
      return // never delete the last remaining column
    }
    removeColumns(docId, list)
    cellRange.clear()
    setCellCtx(null)
  }

  /** Storage index of the right-clicked row (or first box-selected row),
   *  or -1 when the click was on a header cell. */
  const ctxRowIndex = (): number => {
    const rows = rangeRowIndices()
    if (rows.length > 0) return rows[0]
    if (typeof cellCtx?.row === 'number') {
      const sr = (rowDataRef.current[cellCtx.row] as { __row?: number } | undefined)?.__row
      if (typeof sr === 'number' && sr >= 0) return sr
    }
    return -1
  }
  /** Storage index of the right-clicked column (or first box-selected
   *  column), or -1 when the click was on a row-number cell / no column. */
  const ctxColIndex = (): number => {
    const ids = rangeColIds()
    const colId = ids.length > 0 ? ids[0] : (cellCtx?.colId && cellCtx.colId !== '__row__' ? cellCtx.colId : undefined)
    if (!colId || !dataset) return -1
    return dataset.columns.findIndex((c) => c.id === colId)
  }
  const ctxInsertRowAt = (pos: 'above' | 'below') => {
    const ds = useDatasetStore.getState().datasets[docId]
    const total = ds?.columns[0]?.values.length ?? 0
    const r = ctxRowIndex()
    const at = r >= 0 ? (pos === 'above' ? r : r + 1) : total // header/no-cell → append at end
    insertRows(docId, at, 1)
    cellRange.clear()
    setCellCtx(null)
  }
  const ctxInsertColAt = (pos: 'left' | 'right') => {
    const ds = useDatasetStore.getState().datasets[docId]
    const total = ds?.columns.length ?? 0
    const ci = ctxColIndex()
    const at = ci >= 0 ? (pos === 'left' ? ci : ci + 1) : total // row-number cell / no col → append at end
    insertColumn(docId, at)
    cellRange.clear()
    setCellCtx(null)
  }

  /** Right-click target block: the box-selected range when present, otherwise
   *  the single right-clicked cell. Returns storage row indices + col ids. */
  const ctxTarget = (): { rows: number[]; cols: string[] } | null => {
    const rows = rangeRowIndices()
    const cols = rangeColIds()
    if (rows.length > 0 && cols.length > 0) return { rows, cols }
    const r = typeof cellCtx?.row === 'number'
      ? (rowDataRef.current[cellCtx.row] as { __row?: number } | undefined)?.__row
      : undefined
    const c = cellCtx?.colId && cellCtx.colId !== '__row__' ? cellCtx.colId : undefined
    if (typeof r === 'number' && r >= 0 && c) return { rows: [r], cols: [c] }
    return null
  }

  /** Text of a single header band (T/U/L) for a column — used when right-
   *  clicking a single header cell (no box selection) to copy / cut it. */
  const headerBandText = (
    col: { name: string; unit?: string; label?: string } | undefined,
    band: HeaderBand
  ): string => (col == null ? '' : band === 'name' ? col.name : band === 'unit' ? (col.unit ?? '') : (col.label ?? ''))

  /** Paste a TSV/plain `text` block into the SELECTED header bands (T/U/L) of
   *  the SELECTED data columns. Each clipboard row maps onto a band (top→bottom
   *  in BAND_ORDER); each clipboard column maps onto a selected data column
   *  (left→right). Shared by the right-click menu (ctxPaste) AND the keyboard
   *  Ctrl/Cmd+V handler (onDocPaste), so header paste behaves identically
   *  whether invoked by menu or shortcut. */
  const pasteHeader = (text: string) => {
    if (!dataset || !docId) return
    const norm = text.replace(/\r\n/g, '\n')
    const lines = norm.split('\n').filter((l, i, arr) => l.trim() !== '' || arr.length === 1)
    const first = lines[0] ?? ''
    const delim = first.includes('\t') ? '\t' : first.includes(',') ? ',' : first.includes(';') ? ';' : null
    const grid = stripEmptyEdgeColumns(
      delim ? lines.map((l) => l.split(delim).map((c) => c.trim())) : lines.map((l) => [l.trim()]),
    )
    if (grid.length === 0 || grid[0].length === 0) return

    // Paste WRITES THE WHOLE clipboard (like data-cell pasteRange) starting at the
    // selection's TOP-LEFT — we do NOT truncate to the selection size. Rows map
    // onto the three header bands then spill into the body; columns are
    // auto-expanded (Excel-like) to fit the clipboard width. Header-band writes
    // go through `pasteHeaderRange`; body writes through `pasteRange` (which also
    // extends columns with type inference).
    const a = cellRange.anchor
    const f = cellRange.focus
    const cols = gridApiRef.current?.getAllDisplayedColumns?.() ?? []
    let order: string[] = cols.map((c: any) => c.getColId()).filter((id: string) => id !== '__row__')
    if (order.length === 0) order = dataset.columns.map((c) => c.id)

    let anchorRow = -1
    let startColId: string | null = null
    if (cellRange.hasHeaderRows() && a) {
      // Box-selection: paste from the rectangle's TOP-LEFT so the drag
      // direction (up/down) does not shift the paste origin. Bands are negative
      // rows ordered top→bottom as name(-3) → unit(-2) → label(-1), so the top
      // band is the SMALLEST (most-negative) row value → use Math.min.
      anchorRow = Math.min(a.row, f?.row ?? a.row)
      const ai = order.indexOf(a.colId)
      const fi = f ? order.indexOf(f.colId) : -1
      startColId = ai >= 0 && fi >= 0 ? order[Math.min(ai, fi)] : a.colId
    } else if (cellCtx?.headerBand) {
      anchorRow = HEADER_ROW[cellCtx.headerBand]
      startColId = cellCtx.colId ?? null
    }
    // Map the anchor's negative row to its band index in BAND_ORDER.
    let startBandIdx = 0
    for (let i = 0; i < BAND_ORDER.length; i++) {
      if (HEADER_ROW[BAND_ORDER[i]] === anchorRow) {
        startBandIdx = i
        break
      }
    }
    let startColIdx = startColId ? order.indexOf(startColId) : 0
    if (startColIdx < 0) return

    // Split clipboard rows into the three header bands (top→bottom) and any
    // overflow body rows (starting at data row 0, directly below the header).
    const bandRows: { band: HeaderBand; row: string[] }[] = []
    const bodyGrid: string[][] = []
    for (let r = 0; r < grid.length; r++) {
      const bandIdx = startBandIdx + r
      if (bandIdx >= 0 && bandIdx < BAND_ORDER.length) {
        bandRows.push({ band: BAND_ORDER[bandIdx], row: grid[r] })
      } else if (bandIdx >= BAND_ORDER.length) {
        // Clipboard rows beyond the three header bands spill into the BODY,
        // starting at data row 0 (the header sits directly above row 0). This
        // makes pasting a whole table at the title band fill T/U/L first and
        // then the data rows.
        const bodyRow = bandIdx - BAND_ORDER.length
        bodyGrid[bodyRow] = grid[r]
      }
      // bandIdx < 0 (a box selection anchored above the header) → skip.
    }

    // Auto-expand columns to fit the whole clipboard width (Excel-like): a wide
    // table paste creates the missing columns instead of truncating them. The
    // body paste (`pasteRange`) infers each new column's type from its data, so
    // when body rows exist we let it create the columns first; if the header is
    // still wider than the body, top up with `addColumns`. A pure-header paste
    // (no body rows) just expands with `addColumns`.
    const maxCols = grid.reduce((m, row) => Math.max(m, row.length), 0)
    const needed = startColIdx + maxCols
    const colIds = () =>
      (useDatasetStore.getState().datasets[docId]?.columns ?? []).map((c: any) => c.id)
    if (needed > order.length) {
      if (bodyGrid.length > 0) {
        // Writes body data AND extends columns (correct inferred types).
        pasteRange(docId, 0, startColIdx, bodyGrid)
        order = colIds()
        if (startColId) {
          const ni = order.indexOf(startColId)
          if (ni >= 0) startColIdx = ni
        }
        if (order.length < needed) {
          useDatasetStore.getState().addColumns(docId, needed - order.length)
          order = colIds()
          if (startColId) {
            const ni = order.indexOf(startColId)
            if (ni >= 0) startColIdx = ni
          }
        }
      } else {
        useDatasetStore.getState().addColumns(docId, needed - order.length)
        order = colIds()
        if (startColId) {
          const ni = order.indexOf(startColId)
          if (ni >= 0) startColIdx = ni
        }
      }
    } else if (bodyGrid.length > 0) {
      pasteRange(docId, 0, startColIdx, bodyGrid)
    }

    // Now that every target column exists, write the header bands for the full
    // width (including any just-created columns).
    const headerPatches: { colId: string; band: HeaderBand; text: string }[] = []
    for (const { band, row } of bandRows) {
      for (let c = 0; c < row.length; c++) {
        const colId = order[startColIdx + c]
        if (!colId) break
        headerPatches.push({ colId, band, text: row[c] })
      }
    }
    pasteHeaderRange(docId, headerPatches)
    cellRange.clear()
    setCellCtx(null)
  }

  /** Clear the text of the selected header bands (used by Cut). */
  const clearHeaderBands = (cols: string[], bands: HeaderBand[]) => {
    // Bundle into ONE undo step via pasteHeaderRange (empty text), instead of
    // one setColumnMeta per cell (which would push N undo steps).
    const patches = cols.flatMap((colId) => bands.map((band) => ({ colId, band, text: '' })))
    pasteHeaderRange(docId, patches)
  }

  /** Copy the box-selected block (or the right-clicked cell) as TSV text. Works
   *  for BOTH the body and the header bands, because they share one `cellRange`. */
  const ctxCopy = async () => {
    let tsv = buildRangeTsv(gridApiRef.current)
    if (tsv == null) {
      if (cellCtx?.headerBand && cellCtx?.colId) {
        // Single header cell right-clicked: copy just that band's text.
        const col = dataset?.columns.find((c) => c.id === cellCtx.colId)
        tsv = headerBandText(col, cellCtx.headerBand)
      } else {
        const tgt = ctxTarget()
        if (!tgt || !dataset) return
        const col = dataset.columns.find((c) => c.id === tgt.cols[0])
        const v = col?.values[tgt.rows[0]]
        tsv = v == null ? '' : String(v)
      }
    }
    try { await navigator.clipboard?.writeText(tsv) } catch { /* clipboard unavailable */ }
    setCellCtx(null)
  }

  /** Cut: copy the block, then clear its content (single undo step). For the
   *  header this clears the T/U/L band text (via setColumnMeta); for the body
   *  it clears the cell values (via fillCells). */
  /** Select the entire grid (header bands + all body rows) as one rectangle —
   *  the right-click-menu counterpart of Ctrl/Cmd+A. */
  const ctxSelectAll = () => {
    const api = gridApiRef.current
    if (!api || api.isDestroyed?.()) return
    const order = (api.getAllDisplayedColumns?.() ?? [])
      .map((c: any) => c.getColId())
      .filter((id: string) => id !== '__row__')
    if (order.length === 0) return
    const lastRow = (api.getDisplayedRowCount?.() ?? 0) - 1
    if (lastRow < 0) return
    cellRange.selectAll(
      { row: HEADER_ROW.name, colId: order[0] },
      { row: lastRow, colId: order[order.length - 1] },
      order,
    )
    setCellCtx(null)
  }

  const ctxCut = async () => {
    // Header vs body is decided from the ACTUAL target, not a possibly-stale
    // global selection: a leftover header selection must not route a body-cell
    // cut into the header-clear branch (which would leave the data untouched).
    const hasBox = !cellRange.isEmpty()
    const isHeader = (hasBox && cellRange.hasHeaderRows()) || !!cellCtx?.headerBand
    let tsv = buildRangeTsv(gridApiRef.current)
    if (tsv == null) {
      if (cellCtx?.headerBand && cellCtx?.colId) {
        const col = dataset?.columns.find((c) => c.id === cellCtx.colId)
        tsv = headerBandText(col, cellCtx.headerBand)
      } else {
        const tgt = ctxTarget()
        if (!tgt || !dataset) return
        const col = dataset.columns.find((c) => c.id === tgt.cols[0])
        const v = col?.values[tgt.rows[0]]
        tsv = v == null ? '' : String(v)
      }
    }
    try { await navigator.clipboard?.writeText(tsv) } catch { /* clipboard unavailable */ }
    if (isHeader) {
      const cols = hasBox ? rangeColIds() : cellCtx?.colId ? [cellCtx.colId] : []
      const bands = hasBox
        ? cellRange.rangeHeaderBands()
        : cellCtx?.headerBand
          ? [cellCtx.headerBand]
          : []
      if (cols.length > 0 && bands.length > 0) clearHeaderBands(cols, bands)
    } else {
      // Body cut: clear the box selection, the right-clicked single cell, or
      // (keyboard cut) the focused cell.
      let tgt = hasBox ? ctxTarget() : null
      if (!tgt) {
        const r = typeof cellCtx?.row === 'number'
          ? (rowDataRef.current[cellCtx.row] as { __row?: number } | undefined)?.__row
          : undefined
        const c = cellCtx?.colId && cellCtx.colId !== '__row__' ? cellCtx.colId : undefined
        if (typeof r === 'number' && r >= 0 && c) {
          tgt = { rows: [r], cols: [c] }
        } else if (!cellCtx) {
          // Keyboard cut with no right-click context: fall back to the focused cell.
          const fc = gridApiRef.current?.getFocusedCell?.() as
            | { rowIndex?: number; column?: { getColId?: () => string } }
            | undefined
          const fr = typeof fc?.rowIndex === 'number' ? fc.rowIndex : undefined
          const fcol = fc?.column?.getColId?.()
          const sr = typeof fr === 'number' ? (rowDataRef.current[fr] as { __row?: number } | undefined)?.__row : undefined
          if (typeof sr === 'number' && sr >= 0 && fcol && fcol !== '__row__') tgt = { rows: [sr], cols: [fcol] }
        }
      }
      if (!tgt) { setCellCtx(null); return }
      const cells: Array<{ row: number; col: string; value: number | string }> = []
      for (const r of tgt.rows) for (const c of tgt.cols) cells.push({ row: r, col: c, value: '' })
      fillCells(docId, cells)
    }
    cellRange.clear()
    setCellCtx(null)
  }

  /** Build a TSV string from the current box-selected cell rectangle so the
   *  user can Ctrl/Cmd+C it into Excel / Sheets / another app. Works for BOTH
   *  the body rows and the header bands (Title / Unit / Label) — because the
   *  header bands live in the SAME `cellRange` rectangle as the body (mapped to
   *  negative row numbers), the copy output is a single contiguous TSV block:
   *  the selected header bands are emitted first (top→bottom), then the body
   *  rows in displayed (sorted/filtered) order; the row-index column becomes a
   *  1-based line number. Returns null when nothing is selected. */
  function buildRangeTsv(api: any): string | null {
    if (cellRange.isEmpty() || !dataset) return null
    const cols = (api.getAllDisplayedColumns?.() ?? []) as any[]
    const a = cellRange.anchor!
    const f = cellRange.focus!
    const idxA = cols.findIndex((c: any) => c.getColId() === a.colId)
    const idxF = cols.findIndex((c: any) => c.getColId() === f.colId)
    if (idxA < 0 || idxF < 0) return null
    const c0 = Math.min(idxA, idxF)
    const c1 = Math.max(idxA, idxF)
    const r0 = Math.min(a.row, f.row)
    const r1 = Math.max(a.row, f.row)
    const lines: string[] = []
    // Header bands that fall inside the selection (negative rows) go first, so
    // the copied block reads top→bottom like a real sheet.
    if (cellRange.hasHeaderRows()) {
      for (const band of cellRange.rangeHeaderBands()) {
        const cells: string[] = []
        for (let ci = c0; ci <= c1; ci++) {
          const colId = cols[ci].getColId()
          if (colId === '__row__') continue
          const col = dataset.columns.find((c) => c.id === colId)
          const v = col == null ? '' : band === 'name' ? col.name : band === 'unit' ? col.unit ?? '' : col.label ?? ''
          cells.push(v == null ? '' : String(v))
        }
        lines.push(cells.join('\t'))
      }
    }
    api.forEachNode?.((node: any) => {
      const ri = node.rowIndex
      if (typeof ri !== 'number' || ri < r0 || ri > r1) return
      const row = node.data as Record<string, unknown> | undefined
      const cells: string[] = []
      for (let ci = c0; ci <= c1; ci++) {
        const colId = cols[ci].getColId()
        const v = colId === '__row__' ? ri + 1 : row ? row[colId] : ''
        cells.push(v == null ? '' : String(v))
      }
      lines.push(cells.join('\t'))
    })
    // Ctrl+click discrete cells (task #1290) are appended as one row each, in
    // toggle order. Cells already inside the rectangle were emitted above —
    // skip them (test the RAW rect bounds; inRange now includes the extras).
    for (const ex of cellRange.getCtrlCells()) {
      const ci = cols.findIndex((c: any) => c.getColId() === ex.colId)
      if (ci < 0) continue
      if (ex.row >= r0 && ex.row <= r1 && ci >= c0 && ci <= c1) continue
      const colId = cols[ci].getColId()
      if (colId === '__row__') continue
      const col = dataset.columns.find((c) => c.id === colId)
      if (ex.row < 0) {
        // A header-band extra: resolve its band text the same way as above.
        const band = (Object.keys(HEADER_ROW) as HeaderBand[]).find((b) => HEADER_ROW[b] === ex.row)
        const v = col == null || !band ? '' : band === 'name' ? col.name : band === 'unit' ? col.unit ?? '' : col.label ?? ''
        lines.push(v == null ? '' : String(v))
      } else {
        const node = api.getDisplayedRowAtIndex?.(ex.row)
        const row = node?.data as Record<string, unknown> | undefined
        const v = row ? row[colId] : ''
        lines.push(v == null ? '' : String(v))
      }
    }
    return lines.length > 0 ? lines.join('\n') : null
  }

  const gridTheme = theme === 'dark' ? 'ag-theme-quartz-dark' : 'ag-theme-quartz'
  const is3d = dimension === '3d'

  const toolbar: ReactNode = (
    <>
      <span className="module-label">DataViewer</span>
      <strong style={{ fontSize: 13 }}>{dataset.name}</strong>
      <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        {t('dataviewer.colsRows').replace('{cols}', String(dataset.columns.length)).replace('{rows}', String(rowData.length))}
      </span>
      <div className="fill" />
      <button type="button" className="icon-btn" onClick={() => fileRef.current?.click()} title={t('dataviewer.importData')} aria-label={t('dataviewer.importData')}>
        <Download size={16} />
      </button>
      <ExportButton
        title={t('dataviewer.export')}
        items={[{ key: 'csv', label: 'CSV' }]}
        onSelect={() => onExport()}
      />
      <input
        ref={fileRef}
        type="file"
        // No `accept` restriction: on macOS a MIME-type filter grays out files
        // whose type the OS can't resolve, making most data files look disabled.
        // Any delimited text can be opened here — the import dialog's live
        // preview validates the parse, so the picker stays permissive.
        hidden
        multiple
        onChange={onImportFile}
      />
    </>
  )

  // Bulk add (multiple rows / columns) popover state
  const [bulkTarget, setBulkTarget] = useState<'cols' | 'rows' | null>(null)
  const [bulkCount, setBulkCount] = useState(5)
  // Wrapper ref for the Add-rows / Add-columns button group (hosts the
  // right-click "add N" popover; outside-click dismiss handled below).
  const insertRef = useRef<HTMLDivElement>(null)

  // Page panel (status-bar "页面" button): shows rows/cols shown, decimals,
  // and the data note. Editing the note / decimals writes to the dataset.
  // `dataset` is declared near the top of the component (line ~63).
  const note = dataset?.note ?? ''
  const decimals = dataset?.decimals ?? null
  const [pageOpen, setPageOpen] = useState(false)
  const [noteDraft, setNoteDraft] = useState(note)
  useEffect(() => { setNoteDraft(note) }, [note])
  const setNoteCb = useDatasetStore((s) => s.setNote)
  // Persist the note on unmount (switching away from this DataViewer tab
  // unmounts it via <DataViewer key={docId}>). Without this, a draft that was
  // never blurred would be lost when the component tears down. The store write
  // is cheap; the .ctt file is still saved on demand via the normal Save action.
  const noteDraftRef = useRef(noteDraft)
  noteDraftRef.current = noteDraft
  useEffect(() => {
    const id = docId
    return () => {
      const ds = useDatasetStore.getState().datasets[id]
      if (ds && ds.note !== noteDraftRef.current) {
        setNoteCb(id, noteDraftRef.current)
      }
    }
  }, [docId, setNoteCb])
  const setDecimalsCb = useDatasetStore((s) => s.setDecimals)
  const setRowsShownCb = useDatasetStore((s) => s.setRowsShown)
  const setColsShownCb = useDatasetStore((s) => s.setColsShown)
  const gridApiRef = useRef<any>(null)
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout>>()

  // True while a formula "pointing" drag (🎯 mode → mouse down on a cell → drag
  // → mouse up) is in progress. Lets the capture-phase move/up handlers know the
  // current gesture is a range-pick, not a normal box select.
  const pointingDragRef = useRef(false)

  // Click-vs-drag tracking so a single click edits a cell while a
  // mousedown+drag still draws a box (range) selection. AG Grid's own
  // `singleClickEdit` cannot be used here — it opens the editor on mousedown
  // and would steal the drag needed to start a range selection. So we defer the
  // box-selection anchor until the pointer actually crosses into another cell,
  // and only start editing on a clean click (mousedown + mouseup, no drag).
  const mouseDownRef = useRef(false)
  const cellDragRef = useRef(false)
  const pendingEditRef = useRef<{ row: number; colId: string; order: string[] } | null>(null)
  // Deferred box-selection anchor: set on body mousedown, PROMOTED into a real
  // rectangle only once the pointer crosses into a DIFFERENT cell while the
  // button is still held (see onCellMouseOver). We deliberately do NOT call
  // cellRange.beginDrag() on mousedown — doing so made the drag "active" for
  // the whole press and let a plain click (incl. a click that opens the editor)
  // slip into box-select mode. A click never crosses a cell, so it never starts.
  const pendingAnchorRef = useRef<{ row: number; colId: string; order: string[] } | null>(null)
  // True between a right-button mousedown and the moment its context menu is
  // resolved. Used so onCellFocused (which AG Grid fires on the right-clicked
  // cell) does NOT collapse an existing box selection down to that single cell
  // — a right-click in box mode must keep the whole range so the menu can act
  // on it (Excel behaviour). Reset on every press (left clears it).
  const rightClickRef = useRef(false)
  // A range (box) selection only begins once the pointer has ACTUALLY MOVED
  // while the button is held — detected by the distance from the mousedown
  // point exceeding DRAG_THRESHOLD_PX. A plain click (no movement, or only a
  // sub-pixel jitter) never travels far enough, so it can never start a box
  // selection. This is what stops a single click from entering box-select mode
  // (fixes the "data box selects on its own" / "click enters box mode" reports)
  // and mirrors the header band's own drag-vs-click detection (ColumnHeader).
  const DRAG_THRESHOLD_PX = 4
  const downPosRef = useRef<{ x: number; y: number } | null>(null)
  // Modifier keys held at the last PHYSICAL mousedown, captured synchronously
  // in the window capture phase (task #1290). onCellFocused's AG Grid event
  // does NOT reliably carry the modifier (its `event` is a focus-ish event
  // without shiftKey/ctrlKey for mouse-initiated focus), yet the modifier
  // click MUST NOT collapse the selection in that handler. Reading this ref
  // covers both flush orderings: the async onCellFocused may fire before OR
  // after the window mouseup (AG Grid's batched event queue — see #1286), so
  // the ref is deliberately NOT cleared on mouseup; a 600 ms freshness window
  // keeps a stale value from suppressing a later keyboard-driven collapse.
  // Consumed (nulled) by the modifier gate when it actually fires.
  const mouseModRef = useRef<{ shift: boolean; ctrl: boolean; meta: boolean; t: number } | null>(null)
  useEffect(() => {
    const md = (e: MouseEvent) => {
      mouseModRef.current = { shift: e.shiftKey, ctrl: e.ctrlKey, meta: e.metaKey, t: Date.now() }
    }
    window.addEventListener('mousedown', md, true)
    return () => window.removeEventListener('mousedown', md, true)
  }, [])

  // ── Box-selection auto-scroll past the viewport edge ───────────────────────
  // When the pointer leaves the grid viewport during a box drag, scroll the grid
  // in the pointer's direction and keep extending the selection to the now-visible
  // edge cell — so you can select a block larger than the screen by dragging the
  // pointer outside the grid (Excel/Sheets behaviour). A single rAF loop runs
  // only while a box drag is active.
  const lastMouseRef = useRef<{ x: number; y: number } | null>(null)
  const autoScrollRAFRef = useRef<number | null>(null)
  // Tracks whether a cell editor is CURRENTLY open, so onCellKeyDown can tell a
  // genuine "Escape on a focused (not editing) cell" (→ clear selection) apart
  // from "Escape while editing" (→ the editor owns it and must KEEP the
  // selection, task #842).
  const editingRef = useRef(false)

  // Excel-style paste: Ctrl/Cmd+V fills the 2-D clipboard block starting at
  // the focused cell (single undo step via pasteRange). Rows/columns are
  // extended as needed; the delimiter is auto-detected (tab > comma > semicolon).
  // Drop fully-empty LEADING and TRAILING columns from a parsed paste grid.
  // A column empty in EVERY row is almost always a copy artifact (the source
  // selection grabbed one extra blank column in Excel, or the leftmost source
  // column is blank), and leaving it in shifts the real data right by one —
  // which surfaces as "the first column is empty" after pasting. Interior empty
  // columns are kept (they may be intentional spacers / grouped-header columns).
  const stripEmptyEdgeColumns = (grid: string[][]): string[][] => {
    if (grid.length === 0) return grid
    const nCols = Math.max(1, ...grid.map((r) => r.length))
    const colEmpty = (c: number) => grid.every((r) => !(r[c] ?? '').trim())
    let lead = 0
    while (lead < nCols && colEmpty(lead)) lead++
    let trail = nCols
    while (trail > lead && colEmpty(trail - 1)) trail--
    if (lead === 0 && trail === nCols) return grid
    return grid.map((r) => r.slice(lead, trail))
  }

  const pasteAtCell = (text: string, startRow: number, startCol: number) => {
    const norm = text.replace(/\r\n/g, '\n')
    const rawLines = norm.split('\n')
    while (rawLines.length && rawLines[rawLines.length - 1].trim() === '') rawLines.pop()
    if (rawLines.length === 0) return
    const first = rawLines[0]
    const delim = first.includes('\t') ? '\t' : first.includes(',') ? ',' : first.includes(';') ? ';' : null
    if (!delim) {
      // No delimiter → single-column paste: each line becomes one cell in the
      // column (consistent with the document-level handler above).
      const grid = rawLines.map((l) => [l.trim()])
      pasteRange(docId, startRow, startCol, grid)
      return
    }
    const grid = stripEmptyEdgeColumns(rawLines.map((l) => l.split(delim).map((c) => c.trim())))
    pasteRange(docId, startRow, startCol, grid)
  }

  /** Paste clipboard text starting at the right-clicked cell (context menu). */
  const ctxPaste = async () => {
    if (!dataset) return
    let text = ''
    try { text = (await navigator.clipboard?.readText()) ?? '' } catch { text = '' }
    if (!text.trim()) {
      // Clipboard read unavailable in this runtime (e.g. some WebViews) — the
      // system paste (long-press / Ctrl+V) still works via onDocPaste.
      setCellCtx(null)
      return
    }
    // Header paste: write the clipboard content into the selected T/U/L bands
    // of the selected data columns. Shared with the keyboard Ctrl/Cmd+V handler
    // (onDocPaste) via `pasteHeader`, so menu and shortcut behave identically.
    if (cellRange.hasHeaderRows() || !!cellCtx?.headerBand) {
      pasteHeader(text)
      return
    }
    const startRow = typeof cellCtx?.row === 'number' && cellCtx.row >= 0 ? cellCtx.row : 0
    const startCol = cellCtx?.colId
      ? dataset.columns.findIndex((c) => c.id === cellCtx.colId)
      : -1
    if (startCol < 0) {
      setCellCtx(null)
      return
    }
    pasteAtCell(text, startRow, startCol)
    setCellCtx(null)
  }
  const rootRef = useRef<HTMLDivElement>(null)

  // ── Excel-style fill handle (autofill) ──────────────────────────────────
  // A small square appears at the bottom-right of the selected block; dragging
  // it down/right extends values: two selected cells → arithmetic series with
  // their difference as the step; one cell → value copied.
  const fillHandleRef = useRef<HTMLDivElement>(null)
  const fillDragRef = useRef<{
    srcR0: number; srcR1: number; srcC0: number; srcC1: number
    targetRow?: number; targetColId?: string
  } | null>(null)
  const fillActiveRef = useRef(false)

  // Position the handle at the bottom-right corner of the selected block
  // (displayed row index + last selected column id).
  const updateFillHandle = () => {
    const root = rootRef.current
    const el = fillHandleRef.current
    if (!root || !el) return
    const a = cellRange.anchor
    const f = cellRange.focus
    if (!a || !f) { el.style.display = 'none'; return }
    // Header bands live at negative rows and have no `.ag-row`, so the fill
    // handle (a body-only feature) must never show for a header selection.
    if (a.row < 0 || f.row < 0) { el.style.display = 'none'; return }
    // The handle must NOT intercept pointer events during any drag. While a box
    // selection is dragged it tracks the selection's bottom-right corner and sits
    // directly under the cursor, where it would swallow the grid cell's
    // mouseover that extends the box — making box-select impossible. Hide it for
    // the whole drag; the fill drag itself is driven by window mousemove +
    // fillDragRef, not by the (now hidden) handle element, so hiding is harmless.
    if (mouseDownRef.current || fillActiveRef.current) { el.style.display = 'none'; return }
    const r1 = Math.max(a.row, f.row)
    const cA = cellRange.colOrder.indexOf(a.colId)
    const cB = cellRange.colOrder.indexOf(f.colId)
    if (cA < 0 || cB < 0) { el.style.display = 'none'; return }
    const colId = cellRange.colOrder[Math.max(cA, cB)]
    const cellEl = root.querySelector<HTMLElement>(`.ag-row[row-index="${r1}"] .ag-cell[col-id="${CSS.escape(colId)}"]`)
    if (!cellEl) { el.style.display = 'none'; return }
    const cr = cellEl.getBoundingClientRect()
    const rr = root.getBoundingClientRect()
    // Visible data-grid body clip rectangle. Left/right come from the center
    // viewport (row-header right edge → toolbox left edge). Top/bottom are taken
    // from the actual header/status-bar elements so the handle is bounded
    // exactly by the Label band's bottom border (top) and the status bar's top
    // border (bottom) — not by the body viewport's own (sometimes larger) box.
    const bodyEl =
      (root.querySelector('.ag-center-cols-viewport') as HTMLElement | null) ??
      (root.querySelector('.ag-body-viewport') as HTMLElement | null)
    if (!bodyEl) { el.style.display = 'none'; return }
    const br = bodyEl.getBoundingClientRect()
    const vL = br.left - rr.left
    const vR = br.right - rr.left
    // Top = bottom border of the lowest header band (the Label band).
    const bands = Array.from(root.querySelectorAll<HTMLElement>('.col-hdr-band'))
    let vT = br.top - rr.top
    if (bands.length) {
      const maxBottom = Math.max(...bands.map((b) => b.getBoundingClientRect().bottom))
      vT = maxBottom - rr.top
    }
    // Bottom = top border of the horizontal status bar below the grid.
    const statusEl = root.querySelector<HTMLElement>('[data-ctt-statusbar]')
    let vB = br.bottom - rr.top
    if (statusEl) vB = statusEl.getBoundingClientRect().top - rr.top
    const anchorX = cr.right - rr.left
    const anchorY = cr.bottom - rr.top
    // The block's bottom-right cell corner must lie inside the clip rectangle.
    // If it has scrolled past any edge, hide the handle (Excel-style behaviour).
    if (anchorX < vL || anchorX > vR || anchorY < vT || anchorY > vB) {
      el.style.display = 'none'
      return
    }
    // Clamp the 10×10 handle box so it stays within the clip rectangle.
    const HANDLE = 10
    let hx = Math.max(vL, Math.min(anchorX - 5, vR - HANDLE))
    let hy = Math.max(vT, Math.min(anchorY - 5, vB - HANDLE))
    el.style.display = 'block'
    el.style.left = `${hx}px`
    el.style.top = `${hy}px`
  }

  // Compute and write the filled block (single undo step via fillCells).
  // Excel-style behaviour: if a source cell carries a per-cell formula, the
  // fill copies that formula with relative references shifted by the drag
  // distance (respecting `$` anchors); only when no formula is present does it
  // fall back to the old value / arithmetic-series behaviour.
  const doFill = (d: NonNullable<typeof fillDragRef.current>) => {
    if (d.targetRow === undefined || !d.targetColId) return
    const tColIdx = cellRange.colOrder.indexOf(d.targetColId)
    if (tColIdx < 0) return
    const rd = rowDataRef.current
    const rowsTo = Math.max(d.srcR1, d.targetRow)
    const colsTo = Math.max(d.srcC1, tColIdx)
    const colById = new Map(dataset.columns.map((c) => [c.id, c]))
    const srcSpan = d.srcR1 - d.srcR0 + 1
    const cells: { row: number; col: string; value?: number | string; formula?: string }[] = []
    for (let c = d.srcC0; c <= colsTo; c++) {
      const colId = cellRange.colOrder[c]
      // For a brand-new column (extended rightward) the source series is taken
      // from the first selected column.
      const baseColIdx = c <= d.srcC1 ? c : d.srcC0
      const baseColId = cellRange.colOrder[baseColIdx]
      const baseCol = colById.get(baseColId)
      const v0 = (rd[d.srcR0] ?? {})[baseColId]
      const v1 = (rd[d.srcR1] ?? {})[baseColId]
      const n0 = typeof v0 === 'number' ? v0 : Number(String(v0 ?? '').trim())
      const numOk = !Number.isNaN(n0)
      const n1 = typeof v1 === 'number' ? v1 : Number(String(v1 ?? '').trim())
      const step = !Number.isNaN(n1) ? n1 - n0 : 0
      for (let r = d.srcR0; r <= rowsTo; r++) {
        const storeRow = (rd[r] as { __row?: number } | undefined)?.__row
        if (typeof storeRow !== 'number' || storeRow < 0) continue
        // Find the matching source pattern row (wrap within the selection) and
        // its formula, if any.
        const srcDispRow = d.srcR0 + ((r - d.srcR0) % srcSpan)
        const srcStoreRow = (rd[srcDispRow] as { __row?: number } | undefined)?.__row
        const srcFormula = srcStoreRow != null ? (baseCol?.cellFormulas?.[srcStoreRow] ?? '') : ''
        if (srcFormula && typeof srcFormula === 'string' && srcFormula.trim()) {
          const rowShift = r - srcDispRow
          const colShift = c - baseColIdx
          cells.push({
            row: storeRow,
            col: colId,
            formula: remapCellFormulaRefs(srcFormula, rowShift, colShift),
          })
          continue
        }
        // Plain value / arithmetic-series fill (unchanged behaviour).
        let val: number | string
        if (r <= d.srcR1) {
          const baseVal = (rd[r] ?? {})[baseColId]
          val = baseVal == null || baseVal === '' ? '' : (baseVal as number | string)
        } else if (numOk) {
          val = n0 + (r - d.srcR0) * step
        } else {
          val = v0 == null ? '' : (v0 as number | string)
        }
        cells.push({ row: storeRow, col: colId, value: val })
      }
    }
    fillCells(docId, cells)
  }

  // Scan the dataset for cells matching the current term and (re)build the match
  // list + highlight set. Does NOT scroll/focus (navigation is explicit via
  // Prev/Next/Enter); it only repaints the highlight + updates the status readout.
  const computeMatches = useCallback(() => {
    const ds = useDatasetStore.getState().datasets[docId]
    const term = findTerm
    const sel = selectionBounds()
    const matches: FindMatch[] = []
    if (ds && term) {
      const tc = findMatchCase
      const whole = findWholeCell
      const test = (s: string) =>
        whole
          ? tc ? s === term : s.toLowerCase() === term.toLowerCase()
          : tc ? s.includes(term) : s.toLowerCase().includes(term.toLowerCase())
      for (const col of ds.columns) {
        const vals = col.values
        const fmls = col.cellFormulas
        const len = vals.length
        for (let r = 0; r < len; r++) {
          // Restrict to the box-selection rectangle when one exists.
          if (sel && (r < sel.r0 || r > sel.r1 || !sel.cols.has(col.id))) continue
          const fml = fmls?.[r]
          if (fml != null && test(fml)) {
            matches.push({ row: r, colId: col.id, inFormula: true })
          } else {
            const v = vals[r]
            const vs = v == null ? '' : String(v)
            if (test(vs)) matches.push({ row: r, colId: col.id, inFormula: false })
          }
        }
      }
    }
    findMatchesRef.current = matches
    findMatchKeysRef.current = new Set(matches.map((m) => `${m.colId}:${m.row}`))
    setFindInSelection(!!sel)
    if (matches.length === 0) {
      findIndexRef.current = 0
      findCurrentKeyRef.current = ''
      setFindStatus({ count: 0, index: -1 })
    } else {
      if (findIndexRef.current >= matches.length) findIndexRef.current = 0
      const m = matches[findIndexRef.current]
      findCurrentKeyRef.current = `${m.colId}:${m.row}`
      setFindStatus({ count: matches.length, index: findIndexRef.current + 1 })
    }
    const api = gridApiRef.current
    if (api && !api.isDestroyed?.()) api.refreshCells({ force: true })
  }, [docId, findTerm, findMatchCase, findWholeCell])
  // Keep the latest compute fn reachable from the once-registered selection
  // onChange callback (which re-scopes matches to the box selection while open).
  computeMatchesRef.current = computeMatches

  // Move the active match index (with wrap) and scroll/focus the grid there.
  const gotoMatch = useCallback((idx: number) => {
    const matches = findMatchesRef.current
    if (matches.length === 0) return
    const len = matches.length
    const i = ((idx % len) + len) % len
    findIndexRef.current = i
    const m = matches[i]
    findCurrentKeyRef.current = `${m.colId}:${m.row}`
    setFindStatus({ count: len, index: i + 1 })
    const api = gridApiRef.current
    if (api && !api.isDestroyed?.()) {
      api.ensureIndexVisible(m.row, 'middle')
      api.ensureColumnVisible(m.colId)
      api.setFocusedCell(m.row, m.colId)
      api.refreshCells({ force: true })
    }
    // Preserve the user's box-selection (which is also the find scope): only
    // move the native blue selection to the match when there is NO box. When a
    // box exists, the current match is already shown via the `find-current`
    // class, so we must NOT call cellRange.start() — doing so would reset the
    // box to a single cell (cancelling the selection) and re-scope find to
    // global via the cellRange.onChange → computeMatches chain.
    if (!selectionBounds()) {
      cellRange.start({ row: m.row, colId: m.colId }, cellRange.colOrder)
    }
  }, [])

  const openFind = useCallback((mode: 'find' | 'replace') => {
    setFindPanel({ mode })
    computeMatches()
    requestAnimationFrame(() => {
      findInputRef.current?.focus()
      findInputRef.current?.select()
    })
  }, [computeMatches])

  const closeFind = useCallback(() => {
    setFindPanel(null)
    findMatchKeysRef.current = new Set()
    findCurrentKeyRef.current = ''
    findMatchesRef.current = []
    findIndexRef.current = 0
    setFindStatus({ count: 0, index: -1 })
    setFindInSelection(false)
    const api = gridApiRef.current
    if (api && !api.isDestroyed?.()) api.refreshCells({ force: true })
  }, [])

  // Build the single replacement cell for a match. Reuses fillCells so the write
  // shares one undo step and recomputes per-cell formulas automatically.
  const buildReplaceCell = useCallback((m: FindMatch, replacement: string): { row: number; col: string; value?: number | string; formula?: string } => {
    const ds = useDatasetStore.getState().datasets[docId]
    const col = ds?.columns.find((c) => c.id === m.colId)
    if (!col) return { row: m.row, col: m.colId, value: '' }
    if (m.inFormula) {
      const fml = col.cellFormulas?.[m.row] ?? ''
      const next = findWholeCell ? replacement : fml.replace(new RegExp(escapeRegex(findTerm), findMatchCase ? 'g' : 'gi'), replacement)
      return { row: m.row, col: m.colId, formula: next }
    }
    const v = col.values[m.row]
    const vs = v == null ? '' : String(v)
    if (findWholeCell) {
      const next = col.type === 'number' ? (Number.isNaN(Number(replacement)) ? NaN : Number(replacement)) : replacement
      return { row: m.row, col: m.colId, value: next }
    }
    const next = vs.replace(new RegExp(escapeRegex(findTerm), findMatchCase ? 'g' : 'gi'), replacement)
    return { row: m.row, col: m.colId, value: col.type === 'number' ? (Number.isNaN(Number(next)) ? NaN : Number(next)) : next }
  }, [docId, findTerm, findMatchCase, findWholeCell])

  const replaceCurrent = useCallback(() => {
    const matches = findMatchesRef.current
    if (matches.length === 0) return
    const m = matches[findIndexRef.current]
    if (!m) return
    fillCells(docId, [buildReplaceCell(m, findReplaceTerm)])
    computeMatches()
    gotoMatch(findIndexRef.current)
  }, [docId, findReplaceTerm, computeMatches, gotoMatch, fillCells, buildReplaceCell])

  const replaceAll = useCallback(() => {
    const matches = findMatchesRef.current
    if (matches.length === 0) return
    const cells = matches.map((m) => buildReplaceCell(m, findReplaceTerm))
    fillCells(docId, cells)
    computeMatches()
    gotoMatch(0)
  }, [docId, findReplaceTerm, computeMatches, gotoMatch, fillCells, buildReplaceCell])

  const fillMoveRef = useRef<(ev: MouseEvent) => void>(() => {})
  const fillUpRef = useRef<() => void>(() => {})
  fillMoveRef.current = (ev) => {
    const d = fillDragRef.current
    if (!d) return
    const el = document.elementFromPoint(ev.clientX, ev.clientY)
    const cell = el?.closest?.('.ag-cell') as HTMLElement | null
    if (!cell) return
    const rowEl = cell.closest('.ag-row') as HTMLElement | null
    const row = Number(rowEl?.getAttribute('row-index'))
    const colId = cell.getAttribute('col-id')
    if (Number.isNaN(row) || !colId) return
    d.targetRow = row
    d.targetColId = colId
    // Live highlight of the region the fill would overwrite.
    const tColIdx = cellRange.colOrder.indexOf(colId)
    if (tColIdx >= 0) {
      fillPreviewRef.current = {
        r0: d.srcR0, r1: Math.max(d.srcR1, row),
        c0: d.srcC0, c1: Math.max(d.srcC1, tColIdx),
      }
      const api = gridApiRef.current
      if (api && !api.isDestroyed?.()) api.refreshCells({ force: true })
    }
  }
  fillUpRef.current = () => {
    const d = fillDragRef.current
    fillDragRef.current = null
    fillPreviewRef.current = null
    const api = gridApiRef.current
    if (api && !api.isDestroyed?.()) api.refreshCells({ force: true })
    if (!d) return
    doFill(d)
    cellRange.clear()
  }

  // One fixed pair of window listeners; they consult the refs for the latest
  // handlers, so nothing leaks across renders.
  useEffect(() => {
    const move = (ev: MouseEvent) => { if (fillActiveRef.current) fillMoveRef.current(ev) }
    const up = () => { if (fillActiveRef.current) { fillActiveRef.current = false; fillUpRef.current() } }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
  }, [])

  const onFillHandleDown = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const a = cellRange.anchor
    const f = cellRange.focus
    if (!a || !f) return
    const cA = cellRange.colOrder.indexOf(a.colId)
    const cB = cellRange.colOrder.indexOf(f.colId)
    if (cA < 0 || cB < 0) return
    fillDragRef.current = {
      srcR0: Math.min(a.row, f.row), srcR1: Math.max(a.row, f.row),
      srcC0: Math.min(cA, cB), srcC1: Math.max(cA, cB),
    }
    fillActiveRef.current = true
  }

  // Excel-style paste handled at DOCUMENT level in the CAPTURE phase so AG
  // Grid's DOM can never swallow the event (a React onPaste on a wrapper can be
  // missed). Fills the 2-D block from the focused cell; a single plain value
  // overwrites just that cell. Active only while focus is inside this viewer;
  // input/textarea/editable targets keep native paste.
  useEffect(() => {
    const onDocPaste = (e: ClipboardEvent) => {
      const root = rootRef.current
      if (!root) return
      const ae = document.activeElement
      if (!ae || !root.contains(ae)) return
      if (ae.closest?.('input, textarea, [contenteditable="true"]')) return
      const text = e.clipboardData?.getData('text/plain') ?? ''
      if (!text || !text.trim()) return
      // Header paste (keyboard Ctrl/Cmd+V): when a header box-selection is
      // active, route the clipboard content into the T/U/L bands of the
      // selected columns instead of the body. This is the keyboard analogue of
      // the right-click "paste" menu item (ctxPaste → pasteHeader), and is what
      // makes header paste via shortcut work — onDocPaste is the only handler
      // that sees the focused-cell paste for a header selection.
      if (cellRange.hasHeaderRows()) {
        e.preventDefault()
        e.stopPropagation()
        pasteHeader(text)
        return
      }
      const rawLines = text.replace(/\r\n/g, '\n').split('\n')
      const nonEmpty = rawLines.filter((l) => l.trim() !== '')
      if (nonEmpty.length === 0) return
      const first = nonEmpty[0]
      const hasDelim = first.includes('\t') || first.includes(',') || first.includes(';')
        // Paste origin: prefer the TOP-LEFT of an active BODY box selection
        // (Excel behaviour). AG Grid's getFocusedCell() returns the drag-END
        // cell, so without this a drag-select A1→C3 would paste starting at C3,
        // shifting the block right and leaving the left columns (e.g. the first
        // column) empty. Fall back to the focused cell, then the top-left corner.
        let startRow = 0
        let startCol = 0
        const a0 = cellRange.anchor
        const f0 = cellRange.focus
        if (a0 && f0 && !cellRange.isEmpty()) {
          const ca = cellRange.colOrder.indexOf(a0.colId)
          const cf = cellRange.colOrder.indexOf(f0.colId)
          const topColId = ca >= 0 && cf >= 0 ? cellRange.colOrder[Math.min(ca, cf)] : a0.colId
          startRow = Math.max(0, Math.min(a0.row, f0.row))
          const ds = useDatasetStore.getState().datasets[docId]
          const idx = ds?.columns.findIndex((c) => c.id === topColId) ?? -1
          if (idx >= 0) startCol = idx
        } else {
          const fc = gridApiRef.current?.getFocusedCell?.() as
            | { rowIndex?: number; column?: { getColId?: () => string } }
            | undefined
          if (typeof fc?.rowIndex === 'number' && fc.rowIndex >= 0) startRow = fc.rowIndex
          if (fc?.column?.getColId) {
            const ds = useDatasetStore.getState().datasets[docId]
            const idx = ds?.columns.findIndex((c) => c.id === fc.column!.getColId!()) ?? -1
            if (idx >= 0) startCol = idx
          }
        }
      if (!hasDelim && nonEmpty.length === 1) {
        // A single plain value → Excel behaviour: overwrite the focused cell.
        e.preventDefault()
        pasteRange(docId, startRow, startCol, [[first.trim()]])
        return
      }
      if (!hasDelim) {
        // Multi-line SINGLE-column data (e.g. pasting "1\n2\n3\n4") has no
        // delimiter; each line fills one row of the focused column.
        e.preventDefault()
        e.stopPropagation()
        pasteRange(docId, startRow, startCol, nonEmpty.map((l) => [l.trim()]))
        return
      }
      e.preventDefault()
      e.stopPropagation()
      pasteAtCell(text, startRow, startCol)
    }
    document.addEventListener('paste', onDocPaste, true)
    return () => document.removeEventListener('paste', onDocPaste, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId])

  const persistGrid = useCallback(() => {
    const api = gridApiRef.current
    if (!api || api.isDestroyed?.()) return
    try {
      const colDefs = (api.getColumnDefs?.() ?? []) as any[]
      // Store only widths (lightweight). We deliberately DO NOT persist the
      // sort model: restoring a previously-applied sort made the table reorder
      // itself on open (the "auto-sorts by the last column" complaint) and,
      // because edits don't live-sort, the jumping rows disrupted typing.
      const widths: Record<string, number> = {}
      for (const c of colDefs) {
        if (c.colId && c.width != null) widths[c.colId] = c.width
      }
      const filterModel = api.getFilterModel?.() ?? {}
      let scrollTop = 0, scrollLeft = 0
      try {
        const vp = document.querySelector('.dataviewer-grid .ag-body-viewport') as HTMLElement | null
        if (vp) { scrollTop = vp.scrollTop; scrollLeft = vp.scrollLeft }
      } catch {}
      localStorage.setItem(`ctt-grid-${docId}`, JSON.stringify({
        widths, filterModel, scrollTop, scrollLeft,
      }))
    } catch {}
  }, [docId])

  // Save on scroll, resize, sort, filter changes.
  const saveGrid = useCallback(() => {
    clearTimeout(saveTimeoutRef.current)
    saveTimeoutRef.current = setTimeout(persistGrid, 500)
  }, [persistGrid])

  /**
   * After a column is dragged to a new position (Community supports dragging
   * headers natively), push the new left→right order back into the dataset
   * store so it survives reloads/undo. We exclude the pinned row-index column,
   * which is grid-only and must stay first.
   */
  const syncColumnOrder = useCallback(
    (api: any) => {
      const cols: any[] = (api.getColumns?.() ?? []).filter(
        (c: any) => c.getColId() !== '__row__'
      )
      const ordered = cols.map((c: any) => c.getColId() as string)
      reorderColumns(docId, ordered)
    },
    [docId, reorderColumns]
  )

  // Save grid state on unmount (best-effort).
  useEffect(() => {
    return () => {
      clearTimeout(saveTimeoutRef.current)
      persistGrid()
    }
  }, [persistGrid])

  // Global "X" shortcut (routed from App.tsx by cursor region) — delete the
  // box-selected rows. Replaces the old checkbox-selection delete path.
  useEffect(() => {
    const onDelete = () => {
      const indices = rangeRowIndices()
      if (indices.length === 0) return
      deleteRowsWithConfirm(indices)
    }
    window.addEventListener('ctt:delete-dataviewer-selected', onDelete)
    return () => window.removeEventListener('ctt:delete-dataviewer-selected', onDelete)
  }, [rangeRowIndices, deleteRowsWithConfirm])

  // Focus-aware Select All (Cmd/Ctrl+A routed by App.tsx): select the whole
  // grid — header bands (Title/Unit/Label) plus every body row — mirroring
  // ctxSelectAll but gated on the cell editor so in-field text selection still
  // works while a cell is being edited.
  useEffect(() => {
    const onSelectAll = () => {
      if (editingRef.current) return
      const api = gridApiRef.current
      if (!api || api.isDestroyed?.()) return
      const order = (api.getAllDisplayedColumns?.() ?? [])
        .map((c: any) => c.getColId())
        .filter((id: string) => id !== '__row__')
      if (order.length === 0) return
      const lastRow = (api.getDisplayedRowCount?.() ?? 0) - 1
      if (lastRow < 0) return
      cellRange.selectAll(
        { row: HEADER_ROW.name, colId: order[0] },
        { row: lastRow, colId: order[order.length - 1] },
        order,
      )
    }
    window.addEventListener('ctt:select-all-dataviewer', onSelectAll)
    return () => window.removeEventListener('ctt:select-all-dataviewer', onSelectAll)
  }, [])

  // Delete / Backspace — Excel-style: delete the box-selected rows. Native
  // behaviour is left alone while a cell editor / text input has focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      if (!rootRef.current || !rootRef.current.contains(t)) return
      const targets = rangeRowIndices()
      if (targets.length === 0) return
      e.preventDefault()
      e.stopPropagation()
      deleteRowsWithConfirm(targets)
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [rangeRowIndices, deleteRowsWithConfirm])

  // Cmd/Ctrl+F → Find, Cmd/Ctrl+H → Replace. Capture-phase so it fires before
  // AG Grid's own cell keydown (and we stopPropagation to suppress it), and so
  // the browser's native find dialog never opens. Works regardless of focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      const k = e.key.toLowerCase()
      if (k === 'f') {
        e.preventDefault()
        e.stopPropagation()
        openFind('find')
      } else if (k === 'h') {
        e.preventDefault()
        e.stopPropagation()
        openFind('replace')
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [openFind])

  // Keep the floating Find/Replace panel pinned to the grid's top-right corner
  // (it is rendered position:fixed, so it must track the grid on scroll/resize).
  useEffect(() => {
    if (!findPanel) return
    const update = () => {
      const gw = gridWrapRef.current
      if (!gw) return
      const r = gw.getBoundingClientRect()
      setPanelPos({
        top: Math.max(8, Math.round(r.top + 8)),
        right: Math.max(8, Math.round(window.innerWidth - r.right + 12)),
      })
    }
    update()
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [findPanel])

  // Keep the fill handle glued to its (possibly scrolled) anchor cell. The handle
  // is position:absolute over rootRef and is positioned from the cell's live
  // getBoundingClientRect(); without a scroll/resize listener it would freeze at
  // the coordinates captured at selection time and drift away as the grid scrolls.
  useEffect(() => {
    const update = () => updateFillHandle()
    update()
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [])

  // Wire the box-selection store to repaint the (virtualized) grid directly on
  // every drag move, instead of re-rendering the whole DataViewer — keeps large
  // tables responsive while dragging a range.
  useEffect(() => {
    cellRange.setOnChange(() => {
      const api = gridApiRef.current
      if (api && !api.isDestroyed?.()) api.refreshCells({ force: true })
      updateFillHandle()
      // Re-scope the active Find/Replace to the (possibly changed) box selection.
      if (findPanelRef.current) computeMatchesRef.current()
    })
    return () => {
      cellRange.setOnChange(null)
    }
  }, [])

  // ── Box-selection auto-scroll implementation ───────────────────────────────
  // Find the element that actually scrolls for the given axis. AG Grid splits
  // vertical vs horizontal scrolling across nested viewports (and the exact
  // split varies by version), so we pick the first candidate that has overflowing
  // content; the assignment is a harmless no-op on the wrong one.
  const findScroller = (vertical: boolean): HTMLElement | null => {
    const root = document.querySelector('.dataviewer-grid')
    if (!root) return null
    const cands = ['.ag-center-cols-viewport', '.ag-body-viewport', '.ag-body-horizontal-scroll-viewport']
      .map((s) => root.querySelector(s) as HTMLElement | null)
      .filter(Boolean) as HTMLElement[]
    for (const el of cands) {
      if (vertical && el.scrollHeight > el.clientHeight + 1) return el
      if (!vertical && el.scrollWidth > el.clientWidth + 1) return el
    }
    return cands[0] ?? null
  }

  // Rightmost ('right') or leftmost ('left') visible column id, derived from the
  // rendered cells. Reading the live DOM rects keeps it frame-independent and
  // immune to AG Grid column-coordinate quirks (no getFirstDisplayedColumn API).
  const visibleEdgeCol = (dir: 'left' | 'right'): string | null => {
    const vp = findScroller(false)
    if (!vp) return null
    const cells = Array.from(vp.querySelectorAll('.ag-cell')) as HTMLElement[]
    const vr = vp.getBoundingClientRect()
    let best: { id: string; pos: number } | null = null
    for (const cell of cells) {
      const id = cell.getAttribute('col-id')
      if (!id || id === '__row__') continue
      const r = cell.getBoundingClientRect()
      if (r.right < vr.left - 1 || r.left > vr.right + 1) continue
      const pos = dir === 'right' ? r.right : r.left
      if (!best || (dir === 'right' ? pos > best.pos : pos < best.pos)) best = { id, pos }
    }
    return best?.id ?? null
  }

  function autoScrollStep(): void {
    // Only run while a REAL box selection is being drawn (pointer crossed into a
    // second cell). This is the precise gate: a plain click-hold or a hover must
    // NEVER auto-scroll, so we key off isDragStarted() — NOT the looser
    // mouseDownRef/isDragActive(), which are true from the mere mousedown and
    // would scroll the page before any selection exists (the regression).
    if (!cellRange.isDragStarted()) {
      autoScrollRAFRef.current = null
      return
    }
    const m = lastMouseRef.current
    const api = gridApiRef.current
    const root = document.querySelector('.dataviewer-grid .ag-root') as HTMLElement | null
    const vScroll = findScroller(true)
    const hScroll = findScroller(false)
    if (!m || !root || (!vScroll && !hScroll)) {
      autoScrollRAFRef.current = requestAnimationFrame(autoScrollStep)
      return
    }
    // The grid's outer rect (header at top, body below) is the drag boundary.
    // EDGE = how far inside the edge the auto-scroll engages; beyond the edge it
    // accelerates (Excel-style). dx/dy are signed: negative = above/left of edge.
    const rect = root.getBoundingClientRect()
    const EDGE = 36
    const MAX = 42
    const MIN = 5
    let dx = 0
    let dy = 0
    if (m.x < rect.left + EDGE) dx = m.x - (rect.left + EDGE)
    else if (m.x > rect.right - EDGE) dx = m.x - (rect.right - EDGE)
    if (m.y < rect.top + EDGE) dy = m.y - (rect.top + EDGE)
    else if (m.y > rect.bottom - EDGE) dy = m.y - (rect.bottom - EDGE)
    if (dx === 0 && dy === 0) {
      autoScrollRAFRef.current = requestAnimationFrame(autoScrollStep)
      return
    }
    let scrolled = false
    if (dy !== 0 && vScroll) {
      const speed = Math.sign(dy) * Math.min(MAX, MIN + Math.abs(dy) * 0.8)
      vScroll.scrollTop += speed
      scrolled = true
    }
    if (dx !== 0 && hScroll) {
      const speed = Math.sign(dx) * Math.min(MAX, MIN + Math.abs(dx) * 0.8)
      hScroll.scrollLeft += speed
      scrolled = true
    }
    if (!scrolled) {
      autoScrollRAFRef.current = requestAnimationFrame(autoScrollStep)
      return
    }
    const focus = cellRange.focus
    let targetRow = focus?.row ?? 0
    let targetCol = focus?.colId ?? ''
    if (dy < 0) {
      // Above the whole grid → grab the topmost header band; otherwise scroll up
      // to the topmost visible body row.
      if (vScroll && vScroll.scrollTop <= 0) targetRow = HEADER_ROW.name
      else if (api) targetRow = api.getFirstDisplayedRowIndex?.() ?? targetRow
    } else if (dy > 0) {
      if (api) targetRow = api.getLastDisplayedRowIndex?.() ?? targetRow
    }
    if (dx < 0) {
      const c = visibleEdgeCol('left')
      if (c) targetCol = c
    } else if (dx > 0) {
      const c = visibleEdgeCol('right')
      if (c) targetCol = c
    }
    // Task #1287/#1316: the edge-extension target must respect WHERE the drag
    // began. A colpick-origin drag (thin strip above the Title band) selects
    // WHOLE COLUMNS and a row-strip-origin drag selects WHOLE ROWS — the
    // auto-scroll must not collapse them back to the literal pointer cell:
    //  · colpick src → the rectangle ALWAYS spans name band..last body row, so
    //    override the row edge with the last body row (the pointer hugging the
    //    grid's top edge would otherwise pin the focus back to band row -3 and
    //    undo the whole-column promotion on every animation frame);
    //  · rowstrip src → the rectangle ALWAYS spans first..last data column, so
    //    keep the focus's column (the pinned strip hugs the viewport's LEFT
    //    edge, so the dx<0 branch would otherwise pin the focus to the first
    //    column and collapse the row rectangle on every frame).
    //  · header src → a plain band rectangle that follows the pointer like the
    //    body — no override needed (task #1316 changed band drags from whole-
    //    column to cell-rectangle semantics).
    const dragSrc = cellRange.getDragSrc()
    if (dragSrc === 'colpick') {
      const disp = api?.getDisplayedRowCount?.() ?? 0
      if (disp > 0) targetRow = disp - 1
    } else if (dragSrc === 'rowstrip') {
      targetCol = focus?.colId ?? targetCol
    }
    if (targetCol) cellRange.extendDragTo(targetRow, targetCol)
    autoScrollRAFRef.current = requestAnimationFrame(autoScrollStep)
  }

  const startAutoScrollLoop = () => {
    if (autoScrollRAFRef.current != null) return
    autoScrollRAFRef.current = requestAnimationFrame(autoScrollStep)
  }

  // Track the latest pointer position during a box drag (the grid stops firing
  // cell mouse-overs once the pointer leaves it, so we must capture it ourselves)
  // and wake the auto-scroll loop when a drag is active.
  useEffect(() => {
    const mv = (ev: MouseEvent) => {
      // Always capture the pointer during a box drag (button held OR a header
      // drag pending) so the loop has a fresh position — but only WAKE the loop
      // once a real box exists (isDragStarted). This keeps a plain click-hold or
      // a hover from ever starting an auto-scroll.
      if (mouseDownRef.current || cellRange.isDragActive()) {
        lastMouseRef.current = { x: ev.clientX, y: ev.clientY }
      }
      if (cellRange.isDragStarted() && autoScrollRAFRef.current == null) startAutoScrollLoop()
    }
    window.addEventListener('mousemove', mv)
    return () => window.removeEventListener('mousemove', mv)
  }, [])

  // If the mouse is released outside the grid mid-drag, still end the selection.
  // Also reset the click-vs-drag trackers so a release outside the grid never
  // leaves mouseDownRef stuck (which would make the next hover wrongly start a
  // box selection). NOTE: we do NOT reset cellDragRef here — onCellClicked is
  // dispatched by AG Grid during the same mouseup and reads cellDragRef to tell
  // a click from a drag; it self-resets the flag at the top of its own handler.
  useEffect(() => {
    const up = () => {
      // Stop any in-flight auto-scroll loop (it self-cancels too, but be explicit).
      if (autoScrollRAFRef.current != null) {
        cancelAnimationFrame(autoScrollRAFRef.current)
        autoScrollRAFRef.current = null
      }
      // Keep the rectangle highlighted (Excel behaviour) but stop the drag.
      if (cellRange.selecting) cellRange.end()
      // End any in-progress box selection (body OR header) — the drag may finish
      // over a different column/row or outside the grid entirely. The rectangle
      // stays highlighted until Escape / Ctrl-C.
      cellRange.endDrag()
      // Release the native-selection suppressor the moment the drag ends. The
      // class is added when a header box drag promotes (ColumnHeader) to stop
      // the browser text-selecting while the CELL highlight is drawn; without
      // this removal it stuck to <body> FOREVER after the first header box
      // selection, silently killing the #835 in-band text selection for the
      // rest of the session.
      document.body.classList.remove('ctt-header-box-selecting')
      mouseDownRef.current = false
      downPosRef.current = null
      pendingAnchorRef.current = null
      // Re-show the fill handle for the now-finalized selection (the drag guard in
      // updateFillHandle hid it while mouseDownRef was true).
      updateFillHandle()
    }
    // CRITICAL: capture phase. AG Grid intercepts mouse events and may call
    // stopPropagation() on mouseup during the bubble phase, which would skip a
    // normal (bubble) window listener and leave mouseDownRef / downPosRef stuck
    // true — letting a later hover wrongly extend the box selection. A capture
    // listener runs before any inner handler, so it always fires and reliably
    // resets the drag trackers even when propagation is stopped.
    window.addEventListener('mouseup', up, true)
    return () => window.removeEventListener('mouseup', up, true)
  }, [])

  // Box-selection is transient UI state — clear it when switching datasets.
  useEffect(() => {
    cellRange.clear()
  }, [docId])

  // Header keyboard copy / cut / clear. The grid's own onCellKeyDown only
  // fires when a BODY cell is focused, so a header selection (which lives in the
  // custom header area, outside the body cells) needs its own handlers. They
  // route to the SAME logic the right-click menu uses (pasteHeader /
  // clearHeaderBands / buildRangeTsv), so menu and shortcut behave identically.
  //
  // Copy/Cut are handled on the native `copy`/`cut` *events* — NOT on the
  // Ctrl+C/X keydown. Writing the clipboard from a keydown listener is
  // unreliable because the browser's native copy/cut fires right after and
  // overwrites whatever we put there. The `copy`/`cut` events expose
  // `clipboardData.setData`, which is the synchronous, correct way to supply
  // our TSV. Escape stays on the keydown handler (it has nothing to do with the
  // clipboard).
  useEffect(() => {
    const isEditableTarget = () => {
      const ae = document.activeElement as HTMLElement | null
      return !!ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')
    }
    // Escape clears the header selection (focus is the header band div, not an
    // <input>, so no input guard is needed; while editing, the input's own
    // capture handler stops propagation before this bubble listener sees it).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !cellRange.isEmpty() && cellRange.hasHeaderRows()) {
        cellRange.clear()
      }
    }
    const onCopy = (e: ClipboardEvent) => {
      // Only act for header selections (body copy is handled by AG Grid's
      // onCellKeyDown). Skip while editing a header field — the focused
      // <input> should copy its text natively.
      if (cellRange.isEmpty() || !cellRange.hasHeaderRows() || isEditableTarget()) return
      const tsv = buildRangeTsv(gridApiRef.current)
      if (tsv == null) return
      e.preventDefault()
      e.clipboardData?.setData('text/plain', tsv)
    }
    const onCut = (e: ClipboardEvent) => {
      if (cellRange.isEmpty() || !cellRange.hasHeaderRows() || isEditableTarget()) return
      const tsv = buildRangeTsv(gridApiRef.current)
      if (tsv == null) return
      e.preventDefault()
      e.clipboardData?.setData('text/plain', tsv)
      // Cut = copy the block, then clear the selected T/U/L band text.
      const cols = rangeColIds()
      const bands = cellRange.rangeHeaderBands()
      if (cols.length > 0 && bands.length > 0) clearHeaderBands(cols, bands)
      cellRange.clear()
      setCellCtx(null)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('copy', onCopy)
    document.addEventListener('cut', onCut)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('cut', onCut)
    }
  }, [dataset])

  // Restore saved grid state once AG Grid reports ready.
  const handleGridReady = useCallback((params: any) => {
    gridApiRef.current = params.api
    try {
      const saved = localStorage.getItem(`ctt-grid-${docId}`)
      if (!saved) return
      const state = JSON.parse(saved)
      // Restore column widths
      if (state.widths) {
        const colDefs = params.api.getColumnDefs?.() ?? []
        for (const c of colDefs) {
          if (state.widths[c.colId] != null) {
            params.api.setColumnWidth?.(c.colId, state.widths[c.colId])
          }
        }
      }
      // NOTE: sort model is intentionally NOT restored (see persistGrid).
      if (state.filterModel && Object.keys(state.filterModel).length) {
        try { params.api.setFilterModel?.(state.filterModel) } catch {}
      }
      // Restore scroll — needs a tick for grid to be fully laid out
      if (state.scrollTop || state.scrollLeft) {
        requestAnimationFrame(() => {
          const vp = document.querySelector('.dataviewer-grid .ag-body-viewport') as HTMLElement | null
          if (vp) { vp.scrollTop = state.scrollTop ?? 0; vp.scrollLeft = state.scrollLeft ?? 0 }
        })
      }
    } catch {}
  }, [docId])

  const openBulk = (target: 'cols' | 'rows') => {
    setBulkCount(1)
    setBulkTarget(target)
  }
  const handleDeleteRows = () => {
    const rows = rangeRowIndices()
    if (rows.length > 0) deleteRowsWithConfirm(rows)
  }
  const handleDeleteCols = () => {
    const cols = rangeColIds()
    if (cols.length > 0) ctxDeleteCols()
  }
  const canDeleteRows = rangeRowIndices().length > 0
  const canDeleteCols = rangeColIds().length > 0

  const confirmBulk = () => {
    const n = Math.max(1, Math.floor(bulkCount) || 1)
    if (bulkTarget === 'cols') addColumns(docId, n)
    else if (bulkTarget === 'rows') addRows(docId, n)
    setBulkTarget(null)
  }

  const toolbox: ReactNode = (
    <>
      <ToolButton icon={<MousePointer2 size={18} />} title={t('dataviewer.select')} active={tool === 'select'} onClick={() => setTool('select')} />
      {/* Add rows / Add columns: two separate buttons. Left-click adds one;
          right-click opens the "add N" popover (Excel-style add-multiple). */}
      <div className="dv-menu-wrap" ref={insertRef}>
        <ToolButton
          icon={<Rows3 size={18} />}
          title={t('dataviewer.addRowsTip')}
          flyout
          onClick={() => addRows(docId, 1)}
          onContextMenu={(e) => { e.preventDefault(); openBulk('rows') }}
        />
        <ToolButton
          icon={<Columns3 size={18} />}
          title={t('dataviewer.addColumnsTip')}
          flyout
          onClick={() => addColumns(docId, 1)}
          onContextMenu={(e) => { e.preventDefault(); openBulk('cols') }}
        />
      </div>
      {/* "Add N" popover — opened by right-clicking the Add-rows / Add-columns
          buttons above. Portaled out of the toolbox drawer so it isn't clipped
          by the mobile 56px scroll container; click-away closes it. */}
      {bulkTarget && (
        <PortalFlyout anchor={insertRef.current} onClose={() => setBulkTarget(null)}>
          <div className="bulk-add-pop">
            <div className="bulk-add-title">{bulkTarget === 'cols' ? t('dataviewer.addColumns') : t('dataviewer.addRows')}</div>
            <ClearableNumber
              min={1}
              value={bulkCount}
              onChange={(v) => setBulkCount(v)}
              onKeyDown={(e) => e.key === 'Enter' && confirmBulk()}
              autoFocus
            />
            <button type="button" onClick={confirmBulk}>
              {t('dataviewer.add').replace('{count}', String(Math.max(1, Math.floor(bulkCount) || 1)))}
            </button>
          </div>
        </PortalFlyout>
      )}
      <ToolButton
        icon={<Sigma size={18} />}
        title={t('dataviewer.addFormula')}
        onClick={() => {
          setFormulaName('')
          setFormulaExpr('')
          setFormulaError('')
          setShowFormula(true)
        }}
      />
      <div className="tool-sep" />
      <ToolButton icon={<ArrowDownUp size={18} />} title={t('dataviewer.sort')} onClick={() => { setSortCol(dataset.columns[0]?.id ?? ''); setShowSort(true) }} />
      <ToolButton icon={<Filter size={18} />} title={t('dataviewer.filter')} onClick={() => { setFilterRules([]); setShowFilter(true) }} />
      <ToolButton icon={<Eraser size={18} />} title={t('dataviewer.missing')} onClick={() => { setMissingScope('all'); setMissingMode('deleteRow'); setMissingFixed(''); setShowMissing(true) }} />
      {/* Delete: split into two direct buttons — delete the box-selected rows
          and delete the box-selected columns. Each is disabled until a
          selection of the matching kind exists. */}
      <ToolButton
        icon={<DeleteRowsIcon size={18} />}
        title={t('dataviewer.deleteSelectedRows')}
        disabled={!canDeleteRows}
        onClick={handleDeleteRows}
      />
      <ToolButton
        icon={<DeleteColsIcon size={18} />}
        title={t('dataviewer.deleteSelectedColumns')}
        disabled={!canDeleteCols}
        onClick={handleDeleteCols}
      />
    </>
  )


  // Y 2D list (custom rows below) shares the same search state as AxisList
  // (key 'y', #1340): name + label substring match, selection untouched.
  const yQ = (colSearchQ['y'] ?? '').trim().toLowerCase()
  const yShown = yQ
    ? numericCols.filter((c) => `${c.name} ${c.label ?? ''}`.toLowerCase().includes(yQ))
    : numericCols

  const plotConsole: ReactNode = (
    <div className="plot-console">
      <div className="panel-section-head">{t('dataviewer.plotConsole')}</div>
      <div className="plot-console-body scroll" style={{ overflowY: 'auto', minHeight: 0 }}>
        <label className="panel-label">{t('dataviewer.dataset')}</label>
        <div className="readonly-value">{dataset.name}</div>

        <div className="ws-phonecol">
        <div className="ws-col-left">
        {/* 2D / 3D toggle */}
        <label className="panel-label">{t('dataviewer.plotDimension')}</label>
        <div className="flex gap-1" style={{ flexWrap: 'wrap' }}>
          {(['2d', '3d'] as const).map((d) => (
            <button key={d} className={dimension === d ? 'active' : ''} onClick={() => setDim(d)}>
              {d === '2d' ? t('dataviewer.d2') : t('dataviewer.d3')}
            </button>
          ))}
        </div>

        {/* X axis — list style (same as Y), single select. The X error-bar
            column Select sits inline on EVERY row (disabled unless it is the
            selected X), mirroring the Y rows; the control column is a fixed
            grid column with a resize grip (#1322/#1323). Empty shows as
            '± 无' via dataviewer.none, same as the Y error Selects. */}
        <AxisListView
          cols={dataset.columns}
          selected={xSel}
          single
          axisName={t('dataviewer.xAxis')}
          className="axis-list-x"
          searchOpen={!!colSearchOpen.x}
          searchQ={colSearchQ.x ?? ''}
          onSearchToggle={() => toggleColSearch('x')}
          onSearchChange={(v) => setColSearchQ((m) => ({ ...m, x: v }))}
          radioName={`axis-x-${dataset.id}`}
          t={t}
          onPick={setXSel}
          nameMode={nameMode.x}
          onToggleNameMode={() => toggleNameMode('x')}
          rowGridTemplate={`${nameTrack('x')} 5px minmax(60px, 1fr)`}
          // Single divider on the name|error-bar boundary (#1329): dragging
          // it adjusts the name column; the error-bar column is the row's
          // FLEXIBLE last column (#1329d) — it absorbs whatever the name
          // doesn't use, so the row's right edge always hugs the viewport.
          // The name drag persists per section (#1328). Visible
          // spreadsheet-style column border (#1327).
          rowExtra={(id) => (
            <>
              <div
                className={`col-grip${colResizeLock?.id === 'x:name' ? ' dragging' : ''}`}
                onMouseDown={startNameResize('x')}
              />
              <Select
                className="err-select"
                title={t('dataviewer.xErrHint')}
                value={id === xSel && xErrCol !== xSel ? xErrCol : ''}
                disabled={id !== xSel}
                onChange={setXErrCol}
                // Filterable (#1361): type to narrow long column lists.
                filterable
                filterPlaceholder={t('select.filterPlaceholder')}
                filterNoMatch={t('select.filterNoMatch')}
                options={[
                  { value: '', label: t('dataviewer.none') },
                  ...numericCols
                    .filter((e) => e.type === 'number' && e.id !== xSel)
                    .map((e) => ({ value: e.id, label: t('dataviewer.errAs').replace('{name}', colNameTextByMode(e, nameMode.x)) })),
                ]}
              />
            </>
          )}
        />

        {/* Y axis */}
        {is3d ? (
          <AxisListView
            cols={numericCols}
            selected={ySel3d}
            single
            axisName={t('dataviewer.yAxis')}
            searchOpen={!!colSearchOpen.y}
            searchQ={colSearchQ.y ?? ''}
            onSearchToggle={() => toggleColSearch('y')}
            onSearchChange={(v) => setColSearchQ((m) => ({ ...m, y: v }))}
            radioName={`axis-y-${dataset.id}`}
            t={t}
            nameMode={nameMode.y}
            onToggleNameMode={() => toggleNameMode('y')}
            onPick={setYSel3d}
          />
        ) : (
          <>
            {/* DIV not LABEL — same label-hover-forwarding bug as the
                AxisListView caption (#1363): hovering the search button also
                :hover-lit the name-mode toggle via the label's implicit
                labeled control. */}
            <div className="panel-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>{t('dataviewer.yAxis')}</span>
              <button
                type="button"
                title={t('dataviewer.nameModeHint')}
                onClick={() => toggleNameMode('y')}
                // No inline fontSize: inherit the plot console's 12px so the
                // toggle text matches the axis caption next to it (#1321).
                // Explicit --text-secondary so it matches the axis caption
                // colour instead of the browser's default black text (#1324).
                style={{ lineHeight: '14px', padding: '1px 6px', cursor: 'pointer', color: 'var(--text-secondary)' }}
              >
                {nameMode.y === 'title' ? t('dataviewer.nameModeTitle') : t('dataviewer.nameModeLabel')}
              </button>
              <button
                type="button"
                title={t('dataviewer.colSearch')}
                onClick={() => toggleColSearch('y')}
                // Height matches the name-mode toggle (user bug 1): explicit
                // 18px on BOTH buttons — the raw 12px icon alone made this
                // button 2px shorter than the text toggle beside it.
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: '14px', padding: '1px 6px', height: 18, cursor: 'pointer', color: colSearchOpen.y ? 'var(--accent)' : 'var(--text-secondary)' }}
              >
                <Search size={12} />
              </button>
              {colSearchOpen.y && (
                // Inline after the search button (user bug 4) — same caption
                // row, not its own line.
                <input
                  type="text"
                  autoFocus
                  value={colSearchQ.y ?? ''}
                  placeholder={t('dataviewer.colSearchPlaceholder')}
                  onChange={(e) => setColSearchQ((m) => ({ ...m, y: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') toggleColSearch('y')
                  }}
                  style={{ flex: 1, minWidth: 0, fontSize: 12, lineHeight: '14px', padding: '1px 6px', height: 18, border: '0.5px solid var(--border-tertiary)', borderRadius: 4, background: 'transparent', color: 'var(--text-primary)', outline: 'none' }}
                />
              )}
            </div>
            <div className="y-list">
              {numericCols.length === 0 && (
                <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>{t('dataviewer.noNumericCols')}</div>
              )}
              {yQ && yShown.length === 0 && numericCols.length > 0 && (
                <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>{t('dataviewer.colSearchNoMatch')}</div>
              )}
              {yShown.map((c) => (
                // Table-style row (#1323): name (1fr) | divider | side btn
                // (22px) | err select | divider | label select (flex) — the
                // label column is the row's FLEXIBLE last column (#1329d),
                // absorbing whatever name/err don't use so the row's right
                // edge hugs the viewport. Dragging a divider redistributes
                // between columns; the label column has NO divider of its
                // own (#1329c). The Y section's name width is independent of
                // the X section's (#1329).
                <div
                  key={c.id}
                  className="axis-row"
                  style={{
                    gridTemplateColumns: `${nameTrack('y')} 5px 22px ${axisColW.yErr}px 5px minmax(60px, 1fr)`,
                  }}
                >
                  <label className="y-item" style={{ minWidth: 0 }}>
                    <input type="checkbox" checked={ySel.includes(c.id)} onChange={() => toggleY(c.id)} />
                    <span>{renderColNameByMode(c, nameMode.y)}</span>
                  </label>
                  <div
                    className={`col-grip${colResizeLock?.id === 'y:name' ? ' dragging' : ''}`}
                    onMouseDown={startNameResize('y')}
                  />
                  <button
                    type="button"
                    className="axis-side-btn"
                    title={t('dataviewer.leftRightHint')}
                    onClick={() => toggleSide(c.id)}
                    style={{
                      width: 22,
                      height: 22,
                      textAlign: 'center',
                      padding: 0,
                      opacity: ySel.includes(c.id) ? 1 : 0.35,
                    }}
                  >
                    {ySide[c.id] === 'right' ? t('graph.axis.right')[0] : t('graph.axis.left')[0]}
                  </button>
                  <Select
                    className="err-select"
                    style={{ width: axisColW.yErr }}
                    title={t('dataviewer.errorBarHint')}
                    value={errCols[c.id] ?? ''}
                    disabled={!ySel.includes(c.id)}
                    onChange={(v) => setErrCol(c.id, v)}
                    // Filterable (#1361): type to narrow long column lists.
                    filterable
                    filterPlaceholder={t('select.filterPlaceholder')}
                    filterNoMatch={t('select.filterNoMatch')}
                    options={[
                      { value: '', label: t('dataviewer.none') },
                      // Error-bar column stays in the same dataset as this Y
                      // series (cross-dataset series binding / error binding
                      // has been removed from the UI — see `seriesDs` removed
                      // in DataViewer.tsx).
                      ...numericCols
                        .filter((e) => e.type === 'number' && e.id !== c.id)
                        .map((e) => ({ value: e.id, label: t('dataviewer.errAs').replace('{name}', colNameTextByMode(e, nameMode.y)) })),
                    ]}
                  />
                  <div
                    className={`col-grip${colResizeLock?.id === 'y:yErr' ? ' dragging' : ''}`}
                    onMouseDown={startColResize('yErr')}
                  />
                  <Select
                    className="err-select"
                    title={t('dataviewer.labelCol')}
                    value={labelCols[c.id] ?? ''}
                    disabled={!ySel.includes(c.id)}
                    onChange={(v) => setLabelCol(c.id, v)}
                    // Filterable (#1361): type to narrow long column lists.
                    filterable
                    filterPlaceholder={t('select.filterPlaceholder')}
                    filterNoMatch={t('select.filterNoMatch')}
                    options={[
                      { value: '', label: t('dataviewer.errorNone') },
                      // Any other column can serve as the category source:
                      // each distinct cell value gets its own marker colour
                      // + shape on this series' points.
                      ...dataset.columns
                        .filter((e) => e.id !== c.id)
                        .map((e) => ({ value: e.id, label: colNameTextByMode(e, nameMode.y) })),
                    ]}
                  />
                </div>
              ))}
            </div>
          </>
        )}

        {/* Z axis (3D only) */}
        {is3d && (
          <AxisListView cols={numericCols} selected={zSel} single axisName={t('dataviewer.zAxis')} searchOpen={!!colSearchOpen.z} searchQ={colSearchQ.z ?? ''} onSearchToggle={() => toggleColSearch('z')} onSearchChange={(v) => setColSearchQ((m) => ({ ...m, z: v }))} radioName={`axis-z-${dataset.id}`} t={t} onPick={setZSel} />
        )}

        </div>
        <div className="ws-col-right">
        {/* Chart type — grouped dropdown */}
        <label className="panel-label">{t('dataviewer.chartType')}</label>
        <Select
          value={chart}
          onChange={(v) => setChart(v as ChartType)}
          options={
            is3d
              ? [
                  { value: 'scatter3d', label: t('chart.scatter3d') },
                  { value: 'surface', label: t('chart.surface') },
                  { value: 'heatmap', label: t('chart.heatmap') },
                ]
              : [
                  { value: 'scatter', label: t('chart.scatter'), group: t('chart.group.basic') },
                  { value: 'line', label: t('chart.line'), group: t('chart.group.basic') },
                  { value: 'scatter-line', label: t('chart.scatterLine'), group: t('chart.group.basic') },
                  { value: 'step', label: t('chart.step'), group: t('chart.group.basic') },
                  { value: 'bar', label: t('chart.bar'), group: t('chart.group.basic') },
                  { value: 'area', label: t('chart.area'), group: t('chart.group.basic') },
                  { value: 'stacked-bar', label: t('chart.stackedBar'), group: t('chart.group.stacked') },
                  { value: 'grouped-bar', label: t('chart.groupedBar'), group: t('chart.group.stacked') },
                  { value: 'stacked-area', label: t('chart.stackedArea'), group: t('chart.group.stacked') },
                  { value: 'histogram', label: t('chart.histogram'), group: t('chart.group.distribution') },
                  { value: 'errorbar', label: t('chart.errorBar'), group: t('chart.group.distribution') },
                  { value: 'box', label: t('chart.box'), group: t('chart.group.distribution') },
                  { value: 'bar-cat', label: t('chart.barCat'), group: t('chart.group.distribution') },
                  { value: 'pie', label: t('chart.pie'), group: t('chart.group.composition') },
                  { value: 'funnel', label: t('chart.funnel'), group: t('chart.group.composition') },
                  { value: 'radar', label: t('chart.radar'), group: t('chart.group.composition') },
                  { value: 'bubble', label: t('chart.bubble'), group: t('chart.group.relations') },
                ]
          }
        />

        {!is3d && chart === 'histogram' && (
          <div className="stat-opts">
            <label className="panel-label">{t('dataviewer.binning')}</label>
            <Select
              value={histMethod}
              onChange={(v) => setHistMethod(v as 'sturges' | 'scott' | 'fd' | 'fixed')}
              options={[
                { value: 'sturges', label: t('dataviewer.bin.sturges') },
                { value: 'scott', label: t('dataviewer.bin.scott') },
                { value: 'fd', label: t('dataviewer.bin.fd') },
                { value: 'fixed', label: t('dataviewer.bin.fixed') },
              ]}
            />
            {histMethod === 'fixed' && (
              <ClearableNumber
                className="stat-num"
                min={1}
                max={100}
                value={histBins}
                onChange={(v) => setHistBins(v)}
              />
            )}
            <label className="panel-check">
              <input type="checkbox" checked={histNorm} onChange={(e) => setHistNorm(e.target.checked)} />
              {t('dataviewer.normalOverlay')}
            </label>
          </div>
        )}

        {!is3d && chart === 'box' && (
          <div className="stat-opts">
            <label className="panel-check">
              <input type="checkbox" checked={boxMean} onChange={(e) => setBoxMean(e.target.checked)} />
              {t('dataviewer.showMean')}
            </label>
            <label className="panel-check">
              <input type="checkbox" checked={boxOutliers} onChange={(e) => setBoxOutliers(e.target.checked)} />
              {t('dataviewer.showOutliers')}
            </label>
          </div>
        )}

        {/* Grouped bar has no statistical options: bars are clustered by column
            TITLE, stacked within a cluster, and the error bars come from each
            Y column's explicit error-column binding (the σ dropdown below). */}
        {!is3d && chart === 'grouped-bar' && (
          <div className="stat-opts">
            <span className="stat-hint">{t('dataviewer.groupedBarHint')}</span>
          </div>
        )}

        {!is3d && chart === 'bar-cat' && (
          <div className="stat-opts">
            <label className="panel-label">{t('dataviewer.errorBar')}</label>
            <Select
              value={barErr}
              onChange={(v) => setBarErr(v as 'sd' | 'se' | 'none')}
              options={[
                { value: 'sd', label: t('dataviewer.errorMeanSD') },
                { value: 'se', label: t('dataviewer.errorMeanSE') },
                { value: 'none', label: t('dataviewer.errorNone') },
              ]}
            />
          </div>
        )}

        {!is3d && (
          <>
            <label className="panel-check">
              <input type="checkbox" checked={xLog} onChange={(e) => setXLog(e.target.checked)} />
              {t('dataviewer.logX')}
            </label>
            <label className="panel-check">
              <input type="checkbox" checked={yLog} onChange={(e) => setYLog(e.target.checked)} />
              {t('dataviewer.logY')}
            </label>
          </>
        )}
        </div>
        </div>
        {!isPhoneWeb && <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label className="panel-label">{t('graph.templates')}</label>
          <Select
            value={tplId || '__load'}
            onChange={(v) => {
              if (v === '__load') return
              setTplId(v)
            }}
            options={[
              { value: '__load', label: t('graph.tplLoad') },
              ...listTemplates().map((tmpl) => ({ value: tmpl.id, label: tmpl.name })),
            ]}
          />
        </div>}
      </div>
      <div className="plot-console-footer">
        <button
          className="primary"
          disabled={is3d ? !ySel3d || !zSel : ySel.length === 0}
          onClick={onPlot}
        >
          {t('dataviewer.plotGraph')}
        </button>
      </div>
    </div>
  )

  return (
    <>
      {showFormula && (
        <div className="modal-overlay" onMouseDown={() => setShowFormula(false)}>
          <div className="modal-panel" onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-title">{t('dataviewer.addFormulaCol')}</div>
            <div className="modal-body">
              <label className="panel-label">{t('dataviewer.columnName')}</label>
              <input
                className="formula-input"
                value={formulaName}
                onChange={(e) => setFormulaName(e.target.value)}
                placeholder={t('dataviewer.columnName')}
                autoFocus
              />
              <label className="panel-label">{t('dataviewer.formula')}</label>
              <textarea
                className="formula-textarea"
                value={formulaExpr}
                onChange={(e) => {
                  setFormulaExpr(e.target.value)
                  setFormulaError('')
                }}
                placeholder={t('dataviewer.formulaHint')}
                rows={3}
              />
              <div className="formula-hint">
                {t('dataviewer.formulaHint')}
              </div>
              {formulaError && <div className="formula-error">⚠ {formulaError}</div>}
              {formulaPreview?.error && !formulaError && (
                <div className="formula-error">⚠ {formulaPreview.error}</div>
              )}
              {formulaPreview?.values && (
                <div className="formula-preview">
                  {t('dataviewer.previewFirst')}
                  {formulaPreview.values.map((v) => (Number.isFinite(v) ? v.toFixed(3) : '·')).join(', ')}
                  {formulaPreview.values.length >= 6 ? ' …' : ''}]
                </div>
              )}
            </div>
            <div className="modal-actions">
              <button onClick={() => setShowFormula(false)}>{t('common.cancel')}</button>
              <button className="primary" onClick={confirmFormula}>{t('dataviewer.addColumnBtn')}</button>
            </div>
          </div>
        </div>
      )}
      {showSort && (
        <div className="modal-overlay" onMouseDown={() => setShowSort(false)}>
          <div className="modal-panel" style={{ width: 380, maxWidth: '92vw' }} onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-title">{t('dataviewer.sort')}</div>
            <div className="modal-body" style={{ gap: 10 }}>
              <div>
                <label className="panel-label">{t('dataviewer.sortColumn')}</label>
                <select value={sortCol} onChange={(e) => setSortCol(e.target.value)} style={{ width: '100%' }}>
                  {dataset.columns.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="panel-label">{t('dataviewer.sort')}</label>
                <div className="flex gap-1">
                  <button className={sortDir === 'asc' ? 'active' : ''} onClick={() => setSortDir('asc')}>{t('dataviewer.sortAsc')}</button>
                  <button className={sortDir === 'desc' ? 'active' : ''} onClick={() => setSortDir('desc')}>{t('dataviewer.sortDesc')}</button>
                </div>
              </div>
            </div>
            <div className="modal-actions">
              <button onClick={() => setShowSort(false)}>{t('common.cancel')}</button>
              <button
                className="primary"
                disabled={!sortCol}
                onClick={() => {
                  if (!sortCol) return
                  sortRows(docId, sortCol, sortDir)
                  setShowSort(false)
                }}
              >
                {t('dataviewer.sortApply')}
              </button>
            </div>
          </div>
        </div>
      )}
      {showFilter && (
        <div className="modal-overlay" onMouseDown={() => setShowFilter(false)}>
          <div className="modal-panel" style={{ width: 560, maxWidth: '94vw' }} onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-title">{t('dataviewer.filter')}</div>
            <div className="modal-body" style={{ gap: 8 }}>
              {filterRules.length === 0 && (
                <div className="formula-hint">{t('dataviewer.noRowsMatched')}</div>
              )}
              {filterRules.map((rule, idx) => (
                <div key={idx} className="filter-rule-row">
                  <select value={rule.colId} onChange={(e) => {
                    const next = filterRules.slice()
                    next[idx] = { ...rule, colId: e.target.value }
                    setFilterRules(next)
                  }} style={{ flex: '1 1 40%' }}>
                    {dataset.columns.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                  <select value={rule.op} onChange={(e) => {
                    const next = filterRules.slice()
                    next[idx] = { ...rule, op: e.target.value as FilterOp }
                    setFilterRules(next)
                  }} style={{ flex: '1 1 30%' }}>
                    {(['eq','ne','lt','le','gt','ge','contains','empty','notEmpty'] as FilterOp[]).map((op) => (
                      <option key={op} value={op}>{t(`dataviewer.op.${op}`)}</option>
                    ))}
                  </select>
                  {rule.op !== 'empty' && rule.op !== 'notEmpty' && (
                    <input
                      className="formula-input"
                      value={rule.value}
                      onChange={(e) => {
                        const next = filterRules.slice()
                        next[idx] = { ...rule, value: e.target.value }
                        setFilterRules(next)
                      }}
                      placeholder={t('dataviewer.filterValue')}
                      style={{ flex: '1 1 22%' }}
                    />
                  )}
                  <button
                    className="filter-rule-del"
                    title={t('dataviewer.filterRemoveRule')}
                    onClick={() => setFilterRules(filterRules.filter((_, i) => i !== idx))}
                  >
                    ×
                  </button>
                </div>
              ))}
              <button
                className="filter-add-rule"
                onClick={() => setFilterRules([...filterRules, { colId: dataset.columns[0]?.id ?? '', op: 'eq', value: '' }])}
              >
                + {t('dataviewer.filterAddRule')}
              </button>
              {filterMatched >= 0 && (
                <div className="formula-hint">
                  {filterMatched === 0
                    ? t('dataviewer.noRowsMatched')
                    : `${t('dataviewer.filterApply')}: ${filterMatched}`}
                </div>
              )}
            </div>
            <div className="modal-actions">
              <button onClick={() => setShowFilter(false)}>{t('common.cancel')}</button>
              <button
                className="primary"
                disabled={filterRules.length === 0}
                onClick={() => {
                  if (filterRules.length === 0) return
                  if (!window.confirm(t('dataviewer.confirmFilterBody'))) return
                  filterRows(docId, filterRules as FilterRule[])
                  setShowFilter(false)
                }}
              >
                {t('dataviewer.filterApply')}
              </button>
            </div>
          </div>
        </div>
      )}
      {showMissing && (
        <div className="modal-overlay" onMouseDown={() => setShowMissing(false)}>
          <div className="modal-panel" style={{ width: 420, maxWidth: '92vw' }} onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-title">{t('dataviewer.missing')}</div>
            <div className="modal-body" style={{ gap: 10 }}>
              <div>
                <label className="panel-label">{t('dataviewer.missingScope')}</label>
                <select value={missingScope} onChange={(e) => setMissingScope(e.target.value)} style={{ width: '100%' }}>
                  <option value="all">{t('dataviewer.missingAllCols')}</option>
                  {dataset.columns.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="panel-label">{t('dataviewer.missingMode')}</label>
                <select value={missingMode} onChange={(e) => setMissingMode(e.target.value as MissingMode)} style={{ width: '100%' }}>
                  <option value="deleteRow">{t('dataviewer.missingDeleteRow')}</option>
                  <option value="fillFixed">{t('dataviewer.missingFillFixed')}</option>
                  <option value="fillMean">{t('dataviewer.missingFillMean')}</option>
                  <option value="fillMedian">{t('dataviewer.missingFillMedian')}</option>
                  <option value="interpolate">{t('dataviewer.missingInterpolate')}</option>
                </select>
              </div>
              {missingMode === 'fillFixed' && (
                <div>
                  <label className="panel-label">{t('dataviewer.missingFixedValue')}</label>
                  <input
                    className="formula-input"
                    value={missingFixed}
                    onChange={(e) => setMissingFixed(e.target.value)}
                    placeholder={t('dataviewer.missingFixedValue')}
                  />
                </div>
              )}
            </div>
            <div className="modal-actions">
              <button onClick={() => setShowMissing(false)}>{t('common.cancel')}</button>
              <button
                className="primary"
                onClick={() => {
                  if (missingMode === 'deleteRow' && !window.confirm(t('dataviewer.confirmMissingBody'))) return
                  handleMissing(docId, missingScope as MissingScope, missingMode, missingFixed)
                  setShowMissing(false)
                }}
              >
                {t('dataviewer.missingApply')}
              </button>
            </div>
          </div>
        </div>
      )}
      <div
        ref={rootRef}
        data-region="dataviewer"
        className="fill"
        style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}
        // Capture-phase mousedown, BEFORE AG Grid's own cell mousedown handler.
        // AG Grid's cell mousedown (main.esm.mjs onMouseDown) calls focusCell()
        // — which fires onCellFocused and would collapse our box selection to a
        // single cell — and only AFTER that dispatches the cellMouseDown event
        // that our onCellMouseDown listens to. So any "is this a right-click"
        // flag set in onCellMouseDown is recorded TOO LATE: onCellFocused has
        // already run (and collapsed the box). Setting the flag here, in the
        // capture phase on the ancestor, guarantees it is true before AG Grid's
        // focusCell → onCellFocused for a right button.
        onMouseDownCapture={(e) => {
          rightClickRef.current = e.button !== 0
          // ── Formula "pointing" mode ─────────────────────────────────────────
          // While editing a formula (auto-entered right after typing `=`, like
          // Excel) a mousedown on a grid cell should START a range selection (to
          // build an A1:B5 reference) rather than navigating / focusing the grid.
          // We read the cell coordinates here — BEFORE AG Grid's own mousedown
          // listener (an ancestor of this div) — and stopPropagation so AG Grid
          // never sees the event and never stops the editor / steals focus. The
          // input keeps focus throughout the gesture. Clicks inside the editor
          // itself are released so the user can position the text caret normally.
          if (isFormulaPointing()) {
            if ((e.target as HTMLElement)?.closest?.('.tex-cell-editor')) return
            const cell = (e.target as HTMLElement)?.closest?.('.ag-cell') as HTMLElement | null
            if (cell && e.button === 0) {
              const rowEl = cell.closest('.ag-row')
              const rowId = rowEl?.getAttribute('row-id')
              const colId = cell.getAttribute('col-id')
              if (colId && colId !== '__row__' && rowId != null) {
                e.preventDefault()
                e.stopPropagation()
                const order =
                  gridApiRef.current?.getAllDisplayedColumns?.()?.map((c: any) => c.getColId()) ?? []
                cellRange.start({ row: Number(rowId), colId }, order as string[])
                pointingDragRef.current = true
              }
            }
          }
        }}
        onMouseMoveCapture={(e) => {
          // While pointing, extend the (blue) range to whatever cell the pointer
          // is over. `cellRange.inRange` highlight repaints via its onChange hook.
          if (!isFormulaPointing() || !pointingDragRef.current) return
          const cell = (e.target as HTMLElement)?.closest?.('.ag-cell') as HTMLElement | null
          if (!cell) return
          const rowEl = cell.closest('.ag-row')
          const rowId = rowEl?.getAttribute('row-id')
          const colId = cell.getAttribute('col-id')
          if (colId && colId !== '__row__' && rowId != null) {
            cellRange.extend({ row: Number(rowId), colId })
          }
        }}
        onMouseUpCapture={(e) => {
          // Finalise the pointing gesture: build the A1 reference, clear the
          // highlight, and inject it at the editor caret. Pointing mode stays ON
          // (so the next click appends another ref, e.g. `=sum(A1:A2, C1:C2)`);
          // it only ends on commit (Enter/Esc) or when the editor unmounts.
          if (!isFormulaPointing() || !pointingDragRef.current) return
          pointingDragRef.current = false
          e.preventDefault()
          e.stopPropagation()
          const a1 = buildA1FromRange(docId)
          cellRange.clear()
          const h = getFormulaPointingHandle()
          if (a1 && h) h.insertRange(a1)
        }}
        onContextMenu={(e) => {
          // Column headers already own their right-click menu (ColumnHeader);
          // everywhere else a right-click on a data cell opens the delete
          // context menu (Delete selected rows / columns).
          const t = e.target as HTMLElement | null
          if (!t?.closest?.('.ag-header-cell')) {
            const cell = t?.closest?.('.ag-cell') as HTMLElement | null
            if (cell) {
              e.preventDefault()
              const rowIdx = Number(cell.closest('.ag-row')?.getAttribute('row-index'))
              const colId = cell.getAttribute('col-id') ?? undefined
              // Make the right-clicked cell the cut/copy target when it isn't
              // already part of an active selection. Mirrors Excel: right-
              // clicking outside a selection selects that cell (so cut/copy act
              // on it); right-clicking inside keeps the whole range. This also
              // fixes a stale header selection wrongly routing a body-cell cut
              // into the header-clear branch (leaving the data untouched).
              if (colId && colId !== '__row__' && !cellRange.inRange(rowIdx, colId)) {
                const order =
                  gridApiRef.current?.getAllDisplayedColumns?.()?.map((c: any) => c.getColId()) ?? []
                cellRange.start({ row: rowIdx, colId }, order as string[])
              }
              setCellCtx({ x: e.clientX, y: e.clientY, row: rowIdx, colId })
            }
          }
        }}
        onBlurCapture={(e) => {
          // Keep a cell editor alive across APP SWITCHES. AG Grid stops editing
          // on any viewport focusout whose relatedTarget is null (window lost
          // focus → switch to another app). Intercept exactly that case in the
          // capture phase so the event never reaches AG Grid's handler; the
          // editor stays open and regains focus when the user switches back.
          if (!e.relatedTarget) {
            const t = e.target as HTMLElement
            // Custom editor renders `.tex-cell-editor`; AG Grid's default
            // editors use `.ag-cell-editor` / `.ag-cell-inline-editing`.
            if (t.closest?.('.tex-cell-editor, .ag-cell-editor, .ag-cell-inline-editing')) e.stopPropagation()
          }
        }}
      >
        <ViewerFrame toolbar={toolbar} toolbox={toolbox} panel={plotConsole}>
          <div ref={gridWrapRef} className={`${gridTheme} fill dataviewer-grid`} style={{ minHeight: 0, width: '100%' }}>
        <AgGridReact
          onGridReady={handleGridReady}
          onCellEditingStopped={(e: any) => {
            // The editor is gone — clear the editing flag so onCellKeyDown's
            // Escape guard (task #842) will clear the selection again on a
            // subsequent non-editing Escape.
            editingRef.current = false
            cellRange.setEditing(false)
            // Defensive: a press-drag state must not survive the edit. After the
            // editor closes (Esc / Enter / blur) any leftover button-held /
            // pending-anchor flag would let the next mousemove wrongly start a
            // box selection. Wipe them so box-select can only re-arm on a fresh
            // mousedown (long-press requirement). The selection rectangle itself
            // is intentionally preserved (the cell stays selected + focused).
            mouseDownRef.current = false
            pendingAnchorRef.current = null
            downPosRef.current = null
            // AG Grid ALWAYS fires this when an edit stops (Enter, blur,
            // click-away, API). The event field is `newValue` (NOT `value` —
            // CellEditingStoppedEvent has no `value` property). The custom
            // editor persists to the store itself on Enter/blur; when a
            // click-away tears the editor down first (valueSetter returns
            // false so AG Grid never writes), this is the deterministic place
            // to save the pending value.
            const row = e?.node?.data?.__row ?? e?.rowIndex
            const colId = e?.column?.getColId?.()
            if (row == null || colId == null || e?.newValue == null) return
            const ds = useDatasetStore.getState().datasets[docId]
            const col = ds?.columns.find((c) => c.id === colId)
            if (!col) return
            // A formula cell is persisted by the editor's own commit() (which calls
            // setCellFormula and writes the computed result into `values`). Skipping
            // here avoids clobbering the formula with its own source text.
            if (col.cellFormulas && Object.prototype.hasOwnProperty.call(col.cellFormulas, row)) return
            const cur = col.values[row]
            const curStr =
              cur === undefined || (typeof cur === 'number' && Number.isNaN(cur)) ? '' : String(cur)
            const newStr = String(e.newValue).trim()
            const same =
              curStr === newStr ||
              (!Number.isNaN(Number(curStr)) && !Number.isNaN(Number(newStr)) && Number(curStr) === Number(newStr))
            if (same) return // already committed by the editor's own path
            const raw = newStr
            let val: number | string = raw
            if (raw === '') val = NaN
            else if (col.type === 'number') {
              const n = Number(raw)
              val = Number.isFinite(n) ? n : raw
            }
            setCell(docId, colId, row, val)
          }}
          onBodyScroll={saveGrid}
          onColumnResized={saveGrid}
          onSortChanged={saveGrid}
          onFilterChanged={saveGrid}
          onColumnMoved={(e: any) => {
            // Only re-sync once the drag settles (not on every intermediate
            // move) to avoid thrashing the store mid-drag.
            if (e?.finished) syncColumnOrder(e.api)
          }}
          // ── Box (range) cell selection ──────────────────────────────────
          // AG Grid Community has no cell-range selection, so we track an
          // anchor + focus ourselves and highlight the in-between rectangle.
          onCellMouseDown={(e: any) => {
            // Only the LEFT button starts a box selection / edit. A right-click
            // is a context-menu invocation: mark it (rightClickRef) so the
            // subsequent onCellFocused does NOT collapse an existing box
            // selection down to the right-clicked cell — the menu must operate
            // on the WHOLE range. A left press clears the flag.
            const isRight = !!(e.event && e.event.button !== 0)
            rightClickRef.current = isRight
            if (isRight) return
            const colId = e.column?.getColId?.()
            if (!colId || colId === '__row__') return
            const row = e.node?.rowIndex
            if (typeof row !== 'number' || row < 0) return
            // Defer the box-selection anchor: record the pending cell but do NOT
            // start the range yet. We only start it once the pointer crosses
            // into a DIFFERENT cell (see onCellMouseOver). A clean mousedown +
            // mouseup with no drag is a single click → SELECT (onCellClicked);
            // a second click on the already-selected cell opens the editor.
            // This is what lets "single click selects" coexist with "drag draws
            // a box selection" — AG Grid's own `singleClickEdit` can't, because
            // it opens the editor on mousedown and would steal the drag.
            mouseDownRef.current = true
            cellDragRef.current = false
            // Record the mousedown position so onCellMouseOver can tell a real
            // drag (pointer moved > DRAG_THRESHOLD_PX) apart from a plain click.
            downPosRef.current = e.event ? { x: e.event.clientX, y: e.event.clientY } : null
            lastMouseRef.current = e.event ? { x: e.event.clientX, y: e.event.clientY } : null
            // NOTE: we deliberately do NOT clear() the selection here. The
            // "select-first" model (task #842) requires the cell to stay
            // selected across mousedown so onCellClicked can detect a *second*
            // click on an already-selected cell and open the editor. Any real
            // box drag (onCellMouseOver) or fresh click (onCellClicked) replaces
            // the selection via cellRange.start(), so a stale selection is always
            // overwritten before it can persist.
            const order = (e.api?.getAllDisplayedColumns?.() ?? []).map((c: any) => c.getColId())
            // Defer the box-selection anchor: record the pending cell but do NOT
            // begin the drag on mousedown. We only promote it into a real
            // rectangle once the pointer crosses into a DIFFERENT cell while the
            // button is held (see onCellMouseOver). This is what stops a single
            // click — including a click that opens the editor — from ever
            // entering box-select mode (box selection engages only on a real
            // press-drag, per the long-press requirement). The anchor is also the
            // UNIFIED drag anchor, so a drag that continues UP into the header
            // bands extends the same rectangle (the header onMouseOver calls the
            // SAME extendDragTo).
            pendingAnchorRef.current = { row, colId, order }
            pendingEditRef.current = {
              row,
              colId,
              order,
            }
          }}
          onCellMouseOver={(e: any) => {
            // Never box-select while a cell editor is open — the click that
            // opened the editor must NOT be treated as a range drag, and moving
            // the mouse over other cells during edit must not paint a box.
            if (cellRange.isEditing()) return
            // A body box drag is active only while the LEFT button is held
            // (mouseDownRef) OR a header-origin drag is in progress (isDragActive)
            // — so a box engages ONLY on a real press-drag, never on a plain click
            // or on hover after releasing the button.
            if (!mouseDownRef.current && !cellRange.isDragActive()) return
            const colId = e.column?.getColId?.()
            if (!colId || colId === '__row__') return
            const row = e.node?.rowIndex
            if (typeof row !== 'number' || row < 0) return
            // The pixel threshold only guards BODY-origin drags; a header-origin
            // drag is already a deliberate band/cell cross, so no threshold.
            if (mouseDownRef.current && downPosRef.current && e.event) {
              const dx = e.event.clientX - downPosRef.current.x
              const dy = e.event.clientY - downPosRef.current.y
              if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
            }
            // Promote the deferred anchor into a real rectangle ONLY once the
            // pointer crosses into a DIFFERENT cell with the button held. A plain
            // click never crosses a cell, so it never starts a box. A header-
            // origin drag already set isDragActive + its own pending anchor, so
            // we must NOT overwrite it here.
            if (!cellRange.isDragStarted() && !cellRange.isDragActive() && pendingAnchorRef.current) {
              cellRange.beginDrag(pendingAnchorRef.current, pendingAnchorRef.current.order)
            }
            // Task #1316: a colpick-origin drag (thin strip above the Title
            // band) selects WHOLE COLUMNS — sweeping down into the body must
            // extend the rectangle to the LAST body row of the pointer's
            // column, not collapse it to the literal pointer cell.
            const before = cellRange.isDragStarted()
            if (cellRange.getDragSrc() === 'colpick') {
              const dispCount = e.api?.getDisplayedRowCount?.() ?? 0
              const lastRow = dispCount > 0 ? dispCount - 1 : row
              cellRange.extendDragTo(lastRow, colId)
            } else {
              cellRange.extendDragTo(row, colId)
            }
            if (cellRange.isDragStarted() && !before) cellDragRef.current = true
          }}
          onCellClicked={(e: any) => {
            // A pure click (mousedown + mouseup on the same cell, no drag).
            // AG Grid does NOT fire onCellClicked for a drag, so this branch is
            // only reached for genuine clicks. If the press had crossed into a
            // different cell it was a box selection → leave it, don't edit.
            const wasDrag = cellDragRef.current
            cellDragRef.current = false
            if (wasDrag) return
            // Shift/Ctrl/Cmd+click (task #1290). Runs BEFORE the edit-arming
            // gate: a modifier click never edits, it reshapes the selection.
            //   shift    → extend the rectangle to this cell (min/max box)
            //   ctrl/cmd → toggle this cell in/out of the discrete set
            // With no existing selection a modifier click behaves like a plain
            // first click: it seeds a 1-cell selection (Excel-style anchor).
            const mev = e.event as MouseEvent | undefined
            if (mev && (mev.shiftKey || mev.ctrlKey || mev.metaKey)) {
              const row = e.node?.rowIndex
              const colId = e.column?.getColId?.()
              if (typeof row === 'number' && row >= 0 && colId && colId !== '__row__') {
                if (cellRange.isEmpty()) {
                  const order = (e.api?.getAllDisplayedColumns?.() ?? [])
                    .map((c: any) => c.getColId())
                    .filter((id: string) => id !== '__row__')
                  cellRange.start({ row, colId }, order.length ? order : cellRange.colOrder)
                  cellRange.armEditCell(row, colId)
                } else if (mev.shiftKey) {
                  cellRange.extend({ row, colId })
                  cellRange.disarmEditCell()
                } else {
                  cellRange.toggleCtrlCell({ row, colId })
                  cellRange.disarmEditCell()
                }
              }
              pendingEditRef.current = null
              return
            }
            if (!pendingEditRef.current) return
            const row = e.node?.rowIndex
            const colId = e.column?.getColId?.()
            if (typeof row !== 'number' || row < 0 || !colId || colId === '__row__') return
            const colDef: any = e.column?.getColDef?.()
            // Decide edit vs. select using the explicit EDIT-ARMED flag, NOT
            // `isSingleCell`. `onCellFocused` (fired on mousedown) pre-sets the
            // blue range to the clicked cell as a 1-cell selection *before* this
            // click handler runs, so `isSingleCell` would already be true on a
            // FIRST click and wrongly open the editor immediately — that is the
            // "single click enters edit mode" bug. `editArmed` is only set by an
            // EXPLICIT prior selection (this handler's else-branch on the first
            // click, or arrow-key navigation in onCellKeyDown), so it correctly
            // distinguishes a first click (select only) from a second click on an
            // already-selected cell (→ edit). This is the click half of the
            // "select-first" model (task #842).
            if (cellRange.isEditArmed(row, colId)) {
              // SECOND click on an already-selected/armed cell → enter edit mode
              // (task #842 "select-first" model). Non-editable cells simply stay
              // selected (no editor to open); editable cells open the editor.
              // The selection rectangle is intentionally KEPT — onCellEditingStarted
              // re-asserts it as a 1-cell highlight — so that pressing Esc later
              // exits edit mode yet leaves the cell selected & focused.
              if (colDef?.editable) {
                try {
                  e.api?.startEditingCell?.({ rowIndex: row, colKey: colId })
                } catch {
                  /* ignore */
                }
              }
            } else {
              // FIRST click (or a click on a different cell / a multi-cell
              // range) → just SELECT this cell as a 1-cell range. We do NOT open
              // the editor on the first click, regardless of editability. Arm it
              // for type-to-edit so the NEXT keystroke edits (select-first model,
              // task #842) — an explicit click counts as an explicit selection.
              cellRange.start(
                { row, colId },
                (e.api?.getAllDisplayedColumns?.() ?? []).map((c: any) => c.getColId()),
              )
              cellRange.armEditCell(row, colId)
            }
            // Release the pending cell now that the click has been handled.
            // (It used to be cleared in the global mouseup handler, but that
            // listener now runs in the capture phase — before onCellClicked — so
            // clearing it here keeps the select-first logic intact.)
            pendingEditRef.current = null
          }}
          onCellEditingStarted={(e: any) => {
            // Entering edit mode (second click / Enter / F2). Per the
            // "select-first" model (task #842) we must KEEP the cell selected —
            // NOT clear it — so pressing Esc exits edit mode yet leaves the cell
            // highlighted and focused (Excel behaviour). Re-assert it as a clean
            // 1-cell range anchored on the cell now being edited.
            editingRef.current = true
            cellRange.setEditing(true)
            // Editing and box-dragging are mutually exclusive. The press that
            // opened the editor (or a stray move during edit) must NEVER be
            // treated as the START of a range drag. Wipe every body-drag tracker
            // so a mousemove AFTER Esc-to-exit can't promote into a box — box
            // selection engages ONLY on a real press-drag (the long-press
            // requirement). NOTE: this only resets drag state, not the selection
            // rectangle; the 1-cell highlight is re-asserted just below.
            mouseDownRef.current = false
            pendingAnchorRef.current = null
            downPosRef.current = null
            cellDragRef.current = false
            cellRange.endDrag()
            const colId = e?.column?.getColId?.()
            const row = e?.node?.rowIndex
            if (colId && typeof row === 'number' && row >= 0) {
              cellRange.start(
                { row, colId },
                (e.api?.getAllDisplayedColumns?.() ?? []).map((c: any) => c.getColId()),
              )
            }
          }}
          onCellKeyDown={(e: any) => {
            const ev: KeyboardEvent | undefined = e.event
            if (!ev) return
            // Arrow-key navigation lands focus on a new cell — treat that as an
            // explicit selection and arm it for type-to-edit (select-first model,
            // task #842), so the NEXT printable key edits (just like a click).
            // We only arm while NOT editing (the editor owns its own keys).
            if (
              !editingRef.current &&
              !ev.shiftKey &&
              (ev.key === 'ArrowUp' ||
                ev.key === 'ArrowDown' ||
                ev.key === 'ArrowLeft' ||
                ev.key === 'ArrowRight')
            ) {
              const fc = e.api?.getFocusedCell?.()
              const fr = fc?.rowIndex
              const fcid = fc?.column?.getColId?.()
              if (typeof fr === 'number' && fr >= 0 && fcid && fcid !== '__row__') {
                cellRange.armEditCell(fr, fcid)
              }
            }
            if ((ev.ctrlKey || ev.metaKey) && (ev.key === 'c' || ev.key === 'C')) {
              const tsv = buildRangeTsv(e.api)
              if (tsv != null) {
                ev.preventDefault()
                ev.stopPropagation()
                navigator.clipboard?.writeText(tsv)
              }
            } else if ((ev.ctrlKey || ev.metaKey) && (ev.key === 'x' || ev.key === 'X')) {
              // Cut: copy the selection/focused cell, then clear it.
              ev.preventDefault()
              ev.stopPropagation()
              void ctxCut()
            } else if (ev.key === 'Escape') {
              // Esc on a NON-editing (focused-but-not-editing) cell clears the
              // selection. While EDITING, the editor's own keydown handler owns
              // Esc — it exits edit mode but deliberately keeps the cell
              // selected (task #842) — so we must NOT clear here in that case.
              if (!editingRef.current) cellRange.clear()
            }
          }}
          // Keep the blue SELECTION background (driven by `cellRange`) glued to
          // AG Grid's focused cell, so arrow-key navigation moves BOTH the focus
          // border AND the blue fill. Without this, pressing an arrow key only
          // moved the native focus border while the previously-clicked cell kept
          // its blue background (the two highlights diverged).
          //
          // We skip: (1) while a cell is genuinely being edited — gated on
          // AG Grid's live `getEditingCells()` (NOT the `editingRef` flag,
          // which can stay stale after an Esc-to-exit-edit) — so the editor
          // keeps owning the highlight and `onCellEditingStarted` has already
          // re-asserted a 1-cell range; (2) a
          // mouse button currently held over a body cell (`mouseDownRef`), which
          // covers an in-progress box-select drag, so we never collapse the
          // user's drag range. We deliberately do NOT gate on `cellRange.selecting`
          // here: a plain single CLICK also leaves `selecting === true` with no
          // matching `end()` (the click path never calls end()), so gating on it
          // would permanently freeze the blue background and block arrow-key
          // navigation after a click — exactly the bug this handler was added to
          // fix; and (3) the pinned row-index column / non-body focus (rowIndex < 0).
          // Header-band DOM focus (handled in ColumnHeader) never reaches here.
          onCellFocused={(e: any) => {
            const row = e?.rowIndex
            const colId = e?.column?.getColId?.()
            // Shift+Arrow keyboard extension moves AG Grid's focused cell to the
            // extended range's focus (api.setFocusedCell) — the resulting sync
            // must NOT collapse the rectangle back to that single cell. The
            // skip condition is the EVENT CELL ITSELF, not a timing flag: AG
            // Grid dispatches grid events through an async queue (batched
            // setTimeout 0), so a setTimeout-based guard can be cleared BEFORE
            // this handler runs and the collapse would slip through. A focus
            // event whose cell EQUALS the range's current focus is our own
            // setFocusedCell echo (cellRange.extend ran synchronously in
            // suppressKeyboardEvent, before this async handler) → skip. A
            // genuine keyboard navigation lands on a DIFFERENT cell than
            // cellRange.focus → the glue below still collapses the range to it,
            // returning to single-cell navigation mode (plain ArrowDown after
            // an extension).
            if (
              cellRange.focus &&
              typeof row === 'number' &&
              colId &&
              row === cellRange.focus.row &&
              colId === cellRange.focus.colId
            ) {
              return
            }
            // Shift/Ctrl/Cmd+CLICK (task #1290): the modifier click extends the
            // rectangle (shift) or toggles a discrete cell (ctrl/cmd) in
            // onCellClicked. The mousedown-ordered focus sync for that click
            // must NOT collapse the existing selection to the clicked cell —
            // by the time this async handler flushes, mouseDownRef has already
            // been reset by the window mouseup, so the gate below can't catch
            // it. The AG Grid event itself does NOT carry the modifier for
            // mouse-initiated focus (its `event` lacks shiftKey/ctrlKey), so we
            // fall back to `mouseModRef`, captured synchronously at the
            // physical mousedown (see its comment for the freshness window).
            // A KeyboardEvent focus sync (Shift+Arrow) DOES carry shiftKey —
            // skipping the collapse there is equally correct, since the
            // extension already ran in suppressKeyboardEvent. Only skip when a
            // selection actually exists — a modifier click on an empty grid
            // still needs the normal start() to seed the anchor.
            const mev = e?.event as MouseEvent | KeyboardEvent | undefined
            const evMod = !!(mev && (mev.shiftKey || mev.ctrlKey || mev.metaKey))
            const mm = mouseModRef.current
            const mmMod = !!(
              mm &&
              Date.now() - mm.t < 600 &&
              (mm.shift || mm.ctrl || mm.meta)
            )
            if ((evMod || mmMod) && !cellRange.isEmpty()) {
              mouseModRef.current = null // consume — don't suppress later flushes
              return
            }
            // Gate on AG Grid's LIVE editing state, not the self-managed
            // `editingRef` flag. The custom cell editor cancels via
            // `api.stopEditing(true)` on Esc and refocuses the same cell; event
            // ordering means `onCellEditingStopped` (which clears `editingRef`)
            // may not have fired yet when the next `onCellFocused` arrives,
            // leaving the flag stale-`true` and permanently blocking arrow-key
            // selection after an Esc-to-exit-edit. The live editing set is
            // authoritative: non-empty while a cell is genuinely being edited
            // (we skip, letting the editor own the highlight), empty once
            // editing truly ends (we proceed and glue the blue range to focus).
            if ((e.api?.getEditingCells?.()?.length ?? 0) > 0) return
            // A right-click (context-menu) focus must NOT collapse the box
            // selection: the menu acts on the whole range, so keep the existing
            // rectangle and let onContextMenu decide (it only narrows to the
            // right-clicked cell when that cell is OUTSIDE the current range).
            if (rightClickRef.current) {
              rightClickRef.current = false
              return
            }
            if (mouseDownRef.current || cellRange.isHeaderDragging()) return
            // Skip the sync while a header-band keyboard navigation is moving
            // the DOM focus onto a band div. AG Grid v32 re-asserts the body
            // cell at row 0 of the column as the "focused cell" and fires a
            // spurious onCellFocused(rowIndex:0) for that move; the band handler
            // has already set the correct blue range (a NEGATIVE row), so we
            // must not clobber it and paint data row 0. (Backup check: if the
            // real DOM focus is on a band div, suppress too — covers any late
            // async fire after the in-flight flag is cleared.)
            if (isHeaderNavFocusing()) return
            const ae = document.activeElement as HTMLElement | null
            if (ae && typeof ae.matches === 'function' && ae.matches('[data-band-field]')) return
            if (typeof row !== 'number' || row < 0 || !colId || colId === '__row__') return
            const order = (e.api?.getAllDisplayedColumns?.() ?? [])
              .map((c: any) => c.getColId())
              .filter((id: string) => id !== '__row__')
            cellRange.start({ row, colId }, order.length ? order : cellRange.colOrder)
          }}
          rowData={rowData}
          columnDefs={columnDefs}
          onCellValueChanged={onCellValueChanged}
          context={{ onCellCommit, sheetId: docId }}
          getRowId={(p) => String((p.data as { __row: number }).__row)}
          // Single-click editing is handled manually (onCellClicked) so it can
          // coexist with drag-to-select: we keep singleClickEdit OFF (AG Grid
          // would open the editor on mousedown and steal the drag) and instead
          // defer the box-selection anchor until the pointer crosses cells.
          singleClickEdit={false}
          stopEditingWhenCellsLoseFocus
          // enterNavigatesVertically is intentionally FALSE. When it is TRUE,
          // AG Grid's onEnterKeyDown NAVIGATES (moves focus down) on a
          // non-editing focused cell instead of starting an edit — which would
          // break the "selected + Enter → edit" rule (task #842). We want Enter
          // while NOT editing to open the editor (AG Grid's default when this is
          // false). The *edit-mode* Enter → next-row behavior is already driven
          // by our TexCellEditor's own keydown handler (navigate('down')), so
          // AG Grid's vertical navigation is never needed.
          enterNavigatesVertically={false}
          rowHeight={derivedRowHeight}
          headerHeight={96}
          // Legacy (portal) custom-component mode. Our editors use the
          // forwardRef + useImperativeHandle pattern and our renderers use plain
          // React hooks (useSyncExternalStore) to self-subscribe to the store,
          // so we intentionally do NOT enable reactiveCustomComponents. That
          // mode requires every component to wire through AG Grid's
          // useGridCellRenderer/useGridCellEditor hooks; mixing the legacy
          // forwardRef editor with reactive mode makes AG Grid's component
          // wrapper fail to register its event bean and throw
          // "Cannot read properties of undefined (reading 'listeners')" at grid
          // init — which crashes the whole sheet. (Renderers re-render from the
          // store directly, so they need no reactive prop updates.)
          reactiveCustomComponents={false}
        />
      </div>
      {/* Bottom status bar — Excel-style live stats for the box-selected
          rectangle (Count / Mean / Sum over numeric cells). Shows the dataset
          size when nothing is selected. */}
      <ViewerStatusBar
        hideZoom
        left={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ position: 'relative' }}>
              <button
                type="button"
                title={t('dataviewer.page')}
              onClick={() => setPageOpen((v) => !v)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                height: 20,
                padding: '0 8px',
                fontSize: 12,
                fontWeight: 600,
                color: pageOpen ? 'var(--accent)' : 'var(--text-secondary)',
                background: pageOpen ? 'var(--bg-primary)' : 'transparent',
                border: `0.5px solid ${pageOpen ? 'var(--accent)' : 'var(--border-tertiary)'}`,
                borderRadius: 6,
                cursor: 'pointer',
              }}
            >
              <FileText size={14} />
              {t('dataviewer.page')}
            </button>
            {pageOpen && (
              <>
                <div
                  style={{ position: 'fixed', inset: 0, zIndex: 49 }}
                  onMouseDown={() => setPageOpen(false)}
                  onContextMenu={(e) => { e.preventDefault(); setPageOpen(false) }}
                />
                <div
                  style={{
                    position: 'absolute',
                    bottom: 'calc(100% + 6px)',
                    left: 0,
                    zIndex: 50,
                    width: 300,
                    padding: 12,
                    background: 'var(--bg-primary)',
                    border: '0.5px solid var(--border-tertiary)',
                    borderRadius: 10,
                    boxShadow: '0 6px 22px rgba(0,0,0,0.22)',
                    fontSize: 12,
                  }}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <label className="panel-label">{t('dataviewer.pageRows')}</label>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <button type="button" className="mini-btn" style={{ minWidth: 22, padding: '2px 6px' }} onClick={() => setRowsShownCb(docId, rowsShown == null ? Math.max(1, autoRowsVisible - 1) : Math.max(1, Math.min(rowData.length, rowsShown - 1)))}>−</button>
                      <span style={{ width: 56, textAlign: 'center', fontVariantNumeric: 'tabular-nums', color: rowsShown == null ? 'var(--text-tertiary)' : 'var(--text-primary)' }}>{rowsShown == null ? autoRowsVisible : rowsShown}</span>
                      <button type="button" className="mini-btn" style={{ minWidth: 22, padding: '2px 6px' }} onClick={() => setRowsShownCb(docId, rowsShown == null ? autoRowsVisible : Math.min(rowData.length, rowsShown + 1))}>+</button>
                      <button type="button" className="mini-btn" style={{ marginLeft: 2, padding: '2px 6px', opacity: rowsShown == null ? 0.4 : 1, cursor: rowsShown == null ? 'not-allowed' : 'pointer' }} disabled={rowsShown == null} onClick={() => setRowsShownCb(docId, undefined)}>{t('dataviewer.pageAuto')}</button>
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <label className="panel-label">{t('dataviewer.pageCols')}</label>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <button type="button" className="mini-btn" style={{ minWidth: 22, padding: '2px 6px' }} onClick={() => setColsShownCb(docId, colsShown == null ? Math.max(1, autoColsVisible - 1) : Math.max(1, Math.min(dataset.columns.length, colsShown - 1)))}>−</button>
                      <span style={{ width: 56, textAlign: 'center', fontVariantNumeric: 'tabular-nums', color: colsShown == null ? 'var(--text-tertiary)' : 'var(--text-primary)' }}>{colsShown == null ? autoColsVisible : colsShown}</span>
                      <button type="button" className="mini-btn" style={{ minWidth: 22, padding: '2px 6px' }} onClick={() => setColsShownCb(docId, colsShown == null ? autoColsVisible : Math.min(dataset.columns.length, colsShown + 1))}>+</button>
                      <button type="button" className="mini-btn" style={{ marginLeft: 2, padding: '2px 6px', opacity: colsShown == null ? 0.4 : 1, cursor: colsShown == null ? 'not-allowed' : 'pointer' }} disabled={colsShown == null} onClick={() => setColsShownCb(docId, undefined)}>{t('dataviewer.pageAuto')}</button>
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <label className="panel-label">{t('dataviewer.pageDecimals')}</label>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <button type="button" className="mini-btn" style={{ minWidth: 22, padding: '2px 6px' }} disabled={decimals == null} onClick={() => setDecimalsCb(docId, decimals == null ? 0 : Math.max(0, decimals - 1))}>−</button>
                      <span style={{ width: 56, textAlign: 'center', fontVariantNumeric: 'tabular-nums', color: decimals == null ? 'var(--text-tertiary)' : 'var(--text-primary)' }}>{decimals == null ? t('dataviewer.pageDecimalsAuto') : decimals}</span>
                      <button type="button" className="mini-btn" style={{ minWidth: 22, padding: '2px 6px' }} onClick={() => setDecimalsCb(docId, decimals == null ? 1 : Math.min(8, decimals + 1))}>+</button>
                      <button type="button" className="mini-btn" style={{ marginLeft: 2, padding: '2px 6px', opacity: decimals == null ? 0.4 : 1, cursor: decimals == null ? 'not-allowed' : 'pointer' }} disabled={decimals == null} onClick={() => setDecimalsCb(docId, undefined)}>{t('dataviewer.pageDecimalsAuto')}</button>
                    </span>
                  </div>
                </div>
              </>
            )}
            </div>
            <ExtraInfoButton>
              <div className="panel-label" style={{ marginBottom: 4 }}>{t('dataviewer.pageNote')}</div>
              <textarea
                value={noteDraft}
                placeholder={t('dataviewer.pageNotePlaceholder')}
                onChange={(e) => {
                  const v = e.target.value
                  setNoteDraft(v)
                  setNoteCb(docId, v)
                }}
                onBlur={() => setNoteCb(docId, noteDraft)}
                rows={6}
                style={{
                  width: '100%',
                  resize: 'none',
                  overflowY: 'auto',
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: '0.5px solid var(--border-tertiary)',
                  background: 'var(--bg-secondary)',
                  color: 'var(--text-primary)',
                  fontSize: 12,
                  fontFamily: 'inherit',
                  boxSizing: 'border-box',
                }}
              />
            </ExtraInfoButton>
          </div>
        }
        zoomPct={100}
        onZoomOut={() => {}}
        onZoomIn={() => {}}
        onReset={() => {}}
        centerRight={
          rangeStats ? (
            <span style={{ color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 14, minWidth: 0, overflow: 'hidden' }}>
              <span>{t('dataviewer.selCount')} {rangeStats.count}</span>
              <span>{t('dataviewer.selMean')} {rangeStats.mean.toFixed(4)}</span>
              <span>{t('dataviewer.selSum')} {rangeStats.sum.toFixed(4)}</span>
            </span>
          ) : (
            <span style={{ color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {t('dataviewer.sheetSize').replace('{rows}', String(rowData.length)).replace('{cols}', String(dataset.columns.length))}
            </span>
          )
        }
      />
      {importOpen && (
        <div className="modal-overlay" onMouseDown={() => cancelImport()}>
          <div
            className="modal-panel"
            style={{ width: 600, maxWidth: '92vw' }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="modal-title">{t('dataviewer.importTitle')}</div>
            <div className="modal-sub" style={{ paddingBottom: 4 }}>
              {t('dataviewer.importHint')}
            </div>
            {batchFiles && batchFiles.length > 1 && (
              <div
                className="modal-sub"
                style={{
                  paddingBottom: 6,
                  color: 'var(--accent, #28b894)',
                  fontWeight: 600,
                }}
              >
                {t('dataviewer.importBatchHint').replace('{count}', String(batchFiles.length))}
                <div
                  style={{
                    marginTop: 6,
                    maxHeight: 88,
                    overflowY: 'auto',
                    fontWeight: 400,
                    fontSize: 12,
                    color: 'var(--text-secondary)',
                    lineHeight: '18px',
                  }}
                >
                  {batchFiles.map((f, i) => (
                    <div key={`${f.name}-${i}`} style={i === 0 ? { color: 'var(--text-primary)' } : undefined}>
                      {i === 0 ? `${f.name} (${t('dataviewer.importBatchPreview')})` : f.name}
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="modal-body" style={{ gap: 10 }}>
              {/* Delimiter selector */}
              <div>
                <label className="panel-label">{t('dataviewer.delimiter')}</label>
                <div className="flex gap-1" style={{ flexWrap: 'wrap' }}>
                  {(['comma', 'tab', 'semicolon', 'space', 'pipe', 'custom'] as const).map((m) => (
                    <button
                      key={m}
                      className={delimMode === m ? 'active' : ''}
                      onClick={() => setDelimMode(m)}
                    >
                      {m === 'comma' ? t('dataviewer.delim.comma') : m === 'tab' ? t('dataviewer.delim.tab') : m === 'semicolon' ? t('dataviewer.delim.semicolon') : m === 'space' ? t('dataviewer.delim.space') : m === 'pipe' ? t('dataviewer.delim.pipe') : t('dataviewer.delim.custom')}
                    </button>
                  ))}
                </div>
                {delimMode === 'custom' && (
                  <input
                    className="formula-input"
                    style={{ marginTop: 6, width: 80 }}
                    value={delimCustom}
                    onChange={(e) => setDelimCustom(e.target.value)}
                    placeholder="1 char"
                    maxLength={1}
                  />
                )}
              </div>

              {/* Skip rows + meta rows */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px 14px' }}>
                <div>
                  <label className="panel-label">{t('dataviewer.skipRows')}</label>
                  <ClearableNumber
                    className="stat-num"
                    min={0}
                    value={skipRows}
                    onChange={(v) => setSkipRows(Math.floor(v))}
                  />
                </div>
                <div>
                  <label className="panel-label">{t('dataviewer.titleRow')}</label>
                  <ClearableNumber
                    className="stat-num"
                    min={0}
                    value={titleRow}
                    onChange={(v) => setTitleRow(Math.floor(v))}
                  />
                </div>
                <div>
                  <label className="panel-label">{t('dataviewer.unitRow')}</label>
                  <ClearableNumber
                    className="stat-num"
                    min={0}
                    value={unitRow}
                    onChange={(v) => setUnitRow(Math.floor(v))}
                  />
                </div>
                <div>
                  <label className="panel-label">{t('dataviewer.labelRow')}</label>
                  <ClearableNumber
                    className="stat-num"
                    min={0}
                    value={labelRow}
                    onChange={(v) => setLabelRow(Math.floor(v))}
                  />
                </div>
                <div style={{ gridColumn: '1 / -1' }}>
                  <label className="panel-label">{t('dataviewer.noteRows')}</label>
                  <input
                    className="formula-input"
                    style={{ width: '100%' }}
                    value={noteRowsText}
                    onChange={(e) => setNoteRowsText(e.target.value)}
                    placeholder={t('dataviewer.noteRowsPlaceholder')}
                  />
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 3 }}>
                    {t('dataviewer.noteRowsHint')}
                  </div>
                  {notePreviewLines.length > 0 && (
                    <div
                      style={{
                        marginTop: 6,
                        border: '0.5px solid var(--border-tertiary)',
                        borderRadius: 'var(--radius-sm)',
                        padding: '6px 8px',
                        background: 'var(--bg-tertiary)',
                        maxHeight: 130,
                        overflow: 'auto',
                      }}
                    >
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 3 }}>
                        {notePreviewLines.length} {t('dataviewer.noteRowsResolved')}
                      </div>
                      {notePreviewLines.map((nl) => (
                        <div
                          key={nl.fileLine}
                          title={nl.text}
                          style={{
                            fontSize: 11,
                            color: 'var(--text-tertiary)',
                            fontVariantNumeric: 'tabular-nums',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          <span style={{ color: 'var(--text-secondary)' }}>{nl.fileLine}</span>
                          <span style={{ opacity: 0.5 }}> · </span>
                          {nl.text ? nl.text : `(${t('dataviewer.noteRowsEmptyLine')})`}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Live preview */}
              <div>
                <label className="panel-label">
                  {t('dataviewer.preview')}
                  {importPreview
                    ? `  ·  ${importPreview.data[0]?.length ?? 0} ${t('dataviewer.cols')} × ${importPreview.data.length} ${t('dataviewer.rows')}`
                    : `  ·  ${t('dataviewer.noDataUnderSettings')}`}
                </label>
                <div
                  className="import-preview-scroll"
                  style={{
                    maxHeight: 240,
                    overflow: 'auto',
                    border: '0.5px solid var(--border-tertiary)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  {importPreview && importPreview.data.length > 0 ? (
                    <table className="import-preview-table">
                      <thead>
                        <tr>
                          <th style={{ fontWeight: 500, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{t('dataviewer.previewFileRow')}</th>
                          <th style={{ fontWeight: 500, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{t('dataviewer.previewNo')}</th>
                          {importPreview.title.map((tn, ci) => (
                            <th key={ci}>{tn || t('dataviewer.colNum').replace('{n}', String(ci + 1))}</th>
                          ))}
                        </tr>
                        {importPreview.unit.some((u: string) => u) && (
                          <tr className="unit-row">
                            <th style={{ fontWeight: 400, color: 'var(--text-tertiary)' }} />
                            <th style={{ fontWeight: 400, color: 'var(--text-tertiary)' }} />
                            {importPreview.unit.map((u: string, ci: number) => (
                              <th key={ci} style={{ fontWeight: 400, color: 'var(--text-tertiary)' }}>{u}</th>
                            ))}
                          </tr>
                        )}
                        {importPreview.label.some((l: string) => l) && (
                          <tr className="label-row">
                            <th style={{ fontWeight: 400, color: 'var(--text-tertiary)' }} />
                            <th style={{ fontWeight: 400, color: 'var(--text-tertiary)' }} />
                            {importPreview.label.map((l: string, ci: number) => (
                              <th key={ci} style={{ fontWeight: 400, color: 'var(--text-tertiary)' }}>{l}</th>
                            ))}
                          </tr>
                        )}
                      </thead>
                      <tbody>
                        {importPreview.data.slice(0, 50).map((row, ri) => (
                          <tr key={ri}>
                            <td style={{ color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' }}>{importPreview.dataFileLineNos[ri]}</td>
                            <td style={{ color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' }}>{importPreview.dataLineNos[ri]}</td>
                            {row.map((cell, ci) => (
                              <td key={ci}>{cell}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <div style={{ padding: 14, color: 'var(--text-tertiary)', fontSize: 12 }}>
                      {t('dataviewer.noReadableData')}
                    </div>
                  )}
                </div>
              </div>
            </div>
            <div className="modal-actions">
              <button onClick={() => cancelImport()}>{t('common.cancel')}</button>
              <button
                className="primary"
                disabled={!importPreview || importPreview.data.length === 0}
                onClick={confirmImport}
              >
                {t('dataviewer.importBtn')}
              </button>
            </div>
          </div>
        </div>
      )}
      </ViewerFrame>
        {/* Cell right-click menu: copy / cut / paste + Insert / Delete
            submenus (Excel-style two-level menu). */}
        {cellCtx && (
          <div
            ref={cellCtxRef}
            className="cell-ctx-menu"
            style={{ position: 'fixed', left: cellCtx.x, top: cellCtx.y, zIndex: 1000 }}
            onMouseDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <button type="button" onClick={ctxCopy}>
              {t('dataviewer.copy')}
            </button>
            <button type="button" onClick={ctxCut}>
              {t('dataviewer.cut')}
            </button>
            <button type="button" onClick={ctxPaste}>
              {t('dataviewer.paste')}
            </button>
            <button type="button" onClick={ctxSelectAll}>
              {t('dataviewer.selectAll')}
            </button>
            <div className="col-ctx-sep" />
            {/* Insert ▸ */}
            <div className="ctx-sub">
              <div className="ctx-sub-trigger" role="menuitem" tabIndex={-1}>
                <span>{t('dataviewer.insert')}</span>
                <ChevronRight className="ctx-sub-caret" size={12} strokeWidth={2} aria-hidden />
              </div>
              <div className="ctx-sub-menu" role="menu">
                <button type="button" onClick={() => ctxInsertColAt('left')}>
                  {t('dataviewer.insertColLeft')}
                </button>
                <button type="button" onClick={() => ctxInsertColAt('right')}>
                  {t('dataviewer.insertColRight')}
                </button>
                {/* Row insertion only applies to the body, not the header
                    bands (title/unit/label) — the header has no rows. */}
                {!cellCtx?.headerBand && (
                  <>
                    <div className="col-ctx-sep" />
                    <button type="button" onClick={() => ctxInsertRowAt('above')}>
                      {t('dataviewer.insertRowAbove')}
                    </button>
                    <button type="button" onClick={() => ctxInsertRowAt('below')}>
                      {t('dataviewer.insertRowBelow')}
                    </button>
                  </>
                )}
              </div>
            </div>
            {/* Delete ▸ */}
            <div className="ctx-sub">
              <div className="ctx-sub-trigger" role="menuitem" tabIndex={-1}>
                <span>{t('dataviewer.delete')}</span>
                <ChevronRight className="ctx-sub-caret" size={12} strokeWidth={2} aria-hidden />
              </div>
              <div className="ctx-sub-menu" role="menu">
                {!cellCtx?.headerBand && (
                  <button
                    type="button"
                    onClick={ctxDeleteRows}
                    disabled={!(() => {
                      const idx = rangeRowIndices()
                      return idx.length > 0 || typeof cellCtx?.row === 'number'
                    })()}
                  >
                    {t('dataviewer.deleteRow')}
                  </button>
                )}
                <button
                  type="button"
                  className="danger"
                  onClick={ctxDeleteCols}
                  disabled={(() => {
                    const ids = rangeColIds()
                    const n = ids.length > 0 ? ids.length : (cellCtx.colId && cellCtx.colId !== '__row__' ? 1 : 0)
                    return n === 0 || n >= (dataset?.columns.length ?? 0)
                  })()}
                >
                  {t('dataviewer.deleteColumn')}
                </button>
              </div>
            </div>
          </div>
        )}
        {/* Excel-style fill handle (bottom-right of the selected block). */}
        <div
          ref={fillHandleRef}
          onMouseDown={onFillHandleDown}
          style={{
            position: 'absolute', width: 10, height: 10, display: 'none', cursor: 'crosshair',
            background: '#2563eb', border: '1.5px solid #fff', borderRadius: 2, zIndex: 60,
            boxShadow: '0 0 3px rgba(0,0,0,0.45)', touchAction: 'none',
          }}
        />
        {/* Find / Replace panel (Cmd+F / Cmd+H). Rendered position:fixed and pinned
            to the grid's top-right via panelPos (updated on scroll/resize). */}
        {findPanel && (
          <div
            style={{
              position: 'fixed', top: panelPos.top, right: panelPos.right, zIndex: 80,
              width: 320, background: 'var(--ctt-bg, #fff)', border: '1px solid var(--ctt-border, #ccc)',
              borderRadius: 8, boxShadow: '0 6px 24px rgba(0,0,0,0.18)', padding: 10,
              fontFamily: 'system-ui, -apple-system, sans-serif', fontSize: 13, color: 'var(--ctt-fg, #111)',
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
              <strong style={{ fontSize: 13 }}>{findPanel.mode === 'replace' ? '替换' : '查找'}</strong>
              <div style={{ flex: 1 }} />
              <button onClick={closeFind} title="关闭" style={findBtnStyle}>×</button>
            </div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
              <input
                ref={findInputRef}
                value={findTerm}
                placeholder="查找内容"
                onChange={(e) => { setFindTerm(e.target.value); computeMatches() }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); gotoMatch(findIndexRef.current + (e.shiftKey ? -1 : 1)) }
                  else if (e.key === 'Escape') { e.preventDefault(); closeFind() }
                }}
                style={findInputStyle}
              />
            </div>
            {findPanel.mode === 'replace' && (
              <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                <input
                  ref={findReplaceInputRef}
                  value={findReplaceTerm}
                  placeholder="替换为"
                  onChange={(e) => setFindReplaceTerm(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); replaceCurrent() }
                    else if (e.key === 'Escape') { e.preventDefault(); closeFind() }
                  }}
                  style={findInputStyle}
                />
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8, flexWrap: 'wrap' }}>
              <label style={findChkStyle}>
                <input type="checkbox" checked={findMatchCase} onChange={(e) => { setFindMatchCase(e.target.checked); computeMatches() }} /> 区分大小写
              </label>
              <label style={findChkStyle}>
                <input type="checkbox" checked={findWholeCell} onChange={(e) => { setFindWholeCell(e.target.checked); computeMatches() }} /> 全单元格匹配
              </label>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button onClick={() => gotoMatch(findIndexRef.current - 1)} disabled={findStatus.count === 0} style={findBtnStyle}>上一个</button>
              <button onClick={() => gotoMatch(findIndexRef.current + 1)} disabled={findStatus.count === 0} style={findBtnStyle}>下一个</button>
              <div style={{ flex: 1 }} />
              <span style={{ color: '#666', fontSize: 12 }}>
                {findStatus.count === 0
                  ? (findInSelection ? '框选内无匹配' : '无匹配')
                  : `${findStatus.index} / ${findStatus.count}${findInSelection ? ' (框选内)' : ''}`}
              </span>
            </div>
            {findPanel.mode === 'replace' && (
              <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                <button onClick={replaceCurrent} disabled={findStatus.count === 0} style={findBtnStyle}>替换</button>
                <button onClick={replaceAll} disabled={findStatus.count === 0} style={findBtnStyle}>全部替换</button>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}
