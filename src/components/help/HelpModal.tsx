import { useState, useEffect, useMemo, type ReactNode } from 'react'
import {
  X, Search, ChevronRight, ChevronDown, Globe,
  Rocket, Table, LineChart, Box, Hexagon, Layers, Bot, Settings, Keyboard, FolderOpen, AlertCircle, Info, Smartphone,
} from 'lucide-react'
import { getHelpSections, getHarmonyHelpSections } from '../../lib/helpContent'
import { setActiveModal } from '../../lib/modalState'
import { useLanguage, SUPPORTED_LANGUAGES, translateFor, type Language } from '../../i18n'
import { useResponsiveStore } from '../../store/responsiveStore'
import { isHarmonyPlatform } from '../../lib/huaweiAccount'
import pkg from '../../../package.json'

const APP_VERSION = (pkg as { version: string }).version

// Icon map for sidebar navigation
const ICON_MAP: Record<string, ReactNode> = {
  rocket: <Rocket size={14} />,
  table: <Table size={14} />,
  'line-chart': <LineChart size={14} />,
  box: <Box size={14} />,
  hexagon: <Hexagon size={14} />,
  layers: <Layers size={14} />,
  bot: <Bot size={14} />,
  settings: <Settings size={14} />,
  keyboard: <Keyboard size={14} />,
  'folder-open': <FolderOpen size={14} />,
  'alert-circle': <AlertCircle size={14} />,
  info: <Info size={14} />,
  smartphone: <Smartphone size={14} />,
}

interface Props {
  open: boolean
  onClose: () => void
}

export default function HelpModal({ open, onClose }: Props) {
  const { language } = useLanguage()
  // Documentation keeps its own language selection so users can read the docs
  // in any supported language without changing the rest of the app's UI.
  const [docLang, setDocLang] = useState<Language>(language)
  const tl = (k: string) => translateFor(docLang, k)
  const isPhoneWeb = useResponsiveStore((s) => s.isPhoneWeb)
  const isWeb = useResponsiveStore((s) => s.isWeb)
  const sections = useMemo(() => {
    // HarmonyOS and the web (browser) build do not ship the AI agent, so the
    // dedicated Agent section is dropped and inline mentions of the Agent tab
    // are stripped. Phone-web keeps its own mobile variant (which already
    // omits the agent). The desktop (Electron) build shows the full docs.
    if (isHarmonyPlatform()) return getHarmonyHelpSections(docLang)
    if (isPhoneWeb) return getHelpSections(docLang, true)
    if (isWeb) return getHarmonyHelpSections(docLang)
    return getHelpSections(docLang, false)
  }, [docLang, isPhoneWeb, isWeb])

  const [activeId, setActiveId] = useState('getting-started')
  const [search, setSearch] = useState('')
  const [expandedSections, setExpandedSections] = useState<Set<string>>(() => {
    const s = new Set<string>()
    for (const sec of sections) s.add(sec.id)
    return s
  })

  // Esc to close
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  // Reset the documentation language to the app language each time the modal
  // is opened (or when the app language changes while it is open). Also flag
  // the modal as active so Cmd/Ctrl+W dismisses the docs, not the tab behind.
  useEffect(() => {
    if (open) {
      setDocLang(language)
      setActiveModal('help')
    } else {
      setActiveModal(null)
    }
  }, [open, language])

  const toggleSection = (id: string) => {
    setExpandedSections((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // Filter sections by search
  const filteredSections = useMemo(() => {
    if (!search.trim()) return sections
    const q = search.toLowerCase()
    return sections.filter((s) => {
      const matchSection =
        s.title.toLowerCase().includes(q) || s.content.toLowerCase().includes(q)
      const matchSub =
        s.subsections?.some(
          (sub) => sub.title.toLowerCase().includes(q) || sub.content.toLowerCase().includes(q),
        )
      return matchSection || matchSub
    })
  }, [search, sections])

  // Find active section
  const activeSection = useMemo(() => {
    for (const s of sections) {
      if (s.id === activeId) return s
      if (s.subsections) {
        for (const sub of s.subsections) {
          if (sub.id === activeId) return sub
        }
      }
    }
    return sections[0]
  }, [activeId, sections])

  if (!open) return null

  // Render markdown-like content to JSX
  const renderContent = (md: string): ReactNode[] => {
    // Substitute {{VERSION}} with the real app version from package.json.
    const source = md.replace(/\{\{VERSION\}\}/g, APP_VERSION)
    const lines = source.split('\n')
    const elements: ReactNode[] = []
    let inCodeBlock = false
    let codeLines: string[] = []
    let inTable = false
    let tableRows: string[][] = []
    let tableIsHeader = true

    const flushCodeBlock = () => {
      if (codeLines.length > 0) {
        elements.push(
          <pre key={`code-${elements.length}`} style={codeStyle}>
            <code>{codeLines.join('\n')}</code>
          </pre>,
        )
        codeLines = []
      }
      inCodeBlock = false
    }

    const flushTable = () => {
      if (tableRows.length > 0) {
        elements.push(
          <table key={`tbl-${elements.length}`} className="help-table">
            {tableRows.map((row, ri) => (
              <tr key={ri}>
                {row.map((cell, ci) =>
                  ri === 0 && tableIsHeader ? (
                    <th key={ci}>{cell.trim()}</th>
                  ) : (
                    <td key={ci}>{cell.trim()}</td>
                  ),
                )}
              </tr>
            ))}
          </table>,
        )
        tableRows = []
      }
      inTable = false
      tableIsHeader = true
    }

    for (const line of lines) {
      // Code block
      if (line.trim().startsWith('```')) {
        if (inCodeBlock) {
          flushCodeBlock()
        } else {
          flushTable()
          inCodeBlock = true
        }
        continue
      }
      if (inCodeBlock) {
        codeLines.push(line)
        continue
      }

      // Table
      if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
        if (!inTable) {
          flushTable()
          inTable = true
        }
        // Skip separator row (|---|---|)
        if (/^\|[\s\-:|]+\|$/.test(line.trim())) {
          tableIsHeader = false
          continue
        }
        tableRows.push(line.split('|').filter((c) => c !== ''))
        continue
      } else if (inTable) {
        flushTable()
      }

      // Headings
      if (line.startsWith('### ')) {
        flushTable()
        elements.push(
          <h4 key={elements.length} className="help-h4">{line.slice(4)}</h4>,
        )
      } else if (line.startsWith('## ')) {
        flushTable()
        elements.push(
          <h3 key={elements.length} className="help-h3">{line.slice(3)}</h3>,
        )
      } else if (line.startsWith('# ')) {
        flushTable()
        elements.push(
          <h2 key={elements.length} className="help-h2">{line.slice(2)}</h2>,
        )
      } else if (line.trim() === '') {
        elements.push(<div key={elements.length} style={{ height: 8 }} />)
      } else {
        // Inline formatting: **bold**, `code`, *italic*, [text](url) links
        let html = line
          .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
          .replace(/`(.+?)`/g, '<code class="help-inline-code">$1</code>')
          .replace(/\*(.+?)\*/g, '<em>$1</em>')
          // Markdown links → safe external anchors (http/https only)
          .replace(
            /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
            '<a href="$2" target="_blank" rel="noopener noreferrer" class="help-link">$1</a>',
          )
        elements.push(
          <p
            key={elements.length}
            className="help-p"
            dangerouslySetInnerHTML={{ __html: html }}
          />,
        )
      }
    }
    flushCodeBlock()
    flushTable()
    return elements
  }

  return (
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-panel help-panel">
        {/* Header */}
        <div className="help-head">
          <span className="help-head-title">{tl('help.title')}</span>
          <div className="help-head-controls">
            <label className="help-lang" title={tl('help.language')}>
              <Globe size={13} />
              <select
                className="help-lang-select"
                value={docLang}
                onChange={(e) => setDocLang(e.target.value as Language)}
              >
                {SUPPORTED_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.nativeName}
                  </option>
                ))}
              </select>
            </label>
            <button className="pref-close" onClick={onClose} title={tl('common.close')}>
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="help-body">
          {/* Sidebar */}
          <div className="help-sidebar">
            <div className="help-search-wrap">
              <Search size={14} className="help-search-icon" />
              <input
                className="help-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={tl('help.search')}
              />
            </div>

            <div className="help-nav scroll">
              {filteredSections.map((s) => (
                <div key={s.id}>
                  <button
                    className={`help-nav-section ${activeId === s.id ? 'active' : ''}`}
                    onClick={() => {
                      setActiveId(s.id)
                      if (!expandedSections.has(s.id)) toggleSection(s.id)
                    }}
                  >
                    {expandedSections.has(s.id) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    {ICON_MAP[s.icon] || null}
                    <span>{s.title}</span>
                  </button>

                  {expandedSections.has(s.id) && s.subsections && (
                    <div className="help-nav-subs">
                      {s.subsections
                        .filter((sub) => {
                          if (!search.trim()) return true
                          const q = search.toLowerCase()
                          return sub.title.toLowerCase().includes(q) || sub.content.toLowerCase().includes(q)
                        })
                        .map((sub) => (
                          <button
                            key={sub.id}
                            className={`help-nav-sub ${activeId === sub.id ? 'active' : ''}`}
                            onClick={() => setActiveId(sub.id)}
                          >
                            {ICON_MAP[sub.icon] || null}
                            <span>{sub.title}</span>
                          </button>
                        ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Content */}
          <div className="help-content scroll">
            {activeSection ? (
              <>
                <h2 className="help-h2">{activeSection.title}</h2>
                {renderContent(activeSection.content)}
              </>
            ) : (
              <div style={{ padding: 20, color: 'var(--text-tertiary)' }}>
                {tl('help.selectTopic')}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

const codeStyle: React.CSSProperties = {
  background: 'var(--bg-tertiary)',
  padding: '10px 14px',
  borderRadius: 'var(--radius-sm)',
  fontSize: 12,
  fontFamily: 'var(--font-mono)',
  overflowX: 'auto',
  lineHeight: 1.5,
  margin: '8px 0',
}
