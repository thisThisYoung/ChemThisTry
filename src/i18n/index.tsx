import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { pushNativeMenuLabels } from '../lib/nativeMenuLabels'
import en from './locales/en'
import zhCN from './locales/zh-CN'
import zhTW from './locales/zh-TW'
import fr from './locales/fr'
import es from './locales/es'
import ja from './locales/ja'
import da from './locales/da'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type Language = 'en' | 'zh-CN' | 'zh-TW' | 'fr' | 'es' | 'ja' | 'da'

export interface LanguageMeta {
  code: Language
  nativeName: string
}

/** Full list of supported languages, shown in the Preferences dropdown. */
export const SUPPORTED_LANGUAGES: LanguageMeta[] = [
  { code: 'en', nativeName: 'English' },
  { code: 'zh-CN', nativeName: '简体中文' },
  { code: 'zh-TW', nativeName: '繁體中文' },
  { code: 'fr', nativeName: 'Français' },
  { code: 'es', nativeName: 'Español' },
  { code: 'ja', nativeName: '日本語' },
  { code: 'da', nativeName: 'Dansk' },
]

// ---------------------------------------------------------------------------
// Locale map — key → translation record
// ---------------------------------------------------------------------------

const LOCALES: Record<Language, Record<string, string>> = {
  en: en as unknown as Record<string, string>,
  'zh-CN': zhCN as unknown as Record<string, string>,
  'zh-TW': zhTW as unknown as Record<string, string>,
  fr: fr as unknown as Record<string, string>,
  es: es as unknown as Record<string, string>,
  ja: ja as unknown as Record<string, string>,
  da: da as unknown as Record<string, string>,
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

const LANG_KEY = 'chemthis.language'

function loadLang(): Language {
  try {
    const v = localStorage.getItem(LANG_KEY)
    if (v && v in LOCALES) return v as Language
  } catch { /* ignore */ }
  return 'en'
}

function saveLang(lang: Language): void {
  try {
    localStorage.setItem(LANG_KEY, lang)
  } catch { /* ignore */ }
}

// Module-level mirror of the active language. React state alone is not enough:
// non-React callers (e.g. `rebuildNativeMenus`, which runs right after plugins
// load) need the current language without a hook. Kept in sync by the provider
// below, and seeded from localStorage at module init so it is already correct
// before React mounts.
let currentLanguage: Language = loadLang()

/**
 * The active UI language, readable outside React (no hook, no context).
 * For components always prefer `useLanguage()` / `useT()` so they re-render.
 */
export function getCurrentLanguage(): Language {
  return currentLanguage
}

/** Curried form of {@link translateFor} bound to the active language. */
export function translateCurrent(key: string): string {
  return translateFor(currentLanguage, key)
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

interface I18nCtx {
  language: Language
  setLanguage: (l: Language) => void
  /** Look up a translation key; falls back to English, then the key itself. */
  t: (key: string) => string
}

const I18nContext = createContext<I18nCtx | null>(null)

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(loadLang)

  const setLanguage = useCallback((l: Language) => {
    // Update the module-level mirror synchronously so non-React consumers see
    // the new language immediately (not one render later).
    currentLanguage = l
    setLanguageState(l)
    saveLang(l)
  }, [])

  const t = useCallback(
    (key: string): string => {
      const locale = LOCALES[language]
      if (locale && key in locale) return locale[key]
      // fallback to English
      const enLocale = LOCALES['en']
      if (enLocale && key in enLocale) return enLocale[key]
      return key
    },
    [language],
  )

  // Mirror the active language for non-React callers (see `getCurrentLanguage`)
  // and keep the native Electron menu in the chosen language. `t` is memoised
  // on `language`, so this runs on mount and on every language change — which
  // is exactly when main needs to rebuild `Menu.setApplicationMenu(...)`.
  //
  // The DOM event is the hook for consumers that are NOT React components and
  // cannot read this context at all — plugins activated from App's earliest
  // effect (e.g. ActionTracker, which mounts its own overlay) and any other
  // imperative UI. Same pattern as the host's `chemthis:plugins-ready`.
  useEffect(() => {
    currentLanguage = language
    pushNativeMenuLabels(t)
    window.dispatchEvent(new CustomEvent('chemthis:language-changed', { detail: { language } }))
  }, [language, t])

  return (
    <I18nContext.Provider value={{ language, setLanguage, t }}>
      {children}
    </I18nContext.Provider>
  )
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

function requireCtx(): I18nCtx {
  const ctx = useContext(I18nContext)
  if (!ctx) throw new Error('useI18n must be used within an <I18nProvider>')
  return ctx
}

/** Hook: current language + setter. */
export function useLanguage() {
  const { language, setLanguage } = requireCtx()
  return { language, setLanguage } as const
}

/** Hook: translation lookup function. */
export function useT(): (key: string) => string {
  return requireCtx().t
}

/**
 * Translate a key for an explicit language (independent of the active UI
 * language). Used by surfaces that keep their own language selection, e.g. the
 * in-documentation language switcher, which must localize its chrome to the
 * chosen documentation language rather than the app's global language.
 */
export function translateFor(lang: Language, key: string): string {
  const locale = LOCALES[lang]
  if (locale && key in locale) return locale[key]
  const enLocale = LOCALES['en']
  if (enLocale && key in enLocale) return enLocale[key]
  return key
}
