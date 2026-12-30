// The browser's catalogs: each language is its own chunk, loaded when the reader's language is that language.
const LOADERS: Readonly<Record<string, () => Promise<{ default: unknown }>>> = {
  de: () => import('../i18n/catalogs/de.json'),
  es: () => import('../i18n/catalogs/es.json'),
  fr: () => import('../i18n/catalogs/fr.json'),
  it: () => import('../i18n/catalogs/it.json'),
  ja: () => import('../i18n/catalogs/ja.json'),
  ko: () => import('../i18n/catalogs/ko.json'),
  th: () => import('../i18n/catalogs/th.json'),
  vi: () => import('../i18n/catalogs/vi.json'),
  'zh-Hans': () => import('../i18n/catalogs/zh-Hans.json'),
  'zh-Hant': () => import('../i18n/catalogs/zh-Hant.json'),
}
const loaded = new Map<string, unknown>()

export const PLATFORM_CATALOG_LOCALES = Object.keys(LOADERS)

export function readPlatformCatalog(locale: string): unknown {
  return loaded.get(locale)
}

export async function loadPlatformCatalog(locale: string): Promise<void> {
  if (loaded.has(locale)) return
  const load = LOADERS[locale]
  if (!load) throw new Error(`No platform locale catalog for locale "${locale}"`)
  loaded.set(locale, (await load()).default)
}
