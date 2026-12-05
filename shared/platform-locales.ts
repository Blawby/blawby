import englishManifest from '../i18n/locales/en'
import germanMessages from '../i18n/catalogs/de.json?raw'
import spanishMessages from '../i18n/catalogs/es.json?raw'
import frenchMessages from '../i18n/catalogs/fr.json?raw'
import italianMessages from '../i18n/catalogs/it.json?raw'
import koreanMessages from '../i18n/catalogs/ko.json?raw'
import japaneseMessages from '../i18n/catalogs/ja.json?raw'
import thaiMessages from '../i18n/catalogs/th.json?raw'
import vietnameseMessages from '../i18n/catalogs/vi.json?raw'
import simplifiedChineseMessages from '../i18n/catalogs/zh-Hans.json?raw'
import traditionalChineseMessages from '../i18n/catalogs/zh-Hant.json?raw'
import { flattenLocaleManifest, validateLocaleCatalog } from './platform-locale-catalog'
import { effectScope } from 'vue'
import { createI18n } from 'vue-i18n'

export interface PlatformLocale {
  locale: string
  label: string
  direction: 'ltr' | 'rtl'
  messages: Readonly<Record<string, string>>
}

// A language is supported when its complete catalog is listed here; nothing
// else in the application enumerates languages. The label is the language's
// own name for itself.
const CATALOGS: Record<string, unknown> = {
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

// The bundler hands over a catalog's text; loading nuxt.config.ts reads the same file as parsed JSON.
function catalogOf(source: unknown): unknown {
  return typeof source === 'string' ? JSON.parse(source) : source
}

function nativeLabel(locale: string): string {
  const label = new Intl.DisplayNames(locale, { type: 'language' }).of(locale)
  if (!label) throw new Error(`No language name for platform locale ${locale}`)
  return label
}

// A catalog is bundled as its JSON text: a string costs nothing to evaluate, and parsing it happens with its first read.
// Validating a catalog walks every key and naming a language builds an
// Intl.DisplayNames, so both happen the first time that language is read rather than for all eleven at Worker startup,
// which Cloudflare caps in CPU time.
function lazyLocale(locale: string, read: () => Readonly<Record<string, string>>): PlatformLocale {
  let messages: Readonly<Record<string, string>> | undefined
  let label: string | undefined
  return Object.freeze({
    locale, direction: 'ltr' as const,
    get label() { return label ??= nativeLabel(locale) },
    get messages() { return messages ??= read() },
  })
}

export const PLATFORM_LOCALES: readonly PlatformLocale[] = Object.freeze([
  lazyLocale('en', () => Object.freeze(flattenLocaleManifest(englishManifest))),
  ...Object.entries(CATALOGS).map(([locale, catalog]) => lazyLocale(locale, () => {
    const validation = validateLocaleCatalog(platformLocale('en')!.messages, catalogOf(catalog), { complete: true })
    if (!validation.ok) throw new Error(`Bundled ${locale} locale catalog is invalid: ${validation.issue.kind}`)
    return Object.freeze(validation.messages)
  })),
])

/** The build validates every catalog before request-time loading. */
export function validateBundledPlatformLocales() {
  for (const locale of PLATFORM_LOCALES) void locale.messages
}

export function platformLocale(locale: string): PlatformLocale | null {
  return PLATFORM_LOCALES.find(candidate => candidate.locale === locale) ?? null
}

/** The supported application language an Accept-Language list prefers, matched on language and script, else English. */
export function negotiatePlatformLocale(acceptLanguage: string | null | undefined): string {
  const preferred = (acceptLanguage ?? '').split(',')
    .map((entry, index) => {
      const [tag = '', ...params] = entry.trim().split(';')
      const q = params.map(param => param.trim()).find(param => param.startsWith('q='))
      return { tag: tag.trim(), q: q ? Number(q.slice(2)) : 1, index }
    })
    .filter(entry => entry.tag && entry.tag !== '*' && entry.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index)
  for (const { tag } of preferred) {
    const wanted = new Intl.Locale(tag).maximize()
    const match = PLATFORM_LOCALES.find(({ locale }) => {
      const candidate = new Intl.Locale(locale).maximize()
      return candidate.language === wanted.language && candidate.script === wanted.script
    })
    if (match) return match.locale
  }
  return 'en'
}

/** One provider configuration for component and shared-domain wording. Each instance owns its locale. */
export function createPlatformI18n(locale: string) {
  const catalog = platformLocale(locale)
  if (!catalog) throw new Error(`No platform locale catalog for locale "${locale}"`)
  return createI18n({
    legacy: false,
    globalInjection: true,
    flatJson: true,
    locale,
    fallbackLocale: false,
    messages: { [locale]: { ...catalog.messages } },
  })
}

// These shared composers outlive the Vue component that first asks for a translation.
const translatorScope = effectScope(true)
const translators = new Map<string, ReturnType<typeof createPlatformI18n>['global']['t']>()

export function platformText(locale: string, key: string, values: Record<string, string | number> = {}): string {
  const catalog = platformLocale(locale)
  if (!catalog) throw new Error(`No platform locale catalog for locale "${locale}"`)
  if (!Object.hasOwn(catalog.messages, key)) throw new Error(`Platform locale ${locale} is missing ${key}`)
  const message = catalog.messages[key]!
  // A message with no placeholders, escapes, links or plural forms is its own text.
  if (Object.keys(values).length === 0 && !/[{}@|]/.test(message)) return message
  let translate = translators.get(locale)
  if (!translate) {
    translate = translatorScope.run(() => createPlatformI18n(locale).global.t)!
    translators.set(locale, translate)
  }
  return translate(key, values)
}
