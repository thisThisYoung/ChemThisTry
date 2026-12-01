import { useEffect, useRef, useState, type ReactNode, type CSSProperties } from 'react'
import type { WorkspaceTab } from '../../types'
import {
  Save,
  FolderOpen,
  Undo2,
  Redo2,
  Sun,
  Moon,
  Search,
  Plug,
} from 'lucide-react'
import { useProjectStore } from '../../store/projectStore'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useHistoryStore } from '../../store/historyStore'
import { useFocusStore } from '../../store/focusStore'
import { viewerActions } from '../../lib/viewerActions'
import { saveProject, openProject } from '../../lib/projectIO'
import { commandRegistry, runCommand, getCreatableDocTypes } from '../../plugins/registry'
import { docTypeIcon } from '../../lib/docIcons'
import { useT } from '../../i18n'
import { useResponsiveStore } from '../../store/responsiveStore'

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface Command {
  id: string
  label: string
  category: string
  icon?: ReactNode
  action: () => void
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export default function CommandPalette({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(0)

  const addDoc = useProjectStore((s) => s.addDoc)
  const docs = useProjectStore((s) => s.docs)
  const openDoc = useWorkspaceStore((s) => s.openDoc)
  const panes = useWorkspaceStore((s) => s.panes)
  const theme = useProjectStore((s) => s.theme)
  const setTheme = useProjectStore((s) => s.setTheme)
  const undo = useHistoryStore((s) => s.undo)
  const redo = useHistoryStore((s) => s.redo)
  const t = useT()
  // On the phone-web profile, trim plugin/AI commands from the palette.
  const isPhoneWeb = useResponsiveStore((s) => s.isPhoneWeb)

  const allTabs: WorkspaceTab[] = panes.flatMap((p) => p.tabs)

  // Command-palette items contributed by plugins (palette: true)
  const pluginCommands: Command[] = Array.from(commandRegistry.values())
    .filter((c) => c.palette)
    .map((c) => ({
      id: c.id,
      label: c.title,
      category: c.category ?? t('palette.category.plugins'),
      icon: <Plug size={16} />,
      action: () => {
        void runCommand(c.id)
        onClose()
      },
    }))

  // Focus input on open and reset state
  useEffect(() => {
    if (open) {
      setQuery('')
      setSel(0)
      setTimeout(() => inputRef.current?.focus(), 16)
    }
  }, [open])

  const commands: Command[] = [
    // ---- New doc (registry-driven: built-in + plugin doc types) ----
    ...getCreatableDocTypes().map(({ type, label }) => {
      const Icon = docTypeIcon(type)
      return {
        id: `new:${type}`,
        label: t('palette.newDoc').replace('{type}', label),
        category: t('palette.category.new'),
        icon: <Icon size={16} />,
        action: () => { const d = addDoc(type); openDoc(d); useProjectStore.getState().requestSelectDoc(d.id); onClose() },
      }
    }),
    // ---- File ----
    {
      id: 'file:save',
      label: t('palette.saveProject'),
      category: t('palette.category.file'),
      icon: <Save size={16} />,
      action: () => { void saveProject().then(onClose) },
    },
    {
      id: 'file:open',
      label: t('palette.openProject'),
      category: t('palette.category.file'),
      icon: <FolderOpen size={16} />,
      action: () => { void openProject().then(() => onClose()) },
    },
    // ---- Edit ----
    {
      id: 'edit:undo',
      label: t('palette.undo'),
      category: t('palette.category.edit'),
      icon: <Undo2 size={16} />,
      action: () => {
        // Same routing as Cmd/Ctrl+Z and the Edit menu: viewers with their
        // own stack (Sketcher/Canvas) undo locally, everything else global.
        const actions = viewerActions.get(useFocusStore.getState().activeViewer)
        if (actions?.undo) actions.undo()
        else undo()
        onClose()
      },
    },
    {
      id: 'edit:redo',
      label: t('palette.redo'),
      category: t('palette.category.edit'),
      icon: <Redo2 size={16} />,
      action: () => {
        const actions = viewerActions.get(useFocusStore.getState().activeViewer)
        if (actions?.redo) actions.redo()
        else redo()
        onClose()
      },
    },
    // ---- View ----
    {
      id: 'view:toggleTheme',
      label: t('palette.toggleTheme').replace('{dir}', theme === 'dark' ? '\u2192 Light' : '\u2192 Dark'),
      category: t('palette.category.view'),
      icon: theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />,
      action: () => {
        setTheme(theme === 'dark' ? 'light' : 'dark')
        onClose()
      },
    },
    // ---- Open tabs ----
    ...allTabs.map((t2: WorkspaceTab, i: number) => {
      const doc = docs[t2.docId]
      return {
        id: `tab:${t2.docId}`,
        label: `${t2.title}  (${t('palette.tab').replace('{n}', String(i + 1))})`,
        category: t('palette.category.goToTab'),
        icon: <Search size={16} />,
        action: () => { if (doc) openDoc(doc); onClose() },
      }
    }),
    // ---- Plugin commands (trimmed on phone-web) ----
    ...(isPhoneWeb ? [] : pluginCommands),
  ]

  const filtered = commands.filter((c) =>
    `${c.label} ${c.category}`.toLowerCase().includes(query.toLowerCase()),
  )

  // Keyboard navigation
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSel((s) => Math.min(s + 1, filtered.length - 1))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSel((s) => Math.max(s - 1, 0))
      } else if (e.key === 'Enter') {
        e.preventDefault()
        const cmd = filtered[sel]
        if (cmd) cmd.action()
      } else if (e.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, filtered, sel, onClose])

  // Clamp selection index
  const safeSel = Math.min(sel, Math.max(0, filtered.length - 1))

  if (!open) return null

  const isDark = theme === 'dark'
  const overlay: CSSProperties = {
    position: 'fixed',
    inset: 0,
    zIndex: 200,
    background: 'rgba(0,0,0,0.35)',
    display: 'flex',
    justifyContent: 'center',
    paddingTop: '12vh',
  }
  const panel: CSSProperties = {
    width: 520,
    maxHeight: '70vh',
    background: isDark ? '#2a2a2a' : '#fff',
    borderRadius: 10,
    boxShadow: '0 12px 40px rgba(0,0,0,0.3)',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
  }
  const inputStyle: CSSProperties = {
    width: '100%',
    padding: '14px 18px',
    fontSize: 16,
    border: 'none',
    borderBottom: `1px solid ${isDark ? '#444' : '#e0e0e0'}`,
    outline: 'none',
    background: 'transparent',
    color: isDark ? '#eee' : '#111',
  }
  const rowBase: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '8px 18px',
    cursor: 'pointer',
    fontSize: 13,
    color: isDark ? '#ccc' : '#333',
  }
  const catStyle: CSSProperties = {
    fontSize: 10,
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    color: isDark ? '#777' : '#999',
    padding: '6px 18px 2px',
  }

  let lastCat = ''

  return (
    <div style={overlay} onClick={onClose}>
      <div style={panel} onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          style={inputStyle}
          placeholder={t('palette.placeholder')}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setSel(0)
          }}
        />
        <div style={{ overflowY: 'auto', flex: 1 }}>
          {filtered.length === 0 && (
            <div style={{ padding: 24, textAlign: 'center', color: '#999', fontSize: 13 }}>
              {t('palette.noMatch')}
            </div>
          )}
          {filtered.map((cmd, i) => {
            const showCat = cmd.category !== lastCat
            lastCat = cmd.category
            return (
              <div key={cmd.id}>
                {showCat && <div style={catStyle}>{cmd.category}</div>}
                <div
                  style={{
                    ...rowBase,
                    background: i === safeSel
                      ? isDark ? '#3a3a3a' : '#f0f0f0'
                      : 'transparent',
                  }}
                  onClick={() => cmd.action()}
                >
                  <span style={{ opacity: 0.5 }}>{cmd.icon}</span>
                  <span>{cmd.label}</span>
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
