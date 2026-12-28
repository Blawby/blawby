import germanBytes from '../i18n/catalogs/de.json'
import spanishBytes from '../i18n/catalogs/es.json'
import frenchBytes from '../i18n/catalogs/fr.json'
import italianBytes from '../i18n/catalogs/it.json'
import japaneseBytes from '../i18n/catalogs/ja.json'
import koreanBytes from '../i18n/catalogs/ko.json'
import thaiBytes from '../i18n/catalogs/th.json'
import vietnameseBytes from '../i18n/catalogs/vi.json'
import simplifiedChineseBytes from '../i18n/catalogs/zh-Hans.json'
import traditionalChineseBytes from '../i18n/catalogs/zh-Hant.json'

// Wrangler uploads these imports as Data modules. platform-locales caches the
// decoded and validated messages on the first read of each language.
const CATALOGS: Readonly<Record<string, unknown>> = {
  de: germanBytes,
  es: spanishBytes,
  fr: frenchBytes,
  it: italianBytes,
  ja: japaneseBytes,
  ko: koreanBytes,
  th: thaiBytes,
  vi: vietnameseBytes,
  'zh-Hans': simplifiedChineseBytes,
  'zh-Hant': traditionalChineseBytes,
}

export const PLATFORM_CATALOG_LOCALES = Object.keys(CATALOGS)

export function readPlatformCatalog(locale: string): unknown {
  return JSON.parse(new TextDecoder().decode(CATALOGS[locale] as ArrayBuffer))
}
