/**
 * Mobile top bar — the phone replacement for the desktop MenuBar + the
 * Project Explorer / Console side panels (which become off-canvas drawers).
 *
 * Shown only when `isMobile` is true (see MainLayout). All tap targets are
 * ≥44px tall so they are comfortable to hit with a finger.
 *
 * Note: the Console (terminal) entry is hidden on the *phone-web* profile
 * (see isPhoneWeb) so the AI/plugin console is trimmed there, but it stays
 * available in the Electron desktop app even when narrowed to phone width.
 */
import { Menu, Terminal, Command, HelpCircle, Settings } from 'lucide-react'
import { useResponsiveStore } from '../../store/responsiveStore'
import { useT } from '../../i18n'

export default function MobileTopBar({
  onMenu,
  onConsole,
  onCommands,
  onHelp,
  onPrefs,
}: {
  onMenu: () => void
  onConsole: () => void
  onCommands: () => void
  onHelp: () => void
  onPrefs: () => void
}) {
  const t = useT()
  const isPhoneWeb = useResponsiveStore((s) => s.isPhoneWeb)
  return (
    <div className="mobile-topbar">
      <button className="mobile-topbar-btn" onClick={onMenu} title={t('mobile.project')} aria-label={t('mobile.project')}>
        <Menu size={20} />
      </button>
      <span className="mobile-topbar-title">ChemThisTry</span>
      <div className="fill" />
      <button className="mobile-topbar-btn" onClick={onCommands} title={t('mobile.commands')} aria-label={t('mobile.commands')}>
        <Command size={19} />
      </button>
      {!isPhoneWeb && (
        <button className="mobile-topbar-btn" onClick={onConsole} title={t('mobile.console')} aria-label={t('mobile.console')}>
          <Terminal size={19} />
        </button>
      )}
      <button className="mobile-topbar-btn" onClick={onPrefs} title={t('mobile.preferences')} aria-label={t('mobile.preferences')}>
        <Settings size={19} />
      </button>
      <button className="mobile-topbar-btn" onClick={onHelp} title={t('mobile.help')} aria-label={t('mobile.help')}>
        <HelpCircle size={19} />
      </button>
    </div>
  )
}
