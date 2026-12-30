import { createRequire } from 'node:module'

export const PLATFORM_CATALOG_LOCALES = ['de', 'es', 'fr', 'it', 'ja', 'ko', 'th', 'vi', 'zh-Hans', 'zh-Hant'] as const
const supportedLocales = new Set<string>(PLATFORM_CATALOG_LOCALES)

// Wrangler registers the catalog files as Data modules. Resolve the selected file from workerd's
// bundle root when its messages are read, independent of the chunk Nitro put this code in.
const requireCatalog = createRequire('file:///bundle/')

export function readPlatformCatalog(locale: string): unknown {
  if (!supportedLocales.has(locale)) return undefined
  return decodePlatformCatalog(locale)
}

export function readPlatformEnglishCatalog(): Record<string, string> {
  return decodePlatformCatalog('en')
}

function decodePlatformCatalog(locale: string): Record<string, string> {
  const bytes: unknown = requireCatalog(`./i18n/catalogs/${locale}.json`)
  if (!(bytes instanceof ArrayBuffer)) throw new Error(`The ${locale} platform locale catalog was bundled as script instead of uploaded as data`)
  return JSON.parse(new TextDecoder().decode(bytes))
}

export async function loadPlatformCatalog(locale: string): Promise<void> {
  if (!supportedLocales.has(locale)) throw new Error(`No platform locale catalog for locale "${locale}"`)
}
