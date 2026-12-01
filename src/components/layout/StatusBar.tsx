import { useEffect, useRef, useState } from 'react'
import { useProjectStore } from '../../store/projectStore'
import { useT } from '../../i18n'
import { renameProject } from '../../lib/projectIO'

interface PyCaps {
  ok: boolean
  python?: string
  rdkit?: boolean
  cairosvg?: boolean
  scipy?: boolean
  ase?: boolean
  error?: string
}

export default function StatusBar() {
  const t = useT()
  const projectName = useProjectStore((s) => s.projectName)
  const docCount = useProjectStore((s) => Object.keys(s.docs).length)
  // "Unsaved" mirrors the close guard: doc-content edits flip doc.modified,
  // explorer-structure edits (folders / ordering / sort) flip structureDirty.
  const dirty = useProjectStore((s) => Object.values(s.docs).some((d) => d.modified) || s.structureDirty)
  const [caps, setCaps] = useState<PyCaps | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  // Enter edit mode with the current name pre-selected.
  const startEdit = () => {
    setDraft(projectName)
    setEditing(true)
  }
  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [editing])

  const commit = () => {
    setEditing(false)
    renameProject(draft)
  }
  const cancel = () => setEditing(false)

  useEffect(() => {
    let alive = true
    const probe = async () => {
      try {
        const res: PyCaps = !window.electron
          ? { ok: false }
          : ((await window.electron.ipcRenderer.invoke('chem:ping')) as PyCaps)
        if (alive) setCaps(res)
      } catch (e) {
        if (alive) setCaps({ ok: false, error: (e as Error)?.message })
      }
    }
    probe()
    // The sidecar is a long-lived process; repeated pings reuse it, so polling
    // is cheap. Re-probe periodically in case the user installs deps later.
    const id = window.setInterval(probe, 20000)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [])

  const ok = caps?.ok === true
  const detail = ok
    ? [
        caps.python && `Python ${caps.python}`,
        caps.rdkit && 'RDKit',
        caps.scipy && 'SciPy',
        caps.ase && 'ASE',
        caps.cairosvg && 'CairoSVG',
      ]
        .filter(Boolean)
        .join(' · ')
    : (caps?.error ?? t('status.pythonNotConnected'))

  return (
    <div
      style={{
        height: 24,
        minHeight: 24,
        display: 'flex',
        alignItems: 'center',
        gap: 16,
        padding: '0 12px',
        // Keep the status text clear of the system navigation bar on devices
        // where the Web renders edge-to-edge (HarmonyOS full-screen window +
        // ArkWeb expandSafeArea). env() is 0px on platforms that don't expose
        // a safe-area inset, so this is a no-op elsewhere.
        //
        // NOTE: must be paired with `minHeight` (not just `height`) because
        // the project uses box-sizing: border-box globally — a fixed
        // height + paddingBottom would shrink the content area to ~negative
        // on a Huawei tablet (~40–50 px nav bar) and clip the text.
        paddingBottom: 'var(--ctt-safe-bottom, env(safe-area-inset-bottom, 0px))',
        fontSize: 12,
        color: 'var(--text-secondary)',
        borderTop: '0.5px solid var(--border-tertiary)',
        background: 'var(--bg-secondary)',
        userSelect: 'none',
      }}
    >
      {editing ? (
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commit()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              cancel()
            }
          }}
          spellCheck={false}
          style={{
            width: Math.max(8, draft.length + 2) + 'ch',
            height: 18,
            fontSize: 12,
            padding: '0 3px',
            border: '1px solid var(--accent)',
            borderRadius: 3,
            outline: 'none',
            background: 'var(--bg-primary)',
            color: 'var(--text-primary)',
          }}
        />
      ) : (
        <span
          title={t('status.renameHint')}
          onDoubleClick={startEdit}
          style={{ cursor: 'text' }}
        >
          📄 {projectName}.ctt
        </span>
      )}
      <span>{docCount} {t('status.documents')}</span>
      <div className="fill" />
      <span
        title={detail}
        style={{ color: ok ? 'var(--success)' : 'var(--text-secondary)' }}
      >
        {ok ? '● ' : '○ '}
        {ok ? t('status.pythonConnected') : t('status.pythonNotConnected')}
        {ok && caps?.python ? ` ${caps.python}` : ''}
      </span>
      <span style={{ color: dirty ? 'var(--warning)' : 'var(--success)' }}>
        {dirty ? '● ' : '○ '}
        {dirty ? t('status.unsaved') : t('status.saved')}
      </span>
    </div>
  )
}
