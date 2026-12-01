/**
 * Articler — the status-bar "Page" button + its upward popover.
 *
 * Document-level page geometry lives here, not in the right panel: page setup
 * is a property of the *document*, not of whatever is selected, so it belongs
 * next to the other document-level readouts in the status bar. This mirrors the
 * Canvas viewer's Page button (`Canvas.tsx` — same 20px-high button with an
 * accent border while open, same click-away backdrop at z-index 49, same
 * popover chrome opening upward at z-index 50) and the DataViewer's, both of
 * which anchor their popover with `left: 0` inside the status bar's left slot.
 *
 * Content: page size, the four margins, header/footer templates, and the rule
 * that a standalone `---` starts a new page. Every edit writes straight through
 * to `doc.articleLayout` via the `onPatch` / `onPatchMargin` callbacks.
 */
import { useState } from 'react'
import { FileText } from 'lucide-react'
import { useT } from '../../i18n'
import type { ArticleLayout } from '../../types'
import { ClearableNumber } from '../../components/common/ClearableNumber'

const MARGIN_KEYS: Array<keyof ArticleLayout['margins']> = ['top', 'right', 'bottom', 'left']

/** Bold group heading inside the popover (matches Canvas's page-settings panel). */
const groupHead: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  color: 'var(--text-secondary)',
  marginBottom: 4,
}

export function ArticlerPageButton({
  layout,
  onPatch,
  onPatchMargin,
}: {
  layout: ArticleLayout
  onPatch: (patch: Partial<ArticleLayout>) => void
  onPatchMargin: (key: keyof ArticleLayout['margins'], value: number) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)

  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        title={t('articler.pageSettings')}
        onClick={() => setOpen((v) => !v)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          height: 20,
          padding: '0 8px',
          fontSize: 12,
          fontWeight: 600,
          color: open ? 'var(--accent)' : 'var(--text-secondary)',
          background: open ? 'var(--bg-primary)' : 'transparent',
          border: `0.5px solid ${open ? 'var(--accent)' : 'var(--border-tertiary)'}`,
          borderRadius: 6,
          cursor: 'pointer',
        }}
      >
        <FileText size={14} />
        {t('articler.page')}
      </button>

      {open && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 49 }}
            onMouseDown={() => setOpen(false)}
            onContextMenu={(e) => {
              e.preventDefault()
              setOpen(false)
            }}
          />
          {/* Opens upward from the button in the bottom status bar. */}
          <div
            style={{
              position: 'absolute',
              bottom: 'calc(100% + 6px)',
              left: 0,
              zIndex: 50,
              width: 252,
              padding: 12,
              background: 'var(--bg-primary)',
              border: '0.5px solid var(--border-tertiary)',
              borderRadius: 10,
              boxShadow: '0 6px 22px rgba(0,0,0,0.22)',
              fontSize: 12,
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div style={groupHead}>{t('articler.pageSize')}</div>
            <select
              value={layout.pageSize}
              onChange={(e) => onPatch({ pageSize: e.target.value as ArticleLayout['pageSize'] })}
              style={{ width: '100%', boxSizing: 'border-box' }}
            >
              <option value="A4">{t('articler.size.a4')}</option>
              <option value="Letter">{t('articler.size.letter')}</option>
            </select>

            <div style={{ ...groupHead, marginTop: 12 }}>{t('articler.columns')}</div>
            <select
              value={String(layout.columns ?? 1)}
              onChange={(e) =>
                onPatch({ columns: Number(e.target.value) as ArticleLayout['columns'] })
              }
              style={{ width: '100%', boxSizing: 'border-box' }}
            >
              <option value="1">{t('articler.col.single')}</option>
              <option value="2">{t('articler.col.double')}</option>
              <option value="3">{t('articler.col.triple')}</option>
            </select>

            <div style={{ ...groupHead, marginTop: 12 }}>{t('articler.margins')}</div>
            <div className="ctt-art-margins">
              {MARGIN_KEYS.map((k) => (
                <label key={k} className="ctt-art-margin">
                  <span>{t(`articler.margin.${k}`)}</span>
                  <ClearableNumber
                    value={layout.margins[k]}
                    min={0}
                    max={100}
                    step={1}
                    title={t('articler.margins')}
                    onChange={(v) => onPatchMargin(k, v)}
                  />
                </label>
              ))}
            </div>

            <div style={{ ...groupHead, marginTop: 12 }}>{t('articler.headerFooter')}</div>
            <label className="panel-label" style={{ marginTop: 0 }}>
              {t('articler.headerTpl')}
            </label>
            <input
              value={layout.headerTpl ?? ''}
              placeholder="{{title}} · {{date}}"
              onChange={(e) => onPatch({ headerTpl: e.target.value })}
              style={{ width: '100%', boxSizing: 'border-box' }}
            />
            <label className="panel-label">{t('articler.footerTpl')}</label>
            <input
              value={layout.footerTpl ?? ''}
              placeholder="{{page}}"
              onChange={(e) => onPatch({ footerTpl: e.target.value })}
              style={{ width: '100%', boxSizing: 'border-box' }}
            />

            <label className="panel-check" style={{ marginTop: 10 }}>
              <input
                type="checkbox"
                checked={layout.pageBreakOnHr}
                onChange={(e) => onPatch({ pageBreakOnHr: e.target.checked })}
              />
              {t('articler.pageBreakOnHr')}
            </label>
          </div>
        </>
      )}
    </div>
  )
}
