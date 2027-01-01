import { PLATFORM_CATALOG_LOCALES, loadPlatformCatalog, readPlatformCatalog } from '#platform-catalogs'
import { readPlatformEnglishCatalog } from '#platform-english-catalog'
import { validateLocaleCatalog } from './platform-locale-catalog'
import { NOTIFICATION_CATEGORIES, type NotificationCategory } from './notification-categories'
import { effectScope } from 'vue'
import { createI18n } from 'vue-i18n'

export interface PlatformLocale {
  locale: string
  label: string
  direction: 'ltr' | 'rtl'
  messages: Readonly<Record<string, string>>
}

function nativeLabel(locale: string): string {
  const label = new Intl.DisplayNames(locale, { type: 'language' }).of(locale)
  if (!label) throw new Error(`No language name for platform locale ${locale}`)
  return label
}

// Reading a catalog parses it and naming a language builds an Intl.DisplayNames, so both happen the first time that
// language is read rather than for all eleven at Worker startup, which Cloudflare caps in CPU time.
function lazyLocale(locale: string, read: () => Readonly<Record<string, string>>): PlatformLocale {
  let messages: Readonly<Record<string, string>> | undefined
  let label: string | undefined
  return Object.freeze({
    locale, direction: 'ltr' as const,
    get label() { return label ??= nativeLabel(locale) },
    get messages() { return messages ??= read() },
  })
}

// A language is supported when it is English, the source every catalog is checked against, or has a complete catalog in
// shared/platform-catalogs.ts. The label is the language's own name for itself.
export const PLATFORM_LOCALES: readonly PlatformLocale[] = Object.freeze([
  lazyLocale('en', () => Object.freeze(readPlatformEnglishCatalog())),
  ...PLATFORM_CATALOG_LOCALES.map(locale => lazyLocale(locale, () => {
    const catalog = readPlatformCatalog(locale)
    if (catalog === undefined) throw new Error(`The ${locale} platform locale catalog is not loaded`)
    return Object.freeze(catalog as Record<string, string>)
  })),
])

/** Makes a language's messages readable. The browser carries English only and loads another language's catalog when it is shown. */
export async function loadPlatformLocale(locale: string): Promise<void> {
  if (!platformLocale(locale)) throw new Error(`No platform locale catalog for locale "${locale}"`)
  if (locale !== 'en') await loadPlatformCatalog(locale)
}

/** The build checks every catalog against English, so a request reads one as it is. */
export function validateBundledPlatformLocales() {
  for (const { locale, messages } of PLATFORM_LOCALES) {
    const validation = validateLocaleCatalog(platformLocale('en')!.messages, messages, { complete: true })
    if (!validation.ok) throw new Error(`Bundled ${locale} locale catalog is invalid: ${validation.issue.kind}`)
  }
}

export function platformLocale(locale: string): PlatformLocale | null {
  return PLATFORM_LOCALES.find(candidate => candidate.locale === locale) ?? null
}

let languages: { locale: string; language: string; script: string | undefined }[] | undefined
/** Each supported language with its likely script, worked out the first time a request negotiates one. */
const supportedLanguages = () => languages ??= PLATFORM_LOCALES.map(({ locale }) => {
  const { language, script } = new Intl.Locale(locale).maximize()
  return { locale, language, script }
})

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
    const match = supportedLanguages().find(candidate => candidate.language === wanted.language && candidate.script === wanted.script)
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
    // Catalogs are flat: a key is read as it is rather than unflattening every message into a tree first.
    messageResolver: (messages, key) => Object.hasOwn(messages as object, key) ? (messages as Record<string, string>)[key]! : null,
    locale,
    fallbackLocale: false,
    // Bundled catalogs are immutable. Only the composer's locale and catalog map belong to a render.
    messages: { [locale]: catalog.messages },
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

/** A phone field's country picker, in the reader's language, starting on `country` where the number names none. */
export function phoneFieldWords(locale: string, country?: string | null) {
  return { country_label: platformText(locale, 'booking.phone_country'), search_label: platformText(locale, 'booking.search_phone_countries'), code_label: platformText(locale, 'booking.phone_country_code'),
    ...(country && /^[A-Z]{2}$/.test(country) ? { country } : {}) }
}

/**
 * What each business calls the requests in their notification settings. A law practice takes consultation requests from
 * clients; it never has guests or bookings.
 */
const VERTICAL_CATEGORY_WORDS = ['restaurant', 'experience', 'lodging', 'service'] as const

/**
 * Category names in the words of the businesses this person belongs to, so a
 * lawyer reads "Consultation requests" and someone with a restaurant and a
 * practice reads "Reservations and consultation requests". Message settings cover every conversation, independently of the business vertical.
 */
export function notificationCategoryLabels(verticals: readonly string[], locale = 'en'): Record<NotificationCategory, string> {
  const labels = Object.fromEntries(NOTIFICATION_CATEGORIES.map(category => [category, platformText(locale, `cms_metadata.notifications.${category}`)])) as Record<NotificationCategory, string>
  const words = VERTICAL_CATEGORY_WORDS.filter(vertical => verticals.includes(vertical))
    .map(vertical => platformText(locale, `cms_metadata.notifications.requests_${vertical}`))
  if (!words.length) return labels
  return {
    ...labels,
    reservations_bookings: new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(words),
  }
}
