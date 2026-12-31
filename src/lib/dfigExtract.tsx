/**
 * Preview dialog for File ▸ Extract Data. Lists every logical piece found in
 * a dFIG payload (curves, structures, context blocks) and lets the user open
 * each as a first-party document, or all at once.
 */
import { atomTable } from './dfigCoordinates'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { FileSearch, X, ChevronLeft, ChevronRight, ArrowRight } from 'lucide-react'
import { useT } from '../i18n'
import { graphAxis, classifyDfig, openDfigItem, type DfigDecodeResult, type DfigItem } from './dfigDecode'

interface DfigExtractState {
  open: boolean
  result: DfigDecodeResult | null
  sourceName: string
  show: (result: DfigDecodeResult, sourceName: string) => void
  close: () => void
}

export const useDfigExtractStore = create<DfigExtractState>((set) => ({
  open: false,
  result: null,
  sourceName: '',
  show: (result, sourceName) => set({ open: true, result, sourceName }),
  close: () => set({ open: false, result: null, sourceName: '' }),
}))

const PAGE = 5
function DataTable({ headers, count, row }: {
  headers: string[]
  count: number
  row: (i: number) => unknown[]
}) {
  const t = useT()
  const [start, turn] = useState(0)
  const end = Math.min(start + PAGE, count)
  return <>
    <div className="dfig-table">
      <table>
        <thead><tr><th>#</th>{headers.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
        <tbody>{Array.from({ length: end - start }, (_, offset) => {
          const i = start + offset
          return <tr key={i}>
            <td>{i + 1}</td>
            {row(i).map((v, j) => <td key={j}>{String(v ?? '—')}</td>)}
          </tr>
        })}</tbody>
      </table>
    </div>
    {count > PAGE && <div className="dfig-pager">
      <button aria-label={t('dfigExtract.prev')} disabled={!start} onClick={() => turn(start - PAGE)}><ChevronLeft size={14}/></button>
      <span aria-live="polite">{start + 1}–{end} / {count}</span>
      <button aria-label={t('dfigExtract.next')} disabled={end >= count} onClick={() => turn(end)}><ChevronRight size={14}/></button>
    </div>}
  </>
}

function GraphPreview({ item }: { item: DfigItem }) {
  const t = useT()
  const [index, select] = useState(0)
  const { curves, points } = item.data
  const curve = curves[index]
  const count = curve ? Math.min(curve.x.length, curve.y.length) : points.length
  const headers = (['x', 'y'] as const).map(axis => {
    const { label, unit } = graphAxis(item, axis, index)
    return unit ? `${label} (${unit})` : label
  })
  return <>
    {curves.length > 1 && (
      <select aria-label={t('dfigExtract.series')} value={index} onChange={e => {
        select(Number(e.target.value))
      }}>
        {curves.map((c: { label?: string }, i: number) =>
          <option key={i} value={i}>{i + 1} · {String(c.label || graphAxis(item, 'y', i).label)}</option>)}
      </select>
    )}
    <DataTable key={index} headers={headers} count={count}
      row={i => curve ? [curve.x[i], curve.y[i]] : [points[i].x, points[i].y]}/>
  </>
}

function StructurePreview({ item }: { item: DfigItem }) {
  const t = useT()
  const { format, content, formula, display } = item.data
  const table = atomTable(format, content, display)
  return <>
    {typeof formula === 'string' && formula && <div>
      {t('moleculer.structure.formula')} <strong>{formula.split(/(?<=[A-Za-z)\]])(\d+(?:\.\d+)?)/).map((part, i) =>
        i % 2 ? <sub key={i}>{part}</sub> : part)}</strong>
    </div>}
    {table ? <DataTable
      headers={[t('moleculer.atomProp.element'), ...['X', 'Y', 'Z'].map(axis => table.unit ? `${axis} (${table.unit})` : axis)]}
      count={table.rows.length}
      row={i => table.rows[i]}
    /> : format !== 'formula' && <pre>{content.slice(0, 500)}{content.length > 500 ? '…' : ''}</pre>}
  </>
}

function Preview({ item, onOpen }: { item: DfigItem; onOpen?: () => void }) {
  const t = useT()
  const { kind, data } = item
  const chart = String(data.chart ?? '').replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
  const chartKey = 'chart.' + (chart === 'errorbar' ? 'errorBar' : chart)
  const title = kind === 'graph' ? (t(chartKey) === chartKey ? t('menubar.graph') : t(chartKey))
    : t('dfigExtract.' + (kind === 'article' ? 'context' : kind))
  const count = kind === 'graph' && (data.curves.length
    ? data.curves.reduce((n: number, c: {x: unknown[]; y: unknown[]}) => n + Math.min(c.x.length, c.y.length), 0)
    : data.points.length)
  return <section className="dfig-card">
    <div className="dfig-heading">
      <strong>{title}</strong>
      {kind === 'graph' && <span>{data.curves.length > 0 && <>{t('dfigExtract.series')} {data.curves.length} · </>}{t('dfigExtract.points')} {count}</span>}
      {data.format && <span>{data.format.toUpperCase()}</span>}
      {onOpen && <button onClick={onOpen}>{t('moleculer.open')} <ArrowRight size={14}/></button>}
    </div>
    {kind === 'graph' ? <GraphPreview item={item}/> : kind === 'article' ?
      Object.entries(data.context).map(([key, value]) => (
        <details key={key}>
          <summary>{t('dfigExtract.' + key)}</summary>
          <pre>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>
        </details>
      )) : <StructurePreview item={item}/>}
  </section>
}

function Notes({ result }: { result: DfigDecodeResult }) {
  const t = useT()
  const missing: string[] = []
  const notes: string[] = []
  for (const note of new Set(result.warnings ?? [])) {
    const field = /^payload carries no "(conditions|processing|uncertainty)";/.exec(note)?.[1]
    if (field) missing.push(t('dfigExtract.' + field))
    else notes.push(note)
  }
  if (!missing.length && !notes.length) return null
  return <details className="dfig-notes">
    <summary>{t('dfigExtract.notes')}</summary>
    {missing.length > 0 && <p>{t('dfigExtract.missing')} {missing.join(' · ')}</p>}
    {notes.map(note => <p key={note}>{note}</p>)}
  </details>
}

export function DfigExtractUI() {
  const { open, result, sourceName, close } = useDfigExtractStore()
  const t = useT()
  if (!open || !result) return null
  const items = classifyDfig(result)
  const caption = result.payload?.caption
  const launch = (list: DfigItem[]) => {
    list.forEach(item => openDfigItem(item, sourceName))
    close()
  }
  return createPortal(
    <div className="modal-overlay" onClick={close}>
      <div className="modal-panel dfig-panel" role="dialog" aria-modal="true" aria-labelledby="dfig-title" onClick={e => e.stopPropagation()}>
        <div className="modal-title" id="dfig-title"><FileSearch size={17}/> {t('dfigExtract.title')}</div>
        <div className="modal-sub" title={sourceName}>{sourceName}</div>
        <div className="dfig-body scroll">
          {typeof caption === 'string' && caption && caption !== sourceName && <strong>{caption}</strong>}
          {!!result.errors?.length && <div role="alert">
            <strong>{t('dfigExtract.errors')}</strong>
            {result.errors.map((error, i) => <div key={i}>{error}</div>)}
          </div>}
          {!items.length && <div className="modal-empty">{t(result.payload ? 'dfigExtract.unsupported' : 'dfigExtract.empty')}</div>}
          {items.map((item, i) => <div key={item.id}>
            {item.panel && item.panel !== items[i-1]?.panel && <h4>{item.panel}{item.title && ' · ' + item.title}</h4>}
            <Preview item={item} onOpen={items.length > 1 ? () => launch([item]) : undefined}/>
          </div>)}
          <Notes result={result}/>
        </div>
        <div className="modal-actions canvas-export-actions">
          <button className="primary" disabled={!items.length} onClick={() => launch(items)}>{t(items.length === 1 ? 'moleculer.open' : 'dfigExtract.openAll')}</button>
          <div className="fill" />
          <button onClick={close}><X size={13} style={{ verticalAlign: -2, marginRight: 4 }} />{t('common.cancel')}</button>
        </div>
      </div>
    </div>, document.body,
  )
}
