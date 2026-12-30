import englishBytes from '../.nuxt-generated/i18n/catalogs/en.json'
import germanBytes from '../i18n/catalogs/de.json'
import spanishBytes from '../i18n/catalogs/es.json'
import frenchBytes from '../i18n/catalogs/fr.json'
import italianBytes from '../i18n/catalogs/it.json'
import koreanBytes from '../i18n/catalogs/ko.json'
import japaneseBytes from '../i18n/catalogs/ja.json'
import thaiBytes from '../i18n/catalogs/th.json'
import vietnameseBytes from '../i18n/catalogs/vi.json'
import simplifiedChineseBytes from '../i18n/catalogs/zh-Hans.json'
import traditionalChineseBytes from '../i18n/catalogs/zh-Hant.json'

// The Worker's catalogs (package.json `imports`, condition `workerd`). Each one is uploaded beside the script as a Data
// module (nuxt.config.ts keeps the import external, wrangler.toml types it): the isolate holds its bytes outside the
// JavaScript heap instead of compiling them as script, and decodes a language the first time it is read.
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
  if (!Object.hasOwn(CATALOGS, locale)) return undefined
  return decodePlatformCatalog(locale, CATALOGS[locale])
}

export function readPlatformEnglishCatalog(): Record<string, string> {
  return decodePlatformCatalog('en', englishBytes)
}

function decodePlatformCatalog(locale: string, bytes: unknown): Record<string, string> {
  if (!(bytes instanceof ArrayBuffer)) throw new Error(`The ${locale} platform locale catalog was bundled as script instead of uploaded as data`)
  return JSON.parse(new TextDecoder().decode(bytes))
}

export async function loadPlatformCatalog(locale: string): Promise<void> {
  if (!Object.hasOwn(CATALOGS, locale)) throw new Error(`No platform locale catalog for locale "${locale}"`)
}
