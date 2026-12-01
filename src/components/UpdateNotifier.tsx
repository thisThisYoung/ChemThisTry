import { Download, RefreshCw, ExternalLink, X, AlertTriangle, CheckCircle2 } from 'lucide-react'
import { useUpdateStore } from '../store/updateStore'
import { useT } from '../i18n'

/**
 * Floating update toast. Hidden on the web build (`enabled === false`) and when
 * there is nothing actionable (idle / checking / up-to-date). Surfaces:
 *   • downloading  → progress bar
 *   • available    → Download (auto-install) or Open Download Page (manual)
 *   • downloaded   → Restart & Install (auto) or Open Download Page (manual)
 *   • error        → dismissible warning
 */
export default function UpdateNotifier() {
  const t = useT()
  const enabled = useUpdateStore((s) => s.enabled)
  const state = useUpdateStore((s) => s.state)
  const download = useUpdateStore((s) => s.download)
  const install = useUpdateStore((s) => s.install)
  const openReleasePage = useUpdateStore((s) => s.openReleasePage)
  const dismiss = useUpdateStore((s) => s.dismiss)

  if (!enabled) return null
  if (state.kind === 'idle' || state.kind === 'checking' || state.kind === 'up-to-date') return null

  if (state.kind === 'downloading') {
    return (
      <div className="update-toast" role="status">
        <div className="update-toast-head">
          <RefreshCw size={16} className="spin" />
          <span>{t('update.downloading')}</span>
          <span className="update-progress-pct">{Math.floor(state.percent)}%</span>
        </div>
        <div className="update-progress">
          <div className="update-progress-bar" style={{ width: `${state.percent}%` }} />
        </div>
      </div>
    )
  }

  if (state.kind === 'error') {
    return (
      <div className="update-toast update-toast-error" role="alert">
        <div className="update-toast-head">
          <AlertTriangle size={16} />
          <span>{t('update.error')}</span>
          <button className="update-x" onClick={dismiss} aria-label={t('common.dismiss')}>
            <X size={14} />
          </button>
        </div>
      </div>
    )
  }

  // 'available' or 'downloaded'
  const isDownloaded = state.kind === 'downloaded'
  const canAuto = state.canAutoInstall
  const primary = isDownloaded
    ? canAuto
      ? { label: t('update.install'), action: install }
      : { label: t('update.openPage'), action: () => openReleasePage() }
    : canAuto
      ? { label: t('update.download'), action: download }
      : { label: t('update.openPage'), action: () => openReleasePage() }

  return (
    <div className="update-toast" role="status">
      <div className="update-toast-head">
        {isDownloaded ? <CheckCircle2 size={16} /> : <Download size={16} />}
        <span>{isDownloaded ? t('update.downloaded') : t('update.available')}</span>
        <button className="update-x" onClick={dismiss} aria-label={t('common.dismiss')}>
          <X size={14} />
        </button>
      </div>
      <div className="update-toast-body">
        <div className="update-toast-version">v{state.version}</div>
        {!canAuto && <div className="update-toast-hint">{t('update.manualHint')}</div>}
      </div>
      <div className="update-toast-actions">
        <button className="btn btn-primary" onClick={primary.action}>
          {!canAuto && <ExternalLink size={14} style={{ marginRight: 4, verticalAlign: '-2px' }} />}
          {primary.label}
        </button>
        <button className="btn" onClick={dismiss}>
          {t('update.later')}
        </button>
      </div>
    </div>
  )
}
