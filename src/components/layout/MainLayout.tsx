import { useEffect, useState } from 'react'
import MenuBar from './MenuBar'
import WebMenuBar from './WebMenuBar'
import MobileTopBar from './MobileTopBar'
import ProjectExplorer from './ProjectExplorer'
import WorkspaceRoot from '../workspace/WorkspaceRoot'
import ConsolePanel from './ConsolePanel'
import StatusBar from './StatusBar'
import CommandPalette from './CommandPalette'
import PreferencesModal from '../settings/PreferencesModal'
import HelpModal from '../help/HelpModal'
import { useHelpStore } from '../../store/helpStore'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useResponsiveStore } from '../../store/responsiveStore'
import { usePreferencesStore } from '../../store/preferencesStore'
import { isHarmonyPlatform } from '../../lib/huaweiAccount'
import { useT } from '../../i18n'

type Drawer = null | 'projects' | 'console'

export default function MainLayout() {
  const panes = useWorkspaceStore((s) => s.panes)
  const setActivePane = useWorkspaceStore((s) => s.setActivePane)
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
  const isMobile = useResponsiveStore((s) => s.isMobile)
  const isPhoneWeb = useResponsiveStore((s) => s.isPhoneWeb)
  // HarmonyOS on tablets/2in1 (wide viewport) keeps the desktop menu bar +
  // sidebar layout — never the mobile top bar / drawers, even on smaller
  // tablets. But on a phone-sized viewport (< MOBILE_BREAKPOINT, e.g. Pura 90
  // at ~390px) cramming the desktop chrome (WebMenuBar + MenuBar +
  // ProjectExplorer + ConsolePanel + StatusBar) breaks the layout, so there we
  // fall back to the mobile layout via the isMobile branch below.
  const isHarmony = isHarmonyPlatform() && !isMobile
  const [drawer, setDrawer] = useState<Drawer>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const t = useT()
  const helpOpen = useHelpStore((s) => s.open)
  const setHelpOpen = useHelpStore((s) => s.setOpen)

  useEffect(() => {
    if (!useWorkspaceStore.getState().activePaneId && panes[0]) {
      setActivePane(panes[0].id)
    }
  }, [panes, setActivePane])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.code === 'KeyP') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Close any open drawer when leaving mobile layout (or on HarmonyOS, which
  // uses the desktop layout and never shows the mobile drawers).
  useEffect(() => {
    if (!isMobile || isHarmony) setDrawer(null)
  }, [isMobile, isHarmony])

  return (
    <div
      className={`flex col app-root${isPhoneWeb ? ' ws-phoneweb' : ''}`}
      style={{
        height: '100%',
        background: isMac ? 'transparent' : 'var(--bg-primary)',
        color: 'var(--text-primary)',
      }}
    >
      {isHarmony ? (
        <>
          {/* Dropdown menu bar (File/Edit/View/…) on top, paired with the
              quick-action toolbar below — mirrors the desktop (native menu + bar). */}
          <WebMenuBar />
          <MenuBar />
        </>
      ) : isMobile ? (
        <MobileTopBar
          onMenu={() => setDrawer((d) => (d === 'projects' ? null : 'projects'))}
          onConsole={() => setDrawer((d) => (d === 'console' ? null : 'console'))}
          onCommands={() => setPaletteOpen((v) => !v)}
          onHelp={() => setHelpOpen(!helpOpen)}
          onPrefs={() => {
            const s = usePreferencesStore.getState()
            s.setOpen(!s.open)
          }}
        />
      ) : (
        <MenuBar />
      )}
      <div className="flex fill" style={{ minHeight: 0, position: 'relative' }}>
        {isHarmony || !isMobile ? (
          <>
            <ProjectExplorer />
            <div className="flex col fill" style={{ minWidth: 0, minHeight: 0 }}>
              <WorkspaceRoot />
              <ConsolePanel />
            </div>
          </>
        ) : (
          <WorkspaceRoot />
        )}
      </div>
      {(isHarmony || !isMobile) && <StatusBar />}
      {/* Off-canvas drawers (mobile only) */}
      {isMobile && !isHarmony && drawer && (
        <div className="mobile-overlay" onClick={() => setDrawer(null)} />
      )}
      {isMobile && !isHarmony && drawer === 'projects' && (
        <div className="mobile-drawer mobile-drawer-left">
          <div className="mobile-drawer-head">
            <span>{t('mobile.project')}</span>
            <button className="mobile-topbar-btn" onClick={() => setDrawer(null)} aria-label={t('common.close')}>
              ✕
            </button>
          </div>
          <div className="mobile-drawer-body">
            <ProjectExplorer />
          </div>
        </div>
      )}
      {isMobile && !isHarmony && drawer === 'console' && (
        <div className="mobile-drawer mobile-drawer-bottom">
          <div className="mobile-drawer-head">
            <span>{t('mobile.console')}</span>
            <button className="mobile-topbar-btn" onClick={() => setDrawer(null)} aria-label={t('common.close')}>
              ✕
            </button>
          </div>
          <div className="mobile-drawer-body">
            <ConsolePanel />
          </div>
        </div>
      )}
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <PreferencesModal />
      <HelpModal open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  )
}
