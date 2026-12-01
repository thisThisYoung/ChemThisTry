import { useState, useEffect, useCallback } from 'react'
import {
  FileText, FolderOpen, Clock, X, Plus,
} from 'lucide-react'
import { useT } from '../i18n'
import { useStartStore } from '../lib/startStore'
import {
  getRecentProjects,
  removeRecentProject,
  openRecentProject,
} from '../lib/startProjects'
import { openProject } from '../lib/projectIO'
import logoCttRaw from '../assets/ctt@c.svg?raw'
// ArkWeb (HarmonyOS $rawfile) cannot resolve Vite's split `assets/ctt@c.svg`
// asset via `new URL(...)` — the path 404s and the logo is missing. Inline the
// SVG source as a data URI so it is fully self-contained in the bundle.
const logoCtt = `data:image/svg+xml;utf8,${encodeURIComponent(logoCttRaw)}`

function fmtTime(time: number): string {
  try {
    return new Date(time).toLocaleString()
  } catch {
    return ''
  }
}

export default function StartScreen() {
  const t = useT()
  const visible = useStartStore((s) => s.visible)
  const [recent, setRecent] = useState<ReturnType<typeof getRecentProjects>>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Keep the recent list in sync with localStorage while the screen is open.
  useEffect(() => {
    if (visible) setRecent(getRecentProjects())
  }, [visible])

  const handleOpenExisting = useCallback(async () => {
    setBusy('open')
    setError(null)
    try {
      const outcome = await openProject()
      if (outcome.status === 'loaded') {
        useStartStore.getState().hide()
      } else if (outcome.status === 'error') {
        setError(outcome.error || t('start.openError'))
        setRecent(getRecentProjects())
      } else {
        // cancelled — keep the screen up, refresh the recent list.
        setRecent(getRecentProjects())
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(null)
    }
  }, [t])

  const handleRecent = useCallback(async (path: string) => {
    setBusy(path)
    setError(null)
    try {
      await openRecentProject(path)
      setRecent(getRecentProjects())
    } catch (e) {
      setError(String(e))
      setRecent(getRecentProjects())
    } finally {
      setBusy(null)
    }
  }, [])

  const handleRemove = useCallback((path: string) => {
    removeRecentProject(path)
    setRecent(getRecentProjects())
  }, [])

  if (!visible) return null

  return (
    <div className="start-overlay">
      <div className="start-card">
        <div className="start-brand">
          <div className="start-brand-logo">
            <img src={logoCtt} alt="" className="start-brand-logo-img" />
          </div>
          <div>
            <div className="start-brand-name">{t('app.name')}</div>
            <div className="start-brand-sub">{t('start.subtitle')}</div>
          </div>
        </div>

        <div className="start-actions">
          <button
            className="start-action"
            onClick={() => useStartStore.getState().openWizard()}
            disabled={busy !== null}
            title={t('start.newProject')}
          >
            <span className="start-action-icon" style={{ background: 'rgba(94,160,255,0.16)', color: '#5ea0ff' }}>
              <Plus size={20} />
            </span>
            <span className="start-action-text">
              <span className="start-action-title">{t('start.newProject')}</span>
              <span className="start-action-desc">{t('start.newProjectDesc')}</span>
            </span>
          </button>

          <button
            className="start-action"
            onClick={handleOpenExisting}
            disabled={busy !== null}
            title={t('start.openExisting')}
          >
            <span className="start-action-icon" style={{ background: 'rgba(120,200,140,0.16)', color: '#7fd994' }}>
              <FolderOpen size={20} />
            </span>
            <span className="start-action-text">
              <span className="start-action-title">{t('start.openExisting')}</span>
              <span className="start-action-desc">{t('start.openExistingDesc')}</span>
            </span>
          </button>
        </div>

        <div className="start-recent">
          <div className="start-recent-head">
            <Clock size={14} />
            <span>{t('start.recent')}</span>
          </div>
          {recent.length === 0 ? (
            <div className="start-recent-empty">{t('start.noRecent')}</div>
          ) : (
            <div className="start-recent-list scroll">
              {recent.map((r) => (
                <div key={r.path} className="start-recent-item">
                  <button
                    className="start-recent-open"
                    onClick={() => handleRecent(r.path)}
                    disabled={busy !== null}
                    title={r.path}
                  >
                    <span className="start-recent-thumb">
                      {r.thumbnail ? (
                        <img src={r.thumbnail} alt="" className="start-thumb-img" />
                      ) : (
                        <FileText size={16} />
                      )}
                    </span>
                    <span className="start-recent-text">
                      <span className="start-recent-name">{r.name}</span>
                      <span className="start-recent-path">{r.path}</span>
                      <span className="start-recent-time">{fmtTime(r.time)}</span>
                    </span>
                  </button>
                  <button
                    className="start-recent-remove"
                    onClick={() => handleRemove(r.path)}
                    title={t('start.remove')}
                    aria-label={t('start.remove')}
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {error && (
          <div className="start-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </div>
  )
}
