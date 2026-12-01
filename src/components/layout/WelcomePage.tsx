import { useState, useEffect } from 'react'
import { useProjectStore } from '../../store/projectStore'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useT } from '../../i18n'
import { openProject } from '../../lib/projectIO'
import { loadProject } from '../../store/persistence'
import { FileUp, FileText, Trash2 } from 'lucide-react'
import { docTypeIcon } from '../../lib/docIcons'
import { getCreatableDocTypes, getDocMeta } from '../../plugins/registry'
import pkg from '../../../package.json'

// Per-type one-line description shown under each quick-create card. Falls back
// to the document's label when a (plugin-provided) type has no entry here.
const DOC_DESC: Record<string, string> = {
  sheet: 'Tabular data & analysis',
  graph: '2D/3D scientific charts',
  sketch: 'Chemical structure drawing',
  molecule: '3D molecular visualization',
  canvas: 'Publication-quality illustration',
  flow: 'Flowcharts, schemes & flows',
  article: 'Markdown articles & documents',
}

const RECENT_KEY = 'chemthis.recentProjects'

const APP_VERSION = (pkg as { version: string }).version

function getRecent(): { name: string; path: string; time: number }[] {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') } catch { return [] }
}

export function addRecent(name: string, path: string) {
  const all = getRecent().filter((r) => r.path !== path)
  all.unshift({ name, path, time: Date.now() })
  localStorage.setItem(RECENT_KEY, JSON.stringify(all.slice(0, 15)))
}

export default function WelcomePage() {
  const t = useT()
  const addDoc = useProjectStore((s) => s.addDoc)
  const openDoc = useWorkspaceStore((s) => s.openDoc)
  const [recent, setRecent] = useState(getRecent)

  const refresh = () => setRecent(getRecent())
  useEffect(() => { refresh() }, [])

  const createDoc = (type: string) => { const d = addDoc(type); openDoc(d); useProjectStore.getState().requestSelectDoc(d.id) }

  const openRecent = async (path: string) => {
    if (!window.electron) return
    const res = await window.electron.ipcRenderer.invoke('project:load-path', path) as
      | { path: string; data: unknown; error?: string } | null
    if (!res) return
    if (res.error) { console.error(res.error); return }
    try {
      loadProject(res.data as Parameters<typeof loadProject>[0])
      refresh()
    } catch (err) { console.error(err) }
  }

  const removeRecent = (path: string) => {
    const all = getRecent().filter((r) => r.path !== path)
    localStorage.setItem(RECENT_KEY, JSON.stringify(all))
    refresh()
  }

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 28, padding: 40, minHeight: 0, overflow: 'auto' }}>
      {/* Hero */}
      <div style={{ textAlign: 'center' }}>
        <h1 style={{ fontSize: 32, fontWeight: 700, color: 'var(--text-primary)', margin: 0, letterSpacing: -0.5 }}>
          ChemThisTry
        </h1>
        <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: '8px 0 0' }}>
          Scientific Graphing · Molecular Modelling · Publication Figures
        </p>
      </div>

      {/* Create new cards (driven by the plugin registry, so first-party and
          third-party document types both get a New entry automatically) */}
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${getCreatableDocTypes().length}, minmax(120px, 1fr))`, gap: 10, maxWidth: 760, width: '100%' }}>
        {getCreatableDocTypes().map(({ type }) => {
          const Icon = docTypeIcon(type)
          const meta = getDocMeta(type)
          return (
          <button key={type} onClick={() => createDoc(type)}
            style={{
              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8,
              padding: '16px 12px', border: '0.5px solid var(--border-tertiary)',
              borderRadius: 'var(--radius-sm)', background: 'var(--bg-secondary)',
              color: 'var(--text-primary)', cursor: 'pointer', textAlign: 'center',
            }}>
            <Icon size={28} strokeWidth={1.5} style={{ color: 'var(--accent)' }} />
            <span style={{ fontSize: 12, fontWeight: 600 }}>{meta.label}</span>
            <span style={{ fontSize: 10, color: 'var(--text-tertiary)', lineHeight: 1.3 }}>{DOC_DESC[type] ?? meta.label}</span>
          </button>
          )
        })}
      </div>

      {/* Open existing */}
      <button onClick={() => openProject()} style={{
        display: 'flex', alignItems: 'center', gap: 8,
        padding: '10px 24px', fontSize: 13,
        border: '0.5px solid var(--accent)', borderRadius: 'var(--radius-sm)',
        background: 'var(--accent)', color: '#fff', cursor: 'pointer',
      }}>
        <FileUp size={16} /> Open Project…
      </button>

      {/* Recent projects */}
      {recent.length > 0 && (
        <div style={{ width: '100%', maxWidth: 520 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8 }}>
            {t('welcome.recent')} ({recent.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {recent.slice(0, 8).map((r) => (
              <button key={r.path} onClick={() => openRecent(r.path)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8,
                  padding: '6px 10px', fontSize: 12, textAlign: 'left',
                  border: 'none', borderRadius: 4,
                  background: 'transparent', color: 'var(--text-primary)', cursor: 'pointer',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-tertiary)' }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}>
                <FileText size={14} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
                <span style={{ fontSize: 10, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 120, direction: 'rtl' }}>
                  {r.path.split('/').slice(-2).join('/')}
                </span>
                <span style={{ fontSize: 10, color: 'var(--text-tertiary)', flexShrink: 0 }}>
                  {new Date(r.time).toLocaleDateString()}
                </span>
                <Trash2 size={12} style={{ color: 'var(--text-tertiary)', cursor: 'pointer', flexShrink: 0, opacity: 0.4 }}
                  onClick={(e) => { e.stopPropagation(); removeRecent(r.path) }}
                  onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; e.currentTarget.style.color = 'var(--danger)' }}
                  onMouseLeave={(e) => { e.currentTarget.style.opacity = '0.4'; e.currentTarget.style.color = 'var(--text-tertiary)' }} />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Version */}
      <div style={{ fontSize: 10, color: 'var(--text-tertiary)', opacity: 0.6 }}>
        v{APP_VERSION} · Electron {typeof navigator !== 'undefined' ? navigator.userAgent.match(/Electron\/([\d.]+)/)?.[1] ?? '—' : '—'}
      </div>
    </div>
  )
}
