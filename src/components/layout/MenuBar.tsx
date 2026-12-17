import { useEffect, useState, type CSSProperties } from 'react'
import {
  SplitSquareHorizontal,
  Sun,
  Moon,
  Save,
  FolderOpen,
  Undo2,
  Redo2,
} from 'lucide-react'
import logoMenuRaw from '../../assets/ctt@c.svg?raw'
const logoMenu = `data:image/svg+xml;utf8,${encodeURIComponent(logoMenuRaw)}`
import { useProjectStore } from '../../store/projectStore'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useHistoryStore } from '../../store/historyStore'
import { useFocusStore } from '../../store/focusStore'
import { useResponsiveStore } from '../../store/responsiveStore'
import { viewerActions } from '../../lib/viewerActions'
import { saveProject, openProject } from '../../lib/projectIO'
import { useT } from '../../i18n'
import { docTypeIcon } from '../../lib/docIcons'
import { getCreatableDocTypes } from '../../plugins/registry'
import LanguageSwitcher from './LanguageSwitcher'
import { IS_WEB_BUILD } from '../../lib/webExport'

export default function MenuBar() {
  const t = useT()

  // The quick-create list is driven by getCreatableDocTypes() — the single
  // source of truth that merges built-in doc types with any plugin-registered
  // viewer (e.g. the first-party Flow). Plugins register during app init
  // (after this component's first paint), so we force one re-render once they
  // are ready to make sure their New button appears. Reading the registry
  // during render (not memoized on [t]) also keeps the list correct if a
  // plugin is later enabled/disabled from Preferences.
  const [, forceRerender] = useState(0)
  const [isFs, setIsFs] = useState(false)
  useEffect(() => {
    const onReady = () => forceRerender((n) => n + 1)
    window.addEventListener('chemthis:plugins-ready', onReady)
    return () => window.removeEventListener('chemthis:plugins-ready', onReady)
  }, [])
  // Mac fullscreen detection (desktop only). When the window enters native
  // fullscreen the OS gutter for traffic lights disappears, so the MenuBar
  // padding-left that reserves space for them must collapse to 0 — otherwise
  // the quick-create buttons leave an unsightly left gutter in fullscreen
  // (this is purely a Mac desktop concern; web/iOS use their own chrome).
  useEffect(() => {
    if (IS_WEB_BUILD || typeof navigator === 'undefined') return
    if (!/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) return
    const ipc = window.electron?.ipcRenderer
    if (!ipc) return
    ipc.invoke('window:is-fullscreen')
      .then((b: unknown) => setIsFs(b === true))
      .catch(() => {})
    const off = ipc.on('window:fullscreen-changed', (b: unknown) => setIsFs(b === true))
    return () => off()
  }, [])

  const NEW_BUTTONS = getCreatableDocTypes().map(({ type }) => ({
    type,
    icon: docTypeIcon(type),
    // The doc type is `flowviewer` (plugin id) but the localized menu label key
    // is `menubar.flow`; map it so the button shows "Flow" instead of the raw
    // key `menubar.flowviewer`.
    label: t(type === 'flowviewer' ? 'menubar.flow' : `menubar.${type}`),
  }))
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
  const addDoc = useProjectStore((s) => s.addDoc)
  const openDoc = useWorkspaceStore((s) => s.openDoc)
  const splitPane = useWorkspaceStore((s) => s.splitPane)
  const isPhoneWeb = useResponsiveStore((s) => s.isPhoneWeb)
  const theme = useProjectStore((s) => s.theme)
  const setTheme = useProjectStore((s) => s.setTheme)
  const undo = useHistoryStore((s) => s.undo)
  const redo = useHistoryStore((s) => s.redo)
  // The active viewer may own a local undo stack (Sketcher → Ketcher, Canvas →
  // Fabric); the toolbar buttons must light up and route there too, mirroring
  // the Cmd/Ctrl+Z shortcut. Subscribe to activeViewer so the state refreshes
  // when focus moves between viewers.
  const activeViewer = useFocusStore((s) => s.activeViewer)
  const viewerUndo = activeViewer ? viewerActions.get(activeViewer)?.undo : undefined
  const viewerRedo = activeViewer ? viewerActions.get(activeViewer)?.redo : undefined
  const canUndo = useHistoryStore((s) => s.past.length > 0) || !!viewerUndo
  const canRedo = useHistoryStore((s) => s.future.length > 0) || !!viewerRedo
  const runUndo = () => {
    const actions = viewerActions.get(useFocusStore.getState().activeViewer)
    if (actions?.undo) actions.undo()
    else undo()
  }
  const runRedo = () => {
    const actions = viewerActions.get(useFocusStore.getState().activeViewer)
    if (actions?.redo) actions.redo()
    else redo()
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      const k = e.key.toLowerCase()
      const isUndo = k === 'z' && !e.shiftKey
      const isRedo = (k === 'z' && e.shiftKey) || k === 'y'
      if (!isUndo && !isRedo) return
      // Leave native undo/redo alone inside text fields (SMILES box, rename
      // inputs, grid cells, …) so typing isn't hijacked.
      const tgt = e.target as HTMLElement | null
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) {
        return
      }
      e.preventDefault()
      // Blender-style focus: route to the viewer under the mouse. If that
      // viewer owns a local undo stack, use it; otherwise fall back to the
      // project-wide history (Explorer renames, dataset edits, …).
      const actions = viewerActions.get(useFocusStore.getState().activeViewer)
      if (isUndo) {
        if (actions?.undo) actions.undo()
        else undo()
      } else if (isRedo) {
        if (actions?.redo) actions.redo()
        else redo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, redo])

  const toggleTheme = () => {
    if (theme === 'dark') setTheme('light')
    else if (theme === 'light') setTheme('dark')
    else setTheme('dark')
  }

  const onSave = () => {
    void saveProject()
  }

  const onOpen = () => {
    void openProject()
  }

  const btn = (disabled = false): CSSProperties => ({
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    opacity: disabled ? 0.4 : 1,
    cursor: disabled ? 'default' : 'pointer',
  })

  return (
    <div
      className="flex app-titlebar"
      style={{
        height: 40,
        alignItems: 'center',
        padding: (isMac && !IS_WEB_BUILD && !isFs) ? '0 10px 0 76px' : '0 10px',
        gap: 6,
        borderBottom: '0.5px solid var(--border-tertiary)',
        // On macOS the window uses vibrancy, so the bar is painted transparent
        // to reveal the native translucent material behind the traffic lights.
        background: isMac ? 'transparent' : 'var(--bg-secondary)',
        WebkitUserSelect: 'none',
      }}
    >
      <img src={logoMenu} alt="ChemThisTry" style={{ height: 22, marginRight: 6 }} />
      <div className="flex" style={{ gap: 4 }}>
        {NEW_BUTTONS.map(({ type, icon: Icon, label }) => (
          <button key={type} title={t('menubar.newDoc').replace('{label}', label)} onClick={() => { const d = addDoc(type); openDoc(d); useProjectStore.getState().requestSelectDoc(d.id) }} style={btn()}>
            <Icon size={14} />
            <span>{label}</span>
          </button>
        ))}
      </div>
      <button title={t('menubar.undo')} onClick={runUndo} disabled={!canUndo} style={btn(!canUndo)}>
        <Undo2 size={14} />
      </button>
      <button title={t('menubar.redo')} onClick={runRedo} disabled={!canRedo} style={btn(!canRedo)}>
        <Redo2 size={14} />
      </button>
      <div className="fill" />
      <button title={t('menubar.openProject')} onClick={onOpen} style={btn()}>
        <FolderOpen size={14} />
      </button>
      <button title={t('menubar.saveProject')} onClick={onSave} style={btn()}>
        <Save size={14} />
      </button>
      {/* 手机版不提供拆分窗格：屏幕放不下两个并排文档。 */}
      {!isPhoneWeb && (
        <button title={t('menubar.splitPane')} onClick={splitPane} style={btn()}>
          <SplitSquareHorizontal size={14} />
        </button>
      )}
      <button title={t('menubar.toggleTheme')} onClick={toggleTheme} style={btn()}>
        {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
      </button>
      <LanguageSwitcher />
    </div>
  )
}
