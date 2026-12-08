import germanMessages from '../i18n/catalogs/de.json' with { type: 'json' }
import spanishMessages from '../i18n/catalogs/es.json' with { type: 'json' }
import frenchMessages from '../i18n/catalogs/fr.json' with { type: 'json' }
import italianMessages from '../i18n/catalogs/it.json' with { type: 'json' }
import koreanMessages from '../i18n/catalogs/ko.json' with { type: 'json' }
import japaneseMessages from '../i18n/catalogs/ja.json' with { type: 'json' }
import thaiMessages from '../i18n/catalogs/th.json' with { type: 'json' }
import vietnameseMessages from '../i18n/catalogs/vi.json' with { type: 'json' }
import simplifiedChineseMessages from '../i18n/catalogs/zh-Hans.json' with { type: 'json' }
import traditionalChineseMessages from '../i18n/catalogs/zh-Hant.json' with { type: 'json' }

// Node and the native app hold every language's catalog: they answer in any reader's language.
// package.json `imports` chooses the Worker's copy (platform-catalogs.workerd.ts), which uploads each language as data,
// and the browser's (platform-catalogs.browser.ts), which loads one language at a time.
const CATALOGS: Readonly<Record<string, unknown>> = {
  de: germanMessages,
  es: spanishMessages,
  fr: frenchMessages,
  it: italianMessages,
  ja: japaneseMessages,
  ko: koreanMessages,
  th: thaiMessages,
  vi: vietnameseMessages,
  'zh-Hans': simplifiedChineseMessages,
  'zh-Hant': traditionalChineseMessages,
}

export const PLATFORM_CATALOG_LOCALES = Object.keys(CATALOGS)

export function readPlatformCatalog(locale: string): unknown {
  return CATALOGS[locale]
}

export async function loadPlatformCatalog(locale: string): Promise<void> {
  if (!Object.hasOwn(CATALOGS, locale)) throw new Error(`No platform locale catalog for locale "${locale}"`)
}
