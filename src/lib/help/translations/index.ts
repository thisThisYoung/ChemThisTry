// Aggregates the per-language help translations into a single map keyed by
// Language. The English template in ../helpContent.ts is the source of truth,
// so `en` is intentionally empty (getHelpSections falls back to English).
import type { Language } from '../../../i18n'
import { zhCNHelp } from './zh-CN'
import { zhTWHelp } from './zh-TW'
import { frHelp } from './fr'
import { esHelp } from './es'
import { jaHelp } from './ja'
import { daHelp } from './da'

export const helpTranslations: Record<
  Language,
  Record<string, { title?: string; content?: string }>
> = {
  en: {},
  'zh-CN': zhCNHelp,
  'zh-TW': zhTWHelp,
  fr: frHelp,
  es: esHelp,
  ja: jaHelp,
  da: daHelp,
}
