/**
 * Preferences modal: general settings + plugin management + graph/export
 * defaults + shortcuts + about.
 *
 * Opened from the native menu Edit -> Preferences (action 'preferences').
 * The left nav is grouped and searchable; each section can be reset to its
 * defaults independently (About resets everything).
 */
import { useEffect, useState, type ReactNode } from 'react'
import {
  X,
  Plug,
  Settings,
  Trash2,
  Plus,
  RotateCcw,
  Bot,
  Keyboard,
  Info,
  BarChart3,
  Download,
  Search,
} from 'lucide-react'
import { usePreferencesStore, type PrefTab } from '../../store/preferencesStore'
import { setActiveModal } from '../../lib/modalState'
import { useResponsiveStore } from '../../store/responsiveStore'
import { useProjectStore } from '../../store/projectStore'
import { useUpdateStore } from '../../store/updateStore'
import {
  getPlugins,
  setPluginEnabled,
  uninstallPlugin,
  installPluginFromPath,
  type PluginInfo,
} from '../../plugins'
import { useT, useLanguage, SUPPORTED_LANGUAGES, type Language } from '../../i18n'
import { getAiSettings, saveAiSettings, type AiSettings } from '../../lib/agentChat'
import { isHarmonyPlatform } from '../../lib/huaweiAccount'
import {
  getUserPrefs,
  saveUserPrefs,
  resetUserPrefs,
  PREFS_CHANGED_EVENT,
  MOLECULER_CONTROL_SCHEMES,
  type MoleculerControlScheme,
  type GraphDefaults,
  type ExportDefaults,
  type ExportFormat,
} from '../../lib/userPrefs'
import type { GraphBinding } from '../../types'
import { ClearableNumber } from '../common/ClearableNumber'
import { resolveApiBase, setApiBase } from '../../web-bridge'
import pkg from '../../../package.json'

/** True on the web / HarmonyOS (ArkWeb) runtime where chemistry is delegated to
 *  a FastAPI backend; false on the desktop app where the Python sidecar handles it. */
function isWebRuntime(): boolean {
  return !!(window as unknown as { __CTT_IS_WEB__?: boolean }).__CTT_IS_WEB__
}

const APP_VERSION = (pkg as { version: string }).version

// ---------------------------------------------------------------------------
// Static option lists
// ---------------------------------------------------------------------------

const CHART_TYPES: { value: GraphBinding['chartType']; labelKey: string }[] = [
  { value: 'line', labelKey: 'chart.line' },
  { value: 'scatter', labelKey: 'chart.scatter' },
  { value: 'scatter-line', labelKey: 'chart.scatterLine' },
  { value: 'step', labelKey: 'chart.step' },
  { value: 'bar', labelKey: 'chart.bar' },
  { value: 'stacked-bar', labelKey: 'chart.stackedBar' },
  { value: 'grouped-bar', labelKey: 'chart.groupedBar' },
  { value: 'area', labelKey: 'chart.area' },
  { value: 'stacked-area', labelKey: 'chart.stackedArea' },
  { value: 'histogram', labelKey: 'chart.histogram' },
  { value: 'errorbar', labelKey: 'chart.errorBar' },
  { value: 'box', labelKey: 'chart.box' },
  { value: 'bar-cat', labelKey: 'chart.barCat' },
  { value: 'pie', labelKey: 'chart.pie' },
  { value: 'funnel', labelKey: 'chart.funnel' },
  { value: 'bubble', labelKey: 'chart.bubble' },
  { value: 'radar', labelKey: 'chart.radar' },
  { value: 'heatmap', labelKey: 'chart.heatmap' },
  { value: 'surface', labelKey: 'chart.surface' },
  { value: 'scatter3d', labelKey: 'chart.scatter3d' },
]

const FONT_FAMILIES = [
  'sans-serif',
  'serif',
  'monospace',
  'Arial',
  'Times New Roman',
  'Courier New',
  'Helvetica',
]

const PALETTES = ['default', 'vibrant', 'muted', 'accent', 'mono']

const EXPORT_FORMATS: { value: ExportFormat; label: string }[] = [
  { value: 'png', label: 'PNG' },
  { value: 'svg', label: 'SVG' },
  { value: 'pdf', label: 'PDF' },
  { value: 'eps', label: 'EPS' },
  { value: 'tiff', label: 'TIFF' },
]

const SHORTCUT_GROUPS: { titleKey: string; items: { commandKey: string; keys: string }[] }[] = [
  {
    titleKey: 'shortcuts.group.global',
    items: [
      { commandKey: 'shortcut.commandPalette', keys: 'Ctrl / ⌘ + Shift + P' },
      { commandKey: 'shortcut.openProject', keys: 'Ctrl / ⌘ + O' },
      { commandKey: 'shortcut.save', keys: 'Ctrl / ⌘ + S' },
      { commandKey: 'shortcut.saveAs', keys: 'Ctrl / ⌘ + Shift + S' },
      { commandKey: 'shortcut.closeTab', keys: 'Ctrl / ⌘ + W' },
      { commandKey: 'shortcut.preferences', keys: 'Ctrl / ⌘ + ,' },
      { commandKey: 'shortcut.splitPane', keys: 'Ctrl / ⌘ + \\' },
      { commandKey: 'shortcut.toggleTheme', keys: '—' },
      { commandKey: 'shortcut.help', keys: 'F1' },
      { commandKey: 'shortcut.zoomIn', keys: 'Ctrl / ⌘ + =' },
      { commandKey: 'shortcut.zoomOut', keys: 'Ctrl / ⌘ + -' },
    ],
  },
  {
    titleKey: 'shortcuts.group.canvas',
    items: [
      { commandKey: 'shortcut.canvas.selectTool', keys: 'V' },
      { commandKey: 'shortcut.canvas.directTool', keys: 'A' },
      { commandKey: 'shortcut.canvas.penTool', keys: 'P' },
      { commandKey: 'shortcut.canvas.curvatureTool', keys: 'S' },
      { commandKey: 'shortcut.canvas.panTool', keys: 'H' },
      { commandKey: 'shortcut.canvas.eyedropper', keys: 'I' },
      { commandKey: 'shortcut.canvas.delete', keys: 'Delete / Backspace' },
      { commandKey: 'shortcut.canvas.duplicate', keys: 'Shift + D' },
      { commandKey: 'shortcut.canvas.copy', keys: 'Ctrl / ⌘ + C' },
      { commandKey: 'shortcut.canvas.cut', keys: 'Ctrl / ⌘ + X' },
      { commandKey: 'shortcut.canvas.paste', keys: 'Ctrl / ⌘ + V' },
      { commandKey: 'shortcut.canvas.selectAll', keys: 'Ctrl / ⌘ + A' },
      { commandKey: 'shortcut.canvas.group', keys: 'Ctrl / ⌘ + G' },
      { commandKey: 'shortcut.canvas.ungroup', keys: 'Ctrl / ⌘ + Shift + G' },
      { commandKey: 'shortcut.canvas.join', keys: 'Ctrl / ⌘ + J' },
      { commandKey: 'shortcut.canvas.nudge', keys: 'Arrow keys' },
      { commandKey: 'shortcut.canvas.alignEdge', keys: 'Shift + Arrow' },
      { commandKey: 'shortcut.canvas.textAlignLeft', keys: 'Ctrl / ⌘ + L' },
      { commandKey: 'shortcut.canvas.textAlignCenter', keys: 'Ctrl / ⌘ + E' },
      { commandKey: 'shortcut.canvas.textAlignRight', keys: 'Ctrl / ⌘ + R' },
      { commandKey: 'shortcut.canvas.layerForward', keys: 'Ctrl / ⌘ + ]' },
      { commandKey: 'shortcut.canvas.layerBackward', keys: 'Ctrl / ⌘ + [' },
      { commandKey: 'shortcut.canvas.zoomIn', keys: 'Ctrl / ⌘ + =' },
      { commandKey: 'shortcut.canvas.zoomOut', keys: 'Ctrl / ⌘ + -' },
      { commandKey: 'shortcut.canvas.zoomReset', keys: 'Ctrl / ⌘ + 0' },
      { commandKey: 'shortcut.canvas.exportPng', keys: 'Ctrl / ⌘ + E (no text selected)' },
      { commandKey: 'shortcut.canvas.undo', keys: 'Ctrl / ⌘ + Z' },
      { commandKey: 'shortcut.canvas.redo', keys: 'Ctrl / ⌘ + Shift + Z' },
    ],
  },
  {
    titleKey: 'shortcuts.group.flow',
    items: [
      { commandKey: 'shortcut.flow.undo', keys: 'Ctrl / ⌘ + Z' },
      { commandKey: 'shortcut.flow.redo', keys: 'Ctrl / ⌘ + Shift + Z / Y' },
      { commandKey: 'shortcut.flow.duplicate', keys: 'Ctrl / ⌘ + D' },
      { commandKey: 'shortcut.flow.copy', keys: 'Ctrl / ⌘ + C' },
      { commandKey: 'shortcut.flow.paste', keys: 'Ctrl / ⌘ + V' },
      { commandKey: 'shortcut.flow.move', keys: 'Arrow keys' },
      { commandKey: 'shortcut.flow.delete', keys: 'Delete / Backspace' },
    ],
  },
  {
    titleKey: 'shortcuts.group.explorer',
    items: [
      { commandKey: 'explorer.batchRenameShortcut', keys: 'Ctrl / ⌘ + F2' },
      { commandKey: 'explorer.moveShortcut', keys: 'M' },
    ],
  },
]

// ---------------------------------------------------------------------------
// Navigation model (grouped + searchable)
// ---------------------------------------------------------------------------

const NAV_META: Record<PrefTab, { labelKey: string; icon: ReactNode; keywords: string[] }> = {
  general: {
    labelKey: 'preferences.general',
    icon: <Settings size={14} />,
    keywords: ['theme', 'language', '外观', '语言', 'skip', '删除', 'delete', 'control', '控制'],
  },
  graph: {
    labelKey: 'prefs.group.graph',
    icon: <BarChart3 size={14} />,
    keywords: ['chart', '图表', '字体', 'font', 'legend', '图例', 'grid', '网格', 'palette', '颜色', 'color', 'axis'],
  },
  export: {
    labelKey: 'prefs.group.export',
    icon: <Download size={14} />,
    keywords: ['png', 'svg', 'pdf', 'eps', 'tiff', 'dpi', '导出', '矢量', 'vector', 'transparent', '透明', 'margin', '页边距'],
  },
  ai: {
    labelKey: 'preferences.ai',
    icon: <Bot size={14} />,
    keywords: ['ai', 'openai', 'agent', '模型', 'model', 'key', 'api'],
  },
  plugins: {
    labelKey: 'preferences.plugins',
    icon: <Plug size={14} />,
    keywords: ['plugin', '插件', 'install', '安装'],
  },
  shortcuts: {
    labelKey: 'prefs.nav.shortcuts',
    icon: <Keyboard size={14} />,
    keywords: ['shortcut', '快捷键', '键盘', 'keyboard'],
  },
  about: {
    labelKey: 'prefs.nav.about',
    icon: <Info size={14} />,
    keywords: ['about', '关于', 'version', '版本', 'license', '许可'],
  },
}

const NAV_GROUPS: { id: string; labelKey: string; items: PrefTab[] }[] = [
  { id: 'appearance', labelKey: 'prefs.group.appearance', items: ['general'] },
  { id: 'graph', labelKey: 'prefs.group.graph', items: ['graph'] },
  { id: 'export', labelKey: 'prefs.group.export', items: ['export'] },
  { id: 'advanced', labelKey: 'prefs.group.advanced', items: ['ai', 'plugins'] },
  { id: 'about', labelKey: 'prefs.group.about', items: ['shortcuts', 'about'] },
]

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function AiTab() {
  const t = useT()
  const [settings, setSettings] = useState<AiSettings>(getAiSettings)
  const [saved, setSaved] = useState(false)

  const save = () => {
    saveAiSettings(settings)
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  return (
    <div className="pref-general" style={{ gap: 12 }}>
      <div className="pref-hint" style={{ lineHeight: 1.5 }}>
        Configure an OpenAI-compatible API endpoint. Works with OpenAI, local Ollama, LM Studio, or any /v1/chat/completions endpoint.
      </div>

      <div className="pref-field" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
        <label className="pref-label">{t('ai.endpoint')}</label>
        <input
          className="pref-input"
          value={settings.endpoint}
          onChange={(e) => setSettings((s) => ({ ...s, endpoint: e.target.value }))}
          placeholder="https://api.openai.com/v1"
        />
      </div>

      <div className="pref-field" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
        <label className="pref-label">{t('ai.apiKey')}</label>
        <input
          className="pref-input"
          type="password"
          value={settings.apiKey}
          onChange={(e) => setSettings((s) => ({ ...s, apiKey: e.target.value }))}
          placeholder="sk-..."
        />
      </div>

      <div className="pref-field" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
        <label className="pref-label">{t('ai.model')}</label>
        <input
          className="pref-input"
          value={settings.model}
          onChange={(e) => setSettings((s) => ({ ...s, model: e.target.value }))}
          placeholder="gpt-4o-mini"
        />
      </div>

      <div className="pref-field">
        <label className="pref-label">{t('ai.temperature')}</label>
        <input
          type="range"
          min={0}
          max={2}
          step={0.1}
          value={settings.temperature}
          onChange={(e) => setSettings((s) => ({ ...s, temperature: Number(e.target.value) }))}
          style={{ flex: 1 }}
        />
        <span style={{ fontSize: 12, minWidth: 24, textAlign: 'right', color: 'var(--text-secondary)' }}>{settings.temperature.toFixed(1)}</span>
      </div>

      <div className="pref-field" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
        <label className="pref-label">{t('ai.maxTokens')}</label>
        <ClearableNumber
          className="pref-input"
          min={64}
          max={16384}
          value={settings.maxTokens}
          onChange={(v) => setSettings((s) => ({ ...s, maxTokens: v }))}
        />
      </div>

      <div
        className="pref-field"
        style={{ justifyContent: 'space-between', borderTop: '1px solid var(--border)', paddingTop: 12 }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <label className="pref-label">{t('common.agentMode')}</label>
          <span className="pref-hint" style={{ fontSize: 11 }}>
            Let the assistant operate the app — create sheets, plot graphs, fit curves, run commands.
            Requires a model that supports tool/function calling.
          </span>
        </div>
        <input
          type="checkbox"
          checked={!!settings.agentMode}
          onChange={(e) => setSettings((s) => ({ ...s, agentMode: e.target.checked }))}
        />
      </div>

      <div
        className="pref-field"
        style={{ justifyContent: 'space-between', borderTop: '1px solid var(--border)', paddingTop: 12 }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <label className="pref-label">{t('common.includePageContext')}</label>
          <span className="pref-hint" style={{ fontSize: 11 }}>
            Attach a screenshot of the document you are currently viewing plus a summary of its data to every message, so the assistant can see what you are looking at. Off by default.
          </span>
        </div>
        <input
          type="checkbox"
          checked={!!settings.includePageContext}
          onChange={(e) => setSettings((s) => ({ ...s, includePageContext: e.target.checked }))}
        />
      </div>

      <button className="btn" onClick={save} style={{ alignSelf: 'flex-start' }}>
        {saved ? '✓ Saved' : t('common.save')}
      </button>
    </div>
  )
}

function GeneralTab() {
  const t = useT()
  const { language, setLanguage } = useLanguage()
  const theme = useProjectStore((s) => s.theme)
  const setTheme = useProjectStore((s) => s.setTheme)
  const [skipDeleteConfirm, setSkipDeleteConfirm] = useState(() => getUserPrefs().skipDeleteConfirm)
  const [molScheme, setMolScheme] = useState<MoleculerControlScheme>(
    () => getUserPrefs().moleculerControlScheme || 'blender',
  )
  const [invertWheel, setInvertWheel] = useState<boolean>(() => {
    try {
      return localStorage.getItem('ctt-invert-wheel') === '1'
    } catch {
      return false
    }
  })

  const toggleInvertWheel = (v: boolean) => {
    setInvertWheel(v)
    try {
      localStorage.setItem('ctt-invert-wheel', v ? '1' : '0')
    } catch {}
  }

  // External Agent bridge (MCP). Persisted in the user-prefs blob; toggling
  // starts/stops the main-process loopback server immediately.
  const [agentBridge, setAgentBridge] = useState<boolean>(() => getUserPrefs().agentBridge)
  const toggleAgentBridge = (v: boolean) => {
    setAgentBridge(v)
    saveUserPrefs({ ...getUserPrefs(), agentBridge: v })
    void window.electron?.ipcRenderer.invoke('agent:set-enabled', v)
  }
  const [agentReadOnly, setAgentReadOnly] = useState<boolean>(() => getUserPrefs().agentReadOnly)
  const toggleAgentReadOnly = (v: boolean) => {
    setAgentReadOnly(v)
    // Applied live: agentBridge.ts re-reads the pref on every tool call.
    saveUserPrefs({ ...getUserPrefs(), agentReadOnly: v })
  }

  // Web / HarmonyOS runtime only: let the user point chemistry compute at a
  // self-hosted FastAPI backend (the desktop app uses the Python sidecar).
  const [apiBase, setApiBaseState] = useState<string>(() => (isWebRuntime() ? resolveApiBase() : ''))
  const [apiTesting, setApiTesting] = useState(false)
  const [apiStatus, setApiStatus] = useState<'idle' | 'ok' | 'fail'>('idle')
  const [apiMsg, setApiMsg] = useState('')

  const changeApiBase = (v: string) => {
    setApiBaseState(v)
    setApiBase(v)
    setApiStatus('idle')
    setApiMsg('')
  }

  const testApiBase = async () => {
    setApiTesting(true)
    setApiStatus('idle')
    setApiMsg('')
    try {
      const r = (await window.electron?.ipcRenderer.invoke('chem:ping')) as
        | { ok: boolean; rdkit?: boolean; cairosvg?: boolean; scipy?: boolean; ase?: boolean; error?: string }
        | undefined
      if (r && r.ok) {
        const caps = [r.rdkit && 'RDKit', r.cairosvg && 'cairosvg', r.scipy && 'scipy', r.ase && 'ASE']
          .filter(Boolean)
          .join(' · ')
        setApiStatus('ok')
        setApiMsg(caps || 'Backend reachable')
      } else {
        setApiStatus('fail')
        setApiMsg(r?.error || 'Backend unreachable')
      }
    } catch (e) {
      setApiStatus('fail')
      setApiMsg(e instanceof Error ? e.message : String(e))
    } finally {
      setApiTesting(false)
    }
  }

  // Stay in sync if another section (e.g. "Reset all" in About) rewrites prefs.
  useEffect(() => {
    const onChanged = () => {
      const p = getUserPrefs()
      setSkipDeleteConfirm(p.skipDeleteConfirm)
      setMolScheme(p.moleculerControlScheme)
    }
    window.addEventListener(PREFS_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(PREFS_CHANGED_EVENT, onChanged)
  }, [])

  const toggleSkip = (v: boolean) => {
    setSkipDeleteConfirm(v)
    // Merge into the full prefs blob so nested defaults are never wiped.
    saveUserPrefs({ ...getUserPrefs(), skipDeleteConfirm: v })
  }

  const changeMolScheme = (v: MoleculerControlScheme) => {
    setMolScheme(v)
    saveUserPrefs({ ...getUserPrefs(), moleculerControlScheme: v })
  }

  return (
    <div className="pref-general">
      <div className="pref-field">
        <label className="pref-label">{t('general.theme')}</label>
        <div className="pref-seg">
          {(['light', 'dark'] as const).map((tm) => (
            <button
              key={tm}
              className={theme === tm ? 'pref-seg-btn active' : 'pref-seg-btn'}
              onClick={() => setTheme(tm)}
            >
              {t(`general.theme.${tm}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="pref-sep" />

      <div className="pref-field">
        <label className="pref-label">{t('general.language')}</label>
        <select
          className="pref-select"
          value={language}
          onChange={(e) => setLanguage(e.target.value as Language)}
        >
          {SUPPORTED_LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.nativeName}
            </option>
          ))}
        </select>
      </div>

      <div className="pref-sep" />

      <div className="pref-field">
        <label className="pref-label">{t('general.skipDeleteConfirm')}</label>
        <label className="pref-switch" title={t('general.skipDeleteConfirm')}>
          <input
            type="checkbox"
            checked={skipDeleteConfirm}
            onChange={(e) => toggleSkip(e.target.checked)}
          />
          <span>{skipDeleteConfirm ? t('common.on') : t('common.off')}</span>
        </label>
      </div>
      <div className="pref-hint">{t('general.skipDeleteConfirmHint')}</div>

      <div className="pref-sep" />

      <div className="pref-field">
        <label className="pref-label">{t('general.invertWheel')}</label>
        <label className="pref-switch" title={t('general.invertWheel')}>
          <input
            type="checkbox"
            checked={invertWheel}
            onChange={(e) => toggleInvertWheel(e.target.checked)}
          />
          <span>{invertWheel ? t('common.on') : t('common.off')}</span>
        </label>
      </div>
      <div className="pref-hint">{t('general.invertWheelHint')}</div>

      {/* Desktop only: the bridge lives in the Electron main process. */}
      {window.electron && (
        <>
          <div className="pref-sep" />
          <div className="pref-field">
            <label className="pref-label">{t('general.agentBridge')}</label>
            <label className="pref-switch" title={t('general.agentBridge')}>
              <input
                type="checkbox"
                checked={agentBridge}
                onChange={(e) => toggleAgentBridge(e.target.checked)}
              />
              <span>{agentBridge ? t('common.on') : t('common.off')}</span>
            </label>
          </div>
          <div className="pref-hint">{t('general.agentBridgeHint')}</div>

          {agentBridge && (
            <>
              <div className="pref-field">
                <label className="pref-label">{t('general.agentReadOnly')}</label>
                <label className="pref-switch" title={t('general.agentReadOnly')}>
                  <input
                    type="checkbox"
                    checked={agentReadOnly}
                    onChange={(e) => toggleAgentReadOnly(e.target.checked)}
                  />
                  <span>{agentReadOnly ? t('common.on') : t('common.off')}</span>
                </label>
              </div>
              <div className="pref-hint">{t('general.agentReadOnlyHint')}</div>
            </>
          )}
        </>
      )}

      <div className="pref-sep" />

      <div className="pref-field">
        <label className="pref-label">{t('general.moleculerControlScheme')}</label>
        <select
          className="pref-select"
          value={molScheme}
          onChange={(e) => changeMolScheme(e.target.value as MoleculerControlScheme)}
        >
          {MOLECULER_CONTROL_SCHEMES.map((s) => (
            <option key={s.id} value={s.id}>
              {t(s.labelKey)}
            </option>
          ))}
        </select>
      </div>
      <div className="pref-hint">{t('general.moleculerControlSchemeHint')}</div>

      {isWebRuntime() && (
        <>
          <div className="pref-sep" />

          <div className="pref-field" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
            <label className="pref-label">{t('general.backendUrl')}</label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="pref-input"
                style={{ flex: 1 }}
                value={apiBase}
                onChange={(e) => changeApiBase(e.target.value)}
                placeholder={t('general.backendUrlPlaceholder')}
                spellCheck={false}
              />
              <button className="btn" onClick={testApiBase} disabled={apiTesting || !apiBase.trim()}>
                {apiTesting ? t('general.testing') : t('general.testConnection')}
              </button>
            </div>
          </div>
          <div className="pref-hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                flexShrink: 0,
                background:
                  apiStatus === 'ok'
                    ? 'var(--success, #2ecc71)'
                    : apiStatus === 'fail'
                    ? 'var(--danger, #e74c3c)'
                    : 'var(--text-faint, #aaa)',
              }}
            />
            {apiStatus === 'ok' && <span>{t('general.backendOk')} {apiMsg}</span>}
            {apiStatus === 'fail' && <span>{t('general.backendFail')} {apiMsg}</span>}
            {apiStatus === 'idle' && <span>{t('general.backendUrlHint')}</span>}
          </div>
        </>
      )}

      <div className="pref-hint">{t('general.hint')}</div>
    </div>
  )
}

function PluginsTab() {
  const t = useT()
  const [plugins, setPlugins] = useState<PluginInfo[]>(() => getPlugins())
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string>('')

  // Refresh once on open to stay in sync with the current registry
  useEffect(() => {
    setPlugins(getPlugins())
  }, [])

  const refresh = () => setPlugins(getPlugins())

  const onInstall = async () => {
    if (!window.electron) {
      setMsg('Installing plugins from a file is only supported on the desktop build')
      return
    }
    setBusy(true)
    setMsg('')
    try {
      const res = (await window.electron.ipcRenderer.invoke('plugin:openFile')) as
        | { path: string; text: string; error?: string }
        | null
      if (!res) return
      if (res.error) {
        setMsg('Failed to read file: ' + res.error)
        return
      }
      const m = await installPluginFromPath(res.path, res.text)
      if (m) {
        setMsg(`Installed plugin: ${m.name}`)
        refresh()
      } else {
        setMsg('Install failed: the file must default-export { id, name, activate } or named-export activate')
      }
    } catch (e) {
      setMsg('Install error: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setBusy(false)
    }
  }

  const onToggle = (id: string, enabled: boolean) => {
    setPluginEnabled(id, enabled)
    refresh()
  }

  const onUninstall = (id: string) => {
    uninstallPlugin(id)
    refresh()
  }

  return (
    <div className="pref-plugins">
      <div className="pref-install-row">
        <span className="pref-hint">
          Install a single .js / .mjs module (default-exports <code>{'{ id, name, activate }'}</code>, or named-exports activate)
        </span>
        <button className="btn" disabled={busy} onClick={onInstall}>
          <Plus size={14} /> {busy ? t('plugins.installing') : t('plugins.install')}
        </button>
      </div>

      {msg && <div className="pref-msg">{msg}</div>}

      <div className="pref-list">
        {plugins.length === 0 && <div className="modal-empty">{t('plugins.noPlugins')}</div>}
        {plugins.map((p) => (
          <div className="pref-plugin" key={p.id}>
            <div className="pref-plugin-main">
              <div className="pref-plugin-name">
                {p.name}
                {p.builtin && <span className="pref-badge">{t('plugins.builtin')}</span>}
              </div>
              <div className="pref-plugin-desc">
                {p.description || p.id}
                {p.version ? ` \u00b7 v${p.version}` : ''}
              </div>
            </div>
            <div className="pref-plugin-actions">
              <label className="pref-switch" title={p.enabled ? 'Click to disable' : 'Click to enable'}>
                <input
                  type="checkbox"
                  checked={p.enabled}
                  onChange={(e) => onToggle(p.id, e.target.checked)}
                />
                <span>{p.enabled ? t('plugins.enabled') : t('plugins.disabled')}</span>
              </label>
              {!p.builtin && (
                <button className="pref-icon-btn" title={t('plugins.uninstall')} onClick={() => onUninstall(p.id)}>
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="pref-foot-hint">
        <RotateCcw size={12} /> {t('plugins.installNote')}
      </div>
    </div>
  )
}

function GraphTab() {
  const t = useT()
  const [g, setG] = useState<GraphDefaults>(() => getUserPrefs().graphDefaults)
  const [resetMsg, setResetMsg] = useState(false)

  const update = (patch: Partial<GraphDefaults>) => {
    const next = { ...g, ...patch }
    setG(next)
    saveUserPrefs({ ...getUserPrefs(), graphDefaults: next })
  }

  const reset = () => {
    resetUserPrefs('graph')
    setG(getUserPrefs().graphDefaults)
    setResetMsg(true)
    setTimeout(() => setResetMsg(false), 2000)
  }

  return (
    <div className="pref-general">
      <div className="pref-section-head">
        <div>
          <div className="pref-section-title">{t('graphDefaults.title')}</div>
          <div className="pref-hint">{t('graphDefaults.hint')}</div>
        </div>
        <button className="btn btn-ghost" onClick={reset}>
          {t('prefs.resetSection')}
        </button>
      </div>

      <div className="pref-field">
        <label className="pref-label">{t('graphDefaults.chartType')}</label>
        <select
          className="pref-select"
          value={g.chartType}
          onChange={(e) => update({ chartType: e.target.value as GraphBinding['chartType'] })}
        >
          {CHART_TYPES.map((c) => (
            <option key={c.value} value={c.value}>
              {t(c.labelKey)}
            </option>
          ))}
        </select>
      </div>

      <div className="pref-field">
        <label className="pref-label">{t('graphDefaults.axisFontFamily')}</label>
        <select className="pref-select" value={g.axisFontFamily} onChange={(e) => update({ axisFontFamily: e.target.value })}>
          {FONT_FAMILIES.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      </div>

      <div className="pref-field">
        <label className="pref-label">{t('graphDefaults.axisFontSize')}</label>
        <ClearableNumber
          className="pref-input"
          min={6}
          max={48}
          value={g.axisFontSize}
          onChange={(v) => update({ axisFontSize: v })}
        />
      </div>

      <div className="pref-field">
        <label className="pref-label">{t('graphDefaults.labelFontSize')}</label>
        <ClearableNumber
          className="pref-input"
          min={6}
          max={48}
          value={g.labelFontSize}
          onChange={(v) => update({ labelFontSize: v })}
        />
      </div>

      <div className="pref-field">
        <label className="pref-label">{t('graphDefaults.palette')}</label>
        <select className="pref-select" value={g.palette} onChange={(e) => update({ palette: e.target.value })}>
          {PALETTES.map((p) => (
            <option key={p} value={p}>
              {p.charAt(0).toUpperCase() + p.slice(1)}
            </option>
          ))}
        </select>
      </div>

      <div className="pref-field">
        <label className="pref-label">{t('graphDefaults.showLegend')}</label>
        <label className="pref-switch">
          <input type="checkbox" checked={g.showLegend} onChange={(e) => update({ showLegend: e.target.checked })} />
          <span>{g.showLegend ? t('common.on') : t('common.off')}</span>
        </label>
      </div>

      <div className="pref-field">
        <label className="pref-label">{t('graphDefaults.showGrid')}</label>
        <label className="pref-switch">
          <input type="checkbox" checked={g.showGrid} onChange={(e) => update({ showGrid: e.target.checked })} />
          <span>{g.showGrid ? t('common.on') : t('common.off')}</span>
        </label>
      </div>

      {resetMsg && <div className="pref-reset-msg">{t('prefs.resetDone')}</div>}
    </div>
  )
}

function ExportTab() {
  const t = useT()
  const [e, setE] = useState<ExportDefaults>(() => getUserPrefs().exportDefaults)
  const [resetMsg, setResetMsg] = useState(false)

  const update = (patch: Partial<ExportDefaults>) => {
    const next = { ...e, ...patch }
    setE(next)
    saveUserPrefs({ ...getUserPrefs(), exportDefaults: next })
  }

  const reset = () => {
    resetUserPrefs('export')
    setE(getUserPrefs().exportDefaults)
    setResetMsg(true)
    setTimeout(() => setResetMsg(false), 2000)
  }

  return (
    <div className="pref-general">
      <div className="pref-section-head">
        <div>
          <div className="pref-section-title">{t('exportDefaults.title')}</div>
          <div className="pref-hint">{t('exportDefaults.hint')}</div>
        </div>
        <button className="btn btn-ghost" onClick={reset}>
          {t('prefs.resetSection')}
        </button>
      </div>

      <div className="pref-field">
        <label className="pref-label">{t('exportDefaults.format')}</label>
        <select className="pref-select" value={e.format} onChange={(ev) => update({ format: ev.target.value as ExportFormat })}>
          {EXPORT_FORMATS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
      </div>

      <div className="pref-field">
        <label className="pref-label">{t('exportDefaults.dpi')}</label>
        <ClearableNumber
          className="pref-input"
          min={72}
          max={1200}
          step={50}
          value={e.dpi}
          onChange={(v) => update({ dpi: v })}
        />
      </div>

      <div className="pref-field">
        <label className="pref-label">{t('exportDefaults.marginMm')}</label>
        <ClearableNumber
          className="pref-input"
          min={0}
          max={50}
          value={e.marginMm}
          onChange={(v) => update({ marginMm: v })}
        />
      </div>

      <div className="pref-field">
        <label className="pref-label">{t('exportDefaults.transparent')}</label>
        <label className="pref-switch">
          <input type="checkbox" checked={e.transparent} onChange={(ev) => update({ transparent: ev.target.checked })} />
          <span>{e.transparent ? t('common.on') : t('common.off')}</span>
        </label>
      </div>

      <div className="pref-field">
        <label className="pref-label">{t('exportDefaults.embedFonts')}</label>
        <label className="pref-switch">
          <input type="checkbox" checked={e.embedFonts} onChange={(ev) => update({ embedFonts: ev.target.checked })} />
          <span>{e.embedFonts ? t('common.on') : t('common.off')}</span>
        </label>
      </div>

      {resetMsg && <div className="pref-reset-msg">{t('prefs.resetDone')}</div>}
    </div>
  )
}

function ShortcutsTab() {
  const t = useT()
  return (
    <div className="pref-general">
      <div className="pref-section-head">
        <div>
          <div className="pref-section-title">{t('shortcuts.title')}</div>
          <div className="pref-hint">{t('shortcuts.hint')}</div>
        </div>
      </div>

      {SHORTCUT_GROUPS.map((g) => (
        <div className="pref-shortcut-group" key={g.titleKey}>
          <div className="pref-subsection-title">{t(g.titleKey)}</div>
          <div className="pref-shortcuts">
            <div className="pref-shortcuts-head">
              <span>{t('shortcuts.command')}</span>
              <span>{t('shortcuts.key')}</span>
            </div>
            {g.items.map((s) => (
              <div className="pref-shortcuts-row" key={s.commandKey}>
                <span>{t(s.commandKey)}</span>
                <kbd className="pref-kbd">{s.keys}</kbd>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

function AboutTab() {
  const t = useT()
  const [resetMsg, setResetMsg] = useState(false)
  const updateEnabled = useUpdateStore((s) => s.enabled)
  const update = useUpdateStore((s) => s.state)
  const checkUpdate = useUpdateStore((s) => s.check)
  const downloadUpdate = useUpdateStore((s) => s.download)
  const installUpdate = useUpdateStore((s) => s.install)
  const openReleasePage = useUpdateStore((s) => s.openReleasePage)

  const resetAll = () => {
    resetUserPrefs()
    setResetMsg(true)
    setTimeout(() => setResetMsg(false), 2000)
  }

  const busy = update.kind === 'checking' || update.kind === 'downloading'

  return (
    <div className="pref-general">
      <div className="pref-section-head">
        <div className="pref-section-title">{t('about.title')}</div>
        <button className="btn btn-danger" onClick={resetAll}>
          {t('prefs.resetAll')}
        </button>
      </div>

      <div className="pref-about">
        <div className="pref-about-row">
          <span className="pref-label">{t('about.version')}</span>
          <span>{APP_VERSION}</span>
        </div>
        <div className="pref-about-desc">{t('about.description')}</div>
        <div className="pref-about-row">
          <span className="pref-label">{t('about.license')}</span>
          <span>Apache-2.0</span>
        </div>
        <div className="pref-about-desc">{t('about.builtWith')}</div>
      </div>

      {updateEnabled && (
        <div className="pref-about-update">
          <div className="pref-section-title">{t('update.title')}</div>
          <div className="pref-about-update-row">
            <button className="btn" onClick={checkUpdate} disabled={busy}>
              {t('update.check')}
            </button>
            <span className="pref-about-update-status">
              {update.kind === 'checking' && t('update.checking')}
              {update.kind === 'up-to-date' && t('update.upToDate')}
              {update.kind === 'downloading' && `${t('update.downloading')} ${Math.floor(update.percent)}%`}
              {update.kind === 'error' && t('update.error')}
            </span>
          </div>
          {update.kind === 'available' && (
            <div className="pref-about-update-row">
              <span className="pref-about-update-version">v{update.version}</span>
              {update.canAutoInstall ? (
                <button className="btn btn-primary" onClick={downloadUpdate}>
                  {t('update.download')}
                </button>
              ) : (
                <button className="btn btn-primary" onClick={() => openReleasePage()}>
                  {t('update.openPage')}
                </button>
              )}
            </div>
          )}
          {update.kind === 'downloaded' && (
            <div className="pref-about-update-row">
              <span className="pref-about-update-version">v{update.version}</span>
              {update.canAutoInstall ? (
                <button className="btn btn-primary" onClick={installUpdate}>
                  {t('update.install')}
                </button>
              ) : (
                <button className="btn btn-primary" onClick={() => openReleasePage()}>
                  {t('update.openPage')}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {resetMsg && <div className="pref-reset-msg">{t('prefs.resetDone')}</div>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------

export default function PreferencesModal() {
  const t = useT()
  const open = usePreferencesStore((s) => s.open)
  const tab = usePreferencesStore((s) => s.tab)
  const setTab = usePreferencesStore((s) => s.setTab)
  const setOpen = usePreferencesStore((s) => s.setOpen)
  const isPhoneWeb = useResponsiveStore((s) => s.isPhoneWeb)
  const [search, setSearch] = useState('')

  // On the phone-web build the AI / Plugins / Shortcuts sections are removed
  // from the settings nav — they are desktop-only conveniences (plugin
  // install needs a native file picker; AI agent + keyboard shortcuts are not
  // relevant on a small touch screen). Filtering the nav groups also drops any
  // group that becomes empty (e.g. "Advanced" = ai + plugins).
  const PHONE_HIDDEN_TABS: PrefTab[] = ['ai', 'plugins', 'shortcuts']
  // On the HarmonyOS build the AI section is removed entirely (the platform
  // does not ship the AI agent).
  const HARMONY_HIDDEN_TABS: PrefTab[] = ['ai']
  // On the web build (browser, app.chemthistry.com) the AI section is also
  // removed — the app ships no LLM/AI service, and surfacing a BYO-key agent
  // tab there invites the wrong impression that ChemThisTry provides AI.
  // Only the desktop (Electron) build keeps the AI agent.
  const WEB_HIDDEN_TABS: PrefTab[] = ['ai']
  const hiddenTabs: PrefTab[] = [
    ...(isPhoneWeb ? PHONE_HIDDEN_TABS : []),
    ...(isHarmonyPlatform() ? HARMONY_HIDDEN_TABS : []),
    ...(isWebRuntime() ? WEB_HIDDEN_TABS : []),
  ]
  const navGroups = hiddenTabs.length > 0
    ? NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((id) => !hiddenTabs.includes(id)) })).filter(
        (g) => g.items.length > 0,
      )
    : NAV_GROUPS

  useEffect(() => {
    if (!open) {
      setActiveModal(null)
      setSearch('')
      return
    }
    setActiveModal('preferences')
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setOpen])

  // If a hidden tab is the active one (e.g. set on desktop earlier), fall back
  // to General so the platform never shows a section it has no nav entry for.
  useEffect(() => {
    if (hiddenTabs.includes(tab)) setTab('general')
  }, [tab, setTab, hiddenTabs])

  if (!open) return null

  const q = search.trim().toLowerCase()
  const matchesTab = (id: PrefTab) => {
    if (!q) return true
    const meta = NAV_META[id]
    const hay = (t(meta.labelKey) + ' ' + meta.keywords.join(' ')).toLowerCase()
    return hay.includes(q)
  }
  const visibleGroups = navGroups.map((g) => ({ ...g, items: g.items.filter(matchesTab) })).filter(
    (g) => g.items.length > 0,
  )
  const hasResults = visibleGroups.length > 0

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false)
      }}
    >
      <div className="modal-panel pref-panel">
        <div className="pref-head">
          <div className="pref-head-title">{t('preferences.title')}</div>
          <button className="pref-close" onClick={() => setOpen(false)} title={t('preferences.close')}>
            <X size={16} />
          </button>
        </div>
        <div className="pref-body">
          <nav className="pref-nav">
            <div className="pref-nav-search">
              <Search size={13} />
              <input
                className="pref-search-input"
                placeholder={t('prefs.searchPlaceholder')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            {hasResults ? (
              visibleGroups.map((g) => (
                <div className="pref-nav-group" key={g.id}>
                  <div className="pref-nav-group-label">{t(g.labelKey)}</div>
                  {g.items.map((id) => (
                    <button
                      key={id}
                      className={tab === id ? 'pref-nav-item active' : 'pref-nav-item'}
                      onClick={() => setTab(id)}
                    >
                      {NAV_META[id].icon}
                      {t(NAV_META[id].labelKey)}
                    </button>
                  ))}
                </div>
              ))
            ) : (
              <div className="pref-nav-empty">{t('prefs.noResults')}</div>
            )}
          </nav>
          <div className="pref-content">
            {tab === 'general' && <GeneralTab />}
            {tab === 'ai' && !isHarmonyPlatform() && !isWebRuntime() && <AiTab />}
            {tab === 'plugins' && <PluginsTab />}
            {tab === 'graph' && <GraphTab />}
            {tab === 'export' && <ExportTab />}
            {tab === 'shortcuts' && <ShortcutsTab />}
            {tab === 'about' && <AboutTab />}
          </div>
        </div>
      </div>
    </div>
  )
}
