import { Globe } from 'lucide-react'
import { useLanguage, useT, SUPPORTED_LANGUAGES, type Language } from '../../i18n'

/**
 * Compact, always-visible language selector for the top title bar.
 *
 * Uses only renderer state + localStorage (see src/i18n) — no IPC — so it
 * works identically in the Electron and web builds. Mirrors the selector that
 * already lives in Preferences → General, but exposed where users can actually
 * find it.
 */
export default function LanguageSwitcher() {
  const t = useT()
  const { language, setLanguage } = useLanguage()

  return (
    <div
      className="flex lang-switcher"
      style={{ alignItems: 'center', gap: 4, padding: '0 4px' }}
      title={t('general.language')}
    >
      <Globe size={14} />
      <select
        aria-label={t('general.language')}
        value={language}
        onChange={(e) => setLanguage(e.target.value as Language)}
        style={{
          background: 'transparent',
          border: 'none',
          color: 'var(--text-primary)',
          fontSize: 12,
          cursor: 'pointer',
          outline: 'none',
        }}
      >
        {SUPPORTED_LANGUAGES.map((l) => (
          <option key={l.code} value={l.code}>
            {l.nativeName}
          </option>
        ))}
      </select>
    </div>
  )
}
