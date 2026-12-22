/**
 * Preview dialog for File ▸ Extract Data. Lists every logical piece found in
 * a dFIG payload (curves, structures, context blocks) and lets the user open
 * each as a first-party document, or all at once.
 */
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { FileSearch, X } from 'lucide-react'
import { useT } from '../i18n'
import { classifyDfig, openDfigItem, type DfigDecodeResult, type DfigItem } from './dfigDecode'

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

export function DfigExtractUI() {
  const { open, result, sourceName, close } = useDfigExtractStore()
  const t = useT()
  if (!open || !result) return null
  const items: DfigItem[] = classifyDfig(result)
  const p = result.payload
  const notes = [...(result.errors ?? []).map((e) => `Error: ${e}`), ...(result.warnings ?? []).map((w) => `Note: ${w}`)]

  const openItem = (item: DfigItem) => {
    openDfigItem(item, sourceName)
    close()
  }
  const openAll = () => {
    items.forEach((item) => openDfigItem(item, sourceName))
    close()
  }

  return createPortal(
    <div className="modal-overlay" onClick={close}>
      <div className="modal-panel" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <FileSearch size={16} /> {t('dfigExtract.title')}
        </div>
        <div className="modal-sub">{sourceName} · {p?.figure_type ?? '—'}{p?.caption ? ` · ${p.caption}` : ''}</div>
        {items.length === 0 ? (
          <div className="modal-empty">{t('dfigExtract.empty')}</div>
        ) : (
          <div className="modal-list scroll" style={{ maxHeight: 260 }}>
            {items.map((item) => (
              <button key={item.id} className="canvas-pick" onClick={() => openItem(item)}>
                <span className="canvas-pick-name">
                  <strong>{item.label}</strong>
                  <span style={{ opacity: 0.65, marginLeft: 8, fontSize: 11 }}>{item.detail}</span>
                </span>
                <span className="canvas-pick-add">Open →</span>
              </button>
            ))}
          </div>
        )}
        {notes.length > 0 && (
          <div style={{ maxHeight: 96, overflow: 'auto', fontSize: 11, color: 'var(--text-tertiary)', padding: '6px 10px', borderTop: '0.5px solid var(--border-tertiary)' }}>
            {notes.map((n, i) => <div key={i}>{n}</div>)}
          </div>
        )}
        <div className="modal-actions canvas-export-actions">
          <button className="primary" disabled={items.length === 0} onClick={openAll}>{t('dfigExtract.openAll')}</button>
          <div className="fill" />
          <button onClick={close}><X size={13} style={{ verticalAlign: -2, marginRight: 4 }} />{t('common.cancel')}</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
